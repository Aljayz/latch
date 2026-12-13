package tailnet

import (
	"strings"
	"testing"
)

func TestFindAuthURLReadsATsnetLogLine(t *testing.T) {
	line := `2026/12/12 10:00:00 tsnet: To authenticate, visit: https://login.tailscale.com/a/1a2b3c4d5e`
	if got := findAuthURL(line); got != "https://login.tailscale.com/a/1a2b3c4d5e" {
		t.Fatalf("findAuthURL = %q", got)
	}
}

func TestFindAuthURLTrimsPunctuation(t *testing.T) {
	if got := findAuthURL("open (https://login.tailscale.com/a/abc)."); got != "https://login.tailscale.com/a/abc" {
		t.Fatalf("findAuthURL = %q", got)
	}
}

func TestFindAuthURLIgnoresOtherLinks(t *testing.T) {
	for _, line := range []string{
		"control: https://controlplane.tailscale.com",
		"https://login.tailscale.com/",
		"nothing here",
	} {
		if got := findAuthURL(line); got != "" {
			t.Fatalf("findAuthURL(%q) = %q", line, got)
		}
	}
}

func TestLogBufferKeepsTheNewestLinkAndAFixedSize(t *testing.T) {
	buf := newLogBuffer()
	buf.add("first https://login.tailscale.com/a/one")
	buf.add("second https://login.tailscale.com/a/two")
	if got := buf.authURL(); got != "https://login.tailscale.com/a/two" {
		t.Fatalf("authURL = %q", got)
	}
	for i := 0; i < maxLogLines+50; i++ {
		buf.logf("line %d", i)
	}
	if got := len(strings.Split(buf.text(), "\n")); got != maxLogLines {
		t.Fatalf("kept %d lines, want %d", got, maxLogLines)
	}
}
