// FROZEN REFERENCE (do not edit): a copy of pages/src/engine/signals.mjs at commit 73d58d9 (next, 28 Nov 2026), kept for the
// equality tests of the signal architecture (tests/sensors.test.mjs and later tasks): the new sensor views must
// reproduce what this code held. The live module may change; this copy must not.
// Only change: its two imports point at the live modules (../../../pages/src/engine/...).

// The change signals (spec docs/superpowers/specs/2026-11-26-paceline-change-signals-design.md, "The
// design" and "Details settled after the builder check"). The turn clocks name a new owner from
// who holds the front; this module says whether the road agrees: the overtaker rides in the wind, the old
// puller was in the wind on his pull, is in the draft now and has fallen back. Pure functions on a
// per-rider history of draft and road position, so they can be tested with node --test and replayed.
// Why (26 Nov 2026): a rider beside the puller who is still in his draft made the clock change owner
// after 3 s (or 20 s for an off-plan rider) although nothing had changed hands; the draft profile of a
// real change is characteristic (user, 26 Nov 2026).
// User decision (26 Nov 2026, "erstmal die Wechsel-Uhr stabilisieren"): first make the change clock
// stable; the thresholds below are starting values, the user picks the final ones after a replay.
// The rule (user, 27 Nov 2026: "Yes, s2 or s3"; fallback 8 s): a change is ok when s1 and s4 are on and
// s2 or s3 is. Replay over all races (puller right over the judged seconds): next 93.75 %, all four signals
// 94.85 %, s1 and s4 and (s2 or s3) 95.52 %; Z17 back to next's level. On in the mod since then
// (turns.mjs turnsStep, option signals).
import {ROT_MAX_AGE_MS} from '../../../pages/src/engine/rotation.mjs';
import {MAX_AGE_MS} from '../../../pages/src/engine/recording.mjs';

export const SIG_TO_OUT = 5;                // 1: the overtaker's mean draft in the last SIG_RECENT_MS is at most 5 ...
export const SIG_FROM_WIND = 10;            // 2: the old puller's draft on his pull was at most 10 ...
export const SIG_FROM_WIND_SHARE = 0.8;     // ... in at least 80 % of his samples
export const SIG_FROM_IN = 20;              // 3: the old puller's mean draft in the last SIG_IN_MS is at least 20
export const SIG_POS_M = 3;                 // 4: the overtaker is at least 3 m ahead of the old puller (mean)
export const SIG_RECENT_MS = 3000;          // the window of signals 1 and 4
export const SIG_IN_MS = 2000;              // the window of signal 3
export const SIG_GAP_MS = 6000;             // signal 2 stops this far back: the old puller drops into the draft ...
export const SIG_FROM_SKIP_MS = 3000;       // ... and starts this long after he took over (his settling in)
export const SIG_HISTORY_MS = 120000;       // samples are kept for 2 min
export const SIG_FALLBACK_MS = 8000;        // signals computable but never ok: the change is made after this (8 s: user, 27 Nov 2026)

const SHORT_PULL_S = 3;                     // a signal 2 window shorter than this counts as on


// Add this step's samples. One sample per plan rider (and me) with a fresh row: {t: now, d: draft or null,
// x: road position or null, w: power (W) or null, v: speed (km/h) or null}. w and v are only observed
// (changeObs), never part of the change signals; a missing value is null, never 0. Fresh = the age limits of alignedPositions (me MAX_AGE_MS, others
// ROT_MAX_AGE_MS); a stale row adds nothing. `positions` is alignedPositions' output. Returns a new object.
// Samples are stamped with the engine step's `now` (ms): callers pass the same clock as `now` to
// changeSignals and for `fromSince`. A sample is dropped once it is SIG_HISTORY_MS back or older.
export function signalHistory(prev, {now, nearby, positions, riderIds, selfId}) {
    const xOf = new Map();
    for (const p of positions || []) {
        xOf.set(p.id, p.x);
    }
    const out = {};
    for (const [id, samples] of Object.entries(prev || {})) {
        if (riderIds.has(id) || id === selfId) {
            const kept = samples.filter(s => s.t > now - SIG_HISTORY_MS);
            if (kept.length) {
                out[id] = kept;
            }
        }
    }
    for (const e of nearby || []) {
        const id = String(e.athleteId);
        const me = e.self === true || id === selfId;
        if (!(riderIds.has(id) || me)) {
            continue;
        }
        if (!((e.age ?? 0) < (me ? MAX_AGE_MS : ROT_MAX_AGE_MS))) {
            continue;
        }
        const d = e.state?.draft;
        const x = xOf.get(id);
        const w = e.state?.power;
        const v = e.state?.speed;
        const sample = {t: now, d: Number.isFinite(d) ? d : null, x: Number.isFinite(x) ? x : null,
                        w: Number.isFinite(w) ? w : null, v: Number.isFinite(v) ? v : null};
        out[id] = out[id] ? [...out[id], sample] : [sample];
    }
    for (const id of Object.keys(out)) {
        if (!(riderIds.has(id) || id === selfId)) {
            delete out[id];
        }
    }
    return out;
}


