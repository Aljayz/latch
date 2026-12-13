package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
)

// fakeNode is a node without a tailnet: it reports a state, hands out one
// sign-in link per sign-in request, and counts those requests.
type fakeNode struct {
	mu       sync.Mutex
	closed   bool
	hostname string
	auth     string
	logins   int
}

func (f *fakeNode) Close() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	return nil
}

func (f *fakeNode) HTTPClient() *http.Client { return http.DefaultClient }

func (f *fakeNode) LocalClient() (nodeClient, error) { return f, nil }

func (f *fakeNode) Status(ctx context.Context) (*ipnstate.Status, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return nil, errors.New("the node is closed")
	}
	return &ipnstate.Status{
		BackendState: "NeedsLogin",
		AuthURL:      f.auth,
		Self:         &ipnstate.PeerStatus{HostName: f.hostname},
	}, nil
}

func (f *fakeNode) StartLoginInteractive(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.logins++
	f.auth = fmt.Sprintf("https://login.tailscale.com/a/fake%d", linkSequence.Add(1))
	return nil
}

func (f *fakeNode) loginCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.logins
}

func (f *fakeNode) isClosed() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closed
}

var linkSequence atomic.Int64

// fakeFactory hands out fake nodes and remembers the folder of each one, so a
// test can check that a restart reuses it.
type fakeFactory struct {
	mu        sync.Mutex
	nodes     []*fakeNode
	dirs      []string
	hostnames []string
	authKeys  []string
}

func (f *fakeFactory) open(dir, hostname, authKey string, buf *logBuffer) (nodeServer, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	node := &fakeNode{hostname: hostname}
	f.nodes = append(f.nodes, node)
	f.dirs = append(f.dirs, dir)
	f.hostnames = append(f.hostnames, hostname)
	f.authKeys = append(f.authKeys, authKey)
	return node, nil
}

func (f *fakeFactory) hostname(t *testing.T, index int) string {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if index >= len(f.hostnames) {
		t.Fatalf("node %d was not opened; %d were", index, len(f.hostnames))
	}
	return f.hostnames[index]
}

func (f *fakeFactory) authKey(t *testing.T, index int) string {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if index >= len(f.authKeys) {
		t.Fatalf("node %d was not opened; %d were", index, len(f.authKeys))
	}
	return f.authKeys[index]
}

func (f *fakeFactory) node(t *testing.T, index int) *fakeNode {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if index >= len(f.nodes) {
		t.Fatalf("node %d was not opened; %d were", index, len(f.nodes))
	}
	return f.nodes[index]
}

func (f *fakeFactory) dir(t *testing.T, index int) string {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if index >= len(f.dirs) {
		t.Fatalf("node %d was not opened; %d were", index, len(f.dirs))
	}
	return f.dirs[index]
}

func (f *fakeFactory) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.nodes)
}

// useFakeNodes puts the fake nodes in place of tsnet for one test, and puts
// the package back the way it was after it.
func useFakeNodes(t *testing.T, factory *fakeFactory) {
	t.Helper()

	// The node points the process at its own folder, so the test puts the
	// environment back the way it was.
	savedEnv := map[string]string{}
	for _, name := range []string{"HOME", "TMPDIR", "TS_LOGS_DIR"} {
		savedEnv[name] = os.Getenv(name)
	}

	oldPoll, oldOpen := pollEvery, openNode
	pollEvery = 5 * time.Millisecond
	openNode = factory.open
	t.Cleanup(func() {
		_ = Stop()
		pollEvery, openNode = oldPoll, oldOpen
		mu.Lock()
		current, last = nil, nodeStatus{}
		mu.Unlock()
		for name, value := range savedEnv {
			if value == "" {
				_ = os.Unsetenv(name)
				continue
			}
			_ = os.Setenv(name, value)
		}
	})
}

