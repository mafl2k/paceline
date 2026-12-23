// The rotation core built on turn clocks (spec docs/superpowers/specs/2026-11-23-paceline-turn-clocks-
// design.md §2). Every turn has an owner, and his clock runs from his real start at the front until
// the next owner takes over.
// Why (22 Nov 2026 race): one soft rider beside the puller was adopted after 3 s and his "skip" set
// 5-7 riders out, which gave false chaos for half the race; the table tore the plan apart while the
// team rode it; my pull clock restarted after a short overtake (83 -> 16 s); the rules added since
// 0.2.14 named the puller worse than 0.2.13's simple front rule.
// User decisions (22-23 Nov 2026): start over instead of adding fixes; one clock per rider, which keeps
// running while he is briefly overtaken; plan deviation is no engine error; the table keeps plan order
// in every state; no chaos state; hanging riders leave the line at once, gone only later.
import {alignedPositions, teamChain, frontOf, selfLive, stillStep, finishStep, presence, startStep, startQuiet,
        climbState, initialClimb, initialHill, hillMode, dashReason, rotationView, planWheel, HOLD_MS, START_BONUS_S,
        SELF_IGNORE_MS, startGate, powerJump, sustainedJump, startConfirmed, draftFront, draftRun, selfEvent,
        CONFIRM_MS, DRAFT_RUN_N, START_LOCK_MS, MAX_GRADE} from './rotation.mjs';
import {selfEntry} from './recording.mjs';
import {ownBook, ownExpected} from './ownpull.mjs';
import {lineOf, classifyChange} from './order.mjs';
import {initialInline, inlineStep, inlineGate, lineCut, lineGapTo, LINE_ON_M, LINE_FINISHERS} from './inline.mjs';
import {initialGroups, groupsOf} from './groups.mjs';
export {groupsDet} from './groups.mjs';
import {afterHill} from './turntable.mjs';
export {turnTable, tableStarted, turnDet, finDet, terrainDet} from './turntable.mjs';
import {changeSignals, changeObs, SIG_FALLBACK_MS} from './signals.mjs';
import {scoreTakes, CHG_ON} from './changescore.mjs';
import {initialLiveTerrain, liveTerrainStep, groupValues, sprintInputs} from './terrainlive.mjs';
import {initialLead, leadStep, changeRate} from './changerate.mjs';
export {changeRate, FRONT_HOLD_S, RATE_WIN_S, RATE_MIN_S} from './changerate.mjs';
import {climbStep} from './climbdisplay.mjs';
import {stepSeries, freshHistory, ownPower} from './sensors.mjs';
import {initialFinishScore, finishTick, eventLeft, offPlanOf, leftGroup, groupFrac, endGapsStep,
        finishFarM} from './finishscore.mjs';
export {CLIMB_GAP_M, RATE_MAX} from './climbdisplay.mjs';

export const NEXT_HOLD_MS = 3000;           // spec §2: the plan's next in the line holds the front 3 s
export const OTHER_HOLD_MS = 20000;         // spec §2: anyone else holds it 20 s
export const CLEAR_FRAC = 0.5;              // spec §2/§3: a clear puller, in front half his plan pull ...
export const CLEAR_MIN_MS = 20000;          // ... and at least 20 s
export const FILTER_NEXT_FRAC = 0.9;        // spec §2 power filter: the next under 90 % of his plan power ...
export const FILTER_OWNER_FRAC = 0.85;      // ... while the owner is still at 85 % of his
export const FILTER_AT_MS = 5000;           // spec §2 power filter: decided at 5 s
export const TURN_CHAIN_M = 30;             // spec §2 gone rule: riders linked within 30 m ...
export const TURN_PRESENT_MS = 30000;       // ... gone after 30 s apart (23 Nov 2026): groups.mjs's hold, my chain's `seen`
export const END_PHASE_S = 1200;            // spec §3: the last 20 min
export const POWER_N = 5;                   // prototype, measured 23 Nov: a rider's power = mean of his last 5
export const END_SPEED_MIN_S = 60;          // our call: the end-phase estimate needs 60 s ridden


const initialFront = () => ({puller: null, since: null, bonus: null, pending: null, last: null, ignore: null});

