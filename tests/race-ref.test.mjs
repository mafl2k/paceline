// Run with: node --test tests/race-ref.test.mjs
// The race reference (tools/race-ref): the core on hand-built views, the input on the ride report's
// made-up recording (tests/fixtures/ride-report/make.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildReference, DRAFT_PROXY_W, TRAFFIC_BEFORE_S} from '../tools/race-ref/reference.mjs';
import {riderFigures} from '../tools/race-ref/riders.mjs';
import {viewsOf} from '../tools/race-ref/input.mjs';
import {runEngine, eventEnd, stepperOf} from '../tools/race-ref/engines.mjs';
import {score, sectionFigures, changeFigures, run as scoreRun, buildParams, FINISH_OPT_KEYS, GAP_END_M, CHANGE_CHECK_S}
    from '../tools/race-ref/score.mjs';
import {FINISH_OPT_KEYS as ENGINE_FINISH_OPT_KEYS} from '../pages/src/engine/finishscore.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {parseArgs, run} from '../tools/race-ref/race-ref.mjs';
import {renderMarkdown} from '../tools/race-ref/render.mjs';
import {analyse} from '../tools/ride-report/analyse.mjs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import * as M from './fixtures/ride-report/make.mjs';

const P2 = [{sig: 'P2TEST', text: JSON.stringify(M.PLAN2)}];

// Hand-built input. fronts: per view a list of [who, from, to] (seconds, inclusive; a view has no
// vote where nothing is listed). positions(s, view): [[k, x], ...] per second, default everybody
// in one line, 2 m apart, riding at 10 m/s; null = no frame. alt(s): [dist, alt] of view 0 (others
// get the same), default flat. The race lasts N - 1 seconds.
function mkViews({n = 4, N, fronts, positions, alt}) {
    const views = fronts.map((spec, i) => {
        const front = new Int32Array(N);
        for (const [who, from, to] of spec) {
            front.fill(who, from, to + 1);
        }
        const frames = [];
        const dist = new Float64Array(N);
        const al = new Float64Array(N);
        for (let s = 0; s < N; s++) {
            const rows = positions ? positions(s, i) : Array.from({length: n}, (_, k) => [k + 1, 10 * s - 2 * k]);
            frames.push(rows ? {pos: rows.map(([k, x]) => ({k, x, age: 0})), power: {}} : null);
            [dist[s], al[s]] = alt ? alt(s) : [10 * s, 10];
        }
        return {self: 2, front, frames, dist, alt: al, traffic: null, gaps: null};
    });
    return {t0: 0, tEnd: (N - 1) * 1000, N, raceS: N - 1, n, ids: ['a', 'b', 'c', 'd', 'e'].slice(0, n),
            planS: [0, ...Array(n).fill(30)], planW: [0, ...Array(n).fill(300)], views};
}
const brief = ref => ref.turns.map(t => [t.who, t.start, t.end, t.kind]);


test('fused front: agreeing views give one front, a disagreement is -1 and lowers agreement', () => {
    const ref = buildReference(mkViews({N: 60, fronts: [[[1, 0, 29], [2, 30, 59]], [[1, 0, 29], [2, 30, 59], [3, 40, 42]]]}));
    assert.equal(ref.front[10], 1);
    assert.equal(ref.front[35], 2);
    assert.deepEqual(ref.front.slice(39, 44), [2, -1, -1, -1, 2]);
    assert.equal(ref.agreement, 57 / 60);
    // The 3 s hole is bridged: still one turn of #2, and the unknown seconds are not a turn.
    assert.deepEqual(brief(ref), [[1, 0, 29, 'first'], [2, 30, 59, 'next']]);
    assert.equal(ref.turns[1].s, 30);
});


test('one view has no agreement to report', () => {
    const ref = buildReference(mkViews({N: 60, fronts: [[[1, 0, 29], [2, 30, 59]]]}));
    assert.equal(ref.agreement, null);
    assert.deepEqual(ref.selfPos, [2]);
});


test('a late view does not vote where it has no data', () => {
    const ref = buildReference(mkViews({N: 60, fronts: [[[1, 0, 29], [2, 30, 59]], [[1, 20, 29], [2, 30, 59]]]}));
    assert.equal(ref.front[10], 1, 'view A alone decides before view B starts');
    assert.equal(ref.front[25], 1);
    assert.equal(ref.agreement, 1, 'only seconds with two votes count');
});


test('turns: under 8 s is no turn, same rider within 60 s is merged', () => {
    const ref = buildReference(mkViews({N: 100, fronts: [[[1, 0, 29], [2, 30, 35], [1, 36, 70]]]}));
    assert.deepEqual(ref.raw.map(t => [t.who, t.start, t.end]), [[1, 0, 70]], '6 s of #2 is no turn');
    assert.deepEqual(brief(ref), [[1, 0, 70, 'first']]);
    // A hole of 4 s inside a turn is bridged, one of 5 s is not (and 6 s runs are no turns).
    const bridged = buildReference(mkViews({N: 100, fronts: [[[1, 0, 5], [1, 10, 15]]]}));
    assert.deepEqual(bridged.raw.map(t => [t.who, t.start, t.end]), [[1, 0, 15]]);
    const open = buildReference(mkViews({N: 100, fronts: [[[1, 0, 5], [1, 11, 16]]]}));
    assert.deepEqual(open.raw, []);
    // The same rider after more than 60 s is another turn.
    const far = buildReference(mkViews({N: 200, fronts: [[[2, 0, 29], [2, 100, 129]]]}));
    assert.deepEqual(far.raw.map(t => [t.who, t.start, t.end, t.kind]), [[2, 0, 29, 'first'], [2, 100, 129, 'same']]);
});


test('interjection: a short non-next turn between a next change is dropped and listed', () => {
    const ref = buildReference(mkViews({N: 100, fronts: [[[1, 0, 29], [3, 30, 41], [2, 42, 71]]]}));
    assert.deepEqual(ref.raw.map(t => [t.who, t.start, t.end]), [[1, 0, 29], [3, 30, 41], [2, 42, 71]]);
    assert.deepEqual(ref.interjections, [{who: 3, at: 30, s: 12, between: [1, 2], w: null, wPlan: 300, ownerW: null, ownerPlanW: 300}]);
    assert.deepEqual(brief(ref), [[1, 0, 41, 'first'], [2, 42, 71, 'next']], 'turn 1 runs on to the end of #3');
    assert.equal(ref.turns[0].s, 42);
});


test('interjection: a short turn inside one rider\'s turn is dropped and the two parts are joined', () => {
    const ref = buildReference(mkViews({N: 100, fronts: [[[2, 0, 24], [4, 25, 34], [2, 35, 54]]]}));
    // The 60 s merge only joins consecutive turns of one rider: raw keeps the three.
    assert.deepEqual(ref.raw.map(t => [t.who, t.start, t.end]), [[2, 0, 24], [4, 25, 34], [2, 35, 54]]);
    assert.deepEqual(brief(ref), [[2, 0, 54, 'first']]);
    assert.deepEqual(ref.interjections, [{who: 4, at: 25, s: 10, between: [2, 2], w: null, wPlan: 300, ownerW: null, ownerPlanW: 300}]);
});


test('a short turn that is the next in line is a change, not an interjection', () => {
    const ref = buildReference(mkViews({N: 100, fronts: [[[1, 0, 29], [2, 30, 41], [3, 42, 71]]]}));
    assert.deepEqual(ref.interjections, []);
    assert.equal(ref.turns.length, 3);
});


test('classes: next, back in a line of 3+, skip marks the passed riders as sitting out until they pull, same', () => {
    const back = buildReference(mkViews({N: 100, fronts: [[[1, 0, 29], [2, 30, 59], [1, 60, 89]]]}));
    assert.deepEqual(brief(back), [[1, 0, 29, 'first'], [2, 30, 59, 'next'], [1, 60, 89, 'back']]);
    assert.equal(back.turns[2].lineN, 4);
    // 1 -> 3 passes #2, who then sits out: 3 -> 1 is a back in the line 1, 3, 4, not a skip in 1..4.
    const skip = buildReference(mkViews({N: 100, fronts: [[[1, 0, 29], [3, 30, 59], [1, 60, 89]]]}));
    assert.deepEqual(brief(skip), [[1, 0, 29, 'first'], [3, 30, 59, 'skip'], [1, 60, 89, 'back']]);
    assert.deepEqual(skip.turns[1].skipped, [2]);
    assert.equal(skip.turns[2].lineN, 3);
    assert.equal(skip.turns[1].from, 1);
    // Once #2 pulls he is back in the line.
    const again = buildReference(mkViews({N: 160, fronts: [[[1, 0, 29], [3, 30, 59], [2, 60, 89], [3, 90, 119]]]}));
    assert.deepEqual(again.turns.map(t => [t.who, t.kind, t.lineN]),
                     [[1, 'first', undefined], [3, 'skip', 4], [2, 'back', 4], [3, 'next', 4]]);
    // The same rider again after more than 60 s.
    const same = buildReference(mkViews({N: 200, fronts: [[[2, 0, 29], [2, 100, 129]]]}));
    assert.equal(same.turns[1].kind, 'same');
    // Plan numbers and power ride along.
    assert.deepEqual([back.turns[1].planS, back.turns[1].planW, back.turns[1].w], [30, 300, null]);
});


test('group: largest cluster with gaps <= 30 m; dropped after 30 s outside, back after 30 s inside; drops lists both', () => {
    const positions = s => Array.from({length: 4}, (_, k) => [k + 1, 10 * s - 2 * k - (k === 3 && s >= 60 && s < 100 ? 50 : 0) -
        (k === 2 && s >= 20 && s < 40 ? 50 : 0)]);
    const ref = buildReference(mkViews({N: 200, fronts: [[[1, 0, 199]]], positions}));
    // #4 is 50 m behind for 40 s: gone from the start of that run, back from the start of his return.
    assert.deepEqual(ref.drops, [{who: 4, at: 60, state: 'gone'}, {who: 4, at: 100, state: 'back'}]);
    assert.equal(ref.present[4][59], 1);
    assert.equal(ref.present[4][60], 0);
    assert.equal(ref.present[4][99], 0);
    assert.equal(ref.present[4][100], 1);
    assert.equal(ref.present[4][199], 1);
    // #3 was out for 20 s only: no drop.
    assert.ok(ref.present[3].every(x => x === 1));
    assert.deepEqual(ref.present[0].slice(0, 3), [0, 0, 0]);
});


test('group: old data does not count for the group', () => {
    const N = 100;
    const views = mkViews({N, fronts: [[[1, 0, 99]]]});
    // #4's rows are 11 s old from second 40 on: he is out of the group (30 s later: gone).
    for (let s = 40; s < N; s++) {
        views.views[0].frames[s].pos.find(p => p.k === 4).age = 11000;
    }
    const ref = buildReference(views);
    assert.deepEqual(ref.drops, [{who: 4, at: 40, state: 'gone'}]);
});


test('a rider never seen is gone from the start without flapping', () => {
    const positions = s => [1, 2, 3].map(k => [k, 10 * s - 2 * k]);
    const ref = buildReference(mkViews({N: 100, fronts: [[[1, 0, 99]]], positions}));
    assert.deepEqual(ref.drops, [{who: 4, at: 0, state: 'gone'}]);
    assert.ok(ref.present[4].every(x => x === 0));
    assert.ok(ref.present[1].every(x => x === 1));
});


test('context: start, end, climb windows from altitude; afterClimb until two in-order changes after the climb', () => {
    // 10 m/s; a 1.2 km climb at 4 % from second 300 (120 s), flat before and after.
    const N = 1800;
    const alt = s => [10 * s, 100 + (s <= 300 ? 0 : s <= 420 ? 0.4 * (s - 300) : 48)];
    const cycle = [];
    for (let i = 0; 30 * i < N; i++) {
        cycle.push([i % 4 + 1, 30 * i, Math.min(30 * i + 29, N - 1)]);
    }
    const ref = buildReference(mkViews({N, fronts: [cycle], alt}));
    assert.equal(ref.hills.length, 1);
    const h = ref.hills[0];
    assert.ok(h.start >= 325 && h.start <= 340, `climb starts at ${h.start}`);
    assert.ok(h.end >= 430 && h.end <= 445, `climb ends at ${h.end}`);
    assert.equal(h.climbEnd, h.end);
    assert.ok(h.gain >= 30 && h.gain <= 50, `gain ${h.gain}`);
    assert.equal(h.fromKm, +(h.start * 10 / 1000).toFixed(1));
    assert.equal(h.descentOnly, undefined);
    assert.equal(ref.ctx[100], 'start');
    assert.equal(ref.ctx[119], 'start');
    assert.equal(ref.ctx[120], 'flat');
    assert.equal(ref.ctx[200], 'flat');
    assert.equal(ref.ctx[350], 'climb');
    assert.equal(ref.ctx[h.end], 'climb');
    assert.equal(ref.ctx[h.end + 1], 'flat');
    assert.equal(ref.ctx[N - 100], 'end');
    assert.equal(ref.ctx[ref.raceS - 1200], 'end');
    assert.equal(ref.ctx[ref.raceS - 1201], 'flat');
    // Changes after the climb: the 3rd and 4th next ones (turns start every 30 s): flag from just
    // after the window to the start of the second change after it.
    const later = ref.turns.filter(t => t.start > h.end);
    assert.ok(later[1].start > later[0].start);
    assert.equal(ref.afterClimb[h.end], 0);
    assert.equal(ref.afterClimb[h.end + 1], 1);
    assert.equal(ref.afterClimb[later[1].start - 1], 1);
    assert.equal(ref.afterClimb[later[1].start], 0);
    assert.equal(ref.afterClimb[100], 0);
    assert.equal(ref.afterClimb.reduce((a, b) => a + b, 0), later[1].start - h.end - 1);
    // afterClimb does not change ctx.
    assert.equal(ref.ctx[h.end + 1], 'flat');
});


test('hills: a recorder without rows in the first seconds still finds the climb', () => {
    const N = 1800;
    const ramp = s => [10 * s, 100 + (s <= 300 ? 0 : s <= 420 ? 0.4 * (s - 300) : 48)];
    const want = buildReference(mkViews({N, fronts: [[[1, 0, 29]]], alt: ramp})).hills;
    assert.equal(want.length, 1);
    for (const gap of [1, 10]) {
        const alt = s => (s < gap ? [NaN, NaN] : ramp(s));
        const ref = buildReference(mkViews({N, fronts: [[[1, 0, 29]]], alt}));
        assert.deepEqual(ref.hills, want, `${gap} s without rows`);
        assert.equal(ref.ctx[350], 'climb');
    }
});


// Two views with the same frames; view 0 (listed first) is flat, view 1 has a 4 % climb of 1.2 km from second 300.
function twoTerrains({N = 1800, positions} = {}) {
    const v = mkViews({N, fronts: [[[1, 0, 29]], [[1, 0, 29]]], positions});
    v.views[0].self = 3;
    v.views[1].self = 2;
    for (let s = 0; s < N; s++) {
        v.views[0].dist[s] = 10 * s;
        v.views[0].alt[s] = 100;
        v.views[1].dist[s] = 10 * s;
        v.views[1].alt[s] = 100 + (s <= 300 ? 0 : s <= 420 ? 0.4 * (s - 300) : 48);
    }
    return v;
}


test('hills: the terrain comes from the view whose recorder was in the group longest, not from the first view', () => {
    // #3 (the first view's recorder) is 60 m behind from 100 on: out of the group for good, riding alone on
    // flat ground; #2's view has the climb. A choice of the first view finds no hill.
    const positions = s => Array.from({length: 4}, (_, k) => [k + 1, 10 * s - 2 * k - (k === 2 && s >= 100 ? 60 : 0)]);
    const v = twoTerrains({positions});
    const ref = buildReference(v);
    assert.equal(ref.present[3][1000], 0, 'the first view\'s recorder is gone');
    assert.equal(ref.present[2][1000], 1);
    assert.equal(ref.hills.length, 1, 'the climb of the view that stayed in the group');
    assert.equal(ref.ctx[350], 'climb');
});


test('hills: the same group time, the view with more seconds of distance data wins; equal, the first', () => {
    const v = twoTerrains();
    // The first view has rows only from second 400 (late start): its distance is NaN before.
    for (let s = 0; s < 400; s++) {
        v.views[0].dist[s] = NaN;
        v.views[0].alt[s] = NaN;
    }
    assert.equal(buildReference(v).hills.length, 1, 'view 1 has the data');
    // Equal everywhere: the first view is used.
    const same = twoTerrains();
    assert.equal(buildReference(same).hills.length, 0, 'ties go to the first view (flat)');
});


test('afterClimb: a change back does not count as an in-order change', () => {
    const N = 1800;
    const alt = s => [10 * s, 100 + (s <= 300 ? 0 : s <= 420 ? 0.4 * (s - 300) : 48)];
    const cycle = [];
    for (let i = 0; i < 14; i++) {
        cycle.push([i % 4 + 1, 30 * i, 30 * i + 29]);
    }
    // 420: #3, 450: #2 (back), 480: #3 (next), 510: #4 (next), then on in order.
    cycle.push([3, 420, 449], [2, 450, 479], [3, 480, 509], [4, 510, 539]);
    for (let i = 18; 30 * i < N; i++) {
        cycle.push([(i + 1) % 4 + 1, 30 * i, Math.min(30 * i + 29, N - 1)]);
    }
    const ref = buildReference(mkViews({N, fronts: [cycle], alt}));
    const h = ref.hills[0];
    assert.deepEqual(ref.turns.filter(t => t.start >= 420 && t.start <= 510).map(t => [t.who, t.kind]),
                     [[3, 'next'], [2, 'back'], [3, 'next'], [4, 'next']]);
    assert.equal(ref.afterClimb[509], 1);
    assert.equal(ref.afterClimb[510], 0);
    assert.equal(ref.afterClimb[h.end + 1], 1);
});


test('label: the running turn\'s kind per second, none before the first', () => {
    const ref = buildReference(mkViews({N: 100, fronts: [[[1, 10, 29], [2, 30, 59]]]}));
    assert.equal(ref.label[5], 'none');
    assert.equal(ref.label[10], 'first');
    assert.equal(ref.label[40], 'next');
    assert.equal(ref.label[98], 'next', 'the last turn runs to the end of the race');
});


test('turn power: median over the views from 5 s in', () => {
    const N = 60;
    const v = mkViews({N, fronts: [[[1, 0, 29], [2, 30, 59]], [[1, 0, 29], [2, 30, 59]]]});
    for (const view of v.views) {
        view.frames.forEach((f, s) => {
            f.power = {2: s < 35 ? 999 : 250 + (s % 2) * 10};
        });
    }
    const ref = buildReference(v);
    assert.equal(ref.turns[1].w, 260, 'the first 5 s of the turn (999) are left out');
    assert.equal(ref.turns[0].w, null, '#1 has no power rows');
});


test('viewsOf: the ride report fixture gives the views', () => {
    const input = viewsOf([{text: M.makeRecording()}], {plans: P2});
    assert.equal(input.n, 5);
    assert.ok(input.N > 470, `N ${input.N}`);
    assert.equal(input.raceS, input.N - 1);
    assert.equal(input.t0, M.T0 + M.PEN_S * 1000);
    assert.deepEqual(input.ids, [M.IDS.alma, M.IDS.bert, M.IDS.cleo, M.IDS.dora, M.IDS.emil]);
    assert.deepEqual(input.planS, [0, 30, 30, 30, 40, 30]);
    assert.deepEqual(input.planW, [0, 300, 300, 300, 300, 300]);
    assert.equal(input.views.length, 1);
    const v = input.views[0];
    assert.equal(v.self, 2);
    assert.equal(v.front.length, input.N);
    assert.equal(v.front[10], 1, 'Alma (#1) leads the first 30 s');
    assert.equal(v.front[40], 2, 'Bert (#2, the recorder) the next 30 s');
    assert.equal(v.traffic.length, input.N);
    assert.deepEqual(v.traffic[100], {ahead: false, inLine: null}, 'no traffic array: the proxy answers (the front rider has no draft)');
    assert.deepEqual(v.gaps.map(g => g.k), [4], 'Dora\'s real gap, as plan position 4');
    // Frames: plan riders only (Benno, the bench rider, is not one), power of the rows.
    const fr = v.frames[10];
    assert.deepEqual(fr.pos.map(p => p.k).sort(), [1, 2, 3, 4]);
    assert.ok(fr.pos.every(p => Number.isFinite(p.x) && p.age >= 0));
    assert.deepEqual(Object.keys(fr.power).sort(), ['1', '2', '3', '4']);
    assert.ok(Math.abs(v.dist[100] - 100 * M.SPEED / 3.6) < 40, `dist ${v.dist[100]}`);
    assert.equal(v.alt[100], 10);
    // The core runs on it: a plain rotation of 30 s turns, one per plan position.
    const ref = buildReference(input);
    assert.deepEqual(ref.turns.slice(0, 4).map(t => [t.who, t.kind]), [[1, 'first'], [2, 'next'], [3, 'next'], [4, 'next']]);
    assert.equal(ref.agreement, null);
    assert.deepEqual(ref.selfPos, [2]);
});


test('viewsOf: two recordings are two views on one clock', () => {
    const text = M.makeRecording();
    const input = viewsOf([{text}, {text}], {plans: P2});
    assert.equal(input.views.length, 2);
    const ref = buildReference(input);
    assert.equal(ref.agreement, 1);
    assert.equal(ref.front[10], 1);
});


// A recording whose ticks carry traffic (as the ride report's tests build it): fn(raceSecond, tick)
// gives a tick's traffic (undefined: none). The plan riders carry inPlan, as the recorder writes it.
function withTraffic(fn, {edit = null, drop = () => false} = {}) {
    return M.makeRecording().trim().split('\n').flatMap((l, i) => {
        if (i === 0) {
            return [l];
        }
        const t = JSON.parse(l);
        const s = Math.round((t.ts - M.T0) / 1000) - M.PEN_S;
        if (drop(s)) {
            return [];
        }
        for (const r of t.riders) {
            if (Object.values(M.IDS).slice(0, 5).includes(r.id)) {
                r.inPlan = true;
            }
        }
        const traffic = fn(s, t);
        if (traffic !== undefined) {
            t.traffic = traffic;
            t.trafficEpoch = 1;
        }
        edit?.(s, t);
        return [JSON.stringify(t)];
    }).join('\n') + '\n';
}
const trafficRow = (gap, n = 1) => ({n, gap, speed: 44, power: 250, draft: 90, sg: false});
const planGaps = t => t.riders.filter(r => Object.values(M.IDS).slice(0, 4).includes(r.id)).map(r => r.gapDistance);
const tr = (ahead, inLine) => ({ahead, inLine});


test('traffic: a row ahead of the group\'s front marks ahead, one between front and rear marks inLine', () => {
    const text = withTraffic((s, t) => {
        if (s >= 1 && s <= 10) {
            return [trafficRow(-30)];
        }
        if (s >= 11 && s <= 15) {
            const g = planGaps(t);
            return [trafficRow(Math.round((Math.min(...g) + Math.max(...g)) / 2))];
        }
        if (s >= 21 && s <= 25) {
            return [trafficRow(50)];
        }
        return s >= 16 && s <= 20 ? [] : undefined;
    });
    const v = viewsOf([{text}], {plans: P2}).views[0];
    assert.equal(v.traffic.length, v.front.length);
    assert.deepEqual(v.traffic.slice(1, 11), Array(10).fill(tr(true, false)));
    assert.deepEqual(v.traffic.slice(11, 16), Array(5).fill(tr(false, true)));
    assert.deepEqual(v.traffic.slice(16, 21), Array(5).fill(tr(false, false)), 'an empty traffic array: none');
    assert.deepEqual(v.traffic.slice(21, 26), Array(5).fill(tr(false, false)), 'a rider behind the team is neither');
});


test('traffic proxy: no traffic array, the front team rider\'s draft above 30 W gives ahead true, inLine null', () => {
    assert.equal(DRAFT_PROXY_W, 30);
    const frontDraft = w => (s, t) => {
        if (w[s] === undefined) {
            return;
        }
        const plan = t.riders.filter(r => Object.values(M.IDS).slice(0, 4).includes(r.id));
        plan.sort((a, b) => a.gapDistance - b.gapDistance)[0].draft = w[s];
    };
    const w = {};
    for (let s = 5; s <= 9; s++) {
        w[s] = 40;
    }
    for (let s = 10; s <= 12; s++) {
        w[s] = 30;
    }
    const v = viewsOf([{text: withTraffic(() => undefined, {edit: frontDraft(w), drop: s => s >= 30 && s <= 32})}],
                      {plans: P2}).views[0];
    assert.deepEqual(v.traffic.slice(4, 5), [tr(false, null)], 'the front rider rides without draft');
    assert.deepEqual(v.traffic.slice(5, 10), Array(5).fill(tr(true, null)));
    assert.deepEqual(v.traffic.slice(10, 13), Array(3).fill(tr(false, null)), '30 W is not above the limit');
    assert.deepEqual(v.traffic.slice(30, 33), [null, null, null], 'no tick that second: no data');
    assert.deepEqual(v.traffic.slice(33, 34), [tr(false, null)]);
});


