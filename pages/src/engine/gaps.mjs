// Gaps in the team line (user, 13 Nov 2026): a rider who loses the wheel, or the whole group behind
// the puller. From the three recorded races: every real drop was a gap of 10 m or more to the
// rider ahead for several seconds (the draft goes too), while the line normally rides 0–5 m apart
// with ±2 m of noise. So: the gap to the rider ahead, the median of the last GAP_SMOOTH_N steps,
// opens a warning after GAP_HOLD_MS at GAP_ON_M or more (GAP_HILL_ON_M on a real climb or
// descent, where gaps open anyway) and closes it after GAP_CLEAR_MS below GAP_OFF_M. That gave
// 4–8 warnings per race. A gap that grows to GAP_LOST_M is a rider (or group) let go: the warning
// ends there and comes back only after the gap has closed (a rider dropped for good stayed on the
// screen for minutes otherwise). A rider further than GAP_GONE_M from everyone is not followed.
// Where the gap is says who: right behind the front rider = the group, before the last rider =
// one rider, anywhere else = a split.
// Critical (user, 13 Nov 2026): the team's time is taken on its `needed`-th rider over the line
// (WTRL and ZRL: the 4th, GAP_FINISHERS). A gap is critical when fewer than that are still with
// the front ahead of it: then nobody behind it may be lost, so it is never let go either. With
// riders to spare, the last one may drop.
// Two stages (user, 13 Nov 2026): the draft starts to fade from 6 m (about 31 % of the power up
// to 5 m, 22 % at 8 m, 14 % at 10 m, none from 15 m), but 6 m is within the line's normal spread
// (20 to 70 warnings a race). So an early stage from GAP_EARLY_M (8–15 a race, 2–6 s before the
// warning at the real drops), opened and closed like the warning.
// Earlier early stage (user, 17 Nov 2026; analysis of the ZRL race of 17 Nov and the three races of
// 12 Nov): two more ways open it before GAP_HOLD_MS is up; the full warning is unchanged.
// - Area: per rider pair the sum of (m − early threshold) over the seconds at or above it (each
//   step counts at most 2 s), from GAP_AREA_MS metre-seconds: a gap that grows quickly past 8 m
//   warns within 1–2 s. It starts over below the threshold and when the rider ahead changes.
// - Watch: on the raw gap (not smoothed), armed from GAP_ARM_M (until below GAP_DISARM_M or the
//   rider ahead changes). A step counts when both riders' data is at most GAP_WATCH_AGE_MS old,
//   the rider behind is GAP_WATCH_DV_KMH or more slower than the one ahead and rides at most
//   GAP_WATCH_P of his mean power over his previous samples (the last GAP_POWER_N per rider, kept
//   when inactive; none before GAP_POWER_MIN): he is easing off, not just swinging. Early after
//   GAP_WATCH_N counting steps in a row at GAP_WATCH_M or more.
// On a real climb or descent all thresholds move up by GAP_HILL_EARLY_M − GAP_EARLY_M. Together a
// median 2–6 s earlier per race at the real drops, 0–4 more warnings a race.
// Closing (user, 17 Nov 2026: the gap is there, but green): of the gaps of 6–20 m in the four races
// the rider behind closed 60–65 % himself (1.1–1.8 km/h faster, the front only 0.2–0.4 km/h
// slower). So a gap whose raw value fell by GAP_CLOSE_M or more over the last GAP_CLOSE_STEPS steps
// (at most GAP_CLOSE_SPAN_MS apart), with the rider behind GAP_CLOSE_DV_KMH or more faster than the
// one ahead (both data at most GAP_CLOSE_AGE_MS old), is closing; it stays so until the smoothed gap
// is GAP_CLOSE_M above its lowest since then (slow regrowth too; one wild raw sample does not move
// the median), the smoothed gap is under GAP_OFF_M (gone), the state is reset, or the rider ahead
// changes with a raw gap GAP_CLOSE_M or more larger than the old pair's last one (riders swapping
// places while it keeps shrinking: no 2 s of amber in between).
// 53 of the 64 gaps marked so then closed, 1 grew again. Only a flag for the display: the warning
// itself opens and clears as above.
// From the draft (user, 27 Nov 2026: "Ja, E3 + F4"): an analysis of 8 recorded races (8.8 h,
// team-wide) found the draft of the rider behind the gap and his speed against the rider ahead to
// tell a rider losing the wheel from a gap that closes again. Two more ways in:
// - Full (F4): GAP_FAST_STEPS steps in a row at a raw gap of GAP_ON_M or more (GAP_HILL_ON_M on a
//   hill) with his data fresh and his mean draft over his last GAP_DRAFT_N samples at most
//   GAP_DRAFT_W. It closes as above.
// - Early (E3): at once from a raw gap of GAP_DROP_M (plus the hill's 4 m, like the watch), both
//   riders' data fresh, his mean speed over his last GAP_DV_N samples at least 1 km/h below that of
//   the rider ahead (the difference at most GAP_DROP_DV_KMH) and his mean draft at most GAP_DRAFT_W.
//   Not while he makes room: a rider who was puller within GAP_ROOM_MS is less than GAP_ROOM_M ahead
//   of him and more than GAP_ROOM_DV_KMH slower (the relieved puller drifts back into the gap he
//   leaves for him).
//   Nor for the relieved puller himself while he is passed (27 Nov 2026: 206 cases of a rider who
//   had pulled in the last 40 s and then got a gap of more than 5 m, 24 drops and 182 rejoins): the
//   nearest rider behind him, at most GAP_PASS_M behind, is GAP_PASS_DV_KMH or more faster than he
//   is. A rider falling back into the line has that rider roll past him (a median 2.4 km/h faster);
//   a rider who drops has him hang on his wheel (-0.3 km/h). The rule cut his E3 firings that came
//   to nothing from 19 to 10 (2.2 to 1.1 an hour) and kept 12 of the 13 drops E3 caught early. The
//   watch is kept off for him too (it opened the early stage at the same moment). F4 has neither filter.
// Replay of the 8 races through the engine, before and with F4 and E3 and the passed filter, on 141
// drops (a raw gap of 10 m or more for 2 s with the draft of the rider behind at most 60 W): the full
// warning on 90 and 126 of them, a median 6 s and 1 s after the raw gap reached 10 m; the early stage
// on 125 of them (the passed filter changes no drop), a median 2 s before 10 m. Warnings that come to
// nothing (openings not followed by a drop, team-wide): the early stage 19.1 an hour before, and 188
// openings (21.3 an hour) with the engine as it is now (198 with the E3 passed filter only, 201 before
// it); the full warning 7.0 and 8.0 an hour.
// Without draft data neither fires.
// The sensors (signal architecture, spec docs/superpowers/specs/2026-11-28-paceline-signal-architecture-design.md):
// the rows, the power, speed and draft series (one sample a step) and when each rider was last puller come from the
// sensor store (sensors.mjs), which keeps them while the warning is inactive too; the gap state keeps none of them.
// The pair logic (the smoothing, the hold, F4, the clear, let go, critical, who a gap cuts off) is gapcore.mjs
// coreStep, shared with the main chain's own line, which calls it with its own parameters and state; gapStep calls it
// with GAP_CORE_DEFAULTS and adds the early stage, the area, the watch, closing, E3 and its filters on top.
// Pure logic (no DOM, no Sauce imports).
import {stepRows, stepSeries, lastPulls} from './sensors.mjs';
import {GAP_GONE_M, gapGroup, coreStep, coreCleared, mean, fresh as freshRow} from './gapcore.mjs';

