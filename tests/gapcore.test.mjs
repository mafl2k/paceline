import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as C from '../pages/src/engine/gapcore.mjs';
import * as G from '../pages/src/engine/gaps.mjs';
import * as Sn from '../pages/src/engine/sensors.mjs';
import * as G0 from './fixtures/before/gaps.mjs';
import {importClosure} from './fixtures/closure.mjs';

// The fields the shared core keeps per rider (gapcore.mjs coreStep), the rest of a gap row is the warning's own.
const CORE = ['hist', 'm', 'g', 't', 'above', 'below', 'open', 'fast', 'lost', 'critical', 'at', 'ahead', 'behind'];
const coreOf = riders => Object.fromEntries(Object.entries(riders).map(([id, r]) =>
    [id, Object.fromEntries(CORE.map(k => [k, r[k]]))]));

// A made-up ride of a line of seven, stepped as the mod does (the whole nearby list through sensorsStep, the puller
// stamped after it), once a second. Up to 600 s: the line rotates every 30 s (the relieved rider drifts back over
// 8 s), b, d, e and me drop and some close again (d goes far enough to be let go when he can be spared), positions,
// speeds, powers and drafts are noisy, some values missing, some rows stale, missing or without an age; the puller
// is the front rider, none every 11th step, someone else every 13th. The line splits behind its third rider on the
// hill (a critical gap). A hill in 250-320 s, inactive in 380-400 s and
// every 97th step, quiet in 450-470 s, only critical in 470-500 s, needed 3 from 520 s.
// From 600 s a quiet line in a fixed order, every value there, with stretches for the rules the noisy part does not
// pin:
// - the series' lengths (gaps.mjs GAP_DRAFT_N, GAP_POWER_N): f rides 12 m behind e in 605-620 s with his drafts
//   110 W and 20 W in turn (the mean of two is 65 W, so his draft is never gone, for F4 and for E3; with one sample
//   it is every other step), and from 610 s 1.2 km/h slower than e (E3 then waits for the draft alone); e rides
//   250 W throughout but 3000 W at 621 s and 280 W while he is 6 m behind d and 2 km/h slower in 645-655 s (with his
//   last 30 samples the 3000 W is in his mean at 645-650 s and he is easing off; with 29 it is not);
// - let go and back: d (with e and f on his wheel) falls 60 m behind me in 662-672 s, where the team can spare him,
//   and comes back to 8 m in 673-685 s: he stays let go until under GAP_OFF_M (not GAP_ON_M); in 678-685 s b and c
//   are gone from the list, so d, still let go, is the third rider, under `needed`: the first break is there and
//   e and f behind him are critical;
// - F4 before the early stage: f 11 m behind e with his draft gone (20 W) in 700-720 s opens at the second step,
//   when the area is still under GAP_AREA_MS: the early stage is on because the warning is.
function ride(n = 730, seed = 7) {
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
        const now = 7e6 + k * 1000;
        const flags = {active: !(k >= 380 && k < 400) && k % 97 !== 0, hill: k >= 250 && k < 320,
                       needed: k >= 520 ? 3 : 4, quiet: k >= 450 && k < 470, onlyCritical: k >= 470 && k < 500};
        if (k >= 600) {
            const within = (a, b) => k >= a && k <= b;
            const behind = {f: within(605, 620) ? 12 : within(700, 720) ? 11 : 2.4, e: within(645, 655) ? 6 : 2.4,
                            d: within(662, 672) ? 60 : within(673, 685) ? 8 : 2.4};
            const here = IDS.filter(id => !(within(678, 685) && (id === 'b' || id === 'c')));
            let x = 20000 + k * 11.7;
            const positions = here.map((id, i) => {
                x -= i ? behind[id] ?? 2.4 : 0;
                return {id, x};
            });
            const nearby = here.map(id => {
                const eased = id === 'e' && within(645, 655);
                const power = id === 'e' ? (k === 621 ? 3000 : eased ? 280 : 250) : 240;
                const draft = id === 'a' ? 0 : id === 'f' && within(605, 620) ? (k % 2 ? 20 : 110) :
                    id === 'f' && within(700, 720) ? 20 : 100;
                const speed = eased ? 40 : id === 'f' && within(610, 620) ? 40.8 : 42;
                return {athleteId: id, ...(id === 'me' ? {self: true} : {}), age: 300,
                        state: {speed, power, draft, worldTime: now}};
            });
            steps.push({now, nearby, positions, riderIds, selfId: 'me', puller: 'a', ...flags, active: true,
                        hill: false, needed: 4, quiet: false, onlyCritical: false});
            continue;
        }
        if (k > 0 && k % 30 === 0) {
            order = [...order.slice(1), order[0]];
        }
        const relieved = order.at(-1);
        const back = k % 30 < 8 && k >= 30 ? k % 30 : 8;
        const extra = {};
        const state = {};
        for (const id of IDS) {
            const d = DROPS[id];
            let g = 0, mode = null;
            if (d && k >= d[0]) {
                const up = Math.min(k - d[0], d[1]) * d[3];
                const down = k >= d[2] ? (k - d[2]) * 1.2 : 0;
                g = Math.max(0, up - down);
                mode = k - d[0] < d[1] ? 'drop' : k >= d[2] && g > 0 ? 'close' : g > 0 ? 'hang' : null;
            }
            extra[id] = g;
            state[id] = mode;
        }
        // The line splits behind its third rider on the hill (up to 18 m, closed again by 292 s).
        const split = k >= 255 && k < 300 ? Math.max(0, Math.min(k - 255, 12) * 1.5 - Math.max(0, k - 280) * 1.5) : 0;
        const xs = {};
        order.forEach((id, i) => {
            const slot = id === relieved ? (order.length - 1) * (back / 8) : i;
            xs[id] = 10000 + k * 11.7 - slot * 2.4 - extra[id] - (i >= 3 ? split : 0) + (rnd() - 0.5) * 0.8;
        });
        const positions = IDS.filter(() => rnd() >= 0.02).map(id => ({id, x: xs[id]})).sort((p, q) => q.x - p.x);
        const val = (v, p = 0.04) => (rnd() < p ? null : Math.round(v * 10) / 10);
        const nearby = [];
        for (const id of IDS) {
            if (rnd() < 0.03) {
                continue;
            }
            const mode = state[id];
            const drifting = id === relieved && back < 8;
            const speed = 42 + (rnd() - 0.5) + (mode === 'drop' ? -2.5 : mode === 'close' ? 1.6 : 0) +
                (drifting ? -2 : 0) + (k % 30 < 8 && order.indexOf(id) === order.length - 2 ? 1 : 0);
            const power = mode === 'drop' ? 150 + rnd() * 20 : 250 + (rnd() - 0.5) * 60;
            const draft = mode === 'drop' || mode === 'hang' ? 20 + rnd() * 20 : order[0] === id ? 0 : 80 + rnd() * 40;
            const age = (k % 23 === 0) ? 5000 : (['b', 'c'].includes(id) && k % 9 === 0) ? 2500 :
                k % 17 === 0 ? undefined : Math.round(rnd() * 1500);
            nearby.push({athleteId: id, ...(id === 'me' ? {self: true} : {}), ...(age === undefined ? {} : {age}),
                         state: {speed: val(speed), power: val(power), draft: val(draft), worldTime: now}});
        }
        const puller = k % 11 === 0 ? null : k % 13 === 0 ? order[2] : order[0];
        steps.push({now, nearby, positions, riderIds, selfId: 'me', puller, ...flags});
    }
    return steps;
}

