package handler

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	netmail "net/mail"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/stats"
	"github.com/go-chi/chi/v5"
)

// The Investment Risk Profile for Consortium Private Wealth's clients: option
// 2 of James's email to Rob, which Rob chose on 17 December 2026. An adviser
// (users.is_adviser, set on /admin/users) or an admin makes a private link
// for a client at /adviser/clients and sends it to them. The client answers the same questions at /risk-profile/client/{token},
// on their own before a meeting or with an adviser, and at the end sends
// their names, the date and time, the question version, their answers and
// their result to Consortium's shared address (RISK_CLIENT_EMAIL). Rob asked
// for the answers, the date and the client's names on file. The public tool
// at /risk-profile is unchanged.
//
// What's stored here: the link's row (the names the adviser typed, who made it
// and when, how many results it has sent), deleted 30 days after it expires
// (DeleteOldRiskClients); and the email in the outbox until it's sent, when
// its subject and body are cleared (PruneEmailOutbox). The answers are never
// stored anywhere else.

const (
	riskClientDays     = 30  // how long a link works
	riskClientSends    = 5   // the most results one link sends, so answering again with an adviser still works
	riskClientNamesMax = 120 // characters in the client's names
)

// SetRiskClientEmail sets where clients' results go: Consortium's shared
// address (RISK_CLIENT_EMAIL), with or without a name, such as
// "Consortium Private Wealth <info@consortiumpw.com.au>". Without it, or if
// it isn't a valid address, a client can answer but not send, and it's
// logged now rather than at the first send.
func (h *Handler) SetRiskClientEmail(addr string) {
	h.riskClientTo = ""
	if strings.TrimSpace(addr) == "" {
		return
	}
	a, err := netmail.ParseAddress(addr)
	if err != nil {
		slog.Error("RISK_CLIENT_EMAIL isn't a valid address; clients' risk profiles can't be sent", "value", addr, "error", err)
		return
	}
	h.riskClientTo = a.Address
	if a.Name != "" {
		h.riskClientTo = a.String() // "Name" <address>, quoted as headers need
	}
}

// riskClientEmail is the data of the risk_client email (A7 in
// docs/emails.md): the same summary as a member's own, plus what Consortium
// keeps on file.
type riskClientEmail struct {
	riskEmail
	Names     string
	Completed string // when the result was sent, in TIMEZONE
	Version   string // riskVersion: which set of questions they answered
	Warning   []string
	LinkMade  string // the date the link was made
	LinkBy    string // the adviser who made it, if their account still exists
}

// RiskClient is a client's private risk profile (GET
// /risk-profile/client/{token}): the public tool, with their names on it and
// a button that sends the result to Consortium.
func (h *Handler) RiskClient(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	rc, err := h.q.GetRiskClient(r.Context(), chi.URLParam(r, "token"))
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		h.serverError(w, "get risk client", err)
		return
	}
	page := PageData{Title: "Investment Risk Profile"}
	if closed := riskClientClosed(rc, err); closed != "" {
		w.WriteHeader(http.StatusGone)
		page.Extra = map[string]any{"Closed": closed}
		h.render(w, r, "risk/index", "", page)
		return
	}
	data := h.riskPageData(r)
	data["client"] = map[string]string{
		"names": rc.Names,
		"send":  "/risk-profile/client/" + rc.Token + "/send",
	}
	page.Extra = map[string]any{"Data": jsonForScript(data), "Client": true}
	h.render(w, r, "risk/index", "", page)
}

// riskClientClosed says why a link can't be used, or "" when it can. err is
// the lookup's.
func riskClientClosed(rc db.RiskClient, err error) string {
	switch {
	case err != nil:
		return "This link doesn't work. Check that you copied all of it, or ask your adviser for a new one."
	case !riskClientLive(rc.ExpiresAt):
		return "This link has expired. Ask your adviser at Consortium Private Wealth for a new one."
	case rc.Sends >= riskClientSends:
		return "This link has already been used to send your results. Ask your adviser at Consortium Private Wealth if you'd like to answer again."
	}
	return ""
}

// riskClientLive says whether a link's expiry (UTC, SQLite's datetime) is
// still ahead.
func riskClientLive(expires string) bool {
	t, err := time.Parse(time.DateTime, expires)
	return err == nil && time.Now().UTC().Before(t)
}