export function initialTurns() {
    return {
        front: initialFront(),     // puller = the owner (the leader during the climb display)
        fr: {id: null, since: null},           // the reference group's front rider and since when
        prev: null,                // {id, since, skipped}: the last owner (the return rule)
        out: {},                   // {id: true}: sitting out after a skip
        hanging: [],               // cut off behind a full gap (inline.mjs lineCut), in plan order
        inline: initialInline(), lineOn: false,    // the in-line score's state; whether it runs in the next step
        cut: null,                 // {id, m} of the cutting gap
        line: [],                  // the plan riders in the group, not out, not hanging, in plan order
        disp: null, careful: false, check: null, soft: null,     // climb display and filter
        ended: false,              // hillEnd: the display ended on this hill (climbdisplay.mjs)
        change: null,              // this step's change {kind, from, to}, else null
        groups: initialGroups(), myChain: [], reset: false,     // road groups (`chain`: the reference group's), mine, a restart
        chain: [], frontId: null, seen: {}, present: [], still: {still: false, since: null}, rolledAt: null,
        startAt: null, locked: false, startFront: null, startFound: false, over: false, finish: false,
        alone: false, climb: initialClimb(), hill: initialHill(), run: {n: 0, at: null},
        wait: null,                // {id, on, obs (, sc, th, tm: the change score)}: the front rider waiting, else null
        live: null, lead: initialLead(), fronts: [],    // live terrain (terrainMode 'live'); live front switches
        fin: null, endGaps: {onlyCritical: false, sprint: false},   // finishRule 'score' (finishscore.mjs)
    };
}


// How long a new owner must have pulled before the last owner can no longer take his turn back:
// half his plan pull (no start bonus), at least CLEAR_MIN_MS.
export function clearMs(plan, id) {
    const pullS = plan?.riders?.find(r => r.id === id)?.pullS;
    return Number.isFinite(pullS) ? Math.max(CLEAR_MIN_MS, CLEAR_FRAC * pullS * 1000) : CLEAR_MIN_MS;
}


// A rider's power as a fraction of his plan watts: the mean of his last POWER_N samples in the sensors before `now`
// (sensors.mjs stepSeries, one a step: the step before's, as when the sensors stepped after turnsStep). Fewer
// samples or no plan power: null.
function powerFrac(sensors, plan, id, now) {
    const xs = stepSeries(sensors, id, 'w', POWER_N, {before: now});
    const w = plan?.riders?.find(r => r.id === id)?.watts;
    return xs.length < POWER_N || !(w > 0) ? null : xs.reduce((a, b) => a + b, 0) / xs.length / w;
}

// The power filter's verdict on the plan's next: under FILTER_NEXT_FRAC of his plan power while the
// owner is at FILTER_OWNER_FRAC of his. Unknown power: false.
function softNext(sensors, plan, nextId, ownerId, now) {
    const n = powerFrac(sensors, plan, nextId, now), o = powerFrac(sensors, plan, ownerId, now);
    return n !== null && o !== null && n < FILTER_NEXT_FRAC && o >= FILTER_OWNER_FRAC;
}


// True in the last END_PHASE_S of an event (my nearby entry): the time left, or the distance left
// over my average speed since startAt (ms; only END_SPEED_MIN_S after it). Else false.
export function endPhase(entry, {now, startAt}) {
    if (entry?.remainingType !== 'event' || !Number.isFinite(entry.remaining)) {
        return false;
    }
    if (entry.remainingMetric === 'time') {
        return entry.remaining <= END_PHASE_S;
    }
    const t = (now - startAt) / 1000;
    const v = entry.state?.eventDistance / t;
    return entry.remainingMetric === 'distance' && startAt != null && t >= END_SPEED_MIN_S && v > 0 &&
        entry.remaining / v <= END_PHASE_S;
}


// The riders who can pull: present and not hanging.
const avail = st => st.present.filter(id => !st.hanging.includes(id));
// The riders the line keeps whatever (lineOf keepIds): the owner, and me while I am in the reference group. Not me
// outside it: a reference group of two would count three, and the return rule (not in a line of two) would turn a
// normal A -> B -> A change into a return (final review M1, 27 Nov 2026).
const kept = (st, owner, selfId) => (st.groups.outside ? [owner] : [owner, selfId]);

// Bookkeeping at the end of every step: the owner pulls, so he does not sit out; the line. `self` is
// what happened to my own pull start in this step (rotation.mjs selfEvent).
function done(st, prev, plan, selfId, ownParams = null) {
    delete st.out[st.front.puller];
    st.line = lineOf(plan, {presentIds: avail(st), out: st.out, keepIds: kept(st, st.front.puller, selfId)});
    st.own = ownBook(st.own, {change: st.change, prevFront: prev.front, front: st.front, climb: !!(prev.disp || st.disp)});
    st.ownExp = ownExpected(st.own, ownParams);
    return {state: st, self: selfEvent(prev.front, st.front)};
}


