// Package tailnet is the embedded Tailscale layer for the Latch phone app.
//
// It runs Tailscale in userspace with tsnet. The phone needs no Tailscale app,
// no VpnService and no root. The app talks to the laptop only through this
// package, and only about four fixed actions.
//
// The exported functions are the whole boundary. They use strings and numbers
// only, so gomobile can wrap them into an Android library (AAR).
package tailnet

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

// Status values the phone shows. GetStatus reports one of them.
const (
	stateDisconnected = "disconnected"
	stateNeedsAuth    = "needs-auth"
	stateConnected    = "connected"
)

const (
	defaultHostname = "latch-phone"
	statusPollLimit = 5 * time.Second
	// loginTimeout is the longest a sign-in request may take before the phone
	// shows the link again.
	loginTimeout = 20 * time.Second
	// nodeStopWait is how long Stop waits for a watcher to leave. A status
	// call has its own limit, so this only guards a stuck call.
	nodeStopWait = 3 * time.Second
)

// pollEvery is how often the watcher reads the node state. It is a variable
// only so a test can read it fast.
var pollEvery = 2 * time.Second

// nodeClient is the part of a tsnet local client this package uses.
type nodeClient interface {
	Status(ctx context.Context) (*ipnstate.Status, error)
	StartLoginInteractive(ctx context.Context) error
}

// nodeServer is the part of a tsnet server this package uses. A test replaces
// it, so the start and stop paths run without a tailnet.
type nodeServer interface {
	Close() error
	HTTPClient() *http.Client
	LocalClient() (nodeClient, error)
}

// tsnetServer gives a real tsnet server the shape of nodeServer.
type tsnetServer struct{ *tsnet.Server }

func (s tsnetServer) LocalClient() (nodeClient, error) {
	lc, err := s.Server.LocalClient()
	if err != nil {
		return nil, err
	}
	return lc, nil
}

// nodeInstance is one running node, with everything that belongs to it.
//
// Nothing here survives a Stop: the next Start makes a new instance and a new
// server, so no watcher, sign-in link or address of the node before it can
// reach the node after it.
type nodeInstance struct {
	srv    nodeServer
	buf    *logBuffer
	ctx    context.Context
	cancel context.CancelFunc
	// done is closed when the watcher has left.
	done chan struct{}
}

// openNode starts one real node. A test swaps it for a fake.
var openNode = func(dir, hostname, authKey string, buf *logBuffer) (nodeServer, error) {
	srv := &tsnet.Server{
		Dir:      dir,
		Hostname: hostname,
		// Keep the node registered: an ephemeral node is removed by Tailscale
		// when it goes offline, and the phone would need a new sign-in.
		Ephemeral: false,
		Logf:      buf.logf,
		UserLogf:  buf.logf,
	}
	if authKey != "" {
		srv.AuthKey = authKey
	}
	if err := srv.Start(); err != nil {
		_ = srv.Close()
		return nil, fmt.Errorf("tailscale did not start: %w", err)
	}
	return tsnetServer{srv}, nil
}

var (
	mu sync.Mutex
	// opMu runs Start and Stop one at a time, so a start never overlaps the
	// close of the node before it. tsnet holds a lock file in Dir, so an
	// overlap would fail the start.
	opMu sync.Mutex
	// current is the node that runs now, or nil.
	current *nodeInstance
	last    nodeStatus
)