// RiskClientSend emails a client's result to Consortium (POST
// /risk-profile/client/{token}/send). The client isn't signed in, so the
// link is the permission: it must be live with sends left.
func (h *Handler) RiskClientSend(w http.ResponseWriter, r *http.Request) {
	rc, err := h.q.GetRiskClient(r.Context(), chi.URLParam(r, "token"))
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		h.serverError(w, "get risk client", err)
		return
	}
	if closed := riskClientClosed(rc, err); closed != "" {
		http.Error(w, closed+" You can still print your results or save them as a PDF.", http.StatusGone)
		return
	}
	result, msg := readRiskResult(r)
	if msg != "" {
		http.Error(w, msg, http.StatusBadRequest)
		return
	}
	if h.riskClientTo == "" || h.mailer == nil {
		slog.Error("risk client: RISK_CLIENT_EMAIL isn't set")
		http.Error(w, "Your results can't be sent at the moment. Print them or save them as a PDF and give them to your adviser.", http.StatusServiceUnavailable)
		return
	}
	n, err := h.q.RecordRiskClientSend(r.Context(), db.RecordRiskClientSendParams{ID: rc.ID, MaxSends: riskClientSends})
	if err != nil {
		h.serverError(w, "record risk client send", err)
		return
	}
	if n == 0 { // used up or expired since the lookup
		http.Error(w, "This link has already been used to send your results. You can still print them or save them as a PDF.", http.StatusGone)
		return
	}
	data := riskClientEmail{
		riskEmail: result,
		Names:     rc.Names,
		Completed: time.Now().In(h.loc).Format("Monday 2 January 2006, 3:04 pm"),
		Version:   riskVersion,
		Warning:   riskWarning,
		LinkMade:  riskClientDate(rc.CreatedAt, h.loc),
	}
	if rc.CreatedBy.Valid {
		if u, err := h.q.GetUser(r.Context(), rc.CreatedBy.Int64); err == nil {
			data.LinkBy = u.Name
		}
	}
	if err := h.mailer.ToAddress(r.Context(), h.riskClientTo, "risk_client", data); err != nil {
		slog.Error("risk client email", "error", err)
		http.Error(w, "Couldn't send your results. Please try again.", http.StatusInternalServerError)
		return
	}
	stats.Add(stats.RiskClientSend, "")
	w.WriteHeader(http.StatusNoContent)
}

// riskClientDate is a stored UTC time as a date in loc: "17 December 2026".
func riskClientDate(utc string, loc *time.Location) string {
	t, err := time.Parse(time.DateTime, utc)
	if err != nil {
		return utc
	}
	return t.In(loc).Format("2 January 2006")
}

// RiskClients lists the client links and has the form that makes one (GET
// /adviser/clients). Every adviser sees every link: they share one office
// and one inbox, and can cover for each other.
func (h *Handler) RiskClients(w http.ResponseWriter, r *http.Request) {
	rows, err := h.q.ListRiskClients(r.Context())
	if err != nil {
		h.serverError(w, "list risk clients", err)
		return
	}
	type link struct {
		db.ListRiskClientsRow
		URL, Made, Expires, Sent string
	}
	links := make([]link, len(rows))
	for i, rc := range rows {
		links[i] = link{ListRiskClientsRow: rc,
			URL:     h.mailer.URL("/risk-profile/client/" + rc.Token),
			Made:    riskClientDate(rc.CreatedAt, h.loc),
			Expires: riskClientDate(rc.ExpiresAt, h.loc),
		}
		if rc.SentAt.Valid {
			links[i].Sent = riskClientDate(rc.SentAt.String, h.loc)
		}
	}
	h.render(w, r, "risk/clients", "", PageData{
		Title: "Client risk profiles",
		Items: links,
		Extra: map[string]any{
			"To":    h.riskClientTo,
			"Days":  riskClientDays,
			"Sends": riskClientSends,
			"Max":   riskClientNamesMax,
		},
	})
}

// RiskClientCreate makes a client's link (POST /adviser/clients).
func (h *Handler) RiskClientCreate(w http.ResponseWriter, r *http.Request) {
	names := strings.Join(strings.Fields(r.FormValue("names")), " ")
	if names == "" || len([]rune(names)) > riskClientNamesMax || strings.ContainsFunc(names, unicode.IsControl) {
		setFlashCookie(w, "Enter the client's names, up to "+strconv.Itoa(riskClientNamesMax)+" characters.", "error")
		http.Redirect(w, r, "/adviser/clients", http.StatusSeeOther)
		return
	}
	user := auth.UserFromContext(r.Context())
	rc, err := h.q.CreateRiskClient(r.Context(), db.CreateRiskClientParams{
		Token:     rand.Text(),
		Names:     names,
		CreatedBy: sql.NullInt64{Int64: user.ID, Valid: true},
		Days:      riskClientDays,
	})
	if err != nil {
		h.serverError(w, "create risk client", err)
		return
	}
	setFlashCookie(w, "Link made for "+names+". Copy it below and send it to them.", "success")
	http.Redirect(w, r, "/adviser/clients#c"+strconv.FormatInt(rc.ID, 10), http.StatusSeeOther)
}

// RiskClientDelete deletes a client's link, which stops it working (POST
// /adviser/clients/{id}/delete).
func (h *Handler) RiskClientDelete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if err := h.q.DeleteRiskClient(r.Context(), id); err != nil {
		h.serverError(w, "delete risk client", err)
		return
	}
	setFlashCookie(w, "Link deleted. It no longer works.", "success")
	http.Redirect(w, r, "/adviser/clients", http.StatusSeeOther)
}

// AdviserToggle makes a user one of Consortium's advisers, or stops them
// being one (POST /admin/users/{id}/adviser). An adviser can make and delete
// clients' risk profile links, and nothing else an admin can.
func (h *Handler) AdviserToggle(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	user, err := h.q.GetUser(r.Context(), id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	newVal := int64(1)
	if user.IsAdviser == 1 {
		newVal = 0
	}
	if err := h.q.SetAdviser(r.Context(), db.SetAdviserParams{IsAdviser: newVal, ID: id}); err != nil {
		h.serverError(w, "set adviser", err)
		return
	}
	if newVal == 1 {
		setFlashCookie(w, user.Name+" is now an adviser and can make client risk profile links.", "success")
	} else {
		setFlashCookie(w, user.Name+" is no longer an adviser.", "success")
	}
	http.Redirect(w, r, "/admin/users", http.StatusSeeOther)
}
