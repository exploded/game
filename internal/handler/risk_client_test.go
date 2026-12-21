package handler

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/exploded/game/internal/db"
)

// riskClientServer is the site with Consortium's shared address set, and a
// way to send from a different IP each time (the send is limited per IP).
func riskClientServer(t *testing.T, to string) (http.Handler, *sql.DB, func(i int) http.Handler) {
	srv, d := siteServerFor(t, func(h *Handler) { h.SetRiskClientEmail(to) })
	from := func(i int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i))
			srv.ServeHTTP(w, r)
		})
	}
	return srv, d, from
}

// makeRiskClient has the admin (user 1) make a link and returns its token.
func makeRiskClient(t *testing.T, srv http.Handler, d *sql.DB, names string) string {
	t.Helper()
	if w := siteRequest(srv, 1, "POST", "/adviser/clients", url.Values{"names": {names}}, true); w.Code != http.StatusSeeOther {
		t.Fatalf("make a link: %d", w.Code)
	}
	var token string
	if err := d.QueryRow("SELECT token FROM risk_clients ORDER BY id DESC LIMIT 1").Scan(&token); err != nil {
		t.Fatal(err)
	}
	return token
}

// An admin makes a link with the client's names; the client opens it
// without signing in and sees the tool with their names and where to send;
// the admin page lists it with its full address.
func TestRiskClientLink(t *testing.T) {
	srv, d, _ := riskClientServer(t, "advice@consortium.example")
	token := makeRiskClient(t, srv, d, "  Sam   and Alex\tCitizen ")
	var names string
	var by sql.NullInt64
	if err := d.QueryRow("SELECT names, created_by FROM risk_clients WHERE token = ?", token).Scan(&names, &by); err != nil {
		t.Fatal(err)
	}
	if names != "Sam and Alex Citizen" || by.Int64 != 1 || len(token) < 20 {
		t.Errorf("names %q, made by %v, token %q", names, by, token)
	}

	w := siteRequest(srv, 0, "GET", "/risk-profile/client/"+token, nil, false)
	if w.Code != http.StatusOK {
		t.Fatalf("client page: %d", w.Code)
	}
	if !strings.Contains(w.Header().Get("X-Robots-Tag"), "noindex") {
		t.Error("a client's page can be indexed")
	}
	m := riskDataRE.FindStringSubmatch(w.Body.String())
	if m == nil || !strings.Contains(m[1], `"names":"Sam and Alex Citizen"`) || !strings.Contains(m[1], `"/risk-profile/client/`+token+`/send"`) {
		t.Errorf("the page doesn't carry the client's names and send address")
	}

	w = siteRequest(srv, 1, "GET", "/adviser/clients", nil, false)
	if !strings.Contains(w.Body.String(), "https://game.example/risk-profile/client/"+token) || !strings.Contains(w.Body.String(), "advice@consortium.example") {
		t.Errorf("the admin page doesn't show the link or where results go")
	}

	for _, bad := range []string{"", "   ", strings.Repeat("x", riskClientNamesMax+1)} {
		siteRequest(srv, 1, "POST", "/adviser/clients", url.Values{"names": {bad}}, true)
	}
	var n int
	d.QueryRow("SELECT COUNT(*) FROM risk_clients").Scan(&n)
	if n != 1 {
		t.Errorf("%d links, want 1: blank or long names were accepted", n)
	}

	if w := siteRequest(srv, 0, "GET", "/risk-profile/client/NOSUCHTOKEN", nil, false); w.Code != http.StatusGone || riskDataRE.MatchString(w.Body.String()) {
		t.Errorf("an unknown link: %d, or it shows the tool", w.Code)
	}
}

