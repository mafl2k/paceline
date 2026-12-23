// Run with: node --test tests/turns.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as T from '../pages/src/engine/turns.mjs';
import * as R from '../pages/src/engine/rotation.mjs';
import {alignedPositions, initialClimb} from '../pages/src/engine/rotation.mjs';
import {gapStep, gapView, initialGaps} from '../pages/src/engine/gaps.mjs';
import {initialSensors, sensorsStep, stampPull, freshHistory, sampleOwn, consumeOwn, ownPower} from '../pages/src/engine/sensors.mjs';
import {SIG_FALLBACK_MS} from '../pages/src/engine/signals.mjs';
import * as CS from '../pages/src/engine/changescore.mjs';
import * as P0 from './fixtures/before/samplepower.mjs';
import {powerFeed, KEEP_MS} from './fixtures/before/powerfeed.mjs';
import {leftGroup} from '../pages/src/engine/finishscore.mjs';
import {SCORE_IN, SCORE_MAX, ROLLER_S, ROLLER_GAIN_M} from '../pages/src/engine/terrainlive.mjs';
import * as I from '../pages/src/engine/inline.mjs';
import {importClosure} from './fixtures/closure.mjs';


// ---------- harness ----------

const NAMES = ['Ann', 'Ben', 'Cleo', 'Dan', 'Eve', 'Finn'];
const T0 = 1.7e12;

function mkPlan(n = 6, {pullS = 30, watts = 300} = {}) {
    return {sig: 'TURNS1', bench: [],
            riders: NAMES.slice(0, n).map((name, k) => ({id: String(101 + k), name, pullS, watts, weight: 70}))};
}
const ID = Object.fromEntries(NAMES.map((name, k) => [name, String(101 + k)]));
const NAME = Object.fromEntries(NAMES.map((name, k) => [String(101 + k), name]));
const names = ids => (ids || []).map(id => NAME[id]);

// Synthetic 1 Hz rides. script(s) -> {order: idx[] front first, 2 m apart; extra: [{idx, dx}] (metres
// from me, negative = behind); me: {power, draft, grade, speed, top, state}; power: {idx: W}; draft: {idx:
// draft} (default 50; null leaves the field out: no draft data); speeds: {idx: km/h} (others' speed, default
// mine); ev: {idx: m} (others' event distance, left out unless given; mine in me.state)}. After each
// turnsStep the real gapStep runs (rows' gaps); turnsStep never gets its state, as in paceline.mjs since the in-line
// score, except with `modWire` (below), which hands it the step before's for the one-way tests. Two sensor stores:
// `sensors`, stepped before turnsStep from this step's nearby list as paceline.mjs rotate() steps it (the change
// signals, the power filter, the finish score's group power and my own power read it; my power fed once a step) and
// stamped with turnsStep's puller after it; `gapSensors` for gapStep, from the rows gapStep got before the sensors
// (speed, power and age of every rider, no draft, no puller). One store fed the whole list would give gapStep drafts
// and pullers it never had here and make F4/E3 and the room filters fire (7 tests would move).
// Rows: {s, owner (name), since (s), change (kind), reason, v (view), st, self, gaps, sensors (the store turnsStep read),
// positions (alignedPositions of the step's list)}.
// `provisional` is
// passed to turnsStatus only when given (else the engine's default: on); false shows today's quiet 'regroup'.
// `signals` (turnsStep's change signals, on by default in the engine since 27 Nov 2026): off here unless the
// test gives it, so the tests of today's rule keep pinning it; ENGINE_DEFAULT leaves the key out.
// `terrainMode` and `hillEnd` (live terrain and the climb display end on the hill, on by default in the
// engine since 27 Nov 2026): 'profile' and false here unless the test gives them, so the tests of the
// profile's hill and of the display to the hill's end keep pinning it; ENGINE_DEFAULT leaves the key out.
// me.altitude (m) is my own row's altitude (left out unless given). `finishRule` (the finish by chaos signals,
// 'score' by default in the engine since 27 Nov 2026): 'fixed' (the last 500 m) here unless the test gives it, so
// the tests of the 500 m rule keep pinning it; ENGINE_DEFAULT leaves the key out. `finishOpts` is passed only when
// given, likewise `params` (the engine settings). `change` (params.change, the change score; the account is on by
// default in the engine since 3 Dec 2026): {CHG_ON: 0} (today's rule) here unless the test gives it, merged under
// `params.change` (the test's keys win), so the tests of today's rule keep pinning it; ENGINE_DEFAULT passes `params`
// as the test gives it. `wiring(st)`: gapStep's active and end-gap options from the turn
// state; by default always active, MOD_WIRING as paceline.mjs rotate() passes them. `sensorList(list, s)`: the list the
// sensors step from (default this step's nearby list; turnsStep gets that list whatever). `flags(s)`: more turnsStep
// inputs for step s (muted, planned). `gapsOn` false: no gapStep at all (rows' gaps null); turnsStep never reads it.
// `modWire`: the gap warning wired into the chain as the mod and race-ref feed it: turnsStep also gets `gaps` (the
// gap state of the step before, which a checkout before the in-line score read) and gapStep the chain's own store
// (stamped with turnsStep's puller), not `gapSensors`; the one-way tests need it, so the gap warning has a way in.
const ENGINE_DEFAULT = Symbol('the engine default');
const MOD_WIRING = st => ({active: !st.locked && !st.finish && !st.still?.still,
                           quiet: !!st.endGaps?.sprint, onlyCritical: !!st.endGaps?.onlyCritical});
function ride(script, {plan = mkPlan(), selfIdx = 5, dur = 60, from = 0, terrain = () => undefined, filter = false,
                       init = T.initialTurns, provisional, signals = false, terrainMode = 'profile',
                       hillEnd = false, finishRule = 'fixed', finishOpts, params, change = {CHG_ON: 0},
                       wiring = () => ({active: true}), sensorList = list => list, flags = () => ({}), gapsOn = true, modWire = false} = {}) {
    const riderIds = new Set(plan.riders.map(r => r.id));
    const selfId = plan.riders[selfIdx].id;
    const P = change === ENGINE_DEFAULT ? params : {...params, change: {...change, ...params?.change}};
    let st = init(T0), gaps = null, sensors = initialSensors(), gapSensors = initialSensors();
    const rows = [];
    for (let s = from; s < from + dur; s++) {
        const now = T0 + s * 1000;
        const wt = 1e12 + s * 1000;
        const sc = script(s);
        const me = sc.me || {};
        const order = sc.order || [];
        const k = order.indexOf(selfIdx);
        const myX = k >= 0 ? -2 * k : 0;
        const pos = [...order.map((idx, j) => ({idx, x: -2 * j})),
                     ...(sc.extra || []).map(e => ({idx: e.idx, x: myX + e.dx}))].filter(p => p.idx !== selfIdx);
        const speed = me.speed ?? 45;
        const nearby = [
            {athleteId: Number(selfId), self: true, age: 300, gapDistance: 0, ...me.top,
             state: {power: me.power ?? 200, draft: me.draft ?? 80, speed, worldTime: wt, grade: (me.grade ?? 0) / 100,
                    ...(me.altitude === undefined ? {} : {altitude: me.altitude}), ...me.state}},
            ...pos.map(p => {
                const d = Object.hasOwn(sc.draft || {}, p.idx) ? sc.draft[p.idx] : 50;
                return {athleteId: Number(plan.riders[p.idx].id), age: 800, gapDistance: myX - p.x,
                        state: {power: sc.power?.[p.idx] ?? 250, ...(d === null ? {} : {draft: d}), speed: sc.speeds?.[p.idx] ?? speed,
                                worldTime: wt, ...(Object.hasOwn(sc.ev || {}, p.idx) ? {eventDistance: sc.ev[p.idx]} : {})}};
            }),
        ];
        sensors = sensorsStep(sensors, {now, nearby: sensorList(nearby, s), positions: alignedPositions(nearby, riderIds),
                                        riderIds, selfId});
        const r = T.turnsStep(st, {now, plan, riderIds, selfId, nearby, grade: me.grade ?? 0,
                                   terrain: terrain(s), sensors, filter, ...flags(s), ...(modWire ? {gaps} : {}),
                                   ...(signals === ENGINE_DEFAULT ? {} : {signals}),
                                   ...(terrainMode === ENGINE_DEFAULT ? {} : {terrainMode}),
                                   ...(hillEnd === ENGINE_DEFAULT ? {} : {hillEnd}),
                                   ...(finishRule === ENGINE_DEFAULT ? {} : {finishRule}),
                                   ...(finishOpts === undefined ? {} : {finishOpts}),
                                   ...(P === undefined ? {} : {params: P})});
        st = r.state;
        const read = sensors;
        sensors = stampPull(sensors, st.front.puller ?? null, now);
        gapSensors = sensorsStep(gapSensors, {now, selfId, riderIds: new Set(nearby.map(e => String(e.athleteId))),
                                              positions: alignedPositions(nearby, riderIds), feedOwn: false,
                                              nearby: nearby.map(e => ({athleteId: e.athleteId, age: e.age,
                                                                        state: {speed: e.state.speed, power: e.state.power}}))});
        gaps = !gapsOn ? null : gapStep(gaps ?? initialGaps(), {now, selfId, ...wiring(st), hill: st.hill.mode === 'pause',
            sensors: modWire ? sensors : gapSensors,
            positions: alignedPositions(nearby, riderIds).filter(p => riderIds.has(p.id))});
        const {view, reason} = T.turnsStatus(st, {now, plan, selfId, live: true,
                                                  ...(provisional === undefined ? {} : {provisional})});
        rows.push({s, owner: NAME[st.front.puller] ?? null,
                   since: st.front.since === null ? null : (st.front.since - T0) / 1000,
                   change: st.change?.kind ?? null, reason, v: view, st, self: r.self, gaps, sensors: read,
                   positions: alignedPositions(nearby, riderIds)});
    }
    return rows;
}
const at = (rows, s) => rows.find(r => r.s === s);
const range = n => [...Array(n).keys()];
// fronts: [[idx, from s], ...]: who leads from when; everyone else behind him in plan order, 2 m apart.
const frontAt = (fronts, s) => fronts.filter(([, from]) => from <= s).at(-1)[0];
const line = (fronts, n = 6) => s => {
    const f = frontAt(fronts, s);
    return {order: [f, ...range(n).filter(i => i !== f)]};
};
// The script with no draft data for the riders `idxs`: the in-line score's F4 (the draft gone, inline.mjs) never fires
// for them, only its hold. The tests of the hold were written when the turn clocks read the gap state of a harness
// that had no drafts at all; F4 in the chain has a test of its own.
const noDraft = (script, idxs) => s => {
    const sc = script(s);
    return {...sc, draft: {...sc.draft, ...Object.fromEntries(idxs.map(i => [i, null]))}};
};


// ---------- owner ----------

test('first owner: the front rider after 3 s, his clock from when he came to the front', () => {
    const rows = ride(line([[0, 0], [1, 2]]), {dur: 10});
    assert.equal(at(rows, 4).owner, null);
    assert.equal(at(rows, 4).reason, 'nofront');
    const r = at(rows, 5);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 2);
    assert.equal(r.change, 'first');
    assert.deepEqual(r.st.change, {kind: 'first', from: null, to: ID.Ben});
    assert.equal(at(rows, 6).change, null);
});

test('owner change: the plan\'s next holds 3 s and owns from when he came to the front', () => {
    const rows = ride(line([[0, 0], [1, 40]]), {dur: 50});
    assert.equal(at(rows, 3).owner, 'Ann');
    assert.equal(at(rows, 3).since, 0);
    assert.equal(at(rows, 42).owner, 'Ann');
    const r = at(rows, 43);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 40);
    assert.deepEqual(r.st.change, {kind: 'next', from: ID.Ann, to: ID.Ben, via: 'rule'});   // signals off: today's rule
    assert.deepEqual(r.st.prev, {id: ID.Ann, since: T0, skipped: []});
    assert.equal(r.v.elapsedS, 3);
});

test('owner change: anyone but the plan\'s next needs 20 s; a skip sets the passed riders out, and they keep their slots', () => {
    // Me = Finn. Dan beside the puller for 15 s (40-54): never the owner, nobody sits out.
    const rows = ride(line([[0, 0], [3, 40], [0, 55], [3, 80]]), {dur: 110});
    for (const r of rows.filter(r => r.s >= 40 && r.s < 100)) {
        assert.equal(r.owner, 'Ann', `s ${r.s}`);
        assert.deepEqual(r.st.out, {}, `s ${r.s}`);
        assert.equal(r.st.line.length, 6, `s ${r.s}`);
    }
    assert.equal(at(rows, 99).owner, 'Ann');
    const r = at(rows, 100);
    assert.equal(r.owner, 'Dan');
    assert.equal(r.since, 80);
    assert.equal(r.change, 'skip');
    assert.deepEqual(r.st.out, {[ID.Ben]: true, [ID.Cleo]: true});
    assert.deepEqual(names(r.st.line), ['Ann', 'Dan', 'Eve', 'Finn']);
    assert.deepEqual(names(r.st.present).sort(), [...NAMES].sort());
    // They stay out (and present) while Dan pulls.
    assert.deepEqual(at(rows, 109).st.out, {[ID.Ben]: true, [ID.Cleo]: true});
});


// ---------- the return rule ----------

test('return: the last owner back in front 3 s before the new owner is clear gets his turn back with his old since', () => {
    const rows = ride(line([[0, 0], [1, 40], [0, 50]]), {dur: 70});
    assert.equal(at(rows, 43).owner, 'Ben');
    assert.equal(at(rows, 52).owner, 'Ben');
    const r = at(rows, 53);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 0);
    assert.deepEqual(r.st.change, {kind: 'return', from: ID.Ben, to: ID.Ann});
    assert.equal(r.st.prev, null);    // one way: Ben, taken back, is no last owner
    assert.equal(at(rows, 60).v.elapsedS, 60);
    assert.equal(at(rows, 60).v.puller.name, 'Ann');
});

test('return: judged at the retake: Ben leads 40-56 and is never clear, Ann retakes at 57', () => {
    // Ben had 17 s at the front when Ann came back (clear: max(20 s, 30 s / 2)); her 3 s hold confirms it.
    const rows = ride(line([[0, 0], [1, 40], [0, 57]]), {dur: 70});
    assert.equal(at(rows, 59).owner, 'Ben');
    const r = at(rows, 60);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 0);
    assert.equal(r.change, 'return');
    assert.equal(at(rows, 65).v.elapsedS, 65);
    // The last second before Ben is clear (19 s at the retake) still counts.
    const late = ride(line([[0, 0], [1, 40], [0, 59]]), {dur: 70});
    assert.equal(at(late, 62).owner, 'Ann');
    assert.equal(at(late, 62).since, 0);
    assert.equal(at(late, 62).change, 'return');
});

test('return: not once the new owner is clear', () => {
    // Ann retakes the front when Ben has had exactly his clear time (20 s): she needs 20 s, a 'back'.
    const rows = ride(line([[0, 0], [1, 40], [0, 60]]), {dur: 85});
    assert.equal(at(rows, 63).owner, 'Ben');
    assert.equal(at(rows, 79).owner, 'Ben');
    const r = at(rows, 80);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 60);
    assert.equal(r.change, 'back');
});

test('return: the riders a taken-back skip set out are back in the line', () => {
    // Plans of 60 s: clear is 30 s. Dan skips Ben and Cleo (owner at 60, since 40); Ann back in front
    // at 64 gets her turn back at 67 (Dan's clock 27 s).
    const rows = ride(line([[0, 0], [3, 40], [0, 64]]), {plan: mkPlan(6, {pullS: 60}), dur: 75});
    const skip = at(rows, 60);
    assert.equal(skip.owner, 'Dan');
    assert.equal(skip.change, 'skip');
    assert.deepEqual(names(skip.st.line), ['Ann', 'Dan', 'Eve', 'Finn']);
    assert.equal(at(rows, 66).owner, 'Dan');
    const r = at(rows, 67);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 0);
    assert.equal(r.change, 'return');
    assert.deepEqual(r.st.out, {});
    assert.deepEqual(names(r.st.line), NAMES);
});


test('return: not in a line of two, where the last owner is also the plan\'s next', () => {
    // Me = Ben; Cleo..Finn never seen. Ann 0-40, Ben 40-55 (a 15 s pull), Ann takes her normal turn at 55.
    const rows = ride(line([[0, 0], [1, 40], [0, 55], [1, 85]], 2), {selfIdx: 1, dur: 100});
    assert.equal(at(rows, 57).owner, 'Ben');
    const r = at(rows, 58);
    assert.deepEqual([r.owner, r.since, r.change], ['Ann', 55, 'next']);
    assert.equal(at(rows, 70).v.elapsedS, 15);
    assert.deepEqual([at(rows, 88).owner, at(rows, 88).since, at(rows, 88).change], ['Ben', 85, 'next']);
});

test('sit-out back in his plan slot: he is the plan\'s next (3 s), on the flat and on a climb without the display', () => {
    // Me = Finn. Dan rolls through at 40 and holds 20 s (a skip: Ben and Cleo out). Then the plan order
    // from Dan: Eve 100, me 140, Ann 180, Ben (out) in his slot at 215, Cleo (out) at 250, Dan 290.
    const fronts = line([[0, 0], [3, 40], [4, 100], [5, 140], [0, 180], [1, 215], [2, 250], [3, 290]]);
    for (const terrain of [undefined, hills([[200, 400]])]) {
        const rows = ride(fronts, {dur: 300, ...(terrain ? {terrain} : {})});
        const tag = terrain ? 'climb' : 'flat';
        assert.equal(at(rows, 60).change, 'skip', tag);
        assert.equal(at(rows, 217).owner, 'Ann', tag);
        const ben = at(rows, 218);
        assert.deepEqual([ben.owner, ben.since, ben.change], ['Ben', 215, 'next'], tag);
        assert.deepEqual(ben.st.out, {[ID.Cleo]: true}, tag);
        assert.equal(ben.v.elapsedS, 3, tag);
        const cleo = at(rows, 253);
        assert.deepEqual([cleo.owner, cleo.since, cleo.change], ['Cleo', 250, 'next'], tag);
        assert.deepEqual(cleo.st.out, {}, tag);
        assert.deepEqual([at(rows, 293).owner, at(rows, 293).change], ['Dan', 'next'], tag);
        assert.ok(rows.every(x => x.st.disp === null), tag);
    }
});

test('trigger \'front\': not for the last owner taking the front back before the new one is clear', () => {
    // Climb 100-300. Ann -> Ben (her next) at 120 (owner 123); Ann pokes ahead 128-132: her turn back at 131.
    const p3 = ride(line([[0, 0], [1, 120], [0, 128], [1, 133], [2, 330]]), {dur: 340, terrain: CLIMB});
    assert.ok(p3.every(x => x.st.disp === null));
    assert.deepEqual([at(p3, 131).owner, at(p3, 131).since, at(p3, 131).change], ['Ann', 0, 'return']);
    // Ben (her next) from 133: a normal change, no display either.
    assert.deepEqual([at(p3, 136).owner, at(p3, 136).since, at(p3, 136).change], ['Ben', 133, 'next']);
    assert.deepEqual([at(p3, 333).owner, at(p3, 333).change], ['Cleo', 'next']);
    // Plans of 60 s. Dan skips Ben and Cleo on the flat (owner at 60); the climb from 62: Ann back at 64
    // (her turn back at 67), no display up to there.
    // One way: Dan (not Ann's next) in front again from 70 is no return; after 3 s the 'front' display fires.
    const skip = ride(line([[0, 0], [3, 40], [0, 64], [3, 70]]),
                      {plan: mkPlan(6, {pullS: 60}), dur: 90, terrain: hills([[62, 300]])});
    assert.ok(skip.filter(x => x.s < 73).every(x => x.st.disp === null));
    assert.deepEqual([at(skip, 67).owner, at(skip, 67).since, at(skip, 67).change], ['Ann', 0, 'return']);
    assert.equal(at(skip, 67).st.prev, null);
    assert.equal(at(skip, 72).owner, 'Ann');
    assert.equal(at(skip, 73).st.disp?.why, 'front');
});


test('return: in a line of three or more, also when the last owner is the owner\'s plan next (a back change taken back)', () => {
    // Plans of 60 s (clear 30 s). Me = Ben. Ann 0-40; Finn (last in the plan) rolls ahead from 40 and
    // holds 20 s (a back change), Ann takes the front back at 64: her turn back with her since.
    const rows = ride(line([[0, 0], [5, 40], [0, 64], [2, 120]]), {plan: mkPlan(6, {pullS: 60}), selfIdx: 1, dur: 130});
    assert.deepEqual([at(rows, 60).owner, at(rows, 60).change], ['Finn', 'back']);
    assert.deepEqual([at(rows, 67).owner, at(rows, 67).since, at(rows, 67).change], ['Ann', 0, 'return']);
    // Four riders present (Eve and Finn never seen): Dan after Ann is a back change; Ann back at 64.
    const four = ride(line([[0, 0], [3, 40], [0, 64], [2, 120]], 4), {plan: mkPlan(6, {pullS: 60}), selfIdx: 1, dur: 130});
    assert.deepEqual([at(four, 60).owner, at(four, 60).change], ['Dan', 'back']);
    assert.deepEqual([at(four, 67).owner, at(four, 67).since, at(four, 67).change], ['Ann', 0, 'return']);
});

test('return: one way, the owner taken back is no last owner; the new owner taking the front again is a normal change', () => {
    // Me = Finn. Ann 0-40, Ben (her next) from 40 (owner at 43); Ann back in front from 50 (her turn back at 53,
    // her old since 0); Ben in front again from 56: a normal 'next' at 59 with his clock from that front run.
    const rows = ride(line([[0, 0], [1, 40], [0, 50], [1, 56]]), {dur: 80});
    assert.deepEqual([at(rows, 43).owner, at(rows, 43).since, at(rows, 43).change], ['Ben', 40, 'next']);
    const ret = at(rows, 53);
    assert.deepEqual([ret.owner, ret.since], ['Ann', 0]);
    assert.deepEqual(ret.st.change, {kind: 'return', from: ID.Ben, to: ID.Ann});
    assert.equal(ret.st.prev, null);
    assert.equal(at(rows, 58).owner, 'Ann');
    assert.equal(at(rows, 58).st.prev, null);
    const r = at(rows, 59);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 56, 'next']);
    assert.deepEqual(r.st.prev, {id: ID.Ann, since: T0, skipped: []});
    assert.equal(at(rows, 70).v.elapsedS, 14);    // from his new front run, not from 40
});


// ---------- countdown ----------

test('countdown: the fixed rule on the owner and his clock', () => {
    const cleo = ride(line([[0, 0]]), {selfIdx: 2, dur: 50});
    assert.equal(at(cleo, 10).v.toMyPullS, 60);    // Ann 30 + 10 - 10, Ben (before me) 30
    const ben = ride(line([[0, 0]]), {selfIdx: 1, dur: 50});
    assert.equal(at(ben, 10).v.toMyPullS, 20);     // Ann before me: her plan only
    assert.equal(at(ben, 45).v.toMyPullS, 0);
    assert.equal(at(ben, 45).v.standing, true);
});

test('countdown: a stable rider counts his own pulls (ownpull.mjs, on by default), OWN_ON 0 the plan', () => {
    // Everyone pulls 40 s (plan 30 s), Ann to Eve in turn and round again; me = Finn, never in front.
    const fronts = [];
    for (let k = 0; k < 15; k++) fronts.push([k % 5, 40 * k]);
    const script = s => ({order: [frontAt(fronts, s), ...range(6).filter(i => i !== frontAt(fronts, s))]});
    const on = ride(script, {dur: 560});
    const off = ride(script, {dur: 560, params: {own: {OWN_ON: 0}}});
    // At 250 s Ben pulls his second turn. Ann's first pull is not recorded (she is the first owner: this window
    // saw her start), so nobody has two pulls yet and the countdown is the plan's.
    assert.deepEqual(at(on, 250).st.own.pulls, {[ID.Ann]: [40], [ID.Ben]: [40], [ID.Cleo]: [40], [ID.Dan]: [40], [ID.Eve]: [40]});
    assert.deepEqual(at(on, 250).st.ownExp, {});
    assert.equal(at(on, 250).v.toMyPullS, at(off, 250).v.toMyPullS);
    // At 530 s Dan pulls (since 520 s): every rider has pulls of 40, 40 (start to start, the change included).
    const r = at(on, 530);
    assert.equal(r.owner, 'Dan');
    assert.deepEqual(r.st.own.pulls[ID.Ann], [40, 40]);
    assert.equal(r.v.toMyPullS, 40 - 10 + 40);                     // Dan's own 40 s less 10 run, Eve (before me) 40
    assert.equal(at(off, 530).v.toMyPullS, 30 + R.CHANGE_ALLOWANCE_S - 10 + 30);   // the fixed rule
    assert.deepEqual(at(off, 530).st.ownExp, {});
});


// ---------- my own pull ----------

// Me = Ben unless said otherwise (the plan's next after Ann; plans of 30 s, so Ann is due from 20 s).
// My power 100 W, 300 W from `at`: the jump is seen 2 s later and dated `at`. Draft 0 from `at` for
// `n` s; I (index `me`) lead from `at` for `lead` s, else `fronts` lead (default Ann, Cleo behind me).
const jump = ({at = 25, n = Infinity, lead = Infinity, fronts = [[0, 0]], me = 1} = {}) => s => ({
    order: s >= at && s < at + lead ? [me, ...range(6).filter(i => i !== me)] : line(fronts)(s).order,
    me: {power: s < at ? 100 : 300, draft: s >= at && s < at + n ? 0 : 80}});

test('my start: a power jump while I am next and due, confirmed by my draft, makes me the owner from the jump', () => {
    const rows = ride(jump(), {selfIdx: 1, dur: 50});
    assert.equal(at(rows, 26).owner, 'Ann');
    assert.equal(at(rows, 26).self, null);
    const r = at(rows, 27);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 25);
    assert.equal(r.self, 'start');
    assert.deepEqual(r.st.change, {kind: 'self', class: 'next', from: ID.Ann, to: ID.Ben});
    assert.deepEqual(r.st.prev, {id: ID.Ann, since: T0, skipped: []});
    assert.deepEqual(r.st.out, {});
    assert.deepEqual(names(r.st.line), NAMES);
    assert.deepEqual(r.st.front.ignore, {id: ID.Ann, at: T0 + 27000});
    assert.deepEqual(r.st.front.last, {kind: 'start', at: T0 + 25000});
    assert.equal(r.st.front.pending, null);
    assert.equal(r.v.mine, true);
    for (const x of rows.filter(x => x.s > 27)) {
        assert.equal(x.owner, 'Ben', `s ${x.s}`);
        assert.equal(x.self, null, `s ${x.s}`);
    }
    assert.equal(at(rows, 40).v.elapsedS, 15);
});

test('turnsStep reads my power from the sensors', () => {
    // The jump of the test above only in the list the sensors step from: the same start. Only in turnsStep's own
    // list (the sensors see 100 W throughout): no jump, so no pending start; my draft 0 (in the sensors too) makes
    // me the owner by the draft run instead, a second later.
    const myPower = w => (list, s) => list.map(e => (e.self ? {...e, state: {...e.state, power: w(s)}} : e));
    const flat = s => ({...jump()(s), me: {...jump()(s).me, power: 100}});
    const base = ride(jump(), {selfIdx: 1, dur: 50});
    const viaSensors = ride(flat, {selfIdx: 1, dur: 50, sensorList: myPower(s => (s < 25 ? 100 : 300))});
    assert.deepEqual(viaSensors.map(r => [r.owner, r.since, r.change, r.self]), base.map(r => [r.owner, r.since, r.change, r.self]));
    assert.deepEqual([at(viaSensors, 27).owner, at(viaSensors, 27).since, at(viaSensors, 27).self], ['Ben', 25, 'start']);
    const notInSensors = ride(jump(), {selfIdx: 1, dur: 50, sensorList: myPower(() => 100)});
    assert.ok(notInSensors.every(r => r.self !== 'start' && r.st.front.pending === null), 'no jump seen');
    assert.deepEqual([at(notInSensors, 27).owner, at(notInSensors, 28).owner, at(notInSensors, 28).since,
                      at(notInSensors, 28).self], ['Ann', 'Ben', 27, 'draftStart']);
});

test('my start: no draft because I lost the wheel is no start (race of 3 Dec 2026)', () => {
    // Ann (due) pulls; from 22 s she rides dx m ahead of me with the others behind me, my draft 0. 12 m and 8 m behind
    // her: off the back, no start (also not with a power jump, which then reverts); 5 m: within DRAFT_LEAD_M, I lead.
    const off = (dx, jump) => ride(s => ({order: s < 22 ? range(6) : [1, 2, 3, 4, 5], extra: s < 22 ? [] : [{idx: 0, dx}],
                                          me: {power: jump ? (s < 25 ? 100 : 300) : 200, draft: s < 22 ? 80 : 0}}),
                                     {selfIdx: 1, dur: 50});
    for (const [dx, jump] of [[12, false], [12, true], [8, true]]) {
        const rows = off(dx, jump);
        assert.ok(rows.filter(r => r.s >= 5).every(r => r.owner === 'Ann' && r.self !== 'draftStart' && r.self !== 'start'),
                  `dx ${dx} jump ${jump}`);
    }
    const near = off(5, false);
    assert.ok(near.some(r => r.self === 'draftStart'), 'within 6 m: my start');
});


test('my start: a draft run makes me the owner from its first sample', () => {
    // No power jump; draft 0 from 22 s (the mean of 3 is ~0 at 24), I lead from 24 (the position rule
    // alone would make me the owner at 27).
    const rows = ride(s => ({order: s >= 24 ? [1, 0, 2, 3, 4, 5] : range(6), me: {power: 200, draft: s >= 22 ? 0 : 80}}),
                      {selfIdx: 1, dur: 40});
    assert.deepEqual(at(rows, 24).st.run, {n: 1, at: T0 + 24000});
    assert.equal(at(rows, 24).owner, 'Ann');
    const r = at(rows, 25);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 24);
    assert.equal(r.self, 'draftStart');
    assert.deepEqual(r.st.change, {kind: 'self', class: 'next', from: ID.Ann, to: ID.Ben});
    assert.deepEqual(r.st.front.last, {kind: 'draftStart', at: T0 + 24000});
    assert.ok(rows.filter(x => x.s > 25).every(x => x.owner === 'Ben' && x.self === null));
});

test('my start: no confirmation within CONFIRM_MS is a revert', () => {
    // The jump at 25 (seen at 27), but my draft stays 80 and Ann stays in front.
    const rows = ride(jump({lead: 0, n: 0}), {selfIdx: 1, dur: 50});
    assert.equal(at(rows, 26).st.front.pending, null);
    for (const x of rows.filter(x => x.s >= 27 && x.s < 37)) {
        assert.deepEqual(x.st.front.pending, {id: ID.Ben, at: T0 + 25000}, `s ${x.s}`);
        assert.equal(x.self, null, `s ${x.s}`);
    }
    const r = at(rows, 37);
    assert.equal(r.self, 'revert');
    assert.equal(r.st.front.pending, null);
    assert.deepEqual(r.st.front.last, {kind: 'revert', at: T0 + 37000});
    assert.equal(r.change, null);
    assert.ok(rows.every(x => x.s < 3 || x.owner === 'Ann'));
    assert.ok(rows.filter(x => x.s > 37).every(x => x.self === null && x.st.front.pending === null));
});

test('my wrong start: the old owner still in front is ignored for SELF_IGNORE_MS, then gets his turn back with his old since', () => {
    // The jump at 25 and draft 0 for 25-29 (seen as my start at 27), but Ann never leaves the front.
    const rows = ride(jump({lead: 0, n: 5}), {selfIdx: 1, dur: 50});
    assert.equal(at(rows, 27).owner, 'Ben');
    assert.equal(at(rows, 27).self, 'start');
    for (const x of rows.filter(x => x.s >= 28 && x.s < 37)) {
        assert.equal(x.owner, 'Ben', `s ${x.s}`);
        assert.equal(x.st.fr.id, null, `s ${x.s}`);
    }
    assert.deepEqual(at(rows, 37).st.fr, {id: ID.Ann, since: T0 + 37000});
    assert.equal(at(rows, 39).owner, 'Ben');
    const r = at(rows, 40);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 0);
    assert.deepEqual(r.st.change, {kind: 'return', from: ID.Ben, to: ID.Ann});
    assert.equal(r.st.prev, null);    // the return leaves no last owner
    assert.equal(at(rows, 45).v.elapsedS, 45);
    assert.ok(rows.filter(x => x.s > 40).every(x => x.owner === 'Ann' && x.self === null));
});

test('my start: the owner I took over from is the last owner for the return rule, not the one before him', () => {
    // Me = Cleo. Ann, Ben from 40 (owner at 43); my jump at 62 as I lead (start at 64, since 62); Ann
    // back in front from 66 is not my next and no last owner of mine: 20 s, no return.
    const rows = ride(jump({at: 62, n: 4, lead: 4, fronts: [[0, 0], [1, 40], [0, 66]], me: 2}), {selfIdx: 2, dur: 90});
    assert.equal(at(rows, 63).owner, 'Ben');
    const r = at(rows, 64);
    assert.equal(r.owner, 'Cleo');
    assert.equal(r.since, 62);
    assert.equal(r.self, 'start');
    assert.deepEqual(r.st.prev, {id: ID.Ben, since: T0 + 40000, skipped: []});
    for (const x of rows.filter(x => x.s >= 64 && x.s < 86)) {
        assert.equal(x.owner, 'Cleo', `s ${x.s}`);
    }
    assert.equal(at(rows, 86).owner, 'Ann');
    assert.equal(at(rows, 86).since, 66);
    assert.notEqual(at(rows, 86).change, 'return');
});

// Me = Dan. Ann leads; Ben and Cleo are not with us before 28 (I am the plan's next in the line then),
// they ride between Ann and me from 28. My jump at 25 (seen at 27) is confirmed by my draft from 29 (I
// lead from 29 for `lead` s, then Eve from `eve`): my start passes over Ben and Cleo.
const skipStart = ({lead = Infinity, eve = Infinity} = {}) => s => ({
    order: s < 28 ? [0, 3, 4, 5] : s >= eve ? [4, 0, 1, 2, 3, 5] :
        s >= 29 && s < 29 + lead ? [3, 0, 1, 2, 4, 5] : range(6),
    me: {power: s < 25 ? 100 : 300, draft: s >= 29 && s < 34 ? 0 : 80}});

test('my start as a skip: the riders I passed over sit out until they pull, and the countdown leaves them out', () => {
    const rows = ride(skipStart({eve: 55}), {selfIdx: 3, dur: 75});
    assert.deepEqual(names(at(rows, 27).st.line), ['Ann', 'Dan', 'Eve', 'Finn']);
    assert.deepEqual(at(rows, 27).st.front.pending, {id: ID.Dan, at: T0 + 25000});
    const r = rows.find(x => x.self === 'start');
    assert.equal(r.s, 29);
    assert.equal(r.owner, 'Dan');
    assert.equal(r.since, 25);
    assert.deepEqual(r.st.change, {kind: 'self', class: 'skip', from: ID.Ann, to: ID.Dan});
    assert.deepEqual(T.turnDet(r.st).change, {kind: 'self', class: 'skip', from: ID.Ann, to: ID.Dan});
    assert.deepEqual(r.st.prev, {id: ID.Ann, since: T0, skipped: [ID.Ben, ID.Cleo]});
    assert.deepEqual(r.st.out, {[ID.Ben]: true, [ID.Cleo]: true});
    assert.deepEqual(names(r.st.line), ['Ann', 'Dan', 'Eve', 'Finn']);
    // Eve (my next) owns at 58 from 55; at 65 my countdown (the fixed rule) is Eve 30 + 10 - 10, Finn
    // 30 + 10 and Ann (before me) 30: no Ben, no Cleo (they would add 80).
    const e = at(rows, 58);
    assert.deepEqual([e.owner, e.since, e.change], ['Eve', 55, 'next']);
    assert.deepEqual(at(rows, 65).st.out, {[ID.Ben]: true, [ID.Cleo]: true});
    assert.equal(at(rows, 65).v.toMyPullS, 100);
});

test('my start held in front, the last owner rolls by: my own start after her return is a normal change', () => {
    // Plans of 60 s (Ann due from 50, clear 30 s). My jump at 55, I lead 55-74; Ann rolls by 75-78 (her turn
    // back at 78), I am in front again from 79 (draft 0): my own start there (its draft run, seen at 80) is a
    // normal change from Ann, my clock from 79: no return of my old since (one-way rule).
    const rows = ride(jump({at: 55, lead: 20, fronts: [[0, 0], [1, 79]]}), {plan: mkPlan(6, {pullS: 60}), selfIdx: 1, dur: 100});
    assert.equal(at(rows, 57).self, 'start');
    assert.deepEqual([at(rows, 78).owner, at(rows, 78).since, at(rows, 78).change], ['Ann', 0, 'return']);
    assert.equal(at(rows, 78).st.prev, null);
    const r = at(rows, 80);
    assert.deepEqual([r.owner, r.since, r.self], ['Ben', 79, 'draftStart']);
    assert.deepEqual(r.st.change, {kind: 'self', class: 'next', from: ID.Ann, to: ID.Ben});
    assert.ok(rows.filter(x => x.s >= 80).every(x => x.owner === 'Ben' && x.since === 79));
    assert.equal(at(rows, 85).v.elapsedS, 6);
});

