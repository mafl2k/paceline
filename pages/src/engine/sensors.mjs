// The sensor store (spec docs/superpowers/specs/2026-11-28-paceline-signal-architecture-design.md, "Details": "One
// store, a view per reader"). Why (user, 28 Nov 2026): "do we need the gap for the line/clocks? If we begin to
// optimize with weighting the question is what has to go in the main chain and what's next to it on its own." So the
// raw samples every part reads are kept once, here, and no part reads another part's state for them: the gap warning
// kept the power, speed and draft series and the pullers inside its own state (gaps.mjs pw/sp/dr/pulls), the change
// signals their own history (signals.mjs signalHistory), the mod and the replay my own power (paceline.mjs
// samplePower, race-ref powerFeed).
// One store, a view per reader: the store keeps one entry per step for every plan rider and me, with the data age
// and world time, whatever the age; each reader takes a view that reproduces what it held before exactly (the
// equality tests in tests/sensors.test.mjs run each view against a frozen copy of that reader). A later weighting
// branch may change a reader's view on purpose. Pure logic (no DOM, no Sauce imports).
import {ROT_MAX_AGE_MS, DRAFT_N, pushPower} from './rotation.mjs';
import {MAX_AGE_MS} from './recording.mjs';
import {POWER_KEEP_MS} from './display.mjs';
import {SIG_HISTORY_MS} from './signals.mjs';

export const SENSOR_KEEP_MS = 120000;   // starts equal to signals.mjs SIG_HISTORY_MS (the longest time window a view takes)
export const SENSOR_KEEP_N = 30;        // starts equal to gaps.mjs GAP_POWER_N (the longest per-step series a view takes)

const KINDS = ['w', 'v', 'd'];          // the values stepSeries reads


// steps: {id: [{t, age, wt, me, x, d, w, v}]}, oldest first: t the step's `now`, age the row's data age as given
// (null without one), wt its world time (null without one), me whether the row is mine (flagged self or my id),
// x the road position from `positions`, d/w/v draft, power (W) and speed (km/h); a missing value is null, never 0.
// since: {id: t}, the step from which each stored rider has been a plan rider (or me) without a break (the change
// signals forget a rider who leaves the plan). pulls: {id: t}, when each rider was last puller. own: my power
// samples as samplePower keeps them (hist, drafts), the world time of the last one (lastWt), and sampleT: the time
// of my newest sample not yet used by a step, else null ("a self sample not yet seen by a step"; ownConsume).
export function initialSensors() {
    return {steps: {}, since: {}, pulls: {}, own: {hist: [], drafts: [], lastWt: null, sampleT: null}};
}


const num = x => (Number.isFinite(x) ? x : null);


// An entry stays while it is within SENSOR_KEEP_MS, or while it holds one of the rider's last SENSOR_KEEP_N values
// of power, speed or draft (a step with that value missing does not count). With every value there, that is the
// last SENSOR_KEEP_N steps; with some missing, the series of each kind still reaches back as far as the gap
// warning's did (it kept the last values, not the last steps). Returns `list` itself when nothing goes.
function keep(list, now) {
    const left = {w: SENSOR_KEEP_N, v: SENSOR_KEEP_N, d: SENSOR_KEEP_N};
    const kept = [];
    for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        let stays = e.t > now - SENSOR_KEEP_MS;
        for (const k of KINDS) {
            if (e[k] !== null && left[k] > 0) {
                left[k]--;
                stays = true;
            }
        }
        if (stays) {
            kept.push(e);
        }
    }
    return kept.length === list.length ? list : kept.reverse();
}


