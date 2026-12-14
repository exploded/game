// The Scam Smart training (/scams/training): five short modules from
// #scam-data (ScamTraining in internal/handler/scam.go). Module 3 is a set of
// situations to decide on, with feedback straight after each answer; module 5
// is a quiz marked at the end. Progress lives in memory only: nothing is
// saved or sent. /stats/play counts starts and finishes, nothing else.
(function () {
    "use strict";

    // mark scores the final quiz: answers are option indexes. wrong lists the
    // questions missed or skipped, by index.
    function mark(quiz, answers) {
        var wrong = [];
        quiz.forEach(function (q, i) { if (answers[i] !== q.answer) wrong.push(i); });
        return { score: quiz.length - wrong.length, of: quiz.length, wrong: wrong };
    }
    // band is a short, kind line for a score. It never says someone is safe
    // from scams.
    function band(score, of) {
        if (score === of) return "Every one right";
        if (score >= of * 0.8) return "Well done";
        if (score >= of * 0.5) return "A good start";
        return "Worth another look";
    }

    if (typeof module !== "undefined") {
        module.exports = { mark: mark, band: band };
        return;
    }

    var root = document.querySelector("[data-scam-train]");
    var dataEl = document.getElementById("scam-data");
    if (!root || !dataEl) return;
    var D = JSON.parse(dataEl.textContent);
    var view = root.querySelector("[data-scam-view]");
    var MODULES = [
        { title: "How scammers gain your trust", mins: "2 min" },
        { title: "Recognising common scams", mins: "3 min" },
        { title: "Would you fall for this?", mins: "4 min" },
        { title: "Five habits that help protect you", mins: "1 min" },
        { title: "Test your scam awareness", mins: "3 min" }
    ];
    var S, started = false;
    function reset() {
        // m: 0 is the list of modules, 1 to 5 a module, 6 the result.
        S = { m: 0, done: {}, si: 0, picked: null, qi: 0, answers: [], res: null, busy: false };
    }
    reset();

    function esc(s) {
        return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function letter(i) { return "ABCDEFG"[i]; }
    function count(kind) {
        var body = new URLSearchParams({ kind: kind });
        if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
            fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
        }
    }
    // head is a module's progress bar and title. The title takes focus when a
    // module opens; within modules 3 and 5, after the first step, the new
    // situation or question does instead (noFocus), so it's what gets read.
    function head(n, noFocus) {
        return '<div class="progress"><div class="lbl"><span>Module ' + n + ' of ' + MODULES.length + '</span><button type="button" class="sc-link" data-act="home">All modules</button></div>' +
            '<div class="bar"><i style="width:' + Math.round(n / MODULES.length * 100) + '%"></i></div></div>' +
            '<h1 tabindex="-1"' + (noFocus ? "" : " data-focus") + '>' + esc(MODULES[n - 1].title) + '</h1>';
    }
    function next(n, label) {
        return '<div class="row">' + (n > 1 ? '<button type="button" class="btn ghost" data-act="go" data-v="' + (n - 1) + '">Back</button>' : "") +
            '<button type="button" class="btn" data-act="go" data-v="' + (n + 1) + '">' + esc(label || "Next: " + MODULES[n].title) + '</button></div>';
    }
    function habitsHTML() {
        return '<ol class="sc-habits">' + D.habits.map(function (h) {
            return '<li><b>' + esc(h.title) + '.</b> ' + esc(h.text) + '</li>';
        }).join("") + '</ol>';
    }

    function render() {
        [renderHome, renderTactics, renderTypes, renderScenario, renderHabits, renderQuiz, renderResult][S.m]();
        var h = view.querySelector("[data-focus]");
        if (h && started) h.focus({ preventScroll: true });
    }

    function renderHome() {
        view.innerHTML = '<section class="card hero"><div class="eyebrow">Scam Smart training</div><h1 tabindex="-1" data-focus>Learn to spot a scam</h1>' +
            '<p class="muted">Five short modules. You\'ll learn how scams work by deciding what you\'d do in everyday situations, then test yourself at the end.</p>' +
            '<div class="facts"><span class="fact">10 to 15 minutes</span><span class="fact">No sign-up</span><span class="fact">Nothing you answer is saved</span></div>' +
            '<div class="row"><button type="button" class="btn light" data-act="go" data-v="1">' + (started ? "Start from module 1" : "Start") + '</button></div></section>' +
            '<section class="card"><h2>The modules</h2><p class="small muted">Do them in order, or open any one.</p><div class="opts">' + MODULES.map(function (m, i) {
                return '<button type="button" class="opt" data-act="go" data-v="' + (i + 1) + '"><span class="k">' + (S.done[i + 1] ? "&#10003;" : i + 1) + '</span><span><b>' + esc(m.title) + '</b><br><span class="small muted">' + esc(m.mins) + (S.done[i + 1] ? " · done" : "") + '</span></span></button>';
            }).join("") + '</div></section>' +
            '<section class="card"><p>Worried about something happening right now? <a href="/scams/check">Do the 2-minute scam check</a> instead.</p></section>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function renderTactics() {
        view.innerHTML = '<section class="card">' + head(1) +
            '<p>Scams work on feelings, not on a lack of intelligence. Most use one or more of these six approaches. Once you can name them, they\'re much easier to notice.</p></section>' +
            D.tactics.map(function (t) {
                return '<section class="card"><h2>' + esc(t.title) + '</h2><p>' + esc(t.text) + '</p><p class="sc-example"><span class="small muted">For example</span>' + esc(t.example) + '</p></section>';
            }).join("") + '<section class="card">' + next(1) + '</section>';
    }

    function renderTypes() {
        view.innerHTML = '<section class="card">' + head(2) +
            '<p>These are the scams Australians meet most often. Open each one to see how it works and what gives it away.</p>' +
            D.types.map(function (t) {
                return '<details class="sc-type"><summary>' + esc(t.title) + '</summary><p>' + esc(t.how) + '</p><p class="small muted">Warning signs</p><ul class="sc-list">' +
                    t.signs.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join("") + '</ul></details>';
            }).join("") + next(2) + '</section>';
    }

    function renderScenario() {
        var c = D.scenarios[S.si], picked = S.picked, last = S.si + 1 === D.scenarios.length;
        var fb = "";
        if (picked !== null) {
            var o = c.o[picked];
            fb = '<div class="why ' + (o.right ? "ok" : "no") + '" tabindex="-1" data-feedback><b>' + (o.right ? "That\'s the safest choice." : "Many people would do the same, but it isn\'t the safest choice.") + '</b><span>' + esc(o.why) + '</span>' +
                (o.right ? "" : '<span><b>Safest:</b> ' + esc(c.o.filter(function (x) { return x.right; })[0].t) + '</span>') + '</div>' +
                '<div class="row"><button type="button" class="btn" data-act="scn">' + (last ? "Next: " + esc(MODULES[3].title) : "Next situation") + '</button></div>';
        }
        view.innerHTML = '<section class="card">' + head(3, S.si > 0) +
            '<p class="small muted" tabindex="-1"' + (S.si > 0 ? " data-focus" : "") + '>Situation ' + (S.si + 1) + ' of ' + D.scenarios.length + ' · ' + esc(c.title) + '</p>' +
            '<p class="sc-story">' + esc(c.story) + '</p><p class="qtext">' + esc(c.ask) + '</p>' +
            '<div class="opts">' + c.o.map(function (o, i) {
                var cls = picked === null ? "" : o.right ? " right" : i === picked ? " wrong" : "";
                return '<button type="button" class="opt' + cls + '" data-act="choose" data-v="' + i + '"' + (picked === null ? "" : " disabled") + '><span class="k">' + letter(i) + '</span><span>' + esc(o.t) + '</span></button>';
            }).join("") + '</div>' + fb +
            (picked === null ? '<div class="row"><button type="button" class="btn ghost" data-act="scnback">Back</button></div>' : "") + '</section>';
    }

    function renderHabits() {
        view.innerHTML = '<section class="card">' + head(4) +
            '<p>You don\'t need to remember every kind of scam. These five habits protect you against nearly all of them.</p>' + habitsHTML() + next(4) + '</section>';
    }

    function renderQuiz() {
        var q = D.quiz[S.qi], ans = S.answers[S.qi];
        view.innerHTML = '<section class="card">' + head(5, S.qi > 0) +
            '<p class="small muted">Question ' + (S.qi + 1) + ' of ' + D.quiz.length + '. You\'ll see the answers at the end.</p>' +
            '<p class="qtext" tabindex="-1"' + (S.qi > 0 ? " data-focus" : "") + '>' + esc(q.q) + '</p>' +
            '<div class="opts">' + q.o.map(function (o, i) {
                return '<button type="button" class="opt' + (ans === i ? " picked" : "") + '" data-act="quiz" data-v="' + i + '"><span class="k">' + letter(i) + '</span><span>' + esc(o) + '</span></button>';
            }).join("") + '</div>' +
            '<div class="row"><button type="button" class="btn ghost" data-act="quizback">Back</button></div></section>';
    }

    function renderResult() {
        var r = S.res;
        var review = r.wrong.length ? '<section class="card"><h2>The ones to look at again</h2><div class="review">' + r.wrong.map(function (i) {
            var q = D.quiz[i], a = S.answers[i];
            return '<div class="rv no"><span class="q">' + esc(q.q) + '</span>' +
                (a === undefined ? "" : '<span class="muted">You chose: ' + esc(q.o[a]) + '</span>') +
                '<span><b>Answer:</b> ' + esc(q.o[q.answer]) + '</span><span>' + esc(q.why) + '</span></div>';
        }).join("") + '</div></section>' : "";
        view.innerHTML = '<section class="card"><div class="eyebrow">Your result</div>' +
            '<div class="score-big"><strong>' + r.score + '</strong><span class="muted">out of ' + r.of + '</span></div>' +
            '<h1 tabindex="-1" data-focus>' + esc(band(r.score, r.of)) + '</h1>' +
            '<p>You\'ve finished the Scam Smart training. Knowing the warning signs helps, but nobody is immune: scammers keep changing their approach, and anyone can be caught on a busy day.</p></section>' +
            review +
            '<section class="card"><h2>The five habits</h2>' + habitsHTML() + '</section>' +
            '<section class="card"><h3>What next?</h3><div class="row">' +
            '<button type="button" class="btn ghost" data-act="again">Do the training again</button>' +
            '<button type="button" class="btn ghost" data-share="A free training on how to spot a scam, about 10 to 15 minutes, from The Investor Project." data-share-url="' + esc(location.origin + "/scams") + '">Share with family or a friend</button></div>' +
            '<p>If something is worrying you right now, <a href="/scams/check">do the 2-minute scam check</a>.</p></section>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function top() { root.scrollIntoView({ block: "start" }); }
    function go(m) {
        if (!started) { started = true; count("scam_train_start"); }
        if (S.m >= 1 && S.m <= 4 && m > S.m) S.done[S.m] = true;
        S.m = m;
        if (m === 3) { S.si = 0; S.picked = null; }
        if (m === 5) { S.qi = 0; S.answers = []; }
    }

    // settle ignores taps for a moment after a step is drawn, so the second
    // tap of a quick double tap can't land on an answer in the new step
    // before it's been read.
    function settle() {
        S.busy = true;
        setTimeout(function () { S.busy = false; }, 350);
    }

    view.addEventListener("click", function (e) {
        var t = e.target.closest("[data-act]");
        if (!t || S.busy) return;
        var v = Number(t.getAttribute("data-v"));
        switch (t.getAttribute("data-act")) {
        case "home": S.m = 0; break;
        case "go": go(v); break;
        case "choose":
            // The feedback takes focus so it's read out; the page doesn't jump.
            S.picked = v;
            renderScenario();
            settle();
            var fb = view.querySelector("[data-feedback]");
            if (fb) { fb.focus({ preventScroll: true }); fb.scrollIntoView({ block: "nearest" }); }
            return;
        case "scn":
            if (S.si + 1 < D.scenarios.length) { S.si++; S.picked = null; }
            else go(4);
            break;
        case "scnback":
            if (S.si > 0) { S.si--; S.picked = null; }
            else go(2);
            break;
        case "quiz":
            S.busy = true;
            S.answers[S.qi] = v;
            renderQuiz();
            setTimeout(function () {
                if (S.qi + 1 < D.quiz.length) S.qi++;
                else { S.res = mark(D.quiz, S.answers); S.done[5] = true; S.m = 6; count("scam_train_finish"); }
                render();
                top();
                settle();
            }, 220);
            return;
        case "quizback":
            if (S.qi > 0) S.qi--;
            else S.m = 4;
            break;
        case "again": reset(); started = false; go(1); break;
        default: return;
        }
        render();
        top();
        settle();
    });
    render();
})();
