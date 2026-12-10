// Run with: node --test tests/sensors.test.mjs
// The sensor store (sensors.mjs) and its views against today's readers, frozen at 73d58d9 in tests/fixtures/before/:
// the gap warning's per-step series (gaps.mjs gapStep pw/sp/dr/pulls), the change signals' history (signals.mjs
// signalHistory) and my own power (race-ref powerFeed and the mod's samplePower).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Sn from '../pages/src/engine/sensors.mjs';
import * as R from '../pages/src/engine/rotation.mjs';
import {MAX_AGE_MS} from '../pages/src/engine/recording.mjs';
import {POWER_KEEP_MS} from '../pages/src/engine/display.mjs';
import * as G0 from './fixtures/before/gaps.mjs';
import * as S0 from './fixtures/before/signals.mjs';
import {powerFeed, KEEP_MS} from './fixtures/before/powerfeed.mjs';
import * as P0 from './fixtures/before/samplepower.mjs';
import {SIG_HISTORY_MS} from '../pages/src/engine/signals.mjs';
import {GAP_POWER_N, GAP_DV_N, GAP_DRAFT_N} from '../pages/src/engine/gaps.mjs';


// ---------- harness ----------

const T0 = 1.7e12;
const SELF = '900';                                       // me, a plan rider
const PLAN = ['101', '102', '103', '104', '105', SELF];
const STRANGER = '555';                                   // near me, not in the plan
const OUT_105 = [200, 230];                               // 105 is out of the plan (a plan change) in these steps
const SELF_HOLE = [150, 170];                             // the 20 s hole in my data
const GONE_102 = 120;                                     // 102 leaves for good here
const AWAY_104 = [20, 150];                               // 104 is away longer than SENSOR_KEEP_MS, then back
const SELF_OUT = [240, 260];                              // I am out of the plan (my row flagged self)
const NO_FLAG = [270, 280];                               // my row lacks the self flag (8 s old: fresh for me only)

function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// A made-up ride of n steps, 1 s apart: {now, nearby, positions, riderIds, selfId, puller} per step. Ages: 103 ramps
// from 0 to 9.75 s (crossing ROT_MAX_AGE_MS) in steps 40-79, I am 10 s old (fresh for me only) in 100-109 and 16 s old
// (stale for me too) in 110-119; 101 has no age every 13th step. selfId is null in steps 0-4, where my row (flagged
// self) is 6 s old: fresh for me only. My world time repeats every 7th step and, with `missingWt`, is missing (every
// 17th step) or null (every 19th). Values are null now and then unless `finite`; 102 has two null powers just before
// he leaves, so his last 30 steps hold fewer than 30 powers. No x for 104 on even steps; 104 is missing every 11th
// step. AWAY_104, SELF_OUT, NO_FLAG: see above.
function ride(n, {seed = 7, finite = false, missingWt = true} = {}) {
    const rnd = rng(seed);
    const val = (lo, hi, pNull) => {
        const v = Math.round((lo + rnd() * (hi - lo)) * 10) / 10;
        return !finite && rnd() < pNull ? null : v;
    };
    const steps = [];
    let wt = 4e6;
    for (let k = 0; k < n; k++) {
        const now = T0 + k * 1000;
        if (k % 7 !== 0) {
            wt += 1000;
        }
        const inside = (id, [a, b]) => k >= a && k < b;
        const riderIds = new Set(PLAN.filter(id => !(id === '105' && inside(id, OUT_105)) && !(id === SELF && inside(id, SELF_OUT))));
        const nearby = [];
        const positions = [];
        [...PLAN, STRANGER].forEach((id, i) => {
            const me = id === SELF;
            if ((me && k >= SELF_HOLE[0] && k < SELF_HOLE[1]) || (id === '102' && k >= GONE_102) ||
                (id === '104' && (k % 11 === 3 || (k >= AWAY_104[0] && k < AWAY_104[1])))) {
                return;
            }
            let age;
            if (me) {
                age = k < 5 ? 6000 : k >= 100 && k < 110 ? 10000 : k >= 110 && k < 120 ? 16000 :
                    k >= NO_FLAG[0] && k < NO_FLAG[1] ? 8000 : Math.round(rnd() * 900);
            } else if (id === '103' && k >= 40 && k < 80) {
                age = (k - 40) * 250;
            } else if (id === '101' && k % 13 === 0) {
                age = undefined;
            } else {
                age = Math.round(rnd() * 1500);
            }
            let power = val(150, 400, 0.08);
            if (!finite && id === '102' && (k === GONE_102 - 20 || k === GONE_102 - 15)) {
                power = null;
            }
            const state = {power, speed: val(38, 46, 0.05), draft: val(0, 120, 0.05),
                           worldTime: me ? wt : 4e6 + k * 1000 + i};
            if (me && missingWt && k % 17 === 5) {
                delete state.worldTime;
            } else if (me && missingWt && k % 19 === 3) {
                state.worldTime = null;
            }
            const flag = me && !(k >= NO_FLAG[0] && k < NO_FLAG[1]);
            nearby.push({athleteId: Number(id), ...(flag ? {self: true} : {}), ...(age === undefined ? {} : {age}), state});
            if (!(id === '104' && k % 2 === 0)) {
                positions.push({id, x: 1000 + k * 12 - i * 8});
            }
        });
        const puller = k % 40 < 35 ? PLAN[Math.floor(k / 40) % 5] : null;
        steps.push({now, nearby, positions, riderIds, selfId: k < 5 ? null : SELF, puller});
    }
    return steps;
}

