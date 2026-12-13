package tailnet

import (
	"encoding/json"
	"testing"

	"tailscale.com/tsnet"
)

// A stop with no node is not a fault: the phone can call it at any time.
func TestStopWithoutStart(t *testing.T) {
	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v, want nil", err)
	}
	status := readStatus(t)
	if status.State != stateDisconnected {
		t.Fatalf("state after Stop = %q, want %q", status.State, stateDisconnected)
	}
}

// A start without a state folder fails cleanly and leaves nothing running, so
// the phone can show the error and try again.
func TestStartWithoutStateDir(t *testing.T) {
	if err := Start("", "latch-phone"); err == nil {
		Stop()
		t.Fatal("Start(\"\", ...) = nil, want an error")
	}
	mu.Lock()
	running := started
	mu.Unlock()
	if running {
		Stop()
		t.Fatal("a failed start left the node marked as running")
	}
}

// Stop clears the state of the node before it, so a later start does not read
// the old address or the old sign-in link.
func TestStopClearsStatus(t *testing.T) {
	mu.Lock()
	started = true
	last = nodeStatus{
		State:   stateConnected,
		SelfIP:  "100.64.0.9",
		AuthURL: "https://login.tailscale.com/a/old",
	}
	mu.Unlock()

	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v, want nil", err)
	}

	status := readStatus(t)
	if status.State != stateDisconnected {
		t.Fatalf("state after Stop = %q, want %q", status.State, stateDisconnected)
	}
	if status.SelfIP != "" {
		t.Fatalf("selfIP after Stop = %q, want empty", status.SelfIP)
	}
	if status.AuthURL != "" {
		t.Fatalf("authURL after Stop = %q, want empty", status.AuthURL)
	}

	mu.Lock()
	running := started
	mu.Unlock()
	if running {
		t.Fatal("Stop left the node marked as running")
	}
}

// A watcher of a stopped node must not write its state over a newer one.
func TestStopDropsTheOldWatcher(t *testing.T) {
	old := &tsnet.Server{}
	mu.Lock()
	server, started, last = nil, true, nodeStatus{State: stateDisconnected}
	mu.Unlock()

	// The old watcher still holds the server that Stop closed, so its state must
	// not count any more. The current server is nil.
	setStatus(old, nodeStatus{State: stateConnected, SelfIP: "100.64.0.9"})
	if got := readStatus(t).State; got != stateDisconnected {
		t.Fatalf("state = %q, want the stopped node state", got)
	}
}

// readStatus reads the node state the way the phone does.
func readStatus(t *testing.T) nodeStatus {
	t.Helper()
	var status nodeStatus
	if err := json.Unmarshal([]byte(GetStatus()), &status); err != nil {
		t.Fatalf("GetStatus() is not JSON: %v", err)
	}
	return status
}
