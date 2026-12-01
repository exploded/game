// The Health Check-up (/learn/checkup). Questions about the player's own
// money habits, from #checkup-data (CheckUp in internal/handler/quiz.go).
// Like the calculators, the answers stay on this device: nothing is sent or
// saved, and only a count of finished check-ups goes to /stats/play. The
// knowledge-and-habits chart reads the money quiz's last score, which quiz.js
// keeps in localStorage ("mq-knowledge").
(function () {
    "use strict";

    var CUT = 0.6; // where the chart's quadrants split, on both axes
    var QUADS = {
        strong: ["Strong foundations", "You know your stuff and it shows in your habits. Keep reviewing once a year."],
        know: ["Know it, not yet doing it", "You understand the ideas; the next step is turning them into habits. The next steps above are the place to start."],
        instinct: ["Good instincts", "Your habits are sound. Learning the why behind them will help with bigger decisions. The money quiz's learning path is the place to start."],
        begin: ["A useful place to begin", "Start small: one habit from the steps above and one course from the money quiz's learning path."]
    };

    // areaScores adds up each area's scored answers (0 to 3 each). answers
    // maps question id to the chosen option, -1 for the not-scored answer.
    function areaScores(areas, questions, answers) {
        var out = {};
        areas.forEach(function (a) { out[a.key] = { sum: 0, max: 0, n: 0 }; });
        questions.forEach(function (q) {
            var a = answers[q.id];
            if (a === undefined || a === -1) return;
            out[q.area].sum += q.s[a]; out[q.area].max += 3; out[q.area].n++;
        });
        return out;
    }
    // status is an area's label and style: an average of 2.5 or more is on
    // track, 1.5 or more worth a look, less is where to start.
    function status(v) {
        if (!v.n) return ["Not yet investing", "st-na"];
        var avg = v.sum / v.n;
        return avg >= 2.5 ? ["On track", "st-good"] : avg >= 1.5 ? ["Worth a look", "st-warn"] : ["Start here", "st-start"];
    }
    // habits is the share of all possible points, 0 to 1.
    function habits(scores) {
        var sum = 0, max = 0;
        Object.keys(scores).forEach(function (k) { sum += scores[k].sum; max += scores[k].max; });
        return max ? sum / max : 0;
    }
    // quadrant names where knowledge k and habits h (0 to 1) put someone.
    function quadrant(k, h) {
        return k >= CUT ? (h >= CUT ? "strong" : "know") : (h >= CUT ? "instinct" : "begin");
    }

    if (typeof module !== "undefined") {
        module.exports = { areaScores: areaScores, status: status, habits: habits, quadrant: quadrant, CUT: CUT };
        return;
    }

    var root = document.querySelector("[data-checkup]");
    var dataEl = document.getElementById("checkup-data");
    if (!root || !dataEl) return;
    var D = JSON.parse(dataEl.textContent);
    var view = root.querySelector("[data-checkup-view]");
    var QS = D.questions, AREAS = {};
    D.areas.forEach(function (a) { AREAS[a.key] = a; });
    var S = { step: "intro", i: 0, answers: {} };

    function esc(s) {
        return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function letter(i) { return "ABCDEFG"[i]; }
    function chips(links) {
        return '<div class="chips">' + links.map(function (l) {
            return '<a class="chip" href="' + esc(l.url) + '"><em>' + esc(l.kind) + ' &middot;</em> ' + esc(l.title) + '</a>';
        }).join("") + '</div>';
    }
    function knowledge() {
        try {
            var v = parseFloat(localStorage.getItem("mq-knowledge"));
            return v >= 0 && v <= 1 ? v : null;
        } catch (e) { return null; }
    }
    var RINGS = '<svg class="rings" width="260" height="260" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="21.5" cy="18.5" r="13" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="22.5" cy="17.5" r="8" fill="none" stroke="#fff" stroke-width="1.2"/><circle cx="23.3" cy="17" r="3.5" fill="#d9a064"/></svg>';

    function render() {
        if (S.step === "intro") {
            view.innerHTML = '<section class="card hero">' + RINGS +
                '<div class="eyebrow">For members</div><h1>Your financial health check-up</h1>' +
                '<p class="muted">' + QS.length + ' questions about your own money habits: spending, your safety net, super, protection, goals and how you invest. You\'ll get a simple picture of each area and one practical next step for it.</p>' +
                '<div class="facts"><span class="fact">About 4 minutes</span><span class="fact">Private: only you see it</span><span class="fact">No right or wrong answers</span></div>' +
                '<div class="row"><button type="button" class="btn light" data-act="start">Start the check-up</button></div></section>' +
                '<p class="small muted">Answer for how things are now, not how you\'d like them to be. Your answers stay on this device: they aren\'t sent to us or saved, and there\'s no score to share.</p>' +
                '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
            return;
        }
        if (S.step === "q") {
            var q = QS[S.i], ans = S.answers[q.id];
            var opts = q.o.map(function (o, i) {
                return '<button type="button" class="opt' + (ans === i ? " picked" : "") + '" data-act="ans" data-v="' + i + '"><span class="k">' + letter(i) + '</span><span>' + esc(o) + '</span></button>';
            }).join("") + (q.na ? '<button type="button" class="opt unsure' + (ans === -1 ? " picked" : "") + '" data-act="ans" data-v="-1"><span class="k">&ndash;</span><span>' + esc(q.na) + '</span></button>' : "");
            view.innerHTML = '<section class="card"><div class="progress"><div class="lbl"><span>' + esc(AREAS[q.area].name) + '</span><span>' + (S.i + 1) + ' of ' + QS.length + '</span></div>' +
                '<div class="bar"><i style="width:' + Math.round((S.i + 1) / QS.length * 100) + '%"></i></div></div>' +
                '<p class="qtext">' + esc(q.q) + '</p><div class="opts">' + opts + '</div>' +
                '<div class="row"><button type="button" class="btn ghost" data-act="back"' + (S.i === 0 ? " disabled" : "") + '>Back</button></div></section>';
            return;
        }
        var sc = areaScores(D.areas, QS, S.answers), keys = D.areas.map(function (a) { return a.key; });
        var onTrack = keys.filter(function (k) { return status(sc[k])[0] === "On track"; }).length;
        view.innerHTML = '<section class="card"><div class="eyebrow">Your check-up</div>' +
            '<div class="score-big"><strong>' + onTrack + '</strong><span class="muted">of ' + keys.length + ' areas on track</span></div>' +
            '<p>Below is each area with one practical step. Start with the ones marked &ldquo;Start here&rdquo;.</p></section>' +
            '<section class="card">' + keys.map(function (k) {
                var v = sc[k], st = status(v), dots = v.n ? Math.round(v.sum / v.n / 3 * 5) : 0;
                var step = st[0] === "On track" ? '<p class="small muted">Nothing urgent here. Keep doing what you\'re doing.</p>'
                    : '<p class="small"><b>Next step:</b> ' + esc(st[0] === "Not yet investing" ? "Try investing with play money in the share game first, and see how you react when prices move." : AREAS[k].action) + '</p>';
                return '<div class="hc-area"><div class="hd"><h3>' + esc(AREAS[k].name) + '</h3><span class="status ' + st[1] + '">' + st[0] + '</span></div>' +
                    (v.n ? '<div class="dots" aria-label="' + dots + ' of 5">' + [0, 1, 2, 3, 4].map(function (i) { return '<i class="' + (i < dots ? "on" : "") + '"></i>'; }).join("") + '</div>' : "") +
                    step + chips(AREAS[k].links) + '</div>';
            }).join("") + '</section>' + matrix(knowledge(), habits(sc)) +
            '<div class="row"><button type="button" class="btn ghost" data-act="restart">Start again</button></div>' +
            '<p class="disclaimer">' + esc(D.disclaimer) + '</p>';
    }

    function matrix(k, h) {
        if (k === null) {
            return '<section class="card"><h3>Where you sit: knowledge and habits</h3>' +
                '<p class="small muted">Take the money quiz as well to see where you sit on this chart: what you know against what you do.</p>' +
                svg(null, null) + '<div class="row"><a class="btn ghost" href="/quiz">Take the money quiz</a></div></section>';
        }
        var qd = QUADS[quadrant(k, h)];
        return '<section class="card"><h3>Where you sit: knowledge and habits</h3><div class="quad">' + svg(k, h) +
            '<div style="display:flex;flex-direction:column;gap:6px;min-width:0"><div><span class="band">' + esc(qd[0]) + '</span></div><p>' + esc(qd[1]) + '</p>' +
            '<p class="small muted">Knowledge ' + Math.round(k * 100) + '% from your last money quiz &middot; habits ' + Math.round(h * 100) + '% from this check-up.</p></div></div></section>';
    }

    function svg(k, h) {
        var X0 = 36, Y0 = 8, W = 250, H = 250, cx = X0 + W * CUT, cy = Y0 + H * (1 - CUT);
        var lbl = function (x, y, t) {
            return '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--mq-muted)">' +
                t.split("|").map(function (s, i) { return '<tspan x="' + x + '" dy="' + (i ? 13 : 0) + '">' + s + '</tspan>'; }).join("") + '</text>';
        };
        var dot = k === null ? "" : '<circle cx="' + (X0 + W * k) + '" cy="' + (Y0 + H * (1 - h)) + '" r="9" fill="var(--mq-blue)" stroke="var(--mq-surface)" stroke-width="3"/>' +
            '<text x="' + (X0 + W * k) + '" y="' + (Y0 + H * (1 - h) - 14) + '" text-anchor="middle" font-size="11" font-weight="700" fill="var(--mq-ink)">You</text>';
        return '<svg class="chart" viewBox="0 0 300 300" role="img" aria-label="Knowledge against habits chart">' +
            '<rect x="' + X0 + '" y="' + Y0 + '" width="' + W + '" height="' + H + '" rx="10" fill="var(--mq-surface2)" stroke="var(--mq-line)"/>' +
            '<rect x="' + cx + '" y="' + Y0 + '" width="' + (X0 + W - cx) + '" height="' + (cy - Y0) + '" fill="var(--mq-good-bg)"/>' +
            '<line x1="' + cx + '" y1="' + Y0 + '" x2="' + cx + '" y2="' + (Y0 + H) + '" stroke="var(--mq-line)" stroke-width="1.5" stroke-dasharray="4 4"/>' +
            '<line x1="' + X0 + '" y1="' + cy + '" x2="' + (X0 + W) + '" y2="' + cy + '" stroke="var(--mq-line)" stroke-width="1.5" stroke-dasharray="4 4"/>' +
            lbl((X0 + cx) / 2, Y0 + 40, "Good|instincts") + lbl((cx + X0 + W) / 2, Y0 + 40, "Strong|foundations") +
            lbl((X0 + cx) / 2, cy + 60, "A useful place|to begin") + lbl((cx + X0 + W) / 2, cy + 60, "Know it, not|yet doing it") +
            '<text x="' + (X0 + W / 2) + '" y="' + (Y0 + H + 26) + '" text-anchor="middle" font-size="11" font-weight="700" fill="var(--mq-ink)">Knowledge (quiz) &rarr;</text>' +
            '<text transform="translate(16 ' + (Y0 + H / 2) + ') rotate(-90)" text-anchor="middle" font-size="11" font-weight="700" fill="var(--mq-ink)">Habits (check-up) &rarr;</text>' +
            dot + '</svg>';
    }

    function top() { root.scrollIntoView({ block: "start" }); }

    view.addEventListener("click", function (e) {
        var t = e.target.closest("[data-act]");
        if (!t) return;
        switch (t.getAttribute("data-act")) {
        case "start": S.step = "q"; S.i = 0; break;
        case "ans":
            if (S.busy) return; // a second tap while it moves on
            S.busy = true;
            S.answers[QS[S.i].id] = Number(t.getAttribute("data-v"));
            render();
            setTimeout(function () {
                if (S.i + 1 === QS.length) {
                    S.step = "results";
                    var body = new URLSearchParams({ kind: "checkup_done" });
                    if (!(navigator.sendBeacon && navigator.sendBeacon("/stats/play", body))) {
                        fetch("/stats/play", { method: "POST", body: body, keepalive: true }).catch(function () {});
                    }
                } else S.i++;
                S.busy = false;
                render();
                top();
            }, 220);
            return;
        case "back": if (S.i > 0) S.i--; break;
        case "restart": S = { step: "q", i: 0, answers: {} }; break;
        default: return;
        }
        render();
        top();
    });
    render();
})();
