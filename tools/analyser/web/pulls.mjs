// The Pull page's data: the reference's pulls of a race with the false pulls of run A and B per pull, and a window
// around one pull with the riders involved. A false pull: inside a reference turn, outside the change allowance around
// each turn start ([start - RUN_ON_S, start + CHANGE_ALLOWANCE_S), 3 s before to 10 s after), the engine shows a
// puller who is neither 0 nor the turn's rider for at least FALSE_MIN_S seconds in a row (one rider, one turn); from
// STALL_S seconds on it is also a stall. Judged against the turn's rider, as score.mjs judges the puller. Answers hold
// plan positions and view ids only; a side whose run cannot be had is {run: null, error} and its false pulls null.
import {alignLadder} from '../../race-ref/ladder.mjs';
import {CHANGE_ALLOWANCE_S, RUN_ON_S, planValueAt} from '../../race-ref/reference.mjs';
import {STALL_S} from '../../race-ref/score.mjs';
import {effectiveSections} from '../flags.mjs';
import {DEFAULT_RUNS, accountOf, pickView, referenceOf, resolveSide, runSide, terrainOf} from './data.mjs';
import {gapAhead} from './static/lib/gapahead.js';

export const FALSE_MIN_S = 3;                    // a wrong shown puller this many seconds in a row is a false pull
const BEFORE_S = 20;                             // the pull window: from this long before the turn's start
const AFTER_S = 10;                              // to this long after its end
const round1 = v => Math.round(v * 10) / 10;
const whole = v => (v === null || v === undefined ? null : Math.round(v));
const tenth = v => (v === null || v === undefined ? null : round1(v));


// The false pulls of an engine's puller (pul[s]: a plan position, 0 or null for none) against the reference turns
// ([{who, start, end}] in order): [{fromS, toS, lengthS, shown, due, startedS, stall}]. shown the engine's puller, due
// the turn's rider, startedS the second the engine switched to shown (the last s <= fromS with pul[s-1] !== pul[s], 0
// when there is none), stall lengthS >= STALL_S. A run ends at a turn's end, at a judged-out second and where the
// shown rider changes.
export function falsePulls(pul, turns) {
    const allowed = s => turns.some(u => s >= u.start - RUN_ON_S && s < u.start + CHANGE_ALLOWANCE_S);
    const startedOf = fromS => {
        for (let s = fromS; s >= 1; s--) {
            if (pul[s - 1] !== pul[s]) {
                return s;
            }
        }
        return 0;
    };
    const list = [];
    for (const t of turns) {
        let run = null;
        const close = () => {
            if (run && run.toS - run.fromS + 1 >= FALSE_MIN_S) {
                const lengthS = run.toS - run.fromS + 1;
                list.push({fromS: run.fromS, toS: run.toS, lengthS, shown: run.shown, due: t.who,
                           startedS: startedOf(run.fromS), stall: lengthS >= STALL_S});
            }
            run = null;
        };
        for (let s = t.start; s <= t.end; s++) {
            const w = pul[s];
            if (!w || w === t.who || allowed(s)) {
                close();
            } else if (run && run.shown === w) {
                run.toS = s;
            } else {
                close();
                run = {fromS: s, toS: s, shown: w};
            }
        }
        close();
    }
    return list;
}


