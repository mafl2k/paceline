// Run with: node --test tests/finishscore.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../pages/src/engine/finishscore.mjs';
import {RATE_MAX} from '../pages/src/engine/climbdisplay.mjs';
import {initialSensors, sensorsStep} from '../pages/src/engine/sensors.mjs';


// ---------- harness ----------

// Feed one sample per call; sampleT counts up from the state's last one (ms, 1 Hz like the real thing). The
// default distance, 900 m, is inside FIN_FAR_M (1000 m), so the signals count there.
function stepper(opts) {
    let state = F.initialFinishScore();
    let t = 0;
    return (s = {}) => {
        t += 1000;
        const o = F.finishScoreStep(state, {sampleT: t, remaining: 900, rate: 1.0, offPlan: false, dropped: false,
                                            groupFrac: null, opts, ...s});
        state = o.state;
        return o;
    };
}
// A sensor store with each rider's power samples (W, null: a row without one), one step per sample: {id: [W, ...]}
// as the gap state's pw held them before the sensors (signal architecture, Task 2).
function powerSensors(series) {
    let s = initialSensors();
    const ids = Object.keys(series);
    const n = Math.max(0, ...ids.map(id => series[id].length));
    for (let k = 0; k < n; k++) {
        const nearby = ids.filter(id => k < series[id].length).map(id => ({athleteId: id, state: {power: series[id][k]}}));
        s = sensorsStep(s, {now: k * 1000, nearby, positions: [], riderIds: new Set(ids), selfId: null, feedOwn: false});
    }
    return s;
}
const CHAOS = {rate: 2.5};                  // one signal on
const ALL = {rate: 2.5, offPlan: true, dropped: true};
// The range before the user's pick (FIN_FAR_M 2000), for the tests that check the need rule further out.
const FAR = {FIN_FAR_M: 2000};


// ---------- constants and the first state ----------

test('constants are the starting values', () => {
    assert.equal(F.FIN_SCORE, 10);
    assert.equal(F.FIN_MAX, 30);
    assert.equal(F.FIN_REF_M, 1000);
    assert.equal(F.FIN_FAR_M, 1000);           // user, 27 Nov 2026, after the value grid: "Recommended (1 km)"
    assert.equal('FIN_RECENT_S' in F, false);       // the off-plan change and the drop are impulses now
    assert.equal(F.W_RATE, 1);
    assert.equal(F.W_OFF, 4);
    assert.equal(F.W_DROP, 4);
    assert.equal(F.SPRINT_FRAC, 1.5);
    assert.equal(F.SPRINT_HOLD_S, 3);
    assert.equal(RATE_MAX, 1.5);
});

test('the first state has a score of 0, no events and no sprint field (the latch lives in turns.mjs)', () => {
    const s = F.initialFinishScore();
    assert.equal(s.score, 0);
    assert.equal(s.lastT, null);
    assert.equal('offAt' in s, false);
    assert.equal('dropAt' in s, false);
    assert.notEqual(F.initialFinishScore().out, s.out);        // no shared object between states
    assert.notEqual(F.initialFinishScore().out.det, s.out.det);
    assert.equal('sprint' in s, false);
});


// ---------- the score ----------

test('an orderly end (rate 1.0, no events, 2000 m to 0 m): on only at the line', () => {
    const step = stepper();
    for (let remaining = 2000; remaining > 0; remaining -= 100) {
        const o = step({remaining});
        assert.equal(o.on, false, `${remaining} m`);
        assert.equal(o.why, null);
        assert.equal(o.state.score, 0);
    }
    const o = step({remaining: 0});
    assert.equal(o.on, true);
    assert.equal(o.why, 'line');
    assert.equal(step({remaining: -20}).why, 'line');
});

test('remaining <= 0 is on with why line whatever the score', () => {
    const step = stepper();
    for (let i = 0; i < 15; i++) {
        step({...ALL, remaining: 1500});
    }
    const o = step({...ALL, remaining: 0});
    assert.equal(o.on, true);
    assert.equal(o.why, 'line');
    assert.equal(o.det.why, 'line');
});

test('chaos from 1500 m: +1 per sample, on at the first sample with score >= 10 x remaining / 1000', () => {
    const step = stepper(FAR);
    let remaining = 1500;
    let firstOn = null;
    for (let i = 1; i <= 20; i++) {
        const o = step({...CHAOS, remaining});
        assert.equal(o.state.score, i);
        const need = 10 * remaining / 1000;
        assert.equal(o.need, need);
        assert.equal(o.on, i >= need, `sample ${i}: score ${i}, need ${need}`);
        if (o.on && firstOn === null) {
            firstOn = {i, remaining};
            assert.equal(o.why, 'chaos');
        }
        remaining -= 50;
    }
    // Sample i has score i and remaining 1500 - 50 (i - 1), so need 15 - 0.5 (i - 1): sample 10 has 10 < 10.5,
    // sample 11 has 11 >= 10 (at 1000 m).
    assert.deepEqual(firstOn, {i: 11, remaining: 1000});
});

