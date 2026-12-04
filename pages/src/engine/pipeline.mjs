// The engine pipeline (spec docs/superpowers/specs/2026-11-28-paceline-analyser-design.md, "Part 0: one shared engine
// pipeline"). Why (user, 28 Nov 2026: "without needing to create fake engines"): the mod (paceline.mjs) and the replay
// runner (tools/race-ref) each wired the engine's steps by hand, so the runner could drift from what the mod does. This
// module is the one step both call instead (paceline.mjs rotate() and the runner's pipeline stepper, race-ref
// engines.mjs; an older checkout without this file keeps the runner's hand adapter). It is paceline.mjs rotate() at
// 847ad81 as a pure function over one state object
// (the frozen copy tests/fixtures/before/rotate.mjs is its reference; tests/pipeline.test.mjs checks them equal after
// every update of the demo).
// The order (signal architecture, docs/superpowers/specs/2026-11-28-paceline-signal-architecture-design.md, "Step order
// in the mod"): sensors → the turn clocks (the main chain: road groups, the in-line score, the change, the clocks) →
// the gap warning → the wheel cue. The clocks read this step's sensors and never the gap state; the gap warning and
// the cue are side modules and feed nothing back into the clocks (one-way data flow, pinned in the tests).
// Pure logic (no DOM, no storage, no clock of its own: `now` comes in).
import {selfLive, wheelOf, initialRotation, carryRotation, alignedPositions} from './rotation.mjs';
import {initialTurns, turnsStep, carryTurns, selfPulling} from './turns.mjs';
import {GAP_FINISHERS, initialGaps, gapStep, gapGate, cutBehind} from './gaps.mjs';
import {initialSensors, sensorsStep, stampPull, sampleOwn, consumeOwn, ownPower} from './sensors.mjs';
import {initialCue, cueStep, dropWheel, freshIds} from './wheelcue.mjs';
import {POWER_KEEP_MS} from './display.mjs';
import {resolveParams} from './params.mjs';


// A marker for tools (race-ref): this pipeline reads the engine settings (`params` of pipelineStep). A checkout between
// params.mjs and the wiring would accept a tree and run the defaults; the tools refuse it unless it has this.
export const PIPELINE_PARAMS = 1;


// rot: the turn clocks (turns.mjs, what the windows show); gaps: the gap warning (gaps.mjs); sensors: the samples every
// part takes its view of (sensors.mjs); cue: the wheel to drop in behind (wheelcue.mjs); shadow: the old core
// (rotation.mjs), a silent shadow recorded in det.old only, and shadowOk whether its last step ran; self: the last
// step's own pull event (turnsStep's `self`, for the recorder); shadowError: the shadow's error of the last step, else
// null (for the caller to log once); sideError: the gap warning's or the wheel cue's error of the last step, else null
// (the mod logs it once, the runner throws it).
export function initialPipeline() {
    return {rot: initialTurns(), gaps: initialGaps(), sensors: initialSensors(), cue: initialCue(),
            shadow: initialRotation(), shadowOk: true, shadowError: null, sideError: null, self: null};
}


// My own power for the next step, on every nearby update (the mod's samplePower: sampleOwn): one sample per new world
// time of my row, the old ones start over after `keepMs` without one (POWER_KEEP_MS in the mod). The caller keeps its
// own once-per-new-worldTime check (it also feeds the power bar there). Returns `p` itself when nothing changes.
export function pipelineSample(p, nearby, now, {keepMs = POWER_KEEP_MS} = {}) {
    const sensors = sampleOwn(p.sensors, nearby, now, {keepMs});
    return sensors === p.sensors ? p : {...p, sensors};
}


// A plan swap mid-ride (server upload, paceline.mjs loadPlan when the plan's sig changes): the puller's clock carries
// over when he is still a rider (carryTurns), and the shadow's tracking with it (carryRotation).
export function pipelinePlan(p, plan) {
    return {...p, rot: carryTurns(p.rot, plan), shadow: carryRotation(p.shadow, plan)};
}


