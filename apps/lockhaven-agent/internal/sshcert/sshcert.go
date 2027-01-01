// Package sshcert lets a device accept SSH logins that carry a certificate
// from Hub. It only ever adds to the SSH server's settings: saved keys and
// every other option stay as they are, and a change that does not lead to a
// working login is taken back.
package sshcert

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	StatusReady       = "ready"
	StatusFailed      = "failed"
	StatusUnsupported = "unsupported"
	StatusOff         = "off"

	recheckInterval = 24 * time.Hour
	retryInterval   = time.Hour
)

// Settings is what Hub asks for on a check-in.
type Settings struct {
	Enabled     bool
	TrustedKeys []string
	LoginUsers  []string
	// Screen also accepts certificates that can only open the screen.
	Screen bool
}

// ScreenPort is the one port a screen certificate may reach.
const ScreenPort = "5900"

// screenLimits keep a screen certificate to one connection: no command, no
// terminal and no other port. A listening port can't be forbidden by name, so
// permitlisten allows only one that is never free for it.
const screenLimits = `restrict,port-forwarding,permitopen="127.0.0.1:` + ScreenPort +
	`",permitlisten="127.0.0.1:1",command="/usr/sbin/nologin" `

// State is kept between check-ins.
type State struct {
	Status    string    `json:"status"`
	Detail    string    `json:"detail,omitempty"`
	CheckedAt time.Time `json:"checkedAt"`
	// PinnedKeys are the first signing keys this device accepted. Hub cannot
	// replace them; someone on the device has to allow that.
	PinnedKeys    []string `json:"pinnedKeys,omitempty"`
	AcceptNewKeys bool     `json:"acceptNewKeys,omitempty"`
	// Screen says that screen certificates are accepted. Port and HostKeys
	// are what Hub needs to recognize this device's SSH server.
	Screen   bool     `json:"screen,omitempty"`
	Port     string   `json:"port,omitempty"`
	HostKeys []string `json:"hostKeys,omitempty"`
}

// ErrNoCertificate means Hub could not issue a test certificate right now.
// Nothing is changed and the last result stands.
var ErrNoCertificate = errors.New("no test certificate")

// Manager applies settings to one SSH server.
type Manager struct {
	SSHDir   string
	DeviceID string
	Now      func() time.Time
	// Effective returns the server's settings for a user, as `sshd -T` lists
	// them. An empty config means the server's own.
	Effective func(config, user string) (map[string][]string, error)
	Reload    func() error
	// Login requests a test certificate and returns a function that logs in
	// to this device with it.
	Login func(server Server) (func(user string) error, func(), error)
	// HomeDir returns an account's home, or an error if it doesn't exist.
	HomeDir func(user string) (string, error)
}

// Server is where the device's own SSH server can be reached.
type Server struct {
	Port     string
	HostKeys []string
}

func (m *Manager) dropIn() string {
	return filepath.Join(m.SSHDir, "sshd_config.d", "50-lockhaven-certificates.conf")
}

func (m *Manager) dataDir() string    { return filepath.Join(m.SSHDir, "lockhaven") }
func (m *Manager) trustFile() string  { return filepath.Join(m.dataDir(), "trusted_user_ca_keys") }
func (m *Manager) principals() string { return filepath.Join(m.dataDir(), "principals") }

func (m *Manager) dropInContent() string {
	return "# Managed by Lockhaven. Changes here are replaced.\n" +
		"TrustedUserCAKeys " + m.trustFile() + "\n" +
		"AuthorizedPrincipalsFile " + m.principals() + "/%u\n"
}

var (
	userPattern     = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	devicePattern   = regexp.MustCompile(`^[0-9a-f-]{36}$`)
	trustedKeyTypes = map[string]bool{
		"ssh-ed25519":                        true,
		"sk-ssh-ed25519@openssh.com":         true,
		"ecdsa-sha2-nistp256":                true,
		"ecdsa-sha2-nistp384":                true,
		"sk-ecdsa-sha2-nistp256@openssh.com": true,
	}
)

// normalizeKeys accepts plain `type key` lines only, so nothing Hub sends can
// add options to the file.
func normalizeKeys(lines []string) ([]string, bool) {
	keys := map[string]bool{}
	for _, line := range lines {
		fields := strings.Fields(line)
		if len(fields) != 2 || !trustedKeyTypes[fields[0]] {
			return nil, false
		}
		blob, err := base64.StdEncoding.DecodeString(fields[1])
		if err != nil || len(blob) < 4+len(fields[0]) || string(blob[4:4+len(fields[0])]) != fields[0] {
			return nil, false
		}
		keys[fields[0]+" "+fields[1]] = true
	}
	out := make([]string, 0, len(keys))
	for key := range keys {
		out = append(out, key)
	}
	sort.Strings(out)
	return out, len(out) > 0
}

