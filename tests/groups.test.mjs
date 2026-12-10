// Run with: node --test tests/groups.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../pages/src/engine/groups.mjs';


// ---------- harness ----------

// positions from [[id, x], ...] (x in metres, ahead of me positive; sorted front first like alignedPositions)
function pos(list, selfId = 'me') {
    return list.map(([id, x]) => ({id: String(id), x, self: id === selfId, age: 0}))
        .sort((a, b) => b.x - a.x);
}
// entries for every rider of a position list: 40 km/h, Sauce gap unknown, event distance = 0 (same as mine)
function ents(positions, extra = {}) {
    const out = {};
    for (const p of positions) {
        out[p.id] = {speedKmh: 40, gapS: null, eventDistance: 0, ...(extra[p.id] || {})};
    }
    return out;
}
// A runner for one scenario: feeds steps at a clock, keeps the state between them.
function runner(over = {}) {
    let st = null;
    let now = 0;
    const plan = new Set();                         // every id ever stepped: a rider who goes missing stays in the plan
    return {
        get st() { return st; },
        step(list, o = {}) {
            const positions = pos(list);
            list.forEach(([id]) => plan.add(String(id)));
            st = G.groupsStep(st, {now, positions, entries: ents(positions, o.extra), riderIds: plan, selfId: 'me',
                                   needed: 4, remaining: null, ...over, ...o});
            return st;
        },
        advance(ms) { now += ms; },
    };
}
const ids = st => st.groups.map(g => g.ids);

// six riders 1-2 m apart (1..6), me last at x = 0 not included; the six are a tight front group
const TIGHT = [['a', 120], ['b', 118], ['c', 117], ['d', 115], ['e', 114], ['me', 0]];


// ---------- constants ----------

test('constants', () => {
    assert.equal(G.GROUP_LINK_M, 30);
    assert.equal(G.GROUP_HOLD_MS, 30000);
    assert.equal(G.GROUP_FIN_M, 50);
    assert.equal(G.GROUP_MIN_KMH, 10);
    assert.equal(G.GROUP_FREEZE_M, 50);
});

test('initialGroups is an empty state', () => {
    const st = G.initialGroups();
    assert.deepEqual(st.groups, []);
    assert.deepEqual(st.finished, []);
    assert.equal(st.ref, null);
    assert.equal(st.timeId, null);
    assert.equal(st.outside, false);
    assert.equal(st.done, false);
});


// ---------- groups and splits ----------

test('one tight group', () => {
    const r = runner();
    const list = [['a', 6], ['b', 5], ['c', 3], ['d', 2], ['e', 1], ['me', 0]];
    let st;
    for (let t = 0; t <= 60; t++) {
        st = r.step(list);
        r.advance(1000);
    }
    assert.equal(st.groups.length, 1);
    assert.deepEqual(st.groups[0].ids, ['a', 'b', 'c', 'd', 'e', 'me']);
    assert.equal(st.ref, 0);
    assert.equal(st.outside, false);
    assert.equal(st.timeId, 'd');
});

test('a gap under 30 s splits nothing', () => {
    const r = runner();
    // A warm state, everyone seen before (not a cold start, and nobody new to the road: a rider first seen is a cold
    // start of his own, final review I1): the hold runs from the gap.
    r.step([['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', 2], ['me', 0]]);
    const list = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -27], ['me', -29]];
    // 4 -> -27 is 31 m
    let st = r.step(list);
    r.advance(29000);
    st = r.step(list);
    assert.equal(st.groups.length, 1);
    r.advance(1000);
    st = r.step(list);
    assert.equal(st.groups.length, 2);
    assert.deepEqual(st.groups[1].ids, ['e', 'me']);
});

test('the hold survives two riders behind the gap swapping every 10 s: split at 30 s', () => {
    const r = runner();
    r.step([['a', 6], ['b', 4], ['c', 2], ['d', 1], ['e', -1], ['me', -3]]);   // warm, together
    // from t 1 s: e and me 40 m behind d, swapping places every 10 s for 40 s
    const at = t => (Math.floor(t / 10) % 2 === 0 ? [['e', -39], ['me', -41]] : [['me', -39], ['e', -41]]);
    const front = [['a', 6], ['b', 4], ['c', 2], ['d', 1]];
    const out = [];
    for (let t = 1; t <= 41; t++) {
        r.advance(1000);
        out.push([t, r.step([...front, ...at(t)]).groups.length]);
    }
    assert.equal(out.find(([, n]) => n === 2)[0], 31);                         // the gap opened at 1 s
    assert.ok(out.filter(([t]) => t >= 31).every(([, n]) => n === 2));
});

test('the hold survives a group\'s puller dropping to its back every 10 s, on both sides of it: split at 30 s', () => {
    // z alone 40 m ahead of a group of four that rotates (its front rider to its back every 10 s); me 40 m behind
    // the four. Boundary 1 has the rotating group right behind it (the old keying by that rider restarted it every
    // 10 s), boundary 2 has it ahead.
    const r = runner();
    const ids4 = ['a', 'b', 'c', 'd'];
    r.step([['z', 8], ['a', 6], ['b', 4], ['c', 2], ['d', 1], ['me', -1]]);   // warm, together
    const out = [];
    for (let t = 1; t <= 41; t++) {
        const k = Math.floor(t / 10) % 4;
        const order = [...ids4.slice(k), ...ids4.slice(0, k)];
        r.advance(1000);
        const st = r.step([['z', 46], ...order.map((id, j) => [id, 6 - 2 * j]), ['me', -40]]);
        out.push([t, st.groups.length]);
    }
    assert.equal(out.find(([, n]) => n > 1)[0], 31);                          // both gaps opened at 1 s
    assert.ok(out.filter(([t]) => t >= 31).every(([, n]) => n === 3));
});

test('a rider joining the riders ahead of a gap keeps its hold: split at 30 s from the gap (final review I1)', () => {
    // Before the review the hold was keyed by the riders ahead and started over here (then an accepted cost): the
    // groups stayed one until 30 s after d joined (50 s).
    const r = runner();
    r.step([['a', 6], ['b', 4], ['c', 2], ['me', 0]]);                       // warm, together
    r.advance(1000);
    r.step([['a', 46], ['b', 44], ['c', 42], ['me', 0]]);                    // the gap opens at 1 s
    r.advance(20000);
    let st = r.step([['a', 46], ['b', 44], ['c', 42], ['d', 41], ['me', 0]]); // d appears ahead at 21 s
    assert.equal(st.groups.length, 1);
    r.advance(9000);
    st = r.step([['a', 46], ['b', 44], ['c', 42], ['d', 41], ['me', 0]]);
    assert.equal(st.groups.length, 1);                                       // 30 s: 29 s since the gap opened
    r.advance(1000);
    st = r.step([['a', 46], ['b', 44], ['c', 42], ['d', 41], ['me', 0]]);
    assert.deepEqual(ids(st), [['a', 'b', 'c', 'd'], ['me']]);              // 31 s
    r.advance(19000);
    st = r.step([['a', 46], ['b', 44], ['c', 42], ['d', 41], ['me', 0]]);
    assert.equal(st.groups.length, 2);                                       // 50 s
});

// ---------- a boundary keeps its hold (final review I1, 27 Nov 2026) ----------
// A group line belongs to the stretch of empty road between two groups, not to the riders on either side of it:
// riders crossing it, joining or leaving either side, and riders new to the road must not merge groups that are
// already apart.

