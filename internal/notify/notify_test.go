package notify_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/exploded/game"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/handler"
	"github.com/exploded/game/internal/mail"
	"github.com/exploded/game/internal/notify"
	"github.com/exploded/game/internal/push"
)

// 10 am on Thu 29 Oct 2026 in the game time zone.
var (
	loc = time.FixedZone("AEDT", 11*60*60)
	now = time.Date(2026, 10, 29, 10, 0, 0, 0, loc)
)

// setup seeds Alice (1) and Bob (2). Email stays in the outbox.
func setup(t *testing.T) (*sql.DB, *db.Queries, *mail.Mailer) {
	t.Helper()
	d, err := handler.OpenDB(filepath.Join(t.TempDir(), "test.db"), game.Schema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	exec(t, d, `INSERT INTO users (id, email, name, email_token) VALUES (1, 'a@x.com', 'Alice', 't1'), (2, 'b@x.com', 'Bob', 't2')`)
	q := db.New(d)
	m, err := mail.New(q, mail.Log{}, mail.Config{BaseURL: "https://game.example"})
	if err != nil {
		t.Fatal(err)
	}
	return d, q, m
}

func exec(t *testing.T, d *sql.DB, stmts ...string) {
	t.Helper()
	for _, s := range stmts {
		if _, err := d.Exec(s); err != nil {
			t.Fatalf("%v\n%s", err, s)
		}
	}
}

type queued struct{ to, template, subject, text string }

func outbox(t *testing.T, d *sql.DB) []queued {
	t.Helper()
	rows, err := d.Query("SELECT to_email, template, subject, text_body FROM email_outbox ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []queued
	for rows.Next() {
		var e queued
		rows.Scan(&e.to, &e.template, &e.subject, &e.text)
		out = append(out, e)
	}
	return out
}

// seedGame inserts a game Alice leads (+10%) and Bob trails (-5%). Both
// have traded, so both are ranked.
func seedGame(t *testing.T, d *sql.DB, status, start, end string) {
	t.Helper()
	exec(t, d,
		`INSERT INTO games (id, created_by, name, status, base_currency, start_date, end_date) VALUES (1, 1, 'Spring Cup', '`+status+`', 'USD', '`+start+`', '`+end+`')`,
		`INSERT INTO participants (id, game_id, user_id, cash_balance, portfolio_value) VALUES (1, 1, 1, 0, 110000000), (2, 1, 2, 0, 95000000)`,
		`INSERT INTO stocks (id, symbol, name, market, currency) VALUES (1, 'ACME', 'Acme', 'sp500', 'USD')`,
		`INSERT INTO transactions (participant_id, stock_id, type, quantity, price, total, converted_total) VALUES (1, 1, 'buy', 1, 1, 1, 1), (2, 1, 'buy', 1, 1, 1, 1)`,
	)
}

// addCat joins Cat to the game with more than Alice but no trade, so she
// isn't ranked.
func addCat(t *testing.T, d *sql.DB) {
	t.Helper()
	exec(t, d,
		`INSERT INTO users (id, email, name, email_token) VALUES (3, 'c@x.com', 'Cat', 't3')`,
		`INSERT INTO participants (id, game_id, user_id, cash_balance, portfolio_value) VALUES (3, 1, 3, 120000000, 120000000)`,
	)
}

func TestNotificationsAreBatchedByCategory(t *testing.T) {
	d, q, m := setup(t)
	seedGame(t, d, "active", "2026-10-01", "2026-12-31")
	exec(t, d, `INSERT INTO notifications (user_id, game_id, type, title, message) VALUES
		(1, 1, 'order_filled', 'Limit Order Filled', 'buy 10 shares of AAPL filled at $200.00'),
		(1, 1, 'order_filled', 'Queued Order Filled', 'sell 5 shares of MSFT filled at the open at $400.00'),
		(1, 1, 'achievement', 'Achievement Unlocked!', 'First Trade'),
		(2, 1, 'stock_split', 'NVDA split', 'NVDA split 10 for 1: you now hold 100 shares')`)

	before := now.Add(-5 * time.Hour) // 5 am: no game emails, but notifications still go
	notify.Run(context.Background(), q, m, nil, before, loc)
	notify.Run(context.Background(), q, m, nil, before, loc)

	got := outbox(t, d)
	if len(got) != 2 {
		t.Fatalf("queued %d emails, want 2 (one per user): %+v", len(got), got)
	}
	alice := got[0]
	if alice.to != "a@x.com" || alice.subject != "2 updates from The Investor Project" ||
		!strings.Contains(alice.text, "AAPL") || !strings.Contains(alice.text, "MSFT") ||
		!strings.Contains(alice.text, "https://game.example/games/1") {
		t.Errorf("Alice's email = %+v", alice)
	}
	if strings.Contains(alice.text, "First Trade") {
		t.Error("an achievement was emailed")
	}
	if got[1].subject != "NVDA split: Spring Cup" {
		t.Errorf("Bob's subject = %q", got[1].subject)
	}
	var left int
	d.QueryRow("SELECT COUNT(*) FROM notifications WHERE emailed = 0").Scan(&left)
	if left != 0 {
		t.Errorf("%d notifications not marked emailed", left)
	}
}

func TestGameStartedOnceAfter8am(t *testing.T) {
	d, q, m := setup(t)
	seedGame(t, d, "active", "2026-10-29", "2026-11-30")
	addCat(t, d)
	// Dan hasn't visited since the game started, so he isn't in it yet; Eve
	// is blocked and Fay deleted her account.
	exec(t, d, `INSERT INTO users (id, email, name, email_token, blocked_at, deleted_at) VALUES
		(4, 'd@x.com', 'Dan', 't4', NULL, NULL),
		(5, 'e@x.com', 'Eve', 't5', datetime('now'), NULL),
		(6, 'f@x.com', 'Fay', 't6', NULL, datetime('now'))`)

	notify.Run(context.Background(), q, m, nil, now.Add(-3*time.Hour), loc)
	if got := outbox(t, d); len(got) != 0 {
		t.Fatalf("sent %d emails at 7 am", len(got))
	}
	notify.Run(context.Background(), q, m, nil, now, loc)
	notify.Run(context.Background(), q, m, nil, now.Add(time.Minute), loc)
	got := outbox(t, d)
	// Cat hasn't traded and Dan isn't in the game yet, but the start goes
	// to everyone with an account.
	var to []string
	for _, e := range got {
		to = append(to, e.to)
	}
	if strings.Join(to, " ") != "a@x.com b@x.com c@x.com d@x.com" {
		t.Fatalf("started email went to %v, want Alice, Bob, Cat and Dan", to)
	}
	if got[0].subject != "Spring Cup has started" || !strings.Contains(got[0].text, "Mon 30 Nov") ||
		!strings.Contains(got[0].text, "https://game.example/games/1") {
		t.Errorf("started email = %+v", got[0])
	}
}

// TestGameEmailPlacesShareTies: two players worth the same share a place,
// as on the site, and the next one comes after both.
func TestGameEmailPlacesShareTies(t *testing.T) {
	d, q, m := setup(t)
	seedGame(t, d, "finished", "2026-10-01", "2026-10-28")
	exec(t, d,
		`INSERT INTO users (id, email, name, email_token) VALUES (3, 'c@x.com', 'Cat', 't3')`,
		`INSERT INTO participants (id, game_id, user_id, cash_balance, portfolio_value) VALUES (3, 1, 3, 0, 110000000)`,
		`INSERT INTO transactions (participant_id, stock_id, type, quantity, price, total, converted_total) VALUES (3, 1, 'buy', 1, 1, 1, 1)`,
	)
	notify.Run(context.Background(), q, m, nil, now, loc)
	subjects := map[string]string{}
	for _, e := range outbox(t, d) {
		subjects[e.to] = e.subject
	}
	if subjects["a@x.com"] != "You won Spring Cup!" || subjects["c@x.com"] != "You won Spring Cup!" {
		t.Errorf("tied leaders: Alice %q, Cat %q; want both to have won", subjects["a@x.com"], subjects["c@x.com"])
	}
	if subjects["b@x.com"] != "Spring Cup results: you came 3rd of 3" {
		t.Errorf("Bob: %q, want 3rd of 3", subjects["b@x.com"])
	}
}

func TestGameEndingTomorrow(t *testing.T) {
	d, q, m := setup(t)
	seedGame(t, d, "active", "2026-10-01", "2026-10-30")
	addCat(t, d)
	notify.Run(context.Background(), q, m, nil, now, loc)
	got := outbox(t, d)
	if len(got) != 3 {
		t.Fatalf("queued %d emails, want 3", len(got))
	}
	// Cat has the most but no trade: she's told to trade, and Alice still leads.
	byTo := map[string]string{}
	for _, e := range got {
		byTo[e.to] = e.text
	}
	if !strings.Contains(byTo["a@x.com"], "You're 1st of 2") {
		t.Errorf("Alice's ending email = %q", byTo["a@x.com"])
	}
	if got[1].subject != "Spring Cup ends tomorrow" || !strings.Contains(byTo["b@x.com"], "You're 2nd of 2") {
		t.Errorf("Bob's ending email = %q", byTo["b@x.com"])
	}
	if !strings.Contains(byTo["c@x.com"], "You haven't made a trade yet") || strings.Contains(byTo["c@x.com"], "of 2") {
		t.Errorf("Cat's ending email = %q", byTo["c@x.com"])
	}
}

func TestResultsSkipOptedOutAndOldGames(t *testing.T) {
	d, q, m := setup(t)
	seedGame(t, d, "finished", "2026-10-01", "2026-10-28")
	addCat(t, d) // never traded: no results, and not in the top 3
	exec(t, d,
		`INSERT INTO games (id, created_by, name, status, base_currency, start_date, end_date) VALUES (2, 1, 'Old Cup', 'finished', 'USD', '2026-01-01', '2026-02-01')`,
		`INSERT INTO participants (game_id, user_id, cash_balance, portfolio_value) VALUES (2, 1, 0, 1)`,
		`INSERT INTO email_prefs (user_id, category, enabled) VALUES (2, 'games', 0)`,
	)
	notify.Run(context.Background(), q, m, nil, now, loc)
	got := outbox(t, d)
	if len(got) != 1 {
		t.Fatalf("queued %d emails, want only Alice's Spring Cup results: %+v", len(got), got)
	}
	if got[0].subject != "You won Spring Cup!" || !strings.Contains(got[0].text, "1. Alice: $1,100,000 (+10.0%)") ||
		!strings.Contains(got[0].text, "2. Bob: $950,000 (-5.0%)") {
		t.Errorf("results email = %+v", got[0])
	}
}

// fakePush records pushes.
type fakePush struct{ sent []push.Message }

func (f *fakePush) Send(_ context.Context, _ string, m push.Message) error {
	f.sent = append(f.sent, m)
	return nil
}

// New notifications are pushed to players with a phone: one push per player
// and setting, nothing from before push was set up, and nothing twice.
func TestPushNotifications(t *testing.T) {
	d, q, m := setup(t)
	exec(t, d,
		`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s1', 1, datetime('now', '+1 day'))`,
		`INSERT INTO push_devices (user_id, session_id, platform, token) VALUES (1, 's1', 'ios', 'tok')`,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (1, 'order_filled', 'Old', 'Before push.')`,
	)
	f := &fakePush{}
	p := push.New(q, f, nil)
	ctx := context.Background()

	notify.Run(ctx, q, m, p, now, loc) // starts the cursor after the old one
	if len(f.sent) != 0 {
		t.Fatalf("pushed the backlog: %+v", f.sent)
	}
	exec(t, d,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (1, 'live', 'Rob is live now', 'Q&A on TikTok.')`,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (2, 'live', 'Rob is live now', 'Bob has no phone.')`,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (1, 'new_listing', 'New listing', 'Admins only.')`,
	)
	notify.Run(ctx, q, m, p, now, loc)
	if len(f.sent) != 1 || f.sent[0].Title != "Rob is live now" || f.sent[0].URL != "/learn/live" {
		t.Fatalf("pushes = %+v, want Rob is live to Alice", f.sent)
	}

	exec(t, d,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (1, 'order_filled', 'Order filled', 'Bought 10 AAPL.')`,
		`INSERT INTO notifications (user_id, type, title, message) VALUES (1, 'order_filled', 'Order filled', 'Bought 5 MSFT.')`,
	)
	notify.Run(ctx, q, m, p, now, loc)
	notify.Run(ctx, q, m, p, now, loc)
	if len(f.sent) != 2 || f.sent[1].Title != "2 updates" || f.sent[1].URL != "/notifications" {
		t.Fatalf("pushes = %+v, want one grouped push for the two orders", f.sent)
	}
}