test('viewsOf: a view\'s real gaps come from the ride report as plan positions in race seconds', () => {
    const v = viewsOf([{text: M.makeRecording()}], {plans: P2}).views[0];
    // Dora (#4 in the last plan) falls 15 m behind for 12 s at +362 s; the full-draft gap at +125 s
    // is no real gap.
    assert.equal(v.gaps.length, 1);
    const g = v.gaps[0];
    assert.deepEqual(Object.keys(g).sort(), ['at', 'k', 'm', 's']);
    assert.equal(g.k, 4);
    assert.ok(g.at >= M.GAP_AT_S && g.at <= M.GAP_AT_S + 2, `at ${g.at}`);
    assert.ok(g.s >= 11 && g.s <= 13, `s ${g.s}`);
    assert.equal(g.m, 17, '15 m back plus the 2 m of the line');
});


test('traffic fused: true if any view says true, false if one knows and none says true, else null', () => {
    const v = mkViews({N: 6, fronts: [[[1, 0, 5]], [[1, 0, 5]], [[1, 0, 5]]]});
    const col = [
        // [view A, view B, view C] per second: null, or [ahead, inLine]
        [null, null, null],
        [[false, null], null, null],
        [[false, null], [true, false], null],
        [[false, false], [false, null], null],
        [[false, null], [false, null], null],
        [[true, true], [false, false], [false, null]],
    ];
    v.views.forEach((view, i) => {
        view.traffic = col.map(c => (c[i] ? {ahead: c[i][0], inLine: c[i][1]} : null));
    });
    const ref = buildReference(v);
    assert.deepEqual(ref.traffic, [tr(null, null), tr(false, null), tr(true, false), tr(false, false),
                                   tr(false, null), tr(true, true)]);
    // No view with traffic at all: unknown everywhere.
    const none = buildReference(mkViews({N: 3, fronts: [[[1, 0, 2]]]}));
    assert.deepEqual(none.traffic, [tr(null, null), tr(null, null), tr(null, null)]);
});


test('traffic fused: a view counts only while its recorder is in the group (never for a recorder outside the plan)', () => {
    // #3 is 50 m behind from 60 to 139: out of the group from 60 until his return at 140.
    const positions = s => Array.from({length: 4}, (_, k) => [k + 1, 10 * s - 2 * k - (k === 2 && s >= 60 && s < 140 ? 50 : 0)]);
    const v = mkViews({N: 200, fronts: [[[1, 0, 199]], [[1, 0, 199]], [[1, 0, 199]]], positions});
    v.views[0].self = 2;
    v.views[1].self = 3;
    v.views[2].self = 0;
    const seen = {ahead: true, inLine: false};
    v.views[1].traffic = Array.from({length: 200}, () => seen);
    v.views[2].traffic = Array.from({length: 200}, () => seen);
    const ref = buildReference(v);
    assert.equal(ref.present[3][59], 1);
    assert.equal(ref.present[3][60], 0);
    assert.equal(ref.present[3][139], 0);
    assert.equal(ref.present[3][140], 1);
    for (const s of [0, 59, 140, 199]) {
        assert.deepEqual(ref.traffic[s], tr(true, false), `second ${s}: recorder #3 is in the group`);
    }
    for (const s of [60, 100, 139]) {
        assert.deepEqual(ref.traffic[s], tr(null, null), `second ${s}: recorder #3 is out, the view that is in the group knows nothing`);
    }
    // A view that is in the group but says false still counts as knowing while the other is out.
    v.views[0].traffic = Array.from({length: 200}, () => ({ahead: false, inLine: false}));
    assert.deepEqual(buildReference(v).traffic[100], tr(false, false));
});


test('marks: a back change with traffic 20 s before is traffic, one with none in 30 s is team', () => {
    assert.equal(TRAFFIC_BEFORE_S, 30);
    // 1 -> 2 next, 2 -> 1 back (60), 1 -> 2 next, 2 -> 3 next, 3 -> 2 back (150), 2 -> 3 next.
    const fronts = [[[1, 0, 29], [2, 30, 59], [1, 60, 89], [2, 90, 119], [3, 120, 149], [2, 150, 179], [3, 180, 209]]];
    const v = mkViews({N: 210, fronts});
    v.views[0].traffic = Array.from({length: 210}, () => tr(false, false));
    v.views[0].traffic[40] = tr(true, false);          // 20 s before the back change at 60
    v.views[0].traffic[119] = tr(false, true);         // 31 s before the back change at 150
    const ref = buildReference(v);
    assert.deepEqual(brief(ref).filter(t => t[3] === 'back').map(t => t[1]), [60, 150]);
    assert.deepEqual(ref.marks, [
        {type: 'back', at: 60, cause: 'traffic'}, {type: 'disorder', at: 60, cause: 'traffic'},
        {type: 'back', at: 150, cause: 'team'}, {type: 'disorder', at: 150, cause: 'team'},
    ]);
    // Exactly 30 s before counts, and an inLine row counts too.
    v.views[0].traffic[119] = tr(false, false);
    v.views[0].traffic[120] = tr(false, true);
    assert.deepEqual(buildReference(v).marks.filter(m => m.at === 150).map(m => m.cause), ['traffic', 'traffic']);
    // Without traffic data at all (views without traffic): team.
    assert.deepEqual(buildReference(mkViews({N: 210, fronts})).marks.map(m => m.cause), ['team', 'team', 'team', 'team']);
});


test('marks: an interjection is marked with its cause, a disorder is a run of back seconds', () => {
    // #3 for 12 s between #1 and #2 (interjection at 30), then #2 next, back to #1 (72), a skip
    // over #2 to #3 (102) and back to #1 in the line without #2 (132).
    const v = mkViews({N: 240, fronts: [[[1, 0, 29], [3, 30, 41], [2, 42, 71], [1, 72, 101], [3, 102, 131], [1, 132, 161]]]});
    v.views[0].traffic = Array.from({length: 240}, () => tr(false, false));
    v.views[0].traffic[20] = tr(true, false);          // 10 s before the interjection at 30
    const ref = buildReference(v);
    assert.deepEqual(brief(ref).map(t => t[3]), ['first', 'next', 'back', 'skip', 'back']);
    assert.deepEqual(ref.marks, [
        {type: 'interjection', at: 30, cause: 'traffic'},
        {type: 'back', at: 72, cause: 'team'}, {type: 'disorder', at: 72, cause: 'team'},
        {type: 'back', at: 132, cause: 'team'}, {type: 'disorder', at: 132, cause: 'team'},
    ]);
});


test('countdown: the owner\'s plan pull minus his elapsed time plus the pulls and allowances between, in line order', () => {
    // Line 1-2-3-4, plan pulls 30 s, #1 pulls 0-29.
    const ref = buildReference(mkViews({N: 120, fronts: [[[1, 0, 29], [2, 30, 59], [3, 60, 89], [4, 90, 119]]]}));
    const cd = ref.countdown;
    assert.equal(cd.length, 5);
    assert.ok(cd.every(a => a.length === 120));
    assert.ok(cd[0].every(x => x === null));
    // 10 s into #1's turn: #2 waits the rest of the pull, #3 adds #2's pull and the allowance after
    // the owner, #4 also #3's pull and the allowance after #2.
    assert.equal(cd[2][10], 30 - 10);
    assert.equal(cd[3][10], (30 + 10 - 10) + 30);
    assert.equal(cd[4][10], (30 + 10 - 10) + (30 + 10) + 30);
    assert.equal(cd[1][10], null, 'null for the owner himself');
    // Second turn: #2 leads, #1 is the last in the line.
    assert.equal(cd[1][40], (30 + 10 - 10) + (30 + 10) + 30);
    assert.equal(cd[3][40], 30 - 10);
});


test('countdown: the owner part never goes below -3 s; null where no turn runs and for riders out of the group', () => {
    // #1 rides on for 60 s against a plan of 30: at 50 s his part is 30 - 50 = -20, held at -3.
    const ref = buildReference(mkViews({N: 140, fronts: [[[1, 0, 59], [2, 70, 99]]]}));
    assert.equal(ref.countdown[2][50], -3);
    assert.equal(ref.countdown[3][50], -3 + 30, 'the pull of #2 comes on top');
    assert.equal(ref.countdown[2][65], null, 'between two turns no turn runs');
    assert.equal(ref.countdown[3][65], null);
    assert.equal(ref.countdown[3][120], null, 'after the last turn');
    // #3 never in the group: his countdown is null, and the line closes up without him.
    const positions = s => Array.from({length: 4}, (_, k) => [k + 1, 10 * s - 2 * k - (k === 2 ? 50 : 0)]);
    const out = buildReference(mkViews({N: 60, fronts: [[[1, 0, 59]]], positions}));
    assert.ok(out.countdown[3].every(x => x === null));
    assert.equal(out.countdown[4][10], (30 + 10 - 10) + 30, 'only #2 between #1 and #4');
    assert.equal(out.countdown[2][10], 20);
});


test('countdown: riders who sit out after a skip are not in the line until they pull; the owner and k always are', () => {
    // Fronts 1, 3 (skipping #2), 4, 1, 2, 3, 4, 1: #2 sits out from the skip until his own turn at 120.
    const fronts = [1, 3, 4, 1, 2, 3, 4, 1].map((k, i) => [k, 30 * i, 30 * i + 29]);
    const ref = buildReference(mkViews({N: 260, fronts: [fronts]}));
    assert.deepEqual(ref.turns.map(t => t.kind), ['first', 'skip', 'next', 'next', 'next', 'next', 'next', 'next']);
    assert.deepEqual(ref.turns[1].skipped, [2]);
    // #4 leads (60-89), 10 s in. #3 follows #1 in a line without #2: #4's rest (30 + 10 - 10) and #1's pull.
    // (With #2 in the line it was 100.)
    assert.equal(ref.countdown[3][70], (30 + 10 - 10) + 30);
    // #2 himself is always in the line (owner #4, #1, then #2), and #1 is right after the owner.
    assert.equal(ref.countdown[2][70], (30 + 10 - 10) + 30);
    assert.equal(ref.countdown[1][70], 30 - 10);
    // #1 leads (90-119), 10 s in, #2 still sits out: #3 is next in the line (30 - 10, no one between).
    assert.equal(ref.countdown[3][100], 30 - 10);
    assert.equal(ref.countdown[4][100], (30 + 10 - 10) + 30, 'only #3 between #1 and #4');
    // #2 has pulled (120-149): back in the line. #1 leads again (210-239): #2 lies between #1 and #3.
    assert.equal(ref.countdown[3][220], (30 + 10 - 10) + 30);
});


test('countdown: the allowance after a plan pull of more than 40 s is 5 s, the owner\'s and that of the riders between', () => {
    const v = mkViews({N: 120, fronts: [[[1, 0, 49], [2, 50, 99], [3, 100, 119]]]});
    v.planS[1] = 50;
    v.planS[2] = 50;
    const ref = buildReference(v);
    // Owner #1 (plan 50 s, allowance 5 after him), 0 s in: #3 has #2 between (last: no allowance after him).
    assert.equal(ref.countdown[3][0], (50 + 5) + 50);
    // #4 has #2 (50 + 5) and #3 (30, last) between.
    assert.equal(ref.countdown[4][0], (50 + 5) + (50 + 5) + 30);
});


// Four riders, a plan pull of 30 s each, with: #2's turns of 30 (at 30, a start-context turn), 40,
// 30 and 36 s; an interjection of #4 inside #3's turn at 190; #1 passing #3 over #2 at 526; #3 out of the
// group 700-799 (gone, then back); #4 out from 1000 for good; power of #2 at 330 W; real gaps.
function figuresInput() {
    const fronts = [[1, 0, 29], [2, 30, 59], [3, 60, 89], [4, 90, 119],
                    [1, 120, 149], [2, 150, 189], [3, 190, 199], [4, 200, 211], [3, 212, 219], [4, 220, 249],
                    [1, 250, 279], [2, 280, 309], [3, 310, 339], [4, 340, 369],
                    [1, 370, 399], [2, 400, 435], [3, 436, 465], [4, 466, 495],
                    [1, 496, 525], [3, 526, 555], [4, 556, 585], [1, 586, 1999]];
    const positions = s => Array.from({length: 4}, (_, k) => [k + 1, 10 * s - 2 * k - (k === 2 && s >= 700 && s < 800 ? 50 : 0) -
        (k === 3 && s >= 1000 ? 50 : 0)]);
    const input = mkViews({N: 2000, fronts: [fronts, fronts], positions});
    for (const view of input.views) {
        view.frames.forEach(f => {
            f.power = {2: 330};
        });
    }
    input.views[0].gaps = [{k: 3, at: 100, s: 12, m: 14}, {k: 3, at: 300, s: 8, m: 9}, {k: 2, at: 50, s: 6, m: 7}];
    input.views[1].gaps = [{k: 3, at: 105, s: 14, m: 16}, {k: 3, at: 130, s: 5, m: 11}];
    return input;
}


test('riderFigures: turns, flat turns, median length over plan, power over plan, group share, goneAt, satOut, interjections', () => {
    const input = figuresInput();
    const ref = buildReference(input);
    const F = riderFigures(ref, input);
    assert.deepEqual(F.map(f => f.k), [1, 2, 3, 4]);
    const f2 = F[1];
    assert.equal(f2.turns, 4);
    assert.equal(f2.flatTurns, 3, 'the turn at 30 is start context');
    assert.equal(f2.medS, 36, 'the upper median of 30, 30, 36, 40');
    assert.equal(f2.medOverPlanFlatS, 6, 'flat turns 40, 30, 36 s against a plan of 30 s: 10, 0, 6');
    assert.equal(f2.medWkgVsPlan, 330 / 300);
    assert.equal(f2.satOut, 1, '#2 was passed over once (526)');
    assert.equal(f2.interjections, 0);
    assert.equal(f2.groupShare, 1);
    assert.equal(f2.goneAt, null);
    assert.deepEqual(f2.gaps, [{at: 50, s: 6, m: 7}]);
    assert.equal(F[0].medWkgVsPlan, null, 'no power rows');
    // #3: out of the group 700-799 and back: not gone. #4: gone from 1000, for good.
    assert.equal(F[2].goneAt, null);
    assert.equal(F[2].groupShare, 1900 / 2000);
    assert.equal(F[3].goneAt, 1000);
    assert.equal(F[3].groupShare, 1000 / 2000);
    assert.equal(F[3].interjections, 1);
    assert.equal(F[3].turns, 5, '90, 220, 340, 466 and 556; the interjection at 200 is no clean turn');
    assert.equal(F[0].interjections, 0);
    // Gaps of all views, merged when the next starts within 15 s of the last second of the one
    // before: 100-111 and 105-118 overlap, 130 is 12 s after 118; 300 stays alone.
    assert.deepEqual(F[2].gaps, [{at: 100, s: 35, m: 16}, {at: 300, s: 8, m: 9}]);
});


test('riderFigures: a rider who never pulled has no medians, a rider never seen is gone from the start', () => {
    const input = mkViews({N: 100, fronts: [[[1, 0, 99]]], positions: s => [1, 2, 3].map(k => [k, 10 * s - 2 * k])});
    const F = riderFigures(buildReference(input), input);
    assert.deepEqual([F[0].turns, F[0].medS], [1, 100]);
    assert.deepEqual([F[3].turns, F[3].flatTurns, F[3].medS, F[3].medOverPlanFlatS, F[3].medWkgVsPlan], [0, 0, null, null, null]);
    assert.equal(F[3].goneAt, 0, 'never seen: gone from the start');
    assert.equal(F[3].groupShare, 0);
    assert.deepEqual(F[3].gaps, []);
});


// ---------------------------------------------------------------- engines and scoring (Task 3)

// A hand-made reference for score(): turns (who, start, end, kind), ctx and label per second
// (default flat / the turn's kind), present (default everybody always), no countdown, no traffic.
function mkRef({N = 100, n = 3, turns, ctx, label, present, countdown, traffic}) {
    const lab = new Array(N).fill('none');
    turns.forEach((t, i) => {
        for (let s = t.start; s < (turns[i + 1]?.start ?? N); s++) {
            lab[s] = t.kind;
        }
    });
    return {n, N, raceS: N - 1, turns, ctx: ctx ?? new Array(N).fill('flat'), label: label ?? lab,
            present: present ?? Array.from({length: n + 1}, (_, k) => new Array(N).fill(k ? 1 : 0)),
            countdown: countdown ?? Array.from({length: n + 1}, () => new Array(N).fill(null)),
            traffic: traffic ?? Array.from({length: N}, () => ({ahead: null, inLine: null}))};
}
// An engine's output for N seconds: everything quiet, then what a test sets.
function mkOut(N, set = {}) {
    return {pul: new Array(N).fill(0), toMy: new Array(N).fill(null), mine: new Array(N).fill(0), el: new Array(N).fill(null),
            disp: new Array(N).fill(0), below: new Array(N).fill(null), chaos: new Array(N).fill(0), ...set};
}
const fill = (a, who, from, to) => {
    for (let s = from; s <= to; s++) {
        a[s] = who;
    }
    return a;
};
const T2 = [{who: 1, start: 0, end: 49, kind: 'first'}, {who: 2, start: 50, end: 99, kind: 'next'}];


test('changeFigures: the changes by way, judged by the reference turn a few seconds on, not on climbs', () => {
    const ctx = new Array(200).fill('flat');
    for (let s = 150; s < 200; s++) ctx[s] = 'climb';
    const ref = {ctx, turns: [{who: 1, start: 0, end: 39}, {who: 2, start: 40, end: 99}, {who: 3, start: 110, end: 199}]};
    const chg = new Array(200).fill(null);
    chg[3] = {k: 'first', v: null, f: 0, t: 1};          // other, right
    chg[40] = {k: 'next', v: 'signals', f: 1, t: 2};     // right
    chg[60] = {k: 'next', v: 'fallback', f: 2, t: 3};    // wrong: #2's turn runs on
    chg[70] = {k: 'next', v: 'fallback', f: 3, t: 2};    // right (back to #2)
    chg[101] = {k: 'next', v: 'nodata', f: 2, t: 3};     // 106 is between turns, 111 is #3's: right
    chg[103] = {k: 'skip', v: 'rule', f: 3, t: 4};       // 113 is #3's: wrong
    chg[160] = {k: 'next', v: 'fallback', f: 4, t: 5};   // on a climb: unjudged
    const f = changeFigures(ref, {x: {chg}});
    assert.deepEqual(f, {n: 7, wrong: 2, unjudged: 1, ways: {signals: {n: 1, wrong: 0}, fallback: {n: 3, wrong: 1},
                                                            nodata: {n: 1, wrong: 0}, rule: {n: 1, wrong: 1}, score: {n: 0, wrong: 0}, other: {n: 1, wrong: 0}}});
    assert.equal(CHANGE_CHECK_S, 5);
    // The turn's own first and last second: at 35 (+5 = 40, #2's first second) and 94 (+5 = 99, #2's last).
    const edge = new Array(200).fill(null);
    edge[35] = {k: 'next', v: 'signals', f: 1, t: 2};
    edge[94] = {k: 'next', v: 'signals', f: 2, t: 2};
    assert.deepEqual([changeFigures(ref, {x: {chg: edge}}).n, changeFigures(ref, {x: {chg: edge}}).wrong], [2, 0]);
    // No turn at +5 nor at +10 (100..109 is between turns, 95 + 5 = 100, 95 + 10 = 105): unjudged.
    const gap = new Array(200).fill(null);
    gap[95] = {k: 'next', v: 'rule', f: 2, t: 3};
    assert.deepEqual(changeFigures(ref, {x: {chg: gap}}), {n: 1, wrong: 0, unjudged: 1, ways: {signals: {n: 0, wrong: 0},
        fallback: {n: 0, wrong: 0}, nodata: {n: 0, wrong: 0}, rule: {n: 1, wrong: 0}, score: {n: 0, wrong: 0}, other: {n: 0, wrong: 0}}});
    // An engine from before the change path: changes without a way. Counted and judged, but its ways are unknown.
    const old = chg.map(c => (c ? {...c, v: null} : null));
    assert.deepEqual(changeFigures(ref, {x: {chg: old}}), {n: 7, wrong: 2, unjudged: 1, ways: null});
    // The account's own way: a change it made carries v 'score' and is counted under ways.score, not under other.
    const sc = new Array(200).fill(null);
    sc[40] = {k: 'next', v: 'score', f: 1, t: 2};        // right
    sc[60] = {k: 'next', v: 'score', f: 2, t: 3};        // wrong: #2's turn runs on
    sc[20] = {k: 'next', v: 'signals', f: 1, t: 2};      // mixed runs count each way
    const byScore = changeFigures(ref, {x: {chg: sc}});
    assert.deepEqual(byScore, {n: 3, wrong: 2, unjudged: 0, ways: {signals: {n: 1, wrong: 1}, fallback: {n: 0, wrong: 0},
        nodata: {n: 0, wrong: 0}, rule: {n: 0, wrong: 0}, score: {n: 2, wrong: 1}, other: {n: 0, wrong: 0}}});
    const onlyScore = new Array(200).fill(null);
    onlyScore[40] = {k: 'next', v: 'score', f: 1, t: 2};
    assert.equal(changeFigures(ref, {x: {chg: onlyScore}}).ways.score.n, 1, 'a run of score changes alone still has its ways');
    // The race start (plan #1 at the roll-off, a fixed rule) is never judged, right or wrong.
    const start = new Array(200).fill(null);
    start[3] = {k: 'start', v: null, f: 0, t: 2};
    start[45] = {k: 'start', v: null, f: 0, t: 2};
    assert.deepEqual([changeFigures(ref, {x: {chg: start}}).n, changeFigures(ref, {x: {chg: start}}).wrong,
                      changeFigures(ref, {x: {chg: start}}).unjudged], [2, 0, 2]);
    // Without the extras (an old run): no figure.
    assert.equal(changeFigures(ref, {x: null}), null);
    assert.equal(changeFigures(ref, {}), null);
});


test('score: puller right counts from 5 s into each reference turn, flat and rest separately', () => {
    const ctx = new Array(100).fill('flat');
    fill(ctx, 'climb', 70, 99);
    const ref = mkRef({turns: T2, ctx});
    const pul = new Array(100).fill(0);
    fill(pul, 1, 5, 49);
    fill(pul, 2, 55, 99);
    fill(pul, 3, 0, 4);       // the first 5 s of a turn are the change: not counted
    fill(pul, 3, 50, 54);
    fill(pul, 3, 20, 24);     // 5 wrong on the flat
    fill(pul, 0, 70, 79);     // 10 of the 30 climb seconds without a puller
    const sc = score(ref, mkOut(100, {pul}), {me: 2});
    assert.equal(sc.pullerFlat, 91.7, '55 of 60 flat seconds (45 + 15)');
    assert.equal(sc.pullerRest, 66.7, '20 of 30 climb seconds');
    // A run of 5 wrong seconds is no stall.
    assert.equal(sc.stalls, 0);
});


test('score: a stall is 11+ s of a wrong shown puller inside one turn', () => {
    const ref = mkRef({turns: T2});
    const run = (a, b, wrong = 3) => score(ref, mkOut(100, {pul: fill(fill(new Array(100).fill(0), 1, 0, 49), wrong, a, b)}), {me: 2}).stalls;
    assert.equal(run(10, 19), 0, '10 s is no stall');
    assert.equal(run(10, 20), 1, '11 s is');
    assert.equal(run(10, 40), 1, 'a long run counts once');
    assert.equal(run(10, 20, 0), 0, 'no puller shown is no wrong puller');
    const two = fill(fill(fill(new Array(100).fill(0), 1, 0, 49), 3, 2, 12), 3, 30, 40);
    assert.equal(score(ref, mkOut(100, {pul: two}), {me: 2}).stalls, 2, 'two runs in one turn');
    // A run across the change: 6 s in turn 1 and 6 s in turn 2 are two short runs, no stall.
    const across = fill(fill(new Array(100).fill(0), 1, 0, 43), 3, 44, 55);
    fill(across, 2, 56, 99);
    assert.equal(score(ref, mkOut(100, {pul: across}), {me: 2}).stalls, 0);
});


test('score: restarts of my clock inside my turn (el drops by more than 10)', () => {
    const ref = mkRef({turns: T2});
    const el = new Array(100).fill(null);
    const mine = new Array(100).fill(0);
    for (let s = 50; s < 100; s++) {
        mine[s] = 1;
        el[s] = s < 70 ? s - 50 : s < 85 ? s - 65 : s - 76;   // 19 -> 5 at +70 (drop 14); 19 -> 9 at +85 (drop 10)
    }
    const sc = score(ref, mkOut(100, {el, mine}), {me: 2});
    assert.equal(sc.restarts, 1, 'only the drop of 14 counts, not the drop of exactly 10');
    assert.equal(sc.restartsAt, '+0:01:10');
    assert.equal(sc.lostS, 0);
    // Seconds inside my turn (from 5 s in) without mine are lost; those with the display on too.
    mine.fill(0, 60, 64);
    const disp = fill(new Array(100).fill(0), 1, 62, 70);
    const lost = score(ref, mkOut(100, {el, mine, disp}), {me: 2});
    assert.equal(lost.lostS, 4);
    assert.equal(lost.lostDisp, 2);
    // Another rider's turn has no restarts of mine.
    assert.equal(score(ref, mkOut(100, {el, mine}), {me: 1}).restarts, 0);
});


