package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"path/filepath"
	"sync"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/screen"
	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/shell"
	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/tunnel"
	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/update"
)

const (
	// A hub can take a few seconds to open the port of a new session, and a
	// blocked connection gets no answer, so connecting is tried a few times.
	connectTimeout = 25 * time.Second
	dialTimeout    = 4 * time.Second
	loginTimeout   = 20 * time.Second
	keyringTimeout = 30 * time.Second
	// Where a device's VNC server listens, seen from the device itself.
	screenAddress = "127.0.0.1:5900"
)

// request holds the fields of every kind of request; each uses a few.
type request struct {
	Do string `json:"do"`

	Name  string `json:"name"`
	Value string `json:"value"`

	Config string `json:"config"`

	Session      int64    `json:"session"`
	DeviceID     string   `json:"deviceId"`
	Address      string   `json:"address"`
	Port         int      `json:"port"`
	User         string   `json:"user"`
	Password     string   `json:"password"`
	Certificates []string `json:"certificates"`
	// ThroughSSH reaches a screen over an SSH login as one of Users.
	ThroughSSH bool     `json:"throughSsh"`
	Users      []string `json:"users"`
	Columns    int      `json:"columns"`
	Rows       int      `json:"rows"`
}

type reply struct {
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
	Value any    `json:"value,omitempty"`
}

type closer interface{ Close() }

type core struct {
	dataDir string
	event   func(kind int, id int64, data []byte)

	mu     sync.Mutex
	tunnel *tunnel.Tunnel
	open   map[int64]closer
	cancel map[int64]context.CancelFunc
	keys   map[int64]*shell.Key
}

func newCore(dataDir string, event func(int, int64, []byte)) *core {
	return &core{
		dataDir: dataDir, event: event, open: map[int64]closer{},
		cancel: map[int64]context.CancelFunc{}, keys: map[int64]*shell.Key{},
	}
}

func (c *core) handle(id int64, data []byte) {
	var in request
	var out reply
	if err := json.Unmarshal(data, &in); err != nil {
		out.Error = "bad request"
	} else if value, err := c.do(in); err != nil {
		out.Error, out.Code = err.Error(), codeFor(err)
	} else {
		out.Value = value
	}
	encoded, _ := json.Marshal(out)
	c.event(eventReply, id, encoded)
}

var (
	errNoTunnel = errors.New("the tunnel is not running")
	errNoAnswer = errors.New("the device did not answer")
	errRefused  = errors.New("the device refused the connection")
	errNoHub    = errors.New("the VPN did not answer")
	errKeyring  = errors.New("the system keyring is not available")
)

func codeFor(err error) string {
	changed := new(shell.HostChangedError)
	switch {
	case errors.Is(err, shell.ErrNoKeys):
		return "no_keys"
	case errors.Is(err, shell.ErrLogin):
		return "login"
	case errors.Is(err, screen.ErrPassword):
		return "password"
	case errors.Is(err, screen.ErrSecurity):
		return "security"
	case errors.As(err, &changed):
		return "host_changed"
	case errors.Is(err, errNoAnswer):
		return "no_answer"
	case errors.Is(err, errRefused), errors.Is(err, shell.ErrForward):
		return "refused"
	case errors.Is(err, errNoHub):
		return "no_hub"
	case errors.Is(err, errKeyring):
		return "keyring"
	case errors.Is(err, context.Canceled):
		return "canceled"
	}
	return ""
}

func (c *core) do(in request) (any, error) {
	switch in.Do {
	case "secret.get":
		return withKeyring(func() (any, error) {
			value, err := keyring.Get(keyringService, in.Name)
			if errors.Is(err, keyring.ErrNotFound) {
				return nil, nil
			}
			return value, err
		})
	case "secret.set":
		return withKeyring(func() (any, error) {
			return nil, keyring.Set(keyringService, in.Name, in.Value)
		})
	case "secret.delete":
		return withKeyring(func() (any, error) {
			err := keyring.Delete(keyringService, in.Name)
			if errors.Is(err, keyring.ErrNotFound) {
				err = nil
			}
			return nil, err
		})
	case "tunnel.up":
		return nil, c.tunnelUp(in.Config)
	case "tunnel.down":
		c.tunnelDown()
		return nil, nil
	case "tunnel.state":
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.tunnel == nil {
			return nil, nil
		}
		return c.tunnel.LastHandshake().Unix(), nil
	case "shell.key":
		key, err := shell.NewKey()
		if err != nil {
			return nil, err
		}
		c.mu.Lock()
		c.keys[in.Session] = key
		c.mu.Unlock()
		return key.Public()
	case "shell.open":
		return c.openShell(in)
	case "shell.forget":
		return nil, c.hosts(in.DeviceID).Forget()
	case "screen.open":
		return nil, c.openScreen(in)
	case "update.wait":
		return update.Wait()
	case "update.restart":
		return nil, update.Restart()
	}
	return nil, errors.New("unknown request")
}

const keyringService = "lockhaven-app"

// withKeyring gives up when the keyring waits too long, such as for a person
// who never unlocks it.
func withKeyring(run func() (any, error)) (any, error) {
	type result struct {
		value any
		err   error
	}
	done := make(chan result, 1)
	go func() {
		value, err := run()
		done <- result{value, err}
	}()
	select {
	case r := <-done:
		if r.err != nil {
			return nil, errKeyring
		}
		return r.value, nil
	case <-time.After(keyringTimeout):
		return nil, errKeyring
	}
}

