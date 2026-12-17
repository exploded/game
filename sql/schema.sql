-- Fantasy Stock Market Game
-- All money values stored as INTEGER cents. Never use floats for money.
-- Exchange rates stored as INTEGER (rate * 1,000,000).
-- Timestamps use TEXT with datetime('now') for SQLite compatibility.

--------------------------------------------------------------------------------
-- Avatars
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS avatars (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    key             TEXT    NOT NULL UNIQUE,
    name            TEXT    NOT NULL,
    image_path      TEXT    NOT NULL,               -- e.g. '/static/avatars/bear.svg'
    category        TEXT    NOT NULL DEFAULT 'free', -- 'free' | 'achievement'
    achievement_key TEXT,                            -- NULL for free, matches achievements.key for locked
    sort_order      INTEGER NOT NULL DEFAULT 0
);

--------------------------------------------------------------------------------
-- Users (email sign-in). rebuildUsersTable in internal/handler/db.go copies
-- this definition for databases created when sign-in used Google.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    email       TEXT    NOT NULL UNIQUE,                    -- lower case
    name        TEXT    NOT NULL,
    is_admin    INTEGER NOT NULL DEFAULT 0,
    avatar_id   INTEGER REFERENCES avatars(id),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    last_login  TEXT    NOT NULL DEFAULT (datetime('now')),
    last_seen   TEXT,                                       -- last signed-in request, updated at most hourly; NULL = none since 30 Oct 2026
    deleted_at  TEXT,                                       -- NULL = active, set = soft-deleted
    last_game_id INTEGER REFERENCES games(id) ON DELETE SET NULL, -- the game the game bar last showed
    email_token TEXT    NOT NULL UNIQUE,                    -- random; identifies the user in unsubscribe links
    blocked_at  TEXT,                                       -- NULL = can sign in; set = an admin blocked them
    age_confirmed_at TEXT,                                  -- when they ticked "I'm 18 or older" on /welcome; NULL = signed up before 1 Nov 2026 or skipped it
    is_adviser  INTEGER NOT NULL DEFAULT 0                  -- 1 = one of Consortium's advisers: can make client risk profile links (risk_client.go), nothing else
);

--------------------------------------------------------------------------------
-- Sign-in requests. Each emailed link and code works once, for 15 minutes.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS login_requests (
    id         TEXT    PRIMARY KEY,                 -- random; the login_req cookie holds it for the code form
    email      TEXT    NOT NULL,
    token_hash TEXT    NOT NULL UNIQUE,             -- SHA-256 of the link token
    code_hash  TEXT    NOT NULL,                    -- SHA-256 of id + ":" + the 6-digit code
    attempts   INTEGER NOT NULL DEFAULT 0,          -- wrong codes entered
    expires_at TEXT    NOT NULL,
    used_at    TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_requests_email ON login_requests(email, created_at);

--------------------------------------------------------------------------------
-- Email. Categories are listed in internal/mail/categories.go; a missing
-- email_prefs row means the category's default. docs/emails.md has the plan.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_prefs (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category   TEXT    NOT NULL,
    enabled    INTEGER NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (datetime('now')), -- when they opted in or out (Spam Act consent record)
    PRIMARY KEY (user_id, category)
);

