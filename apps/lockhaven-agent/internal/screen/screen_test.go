package screen

import (
	"strings"
	"testing"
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
	if !strings.Contains(local, "-listen 127.0.0.1 -nopw") || strings.Contains(local, "-passwdfile") {
		t.Errorf("local: %s", local)
	}
	// Anything the network can reach keeps its password.
	shared := strings.Join(serverArgs(display{name: ":0"}, "10.80.0.9"), " ")
	if !strings.Contains(shared, "-listen 10.80.0.9 -passwdfile") || strings.Contains(shared, "-nopw") {
		t.Errorf("shared: %s", shared)
	}
}
