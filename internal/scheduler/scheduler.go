package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"os"
	"sync/atomic"
	"time"

	"github.com/exploded/game/internal/backup"
	"github.com/exploded/game/internal/db"
	"github.com/exploded/game/internal/jobs"
	"github.com/exploded/game/internal/mail"
	"github.com/exploded/game/internal/market"
	"github.com/exploded/game/internal/media"
	"github.com/exploded/game/internal/notify"
	"github.com/exploded/game/internal/push"
	"github.com/exploded/game/internal/stats"
)

var pricesChanged atomic.Bool
var quotesRunning atomic.Bool
var profilesRunning atomic.Bool
var ratesRunning atomic.Bool
var newsRunning atomic.Bool
var splitsRunning atomic.Bool
var backupRunning atomic.Bool

// splitsCheckedFor is the New York date whose last splits and dividends
// check (the one before the open) went through, splitsEarlyFor the date
// whose early check did, and splitsTriedAt when the last one started (Unix
// seconds).
var splitsCheckedFor atomic.Value
var splitsEarlyFor atomic.Value
var splitsTriedAt atomic.Int64

// backupTriedAt is when the last database backup started (Unix seconds).
var backupTriedAt atomic.Int64

// quoteEveryMinutes is how often intraday quotes run during the US session.
// Each run costs 1 credit per S&P 500 stock (about 520), close to the
// Venture plan's 610 a minute, so every 2 minutes leaves room for other jobs.
const quoteEveryMinutes = 2

// SignalPricesChanged marks that new prices are available, triggering
// limit-order processing and portfolio revaluation on the next tick.
func SignalPricesChanged() { pricesChanged.Store(true) }

// loadTestRevalue makes every quote interval revalue, as in the US session.
var loadTestRevalue atomic.Bool

// EnableLoadTestRevalue makes the scheduler process orders and revalue
// portfolios every quoteEveryMinutes, as it does in the US session, without
// fetching quotes. It's for load tests (cmd/loadtest, docs/capacity.md) on
// an offline copy, which never fetches quotes and so would never revalue.
// It changes no prices. It refuses in production and reports whether it's on.
func EnableLoadTestRevalue(production bool) bool {
	if production {
		return false
	}
	loadTestRevalue.Store(true)
	return true
}

// Start launches the background scheduler that runs every minute.
// loc is the timezone used for game date comparisons (start/end dates).
// ps pushes to the phone apps; nil sends no pushes.
// med runs the Learn jobs (video sync, topics, live stream emails).
// bk uploads the daily database backup; nil means backups are off.
// news picks the stock news worth showing; nil shows every story from the
// allowed sites.
func Start(ctx context.Context, q *db.Queries, rawDB *sql.DB, loc *time.Location, m *mail.Mailer, ps *push.Service, med *media.Service, bk *backup.Uploader, news market.NewsFilter) {
	// Kick off historical backfill in the background if no prices exist yet.
	// Runs once at startup, independent of the hour gate used for daily updates.
	jobs.Go("startup backfill", func() { startupBackfill(ctx, q, rawDB) })
	jobs.Go("startup splits check", func() { startupSplitsCheck(ctx, q, rawDB, time.Now()) })

	ticker := time.NewTicker(1 * time.Minute)
	defer ticker.Stop()

	slog.Info("scheduler started", "timezone", loc)
	if only := os.Getenv("TWELVEDATA_SYMBOLS"); only != "" {
		slog.Info("Twelve Data jobs limited by TWELVEDATA_SYMBOLS", "symbols", only)
	}
	beat(time.Now())
	var up uploader // stays nil, not a nil *backup.Uploader, when backups are off
	if bk != nil {
		up = bk
	}

	for {
		select {
		case <-ctx.Done():
			slog.Info("scheduler stopped")
			return
		case <-ticker.C:
			now := time.Now()
			beat(now)
			// Each part recovers its own panic, so one bad run can't stop
			// the loop or the parts after it.
			run(ctx, q, rawDB, loc, m, ps, news, now)
			jobs.Run("learn jobs", func() { med.Run(ctx, time.Now()) })
			jobs.Run("database backup", func() { maybeBackup(ctx, q, up, time.Now().In(loc)) })
		}
	}
}

// heartbeat is when the scheduler's loop last ticked (Unix seconds), for
// /health: a loop that has stopped or hung reads as down.
var heartbeat atomic.Int64

func beat(now time.Time) { heartbeat.Store(now.Unix()) }

