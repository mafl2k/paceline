// Run with: node --test tests/pipeline.test.mjs
// The engine pipeline (pages/src/engine/pipeline.mjs) against today's wiring, frozen in tests/fixtures/before/rotate.mjs
// (paceline.mjs rotate() at 847ad81): on the demo's nearby lists, each update `sample` then `step` both ways, the
// states must be equal after every update. Plus the pipeline's own rules: a throwing shadow, gap warning or wheel cue
// stops nothing else, my own power fed in the step equals a sample before it, and the clocks never read the gap
// warning (one-way rule, signal architecture spec 2026-11-28).
import test from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {startDemo} from '../pages/src/demo.mjs';
import {samplePlan} from '../pages/src/engine/demoplan.mjs';
import {selfEntry} from '../pages/src/engine/recording.mjs';
import * as R from '../pages/src/engine/rotation.mjs';
import {initialGaps} from '../pages/src/engine/gaps.mjs';
import {ownPower} from '../pages/src/engine/sensors.mjs';
import {initialPipeline, pipelineSample, pipelinePlan, pipelineStep} from '../pages/src/engine/pipeline.mjs';
import {beforeInitial, beforeSample, beforePlan, beforeStep} from './fixtures/before/rotate.mjs';
import {powerFeed, KEEP_MS} from './fixtures/before/powerfeed.mjs';

const {rotationStep} = R;
const EMPTY_AT = 300;     // the update before which Zwift's data goes (currentNearby's [] after MAX_AGE_MS)
const EMPTY_N = 20;       // for this many updates


// The demo's nearby lists as tests/demo.test.mjs runDemo makes them (seeded Math.random, fake Date.now, fake
// setInterval, samplePlan()), with EMPTY_N empty lists inserted at update EMPTY_AT (one a second; the later updates
// come EMPTY_N s later). Each update: {now, list, selfId, grade}; selfId and grade are the mod's (kept from the last
// list that had me: resolveSelf caches the id, samplePower keeps the grade).
function demoUpdates(t, {dur = 520, seed}) {
    const T0 = 1_700_000_000_000;
    let clock = T0, tick = null, r = seed;
    t.mock.method(Math, 'random', () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648);
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(globalThis, 'setInterval', fn => {
        tick = fn;
        return 1;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    globalThis.location = {search: ''};
    const plan = samplePlan();
    const lists = [];
    try {
        startDemo(plan, list => lists.push([clock, list]));
        for (let k = 1; k < dur; k++) {
            clock = T0 + k * 1000;
            tick();
        }
    } finally {
        delete globalThis.location;
    }
    t.mock.restoreAll();
    const timed = [];
    lists.forEach(([now, list], i) => {
        if (i === EMPTY_AT) {
            for (let k = 0; k < EMPTY_N; k++) {
                timed.push([now + k * 1000, []]);
            }
        }
        timed.push([i >= EMPTY_AT ? now + EMPTY_N * 1000 : now, list]);
    });
    let selfId = null, grade = null;
    const updates = timed.map(([now, list]) => {
        const me = selfEntry(list);
        if (me) {
            selfId = String(me.athleteId);
            grade = Number.isFinite(me.state?.grade) ? me.state.grade * 100 : null;
        }
        return {now, list, selfId, grade};
    });
    return {plan, updates};
}


const pick = s => ({rot: s.rot, gaps: s.gaps, sensors: s.sensors, cue: s.cue, shadow: s.shadow, shadowOk: s.shadowOk});
const ridersOf = plan => new Set((plan ? plan.riders : []).map(x => x.id));


// One ride both ways. `planAt(i)`: the plan for update i (a change carries both states, as loadPlan); `selfAt(u, i)`
// the self id the mod has. `muted`: both ways. `demo` false: the production finish rule (turnOpts {} vs beforeStep's
// demo false). `pipeOpts`: extra pipelineStep options. Calls `check(i, pipe, before)` after each update.
function rideBoth(updates, {plan, planAt = () => plan, selfAt = u => u.selfId, muted = false, demo = true,
                            pipeOpts = {}, check}) {
    let p = initialPipeline(), b = beforeInitial(), cur = plan;
    updates.forEach((u, i) => {
        const pl = planAt(i);
        if (pl !== cur) {
            cur = pl;
            p = pipelinePlan(p, pl);
            b = beforePlan(b, pl);
        }
        const riderIds = ridersOf(cur);
        const selfId = selfAt(u, i);
        const inputs = {now: u.now, plan: cur, riderIds, selfId, nearby: u.list, grade: u.grade, terrain: undefined};
        p = pipelineSample(p, u.list, u.now);
        p = pipelineStep(p, {...inputs, muted, turnOpts: demo ? {finishRule: 'fixed'} : {}, shadowStep: rotationStep,
                             withCue: true, ...pipeOpts});
        b = beforeSample(b, u.list, u.now);
        b = beforeStep(b, {...inputs, muted, demo});
        check(i, p, b);
    });
}


test("pipeline: equals today's wiring on the demo", t => {
    for (const seed of [1, 7, 42, 1234, 99999]) {
        const {plan, updates} = demoUpdates(t, {dur: 520, seed});
        assert.equal(updates.length, 520 + EMPTY_N, `seed ${seed}`);
        let pulls = 0;
        rideBoth(updates, {plan, check: (i, p, b) => {
            assert.deepEqual(pick(p), pick(b), `seed ${seed}, update ${i}`);
            assert.deepEqual(p.self, b.self, `seed ${seed}, update ${i}: self`);
            pulls += p.rot.front.puller != null ? 1 : 0;
        }});
        // The ride is a real one: a puller most of the time, the cue and the gap warning stepped.
        assert.ok(pulls > 400, `seed ${seed}: ${pulls} updates with a puller`);
    }
});


test("pipeline: equals today's wiring with a plan's minimumFinishers", t => {
    // samplePlan() has none (0), so the ride above runs the GAP_FINISHERS fallback; this one the plan's `needed`.
    const {plan, updates} = demoUpdates(t, {seed: 42});
    const three = {...plan, minimumFinishers: 3};
    rideBoth(updates, {plan: three, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
    }});
});


test("pipeline: equals today's wiring while muted", t => {
    // Outside a TTT event with the TTT-only option: the clocks go on, the gap warning and the cue stay inactive.
    const {plan, updates} = demoUpdates(t, {seed: 1});
    let clocksRan = false;
    rideBoth(updates, {plan, muted: true, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
        clocksRan ||= p.rot.front.puller != null;
    }});
    assert.ok(clocksRan, 'the clocks ran while muted');
});


