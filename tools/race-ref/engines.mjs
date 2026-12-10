// Runs any version of the mod's engine over a recording and reports what it showed per second, on
// the race reference's clock, so score.mjs can compare it with the reference. The engine is the
// rotation.mjs of a checkout of the repository (a worktree, or `git archive <tag> | tar -x`); an old
// one lacks newer exports, so the adapter asks for nothing it cannot do without (as the spike's
// oldEngine did).
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const CORES = ['auto', 'rotation', 'turns'];
const KEEP_MS = 10000;
// A known drop (the user's ruling of 27 Nov 2026): a plan rider at least DROP_M behind the plan rider directly ahead of
// him with a draft of at most DROP_DRAFT_W, in DROP_S seconds in a row; it starts at the first of those seconds and
// is the rider's only one until his gap is under DROP_END_M again. Measured on the recording's rows and the checkout's
// alignedPositions (the gaps between riders), so every checkout gets the same drops as long as its alignedPositions is
// unchanged.
export const DROP_M = 10;
export const DROP_DRAFT_W = 60;
export const DROP_S = 2;
export const DROP_END_M = 6;


// The plan to feed: the one given, else that of the last tick that has one (the positions in `pos`
// come from there too), else the first the recording holds.
function planOf(ride, given) {
    let pi = ride.ticks.length - 1;
    while (!given && pi > 0 && !ride.planAt(pi)) {
        pi--;
    }
    const plan = given ?? ride.planAt(pi) ?? [...ride.plans.values()][0];
    if (!plan) {
        throw new Error('no plan known in the recording');
    }
    return plan;
}


// The plan per tick: feed(i) -> {plan, swap}. follow false: the one plan of planOf throughout, never a swap. follow true
// (a race judged on its live plans): each tick's own plan (ride.planAt, the recording's plan code), a tick without one
// keeping the plan before it, the ticks before the first one the given plan (else planOf's); swap: the plan's code
// differs from the tick before's, where the mod's loadPlan hands the new plan to the engine (carryRotation, carryTurns,
// pipelinePlan: whichever the checkout has).
function planFeed(ride, given, follow) {
    const fixed = planOf(ride, given);
    if (!follow) {
        const same = {plan: fixed, swap: false};
        return () => same;
    }
    let cur = null;
    return i => {
        const p = ride.planAt(i);
        const plan = p && Array.isArray(p.riders) ? p : cur ?? fixed;
        const swap = cur !== null && plan !== cur && (plan.sig ?? null) !== (cur.sig ?? null);
        cur = plan;
        return {plan, swap};
    };
}


// Sauce-like nearby entries from a tick's rows. My entry carries `remaining` for the finish: the
// old adapter takes what Sauce said live (det.finish) first, then the distance to the event's end;
// the new one the distance first (so the end phase has a number to work with), then det.finish.
// `ended` (the new adapter, from eventEnd): Sauce has dropped my event, so my entry has no `remaining`.
// `withGap` (the new adapter): Sauce's own per-rider time gap (the recorded row's x.gap, seconds relative to me), top-level
// on the entry as Sauce gives it; the road groups (groups.mjs gapS) read it for their gaps in seconds. The old adapter
// does not pass it, so old versions score as they did.
function nearbyOf(tick, endM, {distanceFirst = false, ended = false, withGap = false} = {}) {
    const d = tick.det || {};
    return tick.riders.map(x => {
        const e = {athleteId: x.id, self: x.self, watching: x.watching, age: x.age, gapDistance: x.gapDistance,
                   state: {worldTime: x.worldTime, speed: x.speed, power: x.power, draft: x.draft, grade: x.grade,
                           eventDistance: x.eventDistance, altitude: x.altitude}};
        if (withGap) {
            e.gap = x.gap;
        }
        if (x.self && !ended) {
            const byDist = Number.isFinite(endM) && Number.isFinite(x.eventDistance) ? endM - x.eventDistance : null;
            const byFlag = typeof d.finish === 'boolean' ? (d.finish ? 0 : 1e9) : null;
            const remaining = distanceFirst ? byDist ?? byFlag : byFlag ?? byDist;
            if (remaining !== null) {
                Object.assign(e, {remainingType: 'event', remainingMetric: 'distance', remaining});
            }
        }
        return e;
    });
}


// The tick (an index into ride.ticks) from which Sauce gives no event remaining (my subgroup has ended; the
// recorded eventDistance goes on): from it on the adapter gives my entry no `remaining`, as the mod saw it (27 Nov
// 2026 review I1). At the finish Sauce drops my event subgroup and `remainingType` goes 'route' (12 Nov 2026 races:
// 5-11 m before the line, so `remaining <= 0` never comes there; other races keep it well past the line). Read from
// the recording, not from the event's length: the first tick with my row after the last one whose row carries an
// eventSubgroupId (a pen or a row without it mid-race, with the subgroup back later, is no end). A recording without
// subgroups: the first tick where the recorded det.finish went from true to false while I was riding (a version
// whose finish mode followed Sauce's event; standing still ends the latch of a newer one). Else Infinity (Sauce
// never drops the event).
export function eventEnd(ride) {
    const mine = ride.ticks.map(t => t.riders.find(x => x.self === true) ?? null);
    const last = mine.findLastIndex(r => r?.eventSubgroupId);
    if (last >= 0) {
        const k = mine.findIndex((r, i) => i > last && r);
        return k >= 0 ? k : Infinity;
    }
    const k = ride.ticks.findIndex((t, i) => i > 0 && ride.ticks[i - 1].det?.finish === true && t.det?.finish === false &&
        mine[i]?.speed > 0);
    return k >= 0 ? k : Infinity;
}


