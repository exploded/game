package handler

import (
	"context"
	"encoding/json"
	"html/template"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/stats"
)

// The money quiz ("How Money Smart Are You?", /quiz) and the Health
// Check-up (/learn/checkup), from Rob's concept document (November 2026),
// reworked and approved by Rob on 1 December 2026. The questions live here,
// so the pages and /admin/quiz read the same bank. Both run in the browser
// (static/js/quiz.js, checkup.js).
//
// The quiz is public: a visitor gets the first quizTaster questions, and
// signing up unlocks the rest, the area scores and the learning path. Each
// finished quiz is stored once in quiz_responses, anonymously (QuizResult).
// The check-up is for members and sends nothing: answers stay on the device.

// quizVersion is stored with every response. Change it whenever a question,
// its options or its answer changes, so /admin/quiz never mixes answers to
// different questions.
const quizVersion = "quiz-v1"

// quizTaster is how many questions a visitor gets before signing up.
const quizTaster = 10

// quizMinGroup is the smallest group /admin/quiz shows an average for, so a
// handful of answers can't be traced back to someone.
const quizMinGroup = 20

// learnLink is one place in Learn a quiz or check-up area points to. The
// pages get them resolved: a course that isn't published is left out.
type learnLink struct {
	Kind  string `json:"kind"`  // "Course", "Calculator", ...
	Title string `json:"title"` // what the chip says
	URL   string `json:"url"`
}

// learnRef names a learnLink before it's resolved: a course by slug, a
// calculator by slug, or one of the fixed places.
type learnRef struct{ kind, ref string }

var learnRefs = map[string]learnRef{
	"mistakes":      {"course", "the-biggest-financial-mistakes-australians-make-and-how-to"},
	"homeloan":      {"course", "take-control-how-to-pay-off-your-home-loan-faster"},
	"superC":        {"course", "the-key-things-you-need-to-know-about-superannuation"},
	"shares":        {"course", "understanding-share-market-basics"},
	"compounding":   {"course", "the-power-of-understanding-compounding-returns"},
	"longterm":      {"course", "how-to-invest-for-the-long-term"},
	"psych":         {"course", "investor-psychology-how-behaviour-shapes-investment-outcomes"},
	"estate":        {"course", "estate-planning-protecting-your-family-and-your-legacy"},
	"deposit":       {"course", "building-your-first-home-deposit"},
	"sharesprop":    {"course", "shares-vs-property-which-is-the-better-investment-for-the"},
	"budgetT":       {"tool", "budget"},
	"mortgageT":     {"tool", "mortgage"},
	"compoundT":     {"tool", "compound"},
	"feesT":         {"tool", "fees"},
	"extraSuperT":   {"tool", "super"},
	"superCompareT": {"tool", "super-compare"},
	"fhssT":         {"tool", "fhss"},
	"stopT":         {"tool", "stop-working"},
	"lastedT":       {"tool", "money-lasted"},
	"game":          {"game", ""},
	"ask":           {"ask", ""},
	"taxVid":        {"videos", "tax"},
}

// quizArea is one of the quiz's five areas, with its learning path.
type quizArea struct {
	Key   string
	Name  string
	Focus string
	Links []string // keys into learnRefs
}

var quizAreas = []quizArea{
	{"money", "Money and debt", "Saving rates, how card interest compounds, offset accounts and which debt to pay first.", []string{"budgetT", "homeloan", "mistakes", "mortgageT"}},
	{"tax", "Tax", "Marginal tax rates, the capital gains discount and franking credits.", []string{"taxVid", "sharesprop", "ask"}},
	{"super", "Super", "How contributions are taxed, the caps, when you can get at it, and what fees cost over a working life.", []string{"superC", "extraSuperT", "superCompareT"}},
	{"invest", "Investing", "Compounding, inflation, diversification, index funds, P/E and why the price you pay matters.", []string{"shares", "compounding", "feesT", "game"}},
	{"mind", "Mindset and scams", "Common investor biases, thinking forward after a fall, and checking who you're dealing with.", []string{"psych", "lastedT", "game"}},
}

// quizQuestion is one question with a right answer. Opts are as written;
// the page shuffles them unless Fixed (the Big Three keep the order national
// surveys use). Answers are stored as indexes into Opts as written.
type quizQuestion struct {
	ID     string
	Area   string
	Q      string
	Opts   []string
	Answer int
	Why    string
	Fixed  bool
	Big3   bool
}

