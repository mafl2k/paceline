import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../pages/src/engine/gaps.mjs';
import * as Sn from '../pages/src/engine/sensors.mjs';
import * as G0 from './fixtures/before/gaps.mjs';

// gapStep fed as before the sensors (signal architecture, Task 2): `riders` ({id: {speed, power, draft, age}}) and
// `puller` go into a sensor store (sensors.mjs sensorsStep, one step per call, every row's id counted as a plan
// rider, as gapStep kept a history for every row it got), which gapStep then reads; the store of each state is kept
// beside it (sensorsOf), so a test can chain states as before.
const SENSORS = new WeakMap();
const sensorsOf = st => SENSORS.get(st) ?? Sn.initialSensors();
const nearbyOf = rows => Object.entries(rows || {}).map(([id, r]) => r && {athleteId: id,
    ...(r.age === undefined ? {} : {age: r.age}), state: {speed: r.speed, power: r.power, draft: r.draft}});
function gapStep(st, {riders, puller, ...a}) {
    const sensors = Sn.sensorsStep(sensorsOf(st), {now: a.now, nearby: nearbyOf(riders), positions: a.positions,
        riderIds: new Set(Object.keys(riders || {})), selfId: a.selfId ?? null, puller: puller ?? null, feedOwn: false});
    const out = G.gapStep(st, {...a, sensors});
    SENSORS.set(out, sensors);
    return out;
}
// The histories gapStep kept in its state before (pw, sp, dr: GAP_POWER_N, GAP_DV_N, GAP_DRAFT_N), now the sensors'
// views of a state's store.
const series = (st, id, key) => Sn.stepSeries(sensorsOf(st), id, key,
    {w: G.GAP_POWER_N, v: G.GAP_DV_N, d: G.GAP_DRAFT_N}[key]);

// Positions front first from the gaps between neighbours: line(['a', 'b', 'c'], [2, 12]) puts b
// 2 m behind a and c 12 m behind b.
function line(ids, gaps) {
    let x = 1000;
    return ids.map((id, i) => {
        x -= i ? gaps[i - 1] : 0;
        return {id, x};
    });
}


// Steps once a second from t = 0 with the positions fn(t) gives (and the riders' data rows(t) and
// the puller puller(t), if given); returns the last state.
// `opts` (onlyCritical, quiet) go into every step as given.
function run(fn, {from = 0, to, selfId = 'me', hill = false, needed = G.GAP_FINISHERS, st = G.initialGaps(), rows,
                  puller, opts = {}}) {
    for (let t = from; t <= to; t++) {
        st = gapStep(st, {now: t * 1000, positions: fn(t), selfId, active: true, hill, needed,
                            riders: rows ? rows(t) : undefined, puller: puller ? puller(t) : undefined, ...opts});
    }
    return st;
}


test('gapStep: a gap opens after GAP_HOLD_MS at GAP_ON_M and closes after GAP_CLEAR_MS below GAP_OFF_M', () => {
    const ids = ['me', 'b', 'c', 'cora'];
    const gapAt = t => (t >= 10 && t < 30 ? G.GAP_ON_M : 2);
    const fn = t => line(ids, [2, 2, gapAt(t)]);
    // The median of 3 reaches 10 m at t = 11; open GAP_HOLD_MS later (only the early stage before:
    // the area rule).
    assert.equal(G.gapView(run(fn, {to: 11 + G.GAP_HOLD_MS / 1000 - 1}), 'me').level, 'early');
    const v = G.gapView(run(fn, {to: 11 + G.GAP_HOLD_MS / 1000}), 'me');
    assert.deepEqual(v, {kind: 'one', id: 'cora', m: 10, s: null, n: 1, critical: true, mine: false, behind: false,
                         level: 'full', closing: false});
    // Back to 2 m at t = 30, the median at t = 31; closed GAP_CLEAR_MS later, still open before
    // (but no longer shown).
    assert.equal(run(fn, {to: 31 + G.GAP_CLEAR_MS / 1000 - 1}).riders.cora.open, true);
    assert.equal(run(fn, {to: 31 + G.GAP_CLEAR_MS / 1000}).riders.cora.open, false);
    assert.equal(G.gapView(run(fn, {to: 31}), 'me'), null);
});


test('gapStep: between GAP_OFF_M and GAP_ON_M an open gap stays open, a closed one stays closed', () => {
    const ids = ['me', 'cora'];
    const fn = t => line(ids, [t < 20 ? 12 : 8]);
    assert.equal(G.gapView(run(fn, {to: 60}), 'me').level, 'full', 'opened at 12 m, kept at 8 m');
    assert.equal(G.gapView(run(t => line(ids, [9]), {to: 60}), 'me').level, 'early', '9 m: only early');
    assert.equal(G.gapView(run(t => line(ids, [7]), {to: 60}), 'me'), null);
});


test('gapStep: one noisy sample is no gap (median), a short gap is none either', () => {
    const ids = ['me', 'b', 'cora'];
    const spike = run(t => line(ids, [2, t % 3 === 0 ? 30 : 3]), {to: 60});
    assert.equal(G.gapView(spike, 'me'), null);
    const short = run(t => line(ids, [2, t >= 10 && t < 14 ? 15 : 3]), {to: 30});
    assert.equal(G.gapView(short, 'me'), null);
});


test('gapView: the group behind the puller, one rider, a split, and my own gap', () => {
    const ids = ['p', 'b', 'me', 'd'];
    const group = G.gapView(run(() => line(ids, [12, 2, 2]), {to: 10}), 'me');
    assert.equal(group.kind, 'group');
    assert.equal(group.id, 'b');
    assert.equal(group.n, 3);
    assert.equal(group.behind, true);
    assert.equal(group.mine, false);
    // The puller's view of the same gap: not cut off.
    const asPuller = G.gapView(run(() => line(ids, [12, 2, 2]), {to: 10, selfId: 'p'}), 'p');
    assert.equal(asPuller.kind, 'group');
    assert.equal(asPuller.behind, false);
    const split = G.gapView(run(() => line(ids, [2, 12, 2]), {to: 10, selfId: 'p'}), 'p');
    assert.deepEqual([split.kind, split.id, split.n], ['split', 'me', 2]);
    const mine = G.gapView(run(() => line(ids, [2, 12, 2]), {to: 10}), 'me');
    assert.equal(mine.mine, true);
    const two = G.gapView(run(() => line(['p', 'me'], [12]), {to: 10, selfId: 'p'}), 'p');
    assert.equal(two.kind, 'one', 'two riders: the one behind');
});


test('gapView: my early gap (a grey hint) yields to a critical full gap that is not closing (27 Nov 2026)', () => {
    // a, b together, c 12 m back (full, critical: fewer than 4 stay at the front), me 9 m behind c
    // (early only), d on my wheel.
    const ids = ['a', 'b', 'c', 'me', 'd'];
    const early = run(() => line(ids, [2, 12, 9, 2]), {to: 20});
    assert.deepEqual([early.riders.me.open, early.riders.me.early], [false, true], 'mine is early');
    assert.deepEqual([early.riders.c.open, early.riders.c.critical], [true, true], 'c: critical and full');
    const v = G.gapView(early, 'me');
    assert.deepEqual([v.id, v.level, v.critical, v.mine], ['c', 'full', true, false], 'the critical full gap goes first');
    // My own full gap that is not closing still goes first.
    const full = run(() => line(ids, [2, 12, 12, 2]), {to: 20});
    assert.equal(full.riders.me.open, true);
    const w = G.gapView(full, 'me');
    assert.deepEqual([w.id, w.level, w.mine], ['me', 'full', true]);
    // My early gap against a full gap the team can spare (five stay together at the front): mine.
    const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'me'];
    const spare = run(() => line(seven, [2, 2, 2, 2, 12, 9]), {to: 20});
    assert.deepEqual([spare.riders.f.open, spare.riders.f.critical, spare.riders.me.open], [true, false, false]);
    const x = G.gapView(spare, 'me');
    assert.deepEqual([x.id, x.level, x.mine], ['me', 'early', true]);
});


test('gapView: my early gap does not yield to a critical full gap that is closing (27 Nov 2026)', () => {
    // Built by hand: a closing gap the team needs is already being closed by the rider behind it, so
    // my grey hint stays (only a critical full gap that is not closing takes its place).
    const gap = (at, o) => ({early: true, open: false, m: 9, closing: false, critical: true, at, behind: [], ahead: 'a', ...o});
    const st = {frontId: 'a', riders: {me: gap(3), c: gap(1, {open: true, m: 12, closing: true})}};
    const v = G.gapView(st, 'me');
    assert.deepEqual([v.id, v.level, v.mine], ['me', 'early', true]);
    // The same gap not closing: it goes first.
    const w = G.gapView({frontId: 'a', riders: {me: gap(3), c: gap(1, {open: true, m: 12})}}, 'me');
    assert.deepEqual([w.id, w.level, w.mine], ['c', 'full', false]);
});


test('gapView: with two gaps the one right before me wins, else the one nearest the front', () => {
    const ids = ['p', 'b', 'me', 'd'];
    const st = run(() => line(ids, [12, 2, 15]), {to: 10});
    assert.equal(G.gapView(st, 'me').id, 'b');
    const st2 = run(() => line(ids, [12, 15, 2]), {to: 10});
    assert.equal(G.gapView(st2, 'me').id, 'me');
});


test('gapStep: on a hill it takes GAP_HILL_ON_M; inactive forgets everything', () => {
    const ids = ['me', 'cora'];
    const fn = () => line(ids, [12]);
    assert.equal(G.gapView(run(fn, {to: 20, hill: true}), 'me').level, 'early', '12 m on a hill: early');
    assert.equal(G.gapView(run(() => line(ids, [11]), {to: 20, hill: true}), 'me'), null);
    assert.ok(G.gapView(run(() => line(ids, [G.GAP_HILL_ON_M]), {to: 20, hill: true}), 'me'));
    const st = run(fn, {to: 20});
    assert.ok(G.gapView(st, 'me'));
    assert.deepEqual(gapStep(st, {now: 21000, positions: fn(), selfId: 'me', active: false}), G.initialGaps());
});


test('gapGroup: a rider more than GAP_GONE_M away is gone, not a gap', () => {
    const ids = ['p', 'me', 'gone'];
    const pos = line(ids, [2, G.GAP_GONE_M + 1]);
    assert.deepEqual(G.gapGroup(pos, 'me').map(p => p.id), ['p', 'me']);
    assert.equal(G.gapView(run(() => pos, {to: 20}), 'me'), null);
    // Not in the line myself (bench): the front rider's group.
    assert.deepEqual(G.gapGroup(line(['a', 'b'], [3]), 'x').map(p => p.id), ['a', 'b']);
    assert.deepEqual(G.gapGroup([], 'x'), []);
});


test('gapStep: a gap that reaches GAP_LOST_M ends the warning until it has closed', () => {
    const ids = ['me', 'b', 'rolf'];
    const gapAt = t => (t < 10 ? 2 : t < 60 ? Math.min(12 + (t - 10) * 2, 200) : t < 80 ? 20 : 2);
    const fn = t => line(ids, [2, gapAt(t)]);
    const spare = {needed: 2};
    assert.equal(G.gapView(run(fn, {to: 16, ...spare}), 'me').id, 'rolf', 'warned while it grows');
    assert.equal(G.gapView(run(fn, {to: 40, ...spare}), 'me'), null, 'let go beyond GAP_LOST_M');
    assert.equal(G.gapView(run(fn, {to: 75, ...spare}), 'me'), null, 'still 20 m: no new warning');
    assert.equal(G.gapView(run(fn, {to: 90, ...spare}), 'me'), null);
    // After closing, a new gap warns again.
    const again = t => line(ids, [2, t < 10 ? 2 : t < 40 ? 80 : t < 50 ? 2 : 12]);
    assert.ok(G.gapView(run(again, {to: 60, ...spare}), 'me'));
});


test('gapView: riders let go further back are not counted; a closing gap is not shown', () => {
    // b is 12 m back, c right behind him, d dropped 80 m behind c: the gap before b cuts off b and c.
    const st = run(() => line(['me', 'b', 'c', 'd'], [12, 2, 80]), {to: 10, needed: 1});
    const v = G.gapView(st, 'me');
    assert.deepEqual([v.kind, v.id, v.n], ['group', 'b', 2]);
    const one = G.gapView(run(() => line(['me', 'b', 'c', 'd'], [2, 12, 80]), {to: 10, needed: 2}), 'me');
    assert.deepEqual([one.kind, one.id, one.n], ['one', 'c', 1]);
    // Closing: 4 m, still open for GAP_CLEAR_MS, but not shown.
    const closing = run(t => line(['me', 'b'], [t < 15 ? 12 : 4]), {to: 17});
    assert.equal(closing.riders.b.open, true);
    assert.equal(G.gapView(closing, 'me'), null);
});


test('gapView: the gap in seconds at my speed, none when slower than GAP_MIN_KMH', () => {
    const st = run(() => line(['me', 'cora'], [12]), {to: 10});
    assert.equal(G.gapView(st, 'me', {speedKmh: 43.2}).s, 1);    // 12 m at 12 m/s
    assert.equal(G.gapView(st, 'me', {speedKmh: 36}).s, 1.2);
    assert.equal(G.gapView(st, 'me', {speedKmh: G.GAP_MIN_KMH - 1}).s, null);
    assert.equal(G.gapView(st, 'me').s, null);
});


test('critical: fewer than `needed` riders ahead of the gap; such a gap is never let go', () => {
    // Five riders, the last one 15 m back: four still together, so he may drop.
    const five = ['a', 'b', 'c', 'd', 'e'];
    const spare = G.gapView(run(() => line(five, [2, 2, 2, 15]), {to: 10, selfId: 'a'}), 'a');
    assert.deepEqual([spare.kind, spare.critical], ['one', false]);
    // Four riders: nobody may be lost.
    const four = G.gapView(run(() => line(['a', 'b', 'c', 'd'], [2, 2, 15]), {to: 10, selfId: 'a'}), 'a');
    assert.equal(four.critical, true);
    // Critical and 120 m back: still warned (the team must wait); with a spare rider let go.
    const far = t => line(['a', 'b', 'c', 'd'], [2, 2, t < 5 ? 15 : 120]);
    assert.equal(G.gapView(run(far, {to: 30, selfId: 'a'}), 'a').m, 120);
    assert.equal(G.gapView(run(t => line(five, [2, 2, 2, t < 5 ? 15 : 120]), {to: 30, selfId: 'a'}), 'a'), null);
    // An earlier gap ends the front group: 5 riders, gap after #2 and before #5.
    const two = run(() => line(five, [2, 12, 2, 12]), {to: 10, selfId: 'a'});
    assert.equal(two.riders.c.critical, true);
    assert.equal(two.riders.e.critical, true, 'only two with the front ahead of it');
    // The group behind the puller is critical; a critical gap wins over a spare one in front.
    const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const st = run(() => line(seven, [2, 2, 2, 2, 12, 2]), {to: 10, selfId: 'a'});
    assert.deepEqual([G.gapView(st, 'a').id, G.gapView(st, 'a').critical], ['f', false]);
    const st2 = run(() => line(seven, [2, 12, 2, 2, 2, 12]), {to: 10, selfId: 'a'});
    assert.equal(G.gapView(st2, 'a').id, 'c');
});


