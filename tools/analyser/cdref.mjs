// The countdown against the reference countdown, two runs A and B side by side, on descents too (rule E of the
// descent sprint plan, 17 Dec 2026). A query on the stored outputs: no run is replayed and no file of the runner is
// read, so every stored run stays current. Positions and seconds only: no name, no Zwift id.
//
// Per view (me: the view's plan position; ref: the race's reference) a second s is judged unless
// - ref.ctx[s] is 'start';
// - s lies in the climb part of a reference hill: h.start <= s <= h.climbEnd, for a hill without descentOnly;
// - A's or B's live terrain shows a climb at s: x.terr[s] has a mode and no descent;
// - s lies in a range [from, to) of the race's flags.unjudgedS.
// A run shows a countdown at s when toMy[s] is a number and mine[s] is not set.
// - Class 1, the error: on judged seconds with ref.countdown[me][s] a number, |toMy[s] - ref.countdown[me][s]|. Seconds
//   both runs show: count, each run's mean error, the sum of B's error minus A's. Seconds one run shows: count, mean.
// - Class 2, a countdown during my own turn: judged seconds inside a reference turn of mine (ref.turns, who === me,
//   start to end) in which the run shows a countdown, counted per run.
// Each class also for the descent seconds alone: x.terr[s].descent is true in A or B.
import {viewsOf} from './changes.mjs';
import {readOutput} from './runs.mjs';
import {referenceOf} from './web/data.mjs';

export const STRETCH_MIN_S = 3;           // a stretch of both: |B's error - A's| at least this in every second

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const shows = (run, s) => isNum(run.toMy?.[s]) && !run.mine?.[s];
const climbAt = (terr, s) => Boolean(terr?.[s]?.mode) && !terr[s].descent;
const descentAt = (terr, s) => terr?.[s]?.descent === true;


// Every second of one view, classified: [{s, judged, descent, cls1, cls2, eA, eB}] for s in [0, ref.N). eA and eB are
// the runs' errors (class 1) or true (class 2) where that run shows a countdown, else null. a, b: {toMy, mine, terr}.
export function cdrefSeconds(ref, me, a, b, {unjudgedS = []} = {}) {
    const climbs = (ref.hills ?? []).filter(h => !h.descentOnly);
    const turns = (ref.turns ?? []).filter(t => t.who === me);
    const cd = ref.countdown?.[me] ?? [];
    const out = [];
    for (let s = 0; s < ref.N; s++) {
        const judged = ref.ctx?.[s] !== 'start'
            && !climbs.some(h => h.start <= s && s <= h.climbEnd)
            && !climbAt(a.terr, s) && !climbAt(b.terr, s)
            && !unjudgedS.some(([from, to]) => from <= s && s < to);
        const descent = descentAt(a.terr, s) || descentAt(b.terr, s);
        const cls1 = judged && isNum(cd[s]);
        const cls2 = judged && turns.some(t => t.start <= s && s <= t.end);
        const err = run => (!shows(run, s) ? null : cls1 ? Math.abs(run.toMy[s] - cd[s]) : cls2 ? true : null);
        out.push({s, judged, descent, cls1, cls2, eA: err(a), eB: err(b)});
    }
    return out;
}


const zero = () => ({both: {n: 0, errA: 0, errB: 0}, onlyA: {n: 0, err: 0}, onlyB: {n: 0, err: 0}, cls2: {A: 0, B: 0}});

function add(t, x) {
    if (x.cls1) {
        if (x.eA !== null && x.eB !== null) {
            t.both.n++;
            t.both.errA += x.eA;
            t.both.errB += x.eB;
        } else if (x.eA !== null) {
            t.onlyA.n++;
            t.onlyA.err += x.eA;
        } else if (x.eB !== null) {
            t.onlyB.n++;
            t.onlyB.err += x.eB;
        }
    }
    if (x.cls2) {
        t.cls2.A += x.eA !== null ? 1 : 0;
        t.cls2.B += x.eB !== null ? 1 : 0;
    }
}

function merge(t, u) {
    for (const k of ['n', 'errA', 'errB']) {
        t.both[k] += u.both[k];
    }
    for (const side of ['onlyA', 'onlyB']) {
        t[side].n += u[side].n;
        t[side].err += u[side].err;
    }
    t.cls2.A += u.cls2.A;
    t.cls2.B += u.cls2.B;
}

const mean1 = (sum, n) => (n ? Math.round(10 * sum / n) / 10 : null);

// The figures of one scope as shown: means to one decimal, B minus A in whole seconds; the error sums kept exact.
function shown(t) {
    return {
        both: {n: t.both.n, meanA: mean1(t.both.errA, t.both.n), meanB: mean1(t.both.errB, t.both.n),
               diff: Math.round(t.both.errB - t.both.errA), errA: t.both.errA, errB: t.both.errB},
        onlyA: {n: t.onlyA.n, mean: mean1(t.onlyA.err, t.onlyA.n), err: t.onlyA.err},
        onlyB: {n: t.onlyB.n, mean: mean1(t.onlyB.err, t.onlyB.n), err: t.onlyB.err},
        cls2: {...t.cls2},
    };
}


// The raw sums of one view's seconds: {all, descent}.
export function cdrefTally(seconds) {
    const res = {all: zero(), descent: zero()};
    for (const x of seconds) {
        add(res.all, x);
        if (x.descent) {
            add(res.descent, x);
        }
    }
    return res;
}


