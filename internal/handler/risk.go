package handler

import (
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/mail"
	"github.com/exploded/game/internal/stats"
)

// The Investment Risk Profile tool (/risk-profile), from Rob's brief of
// 14 December 2026. Ten plain-English questions, one at a time, after a
// general advice warning the player accepts (Rob, 15 December 2026). They
// teach as they go and end in one of Consortium's profiles, then what that mix has done
// in dollars, a comparison of every profile and a small calculator. It's
// public (Rob: no sign-up needed) and runs in the browser (static/js/risk.js);
// the answers aren't sent or stored, except when a member asks for the summary
// by email (RiskEmail). Only usage counts are kept.
//
// It replaces the scoring of Consortium's adviser questionnaire (v6.0,
// 24.07.2023), which added seven scores together: timeframe was one score among
// seven, so money needed within a year could come out Growth; experience was
// scored into the profile; contradictory answers were averaged away; and
// Defensive came out in only 23 of the 9,600 possible answer sets. Here:
//
//   - each answer is a level from 1 (Defensive) to 6 (Aggressive);
//   - comfort is 60% tolerance for falls (questions of Kind "tol") and 40%
//     goals ("goal"), turned into a level by cutting 1 to 6 into six equal
//     bands, a boundary going to the lower level (roundCautious in risk.js:
//     rounding to the nearest level left the end profiles half a band each,
//     v6.0's fault again);
//   - timeframe ("time") and what the player could afford to lose ("means")
//     are caps, not scores; the suggestion is the lowest of comfort and the
//     caps, and the page says which one set it;
//   - knowledge ("know") never moves the result;
//   - riskConflicts are explained, and the first of them (goals 2 or more
//     levels above tolerance) is a step of its own before any result.
//
// The questions, scoring and wording are for Consortium's compliance check
// before the public launch. The profile set itself (riskProfiles) is waiting
// on Rob: see its comment.

// riskVersion goes with an emailed summary. Change it whenever a question, an
// option or its level changes.
const riskVersion = "risk-v3"

// riskProfile is one of Consortium's investment profiles.
type riskProfile struct {
	Key      string     `json:"key"`
	Name     string     `json:"name"`
	Growth   int        `json:"growth"` // % in growth assets; the rest is defensive
	Mix      [6]float64 `json:"mix"`    // % in each of riskAssets, summing to 100
	MinYears int        `json:"minYears"`
	About    string     `json:"about"`
	Stats    riskStats  `json:"stats"`
}

// riskProfiles are the six in Rob's brief and the v6.0 questionnaire, with
// their growth/defensive splits. TO CONFIRM WITH ROB: Consortium's "Risk
// Profiles.pdf" (.local/calculators/risk-profile) has five different ones
// (Defensive 25%, Moderately Defensive 46%, Balanced 65%, Growth 83%, High
// Growth 100%), each split across the six asset classes, with minimum
// timeframes of 1, 2, 3, 5 and 7 years. Rob confirmed the six on 15 December
// 2026 but hasn't yet sent their splits or minimum timeframes, so each is
// split across the asset classes in the proportions of the PDF's nearest
// profile (rounded to 0.5%), and the minimum timeframes follow the PDF's,
// except Balanced's: Rob said money needed in 3 to 5 years should go no
// further than Moderate, so Balanced needs 5 years. Everything else reads
// this table, so swapping it is the whole change.
var riskProfiles = []riskProfile{
	{Key: "defensive", Name: "Defensive", Growth: 10, Mix: [6]float64{4.5, 3, 2.5, 51.5, 14, 24.5}, MinYears: 0,
		About: "A Defensive mix puts protecting what you have ahead of growth. It's mostly cash and fixed interest, with a little in shares and property. Its value usually moves only a little, but over long periods it grows slowly, and some years it may not keep up with rising prices."},
	{Key: "conservative", Name: "Conservative", Growth: 29, Mix: [6]float64{12, 9.5, 7.5, 40.5, 11, 19.5}, MinYears: 1,
		About: "A Conservative mix aims for some growth while keeping the ups and downs fairly small. Under a third is in shares and property; the rest is in fixed interest and cash. Expect the occasional losing year, usually a small one."},
	{Key: "moderate", Name: "Moderate", Growth: 40, Mix: [6]float64{18, 14, 8, 41, 8, 11}, MinYears: 2,
		About: "A Moderate mix leans towards stability but takes on some growth. Its value goes down in some years. Over longer periods it has grown faster than a Conservative mix, with bigger swings along the way."},
	{Key: "balanced", Name: "Balanced", Growth: 59, Mix: [6]float64{28, 22, 9, 30.5, 4.5, 6}, MinYears: 5,
		About: "A Balanced mix seeks a balance between growing your money over time and reducing the impact of market ups and downs. It generally combines shares, property, fixed interest and cash. Markets will move, including periods when it loses value. The important question is whether you're comfortable going through those while you work towards longer-term goals."},
	{Key: "growth", Name: "Growth", Growth: 75, Mix: [6]float64{38.5, 27.5, 9, 17.5, 2.5, 5}, MinYears: 5,
		About: "A Growth mix puts growing your money over the long term ahead of a smooth ride. Most of it is in shares and property. Losing years come more often than with the mixes above, and bad ones are deeper, so it's generally for money you won't need for some years."},
	{Key: "aggressive", Name: "Aggressive", Growth: 92, Mix: [6]float64{46, 37, 9, 5.5, 1, 1.5}, MinYears: 7,
		About: "An Aggressive mix is almost all shares and property, aiming for the most growth over the long term. Its value can fall sharply and take years to recover. It's generally for money you won't need for a long time, held by someone who can sit through large falls without selling."},
}

