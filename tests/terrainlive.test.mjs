// Run with: node --test tests/terrainlive.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../pages/src/engine/terrainlive.mjs';
import {ROT_MAX_AGE_MS} from '../pages/src/engine/rotation.mjs';
import {MAX_AGE_MS} from '../pages/src/engine/recording.mjs';


// ---------- harness ----------

// One second of the flat: normal speed, normal draft, no grade.
const FLAT = {grade: 0, speed: 35, draft: 100};
const CLIMB = {grade: 0.06, speed: 20, draft: 5};         // g, v (20/35 = 0.57) and d on
const DESCENT = {grade: -0.06, speed: 55, draft: 400};    // g, v (1.57) and d on

// Feed `n` samples of `sample` (a function of the index or an object) into the step; sampleT counts up
// from the state's last one. Returns {state, outs}.
function feed(state, n, sample, {opts, ahead = null} = {}) {
    const outs = [];
    let t = state.t ?? 0;
    for (let i = 0; i < n; i++) {
        t += 1;
        const s = typeof sample === 'function' ? sample(i) : sample;
        const o = T.liveTerrainStep(state, {sampleT: t, altitude: 100, ahead, opts, ...s});
        state = o.state;
        outs.push(o);
    }
    return {state, outs};
}
const flat = (state, n = 100) => feed(state, n, FLAT).state;
const last = outs => outs[outs.length - 1];


// ---------- constants ----------

test('constants are the picked values', () => {
    assert.equal(T.G_UP, 3);
    assert.equal(T.V_UP, 0.8);
    assert.equal(T.V_DOWN, 1.2);
    assert.equal(T.D_UP, 20);
    assert.equal(T.D_DOWN, 250);
    assert.equal(T.SCORE_IN, 12);               // user, 27 Nov 2026: "Beides 12"
    assert.equal(T.SCORE_MAX, T.SCORE_IN + 10);
    assert.equal(T.PRE_M, 200);
    assert.equal(T.ROLLER_S, 45);
    assert.equal(T.ROLLER_GAIN_M, 15);
    assert.equal(T.V_REF_N, 300);
    assert.equal(T.V_REF_MIN, 60);
    assert.equal(T.V_REF_MIN_KMH, 10);
    assert.equal(T.ROLLER_DOWN_S, 15);          // user, 11 Dec 2026: "Ja, B15 als Standard" (runs #72, #74)
    assert.equal(T.DESCENT_RULE, undefined);    // rule A is gone
    assert.equal(T.SPRINT_ON, 1);               // user, 16 Dec 2026: "W/kg + Halten 0.7" (runs #103, #104)
    assert.equal(T.SPRINT_F, 1.75);
    assert.equal(T.SPRINT_S, 5);
    assert.equal(T.SPRINT_MIN_W, 250);
    assert.equal(T.SPRINT_WKG, 1);               // the sprint in W/kg (16 Dec 2026); the coasting puller stays off
    assert.equal(T.SPRINT_MIN_WKG, 4.5);
    assert.equal(T.SPRINT_COAST_WKG, 0);
    assert.equal(T.HOLD_LO, 0.7);                // the descent hold (16 Dec 2026)
    assert.equal(T.HOLD_HI, 1.3);
    assert.equal(T.SPRINT_OWN, 1);               // the own-baseline mode, shipped (user, 17 Dec 2026; runs #108, #109)
    assert.equal(T.SPRINT_OWN_LO, 0.6);
    assert.equal(T.SPRINT_OWN_HI, 1.5);
    assert.equal(T.SPRINT_OWN_BASE_S, 10);
    assert.equal(T.SPRINT_OWN_S, 4);
});

test('initialLiveTerrain: no hill, scores 0, and a fresh object each time', () => {
    const a = T.initialLiveTerrain();
    assert.notEqual(a, T.initialLiveTerrain());
    const o = T.liveTerrainStep(a, {sampleT: 1, ...FLAT, altitude: 100, ahead: null});
    assert.deepEqual(o.hill, {mode: null, descent: false});
    assert.deepEqual(o.det.score, [0, 0]);
});


// ---------- climbs ----------

test('steady climb: starts when the score reaches SCORE_IN, flag, then pause after ROLLER_S samples', () => {
    let s = flat(T.initialLiveTerrain());
    const {outs} = feed(s, 60, CLIMB);
    // Samples 1..SCORE_IN - 1: score 1..SCORE_IN - 1, no hill; sample SCORE_IN: score SCORE_IN, the hill starts.
    for (let i = 0; i < T.SCORE_IN - 1; i++) {
        assert.deepEqual(outs[i].hill, {mode: null, descent: false}, 'sample ' + (i + 1));
        assert.deepEqual(outs[i].det.score, [i + 1, 0]);
    }
    assert.deepEqual(outs[T.SCORE_IN - 1].hill, {mode: 'flag', descent: false});
    assert.equal(outs[T.SCORE_IN - 1].det.score[0], T.SCORE_IN);
    // The hill lasted ROLLER_S samples after its start sample: pause (altitude constant).
    const start = T.SCORE_IN - 1;
    assert.equal(outs[start + T.ROLLER_S - 1].hill.mode, 'flag');
    assert.deepEqual(outs[start + T.ROLLER_S].hill, {mode: 'pause', descent: false});
    assert.equal(last(outs).hill.mode, 'pause');
});

test('steady climb: the altitude gain ROLLER_GAIN_M from the start sample makes it pause earlier', () => {
    const s = flat(T.initialLiveTerrain());
    // 0.5 m per sample; the start sample (the SCORE_IN-th) has altitude 100 + SCORE_IN * 0.5.
    const {outs} = feed(s, 60, i => ({...CLIMB, altitude: 100 + (i + 1) * 0.5}));
    const start = T.SCORE_IN - 1;
    assert.equal(outs[start].hill.mode, 'flag');
    // 15 m = 30 samples after the start sample.
    assert.equal(outs[start + 29].hill.mode, 'flag');
    assert.equal(outs[start + 30].hill.mode, 'pause');
});

test('a null altitude leaves only the time rule', () => {
    const s = flat(T.initialLiveTerrain());
    const {outs} = feed(s, 60, () => ({...CLIMB, altitude: null}));
    const start = T.SCORE_IN - 1;
    assert.equal(outs[start + T.ROLLER_S - 1].hill.mode, 'flag');
    assert.equal(outs[start + T.ROLLER_S].hill.mode, 'pause');
});

test('pause is kept once reached, whatever the altitude does afterwards', () => {
    const s = flat(T.initialLiveTerrain());
    let {state, outs} = feed(s, 60, CLIMB);
    assert.equal(last(outs).hill.mode, 'pause');
    ({outs} = feed(state, 5, {...CLIMB, altitude: 50}));
    assert.equal(last(outs).hill.mode, 'pause');
});

test('roller: a short bump under 15 m stays flag and ends when the evidence is gone', () => {
    const s = flat(T.initialLiveTerrain());
    let {state, outs} = feed(s, 12, i => ({...CLIMB, altitude: 100 + i * 0.3}));
    assert.equal(last(outs).hill.mode, 'flag');
    // Back on the flat: the score (12) falls by one per sample.
    ({state, outs} = feed(state, 30, FLAT));
    assert.ok(outs.slice(0, 11).every(o => o.hill.mode === 'flag'));
    assert.deepEqual(outs[11].det.score, [0, 0]);
    assert.deepEqual(outs[11].hill, {mode: null, descent: false});
    assert.ok(outs.every(o => o.hill.mode !== 'pause'));
});

test('the score is clamped at SCORE_MAX', () => {
    const s = flat(T.initialLiveTerrain());
    const {outs} = feed(s, 100, CLIMB);
    assert.equal(last(outs).det.score[0], T.SCORE_MAX);
});

test('noisy grade on the flat with normal speed and draft: no hill', () => {
    const s = flat(T.initialLiveTerrain());
    const {outs} = feed(s, 300, i => ({grade: i % 3 === 0 ? 0.05 : -0.05, speed: 35, draft: 100}));
    assert.ok(outs.every(o => o.hill.mode === null));
    // One indicator of three on is no change of the score.
    assert.ok(outs.every(o => o.det.score[0] === 0 && o.det.score[1] === 0));
});

test('no speed reference yet: the speed indicator is off, a climb needs grade and draft', () => {
    // Grade and speed on, draft normal: only one of three counts, nothing starts.
    let {outs} = feed(T.initialLiveTerrain(), 30, {grade: 0.06, speed: 10, draft: 100});
    assert.ok(outs.every(o => o.hill.mode === null));
    assert.deepEqual(last(outs).det.ind[0], [true, false, false]);
    // Grade and draft on: starts although the speed has no reference.
    ({outs} = feed(T.initialLiveTerrain(), 12, {grade: 0.06, speed: 10, draft: 5}));
    assert.deepEqual(last(outs).det.ind[0], [true, false, true]);
    assert.equal(last(outs).hill.mode, 'flag');
});

test('the speed indicator switches on once V_REF_MIN flat samples exist', () => {
    let s = feed(T.initialLiveTerrain(), T.V_REF_MIN - 1, FLAT).state;
    let o = T.liveTerrainStep(s, {sampleT: 1000, ...CLIMB, altitude: 100, ahead: null});
    assert.equal(o.det.ind[0][1], false);
    s = feed(T.initialLiveTerrain(), T.V_REF_MIN, FLAT).state;
    o = T.liveTerrainStep(s, {sampleT: 1000, ...CLIMB, altitude: 100, ahead: null});
    assert.equal(o.det.ind[0][1], true);
});

test('foresight of the same kind within PRE_M halves SCORE_IN (rounded up)', () => {
    const s = flat(T.initialLiveTerrain());
    const half = Math.ceil(T.SCORE_IN / 2);
    let {outs} = feed(s, 12, CLIMB, {ahead: {kind: 'climb', inM: T.PRE_M}});
    assert.equal(outs[half - 2].hill.mode, null);
    assert.equal(outs[half - 1].hill.mode, 'flag');
    // Too far, another kind or none: the full SCORE_IN.
    for (const ahead of [{kind: 'climb', inM: T.PRE_M + 1}, {kind: 'descent', inM: 50}, null]) {
        ({outs} = feed(s, 12, CLIMB, {ahead}));
        assert.equal(outs[T.SCORE_IN - 2].hill.mode, null);
        assert.equal(outs[T.SCORE_IN - 1].hill.mode, 'flag');
    }
});

test('foresight of a descent halves the descent threshold only', () => {
    const s = flat(T.initialLiveTerrain());
    const half = Math.ceil(T.SCORE_IN / 2);
    const {outs} = feed(s, 12, DESCENT, {ahead: {kind: 'descent', inM: 100}});
    assert.equal(outs[half - 2].hill.mode, null);
    assert.deepEqual(outs[half - 1].hill, {mode: 'flag', descent: true});
});