test('critical: riders let go earlier stay let go when a gap opens further ahead later', () => {
    // Six riders, the last two 100 m back (let go: four still together). Then #4 drops 12 m: that
    // gap is critical and cuts off only #4, not the two let go before.
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const fn = t => line(ids, [2, 2, t < 20 ? 2 : 12, 100, 2]);
    const v = G.gapView(run(fn, {to: 40, selfId: 'a'}), 'a');
    assert.deepEqual([v.kind, v.id, v.n, v.critical], ['one', 'd', 1, true]);
});


test('gapView: riders far behind a later gap are counted with the gap ahead of them', () => {
    // Four together, #4 12 m back, two more 80 m behind him that showed up only now (never let go).
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    let st = run(t => line(ids.slice(0, 4), [2, 2, 12]), {to: 20, selfId: 'a'});
    st = run(() => line(ids, [2, 2, 12, 80, 2]), {from: 21, to: 40, selfId: 'a', st});
    const v = G.gapView(st, 'a');
    assert.deepEqual([v.id, v.n, v.critical], ['d', 3, true]);
});


test('early stage: from GAP_EARLY_M after GAP_HOLD_MS, then the warning at GAP_ON_M; a warning wins', () => {
    const ids = ['me', 'b', 'cora'];
    // GAP_EARLY_M from t = 0 (exactly: the area rule adds nothing there), 11 m from t = 20.
    const fn = t => line(ids, [2, t < 20 ? G.GAP_EARLY_M : G.GAP_ON_M + 1]);
    assert.equal(G.gapView(run(fn, {to: G.GAP_HOLD_MS / 1000 - 1}), 'me'), null);
    assert.equal(G.gapView(run(fn, {to: G.GAP_HOLD_MS / 1000}), 'me').level, 'early');
    assert.equal(G.gapView(run(fn, {to: 30}), 'me').level, 'full');
    // An early gap further ahead does not hide a warning behind it.
    const st = run(() => line(ids, [9, 12]), {to: 20});
    assert.deepEqual([G.gapView(st, 'me').id, G.gapView(st, 'me').level], ['cora', 'full']);
});


test('riders far back who swap places are not mixed into the gap ahead of them', () => {
    // Four together (Dana last, 12 m back), Eli and Finn 80 m behind her, swapping every 2 s:
    // a history kept per rider would mix 80 m and 0 m (the demo showed "2 RIDERS" every other second).
    const fn = t => line(['a', 'b', 'c', 'dana', ...(Math.floor(t / 2) % 2 ? ['eli', 'finn'] : ['finn', 'eli'])],
                         [2, 2, t < 10 ? 2 : 12, 80, 0]);
    let st = G.initialGaps();
    for (let t = 0; t <= 40; t++) {
        st = gapStep(st, {now: t * 1000, positions: fn(t), selfId: 'a', active: true});
        const v = G.gapView(st, 'a');
        if (t >= 20) {
            assert.deepEqual([v.id, v.kind, v.n], ['dana', 'one', 1], `t = ${t}`);
        }
    }
});


test('cutBehind: the riders behind the first open gap behind me (user, 14 Nov 2026)', () => {
    const ids = ['me', 'b', 'c', 'd', 'e'];
    // I pull; d loses c's wheel (12 m), e stays on d's.
    let st = run(() => line(ids, [2, 2, 12, 2]), {to: 10});
    assert.deepEqual([...G.cutBehind(st, 'me')].sort(), ['d', 'e']);
    // From c's place the same; from e's (behind the gap) nobody further back is cut off.
    assert.deepEqual([...G.cutBehind(st, 'c')].sort(), ['d', 'e']);
    assert.deepEqual([...G.cutBehind(st, 'e')], []);
    // Only a gap that is open counts (5 s), and none in a tight line.
    assert.deepEqual([...G.cutBehind(run(() => line(ids, [2, 2, 12, 2]), {to: 3}), 'me')], []);
    assert.deepEqual([...G.cutBehind(run(() => line(ids, [2, 2, 2, 2]), {to: 10}), 'me')], []);
    // The whole group behind me: all of them; a rider let go (and his group) too.
    st = run(() => line(ids, [12, 2, 2, 2]), {to: 10});
    assert.deepEqual([...G.cutBehind(st, 'me')].sort(), ['b', 'c', 'd', 'e']);
    st = run(() => line(ids, [2, 2, 2, 60]), {to: 10, needed: 2});
    assert.deepEqual([...G.cutBehind(st, 'me')], ['e']);
    // Not in the line: nothing.
    assert.deepEqual([...G.cutBehind(st, 'x')], []);
    assert.deepEqual([...G.cutBehind(null, 'me')], []);
});



// ---------- the earlier early stage: area and watch (17 Nov 2026) ----------

test('area: a gap well past GAP_EARLY_M warns before GAP_HOLD_MS, without any riders data', () => {
    const ids = ['me', 'cora'];
    // 10 m from t = 10: the median reaches it at t = 11, (10 − 8) m · 2 s = 4 m·s at t = 12.
    const fn = t => line(ids, [t < 10 ? 2 : 10]);
    assert.equal(run(fn, {to: 11}).riders.cora.early, false);
    assert.equal(G.gapView(run(fn, {to: 12}), 'me').level, 'early', '2 s at 10 m, not 5 s');
    // 9 m: 1 m·s a second, 4 s.
    const nine = t => line(ids, [t < 10 ? 2 : 9]);
    assert.equal(run(nine, {to: 13}).riders.cora.early, false);
    assert.equal(run(nine, {to: 14}).riders.cora.early, true);
    // At the early threshold itself nothing adds up: only the 5 s hold.
    const eight = t => line(ids, [t < 10 ? 2 : G.GAP_EARLY_M]);
    assert.equal(run(eight, {to: 15}).riders.cora.early, false);
    assert.equal(run(eight, {to: 16}).riders.cora.early, true);
    // A step counts for at most GAP_AREA_DT_S: 10 m, one step after a 10 s pause, is 4 m·s.
    let st = run(fn, {to: 10});
    st = gapStep(st, {now: 11000, positions: fn(11), selfId: 'me', active: true});
    assert.equal(st.riders.cora.area, 2);
    st = gapStep(st, {now: 21000, positions: fn(21), selfId: 'me', active: true});
    assert.equal(st.riders.cora.area, 2 + 2 * G.GAP_AREA_DT_S);
});


test('area: starts over below the threshold and when the rider ahead changes', () => {
    // a and b swap places every second, cora 10 m behind the rear one: always another pair.
    const swap = t => line(t % 2 ? ['me', 'a', 'b', 'cora'] : ['me', 'b', 'a', 'cora'], [2, 0.5, t < 10 ? 2 : 10]);
    const keep = t => line(['me', 'a', 'b', 'cora'], [2, 0.5, t < 10 ? 2 : 10]);
    assert.equal(run(keep, {to: 12}).riders.cora.early, true);
    assert.equal(run(swap, {to: 14}).riders.cora.area, 2, 'one step each');
    assert.equal(run(swap, {to: 14}).riders.cora.early, false);
    assert.equal(run(swap, {to: 15}).riders.cora.early, true, 'the 5 s hold still holds');
    // 9 m, 7 m, 9 m: the dip below 8 m (median of 3 from t = 11: 9, 9, 7, 7, 9, 9, ...) starts it
    // over: early 4 s after the median is back at 9 m, not at t = 14.
    const dip = t => line(['me', 'cora'], [t < 10 ? 2 : t === 12 || t === 13 ? 7 : 9]);
    assert.equal(run(dip, {to: 12}).riders.cora.area, 2);
    assert.equal(run(dip, {to: 13}).riders.cora.area, 0);
    assert.equal(run(dip, {to: 17}).riders.cora.early, false);
    assert.equal(run(dip, {to: 18}).riders.cora.early, true);
});


// The watch: me ahead at 40 km/h and 300 W, cora behind at 40 km/h and 250 W until t = 20, then
// at the given gap, speed and power. Steps from t = 0.
function watch({gap = 7, speed = 38, power = 200, age = 0, aheadAge = 0, from = 0, hill = false,
                gapAt = null, speedAt = null, powerAt = null}) {
    const fn = t => line(['me', 'cora'], [t < 20 ? 2 : gapAt ? gapAt(t) : gap]);
    const rows = t => (t < from ? {} : {
        me: {speed: 40, power: 300, age: aheadAge},
        cora: t < 20 ? {speed: 40, power: 250, age: 0} :
            {speed: speedAt ? speedAt(t) : speed, power: powerAt ? powerAt(t) : power, age},
    });
    return to => run(fn, {to, rows, hill});
}


test('watch: at 7 m, 2 km/h slower and 0.8 of his mean power for 2 steps: early', () => {
    const w = watch({});
    assert.equal(w(20).riders.cora.early, false);
    assert.equal(w(20).riders.cora.watch, 1);
    const st = w(21);
    assert.equal(st.riders.cora.m, 7, 'below GAP_EARLY_M: neither the hold nor the area');
    assert.equal(st.riders.cora.early, true);
    assert.equal(G.gapView(st, 'me').level, 'early');
    // The same gap without riders data: nothing (today's rules and the area only).
    const fn = t => line(['me', 'cora'], [t < 20 ? 2 : 7]);
    assert.equal(run(fn, {to: 60}).riders.cora.early, false);
});


test('watch: not with stale data, few power samples, under 7 m, 1 km/h slower, or 1 step', () => {
    assert.equal(watch({age: 2500})(30).riders.cora.early, false, 'his data 2.5 s old');
    assert.equal(watch({aheadAge: 2500})(30).riders.cora.early, false, 'the data of the rider ahead');
    assert.equal(watch({age: G.GAP_WATCH_AGE_MS})(21).riders.cora.early, true, '2 s is fresh');
    // Data from t = 13: 8 and 9 samples at t = 20 and 21 (the current one included).
    assert.equal(watch({from: 13})(21).riders.cora.early, false, 'fewer than 10 samples');
    assert.equal(watch({from: 13})(22).riders.cora.watch, 1, 'the 10th sample counts');
    assert.equal(watch({from: 13})(23).riders.cora.early, true);
    assert.equal(watch({gap: 6.5})(30).riders.cora.early, false, '6.5 m');
    assert.equal(watch({gap: 6.5})(30).riders.cora.watch, 11, 'counting, but under GAP_WATCH_M');
    assert.equal(watch({speed: 39})(30).riders.cora.early, false, '1 km/h slower');
    assert.equal(watch({speed: 38.5})(21).riders.cora.early, true, '1.5 km/h slower');
    assert.equal(watch({power: 230})(30).riders.cora.early, false, '0.92 of his mean');
    // His mean is over the samples before this one: 225 W is 0.9 of 250 (with the 225 in it, more).
    assert.equal(watch({powerAt: t => (t === 20 ? 225 : 200)})(21).riders.cora.early, true);
    // The raw gap, not the median: 5 m, then 7 m (median 5 m) fires.
    const raw = watch({gapAt: t => (t === 20 ? 5 : 7)})(21);
    assert.deepEqual([raw.riders.cora.m, raw.riders.cora.early], [5, true]);
    // Slower for one step only.
    const once = watch({speedAt: t => (t === 20 ? 38 : 40)});
    assert.equal(once(21).riders.cora.watch, 0);
    assert.equal(once(30).riders.cora.early, false);
});


test('watch: armed from GAP_ARM_M, disarmed only below GAP_DISARM_M; a new pair starts over', () => {
    // 7, 4.5, 7 m: still armed at 4.5 m, the third step fires.
    const keep = watch({gapAt: t => (t === 21 ? 4.5 : 7)});
    assert.equal(keep(21).riders.cora.armed, true);
    assert.equal(keep(22).riders.cora.early, true);
    // 7, 3.5, 7 m: disarmed, the third step is the first again.
    const lose = watch({gapAt: t => (t === 21 ? 3.5 : 7)});
    assert.equal(lose(21).riders.cora.armed, false);
    assert.equal(lose(22).riders.cora.watch, 1);
    assert.equal(lose(22).riders.cora.early, false);
    assert.equal(lose(23).riders.cora.early, true);
    // Only armed from 5 m: 4.5 m from the start never counts.
    assert.equal(watch({gapAt: t => (t < 22 ? 4.5 : 7)})(22).riders.cora.watch, 1);
    // The rider ahead changes between the two steps: the count starts over.
    const ids = t => (t === 21 ? ['b', 'me', 'cora'] : ['me', 'b', 'cora']);
    const fn = t => line(ids(t), [0.5, t < 20 ? 2 : 7]);
    const rows = t => ({me: {speed: 40, power: 300, age: 0}, b: {speed: 40, power: 300, age: 0},
                        cora: t < 20 ? {speed: 40, power: 250, age: 0} : {speed: 38, power: 200, age: 0}});
    assert.equal(run(fn, {to: 21, rows}).riders.cora.watch, 1);
    assert.equal(run(fn, {to: 21, rows}).riders.cora.early, false);
    assert.equal(run(fn, {to: 22, rows}).riders.cora.early, false, 'b ahead again: another new pair');
    assert.equal(run(fn, {to: 23, rows}).riders.cora.early, true);
});


