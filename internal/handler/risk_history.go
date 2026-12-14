package handler

import (
	"math"
	"sort"
)

// The history behind the Risk Profile tool (risk.go): yearly total returns
// for the six asset classes in Consortium's profiles, mixed in each profile's
// proportions and rebalanced every year. Every figure the tool shows about
// "what might happen" is worked out here from those returns, once at start-up.
// They describe what happened, not a forecast.
//
// Rob sent Delta Portfolios' (formerly farrelly's) March 2026 handbook, but its
// figures can't be used: its copyright notice forbids reproducing any part of
// it without Delta's written permission, credited or not, and it isn't meant
// for retail investors. Rob agreed on 14 December 2026 to fixed allocations and
// past returns instead. The measures follow the kind Delta uses (a bad year
// about 1 in 6, a very bad year about 1 in 20, how often a year is negative,
// the worst 10 years after inflation), worked out from the history here.
//
// Only these derived figures are published, never the yearly series: the index
// providers own their data.

// riskAsset is one asset class, in the order of riskYear.Ret and riskProfile.Mix.
type riskAsset struct {
	Key    string `json:"key"`
	Name   string `json:"name"`
	Growth bool   `json:"growth"`
}

var riskAssets = []riskAsset{
	{"aus", "Australian shares", true},
	{"intl", "International shares", true},
	{"prop", "Australian property", true},
	{"ausfi", "Australian fixed interest", false},
	{"intlfi", "International fixed interest", false},
	{"cash", "Cash", false},
}

// riskYear is one Australian financial year (to 30 June): each asset class's
// total return and CPI inflation, in percent.
type riskYear struct {
	FY  int // the year it ends: 2026 is July 2025 to June 2026
	Ret [6]float64
	CPI float64
}

// riskPeriod is every past run of Years financial years for one profile: how
// $1 grew (a multiple, so 1.25 is +25%), before and after inflation.
type riskPeriod struct {
	Years      int     `json:"years"`
	N          int     `json:"n"`          // how many runs there were
	Losing     int     `json:"losing"`     // runs that ended below where they started
	LosingReal int     `json:"losingReal"` // and after inflation
	Best       float64 `json:"best"`
	Mid        float64 `json:"mid"`
	Worst      float64 `json:"worst"`
	BestReal   float64 `json:"bestReal"`
	MidReal    float64 `json:"midReal"`
	WorstReal  float64 `json:"worstReal"`
	BestFrom   int     `json:"bestFrom"`  // the first FY of the best run
	WorstFrom  int     `json:"worstFrom"` // and of the worst
}

// riskStats is what one profile's mix did over the whole history. Percentages
// are rounded to one decimal place.
type riskStats struct {
	From        int     `json:"from"` // first and last FY
	To          int     `json:"to"`
	Years       int     `json:"years"`
	CAGR        float64 `json:"cagr"`     // average yearly growth, compounded (%)
	CAGRReal    float64 `json:"cagrReal"` // and after inflation
	Typical     float64 `json:"typical"`  // the median year (%)
	Negative    int     `json:"negative"` // how many years lost money
	OneIn       float64 `json:"oneIn"`    // a negative year came about 1 year in this many, rounded (0: none)
	Bad6        float64 `json:"bad6"`     // a bad year, about 1 in 6 (the 1/6 quantile, %)
	Bad20       float64 `json:"bad20"`    // a very bad year, about 1 in 20 (the 5% quantile, %)
	Worst       float64 `json:"worst"`
	WorstFY     int     `json:"worstFY"`
	Best        float64 `json:"best"`
	BestFY      int     `json:"bestFY"`
	Worst10Real float64 `json:"worst10Real"` // the worst 10-year run after inflation (% a year)
	Worst10From int     `json:"worst10From"`
	// The deepest fall from a high, measured at the end of each financial year
	// (falls within a year can be deeper), and how long it took to get back.
	Drawdown  float64      `json:"drawdown"`  // % (negative), 0 if it never fell
	PeakFY    int          `json:"peakFY"`    // the year-end of the high (From-1: the start)
	TroughFY  int          `json:"troughFY"`  // the year-end of the low
	RecoverFY int          `json:"recoverFY"` // the year-end it was back above the high, 0 if not yet
	Periods   []riskPeriod `json:"periods"`
}

// riskPeriodYears are the calculator's holding periods.
var riskPeriodYears = []int{1, 3, 5, 10}

// mixReturns is a mix's return each year (%), rebalanced to mix (percent of
// each asset class, summing to 100) at the start of every year.
func mixReturns(hist []riskYear, mix [6]float64) []float64 {
	out := make([]float64, len(hist))
	for i, y := range hist {
		var r float64
		for a, w := range mix {
			r += w / 100 * y.Ret[a]
		}
		out[i] = r
	}
	return out
}

