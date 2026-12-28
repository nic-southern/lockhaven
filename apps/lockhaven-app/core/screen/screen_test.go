package screen

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"errors"
	"fmt"

	"image"
	"io"
	"math/rand/v2"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func need(t *testing.T, programs ...string) {
	for _, program := range programs {
		if _, err := exec.LookPath(program); err != nil {
			t.Skipf("%s is not installed", program)
		}
	}
}

func run(t *testing.T, display string, name string, args ...string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Env = append(os.Environ(), "DISPLAY="+display)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	return cmd
}

func freePort(t *testing.T) int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func connect(t *testing.T, port int) net.Conn {
	t.Helper()
	for range 100 {
		if conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port)); err == nil {
			return conn
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("the VNC server did not start")
	return nil
}

// server starts a real one. kind is Xtigervnc or x11vnc over Xvfb.
func server(t *testing.T, kind, display string) int {
	port := freePort(t)
	password := filepath.Join(t.TempDir(), "passwd")
	if kind == "Xtigervnc" {
		need(t, "Xtigervnc", "tigervncpasswd")
		cmd := exec.Command("tigervncpasswd", "-f")
		cmd.Stdin = bytes.NewReader([]byte("cabinet1\n"))
		data, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(password, data, 0o600); err != nil {
			t.Fatal(err)
		}
		run(t, "", "Xtigervnc", display, "-geometry", "900x700", "-depth", "24",
			"-rfbport", fmt.Sprint(port), "-SecurityTypes", "VncAuth", "-PasswordFile", password, "-localhost")
		return port
	}
	need(t, "Xvfb", "x11vnc")
	run(t, "", "Xvfb", display, "-screen", "0", "900x700x24")
	time.Sleep(time.Second)
	run(t, display, "x11vnc", "-display", display, "-passwd", "cabinet1", "-rfbport", fmt.Sprint(port),
		"-forever", "-shared", "-localhost", "-quiet", "-noxdamage", "-nocursor")
	return port
}

// capture reads the display directly, as four bytes per pixel.
func capture(t *testing.T, display string) []byte {
	t.Helper()
	cmd := exec.Command("sh", "-c", "xwd -root -silent | convert xwd:- -depth 8 rgba:-")
	cmd.Env = append(os.Environ(), "DISPLAY="+display)
	data, err := cmd.Output()
	if err != nil || len(data) != 900*700*4 {
		t.Fatal(len(data), err)
	}
	return data
}

// worst is the largest average difference over any 20 pixel square, so a small
// broken area can't hide in a large good one. The bottom right corner is left
// out: the mouse pointer rests there, and only some servers draw it.
func worst(s *Screen, want []byte) (int, image.Point) {
	w, h := s.Size()
	got := make([]byte, w*h*4)
	s.Copy(got)
	largest, place := 0, image.Point{}
	for by := 0; by+20 <= h; by += 20 {
		for bx := 0; bx+20 <= w; bx += 20 {
			if bx+60 > w && by+60 > h {
				continue
			}
			sum := 0
			for y := by; y < by+20; y++ {
				for x := bx; x < bx+20; x++ {
					for i := (y*w + x) * 4; i < (y*w+x)*4+3; i++ {
						d := int(got[i]) - int(want[i])
						sum += max(d, -d)
					}
				}
			}
			if sum = (sum + 1199) / 1200; sum > largest {
				largest, place = sum, image.Pt(bx, by)
			}
		}
	}
	return largest, place
}

func TestPictureMatchesRealServers(t *testing.T) {
	need(t, "xwd", "xterm", "xdotool", "convert")
	photo := filepath.Join(t.TempDir(), "photo.png")
	if out, err := exec.Command("convert", "-size", "360x400", "plasma:tomato-steelblue", photo).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	cases := []struct {
		server    string
		name      string
		encodings []int32
		allowed   int
	}{
		{"Xtigervnc", "raw", []int32{encodingRaw}, 0},
		{"Xtigervnc", "zrle", []int32{encodingZRLE, encodingCopyRect}, 0},
		{"Xtigervnc", "tight", []int32{encodingTight, encodingCopyRect, encodingLastRect}, 0},
		{"Xtigervnc", "default", encodings, 12},
		{"x11vnc", "zrle", []int32{encodingZRLE, encodingCopyRect}, 0},
		{"x11vnc", "tight", []int32{encodingTight, encodingCopyRect, encodingLastRect}, 0},
		{"x11vnc", "default", encodings, 12},
	}
	for i, c := range cases {
		t.Run(c.server+"/"+c.name, func(t *testing.T) {
			t.Parallel()
			display := fmt.Sprintf(":%d", 70+i)
			port := server(t, c.server, display)
			s, err := open(context.Background(), connect(t, port), "cabinet1",
				Events{Frame: func() {}, Ended: func(error) {}}, c.encodings)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			// The windows must not overlap: TigerVNC sends a wrong copy then, which
			// its own viewer shows too.
			run(t, display, "display", "-geometry", "+530+100", photo)
			run(t, display, "xterm", "-geometry", "60x20+20+20", "-e", "ls -la /usr/bin; sleep 60")
			time.Sleep(1500 * time.Millisecond)
			move := exec.Command("sh", "-c", `xdotool mousemove 899 699; for x in 40 120; do xdotool search --class xterm windowmove $x $x; sleep 0.7; done`)
			move.Env = append(os.Environ(), "DISPLAY="+display)
			if out, err := move.CombinedOutput(); err != nil {
				t.Fatal(err, string(out))
			}
			var difference int
			var place image.Point
			for range 12 { // The server may still be sending the last change.
				time.Sleep(250 * time.Millisecond)
				if difference, place = worst(s, capture(t, display)); difference <= c.allowed {
					return
				}
			}
			t.Fatalf("the picture is off by %d at %v, allowed %d", difference, place, c.allowed)
		})
	}
}

