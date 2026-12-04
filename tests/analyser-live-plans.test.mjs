// Run with: node --test tests/analyser-live-plans.test.mjs
// A race whose plan is replaced mid-race (race-ref --live-plans): the plan stretches from the recordings' plan codes,
// the race positions over every plan, the reference judged on the plan live at each second, the replay feeding each
// tick its own plan with the engine's own swap, and a race on one plan exactly as before. Made-up riders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildReference, planAt, planValueAt, racePositions} from '../tools/race-ref/reference.mjs';
import {viewsOf, livePlanStretches, plansWithoutFile} from '../tools/race-ref/input.mjs';
import {runEngine} from '../tools/race-ref/engines.mjs';
import {alignLadder} from '../tools/race-ref/ladder.mjs';
import {lineDistance} from '../tools/analyser/changes.mjs';
import {analyse} from '../tools/ride-report/analyse.mjs';
import {run as buildRef} from '../tools/race-ref/race-ref.mjs';
import {importAll, openInputs, listViews, loadView} from '../tools/analyser/inputs.mjs';
import {runIdentity, openRuns, readOutput, readFigures} from '../tools/analyser/runs.mjs';
import {addRace} from '../tools/analyser/refs.mjs';
import {makeDataDir} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const P2 = [{sig: 'P2TEST', text: JSON.stringify(M.PLAN2)}];
const REPO = fileURLToPath(new URL('..', import.meta.url));
const STUB_OLD = fileURLToPath(new URL('./fixtures/race-ref/stub-engine', import.meta.url));
const STUB_TURNS = fileURLToPath(new URL('./fixtures/race-ref/stub-turns', import.meta.url));

// The F03 shape with made-up riders: five riders in the first plan, the ladder 5 2 3 4 1 (#5 rides between #1 and
// #2), then from SWITCH_S on the plan of the four others, 1 2 3 4. #5 pulls 0..29 of every round before the switch
// and is gone after. Pulls: #1 40 s in the first plan, 30 s in the second; the others 30 s.
const SWITCH_S = 180;
const FRONTS = [[1, 0, 29], [5, 30, 59], [2, 60, 89], [3, 90, 119], [4, 120, 149], [1, 150, 179],
                [2, 180, 209], [3, 210, 239], [4, 240, 269], [1, 270, 299]];
const N = 300;
function liveInput({plans = true} = {}) {
    const n = 5;
    const front = new Int32Array(N);
    for (const [who, from, to] of FRONTS) {
        front.fill(who, from, to + 1);
    }
    const frames = [];
    for (let s = 0; s < N; s++) {
        // Everybody in one line, 2 m apart; #5 falls 200 m back at the switch (gone).
        const rows = [1, 2, 3, 4, 5].map(k => [k, 10 * s - 2 * k - (k === 5 && s >= SWITCH_S - 40 ? 200 : 0)]);
        frames.push({pos: rows.map(([k, x]) => ({k, x, age: 0})), power: {}});
    }
    const dist = Float64Array.from({length: N}, (_, s) => 10 * s);
    const alt = new Float64Array(N).fill(10);
    const view = {self: 2, front, frames, dist, alt, traffic: null, gaps: null};
    const planS = [0, 30, 30, 30, 30, 30];
    const planW = [0, 300, 300, 300, 300, 310];
    const input = {t0: 0, tEnd: (N - 1) * 1000, N, raceS: N - 1, n, planSig: 'LIVEB', ids: ['a', 'b', 'c', 'd', 'e'],
                   planS, planW, views: [view]};
    if (plans) {
        input.plans = [{fromS: 0, sig: 'LIVEA', order: [5, 2, 3, 4, 1], planS: [0, 40, 30, 30, 30, 30], planW: [0, 350, 300, 300, 300, 310]},
                       {fromS: SWITCH_S, sig: 'LIVEB', order: [1, 2, 3, 4], planS: [0, 30, 30, 30, 30, 0], planW: [0, 300, 300, 300, 300, 0]}];
    }
    return input;
}


