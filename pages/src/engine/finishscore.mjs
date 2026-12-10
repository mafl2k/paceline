// Evidence for the finish (spec docs/superpowers/specs/2026-11-27-paceline-finish-rule-design.md, plan
// 2026-11-27-paceline-finish-rule.md, Task 1). Until now the finish mode started at a fixed distance
// (500 m to the line). A fixed distance is wrong both ways: an orderly team rides its plan to the line,
// a team in chaos needs the finish mode far earlier. This module decides from signals and the remaining
// distance. Pure functions, so they can be tested with node --test and replayed; turns.mjs (Task 2)
// latches the result and does the end-gap work.
// User decisions (27 Nov 2026): "Die starren 500m fallen weg. Stattdessen wenn Chaos am Ende" and "eher
// über Signale als feste Regel": evidence, not a fixed rule. "Lückenwarnung <4 Signal. Das ist im
// zielsprint egal, bei 2km aber wichtig" and "Lücke >4 egal": inside GAP_END_M only critical gaps are
// worth a warning (onlyCritical). "linie ok oder chaos": the finish is binary, an orderly line runs the
// countdown to the line ('line' at remaining <= 0, or when Sauce drops the event distance just before it),
// chaos starts the finish early ('chaos').
// "Sprint-Zeichen eventuell durchschnitt der gruppe": the group's mean power / plan watts is observed
// (det.obs) and, SPRINT_HOLD_S samples in a row at SPRINT_FRAC or more, gives the power part of the sprint
// sign; it is not counted into the score.
// Evidence, as in terrainlive.mjs: one step per new 1 Hz sampleT, +e when there is a chaos signal (e is
// the weighted sum, see finishScoreStep), -1 when there is none, clamped to 0..FIN_MAX. A fast change
// rate is a state (it counts at every sample it lasts); an off-plan change and a rider leaving the reference group
// are one-off impulses (they count once, at their sample; controller ruling 27 Nov 2026 after the first
// review: as 30-sample states one spare rider dropping 1.5 km out always started the finish). The finish
// is on when the score has reached the evidence needed for the distance left: the closer the line, the
// less is needed (need = FIN_SCORE x remaining / FIN_REF_M). The score itself only decays by calm; the
// finish latch in turns.mjs keeps it on afterwards.
// The values (user, 27 Nov 2026, after the value grid of 54 sets over 8 races: "Recommended (1 km)"):
// FIN_FAR_M 1000, every other constant as it was. On the grid that set got the hidden countdown seconds
// wrong/right 21/144 (the old 500 m: 0/121), no chaos finish before 400 m on an orderly end, the finish at the
// line on F12 and F22, at 320 m on T12, 182 m on H12, 885-946 m on the chaotic ends, and no non-critical gap
// warning in the last 2 km.
// Missing input = indicator off; the score is 0 while the distance is unknown or beyond FIN_FAR_M, so a
// route ride or an older recording without an event distance never starts the finish from here.
import {RATE_MAX} from './climbdisplay.mjs';
import {stepSeries} from './sensors.mjs';

export const FIN_SCORE = 10;                // the evidence needed at FIN_REF_M to the line ...
export const FIN_MAX = FIN_SCORE + 20;      // ... and the score never goes higher. + 20 lets every value set of the grid
                                            // reach need = 2 x FIN_SCORE at 2 km (+ 10 kept FIN_SCORE 15 below 28.5 at 1.9 km)
export const FIN_REF_M = 1000;              // need = FIN_SCORE x remaining / FIN_REF_M: 10 at 1 km, 5 at 500 m, 15 at 1.5 km
export const FIN_FAR_M = 1000;              // beyond this (or unknown) the score is 0: chaos counts in the last km only
// The user's 2 km for the gaps (27 Nov 2026: "bei 2km aber wichtig"): inside it only critical gaps warn, and the
// sprint sign counts. Its own constant, so a replay can move FIN_FAR_M without moving the gaps' range.
export const GAP_END_M = 2000;
// Sauce drops my event 5-11 m before the line (12 Nov 2026 races: the subgroup ends, remainingType goes 'route'),
// so remaining <= 0 never comes there. The event distance gone after its last value was within this is the line.
export const FIN_LINE_M = 30;
export const W_RATE = 1;                    // weights of the three signals: the fast rate counts per sample while it lasts ...
export const W_OFF = 4;                     // ... an off-plan change, and a plan rider leaving the reference group, once
export const W_DROP = 4;
export const SPRINT_FRAC = 1.5;             // the group's mean power / plan watts that signals a sprint ...
export const SPRINT_HOLD_S = 3;             // ... in each of this many samples in a row

