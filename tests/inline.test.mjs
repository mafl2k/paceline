// Run with: node --test tests/inline.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../pages/src/engine/inline.mjs';
import * as G from '../pages/src/engine/gaps.mjs';
import * as Sn from '../pages/src/engine/sensors.mjs';
import * as G0 from './fixtures/before/gaps.mjs';
import {importClosure} from './fixtures/closure.mjs';

// turns.mjs's gapTo at 73d58d9 (the main chain's reference, copied verbatim: the frozen gaps.mjs has no copy of it).
function gapTo0(gaps, selfId, id) {
    const rs = gaps?.riders;
    if (!gaps?.frontId || id === gaps.frontId) {
        return 0;
    }
    if (!rs[id]) {
        return Infinity;
    }
    const myAt = rs[selfId]?.at ?? 0;
    return Math.max(0, ...Object.values(rs).filter(r => r.at > myAt && r.at <= rs[id].at).map(r => r.m));
}

// climbdisplay.mjs's gap test at 73d58d9 on a gap state, with the trigger's own conditions as `keep(id, r)`.
const openGap0 = (gaps, minM, keep) => Object.entries(gaps?.riders || {}).some(([id, r]) => r.open && r.m >= minM &&
    keep(id, r));

// A made-up ride of a line of seven (a, b, c, me, d, e, f), once a second for 300 s, stepped as the mod does: the whole
// nearby list (speeds, powers, drafts, ages) through sensorsStep. The line rotates every 25 s, the relieved rider
// drifting back over 6 s (the pairs change); positions are noisy, some rows and positions missing, some stale, some
// without an age, some values null. Drops: d loses the wheel at 20 s with his draft gone (F4 opens before the hold),
// closing again from 55 s; I lose it at 80 s (nobody hangs behind me), back from 100 s; f is let go from 120 s (up to
// 80 m) and comes back from 240 s; b drops 30 m on the hill (180-230 s, GAP_HILL_ON_M; about 20 m behind the line); the line splits behind its
// second rider by 55 m in 270-299 s (critical with `needed` 4, let go once `needed` is 2 from 285 s). Inactive in
// 240-246 s and every 41st step.
function ride(n = 300, seed = 11) {
    let a = seed >>> 0;
    const rnd = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const IDS = ['a', 'b', 'c', 'me', 'd', 'e', 'f'];
    // [from s, steps growing, closing from s, m/s]
    const DROPS = {d: [20, 10, 55, 1.6], me: [80, 8, 100, 1.5], f: [120, 50, 240, 3], b: [185, 12, 215, 2.5]};
    const riderIds = new Set(IDS);
    let order = [...IDS];
    const steps = [];
    for (let k = 0; k < n; k++) {
        const now = 9e6 + k * 1000;
        if (k > 0 && k % 25 === 0) {
            order = [...order.slice(1), order[0]];
        }
        const relieved = order.at(-1);
        const back = k % 25 < 6 && k >= 25 ? k % 25 : 6;
        const extra = {}, mode = {};
        for (const id of IDS) {
            const d = DROPS[id];
            let g = 0;
            if (d && k >= d[0]) {
                const up = Math.min(k - d[0], d[1]) * d[3];
                const down = k >= d[2] ? (k - d[2]) * (d === DROPS.f ? 3 : 1.2) : 0;
                g = Math.max(0, up - down);
                mode[id] = k - d[0] < d[1] ? 'drop' : k >= d[2] && g > 0 ? 'close' : g > 0 ? 'hang' : null;
            }
            extra[id] = g;
        }
        const split = k >= 270 ? 55 : 0;
        const xs = {};
        order.forEach((id, i) => {
            const slot = id === relieved ? (order.length - 1) * (back / 6) : i;
            xs[id] = 10000 + k * 11.7 - slot * 2.4 - extra[id] - (i >= 2 ? split : 0) + (rnd() - 0.5) * 0.8;
        });
        const positions = IDS.filter(() => rnd() >= 0.02).map(id => ({id, x: xs[id]})).sort((p, q) => q.x - p.x);
        const val = (v, p = 0.04) => (rnd() < p ? null : Math.round(v * 10) / 10);
        const nearby = [];
        for (const id of IDS) {
            if (rnd() < 0.03) {
                continue;
            }
            const m = mode[id];
            const speed = 42 + (rnd() - 0.5) + (m === 'drop' ? -2.5 : m === 'close' ? 1.6 : 0);
            const power = m === 'drop' ? 150 + rnd() * 20 : 250 + (rnd() - 0.5) * 60;
            const draft = m === 'drop' || m === 'hang' || (split && order.indexOf(id) === 2) ? 20 + rnd() * 20 :
                order[0] === id ? 0 : 80 + rnd() * 40;
            const age = k % 23 === 0 ? 5000 : k % 17 === 0 ? undefined : Math.round(rnd() * 1500);
            nearby.push({athleteId: id, ...(id === 'me' ? {self: true} : {}), ...(age === undefined ? {} : {age}),
                         state: {speed: val(speed), power: val(power), draft: val(draft), worldTime: now}});
        }
        steps.push({now, nearby, positions, riderIds, selfId: 'me', puller: order[0],
                    active: !(k >= 240 && k < 247) && k % 41 !== 0, hill: k >= 180 && k < 230, needed: k >= 285 ? 2 : 4});
    }
    return steps;
}

