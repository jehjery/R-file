package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestPhoneIdentity(t *testing.T) {
	var certificates [2][]byte
	for i := range certificates {
		var output bytes.Buffer
		if err := writePhoneIdentity(&output); err != nil {
			t.Fatal(err)
		}
		var identity struct{ Key, Cert string }
		if err := json.Unmarshal(output.Bytes(), &identity); err != nil {
			t.Fatal(err)
		}
		pair, err := tls.X509KeyPair([]byte(identity.Cert), []byte(identity.Key))
		if err != nil {
			t.Fatal(err)
		}
		certificates[i] = pair.Certificate[0]
	}
	if bytes.Equal(certificates[0], certificates[1]) {
		t.Fatal("pairings reused a certificate")
	}
}

func TestOffer(t *testing.T) {
	for _, name := range []string{"", ".", "../a", "a/../b", "/absolute", "x\\file", "C:folder", "file\nx", "//a", "a//b", "a/..", "t. ", "one/."} {
		o := offer{identity(), map[string]item{"1": {"1", name, 2, ""}}}
		if _, _, err := validOffer(o); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	o := offer{identity(), map[string]item{"a": {"a", "a", 1, ""}, "b": {"b", "A", 1, ""}}}
	if _, _, err := validOffer(o); err == nil {
		t.Fatal("duplicate")
	}
}
func TestCompactProgress(t *testing.T) {
	s := start()
	defer s.cancel()
	names := make([]string, 5000)
	for i := range names {
		names[i] = "Download/Tài liệu/Hình ảnh " + strconv.Itoa(i) + ".jpg"
	}
	s.state = status{Phase: "pending", Names: names, Sender: "Redmi", Total: 1 << 30}
	if len(s.report().Names) != len(names) {
		t.Fatal("approval requires the full list")
	}
	s.state.Phase = "receiving"
	s.state.Bytes = 999
	s.state.Name = names[0]
	full, err := json.Marshal(s.snapshot())
	if err != nil {
		t.Fatal(err)
	}
	progress := s.report()
	compact, err := json.Marshal(progress)
	if err != nil || len(compact) > 512 || len(progress.Names) != 0 || progress.Bytes != 999 || progress.Name != names[0] {
		t.Fatalf("unexpected progress: %d bytes, %v", len(compact), err)
	}
	t.Logf("5000 files: %d bytes before, %d bytes after", len(full), len(compact))
	s.state.Phase = "done"
	if len(s.report().Names) != len(names) {
		t.Fatal("missing receipt")
	}
	s.state = status{Phase: "ready", Peers: []peer{{ID: "device"}}}
	if len(s.report().Peers) != 1 {
		t.Fatal("missing scan result")
	}
	s.state.Phase = "waiting"
	if len(s.report().Peers) != 0 || len(s.snapshot().Peers) != 1 {
		t.Fatal("waiting should only omit peers on the wire")
	}
}

func TestTransfer(t *testing.T) {
	for _, tc := range []struct {
		pin, input, action string
		ok                 bool
	}{
		{"", "", "reject", false}, {"", "", "accept", true}, {"0012", "", "accept", false}, {"0012", "012", "accept", false}, {"0012", "0012", "accept", true},
	} {
		accept := tc.ok
		receiverState := start()
		sender := start()
		dest := filepath.Join(t.TempDir(), "inbox")
		receiverState.state.Phase = "listening"
		cert, fp, err := certificate()
		if err != nil {
			t.Fatal(err)
		}
		r := &receiver{s: receiverState, base: dest, me: identity()}
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			q.RemoteAddr = "192.168.1.1:56123"
			r.ServeHTTP(w, q)
		}))
		server.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		server.StartTLS()
		p := peer{host: "127.0.0.1", target: device{Port: server.Listener.Addr().(*net.TCPAddr).Port, Fingerprint: fp}}
		folder := filepath.Join(t.TempDir(), "Tài liệu")
		if err = os.Mkdir(folder, 0700); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"rỗng", "one.txt"} {
			var b []byte
			if name == "one.txt" {
				b = []byte("hello")
			}
			if err = os.WriteFile(filepath.Join(folder, name), b, 0600); err != nil {
				t.Fatal(err)
			}
		}
		done := make(chan error, 1)
		go func() { done <- sender.send(p, []string{folder}, tc.pin) }()
		end := time.Now().Add(5 * time.Second)
		for receiverState.snapshot().Phase != "pending" && time.Now().Before(end) {
			time.Sleep(time.Millisecond * 10)
		}
		if receiverState.snapshot().Phase != "pending" {
			t.Fatal("no request")
		}
		if _, err = os.Stat(dest); !os.IsNotExist(err) {
			t.Fatal("wrote before approval")
		}
		if receiverState.snapshot().PINRequired != (tc.pin != "") {
			t.Fatal("wrong PIN requirement")
		}
		receiverState.answer <- command{Action: tc.action, PIN: tc.input}
		err = <-done
		st := receiverState.snapshot()
		if accept {
			if err != nil || st.Phase != "done" || st.Bytes != 5 || st.Total != 5 || st.Index != 2 {
				t.Fatalf("transfer %v %+v", err, st)
			}
			if sent := sender.report(); sent.Count != 2 || len(sent.Names) != 0 {
				t.Fatal("expected a file count without placeholder names")
			}
			b, err := os.ReadFile(filepath.Join(st.Destination, "Tài liệu", "one.txt"))
			if err != nil || string(b) != "hello" {
				t.Fatal("wrong data")
			}
			if fi, err := os.Stat(filepath.Join(st.Destination, "Tài liệu", "rỗng")); err != nil || fi.Size() != 0 {
				t.Fatal("empty file")
			}
		} else if err == nil || (st.Phase != "declined" && st.Phase != "wrongPin") || st.Bytes != 0 {
			t.Fatal("reject ignored")
		}
		if !accept {
			if _, err = os.Stat(dest); !os.IsNotExist(err) {
				t.Fatal("created unapproved destination")
			}
		}
		sender.cancel()
		receiverState.cancel()
		server.Close()
	}
}
func TestRejectUnapprovedUpload(t *testing.T) {
	s := start()
	defer s.cancel()
	r := &receiver{s: s, base: t.TempDir()}
	for _, host := range []string{"192.168.1.5:1234", "203.0.113.1:4567"} {
		q := httptest.NewRequest("POST", prefix+"upload?fileId=0", nil)
		q.RemoteAddr = host
		w := httptest.NewRecorder()
		r.ServeHTTP(w, q)
		if w.Code != 403 {
			t.Fatal("unapproved write")
		}
	}
}