test('area and watch on a hill: every threshold GAP_HILL_EARLY_M − GAP_EARLY_M (4 m) higher', () => {
    assert.equal(G.GAP_HILL_EARLY_M - G.GAP_EARLY_M, 4);
    assert.equal(watch({hill: true})(30).riders.cora.early, false, '7 m on a hill: not armed');
    assert.equal(watch({hill: true, gap: 10.5})(30).riders.cora.early, false, 'armed, under 11 m');
    const st = watch({hill: true, gap: 11})(21);
    assert.equal(st.riders.cora.m, 11);
    assert.equal(st.riders.cora.early, true);
    // Armed from 9 m, disarmed below 8 m: 7 m then 11 m is a first step, 11, 7.5, 11 m too.
    assert.equal(watch({hill: true, gapAt: t => (t === 20 ? 7 : 11)})(21).riders.cora.watch, 1);
    const hl = watch({hill: true, gapAt: t => (t === 21 ? 7.5 : 11)});
    assert.equal(hl(22).riders.cora.watch, 1);
    assert.equal(hl(22).riders.cora.early, false);
    assert.equal(watch({hill: true, gapAt: t => (t === 21 ? 8.5 : 11)})(22).riders.cora.early, true, '8.5 m: still armed');
    // Area: 10 m is nothing on a hill, 14 m warns after 2 s.
    const area = g => t => line(['me', 'cora'], [t < 10 ? 2 : g]);
    assert.equal(run(area(10), {to: 30, hill: true}).riders.cora.area, 0);
    assert.equal(run(area(14), {to: 11, hill: true}).riders.cora.early, false);
    assert.equal(run(area(14), {to: 12, hill: true}).riders.cora.early, true);
});


test('power history: one sample per rider and step, the last GAP_POWER_N, kept while inactive', () => {
    let st = G.initialGaps();
    const fn = () => line(['me', 'cora'], [2]);
    for (let t = 0; t < 20; t++) {
        st = gapStep(st, {now: t * 1000, positions: fn(), selfId: 'me', active: false,
                            riders: {me: {speed: 40, power: 300, age: 0}, cora: {speed: 40, power: 250, age: 0}}});
    }
    assert.deepEqual(st.riders, {});
    assert.equal(series(st, 'cora', 'w').length, 20);
    // Active from t = 20 with the watch situation: fires at the second active step.
    const rows = t => ({me: {speed: 40, power: 300, age: 0}, cora: {speed: 38, power: 200, age: 0}});
    st = run(() => line(['me', 'cora'], [7]), {from: 20, to: 21, rows, st});
    assert.equal(st.riders.cora.early, true);
    st = run(() => line(['me', 'cora'], [7]), {from: 22, to: 60, rows, st});
    assert.equal(series(st, 'cora', 'w').length, G.GAP_POWER_N);
    assert.deepEqual(series(st, 'cora', 'w'), Array(G.GAP_POWER_N).fill(200));
    // No power: no sample.
    st = gapStep(st, {now: 61000, positions: fn(), selfId: 'me', active: true,
                        riders: {cora: {speed: 38, power: null, age: 0}}});
    assert.equal(series(st, 'cora', 'w').length, G.GAP_POWER_N);
    assert.equal(series(st, 'me', 'w').length, G.GAP_POWER_N);
});


// The draft (27 Nov 2026): me ahead at 40 km/h, cora 2 m behind until t = 20, then at the raw gap
// gapAt(t). His row: 40 km/h and 150 W of draft until t = 17, from then speed km/h and draft W
// (draft null: no draft at any time, so he has no draft samples at all), his data `age` old (his power stays 250 W, so the watch never counts).
function drafting({gapAt, speed = 40, draft = 20, hill = false, age = 0}) {
    const fn = t => line(['me', 'cora'], [t < 20 ? 2 : gapAt(t)]);
    const rows = t => ({me: {speed: 40, power: 300, age: 0, draft: 100},
                        cora: t < 17 ? {speed: 40, power: 250, age: 0, ...(draft === null ? {} : {draft: 150})} :
                            {speed, power: 250, age, ...(draft === null ? {} : {draft})}});
    return to => run(fn, {to, rows, hill});
}


test('F4: at GAP_ON_M with the draft gone (20 W) the warning is full on the 2nd step, not after the hold', () => {
    const d = drafting({gapAt: () => 12});
    assert.equal(d(20).riders.cora.fast, 1);
    assert.equal(d(20).riders.cora.open, false, 'one step: not yet');
    assert.equal(G.gapView(d(21), 'me').level, 'full');
    assert.equal(d(21).riders.cora.fast, 2);
    // 100 W of draft: the old rule (the median at 10 m from t = 21, full GAP_HOLD_MS later).
    const kept = drafting({gapAt: () => 12, draft: 100});
    assert.equal(kept(21).riders.cora.fast, 0);
    assert.equal(kept(21 + G.GAP_HOLD_MS / 1000 - 1).riders.cora.open, false);
    assert.equal(kept(21 + G.GAP_HOLD_MS / 1000).riders.cora.open, true);
    // On a hill from GAP_HILL_ON_M only.
    assert.equal(drafting({gapAt: () => 12, hill: true})(21).riders.cora.open, false, '12 m on a hill');
    assert.equal(drafting({gapAt: () => 15, hill: true})(21).riders.cora.open, true, '15 m on a hill');
    // A step under GAP_ON_M starts it over: 12, 9, 12 m is one step again.
    const dip = drafting({gapAt: t => (t === 21 ? 9 : 12)});
    assert.equal(dip(22).riders.cora.fast, 1);
    assert.equal(dip(22).riders.cora.open, false);
    // The rider ahead changes between the two steps (me and b swap places): the count starts over.
    const ids = t => (t === 21 ? ['b', 'me', 'cora'] : ['me', 'b', 'cora']);
    const fn = t => line(ids(t), [0.5, t < 20 ? 2 : 12]);
    const rows = () => ({me: {speed: 40, power: 300, age: 0}, b: {speed: 40, power: 300, age: 0},
                         cora: {speed: 40, power: 250, age: 0, draft: 20}});
    assert.equal(run(fn, {to: 21, rows}).riders.cora.fast, 1);
    assert.equal(run(fn, {to: 21, rows}).riders.cora.open, false);
    assert.equal(run(fn, {to: 22, rows}).riders.cora.open, false, 'b ahead again: another new pair');
    assert.equal(run(fn, {to: 23, rows}).riders.cora.open, true);
});


test('F4 needs fresh draft data: rows without a draft, or 2.5 s old, wait for the hold', () => {
    assert.deepEqual(series(drafting({gapAt: () => 12, draft: null})(21), 'cora', 'd'), [], 'no draft samples at all');
    for (const d of [drafting({gapAt: () => 12, draft: null}), drafting({gapAt: () => 12, age: 2500})]) {
        assert.equal(d(21).riders.cora.fast, 0);
        assert.equal(d(21 + G.GAP_HOLD_MS / 1000 - 1).riders.cora.open, false);
        assert.equal(d(21 + G.GAP_HOLD_MS / 1000).riders.cora.open, true);
    }
    assert.equal(drafting({gapAt: () => 12, age: G.GAP_WATCH_AGE_MS})(21).riders.cora.open, true, '2 s is fresh');
});


test('E3: from GAP_DROP_M, 1 km/h slower over the last 3 samples and the draft gone: early at once', () => {
    // cora 2 km/h slower from t = 17: at t = 20 his last 3 speeds are 38 km/h.
    const d = drafting({gapAt: () => 7.5, speed: 38, draft: 30});
    assert.equal(d(19).riders.cora.early, false, 'at 2 m: nothing');
    const st = d(20);
    assert.equal(st.riders.cora.drop, true);
    assert.equal(st.riders.cora.early, true, 'no hold');
    assert.equal(st.riders.cora.m, 2, 'the raw gap, not the median');
    assert.equal(G.gapView(st, 'me'), null, 'the median is still under GAP_OFF_M');
    assert.equal(G.gapView(d(21), 'me').level, 'early');
    // 100 W of draft: nothing from E3, nor otherwise at 7.5 m.
    const kept = drafting({gapAt: () => 7.5, speed: 38, draft: 100});
    assert.equal(kept(20).riders.cora.drop, false);
    assert.equal(kept(60).riders.cora.early, false);
    // Only 0.5 km/h slower: nothing.
    const slow = drafting({gapAt: () => 7.5, speed: 39.5, draft: 30});
    assert.equal(slow(20).riders.cora.drop, false);
    assert.equal(slow(60).riders.cora.early, false);
    // Under GAP_DROP_M: nothing.
    assert.equal(drafting({gapAt: () => 6.5, speed: 38, draft: 30})(60).riders.cora.early, false, '6.5 m');
    // The speed means: slower from t = 20 only, 39.33 against 40 km/h at t = 20, 38.67 at t = 21.
    const late = run(t => line(['me', 'cora'], [t < 20 ? 2 : 7.5]), {to: 21, rows: t => ({
        me: {speed: 40, power: 300, age: 0}, cora: {speed: t < 20 ? 40 : 38, power: 250, age: 0, draft: 30}})});
    assert.equal(late.riders.cora.drop, true);
    assert.equal(run(t => line(['me', 'cora'], [t < 20 ? 2 : 7.5]), {to: 20, rows: t => ({
        me: {speed: 40, power: 300, age: 0}, cora: {speed: t < 20 ? 40 : 38, power: 250, age: 0, draft: 30}})})
        .riders.cora.drop, false);
});


test('E3: with fresh data only (his and the rider ahead)', () => {
    const fn = () => line(['me', 'cora'], [7.5]);
    const rows = (age, aheadAge) => () => ({me: {speed: 40, power: 300, age: aheadAge},
                                            cora: {speed: 38, power: 250, age, draft: 30}});
    assert.equal(run(fn, {to: 2, rows: rows(0, 0)}).riders.cora.drop, true);
    assert.equal(run(fn, {to: 2, rows: rows(G.GAP_WATCH_AGE_MS, 0)}).riders.cora.drop, true, '2 s is fresh');
    assert.equal(run(fn, {to: 30, rows: rows(2500, 0)}).riders.cora.early, false, 'his data 2.5 s old');
    assert.equal(run(fn, {to: 30, rows: rows(0, 2500)}).riders.cora.early, false, 'the data of the rider ahead');
});


test('E3 on a hill: GAP_HILL_EARLY_M − GAP_EARLY_M higher (11 m)', () => {
    assert.equal(drafting({gapAt: () => 7.5, speed: 38, draft: 30, hill: true})(60).riders.cora.early, false);
    const st = drafting({gapAt: () => 11.5, speed: 38, draft: 30, hill: true})(20);
    assert.equal(st.riders.cora.drop, true);
    assert.equal(st.riders.cora.early, true);
});


test('E3: not while he makes room for the puller who has just pulled off', () => {
    // pat pulled until t = 19, then drifts back: 10 m ahead of cora (2.5 m ahead of me), 2 km/h
    // slower than cora, who is 7.5 m behind me, slow and without draft.
    const room = ({patSpeed = 36, pullTo = 19} = {}) => to => run(
        t => line(['pat', 'me', 'cora'], t < 20 ? [2, 2] : [2.5, 7.5]),
        {to, puller: t => (t <= pullTo ? 'pat' : null), rows: t => ({
            pat: {speed: patSpeed, power: 200, age: 0, draft: 100},
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: t < 17 ? {speed: 40, power: 250, age: 0, draft: 150} : {speed: 38, power: 250, age: 0, draft: 30}})});
    const r = room();
    assert.equal(r(20).riders.cora.room, true);
    assert.equal(r(20).riders.cora.drop, false);
    // pat was puller GAP_ROOM_MS ago at t = 59: still making room; 41 s after, at t = 60: early.
    assert.equal(r(59).riders.cora.early, false);
    assert.equal(r(60).riders.cora.room, false);
    assert.equal(r(60).riders.cora.drop, true);
    assert.equal(r(60).riders.cora.early, true);
    // pat as fast as cora: no room made, early at once.
    assert.equal(room({patSpeed: 38})(20).riders.cora.room, false);
    assert.equal(room({patSpeed: 38})(20).riders.cora.drop, true);
    // Never puller: no room made.
    assert.equal(room({pullTo: -1})(20).riders.cora.drop, true);
    // F4 is not filtered: at 12 m with the draft gone the warning is full on the 2nd step anyway.
    const full = to => run(t => line(['pat', 'me', 'cora'], t < 20 ? [2, 2] : [2, 12]),
        {to, puller: t => (t <= 19 ? 'pat' : null), rows: () => ({
            pat: {speed: 36, power: 200, age: 0}, me: {speed: 40, power: 300, age: 0},
            cora: {speed: 38, power: 250, age: 0, draft: 20}})});
    assert.equal(full(20).riders.cora.room, true);
    assert.equal(full(21).riders.cora.open, true);
});


test('making room: only a puller ahead of him, less than GAP_ROOM_M, with fresh data, more than GAP_ROOM_DV_KMH slower', () => {
    // pat pulled until t = 19; from t = 20 the line is ids at the gaps given, cora 38 km/h without
    // draft, 7.5 m behind me. The step at t = 20.
    const at20 = ({ids = ['pat', 'me', 'cora'], gaps = [2.5, 7.5], patSpeed = 36, patAge = 0} = {}) => run(
        t => line(t < 20 ? ['pat', 'me', 'cora'] : ids, t < 20 ? [2, 2] : gaps),
        {to: 20, puller: t => (t <= 19 ? 'pat' : null), rows: t => ({
            pat: {speed: patSpeed, power: 200, age: patAge, draft: 100},
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: t < 17 ? {speed: 40, power: 250, age: 0, draft: 150} : {speed: 38, power: 250, age: 0, draft: 30}})})
        .riders.cora;
    assert.equal(at20().room, true, 'the case itself');
    // pat 5 m behind cora: he is no puller drifting back into a gap ahead of her.
    const behind = at20({ids: ['me', 'cora', 'pat'], gaps: [7.5, 5]});
    assert.deepEqual([behind.room, behind.drop], [false, true]);
    // 39 m ahead of her: making room; exactly GAP_ROOM_M (40 m) and 40.5 m: not.
    assert.equal(at20({gaps: [31.5, 7.5]}).room, true, '39 m');
    assert.deepEqual([at20({gaps: [32.5, 7.5]}).room, at20({gaps: [32.5, 7.5]}).drop], [false, true], '40 m');
    assert.equal(at20({gaps: [33, 7.5]}).room, false, '40.5 m');
    // pat's data 2.5 s old: not known to be slower; 2 s is fresh.
    assert.deepEqual([at20({patAge: 2500}).room, at20({patAge: 2500}).drop], [false, true]);
    assert.equal(at20({patAge: G.GAP_WATCH_AGE_MS}).room, true);
    // Exactly GAP_ROOM_DV_KMH (0.5 km/h) slower than cora: not; 0.6 km/h: making room.
    assert.deepEqual([at20({patSpeed: 37.5}).room, at20({patSpeed: 37.5}).drop], [false, true], '0.5 km/h');
    assert.equal(at20({patSpeed: 37.4}).room, true, '0.6 km/h');
});


