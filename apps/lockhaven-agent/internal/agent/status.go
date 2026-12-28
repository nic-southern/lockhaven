package agent

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/collect"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/config"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/screen"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/sshcert"
)

const (
	StateWaiting   = "waiting"
	StateJoining   = "joining"
	StateDeclined  = "declined"
	StateOffline   = "offline"
	StateConnected = "connected"
)

// Status is what anyone at the device may see. It never holds a secret.
type Status struct {
	State   string `json:"state"`
	Hub     string `json:"hub"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
	Name    string `json:"name,omitempty"`
	Address string `json:"address,omitempty"`
	SSH     string `json:"ssh,omitempty"`
	Screen  string `json:"screen,omitempty"`
}

func statusFile() string {
	if dir := os.Getenv("LOCKHAVEN_RUN_DIR"); dir != "" {
		return filepath.Join(dir, "status.json")
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(config.DefaultStateDir(), "status.json")
	}
	return "/run/lockhaven/status.json"
}

func publish(status Status) {
	raw, err := json.Marshal(status)
	if err != nil {
		return
	}
	path := statusFile()
	if os.MkdirAll(filepath.Dir(path), 0o755) != nil {
		return
	}
	// Renamed into place, so a reader never sees half a file.
	next := path + ".new"
	if os.WriteFile(next, raw, 0o644) == nil {
		_ = os.Rename(next, path)
	}
}

func publishCheckIn(checkInErr error) {
	state, _, err := config.Load()
	if err != nil {
		return
	}
	address, _, _ := strings.Cut(state.VpnIPv4, "/")
	if !collect.InterfaceExists(state.TunnelName) {
		address += " (the tunnel is down)"
	}
	status := Status{
		State:   StateConnected,
		Hub:     state.BaseURL,
		Name:    state.Hostname,
		Address: address,
		SSH:     describeSSH(state.SSHCertificates),
		Screen:  screen.Describe(),
	}
	if checkInErr != nil {
		status.State = StateOffline
		status.Message = checkInErr.Error()
	}
	publish(status)
}

func describeSSH(state *sshcert.State) string {
	switch {
	case state == nil || state.Status == "" || state.Status == sshcert.StatusOff:
		return "no certificate logins"
	case state.Status == sshcert.StatusReady:
		return "ready"
	default:
		return state.Detail
	}
}

func readStatus() (Status, bool) {
	var status Status
	raw, err := os.ReadFile(statusFile())
	if err != nil || json.Unmarshal(raw, &status) != nil {
		return Status{}, false
	}
	return status, true
}

func (s Status) settled() bool {
	return s.State != "" && s.State != StateJoining
}

func (s Status) text() string {
	var b strings.Builder
	line := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	switch s.State {
	case StateWaiting:
		if s.Message != "" {
			line("The last try did not work: %s", s.Message)
			line("")
		}
		line("This device is waiting to be added to %s", s.Hub)
		line("")
		line("    Code:  %s", s.Code)
		line("")
		line("Read the code to the person who manages your devices, or send them:")
		line("%s/add-device?code=%s", s.Hub, s.Code)
		if s.Screen != "" {
			line("")
			line("Screen sharing: %s", s.Screen)
		}
	case StateJoining:
		line("Approved. Connecting to %s", s.Hub)
	case StateDeclined:
		line("This device was declined by %s", s.Hub)
		line("To ask again: sudo systemctl restart lockhaven-agent")
	case StateOffline:
		line("Can't reach %s", s.Hub)
		line("%s", s.Message)
		line("The agent keeps trying.")
	case StateConnected:
		line("This device is connected to %s", s.Hub)
		line("")
		line("    Name:            %s", s.Name)
		line("    Address:         %s", s.Address)
		line("    SSH:             %s", s.SSH)
		line("    Screen sharing:  %s", s.Screen)
	default:
		line("The Lockhaven agent is starting.")
	}
	return b.String()
}

// ShowStatus prints the status. --wait <seconds> gives the agent time to get a
// code; --watch follows it until the device is connected.
func ShowStatus(out io.Writer, args []string) error {
	watch := false
	wait := time.Duration(0)
	for i, arg := range args {
		switch arg {
		case "--watch":
			watch = true
		case "--wait":
			if i+1 < len(args) {
				seconds, _ := strconv.Atoi(args[i+1])
				wait = time.Duration(seconds) * time.Second
			}
		}
	}
	if !watch {
		deadline := time.Now().Add(wait)
		status, ok := readStatus()
		for !(ok && status.settled()) && time.Now().Before(deadline) {
			time.Sleep(500 * time.Millisecond)
			status, ok = readStatus()
		}
		if !ok {
			return fmt.Errorf("The Lockhaven agent is not running.")
		}
		fmt.Fprint(out, status.text())
		return nil
	}

	shown := ""
	for {
		status, _ := readStatus()
		if text := status.text(); text != shown {
			// Clear the screen, so only the current state is visible.
			fmt.Fprint(out, "\x1b[2J\x1b[H\n"+text)
			shown = text
		}
		if status.State == StateConnected {
			fmt.Fprint(out, "\nPress Enter to close.")
			_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
			return nil
		}
		time.Sleep(time.Second)
	}
}
