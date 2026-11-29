// Package notify sends the emails and phone app pushes for things that
// happen in games: the in-app notifications (orders, splits, referral
// bonuses) and the game lifecycle (started, ending soon, final results). The
// scheduler runs it every minute. docs/emails.md lists the emails and pushes.
package notify

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/mail"
	"github.com/exploded/game/internal/push"
)

// sendFromHour is the earliest local hour for game emails, so a game that
// starts or ends at midnight doesn't email everyone at midnight.
const sendFromHour = 8

// notificationCategory says which notifications become email, and in which
// category. Types not listed (achievements) stay in-app only.
var notificationCategory = map[string]mail.Category{
	"order_filled":    mail.Trades,
	"order_cancelled": mail.Trades,
	"order_expired":   mail.Trades,
	"stock_split":     mail.Trades,
	"dividend":        mail.Trades,
	"referral_bonus":  mail.Games,
}

// pushCategory says which notifications are pushed to the phone apps, and
// under which push setting: the emailed ones, plus achievements and Rob
// going live. New listings (admins only) aren't pushed.
var pushCategory = map[string]mail.Category{
	"order_filled":    mail.Trades,
	"order_cancelled": mail.Trades,
	"order_expired":   mail.Trades,
	"stock_split":     mail.Trades,
	"dividend":        mail.Trades,
	"referral_bonus":  mail.Games,
	"achievement":     mail.Games,
	"live":            mail.Live,
}

// Run sends whatever is due. p pushes to the phone apps; nil (or one with
// no keys) sends no pushes. now is the current time and loc the game time
// zone.
func Run(ctx context.Context, q *db.Queries, m *mail.Mailer, p *push.Service, now time.Time, loc *time.Location) {
	pushNotifications(ctx, q, p)
	emailNotifications(ctx, q, m)
	local := now.In(loc)
	if local.Hour() >= sendFromHour {
		gameEmails(ctx, q, m, p, local)
	}
}

// pushCursor is the media_state row holding the last notification id the
// push pass has handled.
const pushCursor = "push_notification_id"

// pushNotifications pushes new notifications to the players' phones: one
// push per player and setting per pass, so five orders filling at the open
// make one push. Only notifications after the cursor and from the last half
// hour go, so turning push on doesn't send a backlog.
func pushNotifications(ctx context.Context, q *db.Queries, p *push.Service) {
	if !p.Enabled() {
		return
	}
	last, err := q.GetMediaState(ctx, pushCursor)
	if err != nil {
		max, err := q.MaxNotificationID(ctx)
		if err == nil {
			err = q.SetMediaState(ctx, db.SetMediaStateParams{Key: pushCursor, Value: strconv.FormatInt(max, 10)})
		}
		if err != nil {
			slog.Error("start push cursor", "error", err)
		}
		return
	}
	after, _ := strconv.ParseInt(last, 10, 64)
	rows, err := q.ListNotificationsToPush(ctx, after)
	if err != nil {
		slog.Error("list notifications to push", "error", err)
		return
	}
	if len(rows) == 0 {
		return
	}
	// Moved first, as with email: a failing push shouldn't repeat forever.
	if err := q.SetMediaState(ctx, db.SetMediaStateParams{Key: pushCursor, Value: strconv.FormatInt(rows[len(rows)-1].ID, 10)}); err != nil {
		slog.Error("move push cursor", "error", err)
		return
	}
	type key struct {
		user int64
		cat  mail.Category
	}
	groups := map[key][]db.ListNotificationsToPushRow{}
	var order []key
	for _, n := range rows {
		cat, ok := pushCategory[n.Type]
		if !ok {
			continue
		}
		k := key{n.UserID, cat}
		if _, seen := groups[k]; !seen {
			order = append(order, k)
		}
		groups[k] = append(groups[k], n)
	}
	for _, k := range order {
		ns := groups[k]
		first := ns[0]
		msg := push.Message{Title: first.Title, Body: first.Message, URL: notificationURL(first.Type, first.GameID)}
		if len(ns) > 1 {
			msg.Title = fmt.Sprintf("%d updates", len(ns))
			msg.Body = fmt.Sprintf("%s: %s And %d more.", first.Title, first.Message, len(ns)-1)
			msg.URL = "/notifications"
		}
		p.ToUser(ctx, k.user, k.cat, msg)
	}
}

// notificationURL is the page a tapped push opens.
func notificationURL(typ string, gameID sql.NullInt64) string {
	switch {
	case gameID.Valid:
		return "/games/" + strconv.FormatInt(gameID.Int64, 10)
	case typ == "live":
		return "/learn/live"
	case typ == "achievement":
		return "/achievements"
	}
	return "/notifications"
}

// update is one notification in the updates email.
type update struct {
	Title, Message, GameName, URL string
}

// updatesEmail is the data for updates.tmpl.
type updatesEmail struct {
	Category string
	Updates  []update
}