export {GAP_GONE_M, gapGroup};

export const GAP_ON_M = 10;
export const GAP_HILL_ON_M = 15;
export const GAP_EARLY_M = 8;
export const GAP_HILL_EARLY_M = 12;
export const GAP_OFF_M = 6;
export const GAP_HOLD_MS = 5000;
export const GAP_CLEAR_MS = 3000;
export const GAP_SMOOTH_N = 3;
export const GAP_LOST_M = 50;
// GAP_GONE_M (300 m): gapcore.mjs, the group both share.
export const GAP_FINISHERS = 4;    // the plan's minimum finishers when it gives none
export const GAP_MIN_KMH = 10;    // slower (a stop, a wall): the gap in seconds means nothing
// The earlier early stage (17 Nov 2026, replay of 4 races): area and watch.
export const GAP_AREA_MS = 4;        // metre-seconds (not milliseconds) above the early threshold
export const GAP_AREA_DT_S = 2;      // the most one step counts for, in seconds
export const GAP_ARM_M = 5;
export const GAP_DISARM_M = 4;
export const GAP_WATCH_M = 7;
export const GAP_WATCH_DV_KMH = -1.5;   // the rider behind minus the rider ahead
export const GAP_WATCH_P = 0.9;         // of his mean power over his previous samples
export const GAP_WATCH_N = 2;           // counting steps in a row
export const GAP_WATCH_AGE_MS = 2000;
export const GAP_POWER_N = 30;       // power samples kept per rider (one a step), the current one included
export const GAP_POWER_MIN = 10;     // samples (the current one included) before his mean counts
// Closing (17 Nov 2026, the same 4 races).
export const GAP_CLOSE_M = 1;           // raw smaller by this to turn on, smoothed above its low by this to turn off
export const GAP_CLOSE_STEPS = 2;       // over the last steps
export const GAP_CLOSE_SPAN_MS = 3200;  // the most those steps may span
export const GAP_CLOSE_DV_KMH = 0.5;    // the rider behind minus the rider ahead, at least
export const GAP_CLOSE_AGE_MS = 2000;
// From the draft (27 Nov 2026, replay of 8 races): F4, E3 and its two filters (making room, being passed).
export const GAP_DRAFT_W = 60;          // his draft at most this: he has lost the wheel
export const GAP_DRAFT_N = 2;           // draft samples averaged per rider, the current one included
export const GAP_FAST_STEPS = 2;        // F4: steps in a row at GAP_ON_M or more with the draft gone
export const GAP_DROP_M = 7;            // E3: from this raw gap (on a hill plus the hill offset)
export const GAP_DROP_DV_KMH = -1;      // E3: the rider behind minus the rider ahead (means), at most
export const GAP_DV_N = 3;              // speed samples averaged per rider, the current one included
export const GAP_ROOM_MS = 40000;       // making room: puller this recently
export const GAP_ROOM_M = 40;           // and less than this ahead of him
export const GAP_ROOM_DV_KMH = 0.5;     // and more than this slower than him
export const GAP_PASS_M = 10;           // being passed: the rider behind him at most this far behind
export const GAP_PASS_DV_KMH = 0.5;     // and at least this much faster than him

