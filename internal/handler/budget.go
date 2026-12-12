package handler

import (
	"database/sql"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/db"
)

// The Budget Planner (/tools/budget), from Rob's brief "Budgeting Without
// Missing Out" (December 2026): yearly bills turned into a share of each
// payday for a Bills account, the rest of the pay split into buckets, the
// transfers to set up and the head start the Bills account needs. The sums
// run in the browser (static/js/budget-calc.js), the Excel file is written
// and read there too (budget-xlsx.js), and the budget is kept in that
// browser's localStorage on that device only (budget.js): the one calculator
// that keeps anything, and still nothing is sent to us. James's decisions,
// 12 December 2026; groceries and fuel staying out of the Bills account is
// for Rob to confirm (EVERYDAY_IN_BILLS in budget-calc.js).

const (
	// budgetFeedbackOpen shows the "How was it?" card for the friends and
	// family round (docs/budget-testers.md). Turn it off once the round
	// is over.
	budgetFeedbackOpen = true
	// budgetFeedbackPrefix starts each feedback message in /admin/messages.
	budgetFeedbackPrefix = "[Budget Planner feedback]"
	maxFeedbackRunes     = 1000
)

// BudgetPlanner shows the planner.
func (h *Handler) BudgetPlanner(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	h.render(w, r, "tools/budget", "", PageData{
		Title: "Budget Planner",
		Extra: map[string]any{"Feedback": budgetFeedbackOpen},
	})
}

// BudgetFeedback stores the "How was it?" card: a rating from 1 to 5 and an
// optional comment, as a contact message (with the player's name and email,
// so we can ask what they meant). The card sends nothing else, and nothing
// else is read: a budget's figures never reach the server.
func (h *Handler) BudgetFeedback(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		http.Error(w, "Sign in first", http.StatusUnauthorized)
		return
	}
	if !budgetFeedbackOpen {
		http.NotFound(w, r)
		return
	}
	rating, err := strconv.Atoi(r.FormValue("rating"))
	if err != nil || rating < 1 || rating > 5 {
		http.Error(w, "Choose from 1 to 5", http.StatusBadRequest)
		return
	}
	comment := strings.TrimSpace(r.FormValue("comment"))
	if utf8.RuneCountInString(comment) > maxFeedbackRunes {
		http.Error(w, fmt.Sprintf("Please keep it under %d characters", maxFeedbackRunes), http.StatusBadRequest)
		return
	}
	msg := fmt.Sprintf("%s %d/5", budgetFeedbackPrefix, rating)
	if p := appPlatform(r); p != "" {
		msg += " (" + p + " app)"
	}
	if comment != "" {
		msg += "\n" + comment
	}
	if err := h.q.CreateContactMessage(r.Context(), db.CreateContactMessageParams{
		UserID:  sql.NullInt64{Int64: user.ID, Valid: true},
		Name:    user.Name,
		Email:   user.Email,
		Message: msg,
	}); err != nil {
		slog.Error("budget feedback", "err", err)
		http.Error(w, "Couldn't send that. Try again.", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
