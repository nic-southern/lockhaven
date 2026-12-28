package release

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

func TestSignatureCoversTheExactBuild(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.StdEncoding.EncodeToString
	key, sum := encode(public), strings.Repeat("ab", 32)
	sig := encode(ed25519.Sign(private, Message("linux-amd64", "1.2.3", sum)))
	if !Verify(key, "linux-amd64", "1.2.3", sum, sig+"\n") {
		t.Fatal("refused a good signature")
	}
	for _, bad := range [][5]string{
		{key, "linux-arm64", "1.2.3", sum, sig},
		{key, "linux-amd64", "1.2.4", sum, sig},
		{key, "linux-amd64", "1.2.3", strings.Repeat("cd", 32), sig},
		{key, "linux-amd64", "1.2.3", sum, ""},
		{"", "linux-amd64", "1.2.3", sum, sig},
	} {
		if Verify(bad[0], bad[1], bad[2], bad[3], bad[4]) {
			t.Fatalf("accepted %v", bad)
		}
	}
}

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		candidate, current string
		want               bool
	}{
		{"0.10.0", "0.9.9", true}, {"1.0.0", "0.9.9", true}, {"0.4.1", "0.4.0", true},
		{"0.4.0", "0.4.0", false}, {"0.3.9", "0.4.0", false}, {"", "0.4.0", false},
		{"1.0", "0.4.0", false}, {"1.0.0-beta", "0.4.0", false}, {"-1.0.0", "0.0.0", false},
	} {
		if got := Newer(c.candidate, c.current); got != c.want {
			t.Fatalf("Newer(%q, %q) = %v", c.candidate, c.current, got)
		}
	}
}