test('planAt: without plans the one plan, 1..n and the reference\'s pulls; with plans the stretch live at the second', () => {
    const one = {n: 3, planSig: 'X', planS: [0, 30, 40, 50], planW: [0, 1, 2, 3]};
    assert.deepEqual(planAt(one, 99), {fromS: 0, sig: 'X', order: [1, 2, 3], planS: one.planS, planW: one.planW});
    const {n, planS, planW, plans} = liveInput();
    const live = {n, planS, planW, plans};
    assert.equal(planAt(live, 0).sig, 'LIVEA');
    assert.equal(planAt(live, SWITCH_S - 1).sig, 'LIVEA');
    assert.equal(planAt(live, SWITCH_S).sig, 'LIVEB');
    assert.equal(planValueAt(live, 10, 1, 'planS'), 40);
    assert.equal(planValueAt(live, 200, 1, 'planS'), 30);
    // A rider of no plan of that second: his last plan's value (the reference's).
    assert.equal(planValueAt(live, 200, 5, 'planW'), 310);
});


test('buildReference with live plans: classes, plan pulls and the countdown follow the plan live at each second', () => {
    const ref = buildReference(liveInput());
    assert.deepEqual(ref.turns.map(t => [t.who, t.start, t.kind]),
                     [[1, 0, 'first'], [5, 30, 'next'], [2, 60, 'next'], [3, 90, 'next'], [4, 120, 'next'], [1, 150, 'next'],
                      [2, 180, 'next'], [3, 210, 'next'], [4, 240, 'next'], [1, 270, 'next']]);
    // #1's plan pull is 40 s in the first plan and 30 s in the second.
    assert.equal(ref.turns[0].planS, 40);
    assert.equal(ref.turns[0].planW, 350);
    assert.equal(ref.turns[9].planS, 30);
    // At +0:10 #2 waits for #1 (40 - 10 + 10 allowance) and #5 (30): 70 s.
    assert.equal(ref.countdown[2][10], 70);
    // After the switch #5 is in no plan: no countdown, even where he would be present.
    assert.ok(ref.countdown[5].slice(SWITCH_S).every(x => x === null));
    // At +3:20 (#2 pulls, 20 s in) #1 waits for #2, #3 and #4: 10 + 10 + 30 + 10 + 30.
    assert.equal(ref.countdown[1][200], 90);
    assert.deepEqual(ref.plans, liveInput().plans);

    // The same race on the last plan alone: #5's turn is out of the line order, #1 -> #5 is a back change.
    const flat = buildReference(liveInput({plans: false}));
    assert.equal(flat.turns[1].kind, 'back');
    assert.equal(flat.plans, undefined);
});


test('buildReference: one stretch of the plan itself gives the reference without live plans, plans key aside', () => {
    const base = liveInput({plans: false});
    const flat = buildReference(base);
    const one = buildReference({...base, plans: [{fromS: 0, sig: 'LIVEB', order: [1, 2, 3, 4, 5], planS: base.planS, planW: base.planW}]});
    const {plans, ...rest} = one;
    assert.equal(plans.length, 1);
    assert.deepEqual(rest, flat);
});


test('alignLadder: the due rider follows the plan live at the pull\'s start', () => {
    const ref = JSON.parse(JSON.stringify(buildReference(liveInput())));
    const {pulls} = alignLadder(ref);
    assert.deepEqual(pulls.map(p => p.due), [1, 5, 2, 3, 4, 1, 2, 3, 4, 1]);
    const flat = alignLadder(JSON.parse(JSON.stringify(buildReference(liveInput({plans: false})))));
    // On the last plan alone #5 is never due after #1 at +0:30 (he is due after #4 at the order 1..5).
    assert.notEqual(flat.pulls[1].due, 5);
});


test('lineDistance: in the live plan\'s order; a rider outside it goes after it', () => {
    const present = [[], [1], [1], [1], [1], [1]];
    assert.equal(lineDistance(present, 5, 0, 1, 5), 'back');
    assert.equal(lineDistance(present, 5, 0, 1, 5, [5, 2, 3, 4, 1]), 'next');
    assert.equal(lineDistance(present, 5, 0, 4, 1, [1, 2, 3, 4]), 'next');
    // #5 not in the plan [1 2 3 4]: he goes after #4, so #4 -> #5 is next.
    assert.equal(lineDistance(present, 5, 0, 4, 5, [1, 2, 3, 4]), 'next');
});


// A ride as livePlanStretches reads it: ticks at the given race seconds with their plan codes (null: no plan).
function fakeRide(list, plans) {
    const sigs = list.map(([, sig]) => sig);
    return {ticks: list.map(([s]) => ({ts: s * 1000})), sigs, plans, planAt: i => plans.get(sigs[i]) ?? null};
}


