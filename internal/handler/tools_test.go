package handler

import (
	"html"
	"net/http"
	"strings"
	"testing"
)

// Every calculator on /tools opens for a player, under its own title, with
// search engines asked to skip it, and sends a visitor to sign in.
func TestEveryCalculatorOpens(t *testing.T) {
	srv, _ := siteServer(t)
	for _, c := range calculators {
		path := "/tools/" + c.Slug
		w := siteRequest(srv, 2, http.MethodGet, path, nil, false)
		if w.Code != http.StatusOK {
			t.Errorf("%s: status %d", path, w.Code)
			continue
		}
		if got := w.Header().Get("X-Robots-Tag"); !strings.Contains(got, "noindex") {
			t.Errorf("%s: X-Robots-Tag %q", path, got)
		}
		body := html.UnescapeString(w.Body.String())
		if !strings.Contains(body, c.Title) {
			t.Errorf("%s: page doesn't name %q", path, c.Title)
		}
		if !strings.Contains(body, "This calculator is not intended to be relied on") {
			t.Errorf("%s: no calc-important statement", path)
		}
		if w := siteRequest(srv, 0, http.MethodGet, path, nil, false); w.Code != http.StatusTemporaryRedirect {
			t.Errorf("%s: visitor got %d, want a redirect to sign in", path, w.Code)
		}
	}
}
