package tunnel

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

const mtu = 1420

// ErrAddress means the tunnel can never reach the address.
var ErrAddress = errors.New("the device address is not valid")

// Tunnel is a running WireGuard connection to Hub.
type Tunnel struct {
	device  *device.Device
	net     *netstack.Net
	allowed []netip.Prefix
}

// Up starts the tunnel. The first handshake happens in the background.
func Up(ctx context.Context, config Config) (*Tunnel, error) {
	endpoint, err := resolve(ctx, config.Endpoint)
	if err != nil {
		return nil, err
	}
	tun, stack, err := netstack.CreateNetTUN([]netip.Addr{config.Address}, nil, mtu)
	if err != nil {
		return nil, fmt.Errorf("start the tunnel: %w", err)
	}
	dev := device.NewDevice(tun, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	if err := dev.IpcSet(config.uapi(endpoint)); err != nil {
		dev.Close()
		return nil, errors.New("the tunnel settings were not accepted")
	}
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, fmt.Errorf("start the tunnel: %w", err)
	}
	return &Tunnel{device: dev, net: stack, allowed: config.AllowedIPs}, nil
}

func resolve(ctx context.Context, endpoint string) (string, error) {
	host, port, err := net.SplitHostPort(endpoint)
	if err != nil {
		return "", err
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(addresses) == 0 {
		return "", errors.New("the VPN address could not be found")
	}
	// WireGuard doesn't try a second address, and IPv4 is the one hubs have.
	chosen := addresses[0].Unmap()
	for _, address := range addresses {
		if address.Unmap().Is4() {
			chosen = address.Unmap()
			break
		}
	}
	return net.JoinHostPort(chosen.String(), port), nil
}

// Dial opens a TCP connection to a device through the tunnel.
func (t *Tunnel) Dial(ctx context.Context, address string, port int) (net.Conn, error) {
	ip, err := netip.ParseAddr(address)
	if err != nil || port < 1 || port > 65535 {
		return nil, ErrAddress
	}
	inside := false
	for _, prefix := range t.allowed {
		inside = inside || prefix.Contains(ip)
	}
	if !inside {
		return nil, ErrAddress
	}
	return t.net.DialContextTCPAddrPort(ctx, netip.AddrPortFrom(ip, uint16(port)))
}

// LastHandshake is zero until Hub has answered.
func (t *Tunnel) LastHandshake() time.Time {
	state, err := t.device.IpcGet()
	if err != nil {
		return time.Time{}
	}
	scanner := bufio.NewScanner(strings.NewReader(state))
	for scanner.Scan() {
		if value, ok := strings.CutPrefix(scanner.Text(), "last_handshake_time_sec="); ok {
			seconds, _ := strconv.ParseInt(value, 10, 64)
			if seconds > 0 {
				return time.Unix(seconds, 0)
			}
		}
	}
	return time.Time{}
}

// Close stops the tunnel and everything connected through it.
func (t *Tunnel) Close() { t.device.Close() }