// The stretches of one view read by hand: consecutive class-1 seconds both runs show with B's error minus A's of the
// same sign and at least STRETCH_MIN_S, and consecutive class-1 seconds only one run shows. [{from, to, lengthS, kind,
// diff, err, descentS}] in time order: kind 'B lower' (B's error below A's), 'B higher', 'only A', 'only B'; diff the
// summed B minus A (both), err the summed error of the side that shows (one side), the other null; descentS its
// descent seconds.
export function cdrefStretches(seconds) {
    const kindOf = x => {
        if (!x.cls1) {
            return null;
        }
        if (x.eA !== null && x.eB !== null) {
            const d = x.eB - x.eA;
            return Math.abs(d) < STRETCH_MIN_S ? null : d < 0 ? 'B lower' : 'B higher';
        }
        return x.eA !== null ? 'only A' : x.eB !== null ? 'only B' : null;
    };
    const out = [];
    let cur = null;
    for (const x of seconds) {
        const kind = kindOf(x);
        if (cur && kind === cur.kind && x.s === cur.to + 1) {
            cur.to = x.s;
        } else {
            cur = kind ? {from: x.s, to: x.s, kind, diff: 0, err: 0, descentS: 0} : null;
            if (cur) {
                out.push(cur);
            }
        }
        if (cur) {
            if (kind === 'only A' || kind === 'only B') {
                cur.err += kind === 'only A' ? x.eA : x.eB;
            } else {
                cur.diff += x.eB - x.eA;
            }
            cur.descentS += x.descent ? 1 : 0;
        }
    }
    return out.map(c => {
        const one = c.kind === 'only A' || c.kind === 'only B';
        return {from: c.from, to: c.to, lengthS: c.to - c.from + 1, kind: c.kind,
                diff: one ? null : Math.round(c.diff), err: one ? Math.round(c.err) : null, descentS: c.descentS};
    });
}


// The views both runs can be measured on, in A's order: [{race, view, rec}], and those left out [{view, why}]. A view
// goes as `changes` counts it (viewsOf: no excluded or chaos-only recording, no stale or gone view), only when present in
// both runs.
function pairViews(stores, idA, idB, races) {
    const A = viewsOf(stores, idA, races);
    const B = viewsOf(stores, idB, races);
    const why = new Map();
    const note = (view, text) => why.set(view, [...(why.get(view) ?? []), text]);
    const inB = new Set(B.used.map(v => v.view));
    const inA = new Set(A.used.map(v => v.view));
    const skippedA = new Map(A.skipped.map(x => [x.view, x.why]));
    const skippedB = new Map(B.skipped.map(x => [x.view, x.why]));
    for (const view of new Set([...skippedA.keys(), ...skippedB.keys()])) {
        const a = skippedA.get(view);
        const b = skippedB.get(view);
        if (a && a === b) {
            note(view, a);
        } else {
            if (a) {
                note(view, `${a} in A`);
            }
            if (b) {
                note(view, `${b} in B`);
            }
        }
    }
    for (const v of A.used) {
        if (!inB.has(v.view) && !skippedB.has(v.view)) {
            note(v.view, 'not in B');
        }
    }
    for (const v of B.used) {
        if (!inA.has(v.view) && !skippedA.has(v.view)) {
            note(v.view, 'not in A');
        }
    }
    const used = A.used.filter(v => inB.has(v.view));
    return {used, skipped: [...why.entries()].map(([view, list]) => ({view, why: list.join(', ')}))};
}


// The measure of run B against run A. stores: withStores' {runs, inputs, ctx}; A, B: resolved runs ({id}); races: the
// race keys (null: all); view: a view id whose stretches are listed (it must be measured). Returns {views: [{race,
// view, pos, all, descent}], total: {all, descent}, skipped: [{view, why}], stretches (with view, else null)}; each
// scope {both: {n, meanA, meanB, diff, errA, errB}, onlyA: {n, mean, err}, onlyB: {n, mean, err}, cls2: {A, B}}.
export function cdref(stores, A, B, {races = null, view = null} = {}) {
    const {runs, inputs, ctx} = stores;
    const {used, skipped} = pairViews(stores, A.id, B.id, races);
    const posOf = id => ctx.views.get(id)?.pos;
    const refs = new Map();
    const total = {all: zero(), descent: zero()};
    const views = [];
    let stretches = null;
    for (const v of used) {
        const fields = ['toMy', 'mine', 'x.terr'];
        const a = readOutput(runs, A.id, v.view, fields);
        const b = readOutput(runs, B.id, v.view, fields);
        if (!Array.isArray(a['x.terr']) || !Array.isArray(b['x.terr'])) {
            skipped.push({view: v.view, why: 'no terrain stored'});
            continue;
        }
        if (!refs.has(v.race)) {
            refs.set(v.race, referenceOf(inputs, v.race));
        }
        const me = posOf(v.view);
        const seconds = cdrefSeconds(refs.get(v.race), me,
                                     {toMy: a.toMy, mine: a.mine, terr: a['x.terr']},
                                     {toMy: b.toMy, mine: b.mine, terr: b['x.terr']},
                                     {unjudgedS: ctx.races.get(v.race)?.flags?.unjudgedS ?? []});
        const t = cdrefTally(seconds);
        merge(total.all, t.all);
        merge(total.descent, t.descent);
        views.push({race: v.race, view: v.view, pos: me, all: shown(t.all), descent: shown(t.descent)});
        if (v.view === view) {
            stretches = cdrefStretches(seconds);
        }
    }
    if (view !== null && stretches === null) {
        const left = skipped.find(x => x.view === view);
        throw new Error(left ? `view ${view} is left out: ${left.why}` : `no view ${view} in both runs`);
    }
    return {views, total: {all: shown(total.all), descent: shown(total.descent)}, skipped, stretches};
}