test('my start as a skip, taken back by the return rule: the riders it set out are back in the line', () => {
    // Ann never leaves the front: my draft alone confirms my start at 31; Ann is ignored until 41, back
    // as the front rider then, the return at 44.
    const rows = ride(skipStart({lead: 0}), {selfIdx: 3, dur: 50});
    const s = rows.find(x => x.self === 'start');
    assert.deepEqual([s.s, s.owner, s.st.change.class], [31, 'Dan', 'skip']);
    for (const x of rows.filter(x => x.s >= 31 && x.s < 44)) {
        assert.deepEqual(x.st.out, {[ID.Ben]: true, [ID.Cleo]: true}, `s ${x.s}`);
    }
    const r = rows.find(x => x.change === 'return');
    assert.equal(r.s, 44);
    assert.deepEqual([r.owner, r.since], ['Ann', 0]);
    assert.deepEqual(r.st.out, {});
    assert.deepEqual(names(r.st.line), NAMES);
});

test('my ease-off does not end my turn', () => {
    // Me = Ann, the owner, down to 120 W at 35 s. Ben in front from 45 s.
    const rows = ride(s => ({...line([[0, 0], [1, 45]])(s), me: {power: s < 35 ? 300 : 120}}), {selfIdx: 0, dur: 55});
    for (const x of rows.filter(x => x.s >= 3 && x.s < 48)) {
        assert.equal(x.owner, 'Ann', `s ${x.s}`);
        assert.equal(x.v.mine, true, `s ${x.s}`);
    }
    assert.ok(rows.every(x => x.self === null));
    const r = at(rows, 48);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 45);
    assert.equal(r.change, 'next');
});

test('no own start on a hill', () => {
    // The first test's ride: my start at 27 on the flat, none on a real hill or a roller.
    assert.equal(at(ride(jump(), {selfIdx: 1, dur: 40}), 27).self, 'start');
    for (const roller of [false, true]) {
        const rows = ride(jump(), {selfIdx: 1, dur: 40, terrain: () => ({hill: {kind: 'climb', roller}})});
        assert.equal(at(rows, 27).st.hill.mode, roller ? 'flag' : 'pause');
        for (const x of rows) {
            assert.equal(x.self, null, `roller ${roller}, s ${x.s}`);
            assert.notEqual(x.change, 'self', `roller ${roller}, s ${x.s}`);
            assert.equal(x.st.front.pending, null, `roller ${roller}, s ${x.s}`);
            assert.deepEqual(x.st.run, {n: 0, at: null}, `roller ${roller}, s ${x.s}`);
        }
    }
    // A start seen on the flat (at 27) is not confirmed on a roller from 28 (my draft 0 from 30): a revert.
    const late = ride(s => ({...jump({lead: 0, n: 0})(s), me: {power: s < 25 ? 100 : 300, draft: s >= 30 ? 0 : 80}}),
                      {selfIdx: 1, dur: 40, terrain: s => (s >= 28 ? {hill: {kind: 'climb', roller: true}} : undefined)});
    assert.deepEqual(at(late, 27).st.front.pending, {id: ID.Ben, at: T0 + 25000});
    assert.equal(at(late, 37).self, 'revert');
    assert.ok(late.every(x => x.s < 3 || x.owner === 'Ann'));
});


// ---------- power filter ----------

// Me = Finn. Ann pulls at 270 W (90 % of her 300 W plan), Ben in front from 40 s at `ben(s)` W.
const filtered = ben => s => ({...line([[0, 0], [1, 40]])(s), power: {0: 270, 1: ben(s)}});

test('filter off (default): the plan\'s next owns after 3 s whatever his power', () => {
    const rows = ride(filtered(() => 100), {dur: 50});
    assert.equal(at(rows, 42).owner, 'Ann');
    const r = at(rows, 43);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 40);
    assert.equal(r.change, 'next');
    assert.ok(rows.every(x => x.st.soft === null));
});

test('filter on: the next at 80 % of plan while the owner rides 90 % waits for 20 s; at 95 % he owns at 5 s; the verdict is not taken back', () => {
    // 240 W (80 %) until 45, then 300 W: the verdict at 45 (samples 40-44) stands.
    const soft = ride(filtered(s => s < 45 ? 240 : 300), {dur: 70, filter: true});
    assert.equal(at(soft, 44).st.soft, null);
    assert.deepEqual(at(soft, 45).st.soft, {id: ID.Ben, since: T0 + 40000, v: true});
    for (const x of soft.filter(x => x.s >= 40 && x.s < 60)) {
        assert.equal(x.owner, 'Ann', `s ${x.s}`);
    }
    assert.deepEqual(at(soft, 59).st.soft, {id: ID.Ben, since: T0 + 40000, v: true});
    assert.equal(at(soft, 60).owner, 'Ben');
    assert.equal(at(soft, 60).since, 40);
    assert.equal(at(soft, 60).change, 'next');
    // 285 W (95 %): decided at 5 s, not 3 s.
    const firm = ride(filtered(() => 285), {dur: 50, filter: true});
    assert.equal(at(firm, 44).owner, 'Ann');
    assert.equal(at(firm, 45).owner, 'Ben');
    assert.equal(at(firm, 45).since, 40);
    assert.deepEqual(at(firm, 45).st.soft, {id: ID.Ben, since: T0 + 40000, v: false});
});


test('signals on: the power filter is ignored, filter true and false give the same rows', () => {
    // Ben (the plan's next) rides 100 W (33 %) in front from 40 while Ann rode 270 W (90 %): the filter alone
    // keeps Ann owner until 60 (the test above). With signals on, only the signals decide.
    const script = filtered(() => 100);
    const alone = ride(script, {dur: 70, filter: true});
    assert.equal(at(alone, 59).owner, 'Ann');
    const sg = {fallbackMs: 8000};
    const on = ride(script, {dur: 70, filter: false, signals: sg});
    const both = ride(script, {dur: 70, filter: true, signals: sg});
    assert.deepEqual(turnRows(both), turnRows(on));
    assert.ok(both.every(r => r.st.soft === null), 'no verdict is taken');
    const first = on.find(r => r.change === 'next');
    assert.equal(first.owner, 'Ben');
    assert.ok(first.s <= 40 + fbS(sg), `the change comes at ${first.s}, before the filter would let it (60)`);
    assert.equal(first.since, 40);
});


// ---------- change signals ----------

// Me = Finn. Ann owns from 0 in the wind (draft 0); Ben, the plan's next, comes to the front at 20.
// Side by side: Ben stays in the draft (50) and Ann rides 2 m behind him, still in the wind.
const sideBySide = s => ({...line([[0, 0], [1, 20]])(s), draft: {0: 0}});
// The textbook crossing to `to` at 20: he rides in the wind from 20, Ann gets the draft (40) from `inAt`
// and is 4 m behind him from 22 (an `extra` at his x - 4).
// `pull` = Ann's draft before that (0: in the wind on her pull).
const crossing = ({to = 1, inAt = 23, pull = 0} = {}) => s => {
    if (s < 22) {
        return {...line([[0, 0], [to, 20]])(s), draft: {0: pull, ...(s >= 20 ? {[to]: 0} : {})}};
    }
    const order = [to, ...range(6).filter(i => i !== to && i !== 0)];
    return {order, extra: [{idx: 0, dx: 2 * order.indexOf(5) - 4}], draft: {0: s >= inAt ? 40 : pull, [to]: 0}};
};
const turnRows = rows => rows.map(r => [r.owner, r.since, r.change]);
// The fallback of the tests below in s: what they pass as fallbackMs, or the default.
// The waiting signals without the observed values.
const sigOn = sig => ({id: sig.id, on: sig.on});
const fbS = signals => ((signals?.fallbackMs ?? SIG_FALLBACK_MS) / 1000);

test('signals off: no history, no waiting, today\'s rule', () => {
    const script = line([[0, 0], [1, 40], [0, 80], [1, 130], [0, 170], [3, 200], [0, 240], [2, 300]]);
    const off = ride(script, {dur: 340, signals: false});
    // No waiting on the signals, and the owners by today's rule: the plan's next after 3 s, whatever the signals say.
    // (The history is the sensors', sensors.mjs freshHistory, since the signal architecture: none in the turn state.)
    assert.ok(off.every(r => r.st.wait === null && !('sigHist' in r.st)));
    assert.ok(off.every(r => !('wait' in T.turnDet(r.st))));
    // Today's rule: every change comes NEXT_HOLD_MS after the front rider came there (the first owner and the plan's
    // next), OTHER_HOLD_MS for anyone else, never at the signals' fallback.
    const changes = off.filter(r => r.change);
    assert.ok(changes.length >= 6 && changes.some(r => !['first', 'next'].includes(r.change)), JSON.stringify(changes.map(r => r.change)));
    for (const r of changes) {
        const hold = ['first', 'next'].includes(r.change) ? T.NEXT_HOLD_MS : T.OTHER_HOLD_MS;
        assert.equal(r.s - r.since, hold / 1000, `s ${r.s}: ${r.change}`);
    }
    assert.deepEqual([at(off, 43).owner, at(off, 43).since, at(off, 43).change], ['Ben', 40, 'next']);
});

test('signals on by default: turnsStep without the option gives the rows of signals: true', () => {
    // User (27 Nov 2026): "Yes, s2 or s3", on by default in the mod (paceline.mjs passes no `signals`).
    const script = line([[0, 0], [1, 40], [0, 80], [1, 130], [0, 170], [3, 200], [0, 240], [2, 300]]);
    const def = ride(script, {dur: 340, signals: ENGINE_DEFAULT});
    const on = ride(script, {dur: 340, signals: true});
    assert.deepEqual(turnRows(def), turnRows(on));
    // The whole rows (state, view, gaps) as text: a deepEqual diff of rows this size takes minutes.
    assert.ok(JSON.stringify(def) === JSON.stringify(on), 'the rows are equal');
    // Not the same as off: everyone in the draft (50), so Ben waits the fallback instead of 3 s.
    const off = ride(script, {dur: 340, signals: false});
    assert.notDeepEqual(turnRows(def), turnRows(off));
    assert.equal(at(def, 43).owner, 'Ann');
    assert.ok(def.some(r => r.st.wait !== null));
    // The textbook crossing changes at 3 s with the default too.
    const cross = ride(crossing(), {dur: 40, signals: ENGINE_DEFAULT});
    assert.deepEqual([at(cross, 23).owner, at(cross, 23).since, at(cross, 23).change], ['Ben', 20, 'next']);
});

test('side by side: no change while the next stays in the draft; change at the fallback', () => {
    // An override (the seconds follow from what is passed), then the default fallback with `signals: true`.
    const mid = {fallbackMs: 14000};
    const rows = ride(sideBySide, {dur: 45, signals: mid});
    for (let s = 23; s < 20 + fbS(mid); s++) {
        assert.equal(at(rows, s).owner, 'Ann', `s ${s}`);
    }
    const r = at(rows, 20 + fbS(mid));
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 20, 'next']);
    assert.equal(r.st.change.via, 'fallback', 'the signals never agreed: the fallback took him over');
    const def = ride(sideBySide, {dur: 45, signals: true});
    for (let s = 23; s < 20 + fbS(true); s++) {
        assert.equal(at(def, s).owner, 'Ann', `s ${s}`);
    }
    const d = at(def, 20 + fbS(true));
    assert.deepEqual([d.owner, d.since, d.change], ['Ben', 20, 'next']);
    const shortO = {fallbackMs: 5000};   // shorter than the default (8 s)
    const short = ride(sideBySide, {dur: 45, signals: shortO});
    assert.equal(at(short, 20 + fbS(shortO) - 1).owner, 'Ann');
    const sh = at(short, 20 + fbS(shortO));
    assert.deepEqual([sh.owner, sh.since, sh.change], ['Ben', 20, 'next']);
    // Today's rule (signals off): 3 s.
    assert.equal(at(ride(sideBySide, {dur: 45}), 23).owner, 'Ben');
});

test('textbook crossing: change when the signals agree, clock from his front start', () => {
    const rows = ride(crossing(), {dur: 40, signals: true});
    assert.equal(at(rows, 22).owner, 'Ann');
    const r = at(rows, 23);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 20, 'next']);
    assert.equal(r.st.wait, null);
    assert.equal(r.st.change.via, 'signals', 'the way the change took (turnDet via)');
    // The rule (user, 27 Nov 2026: "Yes, s2 or s3"): s1 and s4 and (s2 or s3).
    // Ann gets the draft only at 26: signal 3 is off until then, but she was in the wind on her pull (s2 on),
    // so the change comes at 3 s all the same.
    const late = ride(crossing({inAt: 26}), {dur: 40, signals: true});
    assert.equal(at(late, 22).owner, 'Ann');
    assert.deepEqual([at(late, 23).owner, at(late, 23).since, at(late, 23).change], ['Ben', 20, 'next']);
    assert.equal(at(late, 23).st.wait, null);
    // Ann sat in the draft (50) on her pull (from 0, her owner start): signal 2 off, but she is in the
    // draft now (s3 on): the change at 3 s too.
    const soft = ride(crossing({pull: 50}), {dur: 40, signals: true});
    assert.equal(at(soft, 22).owner, 'Ann');
    assert.deepEqual([at(soft, 23).owner, at(soft, 23).since, at(soft, 23).change], ['Ben', 20, 'next']);
    assert.equal(at(soft, 23).st.wait, null);
    // Both off: Ann rode at draft 15 on her pull (above the wind's 10) and still does (below the draft's
    // 20) until 40: the fallback.
    const fb = 20 + fbS(true);
    const neither = ride(crossing({pull: 15, inAt: 40}), {dur: fb + 10, signals: true});
    for (let s = 23; s < fb; s++) {
        assert.equal(at(neither, s).owner, 'Ann', `s ${s}`);
        assert.deepEqual(sigOn(at(neither, s).st.wait), {id: ID.Ben, on: [true, false, false, true]}, `s ${s}`);
    }
    assert.deepEqual([at(neither, fb).owner, at(neither, fb).since, at(neither, fb).change], ['Ben', 20, 'next']);
});

test('signals: the history runs every step, also standing still', () => {
    // The history turnsStep reads: the sensors' view (sensors.mjs freshHistory) of the store it was given.
    const rows = ride(s => ({order: range(6), me: {speed: s >= 10 && s < 30 ? 0 : 45}}), {dur: 30, signals: true});
    const hist = freshHistory(at(rows, 29).sensors, {now: T0 + 29000});
    assert.equal(at(rows, 29).reason, 'still');
    assert.equal(hist[ID.Ann].length, 30);
    assert.deepEqual(Object.keys(hist).sort(), Object.values(ID).sort());
});

test('off-plan change with signals: no 20 s wait', () => {
    // Dan (not the plan's next: Ben and Cleo are passed over) takes the front at 20 with the crossing.
    const rows = ride(crossing({to: 3}), {dur: 45, signals: true});
    const r = rows.find(x => x.change && x.s > 3);
    assert.ok(r.s >= 23 && r.s < 26, `s ${r.s}`);
    assert.deepEqual([r.owner, r.since, r.change], ['Dan', 20, 'skip']);
    // Today's rule (signals off) waits OTHER_HOLD_MS.
    const today = ride(crossing({to: 3}), {dur: 45}).find(x => x.change && x.s > 3);
    assert.deepEqual([today.s, today.owner, today.change], [40, 'Dan', 'skip']);
});

test('old owner gone: s1 and 3 s suffice', () => {
    // Ann leaves nearby at 19 (Ben in front for that second), Dan in the wind in front from 20.
    const script = s => s < 19 ? {order: range(6), draft: {0: 0}} : s < 20 ? {order: [1, 2, 3, 4, 5]} :
        {order: [3, 1, 2, 4, 5], draft: {3: 0}};
    const rows = ride(script, {dur: 45, signals: true});
    assert.equal(at(rows, 22).owner, 'Ann');
    assert.deepEqual([at(rows, 23).owner, at(rows, 23).since, at(rows, 23).change], ['Dan', 20, 'skip']);
    // Dan in the draft: the fallback for anyone but the next (OTHER_HOLD_MS).
    const drafting = ride(s => ({...script(s), draft: {}}), {dur: 45, signals: true});
    assert.equal(at(drafting, 39).owner, 'Ann');
    assert.deepEqual([at(drafting, 40).owner, at(drafting, 40).change], ['Dan', 'skip']);
});

test('no draft data: today\'s rule', () => {
    const rows = ride(s => ({...line([[0, 0], [1, 20]])(s), draft: {0: null, 1: null, 2: null, 3: null, 4: null}}),
                      {dur: 30, signals: true});
    assert.equal(at(rows, 22).owner, 'Ann');
    assert.deepEqual([at(rows, 23).owner, at(rows, 23).since, at(rows, 23).change], ['Ben', 20, 'next']);
    assert.equal(at(rows, 23).st.change.via, 'nodata', 'not computable: today\'s rule, marked as such');
    assert.ok(rows.every(r => r.st.wait === null));
    // st.go is the step's own: the next step starts it over.
    assert.equal(at(rows, 24).st.go, null);
});

test('real hill: today\'s rule', () => {
    // Side by side on a real climb (pause): Ben owns at 3 s although no signal is on.
    const rows = ride(s => ({...line([[0, 0], [1, 120]])(s), draft: {0: 0}}), {dur: 130, terrain: CLIMB, signals: true});
    assert.equal(at(rows, 121).st.hill.mode, 'pause');
    assert.equal(at(rows, 122).owner, 'Ann');
    assert.deepEqual([at(rows, 123).owner, at(rows, 123).since, at(rows, 123).change], ['Ben', 120, 'next']);
    assert.ok(rows.every(r => r.st.wait === null));
});

test('det shows the waiting signals', () => {
    const rows = ride(sideBySide, {dur: 20 + fbS(true) + 8, signals: true});
    for (let s = 20; s < 23; s++) {
        assert.equal('wait' in T.turnDet(at(rows, s).st), false, `s ${s}`);
    }
    const fb = 20 + fbS(true);
    for (let s = 23; s < fb; s++) {
        assert.deepEqual(sigOn(T.turnDet(at(rows, s).st).wait), {id: ID.Ben, on: [false, true, false, false]}, `s ${s}`);
    }
    assert.equal(at(rows, fb).change, 'next');
    for (const r of rows.filter(x => x.s >= fb)) {
        assert.equal('wait' in T.turnDet(r.st), false, `s ${r.s}`);
    }
});

test('turns: det shows obs while waiting and the change ignores it', () => {
    // Side by side; Ben (plan 300 W) rides 150 W and 3 km/h faster than Ann.
    const watched = script => s => ({...script(s), power: {1: 150}, speeds: {1: 48}});
    const rows = ride(watched(sideBySide), {dur: 20 + fbS(true) + 4, signals: true});
    const fb = 20 + fbS(true);
    for (let s = 23; s < fb; s++) {
        const sig = T.turnDet(at(rows, s).st).wait;
        assert.deepEqual(sig.obs, {wFrac: 0.5, dv: 3}, `s ${s}`);
        assert.deepEqual(sig.on, [false, true, false, false], `s ${s}`);
    }
    assert.equal(at(rows, fb).change, 'next');
    // The change comes at the same second and the signals read the same, whatever the observed values are.
    const same = (script, extra, signals = true) => {
        const base = ride(script, {dur: 45, signals});
        for (const o of [{power: {1: 30, 3: 30}, speeds: {1: 20, 3: 20}}, {power: {1: 600, 3: 600}, speeds: {1: 80, 3: 80}}, {}, extra]) {
            const alt = ride(s => ({...script(s), ...o}), {dur: 45, signals});
            assert.deepEqual(turnRows(alt), turnRows(base));
            assert.deepEqual(alt.map(r => r.st.wait?.on ?? null), base.map(r => r.st.wait?.on ?? null));
            assert.deepEqual(alt.map(r => r.st.wait?.id ?? null), base.map(r => r.st.wait?.id ?? null));
        }
        return base;
    };
    const cross = same(crossing(), {power: {1: 10}});   // 10 % of the plan's watts
    assert.deepEqual([at(cross, 23).owner, at(cross, 23).change], ['Ben', 'next']);
    const side = same(sideBySide, {power: {1: 10}});
    assert.deepEqual([at(side, fb).owner, at(side, fb).change], ['Ben', 'next']);
    const soft = same(crossing({pull: 50}), {power: {1: 10}});
    assert.equal(at(soft, fb).owner, 'Ben');
    const off = same(crossing({to: 3}), {power: {3: 10}});
    assert.equal(at(off, 23).owner, 'Dan');
    const fallback = same(sideBySide, {power: {1: 10}}, {fallbackMs: 8000});
    assert.equal(at(fallback, 20 + fbS({fallbackMs: 8000})).owner, 'Ben');
    // The obs of a waiting candidate are plain numbers, or null.
    for (const r of side.filter(x => x.st.wait)) {
        const o = r.st.wait.obs;
        assert.ok(Object.values(o).every(x => x === null || Number.isFinite(x)), `s ${r.s}`);
    }
});

test('turns: obs wFrac is null without plan watts', () => {
    const noWatts = ride(s => ({...sideBySide(s), speeds: {1: 48}}), {plan: mkPlan(6, {watts: 0}), dur: 30, signals: true});
    assert.deepEqual(T.turnDet(at(noWatts, 25).st).wait.obs, {wFrac: null, dv: 3});
});

test('carryTurns: the signal history keeps the riders in the new plan; the waiting candidate only if in it', () => {
    // The history is the sensors' since the signal architecture: the next sensorsStep with the new plan's riders forgets
    // the rider who left it (sensors.mjs `since`), with or without a carried owner; carryTurns has no history to keep.
    const base = T.initialTurns();
    const st = {...base, front: {...base.front, puller: ID.Ann, since: T0}, wait: {id: ID.Finn, on: [true, null, null, null]}};
    const five = {...mkPlan(), riders: mkPlan().riders.slice(0, 5)};
    const c = T.carryTurns(st, five);
    assert.equal('sigHist' in c, false);
    assert.equal(c.wait, null);
    assert.deepEqual(T.carryTurns({...st, wait: {id: ID.Ben, on: [true, null, null, null]}}, five).wait,
                     {id: ID.Ben, on: [true, null, null, null]});
    const row = id => ({athleteId: Number(id), age: 0, state: {draft: 0}});
    const step = (s, now, plan) => sensorsStep(s, {now, nearby: [row(ID.Ann), row(ID.Finn)], positions: [],
                                                   riderIds: new Set(plan.riders.map(r => r.id)), selfId: null});
    const sample = [{t: T0, d: 0, x: null, w: null, v: null}];
    const old = step(null, T0, mkPlan());
    assert.deepEqual(freshHistory(old, {now: T0}), {[ID.Ann]: sample, [ID.Finn]: sample});
    // The new plan's next step: Finn's earlier sample is gone, Ann keeps hers.
    const next = {[ID.Ann]: [...sample, {...sample[0], t: T0 + 1000}]};
    assert.deepEqual(freshHistory(step(old, T0 + 1000, five), {now: T0 + 1000}), next);
    // Starting over (the owner left the plan): the rider still in it keeps his.
    const over = T.carryTurns(st, {...mkPlan(), riders: mkPlan().riders.slice(1)});
    assert.deepEqual([over.front.puller, 'sigHist' in over, over.wait], [null, false, null]);
    assert.deepEqual(Object.keys(freshHistory(step(old, T0 + 1000, {riders: mkPlan().riders.slice(1)}), {now: T0 + 1000})),
                     [ID.Finn]);
    assert.equal(freshHistory(step(old, T0 + 1000, {riders: mkPlan().riders.slice(1)}), {now: T0 + 1000})[ID.Finn].length, 2);
});


// ---------- my own power from the sensors, against today's feeds (73d58d9) ----------

// A made-up ride for my own pull start (me = Ben), nearby updates every `dt` ms: in each 180 s cycle Ann leads
// [0, 25), I lead [25, 55), then Cleo, Dan, Eve, Finn 30 s each (phase p = s mod 180). Cycle c mod 3: 0 a jump to
// 320 W at 25 with my draft 0 (a confirmed start), 1 no jump, my draft 0 from 22 and I lead from 24 (a draft run),
// 2 a jump at 25 but Ann stays in front and my draft 80 until 40 (a revert, then a draft run once I lead from 40).
// Everyone's world time is mine (alignedPositions moves a row by its world time) and repeats every 7th update; my
// row is missing for 3 s (cycle 0, p 60-63), 6 s just before cycle 1's turn (p 14-20: the mod's 5 s resets my
// samples, the replay's 10 s keeps them) and 12 s (cycle 2, p 100-112). Returns [{now, nearby}].
function ownUpdates({dur = 560, dt = 300} = {}) {
    const plan = mkPlan();
    const out = [];
    let wt = 1e12;
    for (let k = 0; k * dt < dur * 1000; k++) {
        const ms = k * dt;
        if (k % 7 !== 0) {
            wt += dt;
        }
        const s = ms / 1000;
        const c = Math.floor(s / 180) % 3;
        const p = s % 180;
        const myLead = c === 0 ? p >= 25 && p < 55 : c === 1 ? p >= 24 && p < 55 : p >= 40 && p < 55;
        const front = myLead ? 1 : p < 55 ? 0 : 2 + Math.min(3, Math.floor((p - 55) / 30));
        const order = [front, ...range(6).filter(i => i !== front)];
        const power = c !== 1 && p >= 25 && p < 55 ? 320 : 200;
        const draft = (c === 0 && p >= 25 && p < 55) || (c === 1 && p >= 22 && p < 55) || (c === 2 && p >= 40 && p < 55) ? 0 : 80;
        const away = (c === 0 && p >= 60 && p < 63) || (c === 1 && p >= 14 && p < 20) || (c === 2 && p >= 100 && p < 112);
        const myX = -2 * order.indexOf(1);
        const nearby = order.filter(i => i !== 1).map(i => ({athleteId: Number(plan.riders[i].id), age: 800,
            gapDistance: myX + 2 * order.indexOf(i),
            state: {power: 250, draft: 50, speed: 45, worldTime: wt}}));
        if (!away) {
            nearby.unshift({athleteId: Number(ID.Ben), self: true, age: 300, gapDistance: 0,
                            state: {power, draft, speed: 45, worldTime: wt, grade: 0}});
        }
        out.push({now: T0 + ms, nearby});
    }
    return out;
}

// turnsStep twice per step on the same store: once as it is (my power from the sensors' own view), once with that
// view swapped for a frozen feed's state (73d58d9: the mod's samplePower, the replay's powerFeed). Equal states and
// own events every step; counts of each own event and of the cases the feeds tell apart.
function ownTwice(updates, {stepMs, feedOwn, fixture}) {
    const plan = mkPlan();
    const riderIds = new Set(plan.riders.map(r => r.id));
    const selfId = ID.Ben;
    let s = initialSensors(), a = T.initialTurns(), b = T.initialTurns(), last = -Infinity;
    const n = {start: 0, draftStart: 0, revert: 0, steps: 0, noSample: 0, resets: 0};
    for (const {now, nearby} of updates) {
        const before = fixture.hist().length;
        fixture.update(nearby, now);
        n.resets += fixture.hist().length === 1 && before > 1 ? 1 : 0;
        if (!feedOwn) {
            s = sampleOwn(s, nearby, now);
        }
        if (now - last < stepMs) {
            continue;
        }
        last = now;
        n.steps++;
        s = sensorsStep(s, {now, nearby, positions: alignedPositions(nearby, riderIds), riderIds, selfId, feedOwn,
                            ...(feedOwn ? {ownKeepMs: KEEP_MS} : {})});
        const args = {now, plan, riderIds, selfId, nearby, grade: 0, gaps: null, finishRule: 'fixed', signals: false,
                      terrainMode: 'profile', hillEnd: false};
        const ra = T.turnsStep(a, {...args, sensors: s});
        const rb = T.turnsStep(b, {...args, sensors: {...s, own: {...s.own, ...fixture.state()}}});
        assert.equal(JSON.stringify(ra), JSON.stringify(rb), `step at ${(now - T0) / 1000} s`);
        a = ra.state;
        b = rb.state;
        if (ra.self) {
            n[ra.self]++;
        }
        n.noSample += ownPower(s).sampleT === null ? 1 : 0;
        s = stampPull(s, a.front.puller ?? null, now);
        if (!feedOwn) {
            s = consumeOwn(s);
        }
        fixture.stepped();
    }
    return n;
}

test('my own pull start from the sensors equals the mod\'s samplePower (73d58d9), every step', () => {
    let fx = P0.initialSamplePower();
    const fixture = {update: (list, now) => (fx = P0.samplePower(fx, list, now)), hist: () => fx.hist,
                     state: () => ({hist: fx.hist, drafts: fx.drafts, sampleT: fx.sampleT}), stepped: () => (fx = P0.stepped(fx))};
    const n = ownTwice(ownUpdates(), {stepMs: 500, feedOwn: false, fixture});
    // Both data holes of 5 s or more reset my samples (POWER_KEEP_MS 5 s).
    assert.ok(n.start > 0 && n.draftStart > 0 && n.revert > 0 && n.noSample > 0 && n.resets === 2, JSON.stringify(n));
});

test('my own pull start from the sensors equals the replay\'s powerFeed (73d58d9), every step', () => {
    const feed = powerFeed(R);
    let sampleT = null;
    const fixture = {update: (list, now) => (sampleT = feed.feed(list.find(e => e.self), now)), hist: () => feed.hist,
                     state: () => ({hist: feed.hist, drafts: feed.drafts, sampleT}), stepped: () => {}};
    const n = ownTwice(ownUpdates({dt: 1000}), {stepMs: 1000, feedOwn: true, fixture});
    // Only the 12 s hole resets them (KEEP_MS 10 s).
    assert.ok(n.start > 0 && n.draftStart > 0 && n.revert > 0 && n.noSample > 0 && n.resets === 1, JSON.stringify(n));
});


// ---------- hanging and gone ----------

test('hanging and gone: cut off at once and kept in the slot, back under 10 m in my chain, gone only after 30 s outside 30 m links', () => {
    // Me = Ann. Dan, Eve and Finn 14 m behind Cleo from 10 s; from 20 Ben leads (Ben, Cleo, me), the
    // gap 14 m behind me; it closes to 8 m at 40. From 60 Finn rides 25 m behind Eve, from 120 40 m. No draft data
    // for Dan, Eve and Finn (noDraft: the hold).
    const rows = ride(noDraft(s => {
        if (s < 10) {
            return {order: [0, 1, 2, 3, 4, 5]};
        }
        if (s < 20) {
            return {order: [0, 1, 2], extra: [{idx: 3, dx: -18}, {idx: 4, dx: -20}, {idx: 5, dx: -22}]};
        }
        const gap = s < 40 ? 14 : s < 60 ? 8 : 2;
        const finn = s < 60 ? gap + 4 : s < 120 ? 4 + 25 : 4 + 40;
        return {order: [1, 2, 0], extra: [{idx: 3, dx: -gap}, {idx: 4, dx: -gap - 2}, {idx: 5, dx: -finn}]};
    }, [3, 4, 5]), {selfIdx: 0, dur: 160});
    // Before the gap is open (5 s held) nobody hangs; once the warning's gap is open they do.
    assert.deepEqual(at(rows, 12).st.hanging, []);
    const first = rows.find(r => r.st.hanging.length).s;
    assert.ok(first >= 15 && first <= 18, `hanging from ${first}`);
    const r = at(rows, 30);
    assert.deepEqual(names(r.st.hanging), ['Dan', 'Eve', 'Finn']);
    assert.deepEqual(r.st.cut, {id: ID.Dan, m: 14});
    assert.deepEqual(names(r.st.line), ['Ann', 'Ben', 'Cleo']);
    assert.deepEqual(names(r.st.present).sort(), [...NAMES].sort());
    // The view counts them out: Ben (owner since 20, 10 s in) 30 + 10 - 10, then Cleo (before me) 30.
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 20);
    assert.equal(r.v.toMyPullS, 60);
    // Kept while the gap is open, no flicker.
    for (const x of rows.filter(x => x.s >= first && x.s <= 40)) {
        assert.deepEqual(names(x.st.hanging), ['Dan', 'Eve', 'Finn'], `s ${x.s}`);
    }
    // The gap closes to 8 m at 40: back in the line within 2 steps (smoothed under 10 m, in my chain; the in-line
    // score of this step, a step before the gap state of the step before).
    assert.equal(at(rows, 41).gaps.riders[ID.Dan].m, 8);
    assert.equal(at(rows, 41).st.inline.riders[ID.Dan].m, 8);
    assert.deepEqual(at(rows, 41).st.hanging, []);
    assert.deepEqual(names(at(rows, 41).st.line), NAMES);
    // Finn 25 m behind for 60 s is never gone (hanging, still present).
    for (const x of rows.filter(x => x.s >= 60 && x.s < 149)) {
        assert.ok(x.st.present.includes(ID.Finn), `s ${x.s}`);
    }
    assert.ok(at(rows, 100).st.hanging.includes(ID.Finn));
    assert.ok(!at(rows, 100).st.line.includes(ID.Finn));
    // Finn 40 m behind from 120: gone at 150 (his own road group once the gap has held 30 s from 120; road groups
    // spec 2026-11-27, Goal 1), not before.
    assert.ok(at(rows, 149).st.present.includes(ID.Finn));
    assert.ok(!at(rows, 150).st.present.includes(ID.Finn));
    assert.ok(!at(rows, 150).st.line.includes(ID.Finn));
});

test('hanging: a rider whose data reappears does not enter the line before the gap state has him', () => {
    // Me = Ann. Dan, Eve and Finn 14 m behind Cleo from 10 s; Finn's data is missing 30-44 (not in my
    // chain, not in the gap state, still present), then he is back 2 m behind Eve, still behind the gap.
    const rows = ride(s => {
        if (s < 10) {
            return {order: [0, 1, 2, 3, 4, 5]};
        }
        const extra = [{idx: 3, dx: -18}, {idx: 4, dx: -20}, {idx: 5, dx: -22}];
        return {order: [0, 1, 2], extra: s >= 30 && s < 45 ? extra.slice(0, 2) : extra};
    }, {selfIdx: 0, dur: 55});
    assert.ok(!at(rows, 44).st.chain.some(c => c.id === ID.Finn));
    assert.ok(at(rows, 45).st.chain.some(c => c.id === ID.Finn));
    assert.ok(!at(rows, 44).gaps.riders[ID.Finn] && !!at(rows, 45).gaps.riders[ID.Finn]);
    for (const r of rows.filter(r => r.s >= 30)) {
        assert.ok(r.st.present.includes(ID.Finn), `s ${r.s}`);
        assert.deepEqual(names(r.st.hanging), ['Dan', 'Eve', 'Finn'], `s ${r.s}`);
        assert.deepEqual(names(r.st.line), ['Ann', 'Ben', 'Cleo'], `s ${r.s}`);
    }
});

test('hanging: a rider bridging up comes back under 10 m; the riders still 14 m behind him stay hanging', () => {
    // Me = Ann. Dan, Eve and Finn 14 m behind Cleo from 10 s; at 40 Dan bridges up to Cleo, Eve and Finn
    // stay 14 m behind him. The warning's gap before Dan closes; the one before Eve opens only after
    // GAP_HOLD_MS, and meanwhile Eve and Finn stay hanging.
    const rows = ride(noDraft(s => {
        if (s < 10) {
            return {order: [0, 1, 2, 3, 4, 5]};
        }
        return s < 40 ? {order: [0, 1, 2], extra: [{idx: 3, dx: -18}, {idx: 4, dx: -20}, {idx: 5, dx: -22}]} :
            {order: [0, 1, 2, 3], extra: [{idx: 4, dx: -20}, {idx: 5, dx: -22}]};
    }, [3, 4, 5]), {selfIdx: 0, dur: 60});
    assert.deepEqual(names(at(rows, 40).st.hanging), ['Dan', 'Eve', 'Finn']);
    assert.ok(rows.some(r => r.s > 40 && r.s < 46 && r.st.cut === null), 'the cut vanishes for a while');
    for (const r of rows.filter(r => r.s >= 41)) {
        assert.deepEqual(names(r.st.hanging), ['Eve', 'Finn'], `s ${r.s}`);
        assert.deepEqual(names(r.st.line), ['Ann', 'Ben', 'Cleo', 'Dan'], `s ${r.s}`);
    }
    assert.deepEqual(at(rows, 55).st.cut, {id: ID.Eve, m: 14});
});

test('hanging: nobody hangs when I am behind the gap myself', () => {
    // Me = Eve. Dan, Eve and Finn 14 m behind Cleo from 10 s.
    const rows = ride(s => s < 10 ? {order: [0, 1, 2, 3, 4, 5]} :
        {order: [3, 4, 5], extra: [{idx: 2, dx: 16}, {idx: 1, dx: 18}, {idx: 0, dx: 20}]}, {selfIdx: 4, dur: 40});
    assert.ok(rows.some(r => r.gaps.riders[ID.Dan]?.open), 'the gap is open');
    for (const r of rows) {
        assert.deepEqual(r.st.hanging, [], `s ${r.s}`);
        assert.equal(r.st.cut, null, `s ${r.s}`);
    }
    assert.deepEqual(names(at(rows, 39).st.line), NAMES);
});


// ---------- climbs ----------

// The route profile's real hills (not rollers) over [from, to) s, else no hill here.
const hills = (spans, kind = 'climb') => s =>
    ({hill: spans.some(([a, b]) => s >= a && s < b) ? {kind, roller: false} : null});
const CLIMB = hills([[100, 300]]);

test('climb: the rotation runs normally on a real climb (next at 3 s, no display)', () => {
    const rows = ride(line([[0, 0], [1, 120], [2, 160]]), {dur: 200, terrain: CLIMB});
    assert.deepEqual(at(rows, 150).st.hill, {mode: 'pause', descent: false});
    assert.equal(at(rows, 122).owner, 'Ann');
    assert.equal(at(rows, 123).owner, 'Ben');
    assert.equal(at(rows, 123).since, 120);
    assert.equal(at(rows, 123).change, 'next');
    assert.equal(at(rows, 163).owner, 'Cleo');
    assert.equal(at(rows, 163).change, 'next');
    for (const r of rows.filter(r => r.s >= 3)) {
        assert.equal(r.st.disp, null, `s ${r.s}`);
        assert.equal(r.reason, null, `s ${r.s}`);
        assert.ok(r.v, `s ${r.s}`);
    }
});

