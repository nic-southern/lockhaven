package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/lab"
)

type client struct {
	t *testing.T
	*core
	mu      sync.Mutex
	replies map[int64]chan reply
	next    int64
	output  map[int64]*bytes.Buffer
	ended   chan int64
	frames  chan int64
}

func newClient(t *testing.T) *client {
	c := &client{
		t: t, replies: map[int64]chan reply{}, output: map[int64]*bytes.Buffer{},
		ended: make(chan int64, 8), frames: make(chan int64, 4096),
	}
	c.core = newCore(t.TempDir(), func(kind int, id int64, data []byte) {
		switch kind {
		case eventReply:
			var out reply
			_ = json.Unmarshal(data, &out)
			c.mu.Lock()
			c.replies[id] <- out
			c.mu.Unlock()
		case eventOutput:
			c.mu.Lock()
			if c.output[id] == nil {
				c.output[id] = new(bytes.Buffer)
			}
			c.output[id].Write(data)
			c.mu.Unlock()
			if s := c.shell(id); s != nil {
				s.Read(len(data))
			}
		case eventFrame:
			c.frames <- id
		case eventEnded:
			c.ended <- id
		}
	})
	t.Cleanup(c.tunnelDown)
	return c
}

func (c *client) ask(in request) reply {
	c.t.Helper()
	wait := make(chan reply, 1)
	c.mu.Lock()
	c.next++
	id := c.next
	c.replies[id] = wait
	c.mu.Unlock()
	data, _ := json.Marshal(in)
	go c.handle(id, data)
	select {
	case out := <-wait:
		return out
	case <-time.After(40 * time.Second):
		c.t.Fatalf("no reply to %s", in.Do)
		return reply{}
	}
}

func (c *client) must(in request) reply {
	c.t.Helper()
	out := c.ask(in)
	if out.Error != "" {
		c.t.Fatalf("%s: %s", in.Do, out.Error)
	}
	return out
}

func (c *client) waitFor(id int64, text string) {
	c.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		found := c.output[id] != nil && strings.Contains(c.output[id].String(), text)
		c.mu.Unlock()
		if found {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	c.t.Fatalf("terminal never showed %q", text)
}

func newSigner(t *testing.T) ssh.Signer {
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	return signer
}

// serveSSH is a device that trusts ca and echoes what is typed.
func serveSSH(t *testing.T, ca ssh.PublicKey, host ssh.Signer) string {
	checker := &ssh.CertChecker{IsUserAuthority: func(k ssh.PublicKey) bool {
		return bytes.Equal(k.Marshal(), ca.Marshal())
	}}
	config := &ssh.ServerConfig{
		PublicKeyCallback: checker.Authenticate,
		PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
			if string(p) == "opensesame" {
				return nil, nil
			}
			return nil, fmt.Errorf("no")
		},
	}
	config.AddHostKey(host)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				_, channels, requests, err := ssh.NewServerConn(conn, config)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(requests)
				for next := range channels {
					channel, requests, _ := next.Accept()
					go func() {
						for r := range requests {
							if r.Type == "window-change" {
								_, _ = fmt.Fprintf(channel, "size %d", r.Payload[3])
							}
							if r.WantReply {
								_ = r.Reply(true, nil)
							}
						}
					}()
					go func() {
						_, _ = channel.Write([]byte("ready$ "))
						buffer := make([]byte, 1024)
						for {
							n, err := channel.Read(buffer)
							if err != nil {
								return
							}
							typed := string(buffer[:n])
							if typed == "flood" {
								_, _ = channel.Write(bytes.Repeat([]byte("x"), 8<<20))
								typed = "drained"
							}
							if typed == "exit" {
								_, _ = channel.SendRequest("exit-status", false, []byte{0, 0, 0, 3})
								_ = channel.Close()
								return
							}
							_, _ = channel.Write([]byte("[" + typed + "]"))
						}
					}()
				}
			}()
		}
	}()
	return listener.Addr().String()
}

func startLab(t *testing.T) *lab.Lab {
	l, err := lab.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(l.Close)
	return l
}

