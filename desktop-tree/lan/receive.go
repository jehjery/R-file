package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var invalid = errors.New("invalid LocalSend transfer")

func pinProof(pin, nonce string) string {
	mac := hmac.New(sha256.New, []byte(pin))
	mac.Write([]byte(nonce))
	return hex.EncodeToString(mac.Sum(nil))
}

func certificate() (tls.Certificate, string, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	hash := sha256.Sum256(der)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, hex.EncodeToString(hash[:]), nil
}

func writePhoneIdentity(out io.Writer) error {
	cert, _, err := certificate()
	if err != nil {
		return err
	}
	key, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(struct {
		Key  string `json:"key"`
		Cert string `json:"cert"`
	}{
		Key:  string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: key})),
		Cert: string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]})),
	})
}
func (s *session) receive(inbox string) error {
	if !filepath.IsAbs(inbox) {
		return invalid
	}
	cert, fp, err := certificate()
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "0.0.0.0:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	me := identity()
	me.Port = listener.Addr().(*net.TCPAddr).Port
	me.Fingerprint = fp
	me.Protocol = "https"
	r := &receiver{s: s, base: inbox, me: me}
	srv := http.Server{Handler: r, ReadHeaderTimeout: 6 * time.Second, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 16384}
	defer func() { srv.Close(); r.mu.Lock(); r.mu.Unlock() }()
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	result := make(chan error, 2)
	go func() {
		result <- srv.Serve(tls.NewListener(listener, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}))
	}()

	var addresses []string
	if wifi, _ := wifiRoute(); wifi != nil {
		addresses = append(addresses, wifi.String())
	} else if list, e := net.InterfaceAddrs(); e == nil {
		for _, a := range list {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && n.IP.IsPrivate() {
				addresses = append(addresses, n.IP.String())
			}
		}
	}
	if len(addresses) == 0 {
		if route, e := net.DialUDP("udp4", nil, group); e == nil {
			ip := route.LocalAddr().(*net.UDPAddr).IP
			if ip.IsPrivate() {
				addresses = append(addresses, ip.String())
			}
			route.Close()
		}
	}
	s.update(func(st *status) {
		st.Addresses = addresses
		st.Phase = "listening"
		if st.Alias == "" {
			st.Alias = me.Alias
		} else {
			me.Alias = st.Alias
		}
		st.Destination = inbox
	})
	go func() { result <- multicast(ctx, me, "", s, nil) }()
	select {
	case <-ctx.Done():
		return nil
	case err := <-result:
		return err
	}
}

type receiver struct {
	mu                sync.Mutex
	s                 *session
	base              string
	me                device
	source, sessionID string
	files             map[string]item
	tokens            map[string]string
	timer             *time.Timer
}