// One step (about once a second), with rotationStep's inputs (but my power) plus `sensors`, the sensor store stepped
// with this step's list at this `now` (sensors.mjs sensorsStep, before this step; null: no data): the change signals'
// history (freshHistory), my own power, draft and sample time (ownPower: what rotationStep gets as hist, drafts,
// sampleT), the in-line score's drafts and ages, and the step before's power for the power filter and the finish
// score's group power; `muted` (outside a TTT event) and `planned` (a plan is loaded) gate the in-line score
// (inline.mjs inlineGate) as they gated the gap state. No gap state: the clocks read no side module. `filter` (the
// power filter, off; the replay sets it) and `signals` (the change signals, on: true | false | {toOut, fromWind,
// fromWindShare, fromIn, posM, fallbackMs} to override signals.mjs's values; with it the power filter is not used). On
// by default like turnsStatus's `provisional`, so the mod (paceline.mjs passes no `signals`) and replays without a flag
// run them (user, 27 Nov 2026: "Yes, s2 or s3", fallback 8 s; replay over all races, puller right 93.75 -> 95.52 %).
// false = today's rule (3 s for the plan's next, 20 s for anyone else). `terrainMode` 'live' (27 Nov
// 2026: "live signals primary"): the hill from terrainlive.mjs; 'profile' = the route profile's hill (the old
// rule). `hillEnd`: the climb display can end on the hill once the change rate is back (climbdisplay.mjs);
// false = the display stays to the hill's end. Both on by default like `signals`, so the mod (paceline.mjs
// passes neither) and replays without a flag run them (user, 27 Nov 2026, after the replay: "Beides 12", with
// SCORE_IN 12; replay without foresight: silent seconds on hills 8070 -> 5655, puller right unchanged 93.1 %).
// `finishRule` 'score' = the finish by chaos signals (step 2b), on by default like `signals`, so real rides
// (paceline.mjs passes none; its demo passes 'fixed') and replays without a flag run it (user, 27 Nov 2026, after the value grid:
// "Recommended (1 km)", FIN_FAR_M 1000; hidden countdown seconds wrong/right 21/144, the 500 m: 0/121); 'fixed'
// = the old last 500 m. `finishOpts` ({FIN_FAR_M, GAP_END_M, ...}: FINISH_OPT_KEYS) override its constants.
// Returns the new state and my own pull event ('start' | 'draftStart' | 'revert' | null).
export function turnsStep(prev, {now, plan, riderIds, selfId, nearby, grade, terrain = undefined, muted = false,
                                 planned = plan != null, sensors = null, filter = false, signals = true,
                                 terrainMode = 'live', hillEnd = true, finishRule = 'score', finishOpts = null,
                                 params = null}) {
    // `params` (engine settings, params.mjs): {line, signals, groups, terrain, finish, own, change}, each part this run's
    // values by constant name (not validated here: pipelineStep does). The old `signals` object and `finishOpts` set the
    // same things; both forms for one part is an error, but only for a non-empty part (pipelineStep passes all seven).
    const P = params ?? {};
    const given = o => !!o && Object.keys(o).length > 0;
    if (given(P.signals) && signals && typeof signals === 'object') {
        throw new Error('turnsStep: the signals option and params.signals both set the change signals; give one');
    }
    if (given(P.finish) && finishOpts) {
        throw new Error('turnsStep: finishOpts and params.finish both set the finish options; give one');
    }
    const lineOnM = P.line?.LINE_ON_M ?? LINE_ON_M;
    const st = {...prev, out: {...prev.out}, change: null, wait: null, reset: false, go: null};
    // 1. Sensors. The change signals' history is the sensors' (stepped every step, also standing still and in the
    // start lock, on this step's `now`, the clock of front.since).
    const {hist, drafts, sampleT} = ownPower(sensors);
    const has = selfId !== null && selfId !== undefined;
    const positions = alignedPositions(nearby, riderIds);
    const entry = selfEntry(nearby);
    st.myChain = has ? teamChain(positions, selfId, TURN_CHAIN_M) : [];
    const live = has && selfLive(nearby, selfId);
    st.still = live ?
        stillStep(prev.still, {now, speed: Number(entry?.state?.speed), tracking: prev.front.puller != null}) :
        (prev.still || {still: false, since: null});
    st.finish = finishStep(prev.finish, {live, entry, still: st.still.still});
    // The road groups (spec 2026-11-27 road groups, groups.mjs): the rotation runs on the reference group, whether I
    // am in it or not (Goal 3). Frozen on the real hill (the step before's: one step late) while I am within
    // GROUP_FREEZE_M (50 m) of the reference group (user, 28 Nov 2026), one group standing still
    // (the pen; not "no roll-off yet": a window opened mid-race never sees one) and in the lock, started over at the
    // roll-off (startStep's rolledAt becomes now): no ghost from a warm-up.
    const freeze = prev.hill?.mode === 'pause';
    const needed = plan?.minimumFinishers > 0 ? plan.minimumFinishers : P.line?.LINE_FINISHERS ?? LINE_FINISHERS;
    const g = groupsOf(prev.groups, {now, positions, nearby, riderIds, selfId, freeze, remaining: eventLeft(entry),
        restart: live && !!prev.still?.still && !st.still.still, oneGroup: !!prev.locked || !!prev.still?.still, needed,
        params: P.groups});
    st.groups = g.st;
    st.chain = g.chain ?? st.myChain;
    st.frontId = frontOf(st.chain, riderIds);
    // `seen` from my chain (the wheel cue reads it); present = the reference group's riders and its fresh ghosts.
    st.seen = presence(prev.seen, {now, chainIds: st.myChain.map(c => c.id), graceMs: TURN_PRESENT_MS}).seen;
    st.present = g.present ?? st.chain.map(c => c.id);
    const {rolledAt, over, startAt, locked, starting, p1} =
        startStep(prev, {now, live, still: st.still, present: st.present, plan, selfId, entry});
    Object.assign(st, {rolledAt, over, startAt, locked});
    // The reference group without its owner (it moved, or he left it), or of one rider: the rotation starts over as
    // after a regroup, until the 'first' rule (spec Details). Not frozen on the hill, nor in the start lock.
    if (!freeze && !locked && st.front.puller != null && (!st.present.includes(st.front.puller) || st.present.length < 2)) {
        Object.assign(st, {front: initialFront(), prev: null, out: {}, check: null, reset: true});
    }
    st.climb = climbState(prev.climb, {now, grade: live && !locked ? grade : null});
    // Alone: my chain is just me (my dash, my start). A reference group of one (`solo`) has no front rider (no owner,
    // no front switch for changeRate).
    st.alone = live && !st.myChain.some(c => c.id !== selfId);
    const solo = st.chain.length < 2;
    ({lead: st.lead, fronts: st.fronts} = leadStep(prev, {now, frontId: solo ? null : st.frontId}));
    // The terrain: the route profile's hill at my place, else the old core's live-grade rule (a roller for ROLLER_LIVE_MS,
    // then a real hill; user, 23 Nov 2026: "no route, back to old percentage"). Live: my grade (none over MAX_GRADE, as
    // climbState), the group's speed and draft, my altitude and the sprinters (terrain.SPRINT_ON; terrainlive.mjs sprintInputs:
    // the riders of my chain who sprint, not the owner; also the owner's load), fed while I ride (not standing still; also mid-race, no roll-off
    // needed); the profile's hill is not used. The roll-off (rolledAt changes) starts the live state clean, as the spec says
    // ("both scores start at 0, also when the event window opens"): a warm-up in the same window must not fill the speed
    // reference (27 Nov 2026 review: probes F19, T12). Windows that never see a roll-off keep feeding.
    const rolledNow = Number.isFinite(rolledAt) && rolledAt !== prev.rolledAt;
    const lt = terrainMode === 'live' ? (rolledNow ? initialLiveTerrain() : prev.live ?? initialLiveTerrain()) : null;
    st.live = lt && live && !st.still.still ? liveTerrainStep(lt, {sampleT, altitude: entry?.state?.altitude, ahead: terrain?.ahead ?? null,
        grade: Number.isFinite(grade) && Math.abs(grade) <= MAX_GRADE ? grade / 100 : null, ...groupValues(nearby, {chain: st.myChain, selfId}),
        opts: P.terrain, ...sprintInputs(nearby, {chain: st.myChain, selfId, puller: st.front.puller, plan, opts: P.terrain})}).state : lt;
    st.hill = locked ? initialHill() : st.live ? {...st.live.out.hill} :
        hillMode(st.climb, {now, terrain: live ? terrain : undefined});
    // 2. Hanging: everyone the in-line score's frontmost full gap cuts off (none when I am behind it), at once.
    // A hanging rider (still present) is back only in my chain with every smoothed gap between us under
    // LINE_ON_M (spec §2), also when the cut moves to a later gap or vanishes: no flicker. Only while I am in the
    // reference group (lineCut needs me in the gap's group; road groups spec, "Hanging stays").
    // The in-line score (inline.mjs, signal architecture spec 2026-11-28): the chain's own line, on this step's plan
    // riders and sensors, with the hill and the gate (lineOn, below) of the step before, as the gap state the clocks
    // read before had them (it was a step behind the positions: the 1-step shift of the spec).
    st.inline = inlineStep(prev.inline, {now, positions: positions.filter(p => riderIds.has(p.id)), selfId, needed,
                                         active: !!prev.lineOn, hill: prev.hill?.mode === 'pause', sensors, params: P.line});
    const cut = st.groups.outside ? null : lineCut(st.inline, selfId, P.line);
    const inChain = new Set(st.myChain.map(c => c.id));
    const back = id => inChain.has(id) && lineGapTo(st.inline, selfId, id) < lineOnM;
    const hang = new Set([...(cut?.ids || []),
                          ...(st.groups.outside ? [] : prev.hanging || []).filter(id => st.present.includes(id) && !back(id))]);
    st.hanging = (plan?.riders || []).map(r => r.id).filter(id => id !== selfId && hang.has(id));
    st.cut = cut ? {id: cut.id, m: cut.m} : null;
    // 2b. finishRule 'score' (27 Nov 2026: "Die starren 500m fallen weg. Stattdessen wenn Chaos am Ende"; "eher
    // über Signale als feste Regel"): the finish score replaces step 1's finish latch, which then ends beyond
    // finishFarM. Here, not in step 1, so the change rate and the drops see this step's presence, hanging and
    // front switches (the rate's `out` is the step before's); the off-plan change is the step before's (1 step
    // late). Not live: the score and the end gaps wait. The score starts at 0 at the roll-off, like `live`.
    // fin.cause: why the finish went on ('chaos' | 'line'), kept while the latch holds (det.fin.why).
    if (finishRule === 'score') {
        const fin = rolledNow ? initialFinishScore() : prev.fin ?? initialFinishScore();
        const remaining = eventLeft(entry);
        const opts = finishOpts || P.finish || undefined;
        const r = live ? finishTick(fin, {sampleT, remaining, offPlan: offPlanOf(prev.change), opts,
            rate: changeRate(st, plan, {now, startAt: st.startAt ?? st.rolledAt}),
            // Relies on the in-line score staying active (hanging stays meaningful; finishscore.mjs leftGroup). A rider
            // past the line (groups.mjs finished) left the reference group but is no drop.
            dropped: leftGroup(plan, avail(prev), [...avail(st), ...st.groups.finished]),
            groupFrac: groupFrac(plan, st.chain, sensors, {before: now})}) : null;
        st.finish = finishStep(prev.finish, {live, entry, still: st.still.still, on: !!r?.on, farM: finishFarM(opts)});
        st.fin = {...(r ? r.state : fin), cause: st.finish ? fin.cause ?? r?.why ?? null : null};
        st.endGaps = r ? endGapsStep(prev.endGaps, {finish: st.finish, res: r, remaining, still: st.still.still, opts}) :
            prev.endGaps;
    }
    // Whether the in-line score runs in the next step: the gap state's gate (gapGate) on this step's final flags.
    st.lineOn = inlineGate(st, {live, planned, muted});
    // 3. Standing still: no turns (the first front rider after the stop gets a fresh clock).
    if (st.still.still) {
        Object.assign(st, {front: initialFront(), fr: {id: null, since: null}, prev: null, out: {}, hanging: [],
                           cut: null, disp: null, check: null, soft: null, run: {n: 0, at: null}, careful: false});
        return done(st, prev, plan, selfId, P.own);
    }
    // 4. The start: plan #1 with his bonus; nothing changes during the lock.
    if (starting) {
        st.front = {...initialFront(), puller: p1, since: now, bonus: {id: p1, since: now, s: START_BONUS_S}};
        st.change = {kind: 'start', from: null, to: p1};
    }
    const inFront = locked && st.frontId != null && st.frontId === st.front.puller;
    st.startFront = inFront ? (starting ? now : prev.startFront ?? now) : null;
    st.startFound = locked && ((!starting && !!prev.startFound) ||
        (st.startFront !== null && now - st.startFront >= HOLD_MS));
    // 5. The front rider of the reference group and since when (none in a chain of one, nor the old owner just after
    // my own start), also during the lock: the owner after it gets his real since.
    const ig = st.front.ignore;
    const f = solo || (ig && st.frontId === ig.id && now - ig.at < SELF_IGNORE_MS) ? null : st.frontId;
    st.fr = f === prev.fr?.id ? prev.fr : {id: f, since: now};
    if (locked) {
        return done(st, prev, plan, selfId, P.own);
    }
    // How long he holds the front, for the holds: not the time in the start lock (his clock still runs from his real since).
    const unlock = st.startAt == null ? -Infinity : st.startAt + START_LOCK_MS;
    const held = f == null ? 0 : now - Math.max(st.fr.since, unlock);
    const owner = st.front.puller;
    const line0 = lineOf(plan, {presentIds: avail(st), out: st.out, keepIds: kept(st, owner, selfId)});
    const next = line0[(line0.indexOf(owner) + 1) % line0.length];
    // The plan's next: also a rider sitting out whose change from the owner is 'next' (back in his plan
    // slot: the line with him kept, as classifyChange does for every change).
    const isNext = id => id === next || (id != null && id !== owner &&
        classifyChange(plan, {fromId: owner, toId: id, presentIds: avail(st), out: st.out}).kind === 'next');
    // 6. My own pull start, as today (rotation.mjs ownPull and trackFront): only on the flat, and only
    // while I am the plan's next with the owner due or gone (startGate, on the view before this step).
    // A power jump (the 8 s rule when gone) waits CONFIRM_MS for my draft or my place in front; a
    // draft run starts at once. Either makes me the owner from its start. My ease-off is not computed:
    // my turn ends only when the next owner takes over (spec §2). Only in the reference group, on my own chain.
    const flat = live && !st.finish && !st.alone && !st.disp && st.hill.mode === null && !st.groups.outside;
    const view0 = flat ? turnsStatus({...st, front: prev.front, line: prev.line}, {now, plan, selfId, live: true}).view : null;
    const gate = startGate(view0, {chainIds: st.myChain.map(c => c.id), selfId});
    if (sampleT !== null && sampleT !== undefined) {
        st.run = draftRun(prev.run, {t: sampleT, ok: !!gate && draftFront({drafts, chain: st.myChain, selfId})});
    }
    const w = plan?.riders?.find(r => r.id === selfId)?.watts;
    const target = Number.isFinite(w) ? w : null;
    const jump = gate === 'due' ? powerJump(hist, target) : gate ? sustainedJump(hist, target) : null;
    const fresh = t => !(t <= st.front.last?.at);
    // I take over: the owner I passed is the last owner (the return rule), ignored as front rider for
    // SELF_IGNORE_MS; after a wrong start the return rule gives him his turn back. My start is classified
    // like any owner change (`class`): on a skip the riders I passed over sit out until they pull, and
    // the return rule brings them back (19 Nov 2026: a rider I passed stayed in my countdown).
    const take = (kind, at) => {
        const c = classifyChange(plan, {fromId: owner, toId: selfId, presentIds: avail(st), out: st.out});
        for (const id of c.skipped) {
            st.out[id] = true;
        }
        st.prev = owner == null ? null : {id: owner, since: st.front.since, skipped: c.skipped};
        st.front = {...st.front, puller: selfId, since: at, pending: null, last: {kind, at},
                    ignore: owner == null ? null : {id: owner, at: now}};
        st.change = {kind: 'self', class: c.kind, from: owner, to: selfId};
    };
    if (st.front.pending && owner === selfId) {
        st.front = {...st.front, pending: null};    // the owner by the rules below meanwhile
    } else if (!st.front.pending && jump !== null) {
        if (fresh(jump)) {
            st.front = {...st.front, pending: {id: selfId, at: jump}};
        }
    } else if (!st.front.pending && gate && st.run.n >= DRAFT_RUN_N && fresh(st.run.at)) {
        take('draftStart', st.run.at);
    }
    const pend = st.front.pending;
    if (pend && flat && startConfirmed({drafts, chain: st.myChain, selfId, frontId: frontOf(st.myChain, riderIds)})) {
        take('start', pend.at);
    } else if (pend && now - pend.at >= CONFIRM_MS) {
        st.front = {...st.front, pending: null, last: {kind: 'revert', at: now}};
    }
    // 7. The climb display (climbdisplay.mjs), only on a real hill. The return rule (step 8): the last owner
    // back in front before the new owner is clear, counted from the new owner's start. Not in a line of two
    // (the last owner is the plan's next there: a normal change).
    const returning = !!st.prev && f === st.prev.id && line0.length !== 2 &&
        st.fr.since - st.front.since < clearMs(plan, owner);
    const real = st.hill.mode === 'pause';
    const late = endPhase(entry, {now, startAt: st.startAt ?? st.rolledAt});
    const rate = hillEnd && real ? changeRate(st, plan, {now, startAt: st.startAt ?? st.rolledAt}) : null;
    Object.assign(st, climbStep(st, {now, plan, f, holds: held >= NEXT_HOLD_MS, held, clearNeed: clearMs(plan, f),
                                     owner, isNext, returning, real, late, presentIds: avail(st), hillEnd, rate}));
    // 8. Owner rules (not during the climb display, nor right after my own start). The power filter (switchable, off):
    // the plan's next is decided once per front stint at FILTER_AT_MS, and a soft next (softNext) waits OTHER_HOLD_MS.
    // The change signals (`signals`, spec docs/superpowers/specs/2026-11-26-paceline-change-signals-design.md), off the
    // real hill, for a front rider who is not the first owner nor the last one back: after NEXT_HOLD_MS he owns once the
    // signals agree (signals.mjs changeSignals: s1 and s4 and (s2 or s3), user, 27 Nov 2026); computable but never ok,
    // after the fallback (fallbackMs, SIG_FALLBACK_MS, for the plan's next, OTHER_HOLD_MS else); not computable, today's
    // rule. st.wait: why he waits; st.go: how he took over (the change's `via`, 2 Dec 2026). Why (26 Nov 2026): a rider
    // beside the puller, still in his draft, became owner after 3 s (20 s off plan) though nothing changed hands; a later
    // change costs the countdown nothing (clock from st.fr.since).
    if (!st.disp && !st.change && !st.hill.hold && !st.hill.stay) {
        const useFilter = filter && !signals;
        const stint = x => x?.id === f && x.since === st.fr.since;
        if (useFilter && owner != null && isNext(f) && held >= FILTER_AT_MS && !stint(st.soft)) {
            st.soft = {id: f, since: st.fr.since, v: softNext(sensors, plan, f, owner, now)};
        }
        const nextHold = !useFilter ? NEXT_HOLD_MS : stint(st.soft) && st.soft.v ? OTHER_HOLD_MS : FILTER_AT_MS;
        // Whether the front rider f (not the owner) takes over now; with change.CHG_ON 1 the account decides (st.chg).
        const takes = () => {
            if (!signals || real) {
                st.go = 'rule';
                return held >= (isNext(f) ? nextHold : OTHER_HOLD_MS);
            }
            if (held < NEXT_HOLD_MS) {
                return false;
            }
            const opts = signals === true ? {} : signals, sigHist = freshHistory(sensors, {now});
            const sg = changeSignals(sigHist, {now, from: owner, to: f, fromSince: st.front.since, opts, params: P.signals});
            const planWatts = plan?.riders?.find(r => r.id === f)?.watts;
            const acc = (P.change?.CHG_ON ?? CHG_ON) !== 1 ? null : scoreTakes(st.chg, {hist: sigHist, now, plan, from: owner,
                to: f, since: st.fr.since, sig: sg, planWatts, presentIds: avail(st), out: st.out, params: P.change});
            const go = acc ? acc.go : sg.computable ?
                sg.ok || held >= (isNext(f) ? opts.fallbackMs ?? P.signals?.SIG_FALLBACK_MS ?? SIG_FALLBACK_MS : OTHER_HOLD_MS) :
                held >= (isNext(f) ? NEXT_HOLD_MS : OTHER_HOLD_MS);
            st.go = !go ? null : acc ? 'score' : !sg.computable ? 'nodata' : sg.ok ? 'signals' : 'fallback';
            Object.assign(st, acc && {chg: acc.chg});
            // obs: the change's watts and speed, observed only (changeObs; user, 26 Nov 2026: "nur zum beobachten").
            st.wait = go ? null : {id: f, on: sg.on, obs: changeObs(sigHist, {now, from: owner, to: f, planWatts, params: P.signals}), ...acc?.wait};
            return go;
        };
        if (owner == null) {
            if (held >= NEXT_HOLD_MS) {
                st.front = {...st.front, puller: f, since: st.fr.since};
                st.change = {kind: 'first', from: null, to: f};
            }
        } else if (returning && held >= NEXT_HOLD_MS) {
            // The return: the last owner took the front back (held 3 s) before the new one was clear. The change
            // is taken back, with the riders it set out, and his clock goes on from his old since. One way: no
            // last owner afterwards (if the new one takes the front again, that is a normal change).
            for (const id of st.prev.skipped) {
                delete st.out[id];
            }
            st.front = {...st.front, puller: st.prev.id, since: st.prev.since};
            st.change = {kind: 'return', from: owner, to: st.prev.id};
            st.prev = null;
        } else if (f != null && f !== owner && takes()) {
            const {kind, skipped} = classifyChange(plan, {fromId: owner, toId: f, presentIds: avail(st), out: st.out});
            for (const id of skipped) {
                if (id !== selfId) {
                    st.out[id] = true;
                }
            }
            st.prev = {id: owner, since: st.front.since, skipped};
            st.front = {...st.front, puller: f, since: st.fr.since};
            st.change = {kind, from: owner, to: f, via: st.go ?? null};
        }
    }
    // 9. After a display's end, the next owner changes (not a return): a back change within two makes
    // the next end in the end phase wait for the expected change (`careful`), two others undo that.
    const kind = st.change?.kind;
    if (st.check && kind && kind !== 'climb' && kind !== 'return') {
        const check = {n: st.check.n + 1, bad: st.check.bad || kind === 'back'};
        const settled = check.n >= 2 || check.bad;
        if (settled && late) {
            st.careful = check.bad;
        }
        st.check = settled ? null : check;
    }
    return done(st, prev, plan, selfId, P.own);
}