// The false pulls of A and B as one list: [{...pull, in: 'A' | 'B' | 'both', A, B}] sorted by fromS (A before B on a
// tie). A pull of A and one of B that overlap by at least one second are one row, `both`, with A's seconds and rider
// on top (an A pull takes the unmatched B pull it overlaps most, the earlier one on a tie). A pull left without a
// partner keeps its own row; it is `both` as well when it overlaps any pull of the other side, so `A` means A was
// wrong there and no false pull of B overlaps it (and `B` the same way round). A and B: each side's own false pull on
// the row ({fromS, toS, lengthS, shown, due, startedS, stall}) or null; a pair has both, an unpaired pull only its own
// side's, also when it is `both`. Whose seconds a row shows is read there, never from the top-level fields.
export function matchFalse(listA, listB) {
    const used = new Set();
    const rows = [];
    const overlap = (x, y) => Math.min(x.toS, y.toS) - Math.max(x.fromS, y.fromS) + 1;
    const own = f => ({fromS: f.fromS, toS: f.toS, lengthS: f.lengthS, shown: f.shown, due: f.due, startedS: f.startedS,
                       stall: f.stall});
    for (const a of [...listA].sort((x, y) => x.fromS - y.fromS)) {
        let best = -1;
        listB.forEach((b, k) => {
            if (!used.has(k) && overlap(a, b) >= 1 &&
                (best < 0 || overlap(a, b) > overlap(a, listB[best]) ||
                 (overlap(a, b) === overlap(a, listB[best]) && b.fromS < listB[best].fromS))) {
                best = k;
            }
        });
        if (best >= 0) {
            used.add(best);
        }
        rows.push({...a, in: best >= 0 || listB.some(b => overlap(a, b) >= 1) ? 'both' : 'A',
                   A: own(a), B: best >= 0 ? own(listB[best]) : null});
    }
    listB.forEach((b, k) => {
        if (!used.has(k)) {
            rows.push({...b, in: listA.some(a => overlap(a, b) >= 1) ? 'both' : 'B', A: null, B: own(b)});
        }
    });
    return rows.sort((x, y) => x.fromS - y.fromS);
}


// The race, its reference, the two sides resolved and read for the view (fields), the view: what both answers start
// from. A side: {side: {run, state} | {run: null, error}, stored} (stored null for a side that cannot be had).
function prepare(stores, {race: raceKey, view: viewIn, a, b, dataDir, repo}, fields) {
    const {runs, inputs, ctx} = stores;
    const race = ctx.races.get(raceKey);
    if (!race) {
        throw new Error(`no race ${raceKey} in the input store`);
    }
    const ref = referenceOf(inputs, raceKey);
    const resolved = {A: resolveSide(runs, a ?? DEFAULT_RUNS.a, {dataDir, repo}),
                      B: resolveSide(runs, b ?? DEFAULT_RUNS.b, {dataDir, repo})};
    const {view, known} = pickView({runs, inputs}, race, viewIn, resolved);
    const sides = {};
    for (const k of ['A', 'B']) {
        const r = runSide({runs, ctx}, resolved[k], view, fields);
        sides[k] = r.run ? {side: {run: r.run, state: r.state}, stored: r.stored} : {side: r, stored: null};
    }
    return {race, ref, view, known, sides};
}


// A side's false pulls over the reference's turns; null when the side cannot be had or its run stored no puller.
const falseOf = (x, turns) => (Array.isArray(x.stored?.pul) ? falsePulls(x.stored.pul, turns) : null);


// The Pull page's list: {race, view, N, A, B, turns: [{i, who, start, end, s, planS, planW, falseA, falseB}],
// falsePulls}. turns the reference's turns (i its index there, for pullWindow), falseA / falseB the number of that
// side's false pulls in the turn (null for a side that cannot be had); filter 'false' keeps the turns holding a false
// pull of A or B. falsePulls: matchFalse of A's and B's lists (a side that cannot be had adds none, so with one side the
// rows are all that side's). A and B: {run, state} or {run: null, error}.
export function pullList(stores, {race, view, a = DEFAULT_RUNS.a, b = DEFAULT_RUNS.b, filter = 'all', dataDir, repo} = {}) {
    if (filter !== 'all' && filter !== 'false') {
        throw new Error(`pulls: filter must be all or false, not ${JSON.stringify(filter)}`);
    }
    const p = prepare(stores, {race, view, a, b, dataDir, repo}, ['pul']);
    const T = p.ref.turns;
    const lists = {A: falseOf(p.sides.A, T), B: falseOf(p.sides.B, T)};
    const inTurn = (list, t) => (list ? list.filter(f => f.fromS >= t.start && f.toS <= t.end).length : null);
    let turns = T.map((t, i) => ({i, who: t.who, start: t.start, end: t.end, s: t.s, planS: t.planS, planW: t.planW,
                                  falseA: inTurn(lists.A, t), falseB: inTurn(lists.B, t)}));
    if (filter === 'false') {
        turns = turns.filter(t => t.falseA || t.falseB);
    }
    return {race, view: p.view, N: p.ref.N, A: p.sides.A.side, B: p.sides.B.side, turns,
            falsePulls: matchFalse(lists.A ?? [], lists.B ?? [])};
}


