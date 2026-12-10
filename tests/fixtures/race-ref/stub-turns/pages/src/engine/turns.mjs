// A made-up stand-in for turns.mjs, for the race reference's adapter of the turn clocks. `stub`
// says what the engine reports: the shown puller (0-based plan index, `puller`; null none), with
// `onlyFiltered` only while the power filter is on (the step's `filter`), the display, who is
// present and who hangs (plan indexes), a view. `stub.calls` keeps every step's arguments,
// `stub.status` every turnsStatus call's options. `prov` ({puller: plan index, toMy}): the
// provisional view turnsStatus gives while its `provisional` option is on (else none). `endGaps`: the state's
// end gaps ({onlyCritical, sprint}) from the tick index `endGapsFrom` on; null: no such key (an older checkout).
// `scoreFinish`: which finishRule runs the finish score (the state's `fin` an object, as turns.mjs under 'score'):
// 'score' given or, without the option, the default `scoreDefault`; null: none at all (a checkout without it).
// `groups`: the road groups state (groups.mjs shape: {groups: [{ids, ghost}], ref, timeId, outside, ...}) the state
// carries, or a function of the step number n (1-based) giving it; null: no `groups` key (a checkout without road groups).
// `carried`: every plan swap (carryTurns) as {n, sig}.
export const stub = {puller: null, onlyFiltered: false, disp: false, present: [0, 1, 2], hanging: [], view: null, calls: [],
                     prov: null, status: [], endGaps: null, endGapsFrom: 0, scoreFinish: null, scoreDefault: 'fixed',
                     groups: null, carried: []};

// The mod's plan swap (paceline.mjs loadPlan before the pipeline): kept in `stub.carried` as {n: the steps so far, sig}.
export function carryTurns(st, plan) {
    stub.carried.push({n: st.n, sig: plan.sig});
    return st;
}

export function initialTurns() {
    return {n: 0, front: {puller: null}, present: [], hanging: [], disp: null, hill: {mode: null}};
}

export function turnsStep(prev, args) {
    stub.calls.push(args);
    const ids = args.plan.riders.map(r => String(r.id));
    const show = stub.puller !== null && (!stub.onlyFiltered || args.filter === true);
    return {state: {n: prev.n + 1, front: {puller: show ? ids[stub.puller] : null}, present: stub.present.map(i => ids[i]),
                    hanging: stub.hanging.map(i => ids[i]), disp: stub.disp ? {at: args.now} : null,
                    hill: {mode: args.terrain?.hill && !args.terrain.hill.roller ? 'pause' : null},
                    locked: false, finish: false, still: {still: false},
                    fin: stub.scoreFinish && (args.finishRule ?? stub.scoreDefault) === 'score' ? {score: 0} : null,
                    ...(stub.endGaps && prev.n >= stub.endGapsFrom ? {endGaps: {...stub.endGaps}} : {}),
                    ...(stub.groups ? {groups: typeof stub.groups === 'function' ? stub.groups(prev.n + 1) : stub.groups} : {})}, self: null};
}

// What the recorder keeps of the groups state, as turns.mjs exports it (groups.mjs groupsDet).
export function groupsDet(st) {
    return {g: st.groups.map(g => g.ids), ref: st.ref, time: st.timeId == null ? [] : [st.timeId], out: st.outside,
            ahead: st.ahead, done: !!st.done};
}

export function turnsStatus(st, opts = {}) {
    stub.status.push(opts);
    if (stub.prov && opts.provisional) {
        return {view: {provisional: true, puller: opts.plan.riders[stub.prov.puller], mine: false, toMyPullS: stub.prov.toMy,
                       elapsedS: 5}, reason: null};
    }
    return stub.view ? {view: stub.view, reason: null} : {view: null, reason: 'nofront'};
}
