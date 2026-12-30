// R-file launches this helper only during a LocalSend session.
// Commands and status use private process pipes. No control port is exposed.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const prefix = "/api/localsend/v2/"

var group = &net.UDPAddr{IP: net.IPv4(224, 0, 0, 167), Port: 53317}

func token() string { var b [24]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }

type device struct {
	Alias       string `json:"alias"`
	Version     string `json:"version"`
	DeviceType  string `json:"deviceType"`
	Port        int    `json:"port"`
	Protocol    string `json:"protocol"`
	Fingerprint string `json:"fingerprint"`
	Announce    bool   `json:"announce"`
	Instance    string `json:"rfileInstance,omitempty"`
}

func identity() device {
	kind := "desktop"
	if runtime.GOOS == "android" {
		kind = "mobile"
	}
	instance := os.Getenv("RFILE_INSTANCE")
	suffix := instance
	if len(suffix) < 6 {
		suffix = token()
	}
	return device{"R-file " + runtime.GOOS + " " + suffix[:6], "2.0", kind, 53317, "http", token(), false, instance}
}

func validAlias(name string) bool {
	return strings.TrimSpace(name) != "" && utf8.RuneCountInString(name) <= 32 && strings.IndexFunc(name, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) || r == '\u2028' || r == '\u2029'
	}) < 0
}

type item struct {
	ID   string `json:"id"`
	Name string `json:"fileName"`
	Size int64  `json:"size"`
	Type string `json:"fileType"`
}
type offer struct {
	Info  device          `json:"info"`
	Files map[string]item `json:"files"`
}
type peer struct {
	ID      string `json:"id"`
	Alias   string `json:"alias"`
	Mobile  bool   `json:"mobile"`
	Address string `json:"address"`
	target  device
	host    string
}
type status struct {
	PINRequired bool     `json:"pinRequired,omitempty"`
	Phase       string   `json:"phase"`
	Alias       string   `json:"alias"`
	Addresses   []string `json:"addresses"`
	Sender      string   `json:"sender"`
	Destination string   `json:"destination"`
	Names       []string `json:"names"`
	Count       int      `json:"count,omitempty"`
	Bytes       int64    `json:"bytes"`
	Total       int64    `json:"total"`
	Index       int      `json:"index"`
	Name        string   `json:"name"`
	Peers       []peer   `json:"peers"`
}
type session struct {
	finished chan struct{}
	sync.Mutex
	state  status
	answer chan command
	ctx    context.Context
	cancel context.CancelFunc
}

func (s *session) update(f func(*status)) { s.Lock(); defer s.Unlock(); f(&s.state) }
func (s *session) snapshot() status       { s.Lock(); defer s.Unlock(); return s.state }

// The receiver already displayed the offer before accepting. Keep the full list
// for the final receipt, but don't serialize it on every progress tick.
func (s *session) report() status {
	st := s.snapshot()
	if st.Phase == "receiving" {
		st.Names = nil
	}
	if st.Phase != "ready" {
		st.Peers = nil
	}
	return st
}

func start() *session {
	ctx, cancel := context.WithCancel(context.Background())
	return &session{finished: make(chan struct{}), ctx: ctx, cancel: cancel, answer: make(chan command, 1)}
}

