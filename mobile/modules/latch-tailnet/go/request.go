package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	requestTimeout = 15 * time.Second
	maxRequestBody = 64 << 10
	maxTimeoutMs   = 60000
)

// allowedPaths is the full set of laptop routes the app may call. A route is
// here only when the laptop has a fixed handler for it.
var allowedPaths = map[string]bool{
	"/health":          true,
	"/status":          true,
	"/time":            true,
	"/lock":            true,
	"/unlock":          true,
	"/logout":          true,
	"/reboot":          true,
	"/shutdown":        true,
	"/tuning":          true,
	"/media":           true,
	// The cover art of the current track, for the notification shade.
	"/media/art": true,
	"/schedule":        true,
	"/schedule/cancel": true,
	// The sudo approval cards: read the queue, then allow or deny one.
	"/approvals":        true,
	"/approvals/allow":  true,
	"/approvals/deny":   true,
	"/approvals/cancel": true,
	// Log in at the greeter, with the password or with a passkey.
	"/login":                          true,
	"/login/passkey":                  true,
	"/login/passkey/options":          true,
	"/login/passkey/register":         true,
	"/login/passkey/remove":           true,
	"/login/passkey/register/options": true,
}

// allowedHeaders keeps the app from sending anything else to the laptop.
var allowedHeaders = map[string]bool{
	"Authorization": true,
	"Accept":        true,
	"Content-Type":  true,
}

// httpReply is what Request returns, as JSON: the status and the reply body.
type httpReply struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// Request sends one HTTPS request to the laptop over the tailnet and returns
// {"status":200,"body":"..."} as JSON.
//
// The app cannot use its own network stack, because the node lives in this
// package and not in the Android system. So every host call goes through here.
//
// Only GET and POST reach an allowlisted laptop path, and only three headers
// are sent. timeoutMs is the limit for one request, capped at 60 seconds.
func Request(method, target, headersJSON, bodyText string, timeoutMs int) (string, error) {
	mu.Lock()
	inst, status := current, last
	mu.Unlock()

	if inst == nil {
		return "", errors.New("start the tailnet node first")
	}
	if status.State != stateConnected {
		return "", fmt.Errorf("the tailnet node is not connected (%s)", status.State)
	}

	req, err := buildRequest(method, target, headersJSON, bodyText)
	if err != nil {
		return "", err
	}

	// A login types the password and then waits for a session, so it may ask
	// for longer than a normal call. Too big a request is cut to the cap, not
	// sent with a shorter limit: the laptop would keep working on it.
	timeout := time.Duration(timeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = requestTimeout
	}
	if timeout > maxTimeoutMs*time.Millisecond {
		timeout = maxTimeoutMs * time.Millisecond
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	resp, err := inst.srv.HTTPClient().Do(req.WithContext(ctx))
	if err != nil {
		return "", fmt.Errorf("the laptop did not answer: %w", err)
	}
	defer resp.Body.Close()

	reply, err := io.ReadAll(io.LimitReader(resp.Body, maxReplyBytes))
	if err != nil {
		return "", fmt.Errorf("cannot read the reply: %w", err)
	}
	out, err := json.Marshal(httpReply{Status: resp.StatusCode, Body: string(reply)})
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// buildRequest checks every part of a request before anything is sent.
func buildRequest(method, target, headersJSON, bodyText string) (*http.Request, error) {
	name := strings.ToUpper(strings.TrimSpace(method))
	if name != http.MethodGet && name != http.MethodPost {
		return nil, fmt.Errorf("%q is not a method the app may use", method)
	}

	parsed, err := url.Parse(strings.TrimSpace(target))
	if err != nil {
		return nil, fmt.Errorf("the target is not a URL: %w", err)
	}
	if parsed.Scheme != "https" {
		return nil, errors.New("the target must use https")
	}
	if parsed.User != nil {
		return nil, errors.New("the target must not carry a user part")
	}
	if err := checkTargetHost(parsed.Hostname()); err != nil {
		return nil, err
	}
	if !allowedPaths[parsed.EscapedPath()] {
		return nil, fmt.Errorf("the app may not call %q", parsed.Path)
	}
	if len(bodyText) > maxRequestBody {
		return nil, errors.New("the request body is too big")
	}

	headers := map[string]string{}
	if strings.TrimSpace(headersJSON) != "" {
		if err := json.Unmarshal([]byte(headersJSON), &headers); err != nil {
			return nil, fmt.Errorf("the headers are not a JSON object: %w", err)
		}
	}

	var body io.Reader
	if bodyText != "" {
		body = strings.NewReader(bodyText)
	}
	req, err := http.NewRequest(name, parsed.String(), body)
	if err != nil {
		return nil, fmt.Errorf("cannot build the request: %w", err)
	}
	for key, value := range headers {
		if !allowedHeaders[http.CanonicalHeaderKey(key)] {
			return nil, fmt.Errorf("the header %q is not allowed", key)
		}
		req.Header.Set(key, value)
	}
	return req, nil
}