// The ride through the frozen gapStep (73d58d9, from rows and puller as paceline.mjs built them then) and through the
// in-line step on the sensor store turnsStep reads (stepped from the whole list, before any puller stamp). Calls
// each(k, s, ref, st, prevRef) per step.
function replay(each) {
    let ref = G0.initialGaps(), st = I.initialInline(), sensors = Sn.initialSensors();
    for (const [k, s] of ride().entries()) {
        const {now, nearby, positions, riderIds, selfId, puller} = s;
        const rows = Object.fromEntries(nearby.map(x => [String(x.athleteId), {speed: x.state.speed,
            power: x.state.power, age: x.age ?? 0, draft: x.state.draft}]));
        const prevRef = ref;
        ref = G0.gapStep(ref, {now, selfId, positions, active: s.active, hill: s.hill, needed: s.needed, riders: rows,
                               puller});
        sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, feedOwn: false});
        st = I.inlineStep(st, {now, positions, selfId, active: s.active, hill: s.hill, needed: s.needed, sensors});
        each(k, s, ref, st, prevRef);
    }
}


test('LINE_ constants start equal to the gap warning\'s', () => {
    assert.deepEqual({...I.LINE_CORE}, {...G.GAP_CORE_DEFAULTS});
    assert.deepEqual([I.LINE_ON_M, I.LINE_HILL_ON_M, I.LINE_OFF_M, I.LINE_HOLD_MS, I.LINE_CLEAR_MS, I.LINE_SMOOTH_N,
                      I.LINE_LOST_M, I.LINE_FAST_STEPS, I.LINE_DRAFT_W, I.LINE_DRAFT_N, I.LINE_AGE_MS, I.LINE_GONE_M,
                      I.LINE_FINISHERS],
                     [10, 15, 6, 5000, 3000, 3, 50, 2, 60, 2, 2000, 300, 4]);
    assert.equal(I.LINE_FINISHERS, G.GAP_FINISHERS);
    assert.ok(Object.isFrozen(I.LINE_CORE));
});

