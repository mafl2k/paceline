// Run with: node --test tests/ladder.test.mjs
// The ladder aligner (tools/race-ref/ladder.mjs): lays the plan's pull ladder over the reference's real
// turns and proposes sections (chaos, hill, downhill, wrongPuller). All data here is hand-built and made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {alignLadder, LADDER_VERSION, SHORT_STRETCH, JOIN_S, MIN_MISFITS, WRONG_MIN_S, HILL_SHARE}
    from '../tools/race-ref/ladder.mjs';

// A turn list from [who, start, s, kind] rows; end is inclusive like the reference's.
function turnsOf(rows) {
    return rows.map(([who, start, s, kind]) => ({who, start, end: start + s - 1, s, kind, planS: 60}));
}
// n = 4, planS 60 each, everyone present (no `present` field), N = 1200.
function refOf(rows, extra = {}) {
    return {n: 4, N: 1200, planS: [0, 60, 60, 60, 60], turns: turnsOf(rows), interjections: [], hills: [], ...extra};
}
// The orderly start of most tests: 1, 2, 3, 4 and 1 again, 60 s each.
const ORDERLY = [[1, 10, 60, 'first'], [2, 70, 60, 'next'], [3, 130, 60, 'next'], [4, 190, 60, 'next'], [1, 250, 60, 'next']];

test('constants', () => {
    assert.deepEqual([LADDER_VERSION, SHORT_STRETCH, JOIN_S, MIN_MISFITS, WRONG_MIN_S, HILL_SHARE],
        [2, 0.35, 60, 2, 30, 0.5]);
});

test('alignLadder: an orderly race proposes nothing', () => {
    const r = alignLadder(refOf(ORDERLY));
    assert.equal(r.version, LADDER_VERSION);
    assert.deepEqual(r.proposals, []);
    assert.equal(r.pulls.length, 5);
    assert.ok(r.pulls.every(p => p.inOrder && p.stretch === 1 && p.misfit === null));
    assert.deepEqual(r.pulls.map(p => p.due), [1, 2, 3, 4, 1]);
    assert.deepEqual(r.pulls.map(p => p.i), [0, 1, 2, 3, 4]);
    assert.deepEqual(r.pulls[1], {i: 1, who: 2, due: 2, start: 70, end: 129, s: 60, planS: 60, stretch: 1, inOrder: true, misfit: null});
});

test('alignLadder: stretch and due per second', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [2, 70, 82, 'next'], [3, 152, 60, 'next']]));
    assert.equal(r.pulls[1].stretch, 1.37);
    assert.equal(r.due.length, 1200);
    assert.equal(r.due[0], 0);
    assert.equal(r.due[9], 0);
    assert.equal(r.due[10], 1);
    assert.equal(r.due[69], 1);
    assert.equal(r.due[70], 2);
    assert.equal(r.due[151], 2);
    assert.equal(r.due[152], 3);
    assert.equal(r.due[1199], 3);
});

test('alignLadder: due between pulls is the last pull\'s', () => {
    const r = alignLadder(refOf([[1, 10, 20, 'first'], [2, 100, 20, 'next']]));
    assert.equal(r.due[50], 1);
    assert.equal(r.due[99], 1);
    assert.equal(r.due[100], 2);
    assert.equal(r.due[500], 2);
});

test('alignLadder: due skips riders out of the group', () => {
    const present = [null, ...[1, 2, 3, 4].map(() => new Array(1200).fill(1))];
    present[3].fill(0, 100, 200);                      // #3 is out of the group when pull 2 starts at 130
    const r = alignLadder(refOf(ORDERLY, {present}));
    assert.deepEqual(r.pulls.map(p => p.due), [1, 2, 4, 4, 1]);
});