CREATE TABLE IF NOT EXISTS email_outbox (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    to_email        TEXT    NOT NULL,
    category        TEXT    NOT NULL,
    template        TEXT    NOT NULL,               -- e.g. 'login'
    subject         TEXT    NOT NULL,
    text_body       TEXT    NOT NULL,
    html_body       TEXT    NOT NULL,
    reply_to        TEXT    NOT NULL DEFAULT '',
    unsubscribe_url TEXT    NOT NULL DEFAULT '',
    status          TEXT    NOT NULL DEFAULT 'pending', -- 'pending' | 'sent' | 'failed' | 'cancelled'
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT    NOT NULL DEFAULT '',
    send_after      TEXT    NOT NULL DEFAULT (datetime('now')),
    sent_at         TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_pending ON email_outbox(status, send_after);

-- Newsletters sent from /admin/email.
CREATE TABLE IF NOT EXISTS email_broadcasts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    subject    TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    sent_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    recipients INTEGER NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

--------------------------------------------------------------------------------
-- Sessions
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,                   -- SHA-256 (hex) of the session cookie: auth.SessionKey
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user    ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

--------------------------------------------------------------------------------
-- Games
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS games (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    created_by       INTEGER NOT NULL REFERENCES users(id),
    name             TEXT    NOT NULL,
    description      TEXT    NOT NULL DEFAULT '',
    status           TEXT    NOT NULL DEFAULT 'pending',    -- pending | active | finished | cancelled
    markets          TEXT    NOT NULL DEFAULT 'both',       -- asx | sp500 | both
    starting_balance INTEGER NOT NULL DEFAULT 100000000,    -- $1,000,000.00 in cents
    base_currency    TEXT    NOT NULL DEFAULT 'AUD',        -- AUD | USD
    max_participants INTEGER,                               -- NULL = unlimited
    start_date       TEXT    NOT NULL,                      -- YYYY-MM-DD
    end_date         TEXT    NOT NULL,                      -- YYYY-MM-DD
    allow_short          INTEGER NOT NULL DEFAULT 0,
    trade_fee            INTEGER NOT NULL DEFAULT 0,            -- per-trade fee in cents
    fx_fee               INTEGER NOT NULL DEFAULT 50,            -- basis points of a trade in another currency (50 = 0.5%)
    referral_bonus_pct   INTEGER NOT NULL DEFAULT 1,            -- % of starting_balance as referral reward
    credit_interest_rate INTEGER NOT NULL DEFAULT 525,           -- basis points (525 = 5.25%)
    limit_orders         INTEGER NOT NULL DEFAULT 0,             -- 1 = enabled
    after_hours_trading  INTEGER NOT NULL DEFAULT 1,             -- 1 = market orders fill at the last price while the market is closed
    quarter              TEXT,                                   -- the month's key, '2026-11', for a monthly game; NULL for older games
    created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);
CREATE INDEX IF NOT EXISTS idx_games_created_by ON games(created_by);

--------------------------------------------------------------------------------
-- Game Participants
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS participants (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id         INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cash_balance    INTEGER NOT NULL,
    portfolio_value INTEGER NOT NULL DEFAULT 0,
    joined_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    traded          INTEGER NOT NULL DEFAULT 0, -- 1 after their first trade: on the leaderboard. Set by a trigger (sql/triggers.sql)
    UNIQUE(game_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_participants_game  ON participants(game_id);
CREATE INDEX IF NOT EXISTS idx_participants_user  ON participants(user_id);
CREATE INDEX IF NOT EXISTS idx_participants_value ON participants(game_id, portfolio_value DESC);

--------------------------------------------------------------------------------
-- Stocks
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stocks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    market     TEXT    NOT NULL,                -- 'asx' or 'sp500'
    sector     TEXT    NOT NULL DEFAULT '',
    currency   TEXT    NOT NULL DEFAULT 'AUD',  -- 'AUD' or 'USD'
    is_active  INTEGER NOT NULL DEFAULT 1,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    history_fetched_at TEXT DEFAULT NULL,       -- when the backfill saved its full history
    -- Which list a stock in the sp500 market is on: 'sp500' (in the index),
    -- 'us' (other US companies), 'aus' (Australian companies listed in the
    -- US) or 'intl' (other overseas companies listed in the US). Admins
    -- change it at /admin/stocks.
    listing    TEXT    NOT NULL DEFAULT 'sp500',
    UNIQUE(symbol, market)
);
CREATE INDEX IF NOT EXISTS idx_stocks_market ON stocks(market, is_active);
CREATE INDEX IF NOT EXISTS idx_stocks_symbol ON stocks(symbol);

-- Every NYSE and Nasdaq stock in Twelve Data's /stocks list, so a symbol
-- that wasn't there the day before shows up as a new listing
-- (market.CheckListings). Rows are never deleted, so a symbol that drops out
-- of the list and comes back isn't new again.
CREATE TABLE IF NOT EXISTS us_listings (
    symbol     TEXT    NOT NULL,
    exchange   TEXT    NOT NULL,                -- 'NYSE' or 'NASDAQ'
    name       TEXT    NOT NULL DEFAULT '',
    type       TEXT    NOT NULL DEFAULT '',     -- 'Common Stock', 'American Depositary Receipt', ...
    first_seen TEXT    NOT NULL,                -- New York date it first appeared
    baseline   INTEGER NOT NULL DEFAULT 0,      -- 1 if in the first list loaded, so not new
    market_cap INTEGER NOT NULL DEFAULT 0,      -- whole US dollars from /statistics, 0 until known
    checks     INTEGER NOT NULL DEFAULT 0,      -- /statistics calls made for it
    alerted_at TEXT    DEFAULT NULL,            -- when admins were emailed about it
    dismissed  INTEGER NOT NULL DEFAULT 0,      -- an admin chose not to add it
    PRIMARY KEY (symbol, exchange)
);

--------------------------------------------------------------------------------
-- Daily Stock Prices (cents in native currency)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_prices (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    stock_id   INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    date       TEXT    NOT NULL,                -- YYYY-MM-DD
    open       INTEGER NOT NULL,
    high       INTEGER NOT NULL,
    low        INTEGER NOT NULL,
    close      INTEGER NOT NULL,
    volume     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(stock_id, date)
);
CREATE INDEX IF NOT EXISTS idx_prices_date       ON stock_prices(date);

--------------------------------------------------------------------------------
-- Exchange Rates (AUD/USD)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS exchange_rates (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    date         TEXT    NOT NULL UNIQUE,       -- YYYY-MM-DD
    rate_aud_usd INTEGER NOT NULL,              -- rate * 1,000,000 (e.g. 0.652 = 652000)
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

--------------------------------------------------------------------------------
-- Holdings
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS holdings (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    stock_id       INTEGER NOT NULL REFERENCES stocks(id),
    quantity       INTEGER NOT NULL,
    avg_cost       INTEGER NOT NULL,            -- per-share in stock's native currency cents
    current_value  INTEGER NOT NULL DEFAULT 0,  -- quantity * latest close in native currency cents
    updated_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    cost_basis     INTEGER NOT NULL DEFAULT 0,  -- total paid for the shares held, native cents; negative for a short
    UNIQUE(participant_id, stock_id)
);
CREATE INDEX IF NOT EXISTS idx_holdings_participant ON holdings(participant_id);

--------------------------------------------------------------------------------
-- Transactions
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS transactions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id     INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    stock_id           INTEGER NOT NULL REFERENCES stocks(id),
    type               TEXT    NOT NULL,         -- 'buy' or 'sell'
    quantity           INTEGER NOT NULL,
    price              INTEGER NOT NULL,         -- per-share in native currency cents
    total              INTEGER NOT NULL,         -- quantity * price in native currency cents
    converted_total    INTEGER NOT NULL,         -- total in game's base currency cents
    exchange_rate_used INTEGER NOT NULL DEFAULT 1000000, -- rate * 1,000,000 at time of trade
    fee                INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_transactions_participant ON transactions(participant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_stock       ON transactions(stock_id);
CREATE INDEX IF NOT EXISTS idx_transactions_created     ON transactions(created_at); -- the daily usage counts (internal/stats)

--------------------------------------------------------------------------------
-- Portfolio Snapshots (daily, in game's base currency)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portfolio_snapshots (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date           TEXT    NOT NULL,
    cash_balance   INTEGER NOT NULL,
    holdings_value INTEGER NOT NULL,
    total_value    INTEGER NOT NULL,
    UNIQUE(participant_id, date)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_participant ON portfolio_snapshots(participant_id, date DESC);

--------------------------------------------------------------------------------
-- Interest on cash, paid by the scheduler just after midnight for the day
-- that ended. One row per player per day, so it's never paid twice.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS interest_payments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date           TEXT    NOT NULL,             -- YYYY-MM-DD in TIMEZONE: the day it's for
    balance        INTEGER NOT NULL,             -- cash it was paid on, game currency cents
    rate           INTEGER NOT NULL,             -- basis points a year
    amount         INTEGER NOT NULL,             -- cents credited (can be 0)
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(participant_id, date)
);

--------------------------------------------------------------------------------
-- Price Fetch Log
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS price_fetch_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    market         TEXT    NOT NULL,             -- 'asx', 'sp500', or 'forex'
    status         TEXT    NOT NULL,             -- 'success' | 'partial' | 'error'
    stocks_updated INTEGER NOT NULL DEFAULT 0,   -- price rows saved
    error_msg      TEXT,
    duration_ms    INTEGER,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    mode            TEXT    NOT NULL DEFAULT 'daily', -- 'daily' | 'backfill'; one row per run
    symbols_ok      INTEGER NOT NULL DEFAULT 0,
    symbols_skipped INTEGER NOT NULL DEFAULT 0
);

--------------------------------------------------------------------------------
-- Limit Orders (Feature 1)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS limit_orders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id  INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    stock_id        INTEGER NOT NULL REFERENCES stocks(id),
    type            TEXT    NOT NULL,              -- 'buy' or 'sell'
    quantity        INTEGER NOT NULL,
    limit_price     INTEGER NOT NULL,              -- cents in stock's native currency; 0 for market orders
    status          TEXT    NOT NULL DEFAULT 'open', -- open | filled | cancelled | expired
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at      TEXT,                           -- optional expiry date YYYY-MM-DD
    filled_at       TEXT,
    kind            TEXT    NOT NULL DEFAULT 'limit' -- limit | market (placed while the market was closed; fills at the open)
);
CREATE INDEX IF NOT EXISTS idx_limit_orders_participant ON limit_orders(participant_id, status);
CREATE INDEX IF NOT EXISTS idx_limit_orders_stock ON limit_orders(stock_id, status);
-- participants.traded is kept by a trigger in sql/triggers.sql.

--------------------------------------------------------------------------------
-- Watchlist (Feature 2): one per player, kept from game to game.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS watchlist (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stock_id        INTEGER NOT NULL REFERENCES stocks(id),
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, stock_id)
);

--------------------------------------------------------------------------------
-- Invite Links (Feature 6)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS game_invites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    code       TEXT    NOT NULL UNIQUE,
    created_by INTEGER NOT NULL REFERENCES users(id),
    max_uses   INTEGER,                            -- NULL = unlimited
    use_count  INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    email      TEXT,                               -- the friend it was emailed to; NULL for a plain link
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invites_code ON game_invites(code);

-- Addresses that asked not to be invited again: through the link in an invite
-- email, or added by an admin when someone replied instead. Lower case, as
-- mail.NormalizeAddress leaves them.
CREATE TABLE IF NOT EXISTS invite_optouts (
    email      TEXT PRIMARY KEY,
    source     TEXT NOT NULL DEFAULT 'link',         -- 'link' | 'admin'
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

--------------------------------------------------------------------------------
-- Achievements (Feature 8)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS achievements (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key         TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL,
    icon        TEXT    NOT NULL DEFAULT ''
);

-- Each badge is earned once per player, whichever game it's earned in.
CREATE TABLE IF NOT EXISTS user_achievements (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    achievement_id INTEGER NOT NULL REFERENCES achievements(id),
    earned_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, achievement_id)
);

--------------------------------------------------------------------------------
-- Activity Feed (Feature 10)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_feed (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(id),
    action         TEXT    NOT NULL,                -- 'buy' | 'sell' | 'join' | 'referral'
    detail         TEXT    NOT NULL DEFAULT '',     -- e.g. "bought 100 shares of BHP"
    stock_id       INTEGER DEFAULT NULL REFERENCES stocks(id) ON DELETE SET NULL, -- the stock traded
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_game ON activity_feed(game_id, created_at DESC);

--------------------------------------------------------------------------------
-- Notifications (Feature 19)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id    INTEGER REFERENCES games(id) ON DELETE CASCADE,
    type       TEXT    NOT NULL,                    -- 'rank_change' | 'game_start' | 'game_end' | 'order_filled' | 'achievement'
    title      TEXT    NOT NULL,
    message    TEXT    NOT NULL,
    is_read    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    emailed    INTEGER NOT NULL DEFAULT 0                -- 1 once internal/notify has handled it
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, created_at DESC);
-- idx_notifications_emailed is created in onceMigrations (internal/handler/db.go):
-- an index here can't name a column that addedColumns adds to older databases.

-- Game emails already sent, so each goes once per game.
CREATE TABLE IF NOT EXISTS game_emails (
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    kind    TEXT    NOT NULL,                          -- 'started' | 'ending_3' | 'ending_1' | 'results'
    sent_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (game_id, kind)
);

--------------------------------------------------------------------------------
-- Contact Messages
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contact_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users(id),
    name       TEXT    NOT NULL,
    email      TEXT    NOT NULL,
    message    TEXT    NOT NULL,
    is_read    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_read ON contact_messages(is_read, created_at DESC);

--------------------------------------------------------------------------------
-- Lobby Chat
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lobby_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    message    TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    blocked_reason TEXT NOT NULL DEFAULT '' -- why moderation blocked it; '' is posted. Only admins see blocked ones.
);
CREATE INDEX IF NOT EXISTS idx_lobby_messages_created ON lobby_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lobby_messages_user ON lobby_messages(user_id, created_at);

