package handler

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/exploded/game"
)

// The risk profile's data holds together: six profiles whose mixes add up
// and match their growth share, rising minimum timeframes, questions with
// unique ids, known areas and kinds, at most four answers each (Rob's
// advisers), levels in range, links that exist and a general advice warning
// in the licensed-adviser wording.
func TestRiskBank(t *testing.T) {
	if len(riskProfiles) != 6 {
		t.Errorf("%d profiles, want 6", len(riskProfiles))
	}
	keys := map[string]bool{}
	for i, p := range riskProfiles {
		keys[p.Key] = true
		var sum, growth float64
		for a, pct := range p.Mix {
			sum += pct
			if riskAssets[a].Growth {
				growth += pct
			}
		}
		if math.Abs(sum-100) > 1e-9 || math.Abs(growth-float64(p.Growth)) > 1e-9 {
			t.Errorf("%s: mix sums to %v with %v%% growth, want 100 and %d", p.Key, sum, growth, p.Growth)
		}
		if i > 0 && (p.MinYears < riskProfiles[i-1].MinYears || p.Growth <= riskProfiles[i-1].Growth) {
			t.Errorf("%s: out of order", p.Key)
		}
		if p.About == "" || p.Stats.Years == 0 {
			t.Errorf("%s: no description or no history", p.Key)
		}
	}
	for _, o := range riskQuestions[0].Opts {
		if riskQuestions[0].Kind != "time" || o.When == "" {
			t.Errorf("r01 option %q has no When phrase", o.Text)
		}
	}
	// Money needed sooner than the first profile's minimum still has
	// somewhere to go: capForYears in risk.js starts at the first profile.
	if riskQuestions[0].Opts[0].V >= float64(riskProfiles[0].MinYears) && riskProfiles[0].MinYears != 0 {
		t.Errorf("r01's first answer (%v years) fits the first profile's minimum; the soonest answer should test the fallback", riskQuestions[0].Opts[0].V)
	}
	areas := map[string]bool{}
	for _, a := range riskAreas {
		areas[a.Key] = true
	}
	seen := map[string]bool{}
	for _, q := range riskQuestions {
		if seen[q.ID] {
			t.Errorf("question id %s twice", q.ID)
		}
		seen[q.ID] = true
		if !areas[q.Area] || q.Q == "" || q.Why == "" || q.Explain == "" || len(q.Opts) < 2 {
			t.Errorf("%s: area %q, or a missing question, why, explanation or options", q.ID, q.Area)
		}
		if len(q.Opts) > 4 {
			t.Errorf("%s: %d answers, want at most 4", q.ID, len(q.Opts))
		}
		lo, hi := 1.0, 6.0
		switch q.Kind {
		case "tol", "goal", "means":
		case "know":
			hi = 5
		case "time":
			lo, hi = 0, 50
		default:
			t.Errorf("%s: unknown kind %q", q.ID, q.Kind)
		}
		vals := []float64{}
		for _, o := range q.Opts {
			if o.Show != "" && !keys[o.Show] {
				t.Errorf("%s: option shows unknown profile %q", q.ID, o.Show)
			}
			if !o.Skip {
				vals = append(vals, o.V)
			}
		}
		if !q.NoUnsure {
			vals = append(vals, q.Unsure)
		}
		for _, v := range vals {
			if v < lo || v > hi {
				t.Errorf("%s: value %v outside %v to %v", q.ID, v, lo, hi)
			}
		}
	}
	for _, c := range riskConflicts {
		if c.ID == "" || c.Title == "" || c.Text == "" {
			t.Errorf("conflict %+v incomplete", c)
		}
	}
	for k, refs := range riskLinkKeys {
		for _, ref := range refs {
			if _, ok := learnRefs[ref]; !ok {
				t.Errorf("links %s: unknown %q", k, ref)
			}
		}
	}
	if len(riskWarning) == 0 || !strings.Contains(riskWarning[0], "general in nature only and does not constitute personal financial advice") {
		t.Errorf("the general advice warning is missing or doesn't use the licensed-adviser wording")
	}
	if riskHistorySource == "" || len(riskHistory) < 30 {
		t.Errorf("history: %d years, source %q", len(riskHistory), riskHistorySource)
	}
	for i, y := range riskHistory {
		if i > 0 && y.FY != riskHistory[i-1].FY+1 {
			t.Errorf("history skips from %d to %d", riskHistory[i-1].FY, y.FY)
		}
	}
}