test("pipeline: equals today's wiring with the production finish rule", t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    rideBoth(updates, {plan, demo: false, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
    }});
});


test("pipeline: equals today's wiring with no self id", t => {
    const {plan, updates} = demoUpdates(t, {seed: 1});
    rideBoth(updates, {plan, selfAt: (u, i) => (i < 10 ? null : u.selfId), check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
    }});
});


test("pipeline: equals today's wiring without a plan", t => {
    const {updates} = demoUpdates(t, {seed: 1});
    rideBoth(updates.slice(0, 60), {plan: null, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
    }});
});


test("pipeline: equals today's wiring with a rider not in the plan near the team, and with me not in the plan", t => {
    // A made-up stranger (not in the plan, nor on its bench) rides 3 m behind me, with my power and speed: the
    // sensors, the clocks and the gap warning must leave him out as today. With me not in the plan's riders (my id
    // left out) my own row is still in the positions (alignedPositions keeps the self row), and the gap warning gets
    // the plan riders' only: the plan-rider filter of its positions is what this pins.
    const {plan, updates} = demoUpdates(t, {seed: 42});
    const STRANGER = 9100001;
    const withStranger = updates.map(u => {
        const me = selfEntry(u.list);
        return !me ? u : {...u, list: [...u.list, {...me, athleteId: STRANGER, self: false, watching: false,
                                                    gapDistance: 3, gap: 0.24, athlete: {sanitizedFullname: 'Zed Z'}}]};
    });
    assert.ok(!plan.riders.some(r => String(r.id) === String(STRANGER)));
    let gapped = 0;
    rideBoth(withStranger, {plan, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `stranger, update ${i}`);
    }});
    const selfId = updates.find(u => u.selfId !== null).selfId;
    const withoutMe = {...plan, riders: plan.riders.filter(r => String(r.id) !== selfId)};
    assert.equal(withoutMe.riders.length, plan.riders.length - 1, 'I was a plan rider');
    rideBoth(withStranger, {plan: withoutMe, check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `me not in the plan, update ${i}`);
        gapped += Object.keys(p.gaps.riders || {}).length ? 1 : 0;
    }});
    assert.ok(gapped > 0, `gap state seen in ${gapped} updates`);
});