test('livePlanStretches: the earliest recording starts a stretch; a catching-up one and ticks without a plan start none', () => {
    const P = sig => ({sig, riders: [{id: sig}]});
    const plans = new Map(['A', 'B', 'C', 'X'].map(s => [s, P(s)]));
    // Recording 0: X one tick before the start, then A, B at 100, C at 200.
    const r0 = fakeRide([[-5, 'X'], [-4, 'A'], [0, 'A'], [100, 'B'], [200, 'C']], plans);
    // Recording 1: no plan at first, A, B already at 90 (earliest), C at 210, a code without a plan file at 220.
    const r1 = fakeRide([[-2, null], [0, 'A'], [90, 'B'], [210, 'C'], [220, 'NOFILE']], plans);
    const out = livePlanStretches([r0, r1], 0);
    assert.deepEqual(out.map(x => [x.fromS, x.sig]), [[0, 'A'], [90, 'B'], [200, 'C']]);
    assert.deepEqual(plansWithoutFile([r0, r1]), ['NOFILE']);
    // The recordings' order does not matter: their tick times do (a draft plan X in the pen, A from before the start).
    const pen = [fakeRide([[-20, 'X'], [-10, 'A'], [50, 'A']], plans), fakeRide([[-20, 'X'], [3, 'A'], [50, 'A']], plans)];
    assert.deepEqual(livePlanStretches(pen, 0).map(x => [x.fromS, x.sig]), [[0, 'A']]);
    assert.deepEqual(livePlanStretches([...pen].reverse(), 0).map(x => [x.fromS, x.sig]), [[0, 'A']]);
    // A way back: recording 0 ran B itself and goes back to A at 120 (a mistaken upload corrected); recording 1 catches
    // up on B at 110 and on A at 125 and starts nothing.
    const back = [fakeRide([[0, 'A'], [100, 'B'], [120, 'A']], plans), fakeRide([[0, 'A'], [110, 'B'], [125, 'A']], plans)];
    assert.deepEqual(livePlanStretches(back, 0).map(x => [x.fromS, x.sig]), [[0, 'A'], [100, 'B'], [120, 'A']]);
    // A recording that missed B and A again (on A since 0, B only at 130, after the way back to A at 120) is late: it
    // starts nothing.
    const late = [fakeRide([[0, 'A'], [100, 'B'], [120, 'A']], plans), fakeRide([[0, 'A'], [130, 'B']], plans)];
    assert.deepEqual(livePlanStretches(late, 0).map(x => [x.fromS, x.sig]), [[0, 'A'], [100, 'B'], [120, 'A']]);
    // One recording, one plan: one stretch from 0.
    assert.deepEqual(livePlanStretches([fakeRide([[-30, 'A'], [50, 'A']], plans)], 0).map(x => [x.fromS, x.sig]), [[0, 'A']]);
    assert.throws(() => livePlanStretches([fakeRide([[0, null]], plans)], 0), /no plan known/);
});


test('viewsOf livePlans: the made-up recording\'s P1 -> P2 switch gives two stretches; without it, no plans key', () => {
    const live = viewsOf([{text: M.makeRecording()}], {plans: P2, livePlans: true});
    assert.deepEqual(live.plans.map(p => [p.fromS, p.sig, p.order]), [[0, 'P1TEST', [1, 2, 3, 4]], [M.SWITCH_S, 'P2TEST', [1, 2, 3, 4, 5]]]);
    // Dora (#4) pulls 30 s in P1 and 40 s in P2; Emil (#5) has no pull in P1.
    assert.equal(live.plans[0].planS[4], 30);
    assert.equal(live.plans[1].planS[4], 40);
    assert.equal(live.plans[0].planS[5], 0);
    const flat = viewsOf([{text: M.makeRecording()}], {plans: P2});
    assert.equal(flat.plans, undefined);
    assert.deepEqual(flat.ids, live.ids);
    const ref = buildReference(live);
    const dora = ref.turns.filter(t => t.who === 4);
    assert.ok(dora.some(t => t.start < M.SWITCH_S && t.planS === 30));
    assert.ok(dora.some(t => t.start >= M.SWITCH_S && t.planS === 40));
});