// The ride through the frozen gapStep (73d58d9, from rows and puller as paceline.mjs rotate() built them then) and
// through the sensor store the mod steps (sensorsStep before turnsStep, the puller stamped after it). Calls
// each(k, s, ref, sensors) per step.
function replay(each) {
    let ref = G0.initialGaps();
    let sensors = Sn.initialSensors();
    for (const [k, s] of ride().entries()) {
        const {now, nearby, positions, riderIds, selfId, puller} = s;
        const rows = Object.fromEntries(nearby.filter(x => x && (x.self === true || riderIds.has(String(x.athleteId))))
            .map(x => [String(x.athleteId), {speed: x.state?.speed, power: x.state?.power, age: x.age ?? 0,
                                             draft: x.state?.draft}]));
        ref = G0.gapStep(ref, {now, selfId, positions, active: s.active, hill: s.hill, needed: s.needed,
                               quiet: s.quiet, onlyCritical: s.onlyCritical, riders: rows, puller});
        sensors = Sn.stampPull(Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, feedOwn: false}),
                               puller, now);
        each(k, s, ref, sensors);
    }
}


test('core equals gapStep\'s core fields (the frozen 73d58d9 gapStep), every step', () => {
    let st = C.initialCore();
    const seen = {open: 0, lost: 0, fast: 0, critical: 0, uncritical: 0, swap: 0, hill: 0, inactive: 0, behind2: 0};
    let prevRef = G0.initialGaps();
    replay((k, s, ref, sensors) => {
        const prev = st;
        st = C.coreStep(st, {now: s.now, positions: s.positions, selfId: s.selfId, active: s.active, hill: s.hill,
                             needed: s.needed, sensors, p: G.GAP_CORE_DEFAULTS});
        assert.deepEqual(Object.keys(st).sort(), ['frontId', 'riders'], `step ${k}`);
        assert.deepEqual(coreOf(st.riders), coreOf(ref.riders), `step ${k}: the core rows`);
        for (const [id, r] of Object.entries(st.riders)) {
            assert.deepEqual(Object.keys(r).sort(), [...CORE, 'same', 'draftGone'].sort(), `step ${k}: ${id}`);
            assert.equal(r.same, prevRef.riders[id]?.ahead === r.ahead, `step ${k}: ${id} same`);
        }
        assert.equal(st.frontId, ref.frontId, `step ${k}`);
        for (const [id, r] of Object.entries(st.riders)) {
            seen.open += r.open;
            seen.lost += r.lost;
            seen.fast += r.fast >= G.GAP_FAST_STEPS;
            seen.critical += r.critical && r.m >= G.GAP_ON_M;
            seen.uncritical += !r.critical && r.m >= G.GAP_ON_M;
            seen.swap += !!prev.riders[id] && prev.riders[id].ahead !== r.ahead;
            seen.behind2 += r.behind.length >= 2;
        }
        seen.hill += s.hill && Object.values(st.riders).some(r => r.open);
        seen.inactive += !s.active;
        prevRef = ref;
    });
    // The ride reaches every core rule: the hold and F4, let go and critical, swaps, a hill, inactive steps.
    for (const [k, v] of Object.entries(seen)) {
        assert.ok(v > 0, `${k}: ${JSON.stringify(seen)}`);
    }
});


