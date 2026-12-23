// The climb display (spec docs/superpowers/specs/2026-11-23-paceline-turn-clocks-design.md §3): turnsStep's
// step 7, kept apart from turns.mjs so the turn clocks stay small (turns.mjs at most 500 lines). Pure: it
// reads turnsStep's state of this step and returns the fields it changes.
import {classifyChange} from './order.mjs';
import {lineOpenGap} from './inline.mjs';

export const CLIMB_GAP_M = 15;              // spec §3: a real gap of 15 m or more (inline.mjs LINE_HILL_ON_M)
export const RATE_MAX = 1.5;                // hillEnd: the end on the hill at most 1.5x the plan's changes


// Only on a real hill (`real`: turnsStep's st.hill 'pause', from the route profile, the live grade or, with
// terrainMode 'live', the live terrain of terrainlive.mjs). On at
// the first trigger: a rider not the owner nor the plan's next in front NEXT_HOLD_MS, or an open gap of
// CLIMB_GAP_M that splits my group: a rider behind it (the in-line score's `behind`, st.inline of this step, inline.mjs
// lineOpenGap; not only the one right behind it: he may sit out) in the line this step started from (st.line), the
// rider in front of it (`ahead`) in it or present (sitting out counts); also when I am behind it;
// not a rider who never joined or already hangs, nor one far ahead of us all (19 Nov 2026). No power
// trigger: teams level their W/kg on climbs, so the puller under 70 % of his plan watts is normal
// climbing (22 Nov 2026; user, 23 Nov: "power trigger raus"). Meanwhile the front rider of
// NEXT_HOLD_MS leads, with no owner change. The descent hold (terrainlive.mjs HOLD_LO; st.hill.hold, the puller in his
// range on a real descent): no display starts, by either trigger; a display already on is not touched.
// Inputs from turnsStep: `f` the reference group's front rider (null: none, or a group of one), `holds` he
// held the front NEXT_HOLD_MS, `held` how long he holds it (ms) and `clearNeed` his clearMs (a clear puller), `owner` the
// owner this step started with, `isNext(id)` the plan's next, `returning` the return rule's case (step 8),
// `late` the end phase (endPhase), `presentIds` the riders who can pull, `hillEnd` the option below with
// `rate` (changerate.mjs changeRate; null: none).
// hillEnd (spec docs/superpowers/specs/2026-11-27-paceline-live-terrain-design.md, "Climb display end on
// the hill"; turnsStep: on by default since 27 Nov 2026, off = the old rule): the end rule below also on
// the hill, a clear puller is kept there, and the end waits while the change rate is over RATE_MAX (the
// order is not back). On the hill a clear puller counts from the display's start at the earliest, so a
// display never ends in the step it starts. After an end on a hill (`ended`, forgotten once the hill is
// over) both triggers start the display again on it only while the rate is over RATE_MAX (no flapping).
// Review, 27 Nov 2026: behind an open gap (I am behind it, so nobody hangs) the 'gap' trigger fired again
// the step after every end, and in the end phase the display started and ended every second with a 'climb'
// change owner -> owner (F22, ~8396-8412 s).
// Why the option (27 Nov 2026): on F22's climb 1 the countdown was silent from 40:20 to 55:00 while the
// team rotated in order on the hill; "live signals primary".
// Returns {disp, ended} and, at the end, the owner change: {front, out, prev, disp, check, change}.
export function climbStep(st, {now, plan, f, holds, held, clearNeed, owner, isNext, returning, real, late,
                               presentIds, hillEnd = false, rate = null}) {
    let disp = st.disp;
    const ended = real && !!st.ended;
    const over = rate !== null && rate > RATE_MAX;
    if (!disp && owner != null && real && (!ended || over) && !st.hill?.hold) {
        const why = f != null && f !== owner && !isNext(f) && !returning && holds ? 'front' :
            lineOpenGap(st.inline, CLIMB_GAP_M, (id, r) => (r.behind || [id]).some(x => st.line.includes(x)) &&
                (st.line.includes(r.ahead) || st.present.includes(r.ahead))) ? 'gap' : null;
        disp = why ? {at: now, why, pend: null} : null;
    }
    if (!disp) {
        return {disp, ended};
    }
    const front = f != null && holds ? {...st.front, puller: f, since: st.fr.since} : st.front;
    // The end, once the hill (and the descent after it) is over (hillEnd: also on it): a clear puller
    // (`pend`), and before the end phase, or after a wrong end in it (`careful`), then his plan's next for
    // NEXT_HOLD_MS.
    // No clear puller is kept over a hill (hillEnd: he is) or while nobody is in front (a later end would
    // take his old run).
    if ((real && !hillEnd) || f == null) {
        return {front, disp: disp.pend ? {...disp, pend: null} : disp, ended};
    }
    const needNext = !late || st.careful;
    const clear = (real ? Math.min(held, now - disp.at) : held) >= clearNeed;    // real: only with hillEnd here
    let pend = disp.pend, to = null;
    if (!pend && clear) {
        pend = {id: f, since: st.fr.since};
    }
    if (pend && f === pend.id && !needNext) {
        to = {id: f, since: st.fr.since};    // his current front run (he may have dropped back)
    } else if (pend && f !== pend.id && holds) {
        // His plan's next in the line with the riders sitting out, as for every change.
        const c = classifyChange(plan, {fromId: pend.id, toId: f, presentIds, out: st.out});
        if (c.kind === 'next') {
            to = {id: f, since: st.fr.since};
        } else {
            pend = clear ? {id: f, since: st.fr.since} : null;
        }
    }
    if (!to || (real && over)) {
        return {front, disp: {...disp, pend}, ended};
    }
    return {front: {...front, puller: to.id, since: to.since}, out: {}, prev: null, disp: null, ended: real,
            check: {n: 0, bad: false}, change: {kind: 'climb', from: owner, to: to.id}};
}
