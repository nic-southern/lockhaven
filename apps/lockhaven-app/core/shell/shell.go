// Package shell opens an interactive SSH login over an existing connection.
package shell

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

// Window is how much unread output may be waiting for the screen to catch up.
const Window = 1 << 20

const keepaliveEvery = 15 * time.Second

// Key is made for one session and is never written to disk.
type Key struct{ private ed25519.PrivateKey }

// NewKey makes a key for one session.
func NewKey() (*Key, error) {
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return &Key{private: private}, nil
}

// Public is the line Hub signs into a certificate.
func (k *Key) Public() (string, error) {
	public, err := ssh.NewPublicKey(k.private.Public())
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(public))), nil
}

// Login is how to sign in. Every method that is set is tried, in this order.
type Login struct {
	User         string
	Key          *Key
	Certificates []string
	UseAgent     bool
	Password     string
}

// Used says how a login was accepted.
type Used struct {
	// Method is "certificate", "key" or "password".
	Method string `json:"method"`
	// Key names the agent key that was used.
	Key string `json:"key,omitempty"`
}

// noted remembers when it signs. That only happens after the device said it
// would accept the key, so the last one to sign is the one that got in.
type noted struct {
	ssh.Signer
	used  *Used
	value Used
}

func (n noted) Sign(random io.Reader, data []byte) (*ssh.Signature, error) {
	*n.used = n.value
	return n.Signer.Sign(random, data)
}

// notedAlgorithm also keeps the choice of algorithm, which RSA keys need.
type notedAlgorithm struct {
	noted
	signer ssh.AlgorithmSigner
}

func (n notedAlgorithm) SignWithAlgorithm(random io.Reader, data []byte, algorithm string) (*ssh.Signature, error) {
	*n.used = n.value
	return n.signer.SignWithAlgorithm(random, data, algorithm)
}

func note(signer ssh.Signer, used *Used, value Used) ssh.Signer {
	n := noted{Signer: signer, used: used, value: value}
	if s, ok := signer.(ssh.AlgorithmSigner); ok {
		return notedAlgorithm{noted: n, signer: s}
	}
	return n
}

func (l Login) certificates(used *Used) []ssh.Signer {
	var signers []ssh.Signer
	if l.Key != nil {
		if base, err := ssh.NewSignerFromKey(l.Key.private); err == nil {
			for _, line := range l.Certificates {
				parsed, _, _, _, err := ssh.ParseAuthorizedKey([]byte(line))
				if err != nil {
					continue
				}
				if cert, ok := parsed.(*ssh.Certificate); ok {
					if signer, err := ssh.NewCertSigner(cert, base); err == nil {
						signers = append(signers, note(signer, used, Used{Method: "certificate"}))
					}
				}
			}
		}
	}
	return signers
}

// keys are the ones an SSH agent on this computer holds.
func (l Login) keys(used *Used) ([]ssh.Signer, func()) {
	if !l.UseAgent {
		return nil, func() {}
	}
	for _, socket := range agentSockets() {
		c, err := net.Dial("unix", socket)
		if err != nil {
			continue
		}
		// One that never answers must not hold up the login. Signing gets all
		// the time it needs, since it may wait for the person.
		_ = c.SetDeadline(time.Now().Add(agentTimeout))
		held := agentSigners(agent.NewClient(c), used)
		_ = c.SetDeadline(time.Time{})
		if len(held) == 0 {
			_ = c.Close()
			continue
		}
		return held, func() { _ = c.Close() }
	}
	return nil, func() {}
}

const agentTimeout = 2 * time.Second