--------------------------------------------------------------------------------
-- Referral Bonuses
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS referral_bonuses (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_id      INTEGER NOT NULL REFERENCES game_invites(id),
    referrer_id    INTEGER NOT NULL REFERENCES users(id),
    referred_id    INTEGER NOT NULL REFERENCES users(id),
    game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    bonus_amount   INTEGER NOT NULL,                -- cents added to referrer
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(invite_id, referred_id)
);
CREATE INDEX IF NOT EXISTS idx_referral_bonuses_referrer ON referral_bonuses(referrer_id);
CREATE INDEX IF NOT EXISTS idx_referral_bonuses_game ON referral_bonuses(game_id);

--------------------------------------------------------------------------------
-- Stock Profiles (from Twelve Data /profile + /statistics endpoints)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_profiles (
    stock_id              INTEGER PRIMARY KEY REFERENCES stocks(id) ON DELETE CASCADE,
    -- Profile fields
    exchange              TEXT    NOT NULL DEFAULT '',
    industry              TEXT    NOT NULL DEFAULT '',
    description           TEXT    NOT NULL DEFAULT '',
    type                  TEXT    NOT NULL DEFAULT '',  -- e.g. 'Common Stock'
    ceo                   TEXT    NOT NULL DEFAULT '',
    employees             INTEGER NOT NULL DEFAULT 0,
    website               TEXT    NOT NULL DEFAULT '',
    address               TEXT    NOT NULL DEFAULT '',
    city                  TEXT    NOT NULL DEFAULT '',
    state                 TEXT    NOT NULL DEFAULT '',
    country               TEXT    NOT NULL DEFAULT '',
    phone                 TEXT    NOT NULL DEFAULT '',
    -- Valuation metrics (ratios * 100)
    market_cap            INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    enterprise_value      INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    trailing_pe           INTEGER NOT NULL DEFAULT 0,   -- * 100
    forward_pe            INTEGER NOT NULL DEFAULT 0,   -- * 100
    peg_ratio             INTEGER NOT NULL DEFAULT 0,   -- * 100
    price_to_book         INTEGER NOT NULL DEFAULT 0,   -- * 100
    price_to_sales        INTEGER NOT NULL DEFAULT 0,   -- * 100
    ev_to_revenue         INTEGER NOT NULL DEFAULT 0,   -- * 100
    ev_to_ebitda          INTEGER NOT NULL DEFAULT 0,   -- * 100
    -- Income statement
    revenue               INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    revenue_per_share     INTEGER NOT NULL DEFAULT 0,   -- * 100 (cents)
    quarterly_rev_growth  INTEGER NOT NULL DEFAULT 0,   -- * 10000 (bps, e.g. 15.7% = 1570)
    gross_profit          INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    ebitda                INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    net_income            INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    diluted_eps           INTEGER NOT NULL DEFAULT 0,   -- * 100 (cents)
    quarterly_earn_growth INTEGER NOT NULL DEFAULT 0,   -- * 10000 (bps)
    -- Balance sheet
    total_cash            INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    cash_per_share        INTEGER NOT NULL DEFAULT 0,   -- * 100 (cents)
    total_debt            INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    debt_to_equity        INTEGER NOT NULL DEFAULT 0,   -- * 100
    current_ratio         INTEGER NOT NULL DEFAULT 0,   -- * 100
    book_value_per_share  INTEGER NOT NULL DEFAULT 0,   -- * 100 (cents)
    -- Cash flow
    operating_cash_flow   INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    free_cash_flow        INTEGER NOT NULL DEFAULT 0,   -- raw dollars
    -- Margins & returns (* 10000 = bps, e.g. 48.16% = 4816)
    gross_margin          INTEGER NOT NULL DEFAULT 0,
    operating_margin      INTEGER NOT NULL DEFAULT 0,
    profit_margin         INTEGER NOT NULL DEFAULT 0,
    return_on_equity      INTEGER NOT NULL DEFAULT 0,
    return_on_assets      INTEGER NOT NULL DEFAULT 0,
    -- Stock statistics
    shares_outstanding    INTEGER NOT NULL DEFAULT 0,
    float_shares          INTEGER NOT NULL DEFAULT 0,
    avg_10_volume         INTEGER NOT NULL DEFAULT 0,
    avg_90_volume         INTEGER NOT NULL DEFAULT 0,
    shares_short          INTEGER NOT NULL DEFAULT 0,
    short_ratio           INTEGER NOT NULL DEFAULT 0,   -- * 100
    short_pct_outstanding INTEGER NOT NULL DEFAULT 0,   -- * 10000
    pct_held_insiders     INTEGER NOT NULL DEFAULT 0,   -- * 10000
    pct_held_institutions INTEGER NOT NULL DEFAULT 0,   -- * 10000
    -- Price summary
    week_52_high          INTEGER NOT NULL DEFAULT 0,   -- cents
    week_52_low           INTEGER NOT NULL DEFAULT 0,   -- cents
    week_52_change        INTEGER NOT NULL DEFAULT 0,   -- * 10000
    beta                  INTEGER NOT NULL DEFAULT 0,   -- * 100
    day_50_ma             INTEGER NOT NULL DEFAULT 0,   -- cents
    day_200_ma            INTEGER NOT NULL DEFAULT 0,   -- cents
    -- Splits
    last_split_factor     TEXT    NOT NULL DEFAULT '',
    last_split_date       TEXT    NOT NULL DEFAULT '',
    -- Fiscal dates
    fiscal_year_ends      TEXT    NOT NULL DEFAULT '',
    most_recent_quarter   TEXT    NOT NULL DEFAULT '',
    -- Supplementary fields
    logo                  TEXT    NOT NULL DEFAULT '',  -- URL to company logo
    --
    updated_at            TEXT    NOT NULL DEFAULT (datetime('now'))
);