// A client's result goes to Consortium's address as one email with their
// names, the date, the question version, their answers and the warning they
// accepted. A link sends at most riskClientSends results and stops working
// when it expires or is deleted; answers that don't fit the bank, and
// requests from other sites, are refused.
func TestRiskClientSend(t *testing.T) {
	srv, d, from := riskClientServer(t, "advice@consortium.example")
	token := makeRiskClient(t, srv, d, "Sam Citizen")
	send := "/risk-profile/client/" + token + "/send"

	if w := siteRequest(from(1), 0, "POST", send, riskForm(), false); w.Code != http.StatusNoContent {
		t.Fatalf("send: %d, want 204\n%s", w.Code, w.Body)
	}
	var to, category, subject, text string
	if err := d.QueryRow("SELECT to_email, category, subject, text_body FROM email_outbox WHERE template = 'risk_client'").Scan(&to, &category, &subject, &text); err != nil {
		t.Fatal(err)
	}
	if to != "advice@consortium.example" || category != "account" || !strings.Contains(subject, "Sam Citizen") || !strings.Contains(subject, "Moderate") {
		t.Errorf("sent to %q as %q, subject %q", to, category, subject)
	}
	for _, want := range []string{"Sam Citizen", "COMPLETED: ", riskVersion, "made ", "by Rob", "Balanced", riskQuestions[1].Q, "I'm not sure", riskWarning[0], "Your timeframe limits the mix"} {
		if !strings.Contains(text, want) {
			t.Errorf("email doesn't mention %q:\n%s", want, text)
		}
	}

	cross := httptest.NewRequest("POST", send, strings.NewReader(riskForm().Encode()))
	cross.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	cross.Header.Set("Sec-Fetch-Site", "cross-site")
	w := httptest.NewRecorder()
	from(2).ServeHTTP(w, cross)
	if w.Code != http.StatusForbidden {
		t.Errorf("a send from another site: %d, want 403", w.Code)
	}
	set := func(k, v string) url.Values { f := riskForm(); f.Set(k, v); return f }
	if w := siteRequest(from(3), 0, "POST", send, set("chosen", "reckless"), false); w.Code != http.StatusBadRequest {
		t.Errorf("an unknown profile: %d, want 400", w.Code)
	}
	if w := siteRequest(from(4), 0, "POST", send, set("version", "risk-v0"), false); w.Code != http.StatusBadRequest {
		t.Errorf("old questions: %d, want 400", w.Code)
	}

	for i := 2; i <= riskClientSends+1; i++ {
		want := http.StatusNoContent
		if i > riskClientSends {
			want = http.StatusGone
		}
		if w := siteRequest(from(10+i), 0, "POST", send, riskForm(), false); w.Code != want {
			t.Errorf("send %d: %d, want %d", i, w.Code, want)
		}
	}
	if w := siteRequest(srv, 0, "GET", "/risk-profile/client/"+token, nil, false); w.Code != http.StatusGone {
		t.Errorf("a used-up link still opens: %d", w.Code)
	}
	var n int
	d.QueryRow("SELECT COUNT(*) FROM email_outbox WHERE template = 'risk_client'").Scan(&n)
	if n != riskClientSends {
		t.Errorf("%d emails, want %d", n, riskClientSends)
	}

	expired := makeRiskClient(t, srv, d, "Old Client")
	d.Exec("UPDATE risk_clients SET expires_at = datetime('now', '-1 minute') WHERE token = ?", expired)
	if w := siteRequest(from(30), 0, "POST", "/risk-profile/client/"+expired+"/send", riskForm(), false); w.Code != http.StatusGone {
		t.Errorf("an expired link sends: %d", w.Code)
	}
	if w := siteRequest(srv, 0, "GET", "/risk-profile/client/"+expired, nil, false); w.Code != http.StatusGone {
		t.Errorf("an expired link opens: %d", w.Code)
	}

	deleted := makeRiskClient(t, srv, d, "Gone Client")
	var id int64
	d.QueryRow("SELECT id FROM risk_clients WHERE token = ?", deleted).Scan(&id)
	siteRequest(srv, 1, "POST", fmt.Sprintf("/adviser/clients/%d/delete", id), nil, true)
	if w := siteRequest(from(31), 0, "POST", "/risk-profile/client/"+deleted+"/send", riskForm(), false); w.Code != http.StatusGone {
		t.Errorf("a deleted link sends: %d", w.Code)
	}
}