// A front group of five 98-90 m ahead (needed 4: the reference group), me and c1 behind; r between at rx.
const apart = rx => [['a1', 98], ['a2', 96], ['a3', 94], ['a4', 92], ['a5', 90], ['r', rx], ['me', 0], ['c1', -2]];

test('a rider dropping back from the reference group to my dropped pair 90 m behind: the groups never merge', () => {
    const r = runner();
    for (let t = 0; t < 40; t++) {                  // settled: [a1..a5, r] | [me, c1], held
        r.step(apart(88));
        r.advance(1000);
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5', 'r'], ['me', 'c1']]);
    // r drops back to us at 3 m/s: from 88 to -4 in 31 s, then rides with us
    let rx = 88;
    for (let t = 0; t < 70; t++) {
        rx = Math.max(-4, rx - 3);
        const st = r.step(apart(rx));
        r.advance(1000);
        assert.equal(st.outside, true, `t ${t} r ${rx}`);
        assert.deepEqual(st.groups[st.ref].ids.filter(id => id !== 'r'), ['a1', 'a2', 'a3', 'a4', 'a5'], `t ${t}`);
        assert.ok(st.groups.length >= 2, `t ${t}`);
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5'], ['me', 'c1', 'r']]);
    // r left the front group as any rider does: in it until his own gap to it had held 30 s
    const r2 = runner();
    for (let t = 0; t < 40; t++) {
        r2.step(apart(88));
        r2.advance(1000);
    }
    const out = [];
    rx = 88;
    for (let t = 1; t <= 70; t++) {
        rx = Math.max(45, rx - 1);                  // 1 m/s: 31 m behind a5 from t 29 (x 59), 45-59 m ahead of me
        out.push([t, r2.step(apart(rx)).groups.length]);
        r2.advance(1000);
    }
    assert.deepEqual(out.filter(([, n]) => n === 3).map(([t]) => t)[0], 29 + 30);
});

test('a rider bridging up from my group to the front group: my group stays apart from it', () => {
    const r = runner();
    for (let t = 0; t < 40; t++) {
        r.step(apart(-4));
        r.advance(1000);
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5'], ['me', 'c1', 'r']]);
    let rx = -4;
    for (let t = 0; t < 70; t++) {
        rx = Math.min(88, rx + 3);
        const st = r.step(apart(rx));
        r.advance(1000);
        assert.equal(st.outside, true, `t ${t} r ${rx}`);
        assert.ok(!st.groups[st.ref].ids.includes('me'), `t ${t}`);
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5', 'r'], ['me', 'c1']]);
});

test('a plan rider first seen 500 m behind the reference group is a group of his own at once', () => {
    const riderIds = new Set(['a', 'b', 'c', 'd', 'e', 'me', 'late']);
    const r = runner({riderIds});
    const tight = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', 2], ['me', 0]];
    for (let t = 0; t < 40; t++) {
        r.step(tight);
        r.advance(1000);
    }
    for (let t = 0; t < 40; t++) {
        const st = r.step([...tight, ['late', -500]]);
        r.advance(1000);
        assert.deepEqual(ids(st), [['a', 'b', 'c', 'd', 'e', 'me'], ['late']], `t ${t}`);
        assert.equal(st.ref, 0);
        assert.equal(st.outside, false);
    }
    // ... and the same ahead of it, and between two groups that are apart
    for (const x of [600, 100]) {
        const r2 = runner({riderIds});
        for (let t = 0; t < 40; t++) {
            r2.step([['a', 200], ['b', 198], ['c', 196], ['d', 194], ['me', 0]]);
            r2.advance(1000);
        }
        const st = r2.step([['a', 200], ['b', 198], ['c', 196], ['d', 194], ['late', x], ['me', 0]]);
        assert.equal(st.groups.length, 3, `late at ${x}`);
        assert.equal(st.outside, true, `late at ${x}`);
    }
});

test('a ghost whose data comes back 1 km behind: the front group and mine 200 m back stay apart', () => {
    const F = [['a1', 200], ['a2', 198], ['a3', 196], ['a4', 194], ['g', 192]];
    const mine = [['me', 0], ['c1', -2]];
    const r = runner();
    for (let t = 0; t < 40; t++) {
        r.step([...F, ...mine]);
        r.advance(1000);
    }
    for (let t = 0; t < 10; t++) {                  // g's data stops: a ghost in the front group
        r.step([...F.slice(0, 4), ...mine]);
        r.advance(1000);
    }
    assert.deepEqual(r.st.groups[0].ghost, ['g']);
    for (let t = 0; t < 40; t++) {
        const st = r.step([...F.slice(0, 4), ...mine, ['g', -1000]]);
        r.advance(1000);
        assert.deepEqual(ids(st), [['a1', 'a2', 'a3', 'a4'], ['me', 'c1'], ['g']], `t ${t}`);
        assert.equal(st.outside, true, `t ${t}`);
    }
});

test('a plan swap that removes or adds a rider ahead keeps me outside, 190 m back', () => {
    const F = [['a1', 200], ['a2', 198], ['a3', 196], ['a4', 194], ['a5', 192]];
    const list = [...F, ['sub', 190], ['me', 0], ['c1', -2]];
    const before = new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'me', 'c1']);
    for (const [label, after] of [['a5 removed', new Set(['a1', 'a2', 'a3', 'a4', 'me', 'c1'])],
                                  ['sub added', new Set([...before, 'sub'])]]) {
        const r = runner();
        for (let t = 0; t < 40; t++) {
            r.step(list, {riderIds: before});
            r.advance(1000);
        }
        assert.equal(r.st.outside, true, label);
        for (let t = 0; t < 40; t++) {
            const st = r.step(list, {riderIds: after});
            r.advance(1000);
            assert.equal(st.outside, true, `${label} t ${t}`);
            assert.equal(st.groups.length, 2, `${label} t ${t}`);
        }
    }
});

test('a rider whose data drops for a step inside a gap that is opening does not hold it early', () => {
    // e falls 31 m behind d at 1 s; his data is missing at 10 s (a ghost) and back at 11 s: the split still at 31 s.
    const r = runner();
    r.step([['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', 2], ['me', 0]]);
    const open = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -27], ['me', -29]];
    const out = [];
    for (let t = 1; t <= 35; t++) {
        r.advance(1000);
        const list = t === 10 ? open.filter(([id]) => id !== 'e') : open;
        out.push([t, r.step(list).groups.length]);
    }
    assert.equal(out.find(([, n]) => n === 2)[0], 31);
});

// I am the rider crossing a gap (re-review, 28 Nov 2026). x is measured from me, so my end of the old and the new gap
// sits at 0 in both steps; the hand-over is matched on the course instead (the other riders' common move).
// A at 200..192 on the course, the pair c1, c2 at 100, 98; me at p. Positions relative to me.
const course = p => [['a1', 200], ['a2', 198], ['a3', 196], ['a4', 194], ['a5', 192], ['c1', 100], ['c2', 98], ['me', p]]
    .map(([id, x]) => [id, x - p]);