test('trigger \'front\': a rider not the plan\'s next in front 3 s on a climb (not 20 s)', () => {
    // Dan beside Ann for 10 s on the flat: nothing. On the climb from 120: the display at 123.
    const rows = ride(line([[0, 0], [3, 40], [0, 50], [3, 120]]), {dur: 140, terrain: CLIMB});
    for (const r of rows.filter(r => r.s >= 3 && r.s < 123)) {
        assert.equal(r.owner, 'Ann', `s ${r.s}`);
        assert.equal(r.st.disp, null, `s ${r.s}`);
    }
    const r = at(rows, 123);
    assert.deepEqual(r.st.disp, {at: T0 + 123000, why: 'front', pend: null});
    assert.equal(r.change, null);
    assert.equal(r.reason, 'climb');
});

test('trigger \'gap\': an open gap of 15 m in front of a rider of the line, only on a real hill', () => {
    // Me = Ann (the owner, at my plan's 300 W). Dan, Eve and Finn 17 m behind Cleo from 120 (on the climb).
    const script = noDraft(s => (s < 120 ? {order: range(6), me: {power: 300}} :
        {order: [0, 1, 2], me: {power: 300}, extra: [{idx: 3, dx: -21}, {idx: 4, dx: -23}, {idx: 5, dx: -25}]}), [3, 4, 5]);
    const rows = ride(script, {selfIdx: 0, dur: 150, terrain: CLIMB});
    const on = rows.find(r => r.st.disp);
    // The in-line score opens it (17 m held 5 s on a hill) in the step of 126, as the gap warning's state of that
    // step; the climb display reads it there. Dan was in the line the step started from; this step's cut hangs him.
    assert.ok(!at(rows, 125).gaps.riders[ID.Dan].open);
    assert.ok(at(rows, 126).gaps.riders[ID.Dan].open);
    assert.ok(!at(rows, 125).st.inline.riders[ID.Dan].open && at(rows, 126).st.inline.riders[ID.Dan].open);
    assert.equal(on.s, 126);
    assert.deepEqual(on.st.disp, {at: T0 + 126000, why: 'gap', pend: null});
    assert.ok(at(rows, 125).st.line.includes(ID.Dan));
    assert.ok(on.st.hanging.includes(ID.Dan));
    assert.equal(on.owner, 'Ann');
    // Off the hill the same gap never starts the display.
    assert.ok(ride(script, {selfIdx: 0, dur: 150}).every(r => r.st.disp === null));
});

test('trigger \'gap\': not for a gap in front of a rider who is not in the line (already hanging, or never in my chain)', () => {
    // Me = Ann (the owner, at my plan's 300 W). Dan, Eve and Finn 12 m behind Cleo from 60 (open on the
    // flat: they hang from then), 17 m from 130 on the climb.
    const rows = ride(s => {
        if (s < 60) {
            return {order: range(6), me: {power: 300}};
        }
        const gap = s < 130 ? 12 : 17;
        return {order: [0, 1, 2], me: {power: 300},
                extra: [{idx: 3, dx: -4 - gap}, {idx: 4, dx: -6 - gap}, {idx: 5, dx: -8 - gap}]};
    }, {selfIdx: 0, dur: 150, terrain: CLIMB});
    assert.ok(at(rows, 99).gaps.riders[ID.Dan].open);
    assert.equal(at(rows, 131).gaps.riders[ID.Dan].m, 17);
    assert.ok(at(rows, 131).gaps.riders[ID.Dan].open);
    for (const r of rows.filter(r => r.s >= 100)) {
        assert.deepEqual(names(r.st.hanging), ['Dan', 'Eve', 'Finn'], `s ${r.s}`);
        assert.equal(r.st.disp, null, `s ${r.s}`);
    }
    // Finn 40 m behind Eve from the start (in the gap state, never within my chain's 30 m links): his
    // open gap on the climb is no trigger.
    const late = ride(() => ({order: range(5), me: {power: 300}, extra: [{idx: 5, dx: -48}]}),
                      {selfIdx: 0, dur: 150, terrain: CLIMB});
    assert.ok(at(late, 120).gaps.riders[ID.Finn].open);
    assert.ok(at(late, 120).gaps.riders[ID.Finn].m >= 15);
    assert.ok(late.every(r => !r.st.present.includes(ID.Finn)));
    assert.ok(late.every(r => r.st.disp === null));
});

test('trigger \'gap\': a gap behind a rider sitting out (in the group) that drops a rider of the line', () => {
    // Me = Ann. Dan skips Ben and Cleo on the flat (owner at 60, they sit out). On the climb from 120:
    // Dan, Cleo, Eve, me, Ben, then Finn 17 m behind Ben.
    const rows = ride(noDraft(s => (s < 120 ? line([[0, 0], [3, 40]])(s) :
        {order: [3, 2, 4, 0, 1], extra: [{idx: 5, dx: -19}]}), [5]), {selfIdx: 0, dur: 150, terrain: CLIMB});
    assert.equal(at(rows, 60).change, 'skip');
    assert.deepEqual(at(rows, 125).st.out, {[ID.Ben]: true, [ID.Cleo]: true});
    // Finn's gap is a new pair from 120 (Ben ahead, no smoothing lag): open in the in-line score (and the gap state)
    // of 125, read by that step.
    assert.ok(!at(rows, 124).gaps.riders[ID.Finn].open);
    const g = at(rows, 125).gaps.riders[ID.Finn];
    assert.ok(g.open && g.m >= 15);
    assert.equal(g.ahead, ID.Ben);
    assert.deepEqual(at(rows, 125).st.inline.riders[ID.Finn].open, true);
    const on = rows.find(r => r.st.disp);
    assert.equal(on.s, 125);
    assert.deepEqual(on.st.disp, {at: T0 + 125000, why: 'gap', pend: null});
});

test('trigger \'gap\': a rider sitting out right behind the gap, a rider of the line further back', () => {
    // Me = Ann. Dan skips Ben and Cleo on the flat (owner at 60; they sit out). Climb from 120: Dan, Eve,
    // me in front; 17 m behind me Ben (out), then Finn (in the line) and Cleo, 2 m apart.
    const rows = ride(noDraft(s => (s < 120 ? line([[0, 0], [3, 40]])(s) :
        {order: [3, 4, 0], extra: [{idx: 1, dx: -19}, {idx: 5, dx: -21}, {idx: 2, dx: -23}]}), [1, 2, 5]),
                      {selfIdx: 0, dur: 160, terrain: CLIMB});
    assert.deepEqual(at(rows, 119).st.out, {[ID.Ben]: true, [ID.Cleo]: true});
    const g = at(rows, 126).gaps.riders[ID.Ben];
    assert.ok(g.open && g.m >= 15);
    assert.equal(g.ahead, ID.Ann);
    assert.deepEqual(names(g.behind), ['Ben', 'Finn', 'Cleo']);
    assert.deepEqual(names(at(rows, 126).st.inline.riders[ID.Ben].behind), ['Ben', 'Finn', 'Cleo']);
    assert.ok(at(rows, 125).st.line.includes(ID.Finn));
    const on = rows.find(r => r.st.disp);
    assert.equal(on?.s, 126);
    assert.deepEqual(on.st.disp, {at: T0 + 126000, why: 'gap', pend: null});
});

test('trigger \'gap\': not for a gap ahead of the line (a rider not in the line far in front of us all)', () => {
    // Me = Ann. Finn 270 m ahead of the whole line from the start, never in my chain: the gap state's
    // open gap is keyed Ann (in the line), but the rider in front of it is Finn (not in the line).
    const rows = ride(() => ({order: range(5), me: {power: 300}, extra: [{idx: 5, dx: 270}]}),
                      {selfIdx: 0, dur: 150, terrain: CLIMB});
    const g = at(rows, 120).gaps.riders[ID.Ann];
    assert.ok(g.open && g.m >= 15);
    assert.equal(g.ahead, ID.Finn);
    assert.ok(at(rows, 120).st.line.includes(ID.Ann));
    assert.ok(rows.every(r => !r.st.present.includes(ID.Finn)));
    assert.ok(rows.every(r => r.st.disp === null));
});

test('no power trigger: the puller under 70 % of his plan watts on a climb keeps the rotation going', () => {
    // Teams level their W/kg on climbs (22 Nov 2026: the front rider at 88 % of plan watts in the median,
    // 23 % of seconds under 70 %). Ben (the next) in front from 110 at 200 W (67 %), owner at 113.
    const rows = ride(s => ({...line([[0, 0], [1, 110]])(s), power: {1: s >= 110 ? 200 : 250}}),
                      {dur: 160, terrain: CLIMB});
    assert.equal(T.CLIMB_OWNER_FRAC, undefined);
    assert.equal(T.CLIMB_OWNER_AFTER_MS, undefined);
    assert.equal(at(rows, 113).owner, 'Ben');
    for (const r of rows.filter(r => r.s >= 113)) {
        assert.equal(r.st.disp, null, `s ${r.s}`);
        assert.equal(r.owner, 'Ben', `s ${r.s}`);
        assert.ok(r.v, `s ${r.s}`);
    }
});

test('live grade: without terrain the old rule, a roller for ROLLER_LIVE_MS, then a real hill with the same triggers', () => {
    // My grade 5 % from 100: climbing after CLIMB_ENTER_MS (105), a roller until 150. Dan (not the next)
    // in front from 140: the 'front' trigger once it is a real hill.
    const rows = ride(s => ({...line([[0, 0], [3, 140]])(s), me: {grade: s >= 100 ? 5 : 0}}), {dur: 170});
    assert.deepEqual(at(rows, 104).st.hill, {mode: null, descent: false});
    for (const r of rows.filter(r => r.s >= 105 && r.s < 150)) {
        assert.deepEqual(r.st.hill, {mode: 'flag', descent: false}, `s ${r.s}`);
        assert.equal(r.st.disp, null, `s ${r.s}`);
    }
    assert.deepEqual(at(rows, 150).st.hill, {mode: 'pause', descent: false});
    assert.deepEqual(at(rows, 150).st.disp, {at: T0 + 150000, why: 'front', pend: null});
    // A short rise (5 % for 30 s) stays a roller: never a real hill, never the display; the rotation goes
    // on (Dan, in front from 110, owns after 20 s).
    const rise = ride(s => ({...line([[0, 0], [3, 110]])(s), me: {grade: s >= 100 && s < 130 ? 5 : 0}}), {dur: 200});
    assert.ok(rise.some(r => r.st.hill.mode === 'flag'));
    assert.ok(rise.every(r => r.st.hill.mode !== 'pause' && r.st.disp === null));
    assert.equal(at(rise, 130).owner, 'Dan');
});

test('during the display: reason \'climb\' (\'descent\' on a descent), no view, the leader by the plain 3 s rule, no owner change', () => {
    for (const kind of ['climb', 'descent']) {
        const rows = ride(line([[0, 0], [3, 120], [4, 140], [1, 160]]), {dur: 200, terrain: hills([[100, 300]], kind)});
        assert.equal(at(rows, 123).st.disp.why, 'front', kind);
        for (const r of rows.filter(r => r.s >= 123)) {
            assert.equal(r.reason, kind, `${kind} s ${r.s}`);
            assert.equal(r.v, null, `${kind} s ${r.s}`);
            assert.equal(r.change, null, `${kind} s ${r.s}`);
        }
        const lead = s => [at(rows, s).owner, at(rows, s).since];
        assert.deepEqual(lead(123), ['Dan', 120]);
        assert.deepEqual(lead(142), ['Dan', 120]);
        assert.deepEqual(lead(143), ['Eve', 140]);
        assert.deepEqual(lead(162), ['Eve', 140]);
        assert.deepEqual(lead(163), ['Ben', 160]);
    }
});

test('display end: not before the hill is over; before the end phase a long solo pull does not end it; the expected change does', () => {
    // Dan skips Ben and Cleo on the flat (owner at 60). Climb 100-300: Ann in front from 120 (display),
    // Ben (Ann's next) leads 250-269 on the climb, Ann again from 270 and alone for 397 s after the
    // climb, but for Dan (not her next) rolling through 400-409; Ben from 697. Then Cleo from 710, Ben
    // back from 720 (a return), Ann from 730 (a back change).
    const rows = ride(line([[0, 0], [3, 40], [0, 120], [1, 250], [0, 270], [3, 400], [0, 410], [1, 697], [2, 710],
                            [1, 720], [0, 730]]),
                      {dur: 760, terrain: CLIMB, provisional: false});
    assert.equal(at(rows, 60).change, 'skip');
    assert.deepEqual(at(rows, 123).st.disp, {at: T0 + 123000, why: 'front', pend: null});
    for (const r of rows.filter(r => r.s >= 123 && r.s < 700)) {
        assert.ok(r.st.disp, `s ${r.s}`);
        // ▲ while the climb lasts, the quiet 'regroup' on the flat after it (23 Nov 2026).
        assert.equal(r.reason, r.s < 300 ? 'climb' : 'regroup', `s ${r.s}`);
        assert.equal(r.change, null, `s ${r.s}`);
    }
    assert.deepEqual([at(rows, 253).owner, at(rows, 253).since], ['Ben', 250]);
    assert.equal(at(rows, 299).st.disp.pend, null);
    assert.deepEqual(at(rows, 300).st.disp.pend, {id: ID.Ann, since: T0 + 270000});
    // Dan in front 3 s is not the end (he is not Ann's next) and resets the clear puller (he is not
    // clear); Ann is clear again 20 s after she is back in front.
    assert.deepEqual(at(rows, 402).st.disp.pend, {id: ID.Ann, since: T0 + 270000});
    assert.deepEqual([at(rows, 403).owner, at(rows, 403).since], ['Dan', 400]);
    assert.equal(at(rows, 403).st.disp.pend, null);
    assert.equal(at(rows, 429).st.disp.pend, null);
    assert.deepEqual(at(rows, 430).st.disp.pend, {id: ID.Ann, since: T0 + 410000});
    assert.equal(at(rows, 699).owner, 'Ann');
    assert.deepEqual(at(rows, 699).st.out, {[ID.Cleo]: true});
    const r = at(rows, 700);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 697);
    assert.deepEqual(r.st.change, {kind: 'climb', from: ID.Ann, to: ID.Ben});
    assert.deepEqual(r.st.out, {});
    assert.equal(r.st.prev, null);
    assert.equal(r.st.disp, null);
    assert.deepEqual(r.st.check, {n: 0, bad: false});
    assert.equal(r.reason, null);
    assert.equal(r.v.elapsedS, 3);
    assert.deepEqual(names(r.st.line), NAMES);
    // The changes after it are checked; a return does not count. A back change before the end phase
    // settles the check but leaves the next end as it is.
    assert.deepEqual([at(rows, 713).change, at(rows, 713).st.check], ['next', {n: 1, bad: false}]);
    assert.deepEqual([at(rows, 723).change, at(rows, 723).st.check], ['return', {n: 1, bad: false}]);
    assert.equal(at(rows, 750).change, 'back');
    assert.equal(at(rows, 750).st.check, null);
    assert.equal(at(rows, 750).st.careful, false);
});

test('display end in the end phase: the clear puller alone; after a wrong end the next needs the expected change; after a right end the clear puller alone again', () => {
    // 12 m/s since the start 3000 s before T0; (1100 - s) s to go: the last 20 min throughout.
    const init = () => ({...T.initialTurns(), startAt: T0 - 3000e3});
    const script = s => ({...line([[0, 0], [3, 120], [2, 330], [0, 420], [1, 560], [2, 580], [3, 600], [0, 720]])(s),
                          me: {top: {remaining: 12 * (1100 - s), remainingMetric: 'distance', remainingType: 'event'},
                               state: {eventDistance: 12 * (3000 + s)}}});
    const rows = ride(script, {init, dur: 830, terrain: hills([[100, 300], [400, 500], [700, 800]])});
    // Climb 1: Dan in front from 120, clear when the climb is over: the display ends at 300.
    assert.equal(at(rows, 123).st.disp.why, 'front');
    assert.ok(at(rows, 299).st.disp);
    let r = at(rows, 300);
    assert.deepEqual([r.owner, r.since, r.change], ['Dan', 120, 'climb']);
    assert.equal(r.st.disp, null);
    // A wrong end: Cleo (the rider before Dan) takes over with 20 s, a back change.
    assert.deepEqual(at(rows, 349).st.check, {n: 0, bad: false});
    r = at(rows, 350);
    assert.deepEqual([r.owner, r.change], ['Cleo', 'back']);
    assert.equal(r.st.check, null);
    assert.equal(r.st.careful, true);
    // Climb 2: Ann in front from 420 is clear at 500 but alone does not end it; Ben, her next, does.
    assert.equal(at(rows, 423).st.disp.why, 'front');
    assert.deepEqual(at(rows, 500).st.disp.pend, {id: ID.Ann, since: T0 + 420000});
    for (const x of rows.filter(x => x.s >= 500 && x.s < 563)) {
        assert.ok(x.st.disp, `s ${x.s}`);
    }
    r = at(rows, 563);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 560, 'climb']);
    assert.equal(r.st.careful, true);
    // A right end: two changes in order after it.
    assert.deepEqual([at(rows, 583).change, at(rows, 583).st.check], ['next', {n: 1, bad: false}]);
    r = at(rows, 603);
    assert.equal(r.change, 'next');
    assert.equal(r.st.check, null);
    assert.equal(r.st.careful, false);
    // Climb 3: the clear puller alone again.
    assert.equal(at(rows, 723).st.disp.why, 'front');
    assert.ok(at(rows, 799).st.disp);
    r = at(rows, 800);
    assert.deepEqual([r.owner, r.since, r.change], ['Ann', 720, 'climb']);
});

// The display after the hill (user, 23 Nov 2026: "▲ goes at the end of the climb"): Dan (neither
// the owner Ann nor her next Ben) in front on the hill from 120 turns the display on; Ann leads again
// from 290 and is clear at 310 (20 s); Ben, her next, ends it at 343.
const REGROUP = line([[0, 0], [3, 120], [0, 290], [1, 340]]);

test('after the hill: ▲ (▼) only on the hill, then the quiet \'regroup\' with no view until the end rule ends the display as before', () => {
    for (const kind of ['climb', 'descent']) {
        const rows = ride(REGROUP, {dur: 360, terrain: hills([[100, 300]], kind), provisional: false});
        assert.equal(at(rows, 123).st.disp.why, 'front', kind);
        for (const r of rows.filter(r => r.s >= 123 && r.s < 300)) {
            assert.equal(r.reason, kind, `${kind} s ${r.s}`);
            assert.equal(r.v, null, `${kind} s ${r.s}`);
        }
        for (const r of rows.filter(r => r.s >= 300 && r.s < 343)) {
            assert.ok(r.st.disp, `${kind} s ${r.s}`);
            assert.equal(r.reason, 'regroup', `${kind} s ${r.s}`);
            assert.equal(r.v, null, `${kind} s ${r.s}`);
        }
        assert.equal(at(rows, 309).st.disp.pend, null, kind);
        assert.deepEqual(at(rows, 310).st.disp.pend, {id: ID.Ann, since: T0 + 290000}, kind);
        const r = at(rows, 343);
        assert.deepEqual([r.owner, r.since, r.change, r.reason], ['Ben', 340, 'climb', null], kind);
        assert.equal(r.st.disp, null, kind);
        assert.ok(r.v && !r.v.provisional, kind);
        // The recording marks the quiet part: disp as before, plus quiet.
        assert.deepEqual(T.turnDet(at(rows, 299).st).disp, {why: 'front', at: T0 + 123000}, kind);
        assert.deepEqual(T.turnDet(at(rows, 300).st).disp, {why: 'front', at: T0 + 123000, quiet: true}, kind);
        assert.equal(T.turnDet(r.st).disp, null, kind);
    }
});

test('display end: no clear puller kept over a later hill, nor while nobody is in front; the end gives him the since of his current front run', () => {
    // A time event, 1500 - s seconds to go: the end phase from 300. Dan leads on climb 1 (100-200) from
    // 120; Ann from 150 is clear when it ends, but Ben (her next) never comes before climb 2 (230-400).
    // Eve leads there 300-395, Ann from 395: off the hill the display ends only once Ann is clear again
    // (415), her clock from 395.
    const event = fronts => s => ({...line(fronts)(s),
                                   me: {top: {remaining: 1500 - s, remainingMetric: 'time', remainingType: 'event'}}});
    const rows = ride(event([[0, 0], [3, 120], [0, 150], [4, 300], [0, 395]]),
                      {dur: 430, terrain: hills([[100, 200], [230, 400]])});
    assert.deepEqual(at(rows, 229).st.disp.pend, {id: ID.Ann, since: T0 + 150000});
    for (const r of rows.filter(r => r.s >= 230 && r.s < 415)) {
        assert.ok(r.st.disp, `s ${r.s}`);
        assert.equal(r.st.disp.pend, null, `s ${r.s}`);
    }
    const r = at(rows, 415);
    assert.deepEqual([r.owner, r.since, r.change], ['Ann', 395, 'climb']);
    // Nobody in front (I ride alone 210-214): the clear puller goes; Ann back from 215 is clear at 235.
    const alone = ride(s => (s >= 210 && s < 215 ? {order: [5]} : line([[0, 0], [3, 120], [0, 150]])(s)),
                       {dur: 240, terrain: hills([[100, 200]])});
    assert.deepEqual(at(alone, 209).st.disp.pend, {id: ID.Ann, since: T0 + 150000});
    assert.equal(at(alone, 212).st.disp.pend, null);
    assert.equal(at(alone, 234).st.disp.pend, null);
    assert.deepEqual(at(alone, 235).st.disp.pend, {id: ID.Ann, since: T0 + 215000});
    // In the end phase: Ann clear from 200, Eve in front for 2 s (290-291), Ann again from 292; the end
    // at 300 counts Ann's clock from 292.
    const late = ride(event([[0, 0], [3, 120], [0, 150], [4, 290], [0, 292]]), {dur: 310, terrain: hills([[100, 200]])});
    assert.deepEqual(at(late, 299).st.disp.pend, {id: ID.Ann, since: T0 + 150000});
    assert.deepEqual([at(late, 300).owner, at(late, 300).since, at(late, 300).change], ['Ann', 292, 'climb']);
});

test('display end: the expected next of the clear puller leaves out the riders sitting out', () => {
    // Cleo skips Ben on the flat (owner at 60; Ben sits out). Climb 100-300: Eve in front from 120. After it
    // Ann leads from 290 (clear at 310); Cleo, her next without Ben, from 340 ends it at 343.
    const rows = ride(line([[0, 0], [2, 40], [4, 120], [0, 290], [2, 340], [3, 380]]), {dur: 400, terrain: CLIMB});
    assert.equal(at(rows, 60).change, 'skip');
    assert.deepEqual(at(rows, 310).st.out, {[ID.Ben]: true});
    assert.deepEqual(at(rows, 310).st.disp.pend, {id: ID.Ann, since: T0 + 290000});
    assert.ok(at(rows, 342).st.disp);
    const r = at(rows, 343);
    assert.deepEqual([r.owner, r.since, r.change], ['Cleo', 340, 'climb']);
    assert.equal(r.st.disp, null);
});

test('provisional (on by default): after the hill with a clear puller, a view as if he were the owner; none before him, none on the hill', () => {
    const plan = mkPlan();
    const rows = ride(REGROUP, {plan, dur: 360, terrain: CLIMB});
    const status = (r, opts = {}) => T.turnsStatus(r.st, {now: T0 + r.s * 1000, plan, selfId: ID.Finn, live: true, ...opts});
    for (const r of rows.filter(r => r.s >= 123 && r.s < 343)) {
        const on = status(r, {provisional: true});
        if (r.s < 300) {
            assert.deepEqual(on, {view: null, reason: 'climb'}, `on the hill, s ${r.s}`);
        } else if (r.s < 310) {
            assert.deepEqual(on, {view: null, reason: 'regroup'}, `no clear puller yet, s ${r.s}`);
        } else {
            assert.equal(on.reason, null, `s ${r.s}`);
            assert.equal(on.view.provisional, true, `s ${r.s}`);
            assert.equal(on.view.puller.id, ID.Ann, `s ${r.s}`);
            assert.equal(on.view.elapsedS, r.s - 290, `Ann's clock from when she came to the front, s ${r.s}`);
            assert.equal(on.view.mine, false, `s ${r.s}`);
            // What the Info table relies on: its front row names st.front.puller (turnTable), next to the
            // provisional view's clock (the pending puller's), so wherever the view is provisional they
            // are the same rider. (Not front.since: it can be reset once he holds the front again.)
            assert.equal(r.st.front.puller, r.st.disp.pend.id, `front puller is the pending puller, s ${r.s}`);
            // The same view rotationView gives for Ann as the owner from 290, only marked.
            const owned = T.turnsStatus({...r.st, disp: null, front: {...r.st.front, puller: ID.Ann, since: T0 + 290000}},
                                        {now: T0 + r.s * 1000, plan, selfId: ID.Finn, live: true});
            assert.deepEqual(on.view, {...owned.view, provisional: true}, `s ${r.s}`);
        }
        // On is the default (the mod's choice since 26 Nov 2026): the same as asking for it.
        assert.deepEqual(status(r, {provisional: true}), status(r), `s ${r.s}`);
        // Off: today's quiet display, no view while the display is on (after the hill: 'regroup').
        const off = status(r, {provisional: false});
        assert.equal(off.view, null, `s ${r.s}`);
        assert.equal(off.reason, r.s < 300 ? 'climb' : 'regroup', `s ${r.s}`);
    }
    // After the end: the real view, not provisional.
    assert.equal(status(at(rows, 343), {provisional: true}).view.provisional, undefined);
});

test('endPhase: time events, distance over the average speed since the start, false without a start or before 60 s', () => {
    const ev = (remaining, remainingMetric, eventDistance) =>
        ({remaining, remainingMetric, remainingType: 'event', state: {eventDistance}});
    const now = T0 + 600e3;
    assert.equal(T.endPhase(ev(1200, 'time'), {now, startAt: null}), true);
    assert.equal(T.endPhase(ev(1201, 'time'), {now, startAt: null}), false);
    // 6000 m in 600 s: 10 m/s.
    assert.equal(T.endPhase(ev(12000, 'distance', 6000), {now, startAt: T0}), true);
    assert.equal(T.endPhase(ev(12010, 'distance', 6000), {now, startAt: T0}), false);
    assert.equal(T.endPhase(ev(100, 'distance', 6000), {now, startAt: null}), false);
    assert.equal(T.endPhase(ev(100, 'distance', 600), {now, startAt: now - 59e3}), false);
    assert.equal(T.endPhase(ev(100, 'distance', 600), {now, startAt: now - 60e3}), true);
    assert.equal(T.endPhase({...ev(100, 'time'), remainingType: 'route'}, {now, startAt: T0}), false);
    assert.equal(T.endPhase({remainingType: 'event', remainingMetric: 'distance', remaining: 100}, {now, startAt: T0}), false);
    assert.equal(T.endPhase(null, {now, startAt: T0}), false);
});


// ---------- alone, start, still ----------

test('alone: no tracking, the owner and his clock are kept; reason \'alone\'', () => {
    // Me = Cleo, alone from 20 to 44 (25 s; I would be my own front rider, not the plan's next).
    const rows = ride(s => s >= 20 && s < 45 ? {order: [2]} : {order: range(6)}, {selfIdx: 2, dur: 60});
    for (const r of rows.filter(r => r.s >= 20 && r.s < 45)) {
        assert.equal(r.reason, 'alone', `s ${r.s}`);
        assert.equal(r.owner, 'Ann', `s ${r.s}`);
        assert.equal(r.since, 0, `s ${r.s}`);
        assert.equal(r.change, null, `s ${r.s}`);
    }
    assert.equal(at(rows, 50).owner, 'Ann');
    assert.equal(at(rows, 50).v.elapsedS, 50);
    assert.ok(rows.every(r => r.s < 3 || r.owner === 'Ann'));
});

test('start: a roll-off after the pen sets plan #1 with the start bonus; nothing changes during the lock', () => {
    // Me = Cleo. The pen until 120 (all within 2 m, standing); Ann leads 120-129, Ben from 130.
    const rows = ride(s => ({order: s < 130 ? range(6) : [1, 0, 2, 3, 4, 5], me: {speed: s < 120 ? 0 : 42}}),
                      {selfIdx: 2, dur: 185});
    assert.ok(rows.filter(r => r.s < 120).every(r => r.owner === null && r.reason === 'still'));
    const r = at(rows, 120);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.since, 120);
    assert.deepEqual(r.st.front.bonus, {id: ID.Ann, since: T0 + 120000, s: 30});
    assert.equal(r.change, 'start');
    assert.equal(r.st.locked, true);
    assert.equal(at(rows, 122).st.startFound, false);
    assert.equal(at(rows, 123).st.startFound, true);
    assert.equal(at(rows, 130).v.pullS, 60);
    // Ben in front from 130 for 50 s: nothing changes during the lock.
    for (const x of rows.filter(x => x.s > 120 && x.s < 180)) {
        assert.equal(x.owner, 'Ann', `s ${x.s}`);
        assert.equal(x.since, 120, `s ${x.s}`);
        assert.equal(x.change, null, `s ${x.s}`);
        assert.equal(x.st.locked, true, `s ${x.s}`);
    }
    assert.equal(at(rows, 180).st.locked, false);
});

test('start: the front rider is followed during the lock, so the owner after it has his real since', () => {
    // Me = Cleo, plans of 20 s. The pen until 120; Ann leads 120-154, Ben from 155 (inside the lock).
    const rows = ride(s => ({order: s < 155 ? range(6) : [1, 0, 2, 3, 4, 5], me: {speed: s < 120 ? 0 : 42}}),
                      {plan: mkPlan(6, {pullS: 20}), selfIdx: 2, dur: 200});
    assert.equal(at(rows, 179).st.locked, true);
    assert.equal(at(rows, 179).owner, 'Ann');
    assert.deepEqual(at(rows, 179).st.fr, {id: ID.Ben, since: T0 + 155000});
    // His 3 s hold counts only from the lock's end (180); his clock from 155.
    assert.equal(at(rows, 180).st.locked, false);
    assert.equal(at(rows, 182).owner, 'Ann');
    const r = at(rows, 183);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 155, 'next']);
    assert.equal(at(rows, 190).v.elapsedS, 35);
});

test('start with signals: the fallback counts from the end of the lock, his clock from 155', () => {
    // Me = Cleo. The pen until 120, Ann leads from 120 (owner, lock until 180). Ben, the plan's next, comes
    // beside her at 155 (inside the lock) and stays in the draft while Ann rides in the wind: no signal agrees.
    const script = s => ({order: s < 155 ? range(6) : [1, 0, 2, 3, 4, 5], me: {speed: s < 120 ? 0 : 42},
                          draft: {0: 0}});
    const unlock = 180;
    const rows = ride(script, {selfIdx: 2, dur: unlock + fbS(true) + 20, signals: true});
    assert.equal(at(rows, unlock - 1).st.locked, true);
    assert.equal(at(rows, unlock).st.locked, false);
    assert.deepEqual(at(rows, 179).st.fr, {id: ID.Ben, since: T0 + 155000});
    // Inside the lock and the fallback after it (not from 155: that would be a change at 167).
    const go = unlock + fbS(true);
    for (let s = 155; s < go; s++) {
        assert.equal(at(rows, s).owner, 'Ann', `s ${s}`);
        assert.equal(at(rows, s).change, null, `s ${s}`);
    }
    const r = at(rows, go);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 155, 'next']);
});

test('start: time in the lock does not count toward the 3 s and 20 s holds', () => {
    // Me = Finn. The pen until 120 (lock until 180). Dan (not the next) leads 150-184, Ann back from 185:
    // Dan never owns, nobody sits out. Ben (the next) pokes ahead 172-181, Ann back from 182: no change.
    const lead = fronts => s => ({order: line(fronts)(s).order, me: {speed: s < 120 ? 0 : 42}});
    const dan = ride(lead([[0, 0], [3, 150], [0, 185]]), {dur: 230});
    for (const x of dan.filter(x => x.s >= 120)) {
        assert.equal(x.owner, 'Ann', `s ${x.s}`);
        assert.deepEqual(x.st.out, {}, `s ${x.s}`);
    }
    const ben = ride(lead([[0, 0], [1, 172], [0, 182]]), {dur: 230});
    assert.ok(ben.filter(x => x.s >= 120).every(x => x.owner === 'Ann' && x.since === 120));
});

test('still: standing resets the owner, sit-outs and the display', () => {
    // Me = Finn. Ann owns with Ben sitting out, a return pending, the display on; I stop at 10.
    const init = () => ({...T.initialTurns(), front: {...T.initialTurns().front, puller: ID.Ann, since: T0},
                         fr: {id: ID.Ann, since: T0}, out: {[ID.Ben]: true},
                         prev: {id: ID.Dan, since: T0, skipped: [ID.Ben]}, disp: {at: T0, why: 'gap', pend: null},
                         careful: true, check: {n: 0, bad: false}, soft: {id: ID.Ben, since: T0, v: true}});
    const rows = ride(s => ({order: [0, 2, 3, 4, 5, 1], me: {speed: s >= 10 && s < 20 ? 0 : 45}}), {init, dur: 30});
    assert.equal(at(rows, 14).owner, 'Ann');
    assert.deepEqual(at(rows, 14).st.out, {[ID.Ben]: true});
    const r = at(rows, 15);    // STOP_MS with a rotation running
    assert.equal(r.reason, 'still');
    assert.equal(r.owner, null);
    assert.equal(r.since, null);
    assert.deepEqual(r.st.out, {});
    assert.deepEqual(r.st.fr, {id: null, since: null});
    for (const k of ['prev', 'disp', 'check', 'soft', 'cut', 'change']) {
        assert.equal(r.st[k], null, k);
    }
    assert.equal(r.st.careful, false);
    assert.deepEqual(r.st.hanging, []);
    // Rolling on: the front rider gets a fresh clock (not the stop), and no start lock (no pen).
    assert.equal(at(rows, 22).owner, null);
    assert.equal(at(rows, 23).owner, 'Ann');
    assert.equal(at(rows, 23).since, 20);
    assert.equal(at(rows, 23).change, 'first');
    assert.equal(at(rows, 23).st.locked, false);
});


// ---------- status and plan changes ----------

test('turnsStatus: never \'chaos\'; \'nofront\' before an owner', () => {
    const rows = ride(line([[0, 0], [1, 40], [0, 80], [1, 130], [0, 170], [3, 200], [0, 240], [2, 300]]),
                      {dur: 340});
    const kinds = new Set(rows.map(r => r.change).filter(Boolean));
    assert.ok(kinds.has('back') && kinds.has('skip'), [...kinds].join());
    assert.deepEqual([...new Set(rows.map(r => r.reason))], ['nofront', null]);
    assert.ok(rows.filter(r => r.s < 3).every(r => r.reason === 'nofront' && r.v === null));
    assert.deepEqual(T.turnsStatus(T.initialTurns(), {now: T0, plan: mkPlan(), selfId: ID.Finn, live: true}),
                     {view: null, reason: 'alone'});
});

test('carryTurns: keeps the owner and his since when he is in the new plan, else starts over keeping the start', () => {
    const base = T.initialTurns();
    const st = {...base, front: {...base.front, puller: ID.Ann, since: T0, pending: {id: ID.Finn, at: T0},
                                 ignore: {id: ID.Finn, at: T0}},
                out: {[ID.Ben]: true, [ID.Finn]: true}, hanging: [ID.Eve, ID.Finn],
                prev: {id: ID.Finn, since: T0, skipped: [ID.Ben]}, seen: {[ID.Ann]: T0, [ID.Finn]: T0},
                present: [ID.Ann, ID.Finn], line: [ID.Ann, ID.Finn], disp: {at: T0, why: 'gap', pend: {id: ID.Finn, since: T0}},
                climb: {...initialClimb(), climbing: true, since: T0}, hill: {mode: 'pause', descent: false},
                rolledAt: T0, startAt: T0};
    const five = {...mkPlan(), riders: mkPlan().riders.slice(0, 5)};
    const c = T.carryTurns(st, five);
    assert.equal(c.front.puller, ID.Ann);
    assert.equal(c.front.since, T0);
    assert.equal(c.front.pending, null);
    assert.equal(c.front.ignore, null);
    assert.deepEqual(c.out, {[ID.Ben]: true});
    assert.deepEqual(c.hanging, [ID.Eve]);
    assert.equal(c.prev, null);
    assert.deepEqual(c.seen, {[ID.Ann]: T0});
    assert.deepEqual(c.present, [ID.Ann]);
    assert.deepEqual(c.line, [ID.Ann]);
    assert.deepEqual(c.disp, {at: T0, why: 'gap', pend: null});
    assert.equal(c.climb, st.climb);
    // A last owner still in the plan is kept, without the riders who left.
    const p = T.carryTurns({...st, prev: {id: ID.Ben, since: T0, skipped: [ID.Cleo, ID.Finn]}}, five).prev;
    assert.deepEqual(p, {id: ID.Ben, since: T0, skipped: [ID.Cleo]});
    // The owner left the plan (or no plan): start over, keeping the climb, the hill and the start.
    const fresh = {...T.initialTurns(), climb: st.climb, hill: st.hill, rolledAt: T0, startAt: T0};
    assert.deepEqual(T.carryTurns(st, {...mkPlan(), riders: mkPlan().riders.slice(1)}), fresh);
    assert.deepEqual(T.carryTurns(st, null), fresh);
});

test('clearMs: half the plan pull, at least 20 s; 20 s for a rider not in the plan', () => {
    assert.equal(T.clearMs(mkPlan(), ID.Ann), 20000);
    assert.equal(T.clearMs(mkPlan(6, {pullS: 60}), ID.Ann), 30000);
    assert.equal(T.clearMs(mkPlan(), '999'), 20000);
});


// ---------- table and det ----------

// A hand-made state: the owner, who is in the group, who hangs and who sits out.
const tableState = ({owner = null, present = Object.values(ID), hanging = [], out = {}, cut = null} = {}) =>
    ({...T.initialTurns(), front: {...T.initialTurns().front, puller: owner}, present, hanging, out, cut});
