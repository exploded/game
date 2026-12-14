package handler

import (
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
)

// The Scam Awareness Centre's data hangs together: every key an answer, a
// result or a step names exists, the three results are there, and every
// scenario and quiz question has one right answer.
func TestScamBank(t *testing.T) {
	signs, strong := map[string]bool{}, 0
	for _, s := range scamSigns {
		if signs[s.Key] || s.Text == "" {
			t.Errorf("sign %q is repeated or has no text", s.Key)
		}
		signs[s.Key] = true
		if s.Strong {
			strong++
		}
	}
	if strong == 0 || !signs["coldmoney"] {
		t.Errorf("no strong signs, or no coldmoney sign (assess in scamcheck.js adds it)")
	}
	services := map[string]bool{}
	for _, s := range scamServices {
		if services[s.Key] || s.Name == "" || s.What == "" {
			t.Errorf("service %q is repeated or incomplete", s.Key)
		}
		services[s.Key] = true
		if s.URL != "" && !strings.HasPrefix(s.URL, "https://") {
			t.Errorf("service %q: %q isn't an https address", s.Key, s.URL)
		}
	}
	actions := map[string]bool{}
	for _, a := range scamActions {
		if actions[a.Key] || a.Text == "" {
			t.Errorf("action %q is repeated or has no text", a.Key)
		}
		actions[a.Key] = true
		if a.Service != "" && !services[a.Service] {
			t.Errorf("action %q names service %q, which doesn't exist", a.Key, a.Service)
		}
	}
	known := func(what string, keys []string) {
		if len(keys) == 0 {
			t.Errorf("%s has no steps", what)
		}
		for _, k := range keys {
			if !actions[k] {
				t.Errorf("%s names action %q, which doesn't exist", what, k)
			}
		}
	}

	ids, tags := map[string]bool{}, map[string]int{}
	for _, q := range scamQuestions {
		if ids[q.ID] || q.Q == "" || len(q.Opts) < 2 {
			t.Errorf("question %q is repeated or incomplete", q.ID)
		}
		ids[q.ID] = true
		for _, o := range q.Opts {
			if o.Sign != "" && !signs[o.Sign] {
				t.Errorf("%s: sign %q doesn't exist", q.ID, o.Sign)
			}
			if o.Tag != "" && !slices.Contains([]string{"cold", "money", "affected"}, o.Tag) {
				t.Errorf("%s: tag %q isn't one assess knows", q.ID, o.Tag)
			}
			tags[o.Tag]++
		}
	}
	if tags["cold"] == 0 || tags["money"] == 0 || tags["affected"] != 1 {
		t.Errorf("tags %v: want cold and money answers, and one affected answer", tags)
	}
	// scamcheck.js opens the "what did you share" step from the last question.
	if last := scamQuestions[len(scamQuestions)-1]; !slices.ContainsFunc(last.Opts, func(o scamOpt) bool { return o.Tag == "affected" }) {
		t.Errorf("the affected answer must be on the last question")
	}

	var levels []string
	for _, l := range scamLevels {
		levels = append(levels, l.Key)
		if l.Title == "" || l.Text == "" || l.Label == "" {
			t.Errorf("level %q is incomplete", l.Key)
		}
		known("level "+l.Key, l.Actions)
	}
	if !slices.Equal(levels, []string{"red", "amber", "green"}) {
		t.Errorf("levels %v", levels)
	}
	// Green must never read as safe (Rob's brief).
	if green := scamLevels[2].Text; !strings.Contains(green, "does not guarantee") {
		t.Errorf("the green result must say it's no guarantee: %q", green)
	}
	for _, s := range scamShared {
		known("shared "+s.Key, s.Actions)
	}
	known("sharedDefault", scamSharedDefault)

	for _, c := range scamScenarios {
		right := 0
		for _, o := range c.Opts {
			if o.Text == "" || o.Why == "" {
				t.Errorf("scenario %s has an answer with no text or no feedback", c.ID)
			}
			if o.Right {
				right++
			}
		}
		if right != 1 || ids[c.ID] || c.Story == "" || c.Ask == "" {
			t.Errorf("scenario %s: %d right answers, or repeated or incomplete", c.ID, right)
		}
		ids[c.ID] = true
	}
	if n := len(scamScenarios); n < 6 || n > 8 {
		t.Errorf("%d scenarios, want 6 to 8", n)
	}
	for _, q := range scamQuiz {
		if ids[q.ID] || q.Answer < 0 || q.Answer >= len(q.Opts) || q.Why == "" || len(q.Opts) < 2 {
			t.Errorf("quiz question %s is repeated or incomplete", q.ID)
		}
		ids[q.ID] = true
	}
	if n := len(scamQuiz); n < 8 || n > 10 {
		t.Errorf("%d quiz questions, want 8 to 10", n)
	}
	if len(scamHabits) != 5 || len(scamTactics) != 6 || len(scamTypes) != 8 {
		t.Errorf("%d habits, %d tactics, %d types; Rob's brief has 5, 6 and 8", len(scamHabits), len(scamTactics), len(scamTypes))
	}
}