--------------------------------------------------------------------------------
-- Stock splits applied from Twelve Data's splits calendar (market/splits.go)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_splits (
    stock_id    INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    date        TEXT    NOT NULL,                -- YYYY-MM-DD, the first day it trades split
    from_factor REAL    NOT NULL,                -- "10-for-1": from 10, to 1; shares × from / to
    to_factor   REAL    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    applied_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (stock_id, date)
);

--------------------------------------------------------------------------------
-- Dividends paid from Twelve Data's dividends calendar (market/dividends.go)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_dividends (
    stock_id   INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    ex_date    TEXT    NOT NULL,                 -- YYYY-MM-DD, the first day it trades without the dividend
    per_share  INTEGER NOT NULL,                 -- a share's dividend in the stock's currency, × 1,000,000 ($0.176 = 176000)
    applied_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (stock_id, ex_date)
);

CREATE TABLE IF NOT EXISTS dividend_payments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    stock_id       INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    ex_date        TEXT    NOT NULL,
    shares         INTEGER NOT NULL,             -- held at the open on ex_date; negative for a short
    per_share      INTEGER NOT NULL,             -- as in stock_dividends
    amount         INTEGER NOT NULL,             -- cents credited in the game's currency; negative when a short pays it
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(participant_id, stock_id, ex_date)
);