const view = rows => rows.map(r => `${r.number}${r.rider.name[0]}${r.pulling ? '*' : ''}:${r.state}${r.gapM !== null ? '@' + r.gapM : ''}`);

test('turnTable: plan order from the owner; out and hanging riders in their slots with their state; the first hanging row has the gap metres; gone last', () => {
    const plan = mkPlan();
    // Cleo owns; Dan and Eve hang 14 m back (Eve is also gone: gone wins), Ben sits out, Finn is away.
    const st = tableState({owner: ID.Cleo, present: [ID.Ann, ID.Ben, ID.Cleo, ID.Dan], hanging: [ID.Dan, ID.Eve],
                           out: {[ID.Ben]: true}, cut: {id: ID.Dan, m: 14}});
    const rows = T.turnTable(plan, {st, started: true});
    assert.deepEqual(view(rows), ['3C*:line', '4D:hanging@14', '1A:line', '2B:out', '5E:gone', '6F:gone']);
    assert.deepEqual(rows.map(r => r.present), [true, true, true, true, false, false]);
    assert.deepEqual(rows.map(r => r.rider), [2, 3, 0, 1, 4, 5].map(i => plan.riders[i]));
    // The gap sits on the first hanging row in table order, whichever rider that is.
    const st2 = tableState({owner: ID.Dan, hanging: [ID.Ann, ID.Eve], cut: {id: ID.Eve, m: 22}});
    assert.deepEqual(view(T.turnTable(plan, {st: st2, started: true})),
                     ['4D*:line', '5E:hanging@22', '6F:line', '1A:hanging', '2B:line', '3C:line']);
    // No gap state: the hanging row has none. The owner is never gone, nor does he hang as 'gone'.
    const st3 = tableState({owner: ID.Eve, present: [ID.Ann], hanging: [ID.Ann]});
    assert.deepEqual(view(T.turnTable(plan, {st: st3, started: true})),
                     ['5E*:line', '1A:hanging', '2B:gone', '3C:gone', '4D:gone', '6F:gone']);
    // Without an owner the table starts at #1, gone riders still last in plan order.
    const st4 = tableState({present: [ID.Ben, ID.Dan]});
    assert.deepEqual(view(T.turnTable(plan, {st: st4, started: true})),
                     ['2B:line', '4D:line', '1A:gone', '3C:gone', '5E:gone', '6F:gone']);
});

test('turnTable: a hanging owner keeps the clock row, so the gap goes to the next hanging rider', () => {
    const plan = mkPlan();
    // Cleo owns and is cut off behind the gap herself (she fell back); Eve hangs too. Row 0 shows her
    // clock in the windows, so the gap metres sit on Eve's row, the first hanging row after her.
    const st = tableState({owner: ID.Cleo, hanging: [ID.Cleo, ID.Eve], cut: {id: ID.Cleo, m: 17}});
    assert.deepEqual(view(T.turnTable(plan, {st, started: true})),
                     ['3C*:hanging', '4D:line', '5E:hanging@17', '6F:line', '1A:line', '2B:line']);
    // Only the owner hangs: no row carries the gap (the gap warning shows it).
    const st2 = tableState({owner: ID.Cleo, hanging: [ID.Cleo], cut: {id: ID.Cleo, m: 17}});
    assert.ok(T.turnTable(plan, {st: st2, started: true}).every(r => r.gapM === null));
});

test('turnTable: my own row is never gone, also without me in present (my data stopped)', () => {
    const plan = mkPlan();
    // Finn (me) is not in present: without selfId he would be gone, with it he stays in the line.
    const st = tableState({owner: ID.Ann, present: [ID.Ann, ID.Ben, ID.Cleo]});
    assert.deepEqual(view(T.turnTable(plan, {st, started: true})),
                     ['1A*:line', '2B:line', '3C:line', '4D:gone', '5E:gone', '6F:gone']);
    assert.deepEqual(view(T.turnTable(plan, {st, started: true, selfId: ID.Finn})),
                     ['1A*:line', '2B:line', '3C:line', '6F:line', '4D:gone', '5E:gone']);
});

test('turnTable: before the start everyone is in the line', () => {
    const plan = mkPlan();
    const st = tableState({owner: ID.Cleo, present: [ID.Ann], hanging: [ID.Dan], out: {[ID.Ben]: true},
                           cut: {id: ID.Dan, m: 14}});
    const rows = T.turnTable(plan, {st, started: false});
    assert.deepEqual(view(rows), ['3C*:line', '4D:line', '5E:line', '6F:line', '1A:line', '2B:line']);
    assert.ok(rows.every(r => r.present && r.gapM === null));
    assert.deepEqual(T.turnTable(null, {st, started: true}), []);
    // ... also with road groups and finished riders in the state: before the start they do not count.
    const gst = {...st, groups: {...st.groups, groups: [{ids: [ID.Ann], ghost: []}, {ids: [ID.Dan], ghost: []}], ref: 0,
                                 finished: [ID.Eve], gaps: {1: {m: 50, s: 5, ahead: false}}}};
    const grows = T.turnTable(plan, {st: gst, started: false});
    assert.deepEqual(view(grows), ['3C*:line', '4D:line', '5E:line', '6F:line', '1A:line', '2B:line']);
    assert.ok(grows.every(r => r.group === null && !r.groupFirst && r.ref && r.gap === null && !r.finished && !r.ghost));
});

// Road groups (spec 2026-11-27 road groups, Goal 4, layout B). A state with the groups as groups.mjs leaves them.
const BIG = ['Ann', 'Ben', 'Cleo', 'Dan', 'Eve', 'Finn', 'Gus', 'Hal', 'Ida', 'Jon', 'Kim', 'Lou'];
const bigPlan = () => ({sig: 'TURNS12', bench: [],
                        riders: BIG.map((name, k) => ({id: String(201 + k), name, pullS: 30, watts: 300, weight: 70}))});
const P = k => String(200 + k);    // plan position k -> id
const groupState = ({owner = null, groups, ref, gaps = {}, finished = [], done = false, present = null,
                     hanging = [], out = {}, cut = null}) => {
    const st = tableState({owner, hanging, out, cut,
                           present: present ?? (ref === null ? [] : groups[ref].ids.filter(id => !groups[ref].ghost.includes(id)))});
    return {...st, groups: {...st.groups, groups, ref, gaps, finished, done}};
};
const gview = rows => rows.map(r => `${r.number}${r.pulling ? '*' : ''}:${r.state}` + (r.group === null ? '' : `/g${r.group}`) +
    (r.groupFirst ? '|' : '') + (r.ref ? '' : '~') + (r.ghost ? '?' : '') + (r.finished ? '!' : '') +
    (r.gap ? `${r.gap.ahead ? '-' : '+'}${r.gap.m}m${r.gap.s ?? ''}s` : '') + (r.gapM !== null ? '@' + r.gapM : ''));

test('turnTable: table groups in road order (F22 shape): the reference group from its puller, every other group dim in plan order with its gap', () => {
    const plan = bigPlan();
    // km 93.1 of the F22 end: #4 pulls the reference group of six; #5 alone 96 m behind it, me (#10) with #3, then #8,
    // then #7; #9 never seen.
    const st = groupState({owner: P(4), ref: 0,
                           groups: [{ids: [P(4), P(6), P(1), P(11), P(2), P(12)], ghost: []}, {ids: [P(5)], ghost: []},
                                    {ids: [P(10), P(3)], ghost: []}, {ids: [P(8)], ghost: []}, {ids: [P(7)], ghost: []}],
                           gaps: {1: {m: 62, s: 6, ahead: false}, 2: {m: 96, s: 7, ahead: false},
                                  3: {m: 410, s: 40, ahead: false}, 4: {m: 900, s: null, ahead: false}}});
    const rows = T.turnTable(plan, {st, started: true, selfId: P(10)});
    assert.deepEqual(gview(rows), ['4*:line/g0', '6:line/g0', '11:line/g0', '12:line/g0', '1:line/g0', '2:line/g0',
                                   '5:group/g1|~+62m6s', '3:group/g2|~+96m7s', '10:group/g2~', '8:group/g3|~+410m40s',
                                   '7:group/g4|~+900ms', '9:gone~']);
    // One row per plan rider, every rider once.
    assert.equal(rows.length, 12);
    assert.deepEqual(new Set(rows.map(r => r.rider.id)).size, 12);
    // Only the reference group is in the rotation: no other row is ref or present.
    assert.ok(rows.slice(6).every(r => r.ref === false && r.present === false));
    assert.ok(rows.slice(0, 6).every(r => r.ref === true && r.present === true && r.gap === null && !r.groupFirst));
});

test('turnTable: group ahead of the reference group: the leading pair first, its first row with the lead (ahead)', () => {
    const plan = mkPlan();
    // The front split 2+2: Ann and Ben 40 m clear; the time rider (4th, Dan) rides with Cleo, Eve and me (Finn).
    const st = groupState({owner: ID.Cleo, ref: 1,
                           groups: [{ids: [ID.Ben, ID.Ann], ghost: []}, {ids: [ID.Cleo, ID.Dan, ID.Eve, ID.Finn], ghost: []}],
                           gaps: {0: {m: 40, s: 4, ahead: true}}});
    const rows = T.turnTable(plan, {st, started: true, selfId: ID.Finn});
    assert.deepEqual(gview(rows), ['1:group/g0~-40m4s', '2:group/g0~', '3*:line/g1|', '4:line/g1', '5:line/g1', '6:line/g1']);
    assert.equal(rows[0].gap.ahead, true);
});

test('turnTable: finished block first, in finish order, then a line above the groups', () => {
    const plan = mkPlan();
    // Ben then Ann are past the line; the other four ride on (the time rider, 4th of the team, is still on the road).
    const st = groupState({owner: ID.Dan, ref: 0, finished: [ID.Ben, ID.Ann],
                           groups: [{ids: [ID.Dan, ID.Cleo, ID.Eve, ID.Finn], ghost: []}]});
    const rows = T.turnTable(plan, {st, started: true, selfId: ID.Finn});
    assert.deepEqual(gview(rows), ['2:finished~!', '1:finished~!', '4*:line/g0|', '5:line/g0', '6:line/g0', '3:line/g0']);
    assert.ok(rows.slice(0, 2).every(r => r.finished === true && r.group === null && r.gap === null));
    // The team's time is set (done): no reference group, groups in road order after the finished, no gaps.
    const done = groupState({owner: ID.Eve, ref: null, done: true, finished: [ID.Ben, ID.Ann, ID.Dan, ID.Cleo],
                             groups: [{ids: [ID.Eve], ghost: []}, {ids: [ID.Finn], ghost: []}]});
    assert.deepEqual(gview(T.turnTable(plan, {st: done, started: true, selfId: ID.Finn})),
                     ['2:finished~!', '1:finished~!', '4:finished~!', '3:finished~!', '5:group/g0|~', '6:group/g1|~']);
    // ... and the riders still on the road show no plan pull any more (no rotation to call); before that they do.
    assert.deepEqual(T.turnTable(plan, {st: done, started: true, selfId: ID.Finn}).map(r => r.pull),
                     [false, false, false, false, false, false]);
    assert.ok(rows.every(r => r.pull === !r.finished));
});

test('turnTable: bold (pulling) only in the reference group: an owner left in another group is not the front', () => {
    const plan = mkPlan();
    // Frozen on the hill: Ann still owns, but rides 50 m ahead in a group of her own; the reference group is behind.
    const st = groupState({owner: ID.Ann, ref: 1, groups: [{ids: [ID.Ann], ghost: []},
                                                         {ids: [ID.Ben, ID.Cleo, ID.Dan, ID.Eve, ID.Finn], ghost: []}],
                           gaps: {0: {m: 50, s: 5, ahead: true}}});
    const rows = T.turnTable(plan, {st, started: true, selfId: ID.Finn});
    assert.deepEqual(gview(rows), ['1:group/g0~-50m5s', '2:line/g1|', '3:line/g1', '4:line/g1', '5:line/g1', '6:line/g1']);
    assert.ok(rows.every(r => r.pulling === false));
    // Without groups the owner keeps his bold row as today.
    assert.equal(T.turnTable(plan, {st: tableState({owner: ID.Ann}), started: true})[0].pulling, true);
});

test('turnTable: me in no group with no reference group (team time set, my data gone): a row of my own below a line', () => {
    const plan = mkPlan();
    const st = groupState({owner: null, ref: null, done: true, finished: [ID.Ann, ID.Ben, ID.Cleo, ID.Dan],
                           groups: [{ids: [ID.Eve], ghost: []}]});
    const rows = T.turnTable(plan, {st, started: true, selfId: ID.Finn});
    assert.deepEqual(gview(rows), ['1:finished~!', '2:finished~!', '3:finished~!', '4:finished~!', '5:group/g0|~', '6:line|~']);
    assert.equal(rows.at(-1).pull, false);
    // With a reference group I keep my slot in it (my row is never gone), no line of my own.
    const st2 = groupState({owner: ID.Ann, ref: 0, groups: [{ids: [ID.Ann, ID.Ben, ID.Cleo, ID.Dan], ghost: []},
                                                          {ids: [ID.Eve], ghost: []}], gaps: {1: {m: 80, s: 8, ahead: false}}});
    assert.deepEqual(gview(T.turnTable(plan, {st: st2, started: true, selfId: ID.Finn})),
                     ['1*:line/g0', '2:line/g0', '3:line/g0', '4:line/g0', '6:line/g0', '5:group/g1|~+80m8s']);
});

test('turnsStatus table: the reference group\'s rotation also while I am outside it; the windows keep \'outside\'', () => {
    // I (Finn) ride 200 m behind the other five; Ann leads them from the start.
    const rows = ride(() => ({extra: [0, 1, 2, 3, 4].map((idx, j) => ({idx, dx: 200 - 2 * j}))}), {dur: 12});
    const st = at(rows, 11).st;
    assert.equal(st.groups.outside, true);
    assert.equal(at(rows, 11).reason, 'outside');
    const now = T0 + 11 * 1000;
    const plan = mkPlan();
    assert.deepEqual(T.turnsStatus(st, {now, plan, selfId: ID.Finn, live: true}), {view: null, reason: 'outside'});
    const t = T.turnsStatus(st, {now, plan, selfId: ID.Finn, live: true, table: true});
    assert.equal(t.reason, null);
    assert.equal(t.view.puller.id, ID.Ann);
    assert.ok(t.view.remainingS > 0);
    // In the reference group the table's status is the windows' one.
    const inside = ride(line([[0, 0]]), {dur: 12});
    const s2 = at(inside, 11).st;
    assert.deepEqual(T.turnsStatus(s2, {now, plan, selfId: ID.Finn, live: true, table: true}),
                     T.turnsStatus(s2, {now, plan, selfId: ID.Finn, live: true}));
});

test('turnTable: no data last as gone; ghosts dim in their group\'s place', () => {
    const plan = mkPlan();
    // Cleo was never seen. Dan's data stopped 10 s ago (a fresh ghost in the reference group, in the rotation),
    // Ben's long ago (a stale ghost: out of the rotation, still in his slot); Eve's in the group behind.
    const st = groupState({owner: ID.Ann, ref: 0, present: [ID.Ann, ID.Dan, ID.Finn],
                           groups: [{ids: [ID.Ann, ID.Dan, ID.Ben, ID.Finn], ghost: [ID.Dan, ID.Ben]},
                                    {ids: [ID.Eve], ghost: [ID.Eve]}],
                           gaps: {1: {m: 120, s: 11, ahead: false}}});
    const rows = T.turnTable(plan, {st, started: true, selfId: ID.Finn});
    assert.deepEqual(gview(rows), ['1*:line/g0', '2:gone/g0?', '4:line/g0?', '6:line/g0', '5:group/g1|~?+120m11s', '3:gone~']);
    assert.equal(rows.at(-1).state, 'gone');
    // The first hanging row of the reference group keeps the gap metres; hanging and out stay in their slots.
    const st2 = groupState({owner: ID.Ann, ref: 0, hanging: [ID.Dan], out: {[ID.Ben]: true}, cut: {id: ID.Dan, m: 18},
                            groups: [{ids: [ID.Ann, ID.Ben, ID.Cleo, ID.Dan, ID.Finn], ghost: []}, {ids: [ID.Eve], ghost: []}],
                            gaps: {1: {m: 60, s: 6, ahead: false}}});
    assert.deepEqual(gview(T.turnTable(plan, {st: st2, started: true, selfId: ID.Finn})),
                     ['1*:line/g0', '2:out/g0', '3:line/g0', '4:hanging/g0@18', '6:line/g0', '5:group/g1|~+60m6s']);
});

test('turnTable: from the turn engine: a pair 200 m behind (held from the first step: a cold start) is a group of its own with its gap', () => {
    // Ann, Ben, Cleo and me (Finn) in the line; Dan and Eve 200 m behind (the time rider is the 4th: me, in front).
    const rows = ride(() => ({order: [0, 1, 2, 5], extra: [{idx: 3, dx: -200}, {idx: 4, dx: -202}]}), {dur: 45});
    const st = at(rows, 44).st;
    assert.equal(st.groups.groups.length, 2);
    const table = T.turnTable(mkPlan(), {st, started: true, selfId: ID.Finn});
    const g = table.find(r => r.groupFirst);
    assert.equal(g.rider.id, ID.Dan);
    assert.equal(g.gap.ahead, false);
    assert.equal(g.gap.m, 200);
    assert.deepEqual(table.map(r => [r.rider.name, r.ref]),
                     [['Ann', true], ['Ben', true], ['Cleo', true], ['Finn', true], ['Dan', false], ['Eve', false]]);
});

test('tableStarted: the owner, or the road in pieces mid-ride; never standing still', () => {
    const st = T.initialTurns();
    assert.equal(T.tableStarted(st, {reason: 'nofront'}), false);
    assert.equal(T.tableStarted({...st, front: {...st.front, puller: ID.Ann}}, {reason: null}), true);
    assert.equal(T.tableStarted({...st, front: {...st.front, puller: ID.Ann}}, {reason: 'still'}), false);
    // Everyone alone (a reference group of one, no owner): the groups still show.
    const alone = {...st, groups: {...st.groups, groups: [{ids: [ID.Ann], ghost: []}, {ids: [ID.Ben], ghost: []}], ref: 0}};
    assert.equal(T.tableStarted(alone, {reason: 'nofront'}), true);
    assert.equal(T.tableStarted(alone, {reason: 'still'}), false);
    const fin = {...st, groups: {...st.groups, groups: [{ids: [ID.Ann], ghost: []}], finished: [ID.Ben], ref: 0}};
    assert.equal(T.tableStarted(fin, {reason: 'nofront'}), true);
    // One group without an owner (the start, a regroup): the plan as before the start.
    const one = {...st, groups: {...st.groups, groups: [{ids: [ID.Ann, ID.Ben], ghost: []}], ref: 0}};
    assert.equal(T.tableStarted(one, {reason: 'nofront'}), false);
});

test('turnDet: the change only in its step; disp with its trigger; hanging and out', () => {
    const rows = ride(line([[0, 0], [1, 40]]), {dur: 50});
    assert.deepEqual(T.turnDet(at(rows, 43).st).change, {kind: 'next', via: 'rule', from: ID.Ann, to: ID.Ben});
    assert.equal(T.turnDet(at(rows, 44).st).change, null);
    assert.equal(T.turnDet(at(rows, 3).st).change.kind, 'first');
    assert.deepEqual(T.turnDet(at(rows, 3).st).change, {kind: 'first', from: null, to: ID.Ann});
    // disp keeps its trigger and time, not its pending end; hanging and out are copies.
    // On the hill (a real one): no quiet mark.
    const st = {...T.initialTurns(), disp: {at: T0, why: 'gap', pend: {id: ID.Ben, since: T0}},
                hanging: [ID.Dan, ID.Eve], out: {[ID.Ben]: true, [ID.Cleo]: true}, hill: {mode: 'pause', descent: false}};
    const d = T.turnDet(st);
    assert.deepEqual(d, {change: null, disp: {why: 'gap', at: T0}, hanging: [ID.Dan, ID.Eve], out: [ID.Ben, ID.Cleo],
                         line: {out: [ID.Dan, ID.Eve], id: null}});
    d.hanging.push('x');
    assert.deepEqual(st.hanging, [ID.Dan, ID.Eve]);
    // After it (no hill, or a roller), the display still on: quiet.
    for (const mode of [null, 'flag']) {
        assert.deepEqual(T.turnDet({...st, hill: {mode, descent: false}}).disp, {why: 'gap', at: T0, quiet: true}, String(mode));
    }
    assert.deepEqual(T.turnDet(T.initialTurns()), {change: null, disp: null, hanging: [], out: [], line: {out: [], id: null}});
});

// ---------- live terrain and the change rate ----------

// The pen until 40 (standing, START_PEN_MS), then riding; Ann in front from the start. `up` = [a, b):
// my grade `grade` % and (with `draft`) the group's draft 5 there; my altitude `alt(s)` when given.
const PEN_S = 40;
const hillRide = ({up = [150, 400], grade = 6, draft = true, alt, fronts = [[0, 0]]} = {}) => s => {
    const on = s >= up[0] && s < up[1];
    const sc = line(fronts)(s);
    return {...sc, me: {speed: s < PEN_S ? 0 : 42, grade: on ? grade : 0, ...(on && draft ? {draft: 5} : {}),
                        ...(alt ? {altitude: alt(s)} : {})},
            draft: on && draft ? Object.fromEntries(range(6).map(i => [i, 5])) : {}};
};
const hillOf = r => r.st.hill.mode;

test('terrainMode \'profile\' (and hillEnd false) equals the harness default over a ride with a pen, a hill and a rise', () => {
    // A profile hill 150-300 (Dan in front on it: the display), the live grade 5 % 400-460, draft low there.
    const script = s => ({...hillRide({up: [400, 460], grade: 5, fronts: [[0, 0], [1, 120], [3, 160], [4, 330]]})(s)});
    const opts = {dur: 520, terrain: s => (s >= 150 && s < 300 ? {hill: {kind: 'climb', roller: false}} : undefined)};
    const base = ride(script, opts);
    assert.ok(base.some(r => r.st.disp?.why === 'front') && base.some(r => hillOf(r) === 'flag'));
    assert.deepEqual(ride(script, {...opts, terrainMode: 'profile'}), base);
    assert.deepEqual(ride(script, {...opts, terrainMode: 'profile', hillEnd: false}), base);
    assert.ok(base.every(r => r.st.live === null && T.terrainDet(r.st) === null));
});

test('terrainMode \'live\': a hill from my grade and the group\'s draft, without any terrain input', () => {
    const rows = ride(hillRide(), {dur: 430, terrainMode: 'live'});
    // Grade and draft on from 150: the score reaches SCORE_IN at 150 + SCORE_IN - 1 (the start); a roller
    // until ROLLER_S later.
    const start = 150 + SCORE_IN - 1;
    assert.equal(hillOf(at(rows, start - 1)), null);
    assert.deepEqual(at(rows, start - 1).st.live.out.det.score, [SCORE_IN - 1, 0]);
    assert.deepEqual(at(rows, start).st.hill, {mode: 'flag', descent: false});
    assert.equal(hillOf(at(rows, start + ROLLER_S - 1)), 'flag');
    assert.deepEqual(at(rows, start + ROLLER_S).st.hill, {mode: 'pause', descent: false});
    // The grade-only core is still computed.
    assert.equal(at(rows, 200).st.climb.climbing, true);
    // After the hill the score falls one a sample from SCORE_MAX: flat again at 400 + SCORE_MAX - 1.
    assert.equal(hillOf(at(rows, 400 + SCORE_MAX - 2)), 'pause');
    assert.equal(hillOf(at(rows, 400 + SCORE_MAX - 1)), null);
    assert.deepEqual(T.terrainDet(at(rows, 300).st),
                     {mode: 'pause', descent: false, score: [SCORE_MAX, 0], ind: [[true, false, true], [false, false, false]]});
    // My altitude: 15 m gained from the start sample makes it real earlier (1 m a second from 150).
    const alt = ride(hillRide({alt: s => 100 + Math.max(0, s - 150)}), {dur: 200, terrainMode: 'live'});
    assert.ok(ROLLER_GAIN_M < ROLLER_S);
    assert.equal(hillOf(at(alt, start + ROLLER_GAIN_M - 1)), 'flag');
    assert.equal(hillOf(at(alt, start + ROLLER_GAIN_M)), 'pause');
});

test('terrainMode \'live\': the grade alone is no hill, and the profile\'s own hill is ignored', () => {
    // My grade 6 % without the group's draft: the old core (default) climbs, the live terrain does not.
    const script = hillRide({draft: false});
    assert.ok(ride(script, {dur: 300}).some(r => hillOf(r) === 'pause'));
    const live = ride(script, {dur: 300, terrainMode: 'live'});
    assert.ok(live.every(r => hillOf(r) === null && r.st.disp === null));
    // The flat with a profile hill 150-300 (a climb, then a descent): no hill live.
    for (const kind of ['climb', 'descent']) {
        const rows = ride(hillRide({up: [0, 0]}), {dur: 320, terrainMode: 'live', terrain: hills([[150, 300]], kind)});
        assert.ok(rows.every(r => hillOf(r) === null), kind);
    }
});

test('terrainMode \'live\': the hill ahead (terrain.ahead) halves SCORE_IN', () => {
    const ahead = inM => () => ({hill: null, ahead: {kind: 'climb', inM}});
    const half = Math.ceil(SCORE_IN / 2);
    const near = ride(hillRide(), {dur: 200, terrainMode: 'live', terrain: ahead(150)});
    assert.equal(hillOf(at(near, 150 + half - 2)), null);
    assert.equal(hillOf(at(near, 150 + half - 1)), 'flag');
    const far = ride(hillRide(), {dur: 200, terrainMode: 'live', terrain: ahead(250)});
    assert.equal(hillOf(at(far, 150 + SCORE_IN - 2)), null);
    assert.equal(hillOf(at(far, 150 + SCORE_IN - 1)), 'flag');
});

test('terrainMode \'live\': fed while riding, also mid-race; standing still moves no score; MAX_GRADE; the start lock', () => {
    // A window opened mid-race (no pen, no roll-off): the climb is found as usual.
    const mid = ride(s => ({...hillRide()(s), me: {...hillRide()(s).me, speed: 42}}), {dur: 200, terrainMode: 'live'});
    assert.ok(mid.every(r => r.st.rolledAt === null));
    assert.equal(hillOf(at(mid, 150 + SCORE_IN - 2)), null);
    assert.equal(hillOf(at(mid, 150 + SCORE_IN - 1)), 'flag');
    // Grade and draft from the pen on: standing still moves no score, the first sample is the roll-off's.
    const pen = ride(hillRide({up: [0, 400]}), {dur: 160, terrainMode: 'live'});
    assert.ok(pen.filter(r => r.s < PEN_S).every(r => r.st.still.still && r.st.live.t === null));
    assert.deepEqual(at(pen, PEN_S - 1).st.live.out.det.score, [0, 0]);
    assert.equal(at(pen, PEN_S).st.rolledAt, T0 + PEN_S * 1000);
    assert.deepEqual(at(pen, PEN_S).st.live.out.det.score, [1, 0]);
    // The live hill starts at PEN_S + SCORE_IN - 1 and is real ROLLER_S later, inside the start lock
    // (until 100): no hill there.
    const liveAt = PEN_S + SCORE_IN - 1;
    assert.ok(liveAt + ROLLER_S < 100);
    assert.equal(at(pen, liveAt - 1).st.live.out.hill.mode, null);
    assert.equal(at(pen, liveAt).st.live.out.hill.mode, 'flag');
    assert.equal(at(pen, liveAt + ROLLER_S).st.live.out.hill.mode, 'pause');
    assert.ok(pen.filter(r => r.s < 100).every(r => hillOf(r) === null));
    assert.equal(hillOf(at(pen, 100)), 'pause');
    // 40 % (over MAX_GRADE, a bad sample) with the draft: only the draft counts, no hill.
    const steep = ride(hillRide({grade: 40}), {dur: 300, terrainMode: 'live'});
    assert.ok(steep.every(r => hillOf(r) === null));
    assert.deepEqual(at(steep, 200).st.live.out.det.ind[0], [false, false, true]);
});

test('terrainMode \'live\': the live state starts clean at the roll-off; a warm-up before the race is no speed reference', () => {
    // 300 s of solo warm-up at 30 km/h, the pen (standing) until 340, then racing at 45 km/h on the flat
    // with a short dip (grade -4 %, 12 s) 360-372. Without the reset the warm-up fills the speed reference:
    // 45 / 30 = 1.5 keeps the descent speed indicator on and the dip latches a descent for the whole race.
    const RACE_S = 340;
    const script = s => {
        if (s < 300) {
            return {order: [], me: {speed: 30}};
        }
        const dip = s >= 360 && s < 372;
        return {...line([[0, 0]])(s), me: {speed: s < RACE_S ? 0 : 45, grade: dip ? -4 : 0}};
    };
    const rows = ride(script, {dur: 700, terrainMode: 'live'});
    assert.equal(at(rows, RACE_S).st.rolledAt, T0 + RACE_S * 1000);
    // The warm-up did feed the state before the roll-off, and the roll-off's own sample starts it clean.
    assert.ok(at(rows, 299).st.live.ref.length >= 60);
    assert.deepEqual(at(rows, RACE_S).st.live.ref, [45]);
    assert.deepEqual(at(rows, RACE_S).st.live.score, [0, 0]);
    // No hill at all after the roll-off, live or shown (the start lock hides the first 100 s).
    for (const r of rows.filter(r => r.s >= RACE_S)) {
        assert.equal(r.st.live.out.hill.mode, null, `live, s ${r.s}`);
        assert.equal(hillOf(r), null, `s ${r.s}`);
    }
    // Windows that never see a roll-off keep their state across steps (the reference is not reset).
    const mid = ride(s => ({order: [], me: {speed: 30}}), {dur: 100, terrainMode: 'live'});
    assert.ok(at(mid, 99).st.live.ref.length >= 60);
});

test('terrainMode \'live\': a climb ends while I ride alone on the flat (my own draft is no group draft)', () => {
    // A climb from 150 (grade 6 %, the group's draft 5), live from 150 + SCORE_IN - 1. From 250 I am dropped: alone
    // (the others 50+ m ahead, outside my chain), grade 0, normal speed, my own draft 0.
    const climb = hillRide();
    const script = s => s < 250 ? climb(s) :
        {order: [], extra: range(5).map(i => ({idx: i, dx: 56 - 2 * i})), me: {speed: 42, grade: 0, draft: 0}};
    const rows = ride(script, {dur: 330, terrainMode: 'live'});
    assert.equal(hillOf(at(rows, 249)), 'pause');
    assert.ok(rows.filter(r => r.s >= 250 && r.s < 260).every(r => r.st.alone));
    // Alone, no group draft: no indicator, the score falls from SCORE_MAX one a sample, to 0 at
    // 250 + SCORE_MAX - 1.
    assert.deepEqual(at(rows, 249).st.live.out.det.score, [SCORE_MAX, 0]);
    assert.deepEqual(at(rows, 250).st.live.out.det.ind[0], [false, false, false]);
    assert.equal(hillOf(at(rows, 250 + SCORE_MAX - 2)), 'pause');
    assert.equal(hillOf(at(rows, 250 + SCORE_MAX - 1)), null);
});

test('changeRate: live front switches held 3 s, over the plan\'s pace; null in the first 60 s after the start', () => {
    // Ann in front from the pen; Ben 70; Dan pokes ahead 85-86 (2 s, no switch) and Ben is back at 87
    // (no switch: he held it); Cleo 100; Dan 130.
    const plan = mkPlan();
    const rows = ride(hillRide({up: [0, 0], fronts: [[0, 0], [1, 70], [3, 85], [1, 87], [2, 100], [3, 130]]}),
                      {plan, dur: 320});
    const rate = s => T.changeRate(at(rows, s).st, plan, {now: T0 + s * 1000, startAt: at(rows, s).st.rolledAt});
    const fronts = s => at(rows, s).st.fronts.map(t => (t - T0) / 1000);
    assert.equal(at(rows, 100).st.rolledAt, T0 + PEN_S * 1000);
    assert.deepEqual(fronts(72), []);
    assert.deepEqual(fronts(73), [70]);
    assert.deepEqual(fronts(99), [70]);
    assert.deepEqual(fronts(102), [70]);
    assert.deepEqual(fronts(103), [70, 100]);
    assert.deepEqual(fronts(133), [70, 100, 130]);
    // Under 60 s since the roll-off: no rate; at 60 s one switch in 60 s, the plan expects 2 (30 s pulls).
    assert.equal(rate(99), null);
    assert.equal(rate(100), 0.5);
    assert.equal(rate(129), 2 / (89 / 30));
    // The window is at most 180 s, and the list keeps only that.
    assert.deepEqual(fronts(300), [130]);
    assert.equal(rate(300), 1 / (180 / 30));
});

test('changeRate: the mean plan pull of the riders present, not hanging, not sitting out; no start: the full window', () => {
    const plan = {...mkPlan(), riders: mkPlan().riders.map((r, k) => ({...r, pullS: [20, 40, 90, 60, 30, 30][k]}))};
    const st = {present: [ID.Ann, ID.Ben, ID.Cleo, ID.Dan], hanging: [ID.Cleo], out: {[ID.Dan]: true},
                fronts: [T0 - 200000, T0 - 100000, T0 - 10000]};
    // Ann and Ben: 30 s (with Cleo hanging 50 s, with Dan sitting out 40 s); 180 s expect 6 changes; two in the window.
    assert.equal(T.changeRate(st, plan, {now: T0, startAt: null}), 2 / 6);
    assert.equal(T.changeRate(st, plan, {now: T0, startAt: T0 - 120000}), 2 / 4);
    assert.equal(T.changeRate(st, plan, {now: T0, startAt: T0 - 59000}), null);
    assert.equal(T.changeRate({...st, present: [ID.Cleo]}, plan, {now: T0, startAt: null}), null);
    assert.equal(T.changeRate({...st, fronts: []}, plan, {now: T0, startAt: null}), 0);
});

test('changeRate: no front switches while I ride alone (my chain is just me)', () => {
    // Ann leads the group throughout; I (Finn) drop 48 m behind Eve 100-109 (alone: outside the 30 m
    // links), then I am back. My own stint as my chain's front rider is no switch, nor is Ann after it.
    const plan = mkPlan();
    const rows = ride(s => (s >= 100 && s < 110 ? {order: [], extra: range(5).map(i => ({idx: i, dx: 56 - 2 * i}))} :
        {order: range(6)}), {plan, dur: 160});
    assert.ok(rows.filter(r => r.s >= 100 && r.s < 110).every(r => r.st.alone));
    assert.ok(!at(rows, 110).st.alone);
    for (const r of rows) {
        assert.deepEqual(r.st.fronts, [], `s ${r.s}`);
    }
    assert.equal(at(rows, 159).st.lead.held, ID.Ann);
});

test('carryTurns keeps the live terrain and the live front switches (sensor data)', () => {
    const rows = ride(hillRide({fronts: [[0, 0], [1, 70]]}), {dur: 200, terrainMode: 'live'});
    const st = at(rows, 199).st;
    assert.ok(st.live.t !== null && st.fronts.length === 1 && st.lead.held === ID.Ben);
    const five = {...mkPlan(), riders: mkPlan().riders.slice(0, 5)};
    for (const plan of [five, {...mkPlan(), riders: mkPlan().riders.slice(1)}, null]) {
        const c = T.carryTurns(st, plan);
        assert.equal(c.live, st.live);
        assert.equal(c.fronts, st.fronts);
        assert.equal(c.lead, st.lead);
    }
});

// ---------- the climb display ends on the hill (hillEnd) ----------

// Why (27 Nov 2026): on F22's climb 1 the countdown was silent 40:20-55:00 although the team rotated in
// order on the hill ("live signals primary"). A long climb 100-400: the plan's rotation every 30 s on the
// flat (Dan the owner at 93), Ben (not Dan's next) in front on the climb from 120 (the display at 123),
// clear at 143; Cleo, his plan's next, from 150.
const LONG = hills([[100, 400]]);
const ORDERLY = [[0, 0], [1, 30], [2, 60], [3, 90], [1, 120], [2, 150]];
const rateAt = (rows, s, plan = mkPlan()) =>
    T.changeRate(at(rows, s).st, plan, {now: T0 + s * 1000, startAt: at(rows, s).st.startAt ?? at(rows, s).st.rolledAt});

test('hillEnd: an orderly climb, a clear puller then his plan\'s next, ends the display on the hill; the countdown is back', () => {
    assert.equal(T.RATE_MAX, 1.5);
    const rows = ride(line(ORDERLY), {dur: 420, terrain: LONG, hillEnd: true});
    assert.deepEqual(at(rows, 123).st.disp, {at: T0 + 123000, why: 'front', pend: null});
    // The clear puller is kept on the hill now.
    // Ben is clear 20 s after the display started (123), his clock from his front start (120).
    assert.equal(at(rows, 142).st.disp.pend, null);
    assert.deepEqual(at(rows, 143).st.disp.pend, {id: ID.Ben, since: T0 + 120000});
    assert.ok(at(rows, 152).st.disp);
    // Switches at 30, 60, 90, 120, 150 in the last 180 s, the plan expects 6: 5/6.
    assert.equal(rateAt(rows, 153), 5 / 6);
    const r = at(rows, 153);
    assert.deepEqual([r.owner, r.since, r.reason], ['Cleo', 150, null]);
    assert.deepEqual(r.st.change, {kind: 'climb', from: ID.Ben, to: ID.Cleo});
    assert.equal(r.st.disp, null);
    assert.deepEqual(r.st.check, {n: 0, bad: false});
    assert.equal(r.v.puller.id, ID.Cleo);
    assert.equal(r.v.elapsedS, 3);
    assert.equal(r.st.hill.mode, 'pause');
    for (const x of rows.filter(x => x.s >= 153)) {
        assert.equal(x.st.disp, null, `s ${x.s}`);
        assert.ok(x.v, `s ${x.s}`);
        // Remembered for this hill only.
        assert.equal(x.st.ended, x.s < 400, `s ${x.s}`);
    }
    // Today (hillEnd off): no clear puller on the hill, the display stays to its end.
    const today = ride(line(ORDERLY), {dur: 420, terrain: LONG});
    for (const x of today.filter(x => x.s >= 123 && x.s < 400)) {
        assert.ok(x.st.disp, `s ${x.s}`);
        assert.equal(x.st.disp.pend, null, `s ${x.s}`);
        assert.equal(x.reason, 'climb', `s ${x.s}`);
    }
});

