// The Budget Planner's page (/tools/budget): four steps (Income, Expenses,
// Buckets, Payday plan) over the sums in budget-calc.js, with the Excel file
// from budget-xlsx.js.
//
// The budget is kept in this browser's localStorage ("bp-budget:" and the
// player's id, so someone else signing in on the same browser doesn't see
// it), on this device only: it's never sent to the server, put in the URL,
// or given an input name. "Save on this device" (under Options) turns that
// off ("bp-autosave" = "off") and deletes it, for a shared computer. The only
// things sent are counts (/stats/play: a plan made, a download, a file
// opened) and, if the player chooses, the "How was it?" card's rating and
// comment (/tools/budget/feedback).
//
// Every step is in the page and only shown or hidden, and rows are only ever
// added or removed, never redrawn, so typing never loses its place (or the
// phone's keyboard). Names typed by the player only go in through .value
// and .textContent. The steps don't use the browser's history: htmx's Back
// handling would reload the page; the phone's Back leaves it, and the
// autosave brings the player back to the same step.
(function () {
    "use strict";

    var C = window.BudgetCalc, X = window.BudgetXlsx;
    var root = document.querySelector("[data-budget]");
    if (!C || !X || !root) return;

    var KEY = "bp-budget:" + (root.getAttribute("data-owner") || "0");
    var OFF = "bp-autosave";
    var COLORS = ["bp-c0", "bp-c1", "bp-c2", "bp-c3", "bp-c4", "bp-c5", "bp-c6", "bp-c7"];

    var b = C.empty();   // the budget on screen
    var mine = null;     // the player's own, put aside while the example shows
    var demo = false;    // the example household is showing
    var p = null;        // plan(b), worked out after each change
    var seq = 0;
    var resumeStep = 1;  // where "Carry on" goes
    var counted = {};    // counts already sent from this page

    var $ = function (sel, el) { return (el || root).querySelector(sel); };
    var $$ = function (sel, el) { return Array.prototype.slice.call((el || root).querySelectorAll(sel)); };
    var out = function (name) { return root.querySelector('[data-out="' + name + '"]'); };
    var setText = function (name, s) { var e = out(name); if (e) e.textContent = s; return e; };

    // el makes an element: attrs set attributes, then strings and elements
    // are appended as text and children.
    function el(tag, attrs) {
        var e = document.createElement(tag);
        if (attrs) Object.keys(attrs).forEach(function (k) {
            if (attrs[k] === false || attrs[k] == null) return;
            if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
        });
        for (var i = 2; i < arguments.length; i++) {
            var c = arguments[i];
            if (c == null || c === false) continue;
            e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
        }
        return e;
    }

    var money = C.money;
    var per = function () { return C.perWord(b.pay.cycle); };
    var today = function () { return C.todayISO(); };

    // ---- Keeping it on this device ----------------------------------------

    function store() {
        try { return window.localStorage; } catch (e) { return null; }
    }
    function saving() {
        var s = store();
        try { return !!s && s.getItem(OFF) !== "off"; } catch (e) { return false; }
    }
    function load() {
        var s = store();
        if (!s) return null;
        try {
            var raw = JSON.parse(s.getItem(KEY) || "null");
            return raw && raw.v === 1 && raw.b ? C.normalise(raw.b) : null;
        } catch (e) { return null; }
    }
    function save() {
        clearTimeout(saveTimer);
        if (demo || !saving()) return;
        if (!hasContent(b)) { forget(); return; }
        try { store().setItem(KEY, JSON.stringify({ v: 1, at: new Date().toISOString(), b: b })); } catch (e) { /* full or blocked */ }
    }
    var saveTimer;
    function saveSoon() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 300);
    }
    function forget() {
        var s = store();
        try { if (s) s.removeItem(KEY); } catch (e) { /* blocked */ }
    }
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") save();
    });
    // With saving off, warn before leaving a budget that would be lost.
    window.addEventListener("beforeunload", function (e) {
        if (!demo && !saving() && hasContent(b)) { e.preventDefault(); e.returnValue = ""; }
    });

    function hasContent(x) {
        return x.pay.cents > 0 || x.incomes.length || x.bills.length || x.everyday.length ||
            x.buckets.length || x.savings.cents > 0;
    }

    function count(kind) {
        if (counted[kind]) return;
        counted[kind] = true;
        var body = new URLSearchParams({ kind: kind });
        if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
            fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
        }
    }

    // ---- Rows -----------------------------------------------------------

    var TEMPLATE = { incomes: "bp-row-income", bills: "bp-row-bill", everyday: "bp-row-income", buckets: "bp-row-bucket" };

    function newId() {
        return "n" + (++seq) + Date.now().toString(36).slice(-6);
    }

    function listOf(name) { return b[name]; }

    function find(name, id) {
        var list = listOf(name);
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
    }

    function addRowEl(name, item) {
        var t = document.getElementById(TEMPLATE[name]);
        var row = t.content.firstElementChild.cloneNode(true);
        row.setAttribute("data-id", item.id);
        $('[data-f="label"]', row).value = item.label;
        $('[data-f="cents"]', row).value = C.inputText(item.cents);
        var f = $('[data-f="freq"]', row);
        if (f) f.value = item.freq;
        var due = $('[data-f="due"]', row);
        if (due) due.value = String(item.due || 0);
        var pr = $('[data-f="per"]', row);
        if (pr) pr.value = item.per;
        $('[data-list="' + name + '"]').appendChild(row);
        showDue(row, item);
        return row;
    }

    function showDue(row, item) {
        var d = $("[data-due]", row);
        if (d) d.hidden = !(item.freq === "quarter" || item.freq === "half" || item.freq === "year");
    }

    function drawLists() {
        ["incomes", "bills", "everyday", "buckets"].forEach(function (name) {
            var box = $('[data-list="' + name + '"]');
            while (box.firstChild) box.removeChild(box.firstChild);
            listOf(name).forEach(function (item) { addRowEl(name, item); });
        });
    }

    // The settings that aren't rows.
    function drawSettings() {
        $('[data-k="pay"]').value = C.inputText(b.pay.cents);
        $('[data-k="savings"]').value = C.inputText(b.savings.cents);
        $('[data-k="savingsPer"]').value = b.savings.per;
        $('[data-k="roundUp"]').checked = b.roundUp;
        $('[data-k="next"]').value = C.isoOf(C.rollForward(b.pay.next, b.pay.cycle, today()));
        setSeg("cycle", b.pay.cycle);
        $('[data-k="autosave"]').checked = saving();
    }

    function setSeg(name, v) {
        $$('[data-seg="' + name + '"] button').forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn.getAttribute("data-v") === String(v) ? "true" : "false");
        });
    }

    function drawAll() {
        drawLists();
        drawSettings();
        update();
    }

    // ---- Chips ------------------------------------------------------------

    function drawChips() {
        ["incomes", "bills", "everyday", "buckets"].forEach(function (name) {
            var box = $('[data-chips="' + name + '"]');
            C.CHIPS[name].forEach(function (g) {
                var wrap = box;
                if (g.group) {
                    wrap = el("div", { class: "bp-chip-group" }, el("p", { class: "bp-chip-head" }, g.group));
                    box.appendChild(wrap);
                }
                g.items.forEach(function (it) { wrap.appendChild(chip(name, it)); });
            });
            var own = name === "buckets" ? "+ Your own" : "+ Something else";
            box.appendChild(el("button", { type: "button", class: "bp-chip bp-chip-own", "data-add": name }, own));
        });
        var f = $('[data-chips="forgotten"]');
        C.FORGOTTEN.forEach(function (label) {
            var it = null;
            C.CHIPS.bills.forEach(function (g) { g.items.forEach(function (x) { if (x[0] === label) it = x; }); });
            if (it) f.appendChild(chip("bills", it));
        });
    }

    function chip(name, it) {
        return el("button", {
            type: "button", class: "bp-chip", "data-add": name, "data-label": it[0],
            "data-freq": it[1], "data-due": it[2] || 0
        }, "+ " + it[0]);
    }

    function addFromChip(btn) {
        var name = btn.getAttribute("data-add");
        var label = btn.getAttribute("data-label") || "";
        var freq = btn.getAttribute("data-freq") || (name === "buckets" ? "pay" : "month");
        var item;
        if (listOf(name).length >= C.MAX_ROWS) {
            if (window.showToast) window.showToast("That's as many as one list can hold.", "error");
            return;
        }
        if (name === "buckets") item = { id: newId(), label: label, cents: 0, per: freq === "year" ? "year" : "pay" };
        else {
            item = { id: newId(), label: label, cents: 0, freq: C.FREQ[freq] ? freq : "month" };
            if (name === "bills") item.due = +btn.getAttribute("data-due") || 0;
        }
        listOf(name).push(item);
        var row = addRowEl(name, item);
        (label ? $('[data-f="cents"]', row) : $('[data-f="label"]', row)).focus();
        update();
    }

    // ---- Steps ----------------------------------------------------------

    function go(step, quiet) {
        b.step = step;
        $$("[data-step]").forEach(function (s) { s.hidden = +s.getAttribute("data-step") !== step; });
        $("[data-stepper]").hidden = step === 0;
        $("[data-bar]").hidden = step === 0;
        $("[data-top]").hidden = step === 0 && !hasContent(b);
        $("[data-welcome]").hidden = !(step === 0 && hasContent(b) && !demo);
        $("[data-start]").hidden = step === 0 && hasContent(b) && !demo;
        $$("[data-goto]").forEach(function (btn) {
            var n = +btn.getAttribute("data-goto");
            if (n === step) btn.setAttribute("aria-current", "step"); else btn.removeAttribute("aria-current");
        });
        $('[data-act="next"]').hidden = step === 4;
        if (step === 4 && p && p.incomePerPay > 0 && b.bills.length) count("budget_plan");
        update();
        if (!quiet) {
            var h = $('[data-step="' + step + '"] h1, [data-step="' + step + '"] h2');
            if (h) h.focus({ preventScroll: true });
            var top = root.getBoundingClientRect().top + window.scrollY - 70;
            window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
        }
    }

    // ---- Working it out and showing it --------------------------------------

    function update() {
        p = C.plan(b, { today: today() });
        paint();
        saveSoon();
    }

    function rowOut(name, item, pr) {
        if (name === "buckets") {
            if (!item.cents) return "";
            return item.per === "year" ? money(pr.perPay) + " a " + per() + " · " + money(pr.transfer) + " transfer"
                : money(item.cents * p.pays) + " a year";
        }
        if (!item.cents) return "";
        if (name === "incomes") return "≈ " + money(pr.perPay) + " a " + per();
        return money(pr.perPay) + " a " + per() + (item.freq === "year" ? "" : " · " + money(pr.yearly) + " a year");
    }

    function paint() {
        var w = per();
        // Rows.
        ["incomes", "bills", "everyday"].forEach(function (name) {
            listOf(name).forEach(function (item, i) {
                var row = $('[data-list="' + name + '"] [data-id="' + item.id + '"]');
                if (row) $("[data-o]", row).textContent = rowOut(name, item, p[name][i]);
            });
        });
        b.buckets.forEach(function (item, i) {
            var row = $('[data-list="buckets"] [data-id="' + item.id + '"]');
            if (!row) return;
            $("[data-o]", row).textContent = rowOut("buckets", item, p.buckets[i + 2]);
            $("[data-dot]", row).className = "bp-dot " + COLORS[(i + 2) % COLORS.length];
        });

        // Step 1.
        setText("incomeYear", p.incomePerPay > 0 ? "That’s " + money(p.incomePerPay) + " a " + w +
            (b.incomes.length ? " in all, " : ", ") + money(p.incomeYearly) + " a year." : "");

        // Step 2.
        setText("billsTotal", b.bills.length ? "Bills: " + money(p.billsYearly - (p.everydayInBills ? p.everydayYearly : 0)) +
            " a year, so " + money(p.bills.reduce(function (s, r) { return s + r.perPay; }, 0)) + " a " + w + "." : "");
        setText("everydayTotal", b.everyday.length ? "Everyday spending: " + money(p.everydayYearly) + " a year, so " +
            money(p.everyday.reduce(function (s, r) { return s + r.perPay; }, 0)) + " a " + w + "." : "");
        if (p.everydayInBills) setText("everydayHint", "Paid by card as you go: groceries, fuel, eating out. In this plan it comes from your Bills account too.");
        var used = {};
        b.bills.forEach(function (r) { used[r.label.toLowerCase()] = true; });
        var left = 0;
        $$('[data-chips="forgotten"] .bp-chip').forEach(function (c) {
            var u = !!used[c.getAttribute("data-label").toLowerCase()];
            c.hidden = u;
            if (!u) left++;
        });
        $("[data-forgotten]").hidden = !b.bills.length || !left;
        $$(".bp-chip[data-label]").forEach(function (c) {
            var list = c.getAttribute("data-add");
            var on = listOf(list).some(function (r) { return r.label.toLowerCase() === c.getAttribute("data-label").toLowerCase(); });
            c.classList.toggle("bp-chip-used", on);
        });

        // Step 3.
        var bills = p.buckets[0], sav = p.buckets[1];
        setText("billsTransfer", money(bills.transfer) + " a " + w);
        setText("billsNote", bills.perPay ? "Covers " + money(p.billsYearly) + " of bills a year (" + money(bills.perPay) +
            " a " + w + (bills.transfer !== bills.perPay ? ", rounded up" : "") + ")." : "Add your bills in step 2.");
        setText("savingsTransfer", money(sav.transfer) + " a " + w);
        setText("savingsNote", !b.savings.cents ? "" : b.savings.per === "year"
            ? money(sav.perPay) + " a " + w + " for " + money(b.savings.cents) + " a year."
            : money(b.savings.cents * p.pays) + " a year.");
        setText("living", money(p.living) + " a " + w);
        var livingNote = !p.incomePerPay ? "Add your pay in step 1." : p.everydayPerPay > 0
            ? money(p.everydayPerPay) + " of it is for your everyday spending, leaving " + money(p.free) + " free to spend each " + w + "."
            : "What’s left each " + w + " for day-to-day spending and fun.";
        setText("livingNote", livingNote);
        var meter = $("[data-meter-spoken]");
        meter.style.width = p.living > 0 ? Math.min(100, Math.round(100 * p.everydayPerPay / p.living)) + "%" : "100%";
        $("[data-meter]").hidden = !(p.everydayPerPay > 0);
        $("[data-living]").classList.toggle("bp-living-short", p.living < 0 || p.free < 0);
        var over = out("over");
        var overText = p.over ? "Your buckets add up to " + money(p.over) + " more than your pay each " + w +
            ". Lower your savings or a bucket, or look again at your bills."
            : p.free < 0 && p.everydayPerPay > 0 ? "Your everyday spending is " + money(-p.free) + " a " + w +
            " more than your living money. Lower a bucket, or look again at what you spend." : "";
        over.textContent = overText;
        over.hidden = !overText;

        // Step 4.
        paintPlan();

        // The bar.
        var bar = b.step === 1 ? (p.incomePerPay ? "Pay " + money(p.incomePerPay) + " a " + w : "")
            : b.step === 2 || b.step === 3 ? "Bills " + money(bills.perPay) + " a " + w + " · Left " + money(p.living)
            : b.step === 4 ? (p.over ? "Over by " + money(p.over) : "Living money " + money(p.living)) : "";
        setText("bar", bar);
        $('[data-out="bar"]').classList.toggle("bp-bar-over", p.living < 0);

        setText("saved", demo ? "Example only: not saved" : saving() ? "Saved on this device" : "Not saved: saving is off");
        setText("keepNote", saving()
            ? "It’s saved in this browser on this device. To keep a copy, or carry on another day on another device, download it."
            : "Saving on this device is off, so this budget goes when you leave the page. Download it to keep it.");
    }

    function joinAnd(xs) {
        return xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1];
    }

    function bucketName(k, i) {
        return i === 0 ? "Bills" : i === 1 ? "Savings" : (k.label || "a bucket");
    }

    function paintPlan() {
        var w = per();
        var moves = p.buckets.filter(function (k) { return k.transfer > 0; });
        var lead = out("planLead");
        while (lead.firstChild) lead.removeChild(lead.firstChild);
        if (!p.incomePerPay) {
            lead.textContent = "Add your pay in step 1, and your bills in step 2, to see your plan.";
        } else {
            lead.appendChild(document.createTextNode("When "));
            lead.appendChild(el("strong", null, money(p.incomePerPay)));
            lead.appendChild(document.createTextNode(" lands each " + w + (moves.length ? ", move " : ", ")));
            moves.forEach(function (k, j) {
                var i = p.buckets.indexOf(k);
                if (j) lead.appendChild(document.createTextNode(j === moves.length - 1 ? " and " : ", "));
                lead.appendChild(el("strong", null, money(k.transfer)));
                lead.appendChild(document.createTextNode(" to " + bucketName(k, i)));
            });
            lead.appendChild(document.createTextNode(moves.length ? ". Keep " : "keep "));
            lead.appendChild(el("strong", null, money(Math.max(0, p.living))));
            lead.appendChild(document.createTextNode(" for living."));
        }

        // The split bar: each transfer's share of the pay, then living money.
        var split = $("[data-split]");
        while (split.firstChild) split.removeChild(split.firstChild);
        var total = Math.max(p.incomePerPay, p.allocated);
        if (total > 0) {
            p.buckets.forEach(function (k, i) {
                if (k.transfer > 0) split.appendChild(el("span", { class: COLORS[i % COLORS.length], style: "flex-grow:" + k.transfer }));
            });
            if (p.living > 0) split.appendChild(el("span", { class: "bp-cl", style: "flex-grow:" + p.living }));
        }
        split.hidden = total <= 0;

        // The transfers, one per account.
        var ul = $("[data-transfers]");
        while (ul.firstChild) ul.removeChild(ul.firstChild);
        p.buckets.forEach(function (k, i) {
            if (i > 1 && !k.transfer) return;
            ul.appendChild(el("li", null, el("span", { class: "bp-dot " + COLORS[i % COLORS.length] }),
                el("span", { class: "bp-t-name" }, i === 0 ? "Bills account" : bucketName(k, i)),
                el("span", { class: "bp-t-amt" }, money(k.transfer))));
        });
        var liv = el("li", { class: "bp-t-living" }, el("span", { class: "bp-dot bp-cl" }),
            el("span", { class: "bp-t-name" }, "Keep in your everyday account",
                p.everydayPerPay > 0 && p.living > 0 ? el("small", null, money(p.everydayPerPay) + " for everyday spending · " +
                    money(Math.max(0, p.free)) + " free to spend") : null),
            el("span", { class: "bp-t-amt" }, money(p.living)));
        ul.appendChild(liv);
        var po = out("planOver");
        po.textContent = out("over").textContent;
        po.hidden = !po.textContent;

        // The head start.
        var h = p.head;
        setText("head", h.cents ? money(h.cents) : "None needed");
        var causes = h.causes.map(function (c) {
            return (c.label || "a bill") + " (" + money(c.cents) + ")";
        });
        var lowMonth = C.MONTHS[C.fromDay(C.dayNumber(h.lowDay)).m - 1];
        setText("headWhy", !p.bills.length ? "Add your bills in step 2 to see whether you need one."
            : h.cents ? "Put this in your Bills account before your first payday" +
                (causes.length ? ", so it’s ready for " + joinAnd(causes) + (causes.length === 1 ? ", which comes" : ", which come") + " before your transfers have built up enough." : ".")
            : "Your transfers build up before each bill is due, so your Bills account doesn’t need a head start.");
        drawChart(h);
        setText("chartLine", !p.bills.length ? "" : h.cents
            ? "Without a head start, your Bills account would run " + money(-h.low) + " short in " + lowMonth +
              ". With it, it never runs dry: each bar is its lowest point that month."
            : "Each bar is your Bills account’s lowest point that month.");
        $("[data-setup-head]").hidden = !h.cents;
        setText("setupHead", money(h.cents));
        var transfers = p.buckets.filter(function (k) { return k.transfer > 0; }).map(function (k) {
            return money(k.transfer) + " to " + (p.buckets.indexOf(k) === 0 ? "Bills" : bucketName(k, p.buckets.indexOf(k)));
        });
        setText("setupTransfers", transfers.length ? joinAnd(transfers) : "the amounts above");

        // Why it works, with their own biggest once-a-year (or least often) bill.
        var big = null, bi = -1;
        b.bills.forEach(function (r, i) {
            if (!r.cents) return;
            var rank = C.FREQ[r.freq];
            if (!big || rank < C.FREQ[big.freq] || (rank === C.FREQ[big.freq] && p.bills[i].yearly > p.bills[bi].yearly)) { big = r; bi = i; }
        });
        $("[data-why-card]").hidden = !big;
        if (big) {
            var name = big.label ? big.label.charAt(0).toLowerCase() + big.label.slice(1) : "bill";
            if (/^[A-Z]{2}/.test(big.label)) name = big.label; // keep "AGL" as typed
            var often = { week: "a week", fortnight: "a fortnight", month: "a month", quarter: "a quarter", half: "every 6 months", year: "a year" }[big.freq];
            setText("why", "Your " + name + " is " + money(big.cents) + " " + often + ". You’ll put " +
                money(p.bills[bi].perPay) + " aside each " + w + ", so when the " + money(big.cents) +
                " bill comes, the money is already there. Every bill works the same way: the Bills account fills up a little each payday, and empties when a bill is paid.");
        }

        drawYear();
    }

    // drawChart draws the Bills account's lowest point in each of the 12
    // months as bars, the lowest month marked.
    function drawChart(h) {
        var box = $("[data-chart]");
        while (box.firstChild) box.removeChild(box.firstChild);
        if (!p.bills.length) return;
        var NS = "http://www.w3.org/2000/svg";
        var W = 360, H = 150, top = 14, base = 124;
        var max = Math.max.apply(null, h.months.map(function (m) { return m.low; }).concat([1]));
        var lowest = Math.min.apply(null, h.months.map(function (m) { return m.low; }));
        var svg = document.createElementNS(NS, "svg");
        svg.setAttribute("viewBox", "0 0 " + W + " " + H);
        svg.setAttribute("role", "img");
        var lowAt = h.months.findIndex(function (m) { return m.low === lowest; });
        svg.setAttribute("aria-label", "Your Bills account's lowest point each month, with the head start. The lowest is " +
            money(lowest) + " in " + C.MONTHS[h.months[lowAt].m - 1] + ".");
        var step = W / 12;
        h.months.forEach(function (m, i) {
            var bh = Math.max(2, Math.round((base - top) * m.low / max));
            var r = document.createElementNS(NS, "rect");
            r.setAttribute("x", (i * step + step * 0.18).toFixed(1));
            r.setAttribute("y", base - bh);
            r.setAttribute("width", (step * 0.64).toFixed(1));
            r.setAttribute("height", bh);
            r.setAttribute("rx", 3);
            r.setAttribute("class", i === lowAt ? "bp-bar-low" : "bp-bar-m");
            svg.appendChild(r);
            var t = document.createElementNS(NS, "text");
            t.setAttribute("x", (i * step + step / 2).toFixed(1));
            t.setAttribute("y", H - 8);
            t.setAttribute("text-anchor", "middle");
            t.setAttribute("class", "bp-axis");
            t.textContent = C.MONTHS[m.m - 1].slice(0, 3);
            svg.appendChild(t);
        });
        var line = document.createElementNS(NS, "line");
        line.setAttribute("x1", 0); line.setAttribute("x2", W);
        line.setAttribute("y1", base); line.setAttribute("y2", base);
        line.setAttribute("class", "bp-base");
        svg.appendChild(line);
        box.appendChild(svg);
    }

    // drawYear is the folded table of every expense: how often, a year,
    // each payday.
    function drawYear() {
        var box = $("[data-year]");
        while (box.firstChild) box.removeChild(box.firstChild);
        var w = per();
        var table = function (title, rows, pr, totalYear, totalPay) {
            if (!rows.length) return;
            var tb = el("tbody");
            rows.forEach(function (r, i) {
                tb.appendChild(el("tr", null, el("th", { scope: "row" }, r.label || "(no name)"),
                    el("td", null, money(r.cents, true) + " " + C.FREQ_LABEL[r.freq].toLowerCase()),
                    el("td", null, money(pr[i].yearly, true)), el("td", null, money(pr[i].perPay, true))));
            });
            box.appendChild(el("table", { class: "bp-table" },
                el("caption", null, title),
                el("thead", null, el("tr", null, el("th", { scope: "col" }, ""), el("th", { scope: "col" }, "Amount"),
                    el("th", { scope: "col" }, "A year"), el("th", { scope: "col" }, "Each " + w))),
                tb,
                el("tfoot", null, el("tr", null, el("th", { scope: "row" }, "Total"), el("td"),
                    el("td", null, money(totalYear, true)), el("td", null, money(totalPay, true))))));
        };
        var sum = function (rows, k) { return rows.reduce(function (s, r) { return s + r[k]; }, 0); };
        table("Bills", b.bills, p.bills, sum(p.bills, "yearly"), sum(p.bills, "perPay"));
        table("Everyday spending", b.everyday, p.everyday, sum(p.everyday, "yearly"), sum(p.everyday, "perPay"));
        if (!box.firstChild) box.appendChild(el("p", { class: "bp-hint" }, "Add your expenses in step 2."));
    }

    // ---- Printing -----------------------------------------------------------

    // fillPrint writes Rob's four sections for the printout: Income,
    // Expenses, Buckets and the Payday transfer plan.
    function fillPrint() {
        var box = $("[data-print]");
        while (box.firstChild) box.removeChild(box.firstChild);
        var w = per();
        var d = C.fromDay(C.dayNumber(today()));
        // el() takes children as arguments, so lists of cells go in one by one.
        var tr = function (cells) { var r = el("tr"); cells.forEach(function (c) { r.appendChild(c); }); return r; };
        var rowsTable = function (head, rows) {
            var t = el("table", { class: "bp-table" });
            t.appendChild(el("thead", null, tr(head.map(function (c) { return el("th", { scope: "col" }, c); }))));
            var tb = el("tbody");
            rows.forEach(function (r) {
                tb.appendChild(tr(r.map(function (c, i) { return i ? el("td", null, c) : el("th", { scope: "row" }, c); })));
            });
            t.appendChild(tb);
            return t;
        };
        box.appendChild(el("h1", null, "My budget"));
        box.appendChild(el("p", null, "Made with The Investor Project’s Budget Planner on " + d.d + " " + C.MONTHS[d.m - 1] + " " + d.y + "."));

        box.appendChild(el("h2", null, "1. Income"));
        var inc = [["Paid", C.FREQ_LABEL[b.pay.cycle]], ["Take-home pay each payday", money(b.pay.cents, true)]];
        b.incomes.forEach(function (r, i) {
            inc.push([r.label || "Other income", money(r.cents, true) + " " + C.FREQ_LABEL[r.freq].toLowerCase() + " (" + money(p.incomes[i].perPay, true) + " a " + w + ")"]);
        });
        inc.push(["All take-home pay each payday", money(p.incomePerPay, true)], ["All take-home pay a year", money(p.incomeYearly, true)]);
        box.appendChild(rowsTable(["", ""], inc));

        box.appendChild(el("h2", null, "2. Expenses"));
        var exp = function (title, rows, pr) {
            if (!rows.length) return;
            var list = rows.map(function (r, i) {
                var due = r.due ? " (next due " + C.MONTHS[r.due - 1] + ")" : "";
                return [r.label || "(no name)", money(r.cents, true) + " " + C.FREQ_LABEL[r.freq].toLowerCase() + due,
                    money(pr[i].yearly, true), money(pr[i].perPay, true)];
            });
            var sy = pr.reduce(function (s, x) { return s + x.yearly; }, 0), sp = pr.reduce(function (s, x) { return s + x.perPay; }, 0);
            list.push(["Total", "", money(sy, true), money(sp, true)]);
            box.appendChild(el("h3", null, title));
            box.appendChild(rowsTable(["", "Amount", "A year", "Each " + w], list));
        };
        exp("Bills", b.bills, p.bills);
        exp("Everyday spending", b.everyday, p.everyday);

        box.appendChild(el("h2", null, "3. Buckets"));
        var bk = p.buckets.map(function (k, i) { return [bucketName(k, i), money(k.transfer, true)]; });
        bk.push(["Living money (what’s left)", money(p.living, true)]);
        if (p.everydayPerPay > 0) bk.push([" of which everyday spending", money(p.everydayPerPay, true)], [" free to spend", money(p.free, true)]);
        box.appendChild(rowsTable(["", "Each " + w], bk));
        if (p.over) box.appendChild(el("p", null, out("over").textContent));

        box.appendChild(el("h2", null, "4. Payday transfer plan"));
        var ol = el("ol");
        p.buckets.forEach(function (k, i) {
            if (k.transfer > 0) ol.appendChild(el("li", null, "Move " + money(k.transfer) + " to " + (i === 0 ? "your Bills account" : bucketName(k, i)) + "."));
        });
        ol.appendChild(el("li", null, "Keep " + money(p.living) + " in your everyday account for living."));
        box.appendChild(el("p", null, "Every " + w + ", the day after your pay lands:"));
        box.appendChild(ol);
        if (p.head.cents) {
            // headWhy is "Put this in your Bills account before your first
            // payday" and either "." or ", so it's ready for …".
            var why = out("headWhy").textContent.replace(/^Put this in your Bills account before your first payday/, "");
            box.appendChild(el("p", null, "Head start: put " + money(p.head.cents) + " in your Bills account before your first payday" + why));
        }
        // The statement ASIC's relief requires, word for word as calc-important.
        box.appendChild(el("p", { class: "bp-print-small" }, "Important: This calculator is not intended to be relied on for the purposes of making a decision about a financial product. Before you make a financial decision, consider getting advice from a licensed financial adviser (the holder of an Australian financial services licence)."));
        box.appendChild(el("p", { class: "bp-print-small" }, "It is general in nature only and does not constitute personal financial advice. It doesn’t take your objectives, financial situation or needs into account."));
    }
    window.addEventListener("beforeprint", function () { if (p) fillPrint(); });

    // ---- The Excel file ---------------------------------------------------

    function download() {
        var bytes = X.write(b, p, { today: today() });
        var name = "budget-" + today() + ".xlsx";
        var blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        count("budget_xlsx");
        if (window.appSaveFile) { window.appSaveFile(name, blob); return; }
        var url = URL.createObjectURL(blob);
        var a = el("a", { href: url, download: name, hidden: true });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    }

    var ERRORS = {
        notzip: "This doesn’t look like an Excel file. Choose the budget you downloaded from here.",
        notbudget: "This doesn’t look like a budget from the planner. Choose the file you downloaded from here.",
        encrypted: "This file has a password, so the planner can’t open it. Save a copy without one and try again.",
        nodeflate: "This file was saved by another app, and this browser is too old to open it. Update your browser, or open the file you downloaded from here.",
        toobig: "This file is too big to be a budget from the planner."
    };

    function openFile(file) {
        if (!file) return;
        if (file.size > X.MAX_FILE) { window.showToast(ERRORS.toobig, "error"); return; }
        file.arrayBuffer().then(function (buf) {
            return X.read(new Uint8Array(buf));
        }).then(function (r) {
            var c = r.counts;
            var parts = [];
            var n = function (k, one, many) { if (c[k]) parts.push(c[k] + " " + (c[k] === 1 ? one : many)); };
            n("bills", "bill", "bills");
            n("everyday", "everyday item", "everyday items");
            n("incomes", "other income", "other incomes");
            n("buckets", "bucket", "buckets");
            var msg = "Found " + (parts.length ? joinAnd(parts) : "your pay") + ". " +
                (hasContent(demo ? mine || C.empty() : b) ? "Replace the budget on this device with it?" : "Open it?");
            return window.askConfirm(msg, null, "Open it").then(function (yes) {
                if (!yes) return;
                demo = false;
                mine = null;
                $("[data-demo-banner]").hidden = true;
                b = r.budget;
                drawAll();
                save();
                count("budget_open");
                go(4);
                if (r.warnings.length) window.showToast(r.warnings.join(" "), "info");
            });
        }).catch(function (e) {
            window.showToast(ERRORS[e && e.code] || ERRORS.notbudget, "error");
        });
    }

    // ---- The example household -------------------------------------------

    function showDemo() {
        if (!demo) mine = b;
        demo = true;
        b = C.normalise(C.DEMO);
        $("[data-demo-banner]").hidden = false;
        drawAll();
        go(1);
    }

    function leaveDemo(keep) {
        demo = false;
        $("[data-demo-banner]").hidden = true;
        if (keep) b.step = b.step || 1;
        else b = mine || C.empty();
        mine = null;
        drawAll();
        save();
        go(keep ? b.step : (hasContent(b) ? b.step || 1 : 0));
    }

    // ---- Feedback -----------------------------------------------------------

    function sendFeedback(btn) {
        var card = $("[data-feedback]");
        var on = $('[data-seg="rating"] [aria-pressed="true"]', card);
        if (!on) { window.showToast("Choose a number from 1 to 5 first.", "error"); return; }
        var csrf = "";
        try { csrf = JSON.parse(document.body.getAttribute("hx-headers:inherited") || "{}")["X-CSRF-Token"] || ""; } catch (e) { /* none */ }
        btn.disabled = true;
        fetch("/tools/budget/feedback", {
            method: "POST",
            credentials: "same-origin",
            headers: { "X-CSRF-Token": csrf },
            body: new URLSearchParams({ rating: on.getAttribute("data-v"), comment: $("[data-comment]", card).value })
        }).then(function (res) {
            if (!res.ok) throw new Error(res.status);
            while (card.firstChild) card.removeChild(card.firstChild);
            card.appendChild(el("h3", null, "Thank you"));
            card.appendChild(el("p", null, "That helps us make the planner better."));
        }).catch(function () {
            btn.disabled = false;
            window.showToast("Couldn’t send that. Try again in a moment.", "error");
        });
    }

    // ---- Events -----------------------------------------------------------

    function onEdit(e) {
        var t = e.target;
        var row = t.closest("[data-row]");
        if (row) {
            var list = row.parentNode.getAttribute("data-list");
            var item = find(list, row.getAttribute("data-id"));
            var f = t.getAttribute("data-f");
            if (!item || !f) return;
            if (f === "label") item.label = t.value.slice(0, C.MAX_LABEL);
            else if (f === "cents") item.cents = amount(t);
            else if (f === "freq") { item.freq = t.value; showDue(row, item); }
            else if (f === "due") item.due = +t.value || 0;
            else if (f === "per") item.per = t.value === "year" ? "year" : "pay";
            update();
            return;
        }
        var k = t.getAttribute("data-k");
        if (!k) return;
        if (k === "pay") b.pay.cents = amount(t);
        else if (k === "savings") b.savings.cents = amount(t);
        else if (k === "savingsPer") b.savings.per = t.value === "year" ? "year" : "pay";
        else if (k === "roundUp") b.roundUp = t.checked;
        else if (k === "next") { if (!isNaN(C.dayNumber(t.value))) b.pay.next = t.value; }
        else if (k === "autosave") {
            var s = store();
            try {
                if (t.checked) { s.removeItem(OFF); save(); } else { s.setItem(OFF, "off"); forget(); }
            } catch (err) { t.checked = false; }
        }
        update();
    }

    // amount reads a money box: whole cents, or 0 with the box marked when
    // it isn't an amount.
    function amount(input) {
        var c = C.toCents(input.value);
        var bad = isNaN(c);
        input.closest(".bp-field").classList.toggle("bp-bad", bad);
        if (bad) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
        return bad ? 0 : Math.min(c, C.MAX_CENTS);
    }

    root.addEventListener("input", onEdit);
    root.addEventListener("change", function (e) {
        if (e.target.matches("[data-file]")) { openFile(e.target.files[0]); e.target.value = ""; return; }
        if (e.target.tagName === "SELECT" || e.target.type === "checkbox" || e.target.type === "date") onEdit(e);
    });
    // Tidy an amount once the player moves on: "1000.5" becomes "1,000.50".
    root.addEventListener("focusout", function (e) {
        var t = e.target;
        if (!t.matches || !t.matches("[data-money]")) return;
        var c = C.toCents(t.value);
        if (!isNaN(c)) t.value = C.inputText(Math.min(c, C.MAX_CENTS));
    });

    root.addEventListener("click", function (e) {
        var seg = e.target.closest("[data-seg] button");
        if (seg) {
            var group = seg.parentNode.getAttribute("data-seg");
            setSeg(group, seg.getAttribute("data-v"));
            if (group === "cycle") {
                b.pay.cycle = seg.getAttribute("data-v");
                $('[data-k="next"]').value = C.isoOf(C.rollForward(b.pay.next, b.pay.cycle, today()));
                update();
            }
            return;
        }
        var add = e.target.closest("[data-add]");
        if (add) { addFromChip(add); return; }
        var to = e.target.closest("[data-goto]");
        if (to) { go(+to.getAttribute("data-goto")); return; }
        var btn = e.target.closest("[data-act]");
        if (!btn) return;
        var menu = $("[data-menu]");
        if (menu && menu.contains(btn)) menu.open = false;
        switch (btn.getAttribute("data-act")) {
        case "start":
            go(1);
            break;
        case "resume":
            go(resumeStep);
            break;
        case "demo":
            showDemo();
            break;
        case "demo-keep":
            leaveDemo(true);
            break;
        case "demo-leave":
            leaveDemo(false);
            break;
        case "next":
            go(Math.min(4, b.step + 1));
            break;
        case "back":
            go(Math.max(0, b.step - 1));
            break;
        case "del":
            var row = btn.closest("[data-row]");
            var list = row.parentNode.getAttribute("data-list");
            b[list] = listOf(list).filter(function (r) { return r.id !== row.getAttribute("data-id"); });
            row.remove();
            update();
            break;
        case "download":
            download();
            break;
        case "print":
            fillPrint();
            window.print();
            break;
        case "open":
            $("[data-file]").click();
            break;
        case "clear":
            window.askConfirm(demo ? "Clear the example and start your own budget from scratch?"
                : "Clear your budget from this device? You can’t undo this, unless you’ve downloaded it.",
            el("button", { class: "btn-danger" }), "Clear my budget").then(function (yes) {
                if (!yes) return;
                demo = false;
                mine = null;
                $("[data-demo-banner]").hidden = true;
                forget();
                b = C.empty();
                drawAll();
                go(0);
            });
            break;
        case "feedback":
            sendFeedback(btn);
            break;
        }
    });

    // ---- Start ------------------------------------------------------------

    // A saved budget opens where it was left; one left on the start page
    // gets "Welcome back" there.
    drawChips();
    var saved = load();
    if (saved && hasContent(saved)) {
        b = saved;
        resumeStep = saved.step || 1;
        drawAll();
        go(saved.step, true);
    } else {
        drawAll();
        go(0, true);
    }
})();