test('E3: not for the relieved puller while the rider right behind him passes him', () => {
    // cora pulled until t = 19, then falls back: 7.5 m behind me, 2 km/h slower, without draft (E3's
    // conditions are met). dan 5 m behind her; the step at t = 20 unless `to` says otherwise.
    const at = ({gaps = [7.5, 5], danSpeed = 40, danAge = 0, pullTo = 19, to = 20, alone = false} = {}) => run(
        t => line(alone ? ['me', 'cora'] : ['me', 'cora', 'dan'], gaps),
        {to, puller: t => (t <= pullTo ? 'cora' : null), rows: t => ({
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: {speed: 38, power: 250, age: 0, draft: 30},
            dan: {speed: danSpeed, power: 300, age: danAge, draft: 100}})}).riders.cora;
    assert.equal(G.GAP_PASS_M, 10);
    assert.equal(G.GAP_PASS_DV_KMH, 0.5);
    // dan 2 km/h faster: he rolls past her, no E3.
    const passed = at();
    assert.deepEqual([passed.passed, passed.drop, passed.early], [true, false, false]);
    // dan only as fast as cora, and 0.4 km/h faster: early at once.
    assert.deepEqual([at({danSpeed: 38}).passed, at({danSpeed: 38}).drop, at({danSpeed: 38}).early],
        [false, true, true], 'as fast');
    assert.deepEqual([at({danSpeed: 38.4}).passed, at({danSpeed: 38.4}).drop], [false, true], '0.4 km/h');
    // Exactly GAP_PASS_DV_KMH (0.5 km/h) faster: passed.
    assert.deepEqual([at({danSpeed: 38.5}).passed, at({danSpeed: 38.5}).drop], [true, false], '0.5 km/h');
    // Exactly GAP_PASS_M (10 m) behind her: passed; 10.5 m: not.
    assert.deepEqual([at({gaps: [7.5, 10]}).passed, at({gaps: [7.5, 10]}).drop], [true, false], '10 m');
    assert.deepEqual([at({gaps: [7.5, 10.5]}).passed, at({gaps: [7.5, 10.5]}).drop], [false, true], '10.5 m');
    // She was puller GAP_ROOM_MS ago (t = 20 to 59 on the history of t = 19): passed; 41 s ago: not.
    assert.equal(at({to: 59}).passed, true, '40 s');
    assert.deepEqual([at({to: 60}).passed, at({to: 60}).drop], [false, true], '41 s');
    // Never puller: not passed.
    assert.deepEqual([at({pullTo: -1}).passed, at({pullTo: -1}).drop], [false, true], 'never puller');
    // Nobody behind her: not passed.
    assert.deepEqual([at({alone: true}).passed, at({alone: true}).drop], [false, true], 'nobody behind');
    // dan's data 2.5 s old: not known to be faster; 2 s is fresh.
    assert.deepEqual([at({danAge: 2500}).passed, at({danAge: 2500}).drop], [false, true], 'stale');
    assert.equal(at({danAge: G.GAP_WATCH_AGE_MS}).passed, true);
    // Only the nearest rider behind counts: eli further back and faster does not pass her while dan,
    // right behind her, is as slow as she is.
    const nearest = run(t => line(['me', 'cora', 'dan', 'eli'], [7.5, 5, 2]),
        {to: 20, puller: t => (t <= 19 ? 'cora' : null), rows: () => ({
            me: {speed: 40, power: 300, age: 0, draft: 100}, cora: {speed: 38, power: 250, age: 0, draft: 30},
            dan: {speed: 38, power: 300, age: 0, draft: 100}, eli: {speed: 42, power: 300, age: 0, draft: 100}})})
        .riders.cora;
    assert.deepEqual([nearest.passed, nearest.drop], [false, true], 'the nearest rider behind');
    // dan clearly slower than she is (2 km/h): nobody passes her, early at once (an absolute speed
    // difference would count him).
    const slower = at({danSpeed: 36});
    assert.deepEqual([slower.passed, slower.drop], [false, true], 'the rider behind slower');
    // F4 is not filtered: at 12 m with the draft gone the warning is full on the 2nd step (t = 1),
    // long before the 5 s hold could open it.
    const full = run(t => line(['me', 'cora', 'dan'], [12, 5]),
        {to: 1, puller: t => (t <= 19 ? 'cora' : null), rows: () => ({
            me: {speed: 40, power: 300, age: 0}, cora: {speed: 38, power: 250, age: 0, draft: 20},
            dan: {speed: 40, power: 300, age: 0}})}).riders.cora;
    assert.deepEqual([full.passed, full.open], [true, true]);
});


test('watch: not for the relieved puller while the rider right behind him passes him', () => {
    // cora pulled until t = 19, then falls back 7 m behind me: 2 km/h slower, 0.8 of his mean power, the
    // draft still there (E3 stays out), so only the watch (GAP_WATCH_N steps at GAP_WATCH_M) can open the
    // early stage. dan is 5 m behind her, `danSpeed` km/h; the step at t = 21 unless `to` says otherwise.
    const at = ({danSpeed = 40, pullTo = 19, to = 20 + G.GAP_WATCH_N - 1, easeFrom = 20} = {}) => run(
        t => line(['me', 'cora', 'dan'], [t < 20 ? 2 : G.GAP_WATCH_M, 5]),
        {to, puller: t => (t <= pullTo ? 'cora' : null), rows: t => ({
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: t < 20 ? {speed: 40, power: 250, age: 0, draft: 100} :
                {speed: 38, power: t < easeFrom ? 250 : 200, age: 0, draft: 100},
            dan: {speed: danSpeed, power: 300, age: 0, draft: 100}})}).riders.cora;
    // dan 2 km/h faster rolls past her: the watch counted GAP_WATCH_N steps, but no early.
    const passed = at();
    assert.equal(passed.watch, G.GAP_WATCH_N, 'the watch itself still counts');
    assert.deepEqual([passed.passed, passed.drop, passed.early], [true, false, false]);
    // Up to 40 s after her pull (t = 59) she stays passed and quiet; she eases off only from t = 58 here
    // (before: no counting), so the watch has its 2 steps at t = 58 and 59.
    const edge = at({to: 59, easeFrom: 58});
    assert.deepEqual([edge.passed, edge.watch, edge.early], [true, 2, false], '40 s after the pull');
    // dan only as fast as she is: nobody passes her, early from the watch (E3 stays out: the draft).
    const hang = at({danSpeed: 38});
    assert.deepEqual([hang.passed, hang.drop, hang.watch, hang.early], [false, false, G.GAP_WATCH_N, true]);
    // She did not pull in the last 40 s (never): not passed, early from the watch.
    const never = at({pullTo: -1});
    assert.deepEqual([never.passed, never.drop, never.early], [false, false, true], 'never puller');
    // 41 s after her pull she is not passed any more: the watch opens the early stage.
    const late = at({to: 60, easeFrom: 58});
    assert.deepEqual([late.passed, late.drop, late.early], [false, false, true], '41 s');
});


test('the passed filter leaves the hold and the area rule alone: a passed rider still gets the early stage', () => {
    // cora pulled until t = 19, then falls back behind me; dan, 5 m behind her and 2 km/h faster, rolls
    // past her (passed), her draft is still there (no E3, no F4) and she does not ease off (no watch).
    // So only the hold (GAP_HOLD_MS at GAP_EARLY_M) or the area rule can open the early stage.
    const at = (gap, to) => run(t => line(['me', 'cora', 'dan'], [t < 20 ? 2 : gap, 5]),
        {to, puller: t => (t <= 19 ? 'cora' : null), rows: () => ({
            me: {speed: 40, power: 300, age: 0, draft: 100}, cora: {speed: 38, power: 250, age: 0, draft: 100},
            dan: {speed: 40, power: 300, age: 0, draft: 100}})}).riders.cora;
    // The plain hold: 8.5 m is smoothed from t = 21, so the hold is met at t = 26 (the area, 0.5 m a
    // second, would need until t = 28).
    const hold = at(8.5, 26);
    assert.deepEqual([hold.passed, hold.drop, hold.watch, hold.early, hold.open], [true, false, 0, true, false]);
    assert.equal(at(8.5, 25).early, false, 'not before GAP_HOLD_MS');
    // The area: 10 m reaches GAP_AREA_MS at t = 22, long before the hold (t = 26).
    const area = at(10, 22);
    assert.deepEqual([area.passed, area.drop, area.watch, area.early, area.open], [true, false, 0, true, false]);
    assert.equal(at(10, 21).early, false, 'not before the area is met');
});


test('the draft and speed thresholds: GAP_DRAFT_W and GAP_DROP_DV_KMH count, just past them not', () => {
    // F4 and E3 with his draft exactly GAP_DRAFT_W (60 W), and 61 W.
    assert.equal(drafting({gapAt: () => 12, draft: 60})(21).riders.cora.open, true, 'F4 at 60 W');
    assert.equal(drafting({gapAt: () => 12, draft: 61})(21).riders.cora.open, false, 'F4 at 61 W');
    assert.equal(drafting({gapAt: () => 7.5, speed: 38, draft: 60})(20).riders.cora.drop, true, 'E3 at 60 W');
    assert.equal(drafting({gapAt: () => 7.5, speed: 38, draft: 61})(20).riders.cora.drop, false, 'E3 at 61 W');
    // E3 with him exactly 1 km/h slower over his last 3 samples, and 0.9 km/h.
    assert.equal(G.GAP_DROP_DV_KMH, -1);
    assert.equal(drafting({gapAt: () => 7.5, speed: 39, draft: 30})(20).riders.cora.drop, true, '1 km/h slower');
    assert.equal(drafting({gapAt: () => 7.5, speed: 39.1, draft: 30})(20).riders.cora.drop, false, '0.9 km/h slower');
});


test('speed, draft and puller history: kept while inactive, like the power', () => {
    let st = G.initialGaps();
    assert.deepEqual([series(st, 'me', 'v'), series(st, 'cora', 'd'), Sn.lastPulls(sensorsOf(st))], [[], [], {}]);
    for (let t = 0; t < 10; t++) {
        st = gapStep(st, {now: t * 1000, positions: line(['me', 'cora'], [2]), selfId: 'me', active: false,
                            puller: 'me', riders: {me: {speed: 40 + t, power: 300, age: 0},
                                                   cora: {speed: 30 + t, power: 250, age: 0, draft: t}}});
    }
    assert.deepEqual(st.riders, {});
    assert.deepEqual({me: series(st, 'me', 'v'), cora: series(st, 'cora', 'v')}, {me: [47, 48, 49], cora: [37, 38, 39]});
    assert.deepEqual({me: series(st, 'me', 'd'), cora: series(st, 'cora', 'd')}, {me: [], cora: [8, 9]}, 'no draft: no sample');
    assert.deepEqual(Sn.lastPulls(sensorsOf(st)), {me: 9000});
    // No puller and no finite values: nothing changes.
    st = gapStep(st, {now: 10000, positions: line(['me', 'cora'], [2]), selfId: 'me', active: false,
                        riders: {cora: {speed: null, power: 250, age: 0, draft: NaN}}});
    assert.deepEqual([series(st, 'cora', 'v'), series(st, 'cora', 'd'), Sn.lastPulls(sensorsOf(st))], [[37, 38, 39], [8, 9], {me: 9000}]);
});


// Closing (user, 17 Nov 2026): cora 12 m behind me from t = 10, then the raw gap gapAt(t); his speed
// speedAt(t) against my 40 km/h (data `age` old).
function closing({gapAt, speedAt = () => 40.8, age = 0, aheadAge = 0}) {
    const fn = t => line(['me', 'cora'], [t < 10 ? 2 : t < 20 ? 12 : gapAt(t)]);
    const rows = t => ({me: {speed: 40, power: 300, age: aheadAge},
                        cora: {speed: t < 20 ? 40 : speedAt(t), power: 250, age}});
    return to => run(fn, {to, rows});
}


test('closing: on after a 1.2 m fall over 2 steps with the rider behind 0.8 km/h faster', () => {
    // 12, 11.4, 10.8 m: 1.2 m smaller over the 2 steps up to t = 21.
    const c = closing({gapAt: t => 12 - 0.6 * (t - 19)});
    assert.equal(c(20).riders.cora.closing, false, '0.6 m over one step');
    assert.equal(c(21).riders.cora.closing, true);
    assert.equal(c(21).riders.cora.early, true, 'the warning itself is not touched');
    assert.equal(G.gapView(c(21), 'me').closing, true);
    assert.equal(G.gapView(c(21), 'me').level, 'full', '12 m for 10 s: full, closing or not');
    // 0.8 m over 2 steps: not yet.
    assert.equal(closing({gapAt: t => 12 - 0.4 * (t - 19)})(21).riders.cora.closing, false);
});


test('closing: not with the rider behind only 0.3 km/h faster, not with stale data, not without data', () => {
    const fall = t => 12 - 0.6 * (t - 19);
    assert.equal(closing({gapAt: fall, speedAt: () => 40.3})(21).riders.cora.closing, false, '+0.3 km/h');
    assert.equal(closing({gapAt: fall, speedAt: () => 40.5})(21).riders.cora.closing, true, '+0.5 km/h');
    assert.equal(closing({gapAt: fall, age: 2500})(21).riders.cora.closing, false, 'his data 2.5 s old');
    assert.equal(closing({gapAt: fall, aheadAge: 2500})(21).riders.cora.closing, false, 'the data ahead');
    assert.equal(closing({gapAt: fall, age: G.GAP_CLOSE_AGE_MS})(21).riders.cora.closing, true, '2 s is fresh');
    const noRows = run(t => line(['me', 'cora'], [t < 10 ? 2 : t < 20 ? 12 : fall(t)]), {to: 21});
    assert.equal(noRows.riders.cora.closing, false);
    // The 2 steps further apart than GAP_CLOSE_SPAN_MS (3.2 s): no comparison.
    let st = G.initialGaps();
    const rows = {me: {speed: 40, power: 300, age: 0}, cora: {speed: 41, power: 250, age: 0}};
    for (const [t, g] of [[0, 12], [1, 12], [2, 12], [4, 11.4], [5.5, 10.8]]) {
        st = gapStep(st, {now: t * 1000, positions: line(['me', 'cora'], [g]), selfId: 'me', active: true, riders: rows});
    }
    assert.equal(st.riders.cora.closing, false, '3.5 s for the 2 steps');
});