// A chaotic climb: Dan (not Ann's next) in front from 110 (the display at 113), then a new front rider
// every 5-10 s until Ben 175-199 (clear at 195) and Cleo, his plan's next, from 200.
const CHAOS = [[0, 0], [3, 110], [4, 120], [0, 125], [2, 130], [1, 135], [3, 140], [4, 145], [0, 150], [2, 155],
               [1, 160], [3, 165], [2, 170], [1, 175], [2, 200]];

test('hillEnd: on a chaotic climb (change rate over RATE_MAX) the display stays until the rate is back', () => {
    const rows = ride(line(CHAOS), {dur: 520, terrain: hills([[100, 500]]), hillEnd: true});
    assert.deepEqual(at(rows, 113).st.disp, {at: T0 + 113000, why: 'front', pend: null});
    assert.deepEqual(at(rows, 195).st.disp.pend, {id: ID.Ben, since: T0 + 175000});
    // 13 switches 110-175, then Cleo's at 200: 14 in 180 s against 6.
    assert.equal(rateAt(rows, 203), 14 / 6);
    for (const x of rows.filter(x => x.s >= 203 && x.s < 315)) {
        assert.ok(x.st.disp, `s ${x.s}`);
        assert.deepEqual(x.st.disp.pend, {id: ID.Ben, since: T0 + 175000}, `s ${x.s}`);
        assert.ok(rateAt(rows, x.s) > T.RATE_MAX, `s ${x.s}`);
        assert.equal(x.reason, 'climb', `s ${x.s}`);
        assert.equal(x.change, null, `s ${x.s}`);
    }
    // The switches up to 135 have left the window at 315: 9 / 6 = RATE_MAX, the end with Cleo's front run.
    assert.equal(rateAt(rows, 315), T.RATE_MAX);
    const r = at(rows, 315);
    assert.deepEqual([r.owner, r.since, r.change, r.reason], ['Cleo', 200, 'climb', null]);
    assert.equal(r.st.disp, null);
    // Without a rate (no plan pulls): no guard, the end at 203.
    const noPull = mkPlan(6, {pullS: null});
    const free = ride(line(CHAOS), {plan: noPull, dur: 220, terrain: hills([[100, 500]]), hillEnd: true});
    assert.equal(rateAt(free, 203, noPull), null);
    assert.ok(at(free, 202).st.disp);
    assert.deepEqual([at(free, 203).owner, at(free, 203).since, at(free, 203).change], ['Cleo', 200, 'climb']);
});

test('hillEnd: after the end on the hill, the \'front\' trigger only while the change rate is over RATE_MAX', () => {
    // After the end at 153 (Cleo the owner): Dan 165 and Eve 170, the plan's next each (owners at 168 and
    // 173). Ann (not Eve's next: that is me) from 175, Ben from 185, Cleo from 190.
    const rows = ride(line([...ORDERLY, [3, 165], [4, 170], [0, 175], [1, 185], [2, 190]]),
                      {dur: 260, terrain: LONG, hillEnd: true});
    assert.equal(at(rows, 153).change, 'climb');
    assert.deepEqual([at(rows, 168).change, at(rows, 173).change], ['next', 'next']);
    for (const x of rows.filter(x => x.s >= 153 && x.s < 193)) {
        assert.equal(x.st.disp, null, `s ${x.s}`);
    }
    // Ann in front 3 s at 178: 8 switches in 180 s (8/6); Ben at 188: 9/6, not over RATE_MAX.
    assert.equal(rateAt(rows, 178), 8 / 6);
    assert.equal(rateAt(rows, 188), T.RATE_MAX);
    assert.equal(at(rows, 188).owner, 'Eve');
    // Cleo at 193: 10/6, the display is on again.
    assert.equal(rateAt(rows, 193), 10 / 6);
    assert.deepEqual(at(rows, 193).st.disp, {at: T0 + 193000, why: 'front', pend: null});
    assert.equal(at(rows, 193).reason, 'climb');
});

// I (Finn) ride 21 m behind Ann, Ben and Cleo, who rotate at the front (Dan and Eve are not here): I am
// behind the gap, so nobody hangs and the gap stays open on the whole hill. `me` is my own row.
const behind = (fronts, me = {}) => s => {
    const f = frontAt(fronts, s);
    return {order: [], me, extra: [f, ...[0, 1, 2].filter(i => i !== f)].map((idx, j) => ({idx, dx: 25 - 2 * j}))};
};
const climbs = rows => rows.filter(r => r.change === 'climb').map(r => r.s);

test('hillEnd: behind an open gap the display ends once and stays off while the order holds (no blink a change)', () => {
    // In plan order every 30 s but Ann early at 70 (the owner at 90, so no 'front' trigger on the hill);
    // the gap starts the display on the hill. Ann is clear only 20 s after the display started (not from
    // her front start at 70), Ben from 120 at 140; Cleo, his next, ends it at 153.
    const rows = ride(behind([[0, 0], [1, 30], [2, 60], [0, 70], [1, 120], [2, 150], [0, 180], [1, 210], [2, 240],
                              [0, 270], [1, 300]]), {dur: 330, terrain: hills([[100, 600]]), hillEnd: true});
    const on = rows.find(r => r.st.disp);
    assert.equal(on.st.disp.why, 'gap');
    assert.equal(on.s, 100);    // the gap is open from the flat already: on at the hill's start
    assert.equal(at(rows, 119).st.disp.pend, null);
    assert.equal(at(rows, 139).st.disp.pend, null);
    assert.deepEqual(at(rows, 140).st.disp.pend, {id: ID.Ben, since: T0 + 120000});
    assert.ok(rateAt(rows, 153) <= T.RATE_MAX);
    assert.deepEqual(at(rows, 153).st.change, {kind: 'climb', from: ID.Ben, to: ID.Cleo});
    assert.deepEqual(climbs(rows), [153]);
    for (const r of rows.filter(r => r.s >= 153)) {
        assert.equal(r.st.disp, null, `s ${r.s}`);
        assert.ok(r.st.ended, `s ${r.s}`);
    }
    // The owner rules run on: Ann (not Cleo's next: that is me) after 20 s, Ben (Ann's next) after 3 s.
    assert.deepEqual([at(rows, 200).change, at(rows, 213).change], ['skip', 'next']);
});

test('hillEnd in the end phase: the clear puller alone ends it once, never in the step it starts; out and prev survive', () => {
    // (1000 - s) s to go: the end phase throughout. Ann in front 70-159 (the owner at 90; the display from
    // the gap), then Cleo, who skips Ben (owner after 20 s: Ben sits out, Ann is the last owner).
    const me = s => ({top: {remaining: 1000 - s, remainingMetric: 'time', remainingType: 'event'}});
    const script = s => behind([[0, 0], [1, 30], [2, 60], [0, 70], [2, 160]], me(s))(s);
    const rows = ride(script, {dur: 240, terrain: hills([[100, 600]]), hillEnd: true});
    const on = rows.find(r => r.st.disp);
    assert.equal(on.st.disp.why, 'gap');
    assert.equal(on.st.disp.pend, null);
    // Ann, in front since 70, is clear 20 s after the display started: the end, her clock from 70.
    assert.ok(at(rows, on.s + 19).st.disp);
    const end = at(rows, on.s + 20);
    assert.deepEqual([end.owner, end.since, end.change, end.st.disp], ['Ann', 70, 'climb', null]);
    assert.deepEqual(climbs(rows), [on.s + 20]);
    assert.ok(rows.filter(r => r.s > on.s + 20).every(r => r.st.disp === null));
    assert.equal(at(rows, 180).change, 'skip');
    for (const r of rows.filter(r => r.s >= 180)) {
        assert.deepEqual(r.st.out, {[ID.Ben]: true}, `s ${r.s}`);
        assert.equal(r.st.prev?.id, ID.Ann, `s ${r.s}`);
        assert.equal(r.owner, 'Cleo', `s ${r.s}`);
    }
});

test('hillEnd: after the end on the hill, the open gap starts the display again only while the rate is over RATE_MAX', () => {
    // Six switches up to the end at 153 (Ben clear at 140, Cleo his next); then Ann pokes ahead 160-164 and
    // 170-174 and Cleo, the owner, is back each time: the switch of 175 makes it 10/6 at 178.
    const rows = ride(behind([[2, 0], [0, 10], [1, 30], [2, 60], [0, 70], [1, 120], [2, 150], [0, 160], [2, 165],
                              [0, 170], [2, 175]]), {dur: 200, terrain: hills([[100, 600]]), hillEnd: true});
    assert.deepEqual(at(rows, 153).st.change, {kind: 'climb', from: ID.Ben, to: ID.Cleo});
    assert.equal(rateAt(rows, 153), 1);
    for (const r of rows.filter(r => r.s >= 153 && r.s < 178)) {
        assert.equal(r.st.disp, null, `s ${r.s}`);
        assert.ok(r.gaps.riders[ID.Finn]?.open, `the gap is open, s ${r.s}`);
    }
    assert.equal(rateAt(rows, 177), T.RATE_MAX);
    assert.equal(rateAt(rows, 178), 10 / 6);
    assert.equal(at(rows, 178).owner, 'Cleo');
    assert.deepEqual(at(rows, 178).st.disp, {at: T0 + 178000, why: 'gap', pend: null});
});

test('hillEnd off (the harness default) gives the rows of hillEnd false (the tests above), true differs', () => {
    const scripts = [line([...ORDERLY, [3, 165], [4, 170], [0, 175], [1, 185], [2, 190]]), line(CHAOS),
                     s => (s < 200 ? line(ORDERLY)(s) : {order: [2, 0, 1, 5], extra: [{idx: 3, dx: -21}, {idx: 4, dx: -23}]})];
    for (const [k, script] of scripts.entries()) {
        const opts = {dur: 520, terrain: hills([[100, 400]])};
        const base = ride(script, opts);
        assert.deepEqual(ride(script, {...opts, hillEnd: false}), base, `script ${k}`);
        assert.notDeepEqual(ride(script, {...opts, hillEnd: true}), base, `script ${k}`);
        assert.ok(base.every(r => !r.st.ended), `script ${k}`);
    }
});

test('live terrain and hillEnd on by default: turnsStep without the options gives the rows of terrainMode \'live\', hillEnd true', () => {
    // User (27 Nov 2026, after the replay): "Beides 12", both on in the mod (paceline.mjs passes neither).
    // A climb 100-400 (my grade 6 %, the group's draft 5) without any terrain input; Cleo (not Eve's next)
    // in front on it from 170, Dan (her plan's next) from 200.
    const script = hillRide({up: [100, 400], fronts: [[0, 0], [1, 30], [2, 60], [3, 90], [4, 120], [2, 170], [3, 200], [4, 230]]});
    const opts = {dur: 460};
    const def = ride(script, {...opts, terrainMode: ENGINE_DEFAULT, hillEnd: ENGINE_DEFAULT});
    const on = ride(script, {...opts, terrainMode: 'live', hillEnd: true});
    assert.deepEqual(turnRows(def), turnRows(on));
    // The whole rows as text (a deepEqual diff of rows this size is slow).
    assert.ok(JSON.stringify(def) === JSON.stringify(on), 'the rows are equal');
    // The live hill (a roller from 100 + SCORE_IN - 1, real ROLLER_S later), the display on it from 173 and
    // its end on the hill once Dan follows Cleo.
    assert.equal(hillOf(at(def, 100 + SCORE_IN - 1)), 'flag');
    assert.equal(hillOf(at(def, 100 + SCORE_IN - 1 + ROLLER_S)), 'pause');
    assert.ok(def.every(r => r.s < PEN_S || r.st.live !== null));
    assert.equal(at(def, 173).st.disp?.why, 'front');
    assert.equal(at(def, 203).st.disp, null);
    assert.equal(at(def, 203).st.ended, true);
    // Not the same as either option off.
    const text = rows => JSON.stringify(rows);
    assert.notEqual(text(def), text(ride(script, {...opts, terrainMode: 'live', hillEnd: false})), 'hillEnd false differs');
    assert.notEqual(text(def), text(ride(script, {...opts, terrainMode: 'profile', hillEnd: true})), 'profile differs');
});

// The in-line score (inline.mjs, signal architecture spec 2026-11-28): the main chain's own line, no gap warning.
// Me = Ann. Dan, Eve and Finn 14 m behind Cleo in 10-40 s, then back on; Finn falls 25 m behind Eve in 60-80 s.
const CUT_RIDE = s => (s < 10 || (s >= 40 && s < 60) || s >= 80 ? {order: [0, 1, 2, 3, 4, 5]} :
    s < 40 ? {order: [0, 1, 2], extra: [{idx: 3, dx: -18}, {idx: 4, dx: -20}, {idx: 5, dx: -22}]} :
        {order: [0, 1, 2, 3, 4], extra: [{idx: 5, dx: -33}]});

test('the in-line step: this step\'s positions (plan riders) and sensors, the step before\'s hill and gate', () => {
    // A climb in 20-35 s, so the hill changes under a cut.
    const rows = ride(CUT_RIDE, {selfIdx: 0, dur: 100, terrain: hills([[20, 35]])});
    const plan = mkPlan();
    const ids = new Set(plan.riders.map(r => r.id));
    let prev = T.initialTurns();
    for (const r of rows) {
        assert.deepEqual(r.st.inline, I.inlineStep(prev.inline, {now: T0 + r.s * 1000, selfId: ID.Ann,
            positions: r.positions.filter(p => ids.has(p.id)), active: prev.lineOn, hill: prev.hill.mode === 'pause',
            needed: 4, sensors: r.sensors}), `s ${r.s}`);
        assert.equal(r.st.lineOn, I.inlineGate(r.st, {live: true, planned: true, muted: false}), `s ${r.s}`);
        prev = r.st;
    }
    assert.ok(rows.some(r => r.st.cut) && rows.some(r => r.st.hill.mode === 'pause' && r.st.cut));
    assert.equal(T.initialTurns().lineOn, false);
    assert.deepEqual(T.initialTurns().inline, I.initialInline());
});

test('chain output is the same without the gap warning (one-way data flow)', () => {
    const climbGap = s => (s < 120 ? {order: range(6), me: {power: 300}} :
        {order: [0, 1, 2], me: {power: 300}, extra: [{idx: 3, dx: -21}, {idx: 4, dx: -23}, {idx: 5, dx: -25}]});
    const cases = [[CUT_RIDE, {selfIdx: 0, dur: 100}], [climbGap, {selfIdx: 0, dur: 150, terrain: CLIMB}],
                   [line(CHAOS), {dur: 300, signals: true, terrain: hills([[150, 220]])}]];
    for (const [script, opts] of cases) {
        // On: the gap warning stepped and wired in as the mod wires it (modWire); off: none at all.
        const on = ride(script, {...opts, modWire: true}), off = ride(script, {...opts, gapsOn: false});
        assert.ok(on.every(r => r.gaps) && off.every(r => r.gaps === null));
        on.forEach((r, i) => {
            const o = off[i];
            assert.equal(JSON.stringify(o.st), JSON.stringify(r.st), `s ${r.s}: the turn state`);
            assert.equal(JSON.stringify([o.v, o.reason, o.st.hanging]), JSON.stringify([r.v, r.reason, r.st.hanging]),
                         `s ${r.s}: turnsStatus and hanging`);
        });
    }
    assert.ok(ride(CUT_RIDE, {selfIdx: 0, dur: 100}).some(r => r.st.hanging.length), 'riders hang');
    assert.ok(ride(climbGap, {selfIdx: 0, dur: 150, terrain: CLIMB}).some(r => r.st.disp?.why === 'gap'), 'the ▲ gap');
});

test('hanging from F4: a rider whose draft is gone is out after two steps, without the hold (the chain has drafts)', () => {
    // CUT_RIDE: Dan, Eve and Finn 14 m behind Cleo from 10 s, their draft 50 W (the harness default, at most
    // LINE_DRAFT_W): out at 11 (two steps at 10 m or more). In the draft (100 W) or without draft data: the hold (the
    // median of three at 10 m or more from 11, held 5 s: 16).
    const first = rows => rows.find(r => r.st.hanging.length)?.s;
    const f4 = ride(CUT_RIDE, {selfIdx: 0, dur: 30});
    assert.equal(first(f4), 11);
    assert.deepEqual(names(at(f4, 11).st.hanging), ['Dan', 'Eve', 'Finn']);
    assert.deepEqual(at(f4, 11).st.cut, {id: ID.Dan, m: 14});
    const inDraft = s => ({...CUT_RIDE(s), draft: {3: 100, 4: 100, 5: 100}});
    assert.equal(first(ride(inDraft, {selfIdx: 0, dur: 30})), 16);
    assert.equal(first(ride(noDraft(CUT_RIDE, [3, 4, 5]), {selfIdx: 0, dur: 30})), 16);
    // My chain's turn state never read the warning's drafts: the harness's gap state has none and never opens at 11.
    assert.ok(!at(f4, 11).gaps.riders[ID.Dan].open);
});

test('carryTurns keeps the in-line score and its gate, as the gap state was kept over a plan swap', () => {
    const st = at(ride(CUT_RIDE, {selfIdx: 0, dur: 30}), 29).st;
    assert.ok(st.lineOn && Object.keys(st.inline.riders).length);
    // The owner stays (keep path) and a plan without him (restart path).
    for (const plan of [mkPlan(), {...mkPlan(), riders: mkPlan().riders.filter(r => r.id !== st.front.puller)}]) {
        const c = T.carryTurns(st, plan);
        assert.equal(c.inline, st.inline);
        assert.equal(c.lineOn, true);
    }
    assert.equal(T.carryTurns(st, null).lineOn, true);
});

test('the in-line score follows the plan riders only: me outside the plan is not in its line', () => {
    const plan = mkPlan(5);    // Ann to Eve; me (999) not in it
    const riderIds = new Set(plan.riders.map(r => r.id));
    const selfId = '999';
    let st = T.initialTurns(), s = initialSensors(), nearby = [];
    for (let k = 0; k < 8; k++) {
        const now = T0 + k * 1000, wt = 1e12 + k * 1000;
        nearby = [{athleteId: 999, self: true, age: 300, gapDistance: 0,
                   state: {speed: 45, power: 200, draft: 80, worldTime: wt}},
                  ...plan.riders.map((r, j) => ({athleteId: Number(r.id), age: 800, gapDistance: -2 * (5 - j),
                                                 state: {speed: 45, power: 250, draft: 80, worldTime: wt}}))];
        s = sensorsStep(s, {now, nearby, positions: alignedPositions(nearby, riderIds), riderIds, selfId});
        st = T.turnsStep(st, {now, plan, riderIds, selfId, nearby, grade: 0, sensors: s, finishRule: 'fixed',
                              signals: false, terrainMode: 'profile', hillEnd: false}).state;
    }
    assert.ok(alignedPositions(nearby, riderIds).some(p => p.id === selfId), 'my own row is in the positions');
    assert.equal(st.lineOn, true);
    assert.deepEqual(Object.keys(st.inline.riders).sort(), plan.riders.slice(1).map(r => r.id).sort());
    assert.equal(st.inline.frontId, ID.Ann);
});

test('the in-line score takes the plan\'s needed: with 2 a split behind the third rider is let go, with 4 critical', () => {
    // Me = Ann. Dan, Eve and Finn 60 m behind Cleo from 5 s (the gap at the third rider).
    const split = s => (s < 5 ? {order: [0, 1, 2, 3, 4, 5]} :
        {order: [0, 1, 2], extra: [{idx: 3, dx: -64}, {idx: 4, dx: -66}, {idx: 5, dx: -68}]});
    const four = at(ride(split, {selfIdx: 0, dur: 20}), 19).st.inline.riders[ID.Dan];
    const two = at(ride(split, {selfIdx: 0, dur: 20, plan: {...mkPlan(), minimumFinishers: 2}}), 19).st.inline.riders[ID.Dan];
    assert.ok(four.m >= I.LINE_LOST_M && two.m >= I.LINE_LOST_M);
    assert.deepEqual([four.critical, four.lost, four.open], [true, false, true], 'default (LINE_FINISHERS 4)');
    assert.deepEqual([two.critical, two.lost, two.open], [false, true, false], 'minimumFinishers 2');
});

test('det.line equals hanging, with the rider who lost the wheel as id', () => {
    const rows = ride(CUT_RIDE, {selfIdx: 0, dur: 100});
    for (const r of rows) {
        assert.deepEqual(T.turnDet(r.st).line, {out: r.st.hanging, id: r.st.cut?.id ?? null}, `s ${r.s}`);
    }
    assert.deepEqual(T.turnDet(at(rows, 30).st).line, {out: [ID.Dan, ID.Eve, ID.Finn], id: ID.Dan});
    const d = T.turnDet(at(rows, 30).st);
    d.line.out.push('x');
    assert.deepEqual(at(rows, 30).st.hanging, [ID.Dan, ID.Eve, ID.Finn], 'a copy');
    assert.deepEqual(T.turnDet(T.initialTurns()).line, {out: [], id: null});
});

test('muted, no plan or not live: the cut goes in the step after, as when the clocks read the gap state', () => {
    for (const [name, f, top] of [['muted', {muted: true}], ['planned', {planned: false}],
                                  ['live', {}, {age: 99999}]]) {
        const script = s => ({...CUT_RIDE(s), ...(top && s >= 30 && s < 34 ? {me: {top}} : {})});
        const rows = ride(script, {selfIdx: 0, dur: 50, flags: s => (s >= 30 && s < 34 ? f : {})});
        assert.deepEqual(at(rows, 29).st.cut, {id: ID.Dan, m: 14}, name);
        assert.equal(at(rows, 29).st.lineOn, true, name);
        // The flag at 30: this step still reads the line stepped on, the next one has none. Not live, my row is out of
        // the positions too (alignedPositions' and selfLive's age limit are the same): no cut in that step already.
        assert.equal(at(rows, 30).st.lineOn, false, name);
        assert.deepEqual(at(rows, 30).st.cut, name === 'live' ? null : {id: ID.Dan, m: 14}, name);
        assert.equal(at(rows, 31).st.cut, null, name);
        assert.deepEqual(at(rows, 31).st.inline, I.initialInline(), name);
        if (name !== 'live') {
            assert.deepEqual(at(rows, 31).st.hanging, [], `${name}: back, in my chain with no gap`);
        }
        // On again at 34: the line starts over, the cut is back once its gap opens again.
        assert.ok(rows.some(r => r.s > 35 && r.s < 40 && r.st.cut), name);
    }
});


test('the chain imports nothing from gaps.mjs (the gap warning is a side module)', () => {
    const chain = ['turns', 'climbdisplay', 'finishscore', 'inline', 'groups', 'signals', 'changerate', 'terrainlive',
                   'gapcore', 'sensors'];
    for (const m of chain) {
        const url = new URL(`../pages/src/engine/${m}.mjs`, import.meta.url);
        assert.doesNotMatch(readFileSync(url, 'utf8'), /from\s+'\.\/gaps\.mjs'/, m);
        const closure = [...importClosure(url)];
        assert.ok(!closure.some(h => h.endsWith('/engine/gaps.mjs')), `${m}: ${closure.join(' ')}`);
    }
    // The walk finds gaps.mjs where it is imported.
    assert.ok([...importClosure(new URL('../pages/src/paceline.mjs', import.meta.url))].some(h => h.endsWith('/engine/gaps.mjs')));
});

test('turns.mjs is smaller than the logic it replaces (at most 500 lines)', () => {
    const src = readFileSync(new URL('../pages/src/engine/turns.mjs', import.meta.url), 'utf8');
    assert.ok(src.split('\n').length - 1 <= 500, `${src.split('\n').length - 1} lines`);
});


// ---------- the finish (finishRule) ----------

// A scripted end: m0 metres to the line at s 0, 10 m/s; `fronts` as line(); power at plan watts (300 W).
// `v`: m/s to the line (an uphill finish is slow).
const toGo = (m0, s, v = 10) => m0 - v * s;
const ending = (fronts, m0, more = () => ({}), v = 10) => s => {
    const m = more(s);
    return {...line(fronts)(s), power: Object.fromEntries(range(6).map(i => [i, 300])), ...m,
            me: {power: 300, top: {remaining: toGo(m0, s, v), remainingMetric: 'distance', remainingType: 'event'}, ...m.me}};
};
// In plan order, 30 s each (the plan's pullS): a change rate of 1.
const END_ORDERLY = range(14).map(k => [k % 6, 30 * k]);
// Orderly to 1500 m (s 100), then the front swaps every 5 s out of order (riders swap out of order).
const END_CHAOS = [[0, 0], [1, 30], [2, 60], [3, 90], ...range(40).map(k => [[0, 3, 1, 4, 2][k % 5], 100 + 5 * k])];
// The score's range before the user's pick (FIN_FAR_M 2000; since 27 Nov 2026 1000), for the tests of the latch
// after a chaos finish further out.
const FAR = {FIN_FAR_M: 2000};

test('finishRule \'fixed\' is the 500 m rule: the dash from 500 m, no end gaps, no score; not the engine default', () => {
    for (const fronts of [END_ORDERLY, END_CHAOS]) {
        const script = ending(fronts, 2500);
        const fixed = ride(script, {dur: 300, finishRule: 'fixed'});
        // The engine's default ('score') rides these ends otherwise: at the line, or by chaos from 1 km.
        assert.notDeepEqual(ride(script, {dur: 300, finishRule: ENGINE_DEFAULT}), fixed);
        // The 500 m: the dash from remaining 500 (s 200), and it stays past the line.
        for (const r of fixed) {
            assert.equal(r.reason === 'finish', toGo(2500, r.s) <= 500, `s ${r.s}`);
            assert.deepEqual(r.st.endGaps, {onlyCritical: false, sprint: false}, `s ${r.s}`);
            assert.equal(r.st.fin, null, `s ${r.s}`);
            assert.equal(T.finDet(r.st), null);
        }
    }
});

test('finishRule \'score\' by default (user, 27 Nov 2026): without the option the same rows as \'score\', chaos within 1 km', () => {
    // Orderly to 1000 m (s 100), then out of order: the score starts the finish before 500 m, 'fixed' only at 500 m.
    const script = ending(END_CHAOS, 2000);
    const def = ride(script, {dur: 250, finishRule: ENGINE_DEFAULT});
    const score = ride(script, {dur: 250, finishRule: 'score'});
    assert.deepEqual(def, score);
    const first = def.find(r => r.st.finish);
    assert.ok(toGo(2000, first.s) < 1000 && toGo(2000, first.s) > 500, `the finish starts at ${toGo(2000, first.s)} m`);
    assert.equal(T.finDet(first.st).why, 'chaos');
    assert.notDeepEqual(def, ride(script, {dur: 250, finishRule: 'fixed'}));
});

test('finishRule \'score\', an orderly end: the rotation and the countdown run past 500 m to the line, the dash at remaining <= 0', () => {
    const rows = ride(ending(END_ORDERLY, 2500), {dur: 300, finishRule: 'score'});
    assert.ok(rows.every(r => !['back', 'skip'].includes(r.change)));
    for (const r of rows.filter(r => toGo(2500, r.s) > 0)) {
        assert.notEqual(r.reason, 'finish', `s ${r.s}`);
        assert.equal(r.st.finish, false, `s ${r.s}`);
    }
    // The last 500 m: a countdown on the owner, who still changes in plan order.
    for (const r of rows.filter(r => toGo(2500, r.s) <= 500 && toGo(2500, r.s) > 0)) {
        assert.equal(r.reason, null, `s ${r.s}`);
        assert.ok(r.v && Number.isFinite(r.v.elapsedS), `s ${r.s}`);
    }
    assert.deepEqual([at(rows, 213).owner, at(rows, 213).change], ['Ben', 'next']);     // pull 7 from s 210; 370 m to go
    for (const r of rows.filter(r => toGo(2500, r.s) <= 0)) {
        assert.equal(r.reason, 'finish', `s ${r.s}`);
    }
    assert.equal(T.finDet(at(rows, 250).st).why, 'line');
});

test('finishRule \'score\', chaos from 1500 m: the dash starts before the line and stays on from 900 m to 0 (no reset beyond 500 m)', () => {
    // FIN_FAR_M 2000 (FAR): the chaos from 1500 m counts (with the default 1000 the score waits for the last km).
    const rows = ride(ending(END_CHAOS, 2500), {dur: 300, finishRule: 'score', finishOpts: FAR});
    const first = rows.find(r => r.st.finish);
    const m = toGo(2500, first.s);
    assert.ok(m < 1500 && m > 1000, `the finish starts at ${m} m`);
    assert.equal(T.finDet(first.st).why, 'chaos');
    assert.equal(T.finDet(first.st).ind[0], true);                 // the change rate is above 1.5
    for (const r of rows.filter(r => r.s >= first.s)) {
        assert.equal(r.reason, 'finish', `s ${r.s}`);
    }
    for (const r of rows.filter(r => toGo(2500, r.s) <= 900)) {
        assert.equal(r.st.finish, true, `s ${r.s}`);
    }
    // 'fixed' on the same ride: the dash only from 500 m.
    const fixed = ride(ending(END_CHAOS, 2500), {dur: 300});
    assert.equal(fixed.find(r => r.st.finish).s, 200);
});

test('finishRule \'score\': the latch holds after the chaos fades, also beyond 500 m (another event only beyond finishFarM)', () => {
    // An uphill finish at 2 m/s: the front swaps out of order from 1500 m for 60 s, then in plan order again.
    const slow = [[0, 0], [1, 30], [2, 60], [3, 90], ...range(12).map(k => [[0, 3, 1, 4, 2][k % 5], 100 + 5 * k]),
                  ...range(30).map(k => [(2 + k) % 6, 160 + 30 * k])];
    const rows = ride(ending(slow, 1700, undefined, 2), {dur: 870, finishRule: 'score', finishOpts: FAR});
    const first = rows.find(r => r.st.finish);
    assert.deepEqual([first.s, toGo(1700, first.s, 2), T.finDet(first.st).why], [147, 1406, 'chaos']);
    // The order is back: the score falls below the evidence needed at 1022 m, and the score alone is off (this
    // sample's reason; det.fin.why keeps the latched 'chaos', see the det.fin.why test).
    const calm = rows.find(r => r.s > first.s && r.st.fin.out.why === null);
    assert.deepEqual([calm.s, toGo(1700, calm.s, 2)], [339, 1022]);
    assert.ok(rows.filter(r => r.s > calm.s && toGo(1700, r.s, 2) > 0).every(r => r.st.fin.out.why === null));
    // The latch keeps the dash to the line and past it.
    for (const r of rows.filter(r => r.s >= first.s)) {
        assert.equal(r.reason, 'finish', `s ${r.s}`);
    }
});

test('finishRule \'score\': an off-plan change near the line starts the dash one step later (the step before\'s change)', () => {
    // Ann the first owner; Dan in front from s 5 owns with 20 s, a skip at s 25 (350 m): +4 >= need 3.4 at s 26.
    const rows = ride(ending([[0, 0], [3, 5]], 600), {dur: 40, finishRule: 'score'});
    assert.deepEqual([at(rows, 25).owner, at(rows, 25).change], ['Dan', 'skip']);
    assert.ok(rows.filter(r => r.s <= 25).every(r => !r.st.finish));
    assert.equal(at(rows, 26).st.finish, true);
    assert.deepEqual(T.finDet(at(rows, 26).st).ind, [false, 1, 0]);
    assert.equal(T.finDet(at(rows, 26).st).why, 'chaos');
});

test('finishRule \'score\': a plan rider leaving my group near the line starts the dash at once; far out, not', () => {
    // Cleo is gone from s 5 (out of my chain; gone from the group after TURN_PRESENT_MS).
    const noCleo = s => (s >= 5 ? {order: [0, 1, 3, 4, 5]} : {});
    for (const [m0, starts] of [[700, true], [1800, false]]) {
        const rows = ride(ending([[0, 0]], m0, noCleo), {dur: 50, finishRule: 'score'});
        const k = rows.findIndex(r => !r.st.present.includes(ID.Cleo));
        assert.ok(k > 0, 'Cleo leaves');
        assert.equal(rows[k - 1].st.finish, false);
        assert.equal(rows[k].st.finish, starts, `${m0}: ${toGo(m0, rows[k].s)} m`);
        assert.deepEqual(T.finDet(rows[k].st).ind, [false, 0, 1]);
        assert.deepEqual(T.finDet(rows[k + 1].st).ind, [false, 0, 0]);   // once per rider
    }
});

test('finishRule \'score\': a rider hanging behind a full gap counts once, when he starts hanging, and not again when he goes absent', () => {
    // Me = Finn, last. Cleo 15 m behind me from s 5 (in my chain, behind a full gap: hanging once it is open),
    // 80 m from s 40 (out of my chain: absent 30 s later, about 350 m to go, where one more drop (4) would
    // start the finish). Ann leads to the end, nobody changes: no other signal.
    const cleo = s => (s < 5 ? {} : {order: [0, 1, 3, 4, 5], extra: [{idx: 2, dx: s < 40 ? -15 : -80}]});
    const rows = ride(noDraft(ending([[0, 0]], 1050, cleo), [2]), {dur: 100, finishRule: 'score'});
    const k = rows.findIndex(r => r.st.hanging.includes(ID.Cleo));
    assert.ok(k > 0, 'Cleo hangs');
    // 950 m (s 10, her gap held 5 s): the in-line score of this step (940 m when the clocks read the gap state of the
    // step before).
    assert.equal(toGo(1050, rows[k].s), 950);
    assert.ok(rows[k].st.present.includes(ID.Cleo));
    // One impulse at the sample she starts hanging, none while she hangs: score 4 then -1 per sample.
    assert.deepEqual(T.finDet(rows[k].st).ind, [false, 0, 1]);
    assert.equal(rows[k].st.fin.score, 4);
    for (const r of rows.slice(k + 1)) {
        assert.equal(T.finDet(r.st).ind[2], 0, `s ${r.s}`);
    }
    assert.equal(rows[k + 4].st.fin.score, 0);
    // She goes absent while hanging, near the line: not counted again, so no finish before the line.
    const gone = rows.find(r => r.s > 40 && !r.st.present.includes(ID.Cleo));
    assert.ok(gone && toGo(1050, gone.s) > 0 && toGo(1050, gone.s) < 400, `absent at ${gone && toGo(1050, gone.s)} m`);
    assert.ok(rows.every(r => !r.st.finish));
    assert.equal(rows.reduce((n, r) => n + T.finDet(r.st).ind[2], 0), 1);
});

test('finishRule \'score\' with the mod\'s gap wiring: a rider hanging before the sprint counts once, also when he goes absent in it', () => {
    // As the test above (Cleo hangs from 950 m, 80 m back from s 40, absent near 350 m), with the group's
    // power surge in s 20-24 (2x plan watts): the sprint from s 23, gapStep quiet but active (its warnings off, its
    // rows kept). The in-line score stays on there too: off, it would reset and count her drop twice (the last part
    // of this test shows it); the gap warning off there changes nothing of the chain.
    const cleo = s => ({...(s < 5 ? {} : {order: [0, 1, 3, 4, 5], extra: [{idx: 2, dx: s < 40 ? -15 : -80}]}),
                        ...(s >= 20 && s < 25 ? {power: Object.fromEntries(range(6).map(i => [i, 600])), me: {power: 600}} : {})});
    const rows = ride(noDraft(ending([[0, 0]], 1050, cleo), [2]), {dur: 100, finishRule: 'score', wiring: MOD_WIRING,
                                                                   modWire: true});
    const k = rows.findIndex(r => r.st.hanging.includes(ID.Cleo));
    assert.equal(toGo(1050, rows[k].s), 950);
    const sprint = rows.find(r => r.st.endGaps.sprint);
    assert.equal(sprint.s, 23);
    const gone = rows.find(r => r.s > 40 && !r.st.present.includes(ID.Cleo));
    assert.ok(gone && gone.s > sprint.s && toGo(1050, gone.s) > 0 && toGo(1050, gone.s) < 400, `absent at ${gone && toGo(1050, gone.s)} m`);
    // The gap state goes on in the sprint: she hangs until she is gone, and nobody gets a gap warning (a spare
    // gap in the last 2 km before the sprint, quiet in it), while the gap state still has her row.
    for (const r of rows.filter(r => r.s >= k && r.s < gone.s)) {
        assert.ok(r.st.hanging.includes(ID.Cleo), `s ${r.s}: hanging`);
        assert.equal(gapView(r.gaps, ID.Finn), null, `s ${r.s}: no warning`);
    }
    assert.ok(rows.filter(r => r.s >= sprint.s && r.s < 40).every(r => r.gaps.quiet && r.gaps.riders[ID.Cleo]?.open));
    // One drop in all, and no finish before the line.
    assert.equal(rows.reduce((n, r) => n + T.finDet(r.st).ind[2], 0), 1);
    assert.ok(rows.every(r => !r.st.finish));
    // Why the in-line score stays on in the sprint (inline.mjs inlineGate has no sprint, as gapGate's active had
    // none; the clocks read it, not the gap state, since the signal architecture): switched off there (muted from the
    // sprint on), it resets, she is "back" in my chain and counts again when she goes absent, which starts a false
    // chaos finish near the line. Switching the gap warning off there changes nothing of the chain.
    const off = ride(noDraft(ending([[0, 0]], 1050, cleo), [2]), {dur: 100, finishRule: 'score', wiring: MOD_WIRING,
                                                                  flags: s => (s >= sprint.s ? {muted: true} : {})});
    assert.equal(off.reduce((n, r) => n + T.finDet(r.st).ind[2], 0), 2);
    assert.ok(off.some(r => r.st.finish && toGo(1050, r.s) > 0));
    const warnOff = ride(noDraft(ending([[0, 0]], 1050, cleo), [2]), {dur: 100, finishRule: 'score', modWire: true,
        wiring: st => ({...MOD_WIRING(st), active: MOD_WIRING(st).active && !st.endGaps.sprint})});
    assert.equal(JSON.stringify(warnOff.map(r => r.st)), JSON.stringify(rows.map(r => r.st)));
});

