// Age Pension Calculator (/tools/age-pension): Rob's idea (December 2026),
// a simple take on Noel Whittaker's. Everything happens here in the
// browser: nothing typed is sent anywhere or saved, not even to localStorage.
//
// Services Australia works out the pension under the income test and the
// assets test and pays the lower. Here a couple's figures are combined, and
// so is their pension: each partner's share is half. Financial assets are
// deemed to earn income (two rates either side of a threshold) and also
// count as assets. Each person's own work income gets the Work Bonus first.
//
// The reductions are worked out continuously here; Services Australia's own
// rounding can move the result by up to about a dollar a fortnight. Its
// published cut-offs (assets rounded up to the next $250) all follow from
// these figures, which is how they were checked on 7 December 2026.
//
// LAW changes twice a year: maximum rates each 20 March and 20 September,
// free areas and deeming thresholds each 1 July, and deeming rates when the
// government sets them. Update LAW and the template's date and figures
// together.
(function () {
    "use strict";

    var LAW = {
        from: "20 September 2026",
        age: 67,
        // Most a fortnight, with the pension and energy supplements, in
        // cents: a single person, and a couple combined ($933.00 each).
        max: { single: 123770, couple: 186600 },
        // Income a fortnight a pension isn't reduced for, then 50 cents a
        // dollar (a couple: 25 cents each, on combined income).
        incomeFree: { single: 226, couple: 396 },
        incomeTaper: 50, // cents a dollar
        workBonus: 300, // a fortnight, each person's own work income
        // Deeming: basis points a year below and above the threshold.
        deeming: { lower: 175, higher: 375, single: 66800, couple: 110600 },
        // Assets a pension isn't reduced for, then $3 a fortnight for each
        // $1,000 (a couple: $1.50 each, on combined assets).
        assetsFree: {
            single: { home: 333000, renter: 600000 },
            couple: { home: 499000, renter: 766000 }
        },
        assetsTaper: 300 // cents a fortnight per $1,000
    };

    // deemed is a year's deemed income on financial assets, in dollars.
    function deemed(financial, couple) {
        var d = LAW.deeming, thr = couple ? d.couple : d.single;
        var fa = Math.max(0, financial);
        return (Math.min(fa, thr) * d.lower + Math.max(0, fa - thr) * d.higher) / 10000;
    }

    // pension works out the Age Pension a fortnight:
    //   couple      true for a couple (all figures combined)
    //   homeowner   true when you own your home
    //   financial   bank accounts, shares, managed funds, super in a pension
    //               or held past Age Pension age, dollars
    //   other       other assessable assets (cars, contents, investment
    //               property, business), dollars
    //   work        each person's work income a fortnight: [you, partner]
    //   income      other income a fortnight (rent, overseas pensions), dollars
    // It returns dollars and cents a fortnight:
    //   max, deemed, assessed (income counted), incomeRate, assets,
    //   assetsRate, rate (the lower), test ("income", "assets" or "" for
    //   the full rate), each (a couple's share)
    function pension(p) {
        var who = p.couple ? "couple" : "single";
        var max = LAW.max[who];
        var dIncome = deemed(p.financial, p.couple) / 26;
        var work = 0;
        (p.work || []).forEach(function (w, i) {
            if (i === 0 || p.couple) work += Math.max(0, (w || 0) - LAW.workBonus);
        });
        var assessed = dIncome + work + Math.max(0, p.income || 0);
        var overIncome = Math.max(0, assessed - LAW.incomeFree[who]);
        var incomeRate = Math.max(0, max - overIncome * LAW.incomeTaper);

        var assets = Math.max(0, p.financial) + Math.max(0, p.other);
        var free = LAW.assetsFree[who][p.homeowner ? "home" : "renter"];
        var overAssets = Math.max(0, assets - free);
        var assetsRate = Math.max(0, max - overAssets * LAW.assetsTaper / 1000);

        var rate = Math.min(incomeRate, assetsRate);
        var test = rate >= max ? "" : incomeRate < assetsRate ? "income" : "assets";
        var c = function (v) { return Math.round(v) / 100; };
        return {
            max: max / 100,
            deemed: Math.round(dIncome * 100) / 100,
            assessed: Math.round(assessed * 100) / 100,
            incomeRate: c(incomeRate),
            assets: assets,
            assetsFree: free,
            assetsRate: c(assetsRate),
            rate: c(rate),
            test: test,
            each: p.couple ? c(rate / 2) : c(rate)
        };
    }

    // cutoffs are where the pension stops under each test, everything else
    // being zero: income a fortnight, and assets.
    function cutoffs(couple, homeowner) {
        var who = couple ? "couple" : "single";
        return {
            income: LAW.incomeFree[who] + LAW.max[who] / LAW.incomeTaper,
            assets: LAW.assetsFree[who][homeowner ? "home" : "renter"] + LAW.max[who] * 1000 / LAW.assetsTaper
        };
    }

    var api = { LAW: LAW, deemed: deemed, pension: pension, cutoffs: cutoffs };

    if (typeof module !== "undefined") {
        module.exports = api;
        return;
    }

    // ---- The page ----

    var root = document.querySelector("[data-acalc]");
    if (!root) return;

    var whole = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var cents = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
    var money = function (v) { return whole.format(Math.round(v)); };
    var money2 = function (v) { return cents.format(v); };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var field = function (name) { return root.querySelector('[data-k="' + name + '"]'); };
    var picked = function (name) { var el = root.querySelector('[data-k="' + name + '"]:checked'); return el ? el.value : ""; };
    var num = function (el) {
        var s = el.value.replace(/[^0-9.]/g, "");
        return s === "" ? 0 : parseFloat(s);
    };
    var chartEl = out("chart");
    var last = null;

    function inputs() {
        return {
            couple: picked("who") === "couple",
            homeowner: picked("home") !== "no",
            financial: num(field("financial")),
            other: num(field("other")),
            work: [num(field("work")), num(field("work2"))],
            income: num(field("income"))
        };
    }

    function check(p) {
        var big = [p.financial, p.other].some(function (v) { return v > 1e9; });
        if (big) return "Enter assets of $1 billion or less.";
        if ([p.work[0], p.work[1], p.income].some(function (v) { return v > 1e6; })) return "Enter income of $1 million a fortnight or less.";
        return "";
    }

    function update() {
        var p = inputs();
        root.querySelectorAll("[data-couple]").forEach(function (el) { el.hidden = !p.couple; });
        root.querySelectorAll("[data-single]").forEach(function (el) { el.hidden = p.couple; });
        var err = check(p);
        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!err);
        errEl.hidden = !err;
        errEl.textContent = err;
        if (err) return;

        var r = pension(p);
        out("rate").textContent = money2(r.rate);
        out("year").textContent = money(r.rate * 26);
        out("each").textContent = money2(r.each);
        out("income-rate").textContent = money2(r.incomeRate);
        out("assets-rate").textContent = money2(r.assetsRate);
        out("deemed").textContent = money2(r.deemed);
        out("assessed").textContent = money2(r.assessed);
        out("assets").textContent = money(r.assets);
        root.querySelectorAll("[data-test]").forEach(function (el) {
            el.classList.toggle("ac-on", el.getAttribute("data-test") === r.test);
        });

        var cut = cutoffs(p.couple, p.homeowner);
        var b = out("banner");
        b.classList.toggle("ac-banner-warn", r.rate <= 0);
        if (r.test === "") {
            b.textContent = "That’s the full pension" + (p.couple ? " for a couple." : ".");
        } else if (r.rate <= 0) {
            b.textContent = r.test === "assets"
                ? "No pension: your assets are over the cut-off of " + money(Math.ceil(cut.assets / 250) * 250) + "."
                : "No pension: the income counted, " + money2(r.assessed) + " a fortnight, is over the cut-off.";
        } else {
            b.textContent = "The " + r.test + " test gives the lower pension, so it’s the one that applies.";
        }

        last = { p: p, r: r, cut: cut };
        draw();
    }

    var NS = "http://www.w3.org/2000/svg";
    function svgEl(name, attrs, parent) {
        var e = document.createElementNS(NS, name);
        for (var k in attrs) e.setAttribute(k, attrs[k]);
        if (parent) parent.appendChild(e);
        return e;
    }

    // draw shows the pension at each level of assets, with a dot for the
    // visitor's own. The income test stays at the visitor's own result, so
    // the line is the assets test, capped by the income test.
    function draw() {
        if (!last) return;
        var p = last.p, r = last.r;
        var xMax = Math.ceil(Math.max(last.cut.assets * 1.08, r.assets * 1.05) / 100000) * 100000;
        var yMax = Math.ceil(r.max / 200) * 200;
        var at = function (assets) {
            var q = { couple: p.couple, homeowner: p.homeowner, financial: 0, other: assets };
            return Math.min(r.incomeRate, pension(q).assetsRate);
        };

        var W = Math.max(280, chartEl.clientWidth), H = W < 500 ? 220 : 280;
        var pad = { l: 54, r: 14, t: 14, b: 28 };
        var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
        var x = function (v) { return pad.l + v / xMax * iw; };
        var y = function (v) { return pad.t + ih - v / yMax * ih; };

        chartEl.textContent = "";
        var svg = svgEl("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H }, chartEl);
        for (var v = 0; v <= yMax; v += yMax > 1000 ? 400 : 200) {
            svgEl("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), "class": "mc-grid" }, svg);
            svgEl("text", { x: pad.l - 8, y: y(v) + 4, "class": "mc-axis", "text-anchor": "end" }, svg).textContent = "$" + v.toLocaleString("en-AU");
        }
        var xStep = W < 500 ? (xMax > 1200000 ? 500000 : 250000) : (xMax > 1200000 ? 250000 : 200000);
        for (var a = 0; a <= xMax; a += xStep) {
            svgEl("text", { x: x(a), y: H - 8, "class": "mc-axis", "text-anchor": a === 0 ? "start" : a + xStep > xMax ? "end" : "middle" }, svg)
                .textContent = a >= 1e6 ? "$" + (a / 1e6).toLocaleString("en-AU") + "m" : "$" + a / 1000 + "k";
        }

        var pts = [];
        var step = xMax / 200;
        for (var i = 0; i <= 200; i++) pts.push(x(i * step).toFixed(1) + "," + y(at(i * step)).toFixed(1));
        svgEl("polygon", { points: pts.concat([x(xMax).toFixed(1) + "," + y(0), x(0) + "," + y(0)]).join(" "), "class": "mc-gap" }, svg);
        svgEl("polyline", { points: pts.join(" "), "class": "mc-line mc-line-extra" }, svg);

        var yx = x(Math.min(r.assets, xMax)), yy = y(r.rate);
        svgEl("circle", { cx: yx, cy: yy, r: 7, "class": "mc-dot ac-dot" }, svg);
        svgEl("text", { x: yx, y: yy - 14 < pad.t + 10 ? yy + 24 : yy - 14, "class": "mc-label ac-label", "text-anchor": yx > W - 60 ? "end" : yx < pad.l + 40 ? "start" : "middle" }, svg).textContent = "You";

        var guide = svgEl("line", { y1: pad.t, y2: pad.t + ih, "class": "mc-guide", visibility: "hidden" }, svg);
        var tip = document.createElement("div");
        tip.className = "mc-tip";
        tip.hidden = true;
        chartEl.appendChild(tip);
        var show = function (ev) {
            var box = svg.getBoundingClientRect();
            var v = (ev.clientX - box.left - pad.l) / iw * xMax;
            v = Math.max(0, Math.min(xMax, Math.round(v / 5000) * 5000));
            var gx = x(v);
            guide.setAttribute("x1", gx); guide.setAttribute("x2", gx);
            guide.setAttribute("visibility", "visible");
            tip.textContent = "Assets " + money(v) + ": " + money2(at(v)) + " a fortnight";
            tip.hidden = false;
            var left = gx + 12;
            if (left + tip.offsetWidth > W) left = gx - 12 - tip.offsetWidth;
            tip.style.left = Math.max(0, left) + "px";
        };
        var hide = function () { guide.setAttribute("visibility", "hidden"); tip.hidden = true; };
        svg.addEventListener("pointermove", show);
        svg.addEventListener("pointerdown", show);
        svg.addEventListener("pointerleave", hide);
    }

    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money")) return;
        var s = ev.target.value.replace(/[^0-9.]/g, "");
        if (s !== "") ev.target.value = parseFloat(s).toLocaleString("en-AU", { maximumFractionDigits: 2 });
    });
    root.addEventListener("input", update);
    root.addEventListener("change", update);
    if (window.ResizeObserver) {
        var width = 0;
        new ResizeObserver(function () {
            if (chartEl.clientWidth !== width) { width = chartEl.clientWidth; draw(); }
        }).observe(chartEl);
    }
    update();
})();
