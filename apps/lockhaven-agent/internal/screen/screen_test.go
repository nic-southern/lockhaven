package screen

import (
	"io"
	"net"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/proc"
)

func TestServedByOthers(t *testing.T) {
	line := func(address string) string { return "LISTEN 0 32 " + address + " 0.0.0.0:*\n" }
	for address, want := range map[string]bool{
		"0.0.0.0:5900": true, "[::]:5900": true, "*:5900": true, "10.80.0.9:5900": true,
		"127.0.0.1:5900": false, "[::1]:5900": false, "0.0.0.0:5901": false,
	} {
		if got := servedByOthers(line(address)); got != want {
			t.Errorf("%s: got %v", address, got)
		}
	}
}

func TestDisplayFrom(t *testing.T) {
	cmdline := strings.Join([]string{"/usr/lib/xorg/Xorg", ":0", "-seat", "seat0", "vt07", "-auth", "/run/auth"}, "\x00") + "\x00"
	got, ok := displayFrom("0", 12, cmdline)
	if !ok || got != (display{name: ":0", auth: "/run/auth", vt: "7", pid: 12}) {
		t.Fatalf("got %+v", got)
	}
	if _, ok := displayFrom("0", 12, "/usr/bin/Xwayland\x00:0\x00"); ok {
		t.Fatal("Xwayland has no screen of its own")
	}
}

func TestPickDisplay(t *testing.T) {
	greeter := display{name: ":0", vt: "1", pid: 10}
	session := display{name: ":1", vt: "2", pid: 20}
	if got, _ := pickDisplay([]display{session, greeter}, "1"); got != greeter {
		t.Fatalf("got %+v", got)
	}
	if got, _ := pickDisplay([]display{greeter, session}, ""); got != session {
		t.Fatalf("got %+v", got)
	}
	if _, ok := pickDisplay(nil, "1"); ok {
		t.Fatal("found a display where there is none")
	}
}

func TestScreenStaysOnTheDeviceWithoutAPassword(t *testing.T) {
	local := strings.Join(serverArgs(display{name: ":0"}, ""), " ")
	if !strings.Contains(local, "-listen 127.0.0.1 -allow 127.0.0.1 -nopw") || strings.Contains(local, "-passwdfile") {
		t.Errorf("local: %s", local)
	}
	// Anything the network can reach keeps its password.
	shared := strings.Join(serverArgs(display{name: ":0"}, "10.80.0.9"), " ")
	if !strings.Contains(shared, "-listen 10.80.0.9 -passwdfile") || strings.Contains(shared, "-nopw") {
		t.Errorf("shared: %s", shared)
	}
}

// Runs the real server, because -listen alone doesn't cover IPv6.
func TestScreenWithoutAPasswordIsClosedToTheNetwork(t *testing.T) {
	for _, program := range []string{"Xvfb", "x11vnc", "ss"} {
		if _, err := exec.LookPath(program); err != nil {
			t.Skipf("needs %s", program)
		}
	}
	if served(proc.RunDefault("ss", "-ltnH").Stdout, true) || servedByOthers(proc.RunDefault("ss", "-ltnH").Stdout) {
		t.Skip("port 5900 is in use")
	}
	start := func(program string, args ...string) {
		cmd := exec.Command(program, args...)
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		})
	}
	start("Xvfb", ":97", "-screen", "0", "640x480x24", "-nolisten", "tcp")
	time.Sleep(time.Second)
	start("x11vnc", serverArgs(display{name: ":97"}, "")...)

	deadline := time.Now().Add(15 * time.Second)
	for !NeedsNoPassword() {
		if time.Now().After(deadline) {
			t.Fatal("the screen never opened on the device itself")
		}
		time.Sleep(200 * time.Millisecond)
	}
	if !LocalOnly() {
		t.Errorf("other computers can reach the screen:\n%s", proc.RunDefault("ss", "-ltnH").Stdout)
	}
	if conn, err := net.DialTimeout("tcp", "[::1]:5900", time.Second); err == nil {
		conn.Close()
		t.Error("the screen answers over IPv6")
	}
}

func TestOffersNoPassword(t *testing.T) {
	cases := map[string]struct {
		server string
		want   bool
	}{
		"no password":             {"RFB 003.008\n\x01\x01", true},
		"password":                {"RFB 003.008\n\x01\x02", false},
		"either":                  {"RFB 003.008\n\x02\x02\x01", true},
		"refused":                 {"RFB 003.008\n\x00", false},
		"old, no password":        {"RFB 003.003\n\x00\x00\x00\x01", true},
		"old, password":           {"RFB 003.003\n\x00\x00\x00\x02", false},
		"stops halfway":           {"RFB 003.008\n\x02\x01", false},
		"something else entirely": {"SSH-2.0-OpenSSH_10.0\r\n", false},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			server := struct {
				io.Reader
				io.Writer
			}{strings.NewReader(c.server), io.Discard}
			if got := offersNoPassword(server); got != c.want {
				t.Fatalf("got %v", got)
			}
		})
	}
}