test('score: belowIn counts riders in the reference group shown below the line, only while I am in the group', () => {
    const N = 300;
    const present = Array.from({length: 4}, (_, k) => new Array(N).fill(k ? 1 : 0));
    fill(present[3], 0, 0, N - 1);        // #3 is never in the group
    fill(present[1], 0, 200, 229);        // I (#1) am out of the group for 30 s
    const ref = mkRef({N, n: 3, turns: [{who: 2, start: 0, end: N - 1, kind: 'first'}], present});
    const below = new Array(N).fill(null);
    fill(below, [2, 3], 130, 139);        // #2 in the group: 10 s counted; #3 is not
    fill(below, [2], 100, 105);           // before s = 120: not counted
    fill(below, [2], 200, 220);           // I am not in the group: not counted
    const sc = score(ref, mkOut(N, {below}), {me: 1});
    assert.equal(sc.belowIn, 10);
    // Flicker: a shown-below episode under 30 s of a rider who is in the group, #2 here (130-139);
    // #3's episode is not in the group, so no flicker.
    assert.equal(sc.flick, 1);
    // Two episodes of #2 apart by more than 2 s are two flickers.
    fill(below, [2], 150, 155);
    assert.equal(score(ref, mkOut(N, {below}), {me: 1}).flick, 2);
    // An episode of 30 s or more is no flicker.
    fill(below, [2], 150, 190);
    assert.equal(score(ref, mkOut(N, {below}), {me: 1}).flick, 1);
});


test('score: displayEnds marks a wrong end when a back change follows within two changes', () => {
    const turns = [{who: 1, start: 0, end: 59, kind: 'first'}, {who: 2, start: 60, end: 119, kind: 'next'},
                   {who: 1, start: 120, end: 179, kind: 'back'}, {who: 2, start: 180, end: 239, kind: 'next'},
                   {who: 3, start: 240, end: 299, kind: 'next'}, {who: 1, start: 300, end: 359, kind: 'next'},
                   {who: 2, start: 360, end: 419, kind: 'next'}, {who: 3, start: 420, end: 479, kind: 'next'}];
    const ref = mkRef({N: 480, turns});
    const disp = new Array(480).fill(0);
    fill(disp, 1, 20, 100);     // ends at 100: the next changes are 120 (back) and 180
    fill(disp, 1, 190, 230);    // ends at 230: the next changes are 240 and 300, both in order
    const ends = score(ref, mkOut(480, {disp}), {me: 1}).displayEnds;
    assert.equal(ends.length, 2);
    assert.deepEqual(ends[0], {start: 20, end: 100, refReturn: 180, wrongEnd: true});
    // Two in-order changes in a row after the start of the second episode: 240 and 300.
    assert.deepEqual(ends[1], {start: 190, end: 230, refReturn: 240, wrongEnd: false});
    // A back change in the third place after the end is outside the two: not wrong.
    const later = mkRef({N: 480, turns: turns.map((t, i) => (i === 6 ? {...t, kind: 'back'} : t))});
    const d2 = fill(new Array(480).fill(0), 1, 190, 230);
    assert.equal(score(later, mkOut(480, {disp: d2}), {me: 1}).displayEnds[0].wrongEnd, false);
    // An episode that runs to the end of the race has nothing after it.
    const d3 = fill(new Array(480).fill(0), 1, 450, 479);
    assert.deepEqual(score(ref, mkOut(480, {disp: d3}), {me: 1}).displayEnds, [{start: 450, end: 479, refReturn: null, wrongEnd: false}]);
});


test('score: chaosInOrder, dispFlatOk, dispHill, cdJumps and the countdown against the reference', () => {
    const N = 200;
    const ctx = fill(new Array(N).fill('flat'), 'climb', 100, 149);
    const turns = [{who: 1, start: 0, end: 79, kind: 'first'}, {who: 2, start: 80, end: 139, kind: 'next'},
                   {who: 1, start: 140, end: 199, kind: 'back'}];
    const countdown = Array.from({length: 4}, () => new Array(N).fill(null));
    for (let s = 0; s < 80; s++) {
        countdown[2][s] = 80 - s;           // the reference countdown of #2 to his turn at 80
    }
    const ref = mkRef({N, turns, ctx, countdown});
    const chaos = fill(new Array(N).fill(0), 1, 10, 19);      // the reference is in order: 10 s counted
    fill(chaos, 1, 150, 159);                                  // the reference label is back: not counted
    const disp = fill(new Array(N).fill(0), 1, 30, 39);       // flat, in order
    fill(disp, 1, 100, 109);                                   // climb
    // My countdown runs 1 s per s from 10 s above the reference, with steps of -9 (no jump) at 50,
    // +25 (jump) at 60 and -10 (jump, with the 1 s run -11) at 70.
    const toMy = new Array(N).fill(null);
    for (let s = 20; s < 80; s++) {
        toMy[s] = 90 - s + (s >= 50 ? -8 : 0) + (s >= 60 ? 25 : 0) + (s >= 70 ? -10 : 0);
    }
    const mine = fill(new Array(N).fill(0), 1, 80, 139);
    const sc = score(ref, mkOut(N, {chaos, disp, toMy, mine}), {me: 2});
    assert.equal(sc.chaosInOrder, 10);
    assert.equal(sc.dispFlatOk, 10);
    assert.equal(sc.dispHill, 10);
    assert.equal(sc.hillS, 50);
    assert.equal(sc.cdJumps, 2, 'the +24 and the -11; the step of -9 is no jump');
    // 60, 30 and 10 s before my turn at 80 (s = 20, 50, 70): errors 10, 2 and 17, the median 10.
    assert.equal(sc.cdN, 3);
    assert.equal(sc.cdVsRef, 10);
    // While it is mine, steps are no jumps.
    assert.equal(score(ref, mkOut(N, {toMy, mine: new Array(N).fill(1)}), {me: 2}).cdJumps, 0);
});


// ---------------------------------------------------------------- figures per section kind

const KINDS = ['plain', 'chaos', 'hill', 'downhill', 'wrongPuller'];
const sec = (kind, fromS, toS) => ({kind, fromS, toS, note: '', source: 'test'});
const ZERO = {turns: 0, nFlat: 0, okFlat: 0, nRest: 0, okRest: 0, stalls: 0, cdJumps: 0, seconds: 0, dispS: 0};
// The made-up race of the cdJumps test above, with a puller figure that has misses and a stall.
function figRace() {
    const N = 200;
    const ctx = fill(new Array(N).fill('flat'), 'climb', 100, 149);
    const turns = [{who: 1, start: 0, end: 79, kind: 'first'}, {who: 2, start: 80, end: 139, kind: 'next'},
                   {who: 1, start: 140, end: 199, kind: 'back'}];
    const ref = mkRef({N, turns, ctx});
    const pul = fill(fill(new Array(N).fill(0), 1, 5, 79), 2, 85, 139);
    fill(pul, 3, 20, 34);                                     // 15 wrong seconds in turn 1: a stall, 15 flat misses
    fill(pul, 3, 100, 109);                                   // 10 wrong seconds on the climb of turn 2
    const toMy = new Array(N).fill(null);
    for (let s = 20; s < 80; s++) {
        toMy[s] = 90 - s + (s >= 50 ? -8 : 0) + (s >= 60 ? 25 : 0) + (s >= 70 ? -10 : 0);
    }
    const mine = fill(new Array(N).fill(0), 1, 80, 139);
    const disp = fill(new Array(N).fill(0), 1, 30, 39);
    return {N, ref, out: mkOut(N, {pul, toMy, mine, disp}), turns};
}

test('sectionFigures: all equals score\'s own counts', () => {
    const {ref, out} = figRace();
    const sc = score(ref, out, {me: 2});
    const f = sectionFigures(ref, out, {me: 2, sections: [sec('chaos', 10, 60), sec('hill', 100, 150)]});
    assert.equal(+(100 * f.all.okFlat / f.all.nFlat).toFixed(1), sc.pullerFlat);
    assert.equal(+(100 * f.all.okRest / f.all.nRest).toFixed(1), sc.pullerRest);
    assert.equal(f.all.stalls, sc.stalls);
    assert.equal(f.all.cdJumps, sc.cdJumps);
    assert.ok(sc.stalls >= 1 && sc.cdJumps === 2 && f.all.nFlat > 0 && f.all.nRest > 0, 'the race exercises every figure');
    assert.equal(f.all.turns, 3);
    assert.equal(f.all.seconds, 200);
});

test('sectionFigures: turns go by their start second', () => {
    const {ref, out} = figRace();
    // Turn 2 starts at 80 inside the chaos section 70..90; its seconds after 90 still count for it.
    const f = sectionFigures(ref, out, {me: 2, sections: [sec('chaos', 70, 90)]});
    assert.equal(f.chaos.turns, 1);
    assert.equal(f.plain.turns, 2);
    const turn2 = ref.turns.slice(1, 2);
    const only = sectionFigures({...ref, turns: turn2}, out, {me: 2, sections: []}).all;
    assert.equal(f.chaos.nFlat, only.nFlat);
    assert.equal(f.chaos.nRest, only.nRest);
    assert.equal(f.chaos.nFlat + f.chaos.nRest, 139 - 85 + 1, 'seconds 85..139, past the section end at 90 too');
    assert.equal(f.chaos.okFlat, only.okFlat);
    assert.equal(f.chaos.stalls, only.stalls);
    assert.equal(f.chaos.seconds, 20);
    // A turn that starts at toS is outside (toS is exclusive), one at fromS inside.
    assert.equal(sectionFigures(ref, out, {me: 2, sections: [sec('hill', 0, 80)]}).hill.turns, 1);
    assert.equal(sectionFigures(ref, out, {me: 2, sections: [sec('hill', 80, 81)]}).hill.turns, 1);
});

test('sectionFigures: no sections → plain equals all', () => {
    const {ref, out} = figRace();
    const f = sectionFigures(ref, out, {me: 2, sections: []});
    assert.deepEqual(f.plain, f.all);
    for (const k of ['chaos', 'hill', 'downhill', 'wrongPuller']) {
        assert.deepEqual(f[k], ZERO, `${k}: all zero, no missing keys`);
    }
    assert.deepEqual(Object.keys(f), ['all', 'plain', 'chaos', 'hill', 'downhill', 'wrongPuller']);
    assert.deepEqual(Object.keys(f.chaos), Object.keys(ZERO));
});

test('sectionFigures: unjudged seconds are in all only', () => {
    const {N, ref, out} = figRace();
    const sections = [sec('chaos', 10, 30), sec('unjudged', 30, 60), sec('hill', 100, 150), sec('downhill', 150, 160), sec('wrongPuller', 170, 180)];
    const f = sectionFigures(ref, out, {me: 2, sections});
    assert.equal(f.all.seconds, N);
    assert.equal(KINDS.reduce((a, k) => a + f[k].seconds, 0), N - 30);
    assert.deepEqual(KINDS.map(k => f[k].seconds), [200 - 30 - 20 - 50 - 10 - 10, 20, 50, 10, 10]);
    // The turn starting at 0 is plain; none starts in the unjudged part, and an unjudged start counts in all only.
    const u = sectionFigures(ref, out, {me: 2, sections: [sec('unjudged', 80, 90)]});
    assert.equal(u.all.turns, 3);
    assert.equal(KINDS.reduce((a, k) => a + u[k].turns, 0), 2);
    // cdJumps (at 60 and 70) in an unjudged part are in all only.
    const j = sectionFigures(ref, out, {me: 2, sections: [sec('unjudged', 55, 75)]});
    assert.equal(j.all.cdJumps, 2);
    assert.equal(KINDS.reduce((a, k) => a + j[k].cdJumps, 0), 0);
});

test('sectionFigures: dispS per kind', () => {
    const N = 200;
    const ref = mkRef({N, turns: [{who: 1, start: 0, end: 199, kind: 'first'}]});
    const disp = fill(new Array(N).fill(0), 1, 110, 129);    // 20 s inside the hill section
    fill(disp, 1, 10, 14);                                    // 5 s of plain riding
    const f = sectionFigures(ref, mkOut(N, {disp}), {me: 1, sections: [sec('hill', 100, 150)]});
    assert.equal(f.hill.dispS, 20);
    assert.equal(f.plain.dispS, 5);
    assert.equal(f.all.dispS, 25);
    assert.equal(f.chaos.dispS + f.downhill.dispS + f.wrongPuller.dispS, 0);
});

test('sectionFigures: figures of the kinds add up to all; cdJumps per second by kind; overlap takes the first section', () => {
    const {ref, out} = figRace();
    const f = sectionFigures(ref, out, {me: 2, sections: [sec('chaos', 55, 65), sec('hill', 100, 150), sec('wrongPuller', 20, 40)]});
    for (const key of Object.keys(ZERO)) {
        assert.equal(KINDS.reduce((a, k) => a + f[k][key], 0), f.all[key], key);
    }
    assert.equal(f.chaos.cdJumps, 1, 'the +24 jump at 60');
    assert.equal(f.plain.cdJumps, 1, 'the -11 at 70');
    // Overlapping sections: the first in the given order that contains the second wins.
    const a = sectionFigures(ref, out, {me: 2, sections: [sec('hill', 100, 120), sec('chaos', 110, 130)]});
    assert.equal(a.hill.seconds, 20);
    assert.equal(a.chaos.seconds, 10);
    const b = sectionFigures(ref, out, {me: 2, sections: [sec('chaos', 110, 130), sec('hill', 100, 120)]});
    assert.equal(b.chaos.seconds, 20);
    assert.equal(b.hill.seconds, 10);
});


test('score: byCause counts the turns after traffic and the others separately', () => {
    const N = 300;
    const turns = [{who: 1, start: 0, end: 99, kind: 'first'}, {who: 2, start: 100, end: 199, kind: 'next'},
                   {who: 1, start: 200, end: 299, kind: 'next'}];
    const traffic = Array.from({length: N}, () => ({ahead: false, inLine: null}));
    traffic[80] = {ahead: true, inLine: false};          // 20 s before the second turn: traffic
    traffic[160] = {ahead: false, inLine: true};         // in the second turn, 40 s before the third: not within 30 s
    const ref = mkRef({N, n: 2, turns, traffic});
    const pul = new Array(N).fill(0);
    fill(pul, 1, 5, 99);
    fill(pul, 2, 105, 199);
    fill(pul, 1, 205, 299);
    fill(pul, 2, 110, 130);                              // all right in turn 2
    fill(pul, 1, 120, 140);                              // 21 s wrong in turn 2 (a stall): traffic turn
    fill(pul, 2, 220, 240);                              // 21 s wrong in turn 3 (a stall): team turn
    const sc = score(ref, mkOut(N, {pul}), {me: 1});
    assert.equal(sc.stalls, 2);
    assert.equal(sc.byCause.traffic.stalls, 1);
    assert.equal(sc.byCause.team.stalls, 1);
    assert.equal(sc.byCause.traffic.pullerFlat, +(100 * (95 - 21) / 95).toFixed(1));
    assert.equal(sc.byCause.team.pullerFlat, +(100 * (95 + 95 - 21) / 190).toFixed(1));
    // Without any traffic knowledge every turn is a team turn.
    const none = mkRef({N, n: 2, turns});
    const nc = score(none, mkOut(N, {pul}), {me: 1}).byCause;
    assert.equal(nc.traffic.pullerFlat, null);
    assert.equal(nc.traffic.stalls, 0);
});


test('score: works on a reference that went through JSON (plain arrays)', () => {
    const ref = JSON.parse(JSON.stringify(mkRef({turns: T2})));
    const out = JSON.parse(JSON.stringify(mkOut(100, {pul: fill(new Array(100).fill(0), 1, 5, 49)})));
    const sc = score(ref, out, {me: 2});
    assert.equal(typeof sc.pullerFlat, 'number');
    assert.deepEqual(sc.displayEnds, []);
});


// A recording through an engine: the ride, the grid and the positions as the CLI would build them.
function engineInput() {
    const input = viewsOf([{text: M.makeRecording()}], {plans: P2});
    const {ride} = analyse(M.makeRecording(), {plans: P2});
    const pos = Object.fromEntries(input.ids.map((id, i) => [id, i + 1]));
    return {ride, opts: {N: input.N, t0: input.t0, pos}, input};
}
const STUB = fileURLToPath(new URL('./fixtures/race-ref/stub-engine', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));


test('runEngine: works with the stub engine whose order.out is a Set, an array or an object, and without DRAFT_N', async () => {
    const {ride, opts} = engineInput();
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    for (const kind of ['set', 'array', 'object']) {
        Object.assign(stub, {outKind: kind, view: false, chaos: false, reason: null, hill: false, noPresent: false, puller: null, tick: null});
        const out = await runEngine(STUB, ride, opts);
        for (const key of ['pul', 'toMy', 'mine', 'el', 'disp', 'below', 'chaos']) {
            assert.equal(out[key].length, opts.N, `${kind}: ${key}`);
        }
        // The stub moves the puller every 60 ticks; the ticks start 40 s before the roll-off.
        assert.equal(out.pul[10], 1);
        assert.equal(out.pul[30], 2);
        assert.equal(out.pul[100], 3);
        assert.deepEqual(out.below[50], [3, 4, 5], `${kind}: #3 is out, #4 and #5 are not in the group, I (#2) am never listed`);
        assert.equal(out.toMy[50], null, 'no view: no countdown');
        assert.equal(out.mine[50], 0);
        assert.equal(out.disp[50], 0);
        assert.equal(out.chaos[50], 0);
    }
    // No order.out at all.
    Object.assign(stub, {outKind: 'none'});
    assert.deepEqual((await runEngine(STUB, ride, opts)).below[50], [4, 5]);
    Object.assign(stub, {outKind: 'set'});
});


test('runEngine: disp follows chaos, the climb and descent reasons and a hill pause; chaos only the chaos state', async () => {
    const {ride, opts} = engineInput();
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const at = async set => {
        Object.assign(stub, {outKind: 'set', view: false, chaos: false, reason: null, hill: false, noPresent: false, puller: null, tick: null}, set);
        const out = await runEngine(STUB, ride, opts);
        return [out.disp[50], out.chaos[50]];
    };
    assert.deepEqual(await at({}), [0, 0]);
    assert.deepEqual(await at({chaos: true}), [1, 1]);
    assert.deepEqual(await at({reason: 'chaos'}), [1, 1], 'the status reason chaos is the engine\'s chaos too');
    assert.deepEqual(await at({reason: 'climb'}), [1, 0]);
    assert.deepEqual(await at({reason: 'descent'}), [1, 0]);
    assert.deepEqual(await at({hill: true}), [1, 0]);
    Object.assign(stub, {reason: null, hill: false, view: true});
    const out = await runEngine(STUB, ride, opts);
    assert.equal(out.toMy[50], 42);
    assert.equal(out.mine[50], 0);
    assert.equal(out.el[50], null, 'only mine has an elapsed time');
    Object.assign(stub, {view: false});
});


const STUB_QUIET = {outKind: 'set', view: false, chaos: false, reason: null, hill: false, noPresent: false, puller: null, tick: null};


// The ride with a second tick in the second of tick `i`, 400 ms later (a copy of it).
function withExtraTick(ride, i) {
    const copy = {...ride.ticks[i], ts: ride.ticks[i].ts + 400};
    ride.ticks.splice(i + 1, 0, copy);
    ride.sigs.splice(i + 1, 0, ride.sigs[i]);
    ride.meRows.splice(i + 1, 0, ride.meRows[i]);
    return ride;
}


test('runEngine: two ticks in one second follow the spike: pul and below take the last tick, flags stay on, mine/toMy/el keep the last view', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const {ride, opts} = engineInput();
    withExtraTick(ride, 90);                  // ticks 90 and 91 are both second 50; steps 91 and 92
    const at = async set => {
        Object.assign(stub, STUB_QUIET, set);
        return runEngine(STUB, ride, opts);
    };
    // The display and chaos flags: on in either tick of the second, never switched off by a later one.
    const on = n => ({tick: k => (k === n ? {chaos: true} : {})});
    for (const n of [91, 92]) {
        const o = await at(on(n));
        assert.equal(o.disp[50], 1, `tick ${n}`);
        assert.equal(o.chaos[50], 1, `tick ${n}`);
    }
    for (const reason of ['climb', 'descent']) {
        assert.equal((await at({tick: k => (k === 91 ? {reason} : {})})).disp[50], 1, `${reason} on the first tick only`);
    }
    assert.equal((await at({tick: k => (k === 91 ? {hill: true} : {})})).disp[50], 1, 'hill pause on the first tick only');
    assert.equal((await at({tick: k => (k === 91 ? {reason: 'climb'} : {})})).chaos[50], 0);
    // The puller: the last tick's.
    assert.equal((await at({tick: k => ({puller: k === 91 ? 0 : 3})})).pul[50], 4);
    // The table: a later tick without a present list leaves the earlier one.
    assert.deepEqual((await at({tick: k => (k === 92 ? {noPresent: true} : {})})).below[50], [3, 4, 5]);
    assert.equal((await at({tick: k => (k === 91 ? {noPresent: true} : {})})).below[50].length, 3, 'a list from the last tick');
    assert.equal((await at({noPresent: true})).below[50], null, 'no list in either tick');
    // My clock: a later tick without a view leaves the earlier view's values; with one it replaces them.
    const mineView = {mine: true, toMyPullS: 7, elapsedS: 12};
    let o = await at({tick: k => (k === 91 ? {view: mineView} : {})});
    assert.deepEqual([o.mine[50], o.toMy[50], o.el[50]], [1, 7, 12]);
    o = await at({tick: k => ({view: k === 91 ? mineView : {mine: false, toMyPullS: 30, elapsedS: 0}})});
    assert.deepEqual([o.mine[50], o.toMy[50], o.el[50]], [0, 30, null]);
    Object.assign(stub, STUB_QUIET);
});


test('displayEnds: a second without a tick does not split a display episode, and the end stays the last second seen on', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const {ride, opts, input} = engineInput();
    const ref = buildReference(input);
    // The climb display for ticks 150..250 (one tick per second in the fixture).
    Object.assign(stub, STUB_QUIET, {tick: n => (n >= 150 && n <= 250 ? {reason: 'climb'} : {})});
    const whole = await runEngine(STUB, ride, opts);
    const wholeEnds = score(ref, whole, {me: 2}).displayEnds;
    assert.equal(wholeEnds.length, 1);
    // One tick inside the display moved by 600 ms lands in the next second: its own second is empty
    // (as 1 Hz jitter does on a real recording) and the next one holds two ticks.
    const {ride: jittered} = analyse(M.makeRecording(), {plans: P2});
    jittered.ticks[200] = {...jittered.ticks[200], ts: jittered.ticks[200].ts + 600};
    const out = await runEngine(STUB, jittered, opts);
    assert.equal(out.seen.filter(Boolean).length, whole.seen.filter(Boolean).length - 1, 'one second saw no tick');
    assert.deepEqual(score(ref, out, {me: 2}).displayEnds, wholeEnds, 'still one episode, same start and end');
    // A hole after the last second on does not stretch the end.
    const mk = disp => {
        const o = mkOut(480, {disp});
        o.seen = new Array(480).fill(1);
        return o;
    };
    const r2 = mkRef({N: 480, turns: [{who: 1, start: 0, end: 479, kind: 'first'}]});
    const tail = mk(fill(new Array(480).fill(0), 1, 20, 100));
    tail.seen[101] = 0;
    tail.seen[102] = 0;
    assert.deepEqual(score(r2, tail, {me: 1}).displayEnds.map(e => [e.start, e.end]), [[20, 100]]);
    // A tick-less second between two on seconds continues; a tick-less second between on and a seen off does not.
    const mid = mk(fill(new Array(480).fill(0), 1, 20, 100));
    mid.disp[60] = 0;
    mid.seen[60] = 0;
    assert.deepEqual(score(r2, mid, {me: 1}).displayEnds.map(e => [e.start, e.end]), [[20, 100]]);
    Object.assign(stub, STUB_QUIET);
});


test('runEngine: the last ticks without a plan do not change the plan: it is the last known one, as the positions are', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const lines = M.makeRecording().trim().split('\n');
    for (let i = lines.length - 10; i < lines.length; i++) {
        const t = JSON.parse(lines[i]);
        t.det.planSig = null;
        lines[i] = JSON.stringify(t);
    }
    const {ride} = analyse(lines.join('\n'), {plans: P2});
    assert.equal(ride.planAt(ride.ticks.length - 1), null, 'the last tick has no plan');
    const {opts} = engineInput();
    Object.assign(stub, STUB_QUIET, {puller: 4});
    const out = await runEngine(STUB, ride, opts);
    assert.equal(out.pul[50], 5, 'the 5-rider plan P2 runs, so #5 can be the puller');
    assert.deepEqual(out.below[50], [3, 4, 5]);
    Object.assign(stub, STUB_QUIET);
});