var quizQuestions = []quizQuestion{
	{ID: "q01", Area: "invest", Fixed: true, Big3: true,
		Q:      "Suppose you had $100 in a savings account and the interest rate was 2% a year. After 5 years, how much would be in the account if you left the money to grow?",
		Opts:   []string{"More than $102", "Exactly $102", "Less than $102"},
		Answer: 0,
		Why:    "Interest is paid on the interest already earned, so after 5 years there'd be about $110.41. Even $2 a year without compounding gives $110."},
	{ID: "q02", Area: "invest", Fixed: true, Big3: true,
		Q:      "Imagine the interest rate on your savings account was 1% a year and inflation was 2% a year. After 1 year, how much would you be able to buy with the money in the account?",
		Opts:   []string{"More than today", "Exactly the same", "Less than today"},
		Answer: 2,
		Why:    "Prices rose 2% but your money grew only 1%, so it buys about 1% less. Money earning less than inflation loses buying power."},
	{ID: "q03", Area: "invest", Fixed: true, Big3: true,
		Q:      "True or false: buying shares in a single company usually gives a safer return than a managed fund that holds many companies.",
		Opts:   []string{"True", "False"},
		Answer: 1,
		Why:    "One company can fall sharply or fail. A fund spreads your money across many companies, so one bad result does less damage. That's diversification."},
	{ID: "q04", Area: "money",
		Q:      "A household earns $8,000 a month after tax and spends $7,200. What percentage of its income is it saving?",
		Opts:   []string{"10%", "11.1%", "9%", "12.5%"},
		Answer: 0,
		Why:    "It saves $800, and $800 ÷ $8,000 = 10%. The 11.1% answer divides by spending instead of income."},
	{ID: "q05", Area: "money",
		Q:      "You owe $5,000 on a credit card charging 20% a year. You stop using the card and pay $100 a month. Roughly how long until it's paid off?",
		Opts:   []string{"About 4 years", "About 6 years", "About 9 years", "Never: the interest is too high"},
		Answer: 2,
		Why:    "Interest starts at about $83 a month, so only about $17 of the first $100 reduces the debt. It takes about 9 years and about $10,840 in payments. $5,000 ÷ $100 = 50 months ignores the interest."},
	{ID: "q06", Area: "tax",
		Q:      "A pay rise takes Sam's income over a tax bracket threshold. What happens to Sam's tax?",
		Opts:   []string{"Only the income above the threshold is taxed at the higher rate", "All of Sam's income is now taxed at the higher rate", "Sam could take home less pay than before the rise", "The higher rate starts from the next financial year"},
		Answer: 0,
		Why:    "Australia's tax rates are marginal: each rate applies only to the slice of income inside its bracket. Income tax alone can't leave you worse off after a rise, though losing a government payment or concession sometimes can."},
	{ID: "q07", Area: "super",
		Q:      "For most people, at what rate is tax taken from employer contributions when they're paid into their super fund?",
		Opts:   []string{"0%: contributions aren't taxed", "15%", "30%", "Their own marginal tax rate"},
		Answer: 1,
		Why:    "Employer and other before-tax contributions are taxed at 15% in the fund. People earning over $250,000 pay a further 15% (Division 293). For most people 15% is below their marginal rate, which is why super saves tax."},
	{ID: "q08", Area: "invest",
		Q:      "A company's share price has doubled in a year, but its profits haven't changed. Which is most accurate?",
		Opts:   []string{"The shares are safer now that the market rates the company", "Each dollar of the company's profit now costs twice as much to buy", "The price should keep rising while the company keeps doing well", "Profits must be about to rise, or the price wouldn't have"},
		Answer: 1,
		Why:    "The price you pay sets your future return. Paying twice as much for the same profit means a lower return unless profits grow to catch up. A great company can still be an expensive share."},
	{ID: "q09", Area: "mind",
		Q:      "You own shares in a company. Which habit is an example of confirmation bias?",
		Opts:   []string{"Reading mostly articles that agree you made a good choice", "Holding a fallen share until it's back to what you paid", "Buying a share because everyone seems to be talking about it", "Selling everything after a few bad days in the market"},
		Answer: 0,
		Why:    "Confirmation bias is seeking out what agrees with you. The others are biases too: waiting to get back to even is anchoring and loss aversion, buying what everyone talks about is herding (FOMO), and selling after a bad patch is recency bias."},
	{ID: "q10", Area: "mind",
		Q:      "How can you check that a business is allowed to give financial advice or sell investments in Australia?",
		Opts:   []string{"Search for it on ASIC's professional registers", "Check that it has an ABN", "Check its Google reviews and star rating", "Check that its website shows a padlock"},
		Answer: 0,
		Why:    "Businesses giving financial advice or dealing in investments need an Australian financial services (AFS) licence, or must be authorised by a licensee. ASIC's registers, also searchable through Moneysmart, show who is licensed. An ABN, good reviews and a padlock are easy for a scammer to get."},
	{ID: "q11", Area: "money",
		Q:      "You have a $400,000 home loan at 6% and $20,000 in a 100% offset account. What does the offset account do?",
		Opts:   []string{"You're charged interest on $380,000 instead of $400,000", "It earns 6% interest, which you then pay tax on", "It lowers your repayments to those of a $380,000 loan", "It takes $20,000 off the loan for good"},
		Answer: 0,
		Why:    "Interest is worked out on the loan less the offset balance, saving about $1,200 a year here with no tax on it, and the money stays yours to take out. Repayments usually stay the same, so more of each goes to the loan and it's paid off sooner."},
	{ID: "q12", Area: "money",
		Q:      "You have a credit card at 20%, a car loan at 9% and a home loan at 6%, and $1,000 spare after the minimum repayments. Where does it usually save the most interest?",
		Opts:   []string{"The home loan, because it's the biggest debt", "The credit card, because it has the highest rate", "The car loan, because it'll be gone sooner", "Split evenly, so every debt goes down"},
		Answer: 1,
		Why:    "Each dollar repaid saves the rate of the debt it pays off: 20 cents a year on the card against 6 cents on the home loan. The size of the debt doesn't matter. Keep an emergency buffer first, so a surprise bill doesn't go straight back on the card."},
	{ID: "q13", Area: "tax",
		Q:      "You sell shares you've owned for more than 12 months, making a $10,000 gain. As an individual, how much is generally added to your taxable income?",
		Opts:   []string{"$10,000", "$5,000", "Nothing, if you reinvest it in other shares", "Nothing, if your other income is under $18,200"},
		Answer: 1,
		Why:    "Individuals who hold an asset for more than 12 months get a 50% discount on the capital gain, so $5,000 is added to taxable income and taxed at their marginal rate. Reinvesting doesn't put the tax off."},
	{ID: "q14", Area: "tax",
		Q:      "An Australian company pays you a fully franked dividend. What is the franking credit?",
		Opts:   []string{"Company tax already paid on the profit, which counts towards your tax", "A bonus for shareholders who've held the shares a long time", "Tax you'll owe on the dividend when you lodge your return", "A government payment to encourage people to own shares"},
		Answer: 0,
		Why:    "The company has already paid tax on the profit (30%, or 25% for smaller companies). The credit counts towards your own tax on the dividend, and if your rate is lower, the difference is refunded."},
	{ID: "q15", Area: "super",
		Q:      "Which of these count towards your concessional (before-tax) super contributions cap?",
		Opts:   []string{"Employer, salary sacrifice and tax-deducted personal contributions", "Salary sacrifice only, as employer contributions don't count", "Any money you add yourself, deducted or not", "Employer contributions, but not salary sacrifice"},
		Answer: 0,
		Why:    "All three are before-tax money, taxed at 15% in the fund, and together they count towards the yearly concessional cap. The cap changes from time to time; the ATO's website has the current amount."},
	{ID: "q16", Area: "super",
		Q:      "When can most people take money out of their super?",
		Opts:   []string{"Once they've reached 60 and retired, or turned 65", "At any age, if they pay an extra 15% tax", "Only from 67, when the Age Pension starts", "Whenever they change jobs or stop working"},
		Answer: 0,
		Why:    "Super is locked away until you meet a condition of release, usually retiring after preservation age (60 for anyone born after 30 June 1964) or turning 65. There are narrow exceptions, such as severe hardship, terminal illness and the First Home Super Saver scheme."},
	{ID: "q17", Area: "super",
		Q:      "Two super funds earn the same before fees, but one charges 0.5% a year more. On $100,000 left to grow for 30 years at 7% a year before fees, roughly how much less would the dearer fund leave you with?",
		Opts:   []string{"About $15,000", "About $50,000", "About $100,000", "About $250,000"},
		Answer: 2,
		Why:    "At 7% the money grows to about $761,000; at 6.5%, about $661,000. The gap is about $100,000, roughly 13% of the result, because the fee comes out every year and what it takes stops compounding. $15,000 (0.5% × 30 years × $100,000) leaves compounding out."},
	{ID: "q18", Area: "invest",
		Q:      "What does an ASX 200 index fund invest in?",
		Opts:   []string{"About 200 of the largest ASX companies, weighted by size", "The 200 best-performing ASX shares of the past year", "200 ASX shares chosen by the fund's manager", "Equal amounts in each of 200 ASX companies"},
		Answer: 0,
		Why:    "An index fund copies an index. The S&P/ASX 200 holds about 200 of the biggest companies on the ASX, each weighted by its market value, so the big banks and miners make up much of it. Index funds usually charge low fees because nobody is picking shares. (The share game's main list is the US equivalent, the S&P 500.)"},
	{ID: "q19", Area: "invest",
		Q:      "A company earns $2 a share in profit each year, and its shares cost $30. What is its price-to-earnings (P/E) ratio?",
		Opts:   []string{"15", "6.7", "60", "28"},
		Answer: 0,
		Why:    "P/E is the share price divided by a year's earnings per share: $30 ÷ $2 = 15, so buyers pay $15 for each $1 of yearly profit. 6.7% is the flip side, the earnings yield. Every stock page in the share game shows its P/E."},
	{ID: "q20", Area: "mind",
		Q:      "You bought shares at $20 and they're now $12. Which question is most useful in deciding what to do?",
		Opts:   []string{"Would I buy these shares today at $12, knowing what I know now?", "How long will it take to get back to the $20 I paid?", "How much have I lost on them so far?", "Should I buy more to bring my average price down?"},
		Answer: 0,
		Why:    "What you paid doesn't change what happens next. The useful question looks forward: the business, today's price and its place in your portfolio. Focusing on getting back to $20 is anchoring, and buying more just to lower the average can double a mistake."},
}