test('a score of 0 never starts the finish, however near the line (need is tiny but positive)', () => {
    const step = stepper();
    for (const remaining of [50, 5, 1]) {
        const o = step({remaining});
        assert.equal(o.state.score, 0);
        assert.equal(o.on, false);
    }
});

test('all three signals on: W_RATE + W_OFF + W_DROP = 9 per sample, up to FIN_MAX', () => {
    const step = stepper();
    assert.equal(step({...ALL}).state.score, 9);
    assert.equal(step({...ALL}).state.score, 18);
    assert.equal(step({...ALL}).state.score, 27);
    const o = step({...ALL});
    assert.equal(o.state.score, 30);
    assert.deepEqual(o.det.ind, [true, 1, 1]);
});

test('no signal: -1 per sample, down to 0', () => {
    const step = stepper();
    for (let i = 0; i < 5; i++) {
        step(CHAOS);
    }
    const seen = [];
    for (let i = 0; i < 7; i++) {
        seen.push(step({}).state.score);
    }
    assert.deepEqual(seen, [4, 3, 2, 1, 0, 0, 0]);
});

test('the score is clamped to FIN_MAX (FIN_SCORE + 20)', () => {
    const step = stepper();
    let o;
    for (let i = 0; i < 40; i++) {
        o = step({...CHAOS});
    }
    assert.equal(o.state.score, 30);
    // From the cap the score falls by 1 per calm sample. It only decays by calm: the finish itself is
    // latched by turns.mjs and does not end here.
    assert.equal(step({}).state.score, 29);
});

test('beyond FIN_FAR_M (1000 m) the score is 0 whatever the signals', () => {
    const step = stepper();
    const inside = F.FIN_FAR_M - 100;
    for (let i = 0; i < 5; i++) {
        step({...ALL, remaining: inside});
    }
    assert.equal(step({...ALL, remaining: inside}).state.score, 30);
    const o = step({...ALL, remaining: F.FIN_FAR_M + 1});
    assert.equal(o.state.score, 0);
    assert.equal(o.on, false);
    assert.equal(o.why, null);
    assert.equal(step({...ALL, remaining: 5000}).state.score, 0);
    // Back inside: it starts again from 0.
    assert.equal(step({...ALL, remaining: inside}).state.score, 9);
});

test('exactly FIN_FAR_M is inside', () => {
    const step = stepper();
    const o = step({...ALL, remaining: F.FIN_FAR_M});
    assert.equal(o.state.score, 9);
    assert.equal(o.onlyCritical, true);
});

test('remaining null: score 0, never on, onlyCritical false, no need', () => {
    const step = stepper();
    for (let i = 0; i < 5; i++) {
        step({...ALL, remaining: 1000});
    }
    for (let i = 0; i < 30; i++) {
        const o = step({...ALL, remaining: null});
        assert.equal(o.state.score, 0);
        assert.equal(o.on, false);
        assert.equal(o.why, null);
        assert.equal(o.need, null);
        assert.equal(o.onlyCritical, false);
    }
});

test('onlyCritical exactly while remaining <= 2000 (and at <= 0)', () => {
    const step = stepper();
    assert.equal(step({remaining: 2500}).onlyCritical, false);
    assert.equal(step({remaining: 2001}).onlyCritical, false);
    assert.equal(step({remaining: 2000}).onlyCritical, true);
    assert.equal(step({remaining: 500}).onlyCritical, true);
    assert.equal(step({remaining: 1}).onlyCritical, true);
    assert.equal(step({remaining: 0}).onlyCritical, true);
    assert.equal(step({remaining: -30}).onlyCritical, true);
    assert.equal(step({remaining: null}).onlyCritical, false);
});

test('the rate counts above RATE_MAX only, and a null rate is off', () => {
    const step = stepper();
    assert.equal(step({rate: 1.5}).state.score, 0);
    assert.equal(step({rate: 1.51}).state.score, 1);
    assert.equal(step({rate: null}).state.score, 0);
    assert.equal(step({rate: null}).det.ind[0], false);
});

