package handler

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/mail"
	"github.com/go-chi/chi/v5"
)

// loginServer serves the sign-in and unsubscribe routes as main.go does.
// Email stays in the outbox, where the tests read it.
func loginServer(t *testing.T) (http.Handler, *sql.DB, *db.Queries) {
	t.Helper()
	return loginServerFor(t, nil)
}

// loginServerFor is loginServer with setup run on the handler first.
func loginServerFor(t *testing.T, setup func(*Handler)) (http.Handler, *sql.DB, *db.Queries) {
	t.Helper()
	d := openTestDB(t)
	q := db.New(d)
	h := New(q, d, loadTestTemplates(t), false, time.UTC)
	m, err := mail.New(q, mail.Log{}, mail.Config{BaseURL: "https://game.example"})
	if err != nil {
		t.Fatal(err)
	}
	h.SetMailer(m)
	if setup != nil {
		setup(h)
	}
	r := chi.NewRouter()
	r.Get("/login", h.LoginPage)
	r.Post("/login", h.LoginSubmit)
	r.Get("/login/check", h.LoginCheck)
	r.Post("/login/code", h.LoginCode)
	r.Get("/login/verify", h.LoginVerifyPage)
	r.Post("/login/verify", h.LoginVerify)
	r.Get("/email/unsubscribe", h.UnsubscribePage)
	r.Post("/email/unsubscribe", h.Unsubscribe)
	r.With(func(next http.Handler) http.Handler { return auth.RequireAuth(q, next) }).
		Post("/welcome", h.WelcomeSubmit)
	return r, d, q
}

func post(srv http.Handler, path string, form url.Values, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, req)
	return w
}

func cookie(w *httptest.ResponseRecorder, name string) *http.Cookie {
	for _, c := range w.Result().Cookies() {
		if c.Name == name && c.MaxAge >= 0 {
			return c
		}
	}
	return nil
}

var (
	codeRE  = regexp.MustCompile(`enter this code on the sign-in page: (\d{6})`)
	tokenRE = regexp.MustCompile(`/login/verify\?t=([0-9a-f]{64})`)
)

// requestLogin submits the email form and returns the login_req cookie and
// the code and token from the email.
func requestLogin(t *testing.T, srv http.Handler, d *sql.DB, email string) (*http.Cookie, string, string) {
	t.Helper()
	w := post(srv, "/login", url.Values{"email": {email}})
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/login/check" {
		t.Fatalf("POST /login = %d to %q, want 303 to /login/check\n%s", w.Code, w.Header().Get("Location"), w.Body)
	}
	var body string
	if err := d.QueryRow("SELECT text_body FROM email_outbox ORDER BY id DESC LIMIT 1").Scan(&body); err != nil {
		t.Fatalf("no email queued: %v", err)
	}
	code, token := codeRE.FindStringSubmatch(body), tokenRE.FindStringSubmatch(body)
	if code == nil || token == nil {
		t.Fatalf("email has no code or link:\n%s", body)
	}
	return cookie(w, loginCookie), code[1], token[1]
}

func TestSignInWithCodeCreatesAccount(t *testing.T) {
	srv, d, q := loginServer(t)
	SeedAvatars(context.Background(), q)
	req, code, _ := requestLogin(t, srv, d, " New.Player@Example.com ")

	w := post(srv, "/login/code", url.Values{"code": {code[:3] + " " + code[3:]}}, req)
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/welcome" {
		t.Fatalf("POST /login/code = %d to %q, want 303 to /welcome", w.Code, w.Header().Get("Location"))
	}
	if cookie(w, "session") == nil {
		t.Fatal("no session cookie")
	}
	user, err := q.GetUserByEmail(context.Background(), "new.player@example.com")
	if err != nil {
		t.Fatalf("user not created: %v", err)
	}
	if user.Name != "new.player" || len(user.EmailToken) != 32 {
		t.Errorf("user = %q with token %q", user.Name, user.EmailToken)
	}
	var category string
	if err := d.QueryRow("SELECT a.category FROM users u JOIN avatars a ON a.id = u.avatar_id WHERE u.id = ?", user.ID).Scan(&category); err != nil || category != "free" {
		t.Errorf("new user's avatar: category %q, error %v; want a free avatar", category, err)
	}
	var welcome int
	d.QueryRow("SELECT COUNT(*) FROM email_outbox WHERE template = 'welcome'").Scan(&welcome)
	if welcome != 1 {
		t.Errorf("%d welcome emails queued, want 1", welcome)
	}

	// The code is used up.
	w = post(srv, "/login/code", url.Values{"code": {code}}, req)
	if w.Header().Get("Location") != "/login" || cookie(w, "session") != nil {
		t.Errorf("reusing the code: %d to %q", w.Code, w.Header().Get("Location"))
	}
}