// quizResearch is the optional step before the results. Every list also
// takes "Prefer not to say"; a skipped question is stored empty.
type quizResearchQ struct {
	ID    string   `json:"id"`
	Label string   `json:"label"`
	Opts  []string `json:"o"`
}

const preferNotToSay = "Prefer not to say"

var quizResearch = []quizResearchQ{
	{"age", "Age", []string{"18–24", "25–34", "35–44", "45–54", "55–64", "65 or older"}},
	{"state", "State or territory", []string{"NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT", "Outside Australia"}},
	{"investing", "Do you have investments outside super?", []string{"Shares or funds", "Property", "Both", "No"}},
	{"advice", "Have you ever had financial advice?", []string{"Yes", "No"}},
}

// checkArea is one of the check-up's six areas: one practical step and where
// in Learn to go next.
type checkArea struct {
	Key    string
	Name   string
	Action string
	Links  []string // keys into learnRefs
}

var checkAreas = []checkArea{
	{"spend", "Spending and saving", "Look at one month of spending in your banking app's categories, then set up an automatic transfer to savings on payday, even a small one.", []string{"budgetT", "mistakes", "stopT"}},
	{"safety", "Safety net and debt", "Work towards a buffer of three months' essential spending in a separate account, and pay down the highest-rate debt first.", []string{"budgetT", "homeloan", "mortgageT"}},
	{"super", "Super", "Sign in to myGov to see all your super accounts in one place, and find your fund's fees on its latest statement.", []string{"superC", "superCompareT", "extraSuperT"}},
	{"protect", "Protection", "Find out what insurance your super fund gives you (life, disability, income protection), and when your will was last updated.", []string{"estate"}},
	{"plan", "Goals and planning", "Write down your three biggest money goals, each with an amount and a date. Put a yearly money check-up in your calendar.", []string{"deposit", "fhssT", "stopT"}},
	{"habits", "Investing habits", "Write down what you'd do if your investments fell 10%, 20% or 30%. Deciding while you're calm makes it easier to stick to later.", []string{"psych", "game", "lastedT"}},
}

