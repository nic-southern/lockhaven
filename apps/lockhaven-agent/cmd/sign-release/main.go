// Command sign-release signs agent builds with the release key. It runs where
// images are built; the key must never be on the Hub.
//
//	sign-release new-key                       print a new private key
//	sign-release public-key                    print the key agents embed
//	sign-release sign <platform> <version> <file>   print a signature
//
// The private key is read from the file named by RELEASE_KEY_FILE.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/nic-southern/lockhaven/apps/lockhaven-agent/internal/release"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "sign-release:", err)
		os.Exit(1)
	}
}

func loadKey() (ed25519.PrivateKey, error) {
	raw, err := os.ReadFile(os.Getenv("RELEASE_KEY_FILE"))
	if err != nil {
		return nil, errors.New("RELEASE_KEY_FILE can't be read")
	}
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("the release key is not valid")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

func run(args []string) error {
	encode := base64.StdEncoding.EncodeToString
	if len(args) == 1 && args[0] == "new-key" {
		seed := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return err
		}
		fmt.Println(encode(seed))
		return nil
	}
	if !(len(args) == 1 && args[0] == "public-key") && !(len(args) == 4 && args[0] == "sign") {
		return errors.New("use new-key, public-key or sign <platform> <version> <file>")
	}
	key, err := loadKey()
	if err != nil {
		return err
	}
	public := encode(key.Public().(ed25519.PublicKey))
	if args[0] == "public-key" {
		fmt.Println(public)
		return nil
	}
	body, err := os.ReadFile(args[3])
	if err != nil {
		return err
	}
	sum := sha256.Sum256(body)
	fmt.Println(encode(ed25519.Sign(key, release.Message(args[1], args[2], hex.EncodeToString(sum[:])))))
	return nil
}