func sameStrings(a, b []string) bool {
	return strings.Join(a, "\n") == strings.Join(b, "\n")
}

func isNone(values []string) bool {
	return len(values) == 0 || (len(values) == 1 && (values[0] == "none" || values[0] == ""))
}

// Apply brings the device in line with settings and returns what to report.
func (m *Manager) Apply(settings Settings, previous *State) *State {
	state := m.apply(settings, previous)
	if state != nil {
		state.Screen = settings.Enabled && settings.Screen && state.Status == StatusReady &&
			state.Port != "" && len(state.HostKeys) > 0
	}
	return state
}

func (m *Manager) principalLines(settings Settings) string {
	id := strings.ToLower(m.DeviceID)
	lines := "lockhaven-device:" + id + "\n"
	if settings.Screen {
		lines += screenLimits + "lockhaven-screen:" + id + "\n"
	}
	return lines
}

func (m *Manager) apply(settings Settings, previous *State) *State {
	state := State{}
	if previous != nil {
		state = *previous
	}
	if !settings.Enabled {
		return m.turnOff(state)
	}

	keys, ok := normalizeKeys(settings.TrustedKeys)
	if !ok || !devicePattern.MatchString(strings.ToLower(m.DeviceID)) {
		return m.finish(state, StatusFailed, "Hub sent settings this agent does not accept.")
	}
	pinned := state.PinnedKeys
	if onDisk, ok := m.keysOnDisk(); ok {
		pinned = onDisk
	}
	if len(pinned) > 0 && !sameStrings(pinned, keys) && !state.AcceptNewKeys {
		return m.finish(state, StatusFailed, "Hub's signing keys changed. Accept them on the device first.")
	}

	files := map[string]string{m.trustFile(): strings.Join(keys, "\n") + "\n"}
	var users []string
	for _, name := range settings.LoginUsers {
		if !userPattern.MatchString(name) {
			return m.finish(state, StatusFailed, "Hub sent settings this agent does not accept.")
		}
		if _, err := m.HomeDir(name); err != nil {
			continue
		}
		users = append(users, name)
		files[filepath.Join(m.principals(), name)] = m.principalLines(settings)
	}
	if len(users) == 0 {
		return m.finish(state, StatusFailed, "None of the login accounts exist on this device.")
	}

	inPlace := m.matches(files)
	age := m.Now().Sub(state.CheckedAt)
	if state.Status == StatusReady && inPlace && age >= 0 && age < recheckInterval {
		return &state
	}
	if (state.Status == StatusFailed || state.Status == StatusUnsupported) && !state.AcceptNewKeys && age >= 0 && age < retryInterval {
		return &state
	}

	before, server, detail := m.inspect(users)
	if detail != "" {
		return m.finish(state, StatusUnsupported, detail)
	}
	if len(before) == 0 {
		return m.finish(state, StatusFailed, "The SSH server allows none of the login accounts.")
	}
	state.Port, state.HostKeys = server.Port, publicHostKeys(server.HostKeys)

	login, cleanup, err := m.Login(server)
	if err != nil {
		if !errors.Is(err, ErrNoCertificate) {
			return m.finish(state, StatusUnsupported, "The SSH client tools are missing.")
		}
		if previous == nil {
			return nil
		}
		return &state
	}
	defer cleanup()

	if inPlace {
		if err := tryLogins(login, before); err != nil {
			return m.finish(state, StatusFailed, err.Error())
		}
		state.PinnedKeys = keys
		return m.finish(state, StatusReady, "")
	}

	undo, err := m.install(files, before)
	if err == nil {
		err = tryLogins(login, before)
	}
	if err != nil {
		if undoErr := undo(); undoErr != nil {
			return m.finish(state, StatusFailed, "The change could not be taken back: "+undoErr.Error())
		}
		return m.finish(state, StatusFailed, err.Error())
	}
	state.PinnedKeys = keys
	state.AcceptNewKeys = false
	return m.finish(state, StatusReady, "")
}

