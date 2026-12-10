// Own pull time (user idea, 30 Nov 2026): the countdown counts a rider's own last pull instead of his
// plan, but only while he is stable (his last OWN_N pulls lie within OWN_TOL_S of each other). A rider
// who swings between short and long pulls keeps his plan. Why: in a simulation on the references of
// eight races (30 Nov 2026) the own time with this filter was nearer the real start of my pull in the
// last 90 s before it than the plan (13 s against 15 s median, 46 % against 40 % within 10 s); always
// the own time was worse where riders swing (F26, F19). A pull's length is start to start: from the
// owner's since to the next owner's since, so it holds the change and gets no allowance. On since the
// user's "ja" (1 Dec 2026), after the engine replay of 63 rider views (9 recorded, 54 made up): last
// 90 s before my pull unchanged (14 s median), every shown second 43 -> 36 s; OWN_ON 0 gives the plan's
// countdown back (analyser: own.OWN_ON=0).
// Pure logic (no DOM, no Sauce imports).
//
// State (turns state `own`, in memory only; the turns state starts without it):
//   {pulls: {id: [s, ...]} (oldest first, at most OWN_KEEP), skip, rec, skipWas}
//   skip:    the owner whose running pull is not recorded (the start puller with his bonus, a first owner after a
//            reset, whose since is only when this window saw him, the climb display's leader), else null.
//   rec:     the rider whose pull the last change recorded, skipWas: the skip owner the last change passed by; a
//            return (that change taken back) uses both to put things back.

export const OWN_ON = 1;          // 1: use the own time of stable riders, 0: the plan's
export const OWN_N = 2;           // how many of his last pulls must agree (2 to OWN_KEEP)
export const OWN_TOL_S = 20;      // ... within this many seconds of each other (max - min)
export const OWN_MEAN = 0;        // 1: count the mean of those pulls, 0: his last one
export const DEFAULTS = Object.freeze({OWN_ON, OWN_N, OWN_TOL_S, OWN_MEAN});
// Memory: the pulls kept per rider; OWN_N may not ask for more (params.mjs checks it).
export const OWN_KEEP = 5;

const EMPTY = Object.freeze({pulls: {}, skip: null, rec: null, skipWas: null});

// The pulls {id: [s, ...]} with one more pull of `id`, `s` seconds long.
export function ownRecord(pulls, id, s) {
    return {...pulls, [id]: [...(pulls[id] ?? []), s].slice(-OWN_KEEP)};
}

// The pulls without the last one of `id`.
export function ownUndo(pulls, id) {
    return pulls[id]?.length ? {...pulls, [id]: pulls[id].slice(0, -1)} : pulls;
}

// The state after this step's change {kind, from, to} (null: none), with the owner's front before it (prevFront)
// and after it (front); `climb`: the climb display ran before or after the change (its leader's stint is no pull).
// The race start ('start') clears what was recorded before it (a warm-up with the plan loaded); the start puller's
// and a first owner's pull are not recorded (skip); a change records the old owner's pull, start to start; a return
// takes back what the change it undoes did.
export function ownBook(own, {change, prevFront, front, climb = false}) {
    const o = own ?? EMPTY;
    if (!change) {
        return o;
    }
    if (change.kind === 'return') {
        return {pulls: o.rec === change.to ? ownUndo(o.pulls, change.to) : o.pulls,
                skip: o.skipWas === change.to ? change.to : null, rec: null, skipWas: null};
    }
    if (change.from == null || change.kind === 'climb') {
        return {pulls: change.kind === 'start' ? {} : o.pulls, skip: change.to, rec: null, skipWas: null};
    }
    const from = change.from;
    const s = prevFront?.puller === from && prevFront.since != null && front?.since != null ?
        Math.round((front.since - prevFront.since) / 1000) : null;   // whole seconds, as the clocks count
    if (from === o.skip || climb || !(s > 0)) {
        return {pulls: o.pulls, skip: null, rec: null, skipWas: from === o.skip ? from : null};
    }
    return {pulls: ownRecord(o.pulls, from, s), skip: null, rec: from, skipWas: null};
}

// {id: s}: the expected pull length of each stable rider; riders not in it count their plan. {} when off.
export function ownExpected(own, params = null) {
    const p = {...DEFAULTS, ...(params ?? {})};
    if (!p.OWN_ON || !own?.pulls) {
        return {};
    }
    const n = p.OWN_N;
    const out = {};
    for (const [id, list] of Object.entries(own.pulls)) {
        if (list.length < n) {
            continue;
        }
        const last = list.slice(-n);
        if (Math.max(...last) - Math.min(...last) <= p.OWN_TOL_S) {
            out[id] = p.OWN_MEAN ? last.reduce((a, b) => a + b, 0) / n : last.at(-1);
        }
    }
    return out;
}