func init() {
	for i := range riskProfiles {
		riskProfiles[i].Stats = profileStats(riskHistory, riskProfiles[i].Mix)
	}
}

// riskArea is one of the five ideas Rob's brief wants the tool to teach, plus
// "means": being able to afford a loss, which the brief says to keep apart
// from feeling comfortable with one.
type riskArea struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

var riskAreas = []riskArea{
	{"time", "Your timeframe"},
	{"swings", "Ups and downs"},
	{"know", "What you know"},
	{"inflation", "Inflation"},
	{"reward", "Risk and reward"},
	{"means", "What you can afford"},
}

// riskOpt is one answer. V depends on the question's Kind: a level from 1
// (Defensive) to 6 (Aggressive) for "tol" and "goal", the most risky level the
// answer allows for "means", the years until the money is needed for "time",
// and 1 to 5 for "know".
type riskOpt struct {
	Text string  `json:"t"`
	V    float64 `json:"v"`
	Skip bool    `json:"skip,omitempty"` // counts for nothing ("I wasn't investing then")
	Show string  `json:"show,omitempty"` // the profile its picture shows
	When string  `json:"when,omitempty"` // the timeframe answer as a phrase, for "you may need the money ..."
}

// Each question has at most four answers, not counting "I'm still not sure"
// (Rob's advisers, 15 December 2026); TestRiskBank checks it.

// riskQuestion is one step. Unsure is V for "I'm still not sure" (always the
// cautious side), with UnsureNote saying so in the results; NoUnsure leaves
// that button out where the question is about the player's own past.
type riskQuestion struct {
	ID         string    `json:"id"`
	Area       string    `json:"area"`
	Kind       string    `json:"kind"`
	Q          string    `json:"q"`
	Why        string    `json:"why"`
	Explain    string    `json:"explain"`
	Pic        string    `json:"pic,omitempty"` // fall, inflation, approaches
	Opts       []riskOpt `json:"o"`
	Unsure     float64   `json:"unsure"`
	UnsureNote string    `json:"unsureNote,omitempty"`
	NoUnsure   bool      `json:"noUnsure,omitempty"`
}