// agentSockets is where an SSH agent may listen. An app started from the menu
// or a link often doesn't get SSH_AUTH_SOCK, which many shells set themselves,
// so the usual places in this person's own folders are tried after it.
func agentSockets() []string {
	var sockets []string
	if socket := os.Getenv("SSH_AUTH_SOCK"); socket != "" {
		sockets = append(sockets, socket)
	}
	if run := os.Getenv("XDG_RUNTIME_DIR"); run != "" {
		for _, name := range []string{"ssh-agent.socket", "ssh-agent", "openssh_agent", "gcr/ssh", "keyring/ssh"} {
			sockets = append(sockets, filepath.Join(run, name))
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		// Where ssh-agent puts it since OpenSSH 10.1.
		if found, err := filepath.Glob(filepath.Join(home, ".ssh", "agent", "s.*")); err == nil {
			sockets = append(sockets, found...)
		}
	}
	return sockets
}

func agentSigners(client agent.ExtendedAgent, used *Used) []ssh.Signer {
	keys, err := client.List()
	if err != nil || len(keys) == 0 {
		return nil
	}
	names := map[string]string{}
	for _, key := range keys {
		names[string(key.Marshal())] = key.Comment
	}
	held, err := client.Signers()
	if err != nil {
		return nil
	}
	var signers []ssh.Signer
	for _, signer := range held {
		name := names[string(signer.PublicKey().Marshal())]
		if name == "" {
			name = ssh.FingerprintSHA256(signer.PublicKey())
		}
		signers = append(signers, note(signer, used, Used{Method: "key", Key: name}))
	}
	return signers
}

// ErrNoKeys means no certificate was accepted and there was no key to try.
var ErrNoKeys = errors.New("there is no key to sign in with")

// ErrLogin means the device answered but refused every login that was tried.
var ErrLogin = errors.New("the device did not accept this login")

// Shell is an open terminal on a device.
type Shell struct {
	// Used is how the login was accepted.
	Used Used

	client  *ssh.Client
	session *ssh.Session
	stdin   io.WriteCloser
	input   chan []byte
	closed  chan struct{}
	once    sync.Once

	mu      sync.Mutex
	credit  *sync.Cond
	unread  int
	stopped bool
}

// signIn logs in over conn. The caller calls stop once it is done setting up,
// which answers whether ctx ended first.
func signIn(ctx context.Context, conn net.Conn, address string, login Login, hosts *KnownHosts) (
	client *ssh.Client, used Used, stop func() bool, err error,
) {
	keys, done := login.keys(&used)
	defer done()
	config := &ssh.ClientConfig{
		User:            login.User,
		HostKeyCallback: hosts.Check,
	}
	if algorithms := hosts.Algorithms(address); algorithms != nil {
		config.HostKeyAlgorithms = algorithms
	}
	if signers := append(login.certificates(&used), keys...); len(signers) > 0 {
		config.Auth = append(config.Auth, ssh.PublicKeys(signers...))
	}
	if login.Password != "" {
		config.Auth = append(config.Auth, ssh.PasswordCallback(func() (string, error) {
			used = Used{Method: "password"}
			return login.Password, nil
		}),
			ssh.KeyboardInteractive(func(_, _ string, questions []string, echos []bool) ([]string, error) {
				used = Used{Method: "password"}
				answers := make([]string, len(questions))
				for i := range questions {
					if !echos[i] {
						answers[i] = login.Password
					}
				}
				return answers, nil
			}))
	}

	stop = context.AfterFunc(ctx, func() { _ = conn.Close() })
	c, channels, requests, err := ssh.NewClientConn(conn, address, config)
	if err != nil {
		stop()
		_ = conn.Close()
		if changed := new(HostChangedError); errors.As(err, &changed) {
			return nil, used, nil, changed
		}
		if strings.Contains(err.Error(), "unable to authenticate") {
			if len(keys) == 0 && login.Password == "" {
				return nil, used, nil, ErrNoKeys
			}
			return nil, used, nil, ErrLogin
		}
		return nil, used, nil, fmt.Errorf("ssh: %w", err)
	}
	return ssh.NewClient(c, channels, requests), used, stop, nil
}

// Open signs in over conn and starts a terminal. output is called from one
// goroutine at a time; Read must be called with the size of each piece once it
// is on screen. ended is called once.
func Open(
	ctx context.Context, conn net.Conn, address string, login Login, hosts *KnownHosts,
	columns, rows int, output func([]byte), ended func(error),
) (*Shell, error) {
	client, used, stop, err := signIn(ctx, conn, address, login, hosts)
	if err != nil {
		return nil, err
	}
	s, err := start(client, columns, rows, output, ended)
	if !stop() && err == nil {
		s.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		_ = client.Close()
		return nil, err
	}
	s.Used = used
	return s, nil
}

// ErrForward means the login worked but nothing answers behind it.
var ErrForward = errors.New("the device has nothing listening there")

// forwarded closes the login along with the one connection it is for.
type forwarded struct {
	net.Conn
	client *ssh.Client
}

func (f forwarded) Close() error {
	err := f.Conn.Close()
	_ = f.client.Close()
	return err
}

// Forward signs in over conn and connects to target as seen from the device.
func Forward(
	ctx context.Context, conn net.Conn, address string, login Login, hosts *KnownHosts, target string,
) (net.Conn, error) {
	client, _, stop, err := signIn(ctx, conn, address, login, hosts)
	if err != nil {
		return nil, err
	}
	inner, err := client.Dial("tcp", target)
	if !stop() && err == nil {
		_ = client.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		_ = client.Close()
		if refused := new(ssh.OpenChannelError); errors.As(err, &refused) {
			return nil, ErrForward
		}
		return nil, err
	}
	return forwarded{Conn: inner, client: client}, nil
}

func start(
	client *ssh.Client, columns, rows int, output func([]byte), ended func(error),
) (*Shell, error) {
	session, err := client.NewSession()
	if err != nil {
		return nil, err
	}
	modes := ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 38400, ssh.TTY_OP_OSPEED: 38400}
	if err := session.RequestPty("xterm-256color", rows, columns, modes); err != nil {
		return nil, err
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		return nil, err
	}
	// With a terminal the device sends everything on stdout.
	stdout, err := session.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := session.Shell(); err != nil {
		return nil, err
	}
	s := &Shell{
		client: client, session: session, stdin: stdin,
		input: make(chan []byte, 256), closed: make(chan struct{}),
	}
	s.credit = sync.NewCond(&s.mu)
	go s.write()
	go s.keepalive()
	go func() {
		s.read(stdout, output)
		err := session.Wait()
		var status *ssh.ExitError
		if errors.As(err, &status) {
			// The last command's exit code. The terminal still closed normally.
			err = nil
		}
		s.Close()
		ended(err)
	}()
	return s, nil
}