test('runEngine: the current engine runs over the ride-report fixture and returns arrays of length N', async () => {
    const {ride, opts} = engineInput();
    const out = await runEngine(REPO, ride, opts);
    for (const key of ['pul', 'toMy', 'mine', 'el', 'disp', 'below', 'chaos']) {
        assert.ok(Array.isArray(out[key]), key);
        assert.equal(out[key].length, opts.N, key);
    }
    assert.ok(out.pul.slice(60, 460).filter(x => x > 0).length > 300, 'the engine names a puller most of the race');
    assert.ok(out.pul.every(x => Number.isInteger(x) && x >= 0 && x <= 5));
    assert.ok(out.mine.some(x => x === 1), 'my own turns are found');
    // And the score runs on its output: a ref from the same recording.
    const ref = buildReference(engineInput().input);
    const sc = score(ref, out, {me: ref.selfPos[0]});
    // A race of 480 s is all start and end context: no flat seconds, the rest is judged.
    assert.equal(sc.pullerFlat, null);
    assert.ok(sc.pullerRest > 50, `pullerRest ${sc.pullerRest}`);
    assert.equal(typeof sc.byCause.team.stalls, 'number');
});


// ---- Task 4: the CLI, the German report --------------------------------------------------------

// A race folder as the plan server's Download race tar gives it: a plain and a gzip'd recording of
// the made-up race (the same one twice), plans/P2TEST.json, and files and folders that are no input.
// fn(dir, folder) may change it. Returns the temp root; the caller removes it.
function raceFolder(fn = () => {}, {text = M.makeRecording()} = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-test-'));
    const dir = path.join(root, 'race');
    fs.mkdirSync(path.join(dir, 'plans'), {recursive: true});
    fs.mkdirSync(path.join(dir, 'other-report'));
    fs.writeFileSync(path.join(dir, 'a.jsonl'), text);
    fs.writeFileSync(path.join(dir, 'b.jsonl.gz'), zlib.gzipSync(text));
    fs.writeFileSync(path.join(dir, 'plans', 'P2TEST.json'), JSON.stringify(M.PLAN2));
    fs.writeFileSync(path.join(dir, 'README.txt'), 'not an input');
    fs.writeFileSync(path.join(dir, 'MISSING-PLANS.txt'), 'not an input');
    fs.writeFileSync(path.join(dir, 'other-report', 'report.json'), '{"not":"an input"}');
    fn(dir, root);
    return root;
}
const quiet = () => {};


test('race-ref parseArgs: folder, files, --plan, --out, --names, --live-plans', () => {
    const a = parseArgs(['race', '--plan', 'p2test=plan.json', '--out', 'x', '--names']);
    assert.deepEqual(a.inputs, ['race']);
    assert.deepEqual(a.plans, [{sig: 'P2TEST', path: 'plan.json'}]);
    assert.equal(a.outDir, 'x');
    assert.equal(a.names, true);
    const b = parseArgs(['one.jsonl', 'two.jsonl.gz', '--plan=P2TEST=p.json', '--out=y']);
    assert.deepEqual(b.inputs, ['one.jsonl', 'two.jsonl.gz']);
    assert.deepEqual(b.plans, [{sig: 'P2TEST', path: 'p.json'}]);
    assert.equal(b.outDir, 'y');
    assert.equal(b.names, false);
    assert.equal(parseArgs(['-h']).help, true);
    assert.deepEqual(parseArgs([]), {inputs: [], plans: [], outDir: null, names: false, livePlans: false, help: false});
    assert.equal(parseArgs(['race', '--live-plans']).livePlans, true);
    assert.throws(() => parseArgs(['--plan']), /--plan needs/);
    assert.throws(() => parseArgs(['--out']), /--out needs/);
    assert.throws(() => parseArgs(['--nope']), /unknown option/);
});


test('run: a folder with two made-up recordings and plans/P2TEST.json writes both files; reference.json has no rider id or name; reference.md is German and lists #k only', () => {
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const lines = [];
        const {outDir} = run([dir], {log: l => lines.push(l)});
        assert.equal(outDir, path.join(root, 'race-reference'), 'next to the folder');
        assert.deepEqual(fs.readdirSync(outDir).sort(), ['reference.json', 'reference.md']);
        const jsonText = fs.readFileSync(path.join(outDir, 'reference.json'), 'utf8');
        const md = fs.readFileSync(path.join(outDir, 'reference.md'), 'utf8');
        const ref = JSON.parse(jsonText);
        assert.equal(ref.n, 5, 'the plan of the folder (P2TEST) gives the positions');
        assert.equal(ref.t0, M.T0 + M.PEN_S * 1000);
        assert.ok(ref.tEnd > ref.t0);
        assert.equal(ref.N, Math.round((ref.tEnd - ref.t0) / 1000) + 1);
        assert.equal(ref.figures.length, 5);
        assert.equal(ref.agreement, 1, 'two recordings of one race agree');
        assert.deepEqual(ref.selfPos, [2, 2]);
        assert.equal('ids' in ref, false);
        assert.ok(Array.isArray(ref.front) && Array.isArray(ref.present[1]) && Array.isArray(ref.countdown[2]));
        for (const text of [jsonText, md]) {
            for (const id of Object.values(M.IDS)) {
                assert.ok(!text.includes(id), `no Zwift id ${id}`);
            }
            for (const name of ['Alma', 'Bert', 'Cleo', 'Dora', 'Emil', 'Benno', 'Testers']) {
                assert.ok(!text.includes(name), `no name ${name}`);
            }
        }
        assert.match(md, /^# Rennreferenz/);
        assert.match(md, /Überblick/);
        assert.match(md, /Fahrer/);
        assert.match(md, /\| #1 \|/, 'riders by position');
        assert.match(md, /\| #5 \|/);
        assert.match(md, /\| #5 \| \+0:00 \| abgehängt \|/, 'Emil is never in the group: gone from the start');
        assert.ok(lines.some(l => l.includes('reference.md')), 'the log names the output');
        // The score CLI reads this reference.json: t0 is in it, the grid is its own.
        assert.ok(Number.isFinite(ref.t0));
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: recording files with --plan, --out given', () => {
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const out = path.join(root, 'elsewhere');
        const {outDir} = run([path.join(dir, 'a.jsonl'), '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`, '--out', out], {log: quiet});
        assert.equal(outDir, out);
        const ref = JSON.parse(fs.readFileSync(path.join(out, 'reference.json'), 'utf8'));
        assert.equal(ref.n, 5);
        assert.deepEqual(ref.selfPos, [2], 'one recording');
        assert.equal(ref.agreement, null);
        // Without --out: next to the first recording.
        const def = run([path.join(dir, 'b.jsonl.gz'), '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`], {log: quiet});
        assert.equal(def.outDir, path.join(dir, 'b-reference'));
        assert.ok(fs.existsSync(path.join(dir, 'b-reference', 'reference.md')));
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: --names puts names into reference.md only, never into reference.json', () => {
    const root = raceFolder();
    try {
        const {outDir} = run([path.join(root, 'race'), '--names'], {log: quiet});
        const md = fs.readFileSync(path.join(outDir, 'reference.md'), 'utf8');
        const jsonText = fs.readFileSync(path.join(outDir, 'reference.json'), 'utf8');
        assert.match(md, /#1 Alma A/);
        assert.match(md, /#5 Emil E/);
        for (const name of ['Alma', 'Bert', 'Emil']) {
            assert.ok(!jsonText.includes(name), name);
        }
        for (const id of Object.values(M.IDS)) {
            assert.ok(!jsonText.includes(id), id);
        }
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: no input and an input without recordings are errors, -h prints the usage', () => {
    const lines = [];
    assert.equal(run(['-h'], {log: l => lines.push(l)}).outDir, null);
    assert.match(lines.join('\n'), /usage: node tools\/race-ref\/race-ref\.mjs/);
    assert.throws(() => run([], {log: quiet}), /no recording/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-test-'));
    try {
        assert.throws(() => run([root], {log: quiet}), /no recording/);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: the plan switch mid-race does not crash and positions come from the last plan', () => {
    // The fixture's recorder switches from P1TEST (4 riders) to P2TEST (5, Dora pulls 40 s) at +240 s.
    // The last ticks of BOTH recordings lose their plan, so viewsOf walks back in the first one too
    // (a.jsonl): the positions stay the last known plan's.
    const noPlan = M.makeRecording().trim().split('\n').map((l, i, all) => {
        if (i < all.length - 10) {
            return l;
        }
        const t = JSON.parse(l);
        t.det.planSig = null;
        return JSON.stringify(t);
    }).join('\n') + '\n';
    const root = raceFolder(() => {}, {text: noPlan});
    try {
        const {outDir} = run([path.join(root, 'race')], {log: quiet});
        const ref = JSON.parse(fs.readFileSync(path.join(outDir, 'reference.json'), 'utf8'));
        assert.equal(ref.n, 5, 'five riders: the last plan, not the head plan');
        assert.equal(ref.planSig, 'P2TEST');
        assert.deepEqual(ref.planS, [0, 30, 30, 30, 40, 30], 'plan pulls of P2TEST by position (Dora 40 s)');
        assert.deepEqual(ref.turns.slice(0, 4).map(t => t.who), [1, 2, 3, 4]);
        assert.equal(ref.present[5].reduce((a, b) => a + b, 0), 0, 'Emil rides 400 m back and is never in the group');
        assert.equal(ref.figures[4].groupShare, 0);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: the score CLI reads the reference.json that run writes (t0 in it) and gives the in-process score', async () => {
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const lines = [];
        const code = await scoreRun([REPO, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                                     '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`], {log: l => lines.push(l)});
        assert.equal(code, 0);
        const sc = JSON.parse(lines.join('\n'));
        // The same in process, on the reference as buildReference gives it (before the JSON).
        const {input, ride} = (() => {
            const i = viewsOf([{text: M.makeRecording()}, {text: M.makeRecording()}], {plans: P2});
            return {input: i, ride: analyse(M.makeRecording(), {plans: P2}).ride};
        })();
        const ref = buildReference(input);
        const pos = Object.fromEntries(input.ids.map((id, i) => [id, i + 1]));
        const out = await runEngine(REPO, ride, {N: input.N, t0: input.t0, pos});
        const expect = JSON.parse(JSON.stringify(score(ref, out, {me: ref.selfPos[0]})));
        assert.deepEqual(sc, expect);
        assert.ok(sc.pullerRest > 50, `pullerRest ${sc.pullerRest}`);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('run: reference.json records the plan its positions come from', () => {
    const root = raceFolder();
    try {
        const {outDir} = run([path.join(root, 'race')], {log: quiet});
        const ref = JSON.parse(fs.readFileSync(path.join(outDir, 'reference.json'), 'utf8'));
        assert.equal(ref.planSig, 'P2TEST', 'the last plan of the recording, not the head plan');
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('score CLI: numbers the riders by the plan the reference was built on; without it the run stops and names the code', async () => {
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const refFile = path.join(outDir, 'reference.json');
        const rec = path.join(dir, 'a.jsonl');
        // The recording holds P1TEST (head) only; P2TEST (the reference's plan) is not given: no silent
        // fallback to the plan the walk-back finds.
        await assert.rejects(scoreRun([REPO, refFile, rec], {log: quiet}), /P2TEST.*--plan/s);
        // An older reference.json without a plan code cannot be scored either.
        const old = JSON.parse(fs.readFileSync(refFile, 'utf8'));
        delete old.planSig;
        const oldFile = path.join(outDir, 'old.json');
        fs.writeFileSync(oldFile, JSON.stringify(old));
        await assert.rejects(scoreRun([REPO, oldFile, rec, '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`], {log: quiet}), /planSig/);
        // The plan the reference names is used even when it is not the recording's last known one:
        // here the reference says P1TEST (the head plan, 4 riders) and the recording ends on P2TEST.
        const ask = async (planSig) => {
            const lines = [];
            const file = path.join(outDir, `${planSig}.json`);
            fs.writeFileSync(file, JSON.stringify({...old, planSig}));
            const code = await scoreRun([REPO, file, rec, '--core', 'rotation', '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`], {log: l => lines.push(l)});
            assert.equal(code, 0);
            return JSON.parse(lines.join('\n'));
        };
        const viaP1 = await ask('P1TEST');
        const viaP2 = await ask('P2TEST');
        const {ride} = analyse(M.makeRecording(), {plans: P2});
        const plan = ride.plans.get('P1TEST');
        const pos = Object.fromEntries(plan.riders.map((r, i) => [String(r.id), i + 1]));
        const t0 = old.t0;
        // The old adapter: the new core scores these two plans alike on this made-up ride (the first four
        // positions agree), which would not tell the plans apart.
        const out = await runEngine(REPO, ride, {N: old.N, t0, pos, plan, core: 'rotation'});
        assert.deepEqual(viaP1, JSON.parse(JSON.stringify(score(old, out, {me: pos[String(ride.selfId)]}))));
        assert.notDeepEqual(viaP1, viaP2, 'the two plans number the riders differently');
        // A code that no plan file nor the recording knows is named in the error.
        fs.writeFileSync(path.join(outDir, 'zz.json'), JSON.stringify({...old, planSig: 'ZZTEST'}));
        await assert.rejects(scoreRun([REPO, path.join(outDir, 'zz.json'), rec], {log: quiet}), /ZZTEST/);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('runEngine extras: off changes nothing', async () => {
    const {ride, opts} = engineInput();
    const plain = await runEngine(REPO, ride, opts);
    const off = await runEngine(REPO, ride, {...opts, extras: false});
    assert.equal(JSON.stringify(off), JSON.stringify(plain));
    assert.ok(!('x' in plain), 'no x key without extras');
    assert.ok(!('x' in off));
});


test('runEngine extras: on adds x of length N and no ids', async () => {
    const {ride, opts: given} = engineInput();
    // Today's rule (change.CHG_ON 0; the account is the engine's default since 3 Dec 2026): sig and chg as they were.
    const opts = {...given, params: {change: {CHG_ON: 0}}};
    const plain = await runEngine(REPO, ride, opts);
    const out = await runEngine(REPO, ride, {...opts, extras: true});
    assert.deepEqual(Object.keys(out.x).sort(), ['chg', 'cut', 'fin', 'km', 'sig', 'terr']);
    for (const [key, arr] of Object.entries(out.x)) {
        assert.ok(Array.isArray(arr), key);
        assert.equal(arr.length, opts.N, key);
    }
    const text = JSON.stringify(out.x);
    for (const id of Object.values(M.IDS)) {
        assert.ok(!text.includes(String(id)), `no Zwift id ${id} in x`);
    }
    // Everything else is what the run without extras gives.
    const {x, ...rest} = out;
    assert.equal(JSON.stringify(rest), JSON.stringify(plain));
    // km: my metres to the line... eventDistance in km, 3 decimals, null where there is none.
    assert.ok(out.x.km.some(k => k !== null && k > 0));
    assert.ok(out.x.km.every(k => k === null || (Number.isFinite(k) && k === Math.round(k * 1000) / 1000)));
    // sig: null or {p, on} with the four signals and a plan position.
    const waits = out.x.sig.filter(e => e !== null);
    for (const e of waits) {
        assert.deepEqual(Object.keys(e).sort(), ['on', 'p']);
        assert.equal(e.on.length, 4);
        assert.ok(Number.isInteger(e.p) && e.p >= 0 && e.p <= 5);
    }
    assert.ok(out.x.cut.every(p => Number.isInteger(p) && p >= 0 && p <= 5));
    // chg: null or the second's change {k, v, f, t} with plan positions; the current engine says how each was decided.
    const changes = out.x.chg.filter(c => c !== null);
    assert.ok(changes.length > 0, 'the ride has owner changes');
    for (const c of changes) {
        assert.deepEqual(Object.keys(c).sort(), ['f', 'k', 't', 'v']);
        assert.ok([c.f, c.t].every(p => Number.isInteger(p) && p >= 0 && p <= 5));
        assert.ok(c.v === null || ['signals', 'fallback', 'nodata', 'rule'].includes(c.v), c.v);
    }
    assert.ok(changes.some(c => c.v !== null), 'the next and skip changes carry their way');
    // terr and fin: null or the checkout's detail.
    assert.ok(out.x.terr.every(t => t === null || (Array.isArray(t.score) && t.score.length === 2)));
    assert.ok(out.x.fin.every(f => f === null || (Number.isFinite(f.score) && Array.isArray(f.ind))));
    assert.ok(out.x.terr.some(t => t !== null) && out.x.fin.some(f => f !== null), 'the current engine has both details');
});


test('runEngine extras: x.sig carries the account when the run sets change.CHG_ON 1', async () => {
    const {ride, opts} = engineInput();
    // With today's rule (change.CHG_ON 0) a waiting second is {p, on} exactly as before: no score keys.
    const plain = await runEngine(REPO, ride, {...opts, extras: true, params: {change: {CHG_ON: 0}}});
    for (const e of plain.x.sig.filter(e => e !== null)) {
        assert.deepEqual(Object.keys(e).sort(), ['on', 'p']);
    }
    assert.ok(plain.x.chg.every(c => c === null || c.v !== 'score'), 'no change by the score without the account');
    // With it: the score (0.1), its threshold and the terms as 0/1 (changescore.mjs TERMS, 12 of them).
    const out = await runEngine(REPO, ride, {...opts, extras: true, params: {change: {CHG_ON: 1}}});
    const waits = out.x.sig.filter(e => e !== null);
    assert.ok(waits.length > 0, 'a change waits for the account in the made-up ride');
    for (const e of waits) {
        assert.deepEqual(Object.keys(e).sort(), ['on', 'p', 'sc', 'th', 'tm']);
        assert.ok(Number.isFinite(e.sc) && e.sc === Math.round(e.sc * 10) / 10, 'the score in 0.1');
        assert.equal(e.th, 10, 'the default threshold');
        assert.equal(e.tm.length, 12);
        assert.ok(e.tm.every(v => v === 0 || v === 1));
        assert.equal(e.on.length, 4);
    }
    assert.ok(out.x.chg.some(c => c?.v === 'score'), 'the changes it makes say so');
    assert.ok(!JSON.stringify(out.x).includes(String(M.IDS.cleo)), 'no Zwift id in x');
    // The engine's default since 3 Dec 2026 is the account: no settings give the same run as change.CHG_ON 1.
    const def = await runEngine(REPO, ride, {...opts, extras: true});
    assert.equal(JSON.stringify(def), JSON.stringify(out));
});


test('runEngine extras: the old adapter gives x null, a checkout without the detail functions gives null keys', async () => {
    const {ride, opts} = engineInput();
    const old = await runEngine(REPO, ride, {...opts, core: 'rotation', extras: true});
    assert.equal(old.x, null);
    assert.ok(!('x' in await runEngine(REPO, ride, {...opts, core: 'rotation'})));
    const stub = await runEngine(STUB_TURNS, ride, {...opts, extras: true});
    for (const key of ['sig', 'terr', 'fin', 'cut']) {
        assert.equal(stub.x[key].length, opts.N, key);
        assert.ok(stub.x[key].every(v => v === null), `${key}: no turnDet / terrainDet / finDet in the stub: null throughout`);
    }
    assert.equal(stub.x.km.length, opts.N);
});


test('runEngine extras: a waiting change, the cut rider and the details map to plan positions, a rider outside the plan to 0', async t => {
    const {ride, opts} = engineInput();
    // A copy of the stub turns checkout whose turns.mjs also exports the three detail functions of turntable.mjs.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extras-stub-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fs.cpSync(STUB_TURNS, dir, {recursive: true});
    const [waitId, cutId] = [M.IDS.cleo, '987654321'];
    fs.appendFileSync(`${dir}/pages/src/engine/turns.mjs`, `
export const turnDet = st => ({wait: st.n % 4 === 0 ? {id: ${JSON.stringify(waitId)}, on: [true, null, false, true], obs: {a: 1}} :
                                    st.n % 4 === 1 ? {id: '123456789', on: [false, false, false, false]} : undefined,
                               line: {out: [], id: st.n % 4 === 2 ? ${JSON.stringify(cutId)} : st.n % 4 === 3 ? ${JSON.stringify(M.IDS.dora)} : null}});
export const terrainDet = st => (st.n % 2 ? {mode: null, descent: false, score: [1, 2], ind: [[true, false, false], [false, false, false]]} : null);
export const finDet = st => ({why: null, score: st.n, need: 5, ind: [false, 0, 0], obs: null});
`);
    const out = await runEngine(dir, ride, {...opts, extras: true});
    const sigs = out.x.sig.filter(e => e !== null);
    assert.ok(sigs.length > 10, 'some seconds have a waiting change');
    assert.ok(sigs.every(e => e.on.length === 4));
    const cleo = sigs.filter(e => e.p === opts.pos[M.IDS.cleo]);
    assert.ok(cleo.length > 0 && cleo.every(e => JSON.stringify(e) === '{"p":3,"on":[true,null,false,true]}'), 'a plan rider: his position and the four signals');
    assert.ok(sigs.some(e => e.p === 0), 'a rider outside the plan: 0');
    assert.ok(sigs.every(e => e.p === 0 || e.p === 3), 'nothing but those two');
    assert.ok(out.x.cut.every(p => p === 0 || p === opts.pos[M.IDS.dora]), 'a cut rider outside the plan gives 0, one in it his position');
    assert.ok(out.x.cut.includes(opts.pos[M.IDS.dora]) && out.x.cut.includes(0));
    assert.ok(out.x.terr.some(t => t?.score[1] === 2) && out.x.terr.some(t => t === null), 'terrainDet as it comes, null as it comes');
    assert.ok(out.x.fin.some(f => f && f.score > 0));
    const text = JSON.stringify(out.x);
    for (const id of [...Object.values(M.IDS), cutId, '123456789']) {
        assert.ok(!text.includes(String(id)), `no Zwift id ${id} in x`);
    }
});


test('runEngine: a plan given wins over the last known one', async () => {
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const {ride, opts} = engineInput();
    Object.assign(stub, STUB_QUIET, {puller: 4});
    const p1 = ride.plans.get('P1TEST');
    const out = await runEngine(STUB, ride, {...opts, plan: p1});
    assert.equal(out.pul[50], 0, 'P1TEST has four riders: no fifth to be the puller');
    Object.assign(stub, STUB_QUIET);
});


// The report on a reference with every kind of mark: the chaos recording (changes back, a disorder).
function chaosRef() {
    const input = viewsOf([{text: M.makeRecording({chaos: true})}]);
    const ref = buildReference(input);
    return {ref, figures: riderFigures(ref, input), input};
}


test('renderMarkdown: sections Überblick (Abdeckung, Übereinstimmung), Wechsel (in Ordnung / außer Ordnung, nach Kontext), Störer, Abgehängt, Verkehr (Team / Verkehr), Fahrer (Tabelle)', () => {
    const {ref, figures} = chaosRef();
    assert.ok(ref.turns.some(t => t.kind === 'back'), 'the chaos race has changes back');
    const md = renderMarkdown(ref, figures);
    const heads = md.split('\n').filter(l => l.startsWith('## '));
    assert.deepEqual(heads, ['## 1. Überblick', '## 2. Wechsel', '## 3. Störer', '## 4. Abgehängt', '## 5. Verkehr', '## 6. Fahrer']);
    const sec = n => md.split(/^## /m).find(s => s.startsWith(`${n}. `));
    assert.match(sec(1), /Abdeckung/);
    assert.match(sec(1), /Übereinstimmung/);
    assert.match(sec(1), /nur eine Aufzeichnung/, 'one recording: no agreement to report');
    assert.match(sec(2), /in Ordnung/);
    assert.match(sec(2), /außer Ordnung/);
    assert.match(sec(2), /nach Kontext/);
    assert.match(sec(2), /\| Start \|/);
    // The interjection rule names both cases: a short turn that is not next between a next change, and one inside a rider's turn.
    assert.match(sec(3), /nächste in der Reihe nach dem früheren ist, er selbst aber nicht/);
    assert.match(sec(3), /mitten im Zug eines Fahrers/);
    assert.match(sec(4), /der Zeitpunkt ist der Beginn der Phase/);
    assert.ok(!/das Datum/.test(md));
    assert.match(sec(5), /Team/);
    assert.match(sec(5), /Verkehr/);
    // The rider table: one row per plan position, by #k.
    const rows = sec(6).split('\n').filter(l => /^\| #\d /.test(l));
    assert.equal(rows.length, 4);
    assert.ok(rows[0].startsWith('| #1 |'));
    assert.ok(!/Alma|Dora/.test(md));
    // The change counts add up: every change is in or out of order.
    const changes = ref.turns.filter(t => t.kind !== 'first');
    const back = changes.filter(t => t.kind === 'back').length;
    assert.match(sec(2), new RegExp(`${changes.length} Wechsel \\(ohne den ersten Zug\\), davon in Ordnung ${changes.length - back} \\(`));
    assert.match(sec(2), new RegExp(`außer Ordnung ${back} \\(zurück\\)`));
    // One line per change back in the list, with its time.
    const listed = sec(2).split('\n').filter(l => /^\| \+\d+:\d\d \| #\d \| #\d \| \S+ \| (Team|Verkehr) \|$/.test(l));
    assert.equal(listed.length, back);
});


test('renderMarkdown: the agreement is a percentage with two recordings; names only when given', () => {
    const text = M.makeRecording({chaos: true});
    const input = viewsOf([{text}, {text}]);
    const ref = buildReference(input);
    const figures = riderFigures(ref, input);
    assert.match(renderMarkdown(ref, figures), /Übereinstimmung[^\n]*100 %/);
    const named = renderMarkdown(ref, figures, {names: input.names});
    assert.match(named, /\| #1 Alma A \|/);
    assert.ok(!/Alma/.test(renderMarkdown(ref, figures)));
});


test('renderMarkdown: interjections, drops and traffic marks are listed', () => {
    const N = 200;
    const ref = buildReference(mkViews({N, fronts: [[[1, 0, 59], [3, 60, 69], [2, 70, 140], [3, 141, 199]]]}));
    const figures = riderFigures(ref, {views: [{gaps: []}]});
    assert.equal(ref.interjections.length, 1);
    const md = renderMarkdown(ref, figures);
    const sec = md.split(/^## /m).find(s => s.startsWith('3. '));
    assert.match(sec, /\| \+1:00 \| #3 \| 10 \|/, 'time, rider, length');
    assert.match(sec, /#1 → #2/, 'between whom');
    const none = md.split(/^## /m).find(s => s.startsWith('4. '));
    assert.match(none, /keine|\| #/, 'drops section renders');
});


test('interjection power: the interjector\'s and the running owner\'s median over the interjection\'s seconds, listed with the plan percent', () => {
    // #3 interjects for 10 s (60..69) between #1 and #2; plan 300 W each (mkViews). #3 rides at about 150 W,
    // #1 (the owner, whose turn runs on) at about 300 W, over all views and over the whole interjection
    // (no 5 s offset). Outside the interjection #3 and #1 ride 999 W, so a wrong window shows.
    const v = mkViews({N: 200, fronts: [[[1, 0, 59], [3, 60, 69], [2, 70, 140], [3, 141, 199]]]});
    for (const view of v.views) {
        view.frames.forEach((f, s) => {
            const inside = s >= 60 && s <= 69;
            f.power = {1: inside ? 295 + (s % 2) * 10 : 999, 3: inside ? 145 + (s % 2) * 10 : 999};
        });
    }
    v.views.push({...v.views[0], frames: v.views[0].frames.map(f => ({...f, power: {1: 305, 3: 155}}))});
    const ref = buildReference(v);
    assert.equal(ref.interjections.length, 1);
    const x = ref.interjections[0];
    assert.deepEqual([x.who, x.at, x.s, x.between], [3, 60, 10, [1, 2]]);
    assert.equal(x.w, 155, 'median of the 20 rows of both views, from the first interjection second');
    assert.equal(x.wPlan, 300);
    assert.equal(x.ownerW, 305);
    assert.equal(x.ownerPlanW, 300);
    const md = renderMarkdown(ref, riderFigures(ref, {views: v.views}));
    const sec = md.split(/^## /m).find(s => s.startsWith('3. '));
    assert.match(sec, /\| \+1:00 \| #3 \| 10 \| #1 → #2 \| 155 W \(52 %\) \| 305 W \(102 %\) \| Team \|/);
    // Without power rows: a dim dash, no crash.
    const plain = buildReference(mkViews({N: 200, fronts: [[[1, 0, 59], [3, 60, 69], [2, 70, 140], [3, 141, 199]]]}));
    const bare = renderMarkdown(plain, riderFigures(plain, {views: [{gaps: []}]}));
    assert.match(bare.split(/^## /m).find(s => s.startsWith('3. ')), /\| #1 → #2 \| – \| – \| Team \|/);
});


// ---- Task 8 of the turn clocks: scoring the new core ----------------------------------------------

const STUB_TURNS = fileURLToPath(new URL('./fixtures/race-ref/stub-turns', import.meta.url));
const stubsOfTurns = async () => ({
    turns: (await import('./fixtures/race-ref/stub-turns/pages/src/engine/turns.mjs')).stub,
    gaps: (await import('./fixtures/race-ref/stub-turns/pages/src/engine/gaps.mjs')).stub,
    terrain: (await import('./fixtures/race-ref/stub-turns/pages/src/engine/terrain.mjs')).stub,
});
const resetTurnsStubs = ({turns, gaps, terrain}) => {
    Object.assign(turns, {puller: null, onlyFiltered: false, disp: false, present: [0, 1, 2], hanging: [], view: null, prov: null,
                          endGaps: null, endGapsFrom: 0, scoreFinish: null, scoreDefault: 'fixed', groups: null});
    turns.calls.length = 0;
    turns.status.length = 0;
    gaps.calls.length = 0;
    terrain.builds.length = 0;
    terrain.aheads.length = 0;
};
// A route as Sauce's getRoute gives it, made up: flat for 1 km, a climb of 100 m over the next km, flat.
const ROUTE = {distances: [0, 1000, 2000, 6000], elevations: [0, 0, 100, 100], meta: {weldDistance: 0, leadinDistance: 0}, segments: []};


test('runEngine: core auto picks turns.mjs when the dir has it; rotation forces the old adapter', async () => {
    const stubs = await stubsOfTurns();
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 1, hanging: [2]});
    const auto = await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.length > 100, 'the new stub was stepped');
    assert.equal(auto.pul[50], 2);
    assert.deepEqual(auto.hang[50], [3], 'the new adapter adds hang: the positions shown hanging');
    assert.deepEqual(auto.below[50], [4, 5], 'below = not me (#2), not present');
    assert.deepEqual((await runEngine(STUB_TURNS, ride, {...opts, core: 'turns'})).pul[50], 2);
    // An old checkout (no turns.mjs) is auto-detected as the old adapter, as before.
    Object.assign(stub, STUB_QUIET);
    const old = await runEngine(STUB, ride, opts);
    assert.equal(old.pul[10], 1);
    assert.equal(old.hang, undefined, 'the old adapter has no hang');
    // 'rotation' scores the rotation.mjs of a checkout that has both: the repository's shadow core.
    const calls = stubs.turns.calls.length;
    const rot = await runEngine(REPO, ride, {...opts, core: 'rotation'});
    assert.equal(rot.hang, undefined);
    assert.ok(rot.pul.some(x => x > 0));
    assert.equal(stubs.turns.calls.length, calls, 'nothing else was stepped');
    // Forced to the old adapter in a dir that has turns.mjs: the stub's rotation.mjs is missing, so it cannot run.
    await assert.rejects(runEngine(STUB_TURNS, ride, {...opts, core: 'rotation'}));
    await assert.rejects(runEngine(STUB_TURNS, ride, {...opts, core: 'nope'}), /unknown core/);
    resetTurnsStubs(stubs);
});


test('runEngine: --filter reaches turnsStep', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 0, onlyFiltered: true});
    const off = await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.every(c => c.filter === false), 'off by default');
    assert.ok(off.pul.every(x => x === 0), 'no puller without the filter');
    stubs.turns.calls.length = 0;
    const on = await runEngine(STUB_TURNS, ride, {...opts, filter: true});
    assert.ok(stubs.turns.calls.every(c => c.filter === true));
    assert.equal(on.pul[50], 1, 'plan #1 with the filter on');
    resetTurnsStubs(stubs);
});


test('runEngine: --provisional reaches turnsStatus; prov and the shown puller, countdown and mine follow the provisional view', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 0, prov: {puller: 2, toMy: 40}});
    const off = await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.status.length > 100 && stubs.turns.status.every(o => !('provisional' in o)),
              'not passed by default: the checkout runs its own default');
    assert.equal(off.prov.length, opts.N);
    assert.ok(off.prov.every(x => x === 0));
    assert.deepEqual([off.pul[50], off.toMy[50], off.mine[50]], [1, null, 0], 'the owner, no view');
    stubs.turns.status.length = 0;
    const on = await runEngine(STUB_TURNS, ride, {...opts, provisional: true});
    assert.ok(stubs.turns.status.length > 100 && stubs.turns.status.every(o => o.provisional === true));
    assert.deepEqual([on.prov[50], on.pul[50], on.toMy[50], on.mine[50]], [1, 3, 40, 0], 'the provisional view as shown');
    stubs.turns.status.length = 0;
    const forcedOff = await runEngine(STUB_TURNS, ride, {...opts, provisional: false});
    assert.ok(stubs.turns.status.length > 100 && stubs.turns.status.every(o => o.provisional === false), 'forced off reaches it');
    assert.ok(forcedOff.prov.every(x => x === 0));
    resetTurnsStubs(stubs);
});


test('runEngine: --provisional changes nothing for the old adapter; for the new one on is the repo default, off is a run of its own', async () => {
    const {ride, opts} = engineInput();
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    Object.assign(stub, STUB_QUIET);
    assert.deepEqual(await runEngine(STUB, ride, {...opts, provisional: true}), await runEngine(STUB, ride, opts));
    const rot = await runEngine(REPO, ride, {...opts, core: 'rotation'});
    assert.deepEqual(await runEngine(REPO, ride, {...opts, core: 'rotation', provisional: true}), rot);
    assert.equal(rot.prov, undefined, 'the old adapter has no prov');
    const turns = await runEngine(REPO, ride, {...opts, core: 'turns'});
    // The repository's turnsStatus has the view on by default: asking for it changes nothing.
    assert.deepEqual(await runEngine(REPO, ride, {...opts, core: 'turns', provisional: true}), turns);
    assert.equal(turns.prov.length, opts.N);
    // Off is a run of its own (the real core runs over the fixture: no hill there, nothing provisional).
    const off = await runEngine(REPO, ride, {...opts, core: 'turns', provisional: false});
    assert.equal(off.prov.length, opts.N);
    assert.ok(off.prov.every(x => x === 0));
});


test('score CLI: --provisional forces the view on, --no-provisional off, neither leaves the checkout its own default', async () => {
    const stubs = await stubsOfTurns();
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const argv = [STUB_TURNS, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                      '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`];
        const optsFor = async (...flags) => {
            resetTurnsStubs(stubs);
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet}), 0);
            assert.ok(stubs.turns.status.length > 0, 'turnsStatus was called');
            return stubs.turns.status;
        };
        assert.ok((await optsFor()).every(o => !('provisional' in o)), 'neither flag: no key at all');
        assert.ok((await optsFor('--provisional')).every(o => o.provisional === true));
        assert.ok((await optsFor('--no-provisional')).every(o => o.provisional === false));
    } finally {
        resetTurnsStubs(stubs);
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('runEngine: signals reaches turnsStep only when given', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => !('signals' in c)),
              'not passed by default: the checkout runs its own default');
    for (const signals of [true, false, {posM: 2}]) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, signals});
        assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.signals === signals),
                  `${JSON.stringify(signals)} reaches turnsStep as given`);
    }
    stubs.turns.calls.length = 0;
    await runEngine(STUB_TURNS, ride, {...opts, signals: null});
    assert.ok(stubs.turns.calls.every(c => !('signals' in c)), 'null counts as not given');
    resetTurnsStubs(stubs);
});


test('runEngine: terrainMode and hillEnd reach turnsStep only when given', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => !('terrainMode' in c) && !('hillEnd' in c)),
              'not passed by default: the checkout runs its own default');
    for (const terrainMode of ['live', 'profile']) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, terrainMode});
        assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.terrainMode === terrainMode && !('hillEnd' in c)),
                  `${terrainMode} reaches turnsStep as given`);
    }
    for (const hillEnd of [true, false]) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, hillEnd});
        assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.hillEnd === hillEnd && !('terrainMode' in c)),
                  `${hillEnd} reaches turnsStep as given`);
    }
    // Anything but 'live' / 'profile' and booleans counts as not given.
    stubs.turns.calls.length = 0;
    await runEngine(STUB_TURNS, ride, {...opts, terrainMode: null, hillEnd: undefined});
    assert.ok(stubs.turns.calls.every(c => !('terrainMode' in c) && !('hillEnd' in c)));
    stubs.turns.calls.length = 0;
    await runEngine(STUB_TURNS, ride, {...opts, terrainMode: 'live', hillEnd: true});
    assert.ok(stubs.turns.calls.every(c => c.terrainMode === 'live' && c.hillEnd === true), 'both together');
    resetTurnsStubs(stubs);
});


test('runEngine: finishRule reaches turnsStep only when given', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => !('finishRule' in c)),
              'not passed by default: the checkout runs its own default');
    for (const finishRule of ['score', 'fixed']) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, finishRule});
        assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.finishRule === finishRule),
                  `${finishRule} reaches turnsStep as given`);
    }
    for (const finishRule of [null, undefined, 'Score', '']) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, finishRule});
        assert.ok(stubs.turns.calls.every(c => !('finishRule' in c)), `${JSON.stringify(finishRule)} counts as not given`);
    }
    resetTurnsStubs(stubs);
});


