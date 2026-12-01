// The pair logic the gap warning (gaps.mjs) and the main chain's own line (the in-line score) share (signal
// architecture, spec docs/superpowers/specs/2026-11-28-paceline-signal-architecture-design.md: "the smoothing, hold
// and clear logic it shares with the gap warning moves into pure helper functions both call with their own
// parameters (no copy of the logic, separate states and constants)"). Moved out of gaps.mjs gapStep unchanged; why
// each rule is as it is stands in gaps.mjs's header (the hold, the clear, let go, critical, F4).
// Each caller keeps its own state and passes its own parameters `p` (gaps.mjs GAP_CORE_DEFAULTS for the warning):
//   onM, hillOnM   the smoothed gap that opens after holdMs (hillOnM on a real climb or descent)
//   offM, clearMs  below offM for clearMs: cleared
//   holdMs         the hold
//   smoothN        the median of the last smoothN gaps of the pair
//   lostM          let go from here, unless critical
//   fastSteps      F4: steps in a row at onM or more (raw) with his data fresh (ageMs) and his draft gone
//   draftW, draftN his mean draft over his last draftN samples at most draftW: the draft is gone
//   ageMs          fresh data: at most this old
//   goneM          the group: riders linked by steps of at most this
// The core never reads the gap warning: no import of gaps.mjs (the main chain must not read a side module).
// Pure logic (no DOM, no Sauce imports).
import {stepRows, stepSeries} from './sensors.mjs';

export const GAP_GONE_M = 300;    // the group (gapGroup); the gap warning's, shared with the line

const KEYS = ['onM', 'hillOnM', 'offM', 'holdMs', 'clearMs', 'smoothN', 'lostM', 'fastSteps', 'draftW', 'draftN',
              'ageMs', 'goneM'];


export function initialCore() {
    return {riders: {}, frontId: null};
}


function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    return s[(s.length - 1) >> 1];
}


// The mean of a rider's samples (the current one included), NaN with none.
export function mean(xs) {
    return xs?.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}


// A rider's row (sensors.mjs stepRows) is fresh: there, and its data at most ageMs old (no age: fresh).
export function fresh(r, ageMs) {
    return !!r && (r.age ?? 0) <= ageMs;
}


// positions: [{id, x}] of the plan riders, front first (larger x = further ahead). The riders
// linked to me by steps of at most goneM (to the front rider's group when I am not among them).
export function gapGroup(positions, selfId, goneM = GAP_GONE_M) {
    const ps = positions || [];
    if (!ps.length) {
        return [];
    }
    const i = Math.max(0, ps.findIndex(p => p.id === selfId));
    let a = i;
    while (a > 0 && ps[a - 1].x - ps[a].x <= goneM) {
        a--;
    }
    let b = i;
    while (b < ps.length - 1 && ps[b].x - ps[b + 1].x <= goneM) {
        b++;
    }
    return ps.slice(a, b + 1);
}


// One step of the pairs of the group (gapGroup), front first: per rider behind the front rider
// {hist (the pair's last gaps, smoothN), m (their median), g (the raw gap), t (now), above (since when m is at
//  onM or more, hillOnM on a hill), below (since when m is under offM), open (held, F4, not yet cleared, not let
//  go), fast (F4's steps in a row), lost (let go), critical (fewer than `needed` with the front ahead of the
//  gap), at (his place in the group), ahead (the rider ahead), behind (who the gap cuts off: everyone behind it
//  in the group but the riders let go), same (the rider ahead is the one of the step before), draftGone (his mean
//  draft over draftN at most draftW, this step)} and frontId. active false: the initial state (everything forgotten).
// A pair that changes (the rider ahead is another one) starts its history and F4's count over. sensors: the store
// stepped at this `now` (sensors.mjs), for F4 (stepRows' age, stepSeries' drafts); without it F4 never fires.
// needed: the riders the team must bring over the line (no default: pass it; without it no gap is critical, as
// gapStep had it). A parameter missing from `p` is an error.
export function coreStep(prev, {now, positions, selfId, active, hill = false, needed, sensors = null, p}) {
    for (const k of KEYS) {
        if (!Number.isFinite(p?.[k])) {
            throw new Error(`coreStep: parameter ${k} missing`);
        }
    }
    if (!active) {
        return initialCore();
    }
    const rows = stepRows(sensors, now);
    const group = gapGroup(positions, selfId, p.goneM);
    const onM = hill ? p.hillOnM : p.onM;
    const riders = {};
    let firstBreak = null;    // the first rider (from the front) behind a gap: the front group ends there
    for (let i = 1; i < group.length; i++) {
        const id = group[i].id;
        const aheadId = group[i - 1].id;
        const q = prev.riders[id] ?? {hist: [], above: null, below: null, open: false, lost: false};
        // Smoothed per pair: when the rider ahead changes (riders swap places), the history is of
        // another gap and starts over.
        const same = q.ahead === aheadId;
        const g = group[i - 1].x - group[i].x;
        const hist = same ? [...q.hist, g].slice(-p.smoothN) : [g];
        const m = median(hist);
        const above = m >= onM ? q.above ?? now : null;
        const below = m < p.offM ? q.below ?? now : null;
        const cleared = coreCleared({below}, now, p);
        // F4 (27 Nov 2026): steps in a row at onM or more (raw) with his draft gone (fresh data).
        const draftGone = mean(stepSeries(sensors, id, 'd', p.draftN)) <= p.draftW;
        const fast = g >= onM && fresh(rows?.[id], p.ageMs) && draftGone ? (same ? q.fast ?? 0 : 0) + 1 : 0;
        let open = q.open;
        if (!open && ((above !== null && now - above >= p.holdMs) || fast >= p.fastSteps)) {
            open = true;
        } else if (open && cleared) {
            open = false;
        }
        const critical = (firstBreak ?? i) < needed;
        // Let go only while the team can spare them; once let go, they stay so until the gap closes
        // (a gap opening further ahead later does not bring them back). Riders together with one let
        // go are let go too, so they keep it when they swap places among themselves.
        const aheadLost = i > 1 && riders[group[i - 1].id].lost;
        const lost = (aheadLost && m < p.onM) || (q.lost && (m >= p.offM || aheadLost)) ||
            (!critical && m >= p.lostM);
        riders[id] = {hist, m, g, t: now, above, below, open: open && !lost, fast, lost, critical, at: i,
                      ahead: aheadId, behind: [], same, draftGone};
        if (firstBreak === null && (open || lost)) {
            firstBreak = i;
        }
    }
    // Who a gap cuts off: everyone behind it in the group except the riders already let go (they
    // are counted nowhere). No stop at the next gap, and none at a gap that has just closed (still
    // open, under offM): 22 Nov 2026, a warning named one rider for 476 s and 489 s while
    // more riders were behind the gap (a second gap further back, or a closed one, ended the list).
    for (let i = 1; i < group.length; i++) {
        riders[group[i].id].behind = group.slice(i).map(c => c.id).filter(id => !riders[id].lost);
    }
    return {riders, frontId: group.length ? group[0].id : null};
}


// Whether the pair's smoothed gap has been under offM for clearMs at `now` (a core row of that step).
export function coreCleared(r, now, p) {
    return r.below !== null && now - r.below >= p.clearMs;
}
