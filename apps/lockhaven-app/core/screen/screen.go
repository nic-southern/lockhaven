// Package screen is a small VNC (RFB, RFC 6143) client. It keeps the remote
// screen in memory as RGBA pixels for the app to draw.
package screen

import (
	"bufio"
	"compress/zlib"
	"context"
	"crypto/des"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
)

// MaxPixels bounds what a device can make the app allocate (8K is 33 million).
const MaxPixels = 40_000_000

const maxText = 1 << 20

const (
	encodingRaw          = 0
	encodingCopyRect     = 1
	encodingTight        = 7
	encodingZRLE         = 16
	encodingDesktopSize  = -223
	encodingLastRect     = -224
	encodingExtendedSize = -308
	encodingJPEGQuality8 = -24
	encodingCompress2    = -254
)

// encodings the app can draw, best first.
var encodings = []int32{
	encodingTight, encodingZRLE, encodingCopyRect, encodingRaw,
	encodingExtendedSize, encodingDesktopSize, encodingLastRect,
	encodingJPEGQuality8, encodingCompress2,
}

// Errors the app explains to the person.
var (
	ErrPassword = errors.New("the device did not accept the VNC password")
	ErrSecurity = errors.New("the device needs a kind of VNC sign-in the app does not have")
)

// Events are called from the goroutine that reads the connection.
type Events struct {
	// Frame means the picture changed. Copy gets the pixels.
	Frame func()
	// Text is what was copied on the device.
	Text func(string)
	// Ended is called once.
	Ended func(error)
}

// Screen is an open view of a device.
type Screen struct {
	conn   net.Conn
	in     *bufio.Reader
	events Events
	Name   string

	mu     sync.Mutex
	pixels []byte
	width  int
	height int

	output chan []byte
	closed chan struct{}
	once   sync.Once

	zrle  inflater
	tight [4]inflater
	row   []byte
	spare []byte
}

// Open signs in and starts showing the screen.
func Open(ctx context.Context, conn net.Conn, password string, events Events) (*Screen, error) {
	return open(ctx, conn, password, events, encodings)
}

