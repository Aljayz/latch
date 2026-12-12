package tailnet

import (
	"encoding/json"
	"net/netip"
	"strings"

	"tailscale.com/ipn/ipnstate"
)

// nodeStatus is the snapshot the phone shows. Only strings, so gomobile can
// carry it as one JSON string.
type nodeStatus struct {
	State    string `json:"state"`
	SelfIP   string `json:"selfIP"`
	Hostname string `json:"hostname"`
	AuthURL  string `json:"authURL"`
	Detail   string `json:"detail"`
}

// json returns the snapshot for GetStatus. A broken snapshot still returns a
// valid string, so the bridge never sees an empty reply.
func (s nodeStatus) json() string {
	out, err := json.Marshal(s)
	if err != nil {
		return `{"state":"disconnected"}`
	}
	return string(out)
}

// statusFromBackend maps one Tailscale backend state to the three states the
// phone knows. It is a pure function, so the tests can cover every case.
func statusFromBackend(backend string, self *ipnstate.PeerStatus, authURL, detail string) nodeStatus {
	status := nodeStatus{
		State:   stateForBackendState(backend),
		AuthURL: authURL,
		Detail:  strings.TrimSpace(detail),
	}
	if status.Detail == "" {
		status.Detail = strings.TrimSpace(backend)
	}
	if self != nil {
		status.Hostname = self.HostName
		status.SelfIP = selfIP(self.TailscaleIPs)
	}
	if status.State != stateNeedsAuth {
		status.AuthURL = ""
	}
	return status
}

// stateForBackendState turns an IPN backend state into the app state.
func stateForBackendState(backend string) string {
	switch strings.ToLower(strings.TrimSpace(backend)) {
	case "running":
		return stateConnected
	case "needslogin", "needsmachineauth", "nostate", "starting":
		return stateNeedsAuth
	default:
		// "stopped", "stopping", "unknown" and any new value.
		return stateDisconnected
	}
}

// selfIP picks the first tailnet address of this node, IPv4 first.
func selfIP(addrs []netip.Addr) string {
	for _, addr := range addrs {
		if addr.Is4() {
			return addr.String()
		}
	}
	for _, addr := range addrs {
		if addr.IsValid() {
			return addr.String()
		}
	}
	return ""
}
