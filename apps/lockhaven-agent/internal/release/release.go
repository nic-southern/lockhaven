// Package release checks that an agent build was signed with the release key.
package release

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
)

// PublicKey is the base64 Ed25519 release key, set at build time with -X.
// Builds without one accept what Hub offers, checked by checksum only.
var PublicKey = ""

// Message is what gets signed: a build cannot be passed off as another
// version or platform.
func Message(platform, version, sha256 string) []byte {
	return []byte("lockhaven-agent-release-v1\n" + platform + "\n" + version + "\n" + strings.ToLower(sha256) + "\n")
}

// Verify reports whether signature covers this exact build.
func Verify(publicKey, platform, version, sha256, signature string) bool {
	key, err := base64.StdEncoding.DecodeString(publicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signature))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(key, Message(platform, version, sha256), sig)
}

// Newer reports whether candidate is a later release than current. Versions
// are major.minor.patch; anything else is never newer.
func Newer(candidate, current string) bool {
	next, ok := parse(candidate)
	if !ok {
		return false
	}
	now, ok := parse(current)
	if !ok {
		return false
	}
	for i := range next {
		if next[i] != now[i] {
			return next[i] > now[i]
		}
	}
	return false
}

func parse(version string) ([3]int, bool) {
	var out [3]int
	parts := strings.Split(strings.TrimSpace(version), ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, part := range parts {
		if part == "" || len(part) > 6 {
			return out, false
		}
		for _, char := range part {
			if char < '0' || char > '9' {
				return out, false
			}
			out[i] = out[i]*10 + int(char-'0')
		}
	}
	return out, true
}