test('I drop from the reference group to a pair held 94 m behind it: the pair never joins the reference group', () => {
    const r = runner();
    const pAt = s => (s < 40 ? 190 : Math.max(96, 190 - 3 * (s - 40)));      // within 30 m of the pair from s 60
    for (let s = 0; s < 120; s++) {
        const st = r.step(course(pAt(s)));
        r.advance(1000);
        assert.ok(!st.groups[st.ref].ids.includes('c1') && !st.groups[st.ref].ids.includes('c2'), `s ${s}`);
        if (s >= 60) {                              // within 30 m of the pair: with it, outside
            assert.equal(st.outside, true, `s ${s}`);
        }
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5'], ['c1', 'c2', 'me']]);
});

test('I bridge up from the pair to the reference group 94 m ahead: the pair never joins it', () => {
    const r = runner();
    const pAt = s => (s < 40 ? 96 : Math.min(190, 96 + 3 * (s - 40)));       // within 30 m of a5 from s 62
    for (let s = 0; s < 120; s++) {
        const st = r.step(course(pAt(s)));
        r.advance(1000);
        assert.ok(!st.groups[st.ref].ids.includes('c1') && !st.groups[st.ref].ids.includes('c2'), `s ${s}`);
        if (s >= 62) {                              // within 30 m of a5: in the reference group at once
            assert.equal(st.outside, false, `s ${s}`);
        }
    }
    assert.deepEqual(ids(r.st), [['a1', 'a2', 'a3', 'a4', 'a5', 'me'], ['c1', 'c2']]);
});

test('a ghost back within 30 m of his projected place is not new to the road: his gap waits the 30 s', () => {
    // e drifts off the back at 1 m/s; his data drops s 22-29 (a ghost at -23) and is back at s 30, 32 m behind me.
    // Counted as new, his gap was held at once (split at s 30); it opened at s 30, so the split comes at s 60.
    // (Back more than GROUP_LINK_M from where he was projected, he is new: 'a ghost whose data comes back 1 km ...'.)
    const r = runner();
    for (let s = 0; s < 10; s++) {
        r.step([['a', 6], ['b', 4], ['c', 2], ['me', 0], ['e', -2]]);
        r.advance(1000);
    }
    const out = [];
    for (let s = 0; s < 70; s++) {
        const list = [['a', 6], ['b', 4], ['c', 2], ['me', 0], ...(s >= 22 && s < 30 ? [] : [['e', -2 - s]])];
        out.push([s, r.step(list).groups.length]);
        r.advance(1000);
    }
    assert.equal(out.find(([, n]) => n === 2)[0], 60);
});

test('riders crossing the line keep the groups behind them split: the finished are part of the front set', () => {
    // a, b | c, d | e, me with 60 m gaps held; needed 4: the time rider d, I am outside. a and b cross the line.
    const r = runner({remaining: 1000});
    const list = [['a', 130], ['b', 128], ['c', 68], ['d', 66], ['e', 6], ['me', 0]];
    const extra = Object.fromEntries(list.map(([id, x]) => [id, {eventDistance: x}]));
    r.step(list.map(([id]) => [id, 0]), {extra: Object.fromEntries(list.map(([id]) => [id, {eventDistance: 0}]))});
    r.advance(1000);
    r.step(list, {extra});
    r.advance(30000);
    let st = r.step(list, {extra});
    assert.deepEqual(ids(st), [['a', 'b'], ['c', 'd'], ['e', 'me']]);
    assert.equal(st.outside, true);
    // 100 m to my line: a and b (130 and 128 m ahead of me) are past it, c and d (68, 66) are not
    for (let k = 0; k < 5; k++) {
        r.advance(1000);
        st = r.step(list, {extra, remaining: 100});
        assert.deepEqual(st.finished, ['a', 'b']);
        assert.deepEqual(ids(st), [['c', 'd'], ['e', 'me']], `step ${k}`);
        assert.equal(st.timeId, 'd');
        assert.equal(st.outside, true, `step ${k}`);
    }
    // 60 m to my line: c and d are past it too, the team's time is set
    r.advance(1000);
    st = r.step(list, {extra, remaining: 60});
    assert.deepEqual(st.finished, ['a', 'b', 'c', 'd']);
    assert.equal(st.done, true);
    assert.equal(st.outside, false);
});

test('a gap closes at once', () => {
    const r = runner();
    const open = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -27], ['me', -29]];
    r.step(open);
    r.advance(30000);
    assert.equal(r.step(open).groups.length, 2);
    r.advance(1000);
    const closed = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -25], ['me', -27]];   // 29 m
    const st = r.step(closed);
    assert.equal(st.groups.length, 1);
    assert.deepEqual(st.split, []);
});

test('a gap of exactly 30 m is no split', () => {
    const r = runner();
    const list = [['a', 10], ['b', -20], ['me', -21]];
    r.step(list);
    r.advance(40000);
    assert.equal(r.step(list).groups.length, 1);
});

test('oneGroup: one group and no timers; the hold starts at the first free step', () => {
    const r = runner();
    const list = [['a', 500], ['b', 300], ['me', 0]];
    r.step(list, {oneGroup: true});
    r.advance(60000);
    let st = r.step(list, {oneGroup: true});
    assert.equal(st.groups.length, 1);              // one group, no timers, however long and far
    assert.deepEqual(st.split, []);
    r.advance(1000);
    st = r.step(list);
    assert.equal(st.groups.length, 1);
    r.advance(30000);
    assert.equal(r.step(list).groups.length, 3);
});

test('F22 shape', () => {
    const r = runner();
    const front = [['p1', 730], ['p2', 728], ['p3', 726], ['p4', 724], ['p5', 722], ['p6', 701]];
    // the 6 front riders at 730..701 (with gaps under 30 m), one at 293, me at 0 with one at -3,
    // one at -311, one at -1117
    const list = [...front, ['p7', 293], ['me', 0], ['p8', -3], ['p9', -311], ['p10', -1117]];
    r.step(list);
    r.advance(30000);
    const st = r.step(list);
    assert.equal(st.groups.length, 5);
    assert.equal(st.ref, 0);
    assert.equal(st.outside, true);
    assert.equal(st.ahead, false);
    assert.equal(st.me.m, 701);
    assert.equal(st.gaps[1].m, 408);
    assert.equal(st.gaps[1].ahead, false);
    assert.equal(st.gaps[0], undefined);
    assert.deepEqual(st.groups[2].ids, ['me', 'p8']);
});

test('time rider when the front breaks', () => {
    const r = runner();
    // front 4 split 2 + 2, needed 4: the time rider is the 4th, in the rear pair
    const list = [['a', 200], ['b', 198], ['c', 100], ['d', 98], ['me', 0]];
    r.step(list);
    r.advance(30000);
    const st = r.step(list);
    assert.deepEqual(ids(st), [['a', 'b'], ['c', 'd'], ['me']]);
    assert.equal(st.timeId, 'd');
    assert.equal(st.ref, 1);
    assert.equal(st.gaps[0].ahead, true);
    assert.equal(st.gaps[0].m, 98);                 // from the group's last rider (b, 198) to the reference's first (c, 100)
    assert.equal(st.gaps[2].ahead, false);
    assert.equal(st.gaps[2].m, 98);                 // from the reference's last rider (d, 98) to me
    assert.equal(st.outside, true);
    assert.equal(st.me.m, 98);
});

test('everyone alone', () => {
    const r = runner();
    const list = [['a', 250], ['b', 200], ['c', 150], ['d', 100], ['e', 50], ['me', 0]];
    r.step(list);
    r.advance(30000);
    const st = r.step(list);
    assert.equal(st.groups.length, 6);
    assert.equal(st.timeId, 'd');
    assert.equal(st.ref, 3);
    assert.equal(st.groups[st.ref].ids.length, 1);
    assert.equal(st.outside, true);
    assert.equal(st.ahead, false);
});

