// Command package-deb builds the Debian installer for the agent.
//
//	package-deb <amd64|arm64> <version> <agent binary> <output>
//
// The output still needs a Hub address: Hub writes its own into hubSlot when
// the package is downloaded.
package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"embed"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

//go:embed files
var files embed.FS

// hubSlot has a fixed width so filling it in moves nothing. Keep it in step
// with HUB_URL_SLOT in apps/web/lib/agent-package.ts.
var hubSlot = "@LOCKHAVEN_HUB_URL@" + strings.Repeat("#", 181)

var (
	versionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	// The same input gives the same package.
	timestamp = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
)

type entry struct {
	path string
	mode int64
	body []byte
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "package-deb:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) != 4 || (args[0] != "amd64" && args[0] != "arm64") || !versionPattern.MatchString(args[1]) {
		return errors.New("use package-deb <amd64|arm64> <version> <agent binary> <output>")
	}
	binary, err := os.ReadFile(args[2])
	if err != nil {
		return err
	}
	deb, err := build(args[0], args[1], binary)
	if err != nil {
		return err
	}
	return os.WriteFile(args[3], deb, 0o644)
}

func text(name string) []byte {
	raw, err := files.ReadFile("files/" + name)
	if err != nil {
		panic(err)
	}
	return raw
}

func build(arch, version string, binary []byte) ([]byte, error) {
	data, err := tarball([]entry{
		{"./usr/sbin/lockhaven-agent", 0o755, binary},
		{"./usr/lib/systemd/system/lockhaven-agent.service", 0o644, text("lockhaven-agent.service")},
		{"./usr/lib/systemd/system/lockhaven-screen.service", 0o644, text("lockhaven-screen.service")},
		{"./usr/share/applications/lockhaven-agent.desktop", 0o644, text("lockhaven-agent.desktop")},
	})
	if err != nil {
		return nil, err
	}
	var packed bytes.Buffer
	zip, _ := gzip.NewWriterLevel(&packed, gzip.BestCompression)
	if _, err := zip.Write(data); err != nil {
		return nil, err
	}
	if err := zip.Close(); err != nil {
		return nil, err
	}

	control := strings.NewReplacer(
		"{{VERSION}}", version,
		"{{ARCH}}", arch,
		"{{SIZE}}", fmt.Sprint(len(data)/1024),
	).Replace(string(text("control")))
	postinst := strings.Replace(string(text("postinst")), "{{HUB_URL}}", hubSlot, 1)
	// Left uncompressed, so the address can be filled in later.
	meta, err := tarball([]entry{
		{"./control", 0o644, []byte(control)},
		{"./preinst", 0o755, text("preinst")},
		{"./postinst", 0o755, []byte(postinst)},
		{"./prerm", 0o755, text("prerm")},
		{"./postrm", 0o755, text("postrm")},
	})
	if err != nil {
		return nil, err
	}
	if bytes.Count(meta, []byte(hubSlot)) != 1 {
		return nil, errors.New("the package needs exactly one place for the Hub address")
	}

	var out bytes.Buffer
	out.WriteString("!<arch>\n")
	for _, member := range []struct {
		name string
		body []byte
	}{
		{"debian-binary", []byte("2.0\n")},
		{"control.tar", meta},
		{"data.tar.gz", packed.Bytes()},
	} {
		fmt.Fprintf(&out, "%-16s%-12d%-6d%-6d%-8s%-10d`\n", member.name, timestamp.Unix(), 0, 0, "100644", len(member.body))
		out.Write(member.body)
		if len(member.body)%2 == 1 {
			out.WriteByte('\n')
		}
	}
	return out.Bytes(), nil
}

func tarball(entries []entry) ([]byte, error) {
	var out bytes.Buffer
	archive := tar.NewWriter(&out)
	made := map[string]bool{}
	for _, item := range entries {
		parts := strings.Split(item.path, "/")
		for i := 1; i < len(parts); i++ {
			dir := strings.Join(parts[:i], "/") + "/"
			if made[dir] {
				continue
			}
			made[dir] = true
			if err := archive.WriteHeader(&tar.Header{
				Typeflag: tar.TypeDir, Name: dir, Mode: 0o755,
				Uname: "root", Gname: "root", ModTime: timestamp, Format: tar.FormatGNU,
			}); err != nil {
				return nil, err
			}
		}
		if err := archive.WriteHeader(&tar.Header{
			Typeflag: tar.TypeReg, Name: item.path, Mode: item.mode, Size: int64(len(item.body)),
			Uname: "root", Gname: "root", ModTime: timestamp, Format: tar.FormatGNU,
		}); err != nil {
			return nil, err
		}
		if _, err := archive.Write(item.body); err != nil {
			return nil, err
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