// The decision constants by name: the settable ones (params.mjs).
export const DEFAULTS = Object.freeze({
    GAP_ON_M, GAP_HILL_ON_M, GAP_EARLY_M, GAP_HILL_EARLY_M, GAP_OFF_M, GAP_HOLD_MS, GAP_CLEAR_MS, GAP_SMOOTH_N,
    GAP_LOST_M, GAP_GONE_M, GAP_FINISHERS, GAP_MIN_KMH, GAP_AREA_MS, GAP_AREA_DT_S, GAP_ARM_M, GAP_DISARM_M,
    GAP_WATCH_M, GAP_WATCH_DV_KMH, GAP_WATCH_P, GAP_WATCH_N, GAP_WATCH_AGE_MS, GAP_POWER_N, GAP_POWER_MIN,
    GAP_CLOSE_M, GAP_CLOSE_STEPS, GAP_CLOSE_SPAN_MS, GAP_CLOSE_DV_KMH, GAP_CLOSE_AGE_MS, GAP_DRAFT_W, GAP_DRAFT_N,
    GAP_FAST_STEPS, GAP_DROP_M, GAP_DROP_DV_KMH, GAP_DV_N, GAP_ROOM_MS, GAP_ROOM_M, GAP_ROOM_DV_KMH, GAP_PASS_M,
    GAP_PASS_DV_KMH,
});

// The warning's parameters for the shared pair logic (gapcore.mjs coreStep).
const coreOf = o => ({
    onM: o.GAP_ON_M, hillOnM: o.GAP_HILL_ON_M, offM: o.GAP_OFF_M, holdMs: o.GAP_HOLD_MS, clearMs: o.GAP_CLEAR_MS,
    smoothN: o.GAP_SMOOTH_N, lostM: o.GAP_LOST_M, fastSteps: o.GAP_FAST_STEPS, draftW: o.GAP_DRAFT_W,
    draftN: o.GAP_DRAFT_N, ageMs: o.GAP_WATCH_AGE_MS, goneM: o.GAP_GONE_M,
});
export const GAP_CORE_DEFAULTS = Object.freeze(coreOf(DEFAULTS));