// profileStats against figures worked out by hand from a five-year history:
// all in one asset, then half in each of two, rebalanced each year.
func TestProfileStats(t *testing.T) {
	hist := []riskYear{
		{2001, [6]float64{10, 0, 0, 0, 0, 2}, 2},
		{2002, [6]float64{-20, 0, 0, 0, 0, 2}, 2},
		{2003, [6]float64{30, 0, 0, 0, 0, 2}, 2},
		{2004, [6]float64{-10, 0, 0, 0, 0, 2}, 2},
		{2005, [6]float64{25, 0, 0, 0, 0, 2}, 2},
	}
	st := profileStats(hist, [6]float64{100, 0, 0, 0, 0, 0})
	// Growth: 1.1 × 0.8 × 1.3 × 0.9 × 1.25 = 1.287; 1.287^(1/5) - 1 = 5.17%.
	// Sorted years: -20, -10, 10, 25, 30. Median 10. The 5% point is
	// -20 + 0.2 × 10 = -18; the 1-in-6 point (position 4/6 = 0.667) is
	// -20 + 0.667 × 10 = -13.3.
	for _, c := range []struct {
		name      string
		got, want float64
	}{
		{"cagr", st.CAGR, 5.2},
		{"typical", st.Typical, 10},
		{"bad20", st.Bad20, -18},
		{"bad6", st.Bad6, -13.3},
		{"worst", st.Worst, -20},
		{"best", st.Best, 30},
		{"oneIn", st.OneIn, 3}, // 2 losing years in 5: 1 in 2.5, rounded
		// Wealth 1.1, 0.88, 1.144, 1.0296, 1.287: the deepest fall is 1.1
		// to 0.88, -20%, from 2001 to 2002, back above 1.1 in 2003.
		{"drawdown", st.Drawdown, -20},
	} {
		if math.Abs(c.got-c.want) > 1e-9 {
			t.Errorf("%s = %v, want %v", c.name, c.got, c.want)
		}
	}
	if st.Negative != 2 || st.WorstFY != 2002 || st.BestFY != 2003 || st.PeakFY != 2001 || st.TroughFY != 2002 || st.RecoverFY != 2003 {
		t.Errorf("negative %d, worst %d, best %d, peak %d, trough %d, recovered %d", st.Negative, st.WorstFY, st.BestFY, st.PeakFY, st.TroughFY, st.RecoverFY)
	}
	if st.From != 2001 || st.To != 2005 || st.Years != 5 {
		t.Errorf("from %d to %d, %d years", st.From, st.To, st.Years)
	}
	if st.Worst10From != 0 {
		t.Errorf("a 10-year result from 5 years of history")
	}
	// The 3-year periods: 2001-03 = 1.144, 2002-04 = 0.936, 2003-05 = 1.4625.
	for _, p := range st.Periods {
		if p.Years != 3 {
			continue
		}
		if p.N != 3 || p.Losing != 1 || p.Worst != 0.936 || p.Mid != 1.144 || p.Best != 1.4625 || p.WorstFrom != 2002 {
			t.Errorf("3-year periods: %+v", p)
		}
	}

	// Half in shares, half in cash (2% a year): each year is the average.
	half := profileStats(hist, [6]float64{50, 0, 0, 0, 0, 50})
	if half.Worst != -9 || half.Best != 16 || half.Typical != 6 {
		t.Errorf("half and half: worst %v, best %v, typical %v; want -9, 16, 6", half.Worst, half.Best, half.Typical)
	}
	// Cash at 2% with prices up 2% a year is no real growth.
	cash := profileStats(hist, [6]float64{0, 0, 0, 0, 0, 100})
	if cash.CAGR != 2 || cash.CAGRReal != 0 || cash.Negative != 0 || cash.OneIn != 0 || cash.Drawdown != 0 {
		t.Errorf("cash: %+v", cash)
	}
}

