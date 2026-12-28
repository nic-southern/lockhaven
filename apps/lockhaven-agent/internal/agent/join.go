package agent

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/collect"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/config"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/hub"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/proc"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/screen"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/version"
	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/wgkeys"
)

const (
	joinTunnel  = "lockhaven"
	maxJoinWait = time.Minute
)

var joinPoll = 5 * time.Second

func hubFile() string    { return filepath.Join(config.DefaultStateDir(), "hub") }
func secretFile() string { return filepath.Join(config.DefaultStateDir(), "join-secret") }

// HubURL is the Hub this device was installed for, or "".
func HubURL() string {
	raw, err := os.ReadFile(hubFile())
	if err != nil {
		return ""
	}
	address, err := cleanHubURL(string(raw))
	if err != nil {
		return ""
	}
	return address
}

func cleanHubURL(value string) (string, error) {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(value), "/"))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return "", fmt.Errorf("The Hub address is not valid.")
	}
	return parsed.String(), nil
}

func saveHubURL(value string) (string, error) {
	address, err := cleanHubURL(value)
	if err != nil {
		return "", err
	}
	return hubFile(), writePrivate(hubFile(), address)
}

func writePrivate(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(content+"\n"), 0o600)
}

// joinSecret survives a restart, so the code on screen stays the same.
func joinSecret() (string, error) {
	if raw, err := os.ReadFile(secretFile()); err == nil {
		if secret := strings.TrimSpace(string(raw)); len(secret) == 43 {
			return secret, nil
		}
	}
	seed := make([]byte, 32)
	if _, err := rand.Read(seed); err != nil {
		return "", err
	}
	secret := base64.RawURLEncoding.EncodeToString(seed)
	return secret, writePrivate(secretFile(), secret)
}

func dropJoinSecret() { _ = os.Remove(secretFile()) }

func pause(stop <-chan struct{}, wait time.Duration) bool {
	select {
	case <-stop:
		return false
	case <-time.After(wait):
		return true
	}
}

// joinUntilEnrolled shows a code until someone approves this device, then
// enrolls it. It returns false when stopped first.
func joinUntilEnrolled(stop <-chan struct{}, logf func(string)) bool {
	address := HubURL()
	if address == "" {
		logf("This device is not enrolled yet.")
		return false
	}
	client := hub.New(address)
	problem := ""
	wait := joinPoll
	for {
		done, err := joinOnce(stop, client, &problem, logf)
		if done {
			return true
		}
		if err != nil {
			logf(err.Error())
			publish(Status{State: StateOffline, Hub: address, Message: err.Error()})
		} else {
			wait = joinPoll
		}
		if !pause(stop, wait) {
			return false
		}
		if err != nil {
			wait = min(wait*2, maxJoinWait)
		}
	}
}

// joinOnce follows one code to its end. An error means Hub could not be asked;
// the same code is still good.
func joinOnce(stop <-chan struct{}, client *hub.Client, problem *string, logf func(string)) (bool, error) {
	secret, err := joinSecret()
	if err != nil {
		return false, err
	}
	host := collect.Host()
	offered := screen.Prepare()
	code, err := client.Join(hub.JoinRequest{
		Secret:       secret,
		Hostname:     host.Hostname,
		OSFamily:     host.OSFamily,
		OSVersion:    host.OSVersion,
		Architecture: host.Architecture,
		SerialNumber: host.SerialNumber,
		Manufacturer: host.Manufacturer,
		Model:        host.Model,
		AgentVersion: version.Version,
		ServiceTypes: serviceTypes(joinServices(host.OSFamily, offered)),
	})
	if err != nil {
		return false, err
	}

	for {
		status, err := client.JoinStatus(secret)
		if err != nil {
			return false, err
		}
		switch status {
		case "pending":
			publish(Status{
				State:   StateWaiting,
				Hub:     client.BaseURL,
				Code:    code,
				Message: *problem,
				Screen:  screen.Prepare().Note,
			})
		case "approved":
			publish(Status{State: StateJoining, Hub: client.BaseURL})
			refused, err := enrollApproved(client, secret, host, logf)
			if err != nil && !refused {
				return false, err
			}
			dropJoinSecret()
			if err != nil {
				logf(err.Error())
				*problem = err.Error()
				return false, nil
			}
			return true, nil
		case "declined":
			dropJoinSecret()
			publish(Status{State: StateDeclined, Hub: client.BaseURL})
			logf("This device was declined.")
			// Asking again is up to someone at the device.
			<-stop
			return false, nil
		case "expired":
			dropJoinSecret()
			return false, nil
		default:
			return false, fmt.Errorf("Hub sent an answer this agent does not know.")
		}
		if !pause(stop, joinPoll) {
			return false, nil
		}
	}
}

func joinServices(osFamily string, offer screen.Offer) []hub.ServiceIn {
	if osFamily != "linux" {
		return defaultServices(osFamily)
	}
	services := []hub.ServiceIn{{Type: "ssh", Protocol: "tcp", Port: 22}}
	if offer.Available {
		services = append(services, hub.ServiceIn{
			Type: "vnc", Protocol: "tcp", Port: screen.Port, Password: offer.Password,
		})
	}
	return services
}

func serviceTypes(services []hub.ServiceIn) []string {
	out := make([]string, 0, len(services))
	for _, service := range services {
		out = append(out, service.Type)
	}
	return out
}

// enrollApproved uses the approved secret as a one-time token. refused means
// Hub answered no, so a new approval is needed.
func enrollApproved(client *hub.Client, secret string, host collect.HostIdentity, logf func(string)) (refused bool, err error) {
	if err := wgkeys.RequireInstalled(); err != nil {
		return false, err
	}
	privateKey, publicKey, err := wgkeys.Generate()
	if err != nil {
		return false, err
	}
	offer := screen.Prepare()
	bound, apiErr, err := client.Enroll(hub.EnrollRequest{
		Token:              secret,
		Hostname:           host.Hostname,
		OSFamily:           host.OSFamily,
		OSVersion:          host.OSVersion,
		Architecture:       host.Architecture,
		SerialNumber:       host.SerialNumber,
		Manufacturer:       host.Manufacturer,
		Model:              host.Model,
		WireGuardPublicKey: publicKey,
		Services:           joinServices(host.OSFamily, offer),
	})
	if err != nil {
		if apiErr.Error != "" {
			return true, fmt.Errorf("%s", apiErr.Error)
		}
		return false, err
	}

	if host.OSFamily == "linux" {
		if err := setAsideTunnel(joinTunnel); err != nil {
			return true, err
		}
	}
	state := config.State{BaseURL: client.BaseURL, Hostname: host.Hostname, TunnelName: joinTunnel}
	if _, _, err := ApplyBind(&state, bound, privateKey, true); err != nil {
		if _, _, loadErr := config.Load(); loadErr != nil {
			return true, err
		}
		// Enrolled, but the tunnel did not start. Check-ins report that.
		logf(err.Error())
	}
	if err := offer.Accept(); err != nil {
		logf(err.Error())
	}
	return false, nil
}

// setAsideTunnel makes room for the new key. The old settings stay next to it.
func setAsideTunnel(name string) error {
	if !wgkeys.TunnelConfigExists(name) {
		return nil
	}
	_ = proc.RunDefault("systemctl", "disable", "--now", "wg-quick@"+name)
	path := "/etc/wireguard/" + name + ".conf"
	return os.Rename(path, path+".replaced")
}