func (m *Manager) finish(state State, status, detail string) *State {
	if len(detail) > 200 {
		detail = detail[:200]
	}
	state.Status = status
	state.Detail = strings.ToValidUTF8(detail, "")
	state.CheckedAt = m.Now().UTC()
	return &state
}

func (m *Manager) keysOnDisk() ([]string, bool) {
	if _, err := os.Stat(m.dropIn()); err != nil {
		return nil, false
	}
	raw, err := os.ReadFile(m.trustFile())
	if err != nil {
		return nil, false
	}
	return normalizeKeys(strings.Split(strings.TrimSpace(string(raw)), "\n"))
}

func (m *Manager) matches(files map[string]string) bool {
	all := map[string]string{m.dropIn(): m.dropInContent()}
	for path, content := range files {
		all[path] = content
	}
	for path, content := range all {
		raw, err := os.ReadFile(path)
		if err != nil || string(raw) != content {
			return false
		}
	}
	entries, err := os.ReadDir(m.principals())
	return err == nil && len(entries) == len(files)-1
}

type effective map[string]map[string][]string

// inspect reads the running settings and refuses devices whose certificate
// logins are already managed by something else. Accounts the server would turn
// away anyway are left out of the result.
func (m *Manager) inspect(users []string) (effective, Server, string) {
	result := effective{}
	var server Server
	for _, name := range users {
		options, err := m.Effective("", name)
		if err != nil {
			return nil, server, "The SSH server's settings could not be read."
		}
		if trusted := options["trustedusercakeys"]; !isNone(trusted) && trusted[0] != m.trustFile() {
			return nil, server, "This device already trusts another signing key."
		}
		if file := options["authorizedprincipalsfile"]; !isNone(file) && file[0] != m.principals()+"/%u" {
			return nil, server, "This device already limits certificate logins."
		}
		if values := options["pubkeyauthentication"]; len(values) == 1 && values[0] == "no" {
			return nil, server, "The SSH server does not accept key logins."
		}
		port, ok := localPort(options)
		if !ok {
			return nil, server, "The SSH server can't be reached from the device itself."
		}
		server = Server{Port: port, HostKeys: options["hostkey"]}
		if values := options["permitrootlogin"]; name == "root" && len(values) == 1 && values[0] == "no" {
			continue
		}
		result[name] = options
	}
	return result, server, ""
}

// publicHostKeys reads the keys the SSH server shows to whoever connects.
func publicHostKeys(paths []string) []string {
	var keys []string
	for _, path := range paths {
		raw, err := os.ReadFile(path + ".pub")
		if err != nil {
			continue
		}
		if fields := strings.Fields(string(raw)); len(fields) >= 2 {
			keys = append(keys, fields[0]+" "+fields[1])
		}
	}
	return keys
}

func localPort(options map[string][]string) (string, bool) {
	for _, address := range options["listenaddress"] {
		index := strings.LastIndex(address, ":")
		if index < 0 {
			continue
		}
		switch strings.Trim(address[:index], "[]") {
		case "0.0.0.0", "127.0.0.1":
			return address[index+1:], true
		}
	}
	return "", false
}

// install writes the files and reloads the server. The returned function puts
// everything back and is safe to call after a partial failure.
func (m *Manager) install(files map[string]string, before effective) (func() error, error) {
	saved := map[string][]byte{}
	paths := []string{m.dropIn(), m.trustFile()}
	if entries, err := os.ReadDir(m.principals()); err == nil {
		for _, entry := range entries {
			paths = append(paths, filepath.Join(m.principals(), entry.Name()))
		}
	}
	for _, path := range paths {
		if raw, err := os.ReadFile(path); err == nil {
			saved[path] = raw
		}
	}
	live := false
	undo := func() error {
		if err := m.restore(saved); err != nil {
			return err
		}
		if live {
			return m.Reload()
		}
		return nil
	}

	if info, err := os.Stat(filepath.Dir(m.dropIn())); err != nil || !info.IsDir() {
		return undo, errors.New("The SSH server has no settings folder to add to.")
	}
	for _, dir := range []string{m.dataDir(), m.principals()} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return undo, errors.New("The SSH settings could not be written.")
		}
	}
	for path := range saved {
		if _, wanted := files[path]; !wanted && filepath.Dir(path) == m.principals() {
			_ = os.Remove(path)
		}
	}
	for path, content := range files {
		if err := writeAtomic(path, content); err != nil {
			return undo, errors.New("The SSH settings could not be written.")
		}
	}

	// Try the result in a copy first. The real folder never holds settings the
	// server might refuse to start with.
	preview := filepath.Join(m.dataDir(), "preview.conf")
	if err := writeAtomic(preview, m.dropInContent()+"Include "+filepath.Join(m.SSHDir, "sshd_config")+"\n"); err != nil {
		return undo, errors.New("The SSH settings could not be written.")
	}
	err := m.verify(preview, before)
	_ = os.Remove(preview)
	if err != nil {
		return undo, err
	}

	live = true
	if err := writeAtomic(m.dropIn(), m.dropInContent()); err != nil {
		return undo, errors.New("The SSH settings could not be written.")
	}
	if err := m.verify("", before); err != nil {
		return undo, err
	}
	if err := m.Reload(); err != nil {
		return undo, errors.New("The SSH server could not be reloaded.")
	}
	return undo, nil
}

