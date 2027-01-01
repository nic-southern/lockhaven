package sshcert

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const deviceID = "11111111-1111-4111-8111-111111111111"

func trustedKey(fill string) string {
	const kind = "ssh-ed25519"
	blob := "\x00\x00\x00\x0b" + kind + "\x00\x00\x00\x20" + strings.Repeat(fill, 32)
	return kind + " " + base64.StdEncoding.EncodeToString([]byte(blob))
}

// fakeServer mimics how sshd reads its settings folder.
type fakeServer struct {
	*Manager
	t        *testing.T
	home     string
	options  map[string][]string
	loginErr error
	issueErr error
	sideways bool
	ignores  bool
	reloads  int
	logins   []string
	now      time.Time
}

func newServer(t *testing.T) *fakeServer {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "sshd_config.d"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := &fakeServer{t: t, home: t.TempDir(), now: time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)}
	s.options = map[string][]string{
		"listenaddress":            {"0.0.0.0:22", "[::]:22"},
		"allowusers":               {"root", "tech"},
		"passwordauthentication":   {"no"},
		"permitrootlogin":          {"without-password"},
		"pubkeyauthentication":     {"yes"},
		"trustedusercakeys":        {"none"},
		"authorizedprincipalsfile": {"none"},
	}
	s.Manager = &Manager{
		SSHDir:   dir,
		DeviceID: deviceID,
		Now:      func() time.Time { return s.now },
		Reload:   func() error { s.reloads++; return nil },
		HomeDir: func(name string) (string, error) {
			if name == "missing" {
				return "", errors.New("unknown user")
			}
			return s.home, nil
		},
	}
	s.Effective = func(config, user string) (map[string][]string, error) {
		out := map[string][]string{}
		for name, value := range s.options {
			out[name] = value
		}
		path := config
		if path == "" {
			path = s.dropIn()
		}
		raw, err := os.ReadFile(path)
		if err == nil && !(s.ignores && config == "") {
			for _, line := range strings.Split(string(raw), "\n") {
				if value, ok := strings.CutPrefix(line, "TrustedUserCAKeys "); ok {
					out["trustedusercakeys"] = []string{value}
				}
				if value, ok := strings.CutPrefix(line, "AuthorizedPrincipalsFile "); ok {
					out["authorizedprincipalsfile"] = []string{value}
				}
			}
			if s.sideways {
				out["passwordauthentication"] = []string{"yes"}
			}
		}
		return out, nil
	}
	s.Login = func(Server) (func(string) error, func(), error) {
		if s.issueErr != nil {
			return nil, nil, s.issueErr
		}
		return func(user string) error {
			s.logins = append(s.logins, user)
			return s.loginErr
		}, func() {}, nil
	}
	return s
}

func (s *fakeServer) files() string {
	var out []string
	_ = filepath.Walk(s.SSHDir, func(path string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			rel, _ := filepath.Rel(s.SSHDir, path)
			out = append(out, rel)
		}
		return nil
	})
	return strings.Join(out, " ")
}

func on(keys ...string) Settings {
	return Settings{Enabled: true, TrustedKeys: keys, LoginUsers: []string{"root", "tech", "missing"}}
}

func expect(t *testing.T, state *State, status string) {
	t.Helper()
	if state == nil || state.Status != status {
		t.Fatalf("got %+v, want %s", state, status)
	}
}

