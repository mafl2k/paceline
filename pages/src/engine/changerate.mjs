// The change rate (spec docs/superpowers/specs/2026-11-27-paceline-live-terrain-design.md, "Details
// settled after the builder check"): how often the reference group's front rider really changes, against the
// plan's schedule. The climb display's end on a hill asks it whether the order is back. Measured on the
// live front, not on the owner changes (the owner rules wait on the display and the change signals).
// Kept apart from turns.mjs, which turnsStep feeds every step, so the turn clocks stay small.

export const FRONT_HOLD_S = 3;              // a live front switch: the new front rider holds the front 3 s
export const RATE_WIN_S = 180;              // the rate over the last 180 s ...
export const RATE_MIN_S = 60;               // ... or the time since the start, at least 60 s (shorter: no rate)


// The reference group's front rider (id, since when) and the last one who held the front FRONT_HOLD_S.
export const initialLead = () => ({id: null, since: null, held: null});

// One step: `frontId` = turnsStep's st.frontId (null: nobody in front, or a reference group of one: solo). A
// switch is a rider other than the last holder who holds the front FRONT_HOLD_S (a rider poking ahead
// for 2 s and the holder back is none; the first holder is none either). Its time is when he came to the front.
// `fronts` keeps the switch times of the last RATE_WIN_S (ms, the clock of `now`), oldest first.
export function leadStep(prev, {now, frontId}) {
    const p = prev.lead ?? initialLead();
    let lead = frontId === p.id ? p : {id: frontId, since: now, held: p.held};
    let fronts = prev.fronts ?? [];
    if (lead.id != null && lead.id !== lead.held && now - lead.since >= FRONT_HOLD_S * 1000) {
        fronts = lead.held == null ? fronts : [...fronts, lead.since];
        lead = {...lead, held: lead.id};
    }
    return {lead, fronts: fronts.filter(t => t > now - RATE_WIN_S * 1000)};
}


// The live front switches in the window over the plan's expectation for it (window / mean plan pullS
// of the riders who can pull: present, not hanging, not sitting out). The window is RATE_WIN_S, or the time since
// `startAt` (ms; the start or the roll-off) when that is shorter; under RATE_MIN_S, or without plan
// pulls, null. No `startAt` (no roll-off seen, e.g. a window opened mid-race): RATE_WIN_S.
// 1 = the plan's pace of changes, 2 = twice as many.
export function changeRate(st, plan, {now, startAt}) {
    const winS = Math.min(RATE_WIN_S, Number.isFinite(startAt) ? (now - startAt) / 1000 : Infinity);
    const ids = (st.present || []).filter(id => !(st.hanging || []).includes(id) && !Object.hasOwn(st.out || {}, id));
    const pulls = ids.map(id => plan?.riders?.find(r => r.id === id)?.pullS).filter(s => Number.isFinite(s) && s > 0);
    if (!(winS >= RATE_MIN_S) || !pulls.length) {
        return null;
    }
    const mean = pulls.reduce((a, b) => a + b, 0) / pulls.length;
    const n = (st.fronts || []).filter(t => t > now - winS * 1000 && t <= now).length;
    return n / (winS / mean);
}