// The run's GAP_ values over DEFAULTS (params.mjs checks and resolves them; null or empty = DEFAULTS itself, so the
// default path allocates nothing).
const valuesOf = params => params && Object.keys(params).length ? {...DEFAULTS, ...params} : DEFAULTS;


export function initialGaps() {
    return {riders: {}, frontId: null};
}


// The rider's mean power over his samples before the current one, or NaN with fewer than
// GAP_POWER_MIN in all.
function meanBefore(xs, o) {
    if (!xs || xs.length < o.GAP_POWER_MIN) {
        return NaN;
    }
    return xs.slice(0, -1).reduce((a, b) => a + b, 0) / (xs.length - 1);
}


// The warning's fresh rows (gapcore.mjs fresh): at most GAP_WATCH_AGE_MS old.
function fresh(r, o) {
    return freshRow(r, o.GAP_WATCH_AGE_MS);
}


// Making room (27 Nov 2026): a rider P who was puller within GAP_ROOM_MS is less than GAP_ROOM_M
// ahead of rider `id` and more than GAP_ROOM_DV_KMH slower than him (current speeds, both fresh): the
// relieved puller drifts back into the gap he leaves for him.
function makingRoom(id, positions, rows, pulls, now, o) {
    const b = rows?.[id];
    const xb = positions.find(p => p.id === id)?.x;
    if (!fresh(b, o) || !Number.isFinite(b.speed) || !Number.isFinite(xb)) {
        return false;
    }
    return positions.some(p => {
        const r = rows?.[p.id];
        return p.id !== id && pulls[p.id] != null && now - pulls[p.id] <= o.GAP_ROOM_MS &&
            p.x - xb > 0 && p.x - xb < o.GAP_ROOM_M && fresh(r, o) && Number.isFinite(r.speed) &&
            r.speed < b.speed - o.GAP_ROOM_DV_KMH;
    });
}


// Being passed (27 Nov 2026): rider `id` was puller within GAP_ROOM_MS, and the nearest rider behind
// him is at most GAP_PASS_M behind him and at least GAP_PASS_DV_KMH faster (current speeds, both
// fresh): the relieved puller is falling back into the line and being rolled past, not losing it.
function beingPassed(id, positions, rows, pulls, now, o) {
    const b = rows?.[id];
    const xb = positions.find(p => p.id === id)?.x;
    if (pulls[id] == null || now - pulls[id] > o.GAP_ROOM_MS || !fresh(b, o) || !Number.isFinite(b.speed) ||
        !Number.isFinite(xb)) {
        return false;
    }
    let n = null;
    for (const p of positions) {
        if (p.id !== id && p.x < xb && (n === null || p.x > n.x)) {
            n = p;
        }
    }
    const r = n && rows?.[n.id];
    return !!n && xb - n.x <= o.GAP_PASS_M && fresh(r, o) && Number.isFinite(r.speed) &&
        r.speed - b.speed >= o.GAP_PASS_DV_KMH;
}


// The flags paceline.mjs's rotation passes into gapStep, from the turn clocks' state `rot` (turns.mjs) and the
// window's own: live (my data is fresh), planned (a plan is loaded), muted (outside a TTT event).
// active: not in the start lock, finish mode, standing still, outside the event, or while I am outside the reference
// group (road groups spec 2026-11-27, Goal 5: no gap warnings there, and "the gap state is rebuilt when I am back";
// ledger re-ruling, 27 Nov 2026: kept quiet, my own row stayed `lost` after I rejoined, and a rider 6-30 m behind the
// group got no warning of his own until under GAP_OFF_M).
// quiet: the sprint (st.endGaps, finishRule 'score'), and once the team's time is set (groups.mjs `done`): quiet, not
// inactive, so the wheel (cutBehind) and the next step's hysteresis stay right (see gapStep). The turn clocks' own line
// (inline.mjs inlineGate) has the same `active` rule and no quiet.
// onlyCritical: the last 2 km (st.endGaps).
export function gapGate(rot, {live, planned, muted}) {
    return {
        active: !!live && !!planned && !muted && !rot.locked && !rot.finish && !rot.still?.still && !rot.groups?.outside,
        quiet: !!rot.endGaps?.sprint || !!rot.groups?.done,
        onlyCritical: !!rot.endGaps?.onlyCritical,
    };
}