test('closing: stays on through a flat step and a small rise, off once the smoothed gap is 1 m over its low', () => {
    // 12, 11.4, 10.8 (on; low 10.8), 10.8 (flat), 11.3, 11.9, 11.9: the median 10.8, 10.8, 11.3 (+0.5),
    // then 11.9 (+1.1 over the low: off).
    const gs = {20: 11.4, 21: 10.8, 22: 10.8, 23: 11.3, 24: 11.9};
    // His speed back to mine after t = 21: on stays on without the speed.
    const c = closing({gapAt: t => gs[t] ?? 11.9, speedAt: t => (t <= 21 ? 40.8 : 40)});
    assert.equal(c(21).riders.cora.closing, true);
    assert.ok(Math.abs(c(21).riders.cora.lo - 10.8) < 1e-9, 'the low: the raw gap that turned it on (the median lags)');
    assert.equal(c(22).riders.cora.closing, true, 'flat');
    assert.equal(c(23).riders.cora.closing, true, '+0.5 m');
    assert.equal(c(24).riders.cora.closing, true, 'raw +1.1 m over 2 steps, the median +0.5 m');
    assert.equal(c(25).riders.cora.closing, false, 'the median 1.1 m over the low');
    assert.equal(G.gapView(c(25), 'me').closing, false);
    assert.equal(c(30).riders.cora.closing, false, 'off stays off');
});


test('closing: off when the gap grows again slowly (0.3 m a step), not on one wild raw sample', () => {
    // Down 0.6 m a step from 12 m to 9 m (t = 24), then up 0.3 m a step: +0.6 m over 2 steps, never
    // enough for a 2-step rule. The median's low is 9.3 m (t = 25); it is 1 m above that at t = 30.
    const slow = closing({gapAt: t => (t <= 24 ? 12 - 0.6 * (t - 19) : 9 + 0.3 * (t - 24)), speedAt: () => 40.8});
    assert.equal(slow(24).riders.cora.closing, true);
    assert.equal(slow(29).riders.cora.closing, true, 'the median 10.2 m, 0.9 m over its low');
    assert.equal(slow(30).riders.cora.closing, false, 'the median 10.5 m');
    // One raw sample 4 m high inside a closing gap: the median does not move, it stays green.
    const blip = closing({gapAt: t => (t === 23 ? 14 : 12 - 0.6 * (t - 19))});
    for (const t of [21, 22, 23, 24, 25]) {
        assert.equal(blip(t).riders.cora.closing, true, `t = ${t}`);
    }
});


test('closing: carried over a new pair unless the gap jumps up by GAP_CLOSE_M; an inactive step starts over', () => {
    const rows = {me: {speed: 40, power: 300, age: 0}, b: {speed: 40, power: 300, age: 0},
                  cora: {speed: 40.8, power: 250, age: 0}};
    const fall = t => 12 - 0.6 * (t - 19);
    // b gets between me and cora at t = 22 (closing was on at t = 21, raw gap 10.8 m), the gap to b
    // fall(22) + up: the same gap still shrinking, 0.9 m larger, or 1.6 m larger.
    const fn = up => t => (t < 22 ? line(['me', 'cora'], [t < 20 ? 12 : fall(t)]) :
        line(['me', 'b', 'cora'], [0.5, fall(t) + up]));
    const at = (up, to) => run(fn(up), {to, rows: () => rows}).riders.cora;
    assert.equal(at(0, 21).closing, true);
    assert.deepEqual([at(0, 22).ahead, at(0, 22).closing], ['b', true], 'b ahead now, still shrinking: carried');
    assert.equal(at(0, 23).closing, true);
    assert.equal(at(0, 24).closing, true);
    assert.equal(at(1.5, 22).closing, true, '0.9 m larger than the old pair\'s last gap: carried');
    assert.equal(at(2.2, 22).closing, false, '1.6 m larger: starts over');
    assert.equal(at(2.2, 23).closing, false, 'one step of the new pair');
    assert.equal(at(2.2, 24).closing, true, 'two steps of the new pair, shrinking');
    // active: false forgets it.
    let st = run(t => line(['me', 'cora'], [t < 20 ? 12 : fall(t)]), {to: 21, rows: () => rows});
    assert.equal(st.riders.cora.closing, true);
    st = gapStep(st, {now: 22000, positions: line(['me', 'cora'], [fall(22)]), selfId: 'me', active: false, riders: rows});
    assert.equal(st.riders.cora, undefined);
    st = gapStep(st, {now: 23000, positions: line(['me', 'cora'], [fall(23)]), selfId: 'me', active: true, riders: rows});
    assert.equal(st.riders.cora.closing, false);
});


test('gapView: a growing gap goes before a closing one of the same rank; mine first stays first', () => {
    // b 12 m behind me and closing, cora 12 m behind b and steady: cora is shown, though b is nearer.
    const rows = t => ({me: {speed: 40, power: 300, age: 0}, b: {speed: t < 20 ? 40 : 40.8, power: 250, age: 0},
                        cora: {speed: 40, power: 250, age: 0}});
    const fn = t => line(['me', 'b', 'cora'], t < 10 ? [2, 2] : [t < 20 ? 12 : 12 - 0.6 * (t - 19), 12]);
    const st = run(fn, {to: 21, rows, needed: 1});
    assert.deepEqual([st.riders.b.early, st.riders.b.closing, st.riders.cora.early, st.riders.cora.closing],
                     [true, true, true, false]);
    assert.equal(st.riders.b.critical, st.riders.cora.critical, 'the same rank');
    assert.equal(G.gapView(st, 'me').id, 'cora');
    assert.equal(G.gapView(st, 'me').closing, false);
    // Without the closing, b nearer the front goes first (as before).
    assert.equal(G.gapView(run(fn, {to: 20, rows, needed: 1}), 'me').id, 'b');
    // b is me: mine first while it is not closing; closing, cora's full gap growing behind it goes
    // first when the team needs him (4 to finish), not when it can spare him (1 to finish).
    assert.equal(G.gapView(run(fn, {to: 20, rows, selfId: 'b', needed: 1}), 'b').id, 'b');
    const mine = run(fn, {to: 21, rows, selfId: 'b'});
    assert.deepEqual([mine.riders.b.closing, mine.riders.cora.critical], [true, true]);
    assert.equal(G.gapView(mine, 'b').id, 'cora');
    const spare = run(fn, {to: 21, rows, selfId: 'b', needed: 1});
    assert.deepEqual([spare.riders.b.closing, spare.riders.cora.critical], [true, false]);
    assert.deepEqual([G.gapView(spare, 'b').id, G.gapView(spare, 'b').closing], ['b', true]);
});


test('closing: clears once the smoothed gap is under GAP_OFF_M, so a gap opening again slowly is not green', () => {
    // 12 m, shrinking 0.6 m a step from t = 20 down to 4 m, flat, then growing 0.4 m a step from t = 40
    // (0.8 m over 2 steps: never enough to turn it off by growing). Cora faster throughout.
    const gapAt = t => (t < 40 ? Math.max(4, 12 - 0.6 * (t - 19)) : 4 + 0.4 * (t - 40));
    const c = closing({gapAt});
    assert.equal(c(28).riders.cora.closing, true);
    assert.ok(c(31).riders.cora.m < G.GAP_OFF_M);
    assert.equal(c(31).riders.cora.closing, false, 'the gap is gone');
    assert.equal(c(50).riders.cora.closing, false, '8 m again, growing slowly');
    assert.equal(c(55).riders.cora.closing, false);
});


test('gapView: my closing gap comes after a growing full gap of anyone, critical first, not after an early one', () => {
    // a ahead of me, my gap 12 m from t = 10 and closing from t = 21 (me faster than a); behind me
    // cora, 12 m (full from t = 16) or 9 m (only the early stage), and dana 2 m behind cora.
    const rows = t => ({a: {speed: 40, power: 300, age: 0}, me: {speed: t < 20 ? 40 : 40.8, power: 250, age: 0},
                        cora: {speed: 40.8, power: 250, age: 0}, dana: {speed: 40.8, power: 250, age: 0}});
    const fn = behind => t => line(['a', 'me', 'cora', 'dana'],
        t < 10 ? [2, 2, 2] : [t < 20 ? 12 : 12 - 0.6 * (t - 19), behind, 2]);
    const full = run(fn(12), {to: 21, rows});
    assert.deepEqual([full.riders.me.closing, full.riders.cora.open, full.riders.cora.closing], [true, true, false]);
    assert.equal(full.riders.cora.critical, true);
    const v = G.gapView(full, 'me');
    assert.deepEqual([v.id, v.mine, v.critical, v.level], ['cora', false, true, 'full']);
    // Not closing yet (t = 20): mine first.
    assert.equal(G.gapView(run(fn(12), {to: 20, rows}), 'me').id, 'me');
    // cora only in the early stage: my closing gap stays (green) rather than an early gap the rest
    // line would not show.
    const early = run(fn(9), {to: 21, rows});
    assert.deepEqual([early.riders.cora.early, early.riders.cora.open], [true, false]);
    assert.deepEqual([G.gapView(early, 'me').id, G.gapView(early, 'me').closing], ['me', true]);
});


test('gapView: my closing gap gives way only to a critical growing gap, not to one the team can spare', () => {
    // Stepped: a ahead of me, my gap 9 m from t = 10 (the early stage only, before the first break:
    // critical by my own place, needed 2) and closing from t = 21; dana 12 m behind cora from t = 10
    // (full from t = 16, the first break at place 3: the team can spare her) and growing.
    const rows = t => ({a: {speed: 40, power: 300, age: 0}, me: {speed: t < 20 ? 40 : 40.8, power: 250, age: 0},
                        cora: {speed: 40.8, power: 250, age: 0}, dana: {speed: 40, power: 250, age: 0}});
    const fn = t => line(['a', 'me', 'cora', 'dana'], t < 10 ? [2, 2, 2] : [t < 20 ? 9 : 9 - 0.6 * (t - 19), 2, 12]);
    const st = run(fn, {to: 21, rows, needed: 2});
    assert.deepEqual([st.riders.me.early, st.riders.me.open, st.riders.me.closing, st.riders.me.critical],
                     [true, false, true, true]);
    assert.deepEqual([st.riders.dana.open, st.riders.dana.closing, st.riders.dana.critical], [true, false, false]);
    assert.deepEqual([G.gapView(st, 'me').id, G.gapView(st, 'me').closing], ['me', true], 'a spare gap: mine stays green');
    // In one step every full gap has the critical flag of the first break, so a critical and a spare
    // growing gap side by side are built by hand: the critical one goes first though it is further
    // back, and without it my green gap stays.
    const gap = (at, critical, closing = false) => ({early: true, open: true, m: 12, closing, critical, at, behind: []});
    const both = {frontId: 'a', riders: {me: gap(1, true, true), spare: gap(2, false), needed: gap(3, true)}};
    assert.equal(G.gapView(both, 'me').id, 'needed');
    const spareOnly = {frontId: 'a', riders: {me: gap(1, true, true), spare: gap(2, false)}};
    assert.deepEqual([G.gapView(spareOnly, 'me').id, G.gapView(spareOnly, 'me').closing], ['me', true]);
});


// ---------- who a gap cuts off: everyone behind it (user, 23 Nov 2026) ----------

// Me at the front, ann 2 m back, ben 12 m behind her, cleo 2 m behind ben, dan 12 m behind cleo, eve 2 m
// behind dan: two full gaps, the first one before ben.
const ROW = ['me', 'ann', 'ben', 'cleo', 'dan', 'eve'];

test('gapView: a full gap counts everyone behind it, also behind a second gap', () => {
    const st = run(() => line(ROW, [2, 12, 2, 12, 2]), {to: 8});
    assert.equal(st.riders.dan.open, true, 'both gaps are full');
    const v = G.gapView(st, 'me');
    assert.deepEqual([v.id, v.n, v.m], ['ben', 4, 12]);
});


test('gapView: a gap that just closed no longer ends the list', () => {
    // dan's gap goes from 12 m to 4 m for 2 steps: the median is under GAP_OFF_M, but the gap is open
    // until it has been below for GAP_CLEAR_MS.
    const st = run(t => line(ROW, [2, 12, 2, t <= 8 ? 12 : 4, 2]), {to: 10});
    assert.equal(st.riders.dan.open, true);
    assert.ok(st.riders.dan.m < G.GAP_ON_M);
    assert.equal(G.gapView(st, 'me').n, 4);
});


test('gapView: riders let go are not counted', () => {
    // eve is 60 m behind dan; needed 2 makes no gap critical, so she is let go.
    const st = run(() => line(ROW, [2, 12, 2, 12, 60]), {to: 8, needed: 2});
    assert.equal(st.riders.eve.lost, true);
    const v = G.gapView(st, 'me');
    assert.deepEqual([v.id, v.n, v.critical], ['ben', 3, false]);
});


test('cutOff: everyone at or behind the frontmost full or let-go gap', () => {
    const st = run(() => line(ROW, [2, 12, 2, 12, 2]), {to: 8});
    assert.deepEqual(G.cutOff(st, 'me'), {ids: ['ben', 'cleo', 'dan', 'eve'], id: 'ben', m: 12});
    // A rider let go counts as a cut, and so do those behind him.
    const lost = run(() => line(ROW, [2, 2, 2, 2, 60]), {to: 8, needed: 2});
    assert.deepEqual(G.cutOff(lost, 'me'), {ids: ['eve'], id: 'eve', m: 60});
    // From a rider in the middle of the group ahead of the gap: the same list.
    assert.deepEqual(G.cutOff(st, 'ann').ids, ['ben', 'cleo', 'dan', 'eve']);
});


test('cutOff: a full gap under 10 m cuts nobody; null when I am behind the gap or not in the group', () => {
    // ben's gap shrinks to 8 m (smoothed), still open: under GAP_ON_M it cuts nobody.
    const st = run(t => line(ROW, [2, t <= 8 ? 12 : 8, 2, 2, 2]), {to: 12});
    assert.equal(st.riders.ben.open, true);
    assert.equal(st.riders.ben.m, 8);
    assert.equal(G.cutOff(st, 'me'), null);
    // Me as eve: the gaps are ahead of me, nobody is hanging behind me.
    const full = run(() => line(ROW, [2, 12, 2, 12, 2]), {to: 8, selfId: 'eve'});
    assert.equal(G.cutOff(full, 'eve'), null);
    assert.equal(G.cutOff(full, 'ben'), null, 'at the gap myself');
    assert.equal(G.cutOff(full, 'x'), null, 'not in the group');
    assert.equal(G.cutOff(null, 'me'), null);
    assert.equal(G.cutOff(run(() => line(ROW, [2, 2, 2, 2, 2]), {to: 8}), 'me'), null, 'a tight line');
});


// ---------- the end of the race: only critical gaps, none in the sprint (27 Nov 2026) ----------

