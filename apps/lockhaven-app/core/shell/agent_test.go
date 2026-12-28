package shell

import (
	"crypto/ed25519"
	"crypto/rand"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"golang.org/x/crypto/ssh/agent"
)

func serveAgent(t *testing.T, socket string, names ...string) {
	t.Helper()
	keys := agent.NewKeyring()
	for _, name := range names {
		_, private, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		if err := keys.Add(agent.AddedKey{PrivateKey: private, Comment: name}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(socket), 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			c, err := listener.Accept()
			if err != nil {
				return
			}
			go func() { _ = agent.ServeAgent(keys, c) }()
		}
	}()
}

func TestAgentIsFoundWithoutTheShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("agents use a named pipe there")
	}
	// Socket paths have a short limit, so not t.TempDir().
	folder, err := os.MkdirTemp("", "lh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(folder) })
	home, run := filepath.Join(folder, "h"), filepath.Join(folder, "r")
	t.Setenv("HOME", home)
	t.Setenv("XDG_RUNTIME_DIR", run)
	t.Setenv("SSH_AUTH_SOCK", "")

	used := func() string {
		var used Used
		signers, done := Login{UseAgent: true}.keys(&used)
		defer done()
		if len(signers) == 0 {
			return ""
		}
		if _, err := signers[0].Sign(rand.Reader, []byte("x")); err != nil {
			t.Fatal(err)
		}
		return used.Key
	}
	if got := used(); got != "" {
		t.Fatalf("found %q without an agent", got)
	}
	// An agent without keys must not hide the one that has them.
	serveAgent(t, filepath.Join(run, "ssh-agent.socket"))
	serveAgent(t, filepath.Join(home, ".ssh", "agent", "s.abc"), "desktop")
	if got := used(); got != "desktop" {
		t.Fatalf("used %q", got)
	}
	// Nor may one that takes the call and stays silent.
	silent, err := net.Listen("unix", filepath.Join(run, "ssh-agent"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = silent.Close() }()
	if got := used(); got != "desktop" {
		t.Fatalf("used %q after a silent agent", got)
	}
	serveAgent(t, filepath.Join(folder, "own"), "own")
	t.Setenv("SSH_AUTH_SOCK", filepath.Join(folder, "own"))
	if got := used(); got != "own" {
		t.Fatalf("used %q", got)
	}
}