test('gapStep on the core equals the frozen gapStep, every field and view (series lengths pinned)', () => {
    let st = G.initialGaps();
    const seen = {f: 0, e3: 0, e: 0, release: 0, moved: 0, f4early: 0};
    const sm = (sensors, id) => C.mean(Sn.stepSeries(sensors, id, 'v', G.GAP_DV_N));
    replay((k, s, ref, sensors) => {
        st = G.gapStep(st, {now: s.now, positions: s.positions, selfId: s.selfId, active: s.active, hill: s.hill,
                            needed: s.needed, quiet: s.quiet, onlyCritical: s.onlyCritical, sensors});
        assert.deepEqual(st.riders, ref.riders, `step ${k}: the rows`);
        assert.equal(st.frontId, ref.frontId, `step ${k}`);
        assert.equal(st.quiet, ref.quiet, `step ${k}`);
        assert.equal(st.onlyCritical, ref.onlyCritical, `step ${k}`);
        for (const id of ['me', 'a', 'c', 'f']) {
            assert.deepEqual(G.gapView(st, id, {speedKmh: 42}), G0.gapView(ref, id, {speedKmh: 42}), `step ${k}: ${id}`);
            assert.deepEqual(G.cutOff(st, id), G0.cutOff(ref, id), `step ${k}: cutOff from ${id}`);
        }
        // The pinning stretch is reached as intended: f at 12 m with his draft there (the mean of 110 W and
        // 20 W), e easing off by the mean that holds the 3000 W.
        const r = ref.riders;
        if (k >= 606 && k <= 620) {
            seen.f += r.f.g >= G.GAP_ON_M && r.f.fast === 0;
            // Everything E3 asks for but the draft (slower by the means, fresh, no room, not passed): no drop.
            seen.e3 += sm(sensors, 'f') - sm(sensors, 'e') <= G.GAP_DROP_DV_KMH && !r.f.room && !r.f.passed &&
                !r.f.drop;
        }
        if (k >= 646 && k <= 650) {
            seen.e += r.e.watch > 0;
        }
        if (k >= 675 && k <= 685) {
            seen.release += r.d.lost && r.d.m >= G.GAP_OFF_M && r.d.m < G.GAP_ON_M;
        }
        if (k >= 678 && k <= 685) {
            seen.moved += r.d.lost && !r.d.open && r.d.at < s.needed && r.f.at >= s.needed && r.f.critical;
        }
        if (k === 701) {
            seen.f4early += r.f.open && r.f.early && r.f.area < G.GAP_AREA_MS && !r.f.drop && r.f.watch === 0;
        }
    });
    assert.deepEqual(seen, {f: 15, e3: 9, e: 5, release: 11, moved: 8, f4early: 1});
});