// My power samples (one per new world time, as samplePower does) and my last draft values; both
// start over after KEEP_MS without a sample. feed(self, now) returns the sample time or null.
function powerFeed(R) {
    const draftN = R.DRAFT_N ?? 5;
    const f = {hist: [], drafts: [], lastWt: null, feed(self, now) {
        if (!self || self.state.worldTime === f.lastWt) {
            return null;
        }
        f.lastWt = self.state.worldTime;
        const last = f.hist.at(-1);
        if (last && now - last.t > KEEP_MS) {
            f.hist = [];
            f.drafts = [];
        }
        f.hist = R.pushPower(f.hist, {t: now, w: self.state.power});
        if (Number.isFinite(self.state.draft)) {
            f.drafts = [...f.drafts, self.state.draft].slice(-draftN);
        }
        return now;
    }};
    return f;
}


// The known drops (see DROP_M): step(s, line, draftOf) with the plan riders' aligned positions {id, x} (nearest to the
// front first) and the draft by id at the grid second s; returns the drops that became known at this step, as
// [{s: their first second, id}]. A rider without a position in a step keeps his state.
function dropTracker() {
    const state = new Map();                    // id -> {open: a drop was reported, since, last: the streak}
    return {step(s, line, draftOf) {
        const found = [];
        line.forEach((p, i) => {
            const st = state.get(p.id) ?? state.set(p.id, {open: false, since: null, last: null}).get(p.id);
            const gap = i > 0 ? line[i - 1].x - p.x : null;
            if (gap === null || gap < DROP_END_M) {
                st.open = false;
            }
            const draft = draftOf(p.id);
            const cond = gap !== null && gap >= DROP_M && Number.isFinite(draft) && draft <= DROP_DRAFT_W;
            if (st.open || (!cond && st.last === s)) {
                return;                                     // reported already, or another tick of a second that was on
            }
            if (!cond) {
                st.since = st.last = null;
                return;
            }
            if (st.last !== s) {
                st.since = st.last === s - 1 ? st.since : s;
                st.last = s;
            }
            if (s - st.since + 1 >= DROP_S) {
                st.open = true;
                found.push({s: st.since, id: p.id});
            }
        });
        return found;
    }};
}


const quiet = N => ({pul: new Array(N).fill(0), toMy: new Array(N).fill(null), mine: new Array(N).fill(0),
                     el: new Array(N).fill(null), disp: new Array(N).fill(0), below: new Array(N).fill(null),
                     chaos: new Array(N).fill(0), seen: new Array(N).fill(0)});