// gapStep's riders, as paceline.mjs rotate() builds them.
const rowsOf = (list, riderIds) => Object.fromEntries(list.filter(x => x && (x.self === true || riderIds.has(String(x.athleteId))))
    .map(x => [String(x.athleteId), {speed: x.state?.speed, power: x.state?.power, age: x.age ?? 0, draft: x.state?.draft}]));

const STEPS = ride(300);


// ---------- constants ----------

test('the store keeps what its longest readers take', () => {
    assert.equal(Sn.SENSOR_KEEP_MS, 120000);
    assert.equal(Sn.SENSOR_KEEP_MS, S0.SIG_HISTORY_MS);
    assert.equal(Sn.SENSOR_KEEP_N, 30);
    assert.equal(Sn.SENSOR_KEEP_N, G0.GAP_POWER_N);
    assert.ok(Sn.SENSOR_KEEP_N >= G0.GAP_DV_N && Sn.SENSOR_KEEP_N >= G0.GAP_DRAFT_N);
});

test('the store keeps at least what the live readers take', () => {
    assert.ok(Sn.SENSOR_KEEP_MS >= SIG_HISTORY_MS);
    assert.ok(Sn.SENSOR_KEEP_N >= Math.max(GAP_POWER_N, GAP_DV_N, GAP_DRAFT_N));
});


// ---------- equality with today's readers ----------

test('stepSeries matches gaps pw/sp/dr', () => {
    let s = Sn.initialSensors();
    let old = G0.initialGaps();
    let tail = 0;    // steps where 102's series reaches back past his last SENSOR_KEEP_N steps (the data exercises it)
    for (const [k, step] of STEPS.entries()) {
        s = Sn.sensorsStep(s, step);
        old = G0.gapStep(old, {now: step.now, positions: step.positions, selfId: step.selfId, active: false,
                                riders: rowsOf(step.nearby, step.riderIds), puller: step.puller});
        for (const id of new Set([...PLAN, STRANGER, ...Object.keys(old.pw), ...Object.keys(old.sp), ...Object.keys(old.dr)])) {
            assert.deepEqual(Sn.stepSeries(s, id, 'w', G0.GAP_POWER_N), old.pw[id] ?? [], `w of ${id} at step ${k}`);
            assert.deepEqual(Sn.stepSeries(s, id, 'v', G0.GAP_DV_N), old.sp[id] ?? [], `v of ${id} at step ${k}`);
            assert.deepEqual(Sn.stepSeries(s, id, 'd', G0.GAP_DRAFT_N), old.dr[id] ?? [], `d of ${id} at step ${k}`);
        }
        assert.deepEqual(Sn.lastPulls(s), old.pulls, `pulls at step ${k}`);
        tail += k >= GONE_102 + 120 ? 1 : 0;
    }
    assert.equal(old.pw['102'].length, G0.GAP_POWER_N);
    assert.ok(tail > 0);
    // 104 came back after more than SENSOR_KEEP_MS away.
    assert.ok(STEPS[AWAY_104[1]].now - STEPS[AWAY_104[0] - 1].now > Sn.SENSOR_KEEP_MS);
    assert.ok(STEPS[AWAY_104[1]].nearby.some(e => String(e.athleteId) === '104'));
    assert.equal(old.pw[STRANGER], undefined);
});