test('racePositions: the one plan without live plans; with them every stretch\'s riders at their race positions', () => {
    const A = {sig: 'LIVEA', riders: ['e', 'b', 'c', 'd', 'a'].map(id => ({id}))};
    const B = {sig: 'LIVEB', riders: ['a', 'b', 'c', 'd'].map(id => ({id}))};
    const get = sig => ({LIVEA: A, LIVEB: B})[sig] ?? null;
    const one = racePositions({planSig: 'LIVEB'}, get);
    assert.deepEqual(one, {pos: {a: 1, b: 2, c: 3, d: 4}, plan: B, follow: false});
    const live = racePositions({planSig: 'LIVEB', plans: liveInput().plans}, get);
    assert.deepEqual(live.pos, {e: 5, b: 2, c: 3, d: 4, a: 1});
    assert.equal(live.plan, A);
    assert.equal(live.follow, true);
    assert.throws(() => racePositions({planSig: 'LIVEB', plans: liveInput().plans}, sig => (sig === 'LIVEA' ? null : B)),
                  /built on plan LIVEA, which the recording does not hold/);
    const clash = {...A, riders: ['a', 'b', 'c', 'd', 'e'].map(id => ({id}))};
    assert.throws(() => racePositions({planSig: 'LIVEB', plans: liveInput().plans}, sig => (sig === 'LIVEA' ? clash : B)),
                  /earlier stretch/);
    assert.throws(() => racePositions({}, get), /no planSig/);
});


// The made-up recording (Bert's), P1 until SWITCH_S, then P2 with Emil: the grid and the race positions.
function engineInput(opts = {}) {
    const text = M.makeRecording(opts);
    const input = viewsOf([{text}], {plans: P2});
    const {ride} = analyse(text, {plans: P2});
    const pos = Object.fromEntries(input.ids.map((id, i) => [id, i + 1]));
    return {ride, base: {N: input.N, t0: input.t0, pos}};
}


test('runEngine follow (turn clocks, hand stepper): each tick gets its own plan, one carryTurns at the switch', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-turns/pages/src/engine/turns.mjs');
    const {ride, base} = engineInput();
    const P1 = ride.plans.get('P1TEST');
    Object.assign(stub, {puller: null, present: [0, 1, 2], calls: [], status: [], carried: []});
    const out = await runEngine(STUB_TURNS, ride, {...base, plan: P1, follow: true});
    const sigs = stub.calls.map(c => c.plan.sig);
    const first = sigs.indexOf('P2TEST');
    assert.ok(first > 0 && sigs.slice(0, first).every(x => x === 'P1TEST') && sigs.slice(first).every(x => x === 'P2TEST'));
    assert.deepEqual(stub.carried, [{n: first, sig: 'P2TEST'}]);
    // Present #1..#3: before the switch only Dora (#4) is below the line, after it Emil (#5) too.
    assert.deepEqual(out.below[50], [4]);
    assert.deepEqual(out.below[M.SWITCH_S + 20], [4, 5]);

    // Without follow: the given plan throughout, no swap.
    Object.assign(stub, {calls: [], status: [], carried: []});
    const fixed = await runEngine(STUB_TURNS, ride, {...base, plan: ride.plans.get('P2TEST')});
    assert.ok(stub.calls.every(c => c.plan.sig === 'P2TEST'));
    assert.deepEqual(stub.carried, []);
    assert.deepEqual(fixed.below[50], [4, 5]);
});


test('runEngine follow (old adapter): carryRotation once at the switch, the plan riders per tick', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const {ride, base} = engineInput();
    Object.assign(stub, {outKind: 'set', view: false, chaos: false, reason: null, hill: false, noPresent: false, puller: null,
                         tick: null, carried: []});
    const out = await runEngine(STUB_OLD, ride, {...base, plan: ride.plans.get('P1TEST'), follow: true});
    assert.equal(stub.carried.length, 1);
    assert.equal(stub.carried[0].sig, 'P2TEST');
    // #3 is out, #4 (and with P2 #5) not present; I (#2) am never listed.
    assert.deepEqual(out.below[50], [3, 4]);
    assert.deepEqual(out.below[M.SWITCH_S + 20], [3, 4, 5]);
    stub.carried = [];
});