// waitState reads the node state until it is the one the test expects.
func waitState(t *testing.T, want string) nodeStatus {
	t.Helper()
	var status nodeStatus
	for i := 0; i < 400; i++ {
		status = readStatus(t)
		if status.State == want {
			return status
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("state = %q, want %q", status.State, want)
	return status
}

// waitAuthURL reads the node state until it carries a sign-in link.
func waitAuthURL(t *testing.T) nodeStatus {
	t.Helper()
	var status nodeStatus
	for i := 0; i < 400; i++ {
		status = readStatus(t)
		if status.AuthURL != "" {
			return status
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("authURL never arrived; state = %q", status.State)
	return status
}

// A stop with no node is not a fault: the phone can call it at any time.
func TestStopWithoutStart(t *testing.T) {
	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v, want nil", err)
	}
	if status := readStatus(t); status.State != stateDisconnected {
		t.Fatalf("state after Stop = %q, want %q", status.State, stateDisconnected)
	}
}

// A start without a state folder fails cleanly and leaves nothing running, so
// the phone can show the error and try again.
func TestStartWithoutStateDir(t *testing.T) {
	if err := Start("", "latch-phone", ""); err == nil {
		Stop()
		t.Fatal("Start(\"\", ...) = nil, want an error")
	}
	mu.Lock()
	running := current
	mu.Unlock()
	if running != nil {
		Stop()
		t.Fatal("a failed start left a node behind")
	}
}

// A sign-in without a node is a clear error, not a crash.
func TestStartLoginWithoutNode(t *testing.T) {
	if err := StartLogin(); err == nil {
		t.Fatal("StartLogin() without a node = nil, want an error")
	}
}

// Stop -> Start in one process: a new node, the same folder and no sign-in.
func TestStopThenStartKeepsTheFolderAndAsksNoLogin(t *testing.T) {
	factory := &fakeFactory{}
	useFakeNodes(t, factory)
	dir := filepath.Join(t.TempDir(), "tailnet")

	if err := Start(dir, "latch-phone", ""); err != nil {
		t.Fatalf("first Start() = %v", err)
	}
	// A start must never open a sign-in page: a saved node reconnects silently.
	if got := factory.node(t, 0).loginCount(); got != 0 {
		t.Fatalf("the first start asked for %d sign-ins, want 0", got)
	}
	waitState(t, stateNeedsAuth)

	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v", err)
	}
	if !factory.node(t, 0).isClosed() {
		t.Fatal("Stop left the first node open")
	}
	if got := readStatus(t).State; got != stateDisconnected {
		t.Fatalf("state after Stop = %q, want %q", got, stateDisconnected)
	}

	if err := Start(dir, "latch-phone", ""); err != nil {
		t.Fatalf("second Start() = %v", err)
	}
	if factory.count() != 2 {
		t.Fatalf("opened %d nodes, want 2", factory.count())
	}
	if factory.node(t, 0) == factory.node(t, 1) {
		t.Fatal("the second start reused the node that Stop closed")
	}
	// The folder and the name must match the first start, or Tailscale adds the
	// phone again as a second machine.
	if factory.dir(t, 0) != factory.dir(t, 1) {
		t.Fatalf("state folders differ: %q then %q", factory.dir(t, 0), factory.dir(t, 1))
	}
	if factory.hostname(t, 0) != factory.hostname(t, 1) {
		t.Fatalf("hostnames differ: %q then %q", factory.hostname(t, 0), factory.hostname(t, 1))
	}
	if got := factory.node(t, 1).loginCount(); got != 0 {
		t.Fatalf("the second start asked for %d sign-ins, want 0", got)
	}
	status := waitState(t, stateNeedsAuth)
	if status.AuthURL != "" {
		t.Fatalf("the second node reports the link %q of the first", status.AuthURL)
	}
	if status.Hostname != "latch-phone" {
		t.Fatalf("hostname after the restart = %q, want %q", status.Hostname, "latch-phone")
	}
	if _, err := os.Stat(factory.dir(t, 1)); err != nil {
		t.Fatalf("the state folder is gone: %v", err)
	}
}

// Sign out -> sign in in one process: the erased folder comes back, the old
// link is gone, and the new node makes its own link when a person asks.
func TestSignOutThenSignInMakesAFreshLink(t *testing.T) {
	factory := &fakeFactory{}
	useFakeNodes(t, factory)
	dir := filepath.Join(t.TempDir(), "tailnet")

	if err := Start(dir, "latch-phone", ""); err != nil {
		t.Fatalf("first Start() = %v", err)
	}
	if err := StartLogin(); err != nil {
		t.Fatalf("StartLogin() = %v", err)
	}
	first := waitAuthURL(t)
	if got := factory.node(t, 0).loginCount(); got != 1 {
		t.Fatalf("the first session asked for %d sign-ins, want 1", got)
	}

	// A sign-out is a stop and an erased folder, which is what the phone does.
	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v", err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatalf("cannot erase the folder: %v", err)
	}

	if err := Start(dir, "latch-phone", ""); err != nil {
		t.Fatalf("second Start() = %v", err)
	}
	if factory.count() != 2 {
		t.Fatalf("opened %d nodes, want 2", factory.count())
	}
	if factory.node(t, 0) == factory.node(t, 1) {
		t.Fatal("the second session reused the node of the first")
	}
	if factory.hostname(t, 0) != factory.hostname(t, 1) {
		t.Fatalf("hostnames differ: %q then %q", factory.hostname(t, 0), factory.hostname(t, 1))
	}
	if got := factory.node(t, 1).loginCount(); got != 0 {
		t.Fatalf("the second start asked for %d sign-ins, want 0", got)
	}
	if status := waitState(t, stateNeedsAuth); status.AuthURL != "" {
		t.Fatalf("the link %q survived the sign-out", status.AuthURL)
	}

	if err := StartLogin(); err != nil {
		t.Fatalf("StartLogin() after the sign-out = %v", err)
	}
	second := waitAuthURL(t)
	if second.AuthURL == first.AuthURL {
		t.Fatalf("the second sign-in reused the link %q", second.AuthURL)
	}
	if got := factory.node(t, 1).loginCount(); got != 1 {
		t.Fatalf("the second session asked for %d sign-ins, want 1", got)
	}
}

// An auth key joins a new node in silence, but never replaces the sign-in of a
// node that already has an identity in its folder.
func TestAuthKeyOnlyJoinsANewNode(t *testing.T) {
	factory := &fakeFactory{}
	useFakeNodes(t, factory)
	dir := filepath.Join(t.TempDir(), "tailnet")

	if err := Start(dir, "latch-phone", "tskey-auth-first"); err != nil {
		t.Fatalf("Start() = %v", err)
	}
	if got := factory.authKey(t, 0); got != "tskey-auth-first" {
		t.Fatalf("first node got the key %q, want the one typed", got)
	}
	waitState(t, stateNeedsAuth)
	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v", err)
	}

	// Now the folder holds an identity, so a key must not be used again.
	stateFile := filepath.Join(dir, "tailscaled.state")
	if err := os.WriteFile(stateFile, []byte("saved"), 0o600); err != nil {
		t.Fatalf("cannot write the state file: %v", err)
	}
	if err := Start(dir, "latch-phone", "tskey-auth-second"); err != nil {
		t.Fatalf("second Start() = %v", err)
	}
	if got := factory.authKey(t, 1); got != "" {
		t.Fatalf("a signed-in node got the key %q, want none", got)
	}
}