// Six riders, `needed` 4 (WTRL, ZRL); I pull. A gap behind #5 (f cut off: five still together) and one behind
// #3 (d, e, f cut off: three left), both 15 m and open after GAP_HOLD_MS. The steps with each option set.
const SIX = ['me', 'b', 'c', 'd', 'e', 'f'];
const behind5 = () => line(SIX, [2, 2, 2, 2, 15]);
const behind3 = () => line(SIX, [2, 2, 15, 2, 2]);
const OPTS = [{}, {onlyCritical: false, quiet: false}, {onlyCritical: true}, {quiet: true}, {onlyCritical: true, quiet: true}];

test('onlyCritical: a gap with riders to spare gives no warning, a critical one does', () => {
    const spare = run(behind5, {to: 10, opts: {onlyCritical: true}});
    assert.equal(spare.riders.f.critical, false);
    assert.equal(G.gapView(spare, 'me'), null, 'behind #5: four are still together');
    assert.equal(G.gapView(spare, 'f'), null, 'not even for the rider who lost the wheel');
    const crit = run(behind3, {to: 10, opts: {onlyCritical: true}});
    assert.deepEqual(G.gapView(crit, 'me'), {kind: 'split', id: 'd', m: 15, s: null, n: 3, critical: true, mine: false,
                                             behind: false, level: 'full', closing: false});
    // Without the option the spare gap warns as before.
    assert.deepEqual([G.gapView(run(behind5, {to: 10}), 'me').id, G.gapView(run(behind5, {to: 10}), 'me').critical], ['f', false]);
    // Both gaps: the critical one is shown either way (it ranks first), so onlyCritical does not change it.
    const both = () => line(SIX, [2, 2, 15, 2, 15]);
    assert.equal(G.gapView(run(both, {to: 10, opts: {onlyCritical: true}}), 'me').id, 'd');
    // An early stage with riders to spare is hidden too; a critical one is not.
    const early = run(() => line(SIX, [2, 2, 2, 2, 9]), {to: 10, opts: {onlyCritical: true}});
    assert.equal(early.riders.f.early, true);
    assert.equal(G.gapView(early, 'me'), null);
    assert.equal(G.gapView(run(() => line(SIX, [2, 2, 9, 2, 2]), {to: 10, opts: {onlyCritical: true}}), 'me').level, 'early');
});

test('quiet: no warning for anyone, a critical gap, my own and an early one included', () => {
    for (const opts of [{quiet: true}, {quiet: true, onlyCritical: true}]) {
        for (const fn of [behind5, behind3, () => line(SIX, [2, 2, 9, 2, 2])]) {
            const st = run(fn, {to: 10, opts});
            for (const id of SIX) {
                assert.equal(G.gapView(st, id), null, `${JSON.stringify(opts)}, seen from ${id}`);
            }
        }
    }
    assert.equal(G.gapView(run(behind3, {to: 10, opts: {quiet: true}}), 'd'), null, 'my own gap');
});

test('onlyCritical and quiet change no row of the gap state: open, early, lost, hanging (cutOff) and cutBehind go on', () => {
    // A ride: f drops 15 m at 3 s, 60 m at 20 s (let go: four are still together), d loses the wheel at 30 s.
    const ride = t => line(SIX, [2, 2, t < 30 ? 2 : 15, 2, t < 3 ? 2 : t < 20 ? 15 : 60]);
    const plain = Array.from({length: 45}, (_, t) => run(ride, {to: t}));
    assert.equal(plain[15].riders.f.open, true);
    assert.equal(plain[25].riders.f.lost, true);
    assert.equal(plain[40].riders.d.open, true);
    for (const opts of OPTS) {
        for (let t = 0; t < 45; t++) {
            const st = run(ride, {to: t, opts});
            assert.deepEqual(st.riders, plain[t].riders, `${JSON.stringify(opts)} at ${t} s: the rows`);
            assert.equal(st.frontId, plain[t].frontId);
            assert.deepEqual(sensorsOf(st).steps, sensorsOf(plain[t]).steps);
            for (const id of ['me', 'b', 'c', 'e']) {
                assert.deepEqual(G.cutOff(st, id), G.cutOff(plain[t], id), `${JSON.stringify(opts)} at ${t} s: cutOff from ${id}`);
                assert.deepEqual([...G.cutBehind(st, id)], [...G.cutBehind(plain[t], id)], `cutBehind from ${id}`);
            }
        }
    }
    // f hangs behind his gap while quiet (the turn clocks' hanging), and so do d, e, f once d drops.
    const q = run(ride, {to: 15, opts: {quiet: true}});
    assert.deepEqual(G.cutOff(q, 'me'), {ids: ['f'], id: 'f', m: 15});
    assert.deepEqual([...G.cutBehind(q, 'me')], ['f']);
    assert.deepEqual(G.cutOff(run(ride, {to: 40, opts: {quiet: true}}), 'me').ids, ['d', 'e', 'f']);
    // Without the options the warnings are today's, step by step.
    for (let t = 0; t < 45; t++) {
        const off = run(ride, {to: t, opts: {onlyCritical: false, quiet: false}});
        for (const id of SIX) {
            assert.deepEqual(G.gapView(off, id), G.gapView(plain[t], id), `at ${t} s from ${id}`);
        }
    }
});

test('onlyCritical and quiet: an inactive step still forgets everything', () => {
    const st = run(behind3, {to: 10, opts: {quiet: true}});
    assert.deepEqual(gapStep(st, {now: 11000, positions: behind3(), selfId: 'me', active: false, quiet: true}),
                     G.initialGaps());
});


// ---------- the rotation's gate (paceline.mjs rotate passes gapGate's flags into gapStep) ----------

test('gapGate: inactive outside the reference group, quiet once the team time is set or in the sprint', () => {
    const rot = {locked: false, finish: false, still: {still: false}, endGaps: null, groups: {outside: false, done: false}};
    const on = {live: true, planned: true, muted: false};
    assert.deepEqual(G.gapGate(rot, on), {active: true, quiet: false, onlyCritical: false});
    // outside the reference group (road groups spec 2026-11-27, Goal 5; ledger re-ruling 27 Nov 2026): inactive, so
    // the gap state is rebuilt when I am back
    assert.deepEqual(G.gapGate({...rot, groups: {outside: true, done: false}}, on), {active: false, quiet: false, onlyCritical: false});
    // the team's time set: quiet, not inactive (the finish score's drops)
    assert.deepEqual(G.gapGate({...rot, groups: {outside: false, done: true}}, on), {active: true, quiet: true, onlyCritical: false});
    assert.deepEqual(G.gapGate({...rot, endGaps: {sprint: true, onlyCritical: true}}, on), {active: true, quiet: true, onlyCritical: true});
    // the old reasons for inactive stay
    for (const r of [{locked: true}, {finish: true}, {still: {still: true}}]) {
        assert.equal(G.gapGate({...rot, ...r}, on).active, false);
    }
    for (const o of [{live: false}, {planned: false}, {muted: true}]) {
        assert.equal(G.gapGate(rot, {...on, ...o}).active, false);
    }
    // a state without groups (before the first step) is in the reference group
    assert.equal(G.gapGate({...rot, groups: undefined}, on).active, true);
});

test('gapGate: my own gap warns again after I rejoin the reference group, as for a fresh gap', () => {
    // The steps paceline.mjs runs: the gate's flags into gapStep. Five riders ahead, I fall 70 m behind them for 40 s
    // (outside the reference group), then ride 25 m behind the last one (back in it: within 30 m). Seen in review: with
    // the gap state kept quiet while outside, my row stayed `lost` and no warning came on all 15 steps after the rejoin.
    const front = [['a', 100], ['b', 98], ['c', 96], ['d', 94], ['e', 92]];
    const pos = x => [...front, ['me', x]].map(([id, v]) => ({id, x: v})).sort((p, q) => q.x - p.x);
    const base = {locked: false, finish: false, still: {still: false}, endGaps: null};
    const on = {live: true, planned: true, muted: false};
    let st = G.initialGaps();
    let now = 0;
    const step = (x, outside) => {
        now += 1000;
        st = gapStep(st, {now, positions: pos(x), selfId: 'me', needed: 4,
                            ...G.gapGate({...base, groups: {outside, done: false}}, on)});
        return G.gapView(st, 'me');
    };
    for (let i = 0; i < 10; i++) {
        assert.equal(step(90, false), null, 'in the line: nothing');
    }
    for (let i = 0; i < 40; i++) {
        assert.equal(step(22, true), null, 'outside: no gap warning, the alarm is the windows\' job');
    }
    const seen = [];
    for (let i = 0; i < 15; i++) {
        const v = step(67, false);
        seen.push(v ? `${v.mine ? 'mine' : v.id}:${v.level}:${v.m}` : '-');
    }
    // back at once with the early stage (the gap is over the early threshold already), the full warning after the
    // usual 5 s
    assert.equal(seen[0], 'mine:early:25');
    assert.equal(seen.indexOf('mine:full:25'), 5);
    assert.ok(seen.slice(5).every(s => s === 'mine:full:25'), seen.join(' '));
});


// ---------- the sensors (signal architecture, Task 2) ----------

test('gapStep without pw in its state: the histories are the sensors\' (pw, sp, dr, pulls)', () => {
    const rows = {me: {speed: 40, power: 300, age: 0, draft: 0}, cora: {speed: 38, power: 200, age: 0, draft: 20}};
    for (const active of [true, false]) {
        const st = run(() => line(['me', 'cora'], [7]), {to: 12, rows: () => rows, puller: () => 'me', opts: {active}});
        for (const k of ['pw', 'sp', 'dr', 'pulls']) {
            assert.equal(k in st, false, `${k}, active ${active}`);
        }
    }
    assert.deepEqual(G.initialGaps(), {riders: {}, frontId: null});
});


// A made-up ride of n steps, 1 s apart, through the mod's inputs: {now, nearby, positions (all, front first), riderIds,
// selfId, puller, active, hill, needed, onlyCritical, quiet}. Seven riders (me among them) take turns at the front:
// every 30 s the front rider drifts back through the line in 8 s (swaps, making room, being passed). Drops: b from
// 40 s (to 27 m, back from 70 s), d from 130 s (to 75 m: let go), e from 200 s (to 14 m and back), me from 340 s; a
// dropping rider is slower, eases off and loses the draft, and is faster while closing. Rows: ages 0-1.5 s, 2.5 s
// (stale for the watch) every 9th step of b's and c's, 5 s every 23rd, no age every 17th; values null now and then; a
// row missing for 3 % of the steps (his position stays); a rider without a position 2 % of the steps. The puller: the
// front rider, none every 11th step, someone else every 13th. A hill in 250-320 s, inactive in 380-400 s and every
// 97th step, quiet in 450-470 s, only critical in 470-500 s, needed 3 from 520 s.
function sensorRide(n, seed = 11) {
    let a = seed >>> 0;
    const rnd = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const IDS = ['a', 'b', 'c', 'me', 'd', 'e', 'f'];
    const DROPS = {b: [40, 15, 70, 1.8], d: [130, 40, 1e9, 1.9], e: [200, 6, 215, 1.2], me: [340, 10, 360, 1.5]};
    const riderIds = new Set(IDS);
    let order = [...IDS];
    const steps = [];
    for (let k = 0; k < n; k++) {
        const now = 5e6 + k * 1000;
        if (k > 0 && k % 30 === 0) {
            order = [...order.slice(1), order[0]];
        }
        const relieved = order.at(-1);
        const back = k % 30 < 8 && k >= 30 ? k % 30 : 8;    // the relieved rider drifts back over 8 s
        const extra = {};
        const state = {};
        for (const id of IDS) {
            const d = DROPS[id];
            let g = 0, mode = null;
            if (d && k >= d[0]) {
                const grow = Math.min(k - d[0], d[1]);
                const up = grow * d[3];
                const down = k >= d[2] ? (k - d[2]) * 1.2 : 0;
                g = Math.max(0, up - down);
                mode = k - d[0] < d[1] ? 'drop' : k >= d[2] && g > 0 ? 'close' : g > 0 ? 'hang' : null;
            }
            extra[id] = g;
            state[id] = mode;
        }
        const xs = {};
        order.forEach((id, i) => {
            const slot = id === relieved ? (order.length - 1) * (back / 8) : i;
            xs[id] = 10000 + k * 11.7 - slot * 2.4 - extra[id] + (rnd() - 0.5) * 0.8;
        });
        const positions = IDS.filter(() => rnd() >= 0.02).map(id => ({id, x: xs[id]})).sort((p, q) => q.x - p.x);
        const val = (v, p = 0.04) => (rnd() < p ? null : Math.round(v * 10) / 10);
        const nearby = [];
        for (const id of IDS) {
            if (rnd() < 0.03) {
                continue;
            }
            const mode = state[id];
            const front = order[0] === id;
            const drifting = id === relieved && back < 8;
            const speed = 42 + (rnd() - 0.5) + (mode === 'drop' ? -2.5 : mode === 'close' ? 1.6 : 0) +
                (drifting ? -2 : 0) + (k % 30 < 8 && order.indexOf(id) === order.length - 2 ? 1 : 0);
            const power = mode === 'drop' ? 150 + rnd() * 20 : 250 + (rnd() - 0.5) * 60;
            const draft = mode === 'drop' || mode === 'hang' ? 20 + rnd() * 20 : front ? 0 : 80 + rnd() * 40;
            const age = (k % 23 === 0) ? 5000 : (['b', 'c'].includes(id) && k % 9 === 0) ? 2500 :
                k % 17 === 0 ? undefined : Math.round(rnd() * 1500);
            nearby.push({athleteId: id, ...(id === 'me' ? {self: true} : {}), ...(age === undefined ? {} : {age}),
                         state: {speed: val(speed), power: val(power), draft: val(draft), worldTime: now}});
        }
        const puller = k % 11 === 0 ? null : k % 13 === 0 ? order[2] : order[0];
        steps.push({now, nearby, positions, riderIds, selfId: 'me', puller,
                    active: !(k >= 380 && k < 400) && k % 97 !== 0, hill: k >= 250 && k < 320,
                    needed: k >= 520 ? 3 : 4, quiet: k >= 450 && k < 470, onlyCritical: k >= 470 && k < 500});
    }
    return steps;
}