type command struct {
	Action, ID, PIN, Address, Alias string
	Paths                           []string
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "phone-identity" {
		if err := writePhoneIdentity(os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	input := bufio.NewScanner(os.Stdin)
	input.Buffer(make([]byte, 4096), 1024*1024)
	out := json.NewEncoder(os.Stdout)
	var s *session
	for input.Scan() {
		var c command
		if json.Unmarshal(input.Bytes(), &c) != nil {
			out.Encode(status{Phase: "failed"})
			continue
		}
		if c.Action == "stop" && s != nil {
			s.shutdown()
			s = nil
		}
		if s == nil && (c.Action == "receive" || c.Action == "scan") {
			s = start()
			if validAlias(c.Alias) {
				s.state.Alias = strings.TrimSpace(c.Alias)
			}
			if c.Action == "receive" {
				s.state.Phase = "starting"
				go func(x *session) {
					defer close(x.finished)
					if err := x.receive(os.Getenv("RFILE_INBOX")); err != nil {
						x.update(func(st *status) { st.Phase = "failed" })
					}
				}(s)
			} else {
				s.state.Phase = "scanning"
				go func(x *session, address string) {
					defer close(x.finished)
					peers, err := scan(x.ctx, address)
					x.update(func(st *status) {
						st.Phase = "ready"
						st.Peers = peers
						if err != nil {
							st.Phase = "failed"
						}
					})
				}(s, c.Address)
			}
		}
		if s == nil {
			out.Encode(status{Phase: "idle"})
			continue
		}
		if (c.Action == "rename" || c.Action == "send") && validAlias(c.Alias) {
			s.update(func(st *status) { st.Alias = strings.TrimSpace(c.Alias) })
		}
		st := s.snapshot()
		if st.Phase == "pending" && (c.Action == "accept" || c.Action == "reject") {
			select {
			case s.answer <- c:
			default:
			}
		}
		if c.Action == "send" && st.Phase == "ready" {
			s.update(func(st *status) { st.Phase = "waiting" })
			go func(x *session, cmd command, devices []peer) {
				var ok bool
				for _, p := range devices {
					if p.ID == cmd.ID {
						ok = x.send(p, cmd.Paths, cmd.PIN) == nil
						break
					}
				}
				x.update(func(st *status) {
					if ok {
						st.Phase = "done"
					} else {
						st.Phase = "failed"
					}
				})
			}(s, c, st.Peers)
		}
		if out.Encode(s.report()) != nil {
			break
		}
	}
	if s != nil {
		s.shutdown()
	}
}
func (s *session) shutdown() { s.cancel(); <-s.finished }

type meter struct {
	s *session
	r io.Reader
}

func (m meter) Read(p []byte) (int, error) {
	n, err := m.r.Read(p)
	if n > 0 {
		m.s.update(func(st *status) { st.Bytes += int64(n) })
	}
	return n, err
}

var enableLoopback func(*net.UDPConn)
var bindWifi func(*net.UDPConn, net.IP, bool)

func wifiRoute() (net.IP, net.IP) {
	ip, subnet, err := net.ParseCIDR(os.Getenv("RFILE_WIFI"))
	if err != nil || ip.To4() == nil || !ip.IsPrivate() {
		return nil, nil
	}
	ip = ip.To4()
	bits, _ := subnet.Mask.Size()
	if bits < 8 || bits > 30 {
		return ip, nil
	}
	broadcast := make(net.IP, 4)
	for i := range broadcast {
		broadcast[i] = ip[i] | ^subnet.Mask[i]
	}
	if !broadcast.IsPrivate() || broadcast.Equal(ip) {
		return ip, nil
	}
	return ip, broadcast
}

func multicast(ctx context.Context, announce device, address string, receiver *session, onDevice func(device, *net.UDPAddr)) error {

	var conn *net.UDPConn
	var err error
	var target *net.UDPAddr
	wifi, broadcast := wifiRoute()
	var source *net.UDPAddr
	if wifi != nil {
		source = &net.UDPAddr{IP: wifi}
	}
	if announce.Announce && address == "" && announce.Instance != "" {
		conn, err = net.ListenUDP("udp4", source)
	} else if address != "" {
		ip := net.ParseIP(address)
		if ip.To4() == nil || !ip.IsPrivate() {
			return invalid
		}
		target = &net.UDPAddr{IP: ip, Port: group.Port}
		conn, err = net.ListenUDP("udp4", source)
	} else {
		conn, err = net.ListenMulticastUDP("udp4", nil, group)
		if err != nil {
			conn, err = net.ListenUDP("udp4", &net.UDPAddr{Port: group.Port})
		}
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if wifi != nil && bindWifi != nil {
		bindWifi(conn, wifi, !announce.Announce)
	}
	if enableLoopback != nil {
		enableLoopback(conn)
	}
	packet, _ := json.Marshal(announce)

	send := func() {
		if target != nil {
			conn.WriteToUDP(packet, target)
			return
		}
		conn.WriteToUDP(packet, group)
		if broadcast != nil {
			conn.WriteToUDP(packet, &net.UDPAddr{IP: broadcast, Port: group.Port})
		}
		conn.WriteToUDP(packet, &net.UDPAddr{IP: net.IPv4bcast, Port: group.Port})
	}
	send()
	if announce.Announce {
		retry := time.AfterFunc(time.Second, send)
		defer retry.Stop()
	}
	var buf [8192]byte
	for {
		n, addr, err := conn.ReadFromUDP(buf[:])
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		if !addr.IP.IsPrivate() || (target != nil && !addr.IP.Equal(target.IP)) {
			continue
		}
		var d device
		if json.Unmarshal(buf[:n], &d) != nil || d.Fingerprint == announce.Fingerprint || (announce.Instance != "" && d.Instance == announce.Instance) || d.Alias == "" {
			continue
		}
		if !announce.Announce && d.Announce {
			if receiver != nil {
				if name := receiver.snapshot().Alias; name != announce.Alias {
					announce.Alias = name
					packet, _ = json.Marshal(announce)
				}
			}
			conn.WriteToUDP(packet, addr)
			if addr.Port == group.Port {
				conn.WriteToUDP(packet, group)
			}
		}
		if onDevice != nil {
			onDevice(d, addr)
		}
	}
}