var riskQuestions = []riskQuestion{
	{ID: "r01", Area: "time", Kind: "time",
		Q:       "Think of the money you've invested, or are thinking of investing. When do you think you might need to use it?",
		Why:     "Generally, the longer you can leave money invested, the more time it has to recover when markets fall. Recovery is never guaranteed.",
		Explain: "This is about when you'll want to spend the money: a house deposit, a car, or living costs in retirement, for example. If different parts of it are for different things, answer for the part you'll need soonest.",
		Opts: []riskOpt{
			{Text: "Within the next 12 months", V: 0, When: "within the next 12 months"},
			{Text: "In about 1 to 5 years", V: 1, When: "in about 1 to 5 years"},
			{Text: "In about 5 to 10 years", V: 5, When: "in about 5 to 10 years"},
			{Text: "Not for at least 10 years", V: 10, When: "in 10 years or more"},
		},
		Unsure: 1, UnsureNote: "You weren't sure when you'd need the money, so the tool assumed it could be within 5 years. Working that out is a good first step."},
	{ID: "r02", Area: "swings", Kind: "tol", Pic: "fall",
		Q:       "Imagine you invested $100,000 and, after a difficult year in the markets, it was worth $80,000. What would you most likely do?",
		Why:     "Falls like this happen to investments that hold shares. What matters is what you'd do next: selling after a fall turns a fall on paper into a real loss.",
		Explain: "Share markets have fallen by 20% or more within a year a number of times, for example in 2008 and early 2020. A fall like that is a fall in what your investments would sell for that day. You only lose the money for good if you sell. If you hold on, the value can come back, though that isn't guaranteed and can take years.",
		Opts: []riskOpt{
			{Text: "Sell everything to stop any more losses", V: 1},
			{Text: "Sell some, because I'd be uncomfortable", V: 2},
			{Text: "Feel worried, but probably leave my investments alone", V: 4},
			{Text: "Keep investing, because I know markets go up and down", V: 6},
		},
		Unsure: 3, UnsureNote: "You weren't sure what you'd do after a 20% fall. The share game is a free way to find out how you feel when prices move."},
	{ID: "r03", Area: "know", Kind: "know",
		Q:       "Which of these best describes your investing experience?",
		Why:     "This doesn't change your result. Knowing less about investing doesn't mean you should take less risk: it means it's worth learning how markets behave before you rely on them.",
		Explain: "Shares are part-ownership of companies, and their price moves every day. Managed funds and super funds put many people's money into a mix of investments. The main kinds of investment are shares, property, fixed interest (bonds) and cash.",
		Opts: []riskOpt{
			{Text: "I have very little experience with investing", V: 1},
			{Text: "I have some experience with super, managed funds or shares", V: 3},
			{Text: "I invest regularly and know that markets rise and fall", V: 4},
			{Text: "I have a lot of investing experience and understand the different kinds of investment", V: 5},
		},
		NoUnsure: true},
	{ID: "r04", Area: "inflation", Kind: "goal", Pic: "inflation",
		Q:       "Imagine you have $100,000 in a bank account, and over the next 10 years the cost of living rises a lot. Which is closest to what you think?",
		Why:     "Avoiding losses doesn't mean avoiding risk. Money that grows more slowly than prices buys less each year, even though the dollar amount never falls.",
		Explain: "Inflation is prices rising over time. With inflation of 3% a year, something that costs $100,000 today would cost about $134,400 in 10 years. Money earning less than that would buy less at the end than it did at the start.",
		Opts: []riskOpt{
			{Text: "Keeping the $100,000 safe matters most to me", V: 1},
			{Text: "I'd like some growth, but not big ups and downs", V: 3},
			{Text: "My money needs to grow to keep up with rising prices", V: 4.5},
			{Text: "I'll accept ups and downs to aim for more growth over time", V: 6},
		},
		Unsure: 3, UnsureNote: "You weren't sure how inflation affects savings. Our compound interest calculator shows how growth and rising prices add up over time."},
	{ID: "r05", Area: "reward", Kind: "goal", Pic: "approaches",
		Q:       "Which way of investing sounds most comfortable to you?",
		Why:     "More growth over the long term generally comes with bigger falls along the way. Neither end is better: it depends on what you need the money for and what you can live with.",
		Explain: "Each choice below shows what a mix like it has done in a typical year and in a bad year, from the history this tool uses. The ones with more growth have had both the better typical years and the worse bad ones.",
		Opts: []riskOpt{
			{Text: "Lower returns, with fairly small ups and downs", V: 1, Show: "defensive"},
			{Text: "A balance between growth and steadiness", V: 4, Show: "balanced"},
			{Text: "More growth, with bigger ups and downs", V: 5, Show: "growth"},
			{Text: "The most growth over time, accepting large falls", V: 6, Show: "aggressive"},
		},
		Unsure: 3},
	{ID: "r06", Area: "means", Kind: "means",
		Q:       "If your investments fell a lot in value, could you still pay your usual living costs?",
		Why:     "This is about whether you can afford a fall, not how you'd feel about one. If a fall meant selling to pay the bills, a fall that might have been temporary would become a real loss.",
		Explain: "Think about a time when your investments are worth much less than you paid, perhaps for a year or two. Could you keep paying the rent or mortgage, food and bills from your income or other savings, without selling these investments?",
		Opts: []riskOpt{
			{Text: "No, I'd probably need to sell investments", V: 3},
			{Text: "Only for a short time", V: 4},
			{Text: "Yes, I have some savings to fall back on", V: 5},
			{Text: "Yes, I have enough income or other savings", V: 6},
		},
		Unsure: 4, UnsureNote: "You weren't sure whether you could cover your living costs through a fall, so the tool took the cautious answer. The Budget Planner can help you work it out."},
	{ID: "r07", Area: "reward", Kind: "goal",
		Q:       "What matters most to you when you invest?",
		Why:     "Your goal shapes the mix, but it isn't the only thing. A goal of growth still has to fit when you need the money and how you'd handle a fall.",
		Explain: "Short-term falls are drops in value that may later come back. Long-term growth means the value rising over many years, with falls along the way.",
		Opts: []riskOpt{
			{Text: "Protecting my money from short-term falls", V: 1},
			{Text: "A balance between steadiness and growth", V: 4},
			{Text: "Growing my wealth over the longer term", V: 5},
			{Text: "The most long-term growth, even with large ups and downs", V: 6},
		},
		Unsure: 3},
	{ID: "r08", Area: "swings", Kind: "tol",
		Q:       "How would you feel if your investments were worth less than you put in for two years in a row?",
		Why:     "Markets don't always recover quickly. After some falls it has taken several years to get back to where things were.",
		Explain: "This is different from a sudden fall: it's a long stretch of seeing a number lower than what you put in, while you wait to see whether it comes back.",
		Opts: []riskOpt{
			{Text: "Very uncomfortable. I'd probably sell", V: 1},
			{Text: "Worried, and likely to rethink my investments", V: 2.5},
			{Text: "Disappointed, but prepared to wait", V: 4},
			{Text: "Fine staying invested, if my long-term plan still made sense", V: 5.5},
		},
		Unsure: 3},
	// r11 replaced r09 (how much of your savings this money is) at Rob's
	// request of 15 December 2026, after the wording of Vanguard's investor
	// style quiz, which he liked.
	{ID: "r11", Area: "reward", Kind: "tol",
		Q:       "How do you feel about taking risk with your investments?",
		Why:     "A mix only works if you can stick with it. How you feel about risk matters as much as what the numbers say.",
		Explain: "Risk here means the chance that your investments fall in value, at least for a while. Taking less risk usually means steadier but slower growth. Taking more means more growth on average, with bigger falls along the way.",
		Opts: []riskOpt{
			{Text: "Losing money worries me, so I'd rather take less risk, even if my money grows more slowly", V: 1},
			{Text: "I know that avoiding risk can mean missing out on growth", V: 3.5},
			{Text: "I accept that aiming for the most growth means some losses along the way", V: 6},
		},
		Unsure: 3},
	{ID: "r10", Area: "swings", Kind: "tol",
		Q:       "Have you had money invested when markets fell sharply, for example in 2008 or early 2020? What did you do?",
		Why:     "What people actually did in a real fall is often a better guide than what they think they'd do.",
		Explain: "This includes super, if you knew how it was invested and watched it fall.",
		Opts: []riskOpt{
			{Text: "I sold some or all of it", V: 1.5},
			{Text: "I held on, but it worried me", V: 4},
			{Text: "I held on without much worry, or invested more", V: 6},
			{Text: "I wasn't investing then, or didn't notice", Skip: true},
		},
		NoUnsure: true},
}