--------------------------------------------------------------------------------
-- Stock News (TickerTick API, filtered; see internal/market/tickertick.go)
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_news (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    stock_id     INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    headline     TEXT    NOT NULL,
    summary      TEXT    NOT NULL DEFAULT '',
    source       TEXT    NOT NULL DEFAULT '',
    url          TEXT    NOT NULL,
    published_at INTEGER NOT NULL,              -- unix timestamp
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    shown        INTEGER NOT NULL DEFAULT 0     -- 1 if the news filter kept it
);
-- UNIQUE(stock_id, url) is idx_stock_news_url, made by a migration in db.go.
CREATE INDEX IF NOT EXISTS idx_stock_news_stock ON stock_news(stock_id, published_at DESC);

-- A shown story's picture, copied from the article's og:image and scaled
-- down (internal/market/newsthumb.go). Only the stories the stock page shows
-- have one. An empty data means the picture was tried and couldn't be had,
-- so it isn't tried again.
CREATE TABLE IF NOT EXISTS news_thumbs (
    news_id      INTEGER PRIMARY KEY REFERENCES stock_news(id) ON DELETE CASCADE,
    content_type TEXT    NOT NULL DEFAULT '',
    data         BLOB    NOT NULL
);

--------------------------------------------------------------------------------
-- Ask a Question: members ask, vote, and Rob (an admin) answers.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS questions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT    NOT NULL,
    body        TEXT    NOT NULL DEFAULT '',
    answer      TEXT    NOT NULL DEFAULT '',            -- '' until answered
    answered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    answered_at TEXT,
    hidden      INTEGER NOT NULL DEFAULT 0,             -- 1 = removed by an admin
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    topic_id        INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    answer_video_id INTEGER REFERENCES videos(id) ON DELETE SET NULL, -- answered in this video
    answer_seconds  INTEGER NOT NULL DEFAULT 0,         -- from this point in it
    live_event_id   INTEGER REFERENCES live_events(id) ON DELETE SET NULL, -- answered on air
    answer_mailed   INTEGER NOT NULL DEFAULT 1          -- 0 = answered on air, followers not emailed yet
);
CREATE INDEX IF NOT EXISTS idx_questions_created ON questions(hidden, created_at DESC);

