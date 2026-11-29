package handler

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/push"
)

// fakeSender records what would have been pushed.
type fakeSender struct{ sent []string }

func (f *fakeSender) Send(_ context.Context, token string, m push.Message) error {
	f.sent = append(f.sent, token+" "+m.Title)
	return nil
}

const iosUA = "Mozilla/5.0 (iPhone) AppleWebKit/605 InvestorProjectApp/1.0 (ios)"

// appRequest is siteRequest from the iPhone app, with the CSRF token.
func appRequest(srv http.Handler, user int64, method, path string, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", iosUA)
	req.AddCookie(&http.Cookie{Name: "session", Value: session(user)})
	req.Header.Set("X-CSRF-Token", csrfFor(session(user)))
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, req)
	return w
}

func pushServer(t *testing.T) (http.Handler, *sql.DB, *fakeSender) {
	t.Helper()
	ios := &fakeSender{}
	srv, d := siteServerFor(t, func(h *Handler) { h.SetPush(push.New(db.New(h.rawDB), ios, nil)) })
	return srv, d, ios
}

func countDevices(t *testing.T, d *sql.DB, user int64) int {
	t.Helper()
	var n int
	if err := d.QueryRow("SELECT COUNT(*) FROM push_devices WHERE user_id = ?", user).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// A phone registers from the app only, with a real-looking token and the
// CSRF token, and is tied to the session that registered it.
func TestAppDeviceRegister(t *testing.T) {
	srv, d, ios := pushServer(t)
	token := strings.Repeat("ab", 32)

	if w := siteRequest(srv, 2, "POST", "/app/device", url.Values{"token": {token}}, true); w.Code != http.StatusBadRequest {
		t.Errorf("from a browser: %d, want 400", w.Code)
	}
	if w := appRequest(srv, 2, "POST", "/app/device", url.Values{"token": {"short"}}); w.Code != http.StatusBadRequest {
		t.Errorf("bad token: %d, want 400", w.Code)
	}
	if w := appRequest(srv, 2, "POST", "/app/device", url.Values{"token": {token}}); w.Code != http.StatusNoContent {
		t.Fatalf("register: %d\n%s", w.Code, w.Body)
	}
	// The same token again (a new start) doesn't add a second row.
	appRequest(srv, 2, "POST", "/app/device", url.Values{"token": {token}})
	if n := countDevices(t, d, 2); n != 1 {
		t.Fatalf("%d devices for Alice, want 1", n)
	}

	// Settings in the app shows the switch on.
	w := appRequest(srv, 2, "GET", "/settings", nil)
	if body := w.Body.String(); !strings.Contains(body, "data-app-push checked") || !strings.Contains(body, `action="/settings/push"`) {
		t.Error("app Settings doesn't show notifications on")
	}
	if body := siteRequest(srv, 2, "GET", "/settings", nil, false).Body.String(); strings.Contains(body, "data-app-push") {
		t.Error("browser Settings shows the phone's notification switch")
	}

	// Pushes reach it while its session lasts; a turned-off setting stops them.
	p := push.New(db.New(d), ios, nil)
	if n := p.ToUser(context.Background(), 2, "trades", push.Message{Title: "Order filled"}); n != 1 || len(ios.sent) != 1 {
		t.Fatalf("pushed to %d phones (%v), want 1", n, ios.sent)
	}
	if w := appRequest(srv, 2, "POST", "/settings/push", url.Values{"games": {"1"}}); w.Code != http.StatusSeeOther {
		t.Fatalf("save push settings: %d", w.Code)
	}
	if n := p.ToUser(context.Background(), 2, "trades", push.Message{Title: "Order filled"}); n != 0 {
		t.Error("pushed Trades after it was turned off")
	}
	if n := p.ToUser(context.Background(), 2, "games", push.Message{Title: "Results"}); n != 1 {
		t.Error("Games push didn't go")
	}

	// Signing out stops it.
	req := httptest.NewRequest("POST", "/logout", nil)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.AddCookie(&http.Cookie{Name: "session", Value: session(2)})
	srv.ServeHTTP(httptest.NewRecorder(), req)
	if n := countDevices(t, d, 2); n != 0 {
		t.Errorf("%d devices after signing out, want 0", n)
	}
}

// The Settings switch turned off removes only the player's own phone.
func TestAppDeviceDelete(t *testing.T) {
	srv, d, _ := pushServer(t)
	alice, bob := strings.Repeat("a1", 32), strings.Repeat("b2", 32)
	appRequest(srv, 2, "POST", "/app/device", url.Values{"token": {alice}})
	appRequest(srv, 3, "POST", "/app/device", url.Values{"token": {bob}})

	appRequest(srv, 2, "POST", "/app/device/delete", url.Values{"token": {bob}})
	if n := countDevices(t, d, 3); n != 1 {
		t.Error("Alice removed Bob's phone")
	}
	if w := appRequest(srv, 2, "POST", "/app/device/delete", url.Values{"token": {alice}}); w.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", w.Code)
	}
	if n := countDevices(t, d, 2); n != 0 {
		t.Error("Alice's phone is still registered")
	}
}

// A phone whose session has ended gets nothing, and deleting the account
// removes its phones.
func TestPushNeedsLiveSession(t *testing.T) {
	srv, d, ios := pushServer(t)
	appRequest(srv, 2, "POST", "/app/device", url.Values{"token": {strings.Repeat("cd", 32)}})
	if _, err := d.Exec("UPDATE sessions SET expires_at = datetime('now', '-1 minute') WHERE user_id = 2"); err != nil {
		t.Fatal(err)
	}
	p := push.New(db.New(d), ios, nil)
	if n := p.ToUser(context.Background(), 2, "trades", push.Message{Title: "x"}); n != 0 {
		t.Error("pushed to a phone whose session expired")
	}

	appRequest(srv, 3, "POST", "/app/device", url.Values{"token": {strings.Repeat("ef", 32)}})
	if w := appRequest(srv, 3, "POST", "/settings/delete", url.Values{"confirm_delete": {"DELETE"}}); w.Code != http.StatusSeeOther {
		t.Fatalf("delete account: %d", w.Code)
	}
	if n := countDevices(t, d, 3); n != 0 {
		t.Errorf("%d devices after deleting the account, want 0", n)
	}
}

// The game page asks for notifications after a first trade, only in the
// app and only with push set up.
func TestPushAskAfterFirstTrade(t *testing.T) {
	srv, d, _ := pushServer(t)
	if body := appRequest(srv, 2, "GET", "/games/1", nil).Body.String(); strings.Contains(body, "data-push-ask") {
		t.Error("asked before a first trade")
	}
	if _, err := d.Exec("UPDATE participants SET traded = 1 WHERE id = 1"); err != nil {
		t.Fatal(err)
	}
	w := appRequest(srv, 2, "GET", "/games/1", nil)
	if body := w.Body.String(); !strings.Contains(body, "data-push-ask") || !strings.Contains(body, "data-push-ready") {
		t.Errorf("no ask after a first trade (%d)", w.Code)
	}
	if body := siteRequest(srv, 2, "GET", "/games/1", nil, false).Body.String(); strings.Contains(body, "data-push-ask") {
		t.Error("asked in a browser")
	}
}
