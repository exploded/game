// Income Tax Calculator (/tools/income-tax): Rob's idea (December 2026), a
// simple take on paycalculator.com.au. Everything happens here in the
// browser: nothing typed is sent anywhere or saved, not even to localStorage.
//
// It works out a year's tax on a salary, the way the ATO assesses it when
// you lodge: resident or non-resident rates, the low income tax offset, the
// Medicare levy with its low-income reduction, and the compulsory HELP
// repayment. Pay periods are the year's figures divided evenly, not the PAYG
// withholding schedules, so a payslip can differ by a few dollars.
//
// Update LAW each 1 July, together with the "2026–27" wording in the
// template. The Medicare low-income thresholds are usually announced in the
// May Budget and legislated later; until then the previous year's stay.
(function () {
    "use strict";

    var LAW = {
        year: "2026–27",
        // Resident rates: [from dollars, rate in basis points]. The 16% rate
        // fell to 15% on 1 July 2026 and falls to 14% on 1 July 2027.
        resident: [[0, 0], [18200, 1500], [45000, 3000], [135000, 3700], [190000, 4500]],
        // Foreign residents: no tax-free threshold, no LITO, no Medicare levy.
        foreign: [[0, 3000], [135000, 3700], [190000, 4500]],
        // Low income tax offset: $700, less 5 cents a dollar over $37,500
        // and 1.5 cents a dollar over $45,000, so nil from $66,667.
        lito: { max: 700, from: 37500, rate1: 5, mid: 45000, rate2: 1.5 },
        // Medicare levy 2%. Singles below the low-income threshold pay none;
        // above it the levy is 10% of the excess until 2% is less.
        medicare: { rate: 200, low: 28011, shade: 1000 },
        // HELP compulsory repayment on repayment income: 15 cents a dollar
        // over the threshold, 17 cents over the second, and from the third
        // 10% of the whole income.
        help: { from: 69528, rate1: 1500, mid: 129717, midBase: 9028, rate2: 1700, top: 186051, topRate: 1000 },
        sg: 1200 // super guarantee, basis points of ordinary earnings
    };

    var PERIODS = { year: 1, month: 12, fortnight: 26, week: 52 };

    // bracketTax is the tax on whole dollars by a rate table, in cents.
    // Dollars times basis points is hundredths of a cent, so it's exact.
    function bracketTax(dollars, table) {
        var t = 0;
        for (var i = 0; i < table.length; i++) {
            var lo = table[i][0];
            var hi = i + 1 < table.length ? table[i + 1][0] : Infinity;
            if (dollars <= lo) break;
            t += (Math.min(dollars, hi) - lo) * table[i][1];
        }
        return t / 100;
    }

    // litoCents is the low income tax offset in cents, rounded down to a
    // whole cent (the 1.5-cent taper gives halves).
    function litoCents(dollars) {
        var o = LAW.lito;
        var c = o.max * 100;
        if (dollars > o.from) c -= (Math.min(dollars, o.mid) - o.from) * o.rate1;
        if (dollars > o.mid) c -= (dollars - o.mid) * o.rate2;
        return Math.max(0, Math.floor(c));
    }

    function medicareCents(dollars) {
        var m = LAW.medicare;
        if (dollars <= m.low) return 0;
        return Math.min(dollars * m.rate, (dollars - m.low) * m.shade) / 100;
    }

    function helpCents(dollars) {
        var h = LAW.help;
        if (dollars < h.from) return 0;
        if (dollars >= h.top) return dollars * h.topRate / 100;
        if (dollars <= h.mid) return (dollars - h.from) * h.rate1 / 100;
        return h.midBase * 100 + (dollars - h.mid) * h.rate2 / 100;
    }

    // tax works out one year on a salary:
    //   income    the year's taxable salary, dollars (cents are dropped,
    //             as the ATO does)
    //   resident  true for an Australian resident for tax
    //   help      true with a HELP (HECS) debt
    // It returns dollars and cents:
    //   income, tax (after LITO), lito, medicare, help, takeHome
    function tax(p) {
        var d = Math.max(0, Math.floor(p.income));
        var res = { income: d, gross: 0, lito: 0, tax: 0, medicare: 0, help: 0 };
        var gross = Math.round(bracketTax(d, p.resident ? LAW.resident : LAW.foreign));
        var lito = p.resident ? Math.min(litoCents(d), gross) : 0;
        res.gross = gross / 100;
        res.lito = lito / 100;
        res.tax = (gross - lito) / 100;
        res.medicare = p.resident ? Math.round(medicareCents(d)) / 100 : 0;
        res.help = p.help ? Math.round(helpCents(d)) / 100 : 0;
        res.takeHome = Math.round((d - res.tax - res.medicare - res.help) * 100) / 100;
        return res;
    }

    // marginal is the share of the next $100 that goes in tax, Medicare
    // and HELP, as a fraction.
    function marginal(p) {
        var a = tax(p), b = tax({ income: Math.floor(p.income) + 100, resident: p.resident, help: p.help });
        return Math.round((b.income - b.takeHome - (a.income - a.takeHome)) * 100) / 10000;
    }

    // salary turns what was typed into the year's taxable salary and the
    // employer's super:
    //   amount        dollars per period
    //   period        "year", "month", "fortnight" or "week"
    //   includesSuper true when the amount is a package including super
    function salary(amount, period, includesSuper) {
        var year = amount * PERIODS[period];
        var base = includesSuper ? year * 10000 / (10000 + LAW.sg) : year;
        base = Math.round(base * 100) / 100;
        // Dollars times basis points is hundredths of a cent.
        return { income: base, super: Math.round(base * LAW.sg / 100) / 100 };
    }

    var api = { LAW: LAW, PERIODS: PERIODS, tax: tax, marginal: marginal, salary: salary };

    if (typeof module !== "undefined") {
        module.exports = api;
        return;
    }

    // ---- The page ----

    var root = document.querySelector("[data-tcalc]");
    if (!root) return;

    var whole = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var money = function (v) { return whole.format(Math.round(v)); };
    var pct = function (f) { return (Math.round(f * 1000) / 10).toLocaleString("en-AU") + "%"; };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var field = function (name) { return root.querySelector('[data-k="' + name + '"]'); };
    var picked = function (name) { var el = root.querySelector('[data-k="' + name + '"]:checked'); return el ? el.value : ""; };
    var num = function (el) {
        var s = el.value.replace(/[^0-9.]/g, "");
        return s === "" ? NaN : parseFloat(s);
    };
    var NAMES = { year: "year", month: "month", fortnight: "fortnight", week: "week" };

    function check(amount) {
        if (isNaN(amount)) return "Enter your salary.";
        if (amount > 100e6) return "Enter a salary of $100 million or less.";
        return "";
    }

    function update() {
        var amount = num(field("salary"));
        var err = check(amount);
        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!err);
        errEl.hidden = !err;
        errEl.textContent = err;
        if (err) return;

        var period = picked("period") || "year";
        var s = salary(amount, period, picked("super") === "incl");
        var p = { income: s.income, resident: picked("resident") !== "no", help: picked("help") === "yes" };
        var r = tax(p);
        var n = PERIODS[period];

        out("take").textContent = money(r.takeHome / n);
        out("take-per").textContent = NAMES[period];
        out("tax").textContent = money(r.tax);
        out("medicare").textContent = money(r.medicare);
        out("super").textContent = money(s.super);
        out("marginal").textContent = pct(marginal(p));
        out("average").textContent = r.income > 0 ? pct((r.tax + r.medicare) / r.income) : "0%";
        out("help-row").hidden = !p.help;
        out("lito").textContent = r.lito > 0 ? "Includes the low income tax offset of " + money(r.lito) + "." : "";

        root.querySelectorAll("[data-per]").forEach(function (td) {
            var k = td.getAttribute("data-per").split(":");
            var v = k[0] === "gross" ? r.income : k[0] === "take" ? r.takeHome : r[k[0]];
            td.textContent = money(v / PERIODS[k[1]]);
        });
        root.querySelectorAll("[data-per-col]").forEach(function (el) {
            el.classList.toggle("tc-on", el.getAttribute("data-per-col") === period);
        });

        // The split bar: take-home, tax, Medicare, HELP as shares of salary.
        var parts = { take: r.takeHome, tax: r.tax, medicare: r.medicare, help: r.help };
        for (var k in parts) {
            var w = r.income > 0 ? Math.max(0, parts[k]) / r.income * 100 : (k === "take" ? 100 : 0);
            out("bar-" + k).style.width = w.toFixed(2) + "%";
            out("pct-" + k).textContent = Math.round(w) + "%";
        }
        out("bar-key-help").hidden = !p.help;
    }

    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money")) return;
        var v = num(ev.target);
        if (!isNaN(v)) ev.target.value = v.toLocaleString("en-AU", { maximumFractionDigits: 2 });
    });
    root.addEventListener("input", update);
    root.addEventListener("change", update);
    update();
})();
