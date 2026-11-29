package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestAppPlatform(t *testing.T) {
	for ua, want := range map[string]string{
		"Mozilla/5.0 (iPhone) AppleWebKit/605 Mobile/15E148 InvestorProjectApp/1.0 (ios)":    "ios",
		"Mozilla/5.0 (Linux; Android 15) Chrome/131 Mobile InvestorProjectApp/1.2 (android)": "android",
		"Mozilla/5.0 (iPhone) AppleWebKit/605 Version/18 Mobile Safari/604.1":                "",
		"InvestorProjectApp/1.0 (windows)":                                                   "",
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("User-Agent", ua)
		if got := appPlatform(r); got != want {
			t.Errorf("appPlatform(%q) = %q, want %q", ua, got, want)
		}
	}
}

// The association files are public JSON, and missing until the app's IDs
// are set.
func TestAppAssociationFiles(t *testing.T) {
	srv, _ := siteServer(t)
	for _, path := range []string{"/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"} {
		if w := siteRequest(srv, 0, "GET", path, nil, false); w.Code != http.StatusNotFound {
			t.Errorf("GET %s with no app IDs = %d, want 404", path, w.Code)
		}
	}

	h := &Handler{}
	h.SetApp(AppConfig{AppleTeamID: "TEAM123", BundleID: "au.investorproject.app",
		AndroidPackage: "au.investorproject.app", AndroidCertSHA: []string{"AA:BB"}})

	w := httptest.NewRecorder()
	h.AppleAppSiteAssociation(w, httptest.NewRequest("GET", "/.well-known/apple-app-site-association", nil))
	if ct := w.Header().Get("Content-Type"); w.Code != http.StatusOK || ct != "application/json" {
		t.Fatalf("AASA = %d %q", w.Code, ct)
	}
	var aasa struct {
		Applinks struct {
			Details []struct {
				AppIDs     []string `json:"appIDs"`
				Components []struct {
					Path    string `json:"/"`
					Exclude bool   `json:"exclude"`
				} `json:"components"`
			} `json:"details"`
		} `json:"applinks"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &aasa); err != nil {
		t.Fatal(err)
	}
	d := aasa.Applinks.Details
	if len(d) != 1 || len(d[0].AppIDs) != 1 || d[0].AppIDs[0] != "TEAM123.au.investorproject.app" {
		t.Fatalf("AASA details = %+v", d)
	}
	// iOS takes the first component that matches, so the exclusions come
	// first: the invite's stop link must stay in the browser.
	if c := d[0].Components[0]; c.Path != "/invite/*/stop" || !c.Exclude {
		t.Errorf("first component = %+v, want the invite stop link excluded", c)
	}
	var paths []string
	for _, c := range d[0].Components {
		if !c.Exclude {
			paths = append(paths, c.Path)
		}
	}
	if got := strings.Join(paths, " "); !strings.Contains(got, "/login/verify") || !strings.Contains(got, "/invite/*") {
		t.Errorf("app paths = %s", got)
	}

	w = httptest.NewRecorder()
	h.AssetLinks(w, httptest.NewRequest("GET", "/.well-known/assetlinks.json", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"sha256_cert_fingerprints":["AA:BB"]`) ||
		!strings.Contains(w.Body.String(), `"package_name":"au.investorproject.app"`) {
		t.Errorf("assetlinks = %d %s", w.Code, w.Body)
	}
}

// The App Store reviewer's fixed code signs in only their address, only
// when it's configured, and never an admin.
func TestAppReviewCode(t *testing.T) {
	const review = "reviewer@example.com"
	srv, d, q := loginServerFor(t, func(h *Handler) {
		if !h.SetApp(AppConfig{ReviewEmail: " Reviewer@Example.com", ReviewCode: "246810"}) {
			t.Fatal("SetApp refused a 6-digit code")
		}
	})
	SeedAvatars(context.Background(), q)

	req, code, _ := requestLogin(t, srv, d, review)
	if code == "246810" {
		t.Skip("the emailed code happened to be the review code")
	}
	if w := post(srv, "/login/code", url.Values{"code": {"246810"}}, req); cookie(w, "session") == nil {
		t.Fatalf("review code refused: %d\n%s", w.Code, w.Body)
	}

	// Another address can't use it.
	req, code, _ = requestLogin(t, srv, d, "someone@example.com")
	if code != "246810" {
		if w := post(srv, "/login/code", url.Values{"code": {"246810"}}, req); cookie(w, "session") != nil {
			t.Error("review code signed in another address")
		}
	}

	// Nor the review address once it's an admin.
	if _, err := d.Exec("UPDATE users SET is_admin = 1 WHERE email = ?", review); err != nil {
		t.Fatal(err)
	}
	req, code, _ = requestLogin(t, srv, d, review)
	if code != "246810" {
		if w := post(srv, "/login/code", url.Values{"code": {"246810"}}, req); cookie(w, "session") != nil {
			t.Error("review code signed in an admin")
		}
	}
}

func TestAppReviewCodeNeedsSixDigits(t *testing.T) {
	h := &Handler{}
	for _, code := range []string{"", "12345", "1234567", "abcdef"} {
		if h.SetApp(AppConfig{ReviewEmail: "r@example.com", ReviewCode: code}) {
			t.Errorf("SetApp accepted review code %q", code)
		}
		if h.isReviewCode("r@example.com", code, false) {
			t.Errorf("review code %q works", code)
		}
	}
	// Off with no review email, even with a code.
	if !h.SetApp(AppConfig{ReviewCode: "123456"}) || h.isReviewCode("", "123456", false) {
		t.Error("review code works with no review email")
	}
}

// Pages from the app say so, for the native bridge and the app's styles.
func TestAppBodyClass(t *testing.T) {
	srv, _ := siteServer(t)
	r := httptest.NewRequest("GET", "/login", nil)
	r.Header.Set("User-Agent", "Mozilla/5.0 (iPhone) InvestorProjectApp/1.0 (ios)")
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, r)
	body := w.Body.String()
	if !strings.Contains(body, `<body class="in-app" data-app="ios"`) {
		t.Error("app page has no in-app body class")
	}
	if !strings.Contains(body, "/static/js/native.") || !strings.Contains(body, "app-locked") {
		t.Error("app page doesn't load native.js and the lock's early check")
	}
	w = siteRequest(srv, 0, "GET", "/login", nil, false)
	if body := w.Body.String(); strings.Contains(body, "in-app") || strings.Contains(body, "native.") || strings.Contains(body, "app-locked") {
		t.Error("browser page has the app's class or scripts")
	}
}
