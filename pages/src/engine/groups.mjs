// The team in road groups (spec docs/superpowers/specs/2026-11-27-paceline-road-groups-design.md, Goals 1-2 and
// Details). Until now the engine built the group around me (turns.mjs teamChain); a rider dropped on a climb
// rode on as a two-man group while ten riders in front stood below the dashed line. This module groups the plan
// riders by where they really are on the road, finds the time rider and the reference group, and measures the
// gaps to it. Pure functions, no imports, so they can be tested with node --test and replayed; turns.mjs holds the
// state (st.groups) and runs the rotation on the reference group.
// User's rulings, 27 Nov 2026: "abgehängt ist man, wenn die führungsgruppe (>=4) verloren hat", "eigentlich immer
// gruppieren" (groups by road position, always, several lines if need be), the gaps are to the reference group, not
// to the group ahead, and "Yes, time rider": when the front group breaks, the group holding the `needed`-th team
// rider (the team's time is taken on him) is the reference group.
// Input: `positions` as alignedPositions (rotation.mjs) delivers them, front first, x in metres, ahead of me
// positive; `entries` per rider in `positions`: {speedKmh, gapS (Sauce's gap in seconds relative to me, null when
// missing), eventDistance (m)}.
// My calls (see the spec's Details):
// - A rider whose data stops keeps his last known place, moved on with the rider nearest to him (the anchor), and
//   counts for the time rider until his data comes back or the state starts over (a ghost).
// - Riders past the line count in front: near the end Sauce stops delivering finished riders, so a rider whose data
//   stops within GROUP_FIN_M of the line has finished, as has one whose remaining distance is 0 or less (a ghost:
//   at his projected place).
// - Nothing is grouped before the roll-off (oneGroup).

// The two numbers of the gone rule (turns.mjs TURN_CHAIN_M and TURN_PRESENT_MS), applied between neighbours instead
// of to my chain. Defined here and not imported: turns.mjs imports this module, an import back would be a cycle.
export const GROUP_LINK_M = 30;             // riders linked within 30 m; a gap closes at once ...
export const GROUP_HOLD_MS = 30000;         // ... and splits the group when it has been over GROUP_LINK_M for 30 s
export const GROUP_FIN_M = 50;              // a rider whose data stops this close to the line (or past it) has finished
export const GROUP_MIN_KMH = 10;            // slower than this the gap in seconds from metres and speed is no number
// The climb freeze ends when my real gap to the reference group is over this (user, 28 Nov 2026: "Ab 50 m Abstand",
// after F22: the freeze, held by the live terrain from my slow chain, put the alarm 1.7 km late). Equal to gaps.mjs
// GAP_LOST_M, the gap warning's let-go distance; not imported, this module imports nothing.
export const GROUP_FREEZE_M = 50;

// The decision constants by name: the settable ones (params.mjs).
export const DEFAULTS = Object.freeze({GROUP_LINK_M, GROUP_HOLD_MS, GROUP_FIN_M, GROUP_MIN_KMH, GROUP_FREEZE_M});

// The constants of a run: DEFAULTS with `params` (params.mjs: this run's GROUP_ values) over them.
const valuesOf = params => (params && Object.keys(params).length ? {...DEFAULTS, ...params} : DEFAULTS);


// The state a ride starts with, and what a restart goes back to. `split` (the gaps over GROUP_LINK_M and since when they
// hold, see groupsStep), `road` (the road order of the last step, with the ghosts' projected x) and `rem` (each live
// rider's own distance to the line; its keys are the riders live in the last step) are for the next step only.
export function initialGroups() {
    return {split: [], ghosts: {}, finished: [], groups: [], ref: null, timeId: null, outside: false, ahead: false,
            me: null, gaps: {}, done: false, road: [], rem: {}};
}


// The road groups for the rotation (turns.mjs step 1): groupsStep on the Sauce nearby list (per athlete his speed,
// Sauce's gap in seconds and his event distance), started over with `restart`. Also the reference group's `chain`
// (its riders with data, `positions` items in road order) and `present` (their ids, then its ghosts missing for less
// than GROUP_HOLD_MS), both null without a reference group.
export function groupsOf(prev, {now, positions, nearby, restart = false, ...opts}) {
    const gp = valuesOf(opts.params);
    const entries = Object.fromEntries((nearby || []).map(e => [String(e.athleteId), {speedKmh: e.state?.speed,
        gapS: Number.isFinite(e.gap) ? e.gap : null, eventDistance: e.state?.eventDistance}]));
    const st = groupsStep(restart ? null : prev, {now, positions, entries, ...opts});
    if (st.ref === null) {
        return {st, chain: null, present: null};
    }
    const g = st.groups[st.ref];
    const chain = positions.filter(p => g.ids.includes(p.id));
    return {st, chain, present: [...chain.map(c => c.id),
                                 ...g.ghost.filter(id => now - st.ghosts[id].since < gp.GROUP_HOLD_MS)]};
}