func TestSetsUpAndProvesLogin(t *testing.T) {
	s := newServer(t)
	state := s.Apply(on(trustedKey("a"), trustedKey("b")), nil)
	expect(t, state, StatusReady)
	if got := strings.Join(s.logins, " "); got != "root tech" {
		t.Fatalf("logins %q", got)
	}
	raw, _ := os.ReadFile(filepath.Join(s.principals(), "tech"))
	if string(raw) != "lockhaven-device:"+deviceID+"\n" {
		t.Fatalf("principal %q", raw)
	}
	want := "lockhaven/principals/root lockhaven/principals/tech lockhaven/trusted_user_ca_keys sshd_config.d/50-lockhaven-certificates.conf"
	if got := filepath.ToSlash(s.files()); got != want {
		t.Fatalf("files %q", got)
	}

	// Nothing to do until the daily check.
	if s.now = s.now.Add(time.Hour); s.Apply(on(trustedKey("b"), trustedKey("a")), state) == nil || len(s.logins) != 2 || s.reloads != 1 {
		t.Fatalf("repeated work: %d logins, %d reloads", len(s.logins), s.reloads)
	}
	s.now = s.now.Add(24 * time.Hour)
	expect(t, s.Apply(on(trustedKey("a"), trustedKey("b")), state), StatusReady)
	if len(s.logins) != 4 || s.reloads != 1 {
		t.Fatalf("daily check: %d logins, %d reloads", len(s.logins), s.reloads)
	}
}

func TestTakesBackAChangeThatDoesNotWork(t *testing.T) {
	cases := map[string]func(*fakeServer){
		"login fails":            func(s *fakeServer) { s.loginErr = errors.New("refused") },
		"another option changes": func(s *fakeServer) { s.sideways = true },
		"folder is not read":     func(s *fakeServer) { s.ignores = true },
		"reload fails once": func(s *fakeServer) {
			s.Reload = func() error {
				s.reloads++
				if s.reloads == 1 {
					return errors.New("no")
				}
				return nil
			}
		},
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			s := newServer(t)
			breakIt(s)
			state := s.Apply(on(trustedKey("a")), nil)
			expect(t, state, StatusFailed)
			if got := s.files(); got != "" {
				t.Fatalf("left behind %q", got)
			}
			if s.reloads == 1 && name == "login fails" {
				t.Fatal("server still runs the new settings")
			}
			before := len(s.logins)
			s.now = s.now.Add(time.Minute)
			s.Apply(on(trustedKey("a")), state)
			if len(s.logins) != before {
				t.Fatal("retried right away")
			}
		})
	}
}

func TestLeavesExistingCertificateSetupAlone(t *testing.T) {
	for option, value := range map[string]string{
		"trustedusercakeys":        "/etc/ssh/other_ca",
		"authorizedprincipalsfile": "/etc/ssh/other/%u",
		"pubkeyauthentication":     "no",
		"listenaddress":            "192.0.2.1:22",
	} {
		s := newServer(t)
		s.options[option] = []string{value}
		expect(t, s.Apply(on(trustedKey("a")), nil), StatusUnsupported)
		if got := s.files(); got != "" || s.reloads != 0 {
			t.Fatalf("%s: changed %q", option, got)
		}
	}
}

func TestHubOutageChangesNothing(t *testing.T) {
	s := newServer(t)
	s.issueErr = ErrNoCertificate
	if state := s.Apply(on(trustedKey("a")), nil); state != nil {
		t.Fatalf("got %+v", state)
	}
	if got := s.files(); got != "" || s.reloads != 0 {
		t.Fatalf("changed %q", got)
	}
}

