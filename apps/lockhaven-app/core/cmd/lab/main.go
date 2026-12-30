// Command lab is a stand-in Console for working on the app without a real one.
// It signs anybody in, runs a VPN server, and passes one device on to an SSH
// and a VNC server on this computer. Never expose it to a network.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/nic-southern/lockhaven/apps/lockhaven-app/core/lab"
)

type object = map[string]any

type session struct {
	service string
	device  string
	expires time.Time
}

type console struct {
	vpn   *lab.Lab
	ca    ssh.Signer
	delay time.Duration
	// password is the VNC password saved for every device.
	password string

	mu       sync.Mutex
	sessions map[string]*session
	profile  object
	next     int
	requests []object
	phones   []object
}

var ports = map[string]int{"ssh": 22, "vnc": 5900}

func main() {
	listen := flag.String("listen", "127.0.0.1:3900", "address of the stand-in Console")
	sshTarget := flag.String("ssh", "127.0.0.1:22", "SSH server behind the device")
	vncTarget := flag.String("vnc", "127.0.0.1:5900", "VNC server behind the device")
	caFile := flag.String("ca", "", "write the public key that signs logins here, for TrustedUserCAKeys")
	password := flag.String("password", "", "VNC password the Console has saved, if any")
	delay := flag.Duration("delay", time.Second, "how long the VPN takes to open a new session")
	flag.Parse()

	vpn, err := lab.Start()
	check(err)
	check(vpn.Serve(22, *sshTarget))
	check(vpn.Serve(5900, *vncTarget))
	_, private, err := ed25519.GenerateKey(rand.Reader)
	check(err)
	ca, err := ssh.NewSignerFromKey(private)
	check(err)
	if *caFile != "" {
		check(os.WriteFile(*caFile, ssh.MarshalAuthorizedKey(ca.PublicKey()), 0o644)) // #nosec G306 -- a public key
	}
	c := &console{vpn: vpn, ca: ca, delay: *delay, password: *password, sessions: map[string]*session{}}
	go func() {
		for range time.Tick(200 * time.Millisecond) {
			c.sync()
		}
	}()
	server := &http.Server{Addr: *listen, Handler: c, ReadHeaderTimeout: 5 * time.Second}
	log.Printf("stand-in Console on http://%s", *listen)
	check(server.ListenAndServe())
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

// sync opens the ports of live sessions and blocks the rest.
func (c *console) sync() {
	c.mu.Lock()
	defer c.mu.Unlock()
	live := map[string]bool{}
	for id, s := range c.sessions {
		if time.Now().After(s.expires) {
			delete(c.sessions, id)
			continue
		}
		live[s.service] = true
	}
	for service, port := range ports {
		if live[service] {
			time.AfterFunc(c.delay, func() { c.vpn.Open(port) })
		} else {
			c.vpn.Shut(port)
		}
	}
}

func (c *console) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/field/auth":
		// Only the port is taken from the request, so this can't send anybody
		// to another computer.
		asked, err := url.Parse(r.URL.Query().Get("redirect_uri"))
		if err != nil {
			http.Error(w, "bad redirect", http.StatusBadRequest)
			return
		}
		port, err := strconv.ParseUint(asked.Port(), 10, 16)
		if err != nil {
			http.Error(w, "bad redirect", http.StatusBadRequest)
			return
		}
		query := url.Values{"code": {"lab"}, "state": {r.URL.Query().Get("state")}}.Encode()
		// The host is fixed and the port is a parsed number.
		// nosemgrep: go.lang.security.injection.open-redirect.open-redirect
		http.Redirect(w, r, "http://127.0.0.1:"+strconv.FormatUint(port, 10)+"/callback?"+query, http.StatusFound)
		return
	case "/api/field/auth/exchange":
		reply(w, object{
			"token": "lab-token", "sessionId": "lab", "expiresAt": time.Now().Add(12 * time.Hour).UTC(),
			"user": object{"id": "lab-user", "email": "person@example.com", "name": "Lab person"},
		})
		return
	case "/api/field/auth/revoke":
		reply(w, object{})
		return
	case "/lab/ask":
		c.ask()
		return
	case "/api/app/requests":
		c.stream(w, r)
		return
	}
	procedure, found := strings.CutPrefix(r.URL.Path, "/api/trpc/")
	if !found || r.Header.Get("Authorization") != "Bearer lab-token" {
		w.WriteHeader(http.StatusUnauthorized)
		reply(w, object{"error": object{"message": "Sign in to continue."}})
		return
	}
	input := object{}
	if r.Method == http.MethodPost {
		_ = json.NewDecoder(r.Body).Decode(&input)
	}
	data, err := c.call(procedure, input)
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		reply(w, object{"error": object{"message": err.Error()}})
		return
	}
	reply(w, object{"result": object{"data": data}})
}