// ---------- descents ----------

test('steady descent: descent true, flag then pause', () => {
    const s = flat(T.initialLiveTerrain());
    // The altitude rule: ROLLER_DOWN_S 45 (not the default 15) so that the time rule does not come first.
    const {outs} = feed(s, 60, i => ({...DESCENT, altitude: 100 - (i + 1) * 0.5}), {opts: {ROLLER_DOWN_S: T.ROLLER_S}});
    const start = T.SCORE_IN - 1;
    assert.deepEqual(outs[start - 1].hill, {mode: null, descent: false});
    assert.deepEqual(outs[start].hill, {mode: 'flag', descent: true});
    assert.deepEqual(outs[start].det.score, [0, T.SCORE_IN]);
    // 15 m lost: 30 samples after the start sample.
    assert.equal(outs[start + 29].hill.mode, 'flag');
    assert.deepEqual(outs[start + 30].hill, {mode: 'pause', descent: true});
});

test('ROLLER_DOWN_S: a descent is a roller until ROLLER_DOWN_S samples (default 15), a climb keeps ROLLER_S', () => {
    // Altitude constant: only the time rule. The hill starts at sample SCORE_IN (index SCORE_IN - 1).
    const start = T.SCORE_IN - 1;
    const run = (sample, opts) => feed(flat(T.initialLiveTerrain()), 70, sample, {opts}).outs;
    const modes = outs => outs.map(o => o.hill.mode);
    const def = run(DESCENT);
    assert.ok(modes(def).slice(start, start + 15).every(m => m === 'flag'), 'flag for 15 samples');
    assert.deepEqual(def[start + 15].hill, {mode: 'pause', descent: true});
    assert.deepEqual(run(DESCENT, {ROLLER_DOWN_S: 15}), def);
    const d45 = run(DESCENT, {ROLLER_DOWN_S: T.ROLLER_S});
    assert.ok(modes(d45).slice(start, start + 45).every(m => m === 'flag'), 'flag for 45 samples');
    assert.deepEqual(d45[start + 45].hill, {mode: 'pause', descent: true});
    const d15 = run(DESCENT, {ROLLER_DOWN_S: 15});
    assert.deepEqual(d15[start].hill, {mode: 'flag', descent: true});
    assert.equal(d15[start + 14].hill.mode, 'flag');
    assert.deepEqual(d15[start + 15].hill, {mode: 'pause', descent: true});
    // 0: real from the hill's first sample.
    const d0 = run(DESCENT, {ROLLER_DOWN_S: 0});
    assert.deepEqual(d0[start - 1].hill, {mode: null, descent: false});
    assert.deepEqual(d0[start].hill, {mode: 'pause', descent: true});
    // A climb with ROLLER_DOWN_S 15 still needs ROLLER_S (45).
    const c15 = run(CLIMB, {ROLLER_DOWN_S: 15});
    assert.deepEqual(c15, run(CLIMB));
    assert.equal(c15[start + 44].hill.mode, 'flag');
    assert.deepEqual(c15[start + 45].hill, {mode: 'pause', descent: false});
    // A run that sets only ROLLER_S changes climbs, not descents (each kind its own setting).
    assert.equal(run(CLIMB, {ROLLER_S: 20})[start + 20].hill.mode, 'pause');
    assert.deepEqual(run(DESCENT, {ROLLER_S: 20}), def);
    // The altitude rule (ROLLER_GAIN_M) is unchanged: 15 m lost makes it real before ROLLER_DOWN_S 40 is reached.
    const steep = feed(flat(T.initialLiveTerrain()), 70, i => ({...DESCENT, altitude: 100 - (i + 1) * 0.5}),
                       {opts: {ROLLER_DOWN_S: 40}}).outs;
    assert.equal(steep[start + 29].hill.mode, 'flag');
    assert.equal(steep[start + 30].hill.mode, 'pause');
});

test('a descent with a 4-sample counter-bump stays on', () => {
    const s = flat(T.initialLiveTerrain());
    let {state, outs} = feed(s, 60, DESCENT);
    assert.deepEqual(last(outs).hill, {mode: 'pause', descent: true});
    assert.equal(last(outs).det.score[1], T.SCORE_MAX);
    // The bump: climbing grade, slow, no draft: no indicator of the descent is on (-1 each).
    ({state, outs} = feed(state, 4, {grade: 0.04, speed: 30, draft: 10}));
    assert.ok(outs.every(o => o.hill.mode === 'pause' && o.hill.descent === true));
    assert.equal(last(outs).det.score[1], T.SCORE_MAX - 4);
    // And on the way down again the score recovers.
    ({outs} = feed(state, 3, DESCENT));
    assert.equal(last(outs).hill.descent, true);
});

test('one indicator of three leaves the score unchanged, in a hill and while it builds', () => {
    const s = flat(T.initialLiveTerrain());
    // Building: a sample with grade only on every other second does not take a point away.
    const {state, outs} = feed(s, 2 * T.SCORE_IN, i => (i % 2 ? {grade: 0.06, speed: 35, draft: 100} : CLIMB));
    assert.deepEqual(outs.slice(0, 4).map(o => o.det.score[0]), [1, 1, 2, 2]);
    assert.equal(last(outs).hill.mode, 'flag');
    // On the hill: grade only (the group is back to normal speed and draft) keeps the score.
    const before = last(outs).det.score[0];
    const o = feed(state, 10, {grade: 0.06, speed: 35, draft: 100}).outs;
    assert.ok(o.every(x => x.det.score[0] === before && x.hill.mode !== null));
});

test('while a hill is on the other kind stays at 0', () => {
    const s = flat(T.initialLiveTerrain());
    const {state, outs} = feed(s, 30, CLIMB);
    assert.equal(last(outs).det.score[1], 0);
    // Descent evidence during the climb (grade and speed lift the descent score only after the climb ends).
    const o = feed(state, 3, {grade: -0.06, speed: 60, draft: 400}).outs;
    assert.ok(o.every(x => x.det.score[1] === 0));
});

test('both kinds reaching SCORE_IN in the same sample: the larger wins, a tie starts none', () => {
    // Overlapping thresholds make both kinds' indicators fire on the flat (a test only).
    const opts = {G_UP: -1, V_UP: 2, V_DOWN: 0.5, D_UP: 300, D_DOWN: 100};
    const s = flat(T.initialLiveTerrain());
    const {outs} = feed(s, 12, FLAT, {opts});
    assert.deepEqual(outs[T.SCORE_IN - 1].det.score, [T.SCORE_IN, T.SCORE_IN]);
    assert.ok(outs.every(o => o.hill.mode === null), 'a tie starts no hill');
    // Only one kind reaching SCORE_IN starts it and holds the other at 0 (both past it: the next test).
    const {state: s2} = feed(s, T.SCORE_IN - 1, FLAT, {opts});
    const o = T.liveTerrainStep({...s2, score: [T.SCORE_IN - 1, T.SCORE_IN - 2]},
                                {sampleT: 999, ...FLAT, altitude: 100, ahead: null, opts});
    assert.deepEqual(o.det.score, [T.SCORE_IN, 0], 'the losing kind is held at 0');
    assert.deepEqual(o.hill, {mode: 'flag', descent: false});
    assert.deepEqual(o.state.score, [T.SCORE_IN, 0]);
});

test('both kinds past SCORE_IN in the same sample: the larger wins, either way round', () => {
    // Overlapping thresholds (a test only): both kinds' indicators fire, both scores go up by one, so
    // the pre-state [SCORE_IN, SCORE_IN - 1] gives [SCORE_IN + 1, SCORE_IN]: both reach SCORE_IN.
    const opts = {G_UP: -1, V_UP: 2, V_DOWN: 0.5, D_UP: 300, D_DOWN: 100};
    const {state: s} = feed(T.initialLiveTerrain(), 100, FLAT, {opts: {...opts, SCORE_IN: 1000}});
    const step = score => T.liveTerrainStep({...s, score},
                                            {sampleT: s.t + 1, ...FLAT, altitude: 100, ahead: null, opts});
    let o = step([T.SCORE_IN, T.SCORE_IN - 1]);
    assert.deepEqual(o.hill, {mode: 'flag', descent: false});
    assert.deepEqual(o.det.score, [T.SCORE_IN + 1, 0]);
    o = step([T.SCORE_IN - 1, T.SCORE_IN]);
    assert.deepEqual(o.hill, {mode: 'flag', descent: true});
    assert.deepEqual(o.det.score, [0, T.SCORE_IN + 1]);
});


// ---------- rollers by altitude ----------

test('a climb whose altitude falls 15 m stays flag until ROLLER_S (only a gain counts on a climb)', () => {
    const s = flat(T.initialLiveTerrain());
    // 0.5 m down per sample while the climb evidence holds (a bad altitude or a dip).
    const {outs} = feed(s, 60, i => ({...CLIMB, altitude: 100 - (i + 1) * 0.5}));
    const start = T.SCORE_IN - 1;
    assert.equal(outs[start].hill.mode, 'flag');
    // 15 m lost 30 samples after the start: still a roller.
    assert.equal(outs[start + 30].hill.mode, 'flag');
    assert.equal(outs[start + T.ROLLER_S - 1].hill.mode, 'flag');
    assert.equal(outs[start + T.ROLLER_S].hill.mode, 'pause');
});


// ---------- the speed reference: only riding speeds ----------

test('the reference does not learn samples under V_REF_MIN_KMH: a pen at 3 km/h, then a normal pack, no descent', () => {
    assert.equal(T.V_REF_MIN_KMH, 10);
    // 90 s in the pen (slow, no draft), then the flat at 35 km/h in a lot of draft (260 >= D_DOWN).
    let {state, outs} = feed(T.initialLiveTerrain(), 90, {grade: 0, speed: 3, draft: 0});
    assert.deepEqual(state.ref, []);
    ({state, outs} = feed(state, 150, {grade: 0, speed: 35, draft: 260}));
    assert.ok(outs.every(o => o.hill.mode === null && o.det.score[1] === 0));
    // From V_REF_MIN riding samples on, the speed indicator works (35 / 35 = 1: off).
    assert.equal(outs[T.V_REF_MIN].det.ind[1][1], false);
    assert.equal(state.ref.length, 150);
    // A sample just under the limit is skipped too, one at it counts.
    let o = T.liveTerrainStep(state, {sampleT: state.t + 1, ...FLAT, speed: T.V_REF_MIN_KMH - 0.1, altitude: 100, ahead: null});
    assert.equal(o.state.ref.length, 150);
    assert.deepEqual(o.state.ref, state.ref);
    o = T.liveTerrainStep(state, {sampleT: state.t + 1, ...FLAT, speed: T.V_REF_MIN_KMH, altitude: 100, ahead: null});
    assert.equal(o.state.ref.at(-1), T.V_REF_MIN_KMH);
});


