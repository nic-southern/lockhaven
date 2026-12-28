// Package update installs new versions of the app when it runs as a Flatpak.
// The system does the work and checks the signature; the app only asks for it
// through Flatpak's portal. The person is asked once whether the app may.
package update

import (
	"errors"
	"os"
	"time"

	"github.com/godbus/dbus/v5"
)

const (
	portal     = "org.freedesktop.portal.Flatpak"
	portalPath = dbus.ObjectPath("/org/freedesktop/portal/Flatpak")
	monitor    = portal + ".UpdateMonitor"

	// How long to wait after an update that failed, such as without a network.
	retryAfter = 30 * time.Minute

	statusEmpty  = 1
	statusDone   = 2
	statusFailed = 3

	spawnLatest = 2
)

// Outcomes of Wait.
const (
	// Installed means that the next start uses a newer version.
	Installed = "installed"
	// ByHand means that a newer version wants more permissions, which only the
	// person can give, in their software app or with `flatpak update`.
	ByHand = "by_hand"
	// Off means that the app isn't a Flatpak or may not update itself.
	Off = "off"
)

// Wait returns when a newer version is installed, or when none ever will be.
func Wait() (string, error) {
	if _, err := os.Stat("/.flatpak-info"); err != nil {
		return Off, nil
	}
	bus, err := dbus.ConnectSessionBus()
	if err != nil {
		return "", err
	}
	defer func() { _ = bus.Close() }()
	return wait(bus, retryAfter)
}

func wait(bus *dbus.Conn, retryAfter time.Duration) (string, error) {
	signals := make(chan *dbus.Signal, 64)
	bus.Signal(signals)
	if err := bus.AddMatchSignal(dbus.WithMatchInterface(monitor)); err != nil {
		return "", err
	}
	var path dbus.ObjectPath
	err := bus.Object(portal, portalPath).
		Call(portal+".CreateUpdateMonitor", 0, map[string]dbus.Variant{}).Store(&path)
	if err != nil {
		return "", err
	}
	object := bus.Object(portal, path)

	var retry <-chan time.Time
	install := func() (stop string) {
		retry = nil
		err := object.Call(monitor+".Update", 0, "", map[string]dbus.Variant{}).Err
		var failed dbus.Error
		if errors.As(err, &failed) {
			switch failed.Name {
			case "org.freedesktop.DBus.Error.NotSupported":
				return ByHand
			case "org.freedesktop.DBus.Error.AccessDenied":
				return Off
			}
		}
		if err != nil {
			retry = time.After(retryAfter)
		}
		return ""
	}
	for {
		select {
		case <-retry:
			if stop := install(); stop != "" {
				return stop, nil
			}
		case signal, ok := <-signals:
			if !ok {
				return "", errors.New("the session bus went away")
			}
			if signal.Path != path || len(signal.Body) == 0 {
				continue
			}
			info, _ := signal.Body[0].(map[string]dbus.Variant)
			switch signal.Name {
			case monitor + ".UpdateAvailable":
				if local := text(info["local-commit"]); local != "" &&
					local == text(info["remote-commit"]) && local != text(info["running-commit"]) {
					return Installed, nil
				}
				if stop := install(); stop != "" {
					return stop, nil
				}
			case monitor + ".Progress":
				status, _ := info["status"].Value().(uint32)
				switch status {
				case statusDone:
					return Installed, nil
				case statusFailed:
					if text(info["error"]) == "org.freedesktop.DBus.Error.NotSupported" {
						return ByHand, nil
					}
					retry = time.After(retryAfter)
				case statusEmpty:
				}
			}
		}
	}
}

func text(value dbus.Variant) string {
	s, _ := value.Value().(string)
	return s
}

// Restart starts the newest installed version once this one had time to close.
func Restart() error {
	bus, err := dbus.ConnectSessionBus()
	if err != nil {
		return err
	}
	defer func() { _ = bus.Close() }()
	return bus.Object(portal, portalPath).Call(portal+".Spawn", 0,
		[]byte("/\x00"),
		[][]byte{[]byte("sh\x00"), []byte("-c\x00"), []byte("sleep 4; exec lockhaven\x00")},
		map[uint32]dbus.UnixFD{}, map[string]string{}, uint32(spawnLatest),
		map[string]dbus.Variant{}).Err
}