func reply(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(body)
}

// ask adds a request, as if Claude wanted to open a session.
func (c *console) ask() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.next++
	c.requests = append(c.requests, object{
		"id": fmt.Sprintf("lab-request-%d", c.next), "type": "session",
		"title": "Claude wants to open SSH to Cabinet 03", "detail": "For 30 minutes.",
		"reason": "Check why the kiosk restarts", "expiresAt": time.Now().Add(5 * time.Minute).UTC(),
	})
}

// waiting returns the requests that nobody answered yet.
func (c *console) waiting() []object {
	c.mu.Lock()
	defer c.mu.Unlock()
	left := []object{}
	for _, request := range c.requests {
		if expires, _ := request["expiresAt"].(time.Time); time.Now().Before(expires) {
			left = append(left, request)
		}
	}
	c.requests = left
	return left
}

// stream sends the waiting requests whenever they change, and once a minute.
func (c *console) stream(w http.ResponseWriter, r *http.Request) {
	token := r.Header.Get("Authorization")
	if token != "Bearer lab-token" && token != "Bearer lab-phone" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	last, sent := "", time.Time{}
	for r.Context().Err() == nil {
		waiting := c.waiting()
		if now := fmt.Sprint(waiting); now != last || time.Since(sent) > 55*time.Second {
			last, sent = now, time.Now()
			_, _ = w.Write([]byte("data: "))
			// The encoder ends the line, and an empty one ends the event.
			_ = json.NewEncoder(w).Encode(object{"requests": waiting})
			_, _ = w.Write([]byte("\n"))
			_ = http.NewResponseController(w).Flush()
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func (c *console) call(procedure string, input object) (any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	group, _ := input["groupId"].(string)
	minutes, _ := input["minutes"].(float64)
	length := time.Duration(minutes * float64(time.Minute))
	switch procedure {
	case "devices.list":
		return devices(), nil
	case "adminVpn.list":
		if c.profile == nil {
			return []object{}, nil
		}
		return []object{c.profile}, nil
	case "adminVpn.create":
		c.profile = object{
			"id": "lab-tunnel", "organizationId": input["organizationId"], "label": input["label"],
			"isOwnProfile": true, "revokedAt": nil, "requireSessions": false,
		}
		return object{"profile": c.profile, "config": c.vpn.ClientConfig}, nil
	case "adminVpn.reissue":
		return object{"profile": c.profile, "config": c.vpn.ClientConfig}, nil
	case "adminVpn.update":
		c.profile["requireSessions"] = input["requireSessions"]
		return c.profile, nil
	case "sessionApprovals.settings":
		return object{"required": true, "phones": append([]object{}, c.phones...)}, nil
	case "sessionApprovals.addPhone":
		c.phones = []object{{"id": "lab-phone", "label": input["label"]}}
		return object{"id": "lab-phone", "token": "lab-phone"}, nil
	case "sessionApprovals.removePhone":
		c.phones = nil
		return object{"removed": true}, nil
	case "sessionApprovals.decide":
		for i, request := range c.requests {
			if request["id"] == input["id"] {
				c.requests = append(append([]object{}, c.requests[:i]...), c.requests[i+1:]...)
				log.Printf("%v: %v", request["id"], input["decision"])
				return object{"status": "done"}, nil
			}
		}
		return nil, fmt.Errorf("this request was already answered or has expired")
	case "accessSessions.active":
		live := []object{}
		for id, s := range c.sessions {
			name := ""
			for _, d := range devices() {
				if d["id"] == s.device {
					name, _ = d["displayName"].(string)
				}
			}
			live = append(live, object{
				"groupId": id, "serviceType": s.service, "reason": "Started in the lab", "isOwn": true,
				"expiresAt": s.expires.UTC(), "tunnels": []any{c.profile["label"], "Another computer"},
				"devices": []object{{
					"deviceId": s.device, "deviceName": name, "address": lab.DeviceAddress, "port": ports[s.service],
				}},
			})
		}
		return live, nil
	case "accessSessions.start":
		service, _ := input["serviceType"].(string)
		if ports[service] == 0 || input["reason"] == "" {
			return nil, fmt.Errorf("a service and a reason are needed")
		}
		if c.profile["requireSessions"] != true {
			return nil, fmt.Errorf("the tunnel does not require sessions")
		}
		c.next++
		group = fmt.Sprintf("lab-%d", c.next)
		s := &session{service: service, device: targetDevice(input), expires: time.Now().Add(length)}
		c.sessions[group] = s
		log.Printf("session %s: %s for %v", group, service, length)
		return object{
			"status": "active", "groupId": group, "expiresAt": s.expires.UTC(),
			"devices": []object{{"address": lab.DeviceAddress, "port": ports[service]}},
		}, nil
	case "accessSessions.extend", "accessSessions.end", "accessSessions.sshCertificate", "accessSessions.screenPassword":
		s := c.sessions[group]
		if s == nil {
			return nil, fmt.Errorf("this session already ended")
		}
		switch procedure {
		case "accessSessions.extend":
			s.expires = s.expires.Add(length)
			return object{"groupId": group, "expiresAt": s.expires.UTC()}, nil
		case "accessSessions.end":
			delete(c.sessions, group)
			log.Printf("session %s ended", group)
			return object{"ended": 1}, nil
		case "accessSessions.screenPassword":
			if s.service != "vnc" {
				return nil, fmt.Errorf("this is not a VNC session")
			}
			if c.password == "" {
				return object{"password": nil}, nil
			}
			return object{"password": c.password}, nil
		}
		text, _ := input["publicKey"].(string)
		key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(text))
		if err != nil {
			return nil, err
		}
		cert := &ssh.Certificate{
			Key: key, CertType: ssh.UserCert, KeyId: group, ValidPrincipals: loginUsers,
			ValidAfter:  uint64(time.Now().Add(-time.Minute).Unix()), // #nosec G115
			ValidBefore: uint64(s.expires.Unix()),                    // #nosec G115
			Permissions: ssh.Permissions{Extensions: map[string]string{"permit-pty": ""}},
		}
		if err := cert.SignCert(rand.Reader, c.ca); err != nil {
			return nil, err
		}
		return object{
			"certificates": []string{string(ssh.MarshalAuthorizedKey(cert))}, "loginUsers": loginUsers,
		}, nil
	}
	return nil, fmt.Errorf("the stand-in Console does not have %s", procedure)
}

// loginUsers are the accounts certificates work for, in the order the real
// Console gives them.
var loginUsers = []string{"root", "tech"}

func targetDevice(input object) string {
	target, _ := input["target"].(map[string]any)
	ids, _ := target["deviceIds"].([]any)
	if len(ids) == 0 {
		return ""
	}
	id, _ := ids[0].(string)
	return id
}

func devices() []object {
	row := func(id, name, site, version, state string, more object) object {
		device := object{
			"id": id, "organizationId": "lab", "siteName": site, "hostname": strings.ToLower(strings.ReplaceAll(name, " ", "-")),
			"displayName": name, "osFamily": "linux", "osVersion": version, "connectivity": state,
			"lastSeenAt": time.Now().Add(-50 * time.Hour).UTC(), "archivedAt": nil,
			"infrastructure": false, "sshCertificatesEnabled": false,
		}
		for name, value := range more {
			device[name] = value
		}
		return device
	}
	return []object{
		row("00000000-0000-4000-8000-000000000001", "Cabinet 03", "North Hall", "Debian 13", "online", object{"sshCertificatesEnabled": true}),
		row("00000000-0000-4000-8000-000000000002", "Cabinet 04", "North Hall", "Debian 13", "online", nil),
		row("00000000-0000-4000-8000-000000000003", "Cabinet 05", "North Hall", "Debian 13", "offline", nil),
		row("00000000-0000-4000-8000-000000000004", "Warehouse Demo Cabinet 2", "Warehouse", "Debian 13", "online", object{"assetTag": "LH-0042"}),
		row("00000000-0000-4000-8000-000000000005", "Bench PC", "Warehouse", "Debian 13", "online", object{"infrastructure": true}),
	}
}