// ---------- the speed reference ----------

test('a long climb of 400 s keeps the reference of the flat samples', () => {
    const s = flat(T.initialLiveTerrain());
    // Draft off for the climb (normal draft), so the climb stands on grade and speed.
    const {outs} = feed(s, 400, {grade: 0.06, speed: 20, draft: 100});
    // Grade and speed are two of three: the hill starts and stays, and the speed indicator is
    // still on at the end (20 / 35), not 1 as it would be with a reference drifting into the hill.
    assert.equal(last(outs).hill.mode, 'pause');
    assert.deepEqual(last(outs).det.ind[0], [true, true, false]);
    assert.equal(last(outs).det.score[0], T.SCORE_MAX);
});

test('the reference holds at most V_REF_N samples (the newest)', () => {
    let s = feed(T.initialLiveTerrain(), T.V_REF_N, {...FLAT, speed: 10}).state;
    s = feed(s, T.V_REF_N, {...FLAT, speed: 35}).state;
    // All old samples are gone: 35 is the median, a 20 km/h sample is relative 0.57.
    const o = T.liveTerrainStep(s, {sampleT: 5000, ...CLIMB, altitude: 100, ahead: null});
    assert.equal(o.det.ind[0][1], true);
    const o2 = T.liveTerrainStep(s, {sampleT: 5000, grade: 0, speed: 35, draft: 100, altitude: 100, ahead: null});
    assert.equal(o2.det.ind[1][1], false, 'speed 35 is relative 1: no descent speed');
});

test('a missing speed adds nothing to the reference and its indicator is off', () => {
    const s = feed(T.initialLiveTerrain(), 100, {...FLAT, speed: null}).state;
    const o = T.liveTerrainStep(s, {sampleT: 500, ...CLIMB, altitude: 100, ahead: null});
    assert.equal(o.det.ind[0][1], false);
});


// ---------- repeated sampleT ----------

test('a repeated sampleT changes nothing and returns the previous hill', () => {
    const s = flat(T.initialLiveTerrain());
    const {state, outs} = feed(s, 20, CLIMB);
    const prevOut = last(outs);
    const o = T.liveTerrainStep(state, {sampleT: state.t, ...FLAT, altitude: 0, ahead: null});
    assert.deepEqual(o.hill, prevOut.hill);
    assert.deepEqual(o.det, prevOut.det);
    assert.deepEqual(o.state, state);
    // Also at the very start, and without a sampleT.
    const a = T.initialLiveTerrain();
    const o1 = T.liveTerrainStep(a, {sampleT: null, ...CLIMB, altitude: 100, ahead: null});
    assert.deepEqual(o1.state, a);
    assert.deepEqual(o1.hill, {mode: null, descent: false});
});

test('the input state is not mutated', () => {
    const s = flat(T.initialLiveTerrain());
    const copy = JSON.parse(JSON.stringify(s));
    T.liveTerrainStep(s, {sampleT: s.t + 1, ...CLIMB, altitude: 100, ahead: null});
    assert.deepEqual(JSON.parse(JSON.stringify(s)), copy);
});


// ---------- groupValues ----------

const NOW = 1.7e12;
const row = (id, {speed = 30, draft = 50, age = 0, self = false, gap = 0, power = 200} = {}) =>
    ({athleteId: id, ...(self ? {self: true} : {}), age, gapDistance: gap, state: {speed, draft, power, worldTime: NOW}});
const chainOf = ids => ids.map((id, i) => ({id: String(id), x: -i * 5, self: id === 1, age: 0}));

test('groupValues: the front rider is excluded, me included', () => {
    const nearby = [row(3, {speed: 40, draft: 0}), row(2, {speed: 30, draft: 100}), row(1, {speed: 20, draft: 200, self: true})];
    const g = T.groupValues(nearby, {chain: chainOf([3, 2, 1]), selfId: '1'});
    assert.deepEqual(g, {speed: 25, draft: 150});
});

test('groupValues: alone in the chain, my own row stands in for the speed, my own draft is no group draft', () => {
    const nearby = [row(1, {speed: 22, draft: 7, self: true}), row(9, {speed: 50, draft: 300})];
    assert.deepEqual(T.groupValues(nearby, {chain: chainOf([1]), selfId: '1'}), {speed: 22, draft: null});
    assert.deepEqual(T.groupValues(nearby, {chain: [], selfId: '1'}), {speed: 22, draft: null});
    // The same when the riders ahead in my chain have no fresh row: the group is only me.
    const behind = [row(3, {speed: 40}), row(2, {speed: 30, age: ROT_MAX_AGE_MS}), row(1, {speed: 22, draft: 7, self: true})];
    assert.deepEqual(T.groupValues(behind, {chain: chainOf([3, 2, 1]), selfId: '1'}), {speed: 22, draft: null});
});

test('groupValues: I am the front rider, the group is the riders behind me', () => {
    const nearby = [row(1, {speed: 20, draft: 0, self: true}), row(2, {speed: 30, draft: 60})];
    assert.deepEqual(T.groupValues(nearby, {chain: chainOf([1, 2]), selfId: '1'}), {speed: 30, draft: 60});
});

test('groupValues: stale rows are ignored (others ROT_MAX_AGE_MS, me MAX_AGE_MS)', () => {
    const nearby = [row(3, {speed: 40}), row(2, {speed: 30, age: ROT_MAX_AGE_MS}),
                    row(4, {speed: 10, age: ROT_MAX_AGE_MS - 1}),
                    row(1, {speed: 20, self: true, age: MAX_AGE_MS - 1})];
    const g = T.groupValues(nearby, {chain: chainOf([3, 2, 4, 1]), selfId: '1'});
    assert.equal(g.speed, 15);
    // My own row is stale too, and nothing else is fresh: nulls.
    const stale = [row(3), row(2, {age: ROT_MAX_AGE_MS}), row(1, {self: true, age: MAX_AGE_MS})];
    assert.deepEqual(T.groupValues(stale, {chain: chainOf([3, 2, 1]), selfId: '1'}), {speed: null, draft: null});
});

test('groupValues: no rows, or rows outside my chain only, give nulls', () => {
    assert.deepEqual(T.groupValues([], {chain: [], selfId: '1'}), {speed: null, draft: null});
    assert.deepEqual(T.groupValues(undefined, {chain: undefined, selfId: '1'}), {speed: null, draft: null});
    const other = [row(9, {speed: 50, draft: 300})];
    assert.deepEqual(T.groupValues(other, {chain: chainOf([1]), selfId: '1'}), {speed: null, draft: null});
});

test('groupValues: non-finite values are skipped per value', () => {
    const nearby = [row(3), row(2, {speed: 30, draft: null}), row(1, {speed: 20, draft: 80, self: true})];
    assert.deepEqual(T.groupValues(nearby, {chain: chainOf([3, 2, 1]), selfId: '1'}), {speed: 25, draft: 80});
});

// ---------- sprinters (the descent sprint trigger, terrain.SPRINT_ON) ----------

// The defaults before 16 Dec 2026 (the user's pick "W/kg + Halten 0.7" made SPRINT_ON 1, SPRINT_F 1.75, SPRINT_WKG 1 and
// HOLD_LO 0.7 the shipped setting; on 17 Dec 2026 SPRINT_OWN 1 replaced the median test). The tests of the sprint, W/kg
// and hold sections below were written for them: their helpers (spr, sprW, inputs, sprRun) start from OLD, so "no opts"
// and "off" in their names mean these values, and the sprint is the median test.
const OLD = Object.freeze({SPRINT_ON: 0, SPRINT_F: 2, SPRINT_WKG: 0, HOLD_LO: 0, SPRINT_OWN: 0});
// My chain front first [3, 2, 4, 1] (rider 1 is me), the puller rider 3. Base powers: 3 200, 2 500, 4 200, me 200.
const SPR_CHAIN = chainOf([3, 2, 4, 1]);
const sprRows = (powers = {}, ages = {}) => {
    const w = {3: 200, 2: 500, 4: 200, 1: 200, ...powers};
    return [3, 2, 4, 1].map(id => row(id, {power: w[id], age: ages[id] ?? 0, self: id === 1}));
};
const spr = (nearby, {chain = SPR_CHAIN, puller = '3', opts = {SPRINT_ON: 1}} = {}) =>
    T.sprinters(nearby, {chain, selfId: '1', puller, opts: {...OLD, ...opts}});

test('sprinters: a rider at SPRINT_F times the median of the others and at least SPRINT_MIN_W, with SPRINT_ON 1 or 2', () => {
    assert.deepEqual(spr(sprRows()), ['2']);
    assert.deepEqual(spr(sprRows(), {opts: {SPRINT_ON: 2}}), ['2']);
});

test('sprinters: off (no opts, SPRINT_ON 0) names nobody', () => {
    assert.deepEqual(T.sprinters(sprRows(), {chain: SPR_CHAIN, selfId: '1', puller: '3', opts: OLD}), []);
    assert.deepEqual(spr(sprRows(), {opts: {SPRINT_ON: 0}}), []);
});

test('sprinters: the puller is never a sprinter', () => {
    assert.deepEqual(spr(sprRows(), {puller: '2'}), []);
});

test('sprinters: the factor SPRINT_F and the floor SPRINT_MIN_W, both at least', () => {
    assert.deepEqual(spr(sprRows({2: 399})), []);
    assert.deepEqual(spr(sprRows({2: 400})), ['2']);
    // Others at 100: 240 is 2.4 times their median but under 250 W; with the floor at 0 it counts.
    const low = sprRows({3: 100, 2: 240, 4: 100, 1: 100});
    assert.deepEqual(spr(low), []);
    assert.deepEqual(spr(low, {opts: {SPRINT_ON: 1, SPRINT_MIN_W: 0}}), ['2']);
    // A coasting group (median 0): the floor decides.
    assert.deepEqual(spr(sprRows({3: 0, 2: 250, 4: 0, 1: 0})), ['2']);
    assert.deepEqual(spr(sprRows({3: 0, 2: 249, 4: 0, 1: 0})), []);
    assert.deepEqual(spr(sprRows({2: 300}), {opts: {SPRINT_ON: 1, SPRINT_F: 1.5}}), ['2']);
});

test('sprinters: fewer than 2 others with a power name nobody', () => {
    assert.deepEqual(spr(sprRows(), {chain: chainOf([3, 2])}), []);
    assert.deepEqual(spr(sprRows({4: null, 1: null})), []);
    assert.deepEqual(spr(sprRows({4: null})), ['2']);
});