// Start turns on the embedded Tailscale node.
//
// stateDir is app-private storage for the node identity. Keep the same value
// on every start, so the phone reuses one node instead of making a new one.
// hostname is the name the node shows in the tailnet; keep it the same too, or
// Tailscale adds the node again under the new name.
//
// Start opens no sign-in page. tsnet reads tailscaled.state from stateDir by
// itself, so a node that is already signed in reconnects without a login. Call
// StartLogin only when a person asks for a link.
//
// authKey joins the node without a page. Pass "" for the normal sign-in. A key
// counts only while the folder holds no identity, so a node that is already
// signed in keeps its own sign-in.
func Start(stateDir, hostname, authKey string) error {
	opMu.Lock()
	defer opMu.Unlock()

	mu.Lock()
	running := current != nil
	mu.Unlock()
	if running {
		return errors.New("the tailnet node is already running")
	}

	dir, err := prepareStateDir(stateDir)
	if err != nil {
		return err
	}
	name := cleanHostname(hostname)

	// An auth key joins the node in silence, but only when the folder holds no
	// identity yet. A node that is already enrolled keeps its own sign-in, so
	// an old key can never replace it or make a second machine entry.
	key := strings.TrimSpace(authKey)
	if key != "" && hasSavedIdentity(dir) {
		key = ""
	}

	buf := newLogBuffer()
	srv, err := openNode(dir, name, key, buf)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithCancel(context.Background())
	inst := &nodeInstance{srv: srv, buf: buf, ctx: ctx, cancel: cancel, done: make(chan struct{})}

	mu.Lock()
	current = inst
	last = nodeStatus{State: stateDisconnected, Hostname: name}
	mu.Unlock()

	go watch(inst)
	return nil
}

// GetAuthURL returns the Tailscale sign-in link, or "" when there is none.
// Open the link in a browser. The node then joins the tailnet of that account.
func GetAuthURL() string {
	mu.Lock()
	inst := current
	mu.Unlock()
	if inst == nil {
		return ""
	}
	return inst.buf.authURL()
}

// StartLogin asks Tailscale for a sign-in link.
//
// It is a separate call on purpose: a start never opens a login, so a node
// with a saved sign-in reconnects in silence. The phone calls this when the
// person taps the sign-in button, and the node then makes a new link.
//
// The node may still be coming up, so this tries again for a few seconds
// before it reports the problem.
func StartLogin() error {
	var lastErr error
	for attempt := 0; attempt < 30; attempt++ {
		mu.Lock()
		inst := current
		mu.Unlock()
		if inst == nil {
			return errors.New("start the tailnet node first")
		}
		if inst.ctx.Err() != nil {
			return errors.New("the tailnet node stopped")
		}
		err := startLoginOn(inst)
		if err == nil {
			return nil
		}
		lastErr = err
		time.Sleep(200 * time.Millisecond)
	}
	return lastErr
}

// startLoginOn asks one node for a sign-in link.
func startLoginOn(inst *nodeInstance) error {
	lc, err := inst.srv.LocalClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(inst.ctx, loginTimeout)
	defer cancel()
	return lc.StartLoginInteractive(ctx)
}

// GetStatus returns the node state as a JSON object:
//
//	{"state":"needs-auth","selfIP":"","hostname":"latch-phone",
//	 "authURL":"https://login.tailscale.com/a/1234","detail":"NeedsLogin"}
//
// state is "disconnected", "needs-auth" or "connected". selfIP is the tailnet
// address of the phone when it is connected.
func GetStatus() string {
	mu.Lock()
	inst, status := current, last
	mu.Unlock()

	if inst != nil && status.State != stateConnected {
		if url := inst.buf.authURL(); url != "" {
			status.AuthURL = url
		}
	}
	return status.json()
}

// SendCommand sends one allowlisted action to the laptop over the tailnet.
//
// targetHost is the laptop tailnet address or MagicDNS name, port its HTTPS
// port. action is one of lock, sleep, reboot, shutdown. timestamp is the Unix
// time in seconds; the laptop rejects a request that is more than 30 seconds
// off. nonce must be new for every request, so the laptop can drop a repeat.
//
// It returns the reply body of the laptop on success. It uses the tailnet
// HTTP client only, so no traffic leaves the tailnet.
func SendCommand(targetHost string, port int, action, token string, timestamp int64, nonce string) (string, error) {
	mu.Lock()
	inst, status := current, last
	mu.Unlock()

	if inst == nil {
		return "", errors.New("start the tailnet node first")
	}
	if status.State != stateConnected {
		return "", fmt.Errorf("the tailnet node is not connected (%s)", status.State)
	}

	cmd, err := buildCommand(targetHost, port, action, token, timestamp, nonce, time.Now())
	if err != nil {
		return "", err
	}
	return dispatch(inst.srv.HTTPClient(), cmd)
}