test('stepRows matches the rows paceline.mjs gave gapStep', () => {
    // The mod's rows hold the raw values (undefined or NaN where Sauce gives none); gapStep reads each only through
    // Number.isFinite, so a missing one is null in the view. The age is 0 without one, as there.
    const fin = v => (Number.isFinite(v) ? v : null);
    let s = Sn.initialSensors();
    let missing = 0;
    for (const [k, step] of STEPS.entries()) {
        s = Sn.sensorsStep(s, step);
        const want = Object.fromEntries(Object.entries(rowsOf(step.nearby, step.riderIds))
            .map(([id, r]) => [id, {speed: fin(r.speed), power: fin(r.power), draft: fin(r.draft), age: r.age}]));
        // A rider with an entry from an earlier step but none in this one has no row (his last one is not reused).
        missing += Object.keys(s.steps).some(id => !want[id]) ? 1 : 0;
        // My row without the self flag while I am no plan rider is no row of the mod's; gapStep reads rows of plan
        // riders only, so the extra one changes nothing (the ride has no such step: compare all).
        assert.deepEqual(Sn.stepRows(s, step.now), want, `rows at step ${k}`);
    }
    assert.ok(missing > 0);
    assert.deepEqual(Sn.stepRows(s, STEPS.at(-1).now + 1000), {}, 'another step\'s time: no rows');
});

test('freshHistory matches signalHistory', () => {
    let s = Sn.initialSensors();
    let old = {};
    const seen = {stale103: 0, meFreshOnlyForMe: 0, meStale: 0, out105: 0, flagOnly: 0, idOnly: 0, meOutside: 0};
    for (const [k, step] of STEPS.entries()) {
        s = Sn.sensorsStep(s, step);
        old = S0.signalHistory(old, step);
        assert.deepEqual(Sn.freshHistory(s, {now: step.now}), old, `history at step ${k}`);
        const row = id => step.nearby.find(e => String(e.athleteId) === id);
        seen.stale103 += (row('103')?.age ?? 0) >= R.ROT_MAX_AGE_MS ? 1 : 0;
        seen.meFreshOnlyForMe += (row(SELF)?.age ?? 0) >= R.ROT_MAX_AGE_MS && row(SELF).age < MAX_AGE_MS ? 1 : 0;
        seen.meStale += (row(SELF)?.age ?? 0) >= MAX_AGE_MS ? 1 : 0;
        seen.out105 += !step.riderIds.has('105') ? 1 : 0;
        // Me known only by the self flag (selfId null) or only by my id (no flag), both fresh for me only; me
        // out of the plan.
        const mine = row(SELF);
        const meOnly = mine && (mine.age ?? 0) >= R.ROT_MAX_AGE_MS && mine.age < MAX_AGE_MS;
        seen.flagOnly += meOnly && step.selfId === null && mine.self === true ? 1 : 0;
        seen.idOnly += meOnly && step.selfId === SELF && mine.self !== true ? 1 : 0;
        seen.meOutside += mine && !step.riderIds.has(SELF) ? 1 : 0;
    }
    // The ride crosses each age limit and holds a plan change.
    assert.ok(Object.values(seen).every(n => n > 0), JSON.stringify(seen));
});

test('ownPower matches samplePower', () => {
    let s = Sn.initialSensors();
    const feed = powerFeed(R);
    let mod = P0.initialSamplePower();
    let repeats = 0;
    let noWt = 0;
    let resets = 0;
    for (const [k, step] of STEPS.entries()) {
        s = Sn.sensorsStep(s, step);
        const self = step.nearby.find(e => e.self);
        const before = feed.hist.length;
        const sampleT = feed.feed(self, step.now);
        assert.deepEqual(Sn.ownPower(s), {hist: feed.hist, drafts: feed.drafts, sampleT}, `race-ref at step ${k}`);
        mod = P0.samplePower(mod, step.nearby, step.now);
        assert.deepEqual(Sn.ownPower(s), {hist: mod.hist, drafts: mod.drafts, sampleT: mod.sampleT}, `mod at step ${k}`);
        mod = P0.stepped(mod);
        repeats += self && sampleT === null ? 1 : 0;
        noWt += self && (self.state.worldTime ?? null) === null && sampleT !== null ? 1 : 0;
        resets += sampleT !== null && feed.hist.length <= 1 && before > 1 ? 1 : 0;
    }
    // Repeated world times and the 20 s hole are in the ride; the hole is longer than either reader's limit.
    // A missing or null world time is a new sample (samplePower; powerFeed agrees for a single one).
    assert.ok(repeats > 0 && resets > 0 && noWt > 0, JSON.stringify({repeats, resets, noWt}));
    assert.ok((SELF_HOLE[1] - SELF_HOLE[0]) * 1000 > Math.max(KEEP_MS, POWER_KEEP_MS));
});