test('sprinters: no puller, or the puller without a fresh row in my chain, names nobody', () => {
    assert.deepEqual(spr(sprRows(), {puller: null}), []);
    assert.deepEqual(T.sprinters(sprRows(), {chain: SPR_CHAIN, selfId: '1', puller: undefined, opts: {...OLD, SPRINT_ON: 1}}),
                     []);
    assert.deepEqual(spr(sprRows(), {puller: '9'}), []);
    assert.deepEqual(spr(sprRows({}, {3: ROT_MAX_AGE_MS})), []);
});

test('sprinters: stale rows are ignored (others ROT_MAX_AGE_MS, me MAX_AGE_MS)', () => {
    assert.deepEqual(spr(sprRows({}, {2: ROT_MAX_AGE_MS})), []);
    // Rider 4's 1000 W is stale: the others of rider 2 are 200 and my 300 (median 250).
    assert.deepEqual(spr(sprRows({4: 1000, 1: 300}, {4: ROT_MAX_AGE_MS})), ['2']);
    assert.deepEqual(spr(sprRows({2: 200, 1: 500})), ['1']);
    assert.deepEqual(spr(sprRows({2: 200, 1: 500}, {1: MAX_AGE_MS - 1})), ['1']);
});

test('sprinters: the whole chain counts, its front rider included; riders outside it do not', () => {
    assert.deepEqual(spr(sprRows(), {chain: chainOf([2, 3, 4, 1])}), ['2']);
    assert.deepEqual(spr(sprRows(), {chain: chainOf([3, 4, 1])}), []);
});

test('sprinters: several sprinters in chain order', () => {
    const nearby = [row(3, {power: 100}), row(2, {power: 500}), row(4, {power: 600}), row(1, {power: 100, self: true}),
                    row(5, {power: 100})];
    assert.deepEqual(spr(nearby, {chain: chainOf([3, 2, 4, 1, 5])}), ['2', '4']);
});

test('sprinters: no rows, no chain', () => {
    assert.deepEqual(spr([]), []);
    assert.deepEqual(T.sprinters(undefined, {chain: undefined, selfId: '1', puller: '3', opts: {SPRINT_ON: 1}}), []);
});

test('sprinters: a rider given twice counts with his last row', () => {
    const twice = (a, b) => [row(3), row(2, {power: a}), row(4), row(1, {self: true}), row(2, {power: b})];
    assert.deepEqual(spr(twice(100, 500)), ['2']);
    assert.deepEqual(spr(twice(500, 100)), []);
});


// ---------- the sprint in liveTerrainStep ----------

const sprRun = (sample, opts) => feed(flat(T.initialLiveTerrain()), 70, sample, {opts: {...OLD, ...opts}}).outs;
const sprModes = outs => outs.map(o => o.hill.mode);
// `sprinters: ids` on the samples of the given index ranges [from, to], inclusive.
const sprintAt = (base, ...ranges) => i => {
    const r = ranges.find(([from, to]) => i >= from && i <= to);
    return r ? {...base, sprinters: r[2] ?? ['7']} : base;
};
const HOLD = {grade: 0.06, speed: 35, draft: 400};   // one indicator of each kind: both scores stand still
const SPR_A = sprintAt(DESCENT, [14, 18]);

test('sprint step A: five sprint samples make a descent roller real; the count is per sample', () => {
    const outs = sprRun(SPR_A, {SPRINT_ON: 1});
    assert.equal(outs[17].hill.mode, 'flag');
    assert.deepEqual(outs[18].hill, {mode: 'pause', descent: true});
    assert.ok(outs.slice(18).every(o => o.hill.mode === 'pause'));
    assert.deepEqual(outs[16].state.spr, {7: 3});
    assert.deepEqual(outs[19].state.spr, {});
});

test('sprint step B: off (no opts, SPRINT_ON 0) is today, with no spr key', () => {
    const def = sprRun(DESCENT);
    for (const opts of [undefined, {SPRINT_ON: 0}]) {
        const outs = sprRun(SPR_A, opts);
        assert.deepEqual(outs, def);
        assert.ok(outs.every(o => !('spr' in o.state)));
    }
});

test('sprint step C: no sprinters change nothing', () => {
    assert.deepEqual(sprModes(sprRun(DESCENT, {SPRINT_ON: 1})), sprModes(sprRun(DESCENT)));
});

test('sprint step D, E: a break, or another rider, starts the count over', () => {
    const def = sprModes(sprRun(DESCENT));
    assert.deepEqual(sprModes(sprRun(sprintAt(DESCENT, [14, 17], [19, 22]), {SPRINT_ON: 1})), def);
    assert.deepEqual(sprModes(sprRun(sprintAt(DESCENT, [14, 16, ['7']], [17, 19, ['8']]), {SPRINT_ON: 1})), def);
});

test('sprint step F: SPRINT_S sets the samples needed', () => {
    const outs = sprRun(SPR_A, {SPRINT_ON: 1, SPRINT_S: 2});
    assert.equal(outs[14].hill.mode, 'flag');
    assert.equal(outs[15].hill.mode, 'pause');
});

test('sprint step G: a sprint already on when the roller starts makes it real in its first sample', () => {
    const outs = sprRun(sprintAt(DESCENT, [5, 29]), {SPRINT_ON: 1});
    assert.deepEqual(outs[10].hill, {mode: null, descent: false});
    assert.deepEqual(outs[11].hill, {mode: 'pause', descent: true});
});

test('sprint step H: a climb and the flat are untouched, at both levels', () => {
    for (const level of [1, 2]) {
        assert.deepEqual(sprModes(sprRun({...CLIMB, sprinters: ['7']}, {SPRINT_ON: level})), sprModes(sprRun(CLIMB)));
        const outs = sprRun({...FLAT, sprinters: ['7']}, {SPRINT_ON: level});
        assert.ok(outs.every(o => o.hill.mode === null && o.det.score[0] === 0 && o.det.score[1] === 0));
    }
});

test('sprint step I: a repeated sampleT returns the previous state itself', () => {
    const {state} = feed(flat(T.initialLiveTerrain()), 16, SPR_A, {opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    const o = T.liveTerrainStep(state, {sampleT: state.t, ...DESCENT, altitude: 100, ahead: null,
                                        sprinters: ['7'], opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.equal(o.state, state);
});

test('sprint step J: a descent made real ends by its score as today', () => {
    let {state} = feed(flat(T.initialLiveTerrain()), 19, SPR_A, {opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.deepEqual(state.score, [0, 19]);
    assert.equal(state.out.hill.mode, 'pause');
    const {outs} = feed(state, 30, FLAT, {opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.ok(outs.slice(0, 18).every(o => o.hill.mode === 'pause'));
    assert.ok(outs.slice(18).every(o => o.hill.mode === null));
});

test('sprint step K: level 2 starts a real descent on a sprint and more descent than climb evidence', () => {
    const outs = sprRun({...DESCENT, sprinters: ['7']}, {SPRINT_ON: 2});
    assert.deepEqual(outs[3].hill, {mode: null, descent: false});
    assert.deepEqual(outs[4].hill, {mode: 'pause', descent: true});
    assert.deepEqual(outs[4].det.score, [0, 5]);
    assert.deepEqual(outs[4].state.hill, {kind: 1, n: 0, alt: 100, real: true});
});

test('sprint step K\': level 1 starts nothing; the roller is real from its first sample', () => {
    const outs = sprRun({...DESCENT, sprinters: ['7']}, {SPRINT_ON: 1});
    assert.equal(outs[10].hill.mode, null);
    assert.deepEqual(outs[11].hill, {mode: 'pause', descent: true});
});

test('sprint step L: a level-2 descent ends when its score reaches 0', () => {
    const outs = sprRun(i => (i < 5 ? {...DESCENT, sprinters: ['7']} : FLAT), {SPRINT_ON: 2});
    assert.ok(outs.slice(5, 9).every(o => o.hill.mode === 'pause'));
    assert.ok(outs.slice(9, 13).every(o => o.hill.mode === null));
});

test('sprint step M1-M3: level 2 needs the descent score above the climb score', () => {
    const script = (d, c) => i => (i < d ? DESCENT : i < d + c ? CLIMB : {...HOLD, sprinters: ['7']});
    let outs = sprRun(script(3, 1), {SPRINT_ON: 2});
    assert.deepEqual(outs[7].det.score, [1, 2]);
    assert.equal(outs[7].hill.mode, null);
    assert.deepEqual(outs[8].hill, {mode: 'pause', descent: true});
    assert.deepEqual(outs[8].det.score, [0, 2]);
    assert.ok(sprRun(script(3, 1), {SPRINT_ON: 1}).every(o => o.hill.mode === null));
    outs = sprRun(script(3, 2), {SPRINT_ON: 2});
    assert.deepEqual(outs[5].det.score, [2, 1]);
    assert.ok(outs.every(o => o.hill.mode === null));
    outs = sprRun(script(2, 1), {SPRINT_ON: 2});
    assert.deepEqual(outs[3].det.score, [1, 1]);
    assert.ok(outs.every(o => o.hill.mode === null));
});

test('sprint step N: the input state is not mutated with a running count', () => {
    const {state} = feed(flat(T.initialLiveTerrain()), 16, SPR_A, {opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.deepEqual(state.spr, {7: 2});
    const copy = JSON.parse(JSON.stringify(state));
    T.liveTerrainStep(state, {sampleT: state.t + 1, ...DESCENT, altitude: 100, ahead: null,
                              sprinters: ['7'], opts: {SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.deepEqual(JSON.parse(JSON.stringify(state)), copy);
});


// ---------- the sprint in W/kg (terrain.SPRINT_WKG) and the coasting puller (terrain.SPRINT_COAST_WKG) ----------

// The same chain [3, 2, 4, 1] (rider 1 is me), the puller rider 3. Plan weights 3: 75, 2: 100, 4: 50, me 75; plan watts
// 300 each. Base powers 3: 150, 2: 500, 4: 240, me 150 (2.0, 5.0, 4.8, 2.0 W/kg).
const WKG = Object.freeze({SPRINT_ON: 1, SPRINT_WKG: 1});
const COAST = Object.freeze({SPRINT_ON: 1, SPRINT_COAST_WKG: 1});
const wkgPlan = (weights = {}, {watts = {}, numeric = false} = {}) => {
    const w = {3: 75, 2: 100, 4: 50, 1: 75, ...weights};
    return {riders: [3, 2, 4, 1].map(id => ({id: numeric ? id : String(id), weight: w[id], watts: watts[id] ?? 300}))};
};
const wkgRows = (powers = {}, ages = {}) => sprRows({3: 150, 2: 500, 4: 240, 1: 150, ...powers}, ages);
const sprW = (nearby, {chain = SPR_CHAIN, puller = '3', opts = WKG, plan = wkgPlan()} = {}) =>
    T.sprinters(nearby, {chain, selfId: '1', puller, opts: {...OLD, ...opts}, plan});

test('sprinters in W/kg: watts mode is today, with and without a plan; W/kg names riders by power over plan weight', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_ON: 1}}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_ON: 1}, plan: undefined}), ['2']);
    assert.deepEqual(sprW(wkgRows()), ['2', '4']);
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_ON: 2, SPRINT_WKG: 1}}), ['2', '4']);
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_WKG: 1}}), []);
});