test('runEngine: gapStep gets onlyCritical and quiet from the turn state\'s endGaps, as paceline.mjs; none without endGaps', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.gaps.calls.length > 100 && stubs.gaps.calls.every(c => !('onlyCritical' in c) && !('quiet' in c)),
              'an older checkout (no endGaps): gapStep as before');
    // The end gaps from the 200th step on: gapStep of the same tick gets them (it runs after turnsStep).
    for (const endGaps of [{onlyCritical: false, sprint: false}, {onlyCritical: true, sprint: false}, {onlyCritical: true, sprint: true}]) {
        resetTurnsStubs(stubs);
        Object.assign(stubs.turns, {endGaps, endGapsFrom: 200});
        await runEngine(STUB_TURNS, ride, opts);
        const calls = stubs.gaps.calls;
        assert.ok(calls.slice(0, 200).every(c => !('onlyCritical' in c) && !('quiet' in c)), JSON.stringify(endGaps));
        assert.ok(calls.length > 300 && calls.slice(200).every(c => c.onlyCritical === endGaps.onlyCritical && c.quiet === endGaps.sprint &&
                                                                    c.active === true), JSON.stringify(endGaps));
    }
    resetTurnsStubs(stubs);
});


test('runEngine: the terrain gets the hill ahead from the recorded climbs, by the checkout\'s hillAhead; none without items or a next hill', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    const terrains = () => stubs.turns.calls.map(c => c.terrain);
    // No items at all: no terrain, so no ahead and no lookup.
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(terrains().every(t => t === undefined));
    assert.equal(stubs.terrain.aheads.length, 0);
    // Recorded items from tick 50: a hill to 100 m, then a descent at 150 m, nothing after it.
    const items = [{from: 0, to: 100, kind: 'climb', roller: false, tag: 'a'}, {from: 150, to: 250, kind: 'descent', roller: false}];
    ride.ticks[50] = {...ride.ticks[50], climbs: {routeId: 1, laps: 1, endM: 5000, items}};
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    const t = terrains();
    assert.equal(t[49], undefined, 'before the recorded index: the live grade, no ahead');
    assert.equal(stubs.terrain.aheads.length, t.filter(x => x !== undefined).length, 'one lookup per step with a terrain');
    assert.ok(stubs.terrain.aheads.every(a => a.items === items), 'in the recorded items');
    const withAhead = stubs.terrain.aheads.filter(a => a.out);
    assert.ok(withAhead.length > 0 && withAhead.length < stubs.terrain.aheads.length, 'ahead for some ticks, none after the last hill');
    // Every step's terrain holds the helper's answer as it is, and no `ahead` key where the helper has none.
    const answers = stubs.terrain.aheads.map(a => a.out);
    t.filter(x => x !== undefined).forEach((x, k) => {
        assert.ok('hill' in x);
        assert.deepEqual(x.ahead, answers[k] ?? undefined);
        assert.equal('ahead' in x, answers[k] !== null, `step ${k}: key only with a next hill`);
    });
    assert.equal(withAhead[0].out.kind, 'descent');
    assert.equal(withAhead[0].out.inM, 150 - withAhead[0].pos);
    resetTurnsStubs(stubs);
});

test('runEngine: the old adapter ignores signals', async () => {
    const {ride, opts} = engineInput();
    const {stub} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    Object.assign(stub, STUB_QUIET);
    const plain = await runEngine(STUB, ride, opts);
    for (const signals of [true, false, {posM: 2}]) {
        assert.deepEqual(await runEngine(STUB, ride, {...opts, signals}), plain);
    }
    const rot = await runEngine(REPO, ride, {...opts, core: 'rotation'});
    assert.deepEqual(await runEngine(REPO, ride, {...opts, core: 'rotation', signals: true}), rot);
});


test('score CLI: --signals, --signals=<json>, --no-signals', async () => {
    const stubs = await stubsOfTurns();
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const argv = [STUB_TURNS, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                      '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`];
        const callsFor = async (...flags) => {
            resetTurnsStubs(stubs);
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet}), 0);
            assert.ok(stubs.turns.calls.length > 100, 'turnsStep was called');
            return stubs.turns.calls;
        };
        assert.ok((await callsFor()).every(c => !('signals' in c)), 'no flag: no key at all');
        assert.ok((await callsFor('--signals')).every(c => c.signals === true));
        assert.ok((await callsFor('--no-signals')).every(c => c.signals === false));
        assert.ok((await callsFor('--signals={"posM":2,"toOut":3}')).every(c => c.signals?.posM === 2 && c.signals.toOut === 3));
        for (const bad of ['--signals={nope', '--signals=7', '--signals=null', '--signals=[1]', '--signals=']) {
            resetTurnsStubs(stubs);
            await assert.rejects(scoreRun([...argv, bad], {log: quiet}), /--signals needs/, bad);
        }
        // Every key the engine reads is accepted; a misspelt or unknown one is refused (it would run as the defaults).
        const all = {toOut: 3, fromWind: 1, fromWindShare: 0.5, fromIn: 2, posM: 2, fallbackMs: 9000};
        assert.deepEqual((await callsFor(`--signals=${JSON.stringify(all)}`))[0].signals, all);
        for (const bad of ['--signals={"posm":2}', '--signals={"posM":2,"fallback":9000}', '--signals={"fallbackMs":9000,"x":1}']) {
            resetTurnsStubs(stubs);
            await assert.rejects(scoreRun([...argv, bad], {log: quiet}), /--signals: unknown key (posm|fallback|x) \(allowed: toOut, fromWind, fromWindShare, fromIn, posM, fallbackMs\)/, bad);
        }
        const lines = [];
        assert.equal(await scoreRun([STUB_TURNS, 'x'], {log: l => lines.push(l)}), 2);
        assert.match(lines.join('\n'), /\[--signals\[=<json>\] \| --no-signals\]/);
    } finally {
        resetTurnsStubs(stubs);
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('score CLI: --terrain=live|profile, --hill-end, --no-hill-end', async () => {
    const stubs = await stubsOfTurns();
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const argv = [STUB_TURNS, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                      '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`];
        const callsFor = async (...flags) => {
            resetTurnsStubs(stubs);
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet}), 0);
            assert.ok(stubs.turns.calls.length > 100, 'turnsStep was called');
            return stubs.turns.calls;
        };
        assert.ok((await callsFor()).every(c => !('terrainMode' in c) && !('hillEnd' in c)), 'no flag: no key at all');
        assert.ok((await callsFor('--terrain=live')).every(c => c.terrainMode === 'live' && !('hillEnd' in c)));
        assert.ok((await callsFor('--terrain=profile')).every(c => c.terrainMode === 'profile'));
        assert.ok((await callsFor('--hill-end')).every(c => c.hillEnd === true && !('terrainMode' in c)));
        assert.ok((await callsFor('--no-hill-end')).every(c => c.hillEnd === false));
        assert.ok((await callsFor('--terrain=live', '--hill-end')).every(c => c.terrainMode === 'live' && c.hillEnd === true));
        for (const bad of ['--terrain=', '--terrain=nope', '--terrain=Live', '--terrain']) {
            resetTurnsStubs(stubs);
            await assert.rejects(scoreRun([...argv, bad], {log: quiet}), /--terrain needs live or profile/, bad);
        }
        const lines = [];
        assert.equal(await scoreRun([STUB_TURNS, 'x'], {log: l => lines.push(l)}), 2);
        assert.match(lines.join('\n'), /\[--terrain=live\|profile\] \[--hill-end \| --no-hill-end\]/);
    } finally {
        resetTurnsStubs(stubs);
        fs.rmSync(root, {recursive: true, force: true});
    }
});

test('score CLI: --finish=score|fixed, anything else is an error', async () => {
    const stubs = await stubsOfTurns();
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const argv = [STUB_TURNS, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                      '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`];
        const callsFor = async (...flags) => {
            resetTurnsStubs(stubs);
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet}), 0);
            assert.ok(stubs.turns.calls.length > 100, 'turnsStep was called');
            return stubs.turns.calls;
        };
        assert.ok((await callsFor()).every(c => !('finishRule' in c)), 'no flag: no key at all');
        assert.ok((await callsFor('--finish=score')).every(c => c.finishRule === 'score'));
        assert.ok((await callsFor('--finish=fixed')).every(c => c.finishRule === 'fixed'));
        assert.ok((await callsFor('--finish=score', '--terrain=live')).every(c => c.finishRule === 'score' && c.terrainMode === 'live'));
        for (const bad of ['--finish=', '--finish=nope', '--finish=Score', '--finish', '--finish=line']) {
            resetTurnsStubs(stubs);
            await assert.rejects(scoreRun([...argv, bad], {log: quiet}), /--finish needs score or fixed/, bad);
        }
        const lines = [];
        assert.equal(await scoreRun([STUB_TURNS, 'x'], {log: l => lines.push(l)}), 2);
        assert.match(lines.join('\n'), /\[--finish=score\|fixed\]/);
    } finally {
        resetTurnsStubs(stubs);
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('score: provS, provRight (from 5 s into the reference turn) and provJump (countdown steps of 10 s or more when the provisional view ends)', () => {
    const N = 200;
    const turns = [{who: 1, start: 0, end: 99, kind: 'first'}, {who: 2, start: 100, end: 199, kind: 'next'}];
    const ref = mkRef({N, n: 3, turns});
    const prov = new Array(N).fill(0);
    const pul = new Array(N).fill(0);
    const toMy = new Array(N).fill(null);
    const mine = new Array(N).fill(0);
    // 40..59 #1 (right), 100..109 #2 (right; 100..104 not judged), 150..164 #3 (wrong), 180..184 #2, 195..197 #2.
    for (const [a, b, who] of [[40, 59, 1], [100, 109, 2], [150, 164, 3], [180, 184, 2], [195, 197, 2]]) {
        fill(prov, 1, a, b);
        fill(pul, who, a, b);
        fill(toMy, 30, a, b);
    }
    // The second after each: the real view's countdown. 12, 25 and 15 s jumps count; 2 s does not; nor
    // a second without a view (198), nor one that is mine (below).
    Object.assign(toMy, {59: 50, 60: 38, 110: 55, 164: 20, 165: 5, 184: 10, 185: 8});
    const sc = score(ref, mkOut(N, {pul, toMy, mine, prov}), {me: 3});
    assert.equal(sc.provS, 20 + 10 + 15 + 5 + 3);
    assert.equal(sc.provRight, +(100 * (20 + 5 + 5 + 3) / (20 + 5 + 15 + 5 + 3)).toFixed(1));
    assert.deepEqual(sc.provJump, {med: 15, n: 3});
    // A provisional view that ends in my own turn: no jump (I pull, no countdown).
    mine[165] = 1;
    assert.deepEqual(score(ref, mkOut(N, {pul, toMy, mine, prov}), {me: 3}).provJump, {med: 25, n: 2});
    // Nothing provisional: 0 s, no basis for the rest; without prov (an old adapter): null.
    const none = score(ref, mkOut(N, {prov: new Array(N).fill(0)}), {me: 3});
    assert.deepEqual([none.provS, none.provRight, none.provJump], [0, null, {med: null, n: 0}]);
    const old = score(ref, mkOut(N), {me: 3});
    assert.deepEqual([old.provS, old.provRight, old.provJump], [null, null, null]);
});


test('runEngine: the new adapter steps turnsStep then gapStep per tick as paceline.mjs will', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.equal(stubs.turns.calls.length, ride.ticks.length);
    assert.equal(stubs.gaps.calls.length, ride.ticks.length);
    // turnsStep gets the gap state of the step before (n counts gapStep calls so far), for a checkout whose clocks read
    // it; one with the in-line score gets muted and planned instead (the adapter: never muted, a plan).
    stubs.turns.calls.forEach((c, i) => assert.equal(c.gaps.n, i));
    stubs.turns.calls.forEach((c, i) => assert.deepEqual([c.muted, c.planned], [false, true], `tick ${i}`));
    const g = stubs.gaps.calls[200];
    assert.equal(g.hill, false);
    assert.equal(g.needed, 4, 'the plan has no minimum: the fallback');
    assert.deepEqual(Object.keys(g.riders).sort(), ['9000001', '9000002', '9000003', '9000004']);
    // The rows carry the draft too (27 Nov 2026, the gap warning from the draft).
    assert.deepEqual(Object.keys(g.riders['9000001']).sort(), ['age', 'draft', 'power', 'speed']);
    assert.equal(g.puller, null, 'nobody pulls: null, not undefined');
    // The current puller of the step's turns state goes to gapStep (the making-room and passed filters).
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 1});
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.gaps.calls.length > 0);
    assert.ok(stubs.gaps.calls.every(c => c.puller === '9000002'), 'plan #2 pulls in every step');
    // The distance to the end of the event, so the end phase works.
    const me = stubs.turns.calls[200].nearby.find(e => e.self);
    assert.equal(me.remaining, ride.finish.endM - me.state.eventDistance);
    assert.equal(me.remainingMetric, 'distance');
    resetTurnsStubs(stubs);
});