// emailNotifications emails each user's new notifications: one email per
// user and category, so five orders filling at the open make one email.
func emailNotifications(ctx context.Context, q *db.Queries, m *mail.Mailer) {
	rows, err := q.ListUnemailedNotifications(ctx)
	if err != nil {
		slog.Error("list unemailed notifications", "error", err)
		return
	}
	type key struct {
		user int64
		cat  mail.Category
	}
	groups := map[key][]update{}
	var order []key
	for _, n := range rows {
		if cat, ok := notificationCategory[n.Type]; ok {
			k := key{n.UserID, cat}
			if _, seen := groups[k]; !seen {
				order = append(order, k)
			}
			u := update{Title: n.Title, Message: n.Message, GameName: n.GameName}
			if n.GameID.Valid {
				u.URL = "/games/" + strconv.FormatInt(n.GameID.Int64, 10)
			}
			groups[k] = append(groups[k], u)
		}
		// Marked first: a failed render shouldn't resend the rest forever.
		if err := q.MarkNotificationEmailed(ctx, n.ID); err != nil {
			slog.Error("mark notification emailed", "id", n.ID, "error", err)
			return
		}
	}
	for _, k := range order {
		info, _ := mail.Info(k.cat)
		if _, err := m.ToUser(ctx, k.user, k.cat, "updates", updatesEmail{
			Category: info.Label, Updates: groups[k],
		}); err != nil {
			slog.Error("queue updates email", "user", k.user, "error", err)
		}
	}
}

// standing is one player's place in a game.
type standing struct {
	Name    string
	Ranked  bool   // has traded, so is on the leaderboard
	Rank    int    // 0 when not ranked
	Place   string // "2nd"
	Value   string
	Return  string
	Players int // players on the leaderboard
}

// gameEmail is the data for the game_* templates.
type gameEmail struct {
	GameName string
	URL      string // the game's leaderboard
	EndDate  string // "Fri 31 Oct"
	Starting string // starting cash
	Tomorrow bool   // the last ending-soon email
	InGame   int    // every player, ranked or not
	You      standing
	Top      []standing // the top 3
}

// gameEmails sends started, ending-soon and results emails, once each per
// game. Each look-back window is short, so games that were already running
// when this shipped don't send a burst of stale email.
func gameEmails(ctx context.Context, q *db.Queries, m *mail.Mailer, ps *push.Service, local time.Time) {
	day := func(offset int) string { return local.AddDate(0, 0, offset).Format(time.DateOnly) }

	started, err := q.ListActiveGamesStartedSince(ctx, day(-1))
	if err != nil {
		slog.Error("list started games", "error", err)
	}
	for _, g := range started {
		sendStartedEmail(ctx, q, m, ps, g)
	}
	for _, kind := range []struct {
		days int
		name string
	}{{3, "ending_3"}, {1, "ending_1"}} {
		games, err := q.ListActiveGamesEndingOn(ctx, day(kind.days))
		if err != nil {
			slog.Error("list ending games", "error", err)
		}
		for _, g := range games {
			sendGameEmail(ctx, q, m, ps, g, kind.name, "game_ending")
		}
	}
	finished, err := q.ListFinishedGamesEndedSince(ctx, day(-3))
	if err != nil {
		slog.Error("list finished games", "error", err)
	}
	for _, g := range finished {
		sendGameEmail(ctx, q, m, ps, g, "results", "game_results")
	}
}

// startedEmail is the data for game_started.tmpl.
type startedEmail struct {
	GameName string
	URL      string // the game's home page, which joins the player
	EndDate  string // "Mon 30 Nov"
	Starting string // starting cash
}

// sendStartedEmail claims the game's started email, then sends it to every
// user who still has an account: players are joined to the month's game
// on their first visit, so at the start almost nobody is in it yet.
// ToUser skips blocked users and those with Games email off.
func sendStartedEmail(ctx context.Context, q *db.Queries, m *mail.Mailer, ps *push.Service, g db.Game) {
	claimed, err := q.ClaimGameEmail(ctx, db.ClaimGameEmailParams{GameID: g.ID, Kind: "started"})
	if err != nil || claimed == 0 {
		if err != nil {
			slog.Error("claim game email", "game", g.ID, "kind", "started", "error", err)
		}
		return
	}
	users, err := q.ListActiveUserIDs(ctx)
	if err != nil {
		slog.Error("list users for game started email", "game", g.ID, "error", err)
		return
	}
	data := startedEmail{
		GameName: g.Name,
		URL:      fmt.Sprintf("/games/%d", g.ID),
		EndDate:  shortDate(g.EndDate),
		Starting: money(g.StartingBalance),
	}
	for _, id := range users {
		if _, err := m.ToUser(ctx, id, mail.Games, "game_started", data); err != nil {
			slog.Error("queue game email", "game", g.ID, "user", id, "error", err)
		}
	}
	if !ps.Enabled() {
		return
	}
	// Pushed only to those with a phone registered, not every user.
	pushUsers, err := q.ListPushUsers(ctx)
	if err != nil {
		slog.Error("list push users", "error", err)
		return
	}
	msg := push.Message{
		Title: g.Name + " has started",
		Body:  "You have " + data.Starting + " in play money to invest. It ends " + data.EndDate + ".",
		URL:   data.URL,
	}
	for _, id := range pushUsers {
		ps.ToUser(ctx, id, mail.Games, msg)
	}
}

