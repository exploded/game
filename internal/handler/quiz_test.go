package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The question banks hold together: unique ids, answers and scores that fit
// their options, known areas, and links that point somewhere.
func TestQuizBanks(t *testing.T) {
	areas := map[string]bool{}
	for _, a := range quizAreas {
		areas[a.Key] = true
		for _, l := range a.Links {
			if _, ok := learnRefs[l]; !ok {
				t.Errorf("quiz area %s links to unknown %q", a.Key, l)
			}
		}
	}
	seen := map[string]bool{}
	for _, q := range quizQuestions {
		if seen[q.ID] {
			t.Errorf("question id %s twice", q.ID)
		}
		seen[q.ID] = true
		if !areas[q.Area] {
			t.Errorf("%s: unknown area %q", q.ID, q.Area)
		}
		if q.Answer < 0 || q.Answer >= len(q.Opts) || len(q.Opts) < 2 || q.Why == "" {
			t.Errorf("%s: answer %d of %d options, or no explanation", q.ID, q.Answer, len(q.Opts))
		}
	}
	if len(quizQuestions) <= quizTaster {
		t.Errorf("%d questions, taster %d", len(quizQuestions), quizTaster)
	}
	checks := map[string]bool{}
	for _, a := range checkAreas {
		checks[a.Key] = true
		for _, l := range a.Links {
			if _, ok := learnRefs[l]; !ok {
				t.Errorf("check-up area %s links to unknown %q", a.Key, l)
			}
		}
	}
	for _, q := range checkQuestions {
		if seen[q.ID] {
			t.Errorf("question id %s twice", q.ID)
		}
		seen[q.ID] = true
		if !checks[q.Area] || len(q.Scores) != len(q.Opts) {
			t.Errorf("%s: area %q, %d scores for %d options", q.ID, q.Area, len(q.Scores), len(q.Opts))
		}
		for _, s := range q.Scores {
			if s < 0 || s > 3 {
				t.Errorf("%s: score %d", q.ID, s)
			}
		}
	}
	for k, ref := range learnRefs {
		if ref.kind == "tool" && len(resolveLinks([]string{k}, nil, "/g")) != 1 {
			t.Errorf("link %s: no calculator %q", k, ref.ref)
		}
	}
}

var quizDataRE = regexp.MustCompile(`(?s)<script type="application/json" id="quiz-data" nonce="[^"]*">(.*?)</script>`)

// quizPage loads /quiz and returns the questions the page carries.
func quizPage(t *testing.T, srv http.Handler, user int64) []map[string]any {
	t.Helper()
	w := siteRequest(srv, user, "GET", "/quiz", nil, false)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /quiz as %d: %d", user, w.Code)
	}
	m := quizDataRE.FindStringSubmatch(w.Body.String())
	if m == nil {
		t.Fatalf("no quiz data on the page")
	}
	var data struct {
		Questions []map[string]any `json:"questions"`
		Member    bool             `json:"member"`
	}
	if err := json.Unmarshal([]byte(m[1]), &data); err != nil {
		t.Fatalf("quiz data: %v\n%s", err, m[1])
	}
	if data.Member != (user != 0) {
		t.Errorf("member = %v for user %d", data.Member, user)
	}
	return data.Questions
}

// A visitor's page carries only the free questions; a member's has them all.
// The check-up is for members only.
func TestQuizPages(t *testing.T) {
	srv, _ := siteServer(t)
	if got := len(quizPage(t, srv, 0)); got != quizTaster {
		t.Errorf("visitor gets %d questions, want %d", got, quizTaster)
	}
	if got := len(quizPage(t, srv, 2)); got != len(quizQuestions) {
		t.Errorf("member gets %d questions, want %d", got, len(quizQuestions))
	}
	if w := siteRequest(srv, 0, "GET", "/learn/checkup", nil, false); w.Code != http.StatusTemporaryRedirect {
		t.Errorf("visitor GET /learn/checkup: %d, want a redirect to sign in", w.Code)
	}
	w := siteRequest(srv, 2, "GET", "/learn/checkup", nil, false)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `id="checkup-data"`) {
		t.Errorf("member GET /learn/checkup: %d", w.Code)
	}
	if w := siteRequest(srv, 2, "GET", "/learn", nil, false); !strings.Contains(w.Body.String(), `href="/learn/checkup"`) {
		t.Errorf("the front of Learn doesn't link the check-up")
	}
	if w := siteRequest(srv, 0, "GET", "/login", nil, false); !strings.Contains(w.Body.String(), `href="/quiz"`) {
		t.Errorf("the sign-in page doesn't link the quiz")
	}
	// The check-up is the home page's fourth tile (Rob, 1 December 2026),
	// and the sign-in page's too.
	for _, tt := range []struct {
		user int64
		path string
	}{{2, "/dashboard"}, {0, "/login"}} {
		if w := siteRequest(srv, tt.user, "GET", tt.path, nil, false); !strings.Contains(w.Body.String(), `<a href="/learn/checkup" class="home-tile home-tile-health">`) {
			t.Errorf("%s has no Health Check-up tile", tt.path)
		}
	}
}