// One step: the pair rows of gapcore.mjs coreStep with the warning's parameters (the merged values: GAP_CORE_DEFAULTS
// with no params), and the early stage, the area, the watch, closing, E3, making room and being passed on top. active: false (no live
// data, start lock, finish mode, standing, muted, outside the reference group) forgets everything, so a warning
// never outlives the situation it was about (the histories are the sensors'). hill: a real climb or descent (the
// rotation's pause). needed: the riders the team must bring over the line. sensors: the sensor store stepped with
// this step's list at this `now` (sensors.mjs sensorsStep, and stampPull with the current puller), for the watch,
// E3 and F4 (this step's rows, stepRows: speed (km/h), power (W), draft (W), age (ms) of the plan riders and me;
// without them they never fire; and the series, stepSeries) and for the making-room and being-passed filters (when
// each rider was last puller, lastPulls). `params`: GAP_ values of this run over DEFAULTS (params.mjs; null = the
// defaults); gapView and cutOff take the same object, so the display follows the settings the step used.
// Step the sensors and this on the same `now`: a store stepped at another `now` has no rows for it (nothing warns).
// The end of the race (27 Nov 2026: "Lückenwarnung <4 Signal. Das ist im zielsprint egal, bei 2km aber
// wichtig"; "Lücke >4 egal"; turns.mjs st.endGaps): onlyCritical shows only critical gaps (the last 2 km),
// quiet none at all (the sprint). Both are kept on the state for gapView and change no row: open, early
// and lost stay as without them, because the wheel (cutBehind) and the next step's hysteresis read them. (The turn
// clocks read these rows for their hanging riders until the signal architecture, 28 Nov 2026; they have their own line
// now, inline.mjs, which stays on in the sprint for the same reason: the finish score counts a drop when a rider
// starts hanging (finishscore.mjs leftGroup), an inactive step resets the rows, a hanging rider in my chain is "back",
// and he counted a second time when he went absent, which started a false chaos finish.)
export function gapStep(prev, {now, positions, selfId, active, hill = false, params = null,
                               needed = params?.GAP_FINISHERS ?? GAP_FINISHERS, sensors = null, onlyCritical = false,
                               quiet = false}) {
    const o = valuesOf(params);
    const cp = o === DEFAULTS ? GAP_CORE_DEFAULTS : coreOf(o);
    const core = coreStep(prev, {now, positions, selfId, active, hill, needed, sensors, p: cp});
    if (!active) {
        return initialGaps();
    }
    const rows = stepRows(sensors, now);
    const pulls = lastPulls(sensors);
    // A rider's last power (GAP_POWER_N) and speed (GAP_DV_N) samples, the current one included (his draft: the
    // core's draftGone, over GAP_DRAFT_N).
    const pw = id => stepSeries(sensors, id, 'w', o.GAP_POWER_N);
    const sp = id => stepSeries(sensors, id, 'v', o.GAP_DV_N);
    const earlyM = hill ? o.GAP_HILL_EARLY_M : o.GAP_EARLY_M;
    const off = earlyM - o.GAP_EARLY_M;    // the watch thresholds on a hill
    const riders = {};
    // On the core's rows (the hold, F4, the clear, let go, critical and who a gap cuts off); each row reads only its
    // own core row and its row of the step before, so the order does not matter.
    for (const [id, c] of Object.entries(core.riders)) {
        const aheadId = c.ahead;
        const p = prev.riders[id] ??
            {hist: [], above: null, aboveEarly: null, below: null, open: false, early: false, lost: false};
        // Per pair, as the core's history: when the rider ahead changes (riders swap places, the core's same), the
        // area and the watch start over. E3 reads the core's draftGone (the one F4 reads).
        const {g, m, same, draftGone} = c;
        const aboveEarly = m >= earlyM ? p.aboveEarly ?? now : null;
        const cleared = coreCleared(c, now, cp);
        const b = rows?.[id];
        const h = rows?.[aheadId];
        // Area above the early threshold.
        const dt = p.t != null ? (now - p.t) / 1000 : 1;
        const area = m >= earlyM ? (same ? p.area ?? 0 : 0) + (m - earlyM) * Math.min(dt, o.GAP_AREA_DT_S) : 0;
        // Watch: the rider behind slower than the one ahead and easing off.
        const armed = same && p.armed ? g >= o.GAP_DISARM_M + off : g >= o.GAP_ARM_M + off;
        const both = fresh(b, o) && fresh(h, o);
        const counts = armed && both && Number.isFinite(b.speed) && Number.isFinite(h.speed) &&
            b.speed - h.speed <= o.GAP_WATCH_DV_KMH && Number.isFinite(b.power) &&
            b.power <= o.GAP_WATCH_P * meanBefore(pw(id), o);
        const watch = counts ? (same ? p.watch ?? 0 : 0) + 1 : 0;
        // Closing on: the raw gap's change over the last GAP_CLOSE_STEPS steps (null with fewer, or when
        // they span more than GAP_CLOSE_SPAN_MS).
        const gs = same ? [...(p.gs ?? []), [now, g]].slice(-o.GAP_CLOSE_STEPS - 1) : [[now, g]];
        const dg = gs.length > o.GAP_CLOSE_STEPS && now - gs[0][0] <= o.GAP_CLOSE_SPAN_MS ? g - gs[0][1] : null;
        const faster = !!b && !!h && (b.age ?? 0) <= o.GAP_CLOSE_AGE_MS && (h.age ?? 0) <= o.GAP_CLOSE_AGE_MS &&
            Number.isFinite(b.speed) && Number.isFinite(h.speed) && b.speed - h.speed >= o.GAP_CLOSE_DV_KMH;
        // Carried over a new pair (riders swapping places while the gap keeps shrinking) unless the
        // gap jumped up by GAP_CLOSE_M or more; gone once the smoothed gap is under GAP_OFF_M.
        // Off once the smoothed gap is GAP_CLOSE_M above its low since closing turned on (lo; at turn-on
        // the lowest of m and the raw gaps that turned it on, as the median lags).
        const kept = p.closing && (same || g - p.g < o.GAP_CLOSE_M);
        const lo0 = kept ? Math.min(p.lo ?? m, m) : m;
        const closing = m >= o.GAP_OFF_M && (kept ? m - lo0 < o.GAP_CLOSE_M :
            dg !== null && dg <= -o.GAP_CLOSE_M && faster);
        const lo = closing ? (kept ? lo0 : Math.min(m, ...gs.map(x => x[1]))) : null;
        // E3 (27 Nov 2026): from GAP_DROP_M (raw), slower than the rider ahead over the last samples and
        // the draft gone, unless he is making room for the puller who has just pulled off, or is the
        // relieved puller himself and the rider behind him passes him.
        const room = makingRoom(id, positions, rows, pulls, now, o);
        const passed = beingPassed(id, positions, rows, pulls, now, o);
        const drop = g >= o.GAP_DROP_M + off && both && mean(sp(id)) - mean(sp(aheadId)) <= o.GAP_DROP_DV_KMH &&
            draftGone && !room && !passed;
        let early = p.early;
        // The watch stays off for the relieved puller while he is passed too (27 Nov 2026: replay of the
        // 8 races): with E3 filtered alone the watch opened the early stage at the same moment for most
        // of those cases (201 to 198 openings without a drop), and a hint while he falls back into the
        // line as he should is no use. The counter itself runs on; with the passed filter on both the
        // openings without a drop fell to 188 and the drops stayed (125 of 141 early, a median 2 s
        // before 10 m). The hold and the area rules are unchanged.
        const trig = (aboveEarly !== null && now - aboveEarly >= o.GAP_HOLD_MS) || area >= o.GAP_AREA_MS ||
            (watch >= o.GAP_WATCH_N && g >= o.GAP_WATCH_M + off && !passed) || drop;
        if (!early && trig) {
            early = true;
        } else if (early && cleared) {
            early = false;
        }
        // The core's open is already off for a rider let go (and so is the early stage then).
        riders[id] = {hist: c.hist, above: c.above, aboveEarly, below: c.below, open: c.open,
                      early: (early || c.open) && !c.lost, lost: c.lost, critical: c.critical, m, g, t: now, area,
                      armed, watch, fast: c.fast, drop, room, passed, gs, closing, lo, at: c.at, ahead: aheadId,
                      behind: c.behind};
    }
    return {riders, frontId: core.frontId, onlyCritical: !!onlyCritical, quiet: !!quiet};
}


