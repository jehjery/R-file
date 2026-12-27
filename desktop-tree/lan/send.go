package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func scan(parent context.Context, address string) ([]peer, error) {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	peers := []peer{}
	me := identity()
	me.Announce = true
	seen := make(map[string]bool)
	err := multicast(ctx, me, address, nil, func(d device, addr *net.UDPAddr) {
		if d.Announce || len(peers) >= 64 || len(d.Alias) > 128 || d.Port < 1024 || d.Port > 65535 || !strings.HasPrefix(d.Version, "2.") || d.Protocol != "https" {
			return
		}
		d.Fingerprint = strings.ToLower(strings.ReplaceAll(d.Fingerprint, ":", ""))
		if b, e := hex.DecodeString(d.Fingerprint); e != nil || len(b) != 32 || seen[d.Fingerprint] {
			return
		}
		seen[d.Fingerprint] = true
		ip := addr.IP.String()
		peers = append(peers, peer{token(), d.Alias, d.DeviceType == "mobile", ip + " · HTTPS", d, ip})
	})
	return peers, err
}
func clientFor(p peer) *http.Client {
	// LocalSend devices advertise the digest of their ephemeral self-signed certificate.
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true, VerifyConnection: func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) == 0 {
			return invalid
		}
		fp := sha256.Sum256(cs.PeerCertificates[0].Raw)
		if hex.EncodeToString(fp[:]) != p.target.Fingerprint {
			return invalid
		}
		return nil
	}}
	return &http.Client{Transport: &http.Transport{TLSClientConfig: cfg, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 90 * time.Second}, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return invalid }}
}
func (s *session) send(p peer, paths []string, pin string) error {
	if len(paths) == 0 || len(paths) > 100 || len(pin) > 12 || strings.Trim(pin, "0123456789") != "" {
		return invalid
	}
	files := map[string]item{}
	sources := map[string]string{}
	stats := map[string]fs.FileInfo{}
	for _, path := range paths {
		if !filepath.IsAbs(path) || path != filepath.Clean(path) || filepath.Dir(path) == path {
			return invalid
		}
		if runtime.GOOS == "android" && !strings.HasPrefix(path, "/storage/") {
			return invalid
		}
		err := filepath.WalkDir(path, func(src string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if s.ctx.Err() != nil {
				return s.ctx.Err()
			}
			if d.IsDir() || d.Type()&os.ModeSymlink != 0 {
				return nil
			}
			stat, err := d.Info()
			if err != nil || !stat.Mode().IsRegular() || len(files) >= 5000 {
				return invalid
			}
			rel, err := filepath.Rel(filepath.Dir(path), src)
			if err != nil {
				return err
			}
			id := strconv.Itoa(len(files))
			files[id] = item{id, filepath.ToSlash(rel), stat.Size(), "application/octet-stream"}
			sources[id] = src
			stats[id] = stat
			return nil
		})
		if err != nil {
			return err
		}
	}
	me := identity()
	if alias := s.snapshot().Alias; alias != "" {
		me.Alias = alias
	}
	o := offer{me, files}
	_, total, err := validOffer(o)
	if err != nil {
		return err
	}
	data, err := json.Marshal(o)
	if err != nil {
		return err
	}
	client := clientFor(p)
	defer client.CloseIdleConnections()
	base := "https://" + net.JoinHostPort(p.host, strconv.Itoa(p.target.Port)) + prefix
	prepare := base + "prepare-upload"
	nonce := token()
	if pin != "" {
		prepare += "-pin"
	}
	req, err := http.NewRequestWithContext(s.ctx, "POST", prepare, bytes.NewReader(data))
	if err != nil {
		return err
	}
	if pin != "" {
		req.Header.Set("X-Rfile-Challenge", nonce)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var reply struct {
		Proof     string            `json:"proof"`
		SessionID string            `json:"sessionId"`
		Files     map[string]string `json:"files"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&reply) != nil || reply.SessionID == "" {
		return invalid
	}
	if pin != "" && !hmac.Equal([]byte(reply.Proof), []byte(pinProof(pin, nonce))) {
		cancel, err := http.NewRequestWithContext(s.ctx, "POST", base+"pin-rejected", nil)
		if err == nil {
			cancel.Header.Set("X-Rfile-Session", reply.SessionID)
			if res, e := client.Do(cancel); e == nil {
				res.Body.Close()
			}
		}
		return invalid
	}
	s.update(func(st *status) { st.Total = total; st.Names = make([]string, len(files)); st.Phase = "sending" })
	for i := 0; i < len(files); i++ {
		id := strconv.Itoa(i)
		f := files[id]
		key := reply.Files[id]
		if key == "" {
			return errors.New("incomplete selection")
		}
		file, err := os.Open(sources[id])
		if err != nil {
			return err
		}
		stat, err := file.Stat()
		if err != nil || !os.SameFile(stats[id], stat) || stat.Size() != f.Size || stat.ModTime() != stats[id].ModTime() {
			file.Close()
			return invalid
		}
		s.update(func(st *status) { st.Name = f.Name; st.Index = i + 1 })
		v := url.Values{"sessionId": {reply.SessionID}, "fileId": {id}, "token": {key}}
		upload, err := http.NewRequestWithContext(s.ctx, "POST", base+"upload?"+v.Encode(), meter{s, io.LimitReader(file, f.Size)})
		if err != nil {
			file.Close()
			return err
		}
		upload.ContentLength = f.Size
		if f.Size == 0 {
			upload.Body = http.NoBody
		}
		upload.Header.Set("Content-Type", "application/octet-stream")
		res, err := client.Do(upload)
		file.Close()
		if err != nil {
			return err
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			return invalid
		}
	}
	return nil
}