const viewOf = (st, front, {now, plan, selfId}) => rotationView(plan, {selfId, chainIds: st.line, front, now, eff: null, ownS: st.ownExp ?? null,
    wheelId: planWheel(plan, {selfId, pullerId: front.puller, presentIds: st.line})});

// The view and why there is none (dashReason; 'nofront' before an owner). Never 'chaos'. The
// countdown is the fixed rule (eff null) on the owner, his clock and the line. The climb display
// is 'climb'/'descent' (▲/▼) only on the hill; after it, until its end, the quiet 'regroup' (user,
// 23 Nov 2026: "▲ goes at the end of the climb"). `provisional` (on in the mod since 26 Nov 2026,
// user: "5min Stille bei 30min Rennen ist viel"; goal: back to normal fast after a climb): in 'regroup'
// with a clear puller, his view as if he were the owner, marked provisional. Off: the quiet display
// until the order is confirmed (replays measure that with --no-provisional). 'outside': not in the reference group;
// 'finish' also once the team's time is set (groups.mjs). 'alone' on my own chain. `table` (the Info table): the
// reference group's rotation also while I am outside it, never 'outside' (its chain stands in for mine then).
export function turnsStatus(st, {now, plan, selfId, live, quietStart = false, provisional = true, table = false}) {
    const away = !!st.groups?.outside;
    let reason = dashReason({plan, selfId, live, finish: st.finish, climbing: !!st.disp, descent: !!st.hill?.descent,
                             chain: table && away ? st.chain : st.myChain ?? st.chain, still: !!st.still?.still,
                             starting: quietStart && startQuiet(st, now) && st.front?.puller !== selfId,
                             outside: away && !table, done: !!st.groups?.done});
    if ((reason === 'climb' || reason === 'descent') && afterHill(st)) {
        reason = 'regroup';
        const pend = st.disp.pend;
        const view = provisional && pend ? viewOf(st, {puller: pend.id, since: pend.since}, {now, plan, selfId}) : null;
        if (view) {
            return {view: {...view, provisional: true}, reason: null};
        }
    }
    if (reason) {
        return {view: null, reason};
    }
    const view = viewOf(st, st.front, {now, plan, selfId});
    return view ? {view, reason: null} : {view: null, reason: 'nofront'};
}


