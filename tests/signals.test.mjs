// Run with: node --test tests/signals.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../pages/src/engine/signals.mjs';
import {ROT_MAX_AGE_MS} from '../pages/src/engine/rotation.mjs';
import {MAX_AGE_MS} from '../pages/src/engine/recording.mjs';
import {sensorsStep, freshHistory} from '../pages/src/engine/sensors.mjs';
import * as S0 from './fixtures/before/signals.mjs';


// ---------- harness ----------

const NOW = 1.7e12;

// A change at NOW: rider 'a' (from, the old puller) and 'b' (to, the overtaker), one sample per second,
// from `len` s ago to NOW. dA(k) / dB(k) / dx(k) get the seconds before NOW (0 = now) and return the
// draft (or x difference x_b - x_a). The defaults are the textbook crossing: a in the wind (0) until the
// last 2 s, then in the draft (40); b in the draft (60) until 4 s ago, then in the wind (0); b ahead of a
// by 4 m in the last 3 s.
function crossing({len = 32, dA = k => (k < 2 ? 40 : 0), dB = k => (k < 4 ? 0 : 60), dx = k => (k <= 3 ? 4 : 0)} = {}) {
    const a = [];
    const b = [];
    for (let k = len; k >= 0; k--) {
        const t = NOW - k * 1000;
        a.push({t, d: dA(k), x: 100});
        b.push({t, d: dB(k), x: 100 + dx(k)});
    }
    return {a, b};
}
const run = (h, extra = {}) => S.changeSignals(h, {now: NOW, from: 'a', to: 'b', fromSince: NOW - 32000, ...extra});


// ---------- changeSignals ----------

test('the defaults are the plan\'s starting values', () => {
    assert.deepEqual([S.SIG_TO_OUT, S.SIG_FROM_WIND, S.SIG_FROM_WIND_SHARE, S.SIG_FROM_IN, S.SIG_POS_M],
                     [5, 10, 0.8, 20, 3]);
    assert.deepEqual([S.SIG_RECENT_MS, S.SIG_IN_MS, S.SIG_GAP_MS, S.SIG_FROM_SKIP_MS, S.SIG_HISTORY_MS,
                      S.SIG_FALLBACK_MS], [3000, 2000, 6000, 3000, 120000, 8000]);   // fallback 8 s: user, 27 Nov 2026
});

test('textbook crossing: all four on, ok', () => {
    const r = run(crossing());
    assert.deepEqual(r.on, [true, true, true, true]);
    assert.equal(r.gone, false);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
});

