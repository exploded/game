package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/exploded/game/internal/stats"
)

// StatsPlay counts a video starting to play (POST /stats/play, sent by
// app.js once per player per page). kind is "video" (a Learn video), "live"
// (a stream's own player), "lesson" or "intro" (the site tour), and id the
// video, stream or lesson. It only adds to a count for that video and day and
// never looks at who is watching, so it has no session or CSRF check, only
// the cross-origin check and rate limit in Routes. kind "app" is a phone app
// starting (native.js), counted by platform.
func (h *Handler) StatsPlay(w http.ResponseWriter, r *http.Request) {
	kind := r.FormValue("kind")
	// Counts with no id: the site tour, steps through the money quiz and the
	// Health Check-up (quiz.js, checkup.js), the Investment Risk Profile
	// (risk.js), and the Budget Planner's plan,
	// downloads and opened files (budget.js), never anything in the budget.
	if metric, ok := map[string]string{
		"intro":        stats.IntroPlay,
		"quiz_start":   stats.QuizStart,
		"quiz_taster":  stats.QuizTaster,
		"checkup_done": stats.CheckupDone,
		"budget_plan":  stats.BudgetPlan,
		"budget_xlsx":  stats.BudgetXlsx,
		"budget_open":  stats.BudgetOpen,
		"risk_start":   stats.RiskStart,
		"risk_finish":  stats.RiskFinish,
		// The Scam Awareness Centre (scamcheck.js, scamtrain.js): starts and
		// finishes only, never a result or an answer.
		"scam_check_start":  stats.ScamCheckStart,
		"scam_check_finish": stats.ScamCheckFinish,
		"scam_train_start":  stats.ScamTrainStart,
		"scam_train_finish": stats.ScamTrainFinish,
	}[kind]; ok {
		stats.Add(metric, "")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if kind == "app" {
		platform := appPlatform(r)
		if platform == "" {
			http.Error(w, "Bad request", http.StatusBadRequest)
			return
		}
		stats.Add(stats.AppOpen, platform)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	id, err := strconv.ParseInt(r.FormValue("id"), 10, 64)
	if err != nil || id <= 0 {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	// Only real videos, streams and lessons are counted, so made-up ids
	// can't fill the counts table.
	var metric string
	switch kind {
	case "video":
		metric = stats.VideoPlay
		_, err = h.q.GetVideo(r.Context(), id)
	case "live":
		metric = stats.LivePlay
		_, err = h.q.GetLiveEvent(r.Context(), id)
	case "lesson":
		metric = stats.LessonPlay
		_, err = h.q.GetLesson(r.Context(), id)
	default:
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if err != nil {
		http.NotFound(w, r)
		return
	}
	stats.Add(metric, strconv.FormatInt(id, 10))
	w.WriteHeader(http.StatusNoContent)
}

// countCalculatorView counts each opening of a calculator's page
// (/tools/{slug}), by calculator and day. Only that it was opened: what
// anyone types into a calculator never reaches the server.
func countCalculatorView(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			if slug, ok := strings.CutPrefix(r.URL.Path, "/tools/"); ok && slug != "" {
				stats.Add(stats.CalculatorView, slug)
			}
		}
		next.ServeHTTP(w, r)
	})
}