// A made-up sensors.mjs with the split step (stampPull), for a copy of the stub checkout: every call in `stub.calls`;
// a store is {n: steps so far, now: the last step's, pulls: [[puller, now], ...]}.
const SPLIT_SENSORS = `export const stub = {calls: []};
export function initialSensors() {
    return {n: 0, now: null, pulls: []};
}
export function sensorsStep(prev, args) {
    stub.calls.push({kind: 'step', args});
    return {...prev, n: prev.n + 1, now: args.now};
}
export function stampPull(s, puller, now) {
    stub.calls.push({kind: 'stamp', puller, now});
    return {...s, pulls: [...s.pulls, [puller, now]]};
}
`;

test('runEngine: a checkout with stampPull gets the sensors before turnsStep, my power from them, the puller before gapStep', async () => {
    const {ride, opts} = engineInput();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-split-'));
    try {
        fs.cpSync(STUB_TURNS, dir, {recursive: true});
        fs.writeFileSync(path.join(dir, 'pages/src/engine/sensors.mjs'), SPLIT_SENSORS);
        const mod = f => import(pathToFileURL(path.join(dir, `pages/src/engine/${f}.mjs`)).href);
        const [turns, gaps, sensors] = [(await mod('turns')).stub, (await mod('gaps')).stub, (await mod('sensors')).stub];
        turns.puller = 1;
        await runEngine(dir, ride, opts);
        const n = ride.ticks.length;
        assert.equal(turns.calls.length, n);
        assert.equal(gaps.calls.length, n);
        // Per tick: the step, then the stamp (turnsStep in between, gapStep after).
        assert.deepEqual(sensors.calls.map(c => c.kind), Array.from({length: 2 * n}, (_, i) => (i % 2 ? 'stamp' : 'step')));
        turns.calls.forEach((c, i) => {
            const step = sensors.calls[2 * i];
            // This tick's store (stepped before turnsStep) from the same nearby list; my power fed once a tick with the
            // replay's 10 s keep, and none of powerFeed's.
            assert.deepEqual([c.sensors.n, c.sensors.now, c.sensors.pulls.length], [i + 1, c.now, i], `tick ${i}`);
            assert.equal(step.args.nearby, c.nearby);
            assert.equal(step.args.now, c.now);
            assert.equal(step.args.feedOwn, undefined, 'my power fed by the step (its default)');
            assert.equal(step.args.ownKeepMs, 10000);
            assert.equal(step.args.puller, undefined, 'no puller before turnsStep');
            assert.deepEqual(step.args.positions.filter(p => step.args.riderIds.has(p.id)), gaps.calls[i].positions);
            assert.equal(['hist', 'drafts', 'sampleT'].some(k => k in c), false, `tick ${i}: no own power passed`);
            // gapStep: the stamped store, with turnsStep's puller (plan #2) at this tick.
            assert.deepEqual(gaps.calls[i].sensors.pulls.at(-1), ['9000002', c.now], `tick ${i}`);
            assert.deepEqual(sensors.calls[2 * i + 1], {kind: 'stamp', puller: '9000002', now: c.now});
        });
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
    // A checkout without the sensors keeps powerFeed's own power.
    const stubs = await stubsOfTurns();
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.every(c => Array.isArray(c.hist) && Array.isArray(c.drafts) && 'sampleT' in c));
    assert.ok(stubs.turns.calls.some(c => Number.isFinite(c.sampleT)));
    // Fed before the step: a tick's sample is in its hist (sampleT its time).
    for (const c of stubs.turns.calls.filter(x => Number.isFinite(x.sampleT))) {
        assert.equal(c.hist.at(-1).t, c.sampleT);
        assert.equal(c.sampleT, c.now);
    }
    resetTurnsStubs(stubs);
});


test('runEngine: the new core over the ride-report fixture returns arrays of N, chaos all 0', async () => {
    const {ride, opts} = engineInput();
    for (const core of ['auto', 'turns']) {
        const out = await runEngine(REPO, ride, {...opts, core});
        for (const key of ['pul', 'toMy', 'mine', 'el', 'disp', 'below', 'chaos', 'seen', 'hang']) {
            assert.ok(Array.isArray(out[key]), `${core}: ${key}`);
            assert.equal(out[key].length, opts.N, `${core}: ${key}`);
        }
        assert.ok(out.chaos.every(x => x === 0), 'the new core has no chaos');
        assert.ok(out.pul.every(x => Number.isInteger(x) && x >= 0 && x <= 5));
        assert.ok(out.pul.slice(60, 460).filter(x => x > 0).length > 300, 'a puller most of the race');
        assert.ok(out.mine.some(x => x === 1), 'my own turns are found');
        assert.ok(out.hang.every(x => x === null || Array.isArray(x)));
    }
    // A route does not break it either (the made-up climb in the middle of the ride).
    const out = await runEngine(REPO, ride, {...opts, core: 'turns', route: ROUTE, segments: []});
    assert.equal(out.pul.length, opts.N);
    // The live terrain and the hill end run on the repository's own engine, with the route's hill ahead.
    const live = await runEngine(REPO, ride, {...opts, core: 'turns', route: ROUTE, segments: [], terrainMode: 'live', hillEnd: true});
    assert.equal(live.pul.length, opts.N);
    assert.ok(live.pul.every(x => Number.isInteger(x) && x >= 0 && x <= 5));
    // And the score runs on it, with the new figures.
    const ref = buildReference(engineInput().input);
    const sc = score(ref, out, {me: ref.selfPos[0]});
    assert.ok(Array.isArray(sc.hillDisp) && typeof sc.dispOffHill === 'number' && typeof sc.belowLong === 'number');
});


test('runEngine: recorded climbs are the terrain; a route file builds the index when none is recorded', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    const terrains = () => stubs.turns.calls.map(c => c.terrain);
    // Neither: the live grade (undefined).
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    assert.ok(terrains().every(t => t === undefined));
    assert.equal(stubs.terrain.builds.length, 0);
    // A route: the index is built once, from the event's laps and end; its items are the terrain.
    resetTurnsStubs(stubs);
    const segs = [{id: 7, type: 'kom'}];
    await runEngine(STUB_TURNS, ride, {...opts, route: ROUTE, segments: segs});
    assert.equal(stubs.terrain.builds.length, 1);
    assert.equal(stubs.terrain.builds[0].route, ROUTE);
    assert.deepEqual(stubs.terrain.builds[0].segments, segs);
    assert.deepEqual(stubs.terrain.builds[0].opts, {laps: 1, endM: ride.event.endDistance});
    assert.ok(terrains().every(t => t.hill?.tag === 'built' || t.hill === null), 'the stub index: a hill from 0 to 100 m');
    assert.equal(terrains()[0].hill.tag, 'built', 'a rider in the pen at 0 m is on it');
    assert.equal(terrains().at(-1).hill, null, 'and past 100 m off it');
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, {...opts, route: ROUTE});
    assert.deepEqual(stubs.terrain.builds[0].segments, [], 'no segments file: none');
    // Recorded climbs: from the tick that carries them, the last ones seen so far, over the route.
    resetTurnsStubs(stubs);
    const mk = tag => ({routeId: 1, laps: 1, endM: 5000, items: [{from: 0, to: 1e9, kind: 'climb', roller: false, tag}]});
    ride.ticks[50] = {...ride.ticks[50], climbs: mk('first')};
    ride.ticks[300] = {...ride.ticks[300], climbs: mk('second')};
    await runEngine(STUB_TURNS, ride, opts);
    let t = terrains();
    assert.equal(t[49], undefined, 'before the recorded index: the live grade');
    assert.equal(t[50].hill.tag, 'first');
    assert.equal(t[299].hill.tag, 'first');
    assert.equal(t[300].hill.tag, 'second');
    assert.equal(stubs.terrain.builds.length, 0, 'recorded climbs need no route');
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, {...opts, route: ROUTE});
    t = terrains();
    assert.equal(t[10].hill?.tag, 'built', 'the route until the recording has its own');
    assert.equal(t[49].hill, null, 'off the stub\'s hill by 112 m');
    assert.equal(t[50].hill.tag, 'first', 'the recorded one wins');
    assert.equal(stubs.terrain.builds.length, 1);
    resetTurnsStubs(stubs);
});


test('score: hillDisp per hill, dispOffHill, belowLong', () => {
    const N = 300;
    const turns = [{who: 1, start: 0, end: 299, kind: 'first'}];
    const hills = [{start: 20, end: 40}, {start: 200, end: 210}];
    const present = Array.from({length: 5}, (_, k) => new Array(N).fill(k ? 1 : 0));
    fill(present[2], 0, 210, 250);           // I am out of the group
    fill(present[4], 0, 150, 170);           // rider 4 is out of the group
    const ref = mkRef({N, n: 4, turns, present});
    ref.hills = hills;
    // Display episodes starting at 25 (on hill 1), 100 and 140 (60 s from a hill: near), 104, 138 and 271 (off).
    const disp = new Array(N).fill(0);
    for (const [a, b] of [[25, 30], [100, 100], [104, 104], [138, 138], [140, 142], [271, 273]]) {
        fill(disp, 1, a, b);
    }
    const below = Array.from({length: N}, () => null);
    const show = (k, a, b, skip = []) => {
        for (let s = a; s <= b; s++) {
            if (!skip.includes(s)) {
                (below[s] ??= []).push(k);
            }
        }
    };
    show(1, 130, 165, [150]);                // 35 s with a hole of one second: one long run
    show(3, 130, 150);                       // 20 s, then
    show(3, 153, 170);                       // a hole of two seconds: two short runs (as flick)
    show(4, 150, 200);                       // 51 s, of which 150..170 out of the group: 29 s only
    show(1, 210, 250);                       // I am not in the group
    show(3, 260, 295);                       // 35 s
    show(2, 130, 200);                       // me: never counted
    const out = mkOut(N, {disp, below: below.map(b => b ?? []).map((b, s) => (s < 120 ? null : b))});
    const sc = score(ref, out, {me: 2});
    assert.deepEqual(sc.hillDisp, [{start: 20, end: 40, dispS: 6}, {start: 200, end: 210, dispS: 0}]);
    assert.equal(sc.dispOffHill, 3, '104, 138 and 271; 100 and 140 are exactly 60 s from a hill, 25 is on one');
    assert.equal(sc.belowLong, 2, 'rider 1 at 130..165 and rider 3 at 260..295');
    // No hills in the reference (an older one, or a flat race): no hill figures, every display is off a hill.
    delete ref.hills;
    const flat = score(ref, out, {me: 2});
    assert.deepEqual(flat.hillDisp, []);
    assert.equal(flat.dispOffHill, 6);
});


test('run: --core, --filter, --route parsed; unknown options still fail', async () => {
    const stubs = await stubsOfTurns();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-test-'));
    try {
        const {input} = engineInput();
        const rec = path.join(root, 'a.jsonl');
        fs.writeFileSync(rec, M.makeRecording());
        const refFile = path.join(root, 'reference.json');
        fs.writeFileSync(refFile, JSON.stringify({...buildReference(input), t0: input.t0, planSig: 'P1TEST'}));
        const routeFile = path.join(root, 'route.json');
        fs.writeFileSync(routeFile, JSON.stringify(ROUTE));
        const segFile = path.join(root, 'segments.json');
        fs.writeFileSync(segFile, JSON.stringify([{id: 7, type: 'kom'}]));
        const go = async extra => {
            const lines = [];
            const code = await scoreRun([STUB_TURNS, refFile, rec, ...extra], {log: l => lines.push(l)});
            return {code, json: code === 0 ? JSON.parse(lines.join('\n')) : null, lines};
        };
        resetTurnsStubs(stubs);
        const plain = await go([]);
        assert.equal(plain.code, 0);
        assert.ok(stubs.turns.calls.every(c => c.filter === false), 'by default no filter');
        assert.ok(stubs.turns.status.every(o => !('provisional' in o)), 'by default the checkout runs its own provisional default');
        assert.equal(stubs.terrain.builds.length, 0);
        assert.ok(Array.isArray(plain.json.hillDisp), 'the new figures are printed');
        resetTurnsStubs(stubs);
        const all = await go(['--core', 'turns', '--filter', '--route', routeFile, '--segments', segFile, '--provisional']);
        assert.equal(all.code, 0);
        assert.ok(stubs.turns.status.length > 100 && stubs.turns.status.every(o => o.provisional === true));
        assert.ok('provS' in all.json && 'provRight' in all.json && 'provJump' in all.json, 'the provisional figures are printed');
        assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.filter === true));
        assert.deepEqual(stubs.terrain.builds[0].route, ROUTE);
        assert.deepEqual(stubs.terrain.builds[0].segments, [{id: 7, type: 'kom'}]);
        // --core rotation forces the old adapter: the stub has no rotation core of its own to run.
        await assert.rejects(go(['--core', 'rotation']));
        await assert.rejects(go(['--core', 'nope']), /--core needs rotation or turns/);
        await assert.rejects(go(['--core']), /--core needs/);
        await assert.rejects(go(['--route']), /--route needs a JSON file/);
        await assert.rejects(go(['--segments']), /--segments needs a JSON file/);
        await assert.rejects(go(['--nope']), /unknown option --nope/);
        const usage = await go(['--core', 'turns', 'extra']);
        assert.equal(usage.code, 2);
        assert.match(usage.lines.join('\n'), /--core rotation\|turns\] \[--filter\] \[--route/);
        assert.match(usage.lines.join('\n'), /\[--provisional \| --no-provisional\]/);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
        resetTurnsStubs(stubs);
    }
});



// ---- The finish (finish-rule review fixes, 27 Nov 2026) ----------------------------------------------------------

const LINE_M = M.SPEED / 3.6 * M.LINE_S;               // the made-up event's end (its endDistance)
// The made-up recording with my event subgroup on my rows, as Sauce records it, while I am more than `untilM`
// metres from the line (null: to the end), none after; `pen` [from, to] (tick indexes) leaves it out there too
// (a pen or a gap mid-race).
function withSubgroup(text, untilM, {pen = null} = {}) {
    return text.split('\n').map((l, k) => {
        if (!l) {
            return l;
        }
        const o = JSON.parse(l);
        for (const r of o.riders || []) {
            if (r.self && (untilM === null || LINE_M - r.eventDistance > untilM) && !(pen && k >= pen[0] && k <= pen[1])) {
                r.eventSubgroupId = 7;
            }
        }
        return JSON.stringify(o);
    }).join('\n');
}
const rideOf = text => analyse(text, {plans: P2}).ride;
// The index of the first tick at which I am within m metres of the line.
const tickWithin = (ride, m) => ride.ticks.findIndex(t => LINE_M - t.riders.find(r => r.self).eventDistance <= m);

test('eventEnd: the tick after my last row with a subgroup; a pen without one is no end; else det.finish going off while I ride', () => {
    const plain = M.makeRecording();
    const at8 = rideOf(withSubgroup(plain, 8, {pen: [5, 20]}));
    assert.equal(eventEnd(at8), tickWithin(at8, 8));
    assert.ok(eventEnd(at8) > 500);
    const at300 = rideOf(withSubgroup(plain, 300));
    assert.equal(eventEnd(at300), tickWithin(at300, 300));
    // To the end of the recording, and none at all with det.finish on to the end: never.
    assert.equal(eventEnd(rideOf(withSubgroup(plain, null))), Infinity);
    assert.equal(eventEnd(rideOf(plain)), Infinity);
    // No subgroups: an old version's finish mode going off at the line while I ride (afterLine).
    const after = rideOf(M.makeRecording({afterLine: true}));
    assert.equal(eventEnd(after), after.ticks.findIndex((t, i) => i > 0 && after.ticks[i - 1].det.finish && !t.det.finish));
    assert.equal(eventEnd(after), after.finish.index);
});

test('runEngine: from eventEnd on my entry has no event distance, as Sauce gives it; before, the distance to the end', async () => {
    const stubs = await stubsOfTurns();
    const {opts} = engineInput();
    const ride = rideOf(withSubgroup(M.makeRecording(), 300));
    const end = eventEnd(ride);
    resetTurnsStubs(stubs);
    await runEngine(STUB_TURNS, ride, opts);
    const mine = stubs.turns.calls.map(c => c.nearby.find(e => e.self));
    assert.equal(mine.length, ride.ticks.length);
    for (const [i, e] of mine.entries()) {
        const left = LINE_M - ride.ticks[i].riders.find(r => r.self).eventDistance;
        if (i < end) {
            assert.deepEqual([e.remainingType, e.remainingMetric, e.remaining], ['event', 'distance', left], `tick ${i}`);
        } else {
            assert.ok(!('remaining' in e) && !('remainingType' in e), `tick ${i}`);
        }
    }
    assert.ok(end < mine.length - 30);
    resetTurnsStubs(stubs);
});

test('runEngine: finishOpts reach turnsStep only when given as an object', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    stubs.turns.scoreFinish = true;
    await runEngine(STUB_TURNS, ride, {...opts, finishRule: 'score'});
    assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => !('finishOpts' in c)));
    stubs.turns.calls.length = 0;
    await runEngine(STUB_TURNS, ride, {...opts, finishRule: 'score', finishOpts: {FIN_FAR_M: 1500}});
    assert.ok(stubs.turns.calls.length > 100 && stubs.turns.calls.every(c => c.finishOpts?.FIN_FAR_M === 1500));
    for (const finishOpts of [null, undefined, 7, 'x']) {
        stubs.turns.calls.length = 0;
        await runEngine(STUB_TURNS, ride, {...opts, finishOpts});
        assert.ok(stubs.turns.calls.every(c => !('finishOpts' in c)), JSON.stringify(finishOpts));
    }
    resetTurnsStubs(stubs);
});

test('runEngine: --finish-opts that no finish score read give one line on stderr (fixed default, no finish score, the old adapter)', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    const lines = async (more, stub = {}) => {
        resetTurnsStubs(stubs);
        Object.assign(stubs.turns, stub);
        const got = [];
        await runEngine(STUB_TURNS, ride, {...opts, ...more, warn: l => got.push(l)});
        return got;
    };
    const FO = {finishOpts: {FIN_FAR_M: 1500}};
    // Used: --finish=score on a checkout with the score, or no flag where the checkout's default is 'score'.
    assert.deepEqual(await lines({finishRule: 'score', ...FO}, {scoreFinish: true}), []);
    assert.deepEqual(await lines(FO, {scoreFinish: true, scoreDefault: 'score'}), []);
    // Without finishOpts nothing is said, whatever the finish.
    assert.deepEqual(await lines({}, {scoreFinish: true}), []);
    assert.deepEqual(await lines({finishOpts: null}), []);
    // Not used: the checkout's default is 'fixed' and no --finish=score ...
    const fixed = await lines(FO, {scoreFinish: true, scoreDefault: 'fixed'});
    assert.equal(fixed.length, 1);
    assert.match(fixed[0], /^race ref score: --finish-opts not used: .*'fixed'.*--finish=score/);
    // ... or the checkout has no finish score at all (also with --finish=score).
    for (const more of [FO, {finishRule: 'score', ...FO}]) {
        const none = await lines(more, {scoreFinish: null});
        assert.equal(none.length, 1, JSON.stringify(more));
        assert.match(none[0], /^race ref score: --finish-opts not used: .*no finish score/);
    }
    // The old adapter (rotation.mjs: a checkout without turns.mjs) has none either.
    const old = [];
    await runEngine(STUB, ride, {...opts, ...FO, warn: l => old.push(l)});
    assert.equal(old.length, 1);
    assert.match(old[0], /^race ref score: --finish-opts not used: the old adapter/);
    resetTurnsStubs(stubs);
});

test('runEngine (this repository): \'score\' starts the finish where Sauce drops my event 8 m out, not 300 m out; \'fixed\' as before', async () => {
    const input = engineInput();
    const ref = buildReference(input.input);
    const me = {me: ref.selfPos[0]};
    const figs = async (text, finishRule) => {
        const out = await runEngine(REPO, rideOf(text), {...input.opts, finishRule});
        for (const key of ['fin', 'left', 'gap']) {
            assert.equal(out[key].length, input.opts.N, key);
        }
        const sc = score(ref, out, me);
        return [sc.finishStartS, sc.finishStartM, sc.gapEnd];
    };
    // Dora's critical gap at 1.3 km (12 s shown) is inside the last 2 km; nothing else warns there.
    const gapEnd = {critical: 12, other: 0};
    const plain = M.makeRecording();
    // The event distance to the line and past it: the line at <= 0 (the first second past it, -8.5 m).
    assert.deepEqual(await figs(withSubgroup(plain, null), 'score'), [471, -8.5, gapEnd]);
    // Dropped 8 m out: the finish at that tick (the line by the last known distance), 1 s earlier.
    const at8 = withSubgroup(plain, 8);
    const s8 = await figs(at8, 'score');
    assert.equal(s8[0], 470);
    assert.ok(s8[1] > 0 && s8[1] <= 8, `${s8[1]} m`);
    // Dropped 300 m out: no finish from the score (no distance to judge, no line).
    assert.deepEqual(await figs(withSubgroup(plain, 300), 'score'), [null, null, gapEnd]);
    // 'fixed': its 500 m latch is on before the event goes, whatever Sauce does then.
    for (const text of [plain, at8, withSubgroup(plain, 300)]) {
        assert.deepEqual(await figs(text, 'fixed'), [431, 493.5, gapEnd]);
    }
});

test('score: finishStartS, finishStartM (rounded to 0.1 m) and gapEnd (last GAP_END_M, by critical); null without the arrays', () => {
    const N = 100;
    const ref = mkRef({N, turns: T2});
    const left = Array.from({length: N}, (_, s) => 2600 - 30 * s);          // 2000 m at s 20, the line at s 86.7
    const gap = new Array(N).fill(0);
    fill(gap, 1, 10, 19);           // before the last 2 km: not counted
    fill(gap, 1, 20, 24);
    fill(gap, 2, 40, 42);
    fill(gap, 2, 95, 99);           // past the line, still in the grid: counted
    const fin = fill(new Array(N).fill(0), 1, 60, 99);
    const sc = score(ref, mkOut(N, {fin, left, gap}), {me: 1});
    assert.equal(GAP_END_M, 2000);
    assert.deepEqual([sc.finishStartS, sc.finishStartM, sc.gapEnd], [60, 800, {critical: 8, other: 5}]);    // 2000 m itself counts
    assert.equal(score(ref, mkOut(N, {fin, left: left.map(x => x + 0.04), gap}), {me: 1}).finishStartM, 800);
    assert.equal(score(ref, mkOut(N, {fin, left: left.map(x => x + 0.06), gap}), {me: 1}).finishStartM, 800.1);
    assert.deepEqual(score(ref, mkOut(N, {fin, left: left.map(x => x + 0.04), gap}), {me: 1}).gapEnd, {critical: 8, other: 4});
    // No finish, or no metres there: null; an old adapter's output (no fin, left, gap): all null.
    assert.deepEqual(score(ref, mkOut(N, {fin: new Array(N).fill(0), left, gap}), {me: 1}).finishStartS, null);
    assert.deepEqual(score(ref, mkOut(N, {fin, left: new Array(N).fill(null), gap}), {me: 1}).finishStartM, null);
    const old = score(ref, mkOut(N), {me: 1});
    assert.deepEqual([old.finishStartS, old.finishStartM, old.gapEnd], [null, null, null]);
});

test('score CLI: --finish-opts=<json> reaches turnsStep as finishOpts; unknown keys, non-numbers and --finish=fixed are errors', async () => {
    assert.deepEqual(FINISH_OPT_KEYS, ENGINE_FINISH_OPT_KEYS);
    const stubs = await stubsOfTurns();
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const argv = [STUB_TURNS, path.join(outDir, 'reference.json'), path.join(dir, 'a.jsonl'),
                      '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`];
        let warned = [];
        const callsFor = async (...flags) => {
            resetTurnsStubs(stubs);
            stubs.turns.scoreFinish = true;             // a checkout with the score, default 'fixed'
            warned = [];
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet, warn: l => warned.push(l)}), 0);
            assert.ok(stubs.turns.calls.length > 100, 'turnsStep was called');
            return stubs.turns.calls;
        };
        assert.ok((await callsFor('--finish=score')).every(c => !('finishOpts' in c)), 'no flag: no key at all');
        const all = Object.fromEntries(FINISH_OPT_KEYS.map((k, i) => [k, i + 1]));
        assert.ok((await callsFor('--finish=score', `--finish-opts=${JSON.stringify(all)}`)).every(c => c.finishRule === 'score' &&
            JSON.stringify(c.finishOpts) === JSON.stringify(all)));
        assert.deepEqual(warned, []);
        // Without --finish: the checkout's own rule gets them (it may be 'score'); this one's is 'fixed', so one line
        // on stderr says they were not used.
        assert.ok((await callsFor('--finish-opts={"FIN_FAR_M":1500}')).every(c => c.finishOpts.FIN_FAR_M === 1500 && !('finishRule' in c)));
        assert.equal(warned.length, 1);
        assert.match(warned[0], /--finish-opts not used: .*'fixed'/);
        for (const [bad, msg] of [['--finish-opts={"FIN_FAR":1500}', /--finish-opts: unknown key FIN_FAR \(allowed: FIN_SCORE, /],
                                  ['--finish-opts={"fin_far_m":1}', /unknown key fin_far_m/],
                                  ['--finish-opts={"FIN_FAR_M":"1500"}', /--finish-opts: FIN_FAR_M must be a number/],
                                  ['--finish-opts={"GAP_END_M":null}', /GAP_END_M must be a number/],
                                  ['--finish-opts=[1]', /--finish-opts needs a JSON object/],
                                  ['--finish-opts={nope', /--finish-opts needs a JSON object/],
                                  ['--finish-opts', /--finish-opts needs a JSON object/]]) {
            resetTurnsStubs(stubs);
            await assert.rejects(scoreRun([...argv, '--finish=score', bad], {log: quiet}), msg, bad);
        }
        await assert.rejects(scoreRun([...argv, '--finish=fixed', '--finish-opts={"FIN_FAR_M":1500}'], {log: quiet}),
                             /--finish-opts are the score's values: not with --finish=fixed/);
        const lines = [];
        assert.equal(await scoreRun([STUB_TURNS, 'x'], {log: l => lines.push(l)}), 2);
        assert.match(lines.join('\n'), /\[--finish=score\|fixed\] \[--finish-opts=<json>\]/);
    } finally {
        resetTurnsStubs(stubs);
        fs.rmSync(root, {recursive: true, force: true});
    }
});