// checkQuestion is one check-up question about the player's own position.
// Scores go with Opts (3 best to 0); NA, when set, is an extra answer that
// isn't scored ("I don't have investments yet").
type checkQuestion struct {
	ID     string
	Area   string
	Q      string
	Opts   []string
	Scores []int
	NA     string
}

var checkQuestions = []checkQuestion{
	{"h01", "spend", "At the end of an average month, what usually happens?",
		[]string{"I spend less than I earn and save or invest the difference", "I break even, with little left over", "It varies, and I sometimes rely on savings or credit", "I regularly spend more than I earn"}, []int{3, 2, 1, 0}, ""},
	{"h02", "spend", "How well do you know where your money goes?",
		[]string{"I review my spending regularly and know the main categories", "I know the broad picture but don't track it", "I check only when money feels tight", "I'm not sure where a lot of it goes"}, []int{3, 2, 1, 0}, ""},
	{"h03", "spend", "Does any of your saving happen automatically, like a transfer on payday?",
		[]string{"Yes, a set amount goes across every payday", "Sometimes, when I remember", "No, I save whatever is left at the end", "No, there's usually nothing left to save"}, []int{3, 2, 1, 0}, ""},
	{"h04", "safety", "If an unexpected $2,000 bill arrived this week, how would you most likely pay it?",
		[]string{"From cash, without touching essential spending", "From savings, but it would use up much of them", "With a credit card, buy now pay later or a loan from someone", "I probably couldn't pay it"}, []int{3, 2, 1, 0}, ""},
	{"h05", "safety", "How many months of essential spending could your cash savings cover?",
		[]string{"More than six months", "Three to six months", "Less than three months", "I don't have savings set aside", "I don't know"}, []int{3, 3, 2, 0, 0}, ""},
	{"h06", "safety", "How do you use credit cards and buy now pay later?",
		[]string{"I pay in full every month, or don't use them", "I usually pay in full, but sometimes carry a balance", "I carry a balance most months", "I'm behind on repayments, or juggling several"}, []int{3, 2, 1, 0}, ""},
	{"h07", "super", "Do you know your super balance and what your fund charges?",
		[]string{"Yes, both, and I've checked in the last year", "I know roughly what my balance is", "I'm not sure of either", "I don't know which fund I'm with"}, []int{3, 2, 1, 0}, ""},
	{"h08", "super", "How many super accounts do you have?",
		[]string{"One", "More than one, on purpose", "More than one, and I haven't combined them", "I don't know"}, []int{3, 3, 1, 0}, ""},
	{"h09", "protect", "If you couldn't work because of illness or injury, how confident are you that your household would manage?",
		[]string{"Very confident: I have savings, insurance or other resources", "Fairly confident, though I haven't checked the details lately", "Not very confident", "I don't know"}, []int{3, 2, 1, 0}, ""},
	{"h10", "protect", "When did you last review the insurance you hold, inside and outside super?",
		[]string{"In the last two years, or after a big life change", "More than two years ago", "I know I have some but have never reviewed it", "I don't know what insurance I have"}, []int{3, 2, 1, 0}, ""},
	{"h11", "protect", "Do you have an up-to-date will and power of attorney?",
		[]string{"Both, reviewed in the last five years or since a big life change", "A will, but no power of attorney or it's out of date", "Not yet, but I've been meaning to", "Neither"}, []int{3, 2, 1, 0}, ""},
	{"h12", "plan", "How clearly defined are your financial goals?",
		[]string{"Clear goals, with rough amounts and dates", "Goals, but I haven't worked out what they'll cost", "A general idea, but no plan", "I haven't really thought about them"}, []int{3, 2, 1, 0}, ""},
	{"h13", "plan", "How often do you check how you're tracking towards your big goals?",
		[]string{"At least yearly, and after big life changes", "Every few years", "Only when something goes wrong", "I don't track my progress"}, []int{3, 2, 1, 0}, ""},
	{"h14", "plan", "When you don't understand a financial product or decision, what are you most likely to do?",
		[]string{"Ask questions, check reliable sources and wait until I understand", "Get an explanation, but go ahead even if I'm unsure", "Rely mainly on a friend, influencer or salesperson", "Go ahead, because asking questions feels awkward"}, []int{3, 2, 0, 0}, ""},
	{"h15", "habits", "Share markets fall 20% in a few weeks. You don't need the money for years. What would you most likely do?",
		[]string{"Sell everything before it falls further", "Sell some, because the news is worrying", "Check my plan, and stay invested if nothing important has changed", "Consider adding money I won't need for years"}, []int{0, 1, 3, 3}, "I don't have investments yet"},
	{"h16", "habits", "A share you don't own has doubled and is all over the news. What would you most likely do?",
		[]string{"Buy straight away, before it goes higher", "Put in a large amount, since it's clearly a winner", "Look into the business, its price and its risks first", "Avoid it, because it's already gone up"}, []int{0, 0, 3, 1}, "I don't buy shares"},
	{"h17", "habits", "How often do you check your long-term investments?",
		[]string{"Several times a day", "Daily", "Often enough to stay informed, not after every market move", "Never"}, []int{0, 1, 3, 1}, "I don't have investments yet"},
}