test('fewer riders than needed', () => {
    const r = runner();
    const list = [['a', 4], ['b', 2], ['me', 0]];
    const st = r.step(list);
    assert.equal(st.timeId, 'me');
    assert.equal(st.ref, 0);
    assert.equal(st.outside, false);
});

test('no riders at all: no throw, no time rider', () => {
    const st = G.groupsStep(null, {now: 0, positions: [], entries: {}, riderIds: new Set(['a']), selfId: 'me',
                                   needed: 4, remaining: null});
    assert.deepEqual(st.groups, []);
    assert.equal(st.timeId, null);
    assert.equal(st.ref, null);
    assert.equal(st.done, false);
    assert.equal(st.outside, false);
});

test('me ahead of the reference group: outside and ahead, with my gap', () => {
    const r = runner();
    const list = [['me', 200], ['a', 100], ['b', 98], ['c', 96], ['d', 94]];
    // me needs to be at x=0 in reality; positions are relative to me, so build them by hand
    const rel = list.map(([id, x]) => [id, id === 'me' ? 0 : x - 200]);
    r.step(rel);
    r.advance(30000);
    const st = r.step(rel);
    assert.deepEqual(ids(st), [['me'], ['a', 'b', 'c', 'd']]);
    assert.equal(st.timeId, 'c');                   // me, a, b, c: the 4th is c, in the group behind me
    assert.equal(st.ref, 1);
    assert.equal(st.outside, true);
    assert.equal(st.ahead, true);
    assert.equal(st.me.m, 100);                     // from me (0) to the reference group's first rider (-100)
    assert.equal(st.gaps[0].ahead, true);
    assert.equal(st.gaps[0].m, 100);
});


// ---------- ghosts ----------