func TestTypingAndPasswords(t *testing.T) {
	need(t, "xterm")
	port := server(t, "Xtigervnc", ":85")
	events := Events{Frame: func() {}, Ended: func(error) {}}
	if _, err := Open(context.Background(), connect(t, port), "nope", events); !errors.Is(err, ErrPassword) {
		t.Fatalf("wrong password: %v", err)
	}
	s, err := Open(context.Background(), connect(t, port), "cabinet1", events)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	typed := filepath.Join(t.TempDir(), "typed")
	run(t, ":85", "xterm", "-geometry", "60x20+0+0", "-e", "head -n1 > "+typed)
	time.Sleep(1500 * time.Millisecond)
	s.Pointer(100, 100, 0)
	s.Pointer(100, 100, 1)
	s.Pointer(100, 100, 0)
	for _, key := range []uint32{'o', 'k', 'A', 0xff0d} {
		s.Key(key, true)
		s.Key(key, false)
	}
	for range 40 {
		if data, _ := os.ReadFile(typed); string(data) == "okA\n" {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	data, _ := os.ReadFile(typed)
	t.Fatalf("typed %q", data)
}

// A broken or hostile device must cause an error, never a crash.
func TestDamagedPicturesAreRefused(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	for i := range 4000 {
		update := []byte{0, 0, 0, 2}
		for _, encoding := range []int32{encodings[random.IntN(len(encodings))], encodingTight} {
			for range 2 {
				update = binary.BigEndian.AppendUint16(update, uint16(random.IntN(40)))
			}
			for range 2 {
				update = binary.BigEndian.AppendUint16(update, uint16(random.IntN(90)))
			}
			update = binary.BigEndian.AppendUint32(update, uint32(encoding))
			for range random.IntN(300) {
				update = append(update, byte(random.Uint32()>>random.IntN(8)))
			}
		}
		s := fromBytes(update)
		if err := s.resize(100, 100); err != nil {
			t.Fatal(err)
		}
		if err := s.read(); err == nil {
			t.Fatalf("case %d ended without an error", i)
		}
	}
}

func fromBytes(data []byte) *Screen {
	return &Screen{
		in: bufio.NewReader(bytes.NewReader(data)), events: Events{Frame: func() {}},
		output: make(chan []byte, 8), closed: make(chan struct{}),
	}
}

// zlib can hand over the last pixel of a message before it has read the
// message's last bytes. They still belong to the stream.
func TestCompressedStreamGoesOnAcrossMessages(t *testing.T) {
	random := rand.New(rand.NewPCG(3, 4))
	var packed bytes.Buffer
	writer := zlib.NewWriter(&packed)
	var stream inflater
	for _, size := range []int{32768, 100, 32668, 1, 65535, 32768, 5000} {
		want := make([]byte, size)
		for i := range want {
			want[i] = byte(random.IntN(12))
		}
		packed.Reset()
		_, _ = writer.Write(want)
		_ = writer.Flush()
		from := bufio.NewReader(bytes.NewReader(append(bytes.Clone(packed.Bytes()), 'x')))
		in, err := stream.next(from, packed.Len())
		if err != nil {
			t.Fatal(err)
		}
		got := make([]byte, size)
		if _, err := io.ReadFull(in, got); err != nil {
			t.Fatalf("%d bytes: %v", size, err)
		}
		if err := stream.finish(from); err != nil {
			t.Fatal(err)
		}
		if after, _ := from.ReadByte(); after != 'x' || !bytes.Equal(got, want) {
			t.Fatalf("%d bytes came out wrong", size)
		}
	}
}