// resolveLinks turns learnRefs keys into links, leaving out courses that
// aren't published. courses maps a published course's slug to its title.
func resolveLinks(keys []string, courses map[string]string, gameURL string) []learnLink {
	links := []learnLink{}
	for _, k := range keys {
		ref, ok := learnRefs[k]
		if !ok {
			continue
		}
		switch ref.kind {
		case "course":
			if title, ok := courses[ref.ref]; ok {
				links = append(links, learnLink{"Course", title, "/learn/courses/" + ref.ref})
			}
		case "tool":
			for _, c := range calculators {
				if c.Slug == ref.ref {
					links = append(links, learnLink{"Calculator", c.Title, "/tools/" + c.Slug})
				}
			}
		case "game":
			links = append(links, learnLink{"Practise", "The share game", gameURL})
		case "ask":
			links = append(links, learnLink{"Ask Rob", "Ask a question for Rob's next live", "/learn/questions"})
		case "videos":
			links = append(links, learnLink{"Videos", "Rob's videos on " + ref.ref, "/learn/videos?q=" + ref.ref})
		}
	}
	return links
}

// learnLinkData is what resolveLinks needs from the database: the published
// courses' titles and this month's game.
func (h *Handler) learnLinkData(ctx context.Context, user *db.User) (map[string]string, string) {
	courses := map[string]string{}
	if list, err := h.q.ListPublishedCourses(ctx, 0); err == nil {
		for _, c := range list {
			courses[c.Slug] = c.Title
		}
	}
	gameURL := "/dashboard"
	if user != nil {
		if g, ok := h.currentGame(ctx, user.ID); ok {
			gameURL = "/games/" + strconv.FormatInt(g.ID, 10)
		}
	}
	return courses, gameURL
}