test('a single drop at 1500 m does not start the finish: score 4, then it decays', () => {
    const step = stepper(FAR);
    let o = step({dropped: true, remaining: 1500});
    assert.equal(o.state.score, 4);
    assert.equal(o.need, 15);
    assert.equal(o.on, false);
    assert.deepEqual(o.det.ind, [false, 0, 1]);
    const seen = [];
    for (let i = 0; i < 6; i++) {
        o = step({remaining: 1500});
        assert.equal(o.on, false);
        assert.deepEqual(o.det.ind, [false, 0, 0], 'an impulse counts once');
        seen.push(o.state.score);
    }
    assert.deepEqual(seen, [3, 2, 1, 0, 0, 0]);
});

test('a single drop at 350 m does start it (need 3.5)', () => {
    const step = stepper();
    const o = step({dropped: true, remaining: 350});
    assert.equal(o.state.score, 4);
    assert.equal(o.need, 3.5);
    assert.equal(o.on, true);
    assert.equal(o.why, 'chaos');
    // The next sample the score is 3 < 3.5 at the same distance: the score alone is off again (turns.mjs latches).
    assert.equal(step({remaining: 350}).on, false);
});

test('an off-plan change counts W_OFF once, at its sample', () => {
    const step = stepper();
    let o = step({offPlan: true});
    assert.equal(o.state.score, 4);
    assert.deepEqual(o.det.ind, [false, 1, 0]);
    o = step({});
    assert.equal(o.state.score, 3);
    assert.deepEqual(o.det.ind, [false, 0, 0]);
});

test('two events in one sample count twice; a boolean is 0 or 1 and null is 0', () => {
    assert.equal(stepper()({offPlan: 2}).state.score, 8);
    assert.equal(stepper()({dropped: 2}).state.score, 8);
    const o = stepper()({offPlan: 1, dropped: 2, rate: 2.5});
    assert.equal(o.state.score, 4 + 8 + 1);
    assert.deepEqual(o.det.ind, [true, 1, 2]);
    assert.equal(stepper()({offPlan: null, dropped: null}).state.score, 0);
    assert.equal(stepper()({offPlan: false, dropped: false}).state.score, 0);
    assert.equal(stepper()({offPlan: undefined, dropped: undefined}).state.score, 0);
});

test('each weight counts on its own, and swapped weights give other scores', () => {
    assert.equal(stepper()({rate: 2.5}).state.score, 1);
    assert.equal(stepper()({offPlan: true}).state.score, 4);
    assert.equal(stepper()({dropped: true}).state.score, 4);
    const opts = {W_RATE: 2, W_OFF: 3, W_DROP: 5};
    assert.equal(stepper(opts)({rate: 2.5}).state.score, 2);
    assert.equal(stepper(opts)({offPlan: true}).state.score, 3);
    assert.equal(stepper(opts)({dropped: true}).state.score, 5);
});

test('det carries why, score, need, the three indicators and the observed group power', () => {
    const step = stepper();
    const o = step({...CHAOS, remaining: 1000, groupFrac: 1.2});
    assert.deepEqual(o.det, {why: null, score: 1, need: 10, ind: [true, 0, 0], obs: 1.2});
    assert.equal(step({remaining: 1000}).det.obs, null);
});


// ---------- the sprint sign (power part) ----------

