package tailnet

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func fixedNow() time.Time {
	return time.Unix(1_800_000_000, 0)
}

func goodNonce() string {
	return "0123456789abcdef0123456789abcdef"
}

func TestBuildCommandAcceptsTheAllowlist(t *testing.T) {
	for _, action := range []string{ActionLock, ActionSleep, ActionReboot, ActionShutdown} {
		cmd, err := buildCommand("100.64.0.7", 443, action, "tok", fixedNow().Unix(), goodNonce(), fixedNow())
		if err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		want := "https://100.64.0.7:443/" + action
		if cmd.url != want {
			t.Fatalf("%s: url = %q, want %q", action, cmd.url, want)
		}
	}
}

func TestBuildCommandRefusesAnyShellCommand(t *testing.T) {
	bad := []string{
		"rm -rf /",
		"lock; reboot",
		"`id`",
		"LOCK NOW",
		"unlock",
		"",
	}
	for _, action := range bad {
		if _, err := buildCommand("100.64.0.7", 443, action, "tok", fixedNow().Unix(), goodNonce(), fixedNow()); err == nil {
			t.Fatalf("%q was accepted", action)
		}
	}
}

func TestBuildCommandChecksTheTarget(t *testing.T) {
	cases := []struct {
		host string
		port int
	}{
		{"", 443},
		{"https://evil.example/lock", 443},
		{"100.64.0.7/admin", 443},
		{"user@100.64.0.7", 443},
		{"100.64.0.7", 0},
		{"100.64.0.7", 70000},
	}
	for _, c := range cases {
		if _, err := buildCommand(c.host, c.port, ActionLock, "tok", fixedNow().Unix(), goodNonce(), fixedNow()); err == nil {
			t.Fatalf("%q:%d was accepted", c.host, c.port)
		}
	}
}

func TestBuildCommandAcceptsMagicDNSNameAndTrailingScheme(t *testing.T) {
	cmd, err := buildCommand("https://mint-laptop.tail1234.ts.net/", 443, ActionLock, "tok", fixedNow().Unix(), goodNonce(), fixedNow())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cmd.url != "https://mint-laptop.tail1234.ts.net:443/lock" {
		t.Fatalf("url = %q", cmd.url)
	}
}

func TestBuildCommandRejectsAStaleOrFutureTime(t *testing.T) {
	now := fixedNow()
	stale := now.Add(-31 * time.Second).Unix()
	future := now.Add(31 * time.Second).Unix()

	if _, err := buildCommand("100.64.0.7", 443, ActionLock, "tok", stale, goodNonce(), now); err == nil {
		t.Fatal("a 31 second old request was accepted")
	}
	if _, err := buildCommand("100.64.0.7", 443, ActionLock, "tok", future, goodNonce(), now); err == nil {
		t.Fatal("a request 31 seconds in the future was accepted")
	}
	if _, err := buildCommand("100.64.0.7", 443, ActionLock, "tok", now.Unix(), goodNonce(), now.Add(29*time.Second)); err != nil {
		t.Fatalf("a 29 second old request was refused: %v", err)
	}
}

func TestBuildCommandChecksTheTokenAndNonce(t *testing.T) {
	now := fixedNow()
	if _, err := buildCommand("100.64.0.7", 443, ActionLock, "  ", now.Unix(), goodNonce(), now); err == nil {
		t.Fatal("an empty token was accepted")
	}
	for _, nonce := range []string{"short", strings.Repeat("a", 129), "has space here 0123456789"} {
		if _, err := buildCommand("100.64.0.7", 443, ActionLock, "tok", now.Unix(), nonce, now); err == nil {
			t.Fatalf("nonce %q was accepted", nonce)
		}
	}
}

func TestDispatchSendsTheTokenTimeAndNonce(t *testing.T) {
	var seen http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Clone()
		if r.Method != http.MethodPost {
			t.Errorf("method = %s", r.Method)
		}
		if r.URL.Path != "/lock" {
			t.Errorf("path = %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"locked":true,"method":"cinnamon-screensaver"}`))
	}))
	defer server.Close()

	cmd := command{
		url:       server.URL + "/lock",
		action:    ActionLock,
		token:     "secret",
		timestamp: fixedNow().Unix(),
		nonce:     goodNonce(),
	}
	reply, err := dispatch(server.Client(), cmd)
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	if !strings.Contains(reply, "locked") {
		t.Fatalf("reply = %q", reply)
	}
	if got := seen.Get("Authorization"); got != "Bearer secret" {
		t.Fatalf("Authorization = %q", got)
	}
	if got := seen.Get(headerTimestamp); got != strconv.FormatInt(cmd.timestamp, 10) {
		t.Fatalf("%s = %q", headerTimestamp, got)
	}
	if got := seen.Get(headerNonce); got != cmd.nonce {
		t.Fatalf("%s = %q", headerNonce, got)
	}
}

func TestDispatchReportsFailedReplies(t *testing.T) {
	cases := []struct {
		status int
		body   string
		want   string
	}{
		{http.StatusUnauthorized, `{}`, "rejected the token"},
		{http.StatusForbidden, `{"error":"Remote unlock is turned off.","code":"unlock-disabled"}`, "Remote unlock is turned off."},
		{http.StatusNotFound, `{}`, "no handler"},
		{http.StatusTooManyRequests, `{}`, "wait a moment"},
		{http.StatusInternalServerError, `{"error":"boom"}`, "boom"},
	}
	for _, c := range cases {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(c.body))
		}))
		cmd := command{url: server.URL + "/lock", action: ActionLock, token: "t"}
		_, err := dispatch(server.Client(), cmd)
		server.Close()
		if err == nil {
			t.Fatalf("HTTP %d was reported as a success", c.status)
		}
		if !strings.Contains(err.Error(), c.want) {
			t.Fatalf("HTTP %d error = %q, want it to contain %q", c.status, err.Error(), c.want)
		}
	}
}

func TestDispatchRefusesAnUnreachableHost(t *testing.T) {
	cmd := command{url: "https://127.0.0.1:1/lock", action: ActionLock, token: "t"}
	if _, err := dispatch(&http.Client{Timeout: time.Second}, cmd); err == nil {
		t.Fatal("a closed port was reported as a success")
	}
}

func TestCleanHostname(t *testing.T) {
	cases := map[string]string{
		"":                      defaultHostname,
		"  ":                    defaultHostname,
		"Latch Phone":           "latch-phone",
		"my_phone!!":            "my-phone",
		"--Phone--":             "phone",
		strings.Repeat("a", 80): strings.Repeat("a", 63),
	}
	for in, want := range cases {
		if got := cleanHostname(in); got != want {
			t.Fatalf("cleanHostname(%q) = %q, want %q", in, got, want)
		}
	}
}
