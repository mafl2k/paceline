// Run with: node --test tests/analyser-views.test.mjs
// The analyser's name stripping and made-up rider views (tools/analyser/views.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {VIEW_VERSION, NAME_KEYS, stripNames, rebase, toText} from '../tools/analyser/views.mjs';
import {parseRecording} from '../tools/ride-report/load.mjs';
import {FRESH_MS, makeRide} from '../tools/ride-report/ride.mjs';
import {makeRecording, IDS} from './fixtures/ride-report/make.mjs';

const parsed = (opts) => parseRecording(makeRecording(opts));
const rowOf = (tick, id) => tick.riders.find(r => String(r.id) === String(id));

test('constants', () => {
    assert.equal(VIEW_VERSION, 1);
    assert.deepEqual(NAME_KEYS, ['name', 'selfName', 'displayName', 'firstName', 'lastName', 'fullName']);
});

test('stripNames: removes names at any depth', () => {
    const p = parsed();
    const before = JSON.stringify(p);
    assert.ok(before.includes('Bert B') && before.includes('Benno B') && before.includes('Alma A'));
    const s = stripNames(p);
    const text = JSON.stringify(s);
    for (const n of ['Bert B', 'Benno B', 'Alma A', 'Cleo C', 'Test TTT', 'selfName']) {
        assert.ok(!text.includes(n), n);
    }
    // ids, colorName and numbers stay
    assert.equal(s.head.selfId, IDS.bert);
    assert.equal(s.head.plan.riders[0].id, IDS.alma);
    assert.equal(s.head.plan.riders[0].colorName, 'White');
    assert.equal(s.head.plan.riders[0].pullS, 30);
    assert.equal(s.ticks[0].event.eventId, 2);
    assert.equal(s.ticks[5].riders[1].distance, p.ticks[5].riders[1].distance);
    // the input is untouched and the copy is deep
    assert.equal(JSON.stringify(p), before);
    assert.notEqual(s.head.plan.riders, p.head.plan.riders);
});

test('stripNames: scalars and nulls pass through', () => {
    assert.equal(stripNames(5), 5);
    assert.equal(stripNames(null), null);
    assert.equal(stripNames('x'), 'x');
    assert.deepEqual(stripNames([{name: 'a', v: [{fullName: 'b', w: 1}]}, null]), [{v: [{w: 1}]}, null]);
});

test('rebase: the rider becomes self', () => {
    const p = parsed();
    const v = rebase(p, IDS.cleo);
    assert.equal(v.head.selfId, IDS.cleo);
    assert.equal('selfName' in v.head, false);
    assert.equal(v.ticks.length, p.ticks.length);
    for (const t of v.ticks) {
        assert.equal(t.selfId, IDS.cleo);
        assert.equal(t.watchingId, IDS.cleo);
    }
    const i = 300;
    const t = v.ticks[i];
    const cleo = rowOf(t, IDS.cleo);
    const bert = rowOf(t, IDS.bert);
    assert.equal(cleo.self, true);
    assert.equal(cleo.watching, true);
    assert.equal(cleo.gapDistance, 0);
    assert.equal(cleo.gap, 0);
    assert.equal(bert.self, false);
    assert.equal(bert.watching, false);
    const o = p.ticks[i];
    assert.equal(bert.gapDistance, rowOf(o, IDS.bert).gapDistance - rowOf(o, IDS.cleo).gapDistance);
    assert.notEqual(bert.gapDistance, 0);
    assert.equal(t.riders.filter(r => r.self).length, 1);
    assert.equal(t.riders.filter(r => r.watching).length, 1);
    // the input is untouched
    assert.equal(rowOf(o, IDS.bert).self, true);
    assert.equal(p.head.selfId, IDS.bert);
    // other fields stay
    assert.equal(t.ts, o.ts);
    assert.equal(bert.distance, rowOf(o, IDS.bert).distance);
    assert.deepEqual(v.ticks[0].event.endDistance, p.ticks[0].event.endDistance);
});