// ---------- review focus ----------

const row = (id, age, wt, power, me = false) =>
    ({athleteId: Number(id), ...(me ? {self: true} : {}), age, state: {power, speed: 40, draft: power / 10, worldTime: wt}});
const at = k => T0 + k * 1000;

test("views keep each reader's age rule", () => {
    const riderIds = new Set(['101', SELF]);
    const base = {positions: [], riderIds, selfId: SELF, puller: null};
    const lists = [
        [row('101', 0, 1, 300), row(SELF, 0, 1, 200, true)],                                    // both fresh
        [row('101', R.ROT_MAX_AGE_MS, 2, 310), row(SELF, 10000, 2, 210, true)],                // 101 stale; me 10 s: fresh for me
        [row('101', 1000, 3, 320), row(SELF, MAX_AGE_MS, 2, 220, true)],                        // me stale, my world time repeats
        [row('101', 1000, 4, 330), row(SELF, MAX_AGE_MS + 5000, 3, 230, true)],                 // me stale, a new world time
    ];
    let s = Sn.initialSensors();
    let old = {};
    let mod = P0.initialSamplePower();
    for (const [k, nearby] of lists.entries()) {
        const step = {...base, now: at(k), nearby};
        s = Sn.sensorsStep(s, step);
        old = S0.signalHistory(old, step);
        mod = P0.samplePower(P0.stepped(mod), nearby, at(k));
        assert.deepEqual(Sn.freshHistory(s, {now: at(k)}), old, `history at step ${k}`);
        assert.deepEqual(Sn.ownPower(s), {hist: mod.hist, drafts: mod.drafts, sampleT: mod.sampleT}, `own at step ${k}`);
        if (k === 2) {
            assert.equal(Sn.ownPower(s).sampleT, null);    // a repeated world time is no sample
        }
    }
    // The gap warning: every step's value, the age not looked at.
    assert.deepEqual(Sn.stepSeries(s, '101', 'w', G0.GAP_POWER_N), [300, 310, 320, 330]);
    assert.deepEqual(Sn.stepSeries(s, SELF, 'w', G0.GAP_POWER_N), [200, 210, 220, 230]);
    // The change signals: fresh rows only (others under ROT_MAX_AGE_MS, me under MAX_AGE_MS).
    const h = Sn.freshHistory(s, {now: at(3)});
    assert.deepEqual(h['101'].map(x => x.w), [300, 320, 330]);
    assert.deepEqual(h[SELF].map(x => x.w), [200, 210]);
    // My power: new world times only, the age not looked at.
    assert.deepEqual(Sn.ownPower(s), {hist: [{t: at(0), w: 200}, {t: at(1), w: 210}, {t: at(3), w: 230}],
                                      drafts: [20, 21, 23], sampleT: at(3)});
});

test('own view resets after POWER_KEEP_MS', () => {
    assert.equal(POWER_KEEP_MS, 5000);
    const riderIds = new Set([SELF]);
    // Samples at 0, 1, 2 s; then exactly POWER_KEEP_MS later (kept); then my world time repeats for longer than
    // POWER_KEEP_MS (no new sample: the old ones are that old) and a new one comes (reset).
    const times = [[0, 1], [1000, 2], [2000, 3], [2000 + POWER_KEEP_MS, 4],
                   [8000, 4], [10000, 4], [12000, 4], [13000, 5], [14000, 6]];
    let s = Sn.initialSensors();
    let mod = P0.initialSamplePower();
    for (const [i, [dt, wt]] of times.entries()) {
        const nearby = [row(SELF, 0, wt, 200 + i, true)];
        s = Sn.sensorsStep(s, {now: T0 + dt, nearby, positions: [], riderIds, selfId: SELF, puller: null});
        mod = P0.samplePower(P0.stepped(mod), nearby, T0 + dt);
        assert.deepEqual(Sn.ownPower(s), {hist: mod.hist, drafts: mod.drafts, sampleT: mod.sampleT}, `step ${i}`);
        if (i === 3) {
            assert.equal(Sn.ownPower(s).hist.length, 4);    // exactly POWER_KEEP_MS: kept
        }
    }
    const own = Sn.ownPower(s);
    assert.deepEqual(own.hist, [{t: T0 + 13000, w: 207}, {t: T0 + 14000, w: 208}]);
    assert.deepEqual(own.drafts, [20.7, 20.8]);
    assert.equal(own.sampleT, T0 + 14000);
});