// sendGameEmail claims kind for the game, then emails every player. Only
// players who have traded are ranked, so the results go only to them.
func sendGameEmail(ctx context.Context, q *db.Queries, m *mail.Mailer, ps *push.Service, g db.Game, kind, template string) {
	claimed, err := q.ClaimGameEmail(ctx, db.ClaimGameEmailParams{GameID: g.ID, Kind: kind})
	if err != nil || claimed == 0 {
		if err != nil {
			slog.Error("claim game email", "game", g.ID, "kind", kind, "error", err)
		}
		return
	}
	players, err := q.ListGamePlayers(ctx, g.ID)
	if err != nil {
		slog.Error("list participants", "game", g.ID, "error", err)
		return
	}
	ranked := 0
	for _, p := range players {
		if p.Traded != 0 {
			ranked++
		}
	}
	standings := make([]standing, len(players))
	var top []standing
	// Places as the site gives them (standingIn): 1 + the ranked players
	// worth more, so equal values share a place. players is sorted by value,
	// highest first.
	rank, ahead := 0, 0
	var prev int64
	for i, p := range players {
		standings[i] = standing{
			Name:    p.UserName,
			Value:   money(p.PortfolioValue),
			Return:  returnPct(p.PortfolioValue, g.StartingBalance),
			Players: ranked,
		}
		if p.Traded != 0 {
			if ahead == 0 || p.PortfolioValue != prev {
				rank = ahead + 1
			}
			ahead++
			prev = p.PortfolioValue
			standings[i].Ranked, standings[i].Rank, standings[i].Place = true, rank, ordinal(rank)
			if len(top) < 3 {
				top = append(top, standings[i])
			}
		}
	}
	data := gameEmail{
		GameName: g.Name,
		URL:      fmt.Sprintf("/games/%d/leaderboard", g.ID),
		EndDate:  shortDate(g.EndDate),
		Starting: money(g.StartingBalance),
		Tomorrow: kind == "ending_1",
		InGame:   len(players),
		Top:      top,
	}
	for i, p := range players {
		if template == "game_results" && p.Traded == 0 {
			continue
		}
		data.You = standings[i]
		if _, err := m.ToUser(ctx, p.UserID, mail.Games, template, data); err != nil {
			slog.Error("queue game email", "game", g.ID, "user", p.UserID, "error", err)
		}
		if msg, ok := gamePush(kind, g, data); ok {
			ps.ToUser(ctx, p.UserID, mail.Games, msg)
		}
	}
}

// gamePush is the push for a game email: the day before the end and the
// results only (three days out is email only).
func gamePush(kind string, g db.Game, data gameEmail) (push.Message, bool) {
	you := data.You
	switch kind {
	case "ending_1":
		body := "There's still time to make your first trade."
		if you.Ranked {
			body = fmt.Sprintf("You're %s of %d, %s.", you.Place, you.Players, you.Return)
		}
		return push.Message{Title: g.Name + " ends tomorrow", Body: body, URL: fmt.Sprintf("/games/%d", g.ID)}, true
	case "results":
		return push.Message{
			Title: g.Name + " results",
			Body:  fmt.Sprintf("You finished %s of %d, %s.", you.Place, you.Players, you.Return),
			URL:   data.URL,
		}, true
	}
	return push.Message{}, false
}

// money formats cents as whole dollars with thousands separators.
func money(cents int64) string {
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	s := strconv.FormatInt(cents/100, 10)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return sign + "$" + s
}

// returnPct is the gain on start as "+3.2%".
func returnPct(value, start int64) string {
	if start == 0 {
		return "0.0%"
	}
	return fmt.Sprintf("%+.1f%%", float64(value-start)/float64(start)*100)
}

// ordinal turns 2 into "2nd".
func ordinal(n int) string {
	suffix := "th"
	switch {
	case n%100 >= 11 && n%100 <= 13:
	case n%10 == 1:
		suffix = "st"
	case n%10 == 2:
		suffix = "nd"
	case n%10 == 3:
		suffix = "rd"
	}
	return strconv.Itoa(n) + suffix
}

// shortDate turns "2026-10-31" into "Sat 31 Oct".
func shortDate(d string) string {
	t, err := time.Parse(time.DateOnly, d)
	if err != nil {
		return d
	}
	return t.Format("Mon 2 Jan")
}
