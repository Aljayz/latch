package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// The only actions the phone may ask for. The laptop maps each name to one
// fixed system call, so a shell command can never pass through.
const (
	ActionLock     = "lock"
	ActionSleep    = "sleep"
	ActionReboot   = "reboot"
	ActionShutdown = "shutdown"
)

// maxClockSkew is the newest and oldest accepted request time. The laptop
// rejects a request older than this, so the phone refuses to send one.
const maxClockSkew = 30 * time.Second

const (
	sendTimeout    = 15 * time.Second
	maxReplyBytes  = 64 << 10
	minNonceLength = 16
	maxNonceLength = 128
)

// Header names the laptop reads. The timestamp is Unix seconds and the nonce
// is a value the laptop has never seen.
const (
	headerTimestamp = "X-Latch-Timestamp"
	headerNonce     = "X-Latch-Nonce"
)

var (
	errNotStarted    = errors.New("the tailnet node is not started")
	errNotConnected  = errors.New("the tailnet node is not connected")
	errActionDenied  = errors.New("that action is not allowed")
	errBadTargetHost = errors.New("the target host is not a tailnet address")
)

// allowedActions is the full allowlist. Add a name here only together with a
// fixed handler on the laptop.
var allowedActions = map[string]bool{
	ActionLock:     true,
	ActionSleep:    true,
	ActionReboot:   true,
	ActionShutdown: true,
}

// command is one checked request, ready to send.
type command struct {
	url       string
	action    string
	token     string
	timestamp int64
	nonce     string
}

// buildCommand checks every part of a request before anything is sent.
func buildCommand(targetHost string, port int, action, token string, timestamp int64, nonce string, now time.Time) (command, error) {
	host := strings.TrimSpace(targetHost)
	host = strings.TrimPrefix(host, "https://")
	host = strings.TrimPrefix(host, "http://")
	host = strings.TrimSuffix(host, "/")
	if err := checkTargetHost(host); err != nil {
		return command{}, err
	}
	if port < 1 || port > 65535 {
		return command{}, fmt.Errorf("port %d is out of range", port)
	}

	name := strings.ToLower(strings.TrimSpace(action))
	if !allowedActions[name] {
		return command{}, errActionDenied
	}

	token = strings.TrimSpace(token)
	if token == "" {
		return command{}, errors.New("the token is empty")
	}
	if err := checkNonce(nonce); err != nil {
		return command{}, err
	}

	sent := time.Unix(timestamp, 0)
	if skew := now.Sub(sent); skew > maxClockSkew || skew < -maxClockSkew {
		return command{}, fmt.Errorf("the request time is %s off; the laptop accepts 30 seconds", skew.Round(time.Second))
	}

	return command{
		url:       "https://" + net.JoinHostPort(host, strconv.Itoa(port)) + "/" + name,
		action:    name,
		token:     token,
		timestamp: timestamp,
		nonce:     nonce,
	}, nil
}

// checkTargetHost keeps the request on a plain tailnet name or address. A
// scheme, a path or a user part is refused.
func checkTargetHost(host string) error {
	if host == "" {
		return fmt.Errorf("%w: it is empty", errBadTargetHost)
	}
	if strings.ContainsAny(host, "/?#@ ") {
		return fmt.Errorf("%w: %q", errBadTargetHost, host)
	}
	for _, r := range host {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '.' || r == '-' || r == ':' || r == '[' || r == ']':
		default:
			return fmt.Errorf("%w: %q", errBadTargetHost, host)
		}
	}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip == nil {
		if _, err := url.Parse("https://" + host); err != nil {
			return fmt.Errorf("%w: %q", errBadTargetHost, host)
		}
	}
	return nil
}

// checkNonce asks for a long random value with no spaces, so the laptop can
// drop a request it has seen before.
func checkNonce(nonce string) error {
	if len(nonce) < minNonceLength || len(nonce) > maxNonceLength {
		return fmt.Errorf("the nonce must be %d to %d characters", minNonceLength, maxNonceLength)
	}
	for _, r := range nonce {
		if r > unicode.MaxASCII || !unicode.IsPrint(r) || r == ' ' {
			return errors.New("the nonce must be simple ASCII with no spaces")
		}
	}
	return nil
}

// dispatch sends a checked command with the given client and returns the reply
// body. The client comes from tsnet, so the dial goes over the tailnet only.
func dispatch(client *http.Client, cmd command) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout)
	defer cancel()

	body, err := json.Marshal(map[string]any{
		"timestamp": cmd.timestamp,
		"nonce":     cmd.nonce,
	})
	if err != nil {
		return "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cmd.url, strings.NewReader(string(body)))
	if err != nil {
		return "", fmt.Errorf("cannot build the request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+cmd.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(headerTimestamp, strconv.FormatInt(cmd.timestamp, 10))
	req.Header.Set(headerNonce, cmd.nonce)

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("the laptop did not answer: %w", err)
	}
	defer resp.Body.Close()

	reply, err := io.ReadAll(io.LimitReader(resp.Body, maxReplyBytes))
	if err != nil {
		return "", fmt.Errorf("cannot read the reply: %w", err)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return string(reply), nil
	}
	return "", replyError(resp.StatusCode, reply)
}

// replyError turns a failed reply into a message the app can show.
func replyError(status int, reply []byte) error {
	text := strings.TrimSpace(string(reply))
	var body struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	if err := json.Unmarshal(reply, &body); err == nil && body.Error != "" {
		text = body.Error
	}
	if text == "" {
		text = http.StatusText(status)
	}
	switch status {
	case http.StatusUnauthorized:
		return fmt.Errorf("the laptop rejected the token (HTTP 401)")
	case http.StatusForbidden:
		return fmt.Errorf("the laptop refused this action: %s", text)
	case http.StatusNotFound:
		return fmt.Errorf("the laptop has no handler for this action (HTTP 404)")
	case http.StatusTooManyRequests:
		return fmt.Errorf("an action was just sent; wait a moment (HTTP 429)")
	default:
		return fmt.Errorf("the laptop answered HTTP %d: %s", status, text)
	}
}