// verify requires that certificates are trusted and nothing else changed.
func (m *Manager) verify(config string, before effective) error {
	for name, old := range before {
		options, err := m.Effective(config, name)
		if err != nil {
			return errors.New("The SSH server rejected the new settings.")
		}
		trusted, file := options["trustedusercakeys"], options["authorizedprincipalsfile"]
		if len(trusted) != 1 || trusted[0] != m.trustFile() || len(file) != 1 || file[0] != m.principals()+"/%u" {
			return errors.New("The SSH server ignores added settings.")
		}
		if changed := difference(old, options); changed != "" {
			return fmt.Errorf("The new settings would also change %s.", changed)
		}
	}
	return nil
}

func difference(before, after map[string][]string) string {
	names := map[string]bool{}
	for name := range before {
		names[name] = true
	}
	for name := range after {
		names[name] = true
	}
	var changed []string
	for name := range names {
		if name == "trustedusercakeys" || name == "authorizedprincipalsfile" {
			continue
		}
		if !sameStrings(before[name], after[name]) {
			changed = append(changed, name)
		}
	}
	sort.Strings(changed)
	return strings.Join(changed, ", ")
}

// restore puts back saved files and removes the ones that were added.
func (m *Manager) restore(saved map[string][]byte) error {
	// The drop-in goes first, so it never points at files that are gone.
	if raw, ok := saved[m.dropIn()]; ok {
		if err := writeAtomic(m.dropIn(), string(raw)); err != nil {
			return err
		}
	} else if err := os.Remove(m.dropIn()); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.RemoveAll(m.dataDir()); err != nil {
		return err
	}
	for path, raw := range saved {
		if path == m.dropIn() {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := writeAtomic(path, string(raw)); err != nil {
			return err
		}
	}
	return nil
}

func tryLogins(login func(user string) error, users effective) error {
	names := make([]string, 0, len(users))
	for name := range users {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if err := login(name); err != nil {
			return fmt.Errorf("A test login as %s did not work.", name)
		}
	}
	return nil
}

func (m *Manager) turnOff(state State) *State {
	if keys, ok := m.keysOnDisk(); ok {
		state.PinnedKeys = keys
	}
	_, dropInErr := os.Stat(m.dropIn())
	if dropInErr == nil {
		if !m.otherLoginExists() {
			return m.finish(state, StatusFailed, "Certificates are the only way to log in, so they stay on.")
		}
		if err := os.Remove(m.dropIn()); err != nil {
			return m.finish(state, StatusFailed, "The SSH settings could not be removed.")
		}
		if err := m.Reload(); err != nil {
			return m.finish(state, StatusFailed, "The SSH server could not be reloaded.")
		}
	}
	_ = os.RemoveAll(m.dataDir())
	return m.finish(state, StatusOff, "")
}

// otherLoginExists reports whether an account named here still has a saved
// key, so turning certificates off can't close the last way in.
func (m *Manager) otherLoginExists() bool {
	entries, err := os.ReadDir(m.principals())
	if err != nil {
		return false
	}
	for _, entry := range entries {
		home, err := m.HomeDir(entry.Name())
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(line)
			if line != "" && !strings.HasPrefix(line, "#") {
				return true
			}
		}
	}
	return false
}

func writeAtomic(path, content string) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".lockhaven-*")
	if err != nil {
		return err
	}
	name := file.Name()
	_, err = file.WriteString(content)
	if err == nil {
		err = file.Chmod(0o644)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(name, path)
	}
	if err != nil {
		_ = os.Remove(name)
	}
	return err
}

func homeDir(name string) (string, error) {
	account, err := user.Lookup(name)
	if err != nil {
		return "", err
	}
	return account.HomeDir, nil
}