test('finishRule \'score\': endGaps.onlyCritical from 2000 m to go', () => {
    const rows = ride(ending(END_ORDERLY, 2100), {dur: 30, finishRule: 'score'});
    for (const r of rows) {
        assert.equal(r.st.endGaps.onlyCritical, toGo(2100, r.s) <= 2000, `s ${r.s}`);
        assert.equal(r.st.endGaps.sprint, false, `s ${r.s}`);
    }
    assert.equal(at(rows, 10).st.endGaps.onlyCritical, true);
    assert.equal(at(rows, 9).st.endGaps.onlyCritical, false);
});

test('finishRule \'score\': the sprint latches after a 3 s power surge of the group (its mean, not one rider) until I stand still', () => {
    // Everyone (me too) at 2x plan watts in s 20-24; I stop from s 40.
    const surge = s => ({...(s >= 20 && s < 25 ? {power: Object.fromEntries(range(6).map(i => [i, 600])), me: {power: 600}} : {}),
                         ...(s >= 40 ? {me: {power: 0, speed: 0}} : {})});
    const rows = ride(ending(END_ORDERLY, 1500, surge), {dur: 60, finishRule: 'score'});
    const on = rows.filter(r => r.st.endGaps.sprint).map(r => r.s);
    // The gap state of the step before has the samples: 21, 22, 23 at 2x; latched from 23 to the stop.
    assert.equal(on[0], 23);
    const stop = rows.find(r => r.st.still.still).s;
    assert.deepEqual(on, range(stop - 23).map(k => 23 + k));
    assert.ok(rows.every(r => !r.st.finish));                       // the sprint does not start the finish
    // One rider at 2x with the rest at plan: the mean is 1.17, no sprint.
    const one = s => (s >= 20 && s < 35 ? {power: {...Object.fromEntries(range(6).map(i => [i, 300])), 0: 600}} : {});
    assert.ok(ride(ending(END_ORDERLY, 1500, one), {dur: 60, finishRule: 'score'}).every(r => !r.st.endGaps.sprint));
    // 'fixed': never.
    assert.ok(ride(ending(END_ORDERLY, 1500, surge), {dur: 60}).every(r => !r.st.endGaps.sprint));
});

test('finishRule \'score\': the score starts at 0 at the roll-off', () => {
    const st = {...T.initialTurns(), fin: {score: 25, lastT: T0 - 1000, hot: 0, out: {}},
                still: {still: true, since: T0 - 600000}};
    // I roll off at s 0 (standing before), 1500 m to go, no chaos: 0, not 24.
    const rows = ride(ending(END_ORDERLY, 1500), {dur: 3, finishRule: 'score', init: () => st});
    assert.equal(rows[0].st.rolledAt, T0);
    assert.equal(rows[0].st.fin.score, 0);
});

test('carryTurns keeps the finish score, also when it starts over', () => {
    const fin = {score: 7, lastT: T0, hot: 1, out: {}};
    const base = {...T.initialTurns(), front: {...T.initialTurns().front, puller: ID.Ann, since: T0}, fin};
    assert.equal(T.carryTurns(base, mkPlan(5)).fin, fin);
    assert.equal(T.carryTurns(base, {...mkPlan(), riders: mkPlan().riders.slice(1)}).fin, fin);
    assert.equal(T.carryTurns(base, null).fin, fin);
    assert.equal(T.carryTurns(T.initialTurns(), null).fin, null);
});

test('finDet: the score\'s det, a copy, why the latched reason; null without a score', () => {
    assert.equal(T.finDet(T.initialTurns()), null);
    const det = {why: 'chaos', score: 12, need: 9, ind: [true, 1, 0], obs: 1.1};
    const st = {...T.initialTurns(), fin: {score: 12, lastT: T0, hot: 0, out: {det}, cause: 'chaos'}, finish: true};
    assert.deepEqual(T.finDet(st), det);
    assert.notEqual(T.finDet(st).ind, det.ind);
    // why is the reason the finish went on, not this sample's: null while the finish is off, the cause while on.
    assert.deepEqual(T.finDet({...st, finish: false}), {...det, why: null});
    assert.deepEqual(T.finDet({...st, fin: {...st.fin, out: {det: {...det, why: null}}}}), det);
    assert.equal(T.finDet({...st, fin: {...st.fin, cause: 'line'}}).why, 'line');
});



// ---------- review fixes (27 Nov 2026): the line when Sauce drops the event, latched why, plan swaps ----------

// Sauce drops my event just before the line (12 Nov 2026 races: 5-11 m): from `routeM` metres to go my entry says
// 'route' (no event distance). Ann leads to the end (nobody changes); Cleo rides 15 m behind me (Finn, last)
// from s 5: she hangs from 940 m (one drop, score 4 < need 9.4, then it decays), a gap with riders to spare,
// which onlyCritical hides in the last 2 km. The line is at s 105.8.
const ROUTE = {remaining: 5000, remainingMetric: 'distance', remainingType: 'route'};
const sauceRide = (routeM, {more = () => ({}), dur = 140, ...o} = {}) => ride(s => {
    const m = more(s);
    const base = ending([[0, 0]], 1058)(s);
    return {...base, ...(s < 5 ? {} : {order: [0, 1, 3, 4, 5], extra: [{idx: 2, dx: -15}]}), ...m,
            me: {...base.me, ...(toGo(1058, s) <= routeM ? {top: ROUTE} : {}), ...m.me}};
}, {dur, finishRule: 'score', wiring: MOD_WIRING, ...o});

test('finishRule \'score\': an orderly end where Sauce turns my entry to \'route\' 8 m out starts the finish at that step (why line)', () => {
    const r = sauceRide(8);
    const k = r.findIndex(x => x.st.finish);
    assert.deepEqual([r[k].s, toGo(1058, r[k].s)], [105, 8]);
    assert.ok(r.slice(0, k).every(x => x.reason !== 'finish'));
    assert.equal(T.finDet(r[k].st).why, 'line');
    assert.ok(r.filter(x => x.s >= 20 && x.s < k).every(x => x.gaps.riders[ID.Cleo]?.open && x.st.hanging.includes(ID.Cleo)),
              'the spare gap is there all along');
    // After the line: the dash stays and no gap warning comes back.
    assert.ok(r.length - k > 30);
    for (const x of r.slice(k)) {
        assert.equal(x.reason, 'finish', `s ${x.s}`);
        assert.equal(gapView(x.gaps, ID.Finn), null, `s ${x.s}`);
        assert.equal(T.finDet(x.st).why, 'line', `s ${x.s}`);
    }
});

test('finishRule \'score\': the event gone 300 m out is no line: no finish from that rule', () => {
    const r = sauceRide(300);
    assert.ok(r.every(x => !x.st.finish && x.reason !== 'finish'));
    // Without an event distance the end gaps are off too, so the spare gap warns: what the line rule stops.
    assert.ok(r.filter(x => toGo(1058, x.s) < 0).every(x => gapView(x.gaps, ID.Finn)));
});

test('finishRule \'score\': a step without live data between the last event distance (18 m) and the \'route\' entry keeps it', () => {
    const stale = s => (s === 105 ? {me: {top: {age: 60000, remaining: 8, remainingMetric: 'distance', remainingType: 'event'}}} : {});
    const r = sauceRide(-2, {more: stale});
    assert.deepEqual([toGo(1058, 104), at(r, 104).st.fin.left], [18, 18]);
    assert.equal(at(r, 105).st.finish, false);
    assert.equal(at(r, 105).st.fin.left, 18);
    assert.equal(at(r, 106).st.finish, true);
    assert.equal(T.finDet(at(r, 106).st).why, 'line');
});

// An uphill finish at 2 m/s: out of order from 1500 m for 60 s, then in plan order again (the latch test above).
const SLOW = [[0, 0], [1, 30], [2, 60], [3, 90], ...range(12).map(k => [[0, 3, 1, 4, 2][k % 5], 100 + 5 * k]),
              ...range(30).map(k => [(2 + k) % 6, 160 + 30 * k])];

test('det.fin.why is the reason the finish went on, kept while the latch holds, null while it is off', () => {
    const rows = ride(ending(SLOW, 1700, undefined, 2), {dur: 400, finishRule: 'score', finishOpts: FAR});
    const first = rows.findIndex(r => r.st.finish);
    assert.ok(first > 0 && rows.slice(0, first).every(r => T.finDet(r.st).why === null));
    // The score falls below the need at 1022 m (this sample's reason null), the latched reason stays 'chaos'.
    const calm = rows.find(r => r.s > rows[first].s && r.st.fin.out.why === null);
    assert.equal(toGo(1700, calm.s, 2), 1022);
    assert.ok(rows.slice(first).every(r => r.st.finish && T.finDet(r.st).why === 'chaos'));
    // Standing still after a line by 'route': the latch ends, and the reason with it.
    const stop = s => (toGo(1058, s) < -50 ? {me: {speed: 0, power: 0}} : {});
    const r = sauceRide(8, {more: stop, dur: 200});
    const off = r.find(x => x.s > 105 && !x.st.finish);
    assert.ok(off && off.st.still.still);
    assert.ok(r.filter(x => x.s >= off.s).every(x => !x.st.finish && T.finDet(x.st).why === null));
});

test('carryTurns keeps the finish and the end gaps with a finish score (a plan swap in a chaos finish), resets them without', () => {
    const fin = {score: 3, lastT: T0, hot: 0, out: {det: {why: null, score: 3, need: 9, ind: [false, 0, 0], obs: null}}, cause: 'chaos'};
    const base = {...T.initialTurns(), front: {...T.initialTurns().front, puller: ID.Ann, since: T0}, fin, finish: true,
                  endGaps: {onlyCritical: true, sprint: true}};
    const other = {...mkPlan(), riders: mkPlan().riders.slice(1)};         // Ann left the plan: a start over
    for (const plan of [other, null, mkPlan(5)]) {
        const c = T.carryTurns(base, plan);
        assert.equal(c.finish, true);
        assert.deepEqual(c.endGaps, {onlyCritical: true, sprint: true});
        assert.equal(T.finDet(c).why, 'chaos');
    }
    // 'fixed' (no score): as before, the start over resets them (the 500 m rule latches again on the next step).
    const fixed = T.carryTurns({...base, fin: null}, other);
    assert.equal(fixed.finish, false);
    assert.deepEqual(fixed.endGaps, {onlyCritical: false, sprint: false});
    // A start over after the chaos has faded (score below the need at s 350): the finish stays on.
    const rows = ride(ending(SLOW, 1700, undefined, 2), {dur: 351, finishRule: 'score', finishOpts: FAR});
    const row = at(rows, 350);
    assert.ok(row.st.finish && row.st.fin.out.on === false);
    const next = ride(ending(SLOW, 1700, undefined, 2), {from: 351, dur: 5, finishRule: 'score', finishOpts: FAR,
                                                         init: () => T.carryTurns(row.st, null)});
    assert.ok(next.every(r => r.st.finish && r.reason === 'finish' && r.st.endGaps.sprint));
});

test('finishOpts reach the score and the latch: FIN_FAR_M 1000 counts nothing at 1500 m, onlyCritical still on', () => {
    const rows = ride(ending(END_CHAOS, 2500), {dur: 300, finishRule: 'score', finishOpts: {FIN_FAR_M: 1000}});
    for (const r of rows.filter(r => toGo(2500, r.s) > 1000)) {
        assert.equal(r.st.fin.score, 0, `s ${r.s}`);
        assert.equal(r.st.finish, false, `s ${r.s}`);
    }
    assert.equal(at(rows, 100).st.endGaps.onlyCritical, true);              // 1500 m
    const first = rows.find(r => r.st.finish);
    assert.ok(toGo(2500, first.s) <= 1000 && toGo(2500, first.s) > 0, `${toGo(2500, first.s)} m`);
    // FIN_FAR_M 2000 (the range before the pick): the same ride starts beyond 1000 m. Without finishOpts: as 1000.
    assert.ok(toGo(2500, ride(ending(END_CHAOS, 2500), {dur: 300, finishRule: 'score', finishOpts: FAR}).find(r => r.st.finish).s) > 1000);
    assert.deepEqual(ride(ending(END_CHAOS, 2500), {dur: 300, finishRule: 'score'}), rows);
    // The latch survives an event distance up to the larger of FIN_FAR_M and GAP_END_M.
    const hold = o => ride(ending(END_ORDERLY, 1500), {dur: 3, finishRule: 'score', finishOpts: o,
                                                        init: () => ({...T.initialTurns(), finish: true})}).map(r => r.st.finish);
    assert.deepEqual(hold({FIN_FAR_M: 1000}), [true, true, true]);
    assert.deepEqual(hold({FIN_FAR_M: 1000, GAP_END_M: 1000}), [false, false, false]);
});


// ---------- road groups (spec docs/superpowers/specs/2026-11-27-paceline-road-groups-design.md) ----------

// Eight riders (Gus, Hana added), for a front group of six and a dropped pair.
const mkPlan8 = () => ({sig: 'TURNS8', bench: [],
    riders: [...NAMES, 'Gus', 'Hana'].map((name, k) => ({id: String(101 + k), name, pullS: 30, watts: 300, weight: 70}))});
// Riders by their metres from me (me at 0): [[idx, dx], ...]; me is left out.
const road = list => ({extra: list.map(([idx, dx]) => ({idx, dx}))});
// The front six 290-300 m ahead (fronts[0] first, 2 m apart), Hana 2 m behind me (Gus).
const dropped = (front = [0, 1, 2, 3, 4, 5]) => road([...front.map((idx, j) => [idx, 300 - 2 * j]), [7, -2]]);
const DROP_AT = 20;    // the pair is 290 m behind from s 20; the group line holds from s 50 (30 s)
const ids6 = range(6).map(i => String(101 + i));

test('dropped pair keeps no rotation: outside the reference group after the 30 s hold', () => {
    const plan = mkPlan8();
    const rows = ride(s => (s < DROP_AT ? {order: range(8)} : dropped()), {plan, selfIdx: 6, dur: 60});
    assert.equal(at(rows, 49).st.groups.outside, false);
    assert.notEqual(at(rows, 49).reason, 'outside');
    for (const s of [50, 59]) {
        const r = at(rows, s);
        assert.equal(r.reason, 'outside', `s ${s}`);
        assert.equal(r.v, null, `s ${s}`);
        assert.equal(r.st.groups.outside, true, `s ${s}`);
        assert.deepEqual(r.st.chain.map(c => c.id), ids6, `s ${s}`);          // the front six, in road order
        assert.deepEqual(r.st.myChain.map(c => c.id), ['107', '108'], `s ${s}`);       // Gus (me) and Hana
        assert.ok(ids6.includes(r.st.front.puller), `s ${s}`);
        assert.deepEqual([...r.st.present].sort(), ids6, `s ${s}`);
        assert.deepEqual(r.st.hanging, [], `s ${s}`);
        assert.equal(r.st.groups.me.m, 290, `s ${s}`);
    }
});

test('front group keeps its rotation while I am outside: the plan\'s next owns after 3 s', () => {
    const plan = mkPlan8();
    // Ben to the front of the front six at s 60 (signals off: the plan's next holds NEXT_HOLD_MS).
    const rows = ride(s => (s < DROP_AT ? {order: range(8)} : dropped(s < 60 ? [0, 1, 2, 3, 4, 5] : [1, 0, 2, 3, 4, 5])),
                      {plan, selfIdx: 6, dur: 70});
    assert.equal(at(rows, 59).owner, 'Ann');
    assert.equal(at(rows, 62).owner, 'Ann');
    const r = at(rows, 63);
    assert.equal(r.owner, 'Ben');
    assert.equal(r.since, 60);
    assert.deepEqual(r.st.change, {kind: 'next', from: ID.Ann, to: ID.Ben, via: 'rule'});
    assert.equal(r.reason, 'outside');
    // My own pull never starts out here: I am not the owner nor pending.
    assert.ok(rows.every(x => x.st.front.puller !== '107' && !x.st.front.pending), 'no pull of mine');
});

test('owner left: the reference group moves away from the owner and the rotation starts over', () => {
    // Ann (the owner) and Ben ride 40 m clear from s 20; the time rider (the 4th, Dan) stays behind with Cleo, Eve
    // and me: from s 50 (the 30 s hold) the reference group is ours, without its owner.
    const clear = road([[0, 46], [1, 44], [2, 6], [3, 4], [4, 2]]);
    const rows = ride(s => (s < DROP_AT ? line([[0, 0]])(s) : clear), {dur: 60});
    assert.equal(at(rows, 49).owner, 'Ann');
    assert.equal(at(rows, 49).st.reset, false);
    const r = at(rows, 50);
    assert.equal(r.st.reset, true);
    assert.equal(r.st.front.puller, null);
    assert.equal(r.st.change, null);
    assert.equal(r.st.prev, null);
    assert.deepEqual(r.st.out, {});
    assert.equal(r.st.groups.outside, false);
    assert.equal(at(rows, 51).st.reset, false);
    assert.equal(at(rows, 52).owner, null);
    // the 'first' rule: the front rider of the reference group (Cleo, there since s 50) owns after 3 s
    const f = at(rows, 53);
    assert.equal(f.owner, 'Cleo');
    assert.equal(f.since, 50);
    assert.equal(f.change, 'first');
    // An owner who merely falls back keeps today's handling: the plan's next in front takes over after 3 s.
    const back = ride(s => (s < DROP_AT ? line([[0, 0]])(s) : road([[1, 8], [2, 6], [3, 4], [4, 2], [0, -40]])),
                      {dur: 60});
    assert.equal(at(back, 23).owner, 'Ben');
    assert.equal(at(back, 23).change, 'next');
    assert.ok(back.every(x => !x.st.reset), 'no restart');
});

test('ghost leaves the rotation after 30 s: present while the ghost is fresh, still in his group after it', () => {
    // Cleo's data stops at s 20 (far from the line: no remaining distance).
    const rows = ride(s => ({order: s < DROP_AT ? range(6) : [0, 1, 3, 4, 5]}), {dur: 80});
    for (const s of [20, 49]) {
        assert.ok(at(rows, s).st.present.includes(ID.Cleo), `s ${s}`);
    }
    for (const s of [50, 79]) {
        const st = at(rows, s).st;
        assert.equal(st.present.includes(ID.Cleo), false, `s ${s}`);
        assert.deepEqual(st.groups.groups[st.groups.ref].ghost, [ID.Cleo], `s ${s}`);
        assert.equal(st.chain.some(c => c.id === ID.Cleo), false, `s ${s}`);     // the chain has riders with data only
    }
    assert.equal(at(rows, 79).owner, 'Ann');
});

test('climb freeze ends over 50 m: dropped 100 m on a real hill, outside once the line holds, not \u25b2', () => {
    // User, 28 Nov 2026: "Ab 50 m Abstand" (groups.mjs GROUP_FREEZE_M). A real hill s 100-300 that stays 'pause'; I
    // (Finn) fall 100 m behind the other five at s 150; the group line holds from s 180. Before the rule the freeze
    // kept me inside to the hill's end (F22: the alarm 1.7 km late).
    const rows = ride(s => (s < 150 ? line([[0, 0]])(s) : road([[0, 108], [1, 106], [2, 104], [3, 102], [4, 100]])),
                      {dur: 320, terrain: CLIMB});
    assert.equal(at(rows, 179).st.groups.outside, false);
    for (const r of rows.filter(x => x.s >= 180 && x.s < 300)) {
        assert.equal(r.st.hill.mode, 'pause', `s ${r.s}`);
        assert.equal(r.st.groups.outside, true, `s ${r.s}`);
        assert.equal(r.reason, 'outside', `s ${r.s}`);
        assert.equal(r.st.groups.me.m, 100, `s ${r.s}`);
    }
    // 40 m behind on the same hill: frozen inside to the hill's end (the step before's hill), outside after it.
    const near = ride(s => (s < 150 ? line([[0, 0]])(s) : road([[0, 48], [1, 46], [2, 44], [3, 42], [4, 40]])),
                      {dur: 320, terrain: CLIMB});
    assert.equal(at(near, 200).st.groups.groups.length, 2);    // the groups stay live
    for (const r of near.filter(x => x.s < 301)) {
        assert.equal(r.st.groups.outside, false, `s ${r.s}`);
    }
    assert.equal(at(near, 301).st.groups.outside, true);
    assert.equal(at(near, 301).reason, 'outside');
});

test('team time set: once four riders are past the line the reason is \'finish\'', () => {
    // 800 m to my line (beyond the 500 m finish); Ann, Ben, Cleo past it from s 30, Dan from s 40.
    const ev = s => Object.fromEntries(range(5).map(i => [i, i < (s < 30 ? 0 : s < 40 ? 3 : 4) ? 10900 : 10000]));
    const rows = ride(s => ({...line([[0, 0]])(s), ev: ev(s),
                             me: {top: {remaining: 800, remainingMetric: 'distance', remainingType: 'event'},
                                  state: {eventDistance: 10000}}}), {dur: 50});
    assert.equal(at(rows, 29).reason, null);
    assert.deepEqual(at(rows, 35).st.groups.finished, [ID.Ann, ID.Ben, ID.Cleo]);
    assert.notEqual(at(rows, 35).reason, 'finish');
    const r = at(rows, 40);
    assert.equal(r.st.groups.done, true);
    assert.equal(r.reason, 'finish');
    assert.equal(r.st.finish, false);                           // not the 500 m latch
    assert.equal(at(rows, 49).reason, 'finish');
});

test('carryTurns keeps groups: a plan without one rider, the next step\'s groups lack him', () => {
    // Me = Ann; Ben owns. Finn leaves the plan (the owner stays: carried), or Ben leaves it (start over).
    const first = ride(line([[1, 0]]), {selfIdx: 0, dur: 20});
    const st = at(first, 19).st;
    assert.equal(st.front.puller, ID.Ben);
    assert.deepEqual(st.groups.groups.flatMap(g => g.ids).sort(), ids6);
    for (const gone of [ID.Finn, ID.Ben]) {
        const plan = {...mkPlan(), riders: mkPlan().riders.filter(r => r.id !== gone)};
        const c = T.carryTurns(st, plan);
        assert.deepEqual(c.groups, st.groups, gone);
        const order = plan.riders.map((_, k) => k);
        const rows = ride(() => ({order}), {plan, selfIdx: 0, from: 20, dur: 2, init: () => c});
        const ids = rows.at(-1).st.groups.groups.flatMap(g => g.ids);
        assert.equal(ids.includes(gone), false, gone);
        assert.equal(ids.length, 5, gone);
    }
});

test('a reference group of one has no owner (everyone alone): the rotation starts over and stays quiet', () => {
    // From s 20 everyone rides 50 m apart: from s 50 six groups, the time rider Dan alone in his.
    const rows = ride(s => (s < DROP_AT ? line([[0, 0]])(s) : road(range(5).map(i => [i, 250 - 50 * i]))), {dur: 80});
    assert.equal(at(rows, 49).owner, 'Ann');
    assert.equal(at(rows, 50).st.reset, true);
    for (const r of rows.filter(r => r.s >= 50)) {
        assert.equal(r.st.groups.groups.length, 6, `s ${r.s}`);
        assert.deepEqual(r.st.chain.map(c => c.id), [ID.Dan], `s ${r.s}`);
        assert.equal(r.st.front.puller, null, `s ${r.s}`);
        assert.equal(r.reason, 'outside', `s ${r.s}`);
    }
});

test('the roll-off starts the groups over: nothing carries over from a warm-up', () => {
    // A warm-up where Cleo's data stops (a ghost), then the pen (standing from s 40) and the roll-off at s 80.
    const rows = ride(s => ({order: s < 20 ? range(6) : [0, 1, 3, 4, 5], me: {speed: s >= 40 && s < 80 ? 0 : 45}}),
                      {dur: 90});
    assert.ok(Object.hasOwn(at(rows, 79).st.groups.ghosts, ID.Cleo));
    const r = rows.find(x => x.st.rolledAt != null);
    assert.equal(r.s, 80);
    assert.deepEqual(r.st.groups.ghosts, {});
    assert.equal(r.st.present.includes(ID.Cleo), false);
});

test('cold start: a window opened mid-race with a rider 270 m ahead gives the rotation to the line, from 3 s', () => {
    // Me = Ann, in front of the line; Finn 270 m ahead from the first step: his own group at once (groups.mjs).
    const rows = ride(() => ({order: range(5), extra: [{idx: 5, dx: 270}]}), {selfIdx: 0, dur: 40});
    assert.equal(at(rows, 3).owner, 'Ann');
    assert.equal(at(rows, 3).change, 'first');
    assert.ok(rows.every(r => r.owner !== 'Finn' && r.st.groups.groups.length === 2));
});

test('a reference group of one with its owner in it: the rotation starts over (the group shrank to one)', () => {
    // minimumFinishers 1: the front rider is the time rider. Ann owns; from s 20 everyone rides 50 m apart, so from
    // s 50 her group is she alone: present is [Ann], the owner is in it, and still the rotation starts over.
    const plan = {...mkPlan(), minimumFinishers: 1};
    const rows = ride(s => (s < DROP_AT ? line([[0, 0]])(s) : road(range(5).map(i => [i, 250 - 50 * i]))),
                      {plan, dur: 70});
    assert.equal(at(rows, 49).owner, 'Ann');
    const r = at(rows, 50);
    assert.deepEqual(r.st.present, [ID.Ann]);
    assert.equal(r.st.reset, true);
    assert.equal(r.st.front.puller, null);
    assert.ok(rows.filter(x => x.s >= 50).every(x => x.st.front.puller === null && x.reason === 'outside'));
});

test('outside ahead of the reference group: nobody in it hangs behind my gap, its line stays', () => {
    // Me = Finn with Eve 100 m clear from the first step (cold start: our own group at once); the time rider (Ben,
    // the 4th) is behind with Ann, Cleo, Dan. The gap state's full gap behind me would cut them all off.
    const rows = ride(() => road([[4, 2], [0, -100], [1, -102], [2, -104], [3, -106]]), {dur: 40});
    assert.ok(at(rows, 20).gaps.riders[ID.Ann]?.open, 'the gap state has the gap open');
    for (const r of rows.filter(r => r.s >= 10)) {
        assert.equal(r.st.groups.ahead, true, `s ${r.s}`);
        assert.deepEqual(r.st.hanging, [], `s ${r.s}`);
        assert.equal(r.st.cut, null, `s ${r.s}`);
        assert.deepEqual(names(r.st.line).filter(n => n !== 'Finn'), ['Ann', 'Ben', 'Cleo', 'Dan'], `s ${r.s}`);
    }
});

test('no own pull start while outside: a start pending from inside is not confirmed once I am outside', () => {
    // Me = Ben, Ann's next, due; minimumFinishers 3. Ann, Dan and Eve go 40 m clear of Cleo, me and Finn at s -2; the
    // group line holds from s 28, the time rider (Eve, the 3rd) is in front: I am outside. My jump at 25 is pending
    // from 27 (Cleo in front of me, my draft 80: nothing confirms it); my draft at 0 from 28 (Finn behind me) would
    // confirm it on the flat at 30.
    const plan = {...mkPlan(), minimumFinishers: 3};
    const rows = ride(s => ({...(s < -2 ? {order: range(6)} : road([[0, 46], [3, 44], [4, 42], [2, 2], [5, -2]])),
                             me: {power: s < 25 ? 100 : 300, draft: s >= 28 ? 0 : 80}}),
                      {plan, selfIdx: 1, from: -40, dur: 80});
    assert.equal(at(rows, 27).st.groups.outside, false);
    assert.deepEqual(at(rows, 27).st.front.pending, {id: ID.Ben, at: T0 + 25000});
    assert.equal(at(rows, 28).st.groups.outside, true);
    assert.ok(rows.every(r => r.owner !== 'Ben'), 'never my pull');
    assert.equal(at(rows, 37).self, 'revert');
    assert.equal(at(rows, 37).owner, 'Ann');
});

// Final review of the road groups (27 Nov 2026), I1: a group line keeps its hold whatever riders cross it, and a rider
// new to the road is a group of his own at once.
test('a rider dropping back from the reference group to my dropped pair 90 m behind: I stay outside throughout', () => {
    // Me = Gus with Hana 2 m behind; the front five 98-90 m ahead (the time rider Dan, the 4th), Eve 88 m ahead with
    // them until s 60, then dropping back to us at 3 m/s (with us from s 91). Keyed by the riders ahead, the line
    // restarted when she left and the pair got the countdown back for 19 s (s 80-98).
    const plan = mkPlan8();
    const eve = s => (s < 60 ? 88 : Math.max(-4, 88 - 3 * (s - 60)));
    const rows = ride(s => road([[0, 98], [1, 96], [2, 94], [3, 92], [5, 90], [4, eve(s)], [7, -2]]),
                      {plan, selfIdx: 6, dur: 130});
    for (const r of rows.filter(x => x.s >= 1)) {
        assert.equal(r.reason, 'outside', `s ${r.s}`);
        assert.equal(r.v, null, `s ${r.s}`);
        assert.equal(r.st.groups.outside, true, `s ${r.s}`);
    }
    assert.deepEqual(at(rows, 129).st.groups.groups[1].ids, ['107', '108', ID.Eve]);     // Gus (me), Hana, Eve
    // The finish score's drops (step 2b, finishscore.mjs leftGroup on the riders who could pull): Eve once, when she
    // reaches us. Each merge and split again counted the riders of my pair as drops.
    const pull = r => r.st.present.filter(id => !r.st.hanging.includes(id));
    const drops = rows.slice(1).map((r, k) => [r.s, leftGroup(plan, pull(rows[k]), pull(r))]).filter(([, n]) => n > 0);
    assert.equal(drops.length, 1, JSON.stringify(drops));
    assert.equal(drops[0][1], 1);
});

test('a plan rider first seen 500 m behind is never present: the line and my countdown stay as without him', () => {
    // Me = Finn at the back of a line of five; Cleo (before me in the plan) first seen 500 m behind at s 60. Before,
    // she was present for 30 s and my countdown jumped 107 -> 147 -> 107 s.
    const five = [[0, 8], [1, 6], [3, 4], [4, 2]];
    const rows = ride(s => road([...five, ...(s >= 60 ? [[2, -500]] : [])]), {dur: 100});
    const without = ride(() => road(five), {dur: 100});
    for (const r of rows) {
        assert.equal(r.st.present.includes(ID.Cleo), false, `s ${r.s}`);
        assert.equal(r.st.line.includes(ID.Cleo), false, `s ${r.s}`);
        assert.equal(r.v?.toMyPullS, at(without, r.s).v?.toMyPullS, `s ${r.s}`);
    }
    assert.ok(at(rows, 61).v?.toMyPullS > 0, 'a countdown to compare');
    assert.deepEqual(names(at(rows, 61).st.groups.groups[1].ids), ['Cleo']);
});

test('outside, a reference group of two is a line of two: A -> B -> A is a normal change, no return (M1)', () => {
    // minimumFinishers 2: Ann and Ben 300 m ahead are the reference group, me (Finn) outside with Cleo, Dan, Eve.
    // Ben to the front at s 10, Ann back at s 20 (before Ben is clear). With me kept in the line it counted three, and
    // the return rule (not in a line of two, spec §2) gave Ann her old turn back.
    const plan = {...mkPlan(), minimumFinishers: 2};
    const pair = s => (s >= 10 && s < 20 ? [[1, 302], [0, 300]] : [[0, 302], [1, 300]]);
    const rows = ride(s => road([...pair(s), [2, 4], [3, 2], [4, -2]]), {plan, dur: 30});
    assert.equal(at(rows, 3).owner, 'Ann');
    assert.equal(at(rows, 13).owner, 'Ben');
    assert.equal(at(rows, 13).change, 'next');
    const r = at(rows, 23);
    assert.equal(r.reason, 'outside');
    assert.equal(r.owner, 'Ann');
    assert.equal(r.change, 'next');
    assert.equal(r.since, 20);
    assert.deepEqual(names(r.st.line), ['Ann', 'Ben']);       // not me: I am not in the reference group
    // Inside the reference group I stay in the line, as before (the rotation's own keepIds).
    assert.ok(ride(line([[0, 0]]), {dur: 10}).every(x => x.st.line.includes(ID.Finn)));
});

// Re-review (28 Nov 2026): I am the rider who crosses a held gap. Ann..Dan at 200..194 on the course, Finn and Gus
// (dropped, held apart) at 100 and 98. Positions relative to me.
const onCourse = (me, myAt) => s => road([[0, 200], [1, 198], [2, 196], [3, 194], [5, 100], [6, 98], [me, null]]
    .filter(([idx]) => idx !== me).map(([idx, x]) => [idx, x - myAt(s)]));
test('I drop from the front four to the dropped pair, or bridge back up: the pair is never present (no countdown with it)', () => {
    const plan = mkPlan8();
    const drop = s => (s < 40 ? 192 : Math.max(96, 192 - 3 * (s - 40)));
    const up = s => (s < 40 ? 96 : Math.min(192, 96 + 3 * (s - 40)));
    for (const [label, myAt] of [['drop', drop], ['bridge', up]]) {
        const rows = ride(onCourse(4, myAt), {plan, selfIdx: 4, dur: 120});     // me = Eve
        for (const r of rows) {
            assert.ok(!r.st.present.includes(ID.Finn) && !r.st.present.includes('107'), `${label} s ${r.s}`);
        }
        assert.equal(at(rows, 119).reason, label === 'drop' ? 'outside' : null, label);
    }
    // Me = Ann bridging up to Ben..Eve: once in, the line has the front five only and my countdown is theirs (107 s,
    // not 187 s with Finn and Gus in it).
    const front5 = s => road([[1, 200], [2, 198], [3, 196], [4, 194], [5, 100], [6, 98]].map(([idx, x]) => [idx, x - up(s)]));
    const rows = ride(front5, {plan, selfIdx: 0, dur: 100});
    for (const r of rows) {
        assert.ok(!r.st.line.includes(ID.Finn) && !r.st.line.includes('107'), `s ${r.s}`);
    }
    assert.ok(rows.filter(r => r.reason === null).every(r => r.v.toMyPullS !== 187));
    assert.ok(rows.some(r => r.reason === null && r.v.toMyPullS > 0), 'a countdown once I am in');
});

test('back in the group on a hill that still pauses: inside at once, not outside with no gap to its end', () => {
    // Hill s 100-300; me (Finn) 100 m back s 150-229 (outside once the line holds: the freeze ends over 50 m), back in
    // the line from s 230.
    const rows = ride(s => (s < 150 || s >= 230 ? line([[0, 0]])(s) : road([[0, 108], [1, 106], [2, 104], [3, 102], [4, 100]])),
                      {dur: 320, terrain: CLIMB});
    assert.equal(at(rows, 200).reason, 'outside');
    for (const r of rows.filter(x => x.s >= 231 && x.s < 300)) {
        assert.equal(r.st.hill.mode, 'pause', `s ${r.s}`);
        assert.equal(r.st.groups.outside, false, `s ${r.s}`);
        assert.notEqual(r.reason, 'outside', `s ${r.s}`);
    }
});

test('selfPulling (the wheel cue\'s `pulling`): I own the turn and lead my own chain, whoever leads the reference group (M2)', () => {
    // Me = Ann, the owner from s 3. Eve rides 40 m off the front s 10-24: still in the reference group (her gap has not
    // held 30 s), so its front rider is Eve, but nobody is ahead of me in my own chain: I am still pulling.
    const riderIds = new Set(mkPlan().riders.map(r => r.id));
    const rows = ride(s => (s >= 10 && s < 25 ? {order: [0, 1, 2, 3, 5], extra: [{idx: 4, dx: 40}]} : {order: range(6)}),
                      {selfIdx: 0, dur: 30});
    const r = at(rows, 15);
    assert.equal(r.owner, 'Ann');
    assert.equal(r.st.frontId, ID.Eve);
    assert.equal(T.selfPulling(r.st, {selfId: ID.Ann, riderIds}), true);
    assert.equal(T.selfPulling(at(rows, 5).st, {selfId: ID.Ann, riderIds}), true);
    // Someone ahead of me in my chain, or another owner: not pulling.
    const ben = ride(s => ({order: s < 10 ? range(6) : [1, 0, 2, 3, 4, 5]}), {selfIdx: 0, dur: 12});
    assert.equal(at(ben, 11).owner, 'Ann');
    assert.equal(T.selfPulling(at(ben, 11).st, {selfId: ID.Ann, riderIds}), false);
    assert.equal(T.selfPulling(at(rows, 15).st, {selfId: ID.Ben, riderIds}), false);
    assert.equal(T.selfPulling(at(rows, 15).st, {selfId: null, riderIds}), false);
});


// ---------- params (engine settings) ----------

// Rows as text: a deepEqual diff of rows this size takes minutes when it fails.
const sameRows = (a, b, msg) => assert.ok(JSON.stringify(a) === JSON.stringify(b), msg ?? 'the rows are equal');
const ALL_EMPTY = Object.freeze({line: Object.freeze({}), signals: Object.freeze({}), groups: Object.freeze({}),
                                 terrain: Object.freeze({}), finish: Object.freeze({})});