test('sprinters in W/kg: 440 W is a sprint in watts, 4.4 W/kg is under the floor', () => {
    assert.deepEqual(sprW(wkgRows({2: 440}), {opts: {SPRINT_ON: 1}}), ['2']);
    assert.deepEqual(sprW(wkgRows({2: 440})), ['4']);
});

test('sprinters in W/kg: the floor SPRINT_MIN_WKG and the factor SPRINT_F, both at least', () => {
    assert.deepEqual(sprW(wkgRows({4: 100, 2: 450})), ['2']);
    assert.deepEqual(sprW(wkgRows({4: 100, 2: 449})), []);
    // Rider 3 and me at 2.5 W/kg: rider 2 needs 5.0 (rider 4 at 4.8 is under it).
    assert.deepEqual(sprW(wkgRows({3: 187.5, 1: 187.5, 2: 500})), ['2']);
    assert.deepEqual(sprW(wkgRows({3: 187.5, 1: 187.5, 2: 499})), []);
    assert.deepEqual(sprW(wkgRows(), {opts: {...WKG, SPRINT_MIN_WKG: 5}}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {...WKG, SPRINT_MIN_WKG: 5.01}}), []);
    assert.deepEqual(sprW(wkgRows({4: 200}), {opts: {...WKG, SPRINT_MIN_WKG: 0}}), ['2', '4']);
    assert.deepEqual(sprW(wkgRows(), {opts: {...WKG, SPRINT_F: 2.5}}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {...WKG, SPRINT_F: 2.4}}), ['2', '4']);
});

test('sprinters in W/kg: SPRINT_MIN_W is not read in W/kg, SPRINT_MIN_WKG not in watts', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: {...WKG, SPRINT_MIN_W: 1000}}), ['2', '4']);
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_ON: 1, SPRINT_MIN_WKG: 99}}), ['2']);
});

test('sprinters in W/kg: a rider without a usable plan weight has no value, never a zero', () => {
    for (const bad of [0, undefined, null, NaN, -5, '50']) {
        assert.deepEqual(sprW(wkgRows(), {plan: wkgPlan({4: bad})}), ['2'], String(bad));
    }
    // Rider 4 and me without a weight: rider 2 has one other with a value (two negative values would make his median
    // negative, two string weights 4.8 and 2.0: both would name him).
    for (const bad of [0, undefined, null, NaN, -5, '50']) {
        assert.deepEqual(sprW(wkgRows(), {plan: wkgPlan({4: bad, 1: bad})}), [], String(bad));
    }
    // The puller without a weight: still the puller (his row counts), but no value among the others.
    assert.deepEqual(sprW(wkgRows(), {plan: wkgPlan({3: 0})}), []);
    assert.deepEqual(sprW(wkgRows({4: 100}), {plan: wkgPlan({3: 0})}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {plan: wkgPlan({2: 0})}), ['4']);
});

test('sprinters in W/kg: no plan, no puller; the plan\'s ids may be numbers', () => {
    assert.deepEqual(sprW(wkgRows(), {plan: null}), []);
    assert.deepEqual(sprW(wkgRows(), {plan: {}}), []);
    assert.deepEqual(sprW(wkgRows(), {puller: '2'}), ['4']);
    assert.deepEqual(sprW(wkgRows(), {puller: null}), []);
    assert.deepEqual(sprW(wkgRows(), {plan: wkgPlan({}, {numeric: true})}), ['2', '4']);
});

const inputs = (nearby, {chain = SPR_CHAIN, puller = '3', opts, plan = wkgPlan()} = {}) =>
    T.sprintInputs(nearby, {chain, selfId: '1', puller, plan, opts: {...OLD, ...opts}});
const P3 = {id: '3', wkg: 2, frac: 0.5};

test('sprintInputs: the sprinters alone unless the trigger is on and SPRINT_COAST_WKG above 0', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: {SPRINT_ON: 1}}), {sprinters: ['2']});
    assert.deepEqual(inputs(wkgRows()), {sprinters: []});
    assert.deepEqual(inputs(wkgRows(), {opts: {SPRINT_ON: 0, SPRINT_COAST_WKG: 1}}), {sprinters: []});
});

test('sprintInputs: with the coasting condition, the puller\'s W/kg and fraction of his plan watts', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: COAST}), {sprinters: ['2'], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: {...COAST, SPRINT_WKG: 1}}), {sprinters: ['2', '4'], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, puller: 3}), {sprinters: ['2'], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, puller: null}), {sprinters: [], puller: {id: null, wkg: null, frac: null}});
});

test('sprintInputs: the puller\'s row as sprinters finds it; a missing row, power, weight or plan watts is null', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, puller: '9'}), {sprinters: [], puller: {id: '9', wkg: null, frac: null}});
    const none = {sprinters: [], puller: {id: '3', wkg: null, frac: null}};
    assert.deepEqual(inputs(wkgRows({}, {3: ROT_MAX_AGE_MS}), {opts: COAST}), none);
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, chain: chainOf([2, 4, 1])}), none);
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, plan: wkgPlan({3: 0})}),
                     {sprinters: ['2'], puller: {id: '3', wkg: null, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, plan: wkgPlan({}, {watts: {3: 0}})}),
                     {sprinters: ['2'], puller: {id: '3', wkg: 2, frac: null}});
    const blind = {sprinters: ['2'], puller: {id: '3', wkg: null, frac: null}};
    assert.deepEqual(inputs(wkgRows(), {opts: COAST, plan: null}), blind);
    assert.deepEqual(inputs(wkgRows({3: null}), {opts: COAST}), blind);
});

// A rider without plan data is out of the descent rules only for himself, never for the team (the user, 17 Dec 2026:
// "Nur für ihn"; without a weight a rider is judged against himself in watts, W/kg only where riders are compared).
// There is no plan-data gate: each rule reads only what it needs of the one rider it reads it of. The shipped setting
// (W/kg sprint at 1.75, the hold at 0.7) over OLD.
const SHIP = Object.freeze({SPRINT_ON: 1, SPRINT_WKG: 1, SPRINT_F: 1.75, HOLD_LO: 0.7});

test('per rider R1-R4: a rider without a plan weight is no sprinter and no "other"; the puller keeps his fraction', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP}), {sprinters: ['2', '4'], puller: {id: '3', wkg: 2, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({4: 0})}), {sprinters: ['2'], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({2: 0})}), {sprinters: ['4'], puller: P3});
    // The puller without a weight: his W/kg is null, his fraction stays (the hold reads it).
    const noKg = {id: '3', wkg: null, frac: 0.5};
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({3: 0})}), {sprinters: [], puller: noKg});
    assert.deepEqual(inputs(wkgRows({4: 100}), {opts: SHIP, plan: wkgPlan({3: 0})}), {sprinters: ['2'], puller: noKg});
});

test('per rider R5-R8: plan watts are read of the puller only; no weight at all or no plan leaves the puller', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({}, {watts: {3: 0}})}),
                     {sprinters: ['2', '4'], puller: {id: '3', wkg: 2, frac: null}});
    // A sprinter's plan watts are not read in the median mode.
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({}, {watts: {2: 0}})}),
                     {sprinters: ['2', '4'], puller: {id: '3', wkg: 2, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: wkgPlan({3: 0, 2: 0, 4: 0, 1: 0})}),
                     {sprinters: [], puller: {id: '3', wkg: null, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: SHIP, plan: null}),
                     {sprinters: [], puller: {id: '3', wkg: null, frac: null}});
});

// The step with the coasting condition: each sample carries the puller {id: '3', wkg, frac: 1}, wkg 3.0 unless given.
const withPuller = (sample, low = {}) => i => {
    const s = typeof sample === 'function' ? sample(i) : sample;
    return {...s, puller: {id: '3', wkg: low[i] ?? 3.0, frac: 1}};
};
const firstPause = outs => outs.findIndex(o => o.hill.mode === 'pause');

test('coasting C1-C2: a sprint needs the puller under SPRINT_COAST_WKG; at the sprint\'s last sample it counts', () => {
    const c1 = sprRun(withPuller(SPR_A), COAST);
    assert.equal(firstPause(c1), 26);
    assert.deepEqual(sprModes(c1), sprModes(sprRun(DESCENT)));
    assert.equal(firstPause(sprRun(withPuller(SPR_A, {18: 0.5}), COAST)), 18);
});

test('coasting C3-C4: one of the last SPRINT_S samples, the sprint\'s own; the sample before it does not count', () => {
    const c3 = sprRun(withPuller(SPR_A, {14: 0.5}), COAST);
    assert.equal(firstPause(c3), 18);
    assert.deepEqual([13, 14, 15, 18, 19, 30].map(i => c3[i].state.low), [5, 0, 1, 4, 5, 5]);
    assert.equal(c3[0].state.low, 5);
    assert.equal(firstPause(sprRun(withPuller(SPR_A, {13: 0.5}), COAST)), 26);
});

test('coasting C5-C6: no puller or no W/kg is no coasting; under is strictly under', () => {
    assert.equal(firstPause(sprRun(SPR_A, COAST)), 26);
    const blind = i => ({...SPR_A(i), puller: {id: '3', wkg: null, frac: null}});
    assert.equal(firstPause(sprRun(blind, COAST)), 26);
    assert.equal(firstPause(sprRun(withPuller(SPR_A, {18: 1.0}), COAST)), 26);
    assert.equal(firstPause(sprRun(withPuller(SPR_A, {18: 0.99}), COAST)), 18);
});

test('coasting C7: a sprint held on waits for the puller to coast', () => {
    const outs = sprRun(withPuller(sprintAt(DESCENT, [14, 20]), {20: 0.5}), COAST);
    assert.equal(outs[18].hill.mode, 'flag');
    assert.equal(outs[19].hill.mode, 'flag');
    assert.equal(firstPause(outs), 20);
});

test('coasting C8: without SPRINT_ON, or without SPRINT_COAST_WKG, the puller is not read and no state has low', () => {
    const c3 = withPuller(SPR_A, {14: 0.5});
    const one = sprRun(c3, {SPRINT_ON: 1});
    assert.deepEqual(one, sprRun(SPR_A, {SPRINT_ON: 1}));
    const off = sprRun(c3, {SPRINT_COAST_WKG: 1});
    assert.deepEqual(off, sprRun(DESCENT));
    assert.ok([...one, ...off].every(o => !('low' in o.state)));
});