// Two riders behind me, c on b's wheel (12 m behind him from 10 s); at 20 s c and b swap places with c 20 m behind
// me and b on his wheel. Without the reset c's median would still be 12 m.
function swapRide(p, to) {
    let st = C.initialCore();
    const out = [];
    for (let t = 0; t <= to; t++) {
        const ids = t < 20 ? ['me', 'b', 'c'] : ['me', 'c', 'b'];
        const gaps = t < 20 ? [2, t >= 10 ? 12 : 2] : [20, 2];
        let x = 1000;
        const positions = ids.map((id, i) => ({id, x: (x -= i ? gaps[i - 1] : 0)}));
        st = C.coreStep(st, {now: t * 1000, positions, selfId: 'me', active: true, needed: 4, sensors: null, p});
        out.push(st);
    }
    return out;
}

test('core resets a pair on a swap (Review Focus 3), for each caller\'s parameters', () => {
    for (const p of [G.GAP_CORE_DEFAULTS, {...G.GAP_CORE_DEFAULTS, smoothN: 5, onM: 11}]) {
        const s = swapRide(p, 21);
        // Before the swap c's history is of the gap behind b.
        assert.deepEqual(s[19].riders.c.hist, Array(p.smoothN).fill(12));
        assert.equal(s[19].riders.c.ahead, 'b');
        // The rider ahead changed: c's history starts over with the new pair's gap (20 m; the old history's median
        // would give 12 m), and b's (now behind c) with his 2 m (the same value as before: only the history's length
        // tells the reset there).
        assert.equal(s[20].riders.c.ahead, 'me');
        assert.equal(s[20].riders.c.same, false);
        assert.deepEqual(s[20].riders.c.hist, [20]);
        assert.equal(s[20].riders.c.m, 20);
        assert.deepEqual(s[20].riders.b.hist, [2]);
        assert.equal(s[20].riders.b.ahead, 'c');
        assert.deepEqual(s[21].riders.c.hist, [20, 20]);
        assert.equal(s[21].riders.c.same, true);
    }
    // The warning's state on the core does the same.
    let st = G.initialGaps();
    for (let t = 0; t <= 20; t++) {
        const ids = t < 20 ? ['me', 'b', 'c'] : ['me', 'c', 'b'];
        const gaps = t < 20 ? [2, t >= 10 ? 12 : 2] : [20, 2];
        let x = 1000;
        const positions = ids.map((id, i) => ({id, x: (x -= i ? gaps[i - 1] : 0)}));
        st = G.gapStep(st, {now: t * 1000, positions, selfId: 'me', active: true});
    }
    assert.deepEqual(st.riders.c.hist, [20]);
    assert.equal(st.riders.c.m, 20);
    assert.deepEqual(st.riders.b.hist, [2]);
    // The area above the early threshold starts over with the pair too: one step's worth.
    assert.equal(st.riders.c.area, 20 - G.GAP_EARLY_M);
});


