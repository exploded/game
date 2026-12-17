-- =============================================================================
-- Users
-- =============================================================================

-- name: CreateUser :one
INSERT INTO users (email, name, email_token)
VALUES (?, ?, ?)
RETURNING *;

-- name: TouchLastLogin :exec
UPDATE users SET last_login = datetime('now') WHERE id = ?;

-- name: TouchLastSeen :exec
UPDATE users SET last_seen = datetime('now') WHERE id = ?;

-- Marks the user seen if they haven't been since since_at (UTC, today's
-- local midnight). One row changed means this is their first request of the
-- day, which internal/stats counts; two requests at once can't both change it.
-- name: TouchLastSeenSince :execrows
UPDATE users SET last_seen = datetime('now')
WHERE id = sqlc.arg(id) AND (last_seen IS NULL OR last_seen < CAST(sqlc.arg(since_at) AS TEXT));

-- name: UpdateUserName :exec
UPDATE users SET name = ? WHERE id = ?;

-- name: ConfirmUserAge :exec
UPDATE users SET age_confirmed_at = datetime('now') WHERE id = ?;

-- name: GetUserByEmailToken :one
SELECT * FROM users WHERE email_token = ? AND deleted_at IS NULL;

-- name: GetUser :one
SELECT * FROM users WHERE id = ?;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE email = ?;

-- name: SetAdmin :exec
UPDATE users SET is_admin = ? WHERE id = ?;

-- name: SetAdviser :exec
UPDATE users SET is_adviser = ? WHERE id = ?;

-- name: SetLastGame :exec
UPDATE users SET last_game_id = ? WHERE id = ?;

-- name: ListUsers :many
SELECT * FROM users ORDER BY created_at DESC;

-- name: CountUsers :one
SELECT COUNT(*) FROM users;

-- Every user with how much they've played, for /admin/users.
-- name: ListUsersWithActivity :many
SELECT u.id, u.name, u.email, u.avatar_id, u.is_admin, u.is_adviser,
    u.created_at, u.last_seen, u.deleted_at, u.blocked_at,
    (SELECT COUNT(*) FROM participants p WHERE p.user_id = u.id) AS game_count,
    (SELECT COUNT(*) FROM transactions t JOIN participants p ON p.id = t.participant_id WHERE p.user_id = u.id) AS trade_count
FROM users u
ORDER BY u.created_at DESC, u.id DESC;

-- name: BlockUser :exec
UPDATE users SET blocked_at = datetime('now') WHERE id = ? AND blocked_at IS NULL;

-- name: UnblockUser :exec
UPDATE users SET blocked_at = NULL WHERE id = ?;

-- name: SoftDeleteUser :exec
UPDATE users SET
    name = 'Deleted User',
    email = 'deleted-' || CAST(id AS TEXT) || '@deleted.local',
    deleted_at = datetime('now')
WHERE id = ?;

-- Account deletion (AccountDelete, settings.go) also clears these, in the
-- same transaction as SoftDeleteUser.

-- name: DeleteLoginRequestsForEmail :exec
DELETE FROM login_requests WHERE email = ?;

-- name: DeleteEmailsForUser :exec
-- Every email to the user or their address, sent or waiting, except the
-- account_deleted email queued just before.
DELETE FROM email_outbox
WHERE (user_id = sqlc.arg(user_id) OR to_email = sqlc.arg(email)) AND template != 'account_deleted';

-- name: AnonymiseInvitesTo :exec
-- Invites other players sent to the address keep counting as their invite.
UPDATE game_invites SET email = sqlc.arg(anon) WHERE email = sqlc.arg(email);

-- name: DeleteUserWatchlist :exec
DELETE FROM watchlist WHERE user_id = ?;

-- name: DeleteUserNotifications :exec
DELETE FROM notifications WHERE user_id = ?;

-- name: DeleteUserLiveReminders :exec
DELETE FROM live_reminders WHERE user_id = ?;

-- Personal data export (ExportPersonalData, settings.go).

-- name: ExportUserTransactions :many
SELECT g.name AS game_name, s.symbol, t.type, t.quantity, t.price, t.total,
    t.converted_total, t.fee, t.created_at
FROM transactions t
JOIN participants p ON p.id = t.participant_id
JOIN games g ON g.id = p.game_id
JOIN stocks s ON s.id = t.stock_id
WHERE p.user_id = ?
ORDER BY t.id;

-- name: ExportUserLobbyMessages :many
SELECT message, created_at, blocked_reason FROM lobby_messages WHERE user_id = ? ORDER BY id;

-- name: ExportUserQuestions :many
SELECT title, body, answer, created_at FROM questions WHERE user_id = ? ORDER BY id;

-- name: ExportUserContactMessages :many
SELECT name, email, message, created_at FROM contact_messages WHERE user_id = ? ORDER BY id;

-- name: ExportUserInvites :many
SELECT g.name AS game_name, COALESCE(gi.email, '') AS email, gi.use_count, gi.created_at
FROM game_invites gi
JOIN games g ON g.id = gi.game_id
WHERE gi.created_by = ? AND gi.email IS NOT NULL
ORDER BY gi.id;

-- name: ExportUserLessonProgress :many
SELECT c.title AS course, l.title AS lesson, lp.completed_at
FROM lesson_progress lp
JOIN lessons l ON l.id = lp.lesson_id
JOIN courses c ON c.id = l.course_id
WHERE lp.user_id = ?
ORDER BY lp.completed_at;

-- name: ExportUserNotifications :many
SELECT type, title, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id;

-- =============================================================================
-- Sessions
-- =============================================================================

-- name: CreateSession :one
INSERT INTO sessions (id, user_id, expires_at)
VALUES (?, ?, ?)
RETURNING *;

-- name: GetSession :one
SELECT * FROM sessions
WHERE id = ? AND expires_at > datetime('now');

-- name: DeleteSession :exec
DELETE FROM sessions WHERE id = ?;

-- name: DeleteExpiredSessions :exec
DELETE FROM sessions WHERE expires_at <= datetime('now');

-- name: DeleteUserSessions :exec
DELETE FROM sessions WHERE user_id = ?;

-- =============================================================================
-- Sign-in requests
-- =============================================================================

-- name: CreateLoginRequest :exec
INSERT INTO login_requests (id, email, token_hash, code_hash, expires_at)
VALUES (?, ?, ?, ?, ?);

-- name: CountRecentLoginRequests :one
SELECT COUNT(*) FROM login_requests
WHERE email = ? AND created_at > datetime('now', '-1 hour');

-- name: GetLoginRequest :one
SELECT * FROM login_requests
WHERE id = ? AND used_at IS NULL AND expires_at > datetime('now');

-- name: GetLoginRequestByToken :one
SELECT * FROM login_requests
WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now');

-- name: AddLoginAttempt :one
-- Takes one code attempt before the code is checked, so guesses sent at the
-- same moment can't pass either limit: a request's max_attempts, and
-- max_failed for the address across its requests in the last day. No row
-- means the request or the address is out of attempts.
UPDATE login_requests SET attempts = login_requests.attempts + 1
WHERE login_requests.id = sqlc.arg(id) AND login_requests.used_at IS NULL
  AND login_requests.attempts < sqlc.arg(max_attempts)
  AND (SELECT COALESCE(SUM(lr.attempts), 0) FROM login_requests lr
       WHERE lr.email = sqlc.arg(email) AND lr.created_at > datetime('now', '-1 day')) < sqlc.arg(max_failed)
RETURNING attempts;

-- name: ReturnLoginAttempt :exec
-- The right code gives back the attempt AddLoginAttempt took.
UPDATE login_requests SET attempts = attempts - 1 WHERE id = ? AND attempts > 0;

-- name: CountFailedLoginCodes :one
-- Code attempts for the address in the last day, across its requests.
SELECT CAST(COALESCE(SUM(attempts), 0) AS INTEGER) FROM login_requests
WHERE email = ? AND created_at > datetime('now', '-1 day');

-- name: UseLoginRequest :execrows
UPDATE login_requests SET used_at = datetime('now')
WHERE id = ? AND used_at IS NULL;

-- name: DeleteOldLoginRequests :exec
DELETE FROM login_requests WHERE created_at < datetime('now', '-1 day');

-- =============================================================================
-- Email
-- =============================================================================

-- name: ListEmailPrefs :many
SELECT * FROM email_prefs WHERE user_id = ?;

-- name: SetEmailPref :exec
INSERT INTO email_prefs (user_id, category, enabled, updated_at)
VALUES (?, ?, ?, datetime('now'))
ON CONFLICT(user_id, category) DO UPDATE SET
    enabled    = excluded.enabled,
    updated_at = excluded.updated_at
WHERE email_prefs.enabled != excluded.enabled;

-- name: ListNewsSubscribers :many
SELECT u.id FROM users u
JOIN email_prefs p ON p.user_id = u.id AND p.category = 'news' AND p.enabled = 1
WHERE u.deleted_at IS NULL
ORDER BY u.id;

-- name: CreateBroadcast :exec
INSERT INTO email_broadcasts (subject, body, sent_by, recipients) VALUES (?, ?, ?, ?);

-- name: ListBroadcasts :many
SELECT b.*, COALESCE(u.name, '') AS sent_by_name
FROM email_broadcasts b
LEFT JOIN users u ON u.id = b.sent_by
ORDER BY b.id DESC
LIMIT 20;

-- name: QueueEmail :exec
INSERT INTO email_outbox (user_id, to_email, category, template, subject, text_body, html_body, reply_to, unsubscribe_url)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: ListDueEmails :many
-- Account email goes first: a sign-in link and code expire in 15 minutes,
-- and a game email to 10,000 players takes 17 minutes to send. The rest go
-- oldest first.
SELECT * FROM email_outbox
WHERE status = 'pending' AND send_after <= datetime('now')
ORDER BY category = 'account' DESC, id
LIMIT ?;

-- name: MarkEmailSent :exec
UPDATE email_outbox SET status = 'sent', sent_at = datetime('now'), attempts = attempts + 1, last_error = ''
WHERE id = ?;

-- name: MarkEmailRetry :exec
UPDATE email_outbox SET attempts = attempts + 1, last_error = ?, send_after = ?
WHERE id = ?;

-- A queued email that mustn't go any more: its user deleted their account,
-- was blocked or turned its category off after it was queued.
-- name: MarkEmailCancelled :exec
UPDATE email_outbox SET status = 'cancelled', last_error = ?
WHERE id = ?;

-- name: MarkEmailFailed :exec
UPDATE email_outbox SET status = 'failed', attempts = attempts + 1, last_error = ?
WHERE id = ?;

-- Sign-in emails hold a live link and code, so their bodies are cleared once
-- sent. A client's risk profile (risk_client) holds their names and answers,
-- which Consortium now has, so its body and subject go once it's sent; one
-- that failed is kept, so the answers aren't lost. Other sent mail is kept
-- for 90 days.
-- name: PruneEmailOutbox :exec
UPDATE email_outbox SET text_body = '', html_body = '',
    subject = CASE WHEN template = 'risk_client' THEN '' ELSE subject END
WHERE text_body != ''
  AND ((template = 'login' AND status != 'pending') OR (template = 'risk_client' AND status = 'sent'));

-- name: DeleteOldEmails :exec
DELETE FROM email_outbox WHERE status != 'pending' AND created_at < datetime('now', '-90 days');

-- =============================================================================
-- Games
-- =============================================================================

-- name: CreateGame :one
INSERT INTO games (created_by, name, description, markets, starting_balance, base_currency, max_participants, start_date, end_date, allow_short, trade_fee, fx_fee, referral_bonus_pct, credit_interest_rate, limit_orders, after_hours_trading, quarter)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: GetGame :one
SELECT * FROM games WHERE id = ?;

-- A month's game. The column is still called quarter: games were quarterly
-- until November 2026.
-- name: GetGameByMonth :one
SELECT * FROM games WHERE quarter = ?;

-- The most recent month's game, whose settings the next one copies.
-- name: GetLatestMonthlyGame :one
SELECT * FROM games WHERE quarter IS NOT NULL ORDER BY start_date DESC LIMIT 1;

-- Who monthly games are created by: the first admin, else the first user.
-- name: GetGameOwner :one
SELECT id FROM users WHERE deleted_at IS NULL ORDER BY is_admin DESC, id LIMIT 1;