func open(
	ctx context.Context, conn net.Conn, password string, events Events, wanted []int32,
) (*Screen, error) {
	s := &Screen{
		conn: conn, in: bufio.NewReaderSize(conn, 256*1024), events: events,
		output: make(chan []byte, 1024), closed: make(chan struct{}),
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	err := s.handshake(password, wanted)
	if !stop() && err == nil {
		err = ctx.Err()
	}
	if err != nil {
		_ = conn.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	go s.write()
	go func() {
		err := s.read()
		s.Close()
		events.Ended(err)
	}()
	return s, nil
}

func (s *Screen) full(n int) ([]byte, error) {
	b := make([]byte, n)
	_, err := io.ReadFull(s.in, b)
	return b, err
}

func (s *Screen) u32() (uint32, error) {
	b, err := s.full(4)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(b), nil
}

func (s *Screen) text() (string, error) {
	n, err := s.u32()
	if err != nil {
		return "", err
	}
	if n > maxText {
		return "", errors.New("the device sent too much text")
	}
	b, err := s.full(int(n))
	return string(b), err
}

func (s *Screen) refused() error {
	reason, err := s.text()
	if err != nil {
		return err
	}
	return fmt.Errorf("the device refused: %s", reason)
}

func (s *Screen) handshake(password string, encodings []int32) error {
	version, err := s.full(12)
	if err != nil {
		return err
	}
	var major, minor int
	if _, err := fmt.Sscanf(string(version), "RFB %03d.%03d\n", &major, &minor); err != nil {
		return errors.New("this is not a VNC server")
	}
	switch {
	case major > 3 || minor >= 8:
		minor = 8
	case minor == 7:
	default:
		minor = 3
	}
	if _, err := fmt.Fprintf(s.conn, "RFB 003.%03d\n", minor); err != nil {
		return err
	}
	kind, err := s.security(minor, password != "")
	if err != nil {
		return err
	}
	if kind == 2 {
		challenge, err := s.full(16)
		if err != nil {
			return err
		}
		if _, err := s.conn.Write(answer(password, challenge)); err != nil {
			return err
		}
	}
	if kind == 2 || minor == 8 {
		result, err := s.u32()
		if err != nil {
			return err
		}
		if result != 0 {
			return ErrPassword
		}
	}
	if _, err := s.conn.Write([]byte{1}); err != nil { // Share the screen.
		return err
	}
	head, err := s.full(20)
	if err != nil {
		return err
	}
	if s.Name, err = s.text(); err != nil {
		return err
	}
	if err := s.resize(int(binary.BigEndian.Uint16(head)), int(binary.BigEndian.Uint16(head[2:]))); err != nil {
		return err
	}
	return s.setup(encodings)
}

func (s *Screen) security(minor int, havePassword bool) (byte, error) {
	if minor == 3 {
		kind, err := s.u32()
		switch {
		case err != nil:
			return 0, err
		case kind == 0:
			return 0, s.refused()
		case kind == 1 || kind == 2:
			return byte(kind), nil
		}
		return 0, ErrSecurity
	}
	count, err := s.in.ReadByte()
	if err != nil {
		return 0, err
	}
	if count == 0 {
		return 0, s.refused()
	}
	kinds, err := s.full(int(count))
	if err != nil {
		return 0, err
	}
	var kind byte
	for _, offered := range kinds {
		if offered == 2 && (havePassword || kind == 0) || offered == 1 && (!havePassword || kind == 0) {
			kind = offered
		}
	}
	if kind == 0 {
		return 0, ErrSecurity
	}
	_, err = s.conn.Write([]byte{kind})
	return kind, err
}

// answer is the VNC password check. The protocol fixes DES here; the tunnel is
// what protects the connection.
func answer(password string, challenge []byte) []byte {
	var key [8]byte
	copy(key[:], password)
	for i, b := range key {
		var flipped byte
		for bit := range 8 {
			flipped |= (b >> bit & 1) << (7 - bit)
		}
		key[i] = flipped
	}
	block, err := des.NewCipher(key[:]) // nosemgrep: go.lang.security.audit.crypto.use_of_weak_crypto.use-of-DES
	if err != nil {
		panic(err) // The key is always eight bytes.
	}
	out := make([]byte, 16)
	block.Encrypt(out[:8], challenge[:8])
	block.Encrypt(out[8:], challenge[8:])
	return out
}

func (s *Screen) setup(encodings []int32) error {
	// 32 bits, little-endian, red first, so pixels arrive in RGBA order.
	message := []byte{0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0}
	message = append(message, 2, 0)
	message = binary.BigEndian.AppendUint16(message, uint16(len(encodings)))
	for _, encoding := range encodings {
		message = binary.BigEndian.AppendUint32(message, uint32(encoding))
	}
	message = append(message, s.ask(false)...)
	_, err := s.conn.Write(message)
	return err
}

func (s *Screen) ask(changes bool) []byte {
	message := []byte{3, 0, 0, 0, 0, 0}
	if changes {
		message[1] = 1
	}
	message = binary.BigEndian.AppendUint16(message, uint16(s.width))
	return binary.BigEndian.AppendUint16(message, uint16(s.height))
}

func (s *Screen) resize(width, height int) error {
	if width < 1 || height < 1 || width*height > MaxPixels {
		return errors.New("the device's screen size is not supported")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.width, s.height = width, height
	s.pixels = make([]byte, width*height*4)
	for i := 3; i < len(s.pixels); i += 4 {
		s.pixels[i] = 255
	}
	return nil
}

// Size of the remote screen in pixels.
func (s *Screen) Size() (width, height int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.width, s.height
}

// Copy puts the current picture into to. It reports the size, and copies
// nothing when to is not exactly that large.
func (s *Screen) Copy(to []byte) (width, height int, copied bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(to) != len(s.pixels) {
		return s.width, s.height, false
	}
	copy(to, s.pixels)
	return s.width, s.height, true
}

func (s *Screen) send(message []byte) {
	select {
	case s.output <- message:
	case <-s.closed:
	default:
		// The connection is stuck. Dropping input beats typing it all later.
	}
}

func (s *Screen) write() {
	for {
		select {
		case message := <-s.output:
			if _, err := s.conn.Write(message); err != nil {
				s.Close()
				return
			}
		case <-s.closed:
			return
		}
	}
}

// Pointer moves the mouse. buttons is a bit mask, with left as 1.
func (s *Screen) Pointer(x, y int, buttons byte) {
	width, height := s.Size()
	x, y = min(max(x, 0), width-1), min(max(y, 0), height-1)
	message := []byte{5, buttons}
	message = binary.BigEndian.AppendUint16(message, uint16(x))
	s.send(binary.BigEndian.AppendUint16(message, uint16(y)))
}

// Key presses or releases a key, given as an X11 keysym.
func (s *Screen) Key(keysym uint32, down bool) {
	message := []byte{4, 0, 0, 0}
	if down {
		message[1] = 1
	}
	s.send(binary.BigEndian.AppendUint32(message, keysym))
}

// Close ends the view.
func (s *Screen) Close() {
	s.once.Do(func() {
		close(s.closed)
		_ = s.conn.Close()
	})
}

func (s *Screen) read() error {
	for {
		kind, err := s.in.ReadByte()
		if err != nil {
			return err
		}
		switch kind {
		case 0:
			err = s.update()
		case 1: // Color maps are only used without true color.
			var head []byte
			if head, err = s.full(5); err == nil {
				_, err = s.in.Discard(int(binary.BigEndian.Uint16(head[3:])) * 6)
			}
		case 2: // Bell.
		case 3:
			if _, err = s.full(3); err == nil {
				var text string
				if text, err = s.text(); err == nil && s.events.Text != nil {
					s.events.Text(latin1(text))
				}
			}
		default:
			err = fmt.Errorf("unexpected VNC message %d", kind)
		}
		if err != nil {
			return err
		}
	}
}

func latin1(text string) string {
	runes := make([]rune, 0, len(text))
	for _, b := range []byte(text) {
		runes = append(runes, rune(b))
	}
	return string(runes)
}

func (s *Screen) update() error {
	head, err := s.full(3)
	if err != nil {
		return err
	}
	count := int(binary.BigEndian.Uint16(head[1:]))
	// Asking for the next change now keeps the picture moving on slow links.
	s.send(s.ask(true))
	resized := false
	for range count {
		head, err := s.full(12)
		if err != nil {
			return err
		}
		x, y := int(binary.BigEndian.Uint16(head)), int(binary.BigEndian.Uint16(head[2:]))
		w, h := int(binary.BigEndian.Uint16(head[4:])), int(binary.BigEndian.Uint16(head[6:]))
		encoding := int32(binary.BigEndian.Uint32(head[8:]))
		switch encoding {
		case encodingLastRect:
			s.events.Frame()
			return nil
		case encodingDesktopSize:
			if err := s.resize(w, h); err != nil {
				return err
			}
			resized = true
			continue
		case encodingExtendedSize:
			screens, err := s.full(4)
			if err != nil {
				return err
			}
			if _, err := s.in.Discard(int(screens[0]) * 16); err != nil {
				return err
			}
			if y == 0 && (w != s.width || h != s.height) {
				if err := s.resize(w, h); err != nil {
					return err
				}
				resized = true
			}
			continue
		}
		if x+w > s.width || y+h > s.height {
			return errors.New("the device sent pixels outside its screen")
		}
		if w == 0 || h == 0 {
			continue
		}
		area := rect{x, y, w, h}
		switch encoding {
		case encodingRaw:
			err = s.raw(area)
		case encodingCopyRect:
			err = s.copyRect(area)
		case encodingZRLE:
			err = s.zrleRect(area)
		case encodingTight:
			err = s.tightRect(area)
		default:
			err = fmt.Errorf("unexpected VNC encoding %d", encoding)
		}
		if err != nil {
			return err
		}
	}
	if resized {
		s.send(s.ask(false))
	}
	s.events.Frame()
	return nil
}

type rect struct{ x, y, w, h int }

// inflater keeps one zlib stream going across many pieces of data.
type inflater struct {
	piece  limited
	reader io.ReadCloser
}

// limited reads one message's worth of compressed bytes, after what the
// message before it left over.
type limited struct {
	rest []byte
	from *bufio.Reader
	left int
}

func (l *limited) Read(p []byte) (int, error) {
	if len(l.rest) > 0 {
		n := copy(p, l.rest)
		l.rest = l.rest[n:]
		return n, nil
	}
	if l.left == 0 {
		return 0, io.ErrUnexpectedEOF
	}
	n, err := l.from.Read(p[:min(len(p), l.left)])
	l.left -= n
	return n, err
}

// ReadByte stops zlib from adding its own read-ahead.
func (l *limited) ReadByte() (byte, error) {
	if len(l.rest) > 0 {
		b := l.rest[0]
		l.rest = l.rest[1:]
		return b, nil
	}
	if l.left == 0 {
		return 0, io.ErrUnexpectedEOF
	}
	l.left--
	return l.from.ReadByte()
}

func (f *inflater) next(from *bufio.Reader, size int) (io.Reader, error) {
	f.piece.from, f.piece.left = from, size
	if f.reader == nil {
		reader, err := zlib.NewReader(&f.piece)
		if err != nil {
			return nil, err
		}
		f.reader = reader
	}
	return f.reader, nil
}

// finish keeps what zlib hasn't read yet for the next message. It is normally
// a few bytes, because zlib can stop just before a block ends.
func (f *inflater) finish(from *bufio.Reader) error {
	if f.piece.left+len(f.piece.rest) > maxRest {
		return errData
	}
	rest := make([]byte, len(f.piece.rest)+f.piece.left)
	_, err := io.ReadFull(from, rest[copy(rest, f.piece.rest):])
	f.piece.rest, f.piece.left = rest, 0
	return err
}

const maxRest = 64 * 1024