test('gapStep from the sensors equals today\'s gapStep from rows and puller (73d58d9), every step', () => {
    let ref = G0.initialGaps();
    let st = G.initialGaps();
    let sensors = Sn.initialSensors();
    const seen = {watch: 0, drop: 0, room: 0, passed: 0, fast: 0, closing: 0, lost: 0, open: 0, early: 0, stale: 0, gone: 0};
    for (const [k, s] of sensorRide(600).entries()) {
        const {now, nearby, positions, riderIds, selfId, puller} = s;
        const flags = {active: s.active, hill: s.hill, needed: s.needed, quiet: s.quiet, onlyCritical: s.onlyCritical};
        // As paceline.mjs rotate() built gapStep's rows before the sensors.
        const rows = Object.fromEntries(nearby.filter(x => x && (x.self === true || riderIds.has(String(x.athleteId))))
            .map(x => [String(x.athleteId), {speed: x.state?.speed, power: x.state?.power, age: x.age ?? 0, draft: x.state?.draft}]));
        ref = G0.gapStep(ref, {now, selfId, positions, ...flags, riders: rows, puller});
        sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, puller, feedOwn: false});
        st = G.gapStep(st, {now, selfId, positions, ...flags, sensors});
        assert.deepEqual(st.riders, ref.riders, `step ${k}: the rows`);
        assert.equal(st.frontId, ref.frontId, `step ${k}`);
        assert.equal(st.quiet, ref.quiet, `step ${k}`);
        assert.equal(st.onlyCritical, ref.onlyCritical, `step ${k}`);
        for (const id of ['me', 'a', 'c', 'f']) {
            assert.deepEqual(G.gapView(st, id, {speedKmh: 42}), G0.gapView(ref, id, {speedKmh: 42}), `step ${k}: view from ${id}`);
            assert.deepEqual(G.cutOff(st, id), G0.cutOff(ref, id), `step ${k}: cutOff from ${id}`);
            assert.deepEqual([...G.cutBehind(st, id)], [...G0.cutBehind(ref, id)], `step ${k}: cutBehind from ${id}`);
        }
        for (const r of Object.values(ref.riders)) {
            seen.watch += r.watch >= G.GAP_WATCH_N;
            seen.drop += r.drop;
            seen.room += r.room;
            seen.passed += r.passed;
            seen.fast += r.fast >= G.GAP_FAST_STEPS;
            seen.closing += r.closing;
            seen.lost += r.lost;
            seen.open += r.open;
            seen.early += r.early && !r.open;
        }
        seen.stale += Object.values(rows).some(r => r.age > G.GAP_WATCH_AGE_MS);
        seen.gone += positions.some(p => !rows[p.id]);
    }
    // The ride reaches every rule that reads the rows, the series or the pullers.
    for (const [k, v] of Object.entries(seen)) {
        assert.ok(v > 0, `${k}: ${JSON.stringify(seen)}`);
    }
});


// ---------- the run's settings (engine settings, params): GAP_ values over DEFAULTS ----------

// `run`'s opts for a params tree (undefined: none, as the mod passes); each test compares a default run with one that
// moves a single value.
const withParams = params => ({params});

test('gapStep: params.GAP_ON_M moves the full warning', () => {
    const fn = () => line(['me', 'b', 'c', 'cora'], [2, 2, 11]);
    const open = params => run(fn, {to: 20, opts: withParams(params)}).riders.cora.open;
    assert.equal(open(undefined), true, '11 m is full at the default 10 m');
    assert.equal(open({}), true);
    assert.equal(open({GAP_ON_M: 12}), false, 'the core\'s onM moves with it');
    assert.equal(open({GAP_ON_M: 12, GAP_HOLD_MS: 1000}), false);
    assert.equal(open({GAP_ON_M: 10.5}), true);
    // A hill uses GAP_HILL_ON_M: 16 m is full only above it.
    const hillOpen = params => run(() => line(['me', 'b', 'c', 'cora'], [2, 2, 16]),
        {to: 20, hill: true, opts: withParams(params)}).riders.cora.open;
    assert.equal(hillOpen(undefined), true);
    assert.equal(hillOpen({GAP_HILL_ON_M: 17}), false);
});


test('gapStep: params.GAP_EARLY_M moves the early stage', () => {
    const early = (params, gap = 9, hill = false) => run(() => line(['me', 'b', 'c', 'cora'], [2, 2, gap]),
        {to: 20, hill, opts: withParams(params)}).riders.cora.early;
    assert.equal(early(undefined), true, '9 m is early from the default 8 m');
    assert.equal(early({GAP_EARLY_M: 10}), false);
    assert.equal(early({GAP_EARLY_M: 6, GAP_ARM_M: 99}), true);
    assert.equal(early(undefined, 7), false);
    assert.equal(early({GAP_EARLY_M: 6}, 7), true, '7 m is early from 6 m');
    // On a hill the early threshold is GAP_HILL_EARLY_M (12 m) and the offset to GAP_EARLY_M moves the watch and E3.
    assert.equal(early(undefined, 13, true), true);
    assert.equal(early({GAP_HILL_EARLY_M: 14}, 13, true), false);
});


test('gapStep: params.GAP_HOLD_MS and GAP_AREA_MS move the hold and the area', () => {
    const fn = t => line(['me', 'cora'], [t < 10 ? 2 : 9]);
    const early = (to, params) => run(fn, {to, opts: withParams(params)}).riders.cora.early;
    assert.equal(early(14, undefined), true, 'the area: 1 m·s a second from t = 11, 4 m·s at t = 14');
    assert.equal(early(14, {GAP_AREA_MS: 6}), false);
    assert.equal(early(15, {GAP_AREA_MS: 6}), false);
    assert.equal(early(16, {GAP_AREA_MS: 6}), true, 'the hold of 5 s from t = 11');
    assert.equal(early(14, {GAP_AREA_MS: 6, GAP_HOLD_MS: 2000}), true);
});


test('gapStep: params.GAP_ROOM_M, GAP_ROOM_MS, GAP_ROOM_DV_KMH and GAP_WATCH_AGE_MS move making room', () => {
    // As 'making room' above: pat pulled until t = 19; from t = 20 cora is `gap` m behind me, pat is 2.5 m
    // ahead of me.
    const at20 = ({gap = 7.5, aheadGap = 2.5, patSpeed = 36, patAge = 0, params} = {}) => run(
        t => line(['pat', 'me', 'cora'], t < 20 ? [2, 2] : [aheadGap, gap]),
        {to: 20, puller: t => (t <= 19 ? 'pat' : null), opts: withParams(params), rows: t => ({
            pat: {speed: patSpeed, power: 200, age: patAge, draft: 100},
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: t < 17 ? {speed: 40, power: 250, age: 0, draft: 150} : {speed: 38, power: 250, age: 0, draft: 30}})})
        .riders.cora;
    assert.equal(at20().room, true);
    // 39 m ahead of her.
    assert.equal(at20({aheadGap: 31.5}).room, true);
    assert.equal(at20({aheadGap: 31.5, params: {GAP_ROOM_M: 30}}).room, false);
    assert.equal(at20({aheadGap: 31.5, params: {GAP_ROOM_M: 30}}).drop, true);
    assert.equal(at20({aheadGap: 33}).room, false);
    assert.equal(at20({aheadGap: 33, params: {GAP_ROOM_M: 45}}).room, true);
    // Puller 1 s ago.
    assert.equal(at20({params: {GAP_ROOM_MS: 500}}).room, false);
    assert.equal(at20({params: {GAP_ROOM_MS: 1000}}).room, true);
    // 0.6 km/h slower.
    assert.equal(at20({patSpeed: 37.4}).room, true);
    assert.equal(at20({patSpeed: 37.4, params: {GAP_ROOM_DV_KMH: 1}}).room, false);
    // Data 2.5 s old.
    assert.equal(at20({patAge: 2500}).room, false);
    assert.equal(at20({patAge: 2500, params: {GAP_WATCH_AGE_MS: 3000}}).room, true);
});


test('gapStep: params.GAP_PASS_M and GAP_PASS_DV_KMH move being passed', () => {
    const at = ({gaps = [7.5, 5], danSpeed = 40, params} = {}) => run(
        t => line(['me', 'cora', 'dan'], gaps),
        {to: 20, puller: t => (t <= 19 ? 'cora' : null), opts: withParams(params), rows: () => ({
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: {speed: 38, power: 250, age: 0, draft: 30},
            dan: {speed: danSpeed, power: 300, age: 0, draft: 100}})}).riders.cora;
    assert.deepEqual([at().passed, at().drop], [true, false]);
    // dan 10.5 m behind her.
    assert.equal(at({gaps: [7.5, 10.5]}).passed, false);
    assert.equal(at({gaps: [7.5, 10.5], params: {GAP_PASS_M: 11}}).passed, true);
    assert.equal(at({params: {GAP_PASS_M: 4}}).passed, false);
    // 0.4 km/h faster.
    assert.equal(at({danSpeed: 38.4}).passed, false);
    assert.equal(at({danSpeed: 38.4, params: {GAP_PASS_DV_KMH: 0.3}}).passed, true);
    assert.equal(at({params: {GAP_PASS_DV_KMH: 3}}).passed, false);
    // She was puller 1 s ago (t = 19, the step at t = 20): GAP_ROOM_MS is the window of being passed too.
    assert.equal(at({params: {GAP_ROOM_MS: 500}}).passed, false);
    assert.equal(at({params: {GAP_ROOM_MS: 1000}}).passed, true);
});


test('gapStep: params.GAP_GONE_M and GAP_FINISHERS reach the shared pair logic and the default needed', () => {
    // dan is 250 m behind cora: in the group below the default 300 m, gone with GAP_GONE_M 200.
    const fn = () => line(['me', 'b', 'cora', 'dan'], [2, 2, 250]);
    const inGroup = params => 'dan' in run(fn, {to: 10, opts: withParams(params)}).riders;
    assert.equal(inGroup(undefined), true);
    assert.equal(inGroup({GAP_GONE_M: 200}), false);
    // `needed` falls back to GAP_FINISHERS: a gap behind the 3rd rider is critical with 4 needed, not with 2.
    const critical = params => {
        let st = G.initialGaps();
        for (let t = 0; t <= 10; t++) {
            st = G.gapStep(st, {now: t * 1000, positions: line(['me', 'b', 'c', 'cora'], [2, 2, 15]), selfId: 'me',
                                active: true, params});
        }
        return st.riders.cora.critical;
    };
    assert.equal(critical(undefined), true);
    assert.equal(critical({GAP_FINISHERS: 2}), false);
    assert.equal(critical({}), true);
});


test('gapStep: params.GAP_POWER_MIN, GAP_WATCH_M, GAP_WATCH_N, GAP_WATCH_P and GAP_WATCH_DV_KMH move the watch', () => {
    const early = (to, params, w = {}) => run(
        t => line(['me', 'cora'], [t < 20 ? 2 : 7]),
        {to, opts: withParams(params), rows: t => ({
            me: {speed: 40, power: 300, age: 0},
            cora: t < 20 ? {speed: 40, power: 250, age: 0} : {speed: 38, power: 200, age: 0, ...w}})}).riders.cora.early;
    assert.equal(early(21, undefined), true);
    assert.equal(early(21, {GAP_WATCH_N: 3}), false);
    assert.equal(early(22, {GAP_WATCH_N: 3}), true);
    assert.equal(early(21, {GAP_WATCH_M: 7.5}), false);
    assert.equal(early(21, {GAP_WATCH_P: 0.7}), false, '0.8 of his mean is not under 0.7');
    assert.equal(early(21, {GAP_WATCH_DV_KMH: -3}), false, '2 km/h slower is not 3');
    assert.equal(early(21, {GAP_POWER_MIN: 22}), false, 'the 22nd sample is the one at t = 21 (the current one counts)');
    assert.equal(early(21, {GAP_POWER_MIN: 21}), true);
    // GAP_ARM_M and GAP_DISARM_M: armed from 5 m.
    assert.equal(early(21, {GAP_ARM_M: 8}), false);
});


test('gapStep: params.GAP_DROP_M, GAP_DROP_DV_KMH, GAP_DRAFT_W, GAP_DV_N and GAP_DRAFT_N move E3', () => {
    const drop = (params, {speed = 38, draft = 30, gap = 7.5} = {}) => run(
        t => line(['me', 'cora'], [t < 5 ? 2 : gap]),
        {to: 6, opts: withParams(params), rows: t => ({
            me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: {speed: t < 5 ? 40 : speed, power: 250, age: 0, draft: t < 5 ? 100 : draft}})}).riders.cora.drop;
    assert.equal(drop(undefined), true);
    assert.equal(drop({GAP_DROP_M: 8}), false);
    assert.equal(drop({GAP_DROP_DV_KMH: -2.5}), false);
    assert.equal(drop({GAP_DRAFT_W: 20}), false);
    assert.equal(drop({GAP_DRAFT_W: 20}, {draft: 10}), true);
    // The speed over the last GAP_DV_N samples: cora is slow for 2 samples (t = 5 and 6) after 40 km/h: the mean over 3
    // is 38.7 (1.3 under him), over 6 it is 39.3 (0.7 under).
    assert.equal(drop({GAP_DV_N: 3}), true);
    assert.equal(drop({GAP_DV_N: 6}), false);
    // Draft over the last GAP_DRAFT_N samples (100 W before t = 5).
    assert.equal(drop({GAP_DRAFT_N: 2}), true);
    assert.equal(drop({GAP_DRAFT_N: 10}), false, 'the 100 W before t = 5 are in the mean (80 W)');
});


test('gapStep: params.GAP_CLOSE_* and GAP_LOST_M move closing and let go', () => {
    // As 'closing: on after a 1.2 m fall over 2 steps with the rider behind 0.8 km/h faster'.
    const closing = (params, {dv = 0.8, fall = 1.2} = {}) => run(
        t => line(['me', 'cora'], [t < 10 ? 12 : t === 10 ? 12 - fall / 2 : 12 - fall]),
        {to: 11, opts: withParams(params), rows: () => ({
            me: {speed: 40, power: 300, age: 0}, cora: {speed: 40 + dv, power: 250, age: 0}})}).riders.cora.closing;
    assert.equal(closing(undefined), true);
    assert.equal(closing({GAP_CLOSE_M: 1.5}), false);
    assert.equal(closing({GAP_CLOSE_DV_KMH: 1}), false);
    assert.equal(closing({GAP_CLOSE_STEPS: 1}), false, 'a fall of 0.6 m over one step');
    assert.equal(closing({GAP_CLOSE_SPAN_MS: 1000}), false);
    assert.equal(closing({GAP_CLOSE_AGE_MS: -1}), false);
    // GAP_LOST_M: 40 m is let go with 40, not with the default 50 (needed 1: not critical).
    const lost = params => run(() => line(['me', 'b', 'cora'], [2, 45]), {to: 10, needed: 1, opts: withParams(params)})
        .riders.cora.lost;
    assert.equal(lost(undefined), false);
    assert.equal(lost({GAP_LOST_M: 40}), true);
});