export const DEFAULTS = Object.freeze({FIN_SCORE, FIN_MAX, FIN_REF_M, FIN_FAR_M, GAP_END_M, FIN_LINE_M, W_RATE, W_OFF, W_DROP,
                                      RATE_MAX, SPRINT_FRAC, SPRINT_HOLD_S});
// The names opts may override (turnsStep's finishOpts, the score CLI's --finish-opts).
export const FINISH_OPT_KEYS = Object.keys(DEFAULTS);
// The constants with the overrides of `opts` (an override of undefined means the default).
function optsOf(opts) {
    return {...DEFAULTS, ...Object.fromEntries(Object.entries(opts || {}).filter(([, v]) => v !== undefined))};
}

// How far out a latched finish (and the sprint) survives an event distance (beyond: another race): the larger of
// FIN_FAR_M (how far out a chaos finish can start) and GAP_END_M (a sprint sign there; 2000 m by default), with
// the overrides of `opts`.
export function finishFarM(opts) {
    const o = optsOf(opts);
    return Math.max(o.FIN_FAR_M, o.GAP_END_M);
}
// Fresh objects each time: states are stored and recorded, so none may share one.
const quiet = () => ({
    on: false, why: null, need: null, onlyCritical: false, sprintSign: false,
    det: {why: null, score: 0, need: null, ind: [false, 0, 0], obs: null},
});


// The sprint latch is not here: it lives in turns.mjs with the finish latch, so this state only keeps the
// run of high group power (`hot`).
export function initialFinishScore() {
    return {
        score: 0,                           // evidence of a chaotic end, 0..FIN_MAX
        lastT: null,                        // the last sampleT
        hot: 0,                             // samples in a row with groupFrac >= SPRINT_FRAC
        out: quiet(),                       // the last result (without the state), for a repeated sampleT
    };
}


// A boolean counts as 0 or 1, a number as itself (at least 0), anything else (null) as 0.
function count(v) {
    return v === true ? 1 : Number.isFinite(v) && v > 0 ? v : 0;
}


// One 1 Hz sample. prev: the state of the last call. remaining: metres to the line or null. rate: the
// change rate against the plan (number or null; null counts as off). offPlan, dropped: the number of
// off-plan changes / of plan riders who left the reference group at this sample (true = 1, null = 0).
// groupFrac: this sample's mean of power / plan watts over the reference group's plan riders that have a power
// sample and plan watts, or null. opts override the constants above by name (FINISH_OPT_KEYS; an override of
// undefined means the default; FIN_MAX follows a FIN_SCORE override unless it is given too). A sampleT equal to the previous
// one (or none) changes nothing and returns the previous result. Per sample
// e = W_RATE x [rate > RATE_MAX] + W_OFF x offPlan + W_DROP x dropped; the score goes up by e when e > 0
// and down by 1 when e = 0, within 0..FIN_MAX; it is 0 while the distance is unknown or beyond FIN_FAR_M.
// Returns {state, on, why: 'chaos' | 'line' | null, need, onlyCritical, sprintSign, det}: need the
// evidence the distance asks for (null: distance unknown), onlyCritical true while remaining <= GAP_END_M
// (also at <= 0), sprintSign the power part of the sprint sign (inside GAP_END_M only), det {why, score,
// need, ind: [rate on, off-plan changes, drops], obs: groupFrac} for the recording (why: this sample's).
export function finishScoreStep(prev, {sampleT, remaining, rate, offPlan, dropped, groupFrac, opts} = {}) {
    if (!Number.isFinite(sampleT) || sampleT === prev.lastT) {
        return {state: prev, ...prev.out};
    }
    const o = optsOf(opts);
    const scoreMax = opts?.FIN_MAX ?? (opts?.FIN_SCORE !== undefined ? o.FIN_SCORE + 20 : o.FIN_MAX);
    const known = Number.isFinite(remaining);
    const inside = known && remaining <= o.FIN_FAR_M;
    const near = known && remaining <= o.GAP_END_M;
    const ind = [Number.isFinite(rate) && rate > o.RATE_MAX, count(offPlan), count(dropped)];
    const e = (ind[0] ? o.W_RATE : 0) + o.W_OFF * ind[1] + o.W_DROP * ind[2];
    const score = !inside ? 0 : Math.min(scoreMax, Math.max(0, prev.score + (e > 0 ? e : -1)));
    const need = known ? o.FIN_SCORE * remaining / o.FIN_REF_M : null;
    const why = known && remaining <= 0 ? 'line' : inside && score > 0 && score >= need ? 'chaos' : null;
    const frac = Number.isFinite(groupFrac) ? groupFrac : null;
    const hot = frac !== null && frac >= o.SPRINT_FRAC ? prev.hot + 1 : 0;
    const out = {
        on: why !== null, why, need, onlyCritical: near, sprintSign: near && hot >= o.SPRINT_HOLD_S,
        det: {why, score, need, ind, obs: frac},
    };
    return {state: {score, lastT: sampleT, hot, out}, ...out};
}