func TestSignInWithLink(t *testing.T) {
	srv, d, q := loginServer(t)
	if _, err := q.CreateUser(context.Background(), db.CreateUserParams{Email: "rob@example.com", Name: "Rob", EmailToken: "t"}); err != nil {
		t.Fatal(err)
	}
	_, _, token := requestLogin(t, srv, d, "rob@example.com")

	// Opening the link (as a mail scanner would) doesn't use it up.
	for range 2 {
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, httptest.NewRequest("GET", "/login/verify?t="+token, nil))
		if !strings.Contains(w.Body.String(), "rob@example.com") || !strings.Contains(w.Body.String(), `value="`+token+`"`) {
			t.Fatalf("verify page doesn't offer to sign in:\n%s", w.Body)
		}
	}
	w := post(srv, "/login/verify", url.Values{"t": {token}})
	if w.Header().Get("Location") != "/dashboard" || cookie(w, "session") == nil {
		t.Fatalf("POST /login/verify = %d to %q, want a session and /dashboard", w.Code, w.Header().Get("Location"))
	}
	w = post(srv, "/login/verify", url.Values{"t": {token}})
	if w.Header().Get("Location") != "/login" || cookie(w, "session") != nil {
		t.Errorf("reusing the link: %d to %q", w.Code, w.Header().Get("Location"))
	}
}

func TestWrongCodesLockTheRequest(t *testing.T) {
	srv, d, _ := loginServer(t)
	req, code, _ := requestLogin(t, srv, d, "a@example.com")
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	for i := 1; i < maxCodeAttempts; i++ {
		w := post(srv, "/login/code", url.Values{"code": {wrong}}, req)
		if !strings.Contains(w.Body.String(), "That code isn") {
			t.Fatalf("wrong code %d: no error shown", i)
		}
	}
	w := post(srv, "/login/code", url.Values{"code": {wrong}}, req)
	if w.Header().Get("Location") != "/login" {
		t.Fatalf("after %d wrong codes: %d to %q, want /login", maxCodeAttempts, w.Code, w.Header().Get("Location"))
	}
	w = post(srv, "/login/code", url.Values{"code": {code}}, req)
	if cookie(w, "session") != nil {
		t.Error("the right code still worked after the request was locked")
	}
}

func TestLoginEmailsAreLimited(t *testing.T) {
	srv, _, _ := loginServer(t)
	for range maxLoginsPerHour {
		post(srv, "/login", url.Values{"email": {"a@example.com"}})
	}
	w := post(srv, "/login", url.Values{"email": {"a@example.com"}})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "several sign-in emails") {
		t.Errorf("sign-in email %d: %d, want the form again with an error", maxLoginsPerHour+1, w.Code)
	}
	w = post(srv, "/login", url.Values{"email": {"not an email"}})
	if !strings.Contains(w.Body.String(), "Enter a valid email address") {
		t.Error("an invalid address wasn't rejected")
	}
}

func TestOneClickUnsubscribe(t *testing.T) {
	srv, _, q := loginServer(t)
	ctx := context.Background()
	user, err := q.CreateUser(ctx, db.CreateUserParams{Email: "a@example.com", Name: "A", EmailToken: "tok"})
	if err != nil {
		t.Fatal(err)
	}
	// What Gmail sends for the List-Unsubscribe-Post header.
	w := post(srv, "/email/unsubscribe?t=tok&c=games", url.Values{"List-Unsubscribe": {"One-Click"}})
	if !strings.Contains(w.Body.String(), "unsubscribed") {
		t.Fatalf("one-click unsubscribe: %d\n%s", w.Code, w.Body)
	}
	prefs, _ := mail.Prefs(ctx, q, user.ID)
	if prefs[mail.Games] || !prefs[mail.Trades] {
		t.Errorf("prefs after unsubscribing from games = %v", prefs)
	}
	// Account email can't be unsubscribed from, and a bad token does nothing.
	for _, path := range []string{"/email/unsubscribe?t=tok&c=account", "/email/unsubscribe?t=nope&c=trades"} {
		w := post(srv, path, nil)
		if !strings.Contains(w.Body.String(), "This link doesn") {
			t.Errorf("POST %s didn't say the link is invalid", path)
		}
	}
}

