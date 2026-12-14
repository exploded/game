// "Am I being scammed?" (/scams/check). Eight questions, one at a time, from
// #scam-data (ScamCheck in internal/handler/scam.go), then a red, amber or
// green result with the warning signs found and what to do. The answers stay
// in this browser: nothing is saved or sent. /stats/play counts starts and
// finishes, nothing else. The rules are explained in scam.go.
(function () {
    "use strict";

    // assess turns the answers (an option index for each question) and what
    // was already shared (keys of bank.shared) into a result:
    //   signs    the warning signs found, strong ones first
    //   level    "red" for any strong sign or three signs, "amber" for one or
    //            two, "green" for none
    //   affected something has already been paid or shared
    //   urgent   the steps that calls for, most pressing first
    // Being affected never changes the level.
    function assess(bank, answers, shared) {
        var strong = {}, found = {}, tags = {}, order = [];
        bank.signs.forEach(function (s) { order.push(s.key); if (s.strong) strong[s.key] = true; });
        bank.questions.forEach(function (q, i) {
            var o = q.o[answers[i]];
            if (!o) return;
            if (o.sign) found[o.sign] = true;
            if (o.tag) tags[o.tag] = true;
        });
        if (tags.cold && tags.money) found.coldmoney = true;
        var signs = order.filter(function (k) { return found[k]; });
        signs.sort(function (a, b) { return (strong[b] ? 1 : 0) - (strong[a] ? 1 : 0); });
        var strongN = signs.filter(function (k) { return strong[k]; }).length;
        var level = strongN > 0 || signs.length >= 3 ? "red" : signs.length ? "amber" : "green";
        var affected = !!tags.affected, urgent = [];
        if (affected) {
            (shared || []).forEach(function (key) {
                bank.shared.forEach(function (s) {
                    if (s.key !== key) return;
                    s.actions.forEach(function (a) { if (urgent.indexOf(a) < 0) urgent.push(a); });
                });
            });
            if (!urgent.length) urgent = bank.sharedDefault.slice();
            // The bank comes first whenever it's on the list.
            if (urgent.indexOf("bank") > 0) { urgent.splice(urgent.indexOf("bank"), 1); urgent.unshift("bank"); }
        }
        return { level: level, signs: signs, strong: strongN, affected: affected, urgent: urgent };
    }

    if (typeof module !== "undefined") {
        module.exports = { assess: assess };
        return;
    }

    var root = document.querySelector("[data-scam-check]");
    var dataEl = document.getElementById("scam-data");
    if (!root || !dataEl) return;
    var D = JSON.parse(dataEl.textContent);
    var view = root.querySelector("[data-scam-view]");
    var printEl = root.querySelector("[data-scam-print]");
    var QS = D.questions, SIGN = {}, ACTION = {}, SERVICE = {}, LEVEL = {};
    D.signs.forEach(function (s) { SIGN[s.key] = s; });
    D.actions.forEach(function (a) { ACTION[a.key] = a; });
    D.services.forEach(function (s) { SERVICE[s.key] = s; });
    D.levels.forEach(function (l) { LEVEL[l.key] = l; });
    var S;
    function reset() { S = { step: "intro", i: 0, answers: [], shared: {}, res: null, busy: false }; }
    reset();

    function esc(s) {
        return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function letter(i) { return "ABCDEFGHIJ"[i]; }
    function count(kind) {
        var body = new URLSearchParams({ kind: kind });
        if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
            fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
        }
    }
    function affectedOpt() { return (QS[QS.length - 1].o[S.answers[QS.length - 1]] || {}).tag === "affected"; }
    function sharedKeys() { return D.shared.filter(function (s) { return S.shared[s.key]; }).map(function (s) { return s.key; }); }

    // contact is a service's phone number and link.
    function contact(s) {
        var out = "";
        if (s.phone) out += '<a href="tel:' + esc(s.phone.replace(/\s/g, "")) + '">' + esc(s.phone) + '</a>' + (s.hours ? ' <span class="muted">(' + esc(s.hours) + ')</span> ' : " ");
        if (s.url) out += '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "")) + '</a>';
        return out ? '<span class="sc-contact">' + out + '</span>' : "";
    }
    function actionItem(key) {
        var a = ACTION[key], s = a.service && a.service !== "bank" ? SERVICE[a.service] : null;
        return '<li>' + esc(a.text) + (s ? " " + contact(s) : "") + '</li>';
    }
    function servicesHTML() {
        return '<div class="sc-services">' + D.services.map(function (s) {
            return '<div class="sc-service"><h3>' + esc(s.name) + '</h3><p>' + esc(s.what) + '</p>' + (s.url || s.phone ? '<p>' + contact(s) + '</p>' : "") + '</div>';
        }).join("") + '</div>';
    }

    function render() {
        if (S.step === "intro") renderIntro();
        else if (S.step === "q") renderQuestion();
        else if (S.step === "shared") renderShared();
        else renderResult();
        // Move focus to the new step's heading, so a screen reader reads it.
        var h = view.querySelector("[data-focus]");
        if (h && S.step !== "intro") h.focus({ preventScroll: true });
    }

    function renderIntro() {
        view.innerHTML = '<section class="card hero"><div class="eyebrow">Scam check</div><h1>Am I being scammed?</h1>' +
            '<p class="muted">If a call, a message or an offer is worrying you, answer ' + QS.length + ' short questions about it. You\'ll see the warning signs in your answers and what to do next.</p>' +
            '<div class="facts"><span class="fact">2 to 3 minutes</span><span class="fact">No sign-up</span><span class="fact">Your answers stay on this device</span></div>' +
            '<div class="row"><button type="button" class="btn light" data-act="start">Start</button></div></section>' +
            '<section class="card"><h3>Before you start</h3><ul class="sc-list">' + D.limits.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join("") + '</ul>' +
            '<p><b>If you\'ve just sent money or shared banking details, call your bank now</b>, on the number on your card or in your banking app. You can come back to this afterwards.</p></section>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function progress(n, label) {
        return '<div class="progress"><div class="lbl"><span>' + esc(label) + '</span><span>' + n + ' of ' + QS.length + '</span></div>' +
            '<div class="bar"><i style="width:' + Math.round(n / QS.length * 100) + '%"></i></div></div>';
    }

    function renderQuestion() {
        var q = QS[S.i], ans = S.answers[S.i];
        view.innerHTML = '<section class="card">' + progress(S.i + 1, "Question " + (S.i + 1)) +
            '<h2 class="qtext" tabindex="-1" data-focus>' + esc(q.q) + '</h2>' +
            (q.help ? '<p class="muted">' + esc(q.help) + '</p>' : "") +
            '<div class="opts">' + q.o.map(function (o, i) {
                return '<button type="button" class="opt' + (ans === i ? " picked" : "") + '" data-act="ans" data-v="' + i + '"><span class="k">' + letter(i) + '</span><span>' + esc(o.t) + '</span></button>';
            }).join("") + '</div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="back"' + (S.i === 0 ? " disabled" : "") + '>Back</button></div></section>';
    }

    function renderShared() {
        view.innerHTML = '<section class="card">' + progress(QS.length, "Last step") +
            '<h2 class="qtext" tabindex="-1" data-focus>What have you already sent or shared?</h2>' +
            '<p class="muted">Choose every one that applies, then continue. This only decides which steps to show you: we don\'t ask for any details, and nothing is sent to us.</p>' +
            '<div class="opts">' + D.shared.map(function (s) {
                var on = !!S.shared[s.key];
                return '<button type="button" class="opt sc-tick' + (on ? " picked" : "") + '" data-act="share" data-v="' + esc(s.key) + '" aria-pressed="' + on + '"><span class="k">' + (on ? "&#10003;" : "") + '</span><span>' + esc(s.t) + '</span></button>';
            }).join("") + '</div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="back">Back</button><button type="button" class="btn" data-act="done">Continue</button></div></section>';
    }

    function renderResult() {
        var r = S.res, L = LEVEL[r.level];
        var urgent = r.affected ? '<section class="card sc-urgent"><h2>' + (r.level === "green" ? "Because you\'ve already shared something" : "Act now: you\'ve already shared something") + '</h2>' +
            '<p>' + (r.level === "green" ? "If you become worried about who you were dealing with, these steps matter most, and acting quickly helps." : "Acting quickly gives you the best chance of limiting any loss. Do these first.") + '</p>' +
            '<ol class="sc-list">' + r.urgent.map(actionItem).join("") + '</ol></section>' : "";
        var signs = r.signs.length ? '<section class="card"><h2>Warning signs in your answers</h2><ul class="sc-list sc-signs">' +
            r.signs.map(function (k) { return '<li' + (SIGN[k].strong ? ' class="strong"' : "") + '>' + esc(SIGN[k].text) + '</li>'; }).join("") + '</ul></section>' : "";
        var todo = L.actions.filter(function (k) { return r.urgent.indexOf(k) < 0; });
        view.innerHTML =
            '<section class="card sc-result sc-' + esc(L.key) + '"><span class="sc-level">' + esc(L.label) + '</span>' +
            '<h1 tabindex="-1" data-focus>' + esc(L.title) + '</h1><p>' + esc(L.text) + '</p></section>' +
            urgent + signs +
            (todo.length ? '<section class="card"><h2>What to do' + (r.affected ? " next" : " now") + '</h2><ol class="sc-list">' + todo.map(actionItem).join("") + '</ol></section>' : "") +
            '<section class="card"><h2>How to check independently</h2><ul class="sc-list">' + D.verify.map(function (v) { return '<li>' + esc(v) + '</li>'; }).join("") + '</ul></section>' +
            '<section class="card"><h2>Where to get help</h2>' + servicesHTML() + '</section>' +
            '<section class="card"><h3>Being caught by a scam is not a failing</h3><p>Scams are designed by people who do this for a living, and they catch careful people every day. Telling your bank and someone you trust quickly is the most useful thing you can do.</p>' +
            '<ul class="sc-list small muted">' + D.limits.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join("") + '</ul></section>' +
            '<section class="card"><h3>Keep a copy</h3><div class="row"><button type="button" class="btn ghost sc-no-app" data-act="print">Print this checklist</button>' +
            '<a class="btn ghost" href="/scams/training">Learn to spot scams</a></div></section>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="restart">Start again</button></div>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    // The printed checklist, built with textContent only. It carries the
    // result and the steps, not the answers.
    function el(tag, text, cls) {
        var e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        if (cls) e.className = cls;
        return e;
    }
    function list(items, cls) {
        var ul = el("ul", undefined, cls);
        items.forEach(function (t) { ul.appendChild(el("li", t)); });
        return ul;
    }
    function actionText(key) {
        var a = ACTION[key], s = a.service && a.service !== "bank" ? SERVICE[a.service] : null;
        return a.text + (s ? " " + [s.phone, s.url].filter(Boolean).join(", ") : "");
    }
    function fillPrint() {
        if (!printEl) return;
        printEl.textContent = "";
        if (S.step !== "result") {
            printEl.appendChild(el("p", "Finish the questions to print your checklist."));
            return;
        }
        var r = S.res, L = LEVEL[r.level];
        printEl.appendChild(el("h1", "Scam check: " + L.title));
        printEl.appendChild(el("p", "The Investor Project · " + new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" })));
        printEl.appendChild(el("p", L.text));
        if (r.affected) {
            printEl.appendChild(el("h2", "Do these first"));
            printEl.appendChild(list(r.urgent.map(actionText), "sc-boxes"));
        }
        var todo = L.actions.filter(function (k) { return r.urgent.indexOf(k) < 0; });
        if (todo.length) {
            printEl.appendChild(el("h2", "What to do"));
            printEl.appendChild(list(todo.map(actionText), "sc-boxes"));
        }
        if (r.signs.length) {
            printEl.appendChild(el("h2", "Warning signs in my answers"));
            printEl.appendChild(list(r.signs.map(function (k) { return SIGN[k].text; })));
        }
        printEl.appendChild(el("h2", "How to check independently"));
        printEl.appendChild(list(D.verify, "sc-boxes"));
        printEl.appendChild(el("h2", "Where to get help"));
        printEl.appendChild(list(D.services.map(function (s) {
            return s.name + ": " + s.what + " " + [s.phone, s.hours, s.url].filter(Boolean).join(", ");
        })));
        printEl.appendChild(el("p", D.limits.join(" ") + " " + D.disclaimer, "sc-print-small"));
    }
    window.addEventListener("beforeprint", fillPrint);

    function top() { root.scrollIntoView({ block: "start" }); }
    // settle ignores taps for a moment after a step is drawn, so the second
    // tap of a quick double tap can't answer the new question unseen.
    function settle() {
        S.busy = true;
        setTimeout(function () { S.busy = false; }, 350);
    }
    function finish() {
        S.res = assess(D, S.answers, sharedKeys());
        S.step = "result";
        count("scam_check_finish");
    }

    view.addEventListener("click", function (e) {
        var t = e.target.closest("[data-act]");
        if (!t || S.busy) return; // nothing else while an answer moves on
        var v = t.getAttribute("data-v");
        switch (t.getAttribute("data-act")) {
        case "start": S.step = "q"; S.i = 0; count("scam_check_start"); break;
        case "ans":
            S.busy = true;
            S.answers[S.i] = Number(v);
            renderQuestion();
            setTimeout(function () {
                if (S.i + 1 < QS.length) S.i++;
                else if (affectedOpt()) S.step = "shared";
                else { S.shared = {}; finish(); }
                render();
                top();
                settle();
            }, 220);
            return;
        case "share":
            // Redrawn in place, keeping focus on the button that was pressed.
            S.shared[v] = !S.shared[v];
            renderShared();
            var again = view.querySelector('[data-act="share"][data-v="' + v + '"]');
            if (again) again.focus();
            return;
        case "done": finish(); break;
        case "back":
            if (S.step === "shared") { S.step = "q"; S.i = QS.length - 1; }
            else if (S.i > 0) S.i--;
            break;
        case "print": fillPrint(); window.print(); return;
        case "restart": reset(); S.step = "q"; count("scam_check_start"); if (printEl) printEl.textContent = ""; break;
        default: return;
        }
        render();
        top();
        settle();
    });
    render();
})();