// One engine step (paceline.mjs rotate()). Inputs: `nearby` the list as the mod takes it (currentNearby: [] once
// Zwift's data is older than MAX_AGE_MS), `riderIds` a Set of the plan riders' ids (no bench), `selfId` a string or
// null (no self id yet), `grade` my grade in percent or null, `terrain` the climb index here (paceline.mjs terrainHere)
// or undefined, `muted` outside a TTT event with the TTT-only option on.
// - `ownKeepMs` null: my own power was fed by pipelineSample (the mod), so the sensors leave it alone and it is
//   consumed after the step; a number: it is fed inside this step with that keep time (the runner, race-ref KEEP_MS
//   10 s, once a step) and not consumed here (sensorsStep consumes the last step's sample before it feeds).
// - `turnOpts`: spread into turnsStep, before `params` (filter, signals, terrainMode, hillEnd, finishRule,
//   finishOpts); the mod's demo passes {finishRule: 'fixed'} (its pulls are faked faster than its plan, a false chaos
//   signal for the score).
// - `shadowStep`: null (no old core) or `(shadow, inputs) → {state}` (the mod passes rotation.mjs rotationStep), with
//   the same inputs and my own power as the clocks; it never stops the step: on a throw the shadow is kept, shadowOk
//   is false and the error is returned as shadowError for the caller to log once.
// - `withCue`: whether the wheel cue steps (the mod: true; the runner has no windows: false, the cue passed on).
// - `params`: the engine settings tree (params.mjs, e.g. {gaps: {GAP_ON_M: 12}}; null = the defaults, which the mod
//   always runs): checked here, a bad tree throws from the step. The clocks get their seven parts (line, signals,
//   groups, terrain, finish, own, change), after turnOpts so turnOpts can never replace them; the gap warning its
//   `gaps` part and its GAP_FINISHERS as `needed` when the plan gives none. The cue reads no setting (cutBehind has no
//   threshold).
// The gap warning and the wheel cue are side modules: a throw in either keeps its state of the last step (p.gaps,
// p.cue) and stops nothing else (the clocks, the sensors and `self` are this step's, as the mod's tick had them at
// 847ad81); the first error comes back as sideError.
// Returns a new object; `p` is not changed.
export function pipelineStep(p, {now, plan, riderIds, selfId, nearby, grade, terrain, muted = false, turnOpts = {},
                                 ownKeepMs = null, shadowStep = null, withCue = false, params = null}) {
    const R = resolveParams(params);
    const list = nearby;
    const positions = alignedPositions(list, riderIds);
    // The sensors once a step, before both cores, with the same list and `now`: the change signals and my own power
    // read this step's rows.
    let sensors = ownKeepMs === null ?
        sensorsStep(p.sensors, {now, nearby: list, positions, riderIds, selfId, feedOwn: false}) :
        sensorsStep(p.sensors, {now, nearby: list, positions, riderIds, selfId, ownKeepMs});
    const inputs = {now, plan, riderIds, selfId, nearby: list, grade, terrain};
    let {shadow, shadowOk} = p;
    let shadowError = null;
    if (shadowStep) {
        try {
            shadow = shadowStep(shadow, {...inputs, ...ownPower(sensors)}).state;
            shadowOk = true;
        } catch (e) {
            shadow = p.shadow;
            shadowOk = false;
            shadowError = e;
        }
    }
    // The main chain. muted and the plan gate the in-line score as they gate the gap warning.
    const {state: rot, self} = turnsStep(p.rot, {...inputs, sensors, muted, planned: !!plan, ...turnOpts,
                                                 params: turnParts(R)});
    // The current puller, for the gap warning's making-room and being-passed filters; my sample is used.
    sensors = stampPull(sensors, rot.front.puller ?? null, now);
    if (ownKeepMs === null) {
        sensors = consumeOwn(sensors);
    }
    const live = selfId !== null && selfLive(list, selfId);
    let gaps = p.gaps;
    let sideError = null;
    try {
        gaps = gapStep(p.gaps, {
            now, selfId,
            positions: positions.filter(q => riderIds.has(q.id)),
            // active, quiet and onlyCritical (gaps.mjs gapGate): inactive in the start lock, the finish mode, standing
            // still, outside the event and while I am outside the reference group; quiet in the sprint and once the
            // team's time is set; only critical gaps in the last 2 km.
            ...gapGate(rot, {live, planned: !!plan, muted}),
            hill: rot.hill?.mode === 'pause',
            // The riders the team must bring over the line: the plan's, else the run's GAP_FINISHERS (WTRL's and
            // ZRL's 4).
            needed: plan?.minimumFinishers > 0 ? plan.minimumFinishers : (R.gaps.GAP_FINISHERS ?? GAP_FINISHERS),
            params: R.gaps,
            // Speed, power, draft and data age of the plan riders and me (this step's), their series and the pullers.
            sensors,
        });
    } catch (e) {
        gaps = p.gaps;
        sideError = e;
    }
    let cue = p.cue;
    if (withCue) {
        // The wheel cue: at the start, and when my wheel changes (user, 15 Nov 2026; wheelcue.mjs). My pull ends for
        // the cue as soon as someone is ahead of me in my own chain. The wheel is read from this step's clocks and gap
        // warning and the cue before its step, as rotate() did.
        try {
            const pulling = selfPulling(rot, {selfId, riderIds});
            cue = cueStep(p.cue, {
                now, startAt: rot.startAt ?? null, startPuller: selfId !== null && rot.front.puller === selfId,
                // Not while I am outside the reference group (road groups spec 2026-11-27, Goal 5: only the gap there).
                active: live && !!plan && !muted && !rot.finish && !rot.still?.still && rot.hill?.mode !== 'pause' &&
                    !rot.groups?.outside,
                pulling, wheelId: cueWheel({rot, gaps, cue: p.cue}, {plan, selfId, now})?.id ?? null,
                obsId: selfId === null ? null : wheelOf(rot.myChain, selfId)});    // my wheel on the road, in my chain
        } catch (e) {
            cue = p.cue;
            sideError ??= e;
        }
    }
    return {rot, gaps, sensors, cue, shadow, shadowOk, shadowError, sideError, self};
}