test('lineCut equals cutOff (the frozen 73d58d9 gapStep), every step, with drafts', () => {
    const seen = {cut: 0, lostCut: 0, f4: 0, meBehind: 0, hill: 0, inactive: 0, critical: 0, swap: 0};
    replay((k, s, ref, st, prevRef) => {
        const cut = I.lineCut(st, 'me');
        assert.deepEqual(cut, G0.cutOff(ref, 'me'), `step ${k}`);
        const rs = Object.values(st.riders);
        seen.cut += !!cut;
        seen.lostCut += !!cut && !!st.riders[cut.id].lost;
        // F4: open while the smoothed gap has not been held GAP_HOLD_MS (the draft rule opened it).
        seen.f4 += rs.some(r => r.open && (r.above === null || s.now - r.above < I.LINE_HOLD_MS));
        seen.meBehind += !cut && rs.some(r => (r.open && r.m >= I.LINE_ON_M) || r.lost);
        seen.hill += s.hill && rs.some(r => r.open);
        seen.inactive += !s.active;
        seen.critical += rs.some(r => r.open && r.critical);
        seen.swap += Object.entries(st.riders).some(([id, r]) => prevRef.riders[id] && prevRef.riders[id].ahead !== r.ahead);
    });
    // The ride reaches every rule cutOff has: a cut, a let-go cut, F4, me behind the gap, the hill, inactive steps,
    // a critical gap, swaps.
    for (const [k, v] of Object.entries(seen)) {
        assert.ok(v > 0, `${k}: ${JSON.stringify(seen)}`);
    }
});

test('lineGapTo equals gapTo (turns.mjs at 73d58d9), every step and rider', () => {
    const seen = {zero: 0, inf: 0, pos: 0};
    replay((k, s, ref, st) => {
        for (const id of ['a', 'b', 'c', 'me', 'd', 'e', 'f', 'nobody']) {
            const v = I.lineGapTo(st, 'me', id);
            assert.equal(v, gapTo0(ref, 'me', id), `step ${k}: ${id}`);
            seen.zero += v === 0;
            seen.inf += v === Infinity;
            seen.pos += v > 0 && v < Infinity;
        }
    });
    assert.ok(seen.zero && seen.inf && seen.pos, JSON.stringify(seen));
    // No state (the gate off) is 0, as gapTo of no gap state.
    assert.equal(I.lineGapTo(null, 'me', 'd'), 0);
    assert.equal(I.lineGapTo(I.initialInline(), 'me', 'd'), 0);
});

test('lineOpenGap equals the climb display\'s gap test, with and without its conditions', () => {
    let on = 0, kept = 0;
    // The trigger's conditions as climbStep passes them (a made-up line and presence).
    const line = ['a', 'b', 'c', 'me'], present = ['a', 'b', 'c', 'me', 'd'];
    const keep = (id, r) => (r.behind || [id]).some(x => line.includes(x)) &&
        (line.includes(r.ahead) || present.includes(r.ahead));
    replay((k, s, ref, st) => {
        for (const minM of [10, 15]) {
            assert.equal(I.lineOpenGap(st, minM), openGap0(ref, minM, () => true), `step ${k}, ${minM} m`);
            assert.equal(I.lineOpenGap(st, minM, keep), openGap0(ref, minM, keep), `step ${k}, ${minM} m, kept`);
        }
        on += I.lineOpenGap(st, 15);
        kept += I.lineOpenGap(st, 15, keep);
    });
    assert.ok(on > kept && kept > 0, `${on} ${kept}`);
    assert.equal(I.lineOpenGap(null, 15), false);
});

test('in-line cleared when gated off (Review Focus 4): each gate flag, and the step clears the cut at once', () => {
    const base = {locked: false, finish: false, still: {still: false, since: null}, groups: {outside: false}};
    const flags = {live: true, planned: true, muted: false};
    assert.equal(I.inlineGate(base, flags), true);
    assert.equal(I.inlineGate({}, flags), true, 'no still, no groups yet: on');
    const off = [[{locked: true}, {}], [{finish: true}, {}], [{still: {still: true, since: 1}}, {}],
                 [{groups: {outside: true}}, {}], [{}, {live: false}], [{}, {planned: false}], [{}, {muted: true}]];
    for (const [s, f] of off) {
        assert.equal(I.inlineGate({...base, ...s}, {...flags, ...f}), false, JSON.stringify([s, f]));
    }
    // The same rule as gapGate's active, over every combination.
    for (let m = 0; m < 128; m++) {
        const b = i => !!(m & (1 << i));
        const st = {locked: b(0), finish: b(1), still: {still: b(2)}, groups: {outside: b(3)}};
        const fl = {live: b(4), planned: b(5), muted: b(6)};
        assert.equal(I.inlineGate(st, fl), G.gapGate(st, fl).active, String(m));
    }
    // A state with a cut, stepped inactive: no cut, no gap, no open gap, in that same step; the state is the initial one.
    let withCut = null;
    replay((k, s, ref, st) => {
        withCut ??= I.lineCut(st, 'me') ? {s, st} : null;
    });
    assert.ok(withCut, 'the ride has a cut');
    const {s} = withCut;
    const next = I.inlineStep(withCut.st, {now: s.now + 1000, positions: s.positions, selfId: 'me', active: false,
                                           hill: false, needed: 4, sensors: null});
    assert.deepEqual(next, I.initialInline());
    assert.equal(I.lineCut(next, 'me'), null);
    assert.equal(I.lineGapTo(next, 'me', 'd'), 0);
    assert.equal(I.lineOpenGap(next, 10), false);
});