test('turnsStep: params: {} gives the same states as no params (also all six parts empty), on an existing ride', () => {
    const script = ending(END_CHAOS, 2500);
    const opts = {dur: 300, finishRule: 'score', signals: ENGINE_DEFAULT, terrainMode: ENGINE_DEFAULT, hillEnd: ENGINE_DEFAULT,
                  change: ENGINE_DEFAULT};
    const base = ride(script, opts);
    assert.ok(base.some(r => r.st.finish) && base.some(r => r.change));
    sameRows(ride(script, {...opts, params: {}}), base);
    sameRows(ride(script, {...opts, params: null}), base);
    sameRows(ride(script, {...opts, params: ALL_EMPTY}), base);
    // Empty parts never conflict with the old forms (pipelineStep always passes all six).
    sameRows(ride(script, {...opts, params: ALL_EMPTY, finishOpts: FAR}), ride(script, {...opts, finishOpts: FAR}));
    sameRows(ride(script, {...opts, params: ALL_EMPTY, signals: {posM: 5}}), ride(script, {...opts, signals: {posM: 5}}));
});

test('turnsStep: params.terrain.SCORE_IN moves the hill start; SCORE_MAX follows as SCORE_IN + 10', () => {
    const rows = ride(hillRide(), {dur: 430, terrainMode: 'live', params: {terrain: {SCORE_IN: 16}}});
    // Grade and draft on from 150: the score reaches 16 at 165 (12 at 161 by default).
    assert.equal(hillOf(at(rows, 164)), null);
    assert.deepEqual(at(rows, 164).st.live.out.det.score, [15, 0]);
    assert.deepEqual(at(rows, 165).st.hill, {mode: 'flag', descent: false});
    // After the hill the score falls one a sample from 26 (not 22): flat again at 400 + 26 - 1.
    assert.equal(hillOf(at(rows, 400 + 26 - 2)), 'pause');
    assert.equal(hillOf(at(rows, 400 + 26 - 1)), null);
    assert.equal(at(rows, 300).st.live.out.det.score[0], 26);
    // An own SCORE_MAX is kept; the rest stays default.
    const own = ride(hillRide(), {dur: 430, terrainMode: 'live', params: {terrain: {SCORE_IN: 16, SCORE_MAX: 20}}});
    assert.equal(at(own, 300).st.live.out.det.score[0], 20);
    assert.equal(hillOf(at(own, 400 + 20 - 1)), null);
    // The default is the constants.
    const def = ride(hillRide(), {dur: 430, terrainMode: 'live'});
    assert.equal(hillOf(at(def, 150 + SCORE_IN - 1)), 'flag');
    assert.equal(at(def, 300).st.live.out.det.score[0], SCORE_MAX);
});

test('turnsStep: params.finish.FIN_FAR_M equals finishOpts.FIN_FAR_M, and differs from the default', () => {
    const script = ending(END_CHAOS, 2500);
    const old = ride(script, {dur: 300, finishRule: 'score', finishOpts: FAR});
    const neu = ride(script, {dur: 300, finishRule: 'score', params: {finish: FAR}});
    sameRows(neu, old);
    const def = ride(script, {dur: 300, finishRule: 'score'});
    // The finish starts earlier (further from the line) with the wider range.
    const first = rows => rows.find(r => r.st.finish).s;
    assert.ok(first(neu) < first(def), `${first(neu)} vs ${first(def)}`);
    assert.ok(JSON.stringify(neu) !== JSON.stringify(def));
});

test('turnsStep: finishOpts and params.finish together is an error (only when both are given)', () => {
    const script = ending(END_ORDERLY, 2500);
    const bad = {dur: 3, finishRule: 'score', finishOpts: FAR, params: {finish: {FIN_SCORE: 8}}};
    assert.throws(() => ride(script, bad), /finishOpts.*params|params.*finish/);
    assert.throws(() => ride(script, {...bad, params: {finish: FAR}}), /finishOpts.*params|params.*finish/);
    ride(script, {...bad, params: {finish: {}}});                 // an empty part: no conflict
    ride(script, {...bad, params: {signals: {SIG_POS_M: 5}}});    // another part: no conflict
    ride(script, {...bad, finishOpts: undefined});                // params only
});

test('turnsStep: the signals object and params.signals together is an error (a switch is not an object)', () => {
    const script = ending(END_ORDERLY, 2500);
    const bad = {dur: 3, signals: {posM: 5}, params: {signals: {SIG_POS_M: 5}}};
    assert.throws(() => ride(script, bad), /signals.*params|params.*signals/);
    assert.throws(() => ride(script, {...bad, signals: {}}), /signals.*params|params.*signals/);
    ride(script, {...bad, signals: true});                        // on, no short keys: params give the values
    ride(script, {...bad, signals: false});
    ride(script, {...bad, signals: ENGINE_DEFAULT});
    ride(script, {...bad, params: {signals: {}}});                // an empty part
    ride(script, {...bad, params: {line: {LINE_ON_M: 8}}});
});

test('turnsStep: params.signals reach the change clock (fallback and thresholds), as the old short keys do', () => {
    // The fallback: params.signals.SIG_FALLBACK_MS 14000 gives the rows of the old {fallbackMs: 14000}.
    const old = ride(sideBySide, {dur: 45, signals: {fallbackMs: 14000}});
    const neu = ride(sideBySide, {dur: 45, signals: true, params: {signals: {SIG_FALLBACK_MS: 14000}}});
    sameRows(neu, old);
    assert.equal(at(neu, 20 + 13).owner, 'Ann');
    assert.deepEqual([at(neu, 34).owner, at(neu, 34).change], ['Ben', 'next']);
    assert.notEqual(at(ride(sideBySide, {dur: 45, signals: true}), 28).owner, at(neu, 28).owner);
    // A threshold: the textbook crossing changes at 23; with SIG_TO_OUT -1 signal 1 is never on, so not before the fallback.
    assert.equal(at(ride(crossing(), {dur: 40, signals: true}), 23).owner, 'Ben');
    const strict = ride(crossing(), {dur: 40, signals: true, params: {signals: {SIG_TO_OUT: -1}}});
    assert.equal(at(strict, 23).owner, 'Ann');
    assert.equal(at(strict, 20 + fbS(true)).owner, 'Ben');
});

// Me = Ann in front, Ben and Cleo behind me; Dan, Eve and Finn `m` metres behind Cleo from 10 s, without draft data
// (noDraft: only the hold opens the gap, as in the hanging tests above).
const behindCleo = (m, from = 10, to = Infinity) => noDraft(s => (s < from || s >= to ? {order: [0, 1, 2, 3, 4, 5]} :
    {order: [0, 1, 2], extra: [{idx: 3, dx: -4 - m}, {idx: 4, dx: -6 - m}, {idx: 5, dx: -8 - m}]}), [3, 4, 5]);
const hangs = r => names(r.st.hanging);

test('turnsStep: params.line.LINE_ON_M reaches the in-line score and lineCut (a 9 m gap: out with 8, in with the default 10)', () => {
    const script = behindCleo(9);
    const def = ride(script, {selfIdx: 0, dur: 40});
    const low = ride(script, {selfIdx: 0, dur: 40, params: {line: {LINE_ON_M: 8}}});
    assert.deepEqual(hangs(at(def, 35)), []);
    assert.equal(at(def, 35).st.cut, null);
    assert.deepEqual(hangs(at(low, 35)), ['Dan', 'Eve', 'Finn']);
    assert.deepEqual(at(low, 35).st.cut, {id: ID.Dan, m: 9});
    assert.equal(at(low, 35).st.inline.riders[ID.Dan].open, true);       // the state itself (inlineStep got the value)
    assert.equal(at(def, 35).st.inline.riders[ID.Dan].open, false);
    sameRows(ride(script, {selfIdx: 0, dur: 40, params: {line: {}}}), def);
});

test('turnsStep: params.line.LINE_ON_M is the threshold of coming back: a hanging rider whose gap closes to 12 m', () => {
    // 17 m behind Cleo until 40, then 12 m. With LINE_ON_M 15 the 17 m gap cuts them off and 12 m is back (under 15);
    // with the default 10 the 12 m gap is still a full gap and they stay hanging.
    const script = s => behindCleo(s < 40 ? 17 : 12)(s);
    const high = ride(script, {selfIdx: 0, dur: 60, params: {line: {LINE_ON_M: 15}}});
    const def = ride(script, {selfIdx: 0, dur: 60});
    assert.deepEqual(hangs(at(high, 35)), ['Dan', 'Eve', 'Finn']);          // 17 m >= 15: cut off
    assert.deepEqual(hangs(at(def, 35)), ['Dan', 'Eve', 'Finn']);
    assert.deepEqual(hangs(at(def, 55)), ['Dan', 'Eve', 'Finn']);           // 12 m >= 10: still cut off
    assert.deepEqual(hangs(at(high, 55)), []);                              // 12 m < 15: back (the merged threshold)
    assert.deepEqual(names(at(high, 55).st.line), NAMES);
});

test('turnsStep: params.line.LINE_FINISHERS is `needed` when the plan gives none; the plan\'s minimumFinishers wins', () => {
    // A 60 m split behind the third rider: critical with needed 4, let go with 2 (as the test of the plan's needed above).
    const split = behindCleo(60, 5);
    const state = o => at(ride(split, {selfIdx: 0, dur: 20, ...o}), 19).st.inline.riders[ID.Dan];
    const flags = r => [r.critical, r.lost, r.open];
    assert.deepEqual(flags(state({})), [true, false, true]);
    assert.deepEqual(flags(state({params: {line: {LINE_FINISHERS: 2}}})), [false, true, false]);
    assert.deepEqual(flags(state({params: {line: {LINE_FINISHERS: 4}}})), [true, false, true]);
    // The plan's own number wins over the setting.
    assert.deepEqual(flags(state({plan: {...mkPlan(), minimumFinishers: 4}, params: {line: {LINE_FINISHERS: 2}}})), [true, false, true]);
    assert.deepEqual(flags(state({plan: {...mkPlan(), minimumFinishers: 2}, params: {line: {LINE_FINISHERS: 4}}})), [false, true, false]);
});

test('turnsStep: params.signals.SIG_RECENT_MS reaches changeObs (st.wait.obs.wFrac over the last 3 s by default)', () => {
    // Ben beside Ann, in her draft, from s 20: the change waits for the fallback (st.wait). His power rises at 23.
    const script = s => ({...sideBySide(s), power: {1: s < 23 ? 150 : 300}});
    const wait = o => at(ride(script, {dur: 30, signals: true, ...o}), 26).st.wait;
    const def = wait({});
    assert.equal(def.id, ID.Ben);
    assert.equal(def.obs.wFrac, 1);                                                   // 24-26 s: 300 W of 300
    assert.equal(wait({params: {signals: {SIG_RECENT_MS: 6000}}}).obs.wFrac, 0.83);   // 21-26 s: (2 x 150 + 4 x 300) / 6
});

test('turnsStep: params.groups reach the road groups (a 21 m gap behind Cleo splits the group with GROUP_LINK_M 20, not with the default 30)', () => {
    // Dan, Eve and Finn ride 21 m behind Cleo from 5 s: held for 30 s, then a second group. Only the settings differ.
    const script = behindCleo(21, 5);
    const count = o => at(ride(script, {selfIdx: 0, dur: 50, ...o}), 49).st.groups.groups.length;
    assert.equal(count({}), 1);
    assert.equal(count({params: {groups: {}}}), 1);
    assert.equal(count({params: {groups: {GROUP_LINK_M: 20}}}), 2);
    // and the hold: 10 s is long enough by 20 s, the default 30 s is not yet.
    const early = o => at(ride(script, {selfIdx: 0, dur: 30, ...o}), 29).st.groups.groups.length;
    assert.equal(early({params: {groups: {GROUP_LINK_M: 20}}}), 1);
    assert.equal(early({params: {groups: {GROUP_LINK_M: 20, GROUP_HOLD_MS: 10000}}}), 2);
});


// ---------- the change score (params.change, changescore.mjs) ----------

const SCORE = Object.freeze({change: Object.freeze({CHG_ON: 1})});
// The weights by term, in TERMS order (changescore.mjs DEFAULTS).
const TERM_W = [CS.W_FRONT, CS.W_S1, CS.W_S2, CS.W_S3, CS.W_S4, CS.W_POWER, CS.W_WEAK, CS.W_DRAFTFRONT, CS.W_ABREAST,
                CS.W_COMPRESS, CS.W_FROMBACK, CS.W_OLDGONE];
const termSum = tm => tm.reduce((sum, on, i) => sum + on * TERM_W[i], 0);
// Side by side as the design means it: Ann owns from 0 in the wind; Ben, the plan's next, comes to the front at 20, 2 m
// ahead of her, and both ride in the wind (draft 0); Ben at his plan watts (300 W). The harness's `sideBySide` keeps
// Ben in the draft, where neither s1 nor "abreast" is on.
const abreast = s => ({...line([[0, 0], [1, 20]])(s), draft: {0: 0, 1: 0}, power: {1: 300}});
// A ride with the three cases: the textbook crossing to Ben at 20 (at his plan watts), Cleo 2 m ahead of Ben from 60
// (both in the wind), Eve in the wind in front from 100 with Cleo 4 m behind her (a skip of Dan).
const threeCases = s => (s < 60 ? {...crossing()(s), power: {1: 300}} :
    s < 100 ? {order: [2, 1, 3, 4, 0, 5], draft: {1: 0, 2: 0}, power: {2: 300}} :
        {order: [4, 1, 3, 0, 5], extra: [{idx: 2, dx: 4}], draft: {2: 0, 4: 0}});

test('change score off: the rows are those of today', () => {
    const def = ride(threeCases, {dur: 140, signals: true});
    // The ride has all three: the clean change by the signals, the one beside by the fallback, and a skip.
    assert.deepEqual(def.filter(r => r.change && r.s > 5).map(r => [r.s, r.owner, r.change, r.st.change.via]),
                     [[23, 'Ben', 'next', 'signals'], [68, 'Cleo', 'next', 'fallback'], [103, 'Eve', 'skip', 'signals']]);
    // As the test gives them (ENGINE_DEFAULT: the harness adds no CHG_ON 0): CHG_ON 0 is today's rule; an empty part is
    // the engine's default, the account (since 3 Dec 2026).
    sameRows(ride(threeCases, {dur: 140, signals: true, change: ENGINE_DEFAULT, params: {change: {CHG_ON: 0}}}), def);
    sameRows(ride(threeCases, {dur: 140, signals: true, change: ENGINE_DEFAULT, params: {change: {}}}),
             ride(threeCases, {dur: 140, signals: true, params: SCORE}));
    assert.ok(def.every(r => !('chg' in r.st)), 'no account in the state');
    // On, it is another ride: the test above would pass on an engine that ignores the setting otherwise.
    assert.ok(JSON.stringify(ride(threeCases, {dur: 140, signals: true, params: SCORE})) !== JSON.stringify(def));
});

test('change score on: the clean next changes at 3 s by score', () => {
    const rows = ride(s => ({...crossing()(s), power: {1: 300}}), {dur: 40, signals: true, params: SCORE});
    assert.equal(at(rows, 22).owner, 'Ann');
    const r = at(rows, 23);
    assert.deepEqual([r.owner, r.since, r.change], ['Ben', 20, 'next']);
    assert.equal(r.st.change.via, 'score');
    assert.equal(T.turnDet(r.st).change.via, 'score');
    assert.equal(r.st.wait, null);
    assert.equal(r.st.chg.key, `${ID.Ben}|${T0 + 20000}|${ID.Ann}`);
    assert.ok(r.st.chg.score >= CS.THRESHOLD, String(r.st.chg.score));
});

test('change score: on by default (user, 3 Dec 2026): the engine default changes owners via \'score\'', () => {
    // Everything at the engine's default (signals on, no params): the clean next changes at 3 s by the account.
    const clean = s => ({...crossing()(s), power: {1: 300}});
    const rows = ride(clean, {dur: 40, signals: ENGINE_DEFAULT, change: ENGINE_DEFAULT});
    assert.equal(at(rows, 22).owner, 'Ann');
    const r = at(rows, 23);
    assert.deepEqual([r.owner, r.since, r.change, r.st.change.via], ['Ben', 20, 'next', 'score']);
    assert.ok(r.st.chg.score >= CS.THRESHOLD, String(r.st.chg.score));
    // The default is the account (CHG_ON 1), not today's rule (CHG_ON 0), on the ride with all three cases.
    const def = ride(threeCases, {dur: 140, signals: true, change: ENGINE_DEFAULT});
    sameRows(def, ride(threeCases, {dur: 140, signals: true, params: SCORE}));
    assert.ok(JSON.stringify(def) !== JSON.stringify(ride(threeCases, {dur: 140, signals: true})), 'not today\'s rows');
    assert.ok(def.some(x => x.st.change?.via === 'score'));
    assert.ok(!def.some(x => ['signals', 'fallback'].includes(x.st.change?.via)), 'no change by today\'s rule');
});

test('change score on: side by side changes later than the fallback', () => {
    const fb = 20 + fbS(true);
    // Today: the fallback (the signals never agree: Ben is not 3 m ahead).
    const today = ride(abreast, {dur: 45, signals: true});
    assert.deepEqual([at(today, fb).owner, at(today, fb).st.change.via], ['Ben', 'fallback']);
    // The account: front + s1 + s2 + power - abreast = 1.2 a sample from the prior 6: the 11th sample (20 + 13 s).
    const rows = ride(abreast, {dur: 45, signals: true, params: SCORE});
    for (let s = 20; s < 33; s++) {
        assert.equal(at(rows, s).owner, 'Ann', `s ${s}`);
    }
    assert.equal(at(rows, fb).owner, 'Ann');
    assert.deepEqual(at(rows, 25).st.wait.tm, [1, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0], 'front, s1, s2, power, abreast');
    const r = at(rows, 33);
    assert.deepEqual([r.owner, r.since, r.change, r.st.change.via], ['Ben', 20, 'next', 'score']);
});

test('change score on: stint change resets', () => {
    // Ann owns in the wind; Dan (two riders passed over: prior P_NEXT2) holds the front from 20, Eve (three: P_FAR)
    // from 27, Dan again from 34. Both in the draft: no change.
    const rows = ride(line([[0, 0], [3, 20], [4, 27], [3, 34]]), {dur: 42, signals: true, params: SCORE});
    assert.ok(rows.every(r => r.owner === null || r.owner === 'Ann'));
    const key = (who, since) => `${ID[who]}|${T0 + since * 1000}|${ID.Ann}`;
    // The first sample of each stint (3 s in) starts at its prior; the next one goes on from there.
    for (const [s, who, since, prior] of [[23, 'Dan', 20, CS.P_NEXT2], [30, 'Eve', 27, CS.P_FAR], [37, 'Dan', 34, CS.P_NEXT2]]) {
        const {chg, wait} = at(rows, s).st;
        assert.equal(chg.key, key(who, since), `s ${s}`);
        assert.ok(Math.abs(chg.score - (prior * CS.DECAY + termSum(wait.tm))) < 1e-9, `s ${s}: ${chg.score}`);
        const next = at(rows, s + 1).st;
        assert.equal(next.chg.key, key(who, since), `s ${s + 1}`);
        assert.ok(Math.abs(next.chg.score - (chg.score * CS.DECAY + termSum(next.wait.tm))) < 1e-9, `s ${s + 1}`);
    }
    // Before 3 s in a stint the account does not move (the floor): the last stint's account is kept unchanged.
    assert.deepEqual(at(rows, 28).st.chg, at(rows, 26).st.chg);
});

test('change score on: real hill keeps the rule', () => {
    // Side by side on a real climb (pause): Ben owns at 3 s by the rule; the account never runs.
    const script = s => ({...line([[0, 0], [1, 120]])(s), draft: {0: 0}});
    const rows = ride(script, {dur: 130, terrain: CLIMB, signals: true, params: SCORE});
    assert.equal(at(rows, 121).st.hill.mode, 'pause');
    assert.equal(at(rows, 122).owner, 'Ann');
    const r = at(rows, 123);
    assert.deepEqual([r.owner, r.since, r.change, r.st.change.via], ['Ben', 120, 'next', 'rule']);
    assert.ok(rows.every(x => x.st.wait === null && !('chg' in x.st)));
});

test('change score on: wait shows the score', () => {
    const rows = ride(abreast, {dur: 40, signals: true, params: SCORE});
    for (let s = 23; s < 33; s++) {
        const {wait, chg} = at(rows, s).st;
        assert.equal(wait.id, ID.Ben, `s ${s}`);
        assert.equal(typeof wait.sc, 'number', `s ${s}`);
        assert.equal(wait.sc, Math.round(chg.score * 10) / 10, `s ${s}`);
        assert.equal(wait.th, 10);
        assert.equal(wait.tm.length, 12);
        assert.ok(wait.tm.every(x => x === 0 || x === 1), `s ${s}`);
        // What the recording keeps (det.turn): the score, threshold and terms with the signals.
        const det = T.turnDet(at(rows, s).st).wait;
        assert.deepEqual({sc: det.sc, th: det.th, tm: det.tm}, {sc: wait.sc, th: 10, tm: wait.tm}, `s ${s}`);
        assert.deepEqual(det.on, wait.on);
    }
    assert.equal(at(rows, 32).st.wait.sc, 9.9);     // the last sample under the threshold
    assert.equal(at(rows, 23).st.wait.sc, 6.6);     // 6 x 0.9 + 1.2 (front + s1 + s2 + power - abreast)
    assert.equal(at(rows, 33).st.wait, null);
    // Off: no score in the wait nor in det.
    const off = ride(abreast, {dur: 30, signals: true});
    assert.ok(off.filter(r => r.st.wait).length > 0);
    for (const r of off.filter(x => x.st.wait)) {
        assert.deepEqual(Object.keys(r.st.wait), ['id', 'on', 'obs']);
        assert.deepEqual(Object.keys(T.turnDet(r.st).wait), ['id', 'on', 'obs']);
    }
});


// ---------- the descent sprint trigger (terrain.SPRINT_ON; on by default since 16 Dec 2026) ----------

// Race F10 (10 Dec 2026): on a descent roller a rider who is not the plan's next rode to the front for ~14 s and the
// change signals made him owner; riders drop back and sprint forward on descents. A descent roller of the route profile
// from 10 on.
const DESC_ROLLER = s => ({hill: s >= 10 ? {kind: 'descent', roller: true} : null});
const changesOf = rows => rows.filter(r => r.change && r.s > 5).map(r => [r.s, r.owner, r.change, r.st.change.via]);

// The live descent script (Ann in front to 100 at 42 km/h, then -6 % at 55 km/h, Dan at
// the front from 120): the live descent roller starts at 111, Ann owns until Dan's change. `sprint` [idx, W, from, to):
// that rider's power for those seconds (the others ride 250 W, I ride 200 W; my own sprint is me.power). `flat`: 42 km/h
// and no grade throughout.
const sprintRide = ([idx, w, a, b] = [], {flat = false} = {}) => s => {
    const sc = {...(s < 100 ? {...line([[0, 0]])(s), draft: {0: 0}} : crossing({to: 3})(s - 100)),
                me: flat || s < 100 ? {speed: 42} : {speed: 55, grade: -6}};
    if (idx === undefined || s < a || s >= b) {
        return sc;
    }
    return idx === 5 ? {...sc, me: {...sc.me, power: w}} : {...sc, power: {...sc.power, [idx]: w}};
};
// The descent hold's script: sprintRide's live descent with `to` at the front from 120 (crossing({to}) shifted by 100 s;
// default Dan) and power spans [[idx, W, from, to), ...] (idx 5: me).
const holdRide = ({to = 3, spans = []} = {}) => s => {
    let sc = {...(s < 100 ? {...line([[0, 0]])(s), draft: {0: 0}} : crossing({to})(s - 100)),
              me: s < 100 ? {speed: 42} : {speed: 55, grade: -6}};
    for (const [idx, w, a, b] of spans) {
        if (s >= a && s < b) {
            sc = idx === 5 ? {...sc, me: {...sc.me, power: w}} : {...sc, power: {...sc.power, [idx]: w}};
        }
    }
    return sc;
};
// The sprint tests keep the descent a roller for ROLLER_S (45) samples, the roller they were written for (111 to 155):
// with the default ROLLER_DOWN_S 15 it is real from 126 anyway, and 'flag' at 140 would no longer show that no sprint
// fired (11 Dec 2026, ROLLER_DOWN_S 15 the default).
const ROLLER_45 = Object.freeze({ROLLER_DOWN_S: ROLLER_S});
// The defaults before 16 Dec 2026 (the user's pick "W/kg + Halten 0.7" made SPRINT_ON 1, SPRINT_F 1.75, SPRINT_WKG 1 and
// HOLD_LO 0.7 the shipped setting; on 17 Dec 2026 SPRINT_OWN 1 replaced the median test). The sprint, W/kg and hold
// tests below were written for them: SPRINT_OPTS, sprintOn, sprintKeys and holdKeys start from OLD, so "off" and
// "without" in their names mean these values, and the sprint is the median test. The shipped configuration has its
// own test.
const OLD = Object.freeze({SPRINT_ON: 0, SPRINT_F: 2, SPRINT_WKG: 0, HOLD_LO: 0, SPRINT_OWN: 0});
const SPRINT_OPTS = Object.freeze({dur: 160, signals: true, terrainMode: 'live', params: {terrain: {...ROLLER_45, ...OLD}}});
const sprintOn = level => ({terrain: {...ROLLER_45, ...OLD, SPRINT_ON: level}});
const laterChanges = rows => changesOf(rows).filter(c => c[0] > 100);
const DAN_SKIP = [[123, 'Dan', 'skip', 'signals']];

test('SPRINT_ON 0 (roller 45 pinned): a sprint changes nothing; the live state has no sprint counts', () => {
    const rows = ride(sprintRide([3, 600, 113, 118]), SPRINT_OPTS);
    assert.deepEqual(laterChanges(rows), DAN_SKIP);
    assert.equal(hillOf(at(rows, 117)), 'flag');
    assert.equal(hillOf(at(rows, 155)), 'flag');
    assert.equal(hillOf(at(rows, 156)), 'pause');
    assert.ok(rows.every(r => !('spr' in r.st.live)), 'no spr in st.live');
    sameRows(ride(sprintRide([3, 600, 113, 118]), {...SPRINT_OPTS, params: sprintOn(0)}), rows);
});

test('shipped configuration (no params: ROLLER_DOWN_S 15, the own-baseline sprint, the hold at 0.7)', () => {
    const SHIP = {dur: 160, signals: true, terrainMode: 'live'};
    // No sprint: the live descent roller starts at 111; 15 samples of 'flag' (111 to 125), real from 126.
    const rows = ride(sprintRide(), SHIP);
    assert.equal(hillOf(at(rows, 125)), 'flag');
    assert.equal(hillOf(at(rows, 126)), 'pause');
    // The user's picks (16 Dec 2026, "W/kg + Halten 0.7", run #104; 17 Dec 2026, the own-baseline sprint, run #109):
    // no params gives the rows of these five keys.
    const pick = {terrain: {SPRINT_ON: 1, SPRINT_F: 1.75, SPRINT_WKG: 1, HOLD_LO: 0.7, SPRINT_OWN: 1}};
    const dan = sprintRide([3, 600, 113, 118]);
    sameRows(ride(dan, SHIP), ride(dan, {...SHIP, params: pick}));
    // The descent from 85 (real from 111); Ben, Ann's next, in front from 120. Eve rolls behind at 100 W (115 to 129,
    // 0.33 of her 300 W) and jumps to 600 W (2.0 times, 8.6 W/kg) for 4 samples (130 to 133), while Ann, the owner,
    // rides in her range (250 of her 300 W).
    const run = holdRide({to: 1, spans: [[4, 100, 115, 130], [4, 600, 130, 134]]});
    const eve = s => ({...run(s), me: s < 85 ? {speed: 42} : {speed: 55, grade: -6}});
    const held = ride(eve, SHIP);
    sameRows(held, ride(eve, {...SHIP, params: pick}));
    // The jump is seen at its fourth sample (median test: never, 4 of 5), and the turn stays with Ann.
    assert.equal(held.find(r => r.st.live?.hill?.sprint === true)?.s, 133);
    assert.deepEqual(changesOf(held), []);
});