// turnsStep's `params` of a resolved tree: its seven parts, one object per tree (resolveParams is memoised, so a run
// passing the same tree every step gets the same object).
const turnPartsOf = new WeakMap();
function turnParts(R) {
    let parts = turnPartsOf.get(R);
    if (!parts) {
        parts = Object.freeze({line: R.line, signals: R.signals, groups: R.groups, terrain: R.terrain, finish: R.finish,
                               own: R.own, change: R.change});
        turnPartsOf.set(R, parts);
    }
    return parts;
}


// The riders with my group: the line (the reference group's riders, and its ghosts missing for less than 30 s,
// turns.mjs st.present; the cue and the wheel run only while I am in it), the puller, not cut off behind an open
// gap behind me. A rider sitting out (skipped at the front) or hanging behind a gap is out of the rotation, so he
// is not the wheel I drop in behind.
export function groupIds(p, selfId) {
    const cut = cutBehind(p.gaps, selfId);
    return [...p.rot.line, p.rot.front.puller].filter(id => id != null && !cut.has(id));
}


// The riders with my group for the cue: seen in my chain within CUE_FRESH_MS and in the line (not sitting out nor
// hanging, turns.mjs), the puller, not cut off behind an open gap behind me.
export function cueGroupIds(p, selfId, now) {
    const cut = cutBehind(p.gaps, selfId);
    const line = new Set(p.rot.line);
    return [...freshIds(p.rot.seen, now).filter(id => line.has(id)), p.rot.front.puller]
        .filter(id => id != null && !cut.has(id));
}


// The wheel for the cue. At the start the line (the reference group, who was in the pen), later only those in my
// chain within CUE_FRESH_MS, so a dropped rider stops being my wheel within seconds instead of the up to 30 s the
// reference group keeps him. null without a self id or a plan.
export function cueWheel(p, {plan, selfId, now}) {
    if (selfId === null || !plan) {
        return null;
    }
    return dropWheel(plan, {selfId, presentIds: p.cue.kind === 'start' ? groupIds(p, selfId) :
        cueGroupIds(p, selfId, now)});
}
