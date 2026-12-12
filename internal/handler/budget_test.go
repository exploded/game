package handler

import (
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/exploded/game"
)

// The Budget Planner's feedback card stores a rating and a comment as a
// contact message, prefixed so it stands out on /admin/messages, and nothing
// else the form might carry (never a budget figure).
func TestBudgetFeedbackStored(t *testing.T) {
	srv, d := siteServer(t)
	count := func() int {
		var n int
		if err := d.QueryRow("SELECT COUNT(*) FROM contact_messages").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	w := siteRequest(srv, 2, "POST", "/tools/budget/feedback",
		url.Values{"rating": {"4"}, "comment": {"Bills versus everyday took a moment."}, "pay": {"4000"}}, true)
	if w.Code != http.StatusNoContent {
		t.Fatalf("feedback: %d, want 204\n%s", w.Code, w.Body)
	}
	var userID int64
	var name, email, msg string
	if err := d.QueryRow("SELECT user_id, name, email, message FROM contact_messages").Scan(&userID, &name, &email, &msg); err != nil {
		t.Fatal(err)
	}
	if userID != 2 || name != "Alice" || email != "alice@x.com" {
		t.Errorf("stored as %d %q %q, want Alice's", userID, name, email)
	}
	if want := budgetFeedbackPrefix + " 4/5\nBills versus everyday took a moment."; msg != want {
		t.Errorf("message %q, want %q", msg, want)
	}
	if strings.Contains(msg, "4000") {
		t.Errorf("message carries a figure the form wasn't asked for: %q", msg)
	}

	// The admin's message list shows it.
	if w := siteRequest(srv, 1, "GET", "/admin/messages", nil, false); !strings.Contains(w.Body.String(), budgetFeedbackPrefix) {
		t.Errorf("/admin/messages doesn't show the feedback")
	}

	// Each case comes from its own address, so the 5-a-minute limit
	// (checked below) doesn't refuse it first.
	from := func(i int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("X-Forwarded-For", fmt.Sprintf("198.51.100.%d", i))
			srv.ServeHTTP(w, r)
		})
	}
	before := count()
	long := strings.Repeat("é", maxFeedbackRunes+1)
	for i, tt := range []struct {
		name      string
		user      int64
		form      url.Values
		withToken bool
		want      int
	}{
		{"visitor", 0, url.Values{"rating": {"5"}}, false, http.StatusTemporaryRedirect},
		{"no CSRF token", 2, url.Values{"rating": {"5"}}, false, http.StatusForbidden},
		{"no rating", 2, url.Values{"comment": {"Hi"}}, true, http.StatusBadRequest},
		{"rating 0", 2, url.Values{"rating": {"0"}}, true, http.StatusBadRequest},
		{"rating 6", 2, url.Values{"rating": {"6"}}, true, http.StatusBadRequest},
		{"rating not a number", 2, url.Values{"rating": {"4.5"}}, true, http.StatusBadRequest},
		{"comment too long", 2, url.Values{"rating": {"3"}, "comment": {long}}, true, http.StatusBadRequest},
	} {
		if w := siteRequest(from(i), tt.user, "POST", "/tools/budget/feedback", tt.form, tt.withToken); w.Code != tt.want {
			t.Errorf("%s: %d, want %d", tt.name, w.Code, tt.want)
		}
	}
	if n := count(); n != before {
		t.Errorf("refused feedback was stored: %d messages, want %d", n, before)
	}

	// A comment of exactly the limit is fine.
	if w := siteRequest(from(50), 3, "POST", "/tools/budget/feedback",
		url.Values{"rating": {"5"}, "comment": {long[:len(long)-len("é")]}}, true); w.Code != http.StatusNoContent {
		t.Errorf("comment at the limit: %d, want 204", w.Code)
	}

	// One address gets 5 a minute.
	for i := 1; i <= 6; i++ {
		want := http.StatusNoContent
		if i == 6 {
			want = http.StatusTooManyRequests
		}
		if w := siteRequest(from(60), 2, "POST", "/tools/budget/feedback", url.Values{"rating": {"3"}}, true); w.Code != want {
			t.Errorf("post %d in a minute: %d, want %d", i, w.Code, want)
		}
	}
}

// The planner's counts go through /stats/play with no id.
func TestBudgetStatsKinds(t *testing.T) {
	srv, _ := siteServer(t)
	for _, kind := range []string{"budget_plan", "budget_xlsx", "budget_open"} {
		req := httptest.NewRequest("POST", "/stats/play", strings.NewReader(url.Values{"kind": {kind}}.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, req)
		if w.Code != http.StatusNoContent {
			t.Errorf("count %s: %d, want 204", kind, w.Code)
		}
	}
	w := siteRequest(srv, 1, "GET", "/admin/stats", nil, false)
	for _, want := range []string{"Budget plans made", "Budgets downloaded", "Saved budgets opened"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("/admin/stats doesn't show %q", want)
		}
	}
}

// Like every calculator, the Budget Planner sends nobody's figures anywhere.
// Its budget stays in the browser (localStorage on that device, or the file
// it downloads), so the page has no form and no input names, and its scripts
// only ever call the feedback card's address and the counts. Nothing goes in
// the URL either.
func TestBudgetPlannerSendsNothing(t *testing.T) {
	page, err := fs.ReadFile(game.Templates(), "pages/tools/budget.html")
	if err != nil {
		t.Fatal(err)
	}
	html := string(page)
	for _, bad := range []string{"<form", " name=", "action="} {
		if strings.Contains(html, bad) {
			t.Errorf("budget.html contains %q", bad)
		}
	}

	call := regexp.MustCompile(`(?:fetch|sendBeacon)\(\s*"([^"]*)"`)
	anyCall := regexp.MustCompile(`\b(?:fetch|sendBeacon)\(`)
	allowed := map[string]bool{"/tools/budget/feedback": true, "/stats/play": true}
	for _, name := range []string{"budget.js", "budget-calc.js", "budget-xlsx.js"} {
		b, err := fs.ReadFile(game.Static(), "js/"+name)
		if err != nil {
			t.Fatal(err)
		}
		js := string(b)
		named := call.FindAllStringSubmatch(js, -1)
		if n := len(anyCall.FindAllString(js, -1)); n != len(named) {
			t.Errorf("%s: %d network calls, only %d to a fixed address", name, n, len(named))
		}
		for _, m := range named {
			if !allowed[m[1]] {
				t.Errorf("%s calls %q", name, m[1])
			}
		}
		for _, bad := range []string{"XMLHttpRequest", "pushState", "replaceState", "location.search", "location.hash", "WebSocket", "EventSource", "document.cookie"} {
			if strings.Contains(js, bad) {
				t.Errorf("%s uses %s", name, bad)
			}
		}
	}
}