test('rebase: names are gone, a number id keeps its type, the rider id may be a number', () => {
    const p = parsed();
    const v = rebase(p, IDS.cleo);
    const text = JSON.stringify(v);
    assert.ok(!text.includes('Bert B') && !text.includes('Benno B') && !text.includes('Test TTT'));
    const numeric = {head: {...p.head, selfId: 9000002}, ticks: p.ticks.map(t => ({...t, selfId: 9000002, watchingId: 9000002}))};
    const w = rebase(numeric, '9000003');
    assert.strictEqual(w.head.selfId, 9000003);
    assert.strictEqual(w.ticks[3].selfId, 9000003);
    assert.strictEqual(w.ticks[3].watchingId, 9000003);
    const x = rebase(p, Number(IDS.cleo));
    assert.strictEqual(x.head.selfId, IDS.cleo);
});

test('rebase: det keeps only planSig, shown is gone', () => {
    const p = parsed();
    const v = rebase(p, IDS.cleo);
    for (const [i, t] of v.ticks.entries()) {
        assert.deepEqual(t.det, {planSig: p.ticks[i].det.planSig});
        assert.equal('shown' in t, false);
    }
    assert.ok(p.ticks[100].det.finish !== undefined && p.ticks[100].shown);
    // a det without planSig is removed; a missing det stays missing
    const q = {head: p.head, ticks: [{...p.ticks[0], det: {finish: true}}, (({det, ...t}) => t)(p.ticks[1])]};
    const w = rebase(q, IDS.cleo);
    assert.equal('det' in w.ticks[0], false);
    assert.equal('det' in w.ticks[1], false);
});

test('rebase: gap stays when either side is not finite', () => {
    const p = parsed();
    const t = structuredClone(p.ticks[200]);
    rowOf(t, IDS.alma).gapDistance = null;
    const w = rebase({head: p.head, ticks: [t]}, IDS.cleo);
    assert.equal(rowOf(w.ticks[0], IDS.alma).gapDistance, null);
    assert.equal(rowOf(w.ticks[0], IDS.cleo).gapDistance, 0);
});

test('rebase: ticks without the rider are left out and coverage counts the rest', () => {
    const p = parsed();
    const full = rebase(p, IDS.cleo);
    assert.ok(full.coverage.seconds > 400);
    assert.equal(full.coverage.firstTs, p.ticks[0].ts);
    assert.equal(full.coverage.lastTs, p.ticks.at(-1).ts);
    const holes = structuredClone(p);
    for (let i = 10; i < 20; i++) {
        holes.ticks[i].riders = holes.ticks[i].riders.filter(r => r.id !== IDS.cleo);
    }
    const v = rebase(holes, IDS.cleo);
    assert.equal(v.ticks.length, p.ticks.length - 10);
    assert.ok(!v.ticks.some(t => t.ts >= p.ticks[10].ts && t.ts <= p.ticks[19].ts));
    assert.equal(v.coverage.seconds, full.coverage.seconds - 10);
});

test('rebase: coverage counts fresh seconds only, from the original first tick', () => {
    const p = parsed();
    const q = structuredClone(p);
    // the first 5 ticks are not fresh; the old first tick still counts as second 0
    for (let i = 0; i < 5; i++) {
        rowOf(q.ticks[i], IDS.cleo).age = FRESH_MS + 1;
    }
    rowOf(q.ticks[5], IDS.cleo).age = FRESH_MS;
    const v = rebase(q, IDS.cleo);
    assert.equal(v.ticks.length, p.ticks.length);
    assert.equal(v.coverage.firstTs, p.ticks[5].ts);
    assert.equal(v.coverage.lastTs, p.ticks.at(-1).ts);
    assert.equal(v.coverage.seconds, rebase(p, IDS.cleo).coverage.seconds - 5);
    // several ticks in one second count once
    const dup = {head: p.head, ticks: [p.ticks[0], {...p.ticks[0], ts: p.ticks[0].ts + 400}, p.ticks[1]]};
    assert.equal(rebase(dup, IDS.cleo).coverage.seconds, 2);
});

test('rebase: a rider never in range gives no ticks and coverage 0', () => {
    const p = parsed();
    const v = rebase(p, '9999999');
    assert.deepEqual(v.ticks, []);
    assert.deepEqual(v.coverage, {seconds: 0, firstTs: null, lastTs: null});
    assert.equal(v.head.selfId, '9999999');
    assert.deepEqual(rebase({head: p.head, ticks: []}, IDS.cleo).coverage, {seconds: 0, firstTs: null, lastTs: null});
});

