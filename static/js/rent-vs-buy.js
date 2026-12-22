// Rent vs Buy – The Wealth Test (/tools/rent-vs-buy), from Rob's brief and
// his spreadsheet "Buy_vs_Rent_Calculator_Simplified" (December 2026). Everything
// happens here in the browser: nothing typed is sent anywhere or saved, not
// even on the device.
//
// Two households start with the same money. One buys; the other rents a
// similar home and invests the deposit and the buying costs. Each month,
// whichever pays less for housing invests the difference.
//
// The sums follow the spreadsheet's "Monthly Model" sheet:
// - The repayment is Excel's PMT, monthly, and interest is the balance x
//   rate / 12.
// - Rent is weekly x 52 / 12. Rent and running costs go up once a year.
// - Investments grow by (1 + yearly return)^(1/12) - 1 a month, and each
//   month's difference goes in at the end of the month.
// Rob's brief adds tax, fees, buying and selling costs, the share of savings
// invested and today's dollars. With all of those at 0 (and 100% invested)
// the page gives the sheet's figures.
//
// Two deliberate differences from the sheet:
// - It compares the renter's investments with the whole value of the home,
//   even while there's a loan on it. Here the loan comes off.
// - Once owning is cheaper it takes the difference out of the renter's
//   investments. Here the owner invests it, as the brief asks. With no tax
//   the gap between the two households is the same either way.
(function () {
    "use strict";

    function pmt(rate, n, principal) {
        if (rate === 0) return principal / n;
        return principal * rate / (1 - Math.pow(1 + rate, -n));
    }

    // calc runs both households month by month. Money is dollars; rates and
    // shares are fractions; term and years are whole years; costs is the
    // owner's running costs and otherRent the renter's, a year.
    function calc(o) {
        var loan = Math.max(0, o.price - o.deposit);
        var r = o.rate / 12, n = o.term * 12;
        var repayment = pmt(r, n, loan);

        // The yearly return after fees and the tax on income. Income can't be
        // more than the whole return.
        var income = Math.min(o.income, o.ret);
        var kept = income * (1 - o.incomeTax);
        var net = o.ret - o.fee - income * o.incomeTax;
        var m = Math.pow(1 + net, 1 / 12) - 1;
        var infMonth = Math.pow(1 + o.inflation, 1 / 12);

        // A portfolio's value and its cost base: what went in, plus income
        // already taxed and reinvested, going up with inflation.
        var month = function (p, add) {
            var grown = p.value * m;
            var reinvested = net === 0 ? p.value * kept / 12 : grown * kept / net;
            p.base = p.base * infMonth + reinvested + add;
            p.value += grown + add;
        };
        var cashOut = function (p) {
            return p.value - Math.max(0, p.value - p.base) * o.gainsTax;
        };

        var start = o.deposit + o.buying;
        var renter = { value: start, base: start }, owner = { value: 0, base: 0 };
        var home = o.price, balance = loan;
        var point = function (year) {
            home = o.price * Math.pow(1 + o.growth, year);
            return {
                year: year, home: home, loan: balance,
                ownerPortfolio: owner.value, renterPortfolio: renter.value,
                owner: home * (1 - o.selling) - balance + cashOut(owner),
                renter: cashOut(renter)
            };
        };

        var rows = [], begin = point(0);
        var t = { interest: 0, repayments: 0, costs: 0, rent: 0, renterIn: 0, ownerIn: 0 };
        var today = { owning: o.buying, rent: 0, renterIn: 0, ownerIn: 0 };
        for (var y = 0; y < o.years; y++) {
            var up = Math.pow(1 + o.costRise, y);
            var costs = o.costs * up / 12;
            var rent = o.rent * 52 / 12 * Math.pow(1 + o.rentRise, y) + o.otherRent * up / 12;
            var row = { interest: 0, repayments: 0, costs: 0, rent: 0, renterIn: 0, ownerIn: 0 };
            for (var k = y * 12 + 1; k <= y * 12 + 12; k++) {
                var interest = 0, pay = 0;
                if (k <= n) {
                    interest = balance * r;
                    pay = Math.min(repayment, balance + interest);
                    balance = k === n ? 0 : balance + interest - pay;
                }
                var gap = pay + costs - rent;
                var renterIn = Math.max(0, gap) * o.invested, ownerIn = Math.max(0, -gap) * o.invested;
                month(renter, renterIn);
                month(owner, ownerIn);

                row.interest += interest;
                row.repayments += pay;
                row.costs += costs;
                row.rent += rent;
                row.renterIn += renterIn;
                row.ownerIn += ownerIn;
                var worth = Math.pow(infMonth, -k);
                today.owning += (interest + costs) * worth;
                today.rent += rent * worth;
                today.renterIn += renterIn * worth;
                today.ownerIn += ownerIn * worth;
            }
            for (var key in t) t[key] += row[key];
            var at = point(y + 1);
            for (key in at) row[key] = at[key];
            row.principal = row.repayments - row.interest;
            row.owning = row.repayments + row.costs;
            rows.push(row);
        }

        var end = rows[rows.length - 1];
        var sellingCost = end.home * o.selling;
        var worthEnd = Math.pow(1 + o.inflation, -o.years);

        // The first year owning costs less than renting, and the first year
        // after that, if any, when it costs more again.
        var crossover = null, back = null;
        rows.forEach(function (row) {
            if (crossover === null) {
                if (row.owning < row.rent - 0.005) crossover = row.year;
            } else if (back === null && row.owning > row.rent + 0.005) back = row.year;
        });

        // The year the household ahead at the end got ahead for good (0: it
        // was ahead from the start).
        var lead = end.renter - end.owner, since = 0;
        [begin].concat(rows).forEach(function (row) {
            if ((row.renter - row.owner) * lead <= 0) since = row.year + 1;
        });

        // The home value, and so the growth, at which both finish level.
        // Nothing the households pay depends on the home's growth.
        var needed = (end.renter - cashOut(owner) + balance) / (1 - o.selling);
        return {
            loan: loan, repayment: repayment, start: start, begin: begin, rows: rows, totals: t,
            owner: end.owner, renter: end.renter, lead: lead, since: since,
            ownerToday: end.owner * worthEnd, renterToday: end.renter * worthEnd, leadToday: lead * worthEnd,
            sellingCost: sellingCost,
            owningLost: t.interest + t.costs + o.buying + sellingCost,
            owningLostToday: today.owning + sellingCost * worthEnd,
            rentToday: today.rent, renterInToday: today.renterIn, ownerInToday: today.ownerIn,
            crossover: crossover, back: back,
            growthToMatch: needed > 0 && o.price > 0 ? Math.pow(needed / o.price, 1 / o.years) - 1 : null
        };
    }

    // vary is calc with some of the figures changed.
    function vary(o, changes) {
        var c = {}, k;
        for (k in o) c[k] = o[k];
        for (k in changes) c[k] = changes[k];
        return calc(c);
    }

    if (typeof module !== "undefined") {
        module.exports = { calc: calc, vary: vary };
        return;
    }

    var root = document.querySelector("[data-vcalc]");
    if (!root) return;

    var money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var set = function (name, text) { out(name).textContent = text; };
    var inputs = {};
    Array.prototype.forEach.call(root.querySelectorAll("[data-vc]"), function (e) { inputs[e.getAttribute("data-vc")] = e; });
    var breakdown = root.querySelector("[data-years]");
    var last = null;

    var years = function (n) { return n + (n === 1 ? " year" : " years"); };
    var make = function (tag, text, cls) {
        var e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        if (cls) e.className = cls;
        return e;
    };
    var percent = function (v, digits) {
        return (v * 100).toFixed(digits).replace(/^-(0\.?0*)$/, "$1").replace("-", "−") + "%";
    };

    // short is a rounded amount: $2.15m, $484k. The axes drop the zeros a
    // round figure ends in; the what-if tables keep them, so columns line up.
    function short(v, trim) {
        var a = Math.abs(v), s = v < 0 ? "−$" : "$", m = (a / 1e6).toFixed(2);
        if (a >= 999500) return s + (trim ? m.replace(/\.?0+$/, "") : m) + "m";
        if (a >= 1000) return s + Math.round(a / 1000) + "k";
        return s + Math.round(a);
    }

    // ---- Reading the boxes ----

    // Each box: its name in an error, its limits, and whether it's a
    // percentage or a whole number of years. An empty box reads as 0 where
    // that's allowed.
    var FIELDS = {
        price: ["a purchase price", 10000, 100000000, "$"],
        deposit: ["a deposit", 0, 100000000, "$"],
        rate: ["a loan interest rate", 0, 30, "%"],
        term: ["a loan term", 1, 40, "years"],
        growth: ["property growth", 0, 20, "%"],
        rent: ["a weekly rent", 0, 100000, "$"],
        rentRise: ["a rent increase", 0, 20, "%"],
        ret: ["an investment return", 0, 20, "%"],
        invested: ["a share of the savings invested", 0, 100, "%"],
        years: ["a comparison period", 1, 40, "years"],
        buying: ["buying costs", 0, 10000000, "$"],
        rates: ["council and water rates", 0, 1000000, "$"],
        insurance: ["building insurance", 0, 1000000, "$"],
        repairs: ["repairs and maintenance", 0, 1000000, "$"],
        strata: ["body corporate and other costs", 0, 1000000, "$"],
        selling: ["selling costs", 0, 20, "%"],
        otherRent: ["other renting costs", 0, 1000000, "$"],
        costRise: ["a yearly rise in costs", 0, 20, "%"],
        fee: ["investment fees", 0, 5, "%"],
        income: ["the part of the return paid as income", 0, 20, "%"],
        incomeTax: ["a tax rate on investment income", 0, 60, "%"],
        gainsTax: ["a tax rate on gains", 0, 60, "%"],
        inflation: ["an inflation rate", 0, 20, "%"]
    };

    function num(e) {
        var s = e.value.replace(/[^0-9.]/g, "");
        return s === "" ? 0 : parseFloat(s);
    }

    function read() {
        var o = {}, err = "", bad = null;
        for (var key in FIELDS) {
            var f = FIELDS[key], v = num(inputs[key]);
            var ok = v >= f[1] && v <= f[2] && (f[3] !== "years" || v === Math.floor(v));
            if (!ok && !err) {
                bad = inputs[key];
                err = "Enter " + f[0] + (f[3] === "$"
                    ? " between " + money.format(f[1]) + " and " + money.format(f[2]) + "."
                    : f[3] === "%"
                        ? " between " + f[1] + "% and " + f[2] + "%."
                        : " of " + f[1] + " to " + f[2] + " whole years.");
            }
            o[key] = f[3] === "%" ? v / 100 : v;
        }
        if (!err && o.deposit > o.price) {
            bad = inputs.deposit;
            err = "The deposit can’t be more than the purchase price.";
        }
        o.costs = o.rates + o.insurance + o.repairs + o.strata;
        return { o: o, err: err, bad: bad };
    }

    // ---- Results ----

    function update() {
        var input = read();
        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!input.err);
        for (var key in inputs) inputs[key].removeAttribute("aria-invalid");
        errEl.hidden = !input.err;
        errEl.textContent = input.err;
        if (input.err) {
            input.bad.setAttribute("aria-invalid", "true");
            return;
        }

        var o = input.o, res = calc(o), t = res.totals, first = res.rows[0];
        last = { o: o, res: res };

        set("loan", money.format(res.loan));
        set("repayment", money.format(res.repayment));
        out("lmi").hidden = !(o.deposit < o.price * 0.2);

        showLead(o, res);
        set("owner", money.format(res.owner));
        set("owner-today", money.format(res.ownerToday) + " in today’s dollars");
        set("renter", money.format(res.renter));
        set("renter-today", money.format(res.renterToday) + " in today’s dollars");

        // Money you don't get back.
        var bars = [["y1-own", first.interest + first.costs], ["y1-rent", first.rent], ["all-own", res.owningLost], ["all-rent", t.rent]];
        bars.forEach(function (b, i) {
            var top = Math.max(bars[i < 2 ? 0 : 2][1], bars[i < 2 ? 1 : 3][1], 1);
            set(b[0], money.format(b[1]));
            root.querySelector('[data-bar="' + b[0] + '"]').style.width = Math.max(0.5, b[1] / top * 100) + "%";
        });
        set("all-title", "Over " + years(o.years));
        set("interest", money.format(t.interest));
        set("costs", money.format(t.costs));
        set("buying", money.format(o.buying));
        set("selling", money.format(res.sellingCost));
        set("lost-today", "In today’s dollars, over " + years(o.years) + ": owning " + money.format(res.owningLostToday) + ", renting " + money.format(res.rentToday) + ".");

        showCrossover(o, res);
        set("match", res.growthToMatch === null ? "Any" : percent(res.growthToMatch, 1) + " a year");
        set("match-note", res.growthToMatch === null
            ? "Buying finishes ahead whatever the home’s growth"
            : "Property growth at which both finish level. You entered " + percent(o.growth, 1));
        set("renter-in", money.format(t.renterIn));
        set("owner-in", money.format(t.ownerIn));
        set("in-today", "In today’s dollars: renting " + money.format(res.renterInToday) + ", buying " + money.format(res.ownerInToday));

        // What renting comes to if the savings are spent.
        var spent = out("spent");
        spent.hidden = !(t.renterIn > 0);
        if (!spent.hidden) {
            var none = vary(o, { invested: 0 });
            set("spent-text", "Renting would finish with " + money.format(none.renter) + " (" + money.format(none.renterToday) +
                " in today’s dollars) instead of " + money.format(res.renter) +
                ". That’s the starting money invested, and none of the monthly savings.");
        }

        whatIf("growth", o, "growth");
        whatIf("ret", o, "ret");
        drawCharts();
        drawYears();
    }

    function showLead(o, res) {
        var level = Math.abs(res.lead) < 1, renting = res.lead > 0;
        root.classList.toggle("vc-rent-ahead", !level && renting);
        root.classList.toggle("vc-buy-ahead", !level && !renting);
        var name = renting ? "Renting and investing" : "Buying";
        set("lead-title", level ? "On these figures" : "On these figures, " + (renting ? "renting and investing" : "buying") + " finishes ahead by");
        set("lead", level ? "Both finish level" : money.format(Math.abs(res.lead)));
        set("lead-note", "After " + years(o.years) + (level ? "." : ", or " + money.format(Math.abs(res.leadToday)) + " in today’s dollars."));
        var close = Math.abs(res.lead) < 0.1 * Math.max(Math.abs(res.owner), Math.abs(res.renter));
        set("lead-since", level ? "" :
            (res.since === 0 ? name + " is ahead the whole way." : name + " is ahead from year " + res.since + ".") +
            (close ? " It’s close: small changes to these figures could put the other one ahead." : ""));
    }

    function showCrossover(o, res) {
        if (res.crossover === null) {
            set("cross", "Not within " + years(o.years));
            set("cross-note", "Owning costs more than renting every year shown");
        } else {
            set("cross", "Year " + res.crossover);
            set("cross-note", (res.crossover === 1
                ? "Owning costs less than renting from the start"
                : "The first year owning costs less than renting" +
                    (res.crossover === o.term + 1 ? ", once the mortgage is repaid" : "")) +
                (res.back ? ". It costs more again from year " + res.back : ""));
        }
    }

    // whatIf fills one table: the result two points either side of the
    // figure entered, everything else the same.
    function whatIf(name, o, key) {
        var body = out("if-" + name);
        body.textContent = "";
        [-0.02, -0.01, 0, 0.01, 0.02].forEach(function (d) {
            var v = o[key] + d, change = {};
            if (key === "ret" && v < -1e-9) return;
            change[key] = v;
            var res = d === 0 ? last.res : vary(o, change);
            var tr = make("tr", undefined, d === 0 ? "dc-on" : "");
            var th = make("th", percent(v, 1));
            th.scope = "row";
            tr.appendChild(th);
            tr.appendChild(make("td", short(res.owner)));
            tr.appendChild(make("td", short(res.renter)));
            tr.appendChild(make("td", Math.abs(res.lead) < 1 ? "Level" : (res.lead > 0 ? "Renting" : "Buying") + " by " + short(Math.abs(res.lead))));
            body.appendChild(tr);
        });
    }

    // ---- Year by year ----

    var COLUMNS = [
        ["Interest", "interest"], ["Loan paid off", "principal"], ["Running costs", "costs"], ["Owning total", "owning"],
        ["Renting total", "rent"], ["Renter invests", "renterIn"], ["Owner invests", "ownerIn"],
        ["Home value", "home"], ["Loan left", "loan"], ["Owner’s investments", "ownerPortfolio"], ["Renter’s investments", "renterPortfolio"],
        ["Buying: if sold", "owner"], ["Renting: if sold", "renter"]
    ];

    function drawYears() {
        if (!last || !breakdown.open) return;
        var table = out("years");
        table.textContent = "";
        var head = make("tr"), thead = make("thead"), body = make("tbody");
        ["Year"].concat(COLUMNS.map(function (c) { return c[0]; })).forEach(function (text) {
            var th = make("th", text);
            th.scope = "col";
            head.appendChild(th);
        });
        thead.appendChild(head);
        last.res.rows.forEach(function (row) {
            var tr = make("tr"), th = make("th", String(row.year));
            th.scope = "row";
            tr.appendChild(th);
            COLUMNS.forEach(function (c) { tr.appendChild(make("td", money.format(Math.abs(row[c[1]]) < 0.5 ? 0 : row[c[1]]))); });
            body.appendChild(tr);
        });
        table.appendChild(thead);
        table.appendChild(body);
    }

    // ---- Charts: inline SVG, redrawn when their box changes width ----

    var NS = "http://www.w3.org/2000/svg";

    function el(name, attrs, parent) {
        var e = document.createElementNS(NS, name);
        for (var k in attrs) e.setAttribute(k, attrs[k]);
        if (parent) parent.appendChild(e);
        return e;
    }

    function niceStep(raw) {
        var p = Math.pow(10, Math.floor(Math.log10(raw)));
        var f = raw / p;
        return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
    }

    // drawLines draws buying and renting over the years. rows are
    // { year, own, rent }; marks are { year, lines } and get a dashed line
    // with their words beside it, in room kept above the lines.
    function drawLines(box, rows, marks) {
        var W = Math.max(280, box.clientWidth), H = W < 500 ? 240 : 300;
        var pad = { l: 56, r: 14, t: 14, b: 28 };
        var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
        var from = rows[0].year, to = rows[rows.length - 1].year, span = Math.max(1, to - from);
        var hi = 1, lo = 0;
        rows.forEach(function (d) { hi = Math.max(hi, d.own, d.rent); lo = Math.min(lo, d.own, d.rent); });
        if (marks.length) hi *= 1.3;
        var step = niceStep((hi - lo) / 4);
        var top = Math.ceil(hi / step) * step, bottom = Math.floor(lo / step) * step;
        var x = function (year) { return pad.l + (year - from) / span * iw; };
        var y = function (v) { return pad.t + ih - (v - bottom) / (top - bottom) * ih; };

        box.textContent = "";
        var svg = el("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H }, box);
        for (var i = Math.round(bottom / step); i <= Math.round(top / step); i++) {
            var v = i * step;
            el("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), "class": "mc-grid" }, svg);
            el("text", { x: pad.l - 8, y: y(v) + 4, "class": "mc-axis", "text-anchor": "end" }, svg).textContent = short(v, true);
        }
        var every = to <= 10 ? 1 : to <= 20 || W >= 400 ? 5 : 10;
        for (var t = from; t <= to; t++) {
            if (t % every && t !== 1) continue;
            if (t === 1 && from !== 1) { if (every > 1) continue; }
            el("text", { x: x(t), y: H - 8, "class": "mc-axis", "text-anchor": "middle" }, svg).textContent = t === 0 ? "Now" : (W < 400 && every === 1 ? "" : "Yr ") + t;
        }

        var line = 0;
        marks.forEach(function (mk) {
            var mx = x(mk.year), right = mx < pad.l + iw / 2;
            el("line", { x1: mx, x2: mx, y1: pad.t, y2: pad.t + ih, "class": "vc-mark" }, svg);
            mk.lines.forEach(function (text) {
                el("text", { x: right ? mx + 6 : mx - 6, y: pad.t + 11 + 15 * line++, "class": "mc-label vc-label", "text-anchor": right ? "start" : "end" }, svg).textContent = text;
            });
        });

        var pts = function (key) { return rows.map(function (d) { return x(d.year).toFixed(1) + "," + y(d[key]).toFixed(1); }).join(" "); };
        el("polyline", { points: pts("own"), "class": "mc-line vc-line-own" }, svg);
        el("polyline", { points: pts("rent"), "class": "mc-line vc-line-rent" }, svg);
        if (rows.length === 1) {
            el("circle", { cx: x(from), cy: y(rows[0].own), r: 4, "class": "vc-dot-own" }, svg);
            el("circle", { cx: x(from), cy: y(rows[0].rent), r: 4, "class": "vc-dot-rent" }, svg);
        }

        // Hover or drag: a guide line and both figures for that year.
        var guide = el("line", { y1: pad.t, y2: pad.t + ih, "class": "mc-guide", visibility: "hidden" }, svg);
        var dotO = el("circle", { r: 4, "class": "vc-dot-own", visibility: "hidden" }, svg);
        var dotR = el("circle", { r: 4, "class": "vc-dot-rent", visibility: "hidden" }, svg);
        var tip = make("div", undefined, "mc-tip");
        tip.hidden = true;
        box.appendChild(tip);
        var show = function (ev) {
            var at = Math.round((ev.clientX - svg.getBoundingClientRect().left - pad.l) / iw * span);
            var d = rows[Math.max(0, Math.min(rows.length - 1, at))], gx = x(d.year);
            guide.setAttribute("x1", gx); guide.setAttribute("x2", gx);
            dotO.setAttribute("cx", gx); dotO.setAttribute("cy", y(d.own));
            dotR.setAttribute("cx", gx); dotR.setAttribute("cy", y(d.rent));
            [guide, dotO, dotR].forEach(function (e) { e.setAttribute("visibility", "visible"); });
            tip.textContent = "";
            tip.appendChild(make("strong", d.year === 0 ? "Now" : "Year " + d.year));
            [["vc-sw-own", "Buying", d.own], ["vc-sw-rent", "Renting", d.rent]].forEach(function (row) {
                var div = make("div");
                div.appendChild(make("span", undefined, "mcalc-swatch " + row[0]));
                div.appendChild(document.createTextNode(row[1] + " " + money.format(row[2])));
                tip.appendChild(div);
            });
            tip.hidden = false;
            var left = gx + 12;
            if (left + tip.offsetWidth > W) left = gx - 12 - tip.offsetWidth;
            tip.style.left = Math.max(0, left) + "px";
        };
        var hide = function () {
            [guide, dotO, dotR].forEach(function (e) { e.setAttribute("visibility", "hidden"); });
            tip.hidden = true;
        };
        svg.addEventListener("pointermove", show);
        svg.addEventListener("pointerdown", show);
        svg.addEventListener("pointerleave", hide);
    }

    function drawCharts() {
        if (!last) return;
        var o = last.o, res = last.res;
        drawLines(out("wealth"), [res.begin].concat(res.rows).map(function (d) {
            return { year: d.year, own: d.owner, rent: d.renter };
        }), []);

        // The first year with no repayments, and the crossover: one mark when
        // they're the same year.
        var free = res.loan > 0 && o.term < o.years ? o.term + 1 : null, marks = [];
        if (free) marks.push({ year: free, lines: ["Year " + free + ": mortgage repaid"] });
        if (res.crossover && res.crossover > 1) {
            if (res.crossover === free) marks[0].lines.push("Owning now costs less");
            else marks.push({ year: res.crossover, lines: ["Year " + res.crossover + ": owning costs less"] });
        }
        drawLines(out("spend"), res.rows.map(function (d) {
            return { year: d.year, own: d.owning, rent: d.rent };
        }), marks);
    }

    // ---- Events ----

    root.addEventListener("input", update);
    // Money boxes get their commas back when the player leaves them.
    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money") || ev.target.value === "") return;
        ev.target.value = Math.round(num(ev.target)).toLocaleString("en-AU");
        update();
    });
    root.addEventListener("click", function (ev) {
        var btn = ev.target.closest("[data-act]");
        if (!btn) return;
        if (btn.getAttribute("data-act") === "print") { window.print(); return; }
        for (var key in inputs) inputs[key].value = inputs[key].defaultValue;
        update();
    });
    breakdown.addEventListener("toggle", drawYears);

    // A printout has every figure entered and the year-by-year table, however
    // the page was folded.
    var folded = [];
    window.addEventListener("beforeprint", function () {
        folded = Array.prototype.filter.call(root.querySelectorAll("details"), function (d) { return !d.open; });
        folded.forEach(function (d) { d.open = true; });
        drawYears();
    });
    window.addEventListener("afterprint", function () {
        folded.forEach(function (d) { d.open = false; });
        folded = [];
    });

    var box = out("wealth"), width = 0;
    if (window.ResizeObserver) {
        new ResizeObserver(function () {
            if (box.clientWidth !== width) { width = box.clientWidth; drawCharts(); }
        }).observe(box);
    }
    update();
})();