// quantile is the p quantile of xs, interpolating between the sorted values
// (Excel's PERCENTILE.INC).
func quantile(xs []float64, p float64) float64 {
	s := append([]float64(nil), xs...)
	sort.Float64s(s)
	if len(s) == 0 {
		return 0
	}
	h := float64(len(s)-1) * p
	lo := int(math.Floor(h))
	if lo+1 >= len(s) {
		return s[len(s)-1]
	}
	return s[lo] + (h-float64(lo))*(s[lo+1]-s[lo])
}

func round1(x float64) float64 { return math.Round(x*10) / 10 }
func round4(x float64) float64 { return math.Round(x*10000) / 10000 }

// profileStats works out riskStats for one mix over hist.
func profileStats(hist []riskYear, mix [6]float64) riskStats {
	n := len(hist)
	if n == 0 {
		return riskStats{}
	}
	rets := mixReturns(hist, mix)
	real := make([]float64, n)
	growth, growthReal := 1.0, 1.0
	st := riskStats{From: hist[0].FY, To: hist[n-1].FY, Years: n}
	st.Worst, st.Best = math.Inf(1), math.Inf(-1)
	for i, r := range rets {
		real[i] = ((1+r/100)/(1+hist[i].CPI/100) - 1) * 100
		growth *= 1 + r/100
		growthReal *= 1 + real[i]/100
		if r < 0 {
			st.Negative++
		}
		if r < st.Worst {
			st.Worst, st.WorstFY = r, hist[i].FY
		}
		if r > st.Best {
			st.Best, st.BestFY = r, hist[i].FY
		}
	}
	st.CAGR = round1((math.Pow(growth, 1/float64(n)) - 1) * 100)
	st.CAGRReal = round1((math.Pow(growthReal, 1/float64(n)) - 1) * 100)
	st.Typical = round1(quantile(rets, 0.5))
	if st.Negative > 0 {
		st.OneIn = math.Round(float64(n) / float64(st.Negative))
	}
	st.Bad6 = round1(quantile(rets, 1.0/6))
	st.Bad20 = round1(quantile(rets, 0.05))
	st.Worst, st.Best = round1(st.Worst), round1(st.Best)

	// The deepest fall from a high, year end to year end, and the first year
	// end back at or above that high.
	wealth := make([]float64, n) // $1 after each year
	w, peak, peakFY := 1.0, 1.0, st.From-1
	var worstPeak float64
	for i, r := range rets {
		w *= 1 + r/100
		wealth[i] = w
		if w > peak {
			peak, peakFY = w, hist[i].FY
		}
		if dd := (w/peak - 1) * 100; dd < st.Drawdown {
			st.Drawdown, st.TroughFY, st.PeakFY, worstPeak = dd, hist[i].FY, peakFY, peak
		}
	}
	if st.Drawdown < 0 {
		for i := range rets {
			if hist[i].FY > st.TroughFY && wealth[i] >= worstPeak {
				st.RecoverFY = hist[i].FY
				break
			}
		}
		st.Drawdown = round1(st.Drawdown)
	}

	// Every run of 1, 3, 5 and 10 years.
	st.Worst10Real = math.Inf(1)
	for _, years := range riskPeriodYears {
		if years > n {
			continue
		}
		p := riskPeriod{Years: years, Worst: math.Inf(1), WorstReal: math.Inf(1), Best: math.Inf(-1), BestReal: math.Inf(-1)}
		var mults, multsReal []float64
		for start := 0; start+years <= n; start++ {
			m, mr := 1.0, 1.0
			for i := start; i < start+years; i++ {
				m *= 1 + rets[i]/100
				mr *= 1 + real[i]/100
			}
			mults, multsReal = append(mults, m), append(multsReal, mr)
			if m < 1 {
				p.Losing++
			}
			if mr < 1 {
				p.LosingReal++
			}
			if m < p.Worst {
				p.Worst, p.WorstFrom = m, hist[start].FY
			}
			if m > p.Best {
				p.Best, p.BestFrom = m, hist[start].FY
			}
			p.WorstReal = math.Min(p.WorstReal, mr)
			p.BestReal = math.Max(p.BestReal, mr)
			if years == 10 {
				if a := (math.Pow(mr, 0.1) - 1) * 100; a < st.Worst10Real {
					st.Worst10Real, st.Worst10From = a, hist[start].FY
				}
			}
		}
		p.N = len(mults)
		p.Mid, p.MidReal = round4(quantile(mults, 0.5)), round4(quantile(multsReal, 0.5))
		p.Best, p.Worst = round4(p.Best), round4(p.Worst)
		p.BestReal, p.WorstReal = round4(p.BestReal), round4(p.WorstReal)
		st.Periods = append(st.Periods, p)
	}
	if math.IsInf(st.Worst10Real, 1) {
		st.Worst10Real = 0
	} else {
		st.Worst10Real = round1(st.Worst10Real)
	}
	return st
}