// jsonForScript marshals v for a <script type="application/json"> block.
// encoding/json escapes <, > and &, so nothing in it can close the tag.
func jsonForScript(v any) template.JS {
	b, err := json.Marshal(v)
	if err != nil {
		slog.Error("quiz json", "error", err)
		return "{}"
	}
	return template.JS(b)
}

// Quiz is "How Money Smart Are You?" (GET /quiz). Public: a visitor's page
// carries only the taster questions, so the rest really do need an account.
func (h *Handler) Quiz(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	member := user != nil
	type qa struct {
		Key   string      `json:"key"`
		Name  string      `json:"name"`
		Focus string      `json:"focus"`
		Links []learnLink `json:"links"`
	}
	type qq struct {
		ID    string   `json:"id"`
		Area  string   `json:"area"`
		Q     string   `json:"q"`
		Opts  []string `json:"o"`
		A     int      `json:"a"`
		Why   string   `json:"why"`
		Fixed bool     `json:"fixed,omitempty"`
		Big3  bool     `json:"big3,omitempty"`
	}
	var courses map[string]string
	var gameURL string
	if member {
		courses, gameURL = h.learnLinkData(r.Context(), user)
	}
	areas := make([]qa, 0, len(quizAreas))
	for _, a := range quizAreas {
		links := []learnLink{}
		if member {
			links = resolveLinks(a.Links, courses, gameURL)
		}
		areas = append(areas, qa{a.Key, a.Name, a.Focus, links})
	}
	shown := quizQuestions
	if !member {
		shown = quizQuestions[:quizTaster]
	}
	questions := make([]qq, 0, len(shown))
	for _, q := range shown {
		questions = append(questions, qq{q.ID, q.Area, q.Q, q.Opts, q.Answer, q.Why, q.Fixed, q.Big3})
	}
	data := map[string]any{
		"version":    quizVersion,
		"member":     member,
		"taster":     quizTaster,
		"total":      len(quizQuestions),
		"areas":      areas,
		"questions":  questions,
		"research":   quizResearch,
		"disclaimer": learnDisclaimer(),
	}
	h.render(w, r, "quiz/index", "", PageData{
		Title: "How Money Smart Are You?",
		Extra: map[string]any{"Data": jsonForScript(data)},
	})
}