test('alignLadder: due wraps and treats a missing present entry as present', () => {
    const present = [null, new Array(1200).fill(1), new Array(1200).fill(1)];  // #3 and #4 have no entry at all
    const r = alignLadder(refOf(ORDERLY, {present}));
    assert.deepEqual(r.pulls.map(p => p.due), [1, 2, 3, 4, 1]);
    const out = alignLadder(refOf([[3, 10, 60, 'first'], [4, 70, 60, 'next'], [1, 130, 60, 'next']],
        {present: [null, new Array(1200).fill(1), new Array(1200).fill(0), new Array(1200).fill(0), new Array(1200).fill(0)]}));
    assert.deepEqual(out.pulls.map(p => p.due), [3, 1, 1]);   // the wrap after #4 finds #1; after #1 only #1 is there: itself
    // The full circle ends at the previous puller: only #1 is in the group, so #1 is due although #3 rode.
    const alone = alignLadder(refOf([[1, 10, 60, 'first'], [3, 100, 60, 'skip']],
        {present: [null, new Array(1200).fill(1), new Array(1200).fill(0), new Array(1200).fill(0), new Array(1200).fill(0)]}));
    assert.equal(alone.pulls[1].due, 1);
});

test('alignLadder: nobody present: the due rider is the puller itself', () => {
    const none = new Array(1200).fill(0);
    const r = alignLadder(refOf(ORDERLY, {present: [null, none, none, none, none]}));
    assert.deepEqual(r.pulls.map(p => p.due), [1, 2, 3, 4, 1]);
});

test('alignLadder: stretch comes from the turn\'s own planS, else the reference, 0 or missing is null', () => {
    const turns = [
        {who: 1, start: 10, end: 69, s: 60, kind: 'first', planS: 30},
        {who: 2, start: 70, end: 129, s: 60, kind: 'next'},                 // no planS: ref.planS[2] = 60
        {who: 3, start: 130, end: 189, s: 60, kind: 'next', planS: 0},
    ];
    const r = alignLadder({n: 4, N: 1200, planS: [0, 60, 60, 0, 60], turns, interjections: [], hills: []});
    assert.deepEqual(r.pulls.map(p => p.stretch), [2, 1, null]);
    assert.deepEqual(r.pulls.map(p => p.planS), [30, 60, 0]);
    // planS 0 and no turn value: ref's 0 too.
    const q = alignLadder({n: 4, N: 1200, planS: [0, 60, 60, 0, 60], turns: [{who: 3, start: 10, end: 14, s: 5, kind: 'first'}], interjections: [], hills: []});
    assert.equal(q.pulls[0].stretch, null);
    assert.equal(q.pulls[0].misfit, null);                                   // never a misfit by shortness
});

test('alignLadder: a short pull is a misfit when stretch is at most SHORT_STRETCH', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [2, 70, 21, 'next'], [3, 91, 22, 'next'], [4, 113, 60, 'next']]));
    assert.deepEqual(r.pulls.map(p => p.stretch), [1, 0.35, 0.37, 1]);
    assert.deepEqual(r.pulls.map(p => p.misfit), [null, 'short', null, null]);
});

test('alignLadder: three out-of-order pulls within 60 s are chaos', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [2, 70, 60, 'next'],
        [4, 140, 60, 'skip'], [2, 205, 12, 'back'], [1, 225, 12, 'back'], [3, 245, 12, 'back'], [4, 320, 60, 'next']]));
    assert.deepEqual(r.pulls.map(p => p.misfit), [null, null, null, 'back', 'back', 'back', null]);
    assert.deepEqual(r.pulls.map(p => p.inOrder), [true, true, true, false, false, false, true]);
    assert.equal(r.proposals.length, 1);
    const p = r.proposals[0];
    assert.equal(p.kind, 'chaos');
    assert.equal(p.fromS, 205);
    assert.equal(p.toS, 257);                         // exclusive: the last pull 245..256 ends before 257
    assert.deepEqual(p.pulls, [3, 4, 5]);
    assert.equal(p.why, '3 out of order');
});

test('alignLadder: chaos why lists out of order, short and interjection counts in that order', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 15, 'back'], [4, 100, 10, 'next'], [1, 130, 60, 'next']],
        {interjections: [{who: 2, at: 135, s: 3}]}));
    // pull 1 back (15 s, stretch .25 but back wins), pull 2 short (stretch .17), pull 3 holds an interjection.
    assert.deepEqual(r.pulls.map(p => p.misfit), [null, 'back', 'short', 'interjection']);
    assert.equal(r.proposals[0].kind, 'chaos');
    assert.equal(r.proposals[0].why, '1 out of order, 1 short, 1 interjection');
    const two = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 60, 'next'], [4, 135, 60, 'next']],
        {interjections: [{who: 2, at: 80, s: 3}, {who: 2, at: 150, s: 3}]}));
    assert.equal(two.proposals[0].why, '2 interjections');
});

