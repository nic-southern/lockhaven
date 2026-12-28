// Package tunnel runs a WireGuard connection inside this process. Nothing
// else on the computer gets a route through it, and it needs no admin rights.
package tunnel

import (
	"bufio"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
)

// Config is the part of a WireGuard configuration file the app uses.
type Config struct {
	Address    netip.Addr
	privateKey string
	publicKey  string
	Endpoint   string
	AllowedIPs []netip.Prefix
	Keepalive  int
}

func hexKey(value string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(raw) != 32 {
		return "", errors.New("not a WireGuard key")
	}
	return hex.EncodeToString(raw), nil
}

// ParseConfig reads the configuration Hub returns for an admin VPN profile.
// Settings the app does not use, such as DNS, are ignored.
func ParseConfig(text string) (Config, error) {
	var config Config
	section := ""
	scanner := bufio.NewScanner(strings.NewReader(text))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			next := strings.ToLower(line)
			if next == "[peer]" && section == "[peer]" {
				return Config{}, errors.New("the tunnel settings have more than one peer")
			}
			section = next
			continue
		}
		name, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		name = strings.ToLower(strings.TrimSpace(name))
		value = strings.TrimSpace(value)
		var err error
		switch section + name {
		case "[interface]address":
			first, _, _ := strings.Cut(value, ",")
			first, _, _ = strings.Cut(strings.TrimSpace(first), "/")
			config.Address, err = netip.ParseAddr(first)
		case "[interface]privatekey":
			config.privateKey, err = hexKey(value)
		case "[peer]publickey":
			config.publicKey, err = hexKey(value)
		case "[peer]endpoint":
			_, _, err = net.SplitHostPort(value)
			config.Endpoint = value
		case "[peer]allowedips":
			for part := range strings.SplitSeq(value, ",") {
				prefix, parseErr := netip.ParsePrefix(strings.TrimSpace(part))
				if parseErr != nil {
					err = parseErr
					break
				}
				config.AllowedIPs = append(config.AllowedIPs, prefix)
			}
		case "[peer]persistentkeepalive":
			config.Keepalive, err = strconv.Atoi(value)
		}
		if err != nil {
			// The value may be a private key, so only its name is reported.
			return Config{}, fmt.Errorf("the tunnel settings have a bad %s", name)
		}
	}
	if !config.Address.IsValid() || config.privateKey == "" ||
		config.publicKey == "" || config.Endpoint == "" || len(config.AllowedIPs) == 0 {
		return Config{}, errors.New("the tunnel settings are incomplete")
	}
	return config, nil
}

func (c Config) uapi(endpoint string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "private_key=%s\npublic_key=%s\nendpoint=%s\n",
		c.privateKey, c.publicKey, endpoint)
	fmt.Fprintf(&b, "persistent_keepalive_interval=%d\n", c.Keepalive)
	for _, prefix := range c.AllowedIPs {
		fmt.Fprintf(&b, "allowed_ip=%s\n", prefix)
	}
	return b.String()
}