// QuizResult stores one finished quiz (POST /quiz/result) for Rob's
// research. It's anonymous by design: quiz.js sends it without cookies, this
// handler never looks for a session, RequestLogger skips it, and the row
// keeps only the month. The score is worked out here from the answers, not
// taken from the page.
func (h *Handler) QuizResult(w http.ResponseWriter, r *http.Request) {
	bad := func() { http.Error(w, "Bad request", http.StatusBadRequest) }
	if r.FormValue("version") != quizVersion {
		bad()
		return
	}
	conf, err := strconv.Atoi(r.FormValue("confidence"))
	if err != nil || conf < 1 || conf > 5 {
		bad()
		return
	}
	parts := strings.Split(r.FormValue("answers"), ",")
	if len(parts) != len(quizQuestions) {
		bad()
		return
	}
	score := 0
	answers := make([]string, len(parts))
	for i, p := range parts {
		a, err := strconv.Atoi(p)
		if err != nil || a < -1 || a >= len(quizQuestions[i].Opts) {
			bad()
			return
		}
		if a == quizQuestions[i].Answer {
			score++
		}
		answers[i] = strconv.Itoa(a)
	}
	research := map[string]string{}
	for _, q := range quizResearch {
		v := r.FormValue(q.ID)
		if v != "" && v != preferNotToSay && !slices.Contains(q.Opts, v) {
			bad()
			return
		}
		research[q.ID] = v
	}
	err = h.q.AddQuizResponse(r.Context(), db.AddQuizResponseParams{
		Version:    quizVersion,
		Month:      stats.MonthOf(stats.Now()),
		Confidence: int64(conf),
		Score:      int64(score),
		Answers:    strings.Join(answers, ","),
		Age:        research["age"],
		State:      research["state"],
		Investing:  research["investing"],
		Advice:     research["advice"],
	})
	if err != nil {
		slog.Error("quiz result", "error", err)
		http.Error(w, "Couldn't save", http.StatusInternalServerError)
		return
	}
	stats.Add(stats.QuizFinish, "")
	w.WriteHeader(http.StatusNoContent)
}

// CheckUp is the Health Check-up (GET /learn/checkup), for members. Its
// answers never leave the device: the page posts nothing.
func (h *Handler) CheckUp(w http.ResponseWriter, r *http.Request) {
	type ca struct {
		Key    string      `json:"key"`
		Name   string      `json:"name"`
		Action string      `json:"action"`
		Links  []learnLink `json:"links"`
	}
	type cq struct {
		ID     string   `json:"id"`
		Area   string   `json:"area"`
		Q      string   `json:"q"`
		Opts   []string `json:"o"`
		Scores []int    `json:"s"`
		NA     string   `json:"na,omitempty"`
	}
	courses, gameURL := h.learnLinkData(r.Context(), auth.UserFromContext(r.Context()))
	areas := make([]ca, 0, len(checkAreas))
	for _, a := range checkAreas {
		areas = append(areas, ca{a.Key, a.Name, a.Action, resolveLinks(a.Links, courses, gameURL)})
	}
	questions := make([]cq, 0, len(checkQuestions))
	for _, q := range checkQuestions {
		questions = append(questions, cq(q))
	}
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	h.render(w, r, "quiz/checkup", "", PageData{
		Title: "Financial Health Check-up",
		Extra: map[string]any{"Data": jsonForScript(map[string]any{
			"areas": areas, "questions": questions, "disclaimer": learnDisclaimer(),
		})},
	})
}