// Steps the engine at `dir` (a checkout holding pages/src/engine/) tick by tick over the ride
// (analyse()'s ride) with one plan throughout, or with follow the plan each tick ran live (planFeed: the recording's
// plan code per tick, and on a change the checkout's own plan swap, as the mod's loadPlan: carryRotation for the old
// adapter, pipelinePlan for a pipeline checkout, else carryTurns). {N, t0, pos, plan}: the grid, second = round((tick
// time - t0) / 1000) for 0..N-1; pos maps a rider's id (string) to his plan position (with follow: his race position,
// over every plan the ride runs); plan the plan to feed (the one `pos` numbers; default the plan of the recording's
// last tick that has one; with follow the plan before the first tick that has one).
// core: which engine adapter. 'auto' (default) takes the new one (turns.mjs, the turn clocks) when
// the checkout has pages/src/engine/turns.mjs, else today's (rotation.mjs); 'rotation' forces
// today's, which scores the shadow rotation.mjs of a new checkout; 'turns' the new one. Only the
// new one reads the rest: filter (the power filter, off in the live mod), route (Sauce's getRoute
// answer: the climb index when the recording holds none) and segments (Sauce's getSegments answer,
// passed through to buildClimbIndex, which does not read it: the index takes route.segments) and
// provisional (turnsStatus's provisional view after a climb: true/false force it, undefined leaves the
// checkout its own default, as its mod ran it) and signals (turnsStep's change signals: true, false or an
// object of thresholds is passed on as given, undefined or null leaves the checkout its own default;
// the old adapter ignores it), terrainMode ('live' | 'profile') and hillEnd (true | false), turnsStep's options of the
// live terrain and of the climb display ending on the hill (passed on only when given, as signals; undefined or
// anything else leaves the checkout its own default; the old adapter ignores them). The terrain also carries the
// profile's next hill (`ahead: {kind, inM}`, the checkout's own hillAhead, as the mod passes it) wherever it has
// recorded or built climb items; an older checkout without hillAhead gets none. finishRule ('score' | 'fixed') and
// finishOpts (an object of finishscore.mjs constants) are turnsStep's options of the finish, passed on only when
// given (anything else leaves the checkout its own default). finishOpts that no finish score read (the checkout ran
// 'fixed': no finishRule 'score' given and its default is 'fixed', or it has no finish score; the old adapter) give
// one line through `warn` (default: stderr). The new adapter gives my entry no event distance
// from the tick where Sauce dropped my event (eventEnd: my recorded subgroup ended), as the mod saw it.
// Returns {pul, toMy, mine, el, disp, below, chaos, seen}, plain arrays of N (the new adapter adds
// hang, prov, fin, left, gap and, with road groups, grp, outside, refN, timeP and groups): seen 1 for a second in which the engine saw at least one tick (0: nothing is known there,
// the other arrays hold their quiet values), pul the shown puller's position (0 none), toMy the seconds to my turn (null),
// mine 0/1, el my elapsed seconds while mine (null), disp 1 while a climb or chaos display is on
// (the engine's chaos, a climb or descent reason, a hill pause; the new core: its climb display),
// below the positions shown below the line (null where the engine has no list), chaos 1 while the
// engine's own chaos state is on (the new core has none: 0), hang the positions shown as hanging
// (new adapter only, null where unknown), prov 1 while the view shown is provisional (new adapter
// only; pul, toMy and mine then are that view's), fin 1 while the finish mode is on, left my metres to the
// line by the recording (the event's end minus my event distance, also where Sauce no longer gives it; null
// unknown), gap the gap warning shown (gapView: 0 none, 1 with riders to spare, 2 critical). The road groups (the new
// adapter, from the turn state's `groups`; all five null for a checkout without them): grp the number of groups, outside
// 1 while I am outside the reference group, refN the riders in the reference group (0 without one), timeP the plan
// position of the time rider (0 none), groups the recorder's det.groups (groupsDet) with ids as plan positions
// ({g: [[pos]], ref, time: [pos], out, ahead, done}; riders who are not in the plan are left out, a group stays in its
// place); with several ticks in one second the last tick's values. The signal architecture's outputs (28 Nov 2026; the
// new adapter): gv per second the gap warning of the last tick in it, reduced to {lv: 'early' | 'full', c: critical,
// p: the warned rider's plan position (0 when he is not in the plan), m: his metres} or null (none); null as a whole for a
// checkout without gapView. line per second the plan positions out of the main chain's own line (turnDet's `line.out`,
// inline.mjs), null as a whole for a checkout without it (no `inline` in its turn state). drops the known drops
// [{s, p}] (DROP_M and its siblings: from the recorded rows, the same for every checkout), by start second. The old
// adapter has none of the three keys.
// extras (the new adapter): false (default) changes nothing, there is no `x` key. true adds out.x = {km, sig, chg, terr, fin, cut},
// each an array of N (the second's last tick): km my eventDistance in km (3 decimals, null none); sig {p, on} while a
// change waits for its signals (turnDet's `wait`: p the waited-for rider's plan position, 0 when not in the plan; on the
// four signals), with change.CHG_ON 1 also sc, th, tm (the change account: its score to 0.1, its THRESHOLD, its terms
// in changescore.mjs TERMS order as 0/1), else null; chg the owner change of the second's last tick that had one (turnDet's `change`): {k: kind,
// v: how it was decided, turns.mjs st.go 'signals' | 'fallback' | 'nodata' | 'rule' | 'score', null for the other kinds and for a
// checkout that does not say, f and t the plan positions it went from and to (0 none or not in the plan)}, else null;
// terr = terrainDet(st) and fin = finDet(st) (numbers, arrays of numbers and short strings: no
// rider id), null where the engine has none; cut the plan position of the rider whose gap cut him off the line
// (turnDet's `line.id`), 0 none. A checkout without turnDet / terrainDet / finDet gives null for those keys throughout.
// The old adapter gives out.x = null. For the analyser's element pages.
// hand (the new adapter): false (default) steps a checkout that has pages/src/engine/pipeline.mjs through its
// pipelineStep, the one step the mod calls (stepperOf); true, or a checkout without it, wires the steps by hand as
// before. Both give the same out on this repository (tests/race-ref.test.mjs); hand exists only to compare them.
// params: the engine settings tree (pages/src/engine/params.mjs, e.g. {gaps: {GAP_ON_M: 12}}); null, undefined or {}
// = none, the checkout's own defaults. Given, it goes to the checkout's pipelineStep every tick and its `gaps` part to
// gapView (out.gv and out.gap show the warning the run's own thresholds make). Refused before the first tick, so a run
// never quietly runs the defaults: a checkout without params.mjs (v0.2.13, v0.3.x, anything before engine settings),
// hand, the old adapter (core 'rotation'), a tree the checkout's checkParams refuses, and a non-empty part for what
// the run switches off (signals false: params.signals and params.change; finishRule 'fixed': params.finish;
// terrainMode 'profile': params.terrain).
// With several ticks in one second, as in the spike: pul, and below (hang) when the engine has a
// present list, take the last tick's value; mine, toMy and el take the last tick that has a view (a
// tick without one leaves them); disp, chaos and fin are on when any tick turned them on, gap takes the
// highest, left the last tick's.
export async function runEngine(dir, ride, {N, t0, pos, plan: given = null, follow = false, core = 'auto', filter = false,
                                             route = null, segments = null, provisional = undefined,
                                             signals = undefined, terrainMode = undefined, hillEnd = undefined,
                                             finishRule = undefined, finishOpts = undefined, hand = false,
                                             params = null, extras = false, warn = line => console.error(line)}) {
    if (!CORES.includes(core)) {
        throw new Error(`unknown core ${JSON.stringify(core)} (auto, rotation or turns)`);
    }
    const turns = core === 'turns' || (core === 'auto' && fs.existsSync(`${dir}/pages/src/engine/turns.mjs`));
    const settings = await settingsOf(dir, params, {turns, hand, signals, finishRule, terrainMode});
    const withOpts = !!finishOpts && typeof finishOpts === 'object';
    if (!turns) {
        if (withOpts) {
            warn('race ref score: --finish-opts not used: the old adapter (rotation.mjs) has no finish score');
        }
        const old = await runRotation(dir, ride, {N, t0, pos, plan: given, follow});
        return extras ? {...old, x: null} : old;
    }
    const {out, scored} = await runTurns(dir, ride, {N, t0, pos, plan: given, follow, filter, route, segments, provisional, signals,
                                                     terrainMode, hillEnd, finishRule, finishOpts, hand, settings, extras});
    // The finish score ran when the turn state carried it (turns.mjs st.fin, an object under finishRule 'score').
    if (withOpts && !scored) {
        warn(`race ref score: --finish-opts not used: the engine at ${dir} ran no finish score (` +
             (finishRule === 'score' ? 'it has none' :
                 'its default finish is \'fixed\', or it has none; --finish=score turns the score on') + ')');
    }
    return out;
}


