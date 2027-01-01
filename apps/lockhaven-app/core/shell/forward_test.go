package shell

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// serveScreen is an SSH server for one login. It passes on connections to
// 127.0.0.1:5900, which it answers itself, and refuses everything else.
func serveScreen(t *testing.T, authority ssh.PublicKey) net.Conn {
	t.Helper()
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	hostKey, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	checker := &ssh.CertChecker{IsUserAuthority: func(key ssh.PublicKey) bool {
		return string(key.Marshal()) == string(authority.Marshal())
	}}
	config := &ssh.ServerConfig{PublicKeyCallback: checker.Authenticate}
	config.AddHostKey(hostKey)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		_, channels, requests, err := ssh.NewServerConn(conn, config)
		if err != nil {
			_ = conn.Close()
			return
		}
		go ssh.DiscardRequests(requests)
		for channel := range channels {
			var target struct {
				Host   string
				Port   uint32
				Origin string
				From   uint32
			}
			_ = ssh.Unmarshal(channel.ExtraData(), &target)
			if channel.ChannelType() != "direct-tcpip" || target.Host != "127.0.0.1" || target.Port != 5900 {
				_ = channel.Reject(ssh.Prohibited, "no")
				continue
			}
			stream, requests, err := channel.Accept()
			if err != nil {
				return
			}
			go ssh.DiscardRequests(requests)
			_, _ = io.WriteString(stream, "RFB 003.008\n")
		}
	}()
	client, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestForwardReachesTheScreen(t *testing.T) {
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	authority, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	key, err := NewKey()
	if err != nil {
		t.Fatal(err)
	}
	line, _ := key.Public()
	public, _, _, _, err := ssh.ParseAuthorizedKey([]byte(line))
	if err != nil {
		t.Fatal(err)
	}
	cert := &ssh.Certificate{
		Key: public, CertType: ssh.UserCert, ValidPrincipals: []string{"root"},
		ValidBefore: ssh.CertTimeInfinity,
	}
	if err := cert.SignCert(rand.Reader, authority); err != nil {
		t.Fatal(err)
	}
	hosts := NewKnownHosts(filepath.Join(t.TempDir(), "known.json"), "device")
	login := Login{User: "root", Key: key, Certificates: []string{string(ssh.MarshalAuthorizedKey(cert))}}
	open := func(login Login, target string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// Each server has its own key, which is fine for a new device only.
		_ = hosts.Forget()
		return Forward(ctx, serveScreen(t, authority.PublicKey()), "device", login, hosts, target)
	}

	conn, err := open(login, "127.0.0.1:5900")
	if err != nil {
		t.Fatal(err)
	}
	greeting := make([]byte, 12)
	if _, err := io.ReadFull(conn, greeting); err != nil || string(greeting) != "RFB 003.008\n" {
		t.Fatalf("%q, %v", greeting, err)
	}
	_ = conn.Close()

	if _, err := open(login, "127.0.0.1:22"); !errors.Is(err, ErrForward) {
		t.Fatalf("another port: %v", err)
	}
	login.User = "tech"
	if _, err := open(login, "127.0.0.1:5900"); !errors.Is(err, ErrNoKeys) {
		t.Fatalf("another account: %v", err)
	}
}