// ---------- the store ----------

test('store stays bounded', () => {
    const count = (s, now) => Object.entries(s.steps).map(([id, list]) =>
        [id, list.length, list.filter(e => e.t > now - Sn.SENSOR_KEEP_MS).length]);
    // Every value there: at most the last SENSOR_KEEP_N steps or those within SENSOR_KEEP_MS.
    let s = Sn.initialSensors();
    for (const step of ride(3600, {finite: true})) {
        s = Sn.sensorsStep(s, step);
        for (const [id, n, within] of count(s, step.now)) {
            assert.ok(n <= Math.max(Sn.SENSOR_KEEP_N, within), `${id}: ${n} entries, ${within} within`);
        }
    }
    assert.equal(s.steps['102'].length, Sn.SENSOR_KEEP_N);
    assert.equal(s.steps[STRANGER], undefined);
    // With missing values the store keeps the last SENSOR_KEEP_N values of each kind (what stepSeries reads), so
    // at most that many more steps per kind.
    s = Sn.initialSensors();
    for (const step of ride(3600, {seed: 11})) {
        s = Sn.sensorsStep(s, step);
        for (const [id, n, within] of count(s, step.now)) {
            assert.ok(n <= within + 3 * Sn.SENSOR_KEEP_N, `${id}: ${n} entries, ${within} within`);
        }
    }
    assert.ok(s.steps['102'].length > Sn.SENSOR_KEEP_N);    // his missing powers: more of his steps kept
    assert.equal(Sn.stepSeries(s, '102', 'w', Sn.SENSOR_KEEP_N).length, Sn.SENSOR_KEEP_N);
});

test('sensorsStep leaves its input as it was', () => {
    let s = Sn.initialSensors();
    for (const step of STEPS.slice(0, 60)) {
        s = Sn.sensorsStep(s, step);
    }
    const copy = structuredClone(s);
    const next = Sn.sensorsStep(s, STEPS[60]);
    assert.deepEqual(s, copy);
    assert.notEqual(next, s);
});


// ---------- my own power, fed by the caller ----------

// My row only, one step a second; my data is missing in [10, 13) (4 s between samples: both keep), [20, 27) (8 s:
// the mod's 5 s resets, the replay's 10 s keeps) and [35, 47) (12 s: both reset); my world time repeats every 9th step.
function ownRide() {
    const steps = [];
    let wt = 1;
    for (let k = 0; k < 60; k++) {
        if (k % 9 !== 0) {
            wt++;
        }
        const away = (k >= 10 && k < 13) || (k >= 20 && k < 27) || (k >= 35 && k < 47);
        steps.push({now: at(k), nearby: away ? [] : [row(SELF, 0, wt, 200 + k, true)], positions: [],
                    riderIds: new Set([SELF]), selfId: SELF, puller: null});
    }
    return steps;
}

test('own keep time is the caller\'s: 5 s for the mod, 10 s for the replay', () => {
    let mod = P0.initialSamplePower();
    let s5 = Sn.initialSensors();
    let s10 = Sn.initialSensors();
    const feed = powerFeed(R);
    let differ = 0;
    for (const [k, step] of ownRide().entries()) {
        s5 = Sn.sensorsStep(s5, step);
        s10 = Sn.sensorsStep(s10, {...step, ownKeepMs: KEEP_MS});
        mod = P0.samplePower(P0.stepped(mod), step.nearby, step.now);
        const sampleT = feed.feed(step.nearby.find(e => e.self), step.now);
        assert.deepEqual(Sn.ownPower(s5), {hist: mod.hist, drafts: mod.drafts, sampleT: mod.sampleT}, `5 s at step ${k}`);
        assert.deepEqual(Sn.ownPower(s10), {hist: feed.hist, drafts: feed.drafts, sampleT}, `10 s at step ${k}`);
        differ += Sn.ownPower(s5).hist.length !== Sn.ownPower(s10).hist.length ? 1 : 0;
    }
    assert.ok(differ > 0);    // the 8 s hole tells them apart
});