// The checkout's params.mjs module, after the refusals of a checkout that cannot take settings: no params.mjs (an older
// checkout), or a pipeline.mjs that does not say it reads them (PIPELINE_PARAMS: a commit between params.mjs and the
// wiring would accept a tree and run the defaults). Shared with score.mjs.
export async function paramsModuleOf(dir) {
    const eng = `${dir}/pages/src/engine`;
    if (!fs.existsSync(`${eng}/params.mjs`)) {
        throw new Error(`params: the engine at ${dir} has no pages/src/engine/params.mjs, it takes no settings ` +
                        '(--set, --params): run it without them');
    }
    const reads = fs.existsSync(`${eng}/pipeline.mjs`) &&
        (await import(pathToFileURL(`${eng}/pipeline.mjs`).href)).PIPELINE_PARAMS;
    if (!reads) {
        throw new Error(`params: the engine at ${dir} has params.mjs but its pipeline does not read settings ` +
                        '(no PIPELINE_PARAMS in pages/src/engine/pipeline.mjs), it would run the defaults ' +
                        '(--set, --params): run it without them');
    }
    return import(pathToFileURL(`${eng}/params.mjs`).href);
}


// The settings of a run (runEngine's params): null when none are given (null, undefined or {}), else
// {tree, gaps} (a copy of the tree, for pipelineStep; its resolved `gaps` part, for gapView), after every refusal
// runEngine lists. The tree is checked by the checkout's own params.mjs, the one its pipeline reads. The caller's object
// is copied: the checkout memoises a resolved tree by identity, so one object reused (and changed) between runs would
// run the values of its first use, and a key added after it would not be checked.
async function settingsOf(dir, params, {turns, hand, signals, finishRule, terrainMode}) {
    const empty = typeof params === 'object' && !Array.isArray(params) && Object.keys(params ?? {}).length === 0;
    if (params === undefined || empty) {
        return null;
    }
    const P = await paramsModuleOf(dir);
    if (!turns || stepperOf(dir, {hand}) !== 'pipeline') {
        throw new Error('params: only the engine pipeline reads them: not with --hand or --core rotation');
    }
    let tree;
    try {
        tree = structuredClone(params);
    } catch {
        throw new Error('params: must be plain data (objects and numbers)');
    }
    const R = P.resolveParams(tree);
    for (const [part, off, flag] of [['signals', signals === false, '--no-signals'],
                                     ['change', signals === false, '--no-signals'],
                                     ['finish', finishRule === 'fixed', '--finish=fixed'],
                                     ['terrain', terrainMode === 'profile', '--terrain=profile']]) {
        // R[part] ?? {}: an engine before a module (params.mjs without `change`, before 3 Dec 2026) resolves none.
        if (off && Object.keys(R[part] ?? {}).length > 0) {
            throw new Error(`params.${part}: the run switches ${part} off (${flag}), nothing would read them`);
        }
    }
    return {tree, gaps: R.gaps};
}