test('toText: round trip', () => {
    const p = parsed();
    const x = rebase(p, IDS.cleo);
    const text = toText(x);
    assert.ok(text.endsWith('\n'));
    assert.equal(text.split('\n').length, x.ticks.length + 2);
    assert.deepEqual(parseRecording(text), {head: x.head, ticks: x.ticks, bad: 0, other: 0});
    const raw = toText(p);
    assert.deepEqual(parseRecording(raw), {head: p.head, ticks: p.ticks, bad: 0, other: 0});
});


test('rebase: event and climbs of a left-out tick move to the next kept tick', () => {
    const p = parsed();
    const q = structuredClone(p);
    q.ticks[0].climbs = [{from: 100, to: 400}];
    q.ticks[0].riders = q.ticks[0].riders.filter(r => r.id !== IDS.cleo);
    q.ticks[1].event = {...q.ticks[0].event, endDistance: 4321};      // a newer one wins over the left-out one
    q.ticks[1].riders = q.ticks[1].riders.filter(r => r.id !== IDS.cleo);
    const v = rebase(q, IDS.cleo);
    assert.equal(v.ticks.length, p.ticks.length - 2);
    assert.equal(v.ticks[0].ts, p.ticks[2].ts);
    assert.equal(v.ticks[0].event.endDistance, 4321);
    assert.deepEqual(v.ticks[0].climbs, [{from: 100, to: 400}]);
    assert.equal('event' in v.ticks[1], false);
    // the engine side sees the finish line again
    for (const ride of [makeRide(v), makeRide(parseRecording(toText(v)))]) {
        assert.equal(ride.event.endDistance, 4321);
        assert.equal(ride.event.eventId, 2);
    }
    // a kept tick's own event is not overwritten
    const r = structuredClone(p);
    r.ticks[0].riders = r.ticks[0].riders.filter(x => x.id !== IDS.cleo);
    r.ticks[1].event = {found: true, eventId: 7, endDistance: 999};
    assert.equal(rebase(r, IDS.cleo).ticks[0].event.eventId, 7);
    // the original tick 0 keeps its event when nothing is left out
    assert.equal(makeRide(rebase(p, IDS.cleo)).event.endDistance, p.ticks[0].event.endDistance);
});

test('rebase: traffic rows are re-based on the rider like the rows', () => {
    const p = parsed();
    const q = structuredClone(p);
    const t = q.ticks[200];
    const o = rowOf(t, IDS.cleo).gapDistance;
    t.traffic = [{n: 1, gap: 12, speed: 40, power: 250, draft: 100, sg: true},
                 {n: 2, gap: -40, speed: 41, power: 260, draft: 0, sg: false},
                 {n: 3, gap: 3, speed: 39, power: 200, draft: 90, sg: true},
                 {n: 4, gap: null, speed: 30, power: 0, draft: 0, sg: false}];
    t.trafficEpoch = 5;
    q.ticks[201].traffic = null;
    const v = rebase(q, IDS.cleo);
    const vt = v.ticks[200];
    const byN = Object.fromEntries(vt.traffic.map(x => [x.n, x]));
    assert.equal(byN[1].gap, Math.round(12 - o) || 0);
    assert.equal(byN[2].gap, Math.round(-40 - o) || 0);
    assert.equal(byN[3].gap, Math.round(3 - o) || 0);
    assert.notEqual(byN[2].gap, -40);
    assert.equal(byN[4].gap, null);
    assert.equal(byN[1].speed, 40);
    assert.equal(vt.trafficEpoch, 5);
    // nearest first again, the unusable row last
    const gaps = vt.traffic.map(x => x.gap).filter(g => g !== null);
    assert.deepEqual(gaps, [...gaps].sort((a, b) => Math.abs(a) - Math.abs(b)));
    assert.equal(vt.traffic.at(-1).n, 4);
    // a null traffic stays null; the input is untouched
    assert.equal(v.ticks[201].traffic, null);
    assert.equal(t.traffic[0].gap, 12);
    // ticks without a traffic key get none
    assert.equal('traffic' in v.ticks[5], false);
});