test('SPRINT_ON 1: a sprint of a rider of my chain (not the owner) makes the descent roller real; no change, the dash', () => {
    const rows = ride(sprintRide([3, 600, 113, 118]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.equal(hillOf(at(rows, 116)), 'flag');
    assert.deepEqual(at(rows, 117).st.hill, {mode: 'pause', descent: true});
    assert.equal(T.terrainDet(at(rows, 117).st).mode, 'pause');
    assert.deepEqual(laterChanges(rows), []);
    assert.equal(at(rows, 122).reason, null);
    assert.equal(at(rows, 122).st.disp, null);
    assert.equal(at(rows, 123).st.disp.why, 'front');
    assert.equal(at(rows, 123).reason, 'descent');
    assert.equal(at(rows, 123).st.change, null);
});

test('SPRINT_ON 2: on a descent roller as SPRINT_ON 1', () => {
    const rows = ride(sprintRide([3, 600, 113, 118]), {...SPRINT_OPTS, params: sprintOn(2)});
    assert.equal(hillOf(at(rows, 116)), 'flag');
    assert.deepEqual(at(rows, 117).st.hill, {mode: 'pause', descent: true});
    assert.equal(T.terrainDet(at(rows, 117).st).mode, 'pause');
    assert.deepEqual(laterChanges(rows), []);
});

test('SPRINT_ON 1: the owner sprinting is no sprint', () => {
    const rows = ride(sprintRide([0, 600, 113, 118]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.deepEqual(laterChanges(rows), DAN_SKIP);
    assert.equal(hillOf(at(rows, 117)), 'flag');
    assert.equal(hillOf(at(rows, 140)), 'flag');
    assert.ok(rows.every(r => !r.st.disp), 'no climb display');
});

test('SPRINT_ON 1: a sprinter is at least SPRINT_F times the others\' median (2 x 250 W)', () => {
    const under = ride(sprintRide([3, 499, 113, 118]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.deepEqual(laterChanges(under), DAN_SKIP);
    assert.equal(hillOf(at(under, 117)), 'flag');
    const on = ride(sprintRide([3, 500, 113, 118]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.equal(hillOf(at(on, 117)), 'pause');
    assert.deepEqual(laterChanges(on), []);
});

test('SPRINT_ON 1: 4 samples are no sprint (SPRINT_S 5)', () => {
    const rows = ride(sprintRide([3, 600, 113, 117]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.deepEqual(laterChanges(rows), DAN_SKIP);
    assert.equal(hillOf(at(rows, 117)), 'flag');
    assert.equal(hillOf(at(rows, 140)), 'flag');
});

test('SPRINT_ON 1: my own sprint counts (I ride in my chain)', () => {
    const rows = ride(sprintRide([5, 600, 113, 118]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.equal(hillOf(at(rows, 116)), 'flag');
    assert.equal(hillOf(at(rows, 117)), 'pause');
});

test('SPRINT_ON 1: the front rider who is not the owner sprints: the owner decides, not the front', () => {
    const rows = ride(sprintRide([3, 600, 119, 124]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.equal(hillOf(at(rows, 122)), 'flag');
    assert.equal(hillOf(at(rows, 123)), 'pause');
    assert.deepEqual(laterChanges(rows), []);
    assert.equal(at(rows, 123).st.disp.why, 'front');
    assert.deepEqual(laterChanges(ride(sprintRide([3, 600, 119, 124]), SPRINT_OPTS)), DAN_SKIP);
});

test('SPRINT_ON 2: a sprint while the descent score builds starts a real descent; SPRINT_ON 1 waits for the roller', () => {
    const two = ride(sprintRide([3, 600, 101, 106]), {...SPRINT_OPTS, params: sprintOn(2)});
    assert.equal(hillOf(at(two, 104)), null);
    assert.deepEqual(at(two, 105).st.hill, {mode: 'pause', descent: true});
    assert.deepEqual(at(two, 105).st.live.out.det.score, [0, 6]);
    assert.deepEqual(laterChanges(two), []);
    assert.equal(at(two, 123).st.disp.why, 'front');
    const one = ride(sprintRide([3, 600, 101, 106]), {...SPRINT_OPTS, params: sprintOn(1)});
    assert.equal(hillOf(at(one, 110)), null);
    assert.equal(hillOf(at(one, 111)), 'flag');
    assert.equal(hillOf(at(one, 140)), 'flag');
    assert.deepEqual(laterChanges(one), DAN_SKIP);
});

test('SPRINT_ON 2: a sprint on the flat starts no hill', () => {
    const rows = ride(sprintRide([3, 600, 101, 140], {flat: true}), {...SPRINT_OPTS, params: sprintOn(2)});
    assert.ok(rows.every(r => hillOf(r) === null), 'no hill');
    assert.deepEqual(turnRows(rows), turnRows(ride(sprintRide([3, 600, 101, 140], {flat: true}), SPRINT_OPTS)));
});

test('SPRINT_ON 2: the route profile\'s terrain (terrainMode profile) knows no sprint', () => {
    const opts = {...SPRINT_OPTS, terrainMode: 'profile', terrain: DESC_ROLLER};
    sameRows(ride(sprintRide([3, 600, 113, 118]), {...opts, params: sprintOn(2)}), ride(sprintRide([3, 600, 113, 118]), opts));
});


// ---------- the sprint in W/kg (terrain.SPRINT_WKG, on since 16 Dec 2026) and the coasting puller (SPRINT_COAST_WKG) ------

// Plan weights: Dan 100 kg, Eve 50 kg, the rest 70. The others ride 250 W (3.57 W/kg; Dan 2.5, Eve 5.0), I ride 200 W.
const weighed = (w = {}) => {
    const plan = mkPlan();
    return {...plan, riders: plan.riders.map(r => (r.name in w ? {...r, weight: w[r.name]} : r))};
};
const HEAVY = weighed({Dan: 100, Eve: 50});
const sprintKeys = (keys, plan = mkPlan()) => ({...SPRINT_OPTS, plan, params: {terrain: {...ROLLER_45, ...OLD, ...keys}}});
const WKG_ON = Object.freeze({SPRINT_ON: 1, SPRINT_WKG: 1});
const COAST_ON = Object.freeze({SPRINT_ON: 1, SPRINT_COAST_WKG: 1});
// One more rider's power on top of a sprint script: [idx, W, from, to).
const alsoPower = (script, [idx, w, a, b]) => s => {
    const sc = script(s);
    return s >= a && s < b ? {...sc, power: {...sc.power, [idx]: w}} : sc;
};

test('SPRINT_WKG 1: Dan at 600 W is a sprint in watts, at 6.0 W/kg under 2 x 3.57 no sprint', () => {
    const w = ride(sprintRide([3, 600, 113, 118]), sprintKeys({SPRINT_ON: 1}, HEAVY));
    assert.equal(hillOf(at(w, 116)), 'flag');
    assert.equal(hillOf(at(w, 117)), 'pause');
    assert.deepEqual(laterChanges(w), []);
    const wkg = ride(sprintRide([3, 600, 113, 118]), sprintKeys(WKG_ON, HEAVY));
    assert.equal(hillOf(at(wkg, 117)), 'flag');
    assert.equal(hillOf(at(wkg, 155)), 'flag');
    assert.equal(hillOf(at(wkg, 156)), 'pause');
    assert.deepEqual(laterChanges(wkg), DAN_SKIP);
});

test('SPRINT_WKG 1: the factor on the others\' median W/kg (Dan 715 W against 714 W)', () => {
    assert.equal(hillOf(at(ride(sprintRide([3, 715, 113, 118]), sprintKeys(WKG_ON, HEAVY)), 117)), 'pause');
    assert.equal(hillOf(at(ride(sprintRide([3, 714, 113, 118]), sprintKeys(WKG_ON, HEAVY)), 117)), 'flag');
});

test('SPRINT_WKG 1: a light rider sprints in W/kg below the watts line; my own sprint counts', () => {
    assert.equal(hillOf(at(ride(sprintRide([4, 360, 113, 118]), sprintKeys({SPRINT_ON: 1}, HEAVY)), 117)), 'flag');
    assert.equal(hillOf(at(ride(sprintRide([4, 360, 113, 118]), sprintKeys(WKG_ON, HEAVY)), 117)), 'pause');
    assert.equal(hillOf(at(ride(sprintRide([4, 357, 113, 118]), sprintKeys(WKG_ON, HEAVY)), 117)), 'flag');
    assert.equal(hillOf(at(ride(sprintRide([5, 600, 113, 118]), sprintKeys(WKG_ON, HEAVY)), 117)), 'pause');
    const keys = {...WKG_ON, SPRINT_F: 1.75, SPRINT_MIN_WKG: 3.5};
    assert.equal(hillOf(at(ride(sprintRide([4, 315, 113, 118]), sprintKeys(keys, HEAVY)), 117)), 'pause');
    assert.equal(hillOf(at(ride(sprintRide([4, 312, 113, 118]), sprintKeys(keys, HEAVY)), 117)), 'flag');
});

test('SPRINT_WKG 1: a plan without weights never fires in W/kg; watts mode does not read them', () => {
    const light = weighed({Ann: 0, Ben: 0, Cleo: 0, Dan: 0, Eve: 0, Finn: 0});
    const base = ride(sprintRide([3, 600, 113, 118]), sprintKeys({}, light));
    assert.deepEqual(turnRows(ride(sprintRide([3, 600, 113, 118]), sprintKeys(WKG_ON, light))), turnRows(base));
    assert.equal(hillOf(at(ride(sprintRide([3, 600, 113, 118]), sprintKeys({SPRINT_ON: 1}, light)), 117)), 'pause');
});

test('SPRINT_COAST_WKG 1: a sprint needs the owner under 1 W/kg in one of its 5 samples', () => {
    const dan = sprintRide([3, 600, 113, 118]);
    const steady = ride(dan, sprintKeys(COAST_ON));
    assert.equal(hillOf(at(steady, 117)), 'flag');
    assert.equal(hillOf(at(steady, 156)), 'pause');
    assert.equal(hillOf(at(ride(alsoPower(dan, [0, 60, 117, 118]), sprintKeys(COAST_ON)), 117)), 'pause');
    assert.equal(hillOf(at(ride(alsoPower(dan, [0, 60, 113, 114]), sprintKeys(COAST_ON)), 117)), 'pause');
    assert.equal(hillOf(at(ride(alsoPower(dan, [0, 60, 112, 113]), sprintKeys(COAST_ON)), 117)), 'flag');
    assert.equal(hillOf(at(ride(alsoPower(dan, [0, 70, 117, 118]), sprintKeys(COAST_ON)), 117)), 'flag');
    assert.equal(hillOf(at(ride(alsoPower(dan, [0, 69, 117, 118]), sprintKeys(COAST_ON)), 117)), 'pause');
});

test('SPRINT_COAST_WKG 1: the owner is the puller; another rider coasting, or no plan weight, is no coasting', () => {
    const ben = alsoPower(sprintRide([3, 600, 113, 118]), [1, 0, 110, 118]);
    assert.equal(hillOf(at(ride(ben, sprintKeys(COAST_ON)), 117)), 'flag');
    assert.equal(hillOf(at(ride(ben, sprintKeys({SPRINT_ON: 1})), 117)), 'pause');
    const ann = alsoPower(sprintRide([3, 600, 113, 118]), [0, 0, 117, 118]);
    assert.equal(hillOf(at(ride(ann, sprintKeys(COAST_ON, weighed({Ann: 0}))), 117)), 'flag');
});

test('SPRINT_COAST_WKG 1: the live state counts the samples since the owner coasted; the dash as SPRINT_ON 1', () => {
    const rows = ride(alsoPower(sprintRide([3, 600, 113, 118]), [0, 60, 117, 118]), sprintKeys(COAST_ON));
    assert.deepEqual([116, 117, 118].map(s => at(rows, s).st.live.low), [5, 0, 1]);
    assert.equal(at(rows, 122).st.disp, null);
    assert.equal(at(rows, 123).st.disp.why, 'front');
    assert.deepEqual(laterChanges(rows), []);
});

test('SPRINT_WKG and SPRINT_COAST_WKG without SPRINT_ON change nothing; the live state has no low', () => {
    const rows = ride(sprintRide([3, 600, 113, 118]), sprintKeys({SPRINT_WKG: 1, SPRINT_COAST_WKG: 1}));
    sameRows(rows, ride(sprintRide([3, 600, 113, 118]), sprintKeys({})));
    assert.ok(rows.every(r => !('low' in r.st.live)), 'no low in st.live');
});


// ---------- the descent hold (terrain.HOLD_LO, HOLD_HI; on since 16 Dec 2026) ----------

// Ann owns from the start and rides 250 W, 0.833 of her plan's 300 W. R0: the live descent is real from 111.
const R0 = Object.freeze({ROLLER_DOWN_S: 0});
const holdKeys = terrain => ({dur: 160, signals: true, terrainMode: 'live', params: {terrain: {...OLD, ...terrain}}});
const HELD = Object.freeze({mode: 'pause', descent: true, hold: true});
const holding = rows => rows.filter(r => r.st.hill.hold === true).map(r => r.s);
const fromTo = (a, b) => [...Array(b - a + 1).keys()].map(k => a + k);

test('hold 1: without the hold, Dan at the front of a real descent starts the display at 123', () => {
    const rows = ride(holdRide(), holdKeys(R0));
    assert.equal(hillOf(at(rows, 110)), null);
    assert.ok(rows.filter(r => r.s >= 111).every(r => hillOf(r) === 'pause'), 'pause from 111');
    assert.ok(rows.filter(r => r.s < 123).every(r => !r.st.disp), 'no display before 123');
    const r = at(rows, 123);
    assert.equal(r.st.disp.why, 'front');
    assert.equal(r.reason, 'descent');
    assert.deepEqual([r.owner, r.since], ['Dan', 120]);
    assert.deepEqual(changesOf(rows), []);
});

test('hold 2: HOLD_LO 0.8, Ann in her range: her countdown runs on, no display, no change', () => {
    const rows = ride(holdRide(), holdKeys({...R0, HOLD_LO: 0.8}));
    const on = rows.filter(r => r.s >= 111);
    assert.equal(on.length, 49);
    for (const r of on) {
        assert.deepEqual(r.st.hill, HELD, `s ${r.s}`);
        assert.deepEqual([r.owner, r.since, r.reason], ['Ann', 0, null], `s ${r.s}`);
    }
    assert.ok(rows.every(r => !r.st.disp), 'no display');
    assert.deepEqual(changesOf(rows), []);
    assert.equal(T.terrainDet(at(rows, 123).st).hold, true);
    assert.deepEqual(at(rows, 123).st.live.pul, {id: ID.Ann, f: Array(5).fill(250 / 300)});
});

test('hold 3: HOLD_LO 0.85: Ann at 0.833 is out of range (today\'s rows); at 255 W (0.85) she holds', () => {
    const out = ride(holdRide(), holdKeys({...R0, HOLD_LO: 0.85}));
    assert.deepEqual(holding(out), []);
    assert.deepEqual(turnRows(out), turnRows(ride(holdRide(), holdKeys(R0))));
    const rows = ride(holdRide({spans: [[0, 255, 0, 160]]}), holdKeys({...R0, HOLD_LO: 0.85}));
    assert.deepEqual(holding(rows), fromTo(111, 159));
    assert.ok(rows.every(r => !r.st.disp), 'no display');
});

test('hold 4: Ann eases off at 130: the hold ends in that step and the display starts with Dan since 120', () => {
    const rows = ride(holdRide({spans: [[0, 100, 130, 160]]}), holdKeys({...R0, HOLD_LO: 0.8}));
    assert.deepEqual(holding(rows).filter(s => s <= 134), fromTo(111, 129));
    for (const r of rows.filter(x => x.s >= 111 && x.s <= 129)) {
        assert.deepEqual([r.owner, r.reason], ['Ann', null], `s ${r.s}`);
    }
    const r = at(rows, 130);
    assert.equal(r.st.disp.why, 'front');
    assert.equal(r.reason, 'descent');
    assert.deepEqual([r.owner, r.since], ['Dan', 120]);
    assert.deepEqual(changesOf(rows), []);
    // During the display its leader Dan is the puller; from 135 he is in range and st.hill shows the hold, which does
    // nothing to a display that is on: it stays, with the dash.
    assert.equal(at(rows, 135).st.hill.hold, true);
    assert.ok(rows.filter(x => x.s >= 130).every(x => x.st.disp && x.reason === 'descent'), 'the display stays');
});

test('hold 5: Ann sprints at 130: the mean of 5 holds her to 131 (1.07, 1.3), the display from 132', () => {
    const rows = ride(holdRide({spans: [[0, 600, 130, 160]]}), holdKeys({...R0, HOLD_LO: 0.8}));
    for (const s of [130, 131]) {
        assert.deepEqual([at(rows, s).owner, at(rows, s).reason], ['Ann', null], `s ${s}`);
        assert.equal(at(rows, s).st.hill.hold, true, `s ${s}`);
        assert.equal(at(rows, s).st.disp, null, `s ${s}`);
    }
    assert.equal(at(rows, 132).st.disp.why, 'front');
    assert.ok(!('hold' in at(rows, 132).st.hill));
});

test('hold 6: Ben, Ann\'s next, at the front: the rule makes him owner at 123; the hold keeps Ann until she eases off', () => {
    assert.deepEqual(changesOf(ride(holdRide({to: 1}), holdKeys(R0))), [[123, 'Ben', 'next', 'rule']]);
    const held = ride(holdRide({to: 1}), holdKeys({...R0, HOLD_LO: 0.8}));
    assert.deepEqual(changesOf(held), []);
    assert.deepEqual(holding(held), fromTo(111, 159));
    const eased = ride(holdRide({to: 1, spans: [[0, 100, 130, 160]]}), holdKeys({...R0, HOLD_LO: 0.8}));
    assert.deepEqual(changesOf(eased), [[130, 'Ben', 'next', 'rule']]);
    assert.equal(at(eased, 130).since, 120);
});

test('hold 7: a sprint in the roller makes it real and latched: no hold, the display at 123', () => {
    const rows = ride(sprintRide([3, 600, 113, 118]), holdKeys({ROLLER_DOWN_S: 45, SPRINT_ON: 1, HOLD_LO: 0.8}));
    assert.equal(hillOf(at(rows, 117)), 'pause');
    assert.equal(at(rows, 117).st.live.hill.sprint, true);
    assert.deepEqual(holding(rows), []);
    assert.equal(at(rows, 123).st.disp.why, 'front');
    assert.deepEqual(changesOf(rows), []);
});

test('hold 8: Eve sprints on the real descent: the hold ends at 134 for the rest of it, the display starts', () => {
    const rows = ride(holdRide({spans: [[4, 600, 130, 135]]}), holdKeys({...R0, SPRINT_ON: 1, HOLD_LO: 0.8}));
    assert.deepEqual(holding(rows), fromTo(111, 133));
    const r = at(rows, 134);
    assert.equal(r.st.disp.why, 'front');
    assert.equal(r.reason, 'descent');
    assert.deepEqual(changesOf(rows), []);
});

test('hold 9: the shipped roller of 15: a roller is never held; the new owner holds after 5 samples of his', () => {
    const rows = ride(holdRide(), holdKeys({HOLD_LO: 0.8}));
    assert.deepEqual(laterChanges(rows), DAN_SKIP);
    assert.equal(holding(rows)[0], 128);
});

test('hold 10: HOLD_LO 0 is today; the live state has no pul', () => {
    const rows = ride(holdRide(), holdKeys({...R0, HOLD_LO: 0}));
    sameRows(rows, ride(holdRide(), holdKeys(R0)));
    assert.ok(rows.every(r => !('pul' in r.st.live)), 'no pul in st.live');
});

test('hold 11: the route profile\'s terrain (terrainMode profile) knows no hold', () => {
    const opts = {dur: 160, signals: true, terrainMode: 'profile', terrain: hills([[100, 300]], 'descent')};
    sameRows(ride(holdRide(), {...opts, params: {terrain: {HOLD_LO: 0.8}}}),
             ride(holdRide(), {...opts, params: {terrain: {HOLD_LO: 0}}}));
});

// The stay (review of Task 5, 14 Dec 2026, I1): a sprint ended the hold and in the same step the owner rules made the
// plan's next the owner, though the puller still rode his power. Now the owner rules stay off until he eases off.
const TH = Object.freeze({...R0, SPRINT_ON: 1, HOLD_LO: 0.8});
const STAY = Object.freeze({mode: 'pause', descent: true, stay: true});
const staying = rows => rows.filter(r => r.st.hill.stay === true).map(r => r.s);
// holdRide whose sample of me has 42 km/h and no grade from second `end` on (its other keys kept).
const endRide = (end, o) => {
    const run = holdRide(o);
    return s => {
        const sc = run(s);
        return s >= end ? {...sc, me: {...sc.me, speed: 42, grade: 0}} : sc;
    };
};

test('hold 12: a sprint on a held descent never hands the turn over (review I1)', () => {
    for (const spans of [[[4, 600, 130, 135]], [[1, 600, 130, 135]]]) {
        const rows = ride(holdRide({to: 1, spans}), holdKeys(TH));
        const who = `sprinter ${spans[0][0]}`;
        assert.deepEqual(changesOf(rows), [], who);
        assert.deepEqual(holding(rows), fromTo(111, 133), who);
        assert.deepEqual(staying(rows), fromTo(134, 159), who);
        assert.ok(rows.every(r => !r.st.disp), `no display, ${who}`);
        for (const r of rows.filter(x => x.s >= 111)) {
            assert.deepEqual([r.owner, r.since, r.reason], ['Ann', 0, null], `s ${r.s}, ${who}`);
        }
        assert.deepEqual(at(rows, 134).st.hill, STAY, who);
        assert.equal(at(rows, 134).st.live.hill.sprint, true, who);
        assert.ok(!at(rows, 133).st.live.hill.sprint, who);
        assert.equal(T.terrainDet(at(rows, 134).st).stay, true, who);
    }
});

test('hold 13: after the sprint the turn passes when the puller eases off', () => {
    const rows = ride(holdRide({to: 1, spans: [[4, 600, 130, 135], [0, 100, 140, 160]]}), holdKeys(TH));
    assert.deepEqual(changesOf(rows), [[140, 'Ben', 'next', 'rule']]);
    assert.equal(at(rows, 140).since, 120);
    assert.deepEqual(staying(rows), [...fromTo(134, 139), ...fromTo(145, 159)]);
    assert.deepEqual(at(rows, 140).st.hill, {mode: 'pause', descent: true});
});

test('hold 14: a real handover after the descent still happens', () => {
    const rows = ride(endRide(140, {to: 1, spans: [[4, 600, 130, 135]]}), {...holdKeys(TH), dur: 220});
    assert.ok(rows.filter(r => r.s >= 111 && r.s <= 160).every(r => hillOf(r) === 'pause'), 'pause to 160');
    assert.ok(rows.filter(r => r.s >= 161).every(r => hillOf(r) === null), 'no hill from 161');
    assert.deepEqual(holding(rows), fromTo(111, 133));
    assert.deepEqual(staying(rows), fromTo(134, 160));
    for (const r of rows.filter(x => x.s >= 111 && x.s <= 160)) {
        assert.deepEqual([r.owner, r.since], ['Ann', 0], `s ${r.s}`);
    }
    assert.deepEqual(changesOf(rows), [[161, 'Ben', 'next', 'signals']]);
    const r = at(rows, 161);
    assert.deepEqual(r.st.change, {kind: 'next', from: ID.Ann, to: ID.Ben, via: 'signals'});
    assert.equal(r.since, 120);
    assert.deepEqual([at(rows, 219).owner, at(rows, 219).since], ['Ben', 120]);
    assert.ok(rows.every(x => !x.st.disp), 'no display');
});

test('hold 15: the puller\'s own surge keeps the turn too', () => {
    const rows = ride(holdRide({to: 1, spans: [[0, 600, 130, 160]]}), holdKeys({...R0, HOLD_LO: 0.8}));
    assert.deepEqual(changesOf(rows), []);
    assert.deepEqual(holding(rows), fromTo(111, 131));
    assert.deepEqual(staying(rows), fromTo(132, 159));
    assert.ok(rows.every(r => !r.st.disp), 'no display');
    const back = ride(holdRide({to: 1, spans: [[0, 600, 130, 135], [0, 100, 140, 160]]}), holdKeys({...R0, HOLD_LO: 0.8}));
    assert.deepEqual(staying(back), fromTo(132, 136));
    assert.deepEqual(holding(back).filter(s => s >= 132 && s <= 139), fromTo(137, 139));
    assert.deepEqual(changesOf(back), [[140, 'Ben', 'next', 'rule']]);
    assert.equal(at(back, 140).since, 120);
});

test('hold 16: stay does not block the display', () => {
    const rows = ride(holdRide({spans: [[4, 600, 130, 135]]}), holdKeys(TH));
    const r = at(rows, 134);
    assert.deepEqual(r.st.hill, STAY);
    assert.equal(r.st.disp.why, 'front');
    assert.ok(rows.filter(x => x.s >= 134).every(x => x.st.disp), 'the display stays on to 159');
    assert.deepEqual(changesOf(rows), []);
});

test('hold 17: without the hold no stay', () => {
    const rows = ride(holdRide({to: 1, spans: [[4, 600, 130, 135]]}), holdKeys({...R0, SPRINT_ON: 1}));
    assert.deepEqual(changesOf(rows), [[123, 'Ben', 'next', 'rule']]);
    assert.ok(rows.every(r => !('stay' in r.st.hill)), 'no stay key');
});


// ---------- a rider without plan data is out of the descent rules only for himself (the user, 17 Dec 2026) ----------

// "Nur für ihn": a plan rider without a value switches the descent rules off for himself, never for the team; without a
// weight a rider is judged against himself in watts, W/kg only where riders are compared. There is no plan-data gate:
// each rule reads only what it needs of the one rider it reads it of. SHIPPED: the shipped setting these tests were
// written for (16 Dec 2026, the W/kg sprint against the others' median), so SPRINT_OWN 0 is pinned: since 17 Dec 2026
// the own-baseline sprint is shipped (shipped configuration, above).
const SHIPPED = Object.freeze({dur: 160, signals: true, terrainMode: 'live', params: {terrain: {SPRINT_OWN: 0}}});
// The ride of `shipped configuration` up to 17 Dec 2026: the descent from 85 (real from 111), Ann owns, Ben, her next,
// in front from 120; Eve sprints 600 W (130 to 134).
const EVE_RUN = holdRide({to: 1, spans: [[4, 600, 130, 135]]});
const EVE_RIDE = s => ({...EVE_RUN(s), me: s < 85 ? {speed: 42} : {speed: 55, grade: -6}});
// sprintRide's live descent roller from 111, Dan sprints 600 W (113 to 117).
const DAN_RIDE = sprintRide([3, 600, 113, 118]);
// mkPlan() with the named riders' fields replaced (`all`: every rider's).
const planWith = (fields = {}, all = null) => {
    const plan = mkPlan();
    return {...plan, riders: plan.riders.map(r => ({...r, ...all, ...fields[r.name]}))};
};
const NO_KG = {weight: 0};
const NO_W = {watts: null};
const hillsOf = rows => rows.map(r => r.st.hill);
const sameTurns = (rows, base, msg) => {
    assert.deepEqual(turnRows(rows), turnRows(base), msg);
    assert.deepEqual(hillsOf(rows), hillsOf(base), msg);
};
const sprintSeen = rows => rows.filter(r => r.st.live?.hill?.sprint === true).map(r => r.s);

test('per rider P1: the full plan holds Ann 111 to 133, Eve\'s sprint is seen at 134, she stays to 159', () => {
    const rows = ride(EVE_RIDE, {...SHIPPED, plan: planWith()});
    assert.deepEqual(changesOf(rows), []);
    assert.deepEqual(holding(rows), fromTo(111, 133));
    assert.deepEqual(staying(rows), fromTo(134, 159));
    assert.equal(sprintSeen(rows)[0], 134);
});

test('per rider P2-P3, P5: no weight for anybody, for Eve, or Eve with one other: her sprint is not seen, Ann holds', () => {
    for (const [what, plan] of [['every rider', planWith({}, NO_KG)],
                                ['Eve', planWith({Eve: NO_KG})],
                                ['Ben, Cleo, Dan, Finn', planWith({Ben: NO_KG, Cleo: NO_KG, Dan: NO_KG, Finn: NO_KG})]]) {
        const rows = ride(EVE_RIDE, {...SHIPPED, plan});
        assert.deepEqual(changesOf(rows), [], what);
        assert.deepEqual(holding(rows), fromTo(111, 159), what);
        assert.deepEqual(staying(rows), [], what);
        assert.deepEqual(sprintSeen(rows), [], what);
        sameTurns(rows, ride(EVE_RIDE, {...SHIPPED, plan, params: {terrain: {SPRINT_ON: 0}}}), what);
    }
});

test('per rider P4, P6: a missing value of the owner\'s weight or of a rider who neither pulls nor sprints changes nothing', () => {
    const full = ride(EVE_RIDE, {...SHIPPED, plan: planWith()});
    for (const [what, fields] of [['Ann weight 0', {Ann: NO_KG}],
                                  ['Cleo weight undefined', {Cleo: {weight: undefined}}],
                                  ['Cleo watts 0', {Cleo: {watts: 0}}],
                                  ['Eve watts null', {Eve: NO_W}],
                                  ['Cleo, Dan, Finn weight 0', {Cleo: NO_KG, Dan: NO_KG, Finn: NO_KG}]]) {
        sameTurns(ride(EVE_RIDE, {...SHIPPED, plan: planWith(fields)}), full, what);
    }
});

test('per rider P7-P8: the owner without plan watts is not held; Ben takes the turn at 123 and holds himself from 128', () => {
    const ann = ride(EVE_RIDE, {...SHIPPED, plan: planWith({Ann: NO_W})});
    assert.deepEqual(changesOf(ann), [[123, 'Ben', 'next', 'rule']]);
    assert.deepEqual(holding(ann), fromTo(128, 133));
    assert.deepEqual(staying(ann), fromTo(134, 159));
    const none = ride(EVE_RIDE, {...SHIPPED, plan: planWith({}, NO_W)});
    assert.deepEqual(changesOf(none), [[123, 'Ben', 'next', 'rule']]);
    assert.deepEqual(holding(none), []);
    assert.deepEqual(staying(none), []);
});

test('per rider P9-P11: Dan\'s sprint in the roller needs his weight and the others\', never plan watts', () => {
    const full = ride(DAN_RIDE, {...SHIPPED, plan: planWith()});
    assert.equal(hillOf(at(full, 116)), 'flag');
    assert.equal(hillOf(at(full, 117)), 'pause');
    assert.deepEqual(changesOf(full), []);
    assert.equal(full.find(r => r.st.disp)?.s, 123);
    for (const [what, plan] of [['Dan', planWith({Dan: NO_KG})], ['every rider', planWith({}, NO_KG)]]) {
        const rows = ride(DAN_RIDE, {...SHIPPED, plan});
        assert.equal(hillOf(at(rows, 117)), 'flag', what);
        assert.equal(hillOf(at(rows, 125)), 'flag', what);
        assert.equal(hillOf(at(rows, 126)), 'pause', what);
        assert.deepEqual(changesOf(rows), [[123, 'Dan', 'skip', 'signals']], what);
        assert.ok(rows.every(r => !r.st.disp), `${what}: no display`);
    }
    // Without plan watts the trigger is P9's: the same turns, the same hill mode and display in every row. The hill's
    // `stay` key is not compared: the stay reads the puller's plan watts, so it differs by design.
    const modes = rows => rows.map(r => [r.st.hill.mode, r.st.hill.descent]);
    const disps = rows => rows.map(r => r.st.disp?.why ?? null);
    for (const [what, plan] of [['every rider', planWith({}, NO_W)], ['Ann', planWith({Ann: NO_W})]]) {
        const rows = ride(DAN_RIDE, {...SHIPPED, plan});
        assert.equal(hillOf(at(rows, 116)), 'flag', what);
        assert.equal(hillOf(at(rows, 117)), 'pause', what);
        assert.deepEqual(changesOf(rows), [], what);
        assert.equal(rows.find(r => r.st.disp)?.s, 123, what);
        assert.deepEqual(turnRows(rows), turnRows(full), what);
        assert.deepEqual(modes(rows), modes(full), what);
        assert.deepEqual(disps(rows), disps(full), what);
    }
});


// ---------- the own-baseline sprint mode (terrain.SPRINT_OWN, on by default since 17 Dec 2026; the user, 17 Dec 2026) ----------

// A rider is compared with himself: he rolls, then he jumps. Plan: 300 W and 70 kg each. ownJump(a, b, w, lo): Dan rides
// `lo` watts from 100 and `w` watts in [a, b) (holdRide's live descent roller from 111, Dan in front from 120). "Fires":
// no change, the first 'pause' row at 116 (four jumper samples) and a display from 123; "does not fire": Dan's skip at 123
// and the roller real only at 156 (ROLLER_45).
const K = (keys, plan = mkPlan()) => ({dur: 160, signals: true, terrainMode: 'live', plan, params: {terrain: {...OLD, ...keys}}});
const OWNK = Object.freeze({SPRINT_ON: 1, SPRINT_OWN: 1});
const MEDIAN_K = Object.freeze({SPRINT_ON: 1, SPRINT_WKG: 1, SPRINT_F: 1.75});
const ownJump = (a, b, w = 600, lo = 100) => holdRide({to: 3, spans: [[3, lo, 100, a], [3, w, a, b]]});
const firstPauseRow = rows => rows.find(r => hillOf(r) === 'pause')?.s;
const fires = (rows, msg, pause = 116) => {
    assert.deepEqual(changesOf(rows), [], msg);
    assert.equal(firstPauseRow(rows), pause, msg);
    assert.equal(rows.find(r => r.st.disp)?.s, 123, msg);
};
const noFire = (rows, msg) => {
    assert.deepEqual(changesOf(rows), DAN_SKIP, msg);
    assert.equal(firstPauseRow(rows), 156, msg);
};
const OWN_RK = K({...ROLLER_45, ...OWNK});

test('own J1-J3: four samples after a low baseline fire; three do not; no baseline, no sprint', () => {
    fires(ride(ownJump(113, 117), OWN_RK));
    noFire(ride(ownJump(113, 116), OWN_RK));
    noFire(ride(holdRide({to: 3, spans: [[3, 600, 113, 117]]}), OWN_RK), 'Dan at 250 W before');
});

test('own J4-J5: the median mode needs five samples and no baseline', () => {
    noFire(ride(ownJump(113, 117), K({...ROLLER_45, ...MEDIAN_K})));
    const five = holdRide({to: 3, spans: [[3, 600, 113, 118]]});
    fires(ride(five, K({...ROLLER_45, ...MEDIAN_K})), 'median', 117);
    noFire(ride(five, OWN_RK), 'own');
});

test('own J6-J8: the baseline at most 0.6, the jump at least 1.5 times plan watts and 4.5 W/kg', () => {
    fires(ride(ownJump(113, 117, 600, 180), OWN_RK), '180 W before');
    noFire(ride(ownJump(113, 117, 600, 181), OWN_RK), '181 W before');
    fires(ride(ownJump(113, 117, 450), OWN_RK), '450 W');
    noFire(ride(ownJump(113, 117, 449), OWN_RK), '449 W');
    fires(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK}, weighed({Dan: 100}))), '100 kg');
    noFire(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK}, weighed({Dan: 101}))), '101 kg');
});

test('own J9-J10: a takeover at plan power and the owner himself never count', () => {
    noFire(ride(ownJump(113, 130, 330), OWN_RK));
    noFire(ride(holdRide({to: 3, spans: [[0, 100, 100, 113], [0, 600, 113, 117]]}), OWN_RK));
});

// Eve rolls at 100 W from 115 and jumps to 600 W at 130 to 133 on Ann's held descent; Ben, Ann's next, in front from 120.
const EVE_JUMP = holdRide({to: 1, spans: [[4, 100, 115, 130], [4, 600, 130, 134]]});
const OWN_HK = K({...R0, ...OWNK, HOLD_LO: 0.8});
const MEDIAN_HK = K({...R0, ...MEDIAN_K, HOLD_LO: 0.8});

test('own J11: a jump on a held descent: the hold to 132, then the stay; no change, no display', () => {
    const rows = ride(EVE_JUMP, OWN_HK);
    assert.deepEqual(changesOf(rows), []);
    assert.deepEqual(holding(rows), fromTo(111, 132));
    assert.deepEqual(staying(rows), fromTo(133, 159));
    assert.ok(rows.every(r => !r.st.disp), 'no display');
    const live = at(rows, 133).st.live;
    assert.deepEqual(live.spr, {[ID.Eve]: 4});
    assert.equal(live.hill.sprint, true);
    assert.deepEqual(live.base[ID.Eve], [...Array(6).fill(100 / 300), 2, 2, 2, 2]);
    assert.deepEqual(at(rows, 132).st.hill, {mode: 'pause', descent: true, hold: true});
    assert.deepEqual(at(rows, 133).st.hill, {mode: 'pause', descent: true, stay: true});
});

test('own J12-J14: the median mode misses the four samples; five without a baseline only the median sees; Dan in front', () => {
    const median = ride(EVE_JUMP, MEDIAN_HK);
    assert.deepEqual(holding(median), fromTo(111, 159));
    assert.deepEqual(staying(median), []);
    const five = holdRide({to: 1, spans: [[4, 600, 130, 135]]});
    const own = ride(five, OWN_HK);
    assert.deepEqual(holding(own), fromTo(111, 159));
    assert.deepEqual(staying(own), []);
    const med = ride(five, MEDIAN_HK);
    assert.deepEqual(holding(med), fromTo(111, 133));
    assert.deepEqual(staying(med), fromTo(134, 159));
    // Dan in front: the display starts at the sprint (133) and the hold then follows its leader, Dan, whose five samples
    // come first (134 to 137 plain pause). That is today's code after a sprint: the median mode's five samples give the
    // same shape one second later (the plan said "staying 133 to 159"; measured, 17 Dec 2026).
    const dan = ride(holdRide({to: 3, spans: [[4, 100, 115, 130], [4, 600, 130, 134]]}), OWN_HK);
    assert.deepEqual(holding(dan), fromTo(111, 132));
    assert.deepEqual(staying(dan), [133, ...fromTo(138, 159)]);
    assert.equal(dan.find(r => r.st.disp)?.s, 133);
    assert.deepEqual(changesOf(dan), []);
    const danMedian = ride(holdRide({to: 3, spans: [[4, 600, 130, 135]]}), MEDIAN_HK);
    assert.deepEqual(holding(danMedian), fromTo(111, 133));
    assert.deepEqual(staying(danMedian), [134, ...fromTo(139, 159)]);
    assert.equal(danMedian.find(r => r.st.disp)?.s, 134);
});

test('own J15-J17: SPRINT_OWN without the trigger, at 0, or in the profile mode changes nothing', () => {
    sameRows(ride(EVE_JUMP, K({...R0, SPRINT_OWN: 1})), ride(EVE_JUMP, K({...R0})));
    const shipped = ride(EVE_RIDE, SHIPPED);
    sameRows(shipped, ride(EVE_RIDE, {...SHIPPED, params: {terrain: {SPRINT_OWN: 0}}}));
    assert.deepEqual(Object.keys(at(shipped, 130).st.live), ['t', 'score', 'hill', 'ref', 'out', 'spr', 'pul']);
    const profile = keys => ({...K(keys), terrainMode: 'profile', terrain: hills([[100, 300]], 'descent')});
    sameRows(ride(EVE_JUMP, profile({...OWNK, HOLD_LO: 0.8})), ride(EVE_JUMP, profile({})));
});

test('own J18-J22: without a weight in watts (floor SPRINT_MIN_W); without plan watts never', () => {
    const danNoKg = planWith({Dan: NO_KG});
    fires(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK}, danNoKg)), 'Dan without a weight');
    noFire(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK, SPRINT_MIN_W: 451}, danNoKg)), 'SPRINT_MIN_W 451');
    fires(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK, SPRINT_MIN_WKG: 99}, danNoKg)), 'SPRINT_MIN_WKG 99');
    fires(ride(ownJump(113, 117, 450), K({...ROLLER_45, ...OWNK, SPRINT_MIN_W: 1000})), 'full plan, SPRINT_MIN_W 1000');
    noFire(ride(ownJump(113, 117), K({...ROLLER_45, ...OWNK}, planWith({Dan: NO_W}))), 'Dan without plan watts');
    noFire(ride(ownJump(113, 117), K({...ROLLER_45, ...OWNK}, planWith({Dan: {...NO_KG, ...NO_W}}))), 'Dan without both');
    fires(ride(ownJump(113, 117), K({...ROLLER_45, ...OWNK}, planWith({}, NO_KG))), 'nobody with a weight');
});

test('own J23-J25: no weights change nothing; the owner without plan watts is not held; Eve without them is not seen', () => {
    const full = ride(EVE_JUMP, OWN_HK);
    const light = ride(EVE_JUMP, K({...R0, ...OWNK, HOLD_LO: 0.8}, planWith({}, NO_KG)));
    assert.deepEqual(holding(light), fromTo(111, 132));
    assert.deepEqual(staying(light), fromTo(133, 159));
    sameTurns(light, full);
    const ann = ride(EVE_JUMP, K({...R0, ...OWNK, HOLD_LO: 0.8}, planWith({Ann: NO_W})));
    assert.deepEqual(changesOf(ann), [[123, 'Ben', 'next', 'rule']]);
    assert.deepEqual(holding(ann), fromTo(128, 132));
    assert.deepEqual(staying(ann), fromTo(133, 159));
    const eve = ride(EVE_JUMP, K({...R0, ...OWNK, HOLD_LO: 0.8}, planWith({Eve: NO_W})));
    assert.deepEqual(holding(eve), fromTo(111, 159));
    assert.deepEqual(staying(eve), []);
});

// Under the engine's own defaults (no params, every switch the engine's): the own-baseline sprint is read on descents
// only, and a plan with odd fields changes nothing (branch review 3, 17 Dec 2026). ENGINE_ALL: every turnsStep option at
// the engine default; ENGINE_NO_SPRINT: the same with the descent sprint trigger off. `counted(rows)`: the rows where a
// rider's own-mode count reached SPRINT_OWN_S (4). EVE_ROLL_JUMP: Eve rolls at 100 W (0.33) from 115 and jumps to
// 600 W at 130 to 133 on the descent from 85, Ann's turn, Ben in front from 120.
const ENGINE_ALL = Object.freeze({dur: 200, signals: ENGINE_DEFAULT, terrainMode: ENGINE_DEFAULT, hillEnd: ENGINE_DEFAULT,
                                  change: ENGINE_DEFAULT, finishRule: ENGINE_DEFAULT});
const ENGINE_NO_SPRINT = Object.freeze({...ENGINE_ALL, params: {terrain: {SPRINT_ON: 0}}});
const counted = rows => rows.filter(r => Object.values(r.st.live?.spr ?? {}).some(n => n >= 4)).map(r => r.s);
const EVE_ROLL_JUMP = s => ({...holdRide({to: 1, spans: [[4, 100, 115, 130], [4, 600, 130, 134]]})(s),
                             me: s < 85 ? {speed: 42} : {speed: 55, grade: -6}});

test('own mode, shipped: on the flat Eve\'s roll and jump are counted but change no row against SPRINT_ON 0', () => {
    const script = s => ({...holdRide({to: 1, spans: [[4, 90, 110, 120], [4, 600, 120, 126]]})(s), me: {speed: 42}});
    const own = ride(script, ENGINE_ALL);
    const off = ride(script, ENGINE_NO_SPRINT);
    assert.ok(counted(own).length > 0, 'the jump is counted as a sprint on the flat');
    assert.deepEqual(turnRows(own), turnRows(off), 'turnRows equal');
    assert.deepEqual(hillsOf(own), hillsOf(off), 'st.hill equal');
});

test('own mode, shipped: on a real climb Eve\'s roll and jump are counted but change no row against SPRINT_ON 0', () => {
    const script = s => {
        const sc = holdRide({to: 1, spans: [[4, 90, 110, 120], [4, 600, 120, 126]]})(s);
        return {...sc, me: s < 85 ? {speed: 42} : {speed: 20, grade: 6, altitude: 100 + (s - 85) * 2}};
    };
    const own = ride(script, ENGINE_ALL);
    const off = ride(script, ENGINE_NO_SPRINT);
    assert.ok(counted(own).length > 0, 'the jump is counted');
    assert.ok(own.some(r => r.st.hill.mode === 'pause' && !r.st.hill.descent && r.s >= 120 && r.s <= 126), 'a real climb during the jump');
    assert.deepEqual(turnRows(own), turnRows(off), 'turnRows equal');
    assert.deepEqual(hillsOf(own), hillsOf(off), 'st.hill equal');
});

test('own mode, shipped: riders without watts, a weight or with junk fields give the full plan\'s rows; Eve or Ann without watts', () => {
    const full = ride(EVE_ROLL_JUMP, {...ENGINE_ALL, plan: planWith()});
    assert.ok(sprintSeen(full).length > 0, 'the jump is seen with the full plan');
    for (const [what, plan] of [['mixed', planWith({Cleo: NO_W, Dan: NO_W, Ben: NO_KG})],
                                ['string watts', planWith({Cleo: {watts: '300'}, Dan: {watts: -5}})],
                                ['weights junk', planWith({Ben: {weight: '70'}, Cleo: {weight: null}, Dan: {weight: -1}})],
                                ['finn without both', planWith({Finn: {...NO_KG, ...NO_W}})]]) {
        let rows;
        assert.doesNotThrow(() => { rows = ride(EVE_ROLL_JUMP, {...ENGINE_ALL, plan}); }, what);
        assert.deepEqual(turnRows(rows), turnRows(full), what);
        assert.deepEqual(hillsOf(rows), hillsOf(full), what);
        for (const r of rows) {
            for (const v of Object.values(r.st.live?.base ?? {}).flat()) assert.ok(Number.isFinite(v), `${what} base finite`);
            for (const v of r.st.live?.pul?.f ?? []) assert.ok(Number.isFinite(v), `${what} pul finite`);
        }
    }
    // Eve without watts: never a jumper. Ann without watts: never held.
    assert.deepEqual(sprintSeen(ride(EVE_ROLL_JUMP, {...ENGINE_ALL, plan: planWith({Eve: NO_W})})), []);
    const annNoW = ride(EVE_ROLL_JUMP, {...ENGINE_ALL, plan: planWith({Ann: NO_W})});
    assert.ok(annNoW.some(r => r.st.hill.hold), 'a hold to check');
    assert.ok(annNoW.filter(r => r.st.hill.hold).every(r => r.owner !== 'Ann'), 'Ann never held');
});

test('own mode, shipped: on a climb roller (not yet real) Eve\'s roll and jump are counted but change no row against SPRINT_ON 0', () => {
    // +6 % at 20 km/h from 85, gaining 0.1 m a second: a roller ('flag') for ROLLER_S samples, so the jump falls in it.
    const script = s => {
        const sc = holdRide({to: 1, spans: [[4, 90, 110, 120], [4, 600, 120, 126]]})(s);
        return {...sc, me: s < 85 ? {speed: 42} : {speed: 20, grade: 6, altitude: 100 + (s - 85) * 0.1}};
    };
    const own = ride(script, ENGINE_ALL);
    const off = ride(script, ENGINE_NO_SPRINT);
    assert.ok(counted(own).length > 0, 'the jump is counted');
    assert.ok(off.filter(r => r.s >= 110 && r.s <= 126).every(r => r.st.hill.mode === 'flag' && !r.st.hill.descent),
              'a climb roller from the baseline to the end of the jump');
    assert.deepEqual(turnRows(own), turnRows(off), 'turnRows equal');
    assert.deepEqual(hillsOf(own), hillsOf(off), 'st.hill equal');
});