// My own power, as paceline.mjs samplePower (and race-ref powerFeed): one sample per new world time of my row
// (flagged self, as recording.mjs selfEntry), whatever its age; without a world time every update is a new one (as
// samplePower). After `keepMs` without a sample the old ones start over (my power and draft): POWER_KEEP_MS (5 s) in
// the mod, race-ref's KEEP_MS (10 s) in the replay, so the caller passes it. The power goes through rotation.mjs
// pushPower, the drafts keep my last DRAFT_N. A new sample sets sampleT to `now`; nothing here clears it (ownConsume
// does, once a step has used it). Returns `own` itself when there is no new sample.
// Fed on every nearby update, as samplePower is (the mod: several updates can come between two steps, and the step
// sees the newest sample even when the last update repeated it), or once a step through sensorsStep (the replay).
export function ownFeed(own, nearby, now, {keepMs = POWER_KEEP_MS} = {}) {
    const me = (nearby || []).find(x => x && x.self === true);
    const wt = me?.state?.worldTime;
    if (!me?.state || (wt !== undefined && wt !== null && wt === own.lastWt)) {
        return own;
    }
    let {hist, drafts} = own;
    const last = hist[hist.length - 1];
    if (last && now - last.t > keepMs) {
        hist = [];
        drafts = [];
    }
    hist = pushPower(hist, {t: now, w: me.state.power});
    if (Number.isFinite(me.state.draft)) {
        drafts = [...drafts, me.state.draft].slice(-DRAFT_N);
    }
    return {hist, drafts, lastWt: wt ?? null, sampleT: now};
}


// After a step has used my sample: sampleT back to null (what paceline.mjs rotate() does after each step).
export function ownConsume(own) {
    return own.sampleT === null ? own : {...own, sampleT: null};
}


// ownFeed and ownConsume on the store, for a caller that feeds my power itself (the mod: sampleOwn on every nearby
// update, consumeOwn after each step), so it need not know where the store keeps it. Both return the store itself
// when my power does not change; a missing store is an empty one.
export function sampleOwn(s, nearby, now, {keepMs = POWER_KEEP_MS} = {}) {
    const p = s || initialSensors();
    const own = ownFeed(p.own, nearby, now, {keepMs});
    return own === p.own ? p : {...p, own};
}

export function consumeOwn(s) {
    const p = s || initialSensors();
    const own = ownConsume(p.own);
    return own === p.own ? p : {...p, own};
}


// One step: `nearby` (Sauce's list), `positions` (alignedPositions' output, [{id, x}]), `riderIds` (a Set of the
// plan riders' ids, strings), `selfId` (string or null), `now` (ms, the engine step's clock), `puller` (this step's
// puller, stamped as stampPull does; null or left out: none). Adds one entry for every plan rider and me in `nearby`
// (the last row wins when an id is there twice); a rider not in the list gets none. My own power: with `feedOwn`
// (the default, the replay's once a step) the step consumes the last step's sample and feeds this list with
// `ownKeepMs`, so sampleT is this step's `now` or null; with `feedOwn` false `own` is left to the caller (the mod:
// sampleOwn on every nearby update, ownPower read by the step, consumeOwn after it). Returns a new object; `prev`
// is not changed. Call it once a step only: each call adds an entry per rider.
// The engine step (paceline.mjs rotate(), the race-ref adapter): this before turnsStep, without a puller (the change
// signals and my own power read this step's rows there), then stampPull with turnsStep's puller before gapStep, all
// on the same `now` (gapStep reads the entries at its `now`).
export function sensorsStep(prev, {now, nearby, positions, riderIds, selfId, puller = null, feedOwn = true,
                                   ownKeepMs = POWER_KEEP_MS}) {
    const p = prev || initialSensors();
    const xOf = new Map();
    for (const q of positions || []) {
        xOf.set(q.id, q.x);
    }
    const rows = new Map();
    for (const e of nearby || []) {
        if (!e) {
            continue;
        }
        const id = String(e.athleteId);
        const me = e.self === true || id === selfId;
        if (riderIds.has(id) || me) {
            rows.set(id, {e, me});
        }
    }
    const steps = {};
    const since = {};
    for (const id of new Set([...Object.keys(p.steps), ...rows.keys()])) {
        let list = p.steps[id] || [];
        const r = rows.get(id);
        if (r) {
            const st = r.e.state;
            list = [...list, {t: now, age: r.e.age ?? null, wt: st?.worldTime ?? null, me: r.me, x: num(xOf.get(id)),
                              d: num(st?.draft), w: num(st?.power), v: num(st?.speed)}];
        }
        list = keep(list, now);
        if (list.length) {
            steps[id] = list;
            if (riderIds.has(id) || id === selfId) {
                since[id] = p.since?.[id] ?? now;
            }
        }
    }
    const own = feedOwn ? ownFeed(ownConsume(p.own), nearby, now, {keepMs: ownKeepMs}) : p.own;
    return stampPull({steps, since, pulls: p.pulls, own}, puller, now);
}


