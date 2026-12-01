// Live terrain (spec docs/superpowers/specs/2026-11-27-paceline-live-terrain-design.md, "The design" and
// "Details settled after the builder check"). The turn clocks need to know when the team is on a climb or
// a descent: the countdown pauses there (rotation.mjs hillMode). Until now that came from the route
// profile (terrain.mjs) or from my own live grade alone (rotation.mjs climbState). This module decides
// from what the road does to the group: my grade, the group's speed relative to its own flat speed, and
// the group's draft (a climbing group rides apart and in no draft, a descending one tucks in with a
// lot of draft). Pure functions, so they can be tested with node --test and replayed.
// User decision (27 Nov 2026: "live signals primary"): grade, relative speed and draft decide, the route
// profile is only foresight ("ob wir überhaupt noch das Streckenprofil brauchen ..."): a hill of the
// same kind within PRE_M ahead makes the evidence needed for the start half as big.
// The thresholds below were the starting values; after the replay the user kept them all and picked SCORE_IN 12.
// Evidence, not a rule: per kind of hill (climb, descent) a score moves by one per 1 Hz sample, +1 when
// at least 2 of its 3 indicators are on, -1 when none is, unchanged otherwise. A hill starts when the
// score reaches SCORE_IN and ends when it falls to 0, so a few samples of counter-grade (a bump on a
// descent) do not end it. Missing input = indicator off.
import {ROT_MAX_AGE_MS} from './rotation.mjs';
import {MAX_AGE_MS} from './recording.mjs';

export const G_UP = 3;                      // grade (%) of a climb; a descent is at most -3
export const V_UP = 0.8;                    // climb: group speed at most 0.8 of its flat speed
export const V_DOWN = 1.2;                  // descent: at least 1.2 of it
export const D_UP = 20;                     // climb: group draft (W) at most 20
export const D_DOWN = 250;                  // descent: at least 250
// SCORE_IN 12: user, 27 Nov 2026, after the replay: "Beides 12" (live terrain and the hill end on, SCORE_IN 12;
// replay without foresight: silent seconds on hills 8070 -> 5655, puller right unchanged 93.1 %).
export const SCORE_IN = 12;                 // a hill starts at this score ...
export const SCORE_MAX = SCORE_IN + 10;     // ... and the score never goes higher, so a hill ends within 22 samples
export const PRE_M = 200;                   // the profile's hill of the same kind this close ahead halves SCORE_IN
export const ROLLER_S = 45;                 // a hill is a roller ('flag') until it has lasted 45 samples (ROLLER_LIVE_MS) ...
export const ROLLER_GAIN_M = 15;            // ... or gained / lost 15 m of altitude from its start
export const V_REF_N = 300;                 // the speed reference: the median of the last 300 flat samples (a count)
export const V_REF_MIN = 60;                // fewer than 60 of them: the speed indicator is off
export const V_REF_MIN_KMH = 10;            // the reference learns riding speeds only: a pen at 3 km/h would make a normal pack look fast

export const DEFAULTS = Object.freeze({G_UP, V_UP, V_DOWN, D_UP, D_DOWN, SCORE_IN, PRE_M, ROLLER_S, ROLLER_GAIN_M, V_REF_N,
                                      V_REF_MIN, V_REF_MIN_KMH});
const NO_HILL = {mode: null, descent: false};
const CLIMB = 0;
const DESCENT = 1;


export function initialLiveTerrain() {
    return {
        t: null,                            // the last sampleT
        score: [0, 0],                      // evidence of a climb, of a descent
        hill: null,                         // {kind, n, alt, real} while a hill is on: kind 0|1, samples since its start, altitude there
        ref: [],                            // speeds (km/h) of the last samples taken without a hill, oldest first
        out: {hill: NO_HILL, det: {score: [0, 0], ind: [[false, false, false], [false, false, false]]}},
    };
}


// The group: the riders of my chain without its front rider (me included unless I am the front rider),
// with the fresh rows of alignedPositions (me MAX_AGE_MS, others ROT_MAX_AGE_MS). `chain` is
// turns.mjs's st.chain, front first. Mean speed (km/h) and mean draft (W), each over the rows that
// have a finite value. No fresh row of a chain rider other than me behind the front: the group is only
// me. Then my own row stands in for the speed (none at all: null), but my own draft is no group draft:
// draft is null (27 Nov 2026 review: alone my draft ~0 kept a climb's draft indicator on, a climb held
// while I was dropped).
export function groupValues(nearby, {chain, selfId}) {
    const ids = new Set((chain || []).slice(1).map(c => String(c.id)));
    const fresh = e => (e.age ?? 0) < (isMe(e, selfId) ? MAX_AGE_MS : ROT_MAX_AGE_MS);
    const rows = (nearby || []).filter(e => ids.has(String(e.athleteId)) && fresh(e));
    if (!rows.some(e => !isMe(e, selfId))) {
        const mine = (nearby || []).filter(e => isMe(e, selfId) && fresh(e));
        return {speed: meanOf(mine.map(e => e.state?.speed)), draft: null};
    }
    return {speed: meanOf(rows.map(e => e.state?.speed)), draft: meanOf(rows.map(e => e.state?.draft))};
}