// The warning, or null: the gap right before me when I am the one who lost the wheel, else a
// warning before an early stage, a critical gap before one with riders to spare, the one nearest
// the front first. A gap closing again (below GAP_OFF_M, not yet for GAP_CLEAR_MS) is no longer
// shown. A gap that is closing (the rider behind closes it himself) comes after one that is not, of
// the same rank; my own gap while closing comes after a critical full gap of anyone that is not
// closing (a growing gap the team needs calls for action, my green one does not), but before one
// the team can spare and before an early one (the rest line shows no one else's early stage).
// My own early gap (not yet full) yields the same way (27 Nov 2026: a grey hint must not hide a gap
// the team needs closed); my own full gap that is not closing still goes first.
// The gap is measured where the line breaks: from the rider ahead of it to the rider behind it.
// {kind: 'group' | 'one' | 'split', id (the rider behind the gap), m (metres), s (seconds at my
//  speed, null below GAP_MIN_KMH), n (riders cut off), critical (the team needs them), mine (I am
//  right behind it), behind (I am cut off by it), level ('early' | 'full'), closing (getting smaller)}
// The end of the race (gapStep's onlyCritical, quiet): only critical gaps (my own too), or none.
export function gapView(st, selfId, {speedKmh = null, params = null} = {}) {
    const o = valuesOf(params);
    if (st?.quiet) {
        return null;
    }
    const open = Object.entries(st?.riders || {})
        .filter(([, r]) => r.early && r.m >= o.GAP_OFF_M && (!st.onlyCritical || r.critical));
    if (!open.length) {
        return null;
    }
    const rank = (a, b) => (b[1].open - a[1].open) || (b[1].critical - a[1].critical) ||
        (a[1].closing - b[1].closing) || (a[1].at - b[1].at);
    const mine = open.find(([id]) => id === selfId);
    const mineFirst = !!mine && mine[1].open && !mine[1].closing;
    const growing = mine && !mineFirst ? open.filter(([, r]) => r.open && r.critical && !r.closing).sort(rank)[0] : null;
    const pick = (mineFirst ? mine : growing ?? mine) ?? open.sort(rank)[0];
    const [id, r] = pick;
    const n = r.behind.length;
    const kind = n === 1 ? 'one' : r.ahead === st.frontId ? 'group' : 'split';
    const s = speedKmh >= o.GAP_MIN_KMH ? Math.round(r.m / (speedKmh / 3.6) * 10) / 10 : null;
    return {kind, id, m: Math.round(r.m), s, n, critical: r.critical, mine: id === selfId,
            behind: r.behind.includes(selfId), level: r.open ? 'full' : 'early', closing: !!r.closing};
}