// Stop clears the state of the node before it, so a later start does not read
// the old address or the old sign-in link.
func TestStopClearsStatus(t *testing.T) {
	factory := &fakeFactory{}
	useFakeNodes(t, factory)

	// A node that is already gone: its watcher has left and must not wait.
	done := make(chan struct{})
	close(done)
	mu.Lock()
	current = &nodeInstance{
		srv:    &fakeNode{},
		buf:    newLogBuffer(),
		ctx:    context.Background(),
		cancel: func() {},
		done:   done,
	}
	last = nodeStatus{State: stateConnected, SelfIP: "100.64.0.9", AuthURL: "https://login.tailscale.com/a/old"}
	mu.Unlock()

	if err := Stop(); err != nil {
		t.Fatalf("Stop() = %v", err)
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
	running := current
	mu.Unlock()
	if running != nil {
		t.Fatal("Stop left a node behind")
	}
}

// A watcher of a stopped node must not write its state over a newer one.
func TestStopDropsTheOldWatcher(t *testing.T) {
	oldNode := &nodeInstance{srv: &fakeNode{}, buf: newLogBuffer()}
	newNode := &nodeInstance{srv: &fakeNode{}, buf: newLogBuffer()}

	mu.Lock()
	current, last = newNode, nodeStatus{State: stateDisconnected}
	mu.Unlock()

	// The old watcher still holds the node that Stop closed, so its state must
	// not count any more.
	setStatus(oldNode, nodeStatus{State: stateConnected, SelfIP: "100.64.0.9"})
	if got := readStatus(t).State; got != stateDisconnected {
		t.Fatalf("state = %q, want the stopped node state", got)
	}

	// The node that runs now still writes its state.
	setStatus(newNode, nodeStatus{State: stateConnected, SelfIP: "100.64.0.9"})
	if got := readStatus(t).State; got != stateConnected {
		t.Fatalf("state = %q, want %q", got, stateConnected)
	}

	mu.Lock()
	current, last = nil, nodeStatus{}
	mu.Unlock()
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
