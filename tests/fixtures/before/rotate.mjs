// FROZEN REFERENCE (do not edit): frozen copy of paceline.mjs rotate() at 847ad81; never edit, it is the reference of
// tests/pipeline.test.mjs. Copied from pages/src/paceline.mjs at commit 847ad81 (next, 28 Nov 2026): rotate(), the
// sensors part of samplePower() (sampleOwn with POWER_KEEP_MS), cueWheel, cueGroupIds, groupIds and the plan carry of
// loadPlan(). The engine pipeline (pages/src/engine/pipeline.mjs) must step exactly as this did. The live mod may
// change; this copy must not.
// Changes from the original: the mod's globals (rot, shadow, shadowOk, gaps, sensors, cue, stepOut.self) are one
// state object passed in and returned (a new object each time); the mod's inputs (currentNearby(now), terrainHere(),
// muted(), demoKind) are arguments (nearby, terrain, muted, demo); the shadow's one-time console.error is left out
// (only shadowOk is kept); samplePower's own once-per-new-worldTime gate is left out (sampleOwn checks the same world
// time on its own, sensors.mjs ownFeed), and so are its band, grade and distance lines (they keep nothing of this
// state); loadPlan's `sig !== planSig` check is the caller's (beforePlan is the carry it guards).
import {selfLive, wheelOf, initialRotation, rotationStep, carryRotation, alignedPositions}
    from '../../../pages/src/engine/rotation.mjs';
import {initialTurns, turnsStep, carryTurns, selfPulling} from '../../../pages/src/engine/turns.mjs';
import {GAP_FINISHERS, initialGaps, gapStep, gapGate, cutBehind} from '../../../pages/src/engine/gaps.mjs';
import {initialSensors, sensorsStep, stampPull, sampleOwn, consumeOwn, ownPower}
    from '../../../pages/src/engine/sensors.mjs';
import {initialCue, cueStep, dropWheel, freshIds} from '../../../pages/src/engine/wheelcue.mjs';
import {POWER_KEEP_MS} from '../../../pages/src/engine/display.mjs';


// The module variables of paceline.mjs at their start (and after syncDemo).
export function beforeInitial() {
    return {rot: initialTurns(), gaps: initialGaps(), sensors: initialSensors(), cue: initialCue(),
            shadow: initialRotation(), shadowOk: true, self: null};
}


// samplePower(list, now), its sensors line.
export function beforeSample(s, list, now) {
    return {...s, sensors: sampleOwn(s.sensors, list, now, {keepMs: POWER_KEEP_MS})};
}


// loadPlan(), when the plan's sig changed.
export function beforePlan(s, plan) {
    return {...s, rot: carryTurns(s.rot, plan), shadow: carryRotation(s.shadow, plan)};
}


// rotate(now). `nearby` is currentNearby(now), `terrain` terrainHere(), `muted` muted(), `demo` !!demoKind.
export function beforeStep(s0, {now, plan, riderIds, selfId, nearby, grade, terrain, muted, demo}) {
    let {rot, shadow, shadowOk, gaps, sensors, cue} = s0;
    const list = nearby;
    const here = terrain;
    const positions = alignedPositions(list, riderIds);
    sensors = sensorsStep(sensors, {now, nearby: list, positions, riderIds, selfId, feedOwn: false});
    const inputs = {now, plan, riderIds, selfId, nearby: list, grade, terrain: here};
    try {
        shadow = rotationStep(shadow, {...inputs, ...ownPower(sensors)}).state;
        shadowOk = true;
    } catch (e) {
        shadowOk = false;
    }
    const {state, self} = turnsStep(rot, {...inputs, sensors, muted, planned: !!plan,
                                          ...(demo ? {finishRule: 'fixed'} : {})});
    rot = state;
    sensors = consumeOwn(stampPull(sensors, rot.front.puller ?? null, now));
    const live = selfId !== null && selfLive(list, selfId);
    gaps = gapStep(gaps, {
        now, selfId,
        positions: positions.filter(p => riderIds.has(p.id)),
        ...gapGate(rot, {live, planned: !!plan, muted}),
        hill: rot.hill?.mode === 'pause',
        needed: plan?.minimumFinishers > 0 ? plan.minimumFinishers : GAP_FINISHERS,
        sensors,
    });
    const pulling = selfPulling(rot, {selfId, riderIds});
    // cueWheel reads this step's rot and gaps and the cue before its step, as in rotate().
    const mid = {rot, gaps, cue};
    cue = cueStep(cue, {
        now, startAt: rot.startAt ?? null, startPuller: selfId !== null && rot.front.puller === selfId,
        active: live && !!plan && !muted && !rot.finish && !rot.still?.still && rot.hill?.mode !== 'pause' &&
            !rot.groups?.outside,
        pulling, wheelId: beforeCueWheel(mid, {plan, selfId, now})?.id ?? null,
        obsId: selfId === null ? null : wheelOf(rot.myChain, selfId)});
    return {rot, gaps, sensors, cue, shadow, shadowOk, self};
}


// cueWheel(now).
export function beforeCueWheel(s, {plan, selfId, now}) {
    if (selfId === null || !plan) {
        return null;
    }
    return dropWheel(plan, {selfId, presentIds: s.cue.kind === 'start' ? beforeGroupIds(s, selfId) :
        beforeCueGroupIds(s, selfId, now)});
}


// cueGroupIds(now).
export function beforeCueGroupIds(s, selfId, now) {
    const cut = cutBehind(s.gaps, selfId);
    const line = new Set(s.rot.line);
    return [...freshIds(s.rot.seen, now).filter(id => line.has(id)), s.rot.front.puller]
        .filter(id => id != null && !cut.has(id));
}


// groupIds().
export function beforeGroupIds(s, selfId) {
    const cut = cutBehind(s.gaps, selfId);
    return [...s.rot.line, s.rot.front.puller].filter(id => id != null && !cut.has(id));
}
