// The rotation table and what the recording keeps of a turn step (turns.mjs re-exports all of it): display and
// recording logic, not the core. Moved out of turns.mjs (27 Nov 2026), which keeps its 500-line budget.

// True while the climb display waits for its end after the hill (and its descent) is over.
export const afterHill = st => !!st.disp && st.hill?.mode !== 'pause';


// The rotation table (spec §2 "Rotation table"): the plan in order from the owner (from #1 without
// one). Everyone keeps his slot, with his state: 'gone' (started, not in the group, not the owner),
// 'hanging' (cut off behind a full gap), 'out' (sitting out after a skip), else 'line'. A rider both
// gone and hanging is gone. Gone riders go below the dashed line, in plan order. The first hanging
// row has the gap's metres, not the owner's (his row shows his clock). Before the start everyone is
// in the line. My own row (selfId) is never gone: my presence follows my own data.
// Road groups (spec 2026-11-27 road groups, Goal 4, layout B), once started and the groups state has riders: the
// groups top to bottom in road order, the finished riders (finish order) before them as one block. The reference
// group is the rotation above, from its owner (hanging and out in their slots; a ghost whose data stopped
// GROUP_HOLD_MS ago is out of the rotation, 'gone' in his slot); every other group in plan order, state 'group',
// its first row with its gap to the reference group (`gap` {m, s, ahead}). Plan riders in no group and not
// finished ('gone', no data) last. Each row also has `group` (index into st.groups.groups, null for finished and
// gone riders), `groupFirst` (a line above it: the first row of every block but the table's first), `ref` (in the
// reference group; without groups: in the rotation), `finished`, `ghost` (data stopped, at his last place) and
// `pull` (the value cell may show his plan pull: not once he is past the line, nor for anyone once the team's time
// is set). `pulling` (bold, the front) only in the reference group: an owner frozen in another group is not.
// With no reference group (the team's time is set) my row, in no group, is a block of its own.
export function turnTable(plan, {st, started, selfId = null}) {
    const riders = plan?.riders || [];
    const pi = riders.findIndex(r => r.id === st.front?.puller);
    const start = Math.max(0, pi);
    const here = new Set(st.present || []);
    const hang = new Set(st.hanging || []);
    const rows = riders.map((_, k) => {
        const i = (start + k) % riders.length;
        const rider = riders[i];
        const gone = started && i !== pi && rider.id !== selfId && !here.has(rider.id);
        const state = !started ? 'line' : gone ? 'gone' : hang.has(rider.id) ? 'hanging' :
            Object.hasOwn(st.out || {}, rider.id) ? 'out' : 'line';
        return {rider, number: i + 1, pulling: i === pi, present: state !== 'gone', state, gapM: null,
                group: null, groupFirst: false, ref: state !== 'gone', gap: null, finished: false, ghost: false,
                pull: true};
    });
    const gs = st.groups;
    const grouped = started && !!gs && (gs.groups.length > 0 || gs.finished.length > 0);
    const table = grouped ? byGroups(rows, gs, selfId) :
        [...rows.filter(r => r.present), ...rows.filter(r => !r.present).sort((a, b) => a.number - b.number)];
    const first = table.find(r => r.state === 'hanging' && !r.pulling);
    if (first) {
        first.gapM = st.cut?.m ?? null;
    }
    return table;
}