test('pipeline: a plan swap carries as today', t => {
    const {plan, updates} = demoUpdates(t, {seed: 42});
    const swapped = {...plan, sig: `${plan.sig}-swap`, riders: [...plan.riders].reverse()};
    let carried = false;
    rideBoth(updates, {plan, planAt: i => (i < 200 ? plan : swapped), check: (i, p, b) => {
        assert.deepEqual(pick(p), pick(b), `update ${i}`);
        carried ||= i === 200 && p.rot.front.puller != null;
    }});
    assert.ok(carried, 'a puller right after the swap');
});


test('pipeline: a throwing shadow step leaves the rest stepping, and the shadow steps on after it', t => {
    // The shadow throws for updates FROM..TO - 1 only. During the stretch it is kept as it was at update FROM - 1 and
    // shadowOk is false; after it shadowOk is true again and it steps on from the kept state, as a shadow that only
    // paused for the stretch (`paused`: the same steps, the state passed through unchanged in the stretch).
    const FROM = 100, TO = 120;
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const riderIds = ridersOf(plan);
    const inStretch = i => i >= FROM && i < TO;
    let ok = initialPipeline(), bad = initialPipeline(), paused = initialPipeline(), kept = null, moved = 0;
    updates.forEach((u, i) => {
        const inputs = {now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade,
                        terrain: undefined, turnOpts: {finishRule: 'fixed'}, withCue: true};
        ok = pipelineStep(pipelineSample(ok, u.list, u.now), {...inputs, shadowStep: rotationStep});
        bad = pipelineStep(pipelineSample(bad, u.list, u.now), {...inputs, shadowStep: (sh, a) => {
            if (inStretch(i)) {
                throw new Error('x');
            }
            return rotationStep(sh, a);
        }});
        paused = pipelineStep(pipelineSample(paused, u.list, u.now), {...inputs, shadowStep: (sh, a) =>
            (inStretch(i) ? {state: sh} : rotationStep(sh, a))});
        if (i === FROM - 1) {
            kept = bad.shadow;
            assert.deepEqual(kept, ok.shadow, 'the same shadow before the stretch');
        }
        if (inStretch(i)) {
            assert.equal(bad.shadowOk, false, `update ${i}`);
            assert.deepEqual(bad.shadow, kept, `update ${i}: the shadow of update ${FROM - 1}`);
            assert.equal(bad.shadowError.message, 'x', `update ${i}`);
        } else {
            assert.equal(bad.shadowOk, true, `update ${i}`);
            assert.equal(bad.shadowError, null, `update ${i}`);
            assert.deepEqual(bad.shadow, paused.shadow, `update ${i}: the shadow steps on`);
            moved += i >= TO && !isDeepStrictEqual(bad.shadow, kept) ? 1 : 0;
        }
        assert.equal(ok.shadowOk, true);
        assert.equal(ok.shadowError, null);
        for (const k of ['rot', 'gaps', 'sensors', 'cue']) {
            assert.deepEqual(bad[k], ok[k], `${k} at update ${i}`);
        }
    });
    assert.ok(moved > 0, 'the shadow moved on after the stretch');
});


// A state part that throws on every read: an input that makes its step throw (a broken state of the step before).
const broken = what => new Proxy({}, {get() {
    throw new Error(`broken ${what}`);
}});


