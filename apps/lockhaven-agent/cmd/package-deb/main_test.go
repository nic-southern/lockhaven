package main

import (
	"archive/tar"
	"bytes"
	"io"
	"strings"
	"testing"
)

func TestBuild(t *testing.T) {
	deb, err := build("amd64", "1.2.3", []byte("binary"))
	if err != nil {
		t.Fatal(err)
	}
	again, _ := build("amd64", "1.2.3", []byte("binary"))
	if !bytes.Equal(deb, again) {
		t.Fatal("the same input must give the same package")
	}
	if len(hubSlot) != 200 || bytes.Count(deb, []byte(hubSlot)) != 1 {
		t.Fatal("Hub needs exactly one 200-byte slot to fill in")
	}

	// debian-binary: 8 + 60 + 4 bytes; then the control member's header.
	control := tar.NewReader(bytes.NewReader(deb[8+60+4+60:]))
	header, err := control.Next()
	for err == nil && header.Name != "./control" {
		header, err = control.Next()
	}
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(control)
	if !strings.Contains(string(body), "Version: 1.2.3\nArchitecture: amd64\n") {
		t.Fatalf("control: %s", body)
	}
}

func TestRunRefusesBadArguments(t *testing.T) {
	for _, args := range [][]string{{}, {"mips", "1.2.3", "a", "b"}, {"amd64", "1.2-x", "a", "b"}} {
		if run(args) == nil {
			t.Fatalf("%v was accepted", args)
		}
	}
}