// Heartbeat is when the scheduler last ticked, zero before it starts.
func Heartbeat() time.Time {
	n := heartbeat.Load()
	if n == 0 {
		return time.Time{}
	}
	return time.Unix(n, 0)
}

// Slots for the jobs that run once in a window rather than every minute.
// A tick can be late (time.Ticker drops ticks while the loop is busy), so
// each runs on the first tick in its window, not only on its exact minute.
var (
	newsSlot     jobs.Slot // every 4 hours from 00:00 UTC
	profilesSlot jobs.Slot // 23:00 UTC on weekdays
	statsSlot    jobs.Slot // each day in TIMEZONE, from the first tick
)

// newsSlotAt names the news window now (UTC) falls in, or "" outside one:
// the first half hour of every fourth hour.
func newsSlotAt(utc time.Time) string {
	if utc.Hour()%4 != 0 || utc.Minute() >= 30 {
		return ""
	}
	return utc.Format("2006-01-02 15")
}

// run does one minute's work. now is the tick's time.
func run(ctx context.Context, q *db.Queries, rawDB *sql.DB, loc *time.Location, m *mail.Mailer, ps *push.Service, news market.NewsFilter, now time.Time) {
	today := now.In(loc).Format("2006-01-02")

	// 1. Make sure this month's game and the next exist, pay yesterday's
	// interest on cash, then advance game statuses. Interest comes first so a
	// game's last day is paid before the game finishes. A game that finishes
	// gives Champion and Podium Finish to its top players.
	jobs.Run("games", func() {
		market.EnsureMonthlyGames(ctx, q, now.In(loc))
		if err := market.CreditInterest(ctx, q, rawDB, now.In(loc)); err != nil {
			slog.Error("credit interest", "error", err)
		}
		q.AdvancePendingGames(ctx, today)
		if err := q.CancelOrdersInExpiredGames(ctx, today); err != nil {
			slog.Error("cancel orders in ended games", "error", err)
		}
		finished, err := q.FinishExpiredGames(ctx, today)
		if err != nil {
			slog.Error("finish expired games", "error", err)
		}
		for _, g := range finished {
			market.AwardPlaces(ctx, q, g)
		}
	})

	// 2. Fetch prices (skip weekends; use UTC for market hours).
	utcNow := now.UTC()
	jobs.Run("prices", func() {
		weekday := utcNow.Weekday()
		if weekday != time.Saturday && weekday != time.Sunday {
			maybeFetchPrices(ctx, q, rawDB, utcNow)

			// Refresh week-old company profiles after the daily prices, well
			// clear of the US session so it doesn't hold up intraday quotes.
			if slot := hourSlot(utcNow, 23); profilesSlot.Due(slot) {
				profilesSlot.Done(slot)
				jobs.Go("profile refresh", func() { refreshProfiles(ctx, q, rawDB) })
			}
		}
		maybeFetchQuotes(ctx, q, rawDB, now)
		maybeCheckSplits(ctx, q, rawDB, now) // and dividends
		maybeCheckListings(ctx, q, rawDB, m, now)
		if utcNow.Minute()%15 == 0 {
			jobs.Go("exchange rate", func() { fetchRates(ctx, q, rawDB) })
		}
	})

	// 3-4. Process limit orders and revalue portfolios only when prices changed.
	jobs.Run("orders and revaluation", func() {
		if loadTestRevalue.Load() && now.Minute()%quoteEveryMinutes == 0 {
			SignalPricesChanged()
		}
		if pricesChanged.Swap(false) {
			slog.Info("prices changed, processing orders and revaluing portfolios")
			market.ProcessLimitOrders(ctx, q, rawDB)
			if err := market.RevaluePortfolios(ctx, q, rawDB); err != nil {
				slog.Error("revalue portfolios", "error", err)
			}
		}
	})

	// 5. Refresh news from TickerTick (every 4 hours, from the hour).
	if slot := newsSlotAt(utcNow); newsSlot.Due(slot) {
		newsSlot.Done(slot)
		jobs.Run("news", func() { maybeFetchNews(ctx, q, rawDB, news) })
	}

	// 6. Email order fills, game results and the like.
	jobs.Run("game emails", func() { notify.Run(ctx, q, m, ps, now, loc) })

	// 7. Clean expired sessions and sign-in requests.
	jobs.Run("clean sessions", func() {
		q.DeleteExpiredSessions(ctx)
		q.DeleteOldLoginRequests(ctx)
		q.DeleteOldRiskClients(ctx) // client risk profile links, 30 days after they expire
	})

	// 8. Usage counts (/admin/stats): write the minute's counts, and once a
	// day (and once after each start) store the days that have finished.
	jobs.Run("usage stats", func() {
		if err := stats.Flush(ctx, rawDB); err != nil {
			slog.Error("usage stats: flush", "error", err)
		}
		if statsSlot.Due(today) {
			if err := stats.Rollup(ctx, rawDB, now); err != nil {
				slog.Error("usage stats: rollup", "error", err)
			} else {
				statsSlot.Done(today)
			}
		}
	})
}