func TestHubCannotReplaceSigningKeys(t *testing.T) {
	s := newServer(t)
	state := s.Apply(on(trustedKey("a")), nil)
	expect(t, state, StatusReady)

	expect(t, s.Apply(on(trustedKey("x")), state), StatusFailed)
	// Losing the agent's own state, or turning it off first, is no way around.
	expect(t, s.Apply(on(trustedKey("x")), nil), StatusFailed)
	if err := os.MkdirAll(filepath.Join(s.home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.home, ".ssh", "authorized_keys"), []byte("ssh-ed25519 AAAA\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	off := s.Apply(Settings{}, state)
	expect(t, off, StatusOff)
	expect(t, s.Apply(on(trustedKey("x")), off), StatusFailed)

	off.AcceptNewKeys = true
	next := s.Apply(on(trustedKey("x")), off)
	expect(t, next, StatusReady)
	if next.AcceptNewKeys || next.PinnedKeys[0] != trustedKey("x") {
		t.Fatalf("state %+v", next)
	}
}

func TestMovesToAP384SigningKeyOnceAllowed(t *testing.T) {
	const kind = "ecdsa-sha2-nistp384"
	blob := "\x00\x00\x00\x13" + kind + "\x00\x00\x00\x08nistp384\x00\x00\x00\x61\x04" + strings.Repeat("a", 96)
	p384 := kind + " " + base64.StdEncoding.EncodeToString([]byte(blob))

	s := newServer(t)
	state := s.Apply(on(trustedKey("a")), nil)
	expect(t, state, StatusReady)
	before := s.files()

	refused := s.Apply(on(p384), state)
	expect(t, refused, StatusFailed)
	if s.files() != before {
		t.Fatal("replaced the signing key without being allowed to")
	}

	refused.AcceptNewKeys = true
	next := s.Apply(on(p384), refused)
	expect(t, next, StatusReady)
	if next.AcceptNewKeys || next.PinnedKeys[0] != p384 {
		t.Fatalf("state %+v", next)
	}
}

func TestStaysOnWhenItIsTheOnlyLogin(t *testing.T) {
	s := newServer(t)
	state := s.Apply(on(trustedKey("a")), nil)
	before := s.files()
	expect(t, s.Apply(Settings{}, state), StatusFailed)
	if s.files() != before || s.reloads != 1 {
		t.Fatal("turned off the only login")
	}
}

func TestRefusesSettingsThatAreNotPlain(t *testing.T) {
	good := trustedKey("a")
	for _, key := range []string{"", good + " comment", "ssh-rsa AAAA", `command="id" ` + good, "ssh-ed25519 AAAA", good + "\n" + good} {
		s := newServer(t)
		expect(t, s.Apply(on(key), nil), StatusFailed)
	}
	for _, name := range []string{"../root", "Root", "a b", ""} {
		s := newServer(t)
		expect(t, s.Apply(Settings{Enabled: true, TrustedKeys: []string{good}, LoginUsers: []string{name}}, nil), StatusFailed)
		if got := s.files(); got != "" {
			t.Fatalf("changed %q", got)
		}
	}
}

func TestSkipsRootWhereRootMayNotLogIn(t *testing.T) {
	s := newServer(t)
	s.options["permitrootlogin"] = []string{"no"}
	expect(t, s.Apply(on(trustedKey("a")), nil), StatusReady)
	if got := strings.Join(s.logins, " "); got != "tech" {
		t.Fatalf("logins %q", got)
	}
}

func TestScreenCertificatesAreHeldToTheScreen(t *testing.T) {
	s := newServer(t)
	settings := on(trustedKey("a"))
	expect(t, s.Apply(settings, nil), StatusReady)
	settings.Screen = true
	hostKey := filepath.Join(s.home, "host_key")
	if err := os.WriteFile(hostKey+".pub", []byte("ssh-ed25519 AAAA root@cabinet\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.options["hostkey"] = []string{hostKey}

	// Added at once, without waiting for the daily check.
	state := s.Apply(settings, s.Apply(on(trustedKey("a")), nil))
	expect(t, state, StatusReady)
	if !state.Screen || state.Port != "22" || strings.Join(state.HostKeys, "") != "ssh-ed25519 AAAA" {
		t.Fatalf("state %+v", state)
	}
	raw, _ := os.ReadFile(filepath.Join(s.principals(), "tech"))
	want := "lockhaven-device:" + deviceID + "\n" +
		`restrict,port-forwarding,permitopen="127.0.0.1:5900",permitlisten="127.0.0.1:1",command="/usr/sbin/nologin" ` +
		"lockhaven-screen:" + deviceID + "\n"
	if string(raw) != want {
		t.Fatalf("principals %q", raw)
	}

	settings.Screen = false
	state = s.Apply(settings, state)
	expect(t, state, StatusReady)
	raw, _ = os.ReadFile(filepath.Join(s.principals(), "tech"))
	if state.Screen || strings.Contains(string(raw), "screen") {
		t.Fatalf("still on: %+v %q", state, raw)
	}
}
