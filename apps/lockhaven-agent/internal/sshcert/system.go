package sshcert

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/proc"
)

// Issue asks Hub for a test certificate for a public key.
type Issue func(publicKey string) (string, error)

// NewManager works on this device's own SSH server.
func NewManager(deviceID string, issue Issue) *Manager {
	return &Manager{
		SSHDir:    "/etc/ssh",
		DeviceID:  deviceID,
		Now:       time.Now,
		Effective: effectiveSettings,
		Reload:    reload,
		Login:     func(server Server) (func(string) error, func(), error) { return prepareLogin(server, issue) },
		HomeDir:   homeDir,
	}
}

func sshdPath() string {
	if path, err := exec.LookPath("sshd"); err == nil {
		return path
	}
	return "/usr/sbin/sshd"
}

func effectiveSettings(config, user string) (map[string][]string, error) {
	args := []string{"-T", "-C", "user=" + user + ",host=localhost,addr=127.0.0.1"}
	if config != "" {
		args = append(args, "-f", config)
	}
	result := proc.RunDefault(sshdPath(), args...)
	if result.Code != 0 {
		return nil, errors.New("sshd -T failed")
	}
	return parseSettings(result.Stdout), nil
}

func parseSettings(output string) map[string][]string {
	options := map[string][]string{}
	for _, line := range strings.Split(output, "\n") {
		name, value, _ := strings.Cut(strings.TrimSpace(line), " ")
		if name != "" {
			options[name] = append(options[name], value)
		}
	}
	return options
}

// reload keeps open connections; the server is not restarted.
func reload() error {
	for _, unit := range []string{"ssh.service", "sshd.service"} {
		if proc.RunDefault("systemctl", "cat", unit).Code != 0 {
			continue
		}
		if proc.RunDefault("systemctl", "try-reload-or-restart", unit).Code != 0 {
			return errors.New("reload failed")
		}
		return nil
	}
	return errors.New("no SSH service")
}

// prepareLogin makes a throwaway key, has it certified, and returns a login
// check against this device. The device's own host key must answer.
func prepareLogin(server Server, issue Issue) (func(string) error, func(), error) {
	dir, err := os.MkdirTemp("", "lockhaven-ssh-")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	fail := func(err error) (func(string) error, func(), error) {
		cleanup()
		return nil, nil, err
	}

	key := filepath.Join(dir, "key")
	if proc.RunDefault("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key).Code != 0 {
		return fail(errors.New("no ssh-keygen"))
	}
	public, err := os.ReadFile(key + ".pub")
	if err != nil {
		return fail(err)
	}
	certificate, err := issue(strings.TrimSpace(string(public)))
	if err != nil || strings.TrimSpace(certificate) == "" {
		return fail(ErrNoCertificate)
	}
	if err := os.WriteFile(key+"-cert.pub", []byte(strings.TrimSpace(certificate)+"\n"), 0o600); err != nil {
		return fail(err)
	}

	host := "127.0.0.1"
	if server.Port != "22" {
		host = "[127.0.0.1]:" + server.Port
	}
	var known strings.Builder
	for _, path := range server.HostKeys {
		raw, err := os.ReadFile(path + ".pub")
		if err != nil {
			continue
		}
		if fields := strings.Fields(string(raw)); len(fields) >= 2 {
			known.WriteString(host + " " + fields[0] + " " + fields[1] + "\n")
		}
	}
	knownFile := filepath.Join(dir, "known_hosts")
	if err := os.WriteFile(knownFile, []byte(known.String()), 0o600); err != nil {
		return fail(err)
	}

	login := func(user string) error {
		args := []string{
			"-F", "/dev/null", "-n", "-T",
			"-i", key, "-p", server.Port,
			"-o", "CertificateFile=" + key + "-cert.pub",
			"-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none",
			"-o", "BatchMode=yes", "-o", "PreferredAuthentications=publickey",
			"-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + knownFile,
			"-o", "GlobalKnownHostsFile=/dev/null", "-o", "ConnectTimeout=5",
			user + "@127.0.0.1", "true",
		}
		// A reload takes a moment to reach the listening process.
		for attempt := 0; ; attempt++ {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			code := proc.Run(ctx, "ssh", args...).Code
			cancel()
			if code == 0 {
				return nil
			}
			if attempt == 3 {
				return errors.New("login failed")
			}
			time.Sleep(time.Second)
		}
	}
	return login, cleanup, nil
}
