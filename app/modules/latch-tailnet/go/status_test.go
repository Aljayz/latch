package tailnet

import (
	"net/netip"
	"testing"

	"tailscale.com/ipn/ipnstate"
)

func TestStateForBackendState(t *testing.T) {
	cases := map[string]string{
		"Running":           stateConnected,
		"NeedsLogin":        stateNeedsAuth,
		"NeedsMachineAuth":  stateNeedsAuth,
		"NoState":           stateNeedsAuth,
		"Starting":          stateNeedsAuth,
		"Stopped":           stateDisconnected,
		"Stopping":          stateDisconnected,
		"":                  stateDisconnected,
		"SomethingNewLater": stateDisconnected,
	}
	for in, want := range cases {
		if got := stateForBackendState(in); got != want {
			t.Fatalf("stateForBackendState(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestStatusFromBackendConnectsAndShowsTheAddress(t *testing.T) {
	self := &ipnstate.PeerStatus{
		HostName:     "latch-phone",
		TailscaleIPs: []netip.Addr{netip.MustParseAddr("fd7a:115c:a1e0::1"), netip.MustParseAddr("100.64.0.9")},
	}
	got := statusFromBackend("Running", self, "https://login.tailscale.com/a/1", "")
	if got.State != stateConnected {
		t.Fatalf("state = %q", got.State)
	}
	if got.SelfIP != "100.64.0.9" {
		t.Fatalf("selfIP = %q, want the IPv4 address", got.SelfIP)
	}
	if got.Hostname != "latch-phone" {
		t.Fatalf("hostname = %q", got.Hostname)
	}
	if got.AuthURL != "" {
		t.Fatalf("a connected node still offered a login link: %q", got.AuthURL)
	}
}

func TestStatusFromBackendNeedsAuthOffersTheLink(t *testing.T) {
	got := statusFromBackend("NeedsLogin", nil, "https://login.tailscale.com/a/2", "")
	if got.State != stateNeedsAuth {
		t.Fatalf("state = %q", got.State)
	}
	if got.AuthURL != "https://login.tailscale.com/a/2" {
		t.Fatalf("authURL = %q", got.AuthURL)
	}
	if got.SelfIP != "" {
		t.Fatalf("selfIP = %q, want empty", got.SelfIP)
	}
}

func TestStatusJSONHasTheThreeFields(t *testing.T) {
	out := nodeStatus{State: stateConnected, SelfIP: "100.64.0.9", Hostname: "latch-phone"}.json()
	for _, want := range []string{`"state":"connected"`, `"selfIP":"100.64.0.9"`, `"hostname":"latch-phone"`} {
		if !contains(out, want) {
			t.Fatalf("json %q does not contain %q", out, want)
		}
	}
}

func TestSelfIPPrefersIPv4(t *testing.T) {
	if got := selfIP(nil); got != "" {
		t.Fatalf("selfIP(nil) = %q", got)
	}
	if got := selfIP([]netip.Addr{netip.MustParseAddr("fd7a:115c:a1e0::1")}); got != "fd7a:115c:a1e0::1" {
		t.Fatalf("selfIP(v6 only) = %q", got)
	}
}

func contains(haystack, needle string) bool {
	return len(haystack) >= len(needle) && indexOf(haystack, needle) >= 0
}

func indexOf(haystack, needle string) int {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}