test('coasting C9: level 2 starts a descent only with the puller coasting', () => {
    const opts = {SPRINT_ON: 2, SPRINT_COAST_WKG: 1};
    const steady = sprRun(withPuller({...DESCENT, sprinters: ['7']}), opts);
    assert.equal(steady.findIndex(o => o.hill.mode !== null), 11);
    assert.equal(firstPause(steady), 26);
    const coast = sprRun(withPuller({...DESCENT, sprinters: ['7']}, Object.fromEntries([...Array(70).keys()].map(i => [i, 0.5]))),
                         opts);
    assert.equal(coast[3].hill.mode, null);
    assert.deepEqual(coast[4].hill, {mode: 'pause', descent: true});
    assert.deepEqual(coast[4].state.hill, {kind: 1, n: 0, alt: 100, real: true});
});

test('coasting C10: the window follows SPRINT_S', () => {
    const opts = {...COAST, SPRINT_S: 2};
    const s = sprintAt(DESCENT, [14, 15]);
    assert.equal(firstPause(sprRun(withPuller(s, {13: 0.5}), opts)), 26);
    assert.equal(firstPause(sprRun(withPuller(s, {14: 0.5}), opts)), 15);
});


// ---------- the descent hold (terrain.HOLD_LO, HOLD_HI) ----------

test('sprintInputs: with HOLD_LO above 0 the puller\'s load, whatever SPRINT_ON is', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: {HOLD_LO: 0.7}}), {sprinters: [], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: {HOLD_LO: 0.7}, puller: '1'}), {sprinters: [], puller: {id: '1', wkg: 2, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: {HOLD_LO: 0.7, SPRINT_ON: 1}}), {sprinters: ['2'], puller: P3});
    assert.deepEqual(inputs(wkgRows(), {opts: {HOLD_LO: 0}}), {sprinters: []});
});

// Each sample carries the puller {id: '3', wkg: 3, frac}, frac 0.9 unless given (by index, or a function of it).
const HO = Object.freeze({HOLD_LO: 0.75, HOLD_HI: 1.25});
const withFrac = (sample, frac = 0.9, id = () => '3') => i => {
    const s = typeof sample === 'function' ? sample(i) : sample;
    return {...s, puller: {id: id(i), wkg: 3, frac: typeof frac === 'function' ? frac(i) : frac}};
};
const holds = outs => outs.flatMap((o, i) => (o.hill.hold === true ? [i] : []));
const span = (a, b) => [...Array(b - a + 1).keys()].map(k => a + k);
const holdsIn = (outs, a, b) => holds(outs).filter(i => i >= a && i <= b);
const PAUSE = {mode: 'pause', descent: true};
const HELD = {mode: 'pause', descent: true, hold: true};
const SPR_H8 = withFrac(sprintAt(DESCENT, [30, 34]));

test('hold H1: a real descent with the puller in range holds; the state keeps his last 5 fractions', () => {
    const outs = sprRun(withFrac(DESCENT), HO);
    assert.deepEqual(holds(outs), span(26, 69));
    assert.deepEqual(outs[25].hill, {mode: 'flag', descent: true});
    assert.deepEqual(outs[26].hill, HELD);
    assert.deepEqual(outs[26].state.out.hill, HELD);
    assert.deepEqual(outs[26].state.hill, {kind: 1, n: 15, alt: 100, real: true});
    assert.deepEqual(outs[26].state.pul, {id: '3', f: [0.9, 0.9, 0.9, 0.9, 0.9]});
});

test('hold H2: off (no opts, HOLD_LO 0) is today, with no pul key', () => {
    const def = sprRun(DESCENT);
    for (const opts of [undefined, {HOLD_LO: 0}]) {
        const outs = sprRun(withFrac(DESCENT), opts);
        assert.deepEqual(outs, def);
        assert.ok(outs.every(o => !('pul' in o.state)));
    }
});

test('hold H3: the puller only from 24 on: 5 samples of him are needed', () => {
    const s = i => (i < 24 ? DESCENT : withFrac(DESCENT)(i));
    assert.deepEqual(holds(sprRun(s, HO)), span(28, 69));
});

test('hold H4, H15: the range HOLD_LO to HOLD_HI, both inclusive; HOLD_HI defaults to 1.3', () => {
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 0.75), HO)), span(26, 69));
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 0.74), HO)), []);
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 1.25), HO)), span(26, 69));
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 1.26), HO)), []);
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 1.3), {HOLD_LO: 0.7})), span(26, 69));
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 1.31), {HOLD_LO: 0.7})), []);
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 0.7), {HOLD_LO: 0.7})), span(26, 69));
    assert.deepEqual(holds(sprRun(withFrac(DESCENT, 0.69), {HOLD_LO: 0.7})), []);
});

test('hold H5: the mean of the last 5: one dropout keeps it, two end it until they are out of the window', () => {
    const outs = sprRun(withFrac(DESCENT, i => (i === 30 || i === 31 ? 0 : 1)), HO);
    assert.deepEqual(holdsIn(outs, 28, 40), [28, 29, 30, 35, 36, 37, 38, 39, 40]);
});

test('hold H6: another puller starts the series over', () => {
    const outs = sprRun(withFrac(DESCENT, 0.9, i => (i < 30 ? '3' : '4')), HO);
    assert.deepEqual(holdsIn(outs, 26, 38), [...span(26, 29), ...span(34, 38)]);
});

test('hold H7: a missing fraction empties the series', () => {
    const outs = sprRun(withFrac(DESCENT, i => (i === 30 ? null : 0.9)), HO);
    assert.deepEqual(holdsIn(outs, 26, 38), [...span(26, 29), ...span(35, 38)]);
    assert.deepEqual(outs[30].state.pul, {id: '3', f: []});
});

test('hold H8: a sprint on the descent ends the hold for the rest of it (the latch)', () => {
    const outs = sprRun(SPR_H8, {...HO, SPRINT_ON: 1});
    assert.deepEqual(holds(outs), span(26, 33));
    assert.ok(!('sprint' in outs[33].state.hill));
    assert.deepEqual(outs[34].state.hill, {kind: 1, n: 23, alt: 100, real: true, sprint: true});
    assert.deepEqual(outs[34].hill, {mode: 'pause', descent: true, stay: true});
    assert.deepEqual(outs[40].hill, {mode: 'pause', descent: true, stay: true});
});

test('hold H9: a sprint in the roller makes it real and latched: no hold', () => {
    const outs = sprRun(withFrac(SPR_A), {...HO, SPRINT_ON: 1});
    assert.deepEqual(holds(outs), []);
    assert.deepEqual(outs[18].hill, {mode: 'pause', descent: true, stay: true});
    assert.equal(outs[18].state.hill.sprint, true);
});

test('hold H10: with the trigger off no sprint, no latch, no spr', () => {
    const outs = sprRun(SPR_H8, HO);
    assert.deepEqual(holds(outs), span(26, 69));
    assert.ok(outs.every(o => !('spr' in o.state)));
    assert.ok(!('sprint' in outs[34].state.hill));
});

test('hold H11: a climb never holds', () => {
    assert.deepEqual(holds(sprRun(withFrac(CLIMB), HO)), []);
});

test('hold H12: the latch lasts until that descent ends; the next descent holds again', () => {
    const s = withFrac(i => {
        const base = i < 40 ? DESCENT : i < 80 ? FLAT : DESCENT;
        return i >= 30 && i <= 34 ? {...base, sprinters: ['7']} : base;
    });
    const {outs} = feed(flat(T.initialLiveTerrain()), 130, s, {opts: {...HO, SPRINT_ON: 1, SPRINT_OWN: 0}});
    assert.deepEqual(holds(outs), [...span(26, 33), ...span(106, 129)]);
    assert.notEqual(outs[60].state.hill, null);
    assert.equal(outs[61].state.hill, null);
    assert.deepEqual(outs[91].hill, {mode: 'flag', descent: true});
    assert.ok(!('sprint' in outs[106].state.hill));
});

test('hold H13: a level-2 jump is latched at its start: no hold', () => {
    const outs = sprRun(withFrac({...DESCENT, sprinters: ['7']}), {...HO, SPRINT_ON: 2});
    assert.deepEqual(outs[4].state.hill, {kind: 1, n: 0, alt: 100, real: true, sprint: true});
    assert.deepEqual(outs[4].hill, {mode: 'pause', descent: true, stay: true});
    assert.deepEqual(holds(outs), []);
});

test('hold H14: no sprint on by the coasting condition: no latch, the hold stays', () => {
    assert.deepEqual(holds(sprRun(SPR_H8, {...HO, SPRINT_ON: 1, SPRINT_COAST_WKG: 1})), span(26, 69));
});

// The stay (review of Task 5, 14 Dec 2026): on a real descent with the puller's 5-sample mean at HOLD_LO or above but no
// hold (a sprint latched, or the mean above HOLD_HI), out.hill is STAY and turns.mjs runs no owner rule.
const STAY = {mode: 'pause', descent: true, stay: true};
const TH = Object.freeze({...HO, SPRINT_ON: 1});
const stays = outs => outs.flatMap((o, i) => (o.hill.stay === true ? [i] : []));
const noBoth = outs => assert.ok(outs.every(o => !('hold' in o.hill && 'stay' in o.hill)), 'no out has both keys');

test('stay Y1: a sprint ends the hold, the puller still in range: stay to the descent\'s end', () => {
    const outs = sprRun(SPR_H8, TH);
    assert.deepEqual(holds(outs), span(26, 33));
    assert.deepEqual(stays(outs), span(34, 69));
    assert.deepEqual(outs[33].hill, HELD);
    assert.deepEqual(outs[34].hill, STAY);
    assert.deepEqual(outs[34].state.out.hill, STAY);
    noBoth(outs);
});

test('stay Y2: the mean above HOLD_HI: no hold, stay; the roller has no key', () => {
    for (const outs of [sprRun(withFrac(DESCENT, 1.26), HO), sprRun(withFrac(DESCENT, 1.31), {HOLD_LO: 0.7})]) {
        assert.deepEqual(holds(outs), []);
        assert.deepEqual(stays(outs), span(26, 69));
        assert.deepEqual(outs[25].hill, {mode: 'flag', descent: true});
    }
});

test('stay Y3: under HOLD_LO no stay; at HOLD_LO the hold', () => {
    const low = sprRun(withFrac(DESCENT, 0.74), HO);
    assert.deepEqual(holds(low), []);
    assert.deepEqual(stays(low), []);
    assert.deepEqual(low[26].hill, PAUSE);
    const at = sprRun(withFrac(DESCENT, 0.75), HO);
    assert.deepEqual(holds(at), span(26, 69));
    assert.deepEqual(stays(at), []);
});