test('ghost keeps his place', () => {
    const r = runner();
    const full = [['a', 300], ['b', 298], ['c', 296], ['d', 294], ['e', 292], ['me', 0]];
    r.step(full);
    r.advance(1000);
    // b loses his data; the group moves on 400 m
    const moved = [['a', 700], ['c', 696], ['d', 694], ['e', 692], ['me', 0]];
    r.step(moved);
    r.advance(30000);
    const st = r.step(moved);
    assert.equal(st.groups.length, 2);
    assert.deepEqual(st.groups[0].ids, ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(st.groups[0].ghost, ['b']);
    assert.equal(st.ghosts.b.anchor, 'a');
    assert.equal(st.ghosts.b.dx, -2);
    // he still counts for the time rider: 4th of a, b, c, d, e, me is d (without him it would be e)
    assert.equal(st.timeId, 'd');
});

test('ghost is dropped when his data returns', () => {
    const r = runner();
    // A warm state, everyone seen before (not a cold start, nobody new to the road): the hold runs from the gap.
    r.step([['a', 6], ['b', 4], ['c', 2], ['me', 0]]);
    r.step([['a', 300], ['b', 298], ['c', 296], ['me', 0]]);
    r.advance(1000);
    let st = r.step([['a', 310], ['c', 306], ['me', 0]]);
    assert.deepEqual(st.groups[0].ghost, ['b']);
    r.advance(1000);
    st = r.step([['a', 320], ['b', 317], ['c', 316], ['me', 0]]);
    assert.deepEqual(st.ghosts, {});
    assert.deepEqual(st.groups[0].ghost, []);
    assert.deepEqual(st.groups[0].ids, ['a', 'b', 'c', 'me']);   // (the 30 s hold has not run out for me)
});

test('ghost re-anchors when his anchor goes missing too', () => {
    const r = runner();
    // A warm state, everyone seen before (not a cold start, nobody new to the road): the hold runs from the gap.
    r.step([['a', 8], ['b', 6], ['c', 4], ['d', 2], ['me', 0]]);
    r.step([['a', 300], ['b', 298], ['c', 296], ['d', 294], ['me', 0]]);
    r.advance(1000);
    let st = r.step([['a', 310], ['c', 306], ['d', 304], ['me', 0]]);
    assert.equal(st.ghosts.b.anchor, 'a');
    r.advance(1000);
    // a goes missing as well; b is now anchored to the nearest rider with data
    st = r.step([['c', 316], ['d', 314], ['me', 0]]);
    assert.notEqual(st.ghosts.b.anchor, 'a');
    assert.equal(st.ghosts.b.anchor, 'c');
    assert.deepEqual(st.groups[0].ids, ['a', 'b', 'c', 'd', 'me']);
    assert.deepEqual(st.groups[0].ghost.sort(), ['a', 'b']);
});

test('a rider never seen is no ghost, and a ghost of a rider no longer in the plan is dropped', () => {
    const r = runner();
    const list = [['a', 10], ['b', 8], ['me', 0]];
    r.step(list);
    r.advance(1000);
    const st = G.groupsStep(r.st, {now: 1000, positions: pos([['a', 10], ['me', 0]]),
                                   entries: ents(pos([['a', 10], ['me', 0]])), riderIds: new Set(['a', 'me', 'z']),
                                   selfId: 'me', needed: 4, remaining: null});
    assert.deepEqual(st.ghosts, {});
    assert.deepEqual(ids(st), [['a', 'me']]);
});

test('starting over (initialGroups) drops the ghosts', () => {
    const r = runner();
    r.step([['a', 10], ['b', 8], ['me', 0]]);
    r.advance(1000);
    r.step([['a', 10], ['me', 0]]);
    assert.deepEqual(Object.keys(r.st.ghosts), ['b']);
    const st = G.groupsStep(G.initialGroups(), {now: 2000, positions: pos([['a', 10], ['me', 0]]),
                                                entries: ents(pos([['a', 10], ['me', 0]])),
                                                riderIds: new Set(['a', 'b', 'me']), selfId: 'me', needed: 4,
                                                remaining: null});
    assert.deepEqual(st.ghosts, {});
    assert.deepEqual(ids(st), [['a', 'me']]);
});


// ---------- the finish ----------

test('finished riders', () => {
    const r = runner({remaining: 100});
    // four riders past the line: their event distance is 100 or more ahead of mine
    const list = [['a', 130], ['b', 120], ['c', 110], ['d', 100], ['me', 0]];
    const extra = {a: {eventDistance: 130}, b: {eventDistance: 120}, c: {eventDistance: 110}, d: {eventDistance: 100}};
    const st = r.step(list, {extra});
    assert.deepEqual(st.finished, ['a', 'b', 'c', 'd']);
    assert.equal(st.done, true);
    assert.equal(st.ref, null);
    assert.equal(st.outside, false);
    assert.deepEqual(st.gaps, {});
    assert.deepEqual(ids(st), [['me']]);
    assert.equal(st.timeId, 'd');
});

test('two finished with needed 4: the time rider is the second live rider', () => {
    const r = runner({remaining: 100});
    const list = [['a', 130], ['b', 120], ['c', 60], ['d', 40], ['e', 20], ['me', 0]];
    const extra = {a: {eventDistance: 130}, b: {eventDistance: 120}, c: {eventDistance: 60}, d: {eventDistance: 40},
                   e: {eventDistance: 20}};
    const st = r.step(list, {extra});
    assert.deepEqual(st.finished, ['a', 'b']);
    assert.equal(st.done, false);
    assert.equal(st.timeId, 'd');                   // finished a, b, then c (3rd), d (4th)
    assert.equal(st.ref >= 0, true);
    assert.deepEqual(ids(st).flat(), ['c', 'd', 'e', 'me']);
});

test('finished riders stay finished and in no group when their data goes on', () => {
    const r = runner({remaining: 100});
    const list = [['a', 130], ['b', 20], ['me', 0]];
    const extra = {a: {eventDistance: 130}, b: {eventDistance: 20}};
    r.step(list, {extra});
    r.advance(1000);
    const st = r.step(list, {extra: {a: {eventDistance: 100}, b: {eventDistance: 20}}, remaining: 120});
    assert.deepEqual(st.finished, ['a']);
    assert.equal(ids(st).flat().includes('a'), false);
});

test('missing at the line counts as finished', () => {
    const r = runner({remaining: 100});
    const list = [['a', 130], ['b', 70], ['c', 60], ['me', 0]];
    const extra = {a: {eventDistance: 130}, b: {eventDistance: 70}, c: {eventDistance: 60}};
    r.step(list, {extra});
    r.advance(1000);
    // b was 30 m from the line (remaining 100 - 70); now he is gone
    const st = r.step([['a', 140], ['c', 70], ['me', 0]], {
        extra: {a: {eventDistance: 140}, c: {eventDistance: 70}}, remaining: 90});
    assert.deepEqual(st.finished, ['a', 'b']);
    assert.deepEqual(st.ghosts, {});
});

test('missing far from the line is a ghost, not finished', () => {
    const r = runner({remaining: 1000});
    const extra = {a: {eventDistance: 130}, b: {eventDistance: 70}};
    r.step([['a', 130], ['b', 70], ['me', 0]], {extra});
    r.advance(1000);
    const st = r.step([['a', 140], ['me', 0]], {extra: {a: {eventDistance: 140}}, remaining: 990});
    assert.deepEqual(st.finished, []);
    assert.deepEqual(Object.keys(st.ghosts), ['b']);
});

test('without a remaining distance nobody has finished', () => {
    const r = runner();
    r.step([['a', 130], ['b', 70], ['me', 0]]);
    r.advance(1000);
    const st = r.step([['a', 140], ['me', 0]]);
    assert.deepEqual(st.finished, []);
    assert.deepEqual(Object.keys(st.ghosts), ['b']);
});


// ---------- freeze ----------

test('freeze holds the time rider', () => {
    const r = runner();
    const together = [['a', 30], ['b', 28], ['c', 26], ['d', 24], ['e', 22], ['me', 0]];
    let st = r.step(together);
    assert.equal(st.timeId, 'd');
    assert.equal(st.outside, false);
    // the front group splits 2 + 3 and I sit in a one-man group 42 m behind it (within GROUP_FREEZE_M), held 30 s;
    // frozen
    const broken = [['a', 150], ['b', 148], ['c', 46], ['d', 44], ['e', 42], ['me', 0]];
    r.advance(1000);
    r.step(broken, {freeze: true});
    r.advance(30000);
    st = r.step(broken, {freeze: true});
    assert.equal(st.timeId, 'd');
    assert.equal(st.outside, false);
    assert.equal(st.ahead, false);
    assert.equal(st.groups.length, 3);
    assert.equal(st.ref, 1);                        // the live group holding d
    // not frozen: the same input, now outside as the group moves on
    r.advance(1000);
    st = r.step(broken);
    assert.equal(st.timeId, 'd');
    assert.equal(st.outside, true);
});

test('freeze keeps outside from before while I am apart within 50 m, and ends it once I am back in the group', () => {
    // Re-review, 28 Nov 2026 (the user: "Yes, fix both"): before, a rider who caught up on the hill stayed outside
    // with no gap (`GAP –`, no countdown) to the hill's end.
    const r = runner();
    const dropped = [['a', 230], ['b', 228], ['c', 226], ['d', 224], ['me', 0]];
    r.step(dropped);
    r.advance(30000);
    let st = r.step(dropped);
    assert.equal(st.outside, true);
    assert.equal(st.timeId, 'd');
    // I close to 40 m behind on the hill (my own group still, within GROUP_FREEZE_M): carried outside
    const near = [['a', 46], ['b', 44], ['c', 42], ['d', 40], ['me', 0]];
    for (let k = 0; k < 5; k++) {
        r.advance(1000);
        st = r.step(near, {freeze: true});
        assert.equal(st.outside, true, `step ${k}`);
        assert.deepEqual(st.me, {m: 40, s: 4}, `step ${k}`);
    }
    // I catch up to the group, frozen: inside at once, the same time rider
    const caught = [['a', 12], ['b', 10], ['c', 8], ['d', 6], ['me', 0]];
    r.advance(1000);
    st = r.step(caught, {freeze: true});
    assert.equal(st.outside, false);
    assert.equal(st.timeId, 'd');
    assert.equal(st.ref, 0);
    assert.equal(st.ahead, false);
    assert.equal(st.me, null);
    // ... and inside stays carried while I drop 40 m back again on the hill (the split held)
    r.advance(1000);
    r.step(near, {freeze: true});
    r.advance(30000);
    st = r.step(near, {freeze: true});
    assert.equal(st.groups.length, 2);
    assert.equal(st.outside, false);
});

test('freeze with an unknown time rider falls back to the normal pick', () => {
    const r = runner();
    r.step([['a', 6], ['b', 4], ['me', 0]]);
    r.advance(1000);
    // prev.timeId was 'me' (fewer than needed); now we have more riders and freeze with a known one: stays
    let st = r.step([['a', 8], ['b', 6], ['c', 4], ['d', 3], ['me', 0]], {freeze: true});
    assert.equal(st.timeId, 'me');
    // a prev.timeId that left the plan: normal pick
    st = G.groupsStep(st, {now: 3000, positions: pos([['a', 8], ['b', 6], ['c', 4], ['d', 3]]),
                           entries: ents(pos([['a', 8], ['b', 6], ['c', 4], ['d', 3]])),
                           riderIds: new Set(['a', 'b', 'c', 'd']), selfId: 'me', needed: 4, remaining: null,
                           freeze: true});
    assert.equal(st.timeId, 'd');
});

test('freeze: ahead and my gap take their direction from where I really am; outside stays carried (M1)', () => {
    // dropped behind (outside, not ahead), then frozen while I ride 40 m clear in front of the group (within
    // GROUP_FREEZE_M: the freeze holds)
    const r = runner();
    const dropped = [['a', 230], ['b', 228], ['c', 226], ['d', 224], ['me', 0]];
    r.step(dropped);
    r.advance(30000);
    let st = r.step(dropped);
    assert.equal(st.outside, true);
    assert.equal(st.ahead, false);
    // Their data stops (ghosts at their place, 230 m ahead) and comes back 40 m behind me: new to the road, so their
    // gap holds at once. (Riding past them I would be in their group on the way, and inside: re-review, 28 Nov 2026.)
    r.advance(1000);
    r.step([['me', 0]], {freeze: true});
    const clear = [['me', 0], ['a', -40], ['b', -42], ['c', -44], ['d', -46]];
    r.advance(1000);
    r.step(clear, {freeze: true});
    r.advance(30000);
    st = r.step(clear, {freeze: true});
    assert.deepEqual(ids(st), [['me'], ['a', 'b', 'c', 'd']]);
    assert.equal(st.ref, 1);
    assert.equal(st.outside, true);                 // frozen: carried
    assert.equal(st.ahead, true);                   // from where my group really is (not carried)
    assert.deepEqual(st.me, {m: 40, s: 4});         // from me (0) to the reference group's first rider (-40), not -46
});

test('freeze ends over GROUP_FREEZE_M: holds with me 40 m behind, released at 60 m once the split holds', () => {
    // User, 28 Nov 2026: "Ab 50 m Abstand". Me in the group, then 40 m behind it on the hill (frozen), then 60 m.
    const r = runner();
    const group = x => [['a', x + 6], ['b', x + 4], ['c', x + 2], ['d', x], ['me', 0]];
    r.step(group(2));
    r.advance(1000);
    let st;
    for (let t = 0; t < 40; t++) {                  // 40 m behind d: my own group from 30 s, but frozen inside
        st = r.step(group(40), {freeze: true});
        r.advance(1000);
    }
    assert.deepEqual(ids(st), [['a', 'b', 'c', 'd'], ['me']]);
    assert.equal(st.outside, false);
    assert.equal(st.timeId, 'd');
    assert.equal(st.me, null);
    st = r.step(group(60), {freeze: true});         // 60 m: the freeze ends, the live groups decide
    assert.equal(st.outside, true);
    assert.equal(st.ahead, false);
    assert.equal(st.timeId, 'd');
    assert.deepEqual(st.me, {m: 60, s: 5});
    // Over 50 m before the split holds: no line yet, so I am still in the group (live and frozen agree).
    const r2 = runner();
    r2.step(group(2));
    r2.advance(1000);
    st = r2.step(group(60), {freeze: true});
    assert.equal(st.groups.length, 1);
    assert.equal(st.outside, false);
    // Ahead: 60 m clear in front of the group (from me to its first rider), frozen outside behind before: released.
    const r3 = runner();
    const behind = [['a', 230], ['b', 228], ['c', 226], ['d', 224], ['me', 0]];
    r3.step(behind);
    r3.advance(30000);
    assert.equal(r3.step(behind).outside, true);
    r3.advance(1000);
    const ahead = [['me', 0], ['a', -60], ['b', -62], ['c', -64], ['d', -66]];
    r3.step(ahead, {freeze: true});
    r3.advance(30000);
    st = r3.step(ahead, {freeze: true});
    assert.equal(st.outside, true);
    assert.equal(st.ahead, true);
    assert.deepEqual(st.me, {m: 60, s: 5});
    // ... and back within 50 m (still apart), frozen again: carried from the step before (outside), as before the rule.
    r3.advance(1000);
    st = r3.step([['me', 0], ['a', -40], ['b', -42], ['c', -44], ['d', -46]], {freeze: true});
    assert.equal(st.groups.length, 2);
    assert.equal(st.outside, true);
    assert.deepEqual(st.me, {m: 40, s: 4});
});

test('a bad needed is clamped to 1 and never throws (M2)', () => {
    const positions = pos([['a', 6], ['b', 4], ['me', 0]]);
    for (const needed of [0, -3, NaN, undefined]) {
        const st = G.groupsStep(null, {now: 0, positions, entries: ents(positions), riderIds: new Set(['a', 'b', 'me']),
                                       selfId: 'me', needed, remaining: null});
        assert.equal(st.timeId, 'a', `needed ${needed}`);
        assert.equal(st.ref, 0, `needed ${needed}`);
    }
});

test('a ghost finishes when his projected place passes the line (M3)', () => {
    // b's data stops 972 m before the line; he rides on with the group and finishes when it reaches the line
    const r = runner({remaining: 1000});
    const at = list => ({extra: Object.fromEntries(list.map(([id, x]) => [id, {eventDistance: x}]))});
    const full = [['a', 30], ['b', 28], ['c', 26], ['me', 0]];
    r.step(full, at(full));
    r.advance(1000);
    const noB = [['a', 30], ['c', 26], ['me', 0]];
    let st = r.step(noB, at(noB));
    assert.deepEqual(Object.keys(st.ghosts), ['b']);
    // 29 m to my line: a (30 m ahead) is past it, b's projected place (28 m ahead, now on c) is not
    r.advance(1000);
    const noA = [['c', 26], ['me', 0]];
    st = r.step(noA, {...at(noA), remaining: 29});
    assert.deepEqual(st.finished, ['a']);
    assert.deepEqual(Object.keys(st.ghosts), ['b']);
    // 27 m to my line: b's projected place (28 m ahead) is past it
    r.advance(1000);
    st = r.step(noA, {...at(noA), remaining: 27});
    assert.deepEqual(st.finished, ['a', 'b']);
    assert.deepEqual(st.ghosts, {});
    assert.deepEqual(ids(st).flat(), ['c', 'me']);
});


// ---------- gap seconds ----------

test('gap seconds from Sauce', () => {
    const r = runner();
    const list = [['a', 1000], ['b', 998], ['c', 996], ['d', 994], ['e', 261], ['f', 259], ['me', 0]];
    // note: the time rider is the 4th: 'd', the reference group is the front group; 'e' is its first-behind
    r.step(list);
    r.advance(30000);
    const extra = {d: {gapS: 0}, e: {gapS: 68.9}};
    let st = r.step(list, {extra});
    assert.equal(st.gaps[1].m, 733);
    assert.equal(st.gaps[1].s, 69);
    // without gapS: metres / speed, 733 m at 40 km/h = 66 s
    st = r.step(list);
    assert.equal(st.gaps[1].s, 66);
});

test('gap seconds: no speed, no seconds', () => {
    const r = runner();
    const list = [['a', 1000], ['b', 998], ['c', 996], ['d', 994], ['e', 261], ['me', 0]];
    r.step(list);
    r.advance(30000);
    const st = r.step(list, {extra: {e: {speedKmh: 5}}});
    assert.equal(st.gaps[1].s, null);
    assert.equal(st.gaps[1].m, 733);
});

test('the alarm gap of me uses my gapS as 0 and the speed of the rear rider', () => {
    const r = runner();
    const list = [['a', 130], ['b', 128], ['c', 126], ['d', 124], ['me', 0]];
    r.step(list);
    r.advance(30000);
    let st = r.step(list, {extra: {d: {gapS: 11.4}}});
    assert.equal(st.me.m, 124);
    assert.equal(st.me.s, 11);
    // without gapS: 124 m at my 40 km/h = 11 s
    st = r.step(list);
    assert.equal(st.me.s, 11);
    // my speed 9 km/h: none
    st = r.step(list, {extra: {me: {speedKmh: 9}}});
    assert.equal(st.me.s, null);
});


// ---------- bench rider ----------

test('bench rider not grouped', () => {
    const positions = pos([['a', 6], ['b', 4], ['c', 3], ['d', 2], ['me', 0]]);
    const st = G.groupsStep(null, {now: 0, positions, entries: ents(positions),
                                   riderIds: new Set(['a', 'b', 'c', 'd']), selfId: 'me', needed: 4, remaining: null});
    assert.deepEqual(ids(st), [['a', 'b', 'c', 'd']]);
    assert.equal(st.outside, false);
    assert.equal(st.me, null);
    assert.equal(st.timeId, 'd');
});

test('non-plan riders in positions are ignored', () => {
    const positions = pos([['a', 6], ['x', 5], ['me', 0]]);
    const st = G.groupsStep(null, {now: 0, positions, entries: ents(positions), riderIds: new Set(['a', 'me']),
                                   selfId: 'me', needed: 4, remaining: null});
    assert.deepEqual(ids(st), [['a', 'me']]);
});



test('cold start: a gap on a fresh state\'s first step counts as held; a warm state waits the 30 s', () => {
    // A window opened mid-race: a rider 270 m ahead is his own group from the first step.
    const list = [['a', 270], ['b', 6], ['c', 4], ['d', 2], ['me', 0]];
    let st = runner().step(list);
    assert.deepEqual(ids(st), [['a'], ['b', 'c', 'd', 'me']]);
    assert.equal(st.timeId, 'd');                   // a, b, c, d: the reference group is ours
    assert.equal(st.ref, 1);
    assert.equal(st.outside, false);
    // started over (initialGroups) is cold too
    st = G.groupsStep(G.initialGroups(), {now: 5000, positions: pos(list), entries: ents(pos(list)), needed: 4,
                                          riderIds: new Set(list.map(([id]) => id)), selfId: 'me', remaining: null});
    assert.equal(st.groups.length, 2);
    // warm (a road order from the step before, a seen before): the same gap waits GROUP_HOLD_MS. (Had a not been seen
    // before, he would be new to the road, his gap a cold start of his own: see 'a plan rider first seen 500 m ...'.)
    const r = runner();
    r.step([['a', 8], ['b', 6], ['c', 4], ['d', 2], ['me', 0]]);
    r.advance(1000);
    st = r.step(list);
    assert.equal(st.groups.length, 1);
    r.advance(G.GROUP_HOLD_MS);
    st = r.step(list);
    assert.equal(st.groups.length, 2);
});

// ---------- groupsOf (the wiring for turns.mjs) ----------

test('groupsOf: entries from the nearby list, the reference group\'s chain and present with fresh ghosts, restart', () => {
    const near = (id, x, more = {}) => ({athleteId: id, gap: 0.1 * x, state: {speed: 40, eventDistance: 1000 + x}, ...more});
    const riderIds = new Set(['1', '2', '3', 'me']);
    const base = {riderIds, selfId: 'me', needed: 4, remaining: 500};
    const list = [near(1, 6), near(2, 4), near(3, 2), near('me', 0, {gap: undefined})];
    const positions = pos([['1', 6], ['2', 4], ['3', 2], ['me', 0]]);
    let g = G.groupsOf(null, {...base, now: 0, positions, nearby: list});
    assert.deepEqual(g.chain.map(c => c.id), ['1', '2', '3', 'me']);
    assert.deepEqual(g.present, ['1', '2', '3', 'me']);
    assert.deepEqual(g.st.rem, {1: 494, 2: 496, 3: 498, me: 500});      // event distance read from state
    // rider 2's data stops: a ghost, present while fresh, not in the chain (no data)
    const p2 = pos([['1', 6], ['3', 2], ['me', 0]]);
    const l2 = [near(1, 6), near(3, 2), near('me', 0)];
    g = G.groupsOf(g.st, {...base, now: 1000, positions: p2, nearby: l2});
    assert.deepEqual(g.chain.map(c => c.id), ['1', '3', 'me']);
    assert.deepEqual(g.present, ['1', '3', 'me', '2']);
    g = G.groupsOf(g.st, {...base, now: 1000 + G.GROUP_HOLD_MS, positions: p2, nearby: l2});
    assert.deepEqual(g.present, ['1', '3', 'me']);
    assert.deepEqual(g.st.groups[g.st.ref].ghost, ['2']);
    // restart: a clean state, the ghost gone
    g = G.groupsOf(g.st, {...base, now: 40000, positions: p2, nearby: l2, restart: true});
    assert.deepEqual(g.st.ghosts, {});
    // Sauce's gap: gapS in seconds, null when missing; my own is 0 in the gaps (needed 3: the time rider is 3)
    const far = pos([['1', 300], ['2', 298], ['3', 296], ['me', 0]]);
    const lf = [near(1, 300), near(2, 298), near(3, 296), near('me', 0, {gap: undefined})];
    g = G.groupsOf(null, {...base, needed: 3, now: 0, positions: far, nearby: lf});
    g = G.groupsOf(g.st, {...base, needed: 3, now: G.GROUP_HOLD_MS, positions: far, nearby: lf});
    assert.equal(g.st.outside, true);
    assert.deepEqual(g.st.me, {m: 296, s: 30});      // |29.6 - 0| s from Sauce's gap (by speed: 27 s)
    // no reference group (nobody): chain and present null
    g = G.groupsOf(null, {...base, now: 0, positions: [], nearby: []});
    assert.deepEqual([g.chain, g.present], [null, null]);
});

// ---------- purity and the recorder ----------

test('groupsStep does not change its previous state', () => {
    const base = {now: 0, selfId: 'me', needed: 4, remaining: null, riderIds: new Set(['a', 'b', 'me'])};
    const p1 = pos([['a', 100], ['b', 20], ['me', 0]]);
    const prev = G.groupsStep(null, {...base, positions: p1, entries: ents(p1)});
    const snapshot = JSON.stringify(prev);
    const p2 = pos([['a', 110], ['me', 0]]);
    G.groupsStep(prev, {...base, now: 40000, positions: p2, entries: ents(p2)});
    assert.equal(JSON.stringify(prev), snapshot);
});

test('groupsDet: the recorder shape', () => {
    const r = runner();
    const list = [['a', 130], ['b', 128], ['c', 126], ['d', 124], ['me', 0]];
    r.step(list);
    r.advance(30000);
    const st = r.step(list);
    // The time rider as a list of one (none: empty), so the server's rider removal (logs.mjs withoutRiders, which
    // clears IDs in lists and ID fields only) takes him out of it too.
    assert.deepEqual(G.groupsDet(st), {g: [['a', 'b', 'c', 'd'], ['me']], ref: 0, time: ['d'], out: true, ahead: false,
                                       done: false});
    assert.deepEqual(G.groupsDet(G.initialGroups()).time, []);
});

// ---------- params (engine settings) ----------

test('groupsStep: params.GROUP_LINK_M splits a 25 m gap (20: two groups; the default 30: one)', () => {
    const list = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -21], ['me', -23]];   // 25 m between d and e
    for (const [params, groups] of [[undefined, 1], [{}, 1], [{GROUP_LINK_M: 30}, 1], [{GROUP_LINK_M: 20}, 2]]) {
        const r = runner({params});
        r.step(list);
        r.advance(30000);
        assert.equal(r.step(list).groups.length, groups, JSON.stringify(params));
    }
});

