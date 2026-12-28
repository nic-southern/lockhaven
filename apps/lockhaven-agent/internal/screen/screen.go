// Package screen shares the picture on this device's own display. It is only
// reachable at the device's tunnel address and only with a password that Hub
// keeps.
package screen

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/config"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/proc"
)

const (
	Port = 5900
	unit = "lockhaven-screen.service"
	// Passwords in this protocol stop counting after eight characters.
	passwordLength   = 8
	passwordAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
	checkEvery       = 3 * time.Second
)

func passwordFile() string {
	return filepath.Join(config.DefaultStateDir(), "screen-password")
}

// Offer is what this device can share right now.
type Offer struct {
	Available bool
	// Password is empty when a server that was already here keeps its own and
	// it isn't known.
	Password string
	// Note tells someone at the device why there is nothing to share.
	Note string
	own  bool
}

// Prepare looks at the device without changing it.
func Prepare() Offer {
	if servedByOthers(proc.RunDefault("ss", "-ltnH").Stdout) && !ownServer() {
		return Offer{Available: true, Password: knownPassword()}
	}
	if _, err := exec.LookPath("x11vnc"); err != nil {
		return Offer{Note: "not available, x11vnc is not installed"}
	}
	if _, ok := findDisplay(); !ok {
		if wayland, _ := filepath.Glob("/run/user/*/wayland-*"); len(wayland) > 0 {
			return Offer{Note: "not available on this desktop. Sign out, choose an X11 session, and sign in again"}
		}
		return Offer{Note: "not available, no desktop is running"}
	}
	password, err := newPassword()
	if err != nil {
		return Offer{Note: "not available"}
	}
	return Offer{Available: true, Password: password, own: true}
}

// Accept starts sharing with the password Hub was given.
func (o Offer) Accept() error {
	if !o.Available || !o.own {
		return nil
	}
	if err := os.WriteFile(passwordFile(), []byte(o.Password+"\n"), 0o600); err != nil {
		return err
	}
	if proc.RunDefault("systemctl", "enable", unit).Code != 0 ||
		proc.RunDefault("systemctl", "restart", unit).Code != 0 {
		return fmt.Errorf("Screen sharing could not be started.")
	}
	return nil
}

// Describe is the state after joining, for the person at the device.
func Describe() string {
	if servedByOthers(proc.RunDefault("ss", "-ltnH").Stdout) {
		return "ready"
	}
	if _, err := os.Stat(passwordFile()); err == nil {
		return "waiting for the desktop"
	}
	return "not set up"
}

func ownServer() bool {
	_, err := os.Stat(passwordFile())
	return err == nil && proc.RunDefault("systemctl", "is-active", "--quiet", unit).Code == 0
}

func newPassword() (string, error) {
	out := make([]byte, passwordLength)
	for i := range out {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(passwordAlphabet))))
		if err != nil {
			return "", err
		}
		out[i] = passwordAlphabet[n.Int64()]
	}
	return string(out), nil
}

func knownPassword() string {
	path := os.Getenv("LOCKHAVEN_VNC_PASSWORD_FILE")
	if path == "" {
		path = "/etc/manatee/vnc.password.txt"
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// servedByOthers reports a server on the port that other computers can reach.
func servedByOthers(listening string) bool {
	for _, line := range strings.Split(listening, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		host, port, err := net.SplitHostPort(fields[3])
		if err != nil || port != strconv.Itoa(Port) {
			continue
		}
		if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
			return true
		}
	}
	return false
}

type display struct {
	name string
	auth string
	vt   string
	pid  int
}

// displayFrom reads a server's command line. Servers that don't own a real
// screen are skipped.
func displayFrom(number string, pid int, cmdline string) (display, bool) {
	args := strings.Split(strings.TrimRight(cmdline, "\x00"), "\x00")
	switch filepath.Base(args[0]) {
	case "Xorg", "X", "Xorg.bin", "Xvfb":
	default:
		return display{}, false
	}
	found := display{name: ":" + number, pid: pid}
	for i, arg := range args[1:] {
		if arg == "-auth" && i+2 < len(args) {
			found.auth = args[i+2]
		}
		if vt, ok := strings.CutPrefix(arg, "vt"); ok {
			found.vt = strings.TrimLeft(vt, "0")
		}
	}
	return found, true
}

// pickDisplay prefers the one on screen, then the one started last.
func pickDisplay(displays []display, activeVT string) (display, bool) {
	var best display
	for _, candidate := range displays {
		if activeVT != "" && candidate.vt == activeVT {
			return candidate, true
		}
		if candidate.pid > best.pid {
			best = candidate
		}
	}
	return best, best.pid != 0
}

func findDisplay() (display, bool) {
	locks, _ := filepath.Glob("/tmp/.X*-lock")
	var displays []display
	for _, lock := range locks {
		raw, err := os.ReadFile(lock)
		if err != nil {
			continue
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
		if err != nil {
			continue
		}
		cmdline, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
		if err != nil {
			continue
		}
		number := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(lock), ".X"), "-lock")
		if found, ok := displayFrom(number, pid, string(cmdline)); ok {
			displays = append(displays, found)
		}
	}
	active, _ := os.ReadFile("/sys/class/tty/tty0/active")
	return pickDisplay(displays, strings.TrimPrefix(strings.TrimSpace(string(active)), "tty"))
}

func serverArgs(d display, address string) []string {
	args := []string{
		"-display", d.name,
		"-listen", address, "-no6",
		"-rfbport", strconv.Itoa(Port),
		"-passwdfile", passwordFile(),
		"-forever", "-shared", "-nolookup", "-noxdamage", "-quiet",
	}
	if d.auth != "" {
		args = append(args, "-auth", d.auth)
	}
	return args
}

// Run shares the current display and follows it when someone signs in or out.
// It ends only when the service is stopped.
func Run() error {
	for {
		if err := shareOnce(); err != nil {
			fmt.Fprintln(os.Stderr, err.Error())
		}
		time.Sleep(checkEvery)
	}
}

func shareOnce() error {
	state, _, err := config.Load()
	if err != nil {
		return fmt.Errorf("This device is not enrolled yet.")
	}
	address, _, _ := strings.Cut(state.VpnIPv4, "/")
	if ip := net.ParseIP(address); ip == nil {
		return fmt.Errorf("This device has no tunnel address.")
	}
	current, ok := findDisplay()
	if !ok {
		return nil
	}
	// Arguments come from local settings and do not go through a shell.
	// nosemgrep: go.lang.security.audit.dangerous-exec-command.dangerous-exec-command
	cmd := exec.Command("x11vnc", serverArgs(current, address)...)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	for {
		select {
		case err := <-ended:
			return err
		case <-time.After(checkEvery):
			if next, ok := findDisplay(); !ok || next != current {
				_ = cmd.Process.Kill()
				<-ended
				return nil
			}
		}
	}
}