// turnTable's rows (in rotation order, with today's states) in road groups.
function byGroups(rows, gs, selfId) {
    const byId = new Map(rows.map(r => [r.rider.id, r]));
    const placed = new Set();
    const table = [];
    const block = (list, mark) => {
        const at = table.length;
        for (const r of list) {
            if (r && !placed.has(r)) {
                placed.add(r);
                table.push(Object.assign(r, mark(r)));
            }
        }
        if (table.length > at && at > 0) {
            table[at].groupFirst = true;
        }
        return table.length > at ? table[at] : null;
    };
    // Once the team's time is set nobody on the road has a pull to call.
    const pull = !gs.done;
    block(gs.finished.map(id => byId.get(id)),
          () => ({state: 'finished', present: false, ref: false, finished: true, pulling: false, pull: false}));
    const inGroup = new Set(gs.groups.flatMap(g => g.ids));
    gs.groups.forEach((g, gi) => {
        const ids = new Set(g.ids);
        const ghost = new Set(g.ghost);
        if (gi === gs.ref) {
            // The rotation: rotation order; me without data and no ghost in my slot here (my row is never gone).
            block(rows.filter(r => ids.has(r.rider.id) || (r.rider.id === selfId && !inGroup.has(selfId))),
                  r => ({group: gi, ref: true, ghost: ghost.has(r.rider.id), pull}));
        } else {
            const head = block(rows.filter(r => ids.has(r.rider.id)).sort((a, b) => a.number - b.number),
                               r => ({group: gi, state: 'group', present: false, ref: false, pulling: false,
                                      ghost: ghost.has(r.rider.id), pull}));
            if (head) {
                head.gap = gs.gaps?.[gi] ?? null;
            }
        }
    });
    // The rest: me (no reference group to sit in) as a block of my own, then the plan riders without data, in plan
    // order (below the dashed line).
    const rest = rows.filter(r => !placed.has(r));
    block(rest.filter(r => r.state !== 'gone'), () => ({ref: false, pulling: false, pull}));
    table.push(...rest.filter(r => r.state === 'gone').sort((a, b) => a.number - b.number)
                       .map(r => Object.assign(r, {ref: false, pulling: false, pull})));
    return table;
}


// Whether the table shows the ride (turnTable's `started`) rather than the plan: an owner, or the road in pieces
// (more than one group, or riders past the line) without one, as when everyone rides alone (a reference group of
// one has no owner). One group without an owner is the start or a regroup: the plan as before the start. Never while
// I stand still.
export function tableStarted(st, {reason}) {
    if (reason === 'still') {
        return false;
    }
    const g = st.groups;
    return st.front?.puller != null || (!!g && (g.groups.length > 1 || g.finished.length > 0));
}


// What the recording keeps of a step (det.turn): this step's change only, the climb display with its
// trigger (quiet: after the hill; the windows' 'regroup', or the provisional countdown when det.prov
// is true), who hangs and who sits out.
export function turnDet(st) {
    const c = st.change;
    return {change: c ? {kind: c.kind, ...(c.class ? {class: c.class} : {}), ...(c.via ? {via: c.via} : {}), from: c.from, to: c.to}
        : null,
            disp: st.disp ? {why: st.disp.why, at: st.disp.at, ...(afterHill(st) ? {quiet: true} : {})} : null,
            hanging: [...(st.hanging || [])],
            out: Object.keys(st.out || {}),
            // The in-line score (inline.mjs): who is out of the line and `id`, the rider whose gap cut them off this step
            // (`id`: an ID key anywhere for the server's Remove a rider, server/logs.mjs ID_KEYS).
            line: {out: [...(st.hanging || [])], id: st.cut?.id ?? null},
            // The waiting rider: his signals and observed values; with the change score (params.change) its score, threshold
            // and terms (changescore.mjs scoreTakes).
            ...(st.wait ? {wait: {id: st.wait.id, on: [...st.wait.on], ...(st.wait.obs ? {obs: {...st.wait.obs}} : {}),
                                  ...(st.wait.tm ? {sc: st.wait.sc, th: st.wait.th, tm: [...st.wait.tm]} : {})}} : {})};
}

// What the recording keeps of the finish score (det.fin): score, need, ind, obs of the last sample; why = the
// reason the finish went on ('chaos' | 'line'), kept while the latch holds, null while it is off; null with 'fixed'.
export const finDet = st => (st.fin ? {...st.fin.out.det, why: st.finish ? st.fin.cause ?? null : null,
                                       ind: [...st.fin.out.det.ind]} : null);

// What the recording keeps of the live terrain (det.terrain): its hill, scores and indicators; null in 'profile'.
export const terrainDet = st => (st.live ? {...st.live.out.hill, score: [...st.live.out.det.score],
                                            ind: st.live.out.det.ind.map(k => [...k])} : null);
