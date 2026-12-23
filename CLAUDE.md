## Project: game

**The Investor Project** (`https://investorproject.au`): Rob Goudie's investing community for Consortium Private Wealth, which runs it and is a **licensed financial adviser**. A monthly share game (players get $1M of play money for S&P 500 stocks and Australian and overseas companies listed in the US; no ASX until its licence is sorted) plus Learn (videos, live streams, Ask Rob, courses, calculators, quizzes). Most players are on phones.

In player-facing text the site is "The Investor Project" ("an Investor Project account", never "a"), and the game is "the share game". The repo, systemd service and app directory are still `game`.

**`docs/project-notes.md` holds the detail and history for every area below**: what was decided, by whom and why, what was tried and removed. Before changing an area, read its bullet there (they're bold-labelled, under "Key conventions"). Record new decisions and history there, not here: this file is sent with every request, so it keeps only rules and pointers. Other docs: `docs/site-summary.md`, `docs/emails.md` (every email), `docs/capacity.md`, `docs/apps.md`, `docs/budget-testers.md`, `docs/brand/`.

### Working rules
- **Never touch James's server**: port 8888 (`PORT` in `.env`), started and stopped by James with `build.bat`. Don't run `build.bat` or `run.bat`, and don't kill or restart anything on 8888.
- **Your own test server**: build a scratch binary into the session's scratchpad and run it from a scratch folder, so it makes its own `game.db` (it opens `game.db` and `.env` in its working directory). Use another port (`PORT=8999`). **Remove every API key from its environment** (`env -u TWELVEDATA_API_KEY -u ...`): the shell inherits them, and with `TWELVEDATA_API_KEY` set a fresh database starts a 540-stock backfill on James's Twelve Data credits. Seed a test user and session with Python's `sqlite3` (the session id stored is the SHA-256 hex of the cookie value). Afterwards, stop the process, close the browser and check the port is free. Never leave a process holding a port.
- **Browser checks**: use the browser MCP tools (Chrome DevTools). If they aren't available, ask James to set them up rather than building a workaround. To save context, prefer reading the page's text or accessibility snapshot. When a picture is needed, screenshot the viewport, not the full page, and crop before reading. Check phone (390px) and desktop widths, and the console for CSP errors.
- **Shipping**: work on a branch if you like. When James says **"ship"**: run `gofmt -l`, `go vet`, `go test ./...` and `node --test "testdata/calculators/*.test.mjs"`; merge the branch into master (fast-forward when possible); push master to origin (CI tests and deploys); delete the merged branch. **No pull requests**: James finds they add no value. Only commit or push when he asks; "ship" is that ask.
- Commit messages: a plain summary line, then what changed and why, ending with the attribution line the harness gives.

### Stack, build, tests
- Go (`go.mod`: language 1.26, toolchain 1.27.5), Chi, htmx 4, SQLite (modernc.org/sqlite), sqlc, Go html/template.
- Build for Linux: `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o game ./cmd/server/`
- `assets.go` embeds `templates/`, `static/`, `sql/schema.sql` and `sql/triggers.sql`, so template, CSS, JS, schema and trigger changes need a rebuild.
- CI (`.github/workflows/deploy.yml`) runs gofmt, `go vet`, `sqlc diff`, staticcheck v0.8.2 (`staticcheck.conf` turns off ST1005), `go test -race ./...`, govulncheck and `node --test "testdata/calculators/*.test.mjs"`; deploy waits for all of it. Router tests build the real router (`Handler.Routes`, `siteServer` in `routes_test.go`).
- sqlc: `sqlc.yaml`, schema `sql/schema.sql`, queries `sql/queries.sql`, generated code in `internal/db/` (never edit it). **No non-ASCII characters (such as ×) in `sql/queries.sql`**: sqlc v1.31 then slices the file wrongly.

### Rules that must not break
- **Money** is INTEGER cents, never floats. Exchange rates are INTEGER rate × 1,000,000; dividends per share × 1,000,000.
- **Holdings**: `holdings.cost_basis` is the exact total paid (native cents, negative for a short) and returns use it, not the rounded `avg_cost`. Update both through `market.Fill` / `market.AvgCost` in every fill path.
- **Orders**: every order and fill path checks `market.TradeValue` before converting currency (the cap stops int64 wrapping). A fill and its cash are read and written in one transaction. Retired stocks (`is_active = 0`) can't be traded. Shorts are capped by `market.ShortAllowed`. Fills at a close older than an ex-date use `market.ExDividendClose`. With no exchange rate stored, foreign trades are refused, never converted 1:1. Fees come from `market.TradeFees` (and `ticket.js` repeats the sum). Every order goes through `PlaceOrder` / `CancelOrder` (`orders_core.go`).
- **No way for software to trade.** AI trading, the API, MCP and API keys were removed on 17 November 2026; Terms forbid bots.
- **SQLite**: WAL, foreign_keys, busy_timeout=5000, one connection. The DSN uses modernc's `_pragma=name(value)` form (`TestOpenDBAppliesPragmas`). Migrations (`internal/handler/db.go`): new columns in `addedColumns` and `schema.sql`, removed ones in `droppedColumns`, one-off data changes in `onceMigrations`.
- **Templates**: `layouts/base.html` cloned per page, partials prefixed `_`, htmx fragments via `isHTMX(r)`. Link static files with `{{asset "css/app.css"}}`. Fonts are self-hosted (Inter); no Google Fonts.
- **htmx 4** spellings (`hx-disable`, `:inherited`, `htmx:after:request`). The CSRF header is on `<body hx-headers:inherited=...>`. Error responses don't swap; `app.js` shows a toast. Where the `go-htmx` skill differs from this file, follow this file.
- **Content Security Policy** (`internal/handler/security.go`; `TestTemplatesAreCSPSafe`), where a mistake silently breaks pages in production:
  - inline `<script>` needs `nonce="{{.Nonce}}"`;
  - no inline event handlers; use a `data-` attribute handled in `static/js/app.js`;
  - scripts are self-hosted under `static/js/`, never from a CDN;
  - external images must be in `img-src`;
  - embedded players only through `videoFrameSrc` and `embedURL` in `video.go`, changed together.
- **Confirm prompts** use `data-confirm` / `hx-confirm` (the site's own dialog), never `confirm()`.
- **API keys go in headers, never URLs** (errors quote URLs and get logged).
- **Background work**: `jobs.Go`, never a bare `go`. Scheduler steps run through `jobs.Run`. Jobs for a time of day use `jobs.Slot`, never `Minute() == 0`. Bulk email from a request goes through `afterRequest`.
- **Email**: `mailer.ToUser(ctx, userID, category, template, data)`, templates in `internal/mail/templates/`. Add every new email to `docs/emails.md`.
- **Usage stats are counts only, never who** (James's rule): nothing may link a count to a player. New counters go through `stats.Add` with a row in `statMonthRows`.
- **Licensed-adviser wording**: Learn content is "general in nature only and does not constitute personal financial advice" (`learnDisclaimer`), never "nothing here is financial advice". Stocks and lists are "not recommendations". Labels name the test ("P/E under 15"), never a judgement ("Bargains"). Nothing may read as a stock tip.
- **Privacy policy** (`templates/pages/legal/privacy.html`): update it when adding an outside service, an embed, an `img-src` host, anything shown to other players, any stored answers, or a new kind of count.
- **Phones first**: list tables use `class="rtable"` (rows become cards); other wide tables scroll inside themselves or stack on phones. Inputs are 16px on phones. **Never put an overlay in a table row** (Safari; it once made every iPad tap open the same stock).
- **Top bar**: nothing in it may load late or change width; the unread count is rendered, not fetched.
- **Capacity**: the limit is the single SQLite connection. Never load a whole leaderboard; places come from counts (`standingIn`). Re-measure (`cmd/loadtest`, `docs/capacity.md`) after changing the leaderboard, revaluation or anything on every page. Keep `/live/banner` polling as it is: no faster, not per-user.
- **Outside fetches of other people's URLs** (news thumbnails) go through `newsThumbClient`'s `publicAddr` check. Don't offer AVIF in its `Accept`.
- **Don't bring back**:
  - TikTok videos (players failed, and they duplicate YouTube Shorts);
  - Facebook or Instagram videos;
  - crypto stocks or a Crypto chip;
  - Rob's Picks;
  - a public contact form (it drew only spam);
  - Google Fonts;
  - any way for software to trade.

  The reasons are in the notes.

### Areas (detail in docs/project-notes.md)
- **Brand**: logo and icons in `docs/brand/` (off-centre tree rings; centred rings look like Target's logo). `node docs/brand/logo.mjs`, then `pwsh docs/brand/render-icons.ps1` / `render-og.ps1` (headless Chrome; on James's PC it's the per-user install, `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`, while the scripts still name `C:\Program Files\...`). Keep `og.jpg` under 300 KB.
- **Domains and mail**: `investorproject.au`. `thewealthlab.au` and `www.` redirect (Caddy, `scripts/server-setup.sh`), so keep thewealthlab.au registered. Mail from `hello@investorproject.au` via SES. The load test refuses both domains.
- **Monthly games** (`market.EnsureMonthlyGames`): one game per calendar month in `TIMEZONE`, key in `games.quarter`. Players are joined automatically (`currentGame`, `joinGame`). Only players with a trade are ranked (`participants.traded`, trigger in `sql/triggers.sql`; a test that applies `schema.sql` itself must run `game.Triggers` too).
- **Navigation** (`partials/_nav.html`, `siteNav`): Home · Stocks · Ranks · Learn · Chat. Top bar on wide screens, `dock` under 768px. No hamburger.
- **Home page** (`/dashboard`, `dashboard/index.html`, `partials/_home.html`): laid out and worded from Rob's mockup; keep his wording. The intro video is self-hosted H.264 (`static/video/`); see "Intro video" in `docs/site-summary.md`.
- **Game pages**: every `/games/{id}/...` route sits in one `r.Route` with `GameContext`. The ticket posts through htmx (`orderPlaced`, `tradeError`). The share text never includes holdings.
- **Stocks page** (`screener.go`): one chip at a time, chips are data, cached rows per market. `stock_profiles` stores a missing figure as 0, so every financial test needs a real value. Lists live in `stocks.listing` and are edited at `/admin/stocks`.
- **Stock page and chart** (`stocks/detail.html`, `stockchart.js`): a line under 768px, Lightweight Charts candles above it. Keep the company figures folded.
- **Splits, dividends, rates** (`market/splits.go`, `dividends.go`, `forex.go`): Twelve Data's calendar `end_date` is exclusive, so ask up to tomorrow (`calendarEnd`).
- **Orders after hours** (`queuesMarketOrder`, `ProcessLimitOrders`), **market timetable** (`market.NextSession`, wording only), **interest** (`market.CreditInterest`).
- **Stock news** (`market/tickertick.go`, `moderate/news.go`, `newsthumb.go`): `newsSites` allowlist; Claude Haiku drops anything that reads as a view on the shares.
- **Invites** (`invite.go`): a member can't be found out through the form, opt-outs are honoured, and the subject never carries the sender's display name.
- **Auth** (`login.go`, `internal/auth`): email link plus 6-digit code, no passwords, sessions stored hashed, attempt caps. Account deletion is `deleteAccount` (one transaction).
- **Learn** (`learn.go`, `questions.go`, `admin_learn.go`, `internal/media`): signed in only (Rob's call); the only public pages are those in `sitemapPages`, which include `/quiz`, `/risk-profile` and `/scams`, plus a client's private link (`/risk-profile/client/{token}`), which stays out of the sitemap. YouTube only for videos; TikTok only for spotting Rob's live streams (`tiktok_live.go`; keep polling light).
- **Lobby moderation** (`internal/moderate`): change the prompt's rules and the chat rule in `terms.html` together.
- **Courses** (`courses.go`, `courses_vimeo.go`): lessons from Vimeo folders.
- **Calculators** (`/tools/...`, `tools.go`, `calculators` list; signed in only, `noindex`): **no customer data saved**: maths in the browser, inputs without `name`, nothing sent or stored. The Budget Planner's on-device save is the one exception. Each meets ASIC's calculator relief: no product promotion, purpose, assumptions and limitations shown, the `calc-important` statement word for word, editable defaults, today's dollars for estimates 2+ years away (2.5% inflation by default, 3.7% wage growth for super), printable. Each has tests in `testdata/calculators/`. **Each 1 July** update `LAW` and the year wording in fhss, contrib (co-contribution, spouse), income-tax and age-pension; age-pension's rates also change each 20 March and 20 September. Check rent-vs-buy's two tax defaults then too. A new calculator needs its `calculators` entry, a `tool-art` icon and a `.tool-tile-{slug}` colour.
- **Budget Planner** (`budget.go`, `budget*.js`): saves to localStorage under `bp-budget:{user id}`. `EVERYDAY_IN_BILLS` is still to confirm with Rob.
- **Money quiz and Health Check-up** (`quiz.go`): quiz rows are anonymous (never read a session or store a user, IP or time finer than the month). Change `quizVersion` when a question changes.
- **Investment Risk Profile** (`/risk-profile`, public; `risk.go`, `risk_history.go`, `risk_data.go`, `risk.js`): answers never leave the browser except in a member's emailed summary. Timeframe and affordability are caps, and knowledge never scores. Change `riskVersion` when a question, option or level changes, then rerun `TestRiskBankFile` with `RISK_BANK_UPDATE=1`. Add each July's returns to `risk_data.go`. Don't use Delta's (ex-Farrelly) figures. `riskProfiles` is provisional until Rob confirms the profile set; compliance check pending. Client links (`risk_client.go`, `/adviser/clients`, for admins and users with `is_adviser`) send a client's result to `RISK_CLIENT_EMAIL`; nothing of it is kept once sent.
- **Scam Awareness Centre** (`/scams`, `/scams/check`, `/scams/training`, public; `scam.go`, `scamcheck.js`, `scamtrain.js`): answers never leave the browser, and the pages have no form or input. A green result must never read as "safe". Counts are starts and finishes only. After changing `scam.go`, rerun `TestScamBankFile` with `SCAM_BANK_UPDATE=1`. Wording and rules are waiting on Rob's review and the compliance check.
- **Achievements** (`achievements.go`, `market.GrantAchievement`): badges belong to the player, not a game.
- **Admin pages**: add a new section to `partials/_adminnav.html`. Every `?page=` is clamped to `maxPage`.
- **Backups and deploys** (`internal/backup`, `scripts/deploy-game`): daily S3 backup via `VACUUM INTO` on a second connection. Each deploy copies `game.db` first and restores only the binary if `/health` fails, which is safe only while migrations are additive. Restore steps are in README.md.
- **Phone apps** (`app/`, `docs/apps.md`, `native.js`, `internal/push`): a Capacitor shell over the live site. `PageData.App` only changes looks, never permissions.
- **Price API**: Twelve Data; ASX symbols use the `:ASX` suffix. Logos only from `api.twelvedata.com` and `logo.twelvedata.com`.