test('sprintSign: three samples in a row >= 1.5 is true; two, or a null in between, is false', () => {
    let step = stepper();
    assert.equal(step({groupFrac: 1.5}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, false);
    assert.equal(step({groupFrac: 2.0}).sprintSign, true);
    assert.equal(step({groupFrac: 1.5}).sprintSign, true);
    // A dip below stops it at once.
    assert.equal(step({groupFrac: 1.49}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, true);

    step = stepper();
    step({groupFrac: 1.6});
    step({groupFrac: 1.6});
    assert.equal(step({groupFrac: null}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, false);
    assert.equal(step({groupFrac: 1.6}).sprintSign, true);
});

test('sprintSign only inside 2000 m, and only with a known distance', () => {
    const step = stepper();
    for (let i = 0; i < 5; i++) {
        assert.equal(step({groupFrac: 1.8, remaining: 2500}).sprintSign, false);
    }
    // The run of high samples counted meanwhile, so the sign comes with the first sample inside.
    assert.equal(step({groupFrac: 1.8, remaining: 1900}).sprintSign, true);
    assert.equal(step({groupFrac: 1.8, remaining: null}).sprintSign, false);
});

test('sprintSign does not depend on the chaos score', () => {
    const step = stepper();
    step({groupFrac: 1.6});
    step({groupFrac: 1.6});
    const o = step({groupFrac: 1.6});
    assert.equal(o.sprintSign, true);
    assert.equal(o.state.score, 0);
    assert.equal(o.on, false);
});

test('no plan watts, no power samples: groupFrac null, no sign, nothing throws', () => {
    const step = stepper();
    for (let i = 0; i < 10; i++) {
        const o = step({groupFrac: null});
        assert.equal(o.sprintSign, false);
    }
    const o = F.finishScoreStep(F.initialFinishScore(), {sampleT: 1000, remaining: 1000});
    assert.equal(o.sprintSign, false);
    assert.equal(o.on, false);
    assert.equal(o.det.obs, null);
    assert.deepEqual(o.det.ind, [false, 0, 0]);
});

test('a groupFrac that is not a number counts as no sample', () => {
    const step = stepper();
    step({groupFrac: 2});
    step({groupFrac: 2});
    assert.equal(step({groupFrac: NaN}).sprintSign, false);
});


// ---------- repeated sampleT, opts ----------

test('a repeated sampleT changes nothing and returns the same result', () => {
    const state = F.initialFinishScore();
    const a = F.finishScoreStep(state, {sampleT: 5000, remaining: 1000, rate: 2.5, offPlan: true, dropped: true,
                                        groupFrac: 1.7});
    const b = F.finishScoreStep(a.state, {sampleT: 5000, remaining: 100, rate: 2.5, offPlan: true, dropped: true,
                                          groupFrac: 1.7});
    assert.equal(b.state, a.state);
    assert.equal(b.state.score, 9);
    assert.deepEqual({...b, state: null}, {...a, state: null});
    // No sampleT: the same.
    const c = F.finishScoreStep(a.state, {remaining: 100, rate: 2.5});
    assert.equal(c.state, a.state);
    assert.equal(c.on, a.on);
    const d = F.finishScoreStep(a.state, {sampleT: null, remaining: 100, rate: 2.5});
    assert.equal(d.state, a.state);
});

test('a repeated sampleT before any sample returns a quiet result', () => {
    const o = F.finishScoreStep(F.initialFinishScore(), {remaining: 1000});
    assert.equal(o.on, false);
    assert.equal(o.why, null);
    assert.equal(o.onlyCritical, false);
    assert.equal(o.state.score, 0);
});

test('the step does not change the state it was given', () => {
    const state = F.initialFinishScore();
    const frozen = JSON.stringify(state);
    F.finishScoreStep(state, {sampleT: 1000, remaining: 1000, rate: 2.5, offPlan: true, dropped: true, groupFrac: 2});
    assert.equal(JSON.stringify(state), frozen);
});

test('opts override the constants by name (FIN_SCORE 6)', () => {
    const step = stepper({FIN_SCORE: 6});
    let firstOn = null;
    for (let i = 1; i <= 10 && firstOn === null; i++) {
        const o = step({...CHAOS, remaining: 1000});
        assert.equal(o.need, 6);
        if (o.on) {
            firstOn = i;
        }
    }
    assert.equal(firstOn, 6);
    // FIN_MAX follows FIN_SCORE unless given: 6 + 20.
    const capped = stepper({FIN_SCORE: 6});
    let o;
    for (let i = 0; i < 30; i++) {
        o = capped({...ALL, remaining: 1000});
    }
    assert.equal(o.state.score, 26);
    const given = stepper({FIN_SCORE: 6, FIN_MAX: 8});
    for (let i = 0; i < 30; i++) {
        o = given({...ALL, remaining: 1000});
    }
    assert.equal(o.state.score, 8);
});

test('FIN_SCORE 15 can still start a chaos finish at 1900 m with a long chaos run', () => {
    // FIN_MAX = FIN_SCORE + 20 is there for this: every value set of the grid reaches its need at 2 km.
    const step = stepper({FIN_SCORE: 15, ...FAR});
    const ons = [];
    for (let i = 1; i <= 40; i++) {
        const o = step({...CHAOS, remaining: 1900});
        assert.equal(o.need, 28.5);
        ons.push(o.on);
    }
    assert.equal(ons.indexOf(true), 28);                     // sample 29: score 29 >= 28.5; sample 28: 28 < 28.5
    assert.equal(ons.slice(28).every(Boolean), true);        // the cap (35) keeps it above
});

test('the score > 0 guard: with need 0 (FIN_SCORE 0) a score of 0 does not start the finish', () => {
    const step = stepper({FIN_SCORE: 0});
    const calm = step({remaining: 500});
    assert.equal(calm.need, 0);
    assert.equal(calm.state.score, 0);
    assert.equal(calm.on, false);
    assert.equal(calm.why, null);
    const chaos = step({...CHAOS, remaining: 500});
    assert.equal(chaos.state.score, 1);
    assert.equal(chaos.on, true);
    assert.equal(chaos.why, 'chaos');
});

test('an override passed as undefined falls back to the default (no NaN)', () => {
    const undef = {FIN_SCORE: undefined, FIN_MAX: undefined, FIN_REF_M: undefined, FIN_FAR_M: undefined,
                   W_RATE: undefined, W_OFF: undefined, W_DROP: undefined, RATE_MAX: undefined,
                   SPRINT_FRAC: undefined, SPRINT_HOLD_S: undefined};
    const a = stepper(undef);
    const b = stepper();
    for (let i = 0; i < 40; i++) {
        const s = {rate: 2.5, offPlan: i % 7 === 0, dropped: i % 11 === 0, remaining: 1900 - 40 * i, groupFrac: 1.6};
        const x = a(s);
        const y = b(s);
        assert.deepEqual({...x, state: null}, {...y, state: null}, `sample ${i}`);
        assert.equal(Number.isFinite(x.state.score), true);
    }
    assert.equal(stepper({FIN_SCORE: undefined})({...ALL}).state.score, 9);
    // FIN_MAX still follows a FIN_SCORE override when only FIN_MAX is undefined.
    const step = stepper({FIN_SCORE: 6, FIN_MAX: undefined});
    let o;
    for (let i = 0; i < 30; i++) {
        o = step({...ALL, remaining: 1000});
    }
    assert.equal(o.state.score, 26);
});

test('the FIN_REF_M override scales the need', () => {
    assert.equal(stepper({FIN_REF_M: 500})({remaining: 1000}).need, 20);
    assert.equal(stepper({FIN_REF_M: 2000})({remaining: 1000}).need, 5);
    assert.equal(stepper()({remaining: 1000}).need, 10);
    // And the start follows it: score 5 at 1000 m starts the finish with FIN_REF_M 2000 only.
    const far = stepper({FIN_REF_M: 2000});
    const base = stepper();
    let a;
    let b;
    for (let i = 0; i < 5; i++) {
        a = far({...CHAOS, remaining: 1000});
        b = base({...CHAOS, remaining: 1000});
    }
    assert.equal(a.state.score, 5);
    assert.equal(a.on, true);
    assert.equal(b.on, false);
});

test('opts override the other constants too', () => {
    // FIN_FAR_M 1000: 1500 m is outside; FIN_FAR_M 2000: it is inside.
    let step = stepper({FIN_FAR_M: 1000});
    assert.equal(step({...ALL, remaining: 1500}).state.score, 0);
    assert.equal(step({...ALL, remaining: 900}).onlyCritical, true);
    step = stepper(FAR);
    assert.equal(step({...ALL, remaining: 1500}).state.score, 9);
    step = stepper({W_RATE: 2, W_OFF: 3, W_DROP: 5});
    assert.equal(step({...ALL}).state.score, 10);
    step = stepper({RATE_MAX: 3});
    assert.equal(step({rate: 2.5}).state.score, 0);
    // Sprint.
    step = stepper({SPRINT_FRAC: 1.2, SPRINT_HOLD_S: 2});
    step({groupFrac: 1.2});
    assert.equal(step({groupFrac: 1.3}).sprintSign, true);
});


// ---------- the helpers turnsStep feeds the score with (Task 2) ----------

test('eventLeft: the metres to the line of a distance event, else null', () => {
    const ev = (remaining, remainingMetric = 'distance', remainingType = 'event') => ({remaining, remainingMetric, remainingType});
    assert.equal(F.eventLeft(ev(900)), 900);
    assert.equal(F.eventLeft(ev(0)), 0);
    assert.equal(F.eventLeft(ev(-5)), -5);
    assert.equal(F.eventLeft(ev(900, 'time')), null);
    assert.equal(F.eventLeft(ev(900, 'distance', 'route')), null);
    assert.equal(F.eventLeft(ev(null)), null);
    assert.equal(F.eventLeft({}), null);
    assert.equal(F.eventLeft(null), null);
});

test('offPlanOf: 1 for a back or skip change, by kind or by class (my own start), else 0', () => {
    assert.equal(F.offPlanOf({kind: 'back', from: 'a', to: 'b'}), 1);
    assert.equal(F.offPlanOf({kind: 'skip', from: 'a', to: 'b'}), 1);
    assert.equal(F.offPlanOf({kind: 'self', class: 'skip', from: 'a', to: 'b'}), 1);
    assert.equal(F.offPlanOf({kind: 'self', class: 'back', from: 'a', to: 'b'}), 1);
    assert.equal(F.offPlanOf({kind: 'self', class: 'next', from: 'a', to: 'b'}), 0);
    for (const kind of ['next', 'first', 'start', 'return', 'climb']) {
        assert.equal(F.offPlanOf({kind, from: 'a', to: 'b'}), 0, kind);
    }
    assert.equal(F.offPlanOf(null), 0);
    assert.equal(F.offPlanOf(undefined), 0);
});

test('leftGroup: the plan riders who could pull before and cannot now, once each', () => {
    const plan = {riders: [{id: 'a'}, {id: 'b'}, {id: 'c'}, {id: 'd'}]};
    assert.equal(F.leftGroup(plan, ['a', 'b', 'c'], ['a', 'b', 'c']), 0);
    assert.equal(F.leftGroup(plan, ['a', 'b', 'c'], ['a']), 2);
    assert.equal(F.leftGroup(plan, ['a'], ['a', 'b']), 0);           // coming back is no drop
    assert.equal(F.leftGroup(plan, ['a', 'x'], ['a']), 0);           // a rider not in the plan does not count
    assert.equal(F.leftGroup(null, ['a'], []), 0);
    assert.equal(F.leftGroup(plan, undefined, []), 0);
});

test('groupFrac: the mean of the last power sample / plan watts over the plan riders of my chain', () => {
    const plan = {riders: [{id: 'a', watts: 300}, {id: 'b', watts: 200}, {id: 'c', watts: 0}, {id: 'd', watts: 250}]};
    const chain = [{id: 'a'}, {id: 'b'}, {id: 'c'}, {id: 'x'}];
    const gaps = powerSensors({a: [100, 600], b: [200], c: [500], x: [900], d: [999]});
    // a 2.0, b 1.0; c has no plan watts, x is not in the plan, d is not in my chain.
    assert.equal(F.groupFrac(plan, chain, gaps), 1.5);
    assert.equal(F.groupFrac(plan, chain, powerSensors({a: [], b: [null]})), null);
    assert.equal(F.groupFrac(plan, chain, null), null);
    assert.equal(F.groupFrac(plan, [], gaps), null);
    assert.equal(F.groupFrac({riders: [{id: 'a'}]}, chain, gaps), null);
    // `before` (turnsStep passes its `now`, the sensors stepped with this step): the samples before it. a's 600 W and
    // b's 200 W come at 1 s and 0 s: before 1 s a is at 100 W (1/3), b at 1.0; before 0 s nobody has a sample.
    assert.equal(F.groupFrac(plan, chain, gaps, {before: 1000}), (100 / 300 + 1) / 2);
    assert.equal(F.groupFrac(plan, chain, gaps, {before: 0}), null);
    assert.equal(F.groupFrac(plan, chain, gaps, {before: 1001}), 1.5);
});

test('finishTick: an impulse on a step without a new sample counts at the next sample, once', () => {
    let st = F.initialFinishScore();
    let r = F.finishTick(st, {sampleT: 1000, remaining: 900, rate: 1, offPlan: 0, dropped: 0, groupFrac: null});
    assert.equal(r.state.score, 0);
    // No new sample (null, then the same sampleT): nothing counted yet, the impulses are kept.
    r = F.finishTick(r.state, {sampleT: null, remaining: 900, rate: 1, offPlan: 1, dropped: 0, groupFrac: null});
    assert.equal(r.state.score, 0);
    r = F.finishTick(r.state, {sampleT: 1000, remaining: 900, rate: 1, offPlan: 0, dropped: 1, groupFrac: null});
    assert.equal(r.state.score, 0);
    assert.deepEqual(r.state.pend, [1, 1]);
    // The next sample counts both, and then they are gone.
    r = F.finishTick(r.state, {sampleT: 2000, remaining: 900, rate: 1, offPlan: 0, dropped: 0, groupFrac: null});
    assert.equal(r.state.score, F.W_OFF + F.W_DROP);
    assert.deepEqual(r.det.ind, [false, 1, 1]);
    assert.deepEqual(r.state.pend, [0, 0]);
    r = F.finishTick(r.state, {sampleT: 3000, remaining: 900, rate: 1, offPlan: 0, dropped: 0, groupFrac: null});
    assert.equal(r.state.score, F.W_OFF + F.W_DROP - 1);
    // A state from initialFinishScore (no pend) works, and the given state is not changed.
    st = F.initialFinishScore();
    const copy = structuredClone(st);
    F.finishTick(st, {sampleT: null, offPlan: 1});
    assert.deepEqual(st, copy);
});

test('endGapsStep: onlyCritical from the score; the sprint latch on with the finish or the sign, reset as the finish latch', () => {
    const res = (onlyCritical, sprintSign) => ({onlyCritical, sprintSign});
    const off = {onlyCritical: false, sprint: false};
    assert.deepEqual(F.endGapsStep(off, {finish: false, res: res(false, false), remaining: 2500, still: false}), off);
    assert.deepEqual(F.endGapsStep(off, {finish: false, res: res(true, false), remaining: 1500, still: false}),
                     {onlyCritical: true, sprint: false});
    assert.deepEqual(F.endGapsStep(off, {finish: false, res: res(true, true), remaining: 1500, still: false}),
                     {onlyCritical: true, sprint: true});
    assert.deepEqual(F.endGapsStep(off, {finish: true, res: res(false, false), remaining: null, still: false}),
                     {onlyCritical: false, sprint: true});
    // Latched: stays while inside finishFarM() (2000 m) and riding; standing still, an unknown distance or one
    // beyond ends it.
    const on = {onlyCritical: true, sprint: true};
    assert.equal(F.endGapsStep(on, {finish: false, res: res(true, false), remaining: 800, still: false}).sprint, true);
    assert.equal(F.endGapsStep(on, {finish: false, res: res(true, false), remaining: F.finishFarM(), still: false}).sprint, true);
    assert.equal(F.endGapsStep(on, {finish: false, res: res(true, false), remaining: 800, still: true}).sprint, false);
    assert.equal(F.endGapsStep(on, {finish: false, res: res(false, false), remaining: null, still: false}).sprint, false);
    assert.equal(F.endGapsStep(on, {finish: false, res: res(false, false), remaining: F.finishFarM() + 1, still: false}).sprint, false);
    assert.equal(F.endGapsStep(undefined, {finish: false, res: res(false, false), remaining: 800, still: false}).sprint, false);
});


// ---------- review fixes (27 Nov 2026): the line when Sauce drops the event, the 2 km of the gaps ----------

test('FIN_LINE_M 30 and GAP_END_M 2000; the latch\'s range is the larger of FIN_FAR_M and GAP_END_M', () => {
    assert.equal(F.FIN_LINE_M, 30);
    assert.equal(F.GAP_END_M, 2000);
    assert.equal(F.finishFarM(), 2000);
    assert.equal(F.finishFarM({FIN_FAR_M: 1000}), 2000);
    assert.equal(F.finishFarM({FIN_FAR_M: 3000}), 3000);
    assert.equal(F.finishFarM({FIN_FAR_M: 1000, GAP_END_M: 1500}), 1500);
    assert.equal(F.finishFarM({FIN_FAR_M: undefined, GAP_END_M: undefined}), 2000);
});

test('FIN_FAR_M 1000 counts nothing at 1500 m, while onlyCritical (GAP_END_M) is still on there', () => {
    const step = stepper({FIN_FAR_M: 1000});
    for (let i = 0; i < 10; i++) {
        const o = step({...ALL, remaining: 1500});
        assert.equal(o.state.score, 0);
        assert.equal(o.on, false);
        assert.equal(o.onlyCritical, true);
    }
    assert.equal(step({...ALL, remaining: 900}).state.score, 9);
    // The sprint sign has the gaps' range too: at 1500 m with FIN_FAR_M 1000.
    const sprint = stepper({FIN_FAR_M: 1000});
    sprint({groupFrac: 1.6});
    sprint({groupFrac: 1.6});
    assert.equal(sprint({groupFrac: 1.6, remaining: 1500}).sprintSign, true);
    // GAP_END_M 1000: onlyCritical and the sign only inside 1000 m, the score still from 2000 m (FIN_FAR_M 2000).
    const near = stepper({GAP_END_M: 1000, ...FAR});
    let o = near({...ALL, groupFrac: 1.6, remaining: 1500});
    assert.equal(o.onlyCritical, false);
    near({groupFrac: 1.6, remaining: 1500});
    o = near({groupFrac: 1.6, remaining: 1500});
    assert.equal(o.sprintSign, false);
    assert.equal(o.state.score, 7);
    assert.equal(near({groupFrac: 1.6, remaining: 1000}).onlyCritical, true);
});

// One finishTick a step, sampleT 1 Hz; `left` the metres Sauce gives (null: no event distance any more).
function ticker(opts) {
    let state = F.initialFinishScore();
    let t = 0;
    return (remaining, more = {}) => {
        t += 1000;
        const o = F.finishTick(state, {sampleT: t, remaining, rate: 1, offPlan: 0, dropped: 0, groupFrac: null, opts, ...more});
        state = o.state;
        return o;
    };
}

test('finishTick: the event distance gone after it was within FIN_LINE_M starts the finish (why line), once', () => {
    const tick = ticker();
    for (const m of [200, 100, 50, 18]) {
        assert.equal(tick(m).on, false, `${m} m`);
    }
    assert.equal(tick(18).state.left, 18);
    const gone = tick(null);
    assert.deepEqual([gone.on, gone.why, gone.det.why], [true, 'line', 'line']);
    assert.equal(gone.state.left, null);
    // Once: the next steps without an event distance are no new start (the latch in turns.mjs holds it).
    assert.equal(tick(null).on, false);
    assert.equal(tick(null).why, null);
});

test('finishTick: gone at 300 m is no line; at exactly FIN_LINE_M it is; also on a step without a new sample', () => {
    let tick = ticker();
    tick(310);
    tick(300);
    assert.equal(tick(null).on, false);
    tick = ticker();
    tick(F.FIN_LINE_M);
    assert.equal(tick(null).why, 'line');
    tick = ticker();
    tick(31);
    assert.equal(tick(null).on, false);
    // The same sampleT (no new sample) on the step the distance goes: still the line.
    let st = F.initialFinishScore();
    st = F.finishTick(st, {sampleT: 1000, remaining: 12, rate: 1}).state;
    const r = F.finishTick(st, {sampleT: 1000, remaining: null, rate: 1});
    assert.deepEqual([r.on, r.why], [true, 'line']);
    // The cache of the score is not the line: a later repeat of that sampleT does not hold the finish on.
    assert.equal(r.state.out.on, false);
    assert.equal(F.finishTick(r.state, {sampleT: 1000, remaining: null, rate: 1}).on, false);
});

test('finishTick: FIN_LINE_M can be overridden; a route ride (never an event distance) never gets the line', () => {
    let tick = ticker({FIN_LINE_M: 10});
    tick(20);
    assert.equal(tick(null).on, false);
    tick = ticker({FIN_LINE_M: 10});
    tick(8);
    assert.equal(tick(null).why, 'line');
    tick = ticker();
    for (let i = 0; i < 20; i++) {
        assert.equal(tick(null).on, false);
    }
});

test('endGapsStep: the latch\'s range follows the opts (the larger of FIN_FAR_M and GAP_END_M)', () => {
    const on = {onlyCritical: true, sprint: true};
    const res = {onlyCritical: false, sprintSign: false};
    assert.equal(F.endGapsStep(on, {finish: false, res, remaining: 1500, still: false, opts: {FIN_FAR_M: 1000}}).sprint, true);
    assert.equal(F.endGapsStep(on, {finish: false, res, remaining: 1500, still: false,
                                    opts: {FIN_FAR_M: 1000, GAP_END_M: 1000}}).sprint, false);
    assert.equal(F.endGapsStep(on, {finish: false, res, remaining: 2500, still: false, opts: {FIN_FAR_M: 3000}}).sprint, true);
});

test('by default the score counts within 1000 m only, while the gaps\' 2 km (GAP_END_M) still reach 2000 m', () => {
    // The user's pick, 27 Nov 2026 ("Recommended (1 km)"): FIN_FAR_M 1000, GAP_END_M stays 2000.
    const step = stepper();
    for (const remaining of [2000, 1500, 1001]) {
        const o = step({...ALL, groupFrac: 1.6, remaining});
        assert.equal(o.state.score, 0, `${remaining} m`);
        assert.equal(o.on, false);
        assert.equal(o.onlyCritical, true, `${remaining} m`);
    }
    // Three samples in a row at 1.6 inside 2000 m: the sprint sign, with a score of 0.
    assert.equal(step({groupFrac: 1.6, remaining: 1001}).sprintSign, true);
    assert.equal(step({...ALL, remaining: 1000}).state.score, 9);
    assert.equal(step({remaining: 2001}).onlyCritical, false);
    // The end-gap latch (and the finish latch) range: 2000 m.
    assert.equal(F.finishFarM(), 2000);
    const on = {onlyCritical: true, sprint: true};
    const res = {onlyCritical: true, sprintSign: false};
    assert.equal(F.endGapsStep(on, {finish: false, res, remaining: 1900, still: false}).sprint, true);
    assert.equal(F.endGapsStep(on, {finish: false, res, remaining: 2001, still: false}).sprint, false);
});

// ---------- params (engine settings): turnsStep hands params.finish over as these opts ----------

test('opts: an empty (frozen) opts object equals none; FIN_MAX follows FIN_SCORE unless given', () => {
    assert.equal(F.finishFarM(Object.freeze({})), F.finishFarM(undefined));
    assert.equal(F.finishFarM({FIN_FAR_M: 3000}), 3000);
    const run = opts => {
        let st = F.initialFinishScore();
        for (let k = 1; k <= 60; k++) {
            st = F.finishScoreStep(st, {sampleT: k, remaining: 900, rate: 3, offPlan: 1, dropped: 1, groupFrac: 0, opts}).state ?? st;
        }
        return st;
    };
    assert.equal(run(undefined).score, F.FIN_MAX);
    assert.deepEqual(run(Object.freeze({})), run(undefined));
    assert.equal(run({FIN_SCORE: 20}).score, 40);                 // FIN_SCORE + 20
    assert.equal(run({FIN_SCORE: 20, FIN_MAX: 25}).score, 25);
});
