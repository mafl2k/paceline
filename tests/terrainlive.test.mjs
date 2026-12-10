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
    const {outs} = feed(s, 60, i => ({...DESCENT, altitude: 100 - (i + 1) * 0.5}));
    const start = T.SCORE_IN - 1;
    assert.deepEqual(outs[start - 1].hill, {mode: null, descent: false});
    assert.deepEqual(outs[start].hill, {mode: 'flag', descent: true});
    assert.deepEqual(outs[start].det.score, [0, T.SCORE_IN]);
    // 15 m lost: 30 samples after the start sample.
    assert.equal(outs[start + 29].hill.mode, 'flag');
    assert.deepEqual(outs[start + 30].hill, {mode: 'pause', descent: true});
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
const row = (id, {speed = 30, draft = 50, age = 0, self = false, gap = 0} = {}) =>
    ({athleteId: id, ...(self ? {self: true} : {}), age, gapDistance: gap, state: {speed, draft, power: 200, worldTime: NOW}});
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