test('pipeline: a throwing gap warning or wheel cue keeps its state and stops nothing else', t => {
    // At update AT the gap warning's (or the cue's) state of the step before is broken: its step throws. The clocks,
    // the sensors and `self` are this step's, equal to the normal run; the broken part is kept as it was, the error
    // comes back as sideError; null in every normal step.
    const {plan, updates} = demoUpdates(t, {seed: 42});
    const riderIds = ridersOf(plan);
    const AT = 200;
    let p = initialPipeline();
    assert.equal(p.sideError, null, 'initialPipeline has sideError');
    const stepAt = (q, u, {withCue = true} = {}) => pipelineStep(pipelineSample(q, u.list, u.now), {
        now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade, terrain: undefined,
        turnOpts: {finishRule: 'fixed'}, shadowStep: rotationStep, withCue});
    for (const u of updates.slice(0, AT)) {
        p = stepAt(p, u);
        assert.equal(p.sideError, null);
    }
    assert.ok(Object.keys(p.gaps.riders || {}).length > 0 || p.rot.front.puller != null, 'a ride under way');
    const u = updates[AT];
    // The gap warning both with the cue (which reads the gap state too) and without it (the runner: only the gap
    // step can set sideError there).
    for (const [part, withCue] of [['gaps', true], ['gaps', false], ['cue', true]]) {
        const what = `${part}${withCue ? '' : ' without the cue'}`;
        const normal = stepAt(p, u, {withCue});
        assert.equal(normal.sideError, null, what);
        const bad = broken(part === 'gaps' ? 'gap state' : 'cue state');
        const out = stepAt({...p, [part]: bad}, u, {withCue});
        for (const k of ['rot', 'sensors', 'self', 'shadow', 'shadowOk']) {
            assert.deepEqual(out[k], normal[k], `${what}: ${k}`);
        }
        assert.equal(out[part], bad, `${what}: kept`);
        assert.match(out.sideError?.message ?? '', part === 'gaps' ? /broken gap state/ : /broken cue state/, what);
        assert.equal(out.shadowError, null, what);
        if (part === 'cue') {
            // The gap warning stepped on as normal.
            assert.deepEqual(out.gaps, normal.gaps, what);
        }
        assert.notDeepEqual(normal.sensors, p.sensors, `${what}: the sensors stepped`);
    }
});


test('pipeline: own power fed in the step (ownKeepMs) equals a sample before each step', t => {
    for (const seed of [1, 42]) {
        const {plan, updates} = demoUpdates(t, {seed});
        const riderIds = ridersOf(plan);
        let fed = initialPipeline(), sampled = initialPipeline();
        updates.forEach((u, i) => {
            const inputs = {now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade,
                            terrain: undefined, turnOpts: {finishRule: 'fixed'}, shadowStep: rotationStep, withCue: true};
            fed = pipelineStep(fed, {...inputs, ownKeepMs: 5000});
            sampled = pipelineStep(pipelineSample(sampled, u.list, u.now, {keepMs: 5000}), inputs);
            assert.deepEqual(fed.rot, sampled.rot, `seed ${seed}, update ${i}`);
        });
    }
});


test('pipeline: my own power keeps its keep time (10 s) across a hole in my rows', t => {
    // My rows go for HOLE_N updates (the others keep coming): a gap of HOLE_N + 1 s between two of my samples, over
    // the mod's POWER_KEEP_MS (5 s) but under KEEP_MS (10 s). Fed in the step (ownKeepMs) and sampled before it
    // (pipelineSample keepMs), my power and drafts must equal the replay's frozen powerFeed (race-ref KEEP_MS) after
    // every update, and keep the samples from before the hole.
    const HOLE_AT = 150, HOLE_N = 7;
    assert.equal(KEEP_MS, 10000);
    const {plan, updates: all} = demoUpdates(t, {seed: 42});
    const updates = all.slice(0, 250).map((u, i) => (i >= HOLE_AT && i < HOLE_AT + HOLE_N ?
        {...u, list: u.list.filter(x => x.self !== true)} : u));
    assert.ok(updates[HOLE_AT].list.length > 0, 'the others keep coming');
    const riderIds = ridersOf(plan);
    const ref = powerFeed(R);
    let fed = initialPipeline(), sampled = initialPipeline(), kept = false;
    updates.forEach((u, i) => {
        const inputs = {now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade,
                        terrain: undefined, turnOpts: {finishRule: 'fixed'}, shadowStep: rotationStep, withCue: true};
        fed = pipelineStep(fed, {...inputs, ownKeepMs: KEEP_MS});
        sampled = pipelineStep(pipelineSample(sampled, u.list, u.now, {keepMs: KEEP_MS}), inputs);
        ref.feed(selfEntry(u.list), u.now);
        for (const [name, s] of [['fed', fed], ['sampled', sampled]]) {
            const own = ownPower(s.sensors);
            assert.deepEqual({hist: own.hist, drafts: own.drafts}, {hist: ref.hist, drafts: ref.drafts},
                             `${name}, update ${i}`);
        }
        assert.deepEqual(fed.rot, sampled.rot, `update ${i}`);
        if (i === HOLE_AT + HOLE_N) {
            kept = ref.hist.length > 1 && ref.hist[0].t < updates[HOLE_AT].now;
        }
    });
    assert.ok(kept, 'the samples from before the hole are kept');
});