// Today's adapter (rotation.mjs, up to 0.3.4): unchanged, so the old versions score as they did.
async function runRotation(dir, ride, {N, t0, pos, plan: given, follow = false}) {
    const R = await import(pathToFileURL(`${dir}/pages/src/engine/rotation.mjs`).href);
    const feed = planFeed(ride, given, follow);
    let plan = null;
    let planIds = null;
    let riderIds = null;
    const selfId = String(ride.selfId);
    const endM = ride.finish.endM;
    // The recorded route hill, as the live mod got it (undefined: the engine uses the live grade).
    const terrainOf = det => {
        if (!det || det.routePos === null || det.routePos === undefined || !Object.hasOwn(det, 'hill')) {
            return undefined;
        }
        if (!det.hill) {
            return {hill: null};
        }
        const descent = det.reason === 'descent' || (det.hill === 'pause' && det.descent === true);
        return {hill: {roller: det.hill === 'flag', kind: descent ? 'descent' : 'climb'}};
    };
    const out = quiet(N);
    let rot = R.initialRotation();
    const power = powerFeed(R);
    for (const [i, tick] of ride.ticks.entries()) {
        const now = tick.ts;
        const fed = feed(i);
        if (fed.plan !== plan) {
            plan = fed.plan;
            planIds = plan.riders.map(r => String(r.id));
            riderIds = new Set(planIds);
        }
        if (fed.swap && typeof R.carryRotation === 'function') {
            rot = R.carryRotation(rot, plan);
        }
        const nearby = nearbyOf(tick, endM);
        const self = nearby.find(e => e.self);
        const sampleT = power.feed(self, now);
        const grade = self && Number.isFinite(self.state.grade) ? self.state.grade * 100 : null;
        const res = R.rotationStep(rot, {now, plan, riderIds, selfId: ride.selfId, nearby, hist: power.hist, drafts: power.drafts,
                                         grade, sampleT, terrain: terrainOf(tick.det)});
        rot = res.state;
        const live = R.selfLive(nearby, ride.selfId);
        const st = R.rotationStatus(rot, {now, plan, selfId: ride.selfId, live});
        const s = Math.round((now - t0) / 1000);
        if (s < 0 || s >= N) {
            continue;
        }
        out.seen[s] = 1;
        out.pul[s] = pos[String(rot.front?.puller)] ?? 0;
        if (st.view) {
            out.mine[s] = st.view.mine ? 1 : 0;
            out.toMy[s] = Number.isFinite(st.view.toMyPullS) ? st.view.toMyPullS : null;
            out.el[s] = st.view.mine ? st.view.elapsedS : null;
        }
        // Flags only ever go on within a second (as the spike's disp did); a later tick does not clear them.
        const chaos = !!(rot.order?.chaos || st.reason === 'chaos');
        if (chaos) {
            out.chaos[s] = 1;
        }
        if (chaos || st.reason === 'climb' || st.reason === 'descent' || rot.hill?.mode === 'pause') {
            out.disp[s] = 1;
        }
        // order.out: a Set, an array or an object keyed by id, depending on the version.
        const o = rot.order?.out;
        const outIds = new Set((Array.isArray(o) ? o : o instanceof Set ? [...o] : o && typeof o === 'object' ? Object.keys(o) : []).map(String));
        if (Array.isArray(rot.present)) {
            out.below[s] = planIds.filter(id => id !== selfId && (!rot.present.includes(id) || outIds.has(id))).map(id => pos[id]);
        }
    }
    return out;
}