-- name: ListGamesWithPlayers :many
SELECT g.*, (SELECT COUNT(*) FROM participants p WHERE p.game_id = g.id) AS players
FROM games g
ORDER BY g.start_date DESC, g.id DESC;

-- name: CountUserGames :one
SELECT COUNT(*) FROM participants WHERE user_id = ?;

-- name: ListUserGames :many
SELECT g.* FROM games g
JOIN participants p ON p.game_id = g.id
WHERE p.user_id = ?
ORDER BY g.start_date DESC;

-- name: UpdateGameStatus :exec
UPDATE games SET status = ?, updated_at = datetime('now') WHERE id = ?;

-- The settings admins can change. Dates come from the quarter.
-- name: UpdateGameSettings :exec
UPDATE games SET
    name = ?, description = ?, starting_balance = ?,
    base_currency = ?, max_participants = ?, trade_fee = ?, fx_fee = ?, allow_short = ?,
    limit_orders = ?, referral_bonus_pct = ?, credit_interest_rate = ?,
    after_hours_trading = ?, updated_at = datetime('now')
WHERE id = ?;

-- name: CountParticipants :one
SELECT COUNT(*) FROM participants WHERE game_id = ?;

-- name: AdvancePendingGames :exec
UPDATE games SET status = 'active', updated_at = datetime('now')
WHERE status = 'pending' AND start_date <= ?;

-- name: CancelOrdersInExpiredGames :exec
-- Run just before FinishExpiredGames, with the same date: orders still open
-- when a game ends are cancelled, without a notification (the game's results
-- email covers it).
UPDATE limit_orders SET status = 'cancelled'
WHERE status = 'open' AND participant_id IN (
    SELECT p.id FROM participants p
    JOIN games g ON g.id = p.game_id
    WHERE g.status = 'active' AND g.end_date < ?
);

-- The games it finishes, for market.AwardPlaces.
-- name: FinishExpiredGames :many
UPDATE games SET status = 'finished', updated_at = datetime('now')
WHERE status = 'active' AND end_date < ?
RETURNING *;

-- =============================================================================
-- Participants
-- =============================================================================

-- name: JoinGame :one
INSERT INTO participants (game_id, user_id, cash_balance, portfolio_value)
VALUES (?, ?, ?, ?)
RETURNING *;

-- name: GetParticipant :one
SELECT * FROM participants WHERE id = ?;

-- name: GetParticipantByGameAndUser :one
SELECT * FROM participants WHERE game_id = ? AND user_id = ?;

-- The leaderboard holds players who have made at least one trade
-- (participants.traded). Everyone is joined to this month's game on sign-in,
-- so without the test the board would fill with untouched $1,000,000
-- portfolios, and cash earning interest would climb above players who are
-- trading. Blocked players are left out, as their lobby messages are. Pages
-- read a slice and count the rest: loading the whole board took 130 ms at
-- 10,000 players (docs/capacity.md).

-- name: ListLeaderboard :many
-- A page of the leaderboard, best first.
SELECT p.*, u.name AS user_name
FROM participants p
JOIN users u ON u.id = p.user_id
WHERE p.game_id = sqlc.arg(game_id) AND p.traded = 1 AND u.blocked_at IS NULL
ORDER BY p.portfolio_value DESC, p.id
LIMIT sqlc.arg(lim) OFFSET sqlc.arg(off);

-- name: CountRanked :one
-- How many players are on the leaderboard, and how many of them are worth
-- more than value. A place is above + 1, so equal values share it.
SELECT
    (SELECT COUNT(*) FROM participants o
     WHERE o.game_id = sqlc.arg(game_id) AND o.traded = 1
       AND o.user_id NOT IN (SELECT b.id FROM users b WHERE b.blocked_at IS NOT NULL)) AS ranked,
    (SELECT COUNT(*) FROM participants o
     WHERE o.game_id = sqlc.arg(game_id) AND o.traded = 1 AND o.portfolio_value > sqlc.arg(value)
       AND o.user_id NOT IN (SELECT b.id FROM users b WHERE b.blocked_at IS NOT NULL)) AS above;

-- name: GetPlayerAhead :one
-- The ranked player just above value: the one to catch.
SELECT u.name AS user_name, p.portfolio_value
FROM participants p
JOIN users u ON u.id = p.user_id
WHERE p.game_id = sqlc.arg(game_id) AND p.traded = 1 AND u.blocked_at IS NULL
  AND p.portfolio_value > sqlc.arg(value)
ORDER BY p.portfolio_value, p.id DESC
LIMIT 1;

-- name: ListGamePlayers :many
-- Every player in a game, for its emails: traded says whether they're on
-- the leaderboard.
SELECT p.id, p.user_id, p.portfolio_value, u.name AS user_name, p.traded
FROM participants p
JOIN users u ON u.id = p.user_id
WHERE p.game_id = ? AND u.blocked_at IS NULL
ORDER BY p.portfolio_value DESC;

-- name: UpdateCashBalance :exec
UPDATE participants SET cash_balance = ? WHERE id = ?;

-- name: UpdatePortfolioValue :exec
UPDATE participants SET portfolio_value = ? WHERE id = ?;

-- =============================================================================
-- Stocks
-- =============================================================================

-- name: InsertStock :exec
INSERT OR IGNORE INTO stocks (symbol, name, market, sector, currency, listing)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ListStockListings :many
-- Which list each stock in a market is on, for market.LoadListings.
SELECT symbol, listing FROM stocks WHERE market = ?;

-- name: SearchStocksAdmin :many
-- Stocks for /admin/stocks, retired ones too: those whose symbol or name
-- matches, or with an empty search the retired and those outside the
-- S&P 500 list (where a new listing goes).
SELECT id, symbol, name, sector, listing, is_active, created_at FROM stocks
WHERE market = 'sp500' AND (
  (CAST(@search AS TEXT) != '' AND (symbol LIKE CAST(@search AS TEXT) || '%' OR name LIKE '%' || CAST(@search AS TEXT) || '%'))
  OR (CAST(@search AS TEXT) = '' AND (is_active = 0 OR listing != 'sp500'))
)
ORDER BY is_active ASC, created_at DESC, symbol ASC
LIMIT 50;

-- name: SetStockActive :exec
UPDATE stocks SET is_active = ? WHERE id = ?;

-- name: SetStockListing :exec
UPDATE stocks SET listing = ? WHERE id = ?;

-- name: CountStockExposure :one
-- Holdings and open orders in a stock, in any game: a stock is retired
-- only when both are 0, or it would sit at its last price.
SELECT
  (SELECT COUNT(*) FROM holdings h WHERE h.stock_id = @stock_id AND h.quantity != 0) AS holders,
  (SELECT COUNT(*) FROM limit_orders o WHERE o.stock_id = @stock_id AND o.status = 'open') AS orders;

-- name: GetStock :one
SELECT * FROM stocks WHERE id = ?;

-- name: GetStockBySymbol :one
SELECT * FROM stocks WHERE symbol = ? AND market = ?;

-- name: ListAllStocksByMarket :many
SELECT * FROM stocks
WHERE is_active = 1 AND (market = ? OR ? = 'both')
ORDER BY symbol ASC;

-- name: ListStocksWithoutHistory :many
-- Stocks in a market the backfill hasn't fetched yet: fewer than 30 rows in
-- stock_prices (never backfilled, or only the odd row from intraday quotes or
-- a daily fetch that ran first) and no history_fetched_at. Used to resume an
-- interrupted backfill without re-fetching stocks we already have. A recent
-- listing has fewer than 30 days to fetch, so history_fetched_at stops it
-- being fetched again on every start.
SELECT * FROM stocks
WHERE is_active = 1 AND market = ? AND history_fetched_at IS NULL
  AND id NOT IN (
    SELECT stock_id FROM stock_prices GROUP BY stock_id HAVING COUNT(*) >= 30
  )
ORDER BY symbol ASC;

-- name: MarkHistoryFetched :exec
UPDATE stocks SET history_fetched_at = datetime('now') WHERE id = ?;

-- name: CountStocks :one
SELECT COUNT(*) FROM stocks WHERE is_active = 1;

-- =============================================================================
-- Stock Prices
-- =============================================================================

-- name: UpsertPrice :exec
INSERT INTO stock_prices (stock_id, date, open, high, low, close, volume)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(stock_id, date) DO UPDATE SET
    open = excluded.open, high = excluded.high, low = excluded.low,
    close = excluded.close, volume = excluded.volume;

-- name: GetLatestPrice :one
SELECT * FROM stock_prices
WHERE stock_id = ?
ORDER BY date DESC LIMIT 1;

-- name: ListLatestPrices :many
-- The newest two bars: today's (or the last session's) and the close before it.
SELECT * FROM stock_prices
WHERE stock_id = ?
ORDER BY date DESC LIMIT 2;

-- name: ListPriceHistory :many
SELECT * FROM stock_prices
WHERE stock_id = ? AND date >= ? AND date <= ?
ORDER BY date ASC;

-- name: ListScreenerStocks :many
-- Every stock on the stocks page, with what its rows and chips need.
SELECT s.id, s.symbol, s.name, s.market, s.sector, s.currency,
       COALESCE(p.logo, '') AS logo,
       CAST(COALESCE(p.market_cap, 0) AS INTEGER) AS market_cap,
       CAST(COALESCE(p.trailing_pe, 0) AS INTEGER) AS trailing_pe,
       CAST(COALESCE(p.peg_ratio, 0) AS INTEGER) AS peg_ratio,
       CAST(COALESCE(p.revenue, 0) AS INTEGER) AS revenue,
       CAST(COALESCE(p.quarterly_rev_growth, 0) AS INTEGER) AS quarterly_rev_growth,
       CAST(COALESCE(p.net_income, 0) AS INTEGER) AS net_income,
       CAST(COALESCE(p.quarterly_earn_growth, 0) AS INTEGER) AS quarterly_earn_growth,
       CAST(COALESCE(p.profit_margin, 0) AS INTEGER) AS profit_margin,
       CAST(COALESCE(p.free_cash_flow, 0) AS INTEGER) AS free_cash_flow,
       CAST(COALESCE(p.total_cash, 0) AS INTEGER) AS total_cash,
       CAST(COALESCE(p.total_debt, 0) AS INTEGER) AS total_debt,
       CAST(COALESCE(p.debt_to_equity, 0) AS INTEGER) AS debt_to_equity,
       CAST(COALESCE(p.current_ratio, 0) AS INTEGER) AS current_ratio
FROM stocks s
LEFT JOIN stock_profiles p ON p.stock_id = s.id
WHERE s.is_active = 1 AND (s.market = ? OR ? = 'both')
  AND EXISTS (SELECT 1 FROM stock_prices sp WHERE sp.stock_id = s.id)
ORDER BY s.symbol ASC;

-- name: ListRecentCloses :many
-- The last 45 days of bars for every stock, counted back from the newest
-- bar stored, so the page still has moves if prices stop updating. The
-- stock_id test makes SQLite seek each stock's bars in the (stock_id, date)
-- index; without it, it reads every price stored to get the order.
SELECT stock_id, date, close, volume FROM stock_prices
WHERE stock_id IN (SELECT id FROM stocks)
  AND date >= (SELECT date(MAX(date), '-45 days') FROM stock_prices)
ORDER BY stock_id, date;

-- =============================================================================
-- Stock Profiles
-- =============================================================================

-- name: GetStockProfile :one
SELECT * FROM stock_profiles WHERE stock_id = ?;

-- name: CountStockProfilesWithLogo :one
-- Logos pages can show: the CSP allows only Twelve Data's two hosts (logoURL
-- in internal/handler/screener.go).
SELECT COUNT(*) FROM stock_profiles
WHERE logo LIKE 'https://api.twelvedata.com/%' OR logo LIKE 'https://logo.twelvedata.com/%';

-- name: ListStocksNeedingProfile :many
-- Active stocks with no profile row, one last refreshed before stale_before,
-- or one with no statistics yet (market_cap 0) last tried before retry_before.
SELECT s.* FROM stocks s
LEFT JOIN stock_profiles p ON p.stock_id = s.id
WHERE s.is_active = 1 AND s.market = sqlc.arg(market)
  AND (p.stock_id IS NULL
       OR p.updated_at < sqlc.arg(stale_before)
       OR (p.market_cap = 0 AND p.updated_at < sqlc.arg(retry_before)))
ORDER BY s.symbol ASC;