test('stay Y4: the puller eases off after the sprint: the stay ends when his mean is under HOLD_LO', () => {
    const outs = sprRun(withFrac(sprintAt(DESCENT, [30, 34]), i => (i < 40 ? 0.9 : 0.5)), TH);
    assert.deepEqual(stays(outs), span(34, 40));
    assert.deepEqual(outs[41].hill, PAUSE);
});

test('stay Y5: another puller starts the series over: no stay until 5 samples of his', () => {
    const outs = sprRun(withFrac(sprintAt(DESCENT, [30, 34]), 0.9, i => (i < 40 ? '3' : '4')), TH);
    assert.deepEqual(stays(outs), [...span(34, 39), ...span(44, 69)]);
    assert.deepEqual(outs[40].hill, PAUSE);
});

test('stay Y6: a missing fraction empties the series', () => {
    const outs = sprRun(withFrac(sprintAt(DESCENT, [30, 34]), i => (i === 40 ? null : 0.9)), TH);
    assert.deepEqual(stays(outs), [...span(34, 39), ...span(45, 69)]);
});

test('stay Y7: a sprint in the roller: no hold, stay from the real descent on', () => {
    const outs = sprRun(withFrac(SPR_A), TH);
    assert.deepEqual(holds(outs), []);
    assert.deepEqual(stays(outs), span(18, 69));
    assert.deepEqual(outs[17].hill, {mode: 'flag', descent: true});
});

test('stay Y8: the latch\'s stay lasts until that descent ends; the next descent holds', () => {
    const s = withFrac(i => {
        const base = i < 40 ? DESCENT : i < 80 ? FLAT : DESCENT;
        return i >= 30 && i <= 34 ? {...base, sprinters: ['7']} : base;
    });
    const {outs} = feed(flat(T.initialLiveTerrain()), 130, s, {opts: {...TH, SPRINT_OWN: 0}});
    assert.deepEqual(holds(outs), [...span(26, 33), ...span(106, 129)]);
    assert.deepEqual(stays(outs), span(34, 60));
});

test('stay Y9: a level-2 jump stays from its start', () => {
    const outs = sprRun(withFrac({...DESCENT, sprinters: ['7']}), {...HO, SPRINT_ON: 2});
    assert.deepEqual(holds(outs), []);
    assert.deepEqual(stays(outs), span(4, 69));
});

test('stay Y10: the puller\'s own surge above HOLD_HI stays, no trigger needed; the hold comes back', () => {
    const outs = sprRun(withFrac(DESCENT, i => (i >= 30 && i <= 32 ? 2.5 : 1)), HO);
    assert.deepEqual(holds(outs), [...span(26, 29), ...span(37, 69)]);
    assert.deepEqual(stays(outs), span(30, 36));
    noBoth(outs);
});

test('stay Y11: two dropouts under HOLD_LO: no stay', () => {
    const outs = sprRun(withFrac(DESCENT, i => (i === 30 || i === 31 ? 0 : 1)), HO);
    assert.deepEqual(stays(outs), []);
    assert.deepEqual(outs[31].hill, PAUSE);
});

test('stay Y12: a climb never stays', () => {
    const outs = sprRun(withFrac(CLIMB, 1.26), HO);
    assert.deepEqual(holds(outs), []);
    assert.deepEqual(stays(outs), []);
});

test('stay Y13: the hold off has no stay key and is today; no sprint on, no stay', () => {
    const off = sprRun(SPR_H8, {SPRINT_ON: 1});
    assert.ok(off.every(o => !('stay' in o.hill) && !('stay' in o.state.out.hill)), 'no stay key');
    assert.deepEqual(off, sprRun(sprintAt(DESCENT, [30, 34]), {SPRINT_ON: 1}));
    for (const opts of [{...TH, SPRINT_COAST_WKG: 1}, HO]) {
        const outs = sprRun(SPR_H8, opts);
        assert.deepEqual(holds(outs), span(26, 69));
        assert.deepEqual(stays(outs), []);
    }
});


// ---------- the own-baseline sprint mode (terrain.SPRINT_OWN, on by default since 17 Dec 2026) ----------

// The user, 17 Dec 2026: compare a rider with himself ("Ja, mit simulieren"), without a weight in watts ("ohne gewicht
// einfach die watt nehmen"). wkgRows() and wkgPlan(): powers 3 (the puller) 150, 2 500, 4 240, me 150 W; plan weights 75,
// 100, 50, 75 kg; plan watts 300 each. Fractions 0.5, 1.67, 0.8, 0.5; W/kg 2, 5, 4.8, 2.
const OWN = Object.freeze({SPRINT_ON: 1, SPRINT_OWN: 1});
const FRACS = Object.freeze({1: 0.5, 2: 500 / 300, 3: 0.5, 4: 0.8});

test('own mode: the jumpers, at least SPRINT_OWN_HI times their plan watts and SPRINT_MIN_WKG; at both levels only', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: OWN}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_ON: 2}}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {SPRINT_OWN: 1}}), []);
    assert.deepEqual(sprW(wkgRows({2: 450}), {opts: OWN}), ['2']);                   // 1.5 and 4.5
    assert.deepEqual(sprW(wkgRows({2: 449}), {opts: OWN}), []);
    assert.deepEqual(sprW(wkgRows({2: 449}), {opts: {...OWN, SPRINT_OWN_HI: 1.4}}), []);
    assert.deepEqual(sprW(wkgRows({2: 449}), {opts: {...OWN, SPRINT_OWN_HI: 1.4, SPRINT_MIN_WKG: 4.49}}), ['2']);
    assert.deepEqual(sprW(wkgRows({2: 449}), {opts: {...OWN, SPRINT_MIN_WKG: 4}}), []);
    assert.deepEqual(sprW(wkgRows({4: 450}), {opts: OWN}), ['2', '4']);
    assert.deepEqual(sprW(wkgRows({4: 450}), {opts: OWN, puller: '2'}), ['4']);
});

test('own mode: no puller or none with a fresh row names nobody; no minimum of other riders; I can be the jumper', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, puller: null}), []);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, puller: '9'}), []);
    assert.deepEqual(sprW(wkgRows({}, {3: ROT_MAX_AGE_MS}), {opts: OWN}), []);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, chain: chainOf([3, 2])}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, chain: chainOf([3, 4, 1])}), []);
    assert.deepEqual(sprW(wkgRows({2: 150, 1: 500}), {opts: OWN}), ['1']);
    assert.deepEqual(sprW(wkgRows({3: 0, 4: 0, 1: 0}), {opts: OWN}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({}, {numeric: true})}), ['2']);
});

test('own mode: the median settings are not read; SPRINT_MIN_W only for a rider without a usable weight', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_F: 99, SPRINT_MIN_W: 1000, SPRINT_WKG: 0}}), ['2']);
    // He has a weight: the watts floor is not his.
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_MIN_W: 1000}}), ['2']);
    // Others without a weight are no matter to him (no median); the puller without one is still the puller.
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({4: 0})}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({3: 0})}), ['2']);
});

test('own mode: without a usable weight in watts (floor SPRINT_MIN_W); without plan watts never a jumper', () => {
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({2: 0})}), ['2']);
    for (const bad of [undefined, null, NaN, -5, '50']) {
        assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({2: bad})}), ['2'], String(bad));
    }
    const noKg = wkgPlan({2: 0});
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_MIN_W: 500}, plan: noKg}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_MIN_W: 501}, plan: noKg}), []);
    assert.deepEqual(sprW(wkgRows(), {opts: {...OWN, SPRINT_MIN_WKG: 99}, plan: noKg}), ['2']);
    assert.deepEqual(sprW(wkgRows({2: 450}), {opts: OWN, plan: noKg}), ['2']);
    assert.deepEqual(sprW(wkgRows({2: 449}), {opts: OWN, plan: noKg}), []);
    const none = wkgPlan({3: 0, 2: 0, 4: 0, 1: 0});
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: none}), ['2']);
    assert.deepEqual(sprW(wkgRows({4: 450}), {opts: OWN, plan: none}), ['2', '4']);
    // Twice his plan watts of 100, but 200 W is under the floor; 250 W is on it.
    const low = wkgPlan({2: 0}, {watts: {2: 100}});
    assert.deepEqual(sprW(wkgRows({2: 200}), {opts: OWN, plan: low}), []);
    assert.deepEqual(sprW(wkgRows({2: 250}), {opts: OWN, plan: low}), ['2']);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: wkgPlan({}, {watts: {2: 0}})}), []);
    assert.deepEqual(sprW(wkgRows(), {opts: OWN, plan: null}), []);
});

test('own mode: sprintInputs adds fracs, power over plan watts of every fresh rider of my chain, puller and me included', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: OWN}), {sprinters: ['2'], fracs: FRACS});
    assert.deepEqual(inputs(wkgRows(), {opts: {...OWN, HOLD_LO: 0.7}}), {sprinters: ['2'], fracs: FRACS, puller: P3});
    assert.deepEqual(inputs(wkgRows({1: null}, {4: ROT_MAX_AGE_MS}), {opts: OWN}),
                     {sprinters: ['2'], fracs: {2: 500 / 300, 3: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: OWN, chain: chainOf([3, 2])}), {sprinters: ['2'], fracs: {2: 500 / 300, 3: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: WKG}), {sprinters: ['2', '4']});
    assert.deepEqual(inputs(wkgRows(), {opts: {SPRINT_OWN: 1}}), {sprinters: []});
});

test('own mode: fracs need plan watts only, the weight is not read; no gate', () => {
    assert.deepEqual(inputs(wkgRows(), {opts: OWN, plan: wkgPlan({}, {watts: {4: 0}})}),
                     {sprinters: ['2'], fracs: {1: 0.5, 2: 500 / 300, 3: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: OWN, plan: wkgPlan({4: 0})}), {sprinters: ['2'], fracs: FRACS});
    assert.deepEqual(inputs(wkgRows(), {opts: {...OWN, HOLD_LO: 0.7}, plan: wkgPlan({3: 0, 2: 0, 4: 0, 1: 0})}),
                     {sprinters: ['2'], fracs: FRACS, puller: {id: '3', wkg: null, frac: 0.5}});
    assert.deepEqual(inputs(wkgRows(), {opts: OWN, plan: null}), {sprinters: [], fracs: {}});
});