// The riders cut off behind me: everyone behind the first open (or let go) gap behind me in the
// line. Not my wheel to drop in behind after my pull (user, 14 Nov 2026: you let yourself drop back
// into the gap; the wheel is the last rider of the group you are in). An empty set when I am not in
// the line.
export function cutBehind(st, selfId) {
    const rs = st?.riders || {};
    const myAt = rs[selfId]?.at ?? (st?.frontId === selfId ? 0 : null);
    if (myAt === null) {
        return new Set();
    }
    let first = Infinity;
    for (const r of Object.values(rs)) {
        if ((r.open || r.lost) && r.at > myAt) {
            first = Math.min(first, r.at);
        }
    }
    return new Set(Object.entries(rs).filter(([, r]) => r.at >= first).map(([id]) => id));
}


// Who the frontmost full (GAP_ON_M and more, open) or let-go gap cuts off: {ids (at or behind it, in line order), id
// (the rider right behind it), m (its metres, rounded)}. No production caller since the signal architecture (28 Nov
// 2026): the turn clocks use inline.mjs lineCut, its port on their own line; kept on the warning's state as the
// reference that port is tested against (tests/gapcore.test.mjs, tests/gaps.test.mjs).
// null when there is none, or when I am behind it myself (nobody hangs behind me then), or when I am
// not in the gap group.
export function cutOff(st, selfId, params = null) {
    const onM = params?.GAP_ON_M ?? GAP_ON_M;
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