// The adapter of the turn clocks (turns.mjs): steps the engine of `dir` per tick, as paceline.mjs does, with one of two
// steppers chosen once a run (stepperOf); the code that fills `out` is shared by both.
// - 'pipeline' (a checkout with pages/src/engine/pipeline.mjs, engine pipeline 2026-11-28): its pipelineStep, the one
//   step the mod calls too (sensors, the turn clocks, stampPull, the gap warning), with my own power fed inside the
//   step with KEEP_MS once a tick (ownKeepMs), no shadow (old core) and no wheel cue; turnsStep's options as turnOpts.
// - 'hand' (an older checkout, or `hand: true` to compare): the steps wired by hand, as below.
// The terrain is the recorded climb index (a tick's `climbs.items`, the last one seen so far), else the one built
// from `route`, else the live grade (undefined). `segments` is passed through to buildClimbIndex unused (the index
// reads route.segments; the --segments flag still works).
// Returns {out, scored}: runEngine's output and whether any step's state carried the finish score.
async function runTurns(dir, ride, {N, t0, pos, plan: given, follow = false, filter, route, segments, provisional, signals, terrainMode, hillEnd,
                                     finishRule, finishOpts, hand = false, settings = null, extras = false}) {
    const url = f => pathToFileURL(`${dir}/pages/src/engine/${f}.mjs`).href;
    const [R, T, G, Terr] = await Promise.all([import(url('rotation')), import(url('turns')), import(url('gaps')),
                                               import(url('terrain'))]);
    const feed = planFeed(ride, given, follow);
    let plan = null;
    let planIds = null;
    let riderIds = null;
    const selfId = String(ride.selfId);
    const endM = ride.finish.endM;
    const built = route ? Terr.buildClimbIndex(route, segments ?? [], {laps: ride.event?.laps, endM: ride.event?.endDistance})?.items ?? null : null;
    let items = built;
    // turnsStep's options: filter always, the signals, terrainMode, hillEnd, finishRule and finishOpts keys only when
    // given: else the checkout's own default (an old one has no such options).
    const turnOpts = {filter,
                      ...(typeof signals === 'boolean' || (signals && typeof signals === 'object') ? {signals} : {}),
                      ...(terrainMode === 'live' || terrainMode === 'profile' ? {terrainMode} : {}),
                      ...(typeof hillEnd === 'boolean' ? {hillEnd} : {}),
                      ...(finishRule === 'score' || finishRule === 'fixed' ? {finishRule} : {}),
                      ...(finishOpts && typeof finishOpts === 'object' ? {finishOpts} : {})};
    const ctx = {R, T, G, selfId, rideSelfId: ride.selfId, turnOpts, params: settings?.tree ?? null};
    const step = stepperOf(dir, {hand}) === 'pipeline' ?
        pipelineStepper(await import(url('pipeline')), ctx) :
        handStepper(fs.existsSync(`${dir}/pages/src/engine/sensors.mjs`) ? await import(url('sensors')) : null, ctx);
    const out = {...quiet(N), hang: new Array(N).fill(null), prov: new Array(N).fill(0), fin: new Array(N).fill(0),
                 left: new Array(N).fill(null), gap: new Array(N).fill(0),
                 // The road groups: arrays of N, null again below when the checkout's state has no `groups`.
                 grp: new Array(N).fill(0), outside: new Array(N).fill(0), refN: new Array(N).fill(0), timeP: new Array(N).fill(0),
                 groups: new Array(N).fill(null),
                 // The gap warning of the last tick of a second ({lv, c, p, m}, null none), the main chain's own line per
                 // second (plan positions) and the known drops: null again below for a checkout without gapView / inline.
                 gv: new Array(N).fill(null), line: new Array(N).fill(null), drops: []};
    // The analyser's extras (runEngine's `extras`): arrays of N, each null again below when the checkout lacks its function.
    const x = extras ? {km: new Array(N).fill(null), sig: new Array(N).fill(null), chg: new Array(N).fill(null),
                        terr: new Array(N).fill(null),
                        fin: new Array(N).fill(null), cut: new Array(N).fill(0)} : null;
    const xHas = {sig: typeof T.turnDet === 'function', terr: typeof T.terrainDet === 'function',
                  fin: typeof T.finDet === 'function'};
    let withGroups = false;
    let withGv = false;
    let withLine = false;
    const dropper = dropTracker();
    const end = eventEnd(ride);
    let scored = false;             // a step's state carried the finish score (st.fin): runEngine's finishOpts note
    for (const [i, tick] of ride.ticks.entries()) {
        const now = tick.ts;
        const fed = feed(i);
        if (fed.plan !== plan) {
            plan = fed.plan;
            planIds = plan.riders.map(r => String(r.id));
            riderIds = new Set(planIds);
        }
        if (fed.swap) {
            step.swap(plan);
        }
        if (Array.isArray(tick.climbs?.items)) {
            items = tick.climbs.items;
        }
        const nearby = nearbyOf(tick, endM, {distanceFirst: true, ended: i >= end, withGap: true});
        const self = nearby.find(e => e.self);
        const positions = R.alignedPositions(nearby, riderIds);
        const grade = self && Number.isFinite(self.state.grade) ? self.state.grade * 100 : null;
        const ed = self?.state.eventDistance;
        // The hill ahead as the mod passes it (paceline.mjs terrainHere): only where there is a next real hill.
        const ahead = items && Number.isFinite(ed) ? Terr.hillAhead?.(items, ed) : null;
        const terrain = items && Number.isFinite(ed) ? {hill: Terr.hillAt(items, ed), ...(ahead ? {ahead} : {})} : undefined;
        const live = R.selfLive(nearby, ride.selfId);
        const rows = Object.fromEntries(tick.riders.filter(x => x.self === true || riderIds.has(String(x.id)))
            .map(x => [String(x.id), {speed: x.speed, power: x.power, age: x.age ?? 0, draft: x.draft}]));
        const {st, gaps} = step({now, plan, riderIds, nearby, self, positions, grade, terrain, live, rows});
        scored ||= !!st.fin && typeof st.fin === 'object';
        // The key only when the caller forces it: else the checkout's own default (an old one has no such option).
        const view = T.turnsStatus(st, {now, plan, selfId: ride.selfId, live,
                                        ...(typeof provisional === 'boolean' ? {provisional} : {})}).view;
        const s = Math.round((now - t0) / 1000);
        if (s < 0 || s >= N) {
            continue;
        }
        out.seen[s] = 1;
        // A provisional view shows its own puller (the display's clear puller), as the windows would.
        out.pul[s] = pos[String(view?.provisional ? view.puller?.id : st.front?.puller)] ?? 0;
        out.prov[s] = view?.provisional ? 1 : 0;
        if (view) {
            out.mine[s] = view.mine ? 1 : 0;
            out.toMy[s] = Number.isFinite(view.toMyPullS) ? view.toMyPullS : null;
            out.el[s] = view.mine ? view.elapsedS : null;
        }
        // The display only ever goes on within a second, as in the old adapter; there is no chaos.
        if (st.disp) {
            out.disp[s] = 1;
        }
        // Since road groups `present` is the reference group (its riders and fresh ghosts): `below` = the plan riders not in it.
        out.below[s] = planIds.filter(id => id !== selfId && !st.present.includes(id)).map(id => pos[id]);
        if (st.groups && typeof T.groupsDet === 'function') {
            withGroups = true;
            const det = T.groupsDet(st.groups);
            const inPlan = ids => ids.map(id => pos[String(id)]).filter(k => k !== undefined);
            const g = det.g.map(inPlan);
            out.grp[s] = g.length;
            out.outside[s] = det.out ? 1 : 0;
            out.refN[s] = det.ref != null && g[det.ref] ? g[det.ref].length : 0;
            out.timeP[s] = inPlan(det.time)[0] ?? 0;
            out.groups[s] = {g, ref: det.ref, time: inPlan(det.time), out: !!det.out, ahead: !!det.ahead, done: !!det.done};
        }
        out.hang[s] = (st.hanging || []).map(id => pos[String(id)]);
        // The chain's own line (inline.mjs, turnDet's `line`): who is out of it, as plan positions.
        if (st.inline && typeof T.turnDet === 'function') {
            withLine = true;
            out.line[s] = (T.turnDet(st).line?.out ?? []).map(id => pos[String(id)]).filter(p => p !== undefined);
        }
        if (x) {
            x.km[s] = Number.isFinite(ed) ? Math.round(ed) / 1000 : null;
            if (xHas.sig) {
                const det = T.turnDet(st);
                // The change score's account (changescore.mjs; change.CHG_ON 1) only when the engine gave it: score,
                // threshold and the terms as 0/1. Without it the entry is {p, on} exactly as before.
                x.sig[s] = det.wait ? {p: pos[String(det.wait.id)] ?? 0, on: [...det.wait.on],
                                       ...(Number.isFinite(det.wait.sc) ? {sc: det.wait.sc, th: det.wait.th, tm: [...det.wait.tm]} : {})}
                    : null;
                if (det.change) {
                    const c = det.change;
                    x.chg[s] = {k: c.kind, v: c.via ?? null, f: pos[String(c.from)] ?? 0, t: pos[String(c.to)] ?? 0};
                }
                x.cut[s] = det.line?.id != null ? pos[String(det.line.id)] ?? 0 : 0;
            }
            x.terr[s] = xHas.terr ? T.terrainDet(st) : null;
            x.fin[s] = xHas.fin ? T.finDet(st) : null;
        }
        // The finish mode, my metres to the line by the recording (also where Sauce no longer gives them) and the
        // gap warning the windows show (gapView: 1 one with riders to spare, 2 a critical one; an older checkout
        // without gapView: 0).
        if (st.finish) {
            out.fin[s] = 1;
        }
        out.left[s] = Number.isFinite(endM) && Number.isFinite(ed) ? endM - ed : null;
        // With settings, the run's own gap thresholds (the key only then: an old checkout's gapView gets what it always
        // did).
        const gv = G.gapView?.(gaps, selfId, {speedKmh: Number.isFinite(self?.state.speed) ? self.state.speed : null,
                                              ...(settings ? {params: settings.gaps} : {})});
        out.gap[s] = Math.max(out.gap[s], gv ? (gv.critical ? 2 : 1) : 0);
        // The warning of the second's last tick, reduced to what the figures need: level, critical, the warned rider's plan
        // position (0 when he is not in the plan) and his metres.
        if (typeof G.gapView === 'function') {
            withGv = true;
            out.gv[s] = gv ? {lv: gv.level, c: !!gv.critical, p: pos[String(gv.id)] ?? 0, m: gv.m} : null;
        }
        // The known drops, from the recorded rows of the plan riders at their aligned positions (the engine plays no part).
        const inPlan = positions.filter(p => riderIds.has(p.id));
        for (const d of dropper.step(s, inPlan, id => rows[id]?.draft)) {
            if (pos[d.id] !== undefined) {
                out.drops.push({s: d.s, p: pos[d.id]});
            }
        }
    }
    if (!withGroups) {
        Object.assign(out, {grp: null, outside: null, refN: null, timeP: null, groups: null});
    }
    out.drops.sort((a, b) => a.s - b.s || a.p - b.p);
    if (!withGv) {
        out.gv = null;
    }
    if (!withLine) {
        out.line = null;
    }
    if (x) {
        if (!xHas.sig) {
            x.cut.fill(null);
        }
        out.x = x;
    }
    return {out, scored};
}