// riskConflict is a pair of answers that pull different ways, explained
// rather than averaged. risk.js adds the player's own figures to Text.
type riskConflict struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

var riskConflicts = []riskConflict{
	{"goals-falls", "Your goals and your comfort with falls pull different ways",
		"You're aiming for more growth than your answers about falls suggest you'd be comfortable with. More growth comes with bigger falls, and selling after a fall turns a fall on paper into a real loss. It's worth deciding which matters more to you before you invest."},
	{"time-cap", "Your timeframe limits the mix",
		"You're comfortable with more ups and downs than this mix has, but money you'll need soon has less time to recover from a fall. A mix with more growth assets could leave you selling at a low."},
	{"means-cap", "What you could afford to lose limits the mix",
		"You're comfortable with more ups and downs than this mix has, but if a fall meant selling investments to pay your living costs, a temporary fall would become a permanent loss."},
	{"fall-wait", "A quick fall and a long one feel different",
		"You'd sit tight through a 20% fall, but you'd think about selling if your investments stayed down for two years. Markets don't always recover quickly, so it's worth being ready for a long wait as well as a sharp fall."},
	{"protect-max", "Protecting the $100,000, and maximising growth",
		"You said protecting your original money is your main priority, and also that maximising growth matters most. Both can't come first: the mixes that have grown most are the ones that fell furthest along the way."},
}