test('pipeline: the clocks do not read the gap warning', t => {
    for (const seed of [1, 42]) {
        const {plan, updates} = demoUpdates(t, {seed});
        const riderIds = ridersOf(plan);
        let normal = initialPipeline(), blind = initialPipeline(), warned = 0;
        updates.forEach((u, i) => {
            const inputs = {now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade,
                            terrain: undefined, turnOpts: {finishRule: 'fixed'}, shadowStep: rotationStep, withCue: true};
            normal = pipelineStep(pipelineSample(normal, u.list, u.now), inputs);
            blind = pipelineStep(pipelineSample({...blind, gaps: initialGaps()}, u.list, u.now), inputs);
            assert.deepEqual(blind.rot, normal.rot, `seed ${seed}, update ${i}`);
            warned += Object.keys(normal.gaps.riders || {}).length ? 1 : 0;
        });
        // The gap warning had state to hide: the test would pass trivially otherwise.
        assert.ok(warned > 0, `seed ${seed}: gap state seen in ${warned} updates`);
    }
});


// ---- Engine settings (params.mjs): one tree for both sides of the step ----------------------------------------

// One ride through the pipeline alone, the demo's finish rule; `params` given to every step (undefined: the key left
// out; `turnOpts` extra turnOpts). Returns the state after each update.
function ridePipe(updates, plan, params, turnOpts = {}) {
    const riderIds = ridersOf(plan);
    let p = initialPipeline();
    return updates.map(u => {
        p = pipelineSample(p, u.list, u.now);
        p = pipelineStep(p, {now: u.now, plan, riderIds, selfId: u.selfId, nearby: u.list, grade: u.grade,
                             terrain: undefined, turnOpts: {finishRule: 'fixed', ...turnOpts}, shadowStep: rotationStep,
                             withCue: true,
                             ...(params === undefined ? {} : {params})});
        return p;
    });
}
const fullWarnings = states => states.reduce((n, p) => n + Object.values(p.gaps.riders || {}).filter(r => r.open).length, 0);
const hangingN = states => states.reduce((n, p) => n + p.rot.hanging.length, 0);


test('pipeline: params reach both sides', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const none = ridePipe(updates, plan);
    // The gap warning's own threshold: fewer full warnings, the clocks untouched (they never read the warning).
    const gaps = ridePipe(updates, plan, {gaps: {GAP_ON_M: 30}});
    assert.ok(fullWarnings(none) > 0, `full warnings without params: ${fullWarnings(none)}`);
    assert.ok(fullWarnings(gaps) < fullWarnings(none), `${fullWarnings(gaps)} < ${fullWarnings(none)}`);
    gaps.forEach((p, i) => assert.deepEqual(p.rot, none[i].rot, `update ${i}: rot`));
    // The main chain's own line: fewer riders cut off behind a gap.
    const line = ridePipe(updates, plan, {line: {LINE_ON_M: 30}});
    assert.ok(hangingN(none) > 0, `hanging without params: ${hangingN(none)}`);
    assert.ok(hangingN(line) < hangingN(none), `${hangingN(line)} < ${hangingN(none)}`);
    // turnOpts can never replace the tree (a `params` key in them is overridden by the step's own).
    ridePipe(updates, plan, {line: {LINE_ON_M: 30}}, {params: null})
        .forEach((p, i) => assert.deepEqual(p.rot, line[i].rot, `update ${i}: turnOpts.params`));
});


