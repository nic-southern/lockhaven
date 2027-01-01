// Package screen shares the picture on this device's own display. It is
// reachable at the device's tunnel address with a password that Hub keeps, or
// only from the device itself, where the SSH login takes the password's place.
package screen

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"io"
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
	passwordLength = 8
	letters        = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
	checkEvery     = 3 * time.Second
	askTimeout     = 3 * time.Second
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
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(letters))))
		if err != nil {
			return "", err
		}
		out[i] = letters[n.Int64()]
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

// NeedsNoPassword asks the server on this device whether it lets people in
// without a password. It may be one that something else installed.
func NeedsNoPassword() bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(Port)), askTimeout)
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(askTimeout))
	return offersNoPassword(conn)
}

// offersNoPassword reads which ways to sign in a server offers, and stops
// there. See RFC 6143, sections 7.1.1 and 7.1.2.
func offersNoPassword(server io.ReadWriter) bool {
	const none = 1
	var version [12]byte
	if _, err := io.ReadFull(server, version[:]); err != nil {
		return false
	}
	var major, minor int
	if _, err := fmt.Sscanf(string(version[:]), "RFB %03d.%03d\n", &major, &minor); err != nil {
		return false
	}
	if major == 3 && minor < 7 {
		if _, err := io.WriteString(server, "RFB 003.003\n"); err != nil {
			return false
		}
		var choice [4]byte
		_, err := io.ReadFull(server, choice[:])
		return err == nil && binary.BigEndian.Uint32(choice[:]) == none
	}
	if _, err := io.WriteString(server, "RFB 003.008\n"); err != nil {
		return false
	}
	var count [1]byte
	if _, err := io.ReadFull(server, count[:]); err != nil || count[0] == 0 {
		return false
	}
	offered := make([]byte, count[0])
	_, err := io.ReadFull(server, offered)
	return err == nil && bytes.IndexByte(offered, none) >= 0
}

// LocalOnly reports a server that only this device itself can reach.
func LocalOnly() bool {
	listening := proc.RunDefault("ss", "-ltnH").Stdout
	return served(listening, true) && !servedByOthers(listening)
}

// servedByOthers reports a server on the port that other computers can reach.
func servedByOthers(listening string) bool { return served(listening, false) }

func served(listening string, loopback bool) bool {
	for _, line := range strings.Split(listening, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		host, port, err := net.SplitHostPort(fields[3])
		if err != nil || port != strconv.Itoa(Port) {
			continue
		}
		ip := net.ParseIP(host)
		if (ip != nil && ip.IsLoopback()) == loopback {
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

// serverArgs shares a display at address, or without a password on the device
// itself when address is empty.
func serverArgs(d display, address string) []string {
	args := []string{
		"-display", d.name,
		// Both are needed: with either one alone, some versions still listen on
		// every IPv6 address, whatever -listen says.
		"-noipv6", "-rfbportv6", "-1",
		"-rfbport", strconv.Itoa(Port),
		"-forever", "-shared", "-nolookup", "-noxdamage", "-quiet",
	}
	if address == "" {
		args = append(args, "-listen", "127.0.0.1", "-allow", "127.0.0.1", "-nopw")
	} else {
		args = append(args, "-listen", address, "-passwdfile", passwordFile())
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

// listenAddress is empty when the screen stays on the device.
func listenAddress() (string, error) {
	state, _, err := config.Load()
	if err != nil {
		return "", fmt.Errorf("This device is not enrolled yet.")
	}
	if state.ScreenLocal {
		return "", nil
	}
	address, _, _ := strings.Cut(state.VpnIPv4, "/")
	if ip := net.ParseIP(address); ip == nil {
		return "", fmt.Errorf("This device has no tunnel address.")
	}
	return address, nil
}

// relay also offers the screen on the device itself, which is where SSH logins
// look for it. The screen still asks for its password.
func relay(listener net.Listener, address string) {
	for {
		in, err := listener.Accept()
		if err != nil {
			return
		}
		go func() {
			defer in.Close()
			out, err := net.DialTimeout("tcp", address, 5*time.Second)
			if err != nil {
				return
			}
			defer out.Close()
			go func() {
				_, _ = io.Copy(out, in)
				_ = out.Close()
			}()
			_, _ = io.Copy(in, out)
		}()
	}
}

func shareOnce() error {
	address, err := listenAddress()
	if err != nil {
		return err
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
	if address != "" {
		port := strconv.Itoa(Port)
		if listener, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", port)); err == nil {
			defer listener.Close()
			go relay(listener, net.JoinHostPort(address, port))
		}
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	for {
		select {
		case err := <-ended:
			return err
		case <-time.After(checkEvery):
			if address == "" && servedByOthers(proc.RunDefault("ss", "-ltnH").Stdout) {
				_ = cmd.Process.Kill()
				<-ended
				return fmt.Errorf("The screen was stopped because other computers could reach it without a password.")
			}
			moved := false
			if now, err := listenAddress(); err == nil {
				moved = now != address
			}
			if next, ok := findDisplay(); !ok || next != current || moved {
				_ = cmd.Process.Kill()
				<-ended
				return nil
			}
		}
	}
}