func (s *Shell) read(from io.Reader, output func([]byte)) {
	buffer := make([]byte, 32*1024)
	for {
		n, err := from.Read(buffer)
		if n > 0 {
			s.mu.Lock()
			for s.unread >= Window && !s.stopped {
				s.credit.Wait()
			}
			s.unread += n
			s.mu.Unlock()
			output(buffer[:n])
		}
		if err != nil {
			return
		}
	}
}

func (s *Shell) write() {
	for {
		select {
		case data := <-s.input:
			if _, err := s.stdin.Write(data); err != nil {
				return
			}
		case <-s.closed:
			return
		}
	}
}

func (s *Shell) keepalive() {
	ticker := time.NewTicker(keepaliveEvery)
	defer ticker.Stop()
	for {
		select {
		case <-s.closed:
			return
		case <-ticker.C:
		}
		answered := make(chan error, 1)
		go func() {
			_, _, err := s.client.SendRequest("keepalive@openssh.com", true, nil)
			answered <- err
		}()
		select {
		case err := <-answered:
			if err == nil {
				continue
			}
		case <-s.closed:
			return
		case <-time.After(keepaliveEvery):
		}
		s.Close()
		return
	}
}

// Read says that n bytes of output have been shown.
func (s *Shell) Read(n int) {
	s.mu.Lock()
	s.unread -= n
	s.mu.Unlock()
	s.credit.Signal()
}

// Write queues what the person typed. It never waits for the network.
func (s *Shell) Write(data []byte) error {
	select {
	case s.input <- append([]byte(nil), data...):
		return nil
	case <-s.closed:
		return net.ErrClosed
	default:
		return errors.New("the device is not taking input")
	}
}

// Resize tells the device the new size of the terminal.
func (s *Shell) Resize(columns, rows int) {
	go func() { _ = s.session.WindowChange(rows, columns) }()
}

// Close ends the login.
func (s *Shell) Close() {
	s.once.Do(func() {
		close(s.closed)
		s.mu.Lock()
		s.stopped = true
		s.mu.Unlock()
		s.credit.Broadcast()
		_ = s.client.Close()
	})
}
