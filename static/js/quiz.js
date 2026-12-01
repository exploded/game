// How Money Smart Are You? (/quiz). The questions come from the page
// (#quiz-data, written by Quiz in internal/handler/quiz.go); a visitor's page
// has only the free questions. Everything runs here. When a member finishes,
// the answers go once to /quiz/result, without cookies, for Rob's anonymous
// research; nothing else is sent.
//
// localStorage holds two small things, never personal: the free questions'
// answers while a visitor signs up (TASTER_KEY, deleted once used), and the
// last score as a fraction (KNOWLEDGE_KEY), which the Health Check-up reads
// to draw its knowledge-and-habits chart.
(function () {
    "use strict";

    var TASTER_KEY = "mq-taster";
    var KNOWLEDGE_KEY = "mq-knowledge";
    var CONF = ["Very limited", "Basic", "Reasonable", "Good", "Very good"];
    var BANDS = [
        [85, "Strong financial foundations", "You showed strong knowledge across the board. Keep strengthening your lower areas, and make sure what you know turns into what you do."],
        [70, "Well developed, with some opportunities", "You have a sound foundation. Focus first on your two lowest areas rather than trying to learn everything at once."],
        [55, "Building useful financial capability", "You know some important ideas, but a few gaps could affect real decisions. A handful of clearer concepts can make a real difference."],
        [40, "Important foundations to strengthen", "Some parts of money may feel uncertain right now. Start with debt, saving and the basics of super and investing."],
        [0, "A useful place to begin", "Everyone starts somewhere. Take one topic at a time: the language of money builds confidence surprisingly quickly."]
    ];

    // band is the result band for a percentage score.
    function band(pct) {
        for (var i = 0; i < BANDS.length; i++) if (pct >= BANDS[i][0]) return BANDS[i];
        return BANDS[BANDS.length - 1];
    }
    // level puts a percentage on the confidence question's 1-5 scale.
    function level(pct) { return pct >= 85 ? 5 : pct >= 70 ? 4 : pct >= 55 ? 3 : pct >= 40 ? 2 : 1; }
    // gap compares the confidence answer (1-5) with the score: "above" when
    // confidence is two or more steps ahead, "below" two or more behind.
    function gap(conf, pct) {
        var d = conf - level(pct);
        return d >= 2 ? "above" : d <= -2 ? "below" : "aligned";
    }
    // score counts right answers in questions, overall and by area. answers
    // maps question id to the chosen option (-1 for not sure).
    function score(questions, answers) {
        var out = { right: 0, unsure: 0, n: 0, per: {} };
        questions.forEach(function (q) {
            var a = answers[q.id];
            if (a === undefined) return;
            out.n++;
            var p = out.per[q.area] || (out.per[q.area] = { r: 0, n: 0 });
            p.n++;
            if (a === q.a) { out.right++; p.r++; } else if (a === -1) out.unsure++;
        });
        return out;
    }
    // lowest is up to three areas below full marks, weakest first, ties in
    // the areas' own order.
    function lowest(areaKeys, per) {
        var frac = function (k) { var p = per[k]; return p && p.n ? p.r / p.n : 0; };
        return areaKeys.slice().sort(function (x, y) {
            return frac(x) - frac(y) || areaKeys.indexOf(x) - areaKeys.indexOf(y);
        }).filter(function (k) { return frac(k) < 1; }).slice(0, 3);
    }

    if (typeof module !== "undefined") {
        module.exports = { band: band, level: level, gap: gap, score: score, lowest: lowest };
        return;
    }

    var root = document.querySelector("[data-quiz]");
    var dataEl = document.getElementById("quiz-data");
    if (!root || !dataEl) return;
    var D = JSON.parse(dataEl.textContent);
    var view = root.querySelector("[data-quiz-view]");
    var QS = D.questions, AREAS = {};
    D.areas.forEach(function (a) { AREAS[a.key] = a; });

    var S = { step: "intro", conf: null, i: 0, order: {}, answers: {}, research: {} };

    function store(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) {} }
    function load(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

    // A member back from signing up carries on from the free questions.
    if (D.member && /[?&]resume=1/.test(location.search)) {
        try {
            var saved = JSON.parse(load(TASTER_KEY) || "null");
            if (saved && saved.v === D.version && saved.conf >= 0) {
                S.conf = saved.conf;
                S.answers = saved.answers || {};
                S.i = D.taster;
                S.step = "q";
            }
        } catch (e) {}
        store(TASTER_KEY, null);
        history.replaceState(null, "", location.pathname);
    }

    function esc(s) {
        return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function letter(i) { return "ABCDEFG"[i]; }
    function shuffled(n, fixed) {
        var a = [];
        for (var i = 0; i < n; i++) a.push(i);
        if (fixed) return a;
        for (var j = n - 1; j > 0; j--) { var k = Math.floor(Math.random() * (j + 1)); var t = a[j]; a[j] = a[k]; a[k] = t; }
        return a;
    }
    function count(kind) {
        var body = new URLSearchParams({ kind: kind });
        if (navigator.sendBeacon && navigator.sendBeacon("/stats/play", body)) return;
        fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
    }
    function chips(links) {
        return '<div class="chips">' + links.map(function (l) {
            return '<a class="chip" href="' + esc(l.url) + '"><em>' + esc(l.kind) + ' &middot;</em> ' + esc(l.title) + '</a>';
        }).join("") + '</div>';
    }
    function progress(i, n, label) {
        return '<div class="progress"><div class="lbl"><span>' + esc(label) + '</span><span>' + i + ' of ' + n + '</span></div>' +
            '<div class="bar"><i style="width:' + Math.round(i / n * 100) + '%"></i></div></div>';
    }
    var RINGS = '<svg class="rings" width="260" height="260" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="21.5" cy="18.5" r="13" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="22.5" cy="17.5" r="8" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="23.3" cy="17" r="3.5" fill="#d9a064"/></svg>';

    function render() {
        if (S.step === "intro") return renderIntro();
        if (S.step === "conf") return renderConf();
        if (S.step === "q") return renderQuestion();
        if (S.step === "gate") return renderGate();
        if (S.step === "research") return renderResearch();
        if (S.step === "results") return renderResults();
    }

    function renderIntro() {
        view.innerHTML = '<section class="card hero">' + RINGS +
            '<div class="eyebrow">Free money quiz</div>' +
            '<h1>How money smart are you?</h1>' +
            '<p class="muted">' + D.total + ' quick questions on debt, tax, super, investing and the habits of good investors. You\'ll see the answer and the reason after each one.</p>' +
            '<div class="facts"><span class="fact">About 5 minutes</span>' +
            (D.member ? '' : '<span class="fact">First ' + D.taster + ' free, no sign-up</span>') +
            '<span class="fact">Nothing personal asked</span></div>' +
            '<div class="row"><button type="button" class="btn light" data-act="start">Start the quiz</button></div></section>' +
            '<p class="small muted">This is a check-up, not an exam. Most people know some areas well and have gaps in others; the quiz shows which, and what\'s worth learning next.</p>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function renderConf() {
        view.innerHTML = '<section class="card">' + progress(0, D.total, "Before you start") +
            '<p class="qtext">How would you rate your financial knowledge right now?</p>' +
            '<div class="opts">' + CONF.map(function (c, i) {
                return '<button type="button" class="opt" data-act="conf" data-v="' + i + '"><span class="k">' + (i + 1) + '</span><span>' + c + '</span></button>';
            }).join("") + '</div>' +
            '<p class="small muted">This doesn\'t change your score. At the end we compare it with how you did.</p></section>';
    }

    function renderQuestion() {
        var q = QS[S.i];
        var ord = S.order[q.id] || (S.order[q.id] = shuffled(q.o.length, q.fixed));
        var ans = S.answers[q.id], done = ans !== undefined;
        var opts = ord.map(function (oi, pos) {
            var cls = "opt";
            if (done) { if (oi === q.a) cls += " right"; else if (oi === ans) cls += " wrong"; }
            return '<button type="button" class="' + cls + '" data-act="ans" data-v="' + oi + '"' + (done ? " disabled" : "") + '><span class="k">' + letter(pos) + '</span><span>' + esc(q.o[oi]) + '</span></button>';
        }).join("") + '<button type="button" class="opt unsure' + (done && ans === -1 ? " picked" : "") + '" data-act="ans" data-v="-1"' + (done ? " disabled" : "") + '><span class="k">?</span><span>I\'m not sure</span></button>';
        var fb = "";
        if (done) {
            var ok = ans === q.a;
            var lead = ok ? "Right." : (ans === -1 ? "Fair enough, here's the answer." : "Not quite.");
            var last = S.i + 1 === QS.length;
            var next = !D.member && last ? "See my result" : (last ? "See my results" : "Next question");
            fb = '<div class="why ' + (ok ? "ok" : "no") + '"><b>' + lead + (ok ? "" : " The answer is: " + esc(q.o[q.a]) + ".") + '</b><span>' + esc(q.why) + '</span></div>' +
                '<div class="row"><button type="button" class="btn" data-act="next">' + next + '</button></div>';
        }
        view.innerHTML = '<section class="card">' + progress(S.i + 1, D.total, AREAS[q.area].name) +
            '<p class="qtext">' + esc(q.q) + '</p><div class="opts">' + opts + '</div>' + fb + '</section>';
    }

    function renderGate() {
        var sc = score(QS, S.answers);
        var b3 = QS.filter(function (q) { return q.big3 && S.answers[q.id] === q.a; }).length;
        view.innerHTML = '<section class="card"><div class="eyebrow">Your taster result</div>' +
            '<div class="score-big"><strong>' + sc.right + '</strong><span class="muted">out of ' + QS.length + '</span></div>' +
            '<p>You got <b>' + b3 + ' of 3</b> of the classic money questions right (compounding, inflation and diversification), the three asked in surveys around the world.</p>' +
            '<div class="gate"><h3>Sign up free to finish the quiz and see:</h3><ul>' +
            '<li>' + (D.total - D.taster) + ' more questions on super, tax and investing</li>' +
            '<li>Your score in each of the five areas</li>' +
            '<li>How your confidence compares with your result</li>' +
            '<li>A learning path picked from Rob\'s courses, videos and calculators</li>' +
            '<li>Plus $1 million in play money for this month\'s share game</li></ul>' +
            '<div class="row"><a class="btn" href="/login?next=%2Fquiz%3Fresume%3D1">Sign up free</a></div>' +
            '<p class="small muted">Already a member? The same button signs you in. You\'ll carry on from question ' + (D.taster + 1) + '.</p></div></section>';
    }

    function renderResearch() {
        view.innerHTML = '<section class="card"><div class="eyebrow">Last step, optional</div>' +
            '<h2>Help Rob\'s research</h2>' +
            '<p class="small muted">Four optional questions. They\'re stored with your quiz answers but without your name, email or account, and only ever used in totals.</p>' +
            '<div class="grid2">' + D.research.map(function (r) {
                return '<label class="f">' + esc(r.label) + '<select id="mq-' + r.id + '" data-research="' + r.id + '"><option value="">Choose&hellip;</option>' +
                    r.o.concat(["Prefer not to say"]).map(function (o) {
                        return '<option' + (S.research[r.id] === o ? " selected" : "") + '>' + esc(o) + '</option>';
                    }).join("") + '</select></label>';
            }).join("") + '</div>' +
            '<div class="row"><button type="button" class="btn" data-act="finish">See my results</button>' +
            '<button type="button" class="btn ghost" data-act="skip">Skip</button></div></section>';
    }

    function send() {
        var answers = QS.map(function (q) { var a = S.answers[q.id]; return a === undefined ? -1 : a; });
        var body = new URLSearchParams({ version: D.version, confidence: String(S.conf + 1), answers: answers.join(",") });
        D.research.forEach(function (r) { if (S.research[r.id]) body.set(r.id, S.research[r.id]); });
        fetch("/quiz/result", { method: "POST", body: body, credentials: "omit", keepalive: true }).catch(function () {});
        store(KNOWLEDGE_KEY, String(score(QS, S.answers).right / QS.length));
    }

    function renderResults() {
        var sc = score(QS, S.answers);
        var pct = Math.round(sc.right / QS.length * 100), b = band(pct), g = gap(S.conf + 1, pct);
        var gapMsg = g === "above" ? ["Your confidence is ahead of your result", "Confidence is valuable, but works best backed by sound information. The learning path below is a good way to test a few assumptions."]
            : g === "below" ? ["You know more than you gave yourself credit for", "You rated yourself lower than you scored. Building confidence in using what you know may be worth more than learning more terms."]
            : ["Your confidence matches your result", "You rated yourself about where you scored. That self-awareness helps you know when to decide yourself and when to find out more."];
        var keys = D.areas.map(function (a) { return a.key; });
        var low = lowest(keys, sc.per);
        var share = "I scored " + sc.right + "/" + QS.length + " on The Investor Project's money quiz. How money smart are you?";
        view.innerHTML =
            '<section class="card"><div class="eyebrow">Your result</div>' +
            '<div class="score-big"><strong>' + sc.right + '</strong><span class="muted">out of ' + QS.length + ' &middot; ' + pct + '%</span></div>' +
            '<div><span class="band">' + esc(b[1]) + '</span></div><p>' + esc(b[2]) + '</p>' +
            (sc.unsure ? '<p class="small muted">You answered &ldquo;I\'m not sure&rdquo; ' + sc.unsure + ' time' + (sc.unsure > 1 ? "s" : "") + '. That\'s better than guessing, and shows exactly where to start.</p>' : "") +
            '</section>' +
            '<section class="card"><h3>Your five areas</h3><div class="areas">' + keys.map(function (k) {
                var p = sc.per[k] || { r: 0, n: 0 };
                return '<div class="area' + (low.indexOf(k) >= 0 ? " low" : "") + '"><span class="nm">' + esc(AREAS[k].name) + '</span><span class="v">' + p.r + ' of ' + p.n + '</span>' +
                    '<div class="bar"><i style="width:' + (p.n ? p.r / p.n * 100 : 0) + '%"></i></div></div>';
            }).join("") + '</div></section>' +
            '<section class="card"><h3>' + esc(gapMsg[0]) + '</h3><p>' + esc(gapMsg[1]) + '</p>' +
            '<p class="small muted">You rated your knowledge &ldquo;' + CONF[S.conf] + '&rdquo;. Your score is in the &ldquo;' + CONF[level(pct) - 1] + '&rdquo; range.</p></section>' +
            '<section class="card"><h3>Your learning path</h3>' + (low.length ?
                '<p class="muted small">Your ' + (low.length === 1 ? "lowest area" : "lowest " + low.length + " areas") + ', with where to start in Learn.</p><div class="path">' +
                low.map(function (k, i) {
                    return '<div class="step"><span class="eyebrow">Step ' + (i + 1) + '</span><h3>' + esc(AREAS[k].name) + '</h3><p class="small">' + esc(AREAS[k].focus) + '</p>' + chips(AREAS[k].links) + '</div>';
                }).join("") + '</div>'
                : '<p>You got every question right. Try the Health Check-up next, or put your knowledge to work in the share game.</p>') + '</section>' +
            '<section class="card"><h3>Knowledge and habits</h3><p>Knowing the ideas is half of it. The Health Check-up looks at the other half, your own money habits, and shows where you sit on both.</p>' +
            '<div class="row"><a class="btn" href="/learn/checkup">Do the Health Check-up</a></div></section>' +
            '<section class="card"><h3>Share your score</h3><p class="small muted">Shares your score and a link to the quiz, never your answers.</p>' +
            '<div class="row"><button type="button" class="btn ghost" data-share="' + esc(share) + '" data-share-url="' + esc(location.origin + "/quiz") + '">Share my score</button></div></section>' +
            '<section class="card"><h3>Your answers</h3><div class="review">' + QS.map(function (q, i) {
                var a = S.answers[q.id], ok = a === q.a;
                return '<div class="rv ' + (ok ? "ok" : "no") + '"><span class="q">' + (i + 1) + '. ' + esc(q.q) + '</span>' +
                    '<span class="small">' + (ok ? "&#10003; " : "Answer: ") + esc(q.o[q.a]) +
                    (ok ? "" : ' <span class="muted">(you said ' + (a === -1 || a === undefined ? "not sure" : "&ldquo;" + esc(q.o[a]) + "&rdquo;") + ')</span>') + '</span>' +
                    '<span class="small muted">' + esc(q.why) + '</span></div>';
            }).join("") + '</div></section>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="restart">Take the quiz again</button></div>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function top() { root.scrollIntoView({ block: "start" }); }

    view.addEventListener("change", function (e) {
        var s = e.target.closest("[data-research]");
        if (s) S.research[s.getAttribute("data-research")] = s.value || undefined;
    });
    view.addEventListener("click", function (e) {
        var t = e.target.closest("[data-act]");
        if (!t) return;
        var v = Number(t.getAttribute("data-v"));
        switch (t.getAttribute("data-act")) {
        case "start": S.step = "conf"; count("quiz_start"); break;
        case "conf": S.conf = v; S.step = "q"; S.i = 0; break;
        case "ans":
            if (S.answers[QS[S.i].id] === undefined) S.answers[QS[S.i].id] = v;
            render();
            return;
        case "next":
            if (S.i + 1 < QS.length) S.i++;
            else if (!D.member) {
                S.step = "gate";
                count("quiz_taster");
                store(TASTER_KEY, JSON.stringify({ v: D.version, conf: S.conf, answers: S.answers }));
            } else S.step = "research";
            break;
        case "skip": S.research = {}; send(); S.step = "results"; break;
        case "finish": send(); S.step = "results"; break;
        case "restart": S = { step: "conf", conf: null, i: 0, order: {}, answers: {}, research: {} }; break;
        default: return;
        }
        render();
        top();
    });
    render();
})();
