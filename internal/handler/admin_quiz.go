package handler

import (
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

// quizStat is one figure on /admin/quiz. A group smaller than quizMinGroup
// shows Text "fewer than 20" instead of its average.
type quizStat struct {
	Label string
	N     int
	Text  string // the figure, worded
}

// quizOptionStat is how often one option of a question was picked.
type quizOptionStat struct {
	Text  string
	Right bool
	Pct   int
}

// quizQuestionStat is one question's results.
type quizQuestionStat struct {
	Num      int
	Q        string
	Area     string
	RightPct int
	NotSure  int
	Options  []quizOptionStat
	Big3     bool
}

// quizGroup is a research question's answers, each with its group's
// average score.
type quizGroup struct {
	Label string
	Rows  []quizStat
}

// AdminQuiz shows the money quiz's results so far (GET /admin/quiz): totals
// only, from the anonymous quiz_responses rows of the current quizVersion.
func (h *Handler) AdminQuiz(w http.ResponseWriter, r *http.Request) {
	rows, err := h.q.ListQuizResponses(r.Context(), quizVersion)
	if err != nil {
		slog.Error("admin quiz", "error", err)
		http.Error(w, "Couldn't load the quiz results", http.StatusInternalServerError)
		return
	}
	older, _ := h.q.CountOtherQuizResponses(r.Context(), quizVersion)

	n := len(rows)
	total := len(quizQuestions)
	pct := func(part, whole int) int {
		if whole == 0 {
			return 0
		}
		return (part*100 + whole/2) / whole
	}
	// avg words the average score of a group, hiding small ones.
	avg := func(label string, sum, count int) quizStat {
		s := quizStat{Label: label, N: count}
		switch {
		case count == 0:
			s.Text = "none"
		case count < quizMinGroup:
			s.Text = fmt.Sprintf("fewer than %d", quizMinGroup)
		default:
			s.Text = fmt.Sprintf("%.1f of %d (%d%%)", float64(sum)/float64(count), total, pct(sum, count*total))
		}
		return s
	}

	// Per question and per area.
	picks := make([][]int, total) // picks[q][opt], with not sure counted apart
	notSure := make([]int, total)
	for i, q := range quizQuestions {
		picks[i] = make([]int, len(q.Opts))
	}
	areaRight := map[string]int{}
	areaAsked := map[string]int{}
	months := map[string]int{}
	var monthOrder []string
	scoreSum := 0
	for _, row := range rows {
		scoreSum += int(row.Score)
		if months[row.Month] == 0 {
			monthOrder = append(monthOrder, row.Month)
		}
		months[row.Month]++
		for i, p := range strings.Split(row.Answers, ",") {
			if i >= total {
				break
			}
			a, err := strconv.Atoi(p)
			if err != nil {
				continue
			}
			q := quizQuestions[i]
			areaAsked[q.Area]++
			switch {
			case a == -1:
				notSure[i]++
			case a >= 0 && a < len(q.Opts):
				picks[i][a]++
				if a == q.Answer {
					areaRight[q.Area]++
				}
			}
		}
	}

	areaName := map[string]string{}
	for _, a := range quizAreas {
		areaName[a.Key] = a.Name
	}
	questions := make([]quizQuestionStat, 0, total)
	for i, q := range quizQuestions {
		qs := quizQuestionStat{Num: i + 1, Q: q.Q, Area: areaName[q.Area], Big3: q.Big3,
			RightPct: pct(picks[i][q.Answer], n), NotSure: pct(notSure[i], n)}
		for o, text := range q.Opts {
			qs.Options = append(qs.Options, quizOptionStat{Text: text, Right: o == q.Answer, Pct: pct(picks[i][o], n)})
		}
		questions = append(questions, qs)
	}
	var areas []quizStat
	for _, a := range quizAreas {
		areas = append(areas, quizStat{Label: a.Name, N: areaAsked[a.Key],
			Text: fmt.Sprintf("%d%% right", pct(areaRight[a.Key], areaAsked[a.Key]))})
	}

	// Average score by confidence and by each research answer.
	conf := quizGroup{Label: "Rated their own knowledge"}
	for c, label := range []string{"Very limited", "Basic", "Reasonable", "Good", "Very good"} {
		sum, count := 0, 0
		for _, row := range rows {
			if int(row.Confidence) == c+1 {
				sum += int(row.Score)
				count++
			}
		}
		conf.Rows = append(conf.Rows, avg(label, sum, count))
	}
	var groups []quizGroup
	for _, rq := range quizResearch {
		g := quizGroup{Label: rq.Label}
		values := append(slices.Clone(rq.Opts), preferNotToSay, "")
		for _, v := range values {
			sum, count := 0, 0
			for _, row := range rows {
				if quizResearchValue(rq.ID, row.Age, row.State, row.Investing, row.Advice) == v {
					sum += int(row.Score)
					count++
				}
			}
			label := v
			if v == "" {
				label = "Skipped"
			}
			g.Rows = append(g.Rows, avg(label, sum, count))
		}
		groups = append(groups, g)
	}

	var byMonth []quizStat
	for _, m := range monthOrder {
		byMonth = append(byMonth, quizStat{Label: m, N: months[m]})
	}
	h.render(w, r, "admin/quiz", "", PageData{
		Title: "Money quiz results",
		Extra: map[string]any{
			"Version":   quizVersion,
			"N":         n,
			"Older":     older,
			"Overall":   avg("Everyone", scoreSum, n),
			"Months":    byMonth,
			"Areas":     areas,
			"Questions": questions,
			"Conf":      conf,
			"Groups":    groups,
			"MinGroup":  quizMinGroup,
		},
	})
}

// quizResearchValue picks one research answer out of a row.
func quizResearchValue(id, age, state, investing, advice string) string {
	switch id {
	case "age":
		return age
	case "state":
		return state
	case "investing":
		return investing
	case "advice":
		return advice
	}
	return ""
}