// The engine's puller of one side over a turn: the riders it shows wrongly there (its false pulls' riders), else the
// rider it shows most there (the lower position on a tie); [] for a side that cannot be had or shows nobody.
function pullersOf(x, turn, turns) {
    const pul = x.stored?.pul;
    if (!Array.isArray(pul)) {
        return [];
    }
    const wrong = falsePulls(pul, turns).filter(f => f.fromS >= turn.start && f.toS <= turn.end).map(f => f.shown);
    if (wrong.length) {
        return [...new Set(wrong)];
    }
    const n = new Map();
    for (let s = turn.start; s <= turn.end; s++) {
        if (pul[s]) {
            n.set(pul[s], (n.get(pul[s]) ?? 0) + 1);
        }
    }
    const most = [...n].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0];
    return most ? [most[0]] : [];
}


// The window around turn i: {race, view, N, i, turn, fromS, toS, A, B, riders, lanes, terrain, sections}, fromS..toS = [turn.start - 20,
// turn.end + 10] cut to [0, N - 1]. riders: the turn's rider (role due), the engine's puller of A and B (pulA, pulB;
// see pullersOf) and the riders directly ahead and behind each of them in road order (gap_m at turn.start, smaller is
// further ahead; role ahead when directly ahead of one of them, else behind), in road order (riders without a gap_m
// at turn.start last, by position); each {pos, role, planW, power, draft, gap_m, gapAhead} with the columns over the
// window (power and draft whole, gap_m and gapAhead to 1 decimal, null where the recording has no row). role: the
// rider's roles joined by a space (e.g. 'due pulA pulB'). gapAhead: its gap_m minus that of the rider next ahead of
// it on the road at that second (any rider of the recording; null in front). riders is [] for a view gone from the
// input store. A and B: {run, state, account} (account: data.mjs accountOf, the side's run has the change account) or
// {run: null, error}. lanes: {due (the plan ladder, alignLadder), front, pulA, pulB, sigA, sigB, chgA, chgB} over the
// window, a side's lane null when the side
// cannot be had or its run did not store the field (x.sig, x.chg: an old engine). terrain: data.mjs terrainOf over the window. sections:
// as elementData's, {confirmed: the race's
// sections, flags: those its flags imply}, whole (the page draws them over its window).
export function pullWindow(stores, {race, view, a = DEFAULT_RUNS.a, b = DEFAULT_RUNS.b, i, dataDir, repo} = {}) {
    const p = prepare(stores, {race, view, a, b, dataDir, repo}, ['pul', 'x.sig', 'x.chg']);
    const T = p.ref.turns;
    if (!Number.isInteger(i) || i < 0 || i >= T.length) {
        throw new Error(`pulls: turn must be a whole number from 0 to ${T.length - 1}`);
    }
    const N = p.ref.N;
    const t = T[i];
    const fromS = Math.max(0, t.start - BEFORE_S);
    const toS = Math.min(N - 1, t.end + AFTER_S);
    const len = toS - fromS + 1;
    const cut = v => (Array.isArray(v) ? v.slice(fromS, toS + 1) : null);

    const riders = [];
    if (p.known) {
        const rows = stores.pos.prepare(`SELECT s, pos, power, draft, gap_m FROM rider_s
                                         WHERE race = ? AND recording = ? AND s BETWEEN ? AND ? ORDER BY pos, s`)
            .all(race, p.known.recording, fromS, toS);
        const cols = new Map();
        for (const r of rows) {
            if (!cols.has(r.pos)) {
                cols.set(r.pos, {power: new Array(len).fill(null), draft: new Array(len).fill(null), gap_m: new Array(len).fill(null)});
            }
            const c = cols.get(r.pos);
            c.power[r.s - fromS] = r.power;
            c.draft[r.s - fromS] = r.draft;
            c.gap_m[r.s - fromS] = r.gap_m;
        }
        const at0 = t.start - fromS;
        const gapAt = k => cols.get(k)?.gap_m[at0] ?? null;
        const road = [...cols.keys()].filter(k => gapAt(k) !== null).sort((x, y) => gapAt(x) - gapAt(y) || x - y);
        const roles = new Map();
        const add = (k, role) => {
            if (!roles.has(k)) {
                roles.set(k, []);
            }
            if (!roles.get(k).includes(role)) {
                roles.get(k).push(role);
            }
        };
        add(t.who, 'due');
        pullersOf(p.sides.A, t, T).forEach(k => add(k, 'pulA'));
        pullersOf(p.sides.B, t, T).forEach(k => add(k, 'pulB'));
        const core = [...roles.keys()];
        const near = new Map();
        for (const k of core) {
            const at = road.indexOf(k);
            if (at < 0) {
                continue;
            }
            const ahead = road[at - 1];
            const behind = road[at + 1];
            if (ahead !== undefined && !roles.has(ahead)) {
                near.set(ahead, 'ahead');
            }
            if (behind !== undefined && !roles.has(behind) && !near.has(behind)) {
                near.set(behind, 'behind');
            }
        }
        const listed = [...road.filter(k => roles.has(k) || near.has(k)),
                        ...core.filter(k => !road.includes(k)).sort((x, y) => x - y)];
        const gaps = new Map([...cols].map(([q, c]) => [q, c.gap_m]));
        const aheadGap = (k, j) => gapAhead(gaps, k, j);
        for (const k of listed) {
            const c = cols.get(k);
            const blank = () => new Array(len).fill(null);
            riders.push({pos: k, role: roles.has(k) ? roles.get(k).join(' ') : near.get(k), planW: p.ref.planW ? planValueAt(p.ref, t.start, k, 'planW') : null,
                         power: c ? c.power.map(whole) : blank(), draft: c ? c.draft.map(whole) : blank(),
                         gap_m: c ? c.gap_m.map(tenth) : blank(),
                         gapAhead: c ? c.gap_m.map((v, j) => aheadGap(k, j)) : blank()});
        }
    }

    const field = (side, f) => cut(p.sides[side].stored?.[f]);
    // A side that can be had also says whether its run has the change account (data.mjs accountOf, the whole view).
    const sent = side => (p.sides[side].side.run ? {...p.sides[side].side, account: accountOf(p.sides[side].stored)}
        : p.sides[side].side);
    return {race, view: p.view, N, i,
            turn: {who: t.who, start: t.start, end: t.end, s: t.s, planS: t.planS, planW: t.planW},
            fromS, toS, A: sent('A'), B: sent('B'), riders,
            lanes: {due: cut(alignLadder(p.ref).due), front: cut(p.ref.front), pulA: field('A', 'pul'), pulB: field('B', 'pul'),
                    sigA: field('A', 'x.sig'), sigB: field('B', 'x.sig'), chgA: field('A', 'x.chg'), chgB: field('B', 'x.chg')},
            terrain: terrainOf(stores, {race, known: p.known, ref: p.ref, fromS, toS}),
            sections: {confirmed: p.race.sections, flags: effectiveSections(p.race).filter(s => s.source === 'flag')}};
}