// riskWarning is the general advice warning the player accepts before the
// first question. Rob (15 December 2026): a clear general advice disclaimer
// acknowledged before starting is what Consortium's compliance needs.
var riskWarning = []string{
	"This tool gives general information only. It is general in nature only and does not constitute personal financial advice: it doesn't take into account your objectives, financial situation or needs.",
	"Your result is an indicative risk profile, based only on your answers, to help you learn about investment risk. It isn't a recommendation to buy, sell or hold any investment.",
	"The figures show what mixes of investments did in the past. They aren't a forecast, and the future could be better or worse.",
	"Before making an investment decision, think about whether it's right for you, and consider getting advice from a licensed financial adviser.",
}

// riskRisks are the important risks every result lists (Rob's brief, part 11).
var riskRisks = []string{
	"This is an indicative risk profile based only on your answers. It isn't a complete assessment of your financial circumstances.",
	"The figures show what mixes like these did in the past. Past returns aren't a reliable guide to future returns, and the future may be better or worse than anything in this history.",
	"Every investment strategy involves risk, including Defensive ones: money that grows more slowly than prices loses buying power.",
	"Real portfolios have fees and taxes, and don't hold exactly these mixes, so their results differ.",
	"Consider professional financial advice before making significant investment decisions.",
}

// riskLinkKeys are the learnRefs keys the results link to: always, for a
// player who said they have little experience, and when goals and comfort
// pulled apart.
var riskLinkKeys = map[string][]string{
	"base":     {"longterm", "lastedT", "compoundT"},
	"know":     {"shares", "game", "ask"},
	"conflict": {"psych", "game"},
}

// riskSource names where the history comes from, for the page and the email.
func riskSource() string {
	return riskHistorySource
}

// RiskProfile is the Investment Risk Profile tool (GET /risk-profile).
func (h *Handler) RiskProfile(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	courses, gameURL := h.learnLinkData(r.Context(), user)
	links := map[string][]learnLink{}
	for k, keys := range riskLinkKeys {
		links[k] = resolveLinks(keys, courses, gameURL)
	}
	data := map[string]any{
		"version":    riskVersion,
		"member":     user != nil,
		"assets":     riskAssets,
		"profiles":   riskProfiles,
		"areas":      riskAreas,
		"questions":  riskQuestions,
		"conflicts":  riskConflicts,
		"risks":      riskRisks,
		"warning":    riskWarning,
		"links":      links,
		"source":     riskSource(),
		"disclaimer": learnDisclaimer(),
	}
	h.render(w, r, "risk/index", "", PageData{
		Title: "Investment Risk Profile",
		Extra: map[string]any{"Data": jsonForScript(data)},
	})
}

// riskEmail is the data of the risk_profile email.
type riskEmail struct {
	Profile    riskProfile
	Mix        []riskEmailLine // each asset class with a share of the mix
	Defensive  int
	Suggested  string // the suggested profile's name, if the player chose another
	Answers    []riskEmailLine
	Notes      []riskConflict
	Figures    []riskEmailLine
	Risks      []string
	Source     string
	Disclaimer string
}

// riskEmailLine is a label and its value.
type riskEmailLine struct{ Label, Value string }

