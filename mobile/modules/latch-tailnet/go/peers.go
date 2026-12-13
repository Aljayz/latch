package tailnet

import (
	"context"
	"encoding/json"
	"sort"
	"strings"

	"tailscale.com/ipn/ipnstate"
)

// peer is one other node in the tailnet, as the phone lists it in the host
// picker.
type peer struct {
	Hostname string `json:"hostname"`
	DNSName  string `json:"dnsName"`
	IP       string `json:"ip"`
	OS       string `json:"os"`
	Online   bool   `json:"online"`
}

// ListPeers returns the other nodes in the tailnet as a JSON array, so the
// person picks a host instead of typing its name. Online nodes come first.
//
// It returns "[]" when the node is not running, not connected, or not ready
// yet. It never returns an error, so the picker only needs to check the list.
func ListPeers() string {
	mu.Lock()
	inst := current
	mu.Unlock()

	if inst == nil {
		return "[]"
	}
	lc, err := inst.srv.LocalClient()
	if err != nil {
		return "[]"
	}
	ctx, cancel := context.WithTimeout(context.Background(), statusPollLimit)
	defer cancel()

	status, err := lc.Status(ctx)
	if err != nil || status == nil {
		return "[]"
	}

	list := make([]*ipnstate.PeerStatus, 0, len(status.Peer))
	for _, item := range status.Peer {
		list = append(list, item)
	}
	out, err := json.Marshal(peersFrom(list))
	if err != nil {
		return "[]"
	}
	return string(out)
}

// peersFrom turns Tailscale peer records into the list the phone shows. A peer
// with no host name falls back to its MagicDNS name, then to its address.
func peersFrom(list []*ipnstate.PeerStatus) []peer {
	peers := make([]peer, 0, len(list))
	for _, item := range list {
		if item == nil {
			continue
		}
		next := peer{
			Hostname: strings.TrimSpace(item.HostName),
			DNSName:  strings.TrimSuffix(item.DNSName, "."),
			OS:       item.OS,
			Online:   item.Online,
		}
		if len(item.TailscaleIPs) > 0 {
			next.IP = item.TailscaleIPs[0].String()
		}
		if next.Hostname == "" {
			if next.DNSName != "" {
				next.Hostname = strings.SplitN(next.DNSName, ".", 2)[0]
			} else {
				next.Hostname = next.IP
			}
		}
		if next.Hostname == "" {
			continue
		}
		peers = append(peers, next)
	}

	sort.Slice(peers, func(i, j int) bool {
		if peers[i].Online != peers[j].Online {
			return peers[i].Online
		}
		return strings.ToLower(peers[i].Hostname) < strings.ToLower(peers[j].Hostname)
	})
	return peers
}
