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
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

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
	statusPollDelay = 2 * time.Second
	statusPollLimit = 5 * time.Second
)

var (
	mu sync.Mutex
	// opMu runs Start and Stop one at a time, so a start never overlaps the
	// close of the node before it. tsnet holds a lock file in Dir, so an
	// overlap would fail the start.
	opMu    sync.Mutex
	server  *tsnet.Server
	logs    *logBuffer
	last    nodeStatus
	stopCh  chan struct{}
	started bool
)

// Start turns on the embedded Tailscale node.
//
// stateDir is app-private storage for the node identity. Keep the same value
// on every start, so the phone reuses one node instead of making a new one.
// hostname is the name the node shows in the tailnet.
//
// The first start needs a person to sign in. GetAuthURL returns the sign-in
// link to open in a browser. After the sign-in, the node stays signed in.
func Start(stateDir, hostname string) error {
	opMu.Lock()
	defer opMu.Unlock()

	mu.Lock()
	defer mu.Unlock()

	if started {
		return errors.New("the tailnet node is already running")
	}

	dir, err := prepareStateDir(stateDir)
	if err != nil {
		return err
	}
	name := cleanHostname(hostname)

	buf := newLogBuffer()
	srv := &tsnet.Server{
		Dir:      dir,
		Hostname: name,
		// Keep the node registered: an ephemeral node is removed by Tailscale
		// when it goes offline, and the phone would need a new sign-in.
		Ephemeral: false,
		Logf:      buf.logf,
		UserLogf:  buf.logf,
	}
	if err := srv.Start(); err != nil {
		_ = srv.Close()
		return fmt.Errorf("tailscale did not start: %w", err)
	}

	server = srv
	logs = buf
	started = true
	last = nodeStatus{State: stateDisconnected, Hostname: name}
	stopCh = make(chan struct{})
	go watch(srv, buf, stopCh)
	go beginLogin(srv)

	return nil
}

// GetAuthURL returns the Tailscale sign-in link, or "" when there is none.
// Open the link in a browser. The node then joins the tailnet of that account.
func GetAuthURL() string {
	mu.Lock()
	buf := logs
	mu.Unlock()
	if buf == nil {
		return ""
	}
	return buf.authURL()
}

// StartLogin asks Tailscale for a sign-in link again.
//
// A login that is already in progress keeps its link, and Tailscale sends the
// same one back. When there is no login in progress, Tailscale makes a new
// link. The phone calls this before it opens the sign-in page, so a link that
// an earlier attempt got is not opened a second time.
func StartLogin() error {
	mu.Lock()
	srv := server
	mu.Unlock()
	if srv == nil {
		return errors.New("start the tailnet node first")
	}
	lc, err := srv.LocalClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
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
	status, buf := last, logs
	mu.Unlock()

	if buf != nil && status.State != stateConnected {
		if url := buf.authURL(); url != "" {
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
	srv, status := server, last
	mu.Unlock()

	if srv == nil {
		return "", errors.New("start the tailnet node first")
	}
	if status.State != stateConnected {
		return "", fmt.Errorf("the tailnet node is not connected (%s)", status.State)
	}

	cmd, err := buildCommand(targetHost, port, action, token, timestamp, nonce, time.Now())
	if err != nil {
		return "", err
	}
	return dispatch(srv.HTTPClient(), cmd)
}

// Stop turns the node off and keeps its identity on disk for the next start.
func Stop() error {
	opMu.Lock()
	defer opMu.Unlock()

	mu.Lock()
	srv, done := server, stopCh
	server, stopCh, logs, started = nil, nil, nil, false
	last = nodeStatus{State: stateDisconnected}
	mu.Unlock()

	if done != nil {
		close(done)
	}
	if srv != nil {
		// Close waits for the listeners and the state lock, so the next Start
		// finds the same Dir free and reuses the saved tailscaled.state.
		return srv.Close()
	}
	return nil
}

// beginLogin asks Tailscale for a sign-in link when the node is not enrolled.
// A node that is already signed in ignores this call.
func beginLogin(srv *tsnet.Server) {
	lc, err := srv.LocalClient()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_ = lc.StartLoginInteractive(ctx)
}

// watch asks Tailscale for the node state until the node stops.
func watch(srv *tsnet.Server, buf *logBuffer, done chan struct{}) {
	lc, err := srv.LocalClient()
	if err != nil {
		setStatus(srv, nodeStatus{State: stateDisconnected, Detail: err.Error()})
		return
	}
	ticker := time.NewTicker(statusPollDelay)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			ctx, cancel := context.WithTimeout(context.Background(), statusPollLimit)
			status, err := lc.Status(ctx)
			cancel()
			if err != nil || status == nil {
				continue
			}
			setStatus(srv, statusFromBackend(string(status.BackendState), status.Self, buf.authURL(), ""))
		}
	}
}

// setStatus stores a state that one server reported. A watcher that a Stop has
// already replaced must not write: its state belongs to the node before it.
func setStatus(srv *tsnet.Server, next nodeStatus) {
	mu.Lock()
	defer mu.Unlock()
	if !started || server != srv {
		return
	}
	if next.AuthURL == "" && last.AuthURL != "" && next.State == last.State {
		next.AuthURL = last.AuthURL
	}
	last = next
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