test('pipeline: GAP_FINISHERS from params when the plan gives none, the plan\'s minimumFinishers first', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const critical = states => states.reduce((n, p) => n + Object.values(p.gaps.riders || {}).filter(r => r.critical).length, 0);
    assert.equal(plan.minimumFinishers > 0, false, 'samplePlan gives none');
    const none = ridePipe(updates, plan);
    const one = ridePipe(updates, plan, {gaps: {GAP_FINISHERS: 1}});
    assert.notEqual(critical(one), critical(none), `critical ${critical(one)} vs ${critical(none)}`);
    const three = {...plan, minimumFinishers: 3};
    const planNone = ridePipe(updates, three);
    ridePipe(updates, three, {gaps: {GAP_FINISHERS: 1}})
        .forEach((p, i) => assert.deepEqual(p.gaps, planNone[i].gaps, `update ${i}: the plan's 3 win`));
});


test('pipeline: params: {} equals no params', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const none = ridePipe(updates, plan);
    for (const params of [{}, null]) {
        ridePipe(updates, plan, params).forEach((p, i) => assert.deepEqual(p, none[i], `${JSON.stringify(params)}, update ${i}`));
    }
});


test('pipeline: params.own reaches the clocks: own.OWN_ON 0 counts no own pull time, the pulls are recorded alike', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const on = ridePipe(updates, plan);
    const off = ridePipe(updates, plan, {own: {OWN_ON: 0}});
    assert.ok(on.some(p => Object.keys(p.rot.ownExp ?? {}).length > 0), 'the demo has stable riders');
    off.forEach((p, i) => {
        assert.deepEqual(p.rot.ownExp, {}, `update ${i}`);
        assert.deepEqual(p.rot.own, on[i].rot.own, `update ${i}: the same pulls`);
    });
});


test('pipeline: params.change reaches the clocks', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const off = ridePipe(updates, plan, {change: {CHG_ON: 0}});
    const on = ridePipe(updates, plan, {change: {CHG_ON: 1}});
    const via = states => states.map(p => p.rot.change?.via ?? null);
    assert.ok(!via(off).includes('score'), 'today\'s rule with CHG_ON 0');
    assert.ok(via(on).includes('score'), `the account made a change: ${JSON.stringify(via(on).filter(Boolean))}`);
    assert.ok(on.some((p, i) => !isDeepStrictEqual(p.rot, off[i].rot)), 'another ride');
    // CHG_ON 1 is the default ride (the user's pick, 3 Dec 2026).
    ridePipe(updates, plan).forEach((p, i) => assert.deepEqual(p, on[i], `update ${i}`));
});


test('pipeline: a bad tree throws from the step', t => {
    const {plan, updates} = demoUpdates(t, {seed: 7});
    const u = updates[0];
    const step = params => pipelineStep(initialPipeline(), {now: u.now, plan, riderIds: ridersOf(plan), selfId: u.selfId,
                                                             nearby: u.list, grade: u.grade, terrain: undefined, params});
    assert.throws(() => step({gaps: {GAP_ONM: 1}}), /gaps\.GAP_ONM/);
    assert.throws(() => step({gap: {GAP_ON_M: 1}}), /unknown module gap/);
    for (const n of [1, 6, 2.5]) {
        assert.throws(() => step({own: {OWN_N: n}}), /own\.OWN_N must be a whole number from 2 to 5/);
    }
    // The old signals object and params.signals together: turnsStep's error, through the step.
    assert.throws(() => pipelineStep(initialPipeline(), {now: u.now, plan, riderIds: ridersOf(plan), selfId: u.selfId,
                                                          nearby: u.list, grade: u.grade, terrain: undefined,
                                                          params: {signals: {SIG_POS_M: 3}},
                                                          turnOpts: {signals: {posM: 2}}}), /signals/);
});
