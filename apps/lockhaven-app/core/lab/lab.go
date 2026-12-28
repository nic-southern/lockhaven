// Package lab stands in for Hub's VPN server in tests and local development.
// It runs a WireGuard server in this process and passes open ports on to
// programs on this computer.
package lab

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"

	"golang.org/x/crypto/curve25519"
	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

// DeviceAddress is the only device behind the lab.
const DeviceAddress = "10.99.30.10"

const clientAddress = "10.99.100.9"

// Lab is a running VPN server.
type Lab struct {
	// ClientConfig is what Hub would hand to the app.
	ClientConfig string

	device *device.Device
	stack  *netstack.Net

	mu      sync.Mutex
	open    map[int]bool
	targets map[int]string
}

// filter drops packets to closed ports, the way Hub's firewall does: nothing
// is refused, so connections hang instead of failing.
type filter struct {
	tun.Device
	allow func(port int) bool
}

func (f *filter) Write(packets [][]byte, offset int) (int, error) {
	kept := packets[:0:0]
	for _, packet := range packets {
		ip := packet[offset:]
		if len(ip) >= 24 && ip[9] == 6 {
			tcp := ip[int(ip[0]&15)*4:]
			if len(tcp) >= 4 && !f.allow(int(tcp[2])<<8|int(tcp[3])) {
				continue
			}
		}
		kept = append(kept, packet)
	}
	if len(kept) > 0 {
		if _, err := f.Device.Write(kept, offset); err != nil {
			return 0, err
		}
	}
	return len(packets), nil
}

func newKey() ([]byte, []byte, error) {
	private := make([]byte, curve25519.ScalarSize)
	if _, err := rand.Read(private); err != nil {
		return nil, nil, err
	}
	public, err := curve25519.X25519(private, curve25519.Basepoint)
	return private, public, err
}

// Start runs the VPN server on a free port of this computer.
func Start() (*Lab, error) {
	private, public, err := newKey()
	if err != nil {
		return nil, err
	}
	clientPrivate, clientPublic, err := newKey()
	if err != nil {
		return nil, err
	}
	probe, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, err
	}
	port := probe.LocalAddr().(*net.UDPAddr).Port
	_ = probe.Close()

	wire, stack, err := netstack.CreateNetTUN([]netip.Addr{netip.MustParseAddr(DeviceAddress)}, nil, 1420)
	if err != nil {
		return nil, err
	}
	l := &Lab{stack: stack, open: map[int]bool{}, targets: map[int]string{}}
	dev := device.NewDevice(&filter{wire, l.isOpen}, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	settings := fmt.Sprintf("private_key=%s\nlisten_port=%d\npublic_key=%s\nallowed_ip=%s/32\n",
		hex.EncodeToString(private), port, hex.EncodeToString(clientPublic), clientAddress)
	if err := errors.Join(dev.IpcSet(settings), dev.Up()); err != nil {
		dev.Close()
		return nil, err
	}
	encode := base64.StdEncoding.EncodeToString
	l.device = dev
	l.ClientConfig = fmt.Sprintf(
		"[Interface]\nAddress = %s/32\nPrivateKey = %s\n\n[Peer]\nPublicKey = %s\n"+
			"Endpoint = 127.0.0.1:%d\nAllowedIPs = 10.99.0.0/16\nPersistentKeepalive = 25\n",
		clientAddress, encode(clientPrivate), encode(public), port)
	return l, nil
}

func (l *Lab) isOpen(port int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.open[port]
}

// Serve passes a port of the device on to a program on this computer. The
// port stays closed until Open.
func (l *Lab) Serve(port int, target string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	known := l.targets[port] != ""
	l.targets[port] = target
	if known {
		return nil
	}
	listener, err := l.stack.ListenTCPAddrPort(
		netip.AddrPortFrom(netip.MustParseAddr(DeviceAddress), uint16(port)))
	if err != nil {
		return err
	}
	go func() {
		for {
			from, err := listener.Accept()
			if err != nil {
				return
			}
			l.mu.Lock()
			target := l.targets[port]
			l.mu.Unlock()
			to, err := net.DialTimeout("tcp", target, 5*time.Second)
			if err != nil {
				_ = from.Close()
				continue
			}
			pass := func(to, from net.Conn) {
				_, _ = io.Copy(to, from)
				_ = to.Close()
				_ = from.Close()
			}
			go pass(to, from)
			go pass(from, to)
		}
	}()
	return nil
}

// Open lets the app through to a port.
func (l *Lab) Open(port int) { l.set(port, true) }

// Shut blocks a port again. What is connected through it freezes.
func (l *Lab) Shut(port int) { l.set(port, false) }

func (l *Lab) set(port int, open bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.open[port] = open
}

// Close stops the server.
func (l *Lab) Close() { l.device.Close() }