// Every address that shows the sign-in page names /login as its canonical
// URL, so Google doesn't list each /login?next= as a duplicate.
func TestLoginCanonical(t *testing.T) {
	t.Setenv("BASE_URL", "https://investorproject.au")
	d := openTestDB(t)
	h := New(db.New(d), d, loadTestTemplates(t), false, time.UTC)
	want := `<link rel="canonical" href="https://investorproject.au/login">`
	for _, path := range []string{"/", "/login", "/login?next=%2Flearn%2Fv%2F268"} {
		w := httptest.NewRecorder()
		h.Home(w, httptest.NewRequest("GET", path, nil))
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("GET %s has no %s", path, want)
		}
	}
}

// The site root shows the sign-in page to a visitor, without a redirect, and
// sends a signed-in user to the dashboard.
func TestHome(t *testing.T) {
	d := openTestDB(t)
	h := New(db.New(d), d, loadTestTemplates(t), false, time.UTC)

	w := httptest.NewRecorder()
	h.Home(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `action="/login"`) {
		t.Errorf("signed out: GET / = %d, want 200 with the sign-in form", w.Code)
	}
	if !strings.Contains(w.Body.String(), `<source src="/static/video/the-investor-project-tour.mp4?v=`) {
		t.Error("sign-in page has no tour video")
	}
	// The home page's headline, tiles and points, from partials/_home.html.
	for _, want := range []string{"Build real skills.", `href="#sign-in"`, `href="/learn/questions"`, `href="/learn"`, "Be part of it"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("sign-in page has no %q", want)
		}
	}

	w = httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/", nil)
	h.Home(w, req.WithContext(auth.WithUser(req.Context(), &db.User{ID: 1})))
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/dashboard" {
		t.Errorf("signed in: GET / = %d to %q, want 303 to /dashboard", w.Code, w.Header().Get("Location"))
	}
}

func TestWelcomeNeedsAdult(t *testing.T) {
	srv, d, q := loginServer(t)
	req, code, _ := requestLogin(t, srv, d, "new@example.com")
	session := cookie(post(srv, "/login/code", url.Values{"code": {code}}, req), "session")
	if session == nil {
		t.Fatal("no session cookie")
	}

	w := post(srv, "/welcome", url.Values{"name": {"Newbie"}, "news": {"1"}}, session)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "You must be 18 or older") {
		t.Fatalf("welcome without adult = %d, want the form again with an error\n%s", w.Code, w.Body)
	}
	user, _ := q.GetUserByEmail(context.Background(), "new@example.com")
	if user.Name != "new" || user.AgeConfirmedAt.Valid {
		t.Errorf("refused welcome saved name %q, age confirmed %v", user.Name, user.AgeConfirmedAt.Valid)
	}

	w = post(srv, "/welcome", url.Values{"name": {"Newbie"}, "adult": {"1"}}, session)
	if w.Code != http.StatusSeeOther {
		t.Fatalf("welcome with adult = %d, want 303\n%s", w.Code, w.Body)
	}
	user, _ = q.GetUserByEmail(context.Background(), "new@example.com")
	if user.Name != "Newbie" || !user.AgeConfirmedAt.Valid {
		t.Errorf("welcome saved name %q, age confirmed %v", user.Name, user.AgeConfirmedAt.Valid)
	}
}

// wrongCode is a code that isn't code.
func wrongCode(code string) string {
	if code == "000000" {
		return "111111"
	}
	return "000000"
}