test('alignLadder: the misfit type is back before interjection before short', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 10, 'back'], [4, 100, 10, 'next']],
        {interjections: [{who: 2, at: 75, s: 3}, {who: 2, at: 102, s: 3}]}));
    assert.deepEqual(r.pulls.map(p => p.misfit), [null, 'back', 'interjection']);
});

test('alignLadder: the same stretch inside a hill\'s climb part is hill, inside its descent part downhill', () => {
    const hills = [{start: 300, climbEnd: 500, end: 700}];
    const rows = at => [[1, 10, 60, 'first'], [2, at, 12, 'back'], [4, at + 25, 12, 'back'], [3, at + 50, 12, 'back'], [1, at + 200, 60, 'next']];
    const up = alignLadder(refOf(rows(320), {hills}));
    assert.equal(up.proposals.length, 1);
    assert.equal(up.proposals[0].kind, 'hill');
    assert.deepEqual([up.proposals[0].fromS, up.proposals[0].toS], [320, 382]);
    assert.equal(up.proposals[0].why, '3 out of order');
    const down = alignLadder(refOf(rows(520), {hills}));
    assert.equal(down.proposals[0].kind, 'downhill');
    assert.deepEqual([down.proposals[0].fromS, down.proposals[0].toS], [520, 582]);
    const flat = alignLadder(refOf(rows(800), {hills}));
    assert.equal(flat.proposals[0].kind, 'chaos');
});

test('alignLadder: hill needs HILL_SHARE of the stretch inside the climb part', () => {
    const hills = [{start: 300, climbEnd: 500, end: 700}];
    const kindOf = rows => alignLadder(refOf([[1, 10, 60, 'first'], ...rows], {hills})).proposals[0].kind;
    // The spans are end-exclusive: the stretch [fromS, last pull's end + 1), the climb [300, 501), the descent
    // [501, 701). [451, 551) and [452, 551) hold 50 of 100 resp. 49 of 99 seconds in the climb.
    assert.equal(kindOf([[2, 451, 10, 'back'], [3, 505, 10, 'back'], [4, 541, 10, 'back']]), 'hill');      // [451, 551): 50/100, exactly HILL_SHARE
    assert.equal(kindOf([[2, 452, 10, 'back'], [3, 505, 10, 'back'], [4, 541, 10, 'back']]), 'downhill');  // [452, 551): 49/99 in the climb, 50/99 in the descent
    assert.equal(kindOf([[2, 480, 10, 'back'], [4, 540, 10, 'back']]), 'downhill');                         // [480, 550): 21/70 climb, 49/70 descent
    assert.equal(kindOf([[2, 690, 10, 'back'], [3, 740, 10, 'back']]), 'chaos');                            // [690, 750): mostly after the hill
});

test('alignLadder: a single long wrong pull inside a hill is hill, not wrongPuller', () => {
    const hills = [{start: 300, climbEnd: 500, end: 700}];
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [4, 350, 40, 'back'], [1, 400, 60, 'next']], {hills}));
    assert.deepEqual(r.proposals.map(p => [p.kind, p.why]), [['hill', '1 out of order']]);
});

test('alignLadder: a descent-only hill has no climb part', () => {
    const hills = [{start: 300, climbEnd: 300, end: 700, descentOnly: true}];
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [2, 350, 10, 'back'], [4, 380, 10, 'back']], {hills}));
    assert.equal(r.proposals[0].kind, 'downhill');
    // Its first second is the descent's too: a stretch [300, 302) is all descent, none of it climb.
    const edge = alignLadder(refOf([[1, 10, 60, 'first'], [2, 300, 1, 'back'], [4, 301, 1, 'back']], {hills}));
    assert.deepEqual(edge.proposals.map(p => [p.kind, p.fromS, p.toS]), [['downhill', 300, 302]]);
});