test('gapView: reads the run\'s params', () => {
    // A 9 m gap: early with the defaults, gone from the view with GAP_OFF_M 10.
    const st = run(() => line(['me', 'cora'], [9]), {to: 10});
    assert.equal(G.gapView(st, 'me').level, 'early', 'the default GAP_OFF_M (6 m)');
    assert.equal(G.gapView(st, 'me', {params: {}}).level, 'early');
    assert.equal(G.gapView(st, 'me', {params: {GAP_OFF_M: 10}}), null);
    assert.equal(G.gapView(st, 'me', {speedKmh: 40, params: {GAP_OFF_M: 10}}), null);
    // GAP_MIN_KMH: the seconds at 20 km/h exist with the default 10, not with 25.
    const far = run(() => line(['me', 'cora'], [12]), {to: 10});
    assert.equal(G.gapView(far, 'me', {speedKmh: 20}).s, 2.2);
    assert.equal(G.gapView(far, 'me', {speedKmh: 20, params: {GAP_MIN_KMH: 25}}).s, null);
    assert.equal(G.gapView(far, 'me', {speedKmh: 20, params: {}}).s, 2.2);
    // A run that moved GAP_OFF_M for its step shows the same through the view: the 9 m gap is no warning at 10 m.
    const params = {GAP_OFF_M: 10};
    assert.equal(G.gapView(run(() => line(['me', 'cora'], [9]), {to: 10, opts: withParams(params)}), 'me', {params}), null);
});


test('cutOff: reads the run\'s params', () => {
    // ben's gap shrinks to 8 m (smoothed) and stays open: it cuts nobody at the default GAP_ON_M (10 m), but with
    // GAP_ON_M 7.
    const st = run(t => line(ROW, [2, t <= 8 ? 12 : 8, 2, 2, 2]), {to: 12});
    assert.equal(st.riders.ben.open, true);
    assert.equal(G.cutOff(st, 'me'), null);
    assert.equal(G.cutOff(st, 'me', {}), null);
    assert.deepEqual(G.cutOff(st, 'me', {GAP_ON_M: 7}), {ids: ['ben', 'cleo', 'dan', 'eve'], id: 'ben', m: 8});
});


test('gapStep: params: {} and DEFAULTS give the same states as no params, every step', () => {
    let a = G.initialGaps(), b = G.initialGaps(), c = G.initialGaps();
    let sensors = Sn.initialSensors();
    for (const [k, s] of sensorRide(600).entries()) {
        const {now, nearby, positions, riderIds, selfId, puller} = s;
        const flags = {active: s.active, hill: s.hill, needed: s.needed, quiet: s.quiet, onlyCritical: s.onlyCritical};
        sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, puller, feedOwn: false});
        a = G.gapStep(a, {now, selfId, positions, ...flags, sensors});
        b = G.gapStep(b, {now, selfId, positions, ...flags, sensors, params: {}});
        c = G.gapStep(c, {now, selfId, positions, ...flags, sensors, params: {...G.DEFAULTS}});
        assert.deepEqual(b, a, `step ${k}: params {}`);
        assert.deepEqual(c, a, `step ${k}: every value given as its default`);
        for (const id of ['me', 'a', 'f']) {
            assert.deepEqual(G.gapView(c, id, {speedKmh: 42, params: G.DEFAULTS}), G.gapView(a, id, {speedKmh: 42}));
            assert.deepEqual(G.cutOff(c, id, G.DEFAULTS), G.cutOff(a, id));
        }
    }
});


test('gapStep: params.GAP_CLEAR_MS, GAP_SMOOTH_N, GAP_AREA_DT_S, GAP_DISARM_M, GAP_POWER_N and GAP_FAST_STEPS', () => {
    // The clear: 12 m until t = 14, then 2 m; the median is under GAP_OFF_M from t = 16.
    const open = (to, params) => run(t => line(['me', 'b', 'c', 'cora'], [2, 2, t <= 14 ? 12 : 2]),
        {to, opts: withParams(params)}).riders.cora.open;
    assert.equal(open(18, undefined), true);
    assert.equal(open(19, undefined), false, 'GAP_CLEAR_MS (3 s) after t = 16');
    assert.equal(open(19, {GAP_CLEAR_MS: 6000}), true);
    assert.equal(open(21, {GAP_CLEAR_MS: 6000}), true);
    assert.equal(open(22, {GAP_CLEAR_MS: 6000}), false);
    // The median over GAP_SMOOTH_N raw gaps: one 15 m sample.
    const m = params => run(t => line(['me', 'cora'], [t === 10 ? 15 : 2]), {to: 10, opts: withParams(params)}).riders.cora.m;
    assert.equal(m(undefined), 2);
    assert.equal(m({GAP_SMOOTH_N: 1}), 15);
    // A step counts for at most GAP_AREA_DT_S seconds of area.
    const fn = t => line(['me', 'cora'], [t < 10 ? 2 : 10]);
    const area = params => {
        let st = run(fn, {to: 10, opts: withParams(params)});
        st = gapStep(st, {now: 11000, positions: fn(11), selfId: 'me', active: true, params});
        st = gapStep(st, {now: 21000, positions: fn(21), selfId: 'me', active: true, params});
        return st.riders.cora.area;
    };
    assert.equal(area(undefined), 2 + 2 * G.GAP_AREA_DT_S);
    assert.equal(area({GAP_AREA_DT_S: 3}), 2 + 2 * 3);
    // Armed from GAP_ARM_M, disarmed only below GAP_DISARM_M: 6 m, then 4.5 m.
    const armed = params => run(t => line(['me', 'cora'], [t < 10 ? 6 : 4.5]), {to: 11, opts: withParams(params)})
        .riders.cora.armed;
    assert.equal(armed(undefined), true);
    assert.equal(armed({GAP_DISARM_M: 4.8}), false);
    // The power history: the last GAP_POWER_N samples are all the watch's mean has (and it needs GAP_POWER_MIN).
    const watch = params => run(t => line(['me', 'cora'], [t < 20 ? 2 : 7]),
        {to: 21, opts: withParams(params), rows: t => ({me: {speed: 40, power: 300, age: 0},
            cora: t < 20 ? {speed: 40, power: 250, age: 0} : {speed: 38, power: 200, age: 0}})}).riders.cora.early;
    assert.equal(watch(undefined), true);
    assert.equal(watch({GAP_POWER_N: 5}), false, '5 samples are fewer than GAP_POWER_MIN');
    // F4: steps in a row at GAP_ON_M with the draft gone.
    const fast = (to, params) => run(t => line(['me', 'cora'], [t < 20 ? 2 : 12]),
        {to, opts: withParams(params), rows: () => ({me: {speed: 40, power: 300, age: 0},
            cora: {speed: 40, power: 250, age: 0, draft: 20}})}).riders.cora.open;
    assert.equal(fast(21, undefined), true);
    assert.equal(fast(21, {GAP_FAST_STEPS: 3}), false);
    assert.equal(fast(22, {GAP_FAST_STEPS: 3}), true);
});


// Every read of a GAP_ value separately (a per-key test can pass with one of a key's reads still on the constant):
// the core's own parameters (offM, holdMs, ageMs, and the clear the early stage shares), closing's reads, the hill
// offset and being passed.
test('gapStep: the core\'s GAP_OFF_M, GAP_HOLD_MS and GAP_WATCH_AGE_MS (F4) are the run\'s', () => {
    // 12 m until t = 14, then 7 m: the median is 7 m from t = 16. Not under the default GAP_OFF_M (6 m): stays open;
    // under 8 m: below for GAP_CLEAR_MS, closed.
    const open = (to, params) => run(t => line(['me', 'b', 'c', 'cora'], [2, 2, t <= 14 ? 12 : 7]),
        {to, opts: withParams(params)}).riders.cora.open;
    assert.equal(open(25, undefined), true);
    assert.equal(open(25, {GAP_OFF_M: 8}), false);
    assert.equal(open(18, {GAP_OFF_M: 8}), true, 'GAP_CLEAR_MS has not passed yet');
    // 11 m from t = 0 (no rows, no F4): the core's hold of 5 s.
    const held = (to, params) => run(() => line(['me', 'b', 'c', 'cora'], [2, 2, 11]),
        {to, opts: withParams(params)}).riders.cora.open;
    assert.equal(held(3, undefined), false);
    assert.equal(held(3, {GAP_HOLD_MS: 2000}), true);
    // F4 reads only fresh data: cora's rows are 2.5 s old.
    const f4 = (to, params) => run(t => line(['me', 'cora'], [t < 20 ? 2 : 12]),
        {to, opts: withParams(params), rows: () => ({me: {speed: 40, power: 300, age: 0},
            cora: {speed: 40, power: 250, age: 2500, draft: 20}})}).riders.cora;
    assert.equal(f4(21, undefined).open, false);
    assert.equal(f4(21, {GAP_WATCH_AGE_MS: 3000}).open, true);
    assert.equal(f4(21, {GAP_WATCH_AGE_MS: 3000}).fast, 2);
});


test('gapStep: the early stage clears after the run\'s GAP_CLEAR_MS', () => {
    // 9 m until t = 14: early (never open); then 2 m, the median is under GAP_OFF_M from t = 16.
    const early = (to, params) => run(t => line(['me', 'cora'], [t <= 14 ? 9 : 2]), {to, opts: withParams(params)})
        .riders.cora;
    assert.equal(early(14, undefined).open, false);
    assert.equal(early(18, undefined).early, true);
    assert.equal(early(19, undefined).early, false, 'GAP_CLEAR_MS (3 s) after t = 16');
    assert.equal(early(21, {GAP_CLEAR_MS: 6000}).early, true);
    assert.equal(early(22, {GAP_CLEAR_MS: 6000}).early, false);
});


test('gapStep: the hill offset follows the run\'s GAP_EARLY_M (E3 from GAP_DROP_M plus GAP_HILL_EARLY_M - GAP_EARLY_M)', () => {
    const drop = (gap, params) => run(() => line(['me', 'cora'], [gap]), {to: 6, hill: true, opts: withParams(params),
        rows: () => ({me: {speed: 40, power: 300, age: 0, draft: 100},
            cora: {speed: 38, power: 250, age: 0, draft: 30}})}).riders.cora.drop;
    // The defaults: 7 m + 4 m on a hill.
    assert.equal(drop(10.5, undefined), false);
    assert.equal(drop(11.5, undefined), true);
    // GAP_EARLY_M 6: the offset is 6 m (to 12), so from 13 m.
    assert.equal(drop(11.5, {GAP_EARLY_M: 6}), false);
    assert.equal(drop(12.5, {GAP_EARLY_M: 6}), false);
    assert.equal(drop(13.5, {GAP_EARLY_M: 6}), true);
});


test('closing: every read of GAP_CLOSE_STEPS, GAP_CLOSE_AGE_MS, GAP_CLOSE_M and GAP_OFF_M is the run\'s', () => {
    // A raw gap per step, cora 0.8 km/h faster than me, both rows `age` ms old.
    const close = (gap, to, params, {meAge = 0, coraAge = 0} = {}) => run(t => line(['me', 'cora'], [gap(t)]),
        {to, opts: withParams(params), rows: () => ({me: {speed: 40, power: 300, age: meAge},
            cora: {speed: 40.8, power: 250, age: coraAge}})}).riders.cora.closing;
    // The steps the fall is measured over: 1.2 m in the last step only (10, 12, 10.8: 0.8 m more over two).
    const lastStep = t => (t <= 8 ? 10 : t === 9 ? 12 : 10.8);
    assert.equal(close(lastStep, 10, undefined), false);
    assert.equal(close(lastStep, 10, {GAP_CLOSE_STEPS: 1}), true);
    // Only three samples at t = 2: over 3 steps there is no fall yet to measure (needs 4 samples).
    const early3 = t => 12 - 0.6 * t;
    assert.equal(close(early3, 2, undefined), true);
    assert.equal(close(early3, 2, {GAP_CLOSE_STEPS: 3}), false);
    assert.equal(close(early3, 3, {GAP_CLOSE_STEPS: 3}), true);
    // The age: either rider's rows at 2.5 s are too old for the default 2 s, not for 3 s.
    const fall = t => (t < 10 ? 12 : 12 - 0.6 * (t - 9));
    assert.equal(close(fall, 11, undefined), true);
    assert.equal(close(fall, 11, undefined, {meAge: 2500}), false);
    assert.equal(close(fall, 11, undefined, {coraAge: 2500}), false);
    assert.equal(close(fall, 11, {GAP_CLOSE_AGE_MS: 3000}, {meAge: 2500}), true, 'the rider ahead');
    assert.equal(close(fall, 11, {GAP_CLOSE_AGE_MS: 3000}, {coraAge: 2500}), true, 'the rider behind');
    // Only while the smoothed gap is GAP_OFF_M or more: 9 m falling to 7.8 m (the median 8.4 m).
    const near = t => (t < 10 ? 9 : 9 - 0.6 * (t - 9));
    assert.equal(close(near, 11, undefined), true);
    assert.equal(close(near, 11, {GAP_OFF_M: 9}), false);
    // On for GAP_CLOSE_M less than the smoothed gap's low plus it: a 2.4 m fall, then 0.4 m a step back up: the
    // default 1 m is passed at t = 16, 2 m is not.
    const back = t => (t < 10 ? 12 : t === 10 ? 10.8 : t === 11 ? 9.6 : 9.6 + 0.4 * (t - 11));
    assert.equal(close(back, 16, undefined), false);
    assert.equal(close(back, 16, {GAP_CLOSE_M: 2}), true);
    assert.equal(close(back, 17, {GAP_CLOSE_M: 2}), false);
    // Carried over a new pair (b gets between me and cora at t = 22, as in the test above) unless the gap jumped up
    // by GAP_CLOSE_M: 0.9 m larger is carried by default, not with 0.5 m.
    const rows = {me: {speed: 40, power: 300, age: 0}, b: {speed: 40, power: 300, age: 0},
                  cora: {speed: 40.8, power: 250, age: 0}};
    const swap = t => (t < 22 ? line(['me', 'cora'], [t < 20 ? 12 : 12 - 0.6 * (t - 19)]) :
        line(['me', 'b', 'cora'], [0.5, 12 - 0.6 * (t - 19) + 1.5]));
    const carried = params => run(swap, {to: 22, rows: () => rows, opts: withParams(params)}).riders.cora.closing;
    assert.equal(carried(undefined), true);
    assert.equal(carried({GAP_CLOSE_M: 0.5}), false);
});