function isMe(e, selfId) {
    return e.self === true || (selfId !== null && selfId !== undefined && String(e.athleteId) === String(selfId));
}

function meanOf(values) {
    const v = values.filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function median(values) {
    const s = [...values].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}


// One 1 Hz sample. prev: the state of the last call. grade: fraction (state.grade; 0.05 = 5 %).
// speed, draft: groupValues (null = not known). altitude: my own (m), for the roller rule. ahead:
// {kind: 'climb' | 'descent', inM} of the profile's next hill, or null. opts override the constants
// above by name (SCORE_MAX follows SCORE_IN unless given). A sampleT equal to the previous one (or
// none) changes nothing and returns the previous result. Returns {state, hill, det}: hill as
// hillMode's ({mode: 'pause' | 'flag' | null, descent}), det {score: [climb, descent], ind: [[g, v, d],
// [g, v, d]]} (booleans) for the recording.
export function liveTerrainStep(prev, {sampleT, grade, altitude, speed, draft, ahead, opts}) {
    if (!Number.isFinite(sampleT) || sampleT === prev.t) {
        return {state: prev, hill: prev.out.hill, det: prev.out.det};
    }
    const o = {...DEFAULTS, ...opts};
    const scoreMax = o.SCORE_MAX ?? o.SCORE_IN + 10;
    // The relative speed: the group's speed over the median of its flat samples so far.
    const ref = prev.ref;
    const rel = Number.isFinite(speed) && ref.length >= o.V_REF_MIN && ref.length ?
        speed / median(ref) : null;
    const g = Number.isFinite(grade) ? grade * 100 : null;
    const on = (x, test) => x !== null && Number.isFinite(x) && test(x);
    const ind = [
        [on(g, x => x >= o.G_UP), on(rel, x => x <= o.V_UP), on(draft, x => x <= o.D_UP)],
        [on(g, x => x <= -o.G_UP), on(rel, x => x >= o.V_DOWN), on(draft, x => x >= o.D_DOWN)],
    ];
    const score = prev.score.map((s, k) => {
        const n = ind[k].filter(Boolean).length;
        return Math.min(scoreMax, Math.max(0, s + (n >= 2 ? 1 : n === 0 ? -1 : 0)));
    });
    let hill = prev.hill && {...prev.hill, n: prev.hill.n + 1};
    if (hill) {
        // The other kind is held at 0 while this one is on; the hill ends at 0.
        score[1 - hill.kind] = 0;
        if (score[hill.kind] === 0) {
            hill = null;
        }
    } else {
        const need = k => aheadOf(ahead, k, o.PRE_M) ? Math.ceil(o.SCORE_IN / 2) : o.SCORE_IN;
        const reach = [score[CLIMB] >= need(CLIMB), score[DESCENT] >= need(DESCENT)];
        let kind = null;
        if (reach[CLIMB] && reach[DESCENT]) {
            kind = score[CLIMB] > score[DESCENT] ? CLIMB : score[DESCENT] > score[CLIMB] ? DESCENT : null;
        } else if (reach[CLIMB] || reach[DESCENT]) {
            kind = reach[CLIMB] ? CLIMB : DESCENT;
        }
        if (kind !== null) {
            hill = {kind, n: 0, alt: Number.isFinite(altitude) ? altitude : null, real: false};
            score[1 - kind] = 0;
        }
    }
    if (hill && !hill.real) {
        // Roller until it has lasted ROLLER_S samples or its altitude change (up on a climb, down on a
        // descent) from the start sample reaches ROLLER_GAIN_M; real from then on.
        const change = hill.alt !== null && Number.isFinite(altitude) ?
            (altitude - hill.alt) * (hill.kind === CLIMB ? 1 : -1) : 0;
        hill.real = hill.n >= o.ROLLER_S || change >= o.ROLLER_GAIN_M;
    }
    // The reference only learns the flat: samples taken with no hill after this one, at a riding speed
    // (V_REF_MIN_KMH; 27 Nov 2026 review: the pen at 3 km/h made the normal pack after it a descent).
    const next = !hill && Number.isFinite(speed) && speed >= o.V_REF_MIN_KMH ?
        [...ref, speed].slice(-o.V_REF_N) : ref;
    const out = {
        hill: hill ? {mode: hill.real ? 'pause' : 'flag', descent: hill.kind === DESCENT} : NO_HILL,
        det: {score: [...score], ind},
    };
    return {state: {t: sampleT, score, hill, ref: next, out}, hill: out.hill, det: out.det};
}

// The profile's next hill counts as foresight when it is of this kind and at most PRE_M ahead.
function aheadOf(ahead, kind, preM) {
    return !!ahead && ahead.kind === (kind === CLIMB ? 'climb' : 'descent') &&
        Number.isFinite(ahead.inM) && ahead.inM >= 0 && ahead.inM <= preM;
}