// hourSlot names the day when t is in hour h, or "" otherwise.
func hourSlot(t time.Time, h int) string {
	if t.Hour() != h {
		return ""
	}
	return t.Format(time.DateOnly)
}

// startupBackfill fetches the history of any S&P 500 stock that hasn't had it
// yet (market.Backfill), which also resumes an interrupted backfill.
// Then it fills in missing or stale company profiles, unless the US session is
// open: a full refresh takes most of the quota for nearly an hour, so during
// the session it's left to the 23:00 UTC run.
func startupBackfill(ctx context.Context, q *db.Queries, rawDB *sql.DB) {
	// Before anything else: until a rate is stored, trades in a stock priced
	// in another currency are refused.
	fetchRates(ctx, q, rawDB)

	defer func() {
		if !inUSSession(time.Now()) {
			refreshProfiles(ctx, q, rawDB)
		}
	}()

	if err := market.NewFetcher(q, rawDB).Backfill(ctx, q); err != nil {
		slog.Error("startup backfill", "error", err)
	}
	SignalPricesChanged()
}

// splitsLateCheck is when, in New York, the second splits and dividends
// check of the day runs: an hour before the 9:30 am open.
const splitsLateCheck = 8*time.Hour + 30*time.Minute

// splitsCheckDue says whether a splits and dividends check is due at now,
// given the New York dates whose late (done) and early checks went
// through, and if so for which date and whether it's the late one.
func splitsCheckDue(now time.Time, done, early string) (today string, late, due bool) {
	if now.UTC().Hour() < 10 {
		return "", false, false
	}
	ny := now.In(market.NewYork)
	if ny.Weekday() == time.Saturday || ny.Weekday() == time.Sunday {
		return "", false, false
	}
	today = ny.Format(time.DateOnly)
	if done == today {
		return today, false, false
	}
	midnight := time.Date(ny.Year(), ny.Month(), ny.Day(), 0, 0, 0, 0, market.NewYork)
	late = ny.Sub(midnight) >= splitsLateCheck
	if early == today && !late {
		return today, false, false
	}
	return today, late, true
}

// maybeCheckSplits applies stock splits (market.CheckSplits), then pays
// dividends (market.CheckDividends), twice each New York weekday, both
// before the open, so holdings, orders and prices change together, and a
// dividend goes to whoever held the stock at the close. The first check is
// from 10:00 UTC, after the night's daily fetch; the second from 8:30 am in
// New York (splitsLateCheck), for a split or dividend Twelve Data adds to
// its calendar after the first. If either fails, both are tried again after
// dailyRetry; neither applies anything twice.
func maybeCheckSplits(ctx context.Context, q *db.Queries, rawDB *sql.DB, now time.Time) {
	if market.NewYork == nil {
		return
	}
	done, _ := splitsCheckedFor.Load().(string)
	early, _ := splitsEarlyFor.Load().(string)
	today, late, due := splitsCheckDue(now, done, early)
	if !due {
		return
	}
	if now.Sub(time.Unix(splitsTriedAt.Load(), 0)) < dailyRetry {
		return
	}
	if !splitsRunning.CompareAndSwap(false, true) {
		return
	}
	splitsTriedAt.Store(now.Unix())
	jobs.Go("splits and dividends", func() {
		defer splitsRunning.Store(false)
		if checkSplitsAndDividends(ctx, q, rawDB, today) {
			if late {
				splitsCheckedFor.Store(today)
			} else {
				splitsEarlyFor.Store(today)
			}
		}
	})
}