// The card on Learn's Check yourself tab says how many questions there are,
// so it has to change when riskQuestions does (Rob spotted "10" after three
// were removed).
func TestRiskCardCount(t *testing.T) {
	b, err := fs.ReadFile(game.Templates(), "partials/_tools.html")
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf(">%d everyday questions on what kind of investor", len(riskQuestions))
	if !strings.Contains(string(b), want) {
		t.Errorf("_tools.html's risk profile card doesn't say %q", want)
	}
}

// riskBankFile is the copy of the questions and profiles that
// testdata/calculators/risk.test.mjs scores, so the node tests use the real
// bank. TestRiskBankFile keeps it up to date: run it with RISK_BANK_UPDATE=1
// after changing riskQuestions or riskProfiles.
const riskBankFile = "../../testdata/calculators/risk-bank.json"

func TestRiskBankFile(t *testing.T) {
	type slimProfile struct {
		Key      string `json:"key"`
		Growth   int    `json:"growth"`
		MinYears int    `json:"minYears"`
	}
	bank := struct {
		Profiles  []slimProfile  `json:"profiles"`
		Questions []riskQuestion `json:"questions"`
	}{Questions: riskQuestions}
	for _, p := range riskProfiles {
		bank.Profiles = append(bank.Profiles, slimProfile{p.Key, p.Growth, p.MinYears})
	}
	want, err := json.MarshalIndent(bank, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("RISK_BANK_UPDATE") == "1" {
		if err := os.WriteFile(riskBankFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(riskBankFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.ReplaceAll(string(got), "\r\n", "\n") != string(want) {
		t.Errorf("%s is out of date: run go test ./internal/handler -run TestRiskBankFile with RISK_BANK_UPDATE=1", riskBankFile)
	}
}

var riskDataRE = regexp.MustCompile(`(?s)<script type="application/json" id="risk-data" nonce="[^"]*">(.*?)</script>`)

// The page is public and carries the whole bank; only a member's says the
// summary can be emailed. Check yourself and the front of Learn link it.
func TestRiskProfilePage(t *testing.T) {
	srv, _ := siteServer(t)
	for _, user := range []int64{0, 2} {
		w := siteRequest(srv, user, "GET", "/risk-profile", nil, false)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /risk-profile as %d: %d", user, w.Code)
		}
		m := riskDataRE.FindStringSubmatch(w.Body.String())
		if m == nil {
			t.Fatalf("no risk data on the page")
		}
		var data struct {
			Version   string           `json:"version"`
			Warning   []string         `json:"warning"`
			Member    bool             `json:"member"`
			Questions []map[string]any `json:"questions"`
			Profiles  []map[string]any `json:"profiles"`
			Source    string           `json:"source"`
		}
		if err := json.Unmarshal([]byte(m[1]), &data); err != nil {
			t.Fatalf("risk data: %v", err)
		}
		if data.Member != (user != 0) || data.Version != riskVersion || len(data.Questions) != len(riskQuestions) || len(data.Profiles) != 6 || data.Source == "" || len(data.Warning) == 0 {
			t.Errorf("as %d: member %v, version %q, %d questions, %d profiles", user, data.Member, data.Version, len(data.Questions), len(data.Profiles))
		}
		if strings.Contains(m[1], `"FY"`) || strings.Contains(m[1], `"ret"`) {
			t.Errorf("the page carries the yearly series; only statistics should go out")
		}
	}
	for _, path := range []string{"/learn/check", "/learn"} {
		if w := siteRequest(srv, 2, "GET", path, nil, false); !strings.Contains(w.Body.String(), `href="/risk-profile"`) {
			t.Errorf("%s doesn't link the risk profile", path)
		}
	}
}

// riskForm is a complete, valid summary request.
func riskForm() url.Values {
	answers := make([]string, len(riskQuestions))
	for i := range answers {
		answers[i] = "0"
	}
	answers[1] = "-1"
	return url.Values{
		"version":   {riskVersion},
		"suggested": {"balanced"},
		"chosen":    {"moderate"},
		"answers":   {strings.Join(answers, ",")},
		"conflicts": {"time-cap"},
	}
}

// A member's summary is queued as one Account email to their own address,
// naming both profiles; anything that doesn't fit the bank is refused, as
// are visitors and requests without a CSRF token.
func TestRiskEmail(t *testing.T) {
	srv, d := siteServer(t)
	from := func(i int) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("X-Forwarded-For", fmt.Sprintf("198.51.100.%d", i))
			srv.ServeHTTP(w, r)
		})
	}
	if w := siteRequest(from(1), 2, "POST", "/risk-profile/email", riskForm(), true); w.Code != http.StatusNoContent {
		t.Fatalf("email: %d, want 204\n%s", w.Code, w.Body)
	}
	var to, category, subject, text string
	if err := d.QueryRow("SELECT to_email, category, subject, text_body FROM email_outbox WHERE template = 'risk_profile'").Scan(&to, &category, &subject, &text); err != nil {
		t.Fatal(err)
	}
	if to != "alice@x.com" || category != "account" || !strings.Contains(subject, "Moderate") {
		t.Errorf("sent to %q as %q, subject %q", to, category, subject)
	}
	for _, want := range []string{"Moderate", "Balanced", riskQuestions[1].Q, "I'm not sure", "Your timeframe limits the mix", riskHistorySource} {
		if !strings.Contains(text, want) {
			t.Errorf("email doesn't mention %q", want)
		}
	}

	set := func(k, v string) url.Values { f := riskForm(); f.Set(k, v); return f }
	short := strings.Join(strings.Split(riskForm().Get("answers"), ",")[1:], ",")
	know := strings.Split(riskForm().Get("answers"), ",")
	know[2] = "-1" // r03 has no "not sure"
	for i, tt := range []struct {
		name      string
		user      int64
		form      url.Values
		withToken bool
		want      int
	}{
		{"visitor", 0, riskForm(), false, http.StatusTemporaryRedirect},
		{"no CSRF token", 2, riskForm(), false, http.StatusForbidden},
		{"old version", 2, set("version", "risk-v0"), true, http.StatusBadRequest},
		{"unknown profile", 2, set("chosen", "reckless"), true, http.StatusBadRequest},
		{"too few answers", 2, set("answers", short), true, http.StatusBadRequest},
		{"answer out of range", 2, set("answers", strings.Replace(riskForm().Get("answers"), "0", "9", 1)), true, http.StatusBadRequest},
		{"not sure where it isn't offered", 2, set("answers", strings.Join(know, ",")), true, http.StatusBadRequest},
		{"unknown conflict", 2, set("conflicts", "time-cap,nonsense"), true, http.StatusBadRequest},
		{"repeated conflict", 2, set("conflicts", "time-cap,time-cap"), true, http.StatusBadRequest},
		{"too many conflicts", 2, set("conflicts", strings.Repeat("goals-falls,", 200)+"time-cap"), true, http.StatusBadRequest},
	} {
		if w := siteRequest(from(10+i), tt.user, "POST", "/risk-profile/email", tt.form, tt.withToken); w.Code != tt.want {
			t.Errorf("%s: %d, want %d", tt.name, w.Code, tt.want)
		}
	}
	var n int
	if err := d.QueryRow("SELECT COUNT(*) FROM email_outbox WHERE template = 'risk_profile'").Scan(&n); err != nil || n != 1 {
		t.Errorf("%d emails queued (%v), want 1", n, err)
	}

	// Three an hour from one address.
	for i := 1; i <= 4; i++ {
		want := http.StatusNoContent
		if i == 4 {
			want = http.StatusTooManyRequests
		}
		if w := siteRequest(from(60), 3, "POST", "/risk-profile/email", riskForm(), true); w.Code != want {
			t.Errorf("email %d in an hour: %d, want %d", i, w.Code, want)
		}
	}
}
