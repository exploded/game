// Minimum Pension Payment Calculator (/tools/pension), rebuilt from Rach
// Todman's spreadsheet "CPW_Minimum_Pension_Payment_Calculator.xlsx"
// (December 2026, sent on by Rob). Everything happens here in the browser:
// nothing typed is sent anywhere or saved, not even to localStorage.
//
// As in the sheet: the rate for the age band the age on 1 July falls in
// (F15, a LOOKUP into K4:M10), times the balance on 1 July, rounded to the
// nearest $10 (F18, ROUND(balance * rate, -1), halves away from zero).
//
// RATES are the law's (Superannuation Industry (Supervision) Regulations
// 1994, Schedule 7), not assumptions, so they can't be changed on the page.
// They have been the full rates since 1 July 2023, after the halving for
// 2019–20 to 2022–23. If the government halves them again or changes them,
// update RATES and the template's wording together.
(function () {
    "use strict";

    // From age, the band's name as the sheet's F12 shows it, the rate in
    // basis points.
    var RATES = [
        [0, "Under 65", 400],
        [65, "65-74", 500],
        [75, "75-79", 600],
        [80, "80-84", 700],
        [85, "85-89", 900],
        [90, "90-94", 1100],
        [95, "95+", 1400]
    ];
    var MIN_AGE = 18, MAX_AGE = 120; // the sheet's data validation

    // band is the index into RATES for an age: the last band starting at or
    // below it, like the sheet's LOOKUP.
    function band(age) {
        var b = 0;
        while (b + 1 < RATES.length && RATES[b + 1][0] <= age) b++;
        return b;
    }

    // minimum works out one year's minimum payment:
    //   age      whole years on 1 July, MIN_AGE to MAX_AGE
    //   balance  the account balance on 1 July, dollars (cents allowed)
    // It returns:
    //   band     index into RATES
    //   name     the band, as the sheet shows it ("65-74")
    //   rate     the minimum rate, a fraction (0.05)
    //   payment  dollars a year, rounded to the nearest $10
    // The sum is done in whole numbers (cents times basis points), so a
    // payment that lands on a $5 rounds up as in Excel, not by float luck.
    function minimum(age, balance) {
        var b = band(age);
        var bp = RATES[b][2];
        var cents = Math.round(balance * 100);
        var n = cents * bp; // the payment in units of $0.000001
        return {
            band: b,
            name: RATES[b][1],
            rate: bp / 10000,
            payment: Math.floor((n + 5e6) / 1e7) * 10
        };
    }

    var api = { RATES: RATES, band: band, minimum: minimum, MIN_AGE: MIN_AGE, MAX_AGE: MAX_AGE };

    if (typeof module !== "undefined") {
        module.exports = api;
        return;
    }

    // ---- The page ----

    var root = document.querySelector("[data-pcalc]");
    if (!root) return;

    var whole = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var money = function (v) { return whole.format(Math.round(v)); };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var field = function (name) { return root.querySelector('[data-k="' + name + '"]'); };
    var num = function (el) {
        var s = el.value.replace(/[^0-9.]/g, "");
        return s === "" ? NaN : parseFloat(s);
    };

    // The bands as the page words them (the sheet's table, C28:C34).
    var NAMES = ["Under 65", "65 to 74", "75 to 79", "80 to 84", "85 to 89", "90 to 94", "95 and over"];

    function check(age, balance) {
        if (isNaN(age)) return "Enter your age.";
        if (age !== Math.floor(age) || age < MIN_AGE || age > MAX_AGE) return "Enter your age in whole years, from " + MIN_AGE + " to " + MAX_AGE + ".";
        if (isNaN(balance)) return "Enter your pension balance.";
        if (balance > 1e9) return "Enter a balance of $1 billion or less.";
        return "";
    }

    function update() {
        var age = num(field("age")), balance = num(field("balance"));
        var err = check(age, balance);
        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!err);
        errEl.hidden = !err;
        errEl.textContent = err;
        if (err) return;

        var r = minimum(age, balance);
        var pct = (r.rate * 100).toFixed(0) + "%";
        out("payment").textContent = money(r.payment);
        out("month").textContent = money(r.payment / 12);
        out("band").textContent = NAMES[r.band];
        out("rate").textContent = pct;
        out("sentence").textContent = "At " + age + ", the minimum is " + pct + " of the balance on 1 July: " +
            money(balance) + " × " + pct + ", rounded to the nearest $10.";
        root.querySelectorAll("[data-band]").forEach(function (tr) {
            var on = +tr.getAttribute("data-band") === r.band;
            tr.classList.toggle("pc-on", on);
            if (on) tr.setAttribute("aria-current", "true");
            else tr.removeAttribute("aria-current");
        });
    }

    // Thousands separators go back into the balance on leaving the box.
    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money")) return;
        var v = num(ev.target);
        if (!isNaN(v)) ev.target.value = v.toLocaleString("en-AU", { maximumFractionDigits: 2 });
    });
    root.addEventListener("input", update);
    update();
})();
