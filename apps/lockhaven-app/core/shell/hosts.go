package shell

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/crypto/ssh"
)

// KnownHosts remembers the SSH host key of each device by its Hub ID, because
// tunnel addresses can move to another device. The tunnel already checks which
// device answers, so a key is accepted the first time it is seen.
type KnownHosts struct {
	path     string
	deviceID string
}

var hostsFile sync.Mutex

// HostChangedError means a device answered with a different key than before.
type HostChangedError struct{ Fingerprint string }

func (e *HostChangedError) Error() string {
	return "the device has a different SSH key than last time"
}

// NewKnownHosts checks one device against the keys saved at path.
func NewKnownHosts(path, deviceID string) *KnownHosts {
	return &KnownHosts{path: path, deviceID: deviceID}
}

type savedKey struct {
	Type string `json:"type"`
	Key  string `json:"key"`
}

func (h *KnownHosts) load() (map[string]savedKey, error) {
	saved := map[string]savedKey{}
	data, err := os.ReadFile(h.path)
	if errors.Is(err, fs.ErrNotExist) {
		return saved, nil
	}
	if err != nil {
		return nil, err
	}
	return saved, json.Unmarshal(data, &saved)
}

func (h *KnownHosts) store(saved map[string]savedKey) error {
	data, err := json.MarshalIndent(saved, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(h.path), 0o700); err != nil {
		return err
	}
	next := h.path + ".new"
	if err := os.WriteFile(next, data, 0o600); err != nil {
		return err
	}
	return os.Rename(next, h.path)
}

// Algorithms asks for the kind of key that is already saved, so a device with
// several keys isn't mistaken for a changed one.
func (h *KnownHosts) Algorithms(string) []string {
	hostsFile.Lock()
	defer hostsFile.Unlock()
	saved, err := h.load()
	if err != nil {
		return nil
	}
	key, ok := saved[h.deviceID]
	if !ok {
		return nil
	}
	if key.Type == ssh.KeyAlgoRSA {
		return []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}
	}
	return []string{key.Type}
}

// Check is an ssh.HostKeyCallback.
func (h *KnownHosts) Check(_ string, _ net.Addr, key ssh.PublicKey) error {
	hostsFile.Lock()
	defer hostsFile.Unlock()
	saved, err := h.load()
	if err != nil {
		return err
	}
	if known, ok := saved[h.deviceID]; ok {
		expected, err := base64.StdEncoding.DecodeString(known.Key)
		if err != nil || !bytes.Equal(expected, key.Marshal()) {
			return &HostChangedError{Fingerprint: ssh.FingerprintSHA256(key)}
		}
		return nil
	}
	saved[h.deviceID] = savedKey{
		Type: key.Type(), Key: base64.StdEncoding.EncodeToString(key.Marshal()),
	}
	return h.store(saved)
}

// Forget drops the saved key, after the person says the device was reinstalled.
func (h *KnownHosts) Forget() error {
	hostsFile.Lock()
	defer hostsFile.Unlock()
	saved, err := h.load()
	if err != nil {
		return err
	}
	delete(saved, h.deviceID)
	return h.store(saved)
}