CREATE TABLE IF NOT EXISTS question_votes (
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (question_id, user_id)
);

--------------------------------------------------------------------------------
-- Courses: pre-recorded video lessons. Videos are hosted on YouTube, Vimeo or
-- Bunny Stream and embedded; the server never serves video. Courses are
-- public at /learn/courses; playing a lesson needs an account.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS courses (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    slug         TEXT    NOT NULL UNIQUE,               -- the URL: /learn/courses/{slug}
    title        TEXT    NOT NULL,
    summary      TEXT    NOT NULL DEFAULT '',
    art          TEXT    NOT NULL DEFAULT '',           -- cover illustration key (_learnart.html); '' = the generic one
    vimeo_folder TEXT    NOT NULL DEFAULT '',           -- the Vimeo folder link last filled from; pre-fills Fill from Vimeo
    vimeo_thumbs INTEGER NOT NULL DEFAULT 0,            -- 1 = lessons show their Vimeo thumbnails; 0 = the course's picture
    cover_version INTEGER NOT NULL DEFAULT 0,           -- 0 = no uploaded cover (art is drawn); else when course_covers last changed, in the cover's URL
    published    INTEGER NOT NULL DEFAULT 0,            -- 0 = draft, only admins see it
    published_at TEXT,                                  -- first publish; set once
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lessons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id   INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    title       TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    video_url   TEXT    NOT NULL,                       -- as pasted by the admin
    embed_url   TEXT    NOT NULL,                       -- the player URL built from it (handler/video.go)
    minutes     INTEGER NOT NULL DEFAULT 0,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lessons_course ON lessons(course_id, sort_order);

-- Lesson thumbnails, copied in when a course is filled from Vimeo and
-- served from /learn/lesson-thumb/{id}, so img-src needs no video host.
CREATE TABLE IF NOT EXISTS lesson_thumbs (
    lesson_id    INTEGER PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
    content_type TEXT    NOT NULL,
    data         BLOB    NOT NULL
);

-- A cover picture an admin uploaded for a course, resized (courseCoverImage).
-- It replaces the drawn art everywhere the course's picture shows.
CREATE TABLE IF NOT EXISTS course_covers (
    course_id    INTEGER PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
    content_type TEXT    NOT NULL,
    data         BLOB    NOT NULL
);

CREATE TABLE IF NOT EXISTS lesson_progress (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id    INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
    completed_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, lesson_id)
);

