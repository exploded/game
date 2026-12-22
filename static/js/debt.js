// Debt Payoff Calculator (/tools/debt): our own page for a common way of
// clearing several debts. Everything happens here in the browser: nothing
// typed is sent anywhere or saved, on this device or off it.
//
// The sums, month by month, for every debt that still has a balance:
// - interest = balance x yearly rate / 12, rounded to the cent;
// - its repayment is paid, or the balance plus interest if that's less;
// - what's left of the month's total (the repayments entered plus the extra)
//   goes to the first unpaid debt in the chosen order, up to what it owes,
//   and anything left after that to the next one;
// - new balance = balance + interest - payment, so a repayment under the
//   interest lets the debt grow.
// The month's total never falls: when a debt is cleared its repayment moves
// to the next debt. The order is set once, from the starting figures.
// "Repayments only" (strategy "none") is the same sums with nothing moved:
// each debt gets its own repayment until it's gone, and no extra.
//
// Money is whole cents and a rate is whole thousandths of a percent, so each
// month's interest is worked out in whole numbers and rounded half up.
(function () {
    "use strict";

    var MAX_DEBTS = 10;
    var MAX_MONTHS = 600;   // 50 years, the mortgage calculator's limit
    var RATE_DIV = 1200000; // thousandths of a percent a year, to a fraction a month

    // monthInterest is one month's interest in cents on a balance in cents.
    function monthInterest(bal, rate) {
        return Math.floor((bal * rate + RATE_DIV / 2) / RATE_DIV);
    }

    // payOrder lists the debts' indexes, first to be cleared first. Equal
    // balances go higher rate first, equal rates lower balance first, and
    // after that the order entered.
    function payOrder(debts, strategy) {
        var idx = debts.map(function (_, i) { return i; });
        if (strategy === "balance") {
            idx.sort(function (a, b) { return debts[a].bal - debts[b].bal || debts[b].rate - debts[a].rate || a - b; });
        } else if (strategy === "rate") {
            idx.sort(function (a, b) { return debts[b].rate - debts[a].rate || debts[a].bal - debts[b].bal || a - b; });
        }
        return idx;
    }

    // plan runs the months. debts is [{ bal, rate, pay }] (cents, thousandths
    // of a percent a year, cents a month); extra is cents a month on top of
    // the repayments; strategy is "balance", "rate", "entered" or "none";
    // inflation is a fraction a year, for the today's-dollars interest.
    //
    // It returns months (null when the debts aren't cleared in MAX_MONTHS),
    // the interest in cents, the same in today's dollars, each debt in
    // pay-off order (its index, the month it's cleared, its interest and its
    // first payment), the total owing at the start and after each month, and
    // each month's payment to each debt (by index).
    function plan(debts, extra, strategy, inflation) {
        var roll = strategy !== "none";
        var order = payOrder(debts, strategy);
        var n = debts.length, i, k;
        var bal = [], interest = [], paidAt = [], budget = roll ? extra : 0, owing = 0;
        for (i = 0; i < n; i++) {
            bal.push(debts[i].bal);
            interest.push(0);
            paidAt.push(debts[i].bal > 0 ? null : 0);
            budget += debts[i].pay;
            owing += debts[i].bal;
        }

        var totals = [owing], rows = [], months = owing === 0 ? 0 : null, today = 0;
        for (var m = 1; m <= MAX_MONTHS && months === null; m++) {
            var due = [], pays = [], base = 0;
            for (i = 0; i < n; i++) {
                due.push(bal[i] > 0 ? monthInterest(bal[i], debts[i].rate) : 0);
                pays.push(bal[i] > 0 ? Math.min(bal[i] + due[i], debts[i].pay) : 0);
                base += pays[i];
            }
            var spare = roll ? Math.max(0, budget - base) : 0;
            for (k = 0; k < n && spare > 0; k++) {
                i = order[k];
                if (bal[i] <= 0) continue;
                var give = Math.min(spare, bal[i] + due[i] - pays[i]);
                pays[i] += give;
                spare -= give;
            }

            var charged = 0;
            owing = 0;
            for (i = 0; i < n; i++) {
                if (bal[i] <= 0) continue;
                bal[i] += due[i] - pays[i];
                interest[i] += due[i];
                charged += due[i];
                owing += bal[i];
                if (bal[i] === 0) paidAt[i] = m;
            }
            today += charged / Math.pow(1 + (inflation || 0), m / 12);
            rows.push({ pays: pays, owing: owing });
            totals.push(owing);
            if (owing === 0) months = m;
        }

        var total = 0;
        for (i = 0; i < n; i++) total += interest[i];
        return {
            months: months,
            interest: total,
            interestToday: today,
            debts: order.map(function (j) {
                return { index: j, months: paidAt[j], interest: interest[j], first: rows.length ? rows[0].pays[j] : 0 };
            }),
            totals: totals,
            rows: rows
        };
    }

    // payoffMonth is the month a count of monthly payments ends in, the first
    // payment being next month's.
    function payoffMonth(months, today) {
        return new Date(today.getFullYear(), today.getMonth() + months, 1);
    }

    function timeText(months) {
        if (months <= 0) return "–";
        var y = Math.floor(months / 12), m = months % 12;
        var parts = [];
        if (y) parts.push(y + (y === 1 ? " year" : " years"));
        if (m) parts.push(m + (m === 1 ? " month" : " months"));
        return parts.join(" ");
    }

    if (typeof module !== "undefined") {
        module.exports = {
            MAX_DEBTS: MAX_DEBTS, MAX_MONTHS: MAX_MONTHS,
            monthInterest: monthInterest, payOrder: payOrder, plan: plan,
            payoffMonth: payoffMonth, timeText: timeText
        };
        return;
    }

    var root = document.querySelector("[data-dcalc]");
    if (!root) return;

    // The debts the page opens with: name, balance, rate, repayment. The
    // "Assumptions" list in debt.html names the same figures.
    var EXAMPLE = [
        ["Credit card", "9,500", "20.99", "240"],
        ["Car loan", "14,000", "8.50", "350"],
        ["Personal loan", "6,000", "13.50", "180"],
        ["Buy now, pay later", "900", "0", "100"]
    ];
    var NEVER = "Not within 50 years";

    var money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
    var money2 = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
    var monthLong = new Intl.DateTimeFormat("en-AU", { month: "long", year: "numeric" });
    var monthShort = new Intl.DateTimeFormat("en-AU", { month: "short", year: "numeric" });
    var $ = function (sel) { return root.querySelector(sel); };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var list = $("[data-list]");
    var rowTpl = document.getElementById("dc-row");
    var addBtn = $('[data-act="add"]');
    var monthsBox = $("[data-months]");
    var chartEl = out("chart");
    var last = null;

    var dollars = function (cents) { return money.format(cents / 100); };
    // exact keeps the cents when there are any: a payment, not a rounded total.
    var exact = function (cents) { return (cents % 100 ? money2 : money).format(cents / 100); };
    var rowEls = function () { return Array.prototype.slice.call(list.children); };
    var field = function (row, name) { return row.querySelector('[data-f="' + name + '"]'); };
    var make = function (tag, text, cls) {
        var e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        if (cls) e.className = cls;
        return e;
    };

    function num(el) {
        var s = el.value.replace(/[^0-9.]/g, "");
        return s === "" ? NaN : parseFloat(s);
    }

    function addRow(values) {
        var row = rowTpl.content.firstElementChild.cloneNode(true);
        if (values) {
            ["label", "bal", "rate", "pay"].forEach(function (name, i) { field(row, name).value = values[i]; });
        }
        list.appendChild(row);
        return row;
    }

    // syncRows keeps the buttons right for where each row now sits.
    function syncRows() {
        var rows = rowEls();
        rows.forEach(function (row, i) {
            row.querySelector('[data-act="up"]').disabled = i === 0;
            row.querySelector('[data-act="down"]').disabled = i === rows.length - 1;
            field(row, "label").placeholder = "Debt " + (i + 1);
        });
        addBtn.hidden = rows.length >= MAX_DEBTS;
    }

    // read takes the debts from the rows. A row with no balance is left out;
    // one with a balance but no rate or repayment is left out and says so.
    function read() {
        var debts = [], names = [], err = "";
        rowEls().forEach(function (row, i) {
            var bal = num(field(row, "bal")), rate = num(field(row, "rate")), pay = num(field(row, "pay"));
            var name = field(row, "label").value.trim() || "Debt " + (i + 1);
            var note = row.querySelector("[data-o]"), text = "";
            if (bal > 0) {
                if (isNaN(rate) || isNaN(pay)) {
                    text = "Add the interest rate (0 if there’s none) and the monthly repayment to include this debt.";
                } else if (bal > 10000000) {
                    err = "Enter balances of $10,000,000 or less.";
                } else if (rate > 100) {
                    err = "Enter interest rates between 0% and 100%.";
                } else if (pay > 1000000) {
                    err = "Enter repayments of $1,000,000 a month or less.";
                } else {
                    var d = { bal: Math.round(bal * 100), rate: Math.round(rate * 1000), pay: Math.round(pay * 100) };
                    var due = monthInterest(d.bal, d.rate);
                    if (due > 0 && d.pay <= due) {
                        text = "This repayment doesn’t get ahead of the interest (" + money2.format(due / 100) + " in the first month), so on its own this debt wouldn’t shrink.";
                    }
                    debts.push(d);
                    names.push(name);
                }
            }
            note.textContent = text;
            note.hidden = !text;
        });

        var extra = num($('[data-dc="extra"]'));
        if (isNaN(extra)) extra = 0;
        var inflation = num($('[data-dc="inflation"]'));
        if (!err) {
            if (!debts.length) err = "Enter at least one debt with a balance, an interest rate and a monthly repayment.";
            else if (extra > 1000000) err = "Enter an extra amount of $1,000,000 a month or less.";
            else if (!(inflation >= 0 && inflation <= 20)) err = "Enter inflation between 0% and 20%.";
        }
        return {
            debts: debts, names: names, extra: Math.round(extra * 100), inflation: inflation / 100,
            strategy: $('[data-dc="order"]:checked').value, err: err
        };
    }

    function update() {
        var input = read();
        var strategy = input.strategy;
        root.classList.toggle("dc-own", strategy === "entered");
        Array.prototype.forEach.call(root.querySelectorAll("[data-order-note]"), function (p) {
            p.hidden = p.getAttribute("data-order-note") !== strategy;
        });

        var errEl = out("error");
        root.classList.toggle("mcalc-invalid", !!input.err);
        errEl.hidden = !input.err;
        errEl.textContent = input.err;
        if (input.err) return;

        var today = new Date();
        var when = function (months, fmt) { return months === null ? NEVER : fmt.format(payoffMonth(months, today)); };
        var res = {};
        ["balance", "rate", "entered", "none"].forEach(function (s) {
            res[s] = plan(input.debts, input.extra, s, input.inflation);
        });
        var chosen = res[strategy], base = res.none, done = chosen.months !== null;

        var repayments = input.debts.reduce(function (sum, d) { return sum + d.pay; }, 0);
        out("repayments").textContent = dollars(repayments);
        out("total").textContent = dollars(repayments + input.extra);

        out("free").textContent = when(chosen.months, monthLong);
        out("free-note").textContent = done
            ? (chosen.months === 0 ? "" : timeText(chosen.months) + " from now, paying " + dollars(repayments + input.extra) + " a month until the last debt is cleared.")
            : "With these figures the debts aren’t cleared within 50 years. Check any repayment marked above, or add an extra amount each month.";
        out("interest").textContent = done ? dollars(chosen.interest) : "–";
        var compare = done && base.months !== null;
        out("saved").textContent = compare ? dollars(Math.max(0, base.interest - chosen.interest)) : "–";
        out("time").textContent = compare ? timeText(base.months - chosen.months) : "–";
        out("base-note").textContent = base.months !== null
            ? "Paying only the repayments you entered: " + dollars(base.interest) + " interest, debt-free by " + when(base.months, monthLong) + "."
            : "Paying only the repayments you entered, these debts wouldn’t be cleared within 50 years.";
        out("today-note").textContent = done
            ? "In today’s dollars, the interest is about " + dollars(chosen.interestToday) +
              (compare ? " and the saving about " + dollars(Math.max(0, base.interestToday - chosen.interestToday)) : "") + "."
            : "";

        Array.prototype.forEach.call(root.querySelectorAll("[data-cmp]"), function (tr) {
            var key = tr.getAttribute("data-cmp"), r = res[key];
            tr.classList.toggle("dc-on", key === strategy);
            var tag = tr.querySelector("[data-cmp-chosen]"); // "Repayments only" is never the choice
            if (tag) tag.hidden = key !== strategy;
            tr.querySelector("[data-cmp-when]").textContent = when(r.months, monthShort);
            tr.querySelector("[data-cmp-interest]").textContent = r.months === null ? "–" : dollars(r.interest);
        });

        var ol = out("order");
        ol.textContent = "";
        chosen.debts.forEach(function (x) {
            var li = make("li");
            var top = make("div", undefined, "dc-order-top");
            top.appendChild(make("span", input.names[x.index], "dc-order-name"));
            top.appendChild(make("span", x.months === null ? NEVER : "Cleared " + when(x.months, monthShort), "dc-order-when"));
            li.appendChild(top);
            var sub = "Start with " + exact(x.first) + " a month";
            if (x.months !== null) sub += " · " + timeText(x.months) + " · " + dollars(x.interest) + " interest";
            li.appendChild(make("p", sub, "dc-order-sub"));
            ol.appendChild(li);
        });

        last = { plan: chosen, base: base, names: input.names, today: today };
        drawChart();
        drawMonths();
    }

    // ---- Chart: inline SVG, redrawn when its box changes width ----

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

    function shortMoney(v) {
        if (v >= 1e6) return "$" + (v / 1e6).toFixed(v % 1e6 ? 1 : 0) + "m";
        if (v >= 1e3) return "$" + (v / 1e3).toFixed(v % 1e3 ? 1 : 0) + "k";
        return "$" + Math.round(v);
    }

    // owingAt reads a plan's total owing, in dollars, after a month: nothing
    // once it's cleared, and its last figure if it never is.
    function owingAt(p, m) {
        var t = p.totals;
        return (m < t.length ? t[m] : p.months === null ? t[t.length - 1] : 0) / 100;
    }

    function drawChart() {
        chartEl.textContent = "";
        if (!last || last.plan.months === null || last.plan.months === 0) return;
        var p = last.plan, b = last.base;
        var W = Math.max(280, chartEl.clientWidth), H = W < 500 ? 220 : 300;
        var pad = { l: 52, r: 14, t: 14, b: 28 };
        var iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
        // Repayments only can run on for decades, or grow without end, so the
        // chart stops at half as long again as the plan and is as tall as the
        // plan's highest point.
        var span = Math.max(p.months, b.months !== null ? b.months : Math.min(MAX_MONTHS, Math.ceil(p.months * 1.5)));
        var m, top = 0;
        for (m = 0; m <= p.months; m++) top = Math.max(top, owingAt(p, m));
        var step = niceStep(top / 4), yMax = Math.ceil(top / step) * step;
        var x = function (mo) { return pad.l + mo / span * iw; };
        var y = function (v) { return pad.t + ih - Math.min(v, yMax) / yMax * ih; };

        var svg = el("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H }, chartEl);
        for (var v = 0; v <= yMax + step / 2; v += step) {
            el("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), "class": "mc-grid" }, svg);
            el("text", { x: pad.l - 8, y: y(v) + 4, "class": "mc-axis", "text-anchor": "end" }, svg).textContent = shortMoney(v);
        }
        var years = span / 12, t;
        if (span <= 24) {
            var mStep = span <= 12 ? 3 : 6;
            for (t = 0; t <= span; t += mStep) {
                el("text", { x: x(t), y: H - 8, "class": "mc-axis", "text-anchor": "middle" }, svg).textContent = t === 0 ? "Now" : t + " mo";
            }
        } else {
            var yStep = years <= 6 ? 1 : years <= 12 ? 2 : years <= 30 ? 5 : 10;
            if (W < 400 && yStep === 1 && years > 4) yStep = 2;
            for (t = 0; t <= years; t += yStep) {
                el("text", { x: x(t * 12), y: H - 8, "class": "mc-axis", "text-anchor": "middle" }, svg).textContent = t === 0 ? "Now" : "Yr " + t;
            }
        }

        var basePts = [], planPts = [];
        for (m = 0; m <= span; m++) {
            basePts.push([x(m), y(owingAt(b, m))]);
            planPts.push([x(m), y(owingAt(p, m))]);
        }
        var pts = function (a) { return a.map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" "); };
        el("polygon", { points: pts(planPts) + " " + pts(basePts.slice().reverse()), "class": "mc-gap" }, svg);
        el("polyline", { points: pts(basePts), "class": "mc-line mc-line-base" }, svg);
        el("polyline", { points: pts(planPts), "class": "mc-line mc-line-extra" }, svg);

        // A dot where each debt is cleared, and a label on the last.
        p.debts.forEach(function (d) {
            if (d.months && d.months < p.months) el("circle", { cx: x(d.months), cy: y(owingAt(p, d.months)), r: 3.5, "class": "mc-dot" }, svg);
        });
        var px = x(p.months), py = y(0);
        el("circle", { cx: px, cy: py, r: 5, "class": "mc-dot" }, svg);
        var right = px < W - pad.r - 80;
        el("text", { x: right ? px + 8 : px - 8, y: py - 10, "class": "mc-label", "text-anchor": right ? "start" : "end" }, svg).textContent = "Debt-free";

        // Hover or drag: a guide line and the two totals for that month.
        var guide = el("line", { y1: pad.t, y2: pad.t + ih, "class": "mc-guide", visibility: "hidden" }, svg);
        var dotB = el("circle", { r: 4, "class": "mc-dot-base", visibility: "hidden" }, svg);
        var dotP = el("circle", { r: 4, "class": "mc-dot-extra", visibility: "hidden" }, svg);
        var tip = make("div", undefined, "mc-tip");
        tip.hidden = true;
        chartEl.appendChild(tip);

        var show = function (ev) {
            var box = svg.getBoundingClientRect();
            var mo = Math.round((ev.clientX - box.left - pad.l) / iw * span);
            mo = Math.max(0, Math.min(span, mo));
            var vb = owingAt(b, mo), vp = owingAt(p, mo);
            var gx = x(mo);
            guide.setAttribute("x1", gx); guide.setAttribute("x2", gx);
            dotB.setAttribute("cx", gx); dotB.setAttribute("cy", y(vb));
            dotP.setAttribute("cx", gx); dotP.setAttribute("cy", y(vp));
            [guide, dotB, dotP].forEach(function (node) { node.setAttribute("visibility", "visible"); });
            tip.textContent = "";
            tip.appendChild(make("strong", mo === 0 ? "Today" : monthShort.format(payoffMonth(mo, last.today))));
            [["mcalc-swatch-extra", "This plan", vp], ["mcalc-swatch-base", "Repayments only", vb]].forEach(function (row) {
                var line = make("div");
                line.appendChild(make("span", undefined, "mcalc-swatch " + row[0]));
                line.appendChild(document.createTextNode(row[1] + " " + money.format(row[2])));
                tip.appendChild(line);
            });
            tip.hidden = false;
            var left = gx + 12;
            if (left + tip.offsetWidth > W) left = gx - 12 - tip.offsetWidth;
            tip.style.left = left + "px";
        };
        var hide = function () {
            [guide, dotB, dotP].forEach(function (node) { node.setAttribute("visibility", "hidden"); });
            tip.hidden = true;
        };
        svg.addEventListener("pointermove", show);
        svg.addEventListener("pointerdown", show);
        svg.addEventListener("pointerleave", hide);
    }

    // ---- Month by month: drawn only while its box is open ----

    function drawMonths() {
        var table = out("months");
        if (!monthsBox.open || !last) return;
        table.textContent = "";
        var p = last.plan;
        var head = make("tr");
        head.appendChild(make("th", "Month"));
        p.debts.forEach(function (d) { head.appendChild(make("th", last.names[d.index])); });
        head.appendChild(make("th", "Still owing"));
        table.appendChild(make("thead")).appendChild(head);
        var body = table.appendChild(make("tbody"));
        p.rows.forEach(function (row, i) {
            var tr = make("tr");
            tr.appendChild(make("th", monthShort.format(payoffMonth(i + 1, last.today))));
            p.debts.forEach(function (d) {
                var paid = row.pays[d.index];
                tr.appendChild(make("td", paid ? money2.format(paid / 100) : "–"));
            });
            tr.appendChild(make("td", money2.format(row.owing / 100)));
            body.appendChild(tr);
        });
        out("months-note").hidden = p.months !== null;
    }

    // ---- Inputs ----

    root.addEventListener("input", update);
    root.addEventListener("change", update);
    // Money boxes get their commas back when the player leaves them.
    root.addEventListener("focusout", function (ev) {
        if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-money")) return;
        var v = num(ev.target);
        if (isNaN(v)) return;
        var cents = Math.round(v * 100) % 100 !== 0;
        ev.target.value = v.toLocaleString("en-AU", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
    });
    root.addEventListener("click", function (ev) {
        var btn = ev.target.closest ? ev.target.closest("[data-act]") : null;
        if (!btn || !root.contains(btn)) return;
        var act = btn.getAttribute("data-act"), row = btn.closest("[data-row]");
        var focus = btn;
        if (act === "add") {
            focus = field(addRow(), "label");
        } else if (act === "del") {
            var next = row.nextElementSibling || row.previousElementSibling;
            list.removeChild(row);
            if (!next) next = addRow();
            focus = field(next, "label");
        } else if (act === "up" && row.previousElementSibling) {
            list.insertBefore(row, row.previousElementSibling);
        } else if (act === "down" && row.nextElementSibling) {
            list.insertBefore(row.nextElementSibling, row);
        } else {
            return;
        }
        syncRows();
        update();
        // Moving a row drops the focus, and the button pressed may now be off.
        if (focus.disabled) focus = row.querySelector(act === "up" ? '[data-act="down"]' : '[data-act="up"]');
        focus.focus();
    });
    monthsBox.addEventListener("toggle", drawMonths);

    var width = 0;
    if (window.ResizeObserver) {
        new ResizeObserver(function () {
            if (chartEl.clientWidth !== width) { width = chartEl.clientWidth; drawChart(); }
        }).observe(chartEl);
    }

    // Always start from the example, so a page restored from history can't
    // show rows whose figures were lost.
    list.textContent = "";
    EXAMPLE.forEach(addRow);
    syncRows();
    update();
})();