test('inlineStep: no state yet starts from the initial one; needed defaults to LINE_FINISHERS', () => {
    const positions = [{id: 'a', x: 100}, {id: 'b', x: 98}, {id: 'me', x: 96}];
    const a = I.inlineStep(undefined, {now: 1000, positions, selfId: 'me', active: true});
    assert.deepEqual(a, I.inlineStep(I.initialInline(), {now: 1000, positions, selfId: 'me', active: true,
                                                         needed: I.LINE_FINISHERS}));
    assert.equal(a.frontId, 'a');
    assert.deepEqual(Object.keys(a.riders).sort(), ['b', 'me']);
});

test('inline.mjs reads nothing of the gap warning (gaps.mjs is nowhere in its imports)', () => {
    const closure = [...importClosure(new URL('../pages/src/engine/inline.mjs', import.meta.url))];
    assert.ok(closure.some(h => h.endsWith('/engine/gapcore.mjs')));
    assert.ok(!closure.some(h => h.endsWith('/engine/gaps.mjs')), closure.join(' '));
});

// ---------- params (engine settings) ----------

// Me in front and b 9 m behind me for 10 s: a gap of 9 m, held for longer than LINE_HOLD_MS.
const NINE = [{id: 'me', x: 100}, {id: 'b', x: 91}];
const hold9 = params => {
    let st;
    for (let k = 0; k < 10; k++) {
        st = I.inlineStep(st, {now: 1e6 + k * 1000, positions: NINE, selfId: 'me', active: true, params});
    }
    return st;
};

test('inlineStep: params.LINE_ON_M moves the cut (a 9 m gap: out with 8, in with the default 10)', () => {
    const low = {LINE_ON_M: 8};
    assert.equal(I.lineCut(hold9(null), 'me'), null);
    assert.equal(I.lineCut(hold9(low), 'me', low).id, 'b');
    assert.equal(I.lineCut(hold9(low), 'me', low).m, 9);
    // The cut reads the same value the step used: the step's open gap, judged by the default, is no cut.
    assert.equal(I.lineCut(hold9(low), 'me'), null);
    assert.equal(I.lineCut(hold9(low), 'me', {}), null);
});

test('inlineStep: no params, null, an empty object and the defaults give the same state', () => {
    const base = hold9(undefined);
    assert.deepEqual(hold9(null), base);
    assert.deepEqual(hold9({}), base);
    assert.deepEqual(hold9(Object.freeze({})), base);
    assert.deepEqual(hold9({...I.DEFAULTS}), base);
});

test('inlineStep: params.LINE_FINISHERS is the default `needed`, an explicit `needed` still wins', () => {
    const positions = [{id: 'a', x: 100}, {id: 'b', x: 98}, {id: 'me', x: 96}];
    const run = o => I.inlineStep(undefined, {now: 1000, positions, selfId: 'me', active: true, ...o});
    assert.deepEqual(run({params: {LINE_FINISHERS: 2}}), run({needed: 2}));
    assert.deepEqual(run({params: {LINE_FINISHERS: 2}, needed: 4}), run({}));
});