func validOffer(o offer) ([]string, int64, error) {
	if len(o.Files) == 0 || len(o.Files) > 5000 || len(o.Info.Alias) > 128 || o.Info.Alias == "" {
		return nil, 0, invalid
	}
	names := make([]string, 0, len(o.Files))
	var total int64
	seen := make(map[string]bool)
	for id, f := range o.Files {
		name := f.Name
		if id == "" || len(id) > 128 || f.ID != id || f.Size < 0 || f.Size > 1<<46 || len(name) > 1024 || strings.ContainsAny(name, "\\:\x00\r\n") || seen[strings.ToLower(name)] {
			return nil, 0, invalid
		}
		if _, err := filepath.Localize(name); err != nil || name == "." {
			return nil, 0, invalid
		}
		for _, part := range strings.Split(name, "/") {
			if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
				return nil, 0, invalid
			}
		}
		seen[strings.ToLower(name)] = true
		names = append(names, name)
		total += f.Size
	}
	sort.Strings(names)
	return names, total, nil
}
func (r *receiver) ServeHTTP(w http.ResponseWriter, q *http.Request) {
	host, _, _ := net.SplitHostPort(q.RemoteAddr)
	if !net.ParseIP(host).IsPrivate() || q.Method != "POST" || q.Header.Get("Origin") != "" {
		w.WriteHeader(403)
		return
	}
	if q.URL.Path == prefix+"register" {
		me := r.me
		me.Alias = r.s.snapshot().Alias
		json.NewEncoder(w).Encode(me)
		return
	}
	if !r.mu.TryLock() {
		w.WriteHeader(409)
		return
	}
	defer r.mu.Unlock()
	switch q.URL.Path {
	case prefix + "prepare-upload", prefix + "prepare-upload-pin":
		nonce := q.Header.Get("X-Rfile-Challenge")
		protected := q.URL.Path == prefix+"prepare-upload-pin"
		legacy := q.URL.Query().Get("pin")
		if protected && (len(nonce) != 48 || legacy != "") {
			w.WriteHeader(400)
			return
		}
		if r.s.snapshot().Phase != "listening" {
			w.WriteHeader(409)
			return
		}
		var o offer
		http.NewResponseController(w).SetReadDeadline(time.Now().Add(10 * time.Second))
		if json.NewDecoder(http.MaxBytesReader(w, q.Body, 4<<20)).Decode(&o) != nil {
			w.WriteHeader(400)
			return
		}
		names, total, err := validOffer(o)
		if err != nil {
			w.WriteHeader(400)
			return
		}
		r.s.update(func(st *status) {
			st.Sender = o.Info.Alias + " · " + host
			st.Names = names
			st.Total = total
			st.PINRequired = protected || legacy != ""
			st.Phase = "pending"
		})
		var answer command
		select {
		case answer = <-r.s.answer:
		case <-r.s.ctx.Done():
		case <-q.Context().Done():
		case <-time.After(75 * time.Second):
		}
		validPIN := answer.PIN != "" && len(answer.PIN) <= 12 && strings.Trim(answer.PIN, "0123456789") == ""
		if answer.Action != "accept" || ((protected || legacy != "") && !validPIN) ||
			(legacy != "" && !hmac.Equal([]byte(legacy), []byte(answer.PIN))) ||
			q.Context().Err() != nil || r.s.ctx.Err() != nil {
			r.s.update(func(st *status) { st.Phase = "declined" })
			w.WriteHeader(403)
			return
		}
		r.files = o.Files
		r.source = host
		r.sessionID = token()
		r.tokens = make(map[string]string)
		for id := range r.files {
			r.tokens[id] = token()
		}
		r.s.update(func(st *status) { st.Phase = "receiving" })
		w.Header().Set("Content-Type", "application/json")
		reply := map[string]any{"sessionId": r.sessionID, "files": r.tokens}
		if protected {
			reply["proof"] = pinProof(answer.PIN, nonce)
		}
		json.NewEncoder(w).Encode(reply)
		r.waitForFile()
	case prefix + "pin-rejected":
		if r.source != host || r.sessionID == "" || q.Header.Get("X-Rfile-Session") != r.sessionID || r.s.snapshot().Phase != "receiving" || r.s.snapshot().Index != 0 {
			w.WriteHeader(403)
			return
		}
		r.timer.Stop()
		r.s.update(func(st *status) { st.Phase = "wrongPin" })
		w.WriteHeader(204)
	case prefix + "upload":
		v := q.URL.Query()
		id := v.Get("fileId")
		file, ok := r.files[id]
		if !ok || r.s.snapshot().Phase != "receiving" || r.source != host || v.Get("sessionId") != r.sessionID || v.Get("token") != r.tokens[id] || q.ContentLength != file.Size {
			w.WriteHeader(403)
			return
		}
		r.timer.Stop()
		if r.s.snapshot().Index == 0 {
			if err := os.MkdirAll(r.base, 0700); err != nil {
				r.fail(w)
				return
			}
			dir, err := os.MkdirTemp(r.base, "R-file-")
			if err != nil {
				r.fail(w)
				return
			}
			r.s.update(func(st *status) { st.Destination = dir })
		}
		r.s.update(func(st *status) { st.Index++; st.Name = file.Name })
		if err := r.save(q, file); err != nil {
			r.fail(w)
			return
		}
		delete(r.files, id)
		if len(r.files) == 0 {
			r.s.update(func(st *status) { st.Phase = "done" })
		} else {
			r.waitForFile()
		}
		w.WriteHeader(200)
	default:
		w.WriteHeader(404)
	}
}
func (r *receiver) waitForFile() {
	var timer *time.Timer
	timer = time.AfterFunc(90*time.Second, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.timer == timer && r.s.snapshot().Phase == "receiving" {
			r.s.update(func(st *status) { st.Phase = "failed" })
		}
	})
	r.timer = timer
	context.AfterFunc(r.s.ctx, func() { timer.Stop() })
}
func (r *receiver) fail(w http.ResponseWriter) {
	r.s.update(func(st *status) { st.Phase = "failed" })
	w.WriteHeader(500)
}
func (r *receiver) save(q *http.Request, f item) error {
	root, err := os.OpenRoot(r.s.snapshot().Destination)
	if err != nil {
		return err
	}
	defer root.Close()
	name, err := filepath.Localize(f.Name)
	if err != nil {
		return err
	}
	if err = root.MkdirAll(filepath.Dir(name), 0700); err != nil {
		return err
	}
	out, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, err := io.Copy(out, meter{r.s, io.LimitReader(q.Body, f.Size+1)})
	closed := out.Close()
	if err != nil || closed != nil || n != f.Size || r.s.ctx.Err() != nil {
		root.Remove(name)
		return invalid
	}
	return nil
}