test('groupsStep: params.GROUP_HOLD_MS is the hold of a split', () => {
    // The hold: a 40 m gap seen first (not new) splits after the hold; with 10 s it splits at 10 s, not at 5 s.
    const list = [['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -36], ['me', -38]];
    const mk = params => {
        const r = runner({params});
        r.step(list.slice(0, 4).concat([['e', 2], ['me', 0]]));       // together first
        r.advance(1000);
        r.step(list);
        return r;
    };
    for (const [params, ms, groups] of [[undefined, 29000, 1], [{GROUP_HOLD_MS: 10000}, 9000, 1], [{GROUP_HOLD_MS: 10000}, 10000, 2]]) {
        const r = mk(params);
        r.advance(ms);
        assert.equal(r.step(list).groups.length, groups, `${JSON.stringify(params)} ${ms}`);
    }
});

test('groupsStep: params {} and no params give the same state (a whole ride of steps)', () => {
    const rides = params => {
        const r = runner({params});
        const out = [];
        for (let k = 0; k < 50; k++) {
            r.advance(1000);
            out.push(r.step([['a', 10], ['b', 8], ['c', 6], ['d', 4], ['e', -21 - k], ['me', -23 - k]]));
        }
        return out;
    };
    const base = rides(undefined);
    assert.ok(base.some(st => st.groups.length === 2));
    assert.deepEqual(rides(null), base);
    assert.deepEqual(rides(Object.freeze({})), base);
});

test('groupsOf: params.GROUP_LINK_M and GROUP_HOLD_MS reach the step and the ghosts\' hold', () => {
    const riderIds = new Set(['a', 'b', 'me']);
    const mk = (x, params) => {
        const positions = [{id: 'a', x: 100}, {id: 'b', x}, {id: 'me', x: x - 2}];
        const nearby = positions.map(p => ({athleteId: p.id, state: {speed: 40, eventDistance: 0}}));
        return {positions, nearby, riderIds, selfId: 'me', needed: 3, remaining: null, params};
    };
    // b 25 m behind a, me next to b: two groups at once with GROUP_LINK_M 20 (first sight), one with the default.
    assert.equal(G.groupsOf(null, {now: 0, ...mk(75, undefined)}).st.groups.length, 1);
    assert.equal(G.groupsOf(null, {now: 0, ...mk(75, {GROUP_LINK_M: 20})}).st.groups.length, 2);
    // A ghost stays in `present` for GROUP_HOLD_MS: 8 s after he went missing, a 5 s hold has dropped him.
    const ghosted = params => {
        let g = G.groupsOf(null, {now: 0, ...mk(98, params)});
        const gone = {...mk(98, params), positions: [{id: 'a', x: 100}, {id: 'me', x: 96}]};
        for (const now of [1000, 9000]) {
            g = G.groupsOf(g.st, {now, ...gone});
        }
        return g.present;
    };
    assert.deepEqual(ghosted(undefined), ['a', 'me', 'b']);
    assert.deepEqual(ghosted({GROUP_HOLD_MS: 5000}), ['a', 'me']);
});

test('groupsStep: params.GROUP_FIN_M decides finished or ghost for a rider whose data stops 70 m from the line', () => {
    const riderIds = new Set(['a', 'b', 'me']);
    const step = (prev, positions, params) => G.groupsStep(prev, {now: prev ? 1000 : 0, positions: pos(positions), riderIds,
        selfId: 'me', needed: 3, remaining: 100, params,
        entries: {a: {speedKmh: 40, eventDistance: 30}, b: {speedKmh: 40, eventDistance: 30}, me: {speedKmh: 40, eventDistance: 0}}});
    const ghostOrDone = params => {
        const st = step(null, [['a', 12], ['b', 10], ['me', 0]], params);
        const next = step(st, [['a', 12], ['me', 0]], params);
        return [next.finished, Object.keys(next.ghosts)];
    };
    assert.deepEqual(ghostOrDone(undefined), [[], ['b']]);          // 70 m to go: a ghost (default 50 m)
    assert.deepEqual(ghostOrDone({GROUP_FIN_M: 80}), [['b'], []]);  // 70 m is within 80 m: he has finished
});

test('groupsStep: params.GROUP_MIN_KMH is the speed under which a gap has no seconds from metres and speed', () => {
    // Me 100 m ahead of the reference group; its first rider rides 8 km/h, Sauce gives no gap in seconds.
    const rel = [['me', 0], ['a', -100], ['b', -102], ['c', -104], ['d', -106]];
    const me = (params, kmh) => {
        const r = runner({params});
        r.step(rel, {extra: {a: {speedKmh: kmh}}});
        r.advance(30000);
        return r.step(rel, {extra: {a: {speedKmh: kmh}}}).me;
    };
    assert.deepEqual(me(undefined, 8), {m: 100, s: null});                  // under the default 10 km/h
    assert.deepEqual(me({GROUP_MIN_KMH: 5}, 8), {m: 100, s: 45});            // 100 m at 8 km/h
    assert.deepEqual(me(undefined, 12), {m: 100, s: 30});
    assert.deepEqual(me({GROUP_MIN_KMH: 15}, 12), {m: 100, s: null});
});

test('groupsStep: params.GROUP_FREEZE_M is how far apart the freeze still holds the time rider (42 m: held, not with 30)', () => {
    const together = [['a', 30], ['b', 28], ['c', 26], ['d', 24], ['e', 22], ['me', 0]];
    const broken = [['a', 150], ['b', 148], ['c', 46], ['d', 44], ['e', 42], ['me', 0]];     // me 42 m behind the rear
    const run = params => {
        const r = runner({params});
        r.step(together);
        r.advance(1000);
        r.step(broken, {freeze: true});
        r.advance(30000);
        return r.step(broken, {freeze: true});
    };
    for (const params of [undefined, {}, {GROUP_FREEZE_M: 50}, {GROUP_FREEZE_M: 42}]) {
        const st = run(params);
        assert.equal(st.outside, false, JSON.stringify(params));                       // frozen: still inside
        assert.equal(st.timeId, 'd');
    }
    const st = run({GROUP_FREEZE_M: 30});                                              // 42 m > 30: the live groups decide
    assert.equal(st.outside, true);
    assert.equal(st.ahead, false);
});


test('groupsStep: params.GROUP_LINK_M decides whether a ghost back at 25 m from his projected place is new to the road', () => {
    // b is a ghost at x -2 for 5 s (he rode next to me), then his data is back 27 m behind me: 25 m from where he was
    // projected. Within the default 30 m he rode on as projected (not new: his gap waits the hold, 1 group; and 27 m is
    // no gap at all there). With GROUP_LINK_M 20 the 27 m is a gap, and his place is 25 m off: new, so the gap is held
    // at once (cold start) and the groups are already two.
    const groupsAfterReturn = params => {
        const r = runner({params});
        for (let s = 0; s < 5; s++) {
            r.step([['a', 6], ['c', 2], ['me', 0], ...(s === 0 ? [['b', -2]] : [])]);
            r.advance(1000);
        }
        return r.step([['a', 6], ['c', 2], ['me', 0], ['b', -27]]).groups.length;
    };
    assert.equal(groupsAfterReturn(undefined), 1);
    assert.equal(groupsAfterReturn({GROUP_LINK_M: 20}), 2);
});

test('groupsStep: params.GROUP_HOLD_MS is the hold even for a gap held at once (a cold start counts it as held)', () => {
    // First sight: a 98 m gap is held at once whatever the hold is. With a 60 s hold the cold start must still count as
    // held (a hold of the default 30 s inside would be short of it).
    for (const params of [undefined, {GROUP_HOLD_MS: 10000}, {GROUP_HOLD_MS: 60000}]) {
        const r = runner({params});
        assert.equal(r.step([['a', 100], ['b', 98], ['me', 0]]).groups.length, 2, JSON.stringify(params));
        r.advance(1000);
        assert.equal(r.step([['a', 100], ['b', 98], ['me', 0]]).groups.length, 2, `${JSON.stringify(params)} next step`);
    }
});