test('runEngine follow on a ride with one plan gives the same out as without (this checkout\'s engine)', async () => {
    const {ride, base} = engineInput({chaos: true});
    assert.deepEqual([...new Set(ride.sigs)], ['P1TEST']);
    const plan = ride.plans.get('P1TEST');
    const a = await runEngine(REPO, ride, {...base, plan, extras: true, warn: () => {}});
    const b = await runEngine(REPO, ride, {...base, plan, follow: true, extras: true, warn: () => {}});
    assert.deepEqual(b, a);
});


test('runEngine follow with this checkout\'s engine: the pipeline swaps to P2 and shows Emil once he is a plan rider', async () => {
    const {ride, base} = engineInput();
    const out = await runEngine(REPO, ride, {...base, plan: ride.plans.get('P1TEST'), follow: true, warn: () => {}});
    // Emil (#5) rides 400 m back: below the line once he is in the plan, never before.
    assert.ok(out.below.slice(0, M.SWITCH_S).every(b => !b?.includes(5)));
    assert.ok(out.below.slice(M.SWITCH_S + 5, M.SWITCH_S + 30).some(b => b?.includes(5)));
});


// The analyser's data folder of the made-up race X1 (two recordings, P1 until SWITCH_S, then P2 with Emil), with P2's
// file and the reference built on the live plans.
function liveDataDir() {
    const d = makeDataDir();
    const p2 = path.join(d.dir, 'plans', 'P2TEST.json');
    fs.writeFileSync(p2, JSON.stringify(M.PLAN2));
    fs.rmSync(path.dirname(d.files.reference), {recursive: true});
    buildRef([d.files.a, d.files.b, '--plan', `P1TEST=${d.files.plan}`, '--plan', `P2TEST=${p2}`, '--out', path.dirname(d.files.reference),
              '--live-plans'], {log: () => {}});
    const races = JSON.parse(fs.readFileSync(path.join(d.dir, 'races.json'), 'utf8'));
    races[0].plans.P2TEST = 'plans/P2TEST.json';
    fs.writeFileSync(path.join(d.dir, 'races.json'), JSON.stringify(races, null, 2));
    return d;
}


test('analyser on live plans: import numbers Emil #5, the run replays each tick\'s plan, figures and outputs by position', async () => {
    const d = liveDataDir();
    try {
        const ref = JSON.parse(fs.readFileSync(d.files.reference, 'utf8'));
        assert.equal(ref.planSig, 'P2TEST');
        assert.deepEqual(ref.plans.map(p => [p.fromS, p.sig]), [[0, 'P1TEST'], [M.SWITCH_S, 'P2TEST']]);
        assert.ok(!JSON.stringify(ref).includes(M.IDS.emil) && !JSON.stringify(ref).includes('Emil'));
        importAll({dataDir: d.dir});
        const inputs = openInputs(d.dir);
        let views;
        try {
            views = listViews(inputs, {race: 'X1'});
            assert.equal(loadView(inputs, 'X1a').pos, 2);
        } finally {
            inputs.close();
        }
        // Made-up views by race position: Emil's (#5) as well, after the four of P1.
        assert.deepEqual(views.filter(v => v.recording === 'X1a').map(v => v.pos), [2, 1, 3, 4, 5]);
        const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf: () => REPO, views: ['X1a'], runner: 'test-live'});
        const db = openRuns(d.dir);
        try {
            const out = readOutput(db, r.id, 'X1a', ['below']);
            assert.ok(out.below.slice(0, M.SWITCH_S).every(b => !b?.includes(5)));
            assert.ok(out.below.slice(M.SWITCH_S + 5, M.SWITCH_S + 30).some(b => b?.includes(5)));
            const [f] = readFigures(db, r.id);
            assert.equal(f.view, 'X1a');
            assert.ok(Number.isFinite(f.figures.pullerRest));
        } finally {
            db.close();
        }
    } finally {
        d.cleanup();
    }
});


test('addRace --live-plans: the reference holds the plan stretches; without it none', () => {
    const d = makeDataDir();
    try {
        const p2 = path.join(d.dir, 'plans', 'P2TEST.json');
        fs.writeFileSync(p2, JSON.stringify(M.PLAN2));
        const plans = [{sig: 'P1TEST', file: d.files.plan}, {sig: 'P2TEST', file: p2}];
        addRace({dataDir: d.dir, key: 'L1', recordings: [d.files.a, d.files.b], plans, livePlans: true});
        addRace({dataDir: d.dir, key: 'L2', recordings: [d.files.a, d.files.b], plans});
        const refOf = key => JSON.parse(fs.readFileSync(path.join(d.dir, key, 'reference', 'reference.json'), 'utf8'));
        assert.deepEqual(refOf('L1').plans.map(p => p.sig), ['P1TEST', 'P2TEST']);
        assert.equal(refOf('L2').plans, undefined);
    } finally {
        d.cleanup();
    }
});