-- name: UpsertStockProfileInfo :exec
-- Company details from Twelve Data /profile. Leaves the statistics columns
-- and logo alone.
INSERT INTO stock_profiles (
    stock_id, exchange, industry, description, type, ceo, employees,
    website, address, city, state, country, phone, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
ON CONFLICT(stock_id) DO UPDATE SET
    exchange = excluded.exchange, industry = excluded.industry,
    description = excluded.description, type = excluded.type,
    ceo = excluded.ceo, employees = excluded.employees,
    website = excluded.website, address = excluded.address,
    city = excluded.city, state = excluded.state,
    country = excluded.country, phone = excluded.phone,
    updated_at = excluded.updated_at;

-- name: UpsertStockStatistics :exec
-- Metrics from Twelve Data /statistics. Leaves the company details alone.
INSERT INTO stock_profiles (
    stock_id,
    market_cap, enterprise_value, trailing_pe, forward_pe, peg_ratio,
    price_to_book, price_to_sales, ev_to_revenue, ev_to_ebitda,
    revenue, revenue_per_share, quarterly_rev_growth, gross_profit, ebitda,
    net_income, diluted_eps, quarterly_earn_growth,
    total_cash, cash_per_share, total_debt, debt_to_equity, current_ratio,
    book_value_per_share, operating_cash_flow, free_cash_flow,
    gross_margin, operating_margin, profit_margin, return_on_equity, return_on_assets,
    shares_outstanding, float_shares, avg_10_volume, avg_90_volume, shares_short,
    short_ratio, short_pct_outstanding, pct_held_insiders, pct_held_institutions,
    week_52_high, week_52_low, week_52_change, beta, day_50_ma, day_200_ma,
    last_split_factor, last_split_date,
    fiscal_year_ends, most_recent_quarter, updated_at
) VALUES (
    ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, ?, ?, ?, ?, ?,
    ?, ?,
    ?, ?, datetime('now')
)
ON CONFLICT(stock_id) DO UPDATE SET
    market_cap = excluded.market_cap, enterprise_value = excluded.enterprise_value,
    trailing_pe = excluded.trailing_pe, forward_pe = excluded.forward_pe,
    peg_ratio = excluded.peg_ratio, price_to_book = excluded.price_to_book,
    price_to_sales = excluded.price_to_sales, ev_to_revenue = excluded.ev_to_revenue,
    ev_to_ebitda = excluded.ev_to_ebitda,
    revenue = excluded.revenue, revenue_per_share = excluded.revenue_per_share,
    quarterly_rev_growth = excluded.quarterly_rev_growth,
    gross_profit = excluded.gross_profit, ebitda = excluded.ebitda,
    net_income = excluded.net_income, diluted_eps = excluded.diluted_eps,
    quarterly_earn_growth = excluded.quarterly_earn_growth,
    total_cash = excluded.total_cash, cash_per_share = excluded.cash_per_share,
    total_debt = excluded.total_debt, debt_to_equity = excluded.debt_to_equity,
    current_ratio = excluded.current_ratio,
    book_value_per_share = excluded.book_value_per_share,
    operating_cash_flow = excluded.operating_cash_flow,
    free_cash_flow = excluded.free_cash_flow,
    gross_margin = excluded.gross_margin, operating_margin = excluded.operating_margin,
    profit_margin = excluded.profit_margin, return_on_equity = excluded.return_on_equity,
    return_on_assets = excluded.return_on_assets,
    shares_outstanding = excluded.shares_outstanding, float_shares = excluded.float_shares,
    avg_10_volume = excluded.avg_10_volume, avg_90_volume = excluded.avg_90_volume,
    shares_short = excluded.shares_short, short_ratio = excluded.short_ratio,
    short_pct_outstanding = excluded.short_pct_outstanding,
    pct_held_insiders = excluded.pct_held_insiders,
    pct_held_institutions = excluded.pct_held_institutions,
    week_52_high = excluded.week_52_high, week_52_low = excluded.week_52_low,
    week_52_change = excluded.week_52_change, beta = excluded.beta,
    day_50_ma = excluded.day_50_ma, day_200_ma = excluded.day_200_ma,
    last_split_factor = excluded.last_split_factor,
    last_split_date = excluded.last_split_date,
    fiscal_year_ends = excluded.fiscal_year_ends,
    most_recent_quarter = excluded.most_recent_quarter,
    updated_at = excluded.updated_at;

-- name: UpdateStockLogo :exec
UPDATE stock_profiles SET logo = ? WHERE stock_id = ?;

-- name: InsertStockNews :exec
-- shown is 0 for a story the news filter turned down. It's kept so the
-- filter isn't asked about it again.
INSERT OR IGNORE INTO stock_news (stock_id, headline, summary, source, url, published_at, shown)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: ListStockNews :many
SELECT n.*, EXISTS (SELECT 1 FROM news_thumbs t WHERE t.news_id = n.id AND length(t.data) > 0) AS has_thumb
FROM stock_news n WHERE n.stock_id = ? AND n.shown = 1
ORDER BY n.published_at DESC, n.id DESC LIMIT ?;

-- name: ListNewsNeedingThumb :many
-- The stock's newest shown stories whose picture hasn't been tried.
SELECT n.id, n.url FROM stock_news n
WHERE n.id IN (
    SELECT s.id FROM stock_news s WHERE s.stock_id = sqlc.arg(stock_id) AND s.shown = 1
    ORDER BY s.published_at DESC, s.id DESC LIMIT sqlc.arg(shown)
) AND NOT EXISTS (SELECT 1 FROM news_thumbs t WHERE t.news_id = n.id);

-- name: SaveNewsThumb :exec
-- An empty data records a picture that couldn't be had.
INSERT OR REPLACE INTO news_thumbs (news_id, content_type, data) VALUES (?, ?, ?);

-- name: GetNewsThumb :one
SELECT content_type, data FROM news_thumbs WHERE news_id = ? AND length(data) > 0;

-- name: PruneNewsThumbs :exec
-- Keeps pictures only for the stock's newest shown stories, and drops any
-- left by a deleted story.
DELETE FROM news_thumbs WHERE news_id NOT IN (SELECT id FROM stock_news)
    OR news_id IN (
        SELECT n.id FROM stock_news n WHERE n.stock_id = sqlc.arg(stock_id) AND n.id NOT IN (
            SELECT s.id FROM stock_news s WHERE s.stock_id = sqlc.arg(stock_id) AND s.shown = 1
            ORDER BY s.published_at DESC, s.id DESC LIMIT sqlc.arg(shown)
        )
    );

-- name: ListStockNewsKeys :many
-- What a new story is checked against, so it isn't stored twice.
SELECT url, source, headline FROM stock_news WHERE stock_id = ?;

-- name: PruneStockNews :exec
-- Keeps a stock's newest stories, shown or not.
DELETE FROM stock_news WHERE stock_news.stock_id = sqlc.arg(stock_id) AND stock_news.id NOT IN (
    SELECT n.id FROM stock_news n WHERE n.stock_id = sqlc.arg(stock_id)
    ORDER BY n.published_at DESC, n.id DESC LIMIT sqlc.arg(keep)
);

-- name: GetStockNewsAge :one
-- Returns the created_at of the newest news row for a stock, or NULL if none.
SELECT CAST(MAX(created_at) AS TEXT) FROM stock_news WHERE stock_id = ?;

-- =============================================================================
-- Exchange Rates
-- =============================================================================

-- name: UpsertExchangeRate :exec
INSERT INTO exchange_rates (date, rate_aud_usd)
VALUES (?, ?)
ON CONFLICT(date) DO UPDATE SET rate_aud_usd = excluded.rate_aud_usd;

-- name: GetLatestExchangeRate :one
SELECT * FROM exchange_rates ORDER BY date DESC LIMIT 1;

-- =============================================================================
-- Holdings
-- =============================================================================

-- name: UpsertHolding :exec
INSERT INTO holdings (participant_id, stock_id, quantity, avg_cost, cost_basis, current_value, updated_at)
VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
ON CONFLICT(participant_id, stock_id) DO UPDATE SET
    quantity = excluded.quantity,
    avg_cost = excluded.avg_cost,
    cost_basis = excluded.cost_basis,
    current_value = excluded.current_value,
    updated_at = datetime('now');

-- name: GetHolding :one
SELECT * FROM holdings WHERE participant_id = ? AND stock_id = ?;

-- name: ListHoldings :many
SELECT h.*, s.symbol, s.name AS stock_name, s.market, s.currency
FROM holdings h
JOIN stocks s ON s.id = h.stock_id
WHERE h.participant_id = ?
ORDER BY h.current_value DESC;

-- name: DeleteHolding :exec
DELETE FROM holdings WHERE participant_id = ? AND stock_id = ?;

-- =============================================================================
-- Transactions
-- =============================================================================

-- name: InsertTransaction :one
INSERT INTO transactions (participant_id, stock_id, type, quantity, price, total, converted_total, exchange_rate_used, fee)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: ListParticipantTrades :many
-- All of a player's trades in their game, oldest first, for working out how
-- each position moved today. A participant belongs to one game, so there's no
-- date to filter on: a game starts at midnight in TIMEZONE, which is the day
-- before in UTC, where created_at is.
SELECT t.*, s.currency
FROM transactions t
JOIN stocks s ON s.id = t.stock_id
WHERE t.participant_id = ?
ORDER BY t.id;

-- name: CountUserTransactions :one
-- A player's trades in every game.
SELECT COUNT(*) FROM transactions t
JOIN participants p ON p.id = t.participant_id
WHERE p.user_id = ?;

-- name: ListHistory :many
-- Everything that moved a player's cash in a game, oldest first: trades,
-- interest, dividends and referral bonuses. Interest rows have kind
-- 'interest', quantity is the cash it was paid on, and day is the day it was
-- for; payments that rounded to nothing are left out. Dividend rows have
-- kind 'dividend', quantity is the shares (negative for a short), price is
-- per_share (x 1,000,000, not cents) and day is the ex-date. Label is the
-- company for a trade or dividend and the friend who signed up for a bonus.
SELECT t.type AS kind, t.quantity, s.symbol, s.name AS label, t.price, s.currency,
       t.converted_total AS amount, t.fee, CAST('' AS TEXT) AS day, t.created_at
FROM transactions t
JOIN stocks s ON s.id = t.stock_id
WHERE t.participant_id = sqlc.arg(participant_id)
UNION ALL
SELECT 'interest', ip.balance, '', '', 0, '', ip.amount, 0, ip.date, ip.created_at
FROM interest_payments ip
WHERE ip.participant_id = sqlc.arg(participant_id) AND ip.amount > 0
UNION ALL
SELECT 'dividend', dp.shares, s.symbol, s.name, dp.per_share, s.currency, dp.amount, 0, dp.ex_date, dp.created_at
FROM dividend_payments dp
JOIN stocks s ON s.id = dp.stock_id
WHERE dp.participant_id = sqlc.arg(participant_id) AND dp.amount != 0
UNION ALL
SELECT 'bonus', 0, '', u.name, 0, '', rb.bonus_amount, 0, '', rb.created_at
FROM referral_bonuses rb
JOIN participants p ON p.game_id = rb.game_id AND p.user_id = rb.referrer_id
JOIN users u ON u.id = rb.referred_id
WHERE p.id = sqlc.arg(participant_id)
ORDER BY created_at;

-- =============================================================================
-- Portfolio Snapshots
-- =============================================================================

-- name: UpsertSnapshot :exec
INSERT INTO portfolio_snapshots (participant_id, date, cash_balance, holdings_value, total_value)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(participant_id, date) DO UPDATE SET
    cash_balance = excluded.cash_balance,
    holdings_value = excluded.holdings_value,
    total_value = excluded.total_value;

-- name: ListSnapshots :many
SELECT * FROM portfolio_snapshots
WHERE participant_id = ? AND date >= ? AND date <= ?
ORDER BY date ASC;

-- =============================================================================
-- Price Fetch Log
-- =============================================================================

-- name: InsertFetchLog :exec
-- One row per daily fetch or backfill run.
INSERT INTO price_fetch_log (market, mode, status, stocks_updated, symbols_ok, symbols_skipped, error_msg, duration_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: GetLastDailyFetch :one
SELECT * FROM price_fetch_log
WHERE market = ? AND mode = 'daily'
ORDER BY created_at DESC, id DESC LIMIT 1;

-- name: ListFetchLogs :many
SELECT * FROM price_fetch_log
ORDER BY created_at DESC, id DESC LIMIT 30;

-- =============================================================================
-- Active Participants (for revaluation)
-- =============================================================================

-- name: ListActiveHeldStocks :many
-- Stocks held in running games, for revaluation.
SELECT DISTINCT h.stock_id
FROM holdings h
JOIN participants p ON p.id = h.participant_id
JOIN games g ON g.id = p.game_id
WHERE g.status = 'active';

-- name: RevalueStockHoldings :exec
-- Values every running game's holding of a stock at a price, using the
-- quantity held now rather than one read earlier.
UPDATE holdings SET current_value = quantity * sqlc.arg(price), updated_at = datetime('now')
WHERE stock_id = sqlc.arg(stock_id)
  AND participant_id IN (
      SELECT p.id FROM participants p JOIN games g ON g.id = p.game_id
      WHERE g.status = 'active');

-- name: ListActiveParticipants :many
SELECT p.*, g.base_currency
FROM participants p
JOIN games g ON g.id = p.game_id
WHERE g.status = 'active';

-- =============================================================================
-- Interest on cash
-- =============================================================================

-- name: ListInterestDue :many
-- Players owed interest for a day: in a game that ran that day, joined
-- before the day ended, holding cash, and not paid for it yet.
SELECT p.id, p.cash_balance, g.credit_interest_rate
FROM participants p
JOIN games g ON g.id = p.game_id
WHERE g.status = 'active'
  AND g.start_date <= sqlc.arg(day) AND g.end_date >= sqlc.arg(day)
  AND g.credit_interest_rate > 0
  AND p.cash_balance > 0
  AND p.joined_at < sqlc.arg(day_end)
  AND NOT EXISTS (SELECT 1 FROM interest_payments ip WHERE ip.participant_id = p.id AND ip.date = sqlc.arg(day));

-- name: InsertInterestPayment :exec
INSERT INTO interest_payments (participant_id, date, balance, rate, amount)
VALUES (?, ?, ?, ?, ?);

-- name: CreditCash :exec
-- Adds to cash and the portfolio value together, so the leaderboard moves
-- without waiting for a revaluation.
UPDATE participants
SET cash_balance = cash_balance + sqlc.arg(amount), portfolio_value = portfolio_value + sqlc.arg(amount)
WHERE id = sqlc.arg(id);

-- name: TotalInterest :one
SELECT CAST(COALESCE(SUM(amount), 0) AS INTEGER) FROM interest_payments WHERE participant_id = ?;

-- =============================================================================
-- Limit Orders (Feature 1)
-- =============================================================================

-- name: CreateLimitOrder :one
INSERT INTO limit_orders (participant_id, stock_id, type, quantity, limit_price, expires_at)
VALUES (?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: CreateMarketOrder :one
INSERT INTO limit_orders (participant_id, stock_id, type, quantity, limit_price, kind)
VALUES (?, ?, ?, ?, 0, 'market')
RETURNING *;

-- name: GetLimitOrder :one
SELECT * FROM limit_orders WHERE id = ?;

-- name: ListOpenLimitOrders :many
SELECT lo.*, s.symbol, s.name AS stock_name, s.market, s.currency
FROM limit_orders lo
JOIN stocks s ON s.id = lo.stock_id
WHERE lo.participant_id = ? AND lo.status = 'open'
ORDER BY lo.created_at DESC;

-- name: ListAllOpenOrders :many
SELECT lo.*, s.symbol, s.market, s.currency, p.game_id
FROM limit_orders lo
JOIN stocks s ON s.id = lo.stock_id
JOIN participants p ON p.id = lo.participant_id
JOIN games g ON g.id = p.game_id
WHERE lo.status = 'open' AND g.status = 'active';

-- name: ClaimOpenOrder :execrows
-- Marks an order filled at the start of its fill's transaction. 0 rows means
-- it isn't open any more: a cancel that got in first wins.
UPDATE limit_orders SET status = 'filled', filled_at = datetime('now') WHERE id = ? AND status = 'open';

-- name: CancelLimitOrder :exec
UPDATE limit_orders SET status = 'cancelled' WHERE id = ?;

-- name: CancelOpenOrder :execrows
-- 0 rows means it had already filled, expired or been cancelled.
UPDATE limit_orders SET status = 'cancelled' WHERE id = ? AND status = 'open';

-- =============================================================================
-- Stock splits (market/splits.go)
-- =============================================================================

-- name: RecordStockSplit :execrows
-- 0 rows means it was applied already.
INSERT OR IGNORE INTO stock_splits (stock_id, date, from_factor, to_factor, description)
VALUES (?, ?, ?, ?, ?);

-- name: AdjustPricesForSplit :exec
-- Bars before the split, fetched before it took effect. Twelve Data adjusts
-- history once a split happens, so later fetches already have it.
UPDATE stock_prices SET
    open   = CAST(ROUND(open   * CAST(sqlc.arg(price_factor) AS REAL)) AS INTEGER),
    high   = CAST(ROUND(high   * CAST(sqlc.arg(price_factor) AS REAL)) AS INTEGER),
    low    = CAST(ROUND(low    * CAST(sqlc.arg(price_factor) AS REAL)) AS INTEGER),
    close  = CAST(ROUND(close  * CAST(sqlc.arg(price_factor) AS REAL)) AS INTEGER),
    volume = CAST(ROUND(volume / CAST(sqlc.arg(price_factor) AS REAL)) AS INTEGER)
WHERE stock_id = sqlc.arg(stock_id) AND date < sqlc.arg(split_date) AND created_at < sqlc.arg(took_effect);

-- name: ListRunningHoldings :many
-- Positions in a stock in running games, for splits and dividends.
SELECT h.*, p.user_id, p.game_id, g.base_currency
FROM holdings h
JOIN participants p ON p.id = h.participant_id
JOIN games g ON g.id = p.game_id
WHERE h.stock_id = ? AND g.status = 'active';

-- name: ListDividendHolders :many
-- Players in running games holding a stock now or trading it since a time.
-- Someone who sold out after the ex-date's open still held it at the open.
SELECT p.id AS participant_id, p.user_id, p.game_id, g.base_currency,
       CAST(COALESCE(h.quantity, 0) AS INTEGER) AS quantity
FROM participants p
JOIN games g ON g.id = p.game_id
LEFT JOIN holdings h ON h.participant_id = p.id AND h.stock_id = sqlc.arg(stock_id)
WHERE g.status = 'active'
  AND (h.id IS NOT NULL OR EXISTS (
       SELECT 1 FROM transactions t
       WHERE t.participant_id = p.id AND t.stock_id = sqlc.arg(stock_id) AND t.created_at >= sqlc.arg(since)));

-- name: DividendsAfter :one
-- A stock's dividends (per share, x 1,000,000) with an ex-date after a day.
-- A close from before the ex-date still includes them.
SELECT CAST(COALESCE(SUM(per_share), 0) AS INTEGER) FROM stock_dividends
WHERE stock_id = ? AND ex_date > ?;

-- name: NetSharesTradedSince :one
-- Shares bought less shares sold since a time, which a split mustn't scale.
SELECT CAST(COALESCE(SUM(CASE WHEN type = 'buy' THEN quantity ELSE -quantity END), 0) AS INTEGER)
FROM transactions
WHERE participant_id = ? AND stock_id = ? AND created_at >= ?;

-- name: ListOpenOrdersPlacedBefore :many
SELECT * FROM limit_orders
WHERE stock_id = ? AND status = 'open' AND created_at < ?;

-- name: UpdateOrderForSplit :exec
UPDATE limit_orders SET quantity = ?, limit_price = ? WHERE id = ?;

-- name: RecordStockDividend :execrows
-- 0 rows means it was paid already.
INSERT OR IGNORE INTO stock_dividends (stock_id, ex_date, per_share) VALUES (?, ?, ?);

-- name: InsertDividendPayment :exec
INSERT INTO dividend_payments (participant_id, stock_id, ex_date, shares, per_share, amount)
VALUES (?, ?, ?, ?, ?, ?);

-- name: TotalDividends :one
SELECT CAST(COALESCE(SUM(amount), 0) AS INTEGER) FROM dividend_payments WHERE participant_id = ?;

-- name: ExpireOldLimitOrders :many
UPDATE limit_orders SET status = 'expired'
WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at < sqlc.arg(today)
RETURNING participant_id, stock_id, type, quantity, limit_price;

-- =============================================================================
-- Watchlist (Feature 2)
-- =============================================================================

-- name: AddToWatchlist :exec
INSERT OR IGNORE INTO watchlist (user_id, stock_id) VALUES (?, ?);

-- name: RemoveFromWatchlist :exec
DELETE FROM watchlist WHERE user_id = ? AND stock_id = ?;

-- name: IsWatching :one
SELECT COUNT(*) FROM watchlist WHERE user_id = ? AND stock_id = ?;

-- name: CountWatchlist :one
SELECT COUNT(*) FROM watchlist WHERE user_id = ?;

-- name: ListWatchlist :many
SELECT w.*, s.symbol, s.name AS stock_name, s.market, s.sector, s.currency
FROM watchlist w
JOIN stocks s ON s.id = w.stock_id
WHERE w.user_id = ?
ORDER BY w.created_at DESC;

-- =============================================================================
-- Invite Links (Feature 6)
-- =============================================================================

-- name: CreateInvite :one
INSERT INTO game_invites (game_id, code, created_by, max_uses, expires_at, email)
VALUES (?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: GetInviteByCode :one
SELECT * FROM game_invites WHERE code = ?;

-- name: UseInvite :execrows
-- Counts one use, unless the invite is used up.
UPDATE game_invites SET use_count = use_count + 1
WHERE id = ? AND (max_uses IS NULL OR use_count < max_uses);

-- name: InviteSentTo :one
SELECT COUNT(*) FROM game_invites WHERE game_id = ? AND email = ?;

-- name: CountInvitesSentInGame :one
-- Invites the user emailed in the game.
SELECT COUNT(*) FROM game_invites
WHERE game_id = ? AND created_by = ? AND email IS NOT NULL;

-- name: ListInvitesSent :many
SELECT gi.email, gi.use_count, gi.created_at
FROM game_invites gi
WHERE gi.game_id = ? AND gi.created_by = ? AND gi.email IS NOT NULL
ORDER BY gi.id DESC
LIMIT 20;

-- name: AddInviteOptout :exec
INSERT OR IGNORE INTO invite_optouts (email, source) VALUES (?, ?);

-- name: IsInviteOptout :one
SELECT COUNT(*) FROM invite_optouts WHERE email = ?;

-- name: ListInviteOptouts :many
SELECT * FROM invite_optouts ORDER BY created_at DESC, email;

-- name: DeleteInviteOptout :exec
DELETE FROM invite_optouts WHERE email = ?;

-- =============================================================================
-- Achievements (Feature 8)
-- =============================================================================

-- name: UpsertAchievement :exec
-- Keeps each achievement's text in step with the code.
INSERT INTO achievements (key, name, description, icon)
VALUES (?, ?, ?, ?)
ON CONFLICT(key) DO UPDATE SET name = excluded.name, description = excluded.description, icon = excluded.icon;

-- name: ListAchievements :many
SELECT * FROM achievements ORDER BY id;

-- name: HasAchievement :one
SELECT COUNT(*) FROM user_achievements WHERE user_id = ? AND achievement_id = ?;

-- name: GrantAchievement :execrows
-- 0 rows when the user already has it.
INSERT OR IGNORE INTO user_achievements (user_id, achievement_id)
VALUES (?, ?);

-- name: ListUserAchievements :many
SELECT ua.*, a.key, a.name AS achievement_name, a.description, a.icon
FROM user_achievements ua
JOIN achievements a ON a.id = ua.achievement_id
WHERE ua.user_id = ?
ORDER BY ua.earned_at DESC;

-- name: GetAchievementByKey :one
SELECT * FROM achievements WHERE key = ?;

-- =============================================================================
-- Activity Feed (Feature 10)
-- =============================================================================

-- name: InsertActivity :exec
INSERT INTO activity_feed (game_id, user_id, action, detail, stock_id)
VALUES (?, ?, ?, ?, ?);

-- name: ListActivityFeed :many
SELECT af.*, u.name AS user_name,
    COALESCE(a.image_path, '') AS avatar_path,
    COALESCE(s.name, '') AS stock_name
FROM activity_feed af
JOIN users u ON u.id = af.user_id
LEFT JOIN avatars a ON a.id = u.avatar_id
LEFT JOIN stocks s ON s.id = af.stock_id
WHERE af.game_id = ?
ORDER BY af.created_at DESC
LIMIT ? OFFSET ?;

-- =============================================================================
-- Notifications (Feature 19)
-- =============================================================================

-- name: CreateNotification :exec
INSERT INTO notifications (user_id, game_id, type, title, message)
VALUES (?, ?, ?, ?, ?);

-- name: ListUnemailedNotifications :many
SELECT n.id, n.user_id, n.game_id, n.type, n.title, n.message,
       COALESCE(g.name, '') AS game_name
FROM notifications n
LEFT JOIN games g ON g.id = n.game_id
WHERE n.emailed = 0
ORDER BY n.user_id, n.id
LIMIT 500;

-- name: MarkNotificationEmailed :exec
UPDATE notifications SET emailed = 1 WHERE id = ?;

-- name: ClaimGameEmail :execrows
INSERT OR IGNORE INTO game_emails (game_id, kind) VALUES (?, ?);

-- name: ListActiveGamesStartedSince :many
SELECT * FROM games WHERE status = 'active' AND start_date >= ?;

-- name: ListActiveGamesEndingOn :many
SELECT * FROM games WHERE status = 'active' AND end_date = ?;

-- name: ListFinishedGamesEndedSince :many
SELECT * FROM games WHERE status = 'finished' AND end_date >= ?;

-- name: ListNotifications :many
SELECT * FROM notifications
WHERE user_id = ?
ORDER BY created_at DESC
LIMIT ? OFFSET ?;

-- name: GetNotification :one
SELECT * FROM notifications WHERE id = ? AND user_id = ?;

-- name: MarkNotificationRead :exec
UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?;

-- name: MarkAllNotificationsRead :exec
UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0;

-- name: CountUnreadNotifications :one
SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0;

-- =============================================================================
-- Game History (Feature 20)
-- =============================================================================

-- name: ListFinishedGames :many
SELECT * FROM games WHERE status IN ('finished', 'cancelled')
ORDER BY end_date DESC
LIMIT ? OFFSET ?;

-- name: CountFinishedGamePlayers :many
-- How many players each finished or cancelled game had, for /games.
SELECT p.game_id, COUNT(*) AS players FROM participants p
JOIN games g ON g.id = p.game_id
WHERE g.status IN ('finished', 'cancelled')
GROUP BY p.game_id;

-- name: ListUserFinishedParticipants :many
-- A player's places in finished or cancelled games, for /games.
SELECT p.* FROM participants p
JOIN games g ON g.id = p.game_id
WHERE p.user_id = ? AND g.status IN ('finished', 'cancelled');


-- =============================================================================
-- Admin - Prices
-- =============================================================================

-- name: ListStockLastDates :many
-- Each active stock in a market with the date of its newest bar ('' for
-- none), for /admin/prices. One index lookup per stock.
SELECT s.id, s.symbol, s.name,
       CAST(COALESCE((SELECT MAX(p.date) FROM stock_prices p WHERE p.stock_id = s.id), '') AS TEXT) AS last_date
FROM stocks s
WHERE s.is_active = 1 AND s.market = ?
ORDER BY s.symbol;

-- =============================================================================
-- Admin - User Activity (Feature 22)
-- =============================================================================

-- =============================================================================
-- Sector Holdings (the home page's sectors)
-- =============================================================================

-- name: ListHoldingsBySector :many
SELECT s.sector, SUM(h.current_value) AS total_value
FROM holdings h
JOIN stocks s ON s.id = h.stock_id
WHERE h.participant_id = ?
GROUP BY s.sector
ORDER BY total_value DESC;

-- name: ListGameHolderCounts :many
-- How many players in the game own each stock (shorts don't count).
SELECT h.stock_id, COUNT(*) AS holders
FROM holdings h
JOIN participants p ON p.id = h.participant_id
WHERE p.game_id = ? AND h.quantity > 0
GROUP BY h.stock_id;

-- =============================================================================
-- Contact Messages
-- =============================================================================

-- name: CreateContactMessage :exec
INSERT INTO contact_messages (user_id, name, email, message)
VALUES (?, ?, ?, ?);

-- name: ListContactMessages :many
SELECT * FROM contact_messages
ORDER BY created_at DESC
LIMIT ? OFFSET ?;

-- name: CountUnreadContactMessages :one
SELECT COUNT(*) FROM contact_messages WHERE is_read = 0;

-- name: MarkContactMessageRead :exec
UPDATE contact_messages SET is_read = 1 WHERE id = ?;

-- name: DeleteContactMessage :exec
DELETE FROM contact_messages WHERE id = ?;

-- =============================================================================
-- User Data Export
-- =============================================================================

-- name: ListUserParticipations :many
SELECT p.joined_at, p.cash_balance, p.portfolio_value,
    g.name AS game_name, g.status AS game_status
FROM participants p
JOIN games g ON g.id = p.game_id
WHERE p.user_id = ?
ORDER BY p.joined_at DESC;

-- =============================================================================
-- Avatars
-- =============================================================================

-- name: UpsertAvatar :exec
INSERT OR IGNORE INTO avatars (key, name, image_path, category, achievement_key, sort_order)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ListAvatars :many
SELECT * FROM avatars ORDER BY sort_order, id;

-- name: GetAvatar :one
SELECT * FROM avatars WHERE id = ?;

-- name: UpdateUserAvatar :exec
UPDATE users SET avatar_id = ? WHERE id = ?;

-- name: GetUserAvatarPath :one
SELECT COALESCE(a.image_path, '') AS avatar_path
FROM users u
LEFT JOIN avatars a ON a.id = u.avatar_id
WHERE u.id = ?;

-- =============================================================================
-- Lobby Chat
-- =============================================================================

-- name: CreateLobbyMessage :one
INSERT INTO lobby_messages (user_id, message, blocked_reason)
VALUES (?, ?, ?)
RETURNING *;

-- ListLobbyMessages lists posted messages, blocked ones (admins only), or
-- both.
-- name: ListLobbyMessages :many
SELECT lm.*, u.name AS user_name,
    COALESCE(a.image_path, '') AS avatar_path
FROM lobby_messages lm
JOIN users u ON u.id = lm.user_id
LEFT JOIN avatars a ON a.id = u.avatar_id
WHERE u.blocked_at IS NULL
  AND ((lm.blocked_reason = '' AND CAST(sqlc.arg(show_posted) AS INTEGER) = 1)
    OR (lm.blocked_reason != '' AND CAST(sqlc.arg(show_blocked) AS INTEGER) = 1))
ORDER BY lm.created_at DESC
LIMIT sqlc.arg(limit) OFFSET sqlc.arg(offset);

-- name: CountLobbyMessages :one
SELECT COUNT(*) FROM lobby_messages lm
JOIN users u ON u.id = lm.user_id
WHERE u.blocked_at IS NULL
  AND ((lm.blocked_reason = '' AND CAST(sqlc.arg(show_posted) AS INTEGER) = 1)
    OR (lm.blocked_reason != '' AND CAST(sqlc.arg(show_blocked) AS INTEGER) = 1));

-- CountBlockedLobbyMessages is the admin bar's count of blocked messages
-- waiting for review. Unblocking, deleting or blocking the author clears one.
-- name: CountBlockedLobbyMessages :one
SELECT COUNT(*) FROM lobby_messages lm
JOIN users u ON u.id = lm.user_id
WHERE u.blocked_at IS NULL AND lm.blocked_reason != '';

-- CountRecentLobbyPosts counts a player's messages, posted or blocked, in the
-- last minute and the last day, for the lobby's rate limit.
-- name: CountRecentLobbyPosts :one
SELECT CAST(COALESCE(SUM(created_at > datetime('now', '-1 minute')), 0) AS INTEGER) AS last_minute,
    COUNT(*) AS last_day
FROM lobby_messages
WHERE user_id = ? AND created_at > datetime('now', '-1 day');

-- name: GetLobbyMessage :one
SELECT * FROM lobby_messages WHERE id = ?;

-- name: UnblockLobbyMessage :exec
UPDATE lobby_messages SET blocked_reason = '' WHERE id = ?;

-- name: DeleteLobbyMessage :exec
DELETE FROM lobby_messages WHERE id = ?;

-- =============================================================================
-- Referral Bonuses
-- =============================================================================

-- name: InsertReferralBonus :exec
INSERT OR IGNORE INTO referral_bonuses (invite_id, referrer_id, referred_id, game_id, bonus_amount)
VALUES (?, ?, ?, ?, ?);


-- name: CountAllReferralBonuses :one
SELECT COUNT(*) FROM referral_bonuses WHERE referrer_id = ?;

-- =============================================================================
-- Ask a Question
-- =============================================================================

-- name: CreateQuestion :one
INSERT INTO questions (user_id, title, body, topic_id) VALUES (?, ?, ?, ?)
RETURNING id;

-- name: SetQuestionTopic :exec
UPDATE questions SET topic_id = ? WHERE id = ?;

-- name: CountRecentQuestions :one
SELECT COUNT(*) FROM questions
WHERE user_id = ? AND created_at > datetime('now', '-1 day');

-- Most votes first; the handler re-sorts for newest first. Show is 'all',
-- 'answered' or 'open'; topic 0 means every topic.
-- name: ListQuestions :many
SELECT q.id, q.user_id, q.title, q.body, q.answer, q.answered_at, q.created_at,
       u.name AS user_name,
       COALESCE(t.name, '') AS topic_name, COALESCE(t.slug, '') AS topic_slug,
       q.answer_video_id IS NOT NULL AS has_video,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id = q.id) AS votes,
       EXISTS (SELECT 1 FROM question_votes v WHERE v.question_id = q.id AND v.user_id = sqlc.arg(viewer)) AS voted
FROM questions q
JOIN users u ON u.id = q.user_id
LEFT JOIN topics t ON t.id = q.topic_id
WHERE q.hidden = 0
  AND (CAST(sqlc.arg(show) AS TEXT) = 'all'
       OR (sqlc.arg(show) = 'answered' AND q.answer != '')
       OR (sqlc.arg(show) = 'open' AND q.answer = ''))
  AND (CAST(sqlc.arg(topic) AS INTEGER) = 0 OR q.topic_id = sqlc.arg(topic))
ORDER BY votes DESC, q.created_at DESC
LIMIT sqlc.arg(lim);

-- The live Q&A queue: open questions, most votes first.
-- name: ListLiveQueue :many
SELECT q.id, q.user_id, q.title, q.body, q.created_at,
       u.name AS user_name,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id = q.id) AS votes,
       EXISTS (SELECT 1 FROM question_votes v WHERE v.question_id = q.id AND v.user_id = sqlc.arg(viewer)) AS voted
FROM questions q
JOIN users u ON u.id = q.user_id
WHERE q.hidden = 0 AND q.answer = ''
ORDER BY votes DESC, q.created_at
LIMIT 20;

-- Questions answered during a stream.
-- name: ListLiveAnswered :many
SELECT q.id, q.title, q.answer_seconds FROM questions q
WHERE q.live_event_id = ? AND q.hidden = 0
ORDER BY q.answer_seconds;

-- name: GetQuestion :one
SELECT q.id, q.user_id, q.title, q.body, q.answer, q.answered_at, q.created_at,
       u.name AS user_name,
       COALESCE(a.name, '') AS answered_by_name,
       q.topic_id, COALESCE(t.name, '') AS topic_name, COALESCE(t.slug, '') AS topic_slug,
       q.answer_video_id, q.answer_seconds, q.live_event_id,
       COALESCE(av.title, '') AS video_title, COALESCE(av.embed_url, '') AS video_embed_url,
       COALESCE(av.url, '') AS video_url, COALESCE(av.vertical, 0) AS video_vertical,
       COALESCE(av.thumb_url, '') AS video_thumb_url,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id = q.id) AS votes,
       EXISTS (SELECT 1 FROM question_votes v WHERE v.question_id = q.id AND v.user_id = sqlc.arg(viewer)) AS voted
FROM questions q
JOIN users u ON u.id = q.user_id
LEFT JOIN users a ON a.id = q.answered_by
LEFT JOIN topics t ON t.id = q.topic_id
LEFT JOIN videos av ON av.id = q.answer_video_id
WHERE q.id = sqlc.arg(id) AND q.hidden = 0;

-- name: AddQuestionVote :exec
INSERT OR IGNORE INTO question_votes (question_id, user_id) VALUES (?, ?);

-- name: RemoveQuestionVote :exec
DELETE FROM question_votes WHERE question_id = ? AND user_id = ?;

-- name: AnswerQuestion :exec
UPDATE questions SET answer = ?, answered_by = ?,
    answered_at = COALESCE(answered_at, datetime('now'))
WHERE id = ?;

-- Points the answer at a video, from a given second.
-- name: SetQuestionVideo :exec
UPDATE questions SET answer_video_id = ?, answer_seconds = ? WHERE id = ?;

-- Marks a question answered during a live stream. Its followers are emailed
-- once the stream is over (answer_mailed = 0 until then).
-- name: AnswerOnAir :exec
UPDATE questions SET live_event_id = sqlc.arg(live_event_id), answer_seconds = sqlc.arg(answer_seconds),
    answer = CASE WHEN answer = '' THEN sqlc.arg(answer) ELSE answer END,
    answered_by = sqlc.arg(answered_by), answered_at = COALESCE(answered_at, datetime('now')),
    answer_mailed = 0
WHERE id = sqlc.arg(id);

-- On-air answers whose stream has ended. A YouTube stream waits for its
-- recording, so the email can link to the moment.
-- name: ListOnAirAnswersToMail :many
SELECT q.id, q.user_id, q.title, q.answer, q.answer_seconds, e.video_id AS event_video_id,
       e.title AS event_title, e.platform AS event_platform,
       COALESCE(a.name, '') AS answered_by_name
FROM questions q
JOIN live_events e ON e.id = q.live_event_id
LEFT JOIN users a ON a.id = q.answered_by
WHERE q.answer_mailed = 0 AND q.hidden = 0 AND e.status = 'ended'
  AND (e.source != 'youtube' OR e.video_id IS NOT NULL);

-- name: MarkAnswerMailed :exec
UPDATE questions SET answer_mailed = 1 WHERE id = ?;

-- name: ListTopicQuestions :many
SELECT q.id, q.title, q.answer != '' AS answered,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id = q.id) AS votes
FROM questions q
WHERE q.topic_id = ? AND q.hidden = 0
ORDER BY answered DESC, votes DESC
LIMIT 10;

-- name: HideQuestion :exec
UPDATE questions SET hidden = 1 WHERE id = ?;

-- name: DeleteOwnQuestion :execrows
DELETE FROM questions WHERE id = ? AND user_id = ? AND answer = '';

-- People to tell when a question is answered: the asker and everyone who
-- voted for it.
-- name: ListQuestionFollowers :many
SELECT user_id FROM questions WHERE id = sqlc.arg(id)
UNION
SELECT user_id FROM question_votes WHERE question_id = sqlc.arg(id);

-- =============================================================================
-- Courses
-- =============================================================================

-- name: ListPublishedCourses :many
SELECT c.id, c.slug, c.title, c.summary, c.art, c.cover_version,
       (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lessons,
       (SELECT COALESCE(SUM(l.minutes), 0) FROM lessons l WHERE l.course_id = c.id) AS minutes,
       (SELECT COUNT(*) FROM lessons l JOIN lesson_progress p ON p.lesson_id = l.id
        WHERE l.course_id = c.id AND p.user_id = sqlc.arg(viewer)) AS completed
FROM courses c
WHERE c.published = 1
ORDER BY c.sort_order, c.id;

-- name: ListAllCourses :many
SELECT c.*, (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lessons
FROM courses c
ORDER BY c.sort_order, c.id;

-- name: GetCourse :one
SELECT * FROM courses WHERE id = ?;

-- name: GetCourseBySlug :one
SELECT * FROM courses WHERE slug = ?;

-- name: CreateCourse :one
INSERT INTO courses (slug, title, summary) VALUES (?, ?, ?)
RETURNING id;

-- name: UpdateCourse :exec
UPDATE courses SET title = ?, summary = ?, sort_order = ?, art = ?, vimeo_thumbs = ? WHERE id = ?;

-- name: SetCoursePublished :exec
UPDATE courses SET published = sqlc.arg(published),
    published_at = CASE WHEN sqlc.arg(published) = 1 THEN COALESCE(published_at, datetime('now')) ELSE published_at END
WHERE id = sqlc.arg(id);

-- name: DeleteCourse :exec
DELETE FROM courses WHERE id = ?;

-- name: SaveCourseCover :exec
INSERT INTO course_covers (course_id, content_type, data) VALUES (?, ?, ?)
ON CONFLICT (course_id) DO UPDATE SET content_type = excluded.content_type, data = excluded.data;

-- name: GetCourseCover :one
SELECT content_type, data FROM course_covers WHERE course_id = ?;

-- name: DeleteCourseCover :exec
DELETE FROM course_covers WHERE course_id = ?;

-- name: SetCourseCoverVersion :exec
UPDATE courses SET cover_version = ? WHERE id = ?;

-- name: ListLessons :many
SELECT l.*,
       EXISTS (SELECT 1 FROM lesson_progress p WHERE p.lesson_id = l.id AND p.user_id = sqlc.arg(viewer)) AS completed,
       EXISTS (SELECT 1 FROM lesson_thumbs t WHERE t.lesson_id = l.id) AS has_thumb
FROM lessons l
WHERE l.course_id = sqlc.arg(course_id)
ORDER BY l.sort_order, l.id;

-- name: GetLesson :one
SELECT * FROM lessons WHERE id = ?;

-- name: CreateLesson :one
INSERT INTO lessons (course_id, title, description, video_url, embed_url, minutes, sort_order)
VALUES (sqlc.arg(course_id), sqlc.arg(title), sqlc.arg(description), sqlc.arg(video_url), sqlc.arg(embed_url), sqlc.arg(minutes),
        (SELECT COALESCE(MAX(l.sort_order), 0) + 1 FROM lessons l WHERE l.course_id = sqlc.arg(course_id)))
RETURNING id;

-- name: SetCourseVimeoFolder :exec
UPDATE courses SET vimeo_folder = ? WHERE id = ?;

-- name: GetCourseLessonByVideo :one
SELECT id FROM lessons WHERE course_id = ? AND video_url = ? LIMIT 1;

-- name: SaveLessonThumb :exec
INSERT INTO lesson_thumbs (lesson_id, content_type, data) VALUES (?, ?, ?)
ON CONFLICT (lesson_id) DO UPDATE SET content_type = excluded.content_type, data = excluded.data;

-- name: GetLessonThumb :one
SELECT content_type, data FROM lesson_thumbs WHERE lesson_id = ?;

-- name: DeleteLessonThumb :exec
DELETE FROM lesson_thumbs WHERE lesson_id = ?;

-- name: UpdateLesson :exec
UPDATE lessons SET title = ?, description = ?, video_url = ?, embed_url = ?, minutes = ?, sort_order = ?
WHERE id = ?;

-- name: DeleteLesson :exec
DELETE FROM lessons WHERE id = ?;

-- name: CompleteLesson :exec
INSERT OR IGNORE INTO lesson_progress (user_id, lesson_id) VALUES (?, ?);

-- name: UncompleteLesson :exec
DELETE FROM lesson_progress WHERE user_id = ? AND lesson_id = ?;

-- name: ListActiveUserIDs :many
SELECT id FROM users WHERE deleted_at IS NULL ORDER BY id;

-- =============================================================================
-- Learn: videos, topics and live streams
-- =============================================================================

-- name: GetMediaState :one
SELECT value FROM media_state WHERE key = ?;

-- name: SetMediaState :exec
INSERT INTO media_state (key, value) VALUES (?, ?)
ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- A changed title or description sends the video back to Claude.
-- name: UpsertVideo :one
INSERT INTO videos (platform, external_id, url, embed_url, title, description, thumb_url,
                    published_at, duration_seconds, vertical, live_status, was_live, view_count)
VALUES (sqlc.arg(platform), sqlc.arg(external_id), sqlc.arg(url), sqlc.arg(embed_url), sqlc.arg(title),
        sqlc.arg(description), sqlc.arg(thumb_url), sqlc.arg(published_at), sqlc.arg(duration_seconds),
        sqlc.arg(vertical), sqlc.arg(live_status), sqlc.arg(was_live), sqlc.arg(view_count))
ON CONFLICT(platform, external_id) DO UPDATE SET
    url = excluded.url,
    embed_url = excluded.embed_url,
    title = excluded.title,
    description = excluded.description,
    thumb_url = excluded.thumb_url,
    published_at = excluded.published_at,
    duration_seconds = excluded.duration_seconds,
    vertical = excluded.vertical,
    live_status = excluded.live_status,
    was_live = excluded.was_live,
    view_count = excluded.view_count,
    classified_at = CASE WHEN videos.title != excluded.title OR videos.description != excluded.description
                         THEN NULL ELSE videos.classified_at END,
    classify_attempts = CASE WHEN videos.title != excluded.title OR videos.description != excluded.description
                             THEN 0 ELSE videos.classify_attempts END
RETURNING id;

-- name: GetVideo :one
SELECT * FROM videos WHERE id = ?;

-- name: GetVideoByExternalID :one
SELECT * FROM videos WHERE platform = ? AND external_id = ?;

-- Videos for the Watch page rows. Streams still upcoming or live are on the
-- Live tab instead.
-- name: ListLatestVideos :many
SELECT * FROM videos
WHERE hidden = 0 AND live_status = '' AND vertical = sqlc.arg(vertical)
ORDER BY published_at DESC
LIMIT sqlc.arg(lim);

-- name: ListFeaturedVideos :many
SELECT * FROM videos
WHERE hidden = 0 AND live_status = '' AND featured = 1
ORDER BY published_at DESC
LIMIT 6;

-- name: ListTopicVideos :many
SELECT v.* FROM videos v
JOIN video_topics vt ON vt.video_id = v.id
WHERE vt.topic_id = sqlc.arg(topic_id) AND v.hidden = 0 AND v.live_status = ''
ORDER BY v.published_at DESC
LIMIT sqlc.arg(lim) OFFSET sqlc.arg(off);

-- name: CountTopicVideos :one
SELECT COUNT(*) FROM videos v
JOIN video_topics vt ON vt.video_id = v.id
WHERE vt.topic_id = ? AND v.hidden = 0 AND v.live_status = '';

-- Newest first; the handler moves title matches to the top.
-- name: SearchVideos :many
SELECT * FROM videos
WHERE hidden = 0 AND live_status = ''
  AND (title LIKE '%' || CAST(sqlc.arg(q) AS TEXT) || '%' OR description LIKE '%' || CAST(sqlc.arg(q) AS TEXT) || '%')
ORDER BY published_at DESC
LIMIT 60;

-- Videos sharing the most topics with this one, newest first.
-- name: ListRelatedVideos :many
SELECT v.*, COUNT(*) AS shared FROM videos v
JOIN video_topics vt ON vt.video_id = v.id
WHERE vt.topic_id IN (SELECT x.topic_id FROM video_topics x WHERE x.video_id = sqlc.arg(id))
  AND v.id != sqlc.arg(id) AND v.hidden = 0 AND v.live_status = ''
GROUP BY v.id
ORDER BY shared DESC, v.published_at DESC
LIMIT 8;

-- name: ListTopics :many
-- Every Learn page runs this. The counts come from one pass over the
-- videos: a count per topic made SQLite walk every visible video for each
-- topic (52 ms with 1,700 videos, against 8 ms).
SELECT t.*, CAST(COALESCE(c.n, 0) AS INTEGER) AS videos
FROM topics t
LEFT JOIN (SELECT vt.topic_id, COUNT(*) AS n
           FROM video_topics vt JOIN videos v ON v.id = vt.video_id
           WHERE v.hidden = 0 AND v.live_status = ''
           GROUP BY vt.topic_id) c ON c.topic_id = t.id
ORDER BY t.sort_order, t.name;

-- name: GetTopicBySlug :one
SELECT * FROM topics WHERE slug = ?;

-- name: CreateTopic :exec
INSERT INTO topics (slug, name, description, sort_order)
VALUES (?, ?, ?, (SELECT COALESCE(MAX(t.sort_order), 0) + 1 FROM topics t));

-- name: UpdateTopic :exec
UPDATE topics SET name = ?, description = ?, sort_order = ? WHERE id = ?;

-- name: DeleteTopic :exec
DELETE FROM topics WHERE id = ?;

-- name: ListVideoTopics :many
SELECT t.id, t.slug, t.name, vt.source FROM topics t
JOIN video_topics vt ON vt.topic_id = t.id
WHERE vt.video_id = ?
ORDER BY t.sort_order;

-- name: AddVideoTopic :exec
INSERT INTO video_topics (video_id, topic_id, source) VALUES (?, ?, ?)
ON CONFLICT(video_id, topic_id) DO NOTHING;

-- name: RemoveVideoTopic :exec
DELETE FROM video_topics WHERE video_id = ? AND topic_id = ?;

-- Clears Claude's picks before it picks again. An admin's stay.
-- name: ClearClaudeVideoTopics :exec
DELETE FROM video_topics WHERE video_id = ? AND source = 'claude';

-- Videos Claude hasn't sorted yet, leaving out those it has failed on
-- max_attempts times.
-- name: ListUnclassifiedVideos :many
SELECT * FROM videos
WHERE classified_at IS NULL AND hidden = 0 AND live_status = ''
  AND classify_attempts < sqlc.arg(max_attempts)
ORDER BY published_at DESC
LIMIT sqlc.arg(lim);

-- name: SetVideoClassified :exec
UPDATE videos SET classified_at = datetime('now'), classify_attempts = 0 WHERE id = ?;

-- One failed try at sorting a video; returns the tries so far.
-- name: AddVideoClassifyAttempt :one
UPDATE videos SET classify_attempts = classify_attempts + 1 WHERE id = ?
RETURNING classify_attempts;

-- Claude's picks, cleared before it picks again; an admin's stay.
-- name: ClearClaudeVideoStocks :exec
DELETE FROM video_stocks WHERE video_id = ? AND source = 'claude';

-- Claude's pick, by symbol. A stock an admin already linked stays theirs.
-- name: AddVideoStockBySymbol :exec
INSERT OR IGNORE INTO video_stocks (video_id, stock_id)
SELECT sqlc.arg(video_id), s.id FROM stocks s WHERE s.symbol = sqlc.arg(symbol);

-- An admin's link, which reclassifying keeps.
-- name: AddVideoStockAdmin :exec
INSERT INTO video_stocks (video_id, stock_id, source) VALUES (?, ?, 'admin')
ON CONFLICT (video_id, stock_id) DO UPDATE SET source = 'admin';

-- name: RemoveVideoStock :exec
DELETE FROM video_stocks WHERE video_id = ? AND stock_id = ?;

-- name: ListVideoStocks :many
-- Retired stocks are left out: their chips would open a stock nobody can
-- trade.
SELECT s.id, s.symbol, s.name, vs.source FROM stocks s
JOIN video_stocks vs ON vs.stock_id = s.id
WHERE vs.video_id = ? AND s.is_active = 1
ORDER BY s.symbol;

-- name: ListStockVideos :many
SELECT v.* FROM videos v
JOIN video_stocks vs ON vs.video_id = v.id
WHERE vs.stock_id = ? AND v.hidden = 0 AND v.hide_stocks = 0 AND v.live_status = ''
ORDER BY v.published_at DESC
LIMIT 6;

-- The admin list.
-- name: ListVideosAdmin :many
SELECT v.id, v.platform, v.title, v.url, v.thumb_url, v.published_at, v.hidden, v.featured,
       v.vertical, v.live_status, v.classified_at,
       CAST(COALESCE((SELECT GROUP_CONCAT(t.name, ', ') FROM video_topics vt JOIN topics t ON t.id = vt.topic_id
                      WHERE vt.video_id = v.id), '') AS TEXT) AS topic_names
FROM videos v
WHERE CAST(sqlc.arg(q) AS TEXT) = '' OR v.title LIKE '%' || sqlc.arg(q) || '%'
ORDER BY v.published_at DESC
LIMIT sqlc.arg(lim) OFFSET sqlc.arg(off);

-- name: CountVideosByPlatform :many
SELECT platform, COUNT(*) AS videos, CAST(SUM(classified_at IS NULL) AS INTEGER) AS unclassified
FROM videos GROUP BY platform ORDER BY platform;

-- name: SetVideoHidden :exec
UPDATE videos SET hidden = ? WHERE id = ?;

-- name: SetVideoFeatured :exec
UPDATE videos SET featured = ? WHERE id = ?;

-- name: SetVideoHideStocks :exec
UPDATE videos SET hide_stocks = ? WHERE id = ?;

-- name: DeleteVideo :exec
DELETE FROM videos WHERE id = ?;

-- name: DeleteVideoByExternalID :exec
DELETE FROM videos WHERE platform = ? AND external_id = ?;

-- name: ListPlatformVideoIDs :many
SELECT id, external_id FROM videos WHERE platform = ?;

-- YouTube streams still upcoming or live, for the sync to re-check.
-- name: ListLiveYouTubeVideoIDs :many
SELECT external_id FROM videos WHERE platform = 'youtube' AND live_status != '';

-- Videos to pick from when answering a question with one.
-- name: PickVideos :many
SELECT id, platform, title, published_at FROM videos
WHERE hidden = 0 AND live_status = '' AND (CAST(sqlc.arg(q) AS TEXT) = '' OR title LIKE '%' || sqlc.arg(q) || '%')
ORDER BY published_at DESC
LIMIT 30;

-- name: UpsertYouTubeLiveEvent :exec
INSERT INTO live_events (platform, url, embed_url, video_id, title, description, scheduled_at,
                         started_at, ended_at, status, source)
VALUES ('youtube', sqlc.arg(url), sqlc.arg(embed_url), sqlc.arg(video_id), sqlc.arg(title), sqlc.arg(description),
        sqlc.arg(scheduled_at), sqlc.arg(started_at), sqlc.arg(ended_at), sqlc.arg(status), 'youtube')
ON CONFLICT(video_id) DO UPDATE SET
    url = excluded.url,
    embed_url = excluded.embed_url,
    title = excluded.title,
    description = excluded.description,
    scheduled_at = excluded.scheduled_at,
    started_at = COALESCE(excluded.started_at, live_events.started_at),
    ended_at = COALESCE(excluded.ended_at, live_events.ended_at),
    status = CASE WHEN live_events.status = 'cancelled' THEN 'cancelled' ELSE excluded.status END;

-- name: DeleteYouTubeLiveEvent :exec
DELETE FROM live_events WHERE video_id = ? AND source = 'youtube';

-- name: CreateLiveEvent :one
INSERT INTO live_events (platform, url, embed_url, title, description, scheduled_at, status, source)
VALUES (?, ?, ?, ?, ?, ?, ?, 'admin')
RETURNING id;

-- name: UpdateLiveEvent :exec
UPDATE live_events SET platform = ?, url = ?, embed_url = ?, title = ?, description = ?, scheduled_at = ?
WHERE id = ?;

-- name: GoLive :exec
UPDATE live_events SET status = 'live', started_at = COALESCE(started_at, datetime('now')) WHERE id = ?;

-- Starts a stream the TikTok check found on air, from when TikTok says it
-- began.
-- name: GoLiveAt :exec
UPDATE live_events SET status = 'live', started_at = COALESCE(started_at, sqlc.arg(started_at)) WHERE id = sqlc.arg(id);

-- name: EndLive :exec
UPDATE live_events SET status = 'ended', ended_at = COALESCE(ended_at, datetime('now')) WHERE id = ?;

-- Ends a TikTok stream at the last check that found it on air, not when the
-- checks off air ran out 5 minutes later.
-- name: EndTikTokLive :exec
UPDATE live_events SET status = 'ended',
    ended_at = COALESCE(ended_at,
        (SELECT MAX(c.checked_at) FROM tiktok_live_checks c WHERE c.event_id = live_events.id AND c.result = 'live'),
        datetime('now'))
WHERE live_events.id = sqlc.arg(id);

-- Attaches a stream's recording (a video in the library), or takes it off
-- with NULL.
-- name: SetLiveRecording :exec
UPDATE live_events SET video_id = ? WHERE id = ?;

-- name: CancelLive :exec
UPDATE live_events SET status = 'cancelled' WHERE id = ?;

-- name: DeleteLiveEvent :exec
DELETE FROM live_events WHERE id = ?;

-- name: GetLiveEvent :one
SELECT * FROM live_events WHERE id = ?;

-- name: ListLiveNow :many
SELECT * FROM live_events WHERE status = 'live' ORDER BY started_at DESC;

-- Upcoming streams. One an hour overdue without starting has probably been
-- abandoned, so it drops off.
-- name: ListUpcomingLive :many
SELECT * FROM live_events
WHERE status = 'upcoming' AND (scheduled_at IS NULL OR scheduled_at > datetime('now', '-1 hour'))
ORDER BY scheduled_at
LIMIT 20;

-- Ended streams worth listing: those with a recording to watch, and those
-- Rob answered questions in. TikTok keeps no recording people can watch, so
-- a TikTok stream has one only once an admin attaches the copy Rob saved.
-- name: ListPastLive :many
SELECT e.id, e.title, e.status, e.platform, e.started_at, e.ended_at,
       v.id IS NOT NULL AS recorded,
       COALESCE(v.id, 0) AS rec_video_id, COALESCE(v.thumb_url, '') AS thumb_url,
       COALESCE(v.duration_seconds, 0) AS duration_seconds, COALESCE(v.vertical, 0) AS vertical,
       (SELECT COUNT(*) FROM questions q WHERE q.live_event_id = e.id AND q.hidden = 0) AS answered
FROM live_events e
LEFT JOIN videos v ON v.id = e.video_id AND v.hidden = 0
WHERE e.status = 'ended'
  AND (v.id IS NOT NULL OR EXISTS (SELECT 1 FROM questions q WHERE q.live_event_id = e.id AND q.hidden = 0))
ORDER BY COALESCE(e.started_at, e.scheduled_at) DESC
LIMIT ?;

-- name: ListAllLiveEvents :many
SELECT * FROM live_events ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 100;

-- TikTok streams to check for Rob starting or ending: booked ones from 15
-- minutes before their start until 2 hours after, and ones on now.
-- name: ListTikTokLiveToCheck :many
SELECT * FROM live_events
WHERE platform = 'tiktok'
  AND (status = 'live' OR (status = 'upcoming'
       AND scheduled_at <= datetime('now', '+15 minutes') AND scheduled_at > datetime('now', '-2 hours')))
ORDER BY scheduled_at;

-- name: LogTikTokLiveCheck :one
INSERT INTO tiktok_live_checks (account, booked, result, http_status, detail)
VALUES (?, ?, ?, ?, ?)
RETURNING id;

-- name: NoteTikTokLiveCheck :exec
UPDATE tiktok_live_checks SET detail = ?, event_id = ? WHERE id = ?;

-- Whether a check has seen this stream on air.
-- name: TikTokStreamSeen :one
SELECT EXISTS(SELECT 1 FROM tiktok_live_checks WHERE event_id = ? AND result = 'live');

-- When a check last found this stream on air (UTC), or '' if none has.
-- name: TikTokLastSeenLive :one
SELECT CAST(COALESCE(MAX(checked_at), '') AS TEXT) FROM tiktok_live_checks WHERE event_id = ? AND result = 'live';

-- Checks in a row that found the account off air (errors don't count).
-- name: TikTokOfflineStreak :one
SELECT COUNT(*) FROM tiktok_live_checks c
WHERE c.account = sqlc.arg(account) AND c.result = 'offline'
  AND c.id > COALESCE((SELECT MAX(l.id) FROM tiktok_live_checks l WHERE l.account = sqlc.arg(account) AND l.result = 'live'), 0);

-- Whether TikTok has refused the account's checks since a time (UTC).
-- name: TikTokBlockedSince :one
SELECT EXISTS(SELECT 1 FROM tiktok_live_checks
              WHERE account = ? AND http_status IN (403, 429) AND checked_at >= ?);

-- name: PruneTikTokLiveChecks :exec
DELETE FROM tiktok_live_checks WHERE checked_at < datetime('now', '-30 days');

-- name: ListTikTokLiveChecks :many
SELECT * FROM tiktok_live_checks ORDER BY id DESC LIMIT ?;

-- name: CountTikTokLiveChecksSince :one
SELECT COUNT(*) AS checks,
       CAST(COALESCE(SUM(result = 'live'), 0) AS INTEGER) AS live,
       CAST(COALESCE(SUM(result = 'error'), 0) AS INTEGER) AS failed,
       CAST(COALESCE(SUM(http_status IN (403, 429)), 0) AS INTEGER) AS blocked
FROM tiktok_live_checks WHERE checked_at >= ?;

-- name: ListLiveToAnnounce :many
SELECT * FROM live_events WHERE status = 'upcoming' AND announced = 0;

-- name: MarkLiveAnnounced :exec
UPDATE live_events SET announced = 1 WHERE id = ?;

-- name: ListLiveToNotifyStart :many
SELECT * FROM live_events WHERE status = 'live' AND start_notified = 0;

-- name: MarkLiveStartNotified :exec
UPDATE live_events SET start_notified = 1, announced = 1 WHERE id = ?;

-- name: AddLiveReminder :exec
INSERT OR IGNORE INTO live_reminders (event_id, user_id) VALUES (?, ?);

-- name: RemoveLiveReminder :exec
DELETE FROM live_reminders WHERE event_id = ? AND user_id = ?;

-- name: ListUserLiveReminders :many
SELECT event_id FROM live_reminders WHERE user_id = ?;

-- name: ListLiveReminderUserIDs :many
SELECT user_id FROM live_reminders WHERE event_id = ?;

-- name: CountUSListings :one
SELECT COUNT(*) FROM us_listings;

-- name: InsertUSListing :exec
-- New symbols only: a known one keeps its first_seen.
INSERT OR IGNORE INTO us_listings (symbol, exchange, name, type, first_seen, baseline)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ListListingsToCheck :many
-- New listings still waiting for a market cap: seen in the last 30 days,
-- not in the baseline, not dismissed, not already a stock, and checked
-- fewer than max_checks times. Least-checked first, so when a run is capped
-- every listing gets its turn.
SELECT l.symbol, l.exchange, l.name, l.checks FROM us_listings l
WHERE l.baseline = 0 AND l.dismissed = 0 AND l.market_cap = 0
  AND l.checks < @max_checks AND l.first_seen >= @since
  AND NOT EXISTS (SELECT 1 FROM stocks s WHERE s.symbol = l.symbol AND s.market = 'sp500')
ORDER BY l.checks, l.first_seen, l.symbol;

-- name: SetListingChecked :exec
-- One /statistics call made; market_cap stays 0 if it wasn't known yet.
UPDATE us_listings SET checks = checks + 1, market_cap = @market_cap
WHERE symbol = @symbol AND exchange = @exchange;

-- name: ListListingsToAlert :many
-- New listings big enough to tell admins about, not yet told.
SELECT l.symbol, l.exchange, l.name, l.market_cap FROM us_listings l
WHERE l.baseline = 0 AND l.dismissed = 0 AND l.alerted_at IS NULL
  AND l.market_cap >= @min_cap
  AND NOT EXISTS (SELECT 1 FROM stocks s WHERE s.symbol = l.symbol AND s.market = 'sp500')
ORDER BY l.market_cap DESC;

-- name: MarkListingAlerted :exec
UPDATE us_listings SET alerted_at = datetime('now') WHERE symbol = ? AND exchange = ?;

-- name: DismissListing :exec
UPDATE us_listings SET dismissed = 1 WHERE symbol = ? AND exchange = ?;

-- name: ListNewListings :many
-- New listings for /admin/stocks, biggest first, with whether each is
-- already a stock.
SELECT l.symbol, l.exchange, l.name, l.type, l.first_seen, l.market_cap, l.checks,
       EXISTS (SELECT 1 FROM stocks s WHERE s.symbol = l.symbol AND s.market = 'sp500') AS added
FROM us_listings l
WHERE l.baseline = 0 AND l.dismissed = 0 AND l.first_seen >= @since
ORDER BY l.market_cap DESC, l.first_seen DESC, l.symbol
LIMIT 100;

-- name: ListAdminIDs :many
SELECT id FROM users WHERE is_admin = 1 AND deleted_at IS NULL AND blocked_at IS NULL;

-- =============================================================================
-- Usage stats (internal/stats, /admin/stats): counts only, never who
-- =============================================================================

-- name: AddStatCount :exec
INSERT INTO stat_counts (period, metric, item, n) VALUES (?, ?, ?, ?)
ON CONFLICT(period, metric, item) DO UPDATE SET n = n + excluded.n;

-- name: SetStatCount :exec
INSERT INTO stat_counts (period, metric, item, n) VALUES (?, ?, ?, ?)
ON CONFLICT(period, metric, item) DO UPDATE SET n = excluded.n;

-- name: DayCounts :one
-- What happened between from_at and to_at (UTC; one day in TIMEZONE),
-- counted from the tables that already record it. first_trades counts
-- players' first trade in a game; traders, the players who traded at all.
SELECT
    (SELECT COUNT(*) FROM users su WHERE su.created_at >= @from_at AND su.created_at < @to_at) AS signups,
    (SELECT COUNT(*) FROM transactions st WHERE st.created_at >= @from_at AND st.created_at < @to_at) AS trades,
    (SELECT COUNT(DISTINCT sp.participant_id) FROM transactions sp WHERE sp.created_at >= @from_at AND sp.created_at < @to_at) AS traders,
    (SELECT COUNT(*) FROM transactions sf
     WHERE sf.created_at >= @from_at AND sf.created_at < @to_at
       AND NOT EXISTS (SELECT 1 FROM transactions se WHERE se.participant_id = sf.participant_id
                       AND (se.created_at < sf.created_at OR (se.created_at = sf.created_at AND se.id < sf.id)))) AS first_trades,
    (SELECT COUNT(*) FROM lobby_messages sl WHERE sl.created_at >= @from_at AND sl.created_at < @to_at AND sl.blocked_reason = '') AS chat_posted,
    (SELECT COUNT(*) FROM lobby_messages sb WHERE sb.created_at >= @from_at AND sb.created_at < @to_at AND sb.blocked_reason != '') AS chat_blocked,
    (SELECT COUNT(*) FROM questions sq WHERE sq.created_at >= @from_at AND sq.created_at < @to_at) AS questions,
    (SELECT COUNT(*) FROM question_votes sv WHERE sv.created_at >= @from_at AND sv.created_at < @to_at) AS question_votes,
    (SELECT COUNT(*) FROM lesson_progress sd WHERE sd.completed_at >= @from_at AND sd.completed_at < @to_at) AS lessons_done,
    (SELECT COUNT(*) FROM game_invites si WHERE si.created_at >= @from_at AND si.created_at < @to_at) AS invites,
    (SELECT COUNT(*) FROM referral_bonuses sr WHERE sr.created_at >= @from_at AND sr.created_at < @to_at) AS referrals;

-- name: FirstSignupAt :one
-- When the first account was made, where the stats backfill starts.
SELECT CAST(COALESCE(MIN(created_at), '') AS TEXT) FROM users;

-- name: ListSiteStats :many
-- Every count, days and months, for /admin/stats, with the counts for each
-- video, lesson, course or calculator added up.
SELECT period, metric, CAST(SUM(n) AS INTEGER) AS n FROM stat_counts
GROUP BY period, metric
ORDER BY period;

-- name: ListItemStats :many
-- The videos, lessons, courses and calculators counted in a month
-- ('2026-11'), most first.
SELECT metric, item, CAST(SUM(n) AS INTEGER) AS n FROM stat_counts
WHERE item != '' AND period LIKE CAST(@month AS TEXT) || '-__'
GROUP BY metric, item
ORDER BY n DESC, metric, item;

-- name: ListMonthlyPlayers :many
-- Each monthly game's players, and how many of them traded.
SELECT CAST(g.quarter AS TEXT) AS month, COUNT(p.id) AS players,
       CAST(COALESCE(SUM(p.traded), 0) AS INTEGER) AS traded
FROM games g JOIN participants p ON p.game_id = g.id
WHERE g.quarter IS NOT NULL AND g.quarter LIKE '____-__'
GROUP BY g.quarter
ORDER BY g.quarter;

-- Push notifications (internal/push, handler/push.go).

-- name: UpsertPushDevice :exec
INSERT INTO push_devices (user_id, session_id, platform, token)
VALUES (?, ?, ?, ?)
ON CONFLICT(token) DO UPDATE SET
    user_id      = excluded.user_id,
    session_id   = excluded.session_id,
    platform     = excluded.platform,
    last_used_at = datetime('now');

-- name: DeletePushDevice :exec
DELETE FROM push_devices WHERE token = ? AND user_id = ?;

-- name: DeletePushToken :exec
-- A token APNs or FCM says is no longer valid.
DELETE FROM push_devices WHERE token = ?;

-- name: DeleteSessionPushDevices :exec
DELETE FROM push_devices WHERE session_id = ?;

-- name: DeleteUserPushDevices :exec
DELETE FROM push_devices WHERE user_id = ?;

-- name: CountSessionPushDevices :one
SELECT COUNT(*) FROM push_devices WHERE session_id = ?;

-- name: ListPushTargets :many
-- A player's phones whose session is still signed in.
SELECT d.platform, d.token FROM push_devices d
JOIN sessions s ON s.id = d.session_id
WHERE d.user_id = ? AND s.expires_at > datetime('now');

-- name: ListUserPushDevices :many
SELECT platform, created_at, last_used_at FROM push_devices WHERE user_id = ? ORDER BY id;

-- name: ListPushPrefs :many
SELECT category, enabled FROM push_prefs WHERE user_id = ?;

-- name: SetPushPref :exec
INSERT INTO push_prefs (user_id, category, enabled, updated_at)
VALUES (?, ?, ?, datetime('now'))
ON CONFLICT(user_id, category) DO UPDATE SET
    enabled    = excluded.enabled,
    updated_at = excluded.updated_at
WHERE push_prefs.enabled != excluded.enabled;

-- name: ListNotificationsToPush :many
-- Notifications after the cursor, from the last half hour, for players with
-- a phone registered.
SELECT n.id, n.user_id, n.game_id, n.type, n.title, n.message
FROM notifications n
WHERE n.id > ? AND n.created_at >= datetime('now', '-30 minutes')
  AND EXISTS (SELECT 1 FROM push_devices d WHERE d.user_id = n.user_id)
ORDER BY n.id
LIMIT 500;

-- name: MaxNotificationID :one
SELECT CAST(COALESCE(MAX(id), 0) AS INTEGER) FROM notifications;

-- name: ListPushUsers :many
-- Everyone with a phone registered, for pushes to all players.
SELECT DISTINCT user_id FROM push_devices;

-- name: AddQuizResponse :exec
-- One finished money quiz (quiz.go). Nothing ties it to a player.
INSERT INTO quiz_responses (version, month, confidence, score, answers, age, state, investing, advice)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: ListQuizResponses :many
SELECT month, confidence, score, answers, age, state, investing, advice
FROM quiz_responses WHERE version = ? ORDER BY id;

-- name: CountOtherQuizResponses :one
-- Rows from earlier versions of the quiz, left out of /admin/quiz.
SELECT COUNT(*) FROM quiz_responses WHERE version <> ?;

-- =============================================================================
-- Risk profile links for Consortium's clients (risk_client.go)
-- =============================================================================

-- name: CreateRiskClient :one
INSERT INTO risk_clients (token, names, created_by, expires_at)
VALUES (?, ?, ?, datetime('now', '+' || CAST(sqlc.arg(days) AS INTEGER) || ' days'))
RETURNING *;

-- name: GetRiskClient :one
SELECT * FROM risk_clients WHERE token = ?;

-- name: ListRiskClients :many
SELECT rc.id, rc.token, rc.names, rc.created_at, rc.expires_at, rc.sends, rc.sent_at,
       COALESCE(u.name, '') AS created_by_name,
       rc.expires_at > datetime('now') AS live
FROM risk_clients rc LEFT JOIN users u ON u.id = rc.created_by
ORDER BY rc.id DESC LIMIT 200;

-- name: RecordRiskClientSend :execrows
-- One more result sent from a link, if it's still live and has sends left.
UPDATE risk_clients SET sends = sends + 1, sent_at = datetime('now')
WHERE id = ? AND sends < sqlc.arg(max_sends) AND expires_at > datetime('now');

-- name: DeleteRiskClient :exec
DELETE FROM risk_clients WHERE id = ?;

-- name: DeleteOldRiskClients :exec
DELETE FROM risk_clients WHERE expires_at < datetime('now', '-30 days');
