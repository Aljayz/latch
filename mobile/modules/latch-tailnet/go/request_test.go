package tailnet

import (
	"net/http"
	"strings"
	"testing"
)

func TestBuildRequestAcceptsAnAllowlistedPath(t *testing.T) {
	req, err := buildRequest("get", "https://mint-laptop.tailnet.ts.net/status", `{"Authorization":"Bearer a"}`, "")
	if err != nil {
		t.Fatalf("buildRequest: %v", err)
	}
	if req.Method != http.MethodGet {
		t.Errorf("method = %q, want GET", req.Method)
	}
	if got := req.Header.Get("Authorization"); got != "Bearer a" {
		t.Errorf("Authorization = %q", got)
	}
}

func TestBuildRequestPostsAJsonBody(t *testing.T) {
	req, err := buildRequest("POST", "https://100.101.102.103:443/lock", "", `{"a":1}`)
	if err != nil {
		t.Fatalf("buildRequest: %v", err)
	}
	if req.Body == nil {
		t.Fatal("the body is missing")
	}
}

// The dashboard and the tuning screen call these, so a missing path would
// break a feature that the daemon already serves.
func TestBuildRequestAcceptsTheControlPaths(t *testing.T) {
	paths := []string{"/logout", "/media", "/tuning", "/schedule", "/schedule/cancel"}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			if _, err := buildRequest("POST", "https://mint.tailnet.ts.net"+path, "", `{}`); err != nil {
				t.Fatalf("buildRequest(%s): %v", path, err)
			}
		})
	}
}

// The sudo cards ask the daemon about one request, so these must pass.
func TestBuildRequestAcceptsTheAdminPaths(t *testing.T) {
	paths := []string{"/approvals", "/approvals/allow", "/approvals/deny", "/approvals/cancel"}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			if _, err := buildRequest("POST", "https://mint.tailnet.ts.net"+path, "", `{}`); err != nil {
				t.Fatalf("buildRequest(%s): %v", path, err)
			}
		})
	}
}

func TestBuildRequestAcceptsTheMediaArtPath(t *testing.T) {
	if _, err := buildRequest("GET", "https://mint.tailnet.ts.net/media/art", "", ""); err != nil {
		t.Fatalf("buildRequest(/media/art): %v", err)
	}
}

func TestBuildRequestAcceptsTheLoginPaths(t *testing.T) {
	paths := []string{
		"/login",
		"/login/passkey",
		"/login/passkey/options",
		"/login/passkey/register",
		"/login/passkey/register/options",
		"/login/passkey/remove",
	}
	for _, path := range paths {
		t.Run(path, func(t *testing.T) {
			if _, err := buildRequest("POST", "https://mint.tailnet.ts.net"+path, "", `{}`); err != nil {
				t.Fatalf("buildRequest(%s): %v", path, err)
			}
		})
	}
}

func TestBuildRequestRefusesBadInput(t *testing.T) {
	cases := []struct {
		name    string
		method  string
		target  string
		headers string
		body    string
		want    string
	}{
		{"other method", "DELETE", "https://mint/lock", "", "", "is not a method"},
		{"no https", "GET", "http://mint/status", "", "", "must use https"},
		{"user part", "GET", "https://u:p@mint/status", "", "", "user part"},
		{"other path", "POST", "https://mint/shell", "", "", "may not call"},
		{"path trick", "POST", "https://mint/lock/../shell", "", "", "may not call"},
		{"login trick", "POST", "https://mint/login/../shell", "", "", "may not call"},
		{"bad host", "GET", "https://mint_evil/status", "", "", "not a tailnet address"},
		{"other header", "GET", "https://mint/status", `{"X-Evil":"1"}`, "", "is not allowed"},
		{"bad headers", "GET", "https://mint/status", `["a"]`, "", "not a JSON object"},
		{"big body", "POST", "https://mint/lock", "", strings.Repeat("a", maxRequestBody+1), "too big"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := buildRequest(tc.method, tc.target, tc.headers, tc.body)
			if err == nil {
				t.Fatalf("%s passed", tc.target)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error = %q, want it to hold %q", err, tc.want)
			}
		})
	}
}
