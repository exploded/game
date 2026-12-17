package handler

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	game "github.com/exploded/game"
	"github.com/exploded/game/internal/auth"
	"github.com/exploded/game/internal/market"
	_ "modernc.org/sqlite"
)

// OpenDB opens (or creates) the SQLite database, applies the schema and runs
// migrations.
//
// PRAGMAs must use modernc.org/sqlite's `_pragma=name(value)` form. The
// mattn/go-sqlite3 style (`_journal_mode=WAL`, `_foreign_keys=on`, ...) is
// silently discarded by this driver, which left production on a rollback
// journal with foreign keys off and no busy timeout.
func OpenDB(dbPath, schema string) (*sql.DB, error) {
	absPath, err := filepath.Abs(dbPath)
	if err != nil {
		return nil, fmt.Errorf("resolving db path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0755); err != nil {
		return nil, err
	}
	dsn := absPath +
		"?_pragma=busy_timeout(5000)" + // wait rather than failing on a locked db
		"&_pragma=journal_mode(WAL)" + // readers don't block the writer
		"&_pragma=synchronous(NORMAL)" + // safe in WAL mode; far fewer fsyncs
		"&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}

	// A wrong DSN dialect fails silently, so check the PRAGMAs landed.
	var journalMode string
	var foreignKeys int
	if err := db.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil {
		db.Close()
		return nil, fmt.Errorf("reading journal_mode: %w", err)
	}
	if err := db.QueryRow("PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		db.Close()
		return nil, fmt.Errorf("reading foreign_keys: %w", err)
	}
	if !strings.EqualFold(journalMode, "wal") || foreignKeys != 1 {
		slog.Warn("sqlite pragmas not applied - check the DSN syntax",
			"journal_mode", journalMode, "foreign_keys", foreignKeys)
	}

	if err := dropGameWatchlist(db); err != nil {
		db.Close()
		return nil, err
	}
	if err := rebuildUserAchievements(db); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("applying schema: %w", err)
	}
	if err := runMigrations(db); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// addedColumns are columns added after their table was first created.
// schema.sql already has them, so they only matter for older databases.
var addedColumns = []struct{ table, column, ddl string }{
	{"users", "deleted_at", "TEXT DEFAULT NULL"},
	{"users", "avatar_id", "INTEGER DEFAULT NULL REFERENCES avatars(id)"},
	{"games", "referral_bonus_pct", "INTEGER NOT NULL DEFAULT 1"},
	{"games", "credit_interest_rate", "INTEGER NOT NULL DEFAULT 525"},
	{"games", "limit_orders", "INTEGER NOT NULL DEFAULT 0"},
	{"stock_profiles", "logo", "TEXT NOT NULL DEFAULT ''"},
	{"users", "last_game_id", "INTEGER DEFAULT NULL REFERENCES games(id) ON DELETE SET NULL"},
	{"limit_orders", "kind", "TEXT NOT NULL DEFAULT 'limit'"},
	{"notifications", "emailed", "INTEGER NOT NULL DEFAULT 0"},
	{"games", "quarter", "TEXT DEFAULT NULL"},
	{"questions", "topic_id", "INTEGER DEFAULT NULL REFERENCES topics(id) ON DELETE SET NULL"},
	{"questions", "answer_video_id", "INTEGER DEFAULT NULL REFERENCES videos(id) ON DELETE SET NULL"},
	{"questions", "answer_seconds", "INTEGER NOT NULL DEFAULT 0"},
	{"questions", "live_event_id", "INTEGER DEFAULT NULL REFERENCES live_events(id) ON DELETE SET NULL"},
	{"questions", "answer_mailed", "INTEGER NOT NULL DEFAULT 1"},
	{"holdings", "cost_basis", "INTEGER NOT NULL DEFAULT 0"},
	{"videos", "hide_stocks", "INTEGER NOT NULL DEFAULT 0"},
	{"games", "after_hours_trading", "INTEGER NOT NULL DEFAULT 1"},
	{"game_invites", "email", "TEXT DEFAULT NULL"},
	{"users", "last_seen", "TEXT DEFAULT NULL"},
	{"stocks", "history_fetched_at", "TEXT DEFAULT NULL"},
	{"price_fetch_log", "mode", "TEXT NOT NULL DEFAULT 'daily'"},
	{"price_fetch_log", "symbols_ok", "INTEGER NOT NULL DEFAULT 0"},
	{"games", "fx_fee", "INTEGER NOT NULL DEFAULT 50"},
	{"price_fetch_log", "symbols_skipped", "INTEGER NOT NULL DEFAULT 0"},
	{"users", "blocked_at", "TEXT DEFAULT NULL"},
	{"lobby_messages", "blocked_reason", "TEXT NOT NULL DEFAULT ''"},
	{"users", "age_confirmed_at", "TEXT DEFAULT NULL"},
	{"activity_feed", "stock_id", "INTEGER DEFAULT NULL REFERENCES stocks(id) ON DELETE SET NULL"},
	{"stock_news", "shown", "INTEGER NOT NULL DEFAULT 0"},
	{"participants", "traded", "INTEGER NOT NULL DEFAULT 0"},
	{"courses", "art", "TEXT NOT NULL DEFAULT ''"},
	{"courses", "vimeo_folder", "TEXT NOT NULL DEFAULT ''"},
	{"courses", "vimeo_thumbs", "INTEGER NOT NULL DEFAULT 0"},
	{"courses", "cover_version", "INTEGER NOT NULL DEFAULT 0"},
	{"stocks", "listing", "TEXT NOT NULL DEFAULT 'sp500'"},
	{"videos", "classify_attempts", "INTEGER NOT NULL DEFAULT 0"},
	{"video_stocks", "source", "TEXT NOT NULL DEFAULT 'claude'"},
	{"users", "is_adviser", "INTEGER NOT NULL DEFAULT 0"},
}

// onceMigrations run exactly once per database, in order. Each is recorded in
// schema_migrations in the same transaction as its statement, so a crash
// midway leaves it unrecorded and it retries on the next start.
var onceMigrations = []struct{ name, stmt string }{
	// Old Finnhub news, cleared so TickerTick can repopulate.
	{"clear-finnhub-news", "DELETE FROM stock_news"},
	// Duplicated the UNIQUE(stock_id, date) index, which SQLite also scans
	// backwards for ORDER BY date DESC. Only cost space and insert time.
	{"drop-idx-prices-stock-date", "DROP INDEX IF EXISTS idx_prices_stock_date"},
	// TickerTick matched ASX codes to unrelated US companies. ASX news is no
	// longer fetched, so clear what it stored.
	{"clear-asx-news", "DELETE FROM stock_news WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'asx')"},
	// Notifications from before email existed mustn't all be emailed at once.
	{"mark-old-notifications-emailed", "UPDATE notifications SET emailed = 1"},
	// Not in schema.sql, which runs before addedColumns adds emailed.
	{"idx-notifications-emailed", "CREATE INDEX IF NOT EXISTS idx_notifications_emailed ON notifications(emailed) WHERE emailed = 0"},
	// One game per quarter. Not in schema.sql, which runs before addedColumns
	// adds quarter.
	{"idx-games-quarter", "CREATE UNIQUE INDEX IF NOT EXISTS idx_games_quarter ON games(quarter) WHERE quarter IS NOT NULL"},
	// Games went monthly on 1 November 2026. The Oct–Dec game ends on 31
	// October as October's game, and the Jan–Mar game goes (with anyone who
	// joined it early); the scheduler creates November's and December's.
	{"monthly-games-october", `UPDATE games SET
		quarter = '2026-10',
		end_date = '2026-10-31',
		name = CASE WHEN name = 'Oct–Dec 2026' THEN 'October 2026' ELSE name END,
		description = CASE WHEN description = 'Three months to grow $1,000,000. The biggest portfolio when the game ends wins.'
			THEN 'One month to grow $1,000,000. The biggest portfolio when the game ends wins.' ELSE description END
		WHERE quarter = '2026-Q4'`},
	{"monthly-games-drop-2027-q1", "DELETE FROM games WHERE quarter = '2027-Q1' AND status = 'pending'"},
	// The Learn topics. Admins rename or add them on /admin/learn/topics;
	// Claude reads each description when it sorts a video.
	{"seed-topics", `INSERT OR IGNORE INTO topics (slug, name, description, sort_order) VALUES
		('retirement', 'Retirement', 'Planning for and living in retirement: how much is enough, drawing an income, the Age Pension, when to retire.', 1),
		('super', 'Superannuation', 'Super funds, contributions, salary sacrifice, transfer balance caps, SMSFs, choosing a fund.', 2),
		('investing', 'Investing basics', 'Getting started, risk and return, diversification, balanced vs growth portfolios, compounding, investor behaviour.', 3),
		('shares', 'Shares and ETFs', 'Individual stocks, ETFs, managed funds, dividends, the ASX and overseas markets.', 4),
		('property', 'Property and real estate', 'Investment property, negative gearing, property vs shares, REITs.', 5),
		('first-home', 'Buying a home', 'Saving a deposit, first home buyer schemes, borrowing, renting vs buying.', 6),
		('saving', 'Saving and budgeting', 'Budgets, emergency funds, saving habits, money for young people.', 7),
		('debt', 'Debt and mortgages', 'Paying off the mortgage vs investing, offset accounts, credit cards, personal debt.', 8),
		('estate', 'Inheritance and estate planning', 'Wills, inheritances, passing on wealth, death benefits, powers of attorney.', 9),
		('tax', 'Tax', 'Capital gains, tax on super and investments, franking credits, structures.', 10),
		('insurance', 'Insurance', 'Life, TPD, income protection, insurance inside super.', 11),
		('markets', 'Markets and the economy', 'Market volatility and crashes, interest rates, inflation, market news.', 12),
		('aged-care', 'Aged care', 'Aged care costs, accommodation deposits, helping ageing parents.', 13),
		('advice', 'Financial advice', 'Working with an adviser, fees, DIY vs professional advice.', 14)`},
	// Not in schema.sql, which runs before addedColumns adds them.
	{"idx-questions-topic", "CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(topic_id) WHERE topic_id IS NOT NULL"},
	// Holdings kept only a rounded-down average price. Start each total
	// from it; trades from now on keep it exact.
	{"holdings-cost-basis", "UPDATE holdings SET cost_basis = quantity * avg_cost"},
	// Interest on cash started at the 1% default. Match Macquarie's 5.25% in
	// games still to come or running, unless an admin chose a rate.
	{"interest-5-25", "UPDATE games SET credit_interest_rate = 525 WHERE status IN ('pending', 'active') AND credit_interest_rate = 100"},
	// Until 30 October 2026 production ran the dev-only fake price feed, which
	// walked AUD/USD from 0.66 down to 0.11. The scheduler refetches real
	// rates once the table is empty.
	{"real-exchange-rates", "DELETE FROM exchange_rates"},
	// The one trade that used the fake rate: 3 IBM at US$255.07 cost
	// A$7,175.57 at 0.106641 instead of A$1,088.98 at 0.70268. Refund the
	// difference, then fix the trade. Both match only the bad trade.
	{"fix-fake-rate-trade-cash", `UPDATE participants SET cash_balance = cash_balance + 608659
		WHERE id = (SELECT participant_id FROM transactions
			WHERE id = 21 AND exchange_rate_used = 106641 AND converted_total = 717557)`},
	{"fix-fake-rate-trade", `UPDATE transactions SET converted_total = 108898, exchange_rate_used = 702680
		WHERE id = 21 AND exchange_rate_used = 106641 AND converted_total = 717557`},
	// Orders are now cancelled when their game ends. Cancel those left open
	// in games that ended before that, quietly.
	{"cancel-orders-in-ended-games", `UPDATE limit_orders SET status = 'cancelled'
		WHERE status = 'open' AND participant_id IN (
			SELECT p.id FROM participants p JOIN games g ON g.id = p.game_id
			WHERE g.status IN ('finished', 'cancelled'))`},
	// The fetch log had a row per batch; now it has one per run, with its
	// mode. The old rows can't be read as runs.
	{"fetch-log-per-run", "DELETE FROM price_fetch_log"},
	// ASX stocks went on 30 October 2026: there's no ASX data licence, so they
	// had no prices. The two finished March test games traded them, so those
	// games go first, with everything that cascades from them. A running game
	// that still holds one keeps it, and so does the stock.
	{"drop-asx-games", `DELETE FROM games WHERE status IN ('finished', 'cancelled') AND id IN (
		SELECT p.game_id FROM participants p WHERE p.id IN (
			SELECT participant_id FROM transactions WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'asx')
			UNION SELECT participant_id FROM holdings WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'asx')
			UNION SELECT participant_id FROM limit_orders WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'asx')))`},
	{"drop-asx-watchlist", "DELETE FROM watchlist WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'asx')"},
	{"drop-asx-stocks", `DELETE FROM stocks WHERE market = 'asx'
		AND id NOT IN (SELECT stock_id FROM transactions)
		AND id NOT IN (SELECT stock_id FROM holdings)
		AND id NOT IN (SELECT stock_id FROM limit_orders)`},
	// The fake price feed (see real-exchange-rates) also walked every stock's
	// row for the day every 30 seconds until midnight UTC, rounding down each
	// time. It made the weekend rows, dragged cheap stocks to its $1.00 floor
	// (Ford closed at $1.00 on 29 October) and pulled down every close after
	// the nightly fetch. The February–March rows were seeded test data. The
	// daily fetch only rewrites the latest day, so drop the lot and let the
	// backfill reload each stock's full history from Twelve Data.
	{"real-stock-prices", "DELETE FROM stock_prices WHERE stock_id IN (SELECT id FROM stocks WHERE market = 'sp500')"},
	{"real-stock-prices-refetch", "UPDATE stocks SET history_fetched_at = NULL WHERE market = 'sp500'"},
	// The 13 contact messages sent by 30 October 2026 were all spam (SEO
	// pitches and one bot), none from a player. Later ones are kept.
	{"drop-contact-spam", "DELETE FROM contact_messages WHERE id <= 13"},
	// Game chat went on 31 October 2026; players talk in the lobby instead.
	{"drop-game-chat", "DROP TABLE IF EXISTS game_messages"},
	// Unused since monthly games: nothing could add a starting stock or a
	// game template. Dropped on 31 October 2026.
	{"drop-starting-stocks", "DROP TABLE IF EXISTS game_starting_stocks"},
	{"drop-game-templates", "DROP TABLE IF EXISTS game_templates"},
	// James's cancelled "Test 3" game, from before monthly games. It had no
	// trades; its two open orders, invites and email go with it.
	{"drop-test-3-game", "DELETE FROM games WHERE id = 3 AND name = 'Test 3' AND status = 'cancelled'"},
	// Block changed its ticker from SQ to XYZ in January 2025. Rename the row,
	// keeping its prices and holdings, before SeedStocks would add XYZ anew.
	{"rename-sq-xyz", `UPDATE stocks SET symbol = 'XYZ' WHERE symbol = 'SQ' AND market = 'sp500'
		AND NOT EXISTS (SELECT 1 FROM stocks WHERE symbol = 'XYZ' AND market = 'sp500')`},
	// Trades in the activity feed name their stock from 1 November 2026, so
	// the page can show the company. Earlier ones only had the symbol in the
	// text ("bought 3 shares of AAPL with a limit order"): take the word after
	// " of ".
	{"activity-feed-stock-id", `UPDATE activity_feed SET stock_id = (
			SELECT s.id FROM stocks s
			WHERE s.symbol = substr(substr(detail, instr(detail, ' of ') + 4), 1,
				instr(substr(detail, instr(detail, ' of ') + 4) || ' ', ' ') - 1)
			ORDER BY s.market = 'sp500' DESC LIMIT 1)
		WHERE action IN ('buy', 'sell') AND stock_id IS NULL AND instr(detail, ' of ') > 0`},
	// Finnhub's analyst ratings. Nothing has filled the table since the move
	// to Twelve Data. Dropped on 1 November 2026.
	{"drop-stock-recommendations", "DROP TABLE IF EXISTS stock_recommendations"},
	// News stored before 2 November 2026 wasn't filtered: shopping deals,
	// filler and paywalled sites. Clear it so the next fetch refills it
	// through the filter, which also needs one row per stock and URL.
	{"clear-unfiltered-news", "DELETE FROM stock_news"},
	// Not in schema.sql, which runs first and would fail on an older
	// database holding the same URL twice.
	{"idx-stock-news-url", "CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_news_url ON stock_news(stock_id, url)"},
	// Until 6 November 2026 a story was stored again if its URL differed only
	// by a tracking tag (fool.com's ?source=...), so CAH showed one
	// transcript twice. Keep one of each headline per site, the shown one
	// first.
	{"dedupe-stock-news-headlines", `DELETE FROM stock_news WHERE EXISTS (
			SELECT 1 FROM stock_news o WHERE o.stock_id = stock_news.stock_id
				AND lower(o.source) = lower(stock_news.source)
				AND lower(o.headline) = lower(stock_news.headline)
				AND (o.shown > stock_news.shown OR (o.shown = stock_news.shown AND o.id < stock_news.id)))`},
	// Until 5 November 2026 a TikTok stream ended 5 minutes after Rob did,
	// when the checks off air ran out. End earlier ones at the last check
	// that found them on air, so their length is right.
	{"tiktok-live-ended-at", `UPDATE live_events SET ended_at = (
			SELECT MAX(c.checked_at) FROM tiktok_live_checks c WHERE c.event_id = live_events.id AND c.result = 'live')
		WHERE platform = 'tiktok' AND status = 'ended'
			AND EXISTS (SELECT 1 FROM tiktok_live_checks c WHERE c.event_id = live_events.id AND c.result = 'live')`},

	// The leaderboard (docs/capacity.md). Until 6 November 2026 every view
	// looked through each player's trades to see who had traded: 130 ms at
	// 10,000 players. participants.traded keeps the answer, set by a trigger
	// (sql/triggers.sql) from here on. This fills it in for the trades
	// already stored. The indexes aren't in schema.sql, which runs before
	// addedColumns adds the columns.
	{"participants-traded-flags", `UPDATE participants SET
			traded = EXISTS (SELECT 1 FROM transactions t WHERE t.participant_id = participants.id)`},
	// A game's ranked players, best first, with user_id so the counts that
	// leave out blocked players need only the index.
	{"idx-participants-ranked", "CREATE INDEX IF NOT EXISTS idx_participants_ranked ON participants(game_id, traded, portfolio_value DESC, user_id)"},
	// The few blocked users, which the leaderboard leaves out.
	{"idx-users-blocked", "CREATE INDEX IF NOT EXISTS idx_users_blocked ON users(id) WHERE blocked_at IS NOT NULL"},
	// Ticker changes in November 2026, renamed in place like SQ to XYZ:
	// Marsh McLennan now trades as MRSH and Fiserv moved to the Nasdaq as
	// FISV. Twelve Data still answered to the old symbols, days late. Clearing
	// history_fetched_at was meant to refetch the missing days, but the
	// backfill skips any stock with 30 days of prices, so it does nothing:
	// MRSH has no prices for 9 and 10 November 2026, and FISV none for 10
	// November. Left as run on prod.
	{"rename-mmc-mrsh", `UPDATE stocks SET symbol = 'MRSH', history_fetched_at = NULL WHERE symbol = 'MMC' AND market = 'sp500'
		AND NOT EXISTS (SELECT 1 FROM stocks WHERE symbol = 'MRSH' AND market = 'sp500')`},
	{"rename-fi-fisv", `UPDATE stocks SET symbol = 'FISV', history_fetched_at = NULL WHERE symbol = 'FI' AND market = 'sp500'
		AND NOT EXISTS (SELECT 1 FROM stocks WHERE symbol = 'FISV' AND market = 'sp500')`},
	// Kimberly-Clark bought Kenvue: its last trade was on 30 October 2026.
	// Nobody held it or had an order in it. Hidden rather than deleted, so
	// past trades still name it.
	{"deactivate-kvue", "UPDATE stocks SET is_active = 0 WHERE symbol = 'KVUE' AND market = 'sp500'"},
	// Rob dropped the Bitcoin stocks on 17 November 2026. Nobody held IBIT
	// or MSTR or had an order in them. Hidden rather than deleted, so past
	// trades still name them.
	{"deactivate-crypto", "UPDATE stocks SET is_active = 0 WHERE symbol IN ('IBIT', 'MSTR') AND market = 'sp500'"},
	// Rob dropped Rob's Picks on 17 November 2026: a licensed adviser's
	// list of stocks read as advice. The stocks page opens on Biggest.
	{"drop-stock-picks", "DROP TABLE IF EXISTS stock_picks"},
	// Rob dropped players' own AI trading (the API, MCP and OAuth) on 17
	// November 2026. The tokens go with it.
	{"drop-ai-tables", `DROP TABLE IF EXISTS api_tokens;
		DROP TABLE IF EXISTS oauth_codes;
		DROP TABLE IF EXISTS oauth_clients;
		DROP TABLE IF EXISTS api_idempotency;
		DROP TABLE IF EXISTS ai_order_days`},
	// TikTok sent a stream title starting with U+FFFC (a sticker's place
	// holder), which showed as a box in the live banner on 18 November
	// 2026. media.cleanTitle drops it now; this cleans titles already stored.
	{"strip-fffc-live-titles", `UPDATE live_events SET title = trim(replace(title, char(65532), ''))
		WHERE instr(title, char(65532)) > 0`},
	// TikTok's player wouldn't play in Chrome on a PC or Safari on an
	// iPhone, and every TikTok of Rob's is also a YouTube Short, so on 18
	// November 2026 (Anne agreed) short videos come from YouTube only and
	// TikTok is used just for spotting Rob's live streams. The TikTok
	// videos go (their topics, stocks and thumbs cascade; a question or
	// stream pointing at one keeps no video), and with them the cached
	// covers, the TikTok sign-in and the player switch.
	{"drop-tiktok-videos", `DELETE FROM videos WHERE platform = 'tiktok';
		DROP TABLE IF EXISTS video_thumbs;
		DROP TABLE IF EXISTS oauth_tokens;
		DELETE FROM media_state WHERE key = 'tiktok_player'`},
}

// droppedColumns are columns taken out of schema.sql. Older databases still
// have them until runMigrations drops them.
var droppedColumns = []struct{ table, column string }{
	// Private players and private games went on 31 October 2026: everyone's
	// standing and trades are shown to the other players.
	{"games", "is_public"},
	{"games", "portfolio_visibility"},
	{"participants", "is_public"},
	{"activity_feed", "is_public"},
	// Game settings that were stored and copied but never did anything, and
	// game templates and recurring games (replaced by monthly games). Dropped
	// on 31 October 2026.
	{"games", "recurring_interval"},
	{"games", "parent_game_id"},
	{"games", "template_id"},
	{"games", "leverage_interest_rate"},
	{"games", "min_stock_price"},
	{"games", "max_stock_price"},
	{"games", "margin_trading"},
	{"games", "stop_loss"},
	{"games", "fractional_shares"},
	// Google profile photos, from before email sign-in.
	{"users", "picture_url"},
	// Per-player AI order limits, set at /admin/users until 10 November 2026.
	{"users", "ai_orders_per_day"},
	// Players' own AI trading, dropped on 17 November 2026: the game
	// setting, the mark on each trade, order and feed row, and the
	// leaderboard's robot.
	{"games", "ai_trading"},
	{"transactions", "source"},
	{"limit_orders", "source"},
	{"activity_feed", "source"},
	{"participants", "uses_ai"},
	// Company dividend figures from Twelve Data. Players get no dividends,
	// so the stock page doesn't show them.
	{"stock_profiles", "forward_div_rate"},
	{"stock_profiles", "forward_div_yield"},
	{"stock_profiles", "trailing_div_rate"},
	{"stock_profiles", "trailing_div_yield"},
	{"stock_profiles", "avg_div_yield_5y"},
	{"stock_profiles", "payout_ratio"},
	{"stock_profiles", "dividend_frequency"},
	{"stock_profiles", "dividend_date"},
	// Finnhub figures that nothing has filled since the move to Twelve Data.
	// Dropped on 1 November 2026, with stock_recommendations.
	{"stock_profiles", "ipo_date"},
	{"stock_profiles", "peers"},
	{"stock_profiles", "ex_dividend_date"},
}

// droppedTriggers are triggers taken out of sql/triggers.sql. They go
// before droppedColumns: SQLite won't drop a column a trigger names.
var droppedTriggers = []string{
	// They kept participants.uses_ai, dropped on 17 November 2026.
	// participants_first_trade replaces the first.
	"participants_traded",
	"participants_ai_order",
}

func runMigrations(db *sql.DB) error {
	for _, t := range droppedTriggers {
		if _, err := db.Exec("DROP TRIGGER IF EXISTS " + t); err != nil {
			return fmt.Errorf("dropping trigger %s: %w", t, err)
		}
	}
	for _, c := range droppedColumns {
		var n int
		if err := db.QueryRow(
			"SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?", c.table, c.column,
		).Scan(&n); err != nil {
			return fmt.Errorf("checking %s.%s: %w", c.table, c.column, err)
		}
		if n == 0 {
			continue
		}
		if _, err := db.Exec(fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s", c.table, c.column)); err != nil {
			return fmt.Errorf("dropping %s.%s: %w", c.table, c.column, err)
		}
		slog.Info("dropped column", "table", c.table, "column", c.column)
	}
	for _, c := range addedColumns {
		var n int
		if err := db.QueryRow(
			"SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?", c.table, c.column,
		).Scan(&n); err != nil {
			return fmt.Errorf("checking %s.%s: %w", c.table, c.column, err)
		}
		if n > 0 {
			continue
		}
		if _, err := db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", c.table, c.column, c.ddl)); err != nil {
			return fmt.Errorf("adding %s.%s: %w", c.table, c.column, err)
		}
		slog.Info("added column", "table", c.table, "column", c.column)
	}
	// After addedColumns: a trigger naming a column that isn't there yet
	// stops SQLite dropping any column (sql/triggers.sql).
	if _, err := db.Exec(game.Triggers); err != nil {
		return fmt.Errorf("creating triggers: %w", err)
	}
	// After addedColumns, so the old users table has every column it copies.
	if err := rebuildUsersTable(db); err != nil {
		return err
	}

	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		name       TEXT PRIMARY KEY,
		applied_at TEXT NOT NULL DEFAULT (datetime('now'))
	)`); err != nil {
		return fmt.Errorf("creating schema_migrations: %w", err)
	}

	// Before schema_migrations existed, clear-finnhub-news marked itself done
	// by creating a guard table. Carry that over so it doesn't run again.
	var guard int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_m_clear_finnhub_news'",
	).Scan(&guard); err != nil {
		return fmt.Errorf("checking legacy guard table: %w", err)
	}
	if guard > 0 {
		if _, err := db.Exec("INSERT OR IGNORE INTO schema_migrations (name) VALUES ('clear-finnhub-news')"); err != nil {
			return fmt.Errorf("recording legacy migration: %w", err)
		}
		if _, err := db.Exec("DROP TABLE _m_clear_finnhub_news"); err != nil {
			return fmt.Errorf("dropping legacy guard table: %w", err)
		}
	}

	if err := applyOnce(db, onceMigrations); err != nil {
		return err
	}
	return hashSessionIDs(db)
}

// hashSessionIDs replaces each stored session ID with its SHA-256
// (auth.SessionKey), once, recorded in schema_migrations as
// hash-session-ids. Until 19 November 2026 sessions.id held the cookie
// itself, so a copy of the database could sign in as anyone. Hashing in place
// keeps everyone signed in. SQLite has no SHA-256, so it runs in Go.
func hashSessionIDs(db *sql.DB) error {
	const name = "hash-session-ids"
	var done int
	if err := db.QueryRow("SELECT COUNT(*) FROM schema_migrations WHERE name = ?", name).Scan(&done); err != nil {
		return fmt.Errorf("checking migration %s: %w", name, err)
	}
	if done > 0 {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("begin migration %s: %w", name, err)
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id FROM sessions")
	if err != nil {
		return fmt.Errorf("migration %s: %w", name, err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return fmt.Errorf("migration %s: %w", name, err)
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("migration %s: %w", name, err)
	}
	for _, id := range ids {
		if _, err := tx.Exec("UPDATE sessions SET id = ? WHERE id = ?", auth.SessionKey(id), id); err != nil {
			return fmt.Errorf("migration %s: %w", name, err)
		}
	}
	if _, err := tx.Exec("INSERT INTO schema_migrations (name) VALUES (?)", name); err != nil {
		return fmt.Errorf("recording migration %s: %w", name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit migration %s: %w", name, err)
	}
	slog.Info("applied migration", "name", name, "rows", len(ids))
	return nil
}

// seedMigrations are onceMigrations that add content: some need the stocks
// SeedStocks inserts, so they run after it, from RunSeedMigrations. Tests that
// don't call it start without them.
var seedMigrations = []struct{ name, stmt string }{
	// Rob's courses from the CPW site (courses_cpw.go).
	{"import-cpw-courses", importCPWCourses},
	{"import-cpw-lessons", importCPWLessons},
	// Rob's 2026 courses, as drafts (courses_2026.go).
	{"import-2026-courses", import2026Courses},
	// Each 2026 course's Vimeo folder, so Fill from Vimeo opens filled in.
	{"courses-2026-vimeo-folders", courses2026VimeoFolders},
	// Rob's investment presentation, as an eleventh course.
	{"import-investment-course", importInvestmentCourse},
	// Until 19 November 2026 which list a stock was on came from the Go
	// lists in internal/market/symbols.go; since then it's stocks.listing,
	// which admins change at /admin/stocks.
	{"stocks-listing", stockListingSQL()},
}

// stockListingSQL sets stocks.listing from market's seed lists, for
// databases that had the stocks before the column.
func stockListingSQL() string {
	var b strings.Builder
	for _, l := range []struct {
		listing string
		stocks  []market.StockInfo
	}{{"aus", market.AusUS}, {"intl", market.OtherUS}, {"us", market.MoreUS}} {
		syms := make([]string, len(l.stocks))
		for i, s := range l.stocks {
			syms[i] = "'" + strings.ReplaceAll(s.Symbol, "'", "''") + "'"
		}
		fmt.Fprintf(&b, "UPDATE stocks SET listing = '%s' WHERE market = 'sp500' AND symbol IN (%s);\n",
			l.listing, strings.Join(syms, ", "))
	}
	return b.String()
}

// RunSeedMigrations applies seedMigrations. Call it after market.SeedStocks.
func RunSeedMigrations(db *sql.DB) error {
	return applyOnce(db, seedMigrations)
}

// applyOnce runs each migration not yet recorded in schema_migrations,
// recording it in the same transaction.
func applyOnce(db *sql.DB, migrations []struct{ name, stmt string }) error {
	for _, m := range migrations {
		var done int
		if err := db.QueryRow("SELECT COUNT(*) FROM schema_migrations WHERE name = ?", m.name).Scan(&done); err != nil {
			return fmt.Errorf("checking migration %s: %w", m.name, err)
		}
		if done > 0 {
			continue
		}
		tx, err := db.Begin()
		if err != nil {
			return fmt.Errorf("begin migration %s: %w", m.name, err)
		}
		res, err := tx.Exec(m.stmt)
		if err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %s: %w", m.name, err)
		}
		if _, err := tx.Exec("INSERT INTO schema_migrations (name) VALUES (?)", m.name); err != nil {
			tx.Rollback()
			return fmt.Errorf("recording migration %s: %w", m.name, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %s: %w", m.name, err)
		}
		rows, _ := res.RowsAffected()
		slog.Info("applied migration", "name", m.name, "rows", rows)
	}
	return nil
}

// dropGameWatchlist drops the watchlist table while it's still keyed by
// participant, so schema.sql makes it again keyed by user. Until 1 November
// 2026 each game had its own watchlist, which a new month's game left empty.
// The old lists are thrown away, not merged.
func dropGameWatchlist(db *sql.DB) error {
	var n int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM pragma_table_info('watchlist') WHERE name = 'participant_id'",
	).Scan(&n); err != nil {
		return fmt.Errorf("checking watchlist.participant_id: %w", err)
	}
	if n == 0 {
		return nil
	}
	if _, err := db.Exec("DROP TABLE watchlist"); err != nil {
		return fmt.Errorf("dropping the per-game watchlist: %w", err)
	}
	slog.Info("dropped the per-game watchlist")
	return nil
}

// rebuildUserAchievements takes game_id out of user_achievements, so each
// badge is earned once per player rather than once per game (until 1
// November 2026). SQLite can't drop a column in a UNIQUE constraint, so it
// copies the table, keeping the first time each player earned each badge. It
// does nothing once game_id is gone.
func rebuildUserAchievements(db *sql.DB) error {
	var n int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM pragma_table_info('user_achievements') WHERE name = 'game_id'",
	).Scan(&n); err != nil {
		return fmt.Errorf("checking user_achievements.game_id: %w", err)
	}
	if n == 0 {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, stmt := range []string{
		`CREATE TABLE user_achievements_new (
			id             INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			achievement_id INTEGER NOT NULL REFERENCES achievements(id),
			earned_at      TEXT    NOT NULL DEFAULT (datetime('now')),
			UNIQUE(user_id, achievement_id)
		)`,
		`INSERT INTO user_achievements_new (user_id, achievement_id, earned_at)
			SELECT user_id, achievement_id, MIN(earned_at) FROM user_achievements
			GROUP BY user_id, achievement_id ORDER BY MIN(id)`,
		"DROP TABLE user_achievements",
		"ALTER TABLE user_achievements_new RENAME TO user_achievements",
	} {
		if _, err := tx.Exec(stmt); err != nil {
			return fmt.Errorf("rebuilding user_achievements: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	slog.Info("badges are now earned once per player")
	return nil
}

// rebuildUsersTable moves a database from Google sign-in to email sign-in.
// SQLite can't drop a UNIQUE column, so it copies users into a new table
// without google_id, keeping each id so every foreign key still points at the
// same person, and gives each user an email_token. It does nothing once
// google_id is gone.
func rebuildUsersTable(db *sql.DB) error {
	var n int
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM pragma_table_info('users') WHERE name = 'google_id'",
	).Scan(&n); err != nil {
		return fmt.Errorf("checking users.google_id: %w", err)
	}
	if n == 0 {
		return nil
	}

	// Dropping users with foreign keys on would cascade or fail, and the
	// PRAGMA is ignored inside a transaction, so pin one connection and turn
	// them off around it.
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return err
	}
	defer conn.ExecContext(ctx, "PRAGMA foreign_keys = ON")

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, stmt := range []string{
		`CREATE TABLE users_new (
			id          INTEGER PRIMARY KEY AUTOINCREMENT,
			email       TEXT    NOT NULL UNIQUE,
			name        TEXT    NOT NULL,
			is_admin    INTEGER NOT NULL DEFAULT 0,
			avatar_id   INTEGER REFERENCES avatars(id),
			created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
			last_login  TEXT    NOT NULL DEFAULT (datetime('now')),
			last_seen   TEXT,
			deleted_at  TEXT,
			last_game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
			email_token TEXT    NOT NULL UNIQUE,
			blocked_at  TEXT
		)`,
		`INSERT INTO users_new (id, email, name, is_admin, avatar_id,
			created_at, last_login, last_seen, deleted_at, last_game_id, email_token, blocked_at)
		 SELECT id, lower(email), name, is_admin, avatar_id,
			created_at, last_login, last_seen, deleted_at, last_game_id, lower(hex(randomblob(16))), blocked_at
		 FROM users`,
		`DROP TABLE users`,
		`ALTER TABLE users_new RENAME TO users`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("rebuilding users: %w", err)
		}
	}
	// Production once ran with foreign keys off, so older rows may already
	// point at missing users. Report them rather than refusing to start.
	var broken int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&broken); err != nil {
		return err
	}
	if broken > 0 {
		slog.Warn("foreign_key_check found broken references after rebuilding users", "rows", broken)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	slog.Info("rebuilt users table for email sign-in")
	return nil
}