// The own mode's step. Rider 7 rides the fraction `lo` (0.3) and 2 on the indices a to b, where he is also in sprinters;
// rider 3 rides 0.9; `from`: the first index with fracs; `gap`: indices without fracs and sprinters; `fr`: rider 7's
// fraction by index. Without a sprint the descent turns real at 26.
const ownAt = (a, b, {lo = 0.3, from = 0, fr = {}, gap = []} = {}) => i => {
    const s = {...DESCENT};
    if (i >= from && !gap.includes(i)) {
        s.fracs = {7: Object.hasOwn(fr, i) ? fr[i] : i >= a && i <= b ? 2 : lo, 3: 0.9};
        if (i >= a && i <= b) {
            s.sprinters = ['7'];
        }
    }
    return s;
};
const ownPause = (sample, opts) => firstPause(sprRun(sample, {...OWN, ...opts}));

test('own step O1: four jumper samples on a low baseline make the roller real; the state keeps base', () => {
    const outs = sprRun(ownAt(14, 17), OWN);
    assert.equal(firstPause(outs), 17);
    assert.deepEqual(span(13, 18).map(i => outs[i].state.spr), [{}, {7: 1}, {7: 2}, {7: 3}, {7: 4}, {}]);
    assert.deepEqual(outs[13].state.base, {7: Array(10).fill(0.3), 3: Array(10).fill(0.9)});
    assert.deepEqual(outs[17].state.base[7], [...Array(6).fill(0.3), 2, 2, 2, 2]);
    assert.deepEqual(outs[16].hill, {mode: 'flag', descent: true});
    assert.deepEqual(outs[17].hill, {mode: 'pause', descent: true});
    assert.deepEqual(Object.keys(outs[20].state), ['t', 'score', 'hill', 'ref', 'out', 'spr', 'base']);
});

test('own step O2-O3: three samples are none; the baseline must be full before the first jump', () => {
    assert.equal(ownPause(ownAt(14, 16)), 26);
    assert.equal(ownPause(ownAt(14, 17, {from: 4})), 17);
    assert.equal(ownPause(ownAt(14, 17, {from: 5})), 26);                // nine values are no full series
});

test('own step O4-O5: the baseline\'s mean at most SPRINT_OWN_LO; the mean decides, not each sample', () => {
    assert.equal(ownPause(ownAt(14, 17, {lo: 0.6})), 17);
    assert.equal(ownPause(ownAt(14, 17, {lo: 0.61})), 26);
    assert.equal(ownPause(ownAt(14, 17, {lo: 0.5, fr: {8: 1.5}})), 17);
    assert.equal(ownPause(ownAt(14, 17, {lo: 0.5, fr: {8: 1.6}})), 26);
});

test('own step O6-O8: a sample without his fraction starts the series over; a count, once broken, needs a low baseline', () => {
    assert.equal(ownPause(ownAt(14, 17, {gap: [10]})), 26);
    assert.equal(ownPause(ownAt(14, 17, {gap: [3]})), 17);
    // Index 16 at 1.0 and no sprinters: the count starts over and the series before 17 is no low baseline any more.
    const broken = ownAt(14, 20, {fr: {16: 1.0}});
    assert.equal(ownPause(i => {
        const s = broken(i);
        return i === 16 ? {...s, sprinters: undefined} : s;
    }), 26);
    assert.equal(ownPause(ownAt(14, 25, {lo: 1.0})), 26);
});

test('own step O9-O12: SPRINT_OWN_S, SPRINT_OWN_BASE_S and SPRINT_OWN_LO; SPRINT_S is not read', () => {
    assert.equal(ownPause(ownAt(14, 17), {SPRINT_OWN_S: 5}), 26);
    assert.equal(ownPause(ownAt(14, 18), {SPRINT_OWN_S: 5}), 18);
    assert.equal(ownPause(ownAt(14, 15), {SPRINT_OWN_S: 2}), 15);
    assert.equal(ownPause(ownAt(14, 15), {SPRINT_S: 2}), 26);
    assert.equal(ownPause(ownAt(14, 17, {from: 11}), {SPRINT_OWN_BASE_S: 3}), 17);
    assert.equal(ownPause(ownAt(14, 17, {from: 12}), {SPRINT_OWN_BASE_S: 3}), 26);
    assert.equal(ownPause(ownAt(14, 17), {SPRINT_OWN_LO: 0.3}), 17);
    assert.equal(ownPause(ownAt(14, 17), {SPRINT_OWN_LO: 0.2}), 26);
});

test('own step O13: the count is per rider', () => {
    const two = i => {
        const s = {...DESCENT, fracs: {7: i >= 14 && i <= 15 ? 2 : 0.3, 8: i >= 16 && i <= 17 ? 2 : 0.3, 3: 0.9}};
        return i >= 14 && i <= 15 ? {...s, sprinters: ['7']} : i >= 16 && i <= 17 ? {...s, sprinters: ['8']} : s;
    };
    assert.equal(ownPause(two), 26);
});

test('own step O14-O15: the median mode reads no fracs; SPRINT_OWN without SPRINT_ON is today', () => {
    const median = sprRun(ownAt(14, 18), {SPRINT_ON: 1});
    assert.equal(firstPause(median), 18);
    assert.ok(median.every(o => !('base' in o.state)), 'no base key');
    assert.equal(JSON.stringify(sprRun(ownAt(14, 18), {SPRINT_OWN: 1})), JSON.stringify(sprRun(DESCENT)));
});

test('own step O16: after "a sprint is on" today\'s hold, latch and stay', () => {
    const outs = sprRun(withFrac(ownAt(30, 33)), {...OWN, ...HO});
    assert.deepEqual(holds(outs), span(26, 32));
    assert.deepEqual(stays(outs), span(33, 69));
    assert.equal(outs[33].state.hill.sprint, true);
    assert.ok(!('sprint' in outs[32].state.hill));
});

test('own step O17: the coasting condition\'s window is SPRINT_OWN_S', () => {
    const opts = {SPRINT_COAST_WKG: 1};
    assert.equal(ownPause(withPuller(ownAt(14, 17), {13: 0.5}), opts), 26);
    assert.equal(ownPause(withPuller(ownAt(14, 17), {14: 0.5}), opts), 17);
    assert.equal(ownPause(withPuller(ownAt(14, 17), {17: 0.5}), opts), 17);
    assert.equal(ownPause(withPuller(ownAt(14, 17)), opts), 26);
    const outs = sprRun(withPuller(ownAt(14, 17), {14: 0.5}), {...OWN, ...opts});
    assert.deepEqual([0, ...span(13, 19)].map(i => outs[i].state.low), [4, 4, 0, 1, 2, 3, 4, 4]);
});

test('own step O18: a rider without a finite fraction is not in base', () => {
    const outs = sprRun(i => ({...DESCENT, fracs: {7: i === 5 ? NaN : 0.3, 8: null}}), OWN);
    assert.deepEqual(outs[6].state.base, {7: [0.3]});
});

test('own step O19: the input state is not mutated', () => {
    const sample = ownAt(14, 17);
    const {state} = feed(flat(T.initialLiveTerrain()), 16, sample, {opts: {...OLD, ...OWN}});
    assert.deepEqual(state.spr, {7: 2});
    const copy = JSON.stringify(state);
    T.liveTerrainStep(state, {sampleT: state.t + 1, altitude: 100, ahead: null, ...sample(16), opts: {...OLD, ...OWN}});
    assert.equal(JSON.stringify(state), copy);
});

// ---------- params (engine settings): turnsStep hands params.terrain over as these opts ----------

test('opts: an empty (frozen) opts object equals none; SCORE_MAX follows SCORE_IN unless given', () => {
    const climb = opts => feed(T.initialLiveTerrain(), 40, CLIMB, {opts});
    const base = climb(undefined);
    assert.deepEqual(climb(Object.freeze({})), base);
    assert.deepEqual(climb({...T.DEFAULTS}), base);
    assert.equal(climb({SCORE_IN: 16}).state.score[0], 26);                   // SCORE_IN + 10
    assert.equal(climb({SCORE_IN: 16, SCORE_MAX: 20}).state.score[0], 20);
    assert.equal(base.state.score[0], T.SCORE_MAX);
});

// Under the shipped defaults (no opts at all, T.DEFAULTS; branch review 3, 17 Dec 2026). shipStep(): one descent sample
// with the sprint inputs of `nearby` for my chain [3, 2, 4, 1], the puller rider 3. shipPlan(): plan watts 300 and 75 kg
// each, `over` replacing a rider's fields.
const shipStep = (state, t, nearby, {plan, puller = '3', chain = SPR_CHAIN, sample = DESCENT} = {}) => {
    const inp = T.sprintInputs(nearby, {chain, selfId: '1', puller, plan, opts: undefined});
    return {inp, ...T.liveTerrainStep(state, {sampleT: t, altitude: 100, ahead: null, opts: undefined, ...sample, ...inp})};
};
const shipPlan = (over = {}) => ({riders: [3, 2, 4, 1].map(id => ({id: String(id), watts: 300, weight: 75, ...over[id]}))});

test('own mode, shipped: odd plan and row shapes never throw and keep base and pul finite', () => {
    const plans = {
        'null': null, '{}': {}, 'riders null entry': {riders: [null, ...shipPlan().riders]},
        'riders object': {riders: {3: {watts: 300}}},
        'watts null': shipPlan({2: {watts: null}}), 'watts 0': shipPlan({2: {watts: 0}}), 'watts -5': shipPlan({2: {watts: -5}}),
        'watts string': shipPlan({2: {watts: '300'}, 3: {watts: '300'}}), 'weight null': shipPlan({2: {weight: null}}),
        'weight 0': shipPlan({2: {weight: 0}}), 'weight string': shipPlan({2: {weight: '75'}}),
        'puller no watts': shipPlan({3: {watts: null}}),
        'chain rider not in plan': {riders: shipPlan().riders.filter(r => r.id !== '2')},
    };
    const rowsets = {
        'normal': (i) => sprRows({2: i >= 14 && i <= 19 ? 600 : 90, 3: 250}),
        'no state': (i) => sprRows({2: 90}).map(r => (r.athleteId === 2 ? {athleteId: 2, age: 0} : r)),
        'power undefined': () => sprRows({2: undefined}),
        'power NaN': () => sprRows({2: NaN}),
        'power negative': (i) => sprRows({2: i < 14 ? -50 : 600, 3: 250}),
        'nearby null': () => null,
    };
    for (const [pn, plan] of Object.entries(plans)) {
        for (const [rn, rows] of Object.entries(rowsets)) {
            let st = flat(T.initialLiveTerrain()); let t = st.t;
            assert.doesNotThrow(() => {
                for (let i = 0; i < 30; i++) st = shipStep(st, ++t, rows(i), {plan}).state;
            }, `${pn} / ${rn}`);
            for (const v of Object.values(st.base ?? {}).flat()) assert.ok(Number.isFinite(v), `${pn} / ${rn}: base finite`);
            for (const v of st.pul?.f ?? []) assert.ok(Number.isFinite(v), `${pn} / ${rn}: pul finite`);
        }
    }
});