// Stop turns the node off and keeps its identity on disk for the next start.
func Stop() error {
	opMu.Lock()
	defer opMu.Unlock()

	mu.Lock()
	inst := current
	current = nil
	last = nodeStatus{State: stateDisconnected}
	mu.Unlock()

	return closeNode(inst)
}

// closeNode stops one node for good: the watcher first, so it cannot read a
// closed node, then the server, so the next Start finds Dir free.
func closeNode(inst *nodeInstance) error {
	if inst == nil {
		return nil
	}
	inst.cancel()
	select {
	case <-inst.done:
	case <-time.After(nodeStopWait):
	}
	// Close waits for the listeners and the state lock, so the next Start
	// finds the same Dir free and reuses the saved tailscaled.state.
	return inst.srv.Close()
}

// watch reads the node state until its instance stops.
func watch(inst *nodeInstance) {
	defer close(inst.done)

	lc, err := inst.srv.LocalClient()
	if err != nil {
		setStatus(inst, nodeStatus{State: stateDisconnected, Detail: err.Error()})
		return
	}

	read := func() {
		if inst.ctx.Err() != nil {
			return
		}
		ctx, cancel := context.WithTimeout(inst.ctx, statusPollLimit)
		status, err := lc.Status(ctx)
		cancel()
		if err != nil || status == nil {
			return
		}
		// Tailscale reports the sign-in link with the status; its log line is
		// the fallback for a build that does not.
		url := status.AuthURL
		if url == "" {
			url = inst.buf.authURL()
		}
		setStatus(inst, statusFromBackend(status.BackendState, status.Self, url, ""))
	}

	read()
	ticker := time.NewTicker(pollEvery)
	defer ticker.Stop()
	for {
		select {
		case <-inst.ctx.Done():
			return
		case <-ticker.C:
			read()
		}
	}
}

// setStatus stores a state that one node reported. A watcher of a node that
// Stop has already removed must not write: its state belongs to the node
// before it.
func setStatus(inst *nodeInstance, next nodeStatus) {
	mu.Lock()
	defer mu.Unlock()
	if inst == nil || current != inst {
		return
	}
	if next.AuthURL == "" && last.AuthURL != "" && next.State == last.State {
		next.AuthURL = last.AuthURL
	}
	last = next
}

// hasSavedIdentity reports whether the folder already holds a Tailscale state
// with content, so the node has an identity to reuse.
func hasSavedIdentity(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, "tailscaled.state"))
	return err == nil && info.Size() > 0
}

// prepareStateDir makes the state folder writable and points the Go and
// Tailscale log paths at it. Android gives an app no useful HOME, and the Go
// log policy stops when it cannot write its log file.
func prepareStateDir(stateDir string) (string, error) {
	dir := strings.TrimSpace(stateDir)
	if dir == "" {
		return "", errors.New("stateDir is empty")
	}
	if strings.HasPrefix(dir, "file://") {
		dir = strings.TrimPrefix(dir, "file://")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", fmt.Errorf("stateDir is not a path: %w", err)
	}
	for _, path := range []string{abs, filepath.Join(abs, "tmp"), filepath.Join(abs, "logs")} {
		if err := os.MkdirAll(path, 0o700); err != nil {
			return "", fmt.Errorf("cannot create %s: %w", path, err)
		}
	}
	useEnv("HOME", abs)
	useEnv("TMPDIR", filepath.Join(abs, "tmp"))
	useEnv("TS_LOGS_DIR", filepath.Join(abs, "logs"))
	return abs, nil
}

// useEnv sets name to value, unless the shell already set a value.
func useEnv(name, value string) {
	if os.Getenv(name) == "" {
		_ = os.Setenv(name, value)
	}
}

var badHostChars = regexp.MustCompile(`[^a-z0-9-]+`)

// cleanHostname makes a name Tailscale accepts: lower case, digits and dashes.
func cleanHostname(hostname string) string {
	name := badHostChars.ReplaceAllString(strings.ToLower(strings.TrimSpace(hostname)), "-")
	name = strings.Trim(name, "-")
	if name == "" {
		return defaultHostname
	}
	if len(name) > 63 {
		name = strings.Trim(name[:63], "-")
		if name == "" {
			return defaultHostname
		}
	}
	return name
}