// What the recorder keeps of a state (det.groups): the groups as plan ids in road order, the reference group's
// index, the time rider as a list of one ([] without one), my outside state. A list, not a bare id: the server's
// rider removal (server/logs.mjs withoutRiders) clears IDs in lists and in its ID fields only, and `time` is none.
export function groupsDet(st) {
    return {g: st.groups.map(g => g.ids), ref: st.ref, time: st.timeId == null ? [] : [st.timeId], out: st.outside,
            ahead: st.ahead, done: st.done};
}


// One step. `prev` is the last state (null or initialGroups() starts over). Returns a new state, never changes prev.
export function groupsStep(prev, {now, positions, entries, riderIds, selfId, needed, remaining, freeze = false,
                                  oneGroup = false, params = null}) {
    const gp = valuesOf(params);
    const old = prev || initialGroups();
    const ent = entries || {};
    const finished = [...old.finished];
    const done = new Set(finished);
    const myDist = ent[selfId]?.eventDistance;

    // The live riders: plan riders (and me, when I am one) with data. A rider's own distance to the line is mine less
    // how far ahead of me he is on the event's distance; unknown without my remaining distance.
    const live = new Map();
    const rem = {};
    const justFinished = [];
    for (const p of positions) {
        if (!riderIds.has(p.id) || done.has(p.id)) {
            continue;
        }
        const d = ent[p.id]?.eventDistance;
        const r = (typeof remaining === 'number' && typeof d === 'number' && typeof myDist === 'number')
            ? remaining - (d - myDist) : null;
        if (r !== null && r <= 0) {
            justFinished.push({id: p.id, r});
            continue;
        }
        live.set(p.id, p.x);
        rem[p.id] = r;
    }

    // Riders of the last step who are missing now: finished when the line was this close, else ghosts.
    const gone = old.road.filter(q => riderIds.has(q.id) && !done.has(q.id) && !live.has(q.id)
                                        && !justFinished.some(f => f.id === q.id));
    const missing = [];
    for (const q of gone) {
        const wasLive = Object.hasOwn(old.rem, q.id);       // a ghost has no remaining distance of his own
        const r = old.rem[q.id];
        if (wasLive && typeof r === 'number' && r <= gp.GROUP_FIN_M) {
            justFinished.push({id: q.id, r});
        } else {
            missing.push(q);
        }
    }
    // The ghosts: anchored to the live rider nearest to them (road order of the last step), dx = his last x less the
    // anchor's; a ghost's anchor that went missing too is replaced.
    const ghosts = {};
    const oldX = new Map(old.road.map(q => [q.id, q.x]));
    const anchors = old.road.filter(q => live.has(q.id));
    for (const q of missing) {
        const g = old.ghosts[q.id];
        let anchor = g && live.has(g.anchor) ? g.anchor : null;
        let dx = g ? g.dx : 0;
        if (anchor === null) {
            let best = Infinity;
            for (const c of anchors) {                       // front first: a tie goes to the one ahead
                const dist = Math.abs(c.x - q.x);
                if (dist < best) {
                    best = dist;
                    anchor = c.id;
                }
            }
            dx = anchor === null ? q.x : q.x - oldX.get(anchor);
        }
        ghosts[q.id] = {anchor, dx, since: g ? g.since : now};
    }
    // A ghost at his projected x (a ghost without any anchor stays where he was) finishes when his own remaining
    // distance (mine less his x) is 0 or less: a rider whose data stopped further from the line than GROUP_FIN_M
    // finishes when the group he rode with passes it.
    const road = [...live].map(([id, x]) => ({id, x}));
    for (const [id, g] of Object.entries(ghosts)) {
        const x = g.anchor === null ? g.dx : live.get(g.anchor) + g.dx;
        if (typeof remaining === 'number' && remaining - x <= 0) {
            justFinished.push({id, r: remaining - x});
            delete ghosts[id];
        } else {
            road.push({id, x});
        }
    }
    // Finish order: the one nearest to (or furthest past) the line first.
    justFinished.sort((a, b) => a.r - b.r);
    for (const f of justFinished) {
        finished.push(f.id);
        done.add(f.id);
    }

    // Road order: live riders by x, ghosts at their projected x.
    road.sort((a, b) => b.x - a.x);
    const xOf = new Map(road.map(q => [q.id, q.x]));

    // The groups: a line before a rider whose gap to the one directly ahead is over GROUP_LINK_M and has been held
    // GROUP_HOLD_MS. A gap that closes (no stretch over GROUP_LINK_M there any more) drops its timer at once.
    // Final review I1 (27 Nov 2026): the timer belongs to the stretch of empty road between two groups (`split`: one
    // {f, r, since} per gap, f and r the x of the riders ahead of and behind it), not to the riders on either side.
    // Keyed by the riders ahead of it (the ruling before), a rider moving from one group to the other, a rider first
    // seen, a ghost whose data came back elsewhere or a plan swap restarted it, and groups 90-200 m apart merged for
    // 30 s (a dropped rider got his countdown back). So each gap of the last step hands its timer on to the gap of
    // this step that covers most of the same stretch of road, and a gap takes the oldest timer handed to it. The
    // stretches are compared on the course, not from my place (re-review, 28 Nov 2026, the user: "measure the gaps on
    // the course"): x is measured from me, so when I am the rider crossing a gap my end of the old and the new gap
    // both sit at 0 and they did not overlap (the old timer was lost, and a pair held 94 m apart joined my group).
    // So the last step's gaps are moved by `shift`, the median move of the other riders live in both steps (me riding
    // away from them moves them all alike). One shift for all old gaps is a known residual (re-review sweep, 28 Nov
    // 2026: 10 of about 4800 random scenarios, about 8 s of false merge; 443 before the shift): when I am in one of two
    // groups and a rider reaches a short group, a held gap beyond it can win the hand-over. A frame per gap (the
    // move of the riders beside it) would remove it:
    // - a rider crossing a gap cuts it in two; the larger piece keeps the timer, the other is a new gap (he leaves his
    //   group as any rider does, after 30 s). Once he reaches the other side, his gap closes and the one he left
    //   behind him covers the old stretch again: it takes the old timer (both groups stay apart);
    // - riders joining, leaving (a plan swap, a finish) or rotating on either side move the gap's ends by a few metres
    //   at most: it keeps its timer;
    // - a gap no gap of the last step hands a timer to is new: it waits GROUP_HOLD_MS, unless a rider beside it is new
    //   to the road (live now, not live in the last step: first seen, a ghost whose data is back more than
    //   GROUP_LINK_M from his projected place, added by a plan swap; a ghost back near it rode on as projected and his
    //   gaps wait as anyone's, re-review 28 Nov 2026). His gaps count as held (a cold start for him): he has no history to wait for, and he must not merge
    //   groups that are apart nor sit in one he is not near. The cold start of a fresh state (no road order yet) is the
    //   case where everyone is new. A rider whose data dropped for a step inside a gap keeps that gap's timer, held or
    //   not: the old gap hands it on first.
    // The finished riders leave the road but no gap behind them moves, so a finish merges nothing (ledger ruling, 27
    // Nov 2026). Gaps that close for a moment because a rider between two groups is within GROUP_LINK_M of both (a
    // bridge) do close: the groups are linked then, and the gap that opens again after him is new (spec Goal 1).
    const moves = [...live].filter(([id]) => id !== selfId && Object.hasOwn(old.rem, id) && oldX.has(id))
        .map(([id, x]) => x - oldX.get(id)).sort((a, b) => a - b);
    const mid = moves.length >> 1;
    const shift = moves.length === 0 ? 0 : moves.length % 2 ? moves[mid] : (moves[mid - 1] + moves[mid]) / 2;
    const isNew = id => live.has(id) && !Object.hasOwn(old.rem, id) &&
        !(old.ghosts[id] && oldX.has(id) && Math.abs(live.get(id) - (oldX.get(id) + shift)) <= gp.GROUP_LINK_M);
    const cuts = [];
    for (let i = 1; i < road.length && !oneGroup; i++) {
        if (road[i - 1].x - road[i].x > gp.GROUP_LINK_M) {
            cuts.push({i, f: road[i - 1].x, r: road[i].x, fresh: isNew(road[i - 1].id) || isNew(road[i].id)});
        }
    }
    const overlap = (a, b) => Math.min(a.f + shift, b.f) - Math.max(a.r + shift, b.r);     // a: a gap of the last step
    const handed = cuts.map(() => Infinity);
    for (const o of old.split) {
        let best = -1;
        let most = 0;
        cuts.forEach((c, k) => {
            const v = overlap(o, c);
            if (v > most) {                                  // a tie goes to the gap ahead
                most = v;
                best = k;
            }
        });
        if (best >= 0) {
            handed[best] = Math.min(handed[best], o.since);
        }
    }
    const split = cuts.map((c, k) => ({f: c.f, r: c.r,
                                       since: handed[k] < Infinity ? handed[k] : c.fresh ? now - gp.GROUP_HOLD_MS : now}));
    const lineAt = new Set(cuts.filter((c, k) => now - split[k].since >= gp.GROUP_HOLD_MS).map(c => c.i));
    const groups = [];
    for (let i = 0; i < road.length; i++) {
        const q = road[i];
        if (groups.length === 0 || lineAt.has(i)) {
            groups.push({ids: [], ghost: []});
        }
        const gr = groups[groups.length - 1];
        gr.ids.push(q.id);
        if (ghosts[q.id]) {
            gr.ghost.push(q.id);
        }
    }
    const groupOf = id => groups.findIndex(g => g.ids.includes(id));

    // The time rider: the `needed`-th of the finished riders, then the road order; the last one when fewer. A bad
    // `needed` (0, negative, not a number) counts as 1.
    const order = [...finished, ...road.map(q => q.id)];
    const need = Math.max(1, Math.floor(needed) || 1);
    let timeId = order.length > 0 ? order[Math.min(need, order.length) - 1] : null;
    let outside = false;
    let ahead = false;
    let isDone = false;
    let ref = null;
    // The climb freeze (`freeze`: the real hill): the time rider and my outside state stay as they were, so a short
    // split on the climb does not throw me out (spec, "Climb freeze, exactly"). Not once my real gap to the frozen time
    // rider's group (the pair `me` measures: its last rider to me behind it, me to its first rider ahead of it) is
    // over GROUP_FREEZE_M: then the live groups decide, for this step (user, 28 Nov 2026). Within it nothing changes.
    // Really in that group I am inside at once (re-review, 28 Nov 2026: a rider back in the group on the hill stayed
    // outside with no gap to show, `GAP –`, to its end); then the carried state is "inside".
    let frozen = freeze && old.timeId !== null && xOf.has(old.timeId);
    if (frozen) {
        const fr = groupOf(old.timeId);
        const mine = groupOf(selfId);
        if (mine >= 0 && mine !== fr) {
            const fids = groups[fr].ids;
            const m = mine < fr ? xOf.get(selfId) - xOf.get(fids[0]) : xOf.get(fids[fids.length - 1]) - xOf.get(selfId);
            frozen = m <= gp.GROUP_FREEZE_M;
        }
    }
    if (frozen) {
        timeId = old.timeId;                                 // frozen: the time rider and my outside state stay
        outside = old.outside && groupOf(selfId) !== groupOf(timeId);     // back in its group: inside at once
        ref = groupOf(timeId);
        const mine = groupOf(selfId);
        ahead = outside && mine >= 0 && mine < ref;          // ... the direction is where my group really is
    } else if (timeId !== null && done.has(timeId)) {
        isDone = true;                                       // the team's time is set
    } else if (timeId !== null) {
        ref = groupOf(timeId);
        const mine = groupOf(selfId);
        outside = mine >= 0 && mine !== ref;
        ahead = outside && mine < ref;
    }

    // Gaps, in metres and seconds, from each group to the reference group; mine alongside.
    let me = null;
    const gaps = {};
    if (ref !== null) {
        const refIds = groups[ref].ids;
        const gapS = id => id === selfId ? 0 : ent[id]?.gapS;
        const gap = (front, rear) => {
            const m = xOf.get(front) - xOf.get(rear);
            const a = gapS(front);
            const b = gapS(rear);
            const v = ent[rear]?.speedKmh;
            let s = null;
            if (typeof a === 'number' && typeof b === 'number') {
                s = Math.abs(a - b);
            } else if (typeof v === 'number' && v >= gp.GROUP_MIN_KMH) {
                s = m / (v / 3.6);
            }
            return {m: Math.round(m), s: s === null ? null : Math.round(s)};
        };
        const first = refIds[0];
        const last = refIds[refIds.length - 1];
        for (let i = 0; i < groups.length; i++) {
            if (i === ref) {
                continue;
            }
            const ids = groups[i].ids;
            gaps[i] = i > ref ? {...gap(last, ids[0]), ahead: false}
                              : {...gap(ids[ids.length - 1], first), ahead: true};
        }
        // The direction from where my group really is. Outside without a gap (null) only when my own place is missing
        // (frozen outside with no position of mine on the road): back in the reference group I am inside at once.
        const mine = groupOf(selfId);
        if (outside && mine >= 0 && mine !== ref) {
            me = mine < ref ? gap(selfId, first) : gap(last, selfId);
        }
    }

    return {split, ghosts, finished, groups, ref, timeId, outside, ahead, me, gaps, done: isDone, road, rem};
}