// Which stepper runTurns uses for the checkout at `dir`: 'pipeline' when it has pages/src/engine/pipeline.mjs (the one
// step the mod calls), else 'hand' (the steps wired by hand); `hand: true` forces 'hand', to compare the two.
export function stepperOf(dir, {hand = false} = {}) {
    return !hand && fs.existsSync(`${dir}/pages/src/engine/pipeline.mjs`) ? 'pipeline' : 'hand';
}


// The pipeline stepper: the checkout's pipelineStep (pipeline.mjs) once a tick; returns the turn state and the gap
// warning of this tick ({st, gaps}). `params`: the settings tree, passed only when given (the key left out else, so a
// checkout runs as it always did). The adapter has a plan and is never muted; my own power is fed inside the step
// with KEEP_MS (as the hand stepper's split path); no shadow, no wheel cue (the runner has no windows). A gap warning
// that threw (the step's sideError; the mod keeps the last one and goes on) is thrown here, so a replay never scores
// a warning frozen by an error. The plan and its rider ids come with each tick; swap(plan) is the mod's plan swap
// (pipelinePlan; nothing for a checkout without it).
function pipelineStepper(Pl, {selfId, turnOpts, params}) {
    let p = Pl.initialPipeline();
    const step = ({now, plan, riderIds, nearby, grade, terrain}) => {
        p = Pl.pipelineStep(p, {now, plan, riderIds, selfId, nearby, grade, terrain, muted: false, turnOpts,
                                ownKeepMs: KEEP_MS, shadowStep: null, withCue: false, ...(params ? {params} : {})});
        if (p.sideError) {
            throw p.sideError;
        }
        return {st: p.rot, gaps: p.gaps};
    };
    step.swap = plan => {
        if (typeof Pl.pipelinePlan === 'function') {
            p = Pl.pipelinePlan(p, plan);
        }
    };
    return step;
}