// checkSplitsAndDividends runs market.CheckSplits, then market.CheckDividends,
// for a New York date, and reports whether both went through.
func checkSplitsAndDividends(ctx context.Context, q *db.Queries, rawDB *sql.DB, day string) bool {
	f := market.NewFetcher(q, rawDB)
	n, err := f.CheckSplits(ctx, q, day)
	if err != nil {
		slog.Error("stock splits", "error", err)
	}
	paid, derr := f.CheckDividends(ctx, q, day)
	if derr != nil {
		slog.Error("dividends", "error", derr)
	}
	if n > 0 || paid > 0 {
		SignalPricesChanged()
	}
	return err == nil && derr == nil
}

// lastWeekday is the New York date of the latest weekday at or before now:
// a Saturday or Sunday gives the Friday.
func lastWeekday(now time.Time) string {
	ny := now.In(market.NewYork)
	switch ny.Weekday() {
	case time.Saturday:
		ny = ny.AddDate(0, 0, -1)
	case time.Sunday:
		ny = ny.AddDate(0, 0, -2)
	}
	return ny.Format(time.DateOnly)
}

// startupSplitsCheck runs the splits and dividends check once at startup,
// for the latest New York weekday, whatever the time, so a deploy or restart
// catches up on any the daily checks missed (SanDisk's split on Friday 20
// November 2026 would otherwise have waited for Monday). Each split and
// dividend is applied once, so the daily checks skip what it applies.
func startupSplitsCheck(ctx context.Context, q *db.Queries, rawDB *sql.DB, now time.Time) {
	if market.NewYork == nil || !splitsRunning.CompareAndSwap(false, true) {
		return
	}
	defer splitsRunning.Store(false)
	checkSplitsAndDividends(ctx, q, rawDB, lastWeekday(now))
}

// backupHour is the hour in TIMEZONE from which the daily backup runs.
const backupHour = 3

// backupRetry is how long after a failed backup it's tried again. Each
// failure logs an error, which monitor sends to Discord, so not every minute.
const backupRetry = time.Hour

// backupDayKey is the media_state row holding the date of the last good
// backup, so a restart or deploy doesn't upload that day's backup again.
const backupDayKey = "backup_day"

// uploader uploads the database backup (*backup.Uploader; tests fake it).
type uploader interface {
	Upload(ctx context.Context, day string) (int64, error)
	Bucket() string
}

// maybeBackup uploads a snapshot of the database to S3 once a day, from
// backupHour in TIMEZONE (now is in it). It runs in the background: a
// 300 MB database takes a minute or so to copy, compress and upload. bk is
// nil when backups are off.
func maybeBackup(ctx context.Context, q *db.Queries, bk uploader, now time.Time) {
	if bk == nil || now.Hour() < backupHour {
		return
	}
	today := now.Format(time.DateOnly)
	if done, _ := q.GetMediaState(ctx, backupDayKey); done == today {
		return
	}
	if now.Sub(time.Unix(backupTriedAt.Load(), 0)) < backupRetry {
		return
	}
	if !backupRunning.CompareAndSwap(false, true) {
		return
	}
	backupTriedAt.Store(now.Unix())
	jobs.Go("database backup", func() {
		defer backupRunning.Store(false)
		start := time.Now()
		size, err := bk.Upload(ctx, today)
		if err != nil {
			slog.Error("database backup", "error", err)
			return
		}
		if err := q.SetMediaState(ctx, db.SetMediaStateParams{Key: backupDayKey, Value: today}); err != nil {
			slog.Error("database backup: record day", "error", err)
		}
		slog.Info("database backup uploaded", "bucket", bk.Bucket(), "key", backup.Key(today),
			"bytes", size, "took", time.Since(start).Round(time.Second))
	})
}

// dailyRetry is how long after a daily fetch that saved nothing it's tried
// again, so an outage doesn't spend a whole fetch's credits every minute.
const dailyRetry = 15 * time.Minute

// dailyFetchDue says whether the daily S&P 500 fetch should run at now
// (UTC): from 22:00 (the market closes at 20:00 or 21:00 UTC) until a daily
// run that day has saved prices. last is the newest daily run, if found. A
// backfill doesn't count: its rows have mode 'backfill'.
func dailyFetchDue(last db.PriceFetchLog, found bool, now time.Time) bool {
	if now.Hour() < 22 {
		return false
	}
	if !found || !isSameDay(last.CreatedAt, now.Format(time.DateOnly)) {
		return true
	}
	if last.SymbolsOk > 0 {
		return false
	}
	at, err := time.Parse(time.DateTime, last.CreatedAt)
	return err != nil || now.Sub(at) >= dailyRetry
}