test('own fed on every nearby update, as samplePower', () => {
    // Updates every 300 ms, my world time new on most; an update steps when the last step is NEARBY_STEP_MS (500 ms)
    // old (paceline.mjs onNearby). The mod samples on every update; its step sees the newest sample not yet used,
    // also when the update that steps repeats it (update 2 below: sampled at 300 ms, stepped at 600 ms).
    const ups = [[0, 1], [300, 2], [600, 2], [900, 3], [1200, 3], [1500, 4], [1800, 5], [2100, 5], [2400, 5],
                 [2700, 6], [9000, 7], [9300, 8], [9600, 8]];
    const riderIds = new Set(['101', SELF]);
    let mod = P0.initialSamplePower();
    let s = Sn.initialSensors();
    let lastStep = -Infinity;
    let stepsMade = 0;
    const seen = [];
    for (const [dt, wt] of ups) {
        const now = T0 + dt;
        const nearby = [row('101', 0, wt, 300), row(SELF, 0, wt, 200 + dt / 100, true)];
        mod = P0.samplePower(mod, nearby, now);
        s = {...s, own: Sn.ownFeed(s.own, nearby, now)};
        if (now - lastStep >= 500) {
            lastStep = now;
            stepsMade++;
            s = Sn.sensorsStep(s, {now, nearby, positions: [], riderIds, selfId: SELF, puller: null, feedOwn: false});
            assert.deepEqual(Sn.ownPower(s), {hist: mod.hist, drafts: mod.drafts, sampleT: mod.sampleT}, `step at ${dt}`);
            seen.push(Sn.ownPower(s).sampleT === null ? null : Sn.ownPower(s).sampleT - T0);
            mod = P0.stepped(mod);
            s = {...s, own: Sn.ownConsume(s.own)};
        }
    }
    assert.deepEqual(seen, [0, 300, 900, 1800, null, 9000, 9300]);
    assert.equal(s.steps['101'].length, stepsMade);    // one entry a step, not one an update
    assert.equal(Sn.ownPower(s).hist[0].t, T0 + 9000);  // reset after the 6.3 s hole
});

test('ownFeed and ownConsume', () => {
    const own = Sn.initialSensors().own;
    const fed = Sn.ownFeed(own, [row(SELF, 0, 1, 250, true)], at(0));
    assert.equal(fed.sampleT, at(0));
    assert.equal(Sn.ownFeed(fed, [row(SELF, 0, 1, 260, true)], at(1)), fed);    // a repeat changes nothing, sampleT stays
    assert.equal(Sn.ownConsume(fed).sampleT, null);
    assert.deepEqual(Sn.ownConsume(fed).hist, fed.hist);
    assert.equal(Sn.ownConsume(own), own);
    assert.equal(own.sampleT, null);    // its input untouched
    // keepMs: 3 s later with a 2 s keep starts over.
    assert.deepEqual(Sn.ownFeed(fed, [row(SELF, 0, 2, 270, true)], at(3), {keepMs: 2000}).hist, [{t: at(3), w: 270}]);
});

test('the views take a missing store', () => {
    assert.deepEqual(Sn.stepSeries(undefined, SELF, 'w', 30), []);
    assert.deepEqual(Sn.freshHistory(undefined, {now: T0}), {});
    assert.deepEqual(Sn.ownPower(undefined), {hist: [], drafts: [], sampleT: null});
    assert.deepEqual(Sn.lastPulls(undefined), {});
    assert.deepEqual(Sn.stepRows(undefined, T0), {});
});


// ---------- the split step (Task 3): rows before turnsStep, the puller stamped after it ----------