test('side by side: the overtaker still in the draft (s1 off)', () => {
    const r = run(crossing({dB: () => 50}));
    assert.deepEqual(r.on, [false, true, true, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, false);
});

// The rule (user, 27 Nov 2026: "Yes, s2 or s3"): s1 and s4 and (s2 or s3).
test('old puller still in the wind (s3 off) but in the wind on his pull (s2 on): ok', () => {
    const r = run(crossing({dA: () => 0}));
    assert.deepEqual(r.on, [true, true, false, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
});

test('old puller not fallen back (s4 off)', () => {
    const r = run(crossing({dx: k => (k <= 3 ? 1 : 0)}));
    assert.deepEqual(r.on, [true, true, true, false]);
    assert.equal(r.ok, false);
});

test('old puller rode in the draft before (s2 off) but is in the draft now (s3 on): ok', () => {
    const r = run(crossing({dA: () => 40}));
    assert.deepEqual(r.on, [true, false, true, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
});

test('s2 and s3 both off: computable, not ok', () => {
    // draft 15 throughout: above the wind's 10 on his pull, below the draft's 20 now
    const r = run(crossing({dA: () => 15}));
    assert.deepEqual(r.on, [true, false, false, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, false);
});

test('s1 or s4 off: not ok, whatever s2 and s3 say', () => {
    for (const h of [crossing({dB: () => 50}), crossing({dx: k => (k <= 3 ? 1 : 0)})]) {
        const r = run(h);
        assert.equal(r.on[1] && r.on[2], true);
        assert.equal(r.computable, true);
        assert.equal(r.ok, false);
    }
});

test('s2 null, s3 decides: on is ok, off is not; both null: not computable', () => {
    // fromSince unknown: s2 null. The crossing has a in the draft now (s3 on).
    const r = run(crossing(), {fromSince: undefined});
    assert.deepEqual(r.on, [true, null, true, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
    const off = run(crossing({dA: () => 0}), {fromSince: undefined});
    assert.deepEqual(off.on, [true, null, false, true]);
    assert.equal(off.computable, true);
    assert.equal(off.ok, false);
    // s3 null: no draft of a in the last 2 s (positions kept), s2 null as well
    const h = crossing();
    for (const s of h.a) {
        if (NOW - s.t < 2000) {
            s.d = null;
        }
    }
    const none = run(h, {fromSince: undefined});
    assert.deepEqual(none.on, [true, null, null, true]);
    assert.equal(none.computable, false);
    assert.equal(none.ok, false);
});

test('s3 null, s2 decides', () => {
    const h = crossing();
    for (const s of h.a) {
        if (NOW - s.t < 2000) {
            s.d = null;
        }
    }
    const r = run(h);
    assert.deepEqual(r.on, [true, true, null, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
    const p = crossing({dA: k => (k < 2 ? null : 40)});
    const off = run(p);
    assert.deepEqual(off.on, [true, false, null, true]);
    assert.equal(off.computable, true);
    assert.equal(off.ok, false);
});

test('s1 or s4 null: not computable, even with s2 and s3 on', () => {
    // s1 alone null: the overtaker's drafts in the last 3 s are missing, his positions kept (s4 on)
    const h = crossing();
    for (const s of h.b) {
        if (NOW - s.t < 3000) {
            s.d = null;
        }
    }
    const r = run(h);
    assert.deepEqual(r.on, [null, true, true, true]);
    assert.equal(r.on[0], null);
    assert.equal(r.on[3], true);
    assert.equal(r.computable, false);
    assert.equal(r.ok, false);
    const p = crossing();
    for (const s of p.a) {
        s.x = null;
    }
    const q = run(p);
    assert.deepEqual(q.on, [true, true, true, null]);
    assert.equal(q.computable, false);
    assert.equal(q.ok, false);
});

test('s2 counts the share at the thresholds: 83 % in the wind is on, 67 % is off', () => {
    // window = fromSince + 3 s .. NOW - 6 s = k from 29 down to 6 = 24 samples
    const some = n => k => (k >= 6 && k <= 29 && k % n === 0 ? 40 : k < 2 ? 40 : 0);
    assert.equal(run(crossing({dA: some(5)})).on[1], true);   // k = 10, 15, 20, 25: 4 of 24 in the draft, 83 % in the wind
    assert.equal(run(crossing({dA: some(3)})).on[1], false);  // k = 6, 9 .. 27: 8 of 24 in the draft, 67 % in the wind
});

test('short pull: s2 on', () => {
    // fromSince = NOW - 7 s: the window NOW - 4 s .. NOW - 6 s is empty, a span below 0 s
    const r = run(crossing({dA: () => 40}), {fromSince: NOW - 7000});
    assert.equal(r.on[1], true);
    assert.deepEqual(r.on, [true, true, true, true]);
    // a pull of 11 s: window NOW - 8 s .. NOW - 6 s, 3 samples, ridden in the draft: off
    assert.equal(run(crossing({dA: () => 40}), {fromSince: NOW - 11000}).on[1], false);
    // 9.5 s: window span 0.5 s, one sample: still a short pull
    assert.equal(run(crossing({dA: () => 40}), {fromSince: NOW - 9500}).on[1], true);
});

test('s2 is null when a long window holds fewer than half its samples', () => {
    const h = crossing();
    // thin the old puller's samples: every fourth second only inside the s2 window (24 s long, 6 samples)
    h.a = h.a.filter(s => NOW - s.t < 6000 || (NOW - s.t) % 4000 === 0);
    const r = run(h);
    assert.equal(r.on[1], null);
    // s3 (in the draft now) is on: with s2 or s3 the change is computable and ok
    assert.equal(r.on[2], true);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
});

test('old puller gone: only s1 decides', () => {
    const h = crossing();
    h.a = h.a.filter(s => s.t <= NOW - 3000);
    const r = run(h);
    assert.equal(r.gone, true);
    assert.deepEqual(r.on, [true, null, null, null]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
    const side = crossing({dB: () => 50});
    side.a = side.a.filter(s => s.t <= NOW - 3000);
    const r2 = run(side);
    assert.equal(r2.gone, true);
    assert.deepEqual(r2.on, [false, null, null, null]);
    assert.equal(r2.ok, false);
    assert.equal(r2.computable, true);
});

test('old puller with no samples at all counts as gone', () => {
    const h = crossing();
    delete h.a;
    const r = run(h);
    assert.equal(r.gone, true);
    assert.equal(r.ok, true);
});

test('missing overtaker data: not computable', () => {
    const h = crossing();
    h.b = h.b.filter(s => s.t <= NOW - 3000 || s.t === NOW);   // one sample in the last 3 s
    const r = run(h);
    assert.equal(r.on[0], null);
    assert.equal(r.computable, false);
    assert.equal(r.ok, false);
    // gone old puller and no overtaker data: nothing to decide on
    h.a = h.a.filter(s => s.t <= NOW - 3000);
    const g = run(h);
    assert.deepEqual([g.gone, g.computable, g.ok], [true, false, false]);
});

test('samples without draft or position do not count', () => {
    const h = crossing();
    for (const s of h.b) {
        if (NOW - s.t < 3000) {
            s.d = null;
        }
    }
    assert.equal(run(h).on[0], null);
    const p = crossing();
    for (const s of p.a) {
        s.x = null;
    }
    const r = run(p);
    assert.equal(r.on[3], null);
    assert.equal(r.computable, false);
});

test('s4 only uses the times both riders have a position', () => {
    const h = crossing();
    h.a = h.a.filter(s => s.t !== NOW);   // no sample of a now: 1 s and 2 s ago are common
    assert.equal(run(h).on[3], true);
    h.a = h.a.filter(s => s.t !== NOW - 1000);   // one common sample left: not enough
    assert.equal(run(h).on[3], null);
});

test('opts override the thresholds', () => {
    assert.equal(run(crossing()).on[3], true);
    assert.equal(run(crossing(), {opts: {posM: 5}}).on[3], false);
    assert.equal(run(crossing(), {opts: {toOut: -1}}).on[0], false);
    assert.equal(run(crossing(), {opts: {fromIn: 50}}).on[2], false);
    assert.equal(run(crossing({dA: () => 0}), {opts: {fromWind: -1}}).on[1], false);
    assert.equal(run(crossing({dA: k => (k < 2 ? 40 : k % 2 ? 20 : 0)}), {opts: {fromWindShare: 0.4}}).on[1], true);
    assert.equal(run(crossing({dA: k => (k < 2 ? 40 : k % 2 ? 20 : 0)}), {opts: {fromWindShare: 0.8}}).on[1], false);
});

test('the thresholds are inclusive: toOut, fromIn, posM and the wind share at their value are on', () => {
    assert.equal(run(crossing({dB: k => (k < 4 ? 5 : 60)})).on[0], true);
    assert.equal(run(crossing({dB: k => (k < 4 ? 5.1 : 60)})).on[0], false);
    assert.equal(run(crossing({dA: k => (k < 2 ? 20 : 0)})).on[2], true);
    assert.equal(run(crossing({dA: k => (k < 2 ? 19.9 : 0)})).on[2], false);
    assert.equal(run(crossing({dx: k => (k <= 3 ? 3 : 0)})).on[3], true);
    assert.equal(run(crossing({dx: k => (k <= 3 ? 2.9 : 0)})).on[3], false);
    const half = k => (k < 2 ? 40 : k % 2 ? 10.1 : 10);   // wind (<= 10) in every other second of the window
    assert.equal(run(crossing({dA: half}), {opts: {fromWindShare: 0.5}}).on[1], true);
    assert.equal(run(crossing({dA: half}), {opts: {fromWindShare: 0.51}}).on[1], false);
});

test('a non-finite fromSince leaves s2 unknown, not off (s3 then decides)', () => {
    for (const fromSince of [undefined, NaN, null]) {
        const r = run(crossing(), {fromSince: fromSince === null ? undefined : fromSince});
        assert.equal(r.on[1], null);
        assert.equal(r.computable, true);
        assert.equal(r.ok, true);
        const off = run(crossing({dA: () => 0}), {fromSince: fromSince === null ? undefined : fromSince});
        assert.deepEqual([off.on[1], off.computable, off.ok], [null, true, false]);
    }
});


// ---------- the history (the sensors' freshHistory, signalHistory before 28 Nov 2026) ----------

// The change signals' history as turnsStep reads it since the signal architecture: the sensor store stepped with the
// step's rows (sensors.mjs sensorsStep) and its view freshHistory, which replaced signals.mjs signalHistory; the tests
// below are signalHistory's, through this. `prev`: the history it returned for the step before (its store is kept
// beside it, so chained calls step one store), or null.
const STORE = new WeakMap();
function signalHistory(prev, args) {
    const s = sensorsStep(prev ? STORE.get(prev) : null, args);
    const h = freshHistory(s, {now: args.now});
    STORE.set(h, s);
    return h;
}

function row(id, {age = 0, draft = 30, x = 0, self = false} = {}) {
    return {athleteId: Number(id), ...(self ? {self: true} : {}), age, gapDistance: -x,
            state: {power: 250, draft, speed: 40, worldTime: NOW, grade: 0}};
}

test('signalHistory: null draft stays null, old samples and riders outside the plan are dropped, me kept', () => {
    const riderIds = new Set(['1', '2']);
    const call = (prev, now, nearby, positions) =>
        signalHistory(prev, {now, nearby, positions, riderIds, selfId: '9'});
    const pos = [{id: '1', x: 10}, {id: '2', x: 5}, {id: '9', x: 0}, {id: '7', x: 3}];
    let h = call(null, NOW, [row(1, {draft: 12}), row(2, {draft: null}), row(7, {draft: 3}),
                             row(9, {self: true, draft: 44})], pos);
    assert.deepEqual(Object.keys(h).sort(), ['1', '2', '9']);
    assert.deepEqual(h['1'], [{t: NOW, d: 12, x: 10, w: 250, v: 40}]);
    assert.deepEqual(h['2'], [{t: NOW, d: null, x: 5, w: 250, v: 40}]);
    assert.deepEqual(h['9'], [{t: NOW, d: 44, x: 0, w: 250, v: 40}]);
    // the next step: me survives with the earlier sample although riderIds lacks me, and gets a second one
    const h2 = call(h, NOW + 1000, [row(9, {self: true, draft: 40})], [{id: '9', x: 1}]);
    assert.deepEqual(h2['9'].map(s => s.t), [NOW, NOW + 1000]);
    assert.deepEqual(h2['1'].map(s => s.t), [NOW]);
    // a draft that is not a number stays null, a position that is missing stays null
    h = call(null, NOW, [row(1, {draft: NaN}), row(2, {draft: '30'})], [{id: '1', x: 1}]);
    assert.deepEqual(h['1'], [{t: NOW, d: null, x: 1, w: 250, v: 40}]);
    assert.deepEqual(h['2'], [{t: NOW, d: null, x: null, w: 250, v: 40}]);
    // the next step appends; a sample leaves at exactly SIG_HISTORY_MS back (strict: t > now - SIG_HISTORY_MS)
    h = call(h, NOW + 1000, [row(1, {draft: 8})], [{id: '1', x: 2}]);
    assert.deepEqual(h['1'].map(s => s.t), [NOW, NOW + 1000]);
    h = call(h, NOW + S.SIG_HISTORY_MS, [row(1, {draft: 9})], [{id: '1', x: 3}]);
    assert.deepEqual(h['1'].map(s => s.t), [NOW + 1000, NOW + S.SIG_HISTORY_MS]);
    assert.equal(h['2'], undefined);   // nothing left for rider 2
    // a rider who left the plan is dropped, me stays even though riderIds lacks me
    h = signalHistory(h, {now: NOW + S.SIG_HISTORY_MS + 1000, nearby: [row(9, {self: true})],
                          positions: [], riderIds: new Set(['2']), selfId: '9'});
    assert.equal(h['1'], undefined);
    assert.equal(h['9'].length, 1);
});

test('signalHistory: a stale row adds no sample, with the age limits of alignedPositions', () => {
    const riderIds = new Set(['1']);
    const call = nearby => signalHistory(null, {now: NOW, nearby, positions: [], riderIds, selfId: '9'});
    assert.equal(call([row(1, {age: ROT_MAX_AGE_MS})])['1'], undefined);
    assert.equal(call([row(1, {age: ROT_MAX_AGE_MS - 1})])['1'].length, 1);
    assert.equal(call([row(9, {self: true, age: ROT_MAX_AGE_MS + 1000})])['9'].length, 1);   // me: up to MAX_AGE_MS
    assert.equal(call([row(9, {self: true, age: MAX_AGE_MS})])['9'], undefined);
});

test('signalHistory: does not change its input', () => {
    const prev = signalHistory(null, {now: NOW - 1000, nearby: [row(1, {draft: 5})], positions: [{id: '1', x: 1}],
                                      riderIds: new Set(['1']), selfId: null});
    const copy = JSON.parse(JSON.stringify(prev));
    const store = structuredClone(STORE.get(prev));
    signalHistory(prev, {now: NOW, nearby: [row(1)], positions: [], riderIds: new Set(['1']), selfId: null});
    assert.deepEqual(prev, copy);
    assert.deepEqual(STORE.get(prev), store);
});

test('signalHistory feeds changeSignals', () => {
    let h = null;
    const riderIds = new Set(['1', '2']);
    for (let k = 20; k >= 0; k--) {
        const now = NOW - k * 1000;
        const nearby = [{...row(1, {draft: k < 2 ? 40 : 0}), state: {draft: k < 2 ? 40 : 0, worldTime: now, speed: 40}},
                        {...row(2, {draft: k < 4 ? 0 : 60}), state: {draft: k < 4 ? 0 : 60, worldTime: now, speed: 40}}];
        h = signalHistory(h, {now, nearby, riderIds, selfId: null,
                              positions: [{id: '1', x: 100}, {id: '2', x: k <= 3 ? 104 : 100}]});
    }
    const r = S.changeSignals(h, {now: NOW, from: '1', to: '2', fromSince: NOW - 20000});
    assert.deepEqual(r.on, [true, true, true, true]);
    assert.equal(r.ok, true);
});

test('a pull of 300 s through the real history: s2 is on, computable (the window is clamped to the history)', () => {
    let h = null;
    const riderIds = new Set(['1', '2']);
    for (let k = 300; k >= 0; k--) {
        const now = NOW - k * 1000;
        const nearby = [{...row(1), state: {draft: k < 2 ? 40 : 0, worldTime: now, speed: 40}},
                        {...row(2), state: {draft: k < 4 ? 0 : 60, worldTime: now, speed: 40}}];
        h = signalHistory(h, {now, nearby, riderIds, selfId: null,
                              positions: [{id: '1', x: 100}, {id: '2', x: k <= 3 ? 104 : 100}]});
    }
    assert.ok(h['1'].length <= 120);
    const r = S.changeSignals(h, {now: NOW, from: '1', to: '2', fromSince: NOW - 300000});
    assert.deepEqual(r.on, [true, true, true, true]);
    assert.equal(r.computable, true);
    assert.equal(r.ok, true);
});


// ---------- observed values (not used) ----------

// Samples of one rider, one per second from `len` s ago to NOW, with `w` and `v` from the seconds before NOW.
const obsSamples = (len, w, v) => Array.from({length: len + 1}, (_, i) => {
    const k = len - i;
    return {t: NOW - k * 1000, d: 0, x: 0, w: w(k), v: v(k)};
});
const obs = (h, extra = {}) => S.changeObs(h, {now: NOW, from: 'a', to: 'b', planWatts: 300, ...extra});

test('signalHistory: watts and speed are finite numbers or null, never 0 for missing', () => {
    const call = (state, id = 1) => signalHistory(null, {now: NOW, nearby: [{athleteId: id, age: 0, state}],
        positions: [], riderIds: new Set(['1']), selfId: null})['1'][0];
    assert.deepEqual([call({power: 180, speed: 41.5}).w, call({power: 180, speed: 41.5}).v], [180, 41.5]);
    assert.deepEqual([call({}).w, call({}).v], [null, null]);
    assert.deepEqual([call({power: NaN, speed: '40'}).w, call({power: NaN, speed: '40'}).v], [null, null]);
    assert.deepEqual([call({power: 0, speed: 0}).w, call({power: 0, speed: 0}).v], [0, 0]);   // a real zero stays
});

test('changeObs: watts share and speed difference', () => {
    const h = {a: obsSamples(10, () => 200, () => 37), b: obsSamples(10, () => 150, () => 40)};
    assert.deepEqual(obs(h), {wFrac: 0.5, dv: 3});
    assert.equal(Object.is(obs(h).dv, 3), true);
    // means over the last SIG_RECENT_MS only (t > NOW - 3000: the samples at k = 2, 1, 0), rounded
    const h2 = {a: obsSamples(10, () => 200, k => (k < 3 ? 37 : 90)), b: obsSamples(10, k => (k < 3 ? 100 : 900), k => (k < 3 ? 40.04 : 0))};
    assert.deepEqual(obs(h2), {wFrac: 0.33, dv: 3});
    const h3 = {a: obsSamples(10, () => 200, k => (k === 0 ? 37 : k === 1 ? 37.2 : 37.4)), b: obsSamples(10, () => 150, () => 40)};
    assert.equal(obs(h3).dv, 2.8);    // differences 3, 2.8, 2.6: mean 2.8
});

test('changeObs: a tiny negative difference rounds to 0, not -0', () => {
    const h = {a: obsSamples(10, () => 200, () => 40.04), b: obsSamples(10, () => 150, () => 40)};
    assert.deepEqual(obs(h), {wFrac: 0.5, dv: 0});
});

test('changeObs: unknown values are null', () => {
    const h = {a: obsSamples(10, () => 200, () => 37), b: obsSamples(10, () => 150, () => 40)};
    assert.deepEqual(obs({}), {wFrac: null, dv: null});
    assert.deepEqual(obs(null), {wFrac: null, dv: null});
    assert.deepEqual(obs(h, {planWatts: 0}), {wFrac: null, dv: 3});
    assert.deepEqual(obs(h, {planWatts: undefined}), {wFrac: null, dv: 3});
    assert.deepEqual(obs(h, {planWatts: NaN}), {wFrac: null, dv: 3});
    // fewer than 2 samples in the window
    assert.deepEqual(obs({a: obsSamples(0, () => 200, () => 37), b: obsSamples(0, () => 150, () => 40)}), {wFrac: null, dv: null});
    // unknown w or v samples do not count; the old puller without speed leaves dv unknown, not 40
    const noW = {a: h.a, b: obsSamples(10, () => null, () => 40)};
    assert.deepEqual(obs(noW), {wFrac: null, dv: 3});
    const noV = {a: obsSamples(10, () => 200, () => null), b: h.b};
    assert.deepEqual(obs(noV), {wFrac: 0.5, dv: null});
    // dv only over the times both have a speed
    const part = {a: obsSamples(10, () => 200, k => (k === 0 ? 37 : null)), b: h.b};
    assert.equal(obs(part).dv, null);
    const part2 = {a: obsSamples(10, () => 200, k => (k <= 1 ? 37 : null)), b: obsSamples(10, () => 150, k => (k <= 1 ? 40 : 99))};
    assert.equal(obs(part2).dv, 3);
});

test('changeObs: does not touch the history and is independent of changeSignals', () => {
    const {a, b} = crossing();
    const h = {a: a.map(s => ({...s, w: 200, v: 37})), b: b.map(s => ({...s, w: 150, v: 40}))};
    const copy = JSON.parse(JSON.stringify(h));
    const withObs = run(h);
    obs(h);
    assert.deepEqual(h, copy);
    // the same signals with other watts and speeds
    const other = {a: a.map(s => ({...s, w: 10, v: 5})), b: b.map(s => ({...s, w: 900, v: 80}))};
    assert.deepEqual(run(other), withObs);
    assert.deepEqual(run({a: a.map(({w, v, ...s}) => s), b: b.map(({w, v, ...s}) => s)}), withObs);
});


// ---------- the change signals from the sensors against today's history (73d58d9) ----------

// A made-up ride of `n` steps, 1 s apart: riders 1-6 in the plan and me (9, flagged self), 7 near us outside it. The
// puller (1-6 in turn, 25 s each, then 5 s with nobody clearly in front) rides in the wind, 4 m ahead, the one he
// relieved drops into the draft and back; the others draft 30-90. Now and then: a null draft, a missing position, a
// row 4.5-6 s old (stale for others, fresh for me), my row 10 s or 16 s old; 5 is out of the plan in [150, 190), 3
// leaves for good at 260, 2 is missing every 9th step.
function changeRide(n = 360, seed = 3) {
    let a = seed >>> 0;
    const rnd = () => {
        a = (a * 1103515245 + 12345) % 2147483648;
        return a / 2147483648;
    };
    const steps = [];
    for (let k = 0; k < n; k++) {
        const now = NOW + k * 1000;
        const slot = Math.floor(k / 30);
        const inSlot = k % 30;
        const puller = inSlot < 25 ? String(1 + (slot % 6)) : null;
        const relieved = String(1 + ((slot + 5) % 6));
        const riderIds = new Set(['1', '2', '3', '4', '5', '6'].filter(id => !(id === '5' && k >= 150 && k < 190)));
        const nearby = [];
        const positions = [];
        for (const id of ['1', '2', '3', '4', '5', '6', '9', '7']) {
            if ((id === '3' && k >= 260) || (id === '2' && k % 9 === 4)) {
                continue;
            }
            const me = id === '9';
            let draft = id === puller ? Math.round(rnd() * 4) : id === relieved && inSlot < 8 ? 15 + inSlot * 5 :
                30 + Math.round(rnd() * 60);
            if (rnd() < 0.06) {
                draft = null;
            }
            const r = rnd();
            const age = me ? (k % 50 === 7 ? 10000 : k % 50 === 8 ? 16000 : Math.round(r * 900)) :
                r < 0.07 ? 4500 + Math.round(rnd() * 1500) : Math.round(r * 1500);
            nearby.push({athleteId: Number(id), ...(me ? {self: true} : {}), age,
                         state: {draft, power: 200 + Math.round(rnd() * 200), speed: 40 + Math.round(rnd() * 60) / 10}});
            if (rnd() > 0.05) {
                const x = 1000 + k * 12 + (id === puller ? 4 : id === relieved ? -2 * Math.min(inSlot, 6) : -Number(id));
                positions.push({id, x});
            }
        }
        steps.push({now, nearby, positions, riderIds, selfId: '9'});
    }
    return steps;
}

test('changeSignals and changeObs from the sensors equal them from signalHistory (73d58d9), every step and pair', () => {
    let s = null;
    let old = null;
    const ids = ['1', '2', '3', '4', '5', '6', '9', '7'];
    const optsList = [{}, {toOut: 20, fromWind: 40, fromWindShare: 0.5, fromIn: 10, posM: 1}];
    const seen = {ok: 0, notComputable: 0, computableNotOk: 0, gone: 0, s2null: 0, s2short: 0, wFrac: 0, dv: 0};
    for (const [k, step] of changeRide().entries()) {
        s = sensorsStep(s, step);
        old = S0.signalHistory(old, step);
        const h = freshHistory(s, {now: step.now});
        for (const from of ids) {
            for (const to of ids) {
                if (from === to) {
                    continue;
                }
                for (const fromSince of [step.now - 30000, step.now - 300000, step.now - 4000, NaN]) {
                    for (const opts of optsList) {
                        const args = {now: step.now, from, to, fromSince, opts};
                        const got = S.changeSignals(h, args);
                        assert.deepEqual(got, S.changeSignals(old, args), `${from} -> ${to} at step ${k}`);
                        seen.ok += got.ok ? 1 : 0;
                        seen.notComputable += !got.computable ? 1 : 0;
                        seen.computableNotOk += got.computable && !got.ok ? 1 : 0;
                        seen.gone += got.gone ? 1 : 0;
                        seen.s2null += !got.gone && got.on[1] === null && Number.isFinite(fromSince) ? 1 : 0;
                        seen.s2short += !got.gone && got.on[1] === true && fromSince === step.now - 4000 ? 1 : 0;
                    }
                }
                for (const planWatts of [300, 0]) {
                    const got = S.changeObs(h, {now: step.now, from, to, planWatts});
                    assert.deepEqual(got, S.changeObs(old, {now: step.now, from, to, planWatts}), `obs ${from} -> ${to} at step ${k}`);
                    seen.wFrac += got.wFrac !== null ? 1 : 0;
                    seen.dv += got.dv !== null ? 1 : 0;
                }
            }
        }
    }
    assert.ok(Object.values(seen).every(x => x > 0), JSON.stringify(seen));
});

// ---------- params (engine settings) ----------

test('changeSignals: params.SIG_POS_M moves the position gate (3 m ahead: on by default, off with 5)', () => {
    assert.equal(run(crossing()).on[3], true);
    assert.equal(run(crossing(), {params: {SIG_POS_M: 5}}).on[3], false);
    assert.equal(run(crossing(), {params: {SIG_POS_M: 3}}).on[3], true);
});

test('changeSignals: old opts still win over params for their key', () => {
    assert.equal(run(crossing(), {params: {SIG_POS_M: 5}, opts: {posM: 3}}).on[3], true);
    assert.equal(run(crossing(), {params: {SIG_POS_M: 3}, opts: {posM: 5}}).on[3], false);
    // A key the opts do not name still comes from params.
    assert.equal(run(crossing(), {params: {SIG_TO_OUT: -1}, opts: {posM: 3}}).on[0], false);
});

test('changeSignals: the thresholds are read from params (SIG_FROM_IN, SIG_FROM_WIND, SIG_FROM_WIND_SHARE, SIG_TO_OUT)', () => {
    assert.equal(run(crossing(), {params: {SIG_FROM_IN: 50}}).on[2], false);          // his draft in the last 2 s is 40
    assert.equal(run(crossing(), {params: {SIG_FROM_IN: 30}}).on[2], true);
    assert.equal(run(crossing({dA: () => 0}), {params: {SIG_FROM_WIND: -1}}).on[1], false);
    assert.equal(run(crossing({dA: k => (k < 2 ? 40 : k % 2 ? 20 : 0)}), {params: {SIG_FROM_WIND_SHARE: 0.4}}).on[1], true);
    assert.equal(run(crossing({dA: k => (k < 2 ? 40 : k % 2 ? 20 : 0)}), {params: {SIG_FROM_WIND_SHARE: 0.8}}).on[1], false);
    assert.equal(run(crossing(), {params: {SIG_TO_OUT: -1}}).on[0], false);
});

test('changeSignals: SIG_RECENT_MS is the window of signals 1 and 4', () => {
    const r = run(crossing(), {params: {SIG_RECENT_MS: 1000}});         // one sample of the overtaker: both unknown
    assert.equal(r.on[0], null);
    assert.equal(r.on[3], null);
    assert.equal(run(crossing(), {params: {SIG_RECENT_MS: 3000}}).on[3], true);
});

test('changeSignals: SIG_IN_MS is the window of signal 3 (40 W in the last 2 s, 0 before: mean 16 over 5 s)', () => {
    assert.equal(run(crossing()).on[2], true);
    assert.equal(run(crossing(), {params: {SIG_IN_MS: 2000}}).on[2], true);
    assert.equal(run(crossing(), {params: {SIG_IN_MS: 5000}}).on[2], false);              // 80 / 5 = 16 < 20
    assert.equal(run(crossing(), {params: {SIG_IN_MS: 1000}}).on[2], true);
});

test('changeSignals: SIG_GAP_MS is how far back signal 2 stops (the settling into the draft 10 s ago counts with 1 s)', () => {
    const dA = k => (k < 10 ? 40 : 0);
    assert.equal(run(crossing({dA})).on[1], true);                                        // k 6..29: 20 / 24 in the wind
    assert.equal(run(crossing({dA}), {params: {SIG_GAP_MS: 6000}}).on[1], true);
    assert.equal(run(crossing({dA}), {params: {SIG_GAP_MS: 1000}}).on[1], false);         // k 1..29: 20 / 29
});

test('changeSignals: SIG_FROM_SKIP_MS is how long after he took over signal 2 starts (settling in)', () => {
    const dA = k => (k >= 26 ? 40 : k < 2 ? 40 : 0);
    assert.equal(run(crossing({dA})).on[1], true);                                        // from k 29: 20 / 24
    assert.equal(run(crossing({dA}), {params: {SIG_FROM_SKIP_MS: 3000}}).on[1], true);
    assert.equal(run(crossing({dA}), {params: {SIG_FROM_SKIP_MS: 0}}).on[1], false);      // from k 32: 20 / 27
});

test('changeSignals: SHORT_PULL_S is the window under which a short pull counts as on', () => {
    // His pull has run 10 s: the window is 1 s long and holds 2 samples, both 40 (in the draft).
    const h = crossing({dA: k => (k < 10 ? 40 : 0)});
    const o = {fromSince: NOW - 10000};
    assert.equal(run(h, o).on[1], true);                                                  // 1 s < 3: counts as on
    assert.equal(run(h, {...o, params: {SHORT_PULL_S: 3}}).on[1], true);
    assert.equal(run(h, {...o, params: {SHORT_PULL_S: 0.5}}).on[1], false);               // judged on its two samples
});

test('changeSignals: no params, null, empty and the defaults equal; changeObs reads params.SIG_RECENT_MS', () => {
    const h = crossing();
    const base = run(h);
    for (const params of [null, {}, Object.freeze({}), {...S.DEFAULTS}]) {
        assert.deepEqual(run(h, {params}), base);
    }
    const watts = ({a, b}) => ({a, b: b.map(s => ({...s, w: 300, v: 40}))});
    const hw = watts(h);
    const obs = (params) => S.changeObs(hw, {now: NOW, from: 'a', to: 'b', planWatts: 300, params});
    assert.deepEqual(obs(null), obs(undefined));
    assert.notEqual(obs(null).wFrac, null);
    assert.equal(obs({SIG_RECENT_MS: 1000}).wFrac, null);
});
