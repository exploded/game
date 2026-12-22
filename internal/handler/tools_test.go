package handler

import (
	"html"
	"io/fs"
	"net/http"
	"strings"
	"testing"

	"github.com/exploded/game"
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

// Like every calculator, these two send nobody's figures anywhere and keep
// none: the debts have names the player types, and rent-vs-buy covers most of
// a household's money. So it's checked: the page has no form and no input
// names (bar a radio group, which a browser needs to tie its choices
// together), and its script makes no network call, stores nothing and leaves
// the address alone.
func TestCalculatorsSendNothing(t *testing.T) {
	for _, tt := range []struct {
		slug   string
		radio  string // the name on its radio group, if it has one
		radios int
	}{
		{"debt", "dc-order", 3},
		{"rent-vs-buy", "", 0},
	} {
		t.Run(tt.slug, func(t *testing.T) {
			b, err := fs.ReadFile(game.Templates(), "pages/tools/"+tt.slug+".html")
			if err != nil {
				t.Fatal(err)
			}
			page := string(b)
			for _, bad := range []string{"<form", "action=", "hx-get", "hx-post"} {
				if strings.Contains(page, bad) {
					t.Errorf("the page contains %q", bad)
				}
			}
			names, radios := strings.Count(page, " name="), strings.Count(page, `type="radio" name="`+tt.radio+`"`)
			if radios != tt.radios || names != radios {
				t.Errorf("the page has %d name attributes and %d radios, want only the %d radios named", names, radios, tt.radios)
			}

			b, err = fs.ReadFile(game.Static(), "js/"+tt.slug+".js")
			if err != nil {
				t.Fatal(err)
			}
			js := string(b)
			for _, bad := range []string{
				"fetch(", "sendBeacon", "XMLHttpRequest", "WebSocket", "EventSource",
				"localStorage", "sessionStorage", "indexedDB", "document.cookie",
				"pushState", "replaceState", "location.search", "location.hash",
			} {
				if strings.Contains(js, bad) {
					t.Errorf("the script uses %s", bad)
				}
			}
		})
	}
}