const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
const drafts = samples => samples.filter(s => s.d !== null).map(s => s.d);


// The four signals for a change from `from` (the owner) to `to` (the new front rider) at `now`, or null
// where a window holds too little data. `fromSince` = when `from` became owner (ms). `opts` overrides
// {toOut, fromWind, fromWindShare, fromIn, posM}. Result: on = [s1, s2, s3, s4] (true / false / null), gone =
// `from` has no sample in the last SIG_RECENT_MS (then only s1 counts), computable = s1 and s4 not null and
// at least one of s2, s3 not null, ok = s1 and s4 on and s2 or s3 on (user, 27 Nov 2026: "Yes, s2 or s3").
export function changeSignals(hist, {now, from, to, fromSince, opts = {}}) {
    const toOut = opts.toOut ?? SIG_TO_OUT;
    const fromWind = opts.fromWind ?? SIG_FROM_WIND;
    const fromWindShare = opts.fromWindShare ?? SIG_FROM_WIND_SHARE;
    const fromIn = opts.fromIn ?? SIG_FROM_IN;
    const posM = opts.posM ?? SIG_POS_M;
    const fromH = hist?.[from] || [];
    const toH = hist?.[to] || [];

    const toRecent = toH.filter(s => s.t > now - SIG_RECENT_MS);
    const toD = drafts(toRecent);
    const s1 = toD.length < 2 ? null : mean(toD) <= toOut;

    const gone = !fromH.some(s => s.t > now - SIG_RECENT_MS);
    if (gone) {
        return {on: [s1, null, null, null], gone, computable: s1 !== null, ok: s1 === true};
    }

    // 2: in the wind on his pull. Few samples: a short pull counts as on, a long window with under half
    // its seconds present is unknown.
    // The start is clamped to what the history can hold, or a pull over ~230 s would always be unknown.
    // A `fromSince` that is not a number leaves the window unknown.
    const lo = Math.max(fromSince + SIG_FROM_SKIP_MS, now - SIG_HISTORY_MS);
    const hi = now - SIG_GAP_MS;
    const w = (hi - lo) / 1000;
    const pull = drafts(fromH.filter(s => s.t >= lo && s.t <= hi));
    let s2;
    if (!Number.isFinite(fromSince)) {
        s2 = null;
    } else if (pull.length < 3 && w < SHORT_PULL_S) {
        s2 = true;
    } else if (pull.length < w / 2) {
        s2 = null;
    } else {
        s2 = pull.filter(d => d <= fromWind).length / pull.length >= fromWindShare;
    }

    // 3: in the draft now
    const inD = drafts(fromH.filter(s => s.t > now - SIG_IN_MS));
    const s3 = inD.length ? mean(inD) >= fromIn : null;

    // 4: fell back; only the times both riders have a position
    const fromX = new Map();
    for (const s of fromH) {
        if (s.x !== null && s.t > now - SIG_RECENT_MS) {
            fromX.set(s.t, s.x);
        }
    }
    const diff = [];
    for (const s of toRecent) {
        if (s.x !== null && fromX.has(s.t)) {
            diff.push(s.x - fromX.get(s.t));
        }
    }
    const s4 = diff.length < 2 ? null : mean(diff) >= posM;

    const on = [s1, s2, s3, s4];
    const computable = s1 !== null && s4 !== null && (s2 !== null || s3 !== null);
    return {on, gone, computable, ok: s1 === true && s4 === true && (s2 === true || s3 === true)};
}


// Watts and speed of a change, for the observer only (user, 26 Nov 2026: "dazunehmen aber nur zum
// beobachten"): neither value reaches changeSignals, `on`, `ok`, `computable` or the change rule. Over the
// last SIG_RECENT_MS: wFrac = the overtaker's mean power / his plan watts (2 decimals), dv = mean of his
// speed minus the old puller's (km/h, 1 decimal) over the times both have a speed. null where a value is
// unknown: under 2 samples, or planWatts not above 0.
export function changeObs(hist, {now, from, to, planWatts}) {
    const toRecent = (hist?.[to] || []).filter(s => s.t > now - SIG_RECENT_MS);
    const ws = toRecent.filter(s => Number.isFinite(s.w)).map(s => s.w);
    const wFrac = ws.length >= 2 && planWatts > 0 ? Math.round(mean(ws) / planWatts * 100) / 100 + 0 : null;
    const fromV = new Map();
    for (const s of hist?.[from] || []) {
        if (Number.isFinite(s.v) && s.t > now - SIG_RECENT_MS) {
            fromV.set(s.t, s.v);
        }
    }
    const dvs = [];
    for (const s of toRecent) {
        if (Number.isFinite(s.v) && fromV.has(s.t)) {
            dvs.push(s.v - fromV.get(s.t));
        }
    }
    const dv = dvs.length >= 2 ? Math.round(mean(dvs) * 10) / 10 + 0 : null;   // + 0: no -0
    return {wFrac, dv};
}