test('alignLadder: one long pull by the wrong rider is wrongPuller', () => {
    const one = alignLadder(refOf([[1, 10, 60, 'first'], [4, 70, 40, 'back'], [1, 110, 60, 'next']]));
    assert.equal(one.proposals.length, 1);
    assert.equal(one.proposals[0].kind, 'wrongPuller');
    assert.equal(one.proposals[0].why, '#4 in front, #2 due');
    assert.deepEqual([one.proposals[0].fromS, one.proposals[0].toS, one.proposals[0].pulls], [70, 110, [1]]);
});

test('alignLadder: a wrongPuller needs WRONG_MIN_S', () => {
    const edge = alignLadder(refOf([[1, 10, 60, 'first'], [4, 70, 30, 'back'], [1, 100, 60, 'next']]));
    assert.equal(edge.proposals[0].kind, 'wrongPuller');
    const short = alignLadder(refOf([[1, 10, 60, 'first'], [4, 70, 29, 'back'], [1, 99, 60, 'next']]));
    assert.deepEqual(short.proposals, []);
});

test('alignLadder: a single short misfit is no proposal', () => {
    const r = alignLadder(refOf([[1, 10, 60, 'first'], [4, 70, 10, 'back'], [1, 80, 60, 'next']]));
    assert.equal(r.pulls[1].misfit, 'back');
    assert.deepEqual(r.proposals, []);
});

test('alignLadder: misfits more than JOIN_S apart are two stretches', () => {
    const apart = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 10, 'back'], [4, 142, 10, 'back'], [1, 152, 60, 'next']]));
    // gap = 142 - 79 - 1... pull 1 ends 79, next starts 142: 63 s apart, > JOIN_S
    assert.deepEqual(apart.proposals, []);
    const joined = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 10, 'back'], [4, 139, 10, 'back'], [1, 149, 60, 'next']]));
    // 139 - 79 = 60: joins
    assert.equal(joined.proposals.length, 1);
    assert.equal(joined.proposals[0].kind, 'chaos');
    // Two separate stretches, each a chaos of two, sorted by fromS.
    const two = alignLadder(refOf([[1, 10, 60, 'first'],
        [3, 70, 10, 'back'], [4, 90, 10, 'back'],
        [1, 400, 60, 'next'],
        [3, 480, 10, 'back'], [4, 500, 10, 'back']]));
    assert.deepEqual(two.proposals.map(p => [p.kind, p.fromS, p.toS, p.pulls]), [['chaos', 70, 100, [1, 2]], ['chaos', 480, 510, [4, 5]]]);
});

test('alignLadder: proposals of several kinds come sorted by fromS', () => {
    const hills = [{start: 600, climbEnd: 700, end: 800}];
    const r = alignLadder(refOf([[1, 10, 60, 'first'],
        [3, 70, 10, 'back'], [4, 90, 10, 'back'],            // chaos
        [1, 400, 60, 'next'],
        [3, 480, 40, 'back'],                                // wrongPuller (#4 due)
        [2, 620, 10, 'back'], [3, 640, 10, 'back']]));       // would be hill, but no hills passed: chaos
    assert.deepEqual(r.proposals.map(p => p.kind), ['chaos', 'wrongPuller', 'chaos']);
    const h = alignLadder(refOf([[1, 10, 60, 'first'], [3, 70, 10, 'back'], [4, 90, 10, 'back'], [1, 400, 60, 'next'],
        [2, 620, 10, 'back'], [3, 640, 10, 'back']], {hills}));
    assert.deepEqual(h.proposals.map(p => [p.kind, p.fromS]), [['chaos', 70], ['hill', 620]]);
    assert.ok(h.proposals.every((p, k, all) => k === 0 || all[k - 1].fromS <= p.fromS));
});

test('alignLadder: pure, the reference is not changed', () => {
    const ref = refOf(ORDERLY);
    const before = JSON.stringify(ref);
    alignLadder(ref);
    assert.equal(JSON.stringify(ref), before);
});

test('alignLadder: no turns', () => {
    const r = alignLadder(refOf([]));
    assert.deepEqual(r.pulls, []);
    assert.deepEqual(r.proposals, []);
    assert.equal(r.due.length, 1200);
    assert.ok(r.due.every(x => x === 0));
});