func TestCertificateLoginThroughTheTunnel(t *testing.T) {
	ca := newSigner(t)
	l := startLab(t)
	target := serveSSH(t, ca.PublicKey(), newSigner(t))
	c := newClient(t)
	c.must(request{Do: "tunnel.up", Config: l.ClientConfig})

	line := c.must(request{Do: "shell.key", Session: 100}).Value.(string)
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(line))
	if err != nil {
		t.Fatal(err)
	}
	cert := &ssh.Certificate{
		Key: public, CertType: ssh.UserCert, ValidPrincipals: []string{"tech"},
		ValidBefore: uint64(time.Now().Add(time.Minute).Unix()),
	}
	if err := cert.SignCert(rand.Reader, ca); err != nil {
		t.Fatal(err)
	}

	if err := l.Serve(22, target); err != nil {
		t.Fatal(err)
	}
	// The hub opens the port a moment after the app starts trying.
	time.AfterFunc(time.Second, func() { l.Open(22) })
	used := c.must(request{
		Do: "shell.open", Session: 100, DeviceID: "a", Address: lab.DeviceAddress, Port: 22,
		User: "tech", Certificates: []string{string(ssh.MarshalAuthorizedKey(cert))}, Columns: 80, Rows: 24,
	}).Value
	if fmt.Sprint(used) != "map[method:certificate]" {
		t.Fatalf("signed in with %v", used)
	}
	c.waitFor(100, "ready$ ")
	_ = c.shell(100).Write([]byte("hello"))
	c.waitFor(100, "[hello]")
	c.shell(100).Resize(120, 40)
	c.waitFor(100, "size 120")
	_ = c.shell(100).Write([]byte("flood"))
	c.waitFor(100, "[drained]")

	// A cut-off session goes silent, and the app still has to be able to close.
	l.Shut(22)
	c.close(100)
	select {
	case id := <-c.ended:
		if id != 100 {
			t.Fatalf("ended %d", id)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the terminal could not be closed after the session was cut off")
	}
}

func TestLoginFailuresAndHostKeys(t *testing.T) {
	ca := newSigner(t)
	l := startLab(t)
	first, second := serveSSH(t, ca.PublicKey(), newSigner(t)), serveSSH(t, ca.PublicKey(), newSigner(t))
	c := newClient(t)
	// Not the agents of whoever runs this test.
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_RUNTIME_DIR", "")
	t.Setenv("SSH_AUTH_SOCK", "")
	open := request{
		Do: "shell.open", Session: 1, DeviceID: "a", Address: lab.DeviceAddress, Port: 22,
		User: "tech", Password: "wrong", Columns: 80, Rows: 24,
	}
	if out := c.ask(open); out.Error != errNoTunnel.Error() {
		t.Fatalf("without a tunnel: %+v", out)
	}
	c.must(request{Do: "tunnel.up", Config: l.ClientConfig})
	if err := l.Serve(22, first); err != nil {
		t.Fatal(err)
	}
	l.Open(22)
	if out := c.ask(open); out.Code != "login" {
		t.Fatalf("wrong password: %+v", out)
	}
	open.Password = ""
	if out := c.ask(open); out.Code != "no_keys" {
		t.Fatalf("nothing to sign in with: %+v", out)
	}
	open.Password = "opensesame"
	c.must(open)
	c.waitFor(1, "ready$ ")
	_ = c.shell(1).Write([]byte("exit"))
	<-c.ended

	if err := l.Serve(22, second); err != nil {
		t.Fatal(err)
	}
	open.Session = 2
	if out := c.ask(open); out.Code != "host_changed" {
		t.Fatalf("changed host key: %+v", out)
	}
	c.must(request{Do: "shell.forget", DeviceID: "a"})
	c.must(open)

	if out := c.ask(request{Do: "shell.open", Session: 3, Address: "192.0.2.1", Port: 22}); out.Error == "" {
		t.Fatal("an address outside the tunnel was dialed")
	}
	info, err := os.Stat(c.dataDir + "/known_devices.json")
	if err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("saved keys: %v %v", info, err)
	}
}

// A picture that arrives at once must still be readable when the app hears
// about it: a still screen never sends another.
func TestFirstPictureIsNotLost(t *testing.T) {
	if _, err := exec.LookPath("Xtigervnc"); err != nil {
		t.Skip("Xtigervnc is not installed")
	}
	server := exec.Command("Xtigervnc", ":89", "-geometry", "320x200", "-depth", "24",
		"-rfbport", "5989", "-SecurityTypes", "None", "-localhost")
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Process.Kill(); _ = server.Wait() })
	l := startLab(t)
	if err := l.Serve(5900, "127.0.0.1:5989"); err != nil {
		t.Fatal(err)
	}
	l.Open(5900)
	c := newClient(t)
	c.must(request{Do: "tunnel.up", Config: l.ClientConfig})
	// A busy computer can take seconds to start the VNC server.
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		conn, err := net.Dial("tcp", "127.0.0.1:5989")
		if err == nil {
			_ = conn.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the VNC server did not start: %v", err)
		}
	}
	found := make(chan bool, 1024)
	forward := c.event
	c.event = func(kind int, id int64, data []byte) {
		if kind == eventFrame {
			found <- c.screen(id) != nil
			return
		}
		forward(kind, id, data)
	}
	for id := int64(1); id <= 20; id++ {
		c.must(request{Do: "screen.open", Session: id, Address: lab.DeviceAddress, Port: 5900})
		if !<-found {
			t.Fatal("the picture arrived before the screen was ready")
		}
		c.close(id)
		<-c.ended
	}
}