// The wheel cue's `pulling` (paceline.mjs): I own the turn and nobody is ahead of me in my own chain. Not the
// reference group's front rider (st.frontId): a rider off its front for less than the 30 s hold is in it (M2).
export const selfPulling = (st, {selfId, riderIds}) =>
    selfId != null && st.front.puller === selfId && frontOf(st.myChain, riderIds) === selfId;


// The state for a newly loaded plan, as carryRotation: the owner still in the plan keeps his turn and
// clock, and riders who left the plan are dropped; else it starts over, keeping the climb and the start.
// Both keep the road groups (without riders who left the plan: the finished ones here, the rest next step).
export function carryTurns(st, plan) {
    const ids = new Set((plan?.riders || []).map(r => r.id));
    const keep = id => ids.has(id);
    const groups = st.groups ? {...st.groups, finished: st.groups.finished.filter(keep)} : initialGroups();
    if (!plan || (st.front.puller != null && !ids.has(st.front.puller))) {
        return {...initialTurns(), climb: st.climb, hill: st.hill ?? initialHill(), rolledAt: st.rolledAt ?? null,
                startAt: st.startAt ?? null, fin: st.fin ?? null, groups,
                inline: st.inline ?? initialInline(), lineOn: !!st.lineOn,    // as the gap state, kept over a plan swap
                live: st.live ?? null, lead: st.lead ?? initialLead(), fronts: st.fronts ?? [],    // sensor data too
                // With a finish score the latch and the end gaps too: a server plan swap must not end a chaos finish.
                ...(st.fin ? {finish: !!st.finish, endGaps: st.endGaps ?? initialTurns().endGaps} : {})};
    }
    const ref = x => (x && keep(x.id) ? x : null);
    const prev = ref(st.prev);
    return {...st, groups, wait: ref(st.wait ?? null),
            front: {...st.front, pending: ref(st.front.pending), ignore: ref(st.front.ignore)},
            out: Object.fromEntries(Object.entries(st.out || {}).filter(([id]) => keep(id))),
            hanging: (st.hanging || []).filter(keep),
            prev: prev && {...prev, skipped: (prev.skipped || []).filter(keep)},
            seen: Object.fromEntries(Object.entries(st.seen || {}).filter(([id]) => keep(id))),
            present: (st.present || []).filter(keep),
            line: (st.line || []).filter(keep),
            disp: st.disp && {...st.disp, pend: ref(st.disp.pend)}};
}
