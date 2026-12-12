// The sums behind the Budget Planner (/tools/budget), from Rob's brief
// "Budgeting Without Missing Out" (December 2026): work out what the
// household's bills cost in a year, put the right share aside every payday
// in a Bills account, split the rest of each pay into buckets, and see what
// starting balance (the "head start") covers the bills that fall due before
// enough has built up.
//
// Rob's rules:
// - Pay comes weekly (52 a year), fortnightly (26) or monthly (12).
// - An expense comes weekly, fortnightly, monthly, quarterly, every 6 months
//   (ours; common for rego and insurance) or yearly. Its yearly cost is the
//   amount times how often it comes.
// - Each expense's share of a payday is its yearly cost over the paydays in
//   a year, rounded UP to the cent: $1,000 a year paid fortnightly is
//   $38.47. The Bills allocation is the sum of those rounded shares, which
//   leaves a little over for rounding.
// - Transfers are rounded up to whole dollars by default (easier to set up in
//   a banking app); Living money is whatever is left of the pay.
// - Other income (a partner's pay, Centrelink) is spread over the paydays and
//   rounded DOWN, so pay is never overstated.
//
// Everything is in whole cents, so the sums are exact. The page script
// (budget.js) keeps the budget in this browser's localStorage, on this device
// only; nothing here or there is ever sent to the server.
(function () {
    "use strict";

    var FREQ = { week: 52, fortnight: 26, month: 12, quarter: 4, half: 2, year: 1 };
    var FREQS = ["week", "fortnight", "month", "quarter", "half", "year"];
    var FREQ_LABEL = {
        week: "Weekly", fortnight: "Fortnightly", month: "Monthly",
        quarter: "Quarterly", half: "Every 6 months", year: "Yearly"
    };
    var CYCLES = ["week", "fortnight", "month"];
    // Months between one payment and the next, for the head start.
    var STEP_MONTHS = { month: 1, quarter: 3, half: 6, year: 12 };
    var MONTHS = ["January", "February", "March", "April", "May", "June", "July",
        "August", "September", "October", "November", "December"];

    // TO CONFIRM WITH ROB (James, 12 December 2026): Rob's brief put every
    // expense, groceries and fuel included, into the Bills bucket. We keep
    // everyday spending (paid by card as you go) in the everyday account with
    // Living money instead. true puts it back into Bills; the page, the
    // printout and the Excel file all follow it.
    var EVERYDAY_IN_BILLS = false;

    var MAX_CENTS = 1000000000; // $10 million: the most one row can be
    var MAX_ROWS = 100;         // rows in one list
    var MAX_LABEL = 60;         // characters in a name

    // ---- Money ----------------------------------------------------------

    // toCents reads a typed amount ("$1,000.50", "1000.5", " 12 ") as whole
    // cents from the text itself, never through a float times 100. Empty is
    // 0; anything that isn't an amount is NaN. A third decimal rounds.
    function toCents(text) {
        var s = String(text == null ? "" : text).replace(/[\s$,]/g, "");
        if (s === "" || s === ".") return 0;
        var m = /^(\d{0,10})(?:\.(\d*))?$/.exec(s);
        if (!m) return NaN;
        var dec = (m[2] || "") + "000";
        var c = Number(m[1] || "0") * 100 + Number(dec.slice(0, 2));
        if (Number(dec.charAt(2)) >= 5) c += 1;
        return c;
    }

    function group3(n) {
        return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }

    // money formats cents as "$1,153.88", or "$1,154" when there are no
    // cents. always shows the cents even then ("$800.00").
    function money(c, always) {
        c = Math.round(c) || 0;
        var neg = c < 0;
        if (neg) c = -c;
        var d = Math.floor(c / 100), r = c % 100;
        var s = "$" + group3(d) + (r || always ? "." + (r < 10 ? "0" : "") + r : "");
        return neg ? "-" + s : s;
    }

    // dollars formats cents rounded to the nearest dollar ("$1,154").
    function dollars(c) {
        return money(Math.round(c / 100) * 100);
    }

    // inputText formats cents for an input box: "1,000" or "1,000.50".
    function inputText(c) {
        if (!c) return "";
        var d = Math.floor(c / 100), r = c % 100;
        return group3(d) + (r ? "." + (r < 10 ? "0" : "") + r : "");
    }

    function yearly(cents, freq) {
        return cents * (FREQ[freq] || 0);
    }

    // perPayUp is the share of a yearly amount for one payday, rounded up to
    // the cent.
    function perPayUp(y, pays) {
        return Math.floor((y + pays - 1) / pays);
    }

    // perPayDown is the same rounded down, for income.
    function perPayDown(y, pays) {
        return Math.floor(y / pays);
    }

    function upToDollar(c) {
        return Math.ceil(c / 100) * 100;
    }

    // ---- The budget -------------------------------------------------------

    function empty() {
        return {
            v: 1,
            pay: { cycle: "fortnight", cents: 0, next: "" },
            incomes: [],
            bills: [],
            everyday: [],
            savings: { cents: 0, per: "pay" },
            buckets: [],
            roundUp: true,
            step: 0
        };
    }

    function int(v, lo, hi) {
        v = Math.round(Number(v));
        if (!isFinite(v) || v < lo) return lo;
        return v > hi ? hi : v;
    }

    function label(v) {
        return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_LABEL);
    }

    function isoDate(v) {
        return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(dayNumber(v)) ? v : "";
    }

    // normalise turns anything (a stored budget, one read from a file, the
    // demo) into a clean budget: known frequencies, whole cents from $0 to
    // $10 million, names of at most 60 characters, at most 100 rows a list,
    // and a unique id on every row.
    function normalise(raw) {
        var b = empty();
        if (!raw || typeof raw !== "object") return b;
        var seen = {};
        var n = 0;
        var id = function (v) {
            var s = typeof v === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(v) && !seen[v] ? v : "";
            while (!s || seen[s]) s = "r" + (++n);
            seen[s] = true;
            return s;
        };
        var list = function (rows, withDue) {
            var out = [];
            if (!Array.isArray(rows)) return out;
            for (var i = 0; i < rows.length && out.length < MAX_ROWS; i++) {
                var r = rows[i];
                if (!r || typeof r !== "object") continue;
                var row = {
                    id: id(r.id),
                    label: label(r.label),
                    cents: int(r.cents, 0, MAX_CENTS),
                    freq: FREQ[r.freq] ? r.freq : "month"
                };
                if (withDue) row.due = STEP_MONTHS[row.freq] > 1 ? int(r.due, 0, 12) : 0;
                out.push(row);
            }
            return out;
        };
        var pay = raw.pay || {};
        b.pay.cycle = CYCLES.indexOf(pay.cycle) >= 0 ? pay.cycle : "fortnight";
        b.pay.cents = int(pay.cents, 0, MAX_CENTS);
        b.pay.next = isoDate(pay.next);
        b.incomes = list(raw.incomes, false);
        b.bills = list(raw.bills, true);
        b.everyday = list(raw.everyday, false);
        var sav = raw.savings || {};
        b.savings = { cents: int(sav.cents, 0, MAX_CENTS), per: sav.per === "year" ? "year" : "pay" };
        if (Array.isArray(raw.buckets)) {
            for (var i = 0; i < raw.buckets.length && b.buckets.length < MAX_ROWS; i++) {
                var k = raw.buckets[i];
                if (!k || typeof k !== "object") continue;
                b.buckets.push({
                    id: id(k.id),
                    label: label(k.label),
                    cents: int(k.cents, 0, MAX_CENTS),
                    per: k.per === "year" ? "year" : "pay"
                });
            }
        }
        b.roundUp = raw.roundUp !== false;
        b.step = int(raw.step, 0, 4);
        return b;
    }

    // perPayBucket is a bucket's share of a payday: as typed when it's per
    // payday, or its yearly amount spread over the paydays (rounded up).
    function perPayBucket(k, pays) {
        return k.per === "year" ? perPayUp(k.cents, pays) : k.cents;
    }

    // plan works out the whole budget. opts.everydayInBills overrides
    // EVERYDAY_IN_BILLS (for tests); opts.today ("YYYY-MM-DD") dates the head
    // start when the budget has no next payday.
    function plan(budget, opts) {
        opts = opts || {};
        var b = budget;
        var inBills = opts.everydayInBills != null ? opts.everydayInBills : api.EVERYDAY_IN_BILLS;
        var pays = FREQ[b.pay.cycle] || 26;
        var tr = function (c) { return b.roundUp ? upToDollar(c) : c; };

        var incomes = b.incomes.map(function (r) {
            var y = yearly(r.cents, r.freq);
            return { id: r.id, yearly: y, perPay: perPayDown(y, pays) };
        });
        var incomePerPay = b.pay.cents + incomes.reduce(function (s, r) { return s + r.perPay; }, 0);
        var incomeYearly = b.pay.cents * pays + incomes.reduce(function (s, r) { return s + r.yearly; }, 0);

        var row = function (r) {
            var y = yearly(r.cents, r.freq);
            return { id: r.id, yearly: y, perPay: perPayUp(y, pays) };
        };
        var bills = b.bills.map(row);
        var everyday = b.everyday.map(row);
        var sum = function (rows, k) { return rows.reduce(function (s, r) { return s + r[k]; }, 0); };

        var billsYearly = sum(bills, "yearly") + (inBills ? sum(everyday, "yearly") : 0);
        var billsPerPay = sum(bills, "perPay") + (inBills ? sum(everyday, "perPay") : 0);
        var everydayYearly = sum(everyday, "yearly");
        var everydayPerPay = inBills ? 0 : sum(everyday, "perPay");

        var billsTransfer = tr(billsPerPay);
        var savingsPerPay = perPayBucket(b.savings, pays);
        var buckets = [{ id: "bills", label: "Bills", perPay: billsPerPay, transfer: billsTransfer },
            { id: "savings", label: "Savings", perPay: savingsPerPay, transfer: tr(savingsPerPay) }];
        b.buckets.forEach(function (k) {
            var p = perPayBucket(k, pays);
            buckets.push({ id: k.id, label: k.label || "Bucket", perPay: p, transfer: tr(p) });
        });
        var allocated = buckets.reduce(function (s, k) { return s + k.transfer; }, 0);
        var living = incomePerPay - allocated;

        var p = {
            pays: pays,
            cycle: b.pay.cycle,
            everydayInBills: inBills,
            incomePerPay: incomePerPay,
            incomeYearly: incomeYearly,
            incomes: incomes,
            bills: bills,
            billsYearly: billsYearly,
            billsPerPay: billsPerPay,
            billsTransfer: billsTransfer,
            everyday: everyday,
            everydayYearly: everydayYearly,
            everydayPerPay: everydayPerPay,
            buckets: buckets,
            allocated: allocated,
            living: living,
            over: living < 0 ? -living : 0,
            free: living - everydayPerPay
        };
        p.head = headStart(b, billsTransfer, opts.today || todayISO(), inBills);
        return p;
    }

    // ---- Dates (UTC day numbers, so no time zone can shift a day) -----------

    function dayNumber(iso) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
        if (!m) return NaN;
        var y = +m[1], mo = +m[2], d = +m[3];
        if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return NaN;
        return Date.UTC(y, mo - 1, d) / 86400000;
    }

    function fromDay(n) {
        var d = new Date(n * 86400000);
        return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
    }

    function isoOf(n) {
        var t = fromDay(n);
        return t.y + "-" + (t.m < 10 ? "0" : "") + t.m + "-" + (t.d < 10 ? "0" : "") + t.d;
    }

    function daysIn(y, m) {
        return new Date(Date.UTC(y, m, 0)).getUTCDate();
    }

    // dayOf is the day number of day d of month m (any integer, rolling into
    // other years) in year y, with d clamped to the month's length.
    function dayOf(y, m, d) {
        y += Math.floor((m - 1) / 12);
        m = ((m - 1) % 12 + 12) % 12 + 1;
        return Date.UTC(y, m - 1, Math.min(d, daysIn(y, m))) / 86400000;
    }

    function todayISO() {
        var d = new Date();
        return d.getFullYear() + "-" + (d.getMonth() < 9 ? "0" : "") + (d.getMonth() + 1) + "-" +
            (d.getDate() < 10 ? "0" : "") + d.getDate();
    }

    // rollForward is the next payday on or after today: the stored one, or
    // one a whole number of pay cycles after it once it has passed. With no
    // stored payday, it's today.
    function rollForward(nextISO, cycle, today) {
        var t = dayNumber(today);
        var n = dayNumber(nextISO || "");
        if (isNaN(n)) return t;
        if (n >= t) return n;
        if (cycle === "month") {
            var a = fromDay(n);
            for (var k = 1; k < 1200; k++) {
                var d = dayOf(a.y, a.m + k, a.d);
                if (d >= t) return d;
            }
            return t;
        }
        var step = cycle === "week" ? 7 : 14;
        return n + Math.ceil((t - n) / step) * step;
    }

    // ---- The head start -------------------------------------------------

    // headStart runs the Bills account through the 12 calendar months from
    // the next payday (from it to the end of the 11th month after), starting
    // from nothing:
    // - every payday puts in the Bills transfer;
    // - weekly and fortnightly bills come out every 7 or 14 days from it;
    // - monthly bills come out on the 1st of each month (this month's, if
    //   the payday isn't the 1st, has been paid already);
    // - quarterly, 6-monthly and yearly bills come out on the 1st of their due
    //   month and every 3, 6 or 12 months after that;
    // - one of those due in the payday's own month, or whose month isn't
    //   known ("Not sure"), comes out straight away: the safe assumption;
    // - on the same day, the pay goes in before bills come out.
    // The head start is what the balance would otherwise fall below zero by,
    // rounded up to the dollar. Bills due before the next payday aren't
    // counted: they're paid however they're paid now. The window holds each
    // bill's whole cycle once, and every later year puts in at least as much
    // as comes out (52 or 26 paydays at a rounded-up share), so no later
    // year needs more.
    function headStart(b, transfer, today, inBills) {
        var cycle = b.pay.cycle;
        var start = rollForward(b.pay.next, cycle, today);
        var s = fromDay(start);
        var end = dayOf(s.y, s.m + 12, 1);
        var ev = [];
        var k, d;

        if (cycle === "month") {
            for (k = 0; ; k++) {
                d = dayOf(s.y, s.m + k, s.d);
                if (d >= end) break;
                ev.push({ day: d, pay: true });
            }
        } else {
            var stepDays = cycle === "week" ? 7 : 14;
            for (d = start; d < end; d += stepDays) ev.push({ day: d, pay: true });
        }

        var rows = b.bills.slice();
        if (inBills) rows = rows.concat(b.everyday.map(function (r) {
            return { id: r.id, label: r.label, cents: r.cents, freq: r.freq, due: 0 };
        }));
        rows.forEach(function (r) {
            if (!r.cents) return;
            if (r.freq === "week" || r.freq === "fortnight") {
                var sd = r.freq === "week" ? 7 : 14;
                for (d = start; d < end; d += sd) ev.push({ day: d, bill: r });
                return;
            }
            if (r.freq === "month") {
                for (k = 0; k < 12; k++) {
                    d = dayOf(s.y, s.m + k, 1);
                    if (d >= start) ev.push({ day: d, bill: r });
                }
                return;
            }
            var step = STEP_MONTHS[r.freq];
            var due = r.due || s.m;
            for (k = 0; k < 12; k++) {
                var m = s.m + k;
                if ((((m - due) % step) + step) % step !== 0) continue;
                ev.push({ day: Math.max(dayOf(s.y, m, 1), start), bill: r });
            }
        });

        ev.sort(function (a, c) { return a.day - c.day || (a.pay ? 0 : 1) - (c.pay ? 0 : 1); });

        var bal = 0, low = 0, lowDay = start;
        var months = [];
        for (k = 0; k < 12; k++) {
            var md = fromDay(dayOf(s.y, s.m + k, 1));
            months.push({ y: md.y, m: md.m, low: null, end: null });
        }
        var monthIndex = function (day) {
            var t = fromDay(day);
            return (t.y - s.y) * 12 + t.m - s.m;
        };
        var paidBy = {}; // cents each bill had taken by the low point
        var paysBy = 0;  // paydays by the low point
        var paid = {}, paysSoFar = 0;
        for (var i = 0; i < ev.length; i++) {
            var e = ev[i];
            if (e.pay) {
                bal += transfer;
                paysSoFar++;
            } else {
                bal -= e.bill.cents;
                paid[e.bill.id] = (paid[e.bill.id] || 0) + e.bill.cents;
            }
            var mo = months[monthIndex(e.day)];
            if (mo.low === null || bal < mo.low) mo.low = bal;
            mo.end = bal;
            if (bal < low) {
                low = bal;
                lowDay = e.day;
                paidBy = Object.assign({}, paid);
                paysBy = paysSoFar;
            }
        }

        var cents = low < 0 ? upToDollar(-low) : 0;
        // A month with no payday or bill keeps the balance it came in with.
        var carry = 0;
        months.forEach(function (mo) {
            if (mo.end === null) mo.low = mo.end = carry;
            carry = mo.end;
            mo.low += cents;
            mo.end += cents;
        });

        // The bills behind it: those that had taken more by the low point
        // than their share of the paydays so far had put aside for them,
        // biggest first. Only those making up a tenth of the head start or
        // more are named (the biggest always is), so a $65 phone bill that
        // adds $15 isn't listed beside a $1,000 insurance bill.
        var pays = FREQ[cycle];
        var causes = [];
        if (cents) {
            rows.forEach(function (r) {
                var took = paidBy[r.id] || 0;
                if (!took) return;
                var share = perPayUp(yearly(r.cents, r.freq), pays) * paysBy;
                if (took > share) causes.push({ id: r.id, label: r.label, cents: r.cents, freq: r.freq, short: took - share });
            });
            causes.sort(function (a, c) { return c.short - a.short; });
            causes = causes.filter(function (c, i) { return i === 0 || c.short * 10 >= cents; }).slice(0, 3);
        }

        return {
            cents: cents,
            low: low,
            start: isoOf(start),
            lowDay: isoOf(lowDay),
            months: months,
            causes: causes
        };
    }

    // ---- Words ------------------------------------------------------------

    // perWord is "week", "fortnight" or "month" for a pay cycle.
    function perWord(cycle) {
        return cycle === "week" ? "week" : cycle === "month" ? "month" : "fortnight";
    }

    // freqFromText reads a frequency typed into a spreadsheet: our own
    // labels and the usual other ways of saying them. Unknown is "".
    function freqFromText(t) {
        var s = String(t == null ? "" : t).toLowerCase().replace(/[^a-z0-9]/g, "");
        var map = {
            weekly: "week", week: "week", perweek: "week", aweek: "week", "52": "week",
            fortnightly: "fortnight", fortnight: "fortnight", perfortnight: "fortnight",
            biweekly: "fortnight", every2weeks: "fortnight", everytwoweeks: "fortnight", "26": "fortnight",
            monthly: "month", month: "month", permonth: "month", "12": "month",
            quarterly: "quarter", quarter: "quarter", perquarter: "quarter", every3months: "quarter", "4": "quarter",
            every6months: "half", halfyearly: "half", sixmonthly: "half", "6monthly": "half",
            biannually: "half", twiceayear: "half", semiannually: "half", "2": "half",
            yearly: "year", annually: "year", annual: "year", year: "year", peryear: "year", ayear: "year", "1": "year",
            payday: "pay", eachpayday: "pay", perpayday: "pay"
        };
        return map[s] || "";
    }

    // monthFromText reads a month: "March", "Mar", "3". Not sure and blank
    // are 0; anything else is -1.
    function monthFromText(t) {
        var s = String(t == null ? "" : t).trim().toLowerCase();
        if (s === "" || s === "not sure" || s === "notsure" || s === "-") return 0;
        if (/^\d{1,2}$/.test(s)) {
            var n = +s;
            return n >= 1 && n <= 12 ? n : -1;
        }
        for (var i = 0; i < 12; i++) {
            if (s.length >= 3 && MONTHS[i].toLowerCase().indexOf(s.replace(/\.$/, "")) === 0) return i + 1;
        }
        return -1;
    }

    // ---- Starting points ----------------------------------------------------

    // DEMO is Rob's example household (his brief, section 11): $4,000 take
    // home a fortnight; bills of exactly $30,000 a year, so $1,153.88 a
    // fortnight and a $1,154 transfer, with car insurance of $1,000 a year
    // ($38.47 a fortnight); $600 to savings and $246 to holidays, leaving
    // $2,000 of living money, $746.16 of it for everyday spending. The list
    // is ours, for Rob to confirm or replace.
    var DEMO = {
        v: 1,
        pay: { cycle: "fortnight", cents: 400000, next: "" },
        incomes: [],
        bills: [
            { label: "Rent", cents: 40000, freq: "week" },
            { label: "Electricity", cents: 40000, freq: "quarter", due: 2 },
            { label: "Car insurance", cents: 100000, freq: "year", due: 3 },
            { label: "Car registration", cents: 85000, freq: "year", due: 8 },
            { label: "Health insurance", cents: 16000, freq: "month" },
            { label: "Mobile phones", cents: 6500, freq: "month" },
            { label: "Internet", cents: 7500, freq: "month" },
            { label: "Streaming", cents: 2500, freq: "month" },
            { label: "Home and contents insurance", cents: 30000, freq: "year", due: 11 },
            { label: "Gym", cents: 4000, freq: "fortnight" },
            { label: "Car service", cents: 51000, freq: "year", due: 6 }
        ],
        everyday: [
            { label: "Groceries", cents: 25000, freq: "week" },
            { label: "Fuel", cents: 6000, freq: "week" },
            { label: "Eating out and takeaway", cents: 8000, freq: "fortnight" },
            { label: "Hair and personal care", cents: 10000, freq: "month" }
        ],
        savings: { cents: 60000, per: "pay" },
        buckets: [{ label: "Holidays", cents: 24600, per: "pay" }],
        roundUp: true,
        step: 1
    };

    // CHIPS are the common Australian expenses offered as one-tap rows, each
    // with the frequency it usually comes at (and, for bills, a usual month).
    var CHIPS = {
        bills: [
            { group: "Home", items: [["Rent", "week"], ["Mortgage", "month"], ["Council rates", "quarter"],
                ["Water", "quarter"], ["Electricity", "quarter"], ["Gas", "quarter"],
                ["Strata or body corporate", "quarter"], ["Home and contents insurance", "year"]] },
            { group: "Car and transport", items: [["Car loan", "month"], ["Car insurance", "year"],
                ["Car registration", "year"], ["Car service", "year"], ["Roadside assistance", "year"],
                ["Tolls", "month"]] },
            { group: "Insurance and health", items: [["Health insurance", "month"],
                ["Life and income protection insurance", "month"], ["Ambulance cover", "year"],
                ["Dentist and glasses", "year"], ["Pet insurance", "month"], ["Vet", "year"]] },
            { group: "Phone and subscriptions", items: [["Mobile phone", "month"], ["Internet", "month"],
                ["Streaming", "month"], ["Gym", "month"], ["Apps and cloud storage", "month"],
                ["Memberships", "year"]] },
            { group: "Kids", items: [["School fees", "quarter"], ["Childcare", "fortnight"],
                ["School uniforms and books", "year", 1], ["Kids' sport and activities", "quarter"]] },
            { group: "Debts", items: [["Credit card repayment", "month"], ["Personal loan", "month"],
                ["Buy now pay later", "fortnight"]] }
        ],
        everyday: [
            { group: "", items: [["Groceries", "week"], ["Fuel", "week"], ["Eating out and takeaway", "week"],
                ["Coffee and lunches", "week"], ["Public transport and parking", "week"],
                ["Clothes and shoes", "month"], ["Hair and personal care", "month"], ["Pharmacy", "month"],
                ["Pet food", "month"], ["Gifts and birthdays", "month"]] }
        ],
        incomes: [
            { group: "", items: [["Partner's pay", "fortnight"], ["Centrelink", "fortnight"],
                ["Family Tax Benefit", "fortnight"], ["Child support", "month"], ["Second job", "week"],
                ["Rent received", "week"], ["Other income", "month"]] }
        ],
        buckets: [
            { group: "", items: [["Holidays", "year"], ["Christmas", "year"], ["Car replacement", "year"],
                ["Home repairs", "year"], ["Kids' education", "year"], ["Emergency fund", "pay"]] }
        ]
    };

    // FORGOTTEN are the bills people most often leave out of a budget: they
    // come once or twice a year, so they're easy to forget until they arrive.
    var FORGOTTEN = ["Car registration", "Car service", "Home and contents insurance", "Council rates",
        "Water", "Dentist and glasses", "Ambulance cover", "Vet", "Memberships", "School uniforms and books"];

    var api = {
        FREQ: FREQ,
        FREQS: FREQS,
        FREQ_LABEL: FREQ_LABEL,
        CYCLES: CYCLES,
        MONTHS: MONTHS,
        EVERYDAY_IN_BILLS: EVERYDAY_IN_BILLS,
        MAX_CENTS: MAX_CENTS,
        MAX_ROWS: MAX_ROWS,
        MAX_LABEL: MAX_LABEL,
        toCents: toCents,
        money: money,
        dollars: dollars,
        inputText: inputText,
        yearly: yearly,
        perPayUp: perPayUp,
        perPayDown: perPayDown,
        upToDollar: upToDollar,
        empty: empty,
        normalise: normalise,
        perPayBucket: perPayBucket,
        plan: plan,
        headStart: headStart,
        rollForward: rollForward,
        dayNumber: dayNumber,
        fromDay: fromDay,
        isoOf: isoOf,
        dayOf: dayOf,
        daysIn: daysIn,
        todayISO: todayISO,
        perWord: perWord,
        freqFromText: freqFromText,
        monthFromText: monthFromText,
        DEMO: DEMO,
        CHIPS: CHIPS,
        FORGOTTEN: FORGOTTEN
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
        return;
    }
    window.BudgetCalc = api;
})();