// ---- Road groups: the replay's figures (road groups spec 2026-11-27, "Measurement after the build") --------------------

// The made-up recording with me falling `m` metres back from race second `from` to `to` (exclusive): the others are `m`
// further ahead of me (gapDistance), my own event distance is that much less. No Emil (his 400 m would be a group of his own).
function fallBack(text, from, to, m) {
    return text.split('\n').map(l => {
        if (!l) {
            return l;
        }
        const o = JSON.parse(l);
        const s = (o.ts - M.T0) / 1000 - M.PEN_S;
        if (s >= from && s < to) {
            for (const r of o.riders || []) {
                if (r.self) {
                    r.eventDistance -= m;
                    r.distance -= m;
                } else {
                    r.gapDistance -= m;
                }
            }
        }
        return JSON.stringify(o);
    }).join('\n');
}
// Five plan riders in the road groups' own shape: `g` the groups as ids, the time rider `time`.
const groupsState = (g, ref, timeId, extra = {}) => ({groups: g.map(ids => ({ids, ghost: []})), ref, timeId, outside: false, ahead: false,
                                                       me: null, done: false, finished: [], ...extra});

test('score: groupsMulti (seconds with several groups outside the hill windows +/- DISP_NEAR_HILL_S), refSwitches, outsideS; null without the arrays', () => {
    const N = 400;
    const ref = {...mkRef({N, turns: T2}), hills: [{start: 200, end: 219}]};      // the window and 60 s each side: 140 .. 279
    const grp = new Array(N).fill(1);
    fill(grp, 2, 50, 59);               // 10 s of two groups on the flat
    fill(grp, 2, 139, 139);             // 1 s, one before the window's lead
    fill(grp, 3, 140, 145);             // inside the lead: not counted
    fill(grp, 3, 200, 219);             // on the hill itself: not counted
    fill(grp, 2, 275, 279);             // inside the tail: not counted
    fill(grp, 2, 280, 284);             // 5 s beyond it
    const outside = fill(new Array(N).fill(0), 1, 200, 229);
    // The time rider: #3, then #4 for a while in the same group (a rotation), then #1 of a group the old one is not in.
    const timeP = new Array(N).fill(3);
    fill(timeP, 4, 20, 99);
    fill(timeP, 1, 300, 399);
    const groups = timeP.map((p, s) => ({g: s < 300 ? [[1, 2, 3, 4]] : [[1, 2], [3, 4]], ref: 0, time: [p], out: false, ahead: false, done: false}));
    const sc = score(ref, mkOut(N, {grp, outside, refN: new Array(N).fill(4), timeP, groups}), {me: 2});
    assert.equal(sc.groupsMulti, 16);
    assert.equal(sc.outsideS, 30);
    // The time rider changes at 20 and 100 inside the one group (a rotation: no switch), at 300 to #1 of a reference group
    // that does not hold #3 (the one before) any more: one switch.
    assert.equal(sc.refSwitches, 1);
    // A time rider who vanishes (0) and returns is no switch of its own. refSwitches compares each second with the one
    // before only, so a hole hides a switch across it too: one who comes back as another after a hole is not counted.
    const gone = new Array(N).fill(3);
    fill(gone, 0, 50, 59);
    assert.equal(score(ref, mkOut(N, {grp, outside, timeP: gone, groups: groups.map(g => ({...g, g: [[1, 2, 3, 4]]}))}), {me: 2}).refSwitches, 0);
    // An old adapter (none of the arrays), or a checkout without road groups (null arrays): all three null.
    for (const out of [mkOut(N), mkOut(N, {grp: null, outside: null, refN: null, timeP: null, groups: null})]) {
        const old = score(ref, out, {me: 2});
        assert.deepEqual([old.groupsMulti, old.refSwitches, old.outsideS], [null, null, null]);
    }
});


test('runEngine: the new adapter passes Sauce\'s gap, builds the group arrays from st.groups (plan positions, riders outside the plan left out), null without road groups', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    // Sauce's per-rider gap in seconds, as the recorded row holds it, reaches turnsStep's nearby as `gap`.
    ride.ticks[200].riders.forEach((x, i) => {
        x.gap = 3 * i - 4;
    });
    resetTurnsStubs(stubs);
    const none = await runEngine(STUB_TURNS, ride, opts);
    const near = stubs.turns.calls[200].nearby;
    assert.deepEqual(near.map(e => e.gap), ride.ticks[200].riders.map(x => x.gap), 'top-level gap, not in state');
    assert.ok(near.every(e => !('gap' in e.state)));
    // A checkout whose state has no groups: the five arrays are null (the three figures then are too).
    for (const key of ['grp', 'outside', 'refN', 'timeP', 'groups']) {
        assert.equal(none[key], null, key);
    }
    // With groups: ids 9000001 .. 9000005 are plan positions 1..5; a stranger (not in the plan) is left out everywhere.
    const IDS5 = ['9000001', '9000002', '9000003', '9000004', '9000005'];
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 1, groups: n => n < 250 ? groupsState([[IDS5[0], 'stranger', IDS5[1], IDS5[2]], [IDS5[3]]], 0, IDS5[2]) :
                                    groupsState([[IDS5[0], IDS5[1]], [IDS5[2], IDS5[3]], [IDS5[4]]], 1, IDS5[3], {outside: true, ahead: true})});
    const out = await runEngine(STUB_TURNS, ride, opts);
    for (const key of ['grp', 'outside', 'refN', 'timeP', 'groups']) {
        assert.equal(out[key].length, opts.N, key);
    }
    const s0 = Math.round((ride.ticks[100].ts - opts.t0) / 1000);
    const s1 = Math.round((ride.ticks[400].ts - opts.t0) / 1000);
    assert.deepEqual([out.grp[s0], out.outside[s0], out.refN[s0], out.timeP[s0]], [2, 0, 3, 3], 'the stranger is no plan rider: not counted in refN');
    assert.deepEqual(out.groups[s0], {g: [[1, 2, 3], [4]], ref: 0, time: [3], out: false, ahead: false, done: false}, 'positions; the stranger is left out');
    assert.deepEqual([out.grp[s1], out.outside[s1], out.refN[s1], out.timeP[s1]], [3, 1, 2, 4]);
    assert.deepEqual(out.groups[s1], {g: [[1, 2], [3, 4], [5]], ref: 1, time: [4], out: true, ahead: true, done: false});
    // `below` is still the plan riders (not me) outside the turn state's present list; here: the reference group of the
    // checkout's own present list, as before.
    assert.deepEqual(out.below[s0], [4, 5], 'below is what the engine\'s present list leaves out');
    resetTurnsStubs(stubs);
});


test('runEngine: gapStep gets the flags of the checkout\'s own gapGate when it has one (never a third copy of the rule), else today\'s inline ones', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-gate-'));
    try {
        fs.cpSync(STUB_TURNS, tmp, {recursive: true});
        const gapsFile = `${tmp}/pages/src/engine/gaps.mjs`;
        fs.appendFileSync(gapsFile, `
export const gate = {calls: []};
export function gapGate(rot, args) {
    gate.calls.push({rot, args});
    return {active: 'from-gate', quiet: 'q', onlyCritical: 'oc'};
}
`);
        const {ride, opts} = engineInput();
        const turnsStub = (await import(`${tmp}/pages/src/engine/turns.mjs`)).stub;
        const gapsMod = await import(`${tmp}/pages/src/engine/gaps.mjs`);
        turnsStub.groups = groupsState([['9000001', '9000002']], 0, '9000002', {outside: true});
        await runEngine(tmp, ride, opts);
        assert.ok(gapsMod.stub.calls.length > 100 && gapsMod.gate.calls.length === gapsMod.stub.calls.length);
        assert.ok(gapsMod.stub.calls.every(c => c.active === 'from-gate' && c.quiet === 'q' && c.onlyCritical === 'oc'), 'its three flags, as given');
        const {rot, args} = gapsMod.gate.calls[200];
        assert.equal(rot.groups.outside, true, 'it gets the turn state of this step');
        assert.deepEqual(args, {live: true, planned: true, muted: false});
        // The checkouts without gapGate (the stub the other tests use) keep the inline rule: the existing tests above pin it.
        const stubs = await stubsOfTurns();
        resetTurnsStubs(stubs);
        await runEngine(STUB_TURNS, ride, opts);
        assert.ok(stubs.gaps.calls.every(c => c.active === true));
        resetTurnsStubs(stubs);
    } finally {
        fs.rmSync(tmp, {recursive: true, force: true});
    }
});


test('runEngine (this repository): I fall 300 m back for 60 s: outsideS and groupsMulti 25 s or more, no switch of the reference group; the old adapter gives null', async () => {
    const {opts} = engineInput();
    const ref = buildReference(engineInput().input);
    const me = {me: ref.selfPos[0]};
    const ride = rideOf(fallBack(M.makeRecording({stripE: true}), 100, 160, 300));
    // The reference group is the time rider's: the 3rd of the riders in road order (the plan's minimum 3 of the 4 who ride).
    const plan = {...ride.planAt(ride.ticks.length - 1), minimumFinishers: 3};
    const out = await runEngine(REPO, ride, {...opts, plan});
    for (const key of ['grp', 'outside', 'refN', 'timeP', 'groups']) {
        assert.equal(out[key].length, opts.N, key);
    }
    const sc = score(ref, out, me);
    // 30 s of hold after the fall, then outside until I am back (60 s after the fall: the hold of the others' side is none).
    assert.ok(sc.outsideS >= 25 && sc.outsideS <= 40, `outsideS ${sc.outsideS}`);
    assert.ok(sc.groupsMulti >= 25 && sc.groupsMulti <= 40, `groupsMulti ${sc.groupsMulti}`);
    assert.equal(sc.refSwitches, 0, 'the time rider rotates with the pulls but the reference group stays the one of the others');
    assert.ok(new Set(out.timeP.filter(x => x)).size > 1, 'the time rider himself does change with the rotating line: the figure is no plain count of that');
    assert.ok(out.outside.every((x, s) => !x || (s >= 100 && s < 175)), 'outside only in and just after the fall');
    const mid = out.outside.indexOf(1) + 5;
    assert.deepEqual([out.grp[mid], out.refN[mid], out.groups[mid].out, out.groups[mid].ahead], [2, 3, true, false], 'two groups, three in the reference one, I am behind');
    assert.ok(out.groups[mid].g[1].length === 1 && out.groups[mid].g[1][0] === me.me, 'my group is me alone, as plan position');
    // An orderly ride: one group, no outside second, no switch.
    const orderly = await runEngine(REPO, rideOf(M.makeRecording({stripE: true})), {...opts, plan});
    const o2 = score(ref, orderly, me);
    assert.deepEqual([o2.groupsMulti, o2.refSwitches, o2.outsideS], [0, 0, 0]);
    // The old adapter: null.
    const old = score(ref, await runEngine(REPO, ride, {...opts, plan, core: 'rotation'}), me);
    assert.deepEqual([old.groupsMulti, old.refSwitches, old.outsideS], [null, null, null]);
});


// ---- Signal architecture: the gap and drop figures, the line per second (28 Nov 2026) ---------------------------------

test('score: gapAll counts the seconds of early, full and critical warnings; dropLag the seconds from a known drop to the first warning on that rider', () => {
    const N = 120;
    const ref = mkRef({N, turns: T2});
    const gv = new Array(N).fill(null);
    const set = (from, to, v) => {
        for (let s = from; s <= to; s++) {
            gv[s] = {...v};
        }
    };
    set(10, 14, {lv: 'early', c: false, p: 2, m: 12});          // a warning on #2 from the first second of his drop
    set(15, 19, {lv: 'full', c: true, p: 2, m: 25});
    set(25, 29, {lv: 'early', c: true, p: 5, m: 14});           // another rider: no help for #3 (drop at 20)
    set(30, 31, {lv: 'full', c: false, p: 3, m: 30});           // #3: 10 s after his drop
    set(80, 80, {lv: 'early', c: false, p: 4, m: 11});          // #4, drop at 50: 30 s, as late as a warning counts
    set(110, 111, {lv: 'early', c: false, p: 6, m: 11});        // #6, drop at 70: 40 s, missed
    set(5, 5, {lv: 'early', c: false, p: 7, m: 11});            // #7, drop at 60: a warning before the drop does not count
    const drops = [{s: 10, p: 2}, {s: 20, p: 3}, {s: 50, p: 4}, {s: 70, p: 6}, {s: 60, p: 7}];
    const sc = score(ref, mkOut(N, {gv, drops}), {me: 1});
    // early: 5 (10-14) + 5 (25-29) + 1 + 2 + 1 = 14; full: 5 + 2 = 7; critical: 5 + 5 = 10
    assert.deepEqual(sc.gapAll, {early: 14, full: 7, crit: 10});
    // Lags 0, 10, 30 of three; two missed. median = the middle of the sorted lags, p90 = the one at floor(0.9 n).
    assert.deepEqual(sc.dropLag, {n: 5, med: 10, p90: 30, missed: 2});
    // Without the drops: gapAll only; without the warnings: neither; none known: n 0 and no median.
    assert.deepEqual(score(ref, mkOut(N, {gv}), {me: 1}).gapAll, {early: 14, full: 7, crit: 10});
    assert.equal(score(ref, mkOut(N, {gv}), {me: 1}).dropLag, null);
    const noGv = score(ref, mkOut(N, {drops}), {me: 1});
    assert.deepEqual([noGv.gapAll, noGv.dropLag], [null, null]);
    assert.deepEqual(score(ref, mkOut(N, {gv, drops: []}), {me: 1}).dropLag, {n: 0, med: null, p90: null, missed: 0});
    assert.deepEqual(score(ref, mkOut(N, {gv, drops: [{s: 50, p: 6}]}), {me: 1}).dropLag, {n: 1, med: null, p90: null, missed: 1});
    // An output with null arrays (a checkout without gapView) is the same as none; an old adapter's output has neither key.
    const nulls = score(ref, mkOut(N, {gv: null, drops: []}), {me: 1});
    assert.deepEqual([nulls.gapAll, nulls.dropLag], [null, null]);
    const old = score(ref, mkOut(N), {me: 1});
    assert.deepEqual([old.gapAll, old.dropLag], [null, null]);
    // A gv longer than the grid counts only the grid's seconds.
    assert.deepEqual(score(ref, mkOut(N, {gv: [...gv, ...new Array(10).fill({lv: 'full', c: true, p: 2, m: 20})]}), {me: 1}).gapAll,
                     {early: 14, full: 7, crit: 10});
});

// The made-up recording with Dora (last in the line until s 30) `off` metres further back and her draft `draft` W in
// each of the listed seconds [from, to) after the roll-off: edits [from, to, off, draft].
function moveDora(text, edits) {
    return text.split('\n').map(l => {
        if (!l) {
            return l;
        }
        const o = JSON.parse(l);
        const s = (o.ts - M.T0) / 1000 - M.PEN_S;
        for (const [from, to, off, draft] of edits) {
            if (s >= from && s < to) {
                const d = o.riders.find(r => r.id === M.IDS.dora);
                d.gapDistance += off;
                d.draft = draft;
            }
        }
        return JSON.stringify(o);
    }).join('\n');
}
const PLAN_POS = {alma: 1, bert: 2, cleo: 3, dora: 4};      // PLAN2's order
const rollS = (opts, s) => Math.round((M.T0 + (M.PEN_S + s) * 1000 - opts.t0) / 1000);

test('runEngine (this repository): the made-up ride\'s one real drop (Dora 15 m back, no draft) is the one known drop, and the windows warned within 30 s', async () => {
    const {opts, input} = engineInput();
    const ref = buildReference(input);
    const out = await runEngine(REPO, rideOf(M.makeRecording({stripE: true})), opts);
    assert.deepEqual(out.drops, [{s: rollS(opts, M.GAP_AT_S), p: PLAN_POS.dora}],
                     'the 14 m back at +125 s in full draft is no drop; the one at +362 s starts at its first second');
    for (const key of ['gv', 'line']) {
        assert.equal(out[key].length, opts.N, key);
    }
    const shown = out.gv.filter(x => x);
    assert.ok(shown.length > 0, 'a warning was shown');
    assert.ok(shown.every(x => (x.lv === 'early' || x.lv === 'full') && typeof x.c === 'boolean' && Number.isInteger(x.p) && x.m > 0), JSON.stringify(shown[0]));
    assert.ok(shown.some(x => x.p === PLAN_POS.dora && x.c === true), 'the warning on Dora, critical');
    const sc = score(ref, out, {me: ref.selfPos[0]});
    assert.equal(sc.dropLag.n, 1);
    assert.equal(sc.dropLag.missed, 0);
    assert.ok(sc.dropLag.med >= 0 && sc.dropLag.med <= 30, `lag ${sc.dropLag.med}`);
    assert.equal(sc.dropLag.p90, sc.dropLag.med);
    // Early + full seconds are the seconds with a warning; the critical ones are among them.
    assert.equal(sc.gapAll.early + sc.gapAll.full, shown.length);
    assert.ok(sc.gapAll.crit > 0 && sc.gapAll.crit <= shown.length);
    // The windows' gap flag of the same output (0 none) is on in the seconds of gv, the figure of the finish unchanged.
    assert.ok(out.gap.every((g, s) => (g > 0) === !!out.gv[s]));
    // The line per second: plan positions, as the turn state's hanging (this commit: the same set; Task 7 compares two runs).
    assert.deepEqual(out.line, out.hang);
    assert.ok(out.line.every(x => Array.isArray(x)));
});

test('runEngine (this repository): a known drop is 10 m or more behind the rider ahead with no more than 60 W of draft, 2 s in a row; one per rider until the gap is under 6 m', async () => {
    const {opts} = engineInput();
    const base = M.makeRecording({stripE: true});
    const dropsOf = async edits => (await runEngine(REPO, rideOf(moveDora(base, edits)), opts)).drops
        .filter(d => d.s < rollS(opts, 300));        // the ride's own drop at +362 s is not under test here
    const at = (s, p = PLAN_POS.dora) => ({s: rollS(opts, s), p});
    // Dora is 2 m behind the rider ahead; `off` more makes the gap 2 + off.
    assert.deepEqual(await dropsOf([[5, 7, 8.5, 0]]), [at(5)], '10.5 m, no draft, 2 s: the drop starts at the first of them');
    assert.deepEqual(await dropsOf([[5, 6, 8.5, 0]]), [], '1 s is not enough');
    assert.deepEqual(await dropsOf([[5, 6, 8.5, 0], [7, 8, 8.5, 0]]), [], 'two seconds that are not in a row');
    assert.deepEqual(await dropsOf([[5, 7, 7.5, 0]]), [], '9.5 m is not 10');
    assert.deepEqual(await dropsOf([[5, 7, 12, 61]]), [], '61 W of draft: someone in between');
    assert.deepEqual(await dropsOf([[5, 7, 12, 60]]), [at(5)], '60 W counts');
    assert.deepEqual(await dropsOf([[5, 6, 12, 0], [6, 7, 12, 110]]), [], 'the second second has draft');
    // Without a draft value the drop is not known.
    const noDraft = moveDora(base, [[5, 8, 12, 0]]).split('\n').map(l => {
        const o = l ? JSON.parse(l) : null;
        if (o && (o.ts - M.T0) / 1000 - M.PEN_S >= 5 && (o.ts - M.T0) / 1000 - M.PEN_S < 8) {
            delete o.riders.find(r => r.id === M.IDS.dora).draft;
        }
        return o ? JSON.stringify(o) : l;
    }).join('\n');
    assert.deepEqual((await runEngine(REPO, rideOf(noDraft), opts)).drops.filter(d => d.s < rollS(opts, 300)), []);
    // One drop per rider while he stays 6 m or more behind, however the gap and draft go meanwhile ...
    assert.deepEqual(await dropsOf([[5, 15, 10, 0]]), [at(5)], 'ten seconds of it are one drop');
    assert.deepEqual(await dropsOf([[5, 9, 10, 0], [9, 12, 6, 0], [12, 16, 10, 0]]), [at(5)], '8 m is not yet back');
    assert.deepEqual(await dropsOf([[5, 9, 10, 0], [9, 12, 6, 110], [12, 16, 10, 0]]), [at(5)], 'back in a draft but not under 6 m');
    // ... and the next one after he was under 6 m again (here 5 m back).
    assert.deepEqual(await dropsOf([[5, 9, 10, 0], [9, 12, 3, 100], [12, 16, 10, 0]]), [at(5), at(12)]);
    // A drop at 5 s and the ride's own at +362 s are two drops, both Dora's (the ride's own is hers too): a drop much
    // later is a new one once she was back under 6 m in between.
    assert.deepEqual((await runEngine(REPO, rideOf(moveDora(base, [[5, 7, 8.5, 0]])), opts)).drops,
                     [at(5), at(362)], 'with the ride\'s own at +362 s');
});

test('runEngine: old checkouts give no gv or line, the old adapter nothing of the new outputs; their figures are null and the old ones as before', async () => {
    const {ride, opts, input} = engineInput();
    const ref = buildReference(input);
    const me = {me: ref.selfPos[0]};
    const stubs = await stubsOfTurns();
    resetTurnsStubs(stubs);
    // A turns checkout without gapView, sensors and inline (the stub): the arrays are null, the known drops still come from the rows.
    const stub = await runEngine(STUB_TURNS, ride, opts);
    assert.equal(stub.gv, null);
    assert.equal(stub.line, null);
    assert.ok(Array.isArray(stub.drops));
    const sc = score(ref, stub, me);
    assert.deepEqual([sc.gapAll, sc.dropLag], [null, null]);
    // The rotation core (a checkout without turns.mjs, and this repository's forced to it) has none of the keys.
    const {stub: rot} = await import('./fixtures/race-ref/stub-engine/pages/src/engine/rotation.mjs');
    Object.assign(rot, STUB_QUIET);
    for (const out of [await runEngine(STUB, ride, opts), await runEngine(REPO, ride, {...opts, core: 'rotation'})]) {
        for (const key of ['gv', 'line', 'drops']) {
            assert.equal(key in out, false, key);
        }
        const o = score(ref, out, me);
        assert.deepEqual([o.gapAll, o.dropLag], [null, null]);
        assert.equal(o.gapEnd, null);
    }
    resetTurnsStubs(stubs);
});


// ---- The engine pipeline (spec 2026-11-28-paceline-analyser-design.md, Part 0): the runner calls pipelineStep ------

test('runEngine: the pipeline gives the same out as the hand adapter', async () => {
    const {ride, opts} = engineInput();
    for (const extra of [{}, {signals: false}, {finishRule: 'fixed'}, {finishOpts: {FIN_FAR_M: 1500}},
                         {terrainMode: 'profile', hillEnd: false}, {filter: true, signals: false}]) {
        const o = {...opts, ...extra};
        assert.deepEqual(await runEngine(REPO, ride, o), await runEngine(REPO, ride, {...o, hand: true}),
                         JSON.stringify(extra));
    }
});


// The made-up recording with my own rows gone for `n` race seconds from `fromS` (the others keep coming).
function withoutMyRows(text, fromS, n) {
    return text.split('\n').map((l, k) => {
        if (!l || k === 0) {
            return l;
        }
        const tick = JSON.parse(l);
        const s = Math.round((tick.ts - M.T0) / 1000) - M.PEN_S;
        return s >= fromS && s < fromS + n ? JSON.stringify({...tick, riders: tick.riders.filter(x => x.self !== true)}) : l;
    }).join('\n');
}


test('runEngine: the pipeline keeps my own power 10 s across a hole in my rows, as the hand adapter', async () => {
    // My rows go for 7 s just before my pull at +150 s: 8 s between two of my samples, over the mod's 5 s
    // (POWER_KEEP_MS) but under the runner's KEEP_MS (10 s), so my samples from before the hole are kept. The hand
    // adapter feeds my power with KEEP_MS; the pipeline stepper must pass the same keep time (with 5 s this differs).
    const {opts} = engineInput();
    const text = withoutMyRows(M.makeRecording(), 145, 7);
    const {ride} = analyse(text, {plans: P2});
    const gone = ride.ticks.filter(tk => !tk.riders.some(x => x.self === true) && tk.riders.length > 0);
    assert.equal(gone.length, 7, 'seven ticks without my row, the others in them');
    const out = await runEngine(REPO, ride, opts);
    assert.deepEqual(out, await runEngine(REPO, ride, {...opts, hand: true}));
    // The hole is seen by the engine at all: the out differs from the whole recording's.
    assert.notDeepEqual(out, await runEngine(REPO, engineInput().ride, opts));
});