// quizForm is a full set of answers: the first rightAnswers right, the rest
// "not sure".
func quizForm(rightAnswers int) url.Values {
	parts := make([]string, len(quizQuestions))
	for i, q := range quizQuestions {
		if i < rightAnswers {
			parts[i] = strconv.Itoa(q.Answer)
		} else {
			parts[i] = "-1"
		}
	}
	return url.Values{"version": {quizVersion}, "confidence": {"3"}, "answers": {strings.Join(parts, ",")}}
}

// POST /quiz/result stores one anonymous row, scored on the server, and
// refuses anything that doesn't fit the questions.
func TestQuizResult(t *testing.T) {
	srv, d := siteServer(t)
	post := func(form url.Values, site string, cookie bool) int {
		req := httptest.NewRequest("POST", "/quiz/result", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Sec-Fetch-Site", site)
		if cookie {
			req.AddCookie(&http.Cookie{Name: "session", Value: session(2)})
		}
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, req)
		return w.Code
	}

	good := quizForm(7)
	good.Set("score", "20") // ignored: the server scores it
	good.Set("age", "35–44")
	good.Set("state", preferNotToSay)
	if got := post(good, "same-origin", true); got != http.StatusNoContent {
		t.Fatalf("good result: %d", got)
	}
	var score, conf int
	var answers, age, state, investing string
	if err := d.QueryRow(`SELECT score, confidence, answers, age, state, investing FROM quiz_responses`).
		Scan(&score, &conf, &answers, &age, &state, &investing); err != nil {
		t.Fatal(err)
	}
	if score != 7 || conf != 3 || age != "35–44" || state != preferNotToSay || investing != "" {
		t.Errorf("stored score %d conf %d age %q state %q investing %q", score, conf, age, state, investing)
	}
	if !strings.HasSuffix(answers, ",-1,-1") {
		t.Errorf("answers %q", answers)
	}

	bad := []struct {
		name string
		edit func(url.Values)
	}{
		{"old version", func(f url.Values) { f.Set("version", "quiz-v0") }},
		{"confidence 6", func(f url.Values) { f.Set("confidence", "6") }},
		{"too few answers", func(f url.Values) { f.Set("answers", "0,1,2") }},
		{"answer out of range", func(f url.Values) {
			f.Set("answers", strings.Replace(f.Get("answers"), "0", "9", 1))
		}},
		{"made-up research answer", func(f url.Values) { f.Set("age", "12") }},
	}
	for _, tt := range bad {
		f := quizForm(3)
		tt.edit(f)
		if got := post(f, "same-origin", false); got != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", tt.name, got)
		}
	}
	if got := post(quizForm(3), "cross-site", false); got != http.StatusForbidden {
		t.Errorf("from another site: %d, want 403", got)
	}

	var n int
	d.QueryRow(`SELECT COUNT(*) FROM quiz_responses`).Scan(&n)
	if n != 1 {
		t.Errorf("%d rows stored, want 1", n)
	}
	// Nothing about who: no column could hold a user, an IP or a time.
	rows, err := d.Query("SELECT name FROM pragma_table_info('quiz_responses')")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var col string
		rows.Scan(&col)
		for _, bad := range []string{"user", "ip", "created", "time", "email", "session"} {
			if strings.Contains(col, bad) {
				t.Errorf("quiz_responses has a column %q", col)
			}
		}
	}
}

// /admin/quiz shows totals, and hides averages for small groups.
func TestAdminQuiz(t *testing.T) {
	srv, d := siteServer(t)
	for i := 0; i < quizMinGroup; i++ {
		age := ""
		if i == 0 {
			age = "65 or older" // a group of one
		}
		if _, err := d.Exec(`INSERT INTO quiz_responses (version, month, confidence, score, answers, age) VALUES (?, '2026-12', 4, 10, ?, ?)`,
			quizVersion, quizForm(10).Get("answers"), age); err != nil {
			t.Fatal(err)
		}
	}
	w := siteRequest(srv, 1, "GET", "/admin/quiz", nil, false)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /admin/quiz: %d\n%s", w.Code, w.Body)
	}
	body := w.Body.String()
	for _, want := range []string{
		"20 finished.",
		"10.0 of 20 (50%)", // everyone, and the Good confidence group
		"fewer than 20",    // the one 65-or-older answer
		"Big Three",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("/admin/quiz doesn't show %q", want)
		}
	}
}