// The puller of the step at `now` (turnsStep's, after it): when each rider was last puller (lastPulls). No puller
// (null or undefined): the store itself. A missing store is an empty one.
export function stampPull(s, puller, now) {
    const p = s || initialSensors();
    return puller != null ? {...p, pulls: {...p.pulls, [puller]: now}} : p;
}


// ---------- views (pure, read-only: they never change the store) ----------

// The gap warning's series (gaps.mjs pw, sp, dr: n = GAP_POWER_N, GAP_DV_N, GAP_DRAFT_N): the last `n` values of
// `key` ('w' | 'v' | 'd') over the rider's steps, oldest first, missing ones skipped, the age not looked at. Exact
// for n up to SENSOR_KEEP_N. `before` (ms): only the steps before it; `before: now` on the store stepped at `now`
// gives the store of the step before (the power filter and the finish score's group power in turnsStep, which read
// the step before's power), exact for n up to SENSOR_KEEP_N - 1.
export function stepSeries(s, id, key, n, {before = Infinity} = {}) {
    const list = s?.steps?.[String(id)] || [];
    const out = [];
    for (let i = list.length - 1; i >= 0 && out.length < n; i--) {
        if (!(list[i].t < before)) {
            continue;
        }
        const v = list[i][key];
        if (Number.isFinite(v)) {
            out.push(v);
        }
    }
    return out.reverse();
}


// The gap warning's rows (what paceline.mjs rotate() passed gapStep as `riders`): {id: {speed, power, draft, age}}
// from each rider's entry of the step at `now` (a rider not in that step's list has none, whatever he had before;
// a missing value is null, the age 0 without one), the age not looked at.
export function stepRows(s, now) {
    const out = {};
    for (const [id, list] of Object.entries(s?.steps || {})) {
        const e = list[list.length - 1];
        if (e && e.t === now) {
            out[id] = {speed: e.v, power: e.w, draft: e.d, age: e.age ?? 0};
        }
    }
    return out;
}


// The change signals' history (signals.mjs signalHistory until 28 Nov 2026, frozen in tests/fixtures/before/; read by
// turns.mjs turnsStep for changeSignals and changeObs): {id: [{t, d, x, w, v}]} of the riders who have been plan
// riders (or me) since the sample without a break, fresh rows only (the age limits of alignedPositions: me
// MAX_AGE_MS, others ROT_MAX_AGE_MS) within SIG_HISTORY_MS of `now` (the step's clock). A rider without a sample
// left is not in it.
export function freshHistory(s, {now}) {
    const out = {};
    for (const [id, list] of Object.entries(s?.steps || {})) {
        const since = s.since?.[id];
        if (since === undefined) {
            continue;
        }
        const rows = [];
        for (const e of list) {
            if (e.t >= since && e.t > now - SIG_HISTORY_MS && (e.age ?? 0) < (e.me ? MAX_AGE_MS : ROT_MAX_AGE_MS)) {
                rows.push({t: e.t, d: e.d, x: e.x, w: e.w, v: e.v});
            }
        }
        if (rows.length) {
            out[id] = rows;
        }
    }
    return out;
}


// My own power for the turn clocks (what turnsStep reads, and rotationStep gets as hist, drafts, sampleT), as
// samplePower and powerFeed gave it.
export function ownPower(s) {
    const own = s?.own;
    return {hist: own?.hist ?? [], drafts: own?.drafts ?? [], sampleT: own?.sampleT ?? null};
}


// When each rider was last puller (gaps.mjs pulls): {id: t}.
export function lastPulls(s) {
    return s?.pulls ?? {};
}