// maybeFetchPrices runs the daily fetch when it's due. It runs in the
// scheduler's loop, so the next minute's check waits until it's logged.
func maybeFetchPrices(ctx context.Context, q *db.Queries, rawDB *sql.DB, now time.Time) {
	last, err := q.GetLastDailyFetch(ctx, "sp500")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Error("checking daily fetch", "error", err)
		return
	}
	if !dailyFetchDue(last, err == nil, now) {
		return
	}
	slog.Info("fetching S&P 500 prices")
	f := market.NewFetcher(q, rawDB)
	f.FetchMarketOnly(q, "sp500")
	// A stock an admin added before its first trade has no history yet.
	// Once it has traded, this fetches it; otherwise it's a quick query.
	if err := f.Backfill(ctx, q); err != nil {
		slog.Error("backfill after daily fetch", "error", err)
	}
	SignalPricesChanged()
}

// maybeFetchQuotes fetches intraday quotes every quoteEveryMinutes during the
// US regular session (9:30 to 16:00 New York time), plus 10 minutes after the
// close to pick up the final trades. Holidays need no calendar: FetchQuotes
// skips quotes that aren't dated today.
func maybeFetchQuotes(ctx context.Context, q *db.Queries, rawDB *sql.DB, now time.Time) {
	if !inUSSession(now) {
		return
	}
	ny := now.In(market.NewYork)
	if ny.Minute()%quoteEveryMinutes != 0 {
		return
	}
	if !quotesRunning.CompareAndSwap(false, true) {
		return // previous run still waiting for credits
	}
	jobs.Go("intraday quotes", func() {
		defer quotesRunning.Store(false)
		fetcher := market.NewFetcher(q, rawDB)
		saved, err := fetcher.FetchQuotes(ctx, q, ny.Format("2006-01-02"))
		if err != nil {
			slog.Error("intraday quotes", "error", err)
		}
		if saved > 0 {
			SignalPricesChanged()
		}
	})
}

// inUSSession reports whether now falls on a weekday between 9:30 and 16:10
// New York time: the regular session plus 10 minutes after the close. It
// doesn't know about holidays.
func inUSSession(now time.Time) bool {
	if market.NewYork == nil {
		return false
	}
	ny := now.In(market.NewYork)
	if ny.Weekday() == time.Saturday || ny.Weekday() == time.Sunday {
		return false
	}
	mins := ny.Hour()*60 + ny.Minute()
	return mins >= 9*60+30 && mins <= 16*60+10
}

// fetchRates updates the AUD/USD rate. Skips if a fetch is already running.
func fetchRates(ctx context.Context, q *db.Queries, rawDB *sql.DB) {
	if !ratesRunning.CompareAndSwap(false, true) {
		return
	}
	defer ratesRunning.Store(false)
	if err := market.NewFetcher(q, rawDB).FetchExchangeRates(ctx, q); err != nil {
		slog.Error("exchange rate", "error", err)
	}
}

// refreshProfiles updates missing or stale company profiles. Skips if a
// refresh is already running.
func refreshProfiles(ctx context.Context, q *db.Queries, rawDB *sql.DB) {
	if !profilesRunning.CompareAndSwap(false, true) {
		return
	}
	defer profilesRunning.Store(false)
	if err := market.NewFetcher(q, rawDB).RefreshProfiles(ctx, q); err != nil {
		slog.Error("profile refresh", "error", err)
	}
}

// maybeFetchNews refreshes stock news from TickerTick for S&P 500 stocks
// (TickerTick only knows US tickers; see market.TickerTickMarket).
// Runs in a background goroutine since the full cycle takes ~90 minutes
// due to rate limiting (10 req/min).
func maybeFetchNews(ctx context.Context, q *db.Queries, rawDB *sql.DB, news market.NewsFilter) {
	if !newsRunning.CompareAndSwap(false, true) {
		slog.Warn("previous TickerTick news refresh still running, skipping")
		return
	}
	slog.Info("starting scheduled TickerTick news refresh")
	jobs.Go("news refresh", func() {
		defer newsRunning.Store(false)
		fetcher := market.NewFetcher(q, rawDB)
		if err := fetcher.FetchTickerTickNews(ctx, q, market.TickerTickMarket, news); err != nil {
			slog.Error("scheduled tickertick news refresh", "error", err)
		}
	})
}

func isSameDay(timestamp, today string) bool {
	if len(timestamp) < 10 {
		return false
	}
	return timestamp[:10] == today
}
