package tailnet

import (
	"encoding/json"
	"net/netip"
	"testing"

	"tailscale.com/ipn/ipnstate"
)

func TestPeersFromSortsOnlineFirst(t *testing.T) {
	list := []*ipnstate.PeerStatus{
		{
			HostName:     "mint-laptop",
			DNSName:      "mint-laptop.tail1234.ts.net.",
			OS:           "linux",
			Online:       true,
			TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.2")},
		},
		{
			HostName: "old-box",
			OS:       "linux",
		},
		{
			HostName:     "zebra",
			Online:       true,
			TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.4")},
		},
	}

	got := peersFrom(list)
	if len(got) != 3 {
		t.Fatalf("got %d peers, want 3", len(got))
	}
	if got[0].Hostname != "mint-laptop" || got[1].Hostname != "zebra" {
		t.Fatalf("online peers are not first: %v", got)
	}
	if got[2].Hostname != "old-box" || got[2].Online {
		t.Fatalf("offline peer is not last: %v", got)
	}
	if got[0].DNSName != "mint-laptop.tail1234.ts.net" {
		t.Fatalf("DNSName keeps its dot: %q", got[0].DNSName)
	}
	if got[0].IP != "100.64.0.2" {
		t.Fatalf("address is %q", got[0].IP)
	}
}

func TestPeersFromFillsMissingNames(t *testing.T) {
	list := []*ipnstate.PeerStatus{
		{HostName: "", DNSName: "box.tail1234.ts.net."},
		{HostName: "", TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.9")}},
		{HostName: "   "},
		nil,
	}

	got := peersFrom(list)
	if len(got) != 2 {
		t.Fatalf("got %d peers, want 2", len(got))
	}
	if got[0].Hostname != "100.64.0.9" {
		t.Fatalf("an address stands in for a blank name: %v", got)
	}
	if got[1].Hostname != "box" {
		t.Fatalf("the MagicDNS name stands in: %v", got)
	}
}

func TestPeersFromEmptyIsAnArray(t *testing.T) {
	out, err := json.Marshal(peersFrom(nil))
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != "[]" {
		t.Fatalf("empty list is %s", out)
	}
}