// scamBankFile is the copy of the data that testdata/calculators/scam.test.mjs
// runs the rules on. TestScamBankFile keeps it up to date: run it with
// SCAM_BANK_UPDATE=1 after changing anything in scam.go.
const scamBankFile = "../../testdata/calculators/scam-bank.json"

func TestScamBankFile(t *testing.T) {
	want, err := json.MarshalIndent(map[string]any{"check": scamCheckData(), "training": scamTrainingData()}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("SCAM_BANK_UPDATE") == "1" {
		if err := os.WriteFile(scamBankFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(scamBankFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.ReplaceAll(string(got), "\r\n", "\n") != string(want) {
		t.Errorf("%s is out of date: run go test ./internal/handler -run TestScamBankFile with SCAM_BANK_UPDATE=1", scamBankFile)
	}
}

// All three pages are public, listed for search engines and carry their data;
// nothing on them is a form. Check yourself links the centre.
func TestScamPages(t *testing.T) {
	srv, _ := siteServer(t)
	for path, want := range map[string]string{
		"/scams":          `href="/scams/check"`,
		"/scams/check":    `id="scam-data"`,
		"/scams/training": `id="scam-data"`,
	} {
		if !slices.Contains(sitemapPages, path) {
			t.Errorf("%s isn't in the sitemap", path)
		}
		for _, user := range []int64{0, 2} {
			w := siteRequest(srv, user, "GET", path, nil, false)
			body := w.Body.String()
			if w.Code != http.StatusOK || !strings.Contains(body, want) {
				t.Errorf("GET %s as %d: %d, or without %s", path, user, w.Code, want)
			}
			// A member's page carries a CSRF token for the layout's own posts
			// (native.js re-sends the push token from any page in the apps).
			if user != 0 && strings.Contains(body, `name="csrf-token" content=""`) {
				t.Errorf("%s has no CSRF token for a member", path)
			}
			if w.Header().Get("X-Robots-Tag") != "" {
				t.Errorf("%s is noindex; it's meant to be found", path)
			}
			// Answers can't be posted: the pages have no form and no named input.
			main := body[strings.Index(body, "<main"):strings.Index(body, "</main>")]
			if strings.Contains(main, "<form") || strings.Contains(main, "<input") {
				t.Errorf("%s has a form or an input", path)
			}
		}
	}
	w := siteRequest(srv, 0, "GET", "/scams", nil, false)
	// The counts on the front page come from the data.
	for _, want := range []string{fmt.Sprintf("Answer %d short questions", len(scamQuestions)), fmt.Sprintf("in %d everyday situations", len(scamScenarios))} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("/scams doesn't say %q", want)
		}
	}
	for _, s := range scamServices {
		if !strings.Contains(w.Body.String(), template.HTMLEscapeString(s.Name)) {
			t.Errorf("/scams doesn't list %s", s.Name)
		}
	}
	if w := siteRequest(srv, 2, "GET", "/learn/check", nil, false); !strings.Contains(w.Body.String(), `href="/scams"`) {
		t.Errorf("/learn/check doesn't link the Scam Awareness Centre")
	}
}

// The centre's counts go through /stats/play with no id: starts and finishes
// only.
func TestScamStatsKinds(t *testing.T) {
	srv, _ := siteServer(t)
	for _, kind := range []string{"scam_check_start", "scam_check_finish", "scam_train_start", "scam_train_finish"} {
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
	for _, want := range []string{"Scam checks started", "Scam checks finished", "Scam Smart trainings started", "Scam Smart trainings finished"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("/admin/stats doesn't show %q", want)
		}
	}
}

// Every public page gives a signed-in member a CSRF token: in the phone apps,
// native.js re-sends the push token (POST /app/device) from whatever page
// opens, and an empty token was refused.
func TestPublicPagesGiveMembersACSRFToken(t *testing.T) {
	srv, _ := siteServer(t)
	for _, path := range []string{"/quiz", "/about", "/help", "/privacy", "/terms", "/risk-profile", "/scams"} {
		w := siteRequest(srv, 2, "GET", path, nil, false)
		if w.Code != http.StatusOK || strings.Contains(w.Body.String(), `name="csrf-token" content=""`) || !strings.Contains(w.Body.String(), `name="csrf-token" content="`) {
			t.Errorf("GET %s as a member: %d, or no CSRF token", path, w.Code)
		}
	}
	if w := siteRequest(srv, 2, "GET", "/", nil, false); w.Code >= 400 {
		t.Errorf("GET / as a member: %d", w.Code)
	}
}