--------------------------------------------------------------------------------
-- Learn: Consortium's YouTube videos and Rob's live streams (YouTube and
-- TikTok), sorted into topics. internal/media syncs the YouTube channel and
-- asks Claude which topics each video belongs to. Videos are embedded, never
-- served.
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS topics (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT    NOT NULL UNIQUE,               -- the URL: /learn/topics/{slug}
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',           -- what belongs here; Claude reads it
    sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS videos (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    platform         TEXT    NOT NULL,                 -- 'youtube' (TikTok's were dropped 18 November 2026)
    external_id      TEXT    NOT NULL,                 -- the platform's id for the video
    url              TEXT    NOT NULL,                 -- the video on the platform
    embed_url        TEXT    NOT NULL,                 -- the player (handler/video.go)
    title            TEXT    NOT NULL,
    description      TEXT    NOT NULL DEFAULT '',
    thumb_url        TEXT    NOT NULL DEFAULT '',      -- the cover on YouTube's servers
    published_at     TEXT    NOT NULL,                 -- UTC, 'YYYY-MM-DD HH:MM:SS'
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    vertical         INTEGER NOT NULL DEFAULT 0,       -- 1 = a short (9:16)
    live_status      TEXT    NOT NULL DEFAULT '',      -- 'upcoming' | 'live' while a stream; then ''
    was_live         INTEGER NOT NULL DEFAULT 0,       -- 1 = a recorded live stream
    view_count       INTEGER NOT NULL DEFAULT 0,
    hidden           INTEGER NOT NULL DEFAULT 0,       -- 1 = removed by an admin
    featured         INTEGER NOT NULL DEFAULT 0,       -- 1 = pinned to the top of /learn
    hide_stocks      INTEGER NOT NULL DEFAULT 0,       -- 1 = an admin turned off its stock links
    classified_at    TEXT,                             -- NULL until Claude has picked its topics
    created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    classify_attempts INTEGER NOT NULL DEFAULT 0,      -- failed tries at picking its topics; given up after 3
    UNIQUE(platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_videos_published ON videos(hidden, published_at DESC);

CREATE TABLE IF NOT EXISTS video_topics (
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    source   TEXT    NOT NULL DEFAULT 'claude',        -- 'claude' | 'admin'; reclassifying keeps admin rows
    PRIMARY KEY (video_id, topic_id)
);
CREATE INDEX IF NOT EXISTS idx_video_topics_topic ON video_topics(topic_id);

-- Stocks a video talks about, from the classifier or an admin. Not shown
-- while the video's hide_stocks is set.
CREATE TABLE IF NOT EXISTS video_stocks (
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    stock_id INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    source   TEXT    NOT NULL DEFAULT 'claude',        -- 'claude' | 'admin'; reclassifying keeps admin rows
    PRIMARY KEY (video_id, stock_id)
);
CREATE INDEX IF NOT EXISTS idx_video_stocks_stock ON video_stocks(stock_id);

-- Live streams. YouTube ones come from the sync (video_id set); TikTok has
-- no schedule API, so an admin adds those or the TikTok live check does.
CREATE TABLE IF NOT EXISTS live_events (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    platform       TEXT    NOT NULL,
    url            TEXT    NOT NULL,                   -- where to watch
    embed_url      TEXT    NOT NULL DEFAULT '',        -- '' when it can't be embedded
    video_id       INTEGER UNIQUE REFERENCES videos(id) ON DELETE SET NULL,
    title          TEXT    NOT NULL,
    description    TEXT    NOT NULL DEFAULT '',
    scheduled_at   TEXT,                               -- UTC
    started_at     TEXT,
    ended_at       TEXT,
    status         TEXT    NOT NULL DEFAULT 'upcoming', -- 'upcoming' | 'live' | 'ended' | 'cancelled'
    source         TEXT    NOT NULL DEFAULT 'admin',    -- 'youtube' | 'admin'
    announced      INTEGER NOT NULL DEFAULT 0,          -- 1 once the "coming up" email is queued
    start_notified INTEGER NOT NULL DEFAULT 0,          -- 1 once the "live now" email is queued
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_live_events_status ON live_events(status, scheduled_at);

CREATE TABLE IF NOT EXISTS live_reminders (
    event_id   INTEGER NOT NULL REFERENCES live_events(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (event_id, user_id)
);

-- One row per TikTok live check (internal/media/tiktok_live.go), kept 30
-- days and shown on /admin/learn/live.
CREATE TABLE IF NOT EXISTS tiktok_live_checks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    checked_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    account     TEXT    NOT NULL,                -- 'rob_goudie'
    booked      INTEGER NOT NULL DEFAULT 0,      -- 1 when checked for a booked or live stream, 0 for the all-day check
    result      TEXT    NOT NULL,                -- 'live' | 'offline' | 'error'
    http_status INTEGER NOT NULL DEFAULT 0,
    detail      TEXT    NOT NULL DEFAULT '',     -- the error, or what the check did
    event_id    INTEGER                          -- the stream it found on air, or started or ended
);
CREATE INDEX IF NOT EXISTS idx_tiktok_live_checks_account ON tiktok_live_checks(account, id);

-- Small values background jobs keep between runs (the YouTube uploads
-- playlist, whether the backfill finished, the last database backup's date).
CREATE TABLE IF NOT EXISTS media_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Usage counts by day and month (internal/stats, /admin/stats). Counts only:
-- nothing here, or anywhere the counts come from, says who did what. period
-- is a day ('2026-11-20') or a month ('2026-11') in TIMEZONE; item is the
-- video, lesson, course or calculator counted, or '' for a site-wide count.
CREATE TABLE IF NOT EXISTS stat_counts (
    period TEXT    NOT NULL,
    metric TEXT    NOT NULL,
    item   TEXT    NOT NULL DEFAULT '',
    n      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (period, metric, item)
) WITHOUT ROWID;

-- Finished money quizzes (/quiz, quiz.go), for Rob's research. Anonymous on
-- purpose: no user, no IP and no time finer than the month, and the POST that
-- adds a row sends no cookie and isn't logged. version is quizVersion, so
-- answers to an older set of questions are never mixed with the new.
-- answers holds each question's chosen option, in the bank's order, as
-- comma-separated indexes into its options as written (-1 = "not sure").
-- The four research answers are '' when skipped.
CREATE TABLE IF NOT EXISTS quiz_responses (
    id         INTEGER PRIMARY KEY,
    version    TEXT    NOT NULL,
    month      TEXT    NOT NULL,
    confidence INTEGER NOT NULL,
    score      INTEGER NOT NULL,
    answers    TEXT    NOT NULL,
    age        TEXT    NOT NULL DEFAULT '',
    state      TEXT    NOT NULL DEFAULT '',
    investing  TEXT    NOT NULL DEFAULT '',
    advice     TEXT    NOT NULL DEFAULT ''
);

-- Push notifications to the phone apps (internal/push). One row per phone,
-- tied to the session that registered it: a device whose session has ended
-- (signed out, expired) gets nothing. token is the APNs device token on iOS
-- and the FCM registration token on Android.
CREATE TABLE IF NOT EXISTS push_devices (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id   TEXT    NOT NULL,                   -- sessions.id when it registered
    platform     TEXT    NOT NULL CHECK (platform IN ('ios', 'android')),
    token        TEXT    NOT NULL UNIQUE,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id);

-- Which notifications a player wants pushed, by mail.Category; a missing row
-- means on. News is never pushed.
CREATE TABLE IF NOT EXISTS push_prefs (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category   TEXT    NOT NULL,
    enabled    INTEGER NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, category)
);

-- Private links to the Investment Risk Profile for Consortium Private Wealth's
-- clients (risk_client.go). An adviser (users.is_adviser) or admin makes one
-- per client at /adviser/clients; the client's result is emailed to Consortium's shared
-- address, never stored here. A row is deleted 30 days after it expires.
CREATE TABLE IF NOT EXISTS risk_clients (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token      TEXT    NOT NULL UNIQUE,              -- the link's /risk-profile/client/{token}
    names      TEXT    NOT NULL,                     -- the client's names, as the adviser typed them
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT    NOT NULL,
    sends      INTEGER NOT NULL DEFAULT 0,           -- results sent from it
    sent_at    TEXT                                  -- the last one
);

-- Server secrets that must survive a restart (the CSRF token key).
CREATE TABLE IF NOT EXISTS app_secrets (
    name  TEXT PRIMARY KEY,
    value BLOB NOT NULL
);