// ---------- what turnsStep feeds the score with, and the end gaps (Task 2) ----------

// The metres to the line of a distance event (Sauce's top-level entry fields, as rotation.mjs finishMode
// reads them), else null: a route lap or a time-based event has no distance to the line here.
export const eventLeft = entry => (entry?.remainingType === 'event' && entry.remainingMetric === 'distance' &&
    Number.isFinite(entry.remaining) ? entry.remaining : null);

// 1 for an off-plan change (turns.mjs st.change: a back or a skip, by its kind or, for my own start, its
// class), else 0.
export const offPlanOf = c => (c && ['back', 'skip'].some(k => c.kind === k || c.class === k) ? 1 : 0);

// The plan riders who could pull before (`before`: present and not hanging) and cannot now (`now`): gone
// from the reference group or hanging behind a gap. Each counts once, on the step he leaves, as long as the turn
// clocks' own line (inline.mjs, which gives the hanging riders) stays on: a reset of it makes a hanging rider in my
// chain "back" in `before`, and he counts again when he then goes absent (Task 2 review I1). So its gate
// (inlineGate, gapGate's `active` rule) has no sprint and no `quiet`; the gap warning is quiet there on its own.
export function leftGroup(plan, before, now) {
    const ids = new Set((plan?.riders || []).map(r => r.id));
    const here = new Set(now || []);
    return (before || []).filter(id => ids.has(id) && !here.has(id)).length;
}

// The group's power: the mean over the plan riders of the reference group (turns.mjs st.chain) of their last
// power sample in the sensors (sensors.mjs stepSeries, one a step, as the gap state's pw held it) over their plan
// watts. Riders without a sample or plan watts are left out; none: null. `before`: only samples before it (turnsStep
// passes its `now`: the step before's power, as when the sensors stepped after it).
export function groupFrac(plan, chain, sensors, {before = Infinity} = {}) {
    const fs = (chain || []).map(c => {
        const w = plan?.riders?.find(r => r.id === c.id)?.watts;
        const x = stepSeries(sensors, c.id, 'w', 1, {before})[0];
        return w > 0 && Number.isFinite(x) ? x / w : null;
    }).filter(f => f !== null);
    return fs.length ? fs.reduce((a, b) => a + b, 0) / fs.length : null;
}

// finishScoreStep for a caller that steps more often than it gets samples (turnsStep: sampleT null or the
// same between two of my samples). An off-plan change or a drop on a step without a new sample would be
// lost there; `pend` = [off-plan, drops] keeps them for the next sample, which counts them once.
// The line when Sauce drops the event (27 Nov 2026 review: on the 12 Nov races my subgroup ended 5-11 m before
// the line and remaining <= 0 never came, so an orderly end got no finish and the rotation and every gap
// warning ran on past the line): `left` keeps the last known remaining (a caller that does not tick while it
// has no live data keeps it too); a step whose event distance is gone after `left` was within FIN_LINE_M
// returns on with why 'line', on that step only (the finish latch holds it). The score's own cache (`out`)
// stays as it is, so a repeated sampleT later does not hold the finish on.
export function finishTick(prev, inputs) {
    const pend = [count(prev.pend?.[0]) + count(inputs.offPlan), count(prev.pend?.[1]) + count(inputs.dropped)];
    const r = finishScoreStep(prev, {...inputs, offPlan: pend[0], dropped: pend[1]});
    const known = Number.isFinite(inputs.remaining);
    const line = !known && Number.isFinite(prev.left) && prev.left <= optsOf(inputs.opts).FIN_LINE_M;
    const state = {...r.state, pend: r.state === prev ? pend : [0, 0], left: known ? inputs.remaining : null};
    return line ? {...r, state, on: true, why: 'line', det: {...r.det, why: 'line'}} : {...r, state};
}

// The end gaps (turns.mjs st.endGaps) after a sample `res` (finishScoreStep's result) with the finish latch
// `finish` of this step. onlyCritical: inside GAP_END_M, only critical gaps warn. sprint: no gap warning;
// on with the finish or the sprint sign, then it stays on until the finish latch would reset: standing still,
// or no event distance inside finishFarM(opts) (unknown or beyond: another race).
export function endGapsStep(prev, {finish, res, remaining, still, opts}) {
    const inside = Number.isFinite(remaining) && remaining <= finishFarM(opts);
    return {onlyCritical: !!res?.onlyCritical,
            sprint: !!finish || !!res?.sprintSign || (!!prev?.sprint && !still && inside)};
}