// The made-up recording with its plan codes renamed: before SWITCH_S `before`, from it on `after`; the head holds
// `head`. Emil rides (400 m back) from SWITCH_S on only.
function relabel({before, after, head}) {
    const lines = M.makeRecording().trim().split('\n').map(l => JSON.parse(l));
    lines[0] = {...lines[0], plan: head, planSig: head.sig};
    for (const t of lines.slice(1)) {
        if (t.det) {
            t.det.planSig = t.det.planSig === M.PLAN1.sig ? before : after;
        }
    }
    return lines.map(l => JSON.stringify(l)).join('\n') + '\n';
}
// The F03 shape: five riders (Emil between Alma and Bert, 50 s at 333 W), then from SWITCH_S the four of P1.
const PLAN5 = {...M.PLAN1, sig: 'P5TEST', riders: [M.PLAN1.riders[0], {...M.PLAN2.riders[4], pullS: 50, watts: 333}, ...M.PLAN1.riders.slice(1)]};

// A data folder with one race of one recording (text), its plans ({sig: plan}) and the reference built from them.
function oneRaceDir(key, text, plans, {livePlans = false} = {}) {
    const d = makeDataDir();
    const dir = path.join(d.dir, key);
    fs.mkdirSync(dir);
    const rec = path.join(dir, 'a.jsonl');
    fs.writeFileSync(rec, text);
    const files = Object.fromEntries(Object.entries(plans).map(([sig, plan]) => {
        const f = path.join(d.dir, 'plans', `${sig}.json`);
        fs.writeFileSync(f, JSON.stringify(plan));
        return [sig, f];
    }));
    buildRef([rec, ...Object.entries(files).flatMap(([sig, f]) => ['--plan', `${sig}=${f}`]), '--out', path.join(dir, 'reference'),
              ...(livePlans ? ['--live-plans'] : [])], {log: () => {}});
    fs.writeFileSync(path.join(d.dir, 'races.json'), JSON.stringify([{key, recordings: [`${key}/a.jsonl`],
        reference: `${key}/reference/reference.json`, plans: Object.fromEntries(Object.keys(plans).map(sig => [sig, `plans/${sig}.json`]))}]));
    return d;
}


test('five riders, then four: Emil only in the first plan is #5, the replay drops him from the plan at the switch', async () => {
    const text = relabel({before: 'P5TEST', after: 'P1TEST', head: PLAN5});
    const plans = [{sig: 'P1TEST', text: JSON.stringify(M.PLAN1)}];
    const live = viewsOf([{text}], {plans, livePlans: true});
    assert.equal(live.planSig, 'P1TEST');
    assert.deepEqual(live.ids, [M.IDS.alma, M.IDS.bert, M.IDS.cleo, M.IDS.dora, M.IDS.emil]);
    assert.deepEqual(live.plans.map(p => [p.fromS, p.sig, p.order]), [[0, 'P5TEST', [1, 5, 2, 3, 4]], [M.SWITCH_S, 'P1TEST', [1, 2, 3, 4]]]);
    assert.equal(live.planS[5], 50);
    assert.equal(live.planW[5], 333);
    assert.equal(live.plans[1].planS[5], 0);

    const d = oneRaceDir('L5', text, {P5TEST: PLAN5, P1TEST: M.PLAN1}, {livePlans: true});
    try {
        importAll({dataDir: d.dir});
        const inputs = openInputs(d.dir);
        let views;
        try {
            views = listViews(inputs, {race: 'L5'});
        } finally {
            inputs.close();
        }
        assert.deepEqual(views.map(v => [v.id, v.pos]), [['L5', 2], ['L5#1', 1], ['L5#3', 3], ['L5#4', 4], ['L5#5', 5]]);
        const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf: () => REPO, views: ['L5'], runner: 'test-live'});
        const db = openRuns(d.dir);
        try {
            const {below} = readOutput(db, r.id, 'L5', ['below']);
            // Before the switch Emil is a plan rider who is not there: below the line; after it he is in no plan.
            assert.ok(below.slice(10, M.SWITCH_S - 5).every(b => b?.includes(5)));
            assert.ok(below.slice(M.SWITCH_S + 5).every(b => !b?.includes(5)));
        } finally {
            db.close();
        }
    } finally {
        d.cleanup();
    }
});