test('parameters are the caller\'s: onM 20 opens later than onM 10', () => {
    // c's gap behind b: 15 m from 10 s, 25 m from 30 s.
    const run = p => {
        let st = C.initialCore();
        let opened = null;
        for (let t = 0; t <= 60; t++) {
            const g = t >= 30 ? 25 : t >= 10 ? 15 : 2;
            const positions = [{id: 'me', x: 1000}, {id: 'b', x: 998}, {id: 'c', x: 998 - g}];
            st = C.coreStep(st, {now: t * 1000, positions, selfId: 'me', active: true, needed: 4, sensors: null,
                                 p});
            if (opened === null && st.riders.c.open) {
                opened = t;
            }
        }
        return opened;
    };
    const p = {...G.GAP_CORE_DEFAULTS, onM: 10, lostM: 100};
    // The median of 3 reaches the threshold one step after the raw gap, open GAP_HOLD_MS later.
    assert.equal(run(p), 11 + G.GAP_HOLD_MS / 1000);
    assert.equal(run({...p, onM: 20}), 31 + G.GAP_HOLD_MS / 1000);
    assert.equal(run({...p, onM: 20, holdMs: 2000}), 33);
    // The hill threshold is the caller's too.
    const hill = q => {
        let st = C.initialCore();
        for (let t = 0; t <= 40; t++) {
            const positions = [{id: 'me', x: 1000}, {id: 'c', x: 984}];
            st = C.coreStep(st, {now: t * 1000, positions, selfId: 'me', active: true, hill: true, needed: 4, sensors: null,
                                 p: q});
        }
        return st.riders.c.open;
    };
    assert.equal(hill(p), true, '16 m opens at the warning\'s 15 m on a hill');
    assert.equal(hill({...p, hillOnM: 17}), false);
    // Let go at the caller's lostM (with riders to spare: needed 1).
    const lost = q => C.coreStep(C.initialCore(), {now: 0, positions: [{id: 'me', x: 1000}, {id: 'c', x: 940}],
        selfId: 'me', active: true, needed: 1, sensors: null, p: q}).riders.c.lost;
    assert.equal(lost({...p, lostM: 50}), true);
    assert.equal(lost({...p, lostM: 70}), false);
    // A parameter left out is an error, not a silent default.
    assert.throws(() => C.coreStep(C.initialCore(), {now: 0, positions: [], selfId: 'me', active: true, needed: 4,
                                                      p: {...p, ageMs: undefined}}), /ageMs/);
    assert.throws(() => C.coreStep(C.initialCore(), {now: 0, positions: [], selfId: 'me', active: false, needed: 4,
                                                      p: {...p, goneM: undefined}}), /goneM/);
});


// c behind me with the gap gap(t) and his data row(t) ({draft, age}, or null for none), stepped once a second through
// a sensor store as the mod does; returns the states.
function pair(p, {to = 40, gap, row = () => null, hill = false, needed = 4}) {
    let st = C.initialCore();
    let sensors = Sn.initialSensors();
    const out = [];
    for (let t = 0; t <= to; t++) {
        const now = t * 1000;
        const positions = [{id: 'me', x: 1000}, {id: 'c', x: 1000 - gap(t)}];
        const r = row(t);
        const nearby = [{athleteId: 'me', self: true, age: 0, state: {speed: 42, power: 250, draft: 0}},
                        ...(r ? [{athleteId: 'c', age: r.age ?? 0, state: {speed: 42, power: 250, draft: r.draft}}] : [])];
        sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds: new Set(['me', 'c']), selfId: 'me',
                                           feedOwn: false});
        st = C.coreStep(st, {now, positions, selfId: 'me', active: true, hill, needed, sensors, p});
        out.push(st);
    }
    return out;
}
const openedAt = states => states.findIndex(s => s.riders.c?.open);
const closedAt = states => states.findIndex((s, t) => t > 0 && states[t - 1].riders.c?.open && !s.riders.c?.open);