func TestRejectNonLanDiscovery(t *testing.T) {
	for _, address := range []string{"127.0.0.1", "8.8.8.8", "example.com", "::1", "bad"} {
		if _, err := scan(t.Context(), address); err == nil {
			t.Fatal(address)
		}
	}
}

func TestLocalAlias(t *testing.T) {
	for _, name := range []string{"", "  ", "bad\nname", "x\u202eexe", "123456789012345678901234567890123"} {
		if validAlias(name) {
			t.Errorf("accepted %q", name)
		}
	}
	if !validAlias("Laptop của Tân 🏠") {
		t.Fatal("valid alias rejected")
	}
}

func TestWiFiDiscoveryRoute(t *testing.T) {
	for _, tc := range []struct{ network, ip, broadcast string }{
		{"192.168.10.103/24", "192.168.10.103", "192.168.10.255"},
		{"10.2.5.22/23", "10.2.5.22", "10.2.5.255"},
		{"172.16.0.1/32", "172.16.0.1", "<nil>"},
		{"8.8.8.8/24", "<nil>", "<nil>"}, {"::1/64", "<nil>", "<nil>"}, {"", "<nil>", "<nil>"},
	} {
		t.Setenv("RFILE_WIFI", tc.network)
		ip, b := wifiRoute()
		if ip.String() != tc.ip || b.String() != tc.broadcast {
			t.Fatalf("route %s: %v %v", tc.network, ip, b)
		}
	}
}