// RiskEmail emails a member the summary of their result (POST
// /risk-profile/email). risk.js sends the answers (option indexes, -1 for
// "still not sure"), the suggested and chosen profiles and the conflicts it
// found. They're checked against the bank, written into the email and not
// kept anywhere else: the email goes only to the member's own address.
func (h *Handler) RiskEmail(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	bad := func(msg string) { http.Error(w, msg, http.StatusBadRequest) }
	if r.FormValue("version") != riskVersion {
		bad("The questions were updated while you had this page open, so this result can't be emailed. Print or save it as a PDF instead, or reload and answer again.")
		return
	}
	profile := func(key string) (riskProfile, bool) {
		i := slices.IndexFunc(riskProfiles, func(p riskProfile) bool { return p.Key == key })
		if i < 0 {
			return riskProfile{}, false
		}
		return riskProfiles[i], true
	}
	chosen, ok1 := profile(r.FormValue("chosen"))
	suggested, ok2 := profile(r.FormValue("suggested"))
	parts := strings.Split(r.FormValue("answers"), ",")
	if !ok1 || !ok2 || len(parts) != len(riskQuestions) {
		bad("Bad request")
		return
	}
	data := riskEmail{
		Profile: chosen, Defensive: 100 - chosen.Growth,
		Risks: riskRisks, Source: riskSource(), Disclaimer: learnDisclaimer(),
	}
	if suggested.Key != chosen.Key {
		data.Suggested = suggested.Name
	}
	for i, p := range parts {
		a, err := strconv.Atoi(p)
		q := riskQuestions[i]
		if err != nil || a < -1 || a >= len(q.Opts) || (a == -1 && q.NoUnsure) {
			bad("Bad request")
			return
		}
		answer := "I'm not sure"
		if a >= 0 {
			answer = q.Opts[a].Text
		}
		data.Answers = append(data.Answers, riskEmailLine{q.Q, answer})
	}
	if c := r.FormValue("conflicts"); c != "" {
		ids := strings.Split(c, ",")
		if len(ids) > len(riskConflicts) {
			bad("Bad request")
			return
		}
		seen := map[string]bool{}
		for _, id := range ids {
			i := slices.IndexFunc(riskConflicts, func(rc riskConflict) bool { return rc.ID == id })
			if i < 0 || seen[id] {
				bad("Bad request")
				return
			}
			seen[id] = true
			data.Notes = append(data.Notes, riskConflicts[i])
		}
	}
	for a, pct := range chosen.Mix {
		if pct > 0 {
			data.Mix = append(data.Mix, riskEmailLine{riskAssets[a].Name, strconv.FormatFloat(pct, 'f', -1, 64) + "%"})
		}
	}
	data.Figures = riskFigures(chosen.Stats)
	if _, err := h.mailer.ToUser(r.Context(), user.ID, mail.Account, "risk_profile", data); err != nil {
		slog.Error("risk profile email", "error", err)
		http.Error(w, "Couldn't send the email. Please try again.", http.StatusInternalServerError)
		return
	}
	stats.Add(stats.RiskEmail, "")
	w.WriteHeader(http.StatusNoContent)
}

// riskFigures are a profile's history in words and dollars on $100,000, for
// the email.
func riskFigures(st riskStats) []riskEmailLine {
	on := func(pct float64) string { return "$100,000 would have become " + riskDollars(100000*(1+pct/100)) }
	lines := []riskEmailLine{
		{"Average yearly growth", fmt.Sprintf("%.1f%% a year (%.1f%% after inflation)", st.CAGR, st.CAGRReal)},
	}
	if st.OneIn > 0 {
		lines = append(lines, riskEmailLine{"Losing years", fmt.Sprintf("About 1 year in %s (%d of %d years)", trimFloat(st.OneIn), st.Negative, st.Years)})
	} else {
		lines = append(lines, riskEmailLine{"Losing years", fmt.Sprintf("None in %d years", st.Years)})
	}
	lines = append(lines,
		riskEmailLine{"A weak year (about 1 in 6)", fmt.Sprintf("%+.1f%%: %s", st.Bad6, on(st.Bad6))},
		riskEmailLine{"A very bad year (about 1 in 20)", fmt.Sprintf("%+.1f%%: %s", st.Bad20, on(st.Bad20))},
		riskEmailLine{"The worst year (" + fyLabel(st.WorstFY) + ")", fmt.Sprintf("%+.1f%%: %s", st.Worst, on(st.Worst))},
	)
	if st.Drawdown < 0 {
		back := "it hadn't yet recovered by June " + strconv.Itoa(st.To)
		if st.RecoverFY > 0 {
			back = fmt.Sprintf("it was back above its high by June %d", st.RecoverFY)
		}
		lines = append(lines, riskEmailLine{"The deepest fall from a high", fmt.Sprintf("%.1f%%, to June %d; %s", st.Drawdown, st.TroughFY, back)})
	}
	return lines
}

// fyLabel names a financial year the Australian way: 2009 is "2008–09".
func fyLabel(fy int) string { return fmt.Sprintf("%d–%02d", fy-1, fy%100) }

// riskDollars formats whole dollars with commas: 80000 is "$80,000".
func riskDollars(v float64) string {
	n := int64(math.Round(v))
	neg := n < 0
	if neg {
		n = -n
	}
	s := strconv.FormatInt(n, 10)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	if neg {
		return "-$" + s
	}
	return "$" + s
}

// trimFloat drops a trailing ".0": 4.0 is "4", 3.5 is "3.5".
func trimFloat(x float64) string { return strconv.FormatFloat(x, 'f', -1, 64) }