func (c *core) hosts(deviceID string) *shell.KnownHosts {
	return shell.NewKnownHosts(filepath.Join(c.dataDir, "known_devices.json"), deviceID)
}

func (c *core) tunnelUp(text string) error {
	config, err := tunnel.ParseConfig(text)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), connectTimeout)
	defer cancel()
	next, err := tunnel.Up(ctx, config)
	if err != nil {
		return err
	}
	c.tunnelDown()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.tunnel = next
	return nil
}

func (c *core) tunnelDown() {
	c.mu.Lock()
	var stop []closer
	for _, opened := range c.open {
		stop = append(stop, opened)
	}
	for _, cancel := range c.cancel {
		cancel()
	}
	old := c.tunnel
	c.tunnel = nil
	c.mu.Unlock()
	for _, opened := range stop {
		opened.Close()
	}
	if old != nil {
		old.Close()
	}
}

// connect reaches a device, then hands the connection to login. The session
// can be closed from the app at any point.
func (c *core) connect(in request, login func(context.Context, *tunnel.Tunnel) (closer, error)) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c.mu.Lock()
	t := c.tunnel
	c.cancel[in.Session] = cancel
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.cancel, in.Session)
		c.mu.Unlock()
	}()
	if t == nil {
		return errNoTunnel
	}
	opened, err := login(ctx, t)
	if ctx.Err() != nil {
		if opened != nil {
			opened.Close()
		}
		return context.Canceled
	}
	return err
}

// openShell answers with how the device let the person in.
func (c *core) openShell(in request) (used shell.Used, err error) {
	c.mu.Lock()
	key := c.keys[in.Session]
	delete(c.keys, in.Session)
	c.mu.Unlock()
	err = c.connect(in, func(ctx context.Context, t *tunnel.Tunnel) (closer, error) {
		conn, err := dial(ctx, t, in.Address, in.Port)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, loginTimeout)
		defer cancel()
		// Events wait until the terminal can be found by its number.
		ready := make(chan struct{})
		defer close(ready)
		s, err := shell.Open(ctx, conn, in.Address,
			shell.Login{
				User: in.User, Key: key, Certificates: in.Certificates,
				UseAgent: true, Password: in.Password,
			},
			c.hosts(in.DeviceID), in.Columns, in.Rows,
			func(data []byte) { <-ready; c.event(eventOutput, in.Session, data) },
			func(err error) { <-ready; c.ended(in.Session, err) })
		if err != nil {
			return nil, err
		}
		used = s.Used
		c.keep(in.Session, s)
		return s, nil
	})
	return used, err
}

// dialScreen reaches the VNC server of a device, through SSH where the device
// keeps it off the network.
func (c *core) dialScreen(ctx context.Context, t *tunnel.Tunnel, in request, key *shell.Key) (net.Conn, error) {
	if !in.ThroughSSH {
		return dial(ctx, t, in.Address, in.Port)
	}
	err := error(shell.ErrNoKeys)
	for _, user := range in.Users {
		var conn net.Conn
		if conn, err = dial(ctx, t, in.Address, in.Port); err != nil {
			return nil, err
		}
		login, cancel := context.WithTimeout(ctx, loginTimeout)
		screen, failed := shell.Forward(login, conn, in.Address,
			shell.Login{User: user, Key: key, Certificates: in.Certificates},
			c.hosts(in.DeviceID), screenAddress)
		cancel()
		if failed == nil {
			return screen, nil
		}
		// Not every device has each account that certificates work for.
		if err = failed; !errors.Is(err, shell.ErrNoKeys) && !errors.Is(err, shell.ErrLogin) {
			return nil, err
		}
	}
	return nil, err
}

func (c *core) openScreen(in request) error {
	c.mu.Lock()
	key := c.keys[in.Session]
	delete(c.keys, in.Session)
	c.mu.Unlock()
	return c.connect(in, func(ctx context.Context, t *tunnel.Tunnel) (closer, error) {
		conn, err := c.dialScreen(ctx, t, in, key)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, loginTimeout)
		defer cancel()
		// Without this the first picture could arrive too early and be lost.
		ready := make(chan struct{})
		defer close(ready)
		s, err := screen.Open(ctx, conn, in.Password, screen.Events{
			Frame: func() { <-ready; c.event(eventFrame, in.Session, nil) },
			Text:  func(text string) { <-ready; c.event(eventText, in.Session, []byte(text)) },
			Ended: func(err error) { <-ready; c.ended(in.Session, err) },
		})
		if err != nil {
			return nil, err
		}
		c.keep(in.Session, s)
		return s, nil
	})
}

func (c *core) keep(id int64, opened closer) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.open[id] = opened
}

func (c *core) ended(id int64, err error) {
	c.mu.Lock()
	delete(c.open, id)
	c.mu.Unlock()
	var message []byte
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		message = []byte("The connection broke: " + err.Error() + ".")
	}
	c.event(eventEnded, id, message)
}

func (c *core) close(id int64) {
	c.mu.Lock()
	opened, cancel := c.open[id], c.cancel[id]
	delete(c.keys, id)
	c.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if opened != nil {
		opened.Close()
	}
}

func (c *core) shell(id int64) *shell.Shell {
	c.mu.Lock()
	defer c.mu.Unlock()
	s, _ := c.open[id].(*shell.Shell)
	return s
}

func (c *core) screen(id int64) *screen.Screen {
	c.mu.Lock()
	defer c.mu.Unlock()
	s, _ := c.open[id].(*screen.Screen)
	return s
}