test('runEngine: a gap warning that throws in the pipeline ends the run with its error', async () => {
    // A checkout whose pipeline.mjs is this repository's, with the gap state of the step before throwing on its first
    // read at the 200th step (the gap warning is active from about the 100th on the made-up recording), a good state
    // after it: the pipeline keeps it and goes on (sideError, as in the mod), the runner throws the error rather than
    // score the rest of the ride on a frozen warning.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-sideerror-'));
    try {
        const eng = path.join(root, 'pages', 'src', 'engine');
        fs.mkdirSync(eng, {recursive: true});
        const href = f => pathToFileURL(path.join(REPO, 'pages', 'src', 'engine', `${f}.mjs`)).href;
        for (const f of ['rotation', 'turns', 'gaps', 'terrain', 'sensors']) {
            fs.writeFileSync(path.join(eng, `${f}.mjs`), `export * from '${href(f)}';\n`);
        }
        fs.writeFileSync(path.join(eng, 'pipeline.mjs'),
            `import * as P from '${href('pipeline')}';\n` +
            'export const initialPipeline = P.initialPipeline;\n' +
            'let n = 0;\n' +
            'let thrown = false;\n' +
            'const once = g => new Proxy(g, {get(t, k, r) {\n' +
            '    if (!thrown) { thrown = true; throw new Error(\'broken gap state\'); }\n' +
            '    return Reflect.get(t, k, r);\n' +
            '}});\n' +
            'export function pipelineStep(p, a) {\n' +
            '    n += 1;\n' +
            '    return P.pipelineStep(n === 200 ? {...p, gaps: once(p.gaps)} : p, a);\n' +
            '}\n');
        const {ride, opts} = engineInput();
        await assert.rejects(runEngine(root, ride, opts), /broken gap state/);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('stepperOf: the repository gets the pipeline, --hand and old checkouts the hand adapter', () => {
    assert.equal(stepperOf(REPO), 'pipeline');
    assert.equal(stepperOf(REPO, {hand: true}), 'hand');
    assert.equal(stepperOf(STUB_TURNS), 'hand', 'the stub has no pipeline.mjs');
});


test('runEngine: a checkout with pipeline.mjs is stepped through its pipelineStep, once a tick; --hand never calls it', async () => {
    // A checkout whose engine files are this repository's, its pipeline.mjs counting the steps.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-pipeline-'));
    try {
        const eng = path.join(root, 'pages', 'src', 'engine');
        fs.mkdirSync(eng, {recursive: true});
        const href = f => pathToFileURL(path.join(REPO, 'pages', 'src', 'engine', `${f}.mjs`)).href;
        for (const f of ['rotation', 'turns', 'gaps', 'terrain', 'sensors']) {
            fs.writeFileSync(path.join(eng, `${f}.mjs`), `export * from '${href(f)}';\n`);
        }
        fs.writeFileSync(path.join(eng, 'pipeline.mjs'),
            `import * as P from '${href('pipeline')}';\n` +
            'export const initialPipeline = P.initialPipeline;\n' +
            'export function pipelineStep(p, a) {\n' +
            '    globalThis.racerefPipelineSteps = (globalThis.racerefPipelineSteps ?? 0) + 1;\n' +
            '    return P.pipelineStep(p, a);\n' +
            '}\n');
        const {ride, opts} = engineInput();
        globalThis.racerefPipelineSteps = 0;
        const viaPipeline = await runEngine(root, ride, opts);
        assert.equal(globalThis.racerefPipelineSteps, ride.ticks.length);
        globalThis.racerefPipelineSteps = 0;
        const viaHand = await runEngine(root, ride, {...opts, hand: true});
        assert.equal(globalThis.racerefPipelineSteps, 0);
        assert.deepEqual(viaPipeline, viaHand);
        assert.deepEqual(viaPipeline, await runEngine(REPO, ride, opts));
    } finally {
        delete globalThis.racerefPipelineSteps;
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('runEngine: a checkout without pipeline.mjs runs the hand adapter', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    Object.assign(stubs.turns, {puller: 1, hanging: [2]});
    const auto = await runEngine(STUB_TURNS, ride, opts);
    assert.ok(stubs.turns.calls.length > 100, 'the stub was stepped');
    assert.deepEqual(auto, await runEngine(STUB_TURNS, ride, {...opts, hand: true}));
    resetTurnsStubs(stubs);
});


test('score: --out-json writes runEngine\'s out', async () => {
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const refFile = path.join(outDir, 'reference.json');
        const file = path.join(root, 'out.json');
        const lines = [];
        const code = await scoreRun([REPO, refFile, path.join(dir, 'a.jsonl'), '--plan',
                                     `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`, '--out-json', file],
                                    {log: l => lines.push(l)});
        assert.equal(code, 0);
        assert.equal(typeof JSON.parse(lines.join('\n')).pullerRest, 'number', 'the score is printed too');
        const out = JSON.parse(fs.readFileSync(file, 'utf8'));
        const ref = JSON.parse(fs.readFileSync(refFile, 'utf8'));
        assert.equal(out.pul.length, ref.N);
        // runEngine's out, in process (as the score CLI test above builds it).
        const {ride} = analyse(M.makeRecording(), {plans: P2});
        const plan = ride.plans.get(ref.planSig);
        const pos = Object.fromEntries(plan.riders.map((r, i) => [String(r.id), i + 1]));
        assert.deepEqual(out, JSON.parse(JSON.stringify(await runEngine(REPO, ride, {N: ref.N, t0: ref.t0, pos, plan}))));
        await assert.rejects(scoreRun([REPO, refFile, path.join(dir, 'a.jsonl'), '--out-json'], {log: quiet}), /--out-json/);
        // A flag in its place is no file.
        await assert.rejects(scoreRun([REPO, refFile, path.join(dir, 'a.jsonl'), '--out-json', '--hand'], {log: quiet}),
                             /--out-json needs a file/);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


// ---- Engine settings (params.mjs): one tree per run, through runEngine and the score CLI ---------------------------

// A checkout whose engine files are this repository's, its pipeline.mjs counting the steps (globalThis.racerefParamSteps).
// `withParams` false: a checkout with the pipeline but without params.mjs (as next at d31afac). `marker` false: one that
// has params.mjs but whose pipeline.mjs does not export PIPELINE_PARAMS (a commit between params.mjs and the wiring).
// `withChange` false: its params.mjs resolves no `change` module, as every engine before the change score (3 Dec 2026).
function countingCheckout(fn, {withParams = true, marker = true, withChange = true} = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'race-ref-params-'));
    const eng = path.join(root, 'pages', 'src', 'engine');
    fs.mkdirSync(eng, {recursive: true});
    const href = f => pathToFileURL(path.join(REPO, 'pages', 'src', 'engine', `${f}.mjs`)).href;
    for (const f of ['rotation', 'turns', 'gaps', 'terrain', 'sensors', ...(withParams ? ['params'] : [])]) {
        fs.writeFileSync(path.join(eng, `${f}.mjs`), `export * from '${href(f)}';\n`);
    }
    if (withParams && !withChange) {
        fs.writeFileSync(path.join(eng, 'params.mjs'),
            `import * as P from '${href('params')}';\n` +
            `export * from '${href('params')}';\n` +
            'export function resolveParams(tree) {\n' +
            '    const {change, ...rest} = P.resolveParams(tree);\n' +
            '    return rest;\n' +
            '}\n');
    }
    fs.writeFileSync(path.join(eng, 'pipeline.mjs'),
        `import * as P from '${href('pipeline')}';\n` +
        'export const initialPipeline = P.initialPipeline;\n' +
        (marker ? 'export const PIPELINE_PARAMS = P.PIPELINE_PARAMS;\n' : '') +
        'export function pipelineStep(p, a) {\n' +
        '    globalThis.racerefParamSteps = (globalThis.racerefParamSteps ?? 0) + 1;\n' +
        '    return P.pipelineStep(p, a);\n' +
        '}\n');
    globalThis.racerefParamSteps = 0;
    return Promise.resolve(fn(root)).finally(() => {
        delete globalThis.racerefParamSteps;
        fs.rmSync(root, {recursive: true, force: true});
    });
}


test('runEngine: params change out', async () => {
    const {ride, opts} = engineInput();
    const none = await runEngine(REPO, ride, opts);
    const gaps = await runEngine(REPO, ride, {...opts, params: {gaps: {GAP_ON_M: 30}}});
    const full = o => o.gv.filter(g => g?.lv === 'full').length;
    assert.ok(full(none) > 0, 'the made-up ride has full gap warnings (its gaps are 16 to 17 m)');
    // GAP_ON_M 30: no gap is full any more; the early ones stay, so out.gap (any warning) is the same.
    assert.equal(full(gaps), 0, 'the gap warning follows the run\'s GAP_ON_M');
    assert.notDeepEqual(gaps.gv, none.gv);
    assert.deepEqual(gaps.pul, none.pul, 'the clocks never read the gap warning');
    // The shown warning (gapView) reads the same settings as the step: with GAP_OFF_M 18 it shows none of the 16 to
    // 17 m gaps (a gapView on the defaults would still show those the step keeps).
    const off = await runEngine(REPO, ride, {...opts, params: {gaps: {GAP_OFF_M: 18}}});
    assert.ok(off.gv.every(g => g === null || g.m >= 18), 'gv follows the run\'s GAP_OFF_M');
    assert.ok(none.gap.some(v => v > 0) && off.gap.every(v => v === 0), 'out.gap follows it too');
    // None given, or an empty tree: the same out as no params at all.
    assert.deepEqual(await runEngine(REPO, ride, {...opts, params: {}}), none);
    assert.deepEqual(await runEngine(REPO, ride, {...opts, params: null}), none);
    // The main chain gets its part too.
    assert.notDeepEqual((await runEngine(REPO, ride, {...opts, params: {line: {LINE_ON_M: 30}}})).hang, none.hang);
});


test('runEngine: params on a checkout without params.mjs is an error', async () => {
    const stubs = await stubsOfTurns();
    const {ride, opts} = engineInput();
    resetTurnsStubs(stubs);
    const NO_PARAMS = /has no pages\/src\/engine\/params\.mjs/;
    for (const params of [{gaps: {GAP_ON_M: 12}}, {gaps: {}}]) {
        await assert.rejects(runEngine(STUB_TURNS, ride, {...opts, params}), NO_PARAMS, JSON.stringify(params));
        assert.equal(stubs.turns.calls.length, 0, 'refused before the first tick');
    }
    // A checkout with the engine pipeline but before engine settings (next at d31afac) refuses them too.
    await countingCheckout(async root => {
        await assert.rejects(runEngine(root, ride, {...opts, params: {gaps: {GAP_ON_M: 12}}}), NO_PARAMS);
        assert.equal(globalThis.racerefParamSteps, 0, 'refused before the first tick');
    }, {withParams: false});
    // An empty tree or none is no setting: the old checkout runs as before.
    await runEngine(STUB_TURNS, ride, {...opts, params: {}});
    assert.ok(stubs.turns.calls.length > 100);
    // The old adapter (rotation.mjs) reads no settings either.
    await assert.rejects(runEngine(REPO, ride, {...opts, core: 'rotation', params: {gaps: {GAP_ON_M: 12}}}),
                         /only the engine pipeline/);
    resetTurnsStubs(stubs);
});


test('runEngine: params on a checkout whose pipeline has no PIPELINE_PARAMS is an error', async () => {
    // params.mjs is there, the pipeline does not say it reads the tree: it would accept the settings and run the defaults.
    const {ride, opts} = engineInput();
    const NO_MARKER = /has params\.mjs but its pipeline does not read settings.*PIPELINE_PARAMS/;
    await countingCheckout(async root => {
        await assert.rejects(runEngine(root, ride, {...opts, params: {gaps: {GAP_ON_M: 12}}}), NO_MARKER);
        assert.equal(globalThis.racerefParamSteps, 0, 'refused before the first tick');
        // no settings: it runs as before
        await runEngine(root, ride, {...opts, params: {}});
        assert.equal(globalThis.racerefParamSteps, ride.ticks.length);
        // through the score CLI too, before the reference and the recording are read (the files here do not exist)
        const none = ['/no/such/ref.json', '/no/such/rec.jsonl'];
        await assert.rejects(scoreRun([root, ...none, '--set', 'gaps.GAP_ON_M=12'], {log: quiet}), NO_MARKER);
        await assert.rejects(scoreRun([root, ...none, '--params={"line":{"LINE_ON_M":8}}'], {log: quiet}), NO_MARKER);
    }, {marker: false});
    // with the marker the same checkout takes them (and the score CLI goes on to read the files)
    await countingCheckout(async root => {
        await runEngine(root, ride, {...opts, params: {gaps: {GAP_ON_M: 12}}});
        assert.equal(globalThis.racerefParamSteps, ride.ticks.length);
        await assert.rejects(scoreRun([root, '/no/such/ref.json', '/no/such/rec.jsonl', '--set', 'gaps.GAP_ON_M=12'],
                                      {log: quiet}), /ENOENT/);
    });
    assert.equal((await import('../pages/src/engine/pipeline.mjs')).PIPELINE_PARAMS, 1);
});


test('runEngine: a checkout whose params.mjs has no change module runs with signals off and a gaps setting', async () => {
    // An engine before the change score: the refusal of change.* with --no-signals finds no `change` part, and that is
    // no setting, not an error.
    const {ride, opts} = engineInput();
    await countingCheckout(async root => {
        const P = await import(pathToFileURL(path.join(root, 'pages', 'src', 'engine', 'params.mjs')).href);
        assert.ok(!('change' in P.resolveParams({gaps: {GAP_ON_M: 12}})), 'the checkout resolves no change module');
        await runEngine(root, ride, {...opts, signals: false, params: {gaps: {GAP_ON_M: 12}}});
        assert.equal(globalThis.racerefParamSteps, ride.ticks.length);
    }, {withChange: false});
});


test('runEngine: one tree object reused and changed between runs gives each run its own values', async () => {
    // The checkout memoises a resolved tree by its identity; runEngine hands it a copy, so a changed object is read anew.
    const {ride, opts} = engineInput();
    const full = o => o.gv.filter(g => g?.lv === 'full').length;
    const fresh = async v => full(await runEngine(REPO, ride, {...opts, params: {gaps: {GAP_ON_M: v}}}));
    const tree = {gaps: {GAP_ON_M: 30}};
    const first = full(await runEngine(REPO, ride, {...opts, params: tree}));
    tree.gaps.GAP_ON_M = 10;
    const second = full(await runEngine(REPO, ride, {...opts, params: tree}));
    assert.equal(first, 0);
    assert.ok(second > 0, 'the made-up ride has full warnings at GAP_ON_M 10');
    assert.equal(second, await fresh(10), 'the same as a fresh object');
    // A misspelt key added after the first use is refused, not skipped; the caller's object is not touched.
    tree.gaps.GAP_ONM = 12;
    await assert.rejects(runEngine(REPO, ride, {...opts, params: tree}), /gaps\.GAP_ONM/);
    delete tree.gaps.GAP_ONM;
    assert.equal(full(await runEngine(REPO, ride, {...opts, params: tree})), second);
    assert.deepEqual(tree, {gaps: {GAP_ON_M: 10}});
    // Not plain data: an error of its own, never a silent run.
    await assert.rejects(runEngine(REPO, ride, {...opts, params: {gaps: {GAP_ON_M: () => 1}}}), /params/);
});


test('runEngine: params with hand: true is an error', async () => {
    const {ride, opts} = engineInput();
    await assert.rejects(runEngine(REPO, ride, {...opts, hand: true, params: {gaps: {GAP_ON_M: 12}}}), /params.*--hand/);
    await countingCheckout(async root => {
        await assert.rejects(runEngine(root, ride, {...opts, hand: true, params: {line: {LINE_ON_M: 12}}}), /params.*--hand/);
        await runEngine(root, ride, {...opts, params: {line: {LINE_ON_M: 12}}});
        assert.equal(globalThis.racerefParamSteps, ride.ticks.length, 'the same checkout runs them through its pipeline');
    });
});


test('runEngine: a bad tree is an error before the first tick', async () => {
    const {ride, opts} = engineInput();
    await countingCheckout(async root => {
        await assert.rejects(runEngine(root, ride, {...opts, params: {gaps: {GAP_ONM: 12}}}), /gaps\.GAP_ONM/);
        await assert.rejects(runEngine(root, ride, {...opts, params: {gap: {GAP_ON_M: 12}}}), /unknown module gap/);
        assert.equal(globalThis.racerefParamSteps, 0);
    });
});


test('runEngine: params for a part the run switches off are an error', async () => {
    const {ride, opts} = engineInput();
    await countingCheckout(async root => {
        for (const [extra, params, part] of [[{signals: false}, {signals: {SIG_POS_M: 3}}, 'signals'],
                                             [{signals: false}, {change: {CHG_ON: 1}}, 'change'],
                                             [{finishRule: 'fixed'}, {finish: {FIN_FAR_M: 1500}}, 'finish'],
                                             [{terrainMode: 'profile'}, {terrain: {SCORE_IN: 14}}, 'terrain']]) {
            await assert.rejects(runEngine(root, ride, {...opts, ...extra, params}), new RegExp(`params\\.${part}`), part);
            assert.equal(globalThis.racerefParamSteps, 0, `${part}: refused before the first tick`);
            // The same part switched on (the checkout's default), or another part's settings: no error.
            await runEngine(root, ride, {...opts, ...extra, params: {gaps: {GAP_ON_M: 12}}});
            assert.ok(globalThis.racerefParamSteps > 0, `${part}: another part runs`);
            globalThis.racerefParamSteps = 0;
        }
    });
});


test('score: --set parses numbers and refuses non-numbers', async () => {
    assert.deepEqual(buildParams({sets: ['gaps.GAP_ON_M=12']}), {gaps: {GAP_ON_M: 12}});
    assert.equal(typeof buildParams({sets: ['gaps.GAP_ON_M=12']}).gaps.GAP_ON_M, 'number');
    assert.deepEqual(buildParams({sets: ['gaps.GAP_ON_M=12.5', 'line.LINE_ON_M=-1', 'gaps.GAP_OFF_M=0']}),
                     {gaps: {GAP_ON_M: 12.5, GAP_OFF_M: 0}, line: {LINE_ON_M: -1}});
    assert.equal(buildParams({}), null, 'none given: no tree');
    for (const bad of ['abc', '', ' ', 'NaN', 'Infinity', '-Infinity', '12abc']) {
        assert.throws(() => buildParams({sets: [`gaps.GAP_ON_M=${bad}`]}), /--set gaps\.GAP_ON_M/, JSON.stringify(bad));
    }
    for (const bad of ['GAP_ON_M=12', 'gaps.GAP_ON_M', 'gaps=12', '.GAP_ON_M=12', 'gaps.=12', 'gaps.a.b=1']) {
        assert.throws(() => buildParams({sets: [bad]}), /--set needs <module>\.<KEY>=<number>/, bad);
    }
    // Through the CLI: refused before any file is read (the files here do not exist).
    const none = ['/no/such/ref.json', '/no/such/rec.jsonl'];
    for (const bad of ['abc', '', 'NaN', 'Infinity']) {
        await assert.rejects(scoreRun([REPO, ...none, '--set', `gaps.GAP_ON_M=${bad}`], {log: quiet}), /--set gaps\.GAP_ON_M/);
    }
    await assert.rejects(scoreRun([REPO, ...none, '--set'], {log: quiet}), /--set needs/);
    // A misspelt module or key is refused by the checkout's own checkParams, naming it; an old checkout refuses any.
    await assert.rejects(scoreRun([REPO, ...none, '--set', 'gaps.GAP_ONM=12'], {log: quiet}), /gaps\.GAP_ONM/);
    await assert.rejects(scoreRun([REPO, ...none, '--set', 'gap.GAP_ON_M=12'], {log: quiet}), /unknown module gap/);
    await assert.rejects(scoreRun([REPO, ...none, '--set', '__proto__.GAP_ON_M=12'], {log: quiet}), /unknown module __proto__/);
    await assert.rejects(scoreRun([STUB_TURNS, ...none, '--set', 'gaps.GAP_ON_M=12'], {log: quiet}),
                         /has no pages\/src\/engine\/params\.mjs/);
    await assert.rejects(scoreRun([REPO, ...none, '--params={"gaps":{"GAP_ON_M":"12"}}'], {log: quiet}), /gaps\.GAP_ON_M/);
    await assert.rejects(scoreRun([REPO, ...none, '--params=[1]'], {log: quiet}), /--params needs a JSON object/);
    await assert.rejects(scoreRun([REPO, ...none, '--params={'], {log: quiet}), /--params needs a JSON object/);
    await assert.rejects(scoreRun([REPO, ...none, '--params'], {log: quiet}), /--params needs a JSON object/);
});


test('score: --set overrides --params', async () => {
    const json = {gaps: {GAP_ON_M: 20, GAP_OFF_M: 5}, line: {LINE_ON_M: 9}};
    assert.deepEqual(buildParams({json, sets: ['gaps.GAP_ON_M=12', 'groups.GROUP_LINK_M=3']}),
                     {gaps: {GAP_ON_M: 12, GAP_OFF_M: 5}, line: {LINE_ON_M: 9}, groups: {GROUP_LINK_M: 3}});
    assert.deepEqual(json, {gaps: {GAP_ON_M: 20, GAP_OFF_M: 5}, line: {LINE_ON_M: 9}}, '--params\' object is not changed');
    assert.deepEqual(buildParams({sets: ['gaps.GAP_ON_M=12', 'gaps.GAP_ON_M=14']}), {gaps: {GAP_ON_M: 14}}, 'the last --set wins');
    // Through the CLI, whatever the order of the flags: the run is that of the --set value, and it reaches the run.
    const root = raceFolder();
    try {
        const dir = path.join(root, 'race');
        const {outDir} = run([dir], {log: quiet});
        const refFile = path.join(outDir, 'reference.json');
        const file = path.join(root, 'out.json');
        const argv = [REPO, refFile, path.join(dir, 'a.jsonl'), '--plan', `P2TEST=${path.join(dir, 'plans', 'P2TEST.json')}`,
                      '--out-json', file];
        const outOf = async (...flags) => {
            assert.equal(await scoreRun([...argv, ...flags], {log: quiet}), 0);
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        };
        const ref = JSON.parse(fs.readFileSync(refFile, 'utf8'));
        const {ride} = analyse(M.makeRecording(), {plans: P2});
        const plan = ride.plans.get(ref.planSig);
        const pos = Object.fromEntries(plan.riders.map((r, i) => [String(r.id), i + 1]));
        const want = JSON.parse(JSON.stringify(await runEngine(REPO, ride, {N: ref.N, t0: ref.t0, pos, plan,
                                                                             params: {gaps: {GAP_ON_M: 30}}})));
        assert.notDeepEqual(want, await outOf(), 'GAP_ON_M 30 changes the out');
        assert.deepEqual(await outOf('--set', 'gaps.GAP_ON_M=30', '--params={"gaps":{"GAP_ON_M":10}}'), want);
        assert.deepEqual(await outOf('--params={"gaps":{"GAP_ON_M":10}}', '--set', 'gaps.GAP_ON_M=30'), want);
        assert.deepEqual(await outOf('--params={"gaps":{"GAP_ON_M":30}}'), want);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});


test('score: --finish-opts with --set finish.* is an error', async () => {
    const none = ['/no/such/ref.json', '/no/such/rec.jsonl'];
    await assert.rejects(scoreRun([REPO, ...none, '--finish-opts={"FIN_FAR_M":1500}', '--set', 'finish.FIN_SCORE=5'],
                                  {log: quiet}), /--finish-opts.*finish/);
    await assert.rejects(scoreRun([REPO, ...none, '--params={"finish":{"FIN_SCORE":5}}', '--finish-opts={"FIN_FAR_M":1500}'],
                                  {log: quiet}), /--finish-opts.*finish/);
    await assert.rejects(scoreRun([REPO, ...none, '--signals={"posM":2}', '--set', 'signals.SIG_POS_M=3'], {log: quiet}),
                         /--signals.*signals/);
    await assert.rejects(scoreRun([REPO, ...none, '--params={"signals":{"SIG_POS_M":3}}', '--signals={"posM":2}'], {log: quiet}),
                         /--signals.*signals/);
    // Another module beside them is fine (refused here only for the missing files).
    await assert.rejects(scoreRun([REPO, ...none, '--finish-opts={"FIN_FAR_M":1500}', '--set', 'gaps.GAP_ON_M=12'],
                                  {log: quiet}), /ENOENT/);
    await assert.rejects(scoreRun([REPO, ...none, '--signals={"posM":2}', '--set', 'line.LINE_ON_M=12'], {log: quiet}),
                         /ENOENT/);
});
