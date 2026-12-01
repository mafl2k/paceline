// The in-line score (signal architecture, spec docs/superpowers/specs/2026-11-28-paceline-signal-architecture-
// design.md, Goal 2.2): per rider of the reference group, still on the wheel or out of the line. The main chain's own
// line, so the turn clocks no longer read the gap warning (gaps.mjs, a side module): "hanging" in turns.mjs comes from
// here. Its first version is a full port of what the clocks read from the warning before (gaps.mjs cutOff and turns.mjs
// gapTo at 73d58d9): the pair logic of gapcore.mjs coreStep with its own parameters and its own state, the same
// numbers as the warning's full stage (the hold, F4 from the draft, let go at 50 m, never for a critical gap, the gap
// group linked up to 300 m), so the split changes nothing measurable first; the weighting comes later, on its own
// branch. Why each rule is as it is stands in gaps.mjs's header.
// The chain must not read a side module: no import of gaps.mjs here (a test walks the import closure).
// Pure logic (no DOM, no Sauce imports).
import {coreStep, initialCore} from './gapcore.mjs';

// Each starts equal to the gap warning's (gaps.mjs GAP_…, the name after LINE_).
export const LINE_ON_M = 10;          // starts equal to GAP_ON_M: out after the hold from this smoothed gap ...
export const LINE_HILL_ON_M = 15;     // starts equal to GAP_HILL_ON_M: ... on a real climb or descent
export const LINE_OFF_M = 6;          // starts equal to GAP_OFF_M
export const LINE_HOLD_MS = 5000;     // starts equal to GAP_HOLD_MS
export const LINE_CLEAR_MS = 3000;    // starts equal to GAP_CLEAR_MS
export const LINE_SMOOTH_N = 3;       // starts equal to GAP_SMOOTH_N
export const LINE_LOST_M = 50;        // starts equal to GAP_LOST_M: let go from here (riders to spare)
export const LINE_FAST_STEPS = 2;     // starts equal to GAP_FAST_STEPS: F4, the draft gone
export const LINE_DRAFT_W = 60;       // starts equal to GAP_DRAFT_W
export const LINE_DRAFT_N = 2;        // starts equal to GAP_DRAFT_N
export const LINE_AGE_MS = 2000;      // starts equal to GAP_WATCH_AGE_MS: F4 only on fresh data
export const LINE_GONE_M = 300;       // starts equal to GAP_GONE_M: the gap group
export const LINE_FINISHERS = 4;      // starts equal to GAP_FINISHERS: `needed` when the plan gives none

// The decision constants by name: the settable ones (params.mjs).
export const DEFAULTS = Object.freeze({
    LINE_ON_M, LINE_HILL_ON_M, LINE_OFF_M, LINE_HOLD_MS, LINE_CLEAR_MS, LINE_SMOOTH_N, LINE_LOST_M, LINE_FAST_STEPS,
    LINE_DRAFT_W, LINE_DRAFT_N, LINE_AGE_MS, LINE_GONE_M, LINE_FINISHERS,
});

// The line's parameters for the shared pair logic (gapcore.mjs coreStep) from the LINE_ values `o`.
const coreOf = o => ({
    onM: o.LINE_ON_M, hillOnM: o.LINE_HILL_ON_M, offM: o.LINE_OFF_M, holdMs: o.LINE_HOLD_MS, clearMs: o.LINE_CLEAR_MS,
    smoothN: o.LINE_SMOOTH_N, lostM: o.LINE_LOST_M, fastSteps: o.LINE_FAST_STEPS, draftW: o.LINE_DRAFT_W,
    draftN: o.LINE_DRAFT_N, ageMs: o.LINE_AGE_MS, goneM: o.LINE_GONE_M,
});
export const LINE_CORE = Object.freeze(coreOf(DEFAULTS));


export function initialInline() {
    return initialCore();
}


// One step: gapcore.mjs coreStep with LINE_CORE on its own state (no state yet: the initial one). positions: [{id, x}]
// of the plan riders, front first; active false (inlineGate) forgets everything; hill: a real climb or descent;
// needed: the riders the team must bring over the line (default LINE_FINISHERS); sensors: the store stepped at this
// `now` (sensors.mjs), for F4. `params`: LINE_ values of this run over DEFAULTS (params.mjs; null = the defaults).
export function inlineStep(prev, {now, positions, selfId, active, hill = false, params = null,
                                  needed = params?.LINE_FINISHERS ?? LINE_FINISHERS, sensors = null}) {
    const p = params && Object.keys(params).length ? coreOf({...DEFAULTS, ...params}) : LINE_CORE;
    return coreStep(prev?.riders ? prev : initialInline(), {now, positions, selfId, active, hill, needed, sensors, p});
}


// Whether the line runs: gaps.mjs gapGate's `active` rule (the gap state the clocks read before was off exactly
// then), from the turn state `st` (turns.mjs: the start lock, finish mode, standing still, I am outside the reference
// group) and the window's flags: live (my data is fresh), planned (a plan is loaded), muted (outside a TTT event).
export function inlineGate(st, {live, planned, muted}) {
    return !!live && !!planned && !muted && !st.locked && !st.finish && !st.still?.still && !st.groups?.outside;
}


// Who the frontmost full (LINE_ON_M, or params.LINE_ON_M, and more, open) or let-go gap cuts off, for the turn clocks (gaps.mjs cutOff at
// 73d58d9 on the line's state): {ids (at or behind it, in the gap group's order), id (the rider right behind it),
// m (its metres, rounded)}. null when there is none, or when I am behind it myself (nobody hangs behind me then), or
// when I am not in the gap group.
export function lineCut(st, selfId, params = null) {
    const onM = params?.LINE_ON_M ?? LINE_ON_M;
    const rs = st?.riders || {};
    const myAt = rs[selfId]?.at ?? (st?.frontId === selfId ? 0 : null);
    if (myAt === null) {
        return null;
    }
    const all = Object.entries(rs).sort((a, b) => a[1].at - b[1].at);
    const first = all.find(([, r]) => (r.open && r.m >= onM) || r.lost);
    if (!first || myAt >= first[1].at) {
        return null;
    }
    return {ids: all.filter(([, r]) => r.at >= first[1].at).map(([id]) => id), id: first[0],
            m: Math.round(first[1].m)};
}


// The largest smoothed gap between me and rider `id` behind me on the line's state (turns.mjs gapTo at 73d58d9): the
// gap that cut him off and any after it. 0 without a state (the line off: my chain decides) and for its front rider;
// Infinity while the state does not have him (no position this step).
export function lineGapTo(st, selfId, id) {
    const rs = st?.riders;
    if (!st?.frontId || id === st.frontId) {
        return 0;
    }
    if (!rs[id]) {
        return Infinity;
    }
    const myAt = rs[selfId]?.at ?? 0;
    return Math.max(0, ...Object.values(rs).filter(r => r.at > myAt && r.at <= rs[id].at).map(r => r.m));
}


// Whether the line's state has an open pair of at least minM metres (smoothed) in its gap group, also when I am behind
// it: the climb display's ▲ gap trigger with CLIMB_GAP_M (climbdisplay.mjs). keep(id, r): the caller's own conditions
// on the row (the climb display's: a rider of its line behind the gap, the rider ahead of it in the line or present).
export function lineOpenGap(st, minM, keep = () => true) {
    return Object.entries(st?.riders || {}).some(([id, r]) => r.open && r.m >= minM && keep(id, r));
}
