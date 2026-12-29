package update

import (
	"bufio"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

// fakePortal answers like Flatpak's portal. Each update takes the next answer.
type fakePortal struct {
	bus     *dbus.Conn
	answers chan func(p *fakePortal) *dbus.Error
}

const monitorPath = dbus.ObjectPath("/org/freedesktop/portal/Flatpak/update_monitor/1")

func (p *fakePortal) CreateUpdateMonitor(map[string]dbus.Variant) (dbus.ObjectPath, *dbus.Error) {
	return monitorPath, nil
}

func (p *fakePortal) Update(string, map[string]dbus.Variant) *dbus.Error {
	return (<-p.answers)(p)
}

func (p *fakePortal) send(name string, info map[string]any) {
	values := map[string]dbus.Variant{}
	for key, value := range info {
		values[key] = dbus.MakeVariant(value)
	}
	_ = p.bus.Emit(monitorPath, monitor+"."+name, values)
}

func progress(status uint32, failure string) func(*fakePortal) *dbus.Error {
	return func(p *fakePortal) *dbus.Error {
		p.send("Progress", map[string]any{"status": status, "error": failure})
		return nil
	}
}

func refuse(name string) func(*fakePortal) *dbus.Error {
	return func(*fakePortal) *dbus.Error { return dbus.NewError(name, nil) }
}

func startBus(t *testing.T) func() *dbus.Conn {
	t.Helper()
	daemon, err := exec.LookPath("dbus-daemon")
	if err != nil {
		t.Skip("dbus-daemon is missing")
	}
	cmd := exec.Command(daemon, "--session", "--nofork", "--print-address")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	address, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return func() *dbus.Conn {
		conn, err := dbus.Connect(strings.TrimSpace(address))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		return conn
	}
}

func TestWait(t *testing.T) {
	const (
		notSupported = "org.freedesktop.DBus.Error.NotSupported"
		denied       = "org.freedesktop.DBus.Error.AccessDenied"
	)
	newer := map[string]any{"running-commit": "a", "local-commit": "a", "remote-commit": "b"}
	for _, test := range []struct {
		name    string
		found   map[string]any
		answers []func(*fakePortal) *dbus.Error
		want    string
	}{
		{"installs", newer, []func(*fakePortal) *dbus.Error{progress(statusDone, "")}, Installed},
		{"was installed by something else",
			map[string]any{"running-commit": "a", "local-commit": "b", "remote-commit": "b"}, nil, Installed},
		{"tries again after a failure", newer, []func(*fakePortal) *dbus.Error{
			progress(statusFailed, "org.freedesktop.DBus.Error.Failed"),
			refuse("org.freedesktop.DBus.Error.Failed"),
			progress(statusDone, ""),
		}, Installed},
		{"needs more permissions", newer,
			[]func(*fakePortal) *dbus.Error{progress(statusFailed, notSupported)}, ByHand},
		{"needs more permissions, said at once", newer,
			[]func(*fakePortal) *dbus.Error{refuse(notSupported)}, ByHand},
		{"was forbidden", newer, []func(*fakePortal) *dbus.Error{refuse(denied)}, Off},
	} {
		t.Run(test.name, func(t *testing.T) {
			connect := startBus(t)
			fake := &fakePortal{bus: connect(), answers: make(chan func(*fakePortal) *dbus.Error, 8)}
			for _, answer := range test.answers {
				fake.answers <- answer
			}
			if err := fake.bus.Export(fake, portalPath, portal); err != nil {
				t.Fatal(err)
			}
			if err := fake.bus.Export(fake, monitorPath, monitor); err != nil {
				t.Fatal(err)
			}
			if _, err := fake.bus.RequestName(portal, dbus.NameFlagDoNotQueue); err != nil {
				t.Fatal(err)
			}
			type result struct {
				got string
				err error
			}
			done := make(chan result, 1)
			client := connect()
			go func() {
				got, err := wait(client, 10*time.Millisecond)
				done <- result{got, err}
			}()
			time.Sleep(200 * time.Millisecond)
			fake.send("UpdateAvailable", test.found)
			select {
			case r := <-done:
				if r.err != nil || r.got != test.want {
					t.Fatalf("got %q, %v; want %q", r.got, r.err, test.want)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("still waiting")
			}
		})
	}
}