test('every parameter is the caller\'s (F4, the clear, the group, let go together)', () => {
    const p = G.GAP_CORE_DEFAULTS;
    const gap = t => (t >= 10 ? 12 : 2);
    // F4: 12 m with his draft gone opens at the second step (the hold alone at 16 s).
    const gone = {gap, row: () => ({draft: 20})};
    assert.equal(openedAt(pair(p, {gap})), 16);
    assert.equal(openedAt(pair(p, gone)), 11);
    assert.equal(openedAt(pair({...p, fastSteps: 4}, gone)), 13);
    // draftW: 70 W is the draft still there for the warning.
    assert.equal(openedAt(pair(p, {gap, row: () => ({draft: 70})})), 16);
    assert.equal(openedAt(pair({...p, draftW: 80}, {gap, row: () => ({draft: 70})})), 11);
    // draftN: 200 W up to 10 s, then 20 W: the mean of two is gone from 12 s, the last one alone from 11 s.
    const late = {gap, row: t => ({draft: t >= 11 ? 20 : 200})};
    assert.equal(openedAt(pair(p, late)), 13);
    assert.equal(openedAt(pair({...p, draftN: 1}, late)), 12);
    // ageMs: data 2.5 s old is not fresh for the warning.
    assert.equal(openedAt(pair(p, {gap, row: () => ({draft: 20, age: 2500})})), 16);
    assert.equal(openedAt(pair({...p, ageMs: 3000}, {gap, row: () => ({draft: 20, age: 2500})})), 11);
    // offM and clearMs: back to 5 m at 30 s; the median is under 6 m from 31 s, cleared 3 s later.
    const back = {gap: t => (t >= 30 ? 5 : t >= 10 ? 12 : 2)};
    assert.equal(closedAt(pair(p, back)), 34);
    assert.equal(closedAt(pair({...p, clearMs: 1000}, back)), 32);
    assert.equal(closedAt(pair({...p, offM: 4}, back)), -1);
    // goneM: 250 m behind is in the warning's group.
    assert.ok(pair(p, {to: 0, gap: () => 250})[0].riders.c);
    assert.equal(pair({...p, goneM: 200}, {to: 0, gap: () => 250})[0].riders.c, undefined);
    // Riders together with one let go: let go while under the flat onM, also on a hill (d 12 m behind c, who is
    // 60 m behind me and can be spared).
    const together = q => C.coreStep(C.initialCore(), {now: 0, selfId: 'me', active: true, hill: true, needed: 1,
        positions: [{id: 'me', x: 1000}, {id: 'c', x: 940}, {id: 'd', x: 928}], sensors: null, p: q}).riders;
    assert.equal(together(p).c.lost, true);
    assert.equal(together(p).d.lost, false);
    assert.equal(together({...p, onM: 13}).d.lost, true);
    // Let go stays until the gap is under offM: c let go at 60 m (needed 1), back to 8 m from 20 s.
    const comeBack = {to: 30, needed: 1, gap: t => (t >= 20 ? 8 : t >= 10 ? 60 : 2)};
    assert.equal(pair(p, comeBack)[30].riders.c.lost, true);
    assert.equal(pair({...p, offM: 9}, comeBack)[30].riders.c.lost, false);
    assert.equal(pair({...p, offM: 9}, comeBack)[20].riders.c.lost, true, 'the median is still 60 m');
});

test('the core reads no constant of the gap warning (gaps.mjs is nowhere in gapcore.mjs\'s imports)', () => {
    const core = new URL('../pages/src/engine/gapcore.mjs', import.meta.url);
    const closure = [...importClosure(core)].map(h => h.replace(/.*\/pages\/src\//, ''));
    assert.ok(closure.includes('engine/sensors.mjs'), closure.join(' '));
    assert.ok(!closure.includes('engine/gaps.mjs'), closure.join(' '));
    // The walk finds gaps.mjs where it is imported (gaps.mjs's own closure holds the core).
    const gaps = [...importClosure(new URL('../pages/src/engine/gaps.mjs', import.meta.url))];
    assert.ok(gaps.some(h => h.endsWith('/engine/gapcore.mjs')));
    const src = readFileSync(core, 'utf8');
    // Only the group's link (gapGroup's default, shared by both) is a constant of the core's own.
    const code = src.replace(/\/\/.*$/gm, '');
    assert.deepEqual([...new Set(code.match(/\bGAP_[A-Z_]+/g))], ['GAP_GONE_M']);
    assert.equal(G.GAP_GONE_M, C.GAP_GONE_M);
    assert.equal(G.gapGroup, C.gapGroup);
});