test('import on one plan keeps the views by position when the riders\' ids are not in plan order', () => {
    // Dora (the highest id) is #1, Alma (the lowest) #4; Bert, the recorder, #3.
    const rev = {...M.PLAN1, sig: 'PRTEST', riders: [...M.PLAN1.riders].reverse()};
    const text = relabel({before: 'PRTEST', after: 'PRTEST', head: rev});
    const d = oneRaceDir('R1', text, {PRTEST: rev});
    try {
        importAll({dataDir: d.dir});
        const inputs = openInputs(d.dir);
        try {
            assert.deepEqual(listViews(inputs, {race: 'R1'}).map(v => [v.id, v.pos]), [['R1', 3], ['R1#1', 1], ['R1#2', 2], ['R1#4', 4]]);
            assert.deepEqual(inputs.prepare('SELECT pos FROM plan_pos WHERE race = ? ORDER BY rowid').all('R1').map(r => r.pos), [1, 2, 3, 4]);
        } finally {
            inputs.close();
        }
    } finally {
        d.cleanup();
    }
});


test('buildReference with live plans: a rider of no plan of the second gets no countdown even while present', () => {
    const input = liveInput();
    // #5 rides on in the group after the switch (as a bench rider would).
    for (const v of input.views) {
        v.frames = v.frames.map((f, s) => ({...f, pos: [1, 2, 3, 4, 5].map(k => ({k, x: 10 * s - 2 * k, age: 0}))}));
    }
    const ref = buildReference(input);
    assert.ok(ref.present[5].slice(SWITCH_S + 40).every(x => x === 1));
    assert.ok(ref.countdown[5].slice(SWITCH_S).every(x => x === null));
    // Nor is he in the others' line: #1 waits for #2, #3 and #4 only at +3:20, as with #5 gone.
    assert.equal(ref.countdown[1][200], 90);
});


test('runEngine follow: a tick whose plan code has no plan keeps the plan before it', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-turns/pages/src/engine/turns.mjs');
    const {ride, base} = engineInput();
    // Some ticks after the switch carry a code without a plan.
    const sigs = ride.sigs.map((s, i) => (s === 'P2TEST' && i % 7 === 0 ? 'NOFILE' : s));
    const r2 = {...ride, sigs, planAt: i => ride.plans.get(sigs[i]) ?? null};
    Object.assign(stub, {puller: null, present: [0, 1, 2], calls: [], status: [], carried: []});
    await runEngine(STUB_TURNS, r2, {...base, plan: ride.plans.get('P1TEST'), follow: true});
    assert.deepEqual(stub.carried.map(c => c.sig), ['P2TEST']);
    const first = stub.calls.findIndex(c => c.plan.sig === 'P2TEST');
    assert.ok(stub.calls.slice(first).every(c => c.plan.sig === 'P2TEST'));
});


test('runEngine follow with this checkout\'s pipeline: pipelinePlan is called once, at the switch', async () => {
    // An engine folder that is this checkout's engine with a spy on pipelinePlan.
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'live-plans-spy-'));
    try {
        const eng = path.join(dir, 'pages/src/engine');
        fs.mkdirSync(eng, {recursive: true});
        const real = f => new URL(`../pages/src/engine/${f}.mjs`, import.meta.url).href;
        for (const f of ['rotation', 'turns', 'gaps', 'terrain']) {
            fs.writeFileSync(path.join(eng, `${f}.mjs`), `export * from '${real(f)}';\n`);
        }
        fs.writeFileSync(path.join(eng, 'pipeline.mjs'), `export * from '${real('pipeline')}';
import {pipelinePlan as realPlan} from '${real('pipeline')}';
export const swaps = [];
export function pipelinePlan(p, plan) {
    swaps.push(plan.sig);
    return realPlan(p, plan);
}
`);
        const {ride, base} = engineInput();
        await runEngine(dir, ride, {...base, plan: ride.plans.get('P1TEST'), follow: true, warn: () => {}});
        const spy = await import(new URL(`file://${path.join(eng, 'pipeline.mjs')}`).href);
        assert.deepEqual(spy.swaps, ['P2TEST']);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