test('stampPull: the puller of the step, after the rows; sensorsStep with a puller is both', () => {
    let split = Sn.initialSensors();
    let one = Sn.initialSensors();
    for (const step of STEPS) {
        const {puller, ...rows} = step;
        split = Sn.sensorsStep(split, rows);
        assert.deepEqual(Sn.lastPulls(split), Sn.lastPulls(one), 'the rows stamp no puller');
        split = Sn.stampPull(split, puller, step.now);
        one = Sn.sensorsStep(one, step);
        assert.deepEqual(split, one);
    }
    const s = Sn.stampPull(Sn.initialSensors(), '101', T0);
    assert.deepEqual(Sn.lastPulls(s), {'101': T0});
    assert.equal(Sn.stampPull(s, null, T0 + 1000), s, 'no puller: the same store');
    assert.equal(Sn.stampPull(s, undefined, T0 + 1000), s);
    assert.deepEqual(Sn.lastPulls(Sn.stampPull(s, '101', T0 + 1000)), {'101': T0 + 1000});
    assert.deepEqual(Sn.lastPulls(Sn.stampPull(null, '102', T0)), {'102': T0}, 'a missing store');
    assert.deepEqual(Sn.lastPulls(s), {'101': T0}, 'the input is left as it was');
});

test('stepSeries before: the store of the step before, from the store stepped with this step', () => {
    // The power filter and the finish score's group power read the step before's values (they did when the sensors
    // stepped after turnsStep); `before: now` leaves out this step's entry.
    let prev = Sn.initialSensors();
    let checked = 0;
    for (const [k, step] of STEPS.entries()) {
        const s = Sn.sensorsStep(prev, step);
        for (const id of [...PLAN, STRANGER]) {
            for (const [key, n] of [['w', 5], ['w', 1], ['v', 3], ['d', 2], ['w', Sn.SENSOR_KEEP_N - 1]]) {
                assert.deepEqual(Sn.stepSeries(s, id, key, n, {before: step.now}), Sn.stepSeries(prev, id, key, n),
                                 `${key} ${n} of ${id} at step ${k}`);
                checked++;
            }
        }
        prev = s;
    }
    assert.ok(checked > 0);
    // Without `before` this step's value is in.
    const s = Sn.sensorsStep(Sn.initialSensors(), {now: T0, nearby: [row('101', 0, 1, 300)], positions: [],
                                                 riderIds: new Set(['101']), selfId: null});
    assert.deepEqual(Sn.stepSeries(s, '101', 'w', 5), [300]);
    assert.deepEqual(Sn.stepSeries(s, '101', 'w', 5, {before: T0}), []);
    assert.deepEqual(Sn.stepSeries(s, '101', 'w', 5, {before: T0 + 1}), [300]);
});

test('sampleOwn and consumeOwn: ownFeed and ownConsume on the store', () => {
    const riderIds = new Set(['101', SELF]);
    let s = Sn.sensorsStep(null, {now: T0, nearby: [row('101', 0, 1, 300)], positions: [], riderIds, selfId: SELF,
                                  feedOwn: false});
    const nearby = [row(SELF, 0, 7, 250, true)];
    const fed = Sn.sampleOwn(s, nearby, T0 + 300);
    assert.deepEqual(fed, {...s, own: Sn.ownFeed(s.own, nearby, T0 + 300)});
    assert.deepEqual(Sn.ownPower(fed), {hist: [{t: T0 + 300, w: 250}], drafts: [25], sampleT: T0 + 300});
    assert.equal(Sn.sampleOwn(fed, nearby, T0 + 600), fed, 'a repeated world time: the same store');
    const k10 = Sn.sampleOwn(fed, [row(SELF, 0, 8, 260, true)], T0 + 8000, {keepMs: KEEP_MS});
    assert.equal(Sn.ownPower(k10).hist.length, 2, 'the caller\'s keep time (10 s keeps a 7.7 s hole)');
    assert.equal(Sn.ownPower(Sn.sampleOwn(fed, [row(SELF, 0, 8, 260, true)], T0 + 8000)).hist.length, 1, '5 s resets');
    const used = Sn.consumeOwn(fed);
    assert.deepEqual(used, {...fed, own: Sn.ownConsume(fed.own)});
    assert.equal(Sn.ownPower(used).sampleT, null);
    assert.equal(Sn.consumeOwn(used), used, 'nothing to consume: the same store');
    assert.equal(Sn.ownPower(fed).sampleT, T0 + 300, 'the input is left as it was');
    assert.equal(Sn.ownPower(Sn.sampleOwn(null, nearby, T0)).sampleT, T0, 'a missing store');
});
