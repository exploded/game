// The Investment Risk Profile (/risk-profile). A general advice warning to
// accept, then seven questions, one at a time, from #risk-data (RiskProfile in
// internal/handler/risk.go), then a suggested
// profile, a check of what a bad year would mean, and the results: what the
// mix has done in dollars, every profile compared and a small calculator.
// The answers stay in this browser: nothing is saved, and they're sent only
// when a member asks for the summary by email, or when a client of
// Consortium's, on their private link (D.client, risk_client.go), sends it
// to Consortium. /stats/play counts starts and
// finishes, nothing else. The scoring rules are explained in risk.go.
(function () {
    "use strict";

    // roundCautious turns an average of answer levels (1 to n) into a level:
    // the range is cut into n equal bands, and a value on a boundary goes to
    // the lower one. Equal bands matter: rounding to the nearest level gives
    // the end levels half a band each, and averages seldom reach the ends, so
    // the first and last profiles became nearly unreachable (v6.0's Defensive
    // came out in 23 of its 9,600 answer sets). Answering every question at
    // one level still gives that level.
    function roundCautious(x, n) {
        return Math.max(1, Math.min(n, Math.ceil((x - 1) * n / (n - 1) - 1e-9)));
    }
    function mean(xs) {
        return xs.length ? xs.reduce(function (s, x) { return s + x; }, 0) / xs.length : 0;
    }
    // capForYears is the highest level whose profile's minimum timeframe fits
    // in years.
    function capForYears(profiles, years) {
        var cap = 1;
        profiles.forEach(function (p, i) { if (p.minYears <= years) cap = Math.max(cap, i + 1); });
        return cap;
    }
    // valueOf is what an answer counts for: the option's V, the question's
    // cautious Unsure for -1, or null for an answer that counts for nothing.
    function valueOf(q, a) {
        if (a === -1) return q.unsure;
        var o = q.o[a];
        return o && !o.skip ? o.v : null;
    }
    function byID(questions, answers, id) {
        for (var i = 0; i < questions.length; i++) {
            if (questions[i].id === id) return valueOf(questions[i], answers[i]);
        }
        return null;
    }
    // score sums up the answers (option indexes, -1 for "still not sure").
    function score(questions, profiles, answers) {
        var tol = [], goal = [], means = [], s = { unsure: [], know: null, years: 0 };
        questions.forEach(function (q, i) {
            var a = answers[i], v = valueOf(q, a);
            if (a === -1) s.unsure.push(q.id);
            if (v === null) return;
            if (q.kind === "tol") tol.push(v);
            else if (q.kind === "goal") goal.push(v);
            else if (q.kind === "know") s.know = v;
            else if (q.kind === "time") s.years = v;
            else if (q.kind === "means") means.push(v);
        });
        var n = profiles.length;
        s.T = mean(tol);
        s.G = mean(goal);
        s.timeCap = capForYears(profiles, s.years);
        s.meansCap = means.length ? Math.min.apply(null, means) : n;
        s.conflicts = [];
        if (s.G - s.T >= 2) s.conflicts.push("goals-falls");
        if (byID(questions, answers, "r04") === 1 && byID(questions, answers, "r05") === 6) s.conflicts.push("protect-max");
        return s;
    }
    // comfort is the level the player's feelings and goals point to. choice
    // settles the goals-falls conflict: "protect" goes with tolerance alone,
    // "grow" meets halfway.
    function comfort(s, n, choice) {
        if (choice === "protect") return roundCautious(s.T, n);
        if (choice === "grow") return roundCautious((s.T + s.G) / 2, n);
        return roundCautious(0.6 * s.T + 0.4 * s.G, n);
    }
    // suggest is the suggested level and what set it: comfort, or the
    // timeframe or means cap when one is lower. It adds the cap's conflict.
    function suggest(s, n, choice) {
        var c = comfort(s, n, choice), level = Math.min(c, s.timeCap, s.meansCap);
        var by = level === c ? "comfort" : level === s.timeCap ? "time" : "means";
        var conflicts = s.conflicts.slice();
        if (by === "time") conflicts.push("time-cap");
        if (by === "means") conflicts.push("means-cap");
        return { level: level, comfort: c, by: by, conflicts: conflicts };
    }
    function stepDown(level) { return Math.max(1, level - 1); }
    // yrs is a number of years in words: "1 year", "4 years".
    function yrs(n) { return n + (n === 1 ? " year" : " years"); }
    // fy names a financial year the Australian way: 2009 is "2008–09".
    function fy(y) { return (y - 1) + "–" + String(y % 100).padStart(2, "0"); }

    if (typeof module !== "undefined") {
        module.exports = { roundCautious: roundCautious, capForYears: capForYears, score: score, comfort: comfort, suggest: suggest, stepDown: stepDown, fy: fy, yrs: yrs };
        return;
    }

    var root = document.querySelector("[data-risk]");
    var dataEl = document.getElementById("risk-data");
    if (!root || !dataEl) return;
    var D = JSON.parse(dataEl.textContent);
    var view = root.querySelector("[data-risk-view]");
    var printEl = root.querySelector("[data-risk-print]");
    var QS = D.questions, PS = D.profiles, N = PS.length, AREAS = {}, CONFLICTS = {}, PBYKEY = {};
    var CLIENT = D.client || null; // { names, send } on a client's private link
    D.areas.forEach(function (a) { AREAS[a.key] = a.name; });
    D.conflicts.forEach(function (c) { CONFLICTS[c.id] = c; });
    PS.forEach(function (p, i) { PBYKEY[p.key] = i; });
    var S;
    function reset() {
        S = { step: "intro", i: 0, answers: [], explain: false, choice: null, sc: null, sug: null, chosen: 0, lower: false, amount: 100000, years: 5, tab: 0, sent: "" };
    }
    reset();

    // Formatting.
    function esc(s) {
        return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function money(v) { return (v < 0 ? "−$" : "$") + Math.round(Math.abs(v)).toLocaleString("en-AU"); }
    function pct(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(1) + "%"; }
    function after(p, amount) { return money(amount * (1 + p / 100)); }
    function letter(i) { return "ABCDEFG"[i]; }
    function profile(level) { return PS[level - 1]; }
    function period(p, years) {
        for (var i = 0; i < p.stats.periods.length; i++) if (p.stats.periods[i].years === years) return p.stats.periods[i];
        return null;
    }
    function count(kind) {
        var body = new URLSearchParams({ kind: kind });
        if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
            fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
        }
    }
    function chips(links) {
        return '<div class="chips">' + links.map(function (l) {
            return '<a class="chip" href="' + esc(l.url) + '"><em>' + esc(l.kind) + ' &middot;</em> ' + esc(l.title) + '</a>';
        }).join("") + '</div>';
    }
    function mixBar(p) {
        return '<div class="rp-mix" role="img" aria-label="' + p.growth + '% growth, ' + (100 - p.growth) + '% defensive">' +
            '<i class="g" style="width:' + p.growth + '%"></i><i class="d" style="width:' + (100 - p.growth) + '%"></i></div>' +
            '<div class="rp-mix-lbl"><span><b>' + p.growth + '%</b> growth</span><span><b>' + (100 - p.growth) + '%</b> defensive</span></div>';
    }
    // minLine is a profile's minimum timeframe, under its mix.
    function minLine(p) {
        return '<p class="small muted">Generally for money you won\'t need for at least <b>' + yrs(p.minYears) + '</b>.</p>';
    }
    function mixTable(p) {
        return '<div class="rp-assets">' + D.assets.map(function (a, i) {
            if (!p.mix[i]) return "";
            return '<div class="rp-asset"><span class="sw ' + (a.growth ? "g" : "d") + '"></span><span>' + esc(a.name) + '</span><b>' + p.mix[i] + '%</b></div>';
        }).join("") + '</div>';
    }
    function years() {
        var st = PS[0].stats;
        return "July " + (st.from - 1) + " to June " + st.to;
    }
    var RINGS = '<svg class="rings" width="260" height="260" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="21.5" cy="18.5" r="13" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="22.5" cy="17.5" r="8" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="23.3" cy="17" r="3.5" fill="#d9a064"/></svg>';

    // Pictures for the questions, all from the data.
    function bars(rows, max) {
        // rows: [label, value (dollars), class]
        return '<div class="rp-bars">' + rows.map(function (r) {
            return '<div class="rp-bar"><span class="lb">' + esc(r[0]) + '</span><span class="track"><i class="' + (r[2] || "") + '" style="width:' + Math.max(2, Math.round(r[1] / max * 100)) + '%"></i></span><b>' + money(r[1]) + '</b></div>';
        }).join("") + '</div>';
    }
    function pic(kind) {
        if (kind === "fall") {
            return '<div class="rp-pic">' + bars([["You invest", 100000], ["After a hard year", 80000, "low"]], 100000) +
                '<p class="small muted">A fall of $20,000, or 20%. It becomes a real loss only if you sell.</p></div>';
        }
        if (kind === "inflation") {
            var later = 100000 * Math.pow(1.03, 10);
            return '<div class="rp-pic">' + bars([["Costs $100,000 today", 100000], ["The same things in 10 years", later, "ochre"]], later) +
                '<p class="small muted">With prices rising 3% a year, $100,000 left in an account earning nothing would buy only about ' + money(100000 / Math.pow(1.03, 10)) + ' worth of today\'s things in 10 years.</p></div>';
        }
        if (kind === "approaches") {
            return '<div class="rp-pic"><div class="rp-appr">' + QS[S.i].o.map(function (o, i) {
                var p = PS[PBYKEY[o.show]];
                if (!p) return "";
                return '<div class="row1"><span class="k">' + letter(i) + '</span><span>Typical year <b>' + pct(p.stats.typical) + '</b></span><span>Weak year (1 in 6) <b>' + pct(p.stats.bad6) + '</b></span><span>Worst year <b>' + pct(p.stats.worst) + '</b></span></div>';
            }).join("") + '</div><p class="small muted">From what mixes like these did, ' + esc(years()) + '. Not a forecast.</p></div>';
        }
        return "";
    }

    function render() {
        if (S.step === "intro") return renderIntro();
        if (S.step === "warning") return renderWarning();
        if (S.step === "q") return renderQuestion();
        if (S.step === "conflict") return renderConflict();
        if (S.step === "suggest") return renderSuggest();
        if (S.step === "check") return renderCheck();
        return renderResults();
    }

    function renderIntro() {
        view.innerHTML = '<section class="card hero">' + RINGS +
            '<div class="eyebrow">Investment risk profile' + (CLIENT ? ' for ' + esc(CLIENT.names) : '') + '</div><h1>What kind of investor are you?</h1>' +
            (CLIENT ? '<p>Consortium Private Wealth has asked you to fill this in. At the end you can send your answers and your result to them.</p>' : '') +
            '<p class="muted">' + QS.length + ' everyday questions about your money, your plans and how you feel when markets move. Each one explains why it matters. At the end you\'ll see which of ' + N + ' investment mixes may suit you, and what that mix has done to real dollars in good years and bad.</p>' +
            '<p><b>Before you start, pick the money you want to think about:</b> savings you\'ve invested or might invest, such as a lump sum or what you\'re putting aside each month. Every question is about that money.</p>' +
            '<div class="facts"><span class="fact">About 5 minutes</span><span class="fact">No sign-up</span><span class="fact">' + (CLIENT ? "Nothing is sent until you choose" : "Your answers stay on this device") + '</span></div>' +
            '<div class="row"><button type="button" class="btn light" data-act="start">Start</button></div></section>' +
            '<section class="card"><h3>What you\'ll find out</h3><ul class="rp-list">' +
            '<li><b>What type of investor you may be</b>, from Defensive to High Growth.</li>' +
            '<li><b>What might happen to your money</b> with that mix, in dollars, in an ordinary year and a bad one.</li>' +
            '<li><b>Whether you\'re comfortable with that</b>: you can look at every other mix and change your mind.</li></ul>' +
            '<p class="small muted">There are no right answers, and more risk isn\'t better. If a question doesn\'t make sense, tap &ldquo;I\'m not sure what this means&rdquo;.</p></section>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + ' This is an indicative risk profile for learning, based only on your answers.</p>';
    }

    // renderWarning is the general advice warning, accepted before the first
    // question.
    function renderWarning() {
        view.innerHTML = '<section class="card"><div class="eyebrow">Before you start</div><h2>General advice warning</h2>' +
            D.warning.map(function (w) { return '<p>' + esc(w) + '</p>'; }).join("") +
            '<div class="row"><button type="button" class="btn" data-act="accept">I understand, start the questions</button></div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="back">Back</button></div></section>';
    }

    function renderQuestion() {
        var q = QS[S.i], ans = S.answers[S.i];
        var opts = q.o.map(function (o, i) {
            return '<button type="button" class="opt' + (ans === i ? " picked" : "") + '" data-act="ans" data-v="' + i + '"><span class="k">' + letter(i) + '</span><span>' + esc(o.t) + '</span></button>';
        }).join("");
        var explain = S.explain ? '<div class="rp-explain"><p>' + esc(q.explain) + '</p>' + (q.noUnsure ? "" :
            '<button type="button" class="opt unsure' + (ans === -1 ? " picked" : "") + '" data-act="ans" data-v="-1"><span class="k">?</span><span>I\'m still not sure</span></button>') + '</div>' : "";
        view.innerHTML = '<section class="card"><div class="progress"><div class="lbl"><span>' + esc(AREAS[q.area]) + '</span><span>' + (S.i + 1) + ' of ' + QS.length + '</span></div>' +
            '<div class="bar"><i style="width:' + Math.round((S.i + 1) / QS.length * 100) + '%"></i></div></div>' +
            '<p class="qtext">' + esc(q.q) + '</p>' + pic(q.pic) + '<div class="opts">' + opts + '</div>' +
            '<button type="button" class="rp-link" data-act="explain" aria-expanded="' + S.explain + '">' + (S.explain ? "Hide the explanation" : "I\'m not sure what this means") + '</button>' + explain +
            '<details class="rp-why"><summary>Why this matters</summary><p>' + esc(q.why) + '</p></details>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="back"' + (S.i === 0 ? " disabled" : "") + '>Back</button></div></section>';
    }

    function answerText(id) {
        for (var i = 0; i < QS.length; i++) {
            if (QS[i].id !== id) continue;
            var a = S.answers[i];
            return a === -1 ? "I'm not sure" : QS[i].o[a].t;
        }
        return "";
    }
    // The goal and tolerance answers that pulled furthest apart, quoted back.
    // "Still not sure" answers aren't quoted (they count at the cautious
    // middle), so either side can be empty.
    function extremes() {
        var hi = null, lo = null;
        QS.forEach(function (q, i) {
            var v = S.answers[i] === -1 ? null : valueOf(q, S.answers[i]);
            if (v === null) return;
            if (q.kind === "goal" && (!hi || v > hi.v)) hi = { v: v, id: q.id };
            if (q.kind === "tol" && (!lo || v < lo.v)) lo = { v: v, id: q.id };
        });
        return { goal: hi ? answerText(hi.id) : "", tol: lo ? answerText(lo.id) : "" };
    }

    function renderConflict() {
        var c = CONFLICTS["goals-falls"], x = extremes();
        var quotes = x.goal && x.tol ? '<div class="rp-quotes"><div><span class="small muted">You said</span><p>&ldquo;' + esc(x.goal) + '&rdquo;</p></div>' +
            '<div><span class="small muted">You also said</span><p>&ldquo;' + esc(x.tol) + '&rdquo;</p></div></div>' : "";
        view.innerHTML = '<section class="card"><div class="eyebrow">Before your result</div><h2>' + esc(c.title) + '</h2>' + quotes +
            '<p>' + esc(c.text) + '</p><p><b>Which is closer to how you feel?</b></p>' +
            '<div class="opts"><button type="button" class="opt" data-act="choice" data-v="protect"><span class="k">A</span><span>Avoiding big falls matters more to me</span></button>' +
            '<button type="button" class="opt" data-act="choice" data-v="grow"><span class="k">B</span><span>Growth matters more, and I\'m prepared to learn to sit through falls</span></button></div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="back">Back</button></div></section>';
    }

    function why(sug) {
        var p = profile(sug.level);
        if (sug.by === "time") {
            var q = QS[0], a = S.answers[0];
            var when = a === -1 ? "within about 2 to 5 years (you weren't sure, so the tool took the cautious answer)" : q.o[a].when;
            // Sooner than even the steadiest mix's minimum (Rob: Defensive
            // is for at least a year).
            if (sug.level === 1 && S.sc.years < p.minYears) {
                return "Your timeframe set this: you may need the money " + esc(when) + ". " + esc(p.name) + " is the steadiest mix, and even it is generally for money you won't need for at least " + yrs(p.minYears) + ". Money needed sooner is often kept in a bank account or term deposit, which don't fall in value.";
            }
            return "Your timeframe set this: you may need the money " + esc(when) + ", and a " + esc(p.name) + " mix is the most growth-focused one generally used for money needed that soon.";
        }
        if (sug.by === "means") return "What you could afford to lose set this: your answer about paying your living costs in a fall points to a mix no more growth-focused than " + esc(p.name) + ".";
        return "Your comfort with ups and downs and your goals set this.";
    }
    function notesHTML(conflicts) {
        var out = conflicts.map(function (id) {
            var c = CONFLICTS[id];
            return '<div class="rp-note"><b>' + esc(c.title) + '</b><p>' + esc(c.text) + '</p></div>';
        });
        S.sc.unsure.forEach(function (id) {
            QS.forEach(function (q) { if (q.id === id && q.unsureNote) out.push('<div class="rp-note"><p>' + esc(q.unsureNote) + '</p></div>'); });
        });
        if (S.sc.know !== null && S.sc.know <= 2) {
            out.push('<div class="rp-note"><b>Take your time</b><p>You said you have little investment experience. That doesn\'t change your result, but it\'s worth learning how markets behave before relying on them: the links at the end of your results are a good place to start, and the share game lets you practise with play money.</p></div>');
        }
        return out.join("");
    }

    function renderSuggest() {
        var p = profile(S.sug.level);
        view.innerHTML = '<section class="card"><div class="eyebrow">Your suggested profile</div><h2 class="rp-name">' + esc(p.name) + '</h2>' + mixBar(p) + minLine(p) +
            '<p>' + esc(p.about) + '</p><p class="small muted">' + why(S.sug) + '</p>' + notesHTML(S.sug.conflicts) +
            '<div class="row"><button type="button" class="btn" data-act="check">Next: what could a bad year look like?</button></div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="edit">Change my answers</button></div></section>';
    }

    function lossRows(p, amount) {
        var st = p.stats;
        return bars([["You invest", amount], ["A very bad year (about 1 in 20)", amount * (1 + st.bad20 / 100), st.bad20 < 0 ? "low" : ""], ["The worst year (" + fy(st.worstFY) + ")", amount * (1 + st.worst / 100), st.worst < 0 ? "low" : ""]], amount * Math.max(1, 1 + st.bad20 / 100, 1 + st.worst / 100));
    }
    // lossText says what the very bad and worst years did to $100,000. The
    // steadiest mixes' 1-in-20 year was still a small gain, so it can't
    // always be called a fall.
    function lossText(st) {
        var bad = st.bad20 < 0 ? "In a very bad year a mix like this has fallen to about <b>" + after(st.bad20, 100000) + "</b>, a fall of " + money(-100000 * st.bad20 / 100) + "."
            : "Even in a very bad year (about 1 in 20) a mix like this has still ended the year a little up, at about <b>" + after(st.bad20, 100000) + "</b>.";
        var worst = st.worst < 0 ? " In its worst year, " + fy(st.worstFY) + ", it fell to <b>" + after(st.worst, 100000) + "</b>, a fall of " + money(-100000 * st.worst / 100) + "."
            : " It didn't have a losing year in this history, but that's no guarantee.";
        return bad + worst;
    }

    function renderCheck() {
        var p = profile(S.sug.level), st = p.stats;
        if (!S.lower) {
            view.innerHTML = '<section class="card"><div class="eyebrow">Check: is ' + esc(p.name) + ' right for you?</div>' +
                '<h2>If you invested $100,000 in a ' + esc(p.name) + ' mix</h2>' + lossRows(p, 100000) +
                '<p>' + lossText(st) + '</p>' +
                '<p class="small muted">From what this mix would have done, ' + esc(years()) + '. Not a forecast: a future fall could be bigger.</p>' +
                '<p class="qtext">Would you be comfortable staying invested if this happened?</p>' +
                '<div class="opts"><button type="button" class="opt" data-act="stay"><span class="k">A</span><span>Yes, I\'d stay invested</span></button>' +
                '<button type="button" class="opt" data-act="lower"><span class="k">B</span><span>No, show me a steadier mix</span></button></div>' +
                '<div class="row"><button type="button" class="btn ghost" data-act="back">Back</button></div></section>';
            return;
        }
        if (S.sug.level === 1) {
            view.innerHTML = '<section class="card"><h2>Defensive is already the steadiest mix</h2>' +
                '<p>Even a Defensive mix can lose value in a bad year. If you\'d rather not see any fall at all, money in a bank account or term deposit doesn\'t go down in value, though it can lose buying power to rising prices.</p>' +
                '<div class="row"><button type="button" class="btn" data-act="pick" data-v="1">See my results</button></div></section>';
            return;
        }
        var lo = profile(stepDown(S.sug.level));
        var card = function (q, level, label) {
            return '<div class="rp-side"><h3>' + esc(q.name) + '</h3>' + mixBar(q) +
                '<p class="small">Very bad year (1 in 20): <b>' + after(q.stats.bad20, 100000) + '</b><br>Worst year: <b>' + after(q.stats.worst, 100000) + '</b><br>Average growth: <b>' + q.stats.cagr.toFixed(1) + '% a year</b></p>' +
                '<button type="button" class="btn' + (level === S.sug.level ? " ghost" : "") + '" data-act="pick" data-v="' + level + '">' + label + '</button></div>';
        };
        view.innerHTML = '<section class="card"><div class="eyebrow">A steadier mix</div><h2>' + esc(lo.name) + ' or ' + esc(p.name) + '?</h2>' +
            '<p>A steadier mix has smaller falls, and has grown more slowly over time. On $100,000:</p>' +
            '<div class="rp-sides">' + card(lo, S.sug.level - 1, "Choose " + lo.name) + card(p, S.sug.level, "Keep " + p.name) + '</div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="unlower">Back</button></div></section>';
    }

    // Results. The figure blocks are redrawn on their own when the amount,
    // period or profile changes, so the amount box keeps its focus.
    function renderResults() {
        var p = profile(S.chosen), changed = S.chosen !== S.sug.level;
        var links = D.links.base.slice();
        if (S.sc.know !== null && S.sc.know <= 2) links = D.links.know.concat(links);
        if (S.sug.conflicts.indexOf("goals-falls") >= 0) links = links.concat(D.links.conflict);
        var seen = {};
        links = links.filter(function (l) { if (seen[l.url]) return false; seen[l.url] = 1; return true; });
        var amounts = [10000, 50000, 100000];
        view.innerHTML =
            '<section class="card"><div class="eyebrow">Your indicative risk profile</div><h1 class="rp-name">' + esc(p.name) + '</h1>' + mixBar(p) + minLine(p) +
            '<p>' + esc(p.about) + '</p>' + mixTable(p) +
            (changed ? '<p class="small muted">Your answers suggested ' + esc(profile(S.sug.level).name) + '. You chose ' + esc(p.name) + ' after looking at what a bad year could mean.</p>' : '<p class="small muted">' + why(S.sug) + '</p>') +
            '</section>' +
            '<section class="card"><h2>What might happen to your money</h2>' +
            '<div class="rp-amount"><span class="small muted">How much would you invest?</span><div class="chips">' + amounts.map(function (a) {
                return '<button type="button" class="chip' + (S.amount === a ? " on" : "") + '" data-act="amount" data-v="' + a + '">' + money(a) + '</button>';
            }).join("") + '<label class="rp-custom"><span class="sr">Another amount</span>$<input type="text" inputmode="numeric" autocomplete="off" placeholder="Other" data-amount value="' + (amounts.indexOf(S.amount) < 0 ? S.amount : "") + '"></label></div></div>' +
            '<div data-out="mine"></div></section>' +
            '<section class="card"><h2>Compare the profiles</h2><p class="small muted">More growth has meant more in the long run and deeper falls along the way. Neither end is better: it depends on your timeframe and what you can live with.</p>' +
            '<div data-out="compare"></div></section>' +
            '<section class="card"><h2>Try it: your money over time</h2>' +
            '<div class="chips" role="group" aria-label="Profile">' + PS.map(function (q, i) {
                return '<button type="button" class="chip' + (S.tab === i ? " on" : "") + '" data-act="tab" data-v="' + i + '">' + esc(q.name) + (i + 1 === S.chosen ? " (yours)" : "") + '</button>';
            }).join("") + '</div>' +
            '<div class="chips" role="group" aria-label="Years">' + [1, 3, 5, 10].map(function (y) {
                return '<button type="button" class="chip' + (S.years === y ? " on" : "") + '" data-act="years" data-v="' + y + '">' + y + (y === 1 ? " year" : " years") + '</button>';
            }).join("") + '</div><div data-out="calc"></div></section>' +
            '<section class="card"><h2>Your answers in short</h2><div class="rp-kv">' +
            '<div><span>When you may need the money</span><b>' + esc(answerText("r01")) + '</b></div>' +
            '<div><span>Your investment experience</span><b>' + esc(answerText("r03")) + '</b></div>' +
            '<div><span>After a 20% fall you would</span><b>' + esc(answerText("r02")) + '</b></div>' +
            '<div><span>Your living costs in a fall</span><b>' + esc(answerText("r06")) + '</b></div></div>' +
            notesHTML(S.sug.conflicts) + '</section>' +
            '<section class="card"><h2>Important to know</h2><ul class="rp-list">' + D.risks.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join("") + '</ul></section>' +
            (links.length ? '<section class="card"><h3>Learn more</h3>' + chips(links) + '</section>' : "") +
            (CLIENT ? sendSection() : '<section class="card"><h3>Keep a copy</h3><div class="row">' +
            '<button type="button" class="btn ghost rp-no-app" data-act="print">Print or save as PDF</button>' +
            (D.member ? '<button type="button" class="btn ghost" data-act="email"' + (S.sent === "sending" || S.sent === "sent" ? " disabled" : "") + '>' + (S.sent === "sent" ? "Emailed to you" : "Email it to me") + '</button>'
                : '<a class="btn ghost" href="/login?next=%2Frisk-profile">Sign in to email it</a>') + '</div>' +
            '<p class="small muted" data-out="sent">' + (D.member ? "The email goes only to your own address." : "Signing in starts the questions again: your answers aren\'t kept.") + '</p></section>') +
            '<div class="row"><button type="button" class="btn ghost" data-act="restart">Start again</button></div>' +
            '<p class="disclaimer">Figures: ' + esc(D.source) + '. ' + esc(D.disclaimer) + '</p>';
        updateFigures();
    }

    // sendSection is a client's "Send to Consortium" in place of "Keep a copy".
    function sendSection() {
        var busy = S.sent === "sending" || S.sent === "sent";
        return '<section class="card"><h3>Send to Consortium Private Wealth</h3>' +
            '<p>This sends your names (' + esc(CLIENT.names) + '), today\'s date, your answers and your result to Consortium Private Wealth for your file. The Investor Project doesn\'t keep a copy.</p>' +
            '<div class="row"><button type="button" class="btn" data-act="email"' + (busy ? " disabled" : "") + '>' + (S.sent === "sent" ? "Sent to Consortium" : "Send to Consortium Private Wealth") + '</button>' +
            '<button type="button" class="btn ghost rp-no-app" data-act="print">Print or save as PDF</button></div>' +
            '<p class="small muted" data-out="sent">' + (S.sent === "sent" ? "Sent. Your adviser will have it shortly." : "If you change your answers afterwards, you can send them again.") + '</p></section>';
    }

    function updateFigures() {
        var A = S.amount, p = profile(S.chosen), st = p.stats;
        var out = function (k) { return view.querySelector('[data-out="' + k + '"]'); };
        var ten = A * Math.pow(1 + st.cagr / 100, 10), tenReal = A * Math.pow(1 + st.cagrReal / 100, 10);
        out("mine").innerHTML =
            '<div class="rp-fig"><span>Long-run average growth</span><b>' + st.cagr.toFixed(1) + '% a year</b><em>' + st.cagrReal.toFixed(1) + '% after inflation. At that rate ' + money(A) + ' would grow to ' + money(ten) + ' in 10 years (' + money(tenReal) + ' in today\'s buying power).</em></div>' +
            '<div class="rp-fig"><span>How often a year lost money</span><b>' + (st.oneIn ? "About 1 year in " + st.oneIn : "Never") + '</b><em>' + st.negative + ' of ' + st.years + ' years.</em></div>' +
            '<div class="rp-fig"><span>A weak year (about 1 in 6)</span><b>' + after(st.bad6, A) + '</b><em>' + pct(st.bad6) + '</em></div>' +
            '<div class="rp-fig"><span>A very bad year (about 1 in 20)</span><b>' + after(st.bad20, A) + '</b><em>' + pct(st.bad20) + '</em></div>' +
            '<div class="rp-fig"><span>The worst year (' + fy(st.worstFY) + ')</span><b>' + after(st.worst, A) + '</b><em>' + pct(st.worst) + '</em></div>' +
            (st.drawdown < 0 ? '<div class="rp-fig"><span>The deepest fall from a high</span><b>' + pct(st.drawdown) + '</b><em>To June ' + st.troughFY + '. ' + (st.recoverFY ? "Back above its high by June " + st.recoverFY + "." : "Not back above its high by June " + st.to + ".") + '</em></div>' : "") +
            (st.worst10From ? '<div class="rp-fig"><span>The worst 10 years, after inflation</span><b>' + pct(st.worst10Real) + ' a year</b><em>From July ' + (st.worst10From - 1) + '.</em></div>' : "") +
            '<p class="small muted">What a ' + esc(p.name) + ' mix would have done, ' + esc(years()) + ', before fees and tax. This is history, not a forecast, and the future could be better or worse.</p>';

        var lo = Math.min.apply(null, PS.map(function (q) { return q.stats.worst; }));
        var hi = Math.max.apply(null, PS.map(function (q) { return q.stats.best; }));
        var x = function (v) { return ((v - lo) / (hi - lo) * 100).toFixed(1); };
        out("compare").innerHTML = '<div class="rp-range" aria-hidden="true">' + PS.map(function (q, i) {
            var s = q.stats;
            return '<div class="rr' + (i + 1 === S.chosen ? " mine" : "") + '"><span class="nm">' + esc(q.name) + '</span><span class="track"><i class="span" style="left:' + x(s.worst) + '%;width:' + (x(s.best) - x(s.worst)) + '%"></i><i class="mid" style="left:' + x(s.typical) + '%"></i><i class="zero" style="left:' + x(0) + '%"></i></span></div>';
        }).join("") + '<p class="small muted">Each bar runs from the mix\'s worst year to its best; the dot is a typical year and the line is zero.</p></div>' +
            '<div class="rp-table"><table><thead><tr><th>Profile</th><th>Growth assets</th><th>Average a year</th><th>Losing years</th><th>Very bad year on ' + money(A) + '</th><th>Worst 10 years after inflation</th></tr></thead><tbody>' +
            PS.map(function (q, i) {
                var s = q.stats;
                return '<tr' + (i + 1 === S.chosen ? ' class="mine"' : "") + '><td>' + esc(q.name) + (i + 1 === S.chosen ? " <em>yours</em>" : "") + '</td><td data-label="Growth assets">' + q.growth + '%</td><td data-label="Average a year">' + s.cagr.toFixed(1) + '%</td><td data-label="Losing years">' + (s.oneIn ? "1 in " + s.oneIn : "None") + '</td><td data-label="Very bad year on ' + money(A) + '">' + after(s.bad20, A) + '</td><td data-label="Worst 10 years after inflation">' + pct(s.worst10Real) + '</td></tr>';
            }).join("") + '</tbody></table></div>';

        var q = PS[S.tab], per = period(q, S.years);
        if (!per) { out("calc").innerHTML = '<p class="small muted">Not enough history for that.</p>'; return; }
        var est = A * Math.pow(1 + q.stats.cagr / 100, S.years), estReal = A * Math.pow(1 + q.stats.cagrReal / 100, S.years);
        var max = A * per.best;
        out("calc").innerHTML =
            '<div class="rp-est"><span class="eyebrow">Long-run average (an estimate)</span><p>At ' + esc(q.name) + '\'s long-run average of ' + q.stats.cagr.toFixed(1) + '% a year, ' + money(A) + ' would grow to <b>' + money(est) + '</b> after ' + S.years + (S.years === 1 ? " year" : " years") + ', or <b>' + money(estReal) + '</b> in today\'s buying power (' + q.stats.cagrReal.toFixed(1) + '% a year after inflation). Real returns are never this smooth.</p></div>' +
            '<div class="rp-hist"><span class="eyebrow">What actually happened over past ' + S.years + '-year periods</span>' +
            bars([["Worst (from July " + (per.worstFrom - 1) + ")", A * per.worst, A * per.worst < A ? "low" : ""], ["Middle", A * per.mid], ["Best (from July " + (per.bestFrom - 1) + ")", A * per.best]], max) +
            '<p class="small">After inflation, in today\'s buying power: worst ' + money(A * per.worstReal) + ', middle ' + money(A * per.midReal) + ', best ' + money(A * per.bestReal) + '.</p>' +
            '<p class="small muted">' + (per.losing ? per.losing + " of the " + per.n + " past " + S.years + "-year periods ended below " + money(A) + "." : "None of the " + per.n + " past " + S.years + "-year periods ended below " + money(A) + ", but that is no guarantee for the future.") +
            ' These are illustrations from history, not forecasts.</p></div>';
    }

    // The one-page printed summary, built with textContent only.
    function el(tag, text, cls) {
        var e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        if (cls) e.className = cls;
        return e;
    }
    function fillPrint() {
        if (!printEl) return;
        printEl.textContent = "";
        if (S.step !== "results") {
            printEl.appendChild(el("p", "Finish the questions to print your investment risk profile."));
            return;
        }
        var p = profile(S.chosen), st = p.stats, A = S.amount;
        printEl.appendChild(el("h1", "My indicative investment risk profile: " + p.name));
        if (CLIENT) printEl.appendChild(el("p", "For " + CLIENT.names));
        printEl.appendChild(el("p", "The Investor Project · " + new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" })));
        printEl.appendChild(el("p", p.growth + "% growth investments, " + (100 - p.growth) + "% defensive investments." +
            " Generally for money not needed for at least " + yrs(p.minYears) + "." +
            (S.chosen !== S.sug.level ? " (My answers suggested " + profile(S.sug.level).name + "; I chose " + p.name + ".)" : "")));
        printEl.appendChild(el("p", p.about));
        var t = el("table");
        D.assets.forEach(function (a, i) {
            if (!p.mix[i]) return;
            var tr = el("tr"); tr.appendChild(el("td", a.name)); tr.appendChild(el("td", p.mix[i] + "%")); t.appendChild(tr);
        });
        printEl.appendChild(t);
        printEl.appendChild(el("h2", "What a mix like this has done, on " + money(A)));
        var ul = el("ul");
        [["Long-run average growth", st.cagr.toFixed(1) + "% a year (" + st.cagrReal.toFixed(1) + "% after inflation)"],
            ["Losing years", st.oneIn ? "about 1 year in " + st.oneIn : "none"],
            ["A weak year (about 1 in 6)", after(st.bad6, A) + " (" + pct(st.bad6) + ")"],
            ["A very bad year (about 1 in 20)", after(st.bad20, A) + " (" + pct(st.bad20) + ")"],
            ["The worst year (" + fy(st.worstFY) + ")", after(st.worst, A) + " (" + pct(st.worst) + ")"]
        ].forEach(function (r) { ul.appendChild(el("li", r[0] + ": " + r[1])); });
        printEl.appendChild(ul);
        printEl.appendChild(el("p", "History from " + years() + ", before fees and tax. Not a forecast.", "rp-print-small"));
        var notes = S.sug.conflicts.map(function (id) { return CONFLICTS[id]; });
        if (notes.length) {
            printEl.appendChild(el("h2", "Things to think about"));
            notes.forEach(function (c) { printEl.appendChild(el("p", c.title + ". " + c.text)); });
        }
        printEl.appendChild(el("h2", "My answers"));
        var ol = el("ol");
        QS.forEach(function (q, i) { ol.appendChild(el("li", q.q + " " + (S.answers[i] === -1 ? "I'm not sure." : q.o[S.answers[i]].t + "."))); });
        printEl.appendChild(ol);
        printEl.appendChild(el("h2", "Important"));
        var rl = el("ul");
        D.risks.forEach(function (r) { rl.appendChild(el("li", r)); });
        printEl.appendChild(rl);
        printEl.appendChild(el("p", "Figures: " + D.source + ". " + D.disclaimer, "rp-print-small"));
    }
    window.addEventListener("beforeprint", fillPrint);

    // sendEmail emails a member their summary, or sends a client's result to
    // Consortium from their private link (no session there, so no CSRF
    // token: the link is the permission).
    function sendEmail() {
        var csrf = "";
        try { csrf = JSON.parse(document.body.getAttribute("hx-headers:inherited") || "{}")["X-CSRF-Token"] || ""; } catch (e) { /* none */ }
        S.sent = "sending";
        renderResults();
        fetch(CLIENT ? CLIENT.send : "/risk-profile/email", {
            method: "POST",
            credentials: "same-origin",
            redirect: "manual", // signed out: RequireAuth redirects to /login, which mustn't read as sent
            headers: { "X-CSRF-Token": csrf },
            body: new URLSearchParams({
                version: D.version,
                answers: S.answers.join(","),
                suggested: profile(S.sug.level).key,
                chosen: profile(S.chosen).key,
                conflicts: S.sug.conflicts.join(",")
            })
        }).then(function (r) {
            if (r.status === 204) { S.sent = "sent"; renderResults(); if (!CLIENT) say("Sent. Check your inbox in a minute or two."); return; }
            if (!CLIENT && (r.type === "opaqueredirect" || r.status === 401 || r.status === 403)) {
                S.sent = ""; renderResults(); say("You've been signed out. Print or save it as a PDF instead, or sign in and go through the questions again."); return;
            }
            if (r.status === 429) { S.sent = ""; renderResults(); say(CLIENT ? "That's the most sends for now. Try again later, or print or save it as a PDF." : "That's the most emails for now. Try again later."); return; }
            // RiskEmail's refusals are plain text; anything else (a busy
            // page, a server error) gets a fixed message, never its markup.
            var plain = (r.headers.get("Content-Type") || "").indexOf("text/plain") === 0;
            return (plain ? r.text() : Promise.resolve("")).then(function (t) {
                S.sent = ""; renderResults(); say((t.trim() && t.length < 200 ? t.trim() : "Couldn't send it. Please try again."));
            });
        }).catch(function () { S.sent = ""; renderResults(); say("Couldn't send it. Check your connection and try again."); });
    }
    function say(msg) {
        var o = view.querySelector('[data-out="sent"]');
        if (o) o.textContent = msg;
    }

    // pick marks chip t as chosen among its row and redraws the figures.
    function pick(t) {
        t.parentNode.querySelectorAll(".chip").forEach(function (b) { b.classList.toggle("on", b === t); });
        updateFigures();
    }
    function top() { root.scrollIntoView({ block: "start" }); }
    function finishQuestions() {
        S.sc = score(QS, PS, S.answers);
        if (S.sc.conflicts.indexOf("goals-falls") >= 0) { S.step = "conflict"; return; }
        S.choice = null;
        S.sug = suggest(S.sc, N, null);
        S.step = "suggest";
    }

    view.addEventListener("click", function (e) {
        var t = e.target.closest("[data-act]");
        if (!t || S.busy) return; // nothing else while an answer moves on

        var v = t.getAttribute("data-v");
        switch (t.getAttribute("data-act")) {
        case "start": S.step = "warning"; break;
        case "accept": S.step = "q"; S.i = 0; count("risk_start"); break;
        case "explain": S.explain = !S.explain; render(); return;
        case "ans":
            S.busy = true;
            S.answers[S.i] = Number(v);
            render();
            setTimeout(function () {
                S.explain = false;
                if (S.i + 1 === QS.length) finishQuestions();
                else S.i++;
                S.busy = false;
                render();
                top();
            }, 220);
            return;
        case "back":
            if (S.step === "warning") S.step = "intro";
            else if (S.step === "q") { if (S.i > 0) S.i--; S.explain = false; }
            else if (S.step === "conflict" || (S.step === "suggest" && !S.choice)) { S.step = "q"; S.i = QS.length - 1; }
            else if (S.step === "suggest") S.step = "conflict";
            else if (S.step === "check") S.step = "suggest";
            break;
        case "choice":
            S.choice = v;
            S.sug = suggest(S.sc, N, v);
            S.step = "suggest";
            break;
        case "check": S.step = "check"; S.lower = false; break;
        case "stay": S.chosen = S.sug.level; S.tab = S.chosen - 1; S.step = "results"; count("risk_finish"); break;
        case "lower": S.lower = true; break;
        case "unlower": S.lower = false; break;
        case "pick": S.chosen = Number(v); S.tab = S.chosen - 1; S.step = "results"; count("risk_finish"); break;
        case "amount":
            S.amount = Number(v);
            var box = view.querySelector("[data-amount]");
            if (box) box.value = "";
            pick(t); return;
        case "tab": S.tab = Number(v); pick(t); return;
        case "years": S.years = Number(v); pick(t); return;
        case "print": fillPrint(); window.print(); return;
        case "email": sendEmail(); return;
        case "edit": S.step = "q"; S.i = QS.length - 1; S.choice = null; break;
        case "restart": reset(); S.step = "q"; count("risk_start"); if (printEl) printEl.textContent = ""; break;
        default: return;
        }
        render();
        top();
    });
    // A typed amount redraws only the figures, so the box keeps its focus.
    view.addEventListener("input", function (e) {
        if (!e.target.matches("[data-amount]")) return;
        var n = parseInt(e.target.value.replace(/[^0-9]/g, ""), 10);
        if (!(n >= 100 && n <= 100000000)) return;
        S.amount = n;
        view.querySelectorAll('[data-act="amount"]').forEach(function (b) { b.classList.remove("on"); });
        updateFigures();
    });
    render();
})();