// The hand stepper: turnsStep and gapStep of the checkout per tick, as paceline.mjs did before the pipeline; returns
// {st, gaps} of this tick. A checkout with the sensors (sensors.mjs `Sn`, signal architecture 2026-11-28) gets them
// from this tick's nearby list, which holds tick.riders one to one (nearbyOf), so the sensors see the rows gapStep got
// before them. With stampPull (the split step) as the mod steps them: before turnsStep, which reads this tick's rows
// for the change signals and my own power from them (fed once a tick with KEEP_MS, as powerFeed: no hist, drafts,
// sampleT passed), and the puller stamped after it, before gapStep. Without stampPull (the first sensors) after
// turnsStep with its puller, turnsStep getting those of the tick before and my power from powerFeed, as a checkout
// without the sensors. gapStep still gets `riders` and `puller`: a checkout that reads the sensors ignores them, an
// older one reads them as before. The plan and its rider ids come with each tick; swap(plan) is the mod's plan swap of
// that time (carryTurns; nothing for a checkout without it).
function handStepper(Sn, {R, T, G, selfId, rideSelfId, turnOpts}) {
    let st = T.initialTurns();
    let gaps = G.initialGaps();
    let sensors = Sn ? Sn.initialSensors() : undefined;
    const split = typeof Sn?.stampPull === 'function';
    const power = split ? null : powerFeed(R);
    const step = ({now, plan, riderIds, nearby, self, positions, grade, terrain, live, rows}) => {
        const needed = plan.minimumFinishers > 0 ? plan.minimumFinishers : G.GAP_FINISHERS;
        // My own power once a tick with KEEP_MS, as powerFeed. Exact for finite world times only (powerFeed takes a null
        // after a null as the same sample, the sensors as a new one, as samplePower); the recording always has them.
        if (split) {
            sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, ownKeepMs: KEEP_MS});
        }
        const sampleT = split ? null : power.feed(self, now);
        const own = split ? {} : {hist: power.hist, drafts: power.drafts, sampleT};    // after the feed
        // `gaps` for a checkout whose clocks still read the gap state of the tick before; one with the in-line score
        // (inline.mjs) ignores it and gets muted and planned as gapGate's (the adapter has a plan and is never muted).
        st = T.turnsStep(st, {now, plan, riderIds, selfId: rideSelfId, nearby, ...own, grade, terrain, gaps, sensors,
                              muted: false, planned: true, ...turnOpts}).state;
        // The flags of the mod: gaps.mjs gapGate (inactive in the start lock, the finish mode, standing and outside the
        // reference group; quiet in the sprint and once the team's time is set; only critical gaps in the last 2 km), which
        // paceline.mjs passes too: the rule lives there only. The adapter has a plan and is never muted. A checkout without
        // gapGate (before road groups): today's inline flags, with the end gaps only when its turn state has them.
        const flags = typeof G.gapGate === 'function' ? G.gapGate(st, {live, planned: true, muted: false}) :
            {active: live && !st.locked && !st.finish && !st.still?.still,
             ...(st.endGaps ? {quiet: !!st.endGaps.sprint, onlyCritical: !!st.endGaps.onlyCritical} : {})};
        const puller = st.front?.puller ?? null;
        if (split) {
            sensors = Sn.stampPull(sensors, puller, now);
        } else if (Sn) {
            sensors = Sn.sensorsStep(sensors, {now, nearby, positions, riderIds, selfId, puller, feedOwn: false});
        }
        gaps = G.gapStep(gaps, {now, selfId: rideSelfId, positions: positions.filter(p => riderIds.has(p.id)),
                                hill: st.hill?.mode === 'pause', needed, riders: rows, puller, sensors, ...flags});
        return {st, gaps};
    };
    step.swap = plan => {
        if (typeof T.carryTurns === 'function') {
            st = T.carryTurns(st, plan);
        }
    };
    return step;
}