// Without RISK_CLIENT_EMAIL the client can answer but not send, and the
// send isn't counted against the link.
func TestRiskClientSendUnconfigured(t *testing.T) {
	srv, d, from := riskClientServer(t, "")
	token := makeRiskClient(t, srv, d, "Sam Citizen")
	if w := siteRequest(from(1), 0, "POST", "/risk-profile/client/"+token+"/send", riskForm(), false); w.Code != http.StatusServiceUnavailable {
		t.Errorf("send with nowhere to go: %d, want 503", w.Code)
	}
	var sends int
	d.QueryRow("SELECT sends FROM risk_clients WHERE token = ?", token).Scan(&sends)
	if sends != 0 {
		t.Errorf("%d sends counted", sends)
	}
}

// A client's email loses its names and answers once sent, but not if it
// failed; old links go 30 days after they expire.
func TestRiskClientCleanup(t *testing.T) {
	d := openTestDB(t)
	q := db.New(d)
	ctx := context.Background()
	for _, stmt := range []string{
		`INSERT INTO email_outbox (to_email, category, template, subject, text_body, html_body, status) VALUES
			('a@x.com', 'account', 'risk_client', 'Risk profile for Sam', 'answers', '<p>answers</p>', 'sent'),
			('a@x.com', 'account', 'risk_client', 'Risk profile for Alex', 'answers', '<p>answers</p>', 'failed'),
			('a@x.com', 'account', 'risk_client', 'Risk profile for Lee', 'answers', '<p>answers</p>', 'pending'),
			('a@x.com', 'account', 'risk_profile', 'Your investment risk profile', 'answers', '<p>answers</p>', 'sent')`,
		`INSERT INTO risk_clients (token, names, expires_at) VALUES
			('OLD', 'Old', datetime('now', '-31 days')), ('RECENT', 'Recent', datetime('now', '-29 days')), ('LIVE', 'Live', datetime('now', '+1 day'))`,
	} {
		if _, err := d.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	if err := q.PruneEmailOutbox(ctx); err != nil {
		t.Fatal(err)
	}
	if err := q.DeleteOldRiskClients(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query("SELECT status, template, subject, text_body FROM email_outbox ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var status, template, subject, body string
		rows.Scan(&status, &template, &subject, &body)
		got = append(got, fmt.Sprintf("%s %s %q %q", status, template, subject, body))
	}
	want := []string{
		`sent risk_client "" ""`,
		`failed risk_client "Risk profile for Alex" "answers"`,
		`pending risk_client "Risk profile for Lee" "answers"`,
		`sent risk_profile "Your investment risk profile" "answers"`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("outbox after pruning:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	var left string
	d.QueryRow("SELECT group_concat(token, ',') FROM (SELECT token FROM risk_clients ORDER BY id)").Scan(&left)
	if left != "RECENT,LIVE" {
		t.Errorf("links left: %s, want RECENT,LIVE", left)
	}
}

// An adviser (set by an admin on /admin/users) can make and delete client
// links but reach nothing else an admin can; a player can't reach the
// advisers' pages at all, and only an admin can make someone an adviser.
func TestAdviserPermission(t *testing.T) {
	srv, d, _ := riskClientServer(t, "advice@consortium.example")
	if w := siteRequest(srv, 3, "GET", "/adviser/clients", nil, false); w.Code != http.StatusForbidden {
		t.Errorf("a player opens the advisers' page: %d", w.Code)
	}
	if w := siteRequest(srv, 0, "GET", "/adviser/clients", nil, false); w.Code != http.StatusTemporaryRedirect {
		t.Errorf("a visitor opens the advisers' page: %d, want a redirect to sign in", w.Code)
	}
	if !strings.Contains(siteRequest(srv, 1, "GET", "/admin/users", nil, false).Body.String(), `action="/admin/users/3/adviser"`) {
		t.Error("/admin/users has no Make adviser button")
	}
	if w := siteRequest(srv, 2, "POST", "/admin/users/3/adviser", nil, true); w.Code != http.StatusForbidden {
		t.Errorf("a player makes someone an adviser: %d", w.Code)
	}
	if w := siteRequest(srv, 1, "POST", "/admin/users/3/adviser", nil, true); w.Code != http.StatusSeeOther {
		t.Fatalf("the admin makes Bob an adviser: %d", w.Code)
	}
	var adviser int
	d.QueryRow("SELECT is_adviser FROM users WHERE id = 3").Scan(&adviser)
	if adviser != 1 {
		t.Fatalf("Bob isn't an adviser")
	}

	w := siteRequest(srv, 3, "GET", "/adviser/clients", nil, false)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "Make a link") || strings.Contains(w.Body.String(), `href="/admin"`) {
		t.Errorf("the adviser's page: %d, or it links to admin", w.Code)
	}
	if !strings.Contains(siteRequest(srv, 3, "GET", "/dashboard", nil, false).Body.String(), `href="/adviser/clients"`) {
		t.Error("the adviser's account menu doesn't link their page")
	}
	if strings.Contains(siteRequest(srv, 2, "GET", "/dashboard", nil, false).Body.String(), `href="/adviser/clients"`) {
		t.Error("a player's account menu links the advisers' page")
	}
	if !strings.Contains(siteRequest(srv, 3, "GET", "/risk-profile", nil, false).Body.String(), "Make a link for a client") {
		t.Error("the risk profile doesn't show the adviser the way to client links")
	}
	if strings.Contains(siteRequest(srv, 2, "GET", "/risk-profile", nil, false).Body.String(), "Make a link for a client") {
		t.Error("the risk profile shows a player the advisers' link")
	}
	if w := siteRequest(srv, 3, "POST", "/adviser/clients", url.Values{"names": {"Kim Citizen"}}, true); w.Code != http.StatusSeeOther {
		t.Errorf("the adviser makes a link: %d", w.Code)
	}
	var id, by int64
	if err := d.QueryRow("SELECT id, created_by FROM risk_clients WHERE names = 'Kim Citizen'").Scan(&id, &by); err != nil || by != 3 {
		t.Errorf("the adviser's link: made by %d (%v)", by, err)
	}
	for _, path := range []string{"/admin/", "/admin/users", "/admin/stats"} {
		if w := siteRequest(srv, 3, "GET", path, nil, false); w.Code != http.StatusForbidden {
			t.Errorf("the adviser opens %s: %d", path, w.Code)
		}
	}
	if w := siteRequest(srv, 3, "POST", fmt.Sprintf("/adviser/clients/%d/delete", id), nil, true); w.Code != http.StatusSeeOther {
		t.Errorf("the adviser deletes a link: %d", w.Code)
	}

	siteRequest(srv, 1, "POST", "/admin/users/3/adviser", nil, true)
	if w := siteRequest(srv, 3, "GET", "/adviser/clients", nil, false); w.Code != http.StatusForbidden {
		t.Errorf("no longer an adviser, but the page still opens: %d", w.Code)
	}
}

// RISK_CLIENT_EMAIL may carry a name; anything that isn't an address is
// treated as unset, so it's caught at startup rather than at a client's send.
func TestSetRiskClientEmail(t *testing.T) {
	h := &Handler{}
	for _, tt := range []struct{ in, want string }{
		{"Consortium Private Wealth <info@consortiumpw.com.au>", `"Consortium Private Wealth" <info@consortiumpw.com.au>`},
		{"info@consortiumpw.com.au", "info@consortiumpw.com.au"},
		{"  ", ""},
		{"Consortium Private Wealth", ""},
		{"info@consortiumpw.com.au, other@x.com", ""},
	} {
		h.SetRiskClientEmail(tt.in)
		if h.riskClientTo != tt.want {
			t.Errorf("%q: %q, want %q", tt.in, h.riskClientTo, tt.want)
		}
	}
}
