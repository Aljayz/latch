package tailnet

import (
	"fmt"
	"strings"
	"sync"
)

const maxLogLines = 200

// logBuffer keeps the last Tailscale log lines and the newest sign-in link.
// tsnet reports the login URL through its log callback, so this is how the
// phone gets the link without reading a terminal.
type logBuffer struct {
	mu    sync.Mutex
	lines []string
	auth  string
}

func newLogBuffer() *logBuffer {
	return &logBuffer{}
}

func (b *logBuffer) logf(format string, args ...any) {
	b.add(fmt.Sprintf(format, args...))
}

func (b *logBuffer) add(text string) {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		b.mu.Lock()
		b.lines = append(b.lines, line)
		if len(b.lines) > maxLogLines {
			b.lines = b.lines[len(b.lines)-maxLogLines:]
		}
		if url := findAuthURL(line); url != "" {
			b.auth = url
		}
		b.mu.Unlock()
	}
}

func (b *logBuffer) authURL() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.auth
}

func (b *logBuffer) text() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.Join(b.lines, "\n")
}

// findAuthURL returns the Tailscale sign-in link inside a log line, or "".
func findAuthURL(line string) string {
	for _, field := range strings.Fields(line) {
		trimmed := strings.TrimRight(field, ".,;:)]}\"'")
		trimmed = strings.TrimLeft(trimmed, "([{\"'")
		if strings.HasPrefix(trimmed, "https://login.tailscale.com/") && len(trimmed) > len("https://login.tailscale.com/") {
			return trimmed
		}
	}
	return ""
}