// Asking for a new code each time doesn't give unlimited guesses: after
// maxFailedCodes wrong codes in a day, an address's codes stop working, and
// only the emailed link signs in.
func TestWrongCodesLimitedPerAddress(t *testing.T) {
	srv, d, _ := loginServer(t)

	// A right code gives back its attempt, so signing in by code doesn't
	// count towards the limit.
	req, code, _ := requestLogin(t, srv, d, "a@example.com")
	if w := post(srv, "/login/code", url.Values{"code": {code}}, req); cookie(w, "session") == nil {
		t.Fatal("the right code didn't sign in")
	}
	var used int
	d.QueryRow("SELECT COALESCE(SUM(attempts), 0) FROM login_requests").Scan(&used)
	if used != 0 {
		t.Errorf("%d attempts counted after the right code, want 0", used)
	}

	for i := 0; i*maxCodeAttempts < maxFailedCodes; i++ {
		req, code, _ := requestLogin(t, srv, d, "a@example.com")
		for range maxCodeAttempts {
			post(srv, "/login/code", url.Values{"code": {wrongCode(code)}}, req)
		}
	}
	req, code, token := requestLogin(t, srv, d, "a@example.com")
	w := post(srv, "/login/code", url.Values{"code": {code}}, req)
	if cookie(w, "session") != nil {
		t.Fatalf("the right code signed in after %d wrong ones", maxFailedCodes)
	}
	if !strings.Contains(w.Body.String(), "Too many wrong codes for this address today") {
		t.Errorf("no explanation:\n%s", w.Body)
	}
	// The link in the same email still works.
	if w := post(srv, "/login/verify", url.Values{"t": {token}}); cookie(w, "session") == nil {
		t.Errorf("the link didn't sign in: %d to %q", w.Code, w.Header().Get("Location"))
	}
	// Another address isn't affected.
	req, code, _ = requestLogin(t, srv, d, "b@example.com")
	if w := post(srv, "/login/code", url.Values{"code": {code}}, req); cookie(w, "session") == nil {
		t.Error("another address's code was refused")
	}
}

// AddLoginAttempt takes an attempt only while both limits allow it, so
// guesses sent together can't get past them.
func TestAddLoginAttemptIsAtomic(t *testing.T) {
	d := openTestDB(t)
	q := db.New(d)
	ctx := context.Background()
	for _, id := range []string{"r1", "r2", "r3"} {
		if err := q.CreateLoginRequest(ctx, db.CreateLoginRequestParams{
			ID: id, Email: "a@example.com", TokenHash: "t" + id, CodeHash: "c",
			ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.DateTime),
		}); err != nil {
			t.Fatal(err)
		}
	}
	taken := func(id string, tries int) int {
		var mu sync.Mutex
		var wg sync.WaitGroup
		n := 0
		for range tries {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := q.AddLoginAttempt(ctx, db.AddLoginAttemptParams{
					ID: id, MaxAttempts: maxCodeAttempts, Email: "a@example.com", MaxFailed: maxFailedCodes,
				})
				if err == nil {
					mu.Lock()
					n++
					mu.Unlock()
				} else if !errors.Is(err, sql.ErrNoRows) {
					t.Error(err)
				}
			}()
		}
		wg.Wait()
		return n
	}
	if n := taken("r1", 20); n != maxCodeAttempts {
		t.Errorf("request 1: %d attempts taken, want %d", n, maxCodeAttempts)
	}
	if n := taken("r2", 20); n != maxFailedCodes-maxCodeAttempts {
		t.Errorf("request 2: %d attempts taken, want %d", n, maxFailedCodes-maxCodeAttempts)
	}
	if n := taken("r3", 20); n != 0 {
		t.Errorf("request 3: %d attempts taken once the address is out, want 0", n)
	}
}

// Display names show to other players and in invite emails to strangers,
// so they can't be web addresses.
func TestDisplayNameRefusesLinks(t *testing.T) {
	for _, name := range []string{"https://spam.example", "www.cheap-pills", "Visit bit.ly/abc", "best-stocks.com", "Free crypto.io", "SHOP.NET deals"} {
		if _, msg := cleanDisplayName(name); msg == "" {
			t.Errorf("%q accepted", name)
		}
	}
	for _, name := range []string{"Rob Goudie", "J.R. Smith", "Mr.Smith", "Anne-Marie O'Neil", "Dr. Who", "Zoë"} {
		if got, msg := cleanDisplayName(name); msg != "" || got != name {
			t.Errorf("%q refused: %q", name, msg)
		}
	}
}

func TestWelcomeRefusesLinkName(t *testing.T) {
	srv, d, q := loginServer(t)
	req, code, _ := requestLogin(t, srv, d, "new@example.com")
	session := cookie(post(srv, "/login/code", url.Values{"code": {code}}, req), "session")
	w := post(srv, "/welcome", url.Values{"name": {"cheap-shares.com"}, "adult": {"1"}}, session)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "can&#39;t contain web addresses") {
		t.Fatalf("welcome with a link for a name = %d\n%s", w.Code, w.Body)
	}
	if user, _ := q.GetUserByEmail(context.Background(), "new@example.com"); user.Name != "new" {
		t.Errorf("name saved as %q", user.Name)
	}
}
