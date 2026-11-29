package handler

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"

	"github.com/exploded/game/internal/mail"
)

// The phone apps (app/, a Capacitor shell) load the live site in a WebView
// and add this to its user agent: "InvestorProjectApp/1.0 (ios)".
const appUAToken = "InvestorProjectApp/"

// appPlatform is "ios" or "android" when the request comes from one of the
// phone apps, else "". It only changes how pages look and which native
// extras they offer, never what a player may do: anyone can send the token.
func appPlatform(r *http.Request) string {
	ua := r.UserAgent()
	i := strings.Index(ua, appUAToken)
	if i < 0 {
		return ""
	}
	rest := ua[i+len(appUAToken):]
	switch {
	case strings.Contains(rest, "(ios)"):
		return "ios"
	case strings.Contains(rest, "(android)"):
		return "android"
	}
	return ""
}

// AppConfig is what the apps need from the server: the app IDs for the
// association files that let sign-in and invite links open the app, and the
// App Store reviewer's sign-in.
type AppConfig struct {
	AppleTeamID     string   // APPLE_TEAM_ID; no apple-app-site-association without it
	BundleID        string   // APP_BUNDLE_ID
	AndroidPackage  string   // ANDROID_PACKAGE
	AndroidCertSHA  []string // ANDROID_CERT_SHA256, comma-separated; no assetlinks.json without it
	ReviewEmail     string   // APP_REVIEW_EMAIL
	ReviewCode      string   // APP_REVIEW_CODE, 6 digits
	reviewCodeValid bool
}

var sixDigits = regexp.MustCompile(`^[0-9]{6}$`)

// SetApp configures the apps' association files and the reviewer's sign-in.
// It reports false when a review email is set with a code that isn't 6
// digits, in which case the reviewer's sign-in stays off.
func (h *Handler) SetApp(c AppConfig) bool {
	if c.ReviewEmail != "" {
		c.ReviewEmail, _ = mail.NormalizeAddress(c.ReviewEmail)
	}
	c.reviewCodeValid = c.ReviewEmail != "" && sixDigits.MatchString(c.ReviewCode)
	h.app = c
	return c.ReviewEmail == "" || c.reviewCodeValid
}

// isReviewCode says whether code is the App Store reviewer's fixed code for
// this address. Apple's reviewer can't read the sign-in email, so one
// non-admin account gets a code that doesn't change. The usual attempt
// limits still apply, since LoginCode takes the attempt first.
func (h *Handler) isReviewCode(email, code string, admin bool) bool {
	if !h.app.reviewCodeValid || admin || email != h.app.ReviewEmail {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(code), []byte(h.app.ReviewCode)) == 1
}

// reviewCode is isReviewCode for a sign-in request's address, looking up
// whether it belongs to an admin.
func (h *Handler) reviewCode(r *http.Request, email, code string) bool {
	if !h.app.reviewCodeValid || email != h.app.ReviewEmail {
		return false
	}
	u, err := h.q.GetUserByEmail(r.Context(), email)
	admin := err == nil && u.IsAdmin == 1
	return h.isReviewCode(email, code, admin)
}

// appLinkPaths are the addresses that open the app when it's installed:
// sign-in links, invites and the pages emails link to. The invite's "stop"
// link, unsubscribing and admin stay in the browser.
var (
	appLinkExclude = []string{"/invite/*/stop", "/email/*", "/admin/*"}
	appLinkPaths   = []string{"/login/verify", "/invite/*", "/dashboard", "/games/*", "/learn", "/learn/*"}
)

// AppleAppSiteAssociation is /.well-known/apple-app-site-association, which
// iOS fetches (through Apple's CDN) to let the app open our links.
func (h *Handler) AppleAppSiteAssociation(w http.ResponseWriter, r *http.Request) {
	if h.app.AppleTeamID == "" || h.app.BundleID == "" {
		http.NotFound(w, r)
		return
	}
	type component struct {
		Path    string `json:"/"`
		Exclude bool   `json:"exclude,omitempty"`
	}
	var comps []component
	for _, p := range appLinkExclude {
		comps = append(comps, component{Path: p, Exclude: true})
	}
	for _, p := range appLinkPaths {
		comps = append(comps, component{Path: p})
	}
	writeAppJSON(w, map[string]any{
		"applinks": map[string]any{
			"details": []map[string]any{{
				"appIDs":     []string{h.app.AppleTeamID + "." + h.app.BundleID},
				"components": comps,
			}},
		},
	})
}

// AssetLinks is /.well-known/assetlinks.json, which Android checks before
// letting the app open our links (the paths are in the app's manifest).
func (h *Handler) AssetLinks(w http.ResponseWriter, r *http.Request) {
	if h.app.AndroidPackage == "" || len(h.app.AndroidCertSHA) == 0 {
		http.NotFound(w, r)
		return
	}
	writeAppJSON(w, []map[string]any{{
		"relation": []string{"delegate_permission/common.handle_all_urls"},
		"target": map[string]any{
			"namespace":                "android_app",
			"package_name":             h.app.AndroidPackage,
			"sha256_cert_fingerprints": h.app.AndroidCertSHA,
		},
	}})
}

func writeAppJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_ = json.NewEncoder(w).Encode(v)
}
