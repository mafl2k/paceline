// The data of the analyser's pages: what the local web server (serve.mjs) answers for the start page and for one
// element page, built from Part 2's query functions over the three stores. Every answer is in plan positions (#k) and
// view ids: of the input store only the races (path-free, their free-text notes and the recordings' notes and
// exclusion reasons left out), the views' positions and the references are read; the per-second rider rows come from
// race-positions.sqlite, which holds positions only. A run that cannot be had (no run store, an unknown name, no run of
// next yet, a run without the view) is that side's {error}; the other side still answers.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {alignLadder} from '../../race-ref/ladder.mjs';
import {effectiveSections, readRaces} from '../flags.mjs';
import {parseIdentity} from '../identity.mjs';
import {POSITIONS_FILE, listViews, openInputs} from '../inputs.mjs';
import {RUNS_FILE, listRuns, openRuns, readOutput} from '../runs.mjs';
import {figuresTable, isCounted, raceContext, resolveRun, stretchesOf, viewCheck, viewCheckPairs,
        viewState} from '../query.mjs';

// Per element page: the run outputs it draws (runEngine's out, x's keys as x.cut), the reference keys and the
// per-second rider columns of race-positions.sqlite (who: the view's own position or all positions; null: none).
// rider draws the inputs only and asks for no run.
export const PAGE_ELEMENTS = {
    countdown: {out: ['pul', 'prov', 'mine', 'toMy', 'el', 'chaos'], ref: ['ladderDue', 'front', 'turns', 'myCountdown'], inputs: null},
    line: {out: ['line', 'below', 'hang', 'x.cut'], ref: ['traffic'], inputs: {who: 'all', cols: ['gap_m']}},
    gap: {out: ['gap', 'gv', 'left', 'drops'], ref: ['drops'], inputs: {who: 'all', cols: ['gap_m', 'power', 'draft']}},
    groups: {out: ['grp', 'refN', 'timeP', 'outside', 'groups'], ref: [], inputs: {who: 'all', cols: ['gap_m']}},
    signals: {out: ['pul', 'x.sig', 'x.chg'], ref: ['ladderDue', 'front', 'turns'], inputs: null},
    terrain: {out: ['disp', 'x.terr'], ref: ['hills', 'ctx'], inputs: {who: 'self', cols: ['grade', 'altitude']}},
    finish: {out: ['fin', 'x.fin', 'left'], ref: ['raceS'], inputs: {who: 'self', cols: ['event_m']}},
    rider: {out: [], ref: [], inputs: {who: 'all', cols: ['power', 'draft', 'speed', 'gap_m', 'event_m', 'grade']}},
};

// The runs a page compares when it names none.
export const DEFAULT_RUNS = {a: 'v0.2.13', b: 'next'};

// Stored fields and reference keys that are lists, not one value per second: sent whole, never cut to the window and
// never compared second by second (every other stored field is per second and is cut, whatever its length; a
// reference key is cut when it is an array of length N).
const LISTS = new Set(['drops', 'turns', 'hills']);

// Reference keys of the view's own position: myCountdown is the reference's countdown[self] (the reference countdown
// of the rider the view is seen from), null for a view gone from the input store. Only that row is sent, never another
// position's.
const SELF_REF = {myCountdown: 'countdown'};
// Reference keys computed from the reference: ladderDue is the plan's ladder warped onto the real changes (race-ref
// ladder.mjs alignLadder `due`, the ladder page's 'ladder (due)'), one plan position per second, 0 before the first pull
// (user, 3 Dec 2026: the ladder shows best whether a blip is wrong or right).
const COMPUTED_REF = {ladderDue: ref => alignLadder(ref).due};

// The rider columns as sent: power and draft whole, grade to 3 decimals (Sauce's fraction, 0.034 = 3.4 %: kept a
// fraction, as recorded), the rest (distances, speed, altitude) to 1 decimal.
const WHOLE = new Set(['power', 'draft']);
const round1 = v => Math.round(v * 10) / 10;
const round3 = v => Math.round(v * 1000) / 1000;
const roundCol = (col, v) => (v === null || v === undefined ? null
    : WHOLE.has(col) ? Math.round(v) : col === 'grade' ? round3(v) : round1(v));

const NO_RUNS = `${RUNS_FILE} does not exist: no run was made yet (node tools/analyser/ask.mjs run --engine <engine>)`;
// Why a run name could not be looked up when races.json cannot be read: a fixed text, because readRaces' and Node's
// messages quote pieces of the file (a JSON error quotes the text around it, an unknown key is named), and the notes
// there may name people.
export const RACES_UNREADABLE = 'races.json could not be read: fix it, then reload';

// This checkout: the runner hash is that of its code, and a message about it may name its path.
const CHECKOUT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));


// A message as a page may see it: the data folder's path, the repository's the engines are named in (repo) and this
// checkout's left out. A path inside one of them goes out relative to it, the folder itself in words ('the data
// folder', 'the checkout'). The longest path is taken out first, so a folder inside another is named as itself.
export function withoutPaths(message, {dataDir = null, repo = null} = {}) {
    const dirs = [];
    for (const [dir, name] of [[dataDir, 'the data folder'], [repo, 'the checkout'], [CHECKOUT, 'the checkout']]) {
        if (typeof dir === 'string' && dir) {
            for (const d of new Set([dir, path.resolve(dir)])) {
                dirs.push([d.endsWith(path.sep) && d.length > 1 ? d.slice(0, -1) : d, name]);
            }
        }
    }
    dirs.sort((x, y) => y[0].length - x[0].length);
    let text = String(message);
    for (const [d, name] of dirs) {
        text = text.split(`${d}${path.sep}`).join('').split(d).join(name);
    }
    return text;
}


// Opens the run store (read-only; null when the file does not exist yet), the input store (read-only) and the
// positions file (read-only), with ctx = raceContext(inputs), and hands them to fn({runs, inputs, pos, ctx}). All are
// closed when fn returns or throws; when fn returns a promise, once it settles. Returns what fn returns.
export function withStores(dataDir, fn) {
    const open = [];
    const close = () => {
        for (const db of open.splice(0)) {
            try {
                db.close();
            } catch {
                // already closed
            }
        }
    };
    let result;
    try {
        const runs = fs.existsSync(path.join(dataDir, RUNS_FILE)) ? openRuns(dataDir) : null;
        if (runs) {
            open.push(runs);
        }
        const inputs = openInputs(dataDir);
        open.push(inputs);
        const posFile = path.join(dataDir, POSITIONS_FILE);
        if (!fs.existsSync(posFile)) {
            throw new Error(`${POSITIONS_FILE} does not exist: import the race data first`);
        }
        const pos = new DatabaseSync(posFile, {readOnly: true});
        open.push(pos);
        result = fn({runs, inputs, pos, ctx: raceContext(inputs)});
    } catch (e) {
        close();
        throw e;
    }
    if (result && typeof result.then === 'function') {
        return Promise.resolve(result).finally(close);
    }
    close();
    return result;
}


// The identity's settings and mode switches as module.KEY=value (modes as mode.name=value), in the identity's order.
function changesOf(identity) {
    const {params, modes} = parseIdentity(identity);
    const rows = [...Object.entries(params).flatMap(([mod, keys]) => Object.entries(keys).map(([k, v]) => [mod, k, String(v)])),
                  ...Object.entries(modes).map(([name, v]) => ['mode', name, v])];
    const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    rows.sort((a, b) => byName(a[0], b[0]) || byName(a[1], b[1]));
    return rows.map(([m, k, v]) => `${m}.${k}=${v}`);
}


// The race's reference as the input store holds it.
export function referenceOf(inputs, race) {
    const row = inputs.prepare('SELECT json FROM refs WHERE race = ?').get(race);
    if (!row) {
        throw new Error(`no reference of race ${race} in the input store`);
    }
    return JSON.parse(row.json);
}


// The recording entry a view of the race belongs to.
const recordingOf = (race, view) => race.recordings.find(r => r.view === view.recording) ?? null;


// What every page needs first: {races: [{key, N, train, sections (the count of the race's confirmed sections), views: [{id, pos, made, counted, chaosOnly, excluded, covS}]}],
// runs: [{id, identity, label, note, stale, changes}], defaults, elements}. A view's chaosOnly and excluded are its
// recording's flags (the exclusion's reason is free text and stays out); runs is [] without a run store. The second
// argument ({repo}) is taken for the routes' sake and not needed: a run's stale is against this checkout's runner.
export function metaData({runs, inputs, ctx}) {
    const races = [...ctx.races.values()].map(race => ({
        key: race.key,
        N: referenceOf(inputs, race.key).N,
        train: race.train,
        sections: race.sections.length,
        views: listViews(inputs, {race: race.key}).map(v => {
            const rec = recordingOf(race, v);
            return {id: v.id, pos: v.pos, made: v.id !== v.recording, counted: isCounted(race, v.id),
                    chaosOnly: Boolean(rec?.chaosOnly), excluded: Boolean(rec?.exclude), covS: v.covS};
        }),
    }));
    const list = runs ? listRuns(runs).map(r => ({id: r.id, identity: r.identity, label: `#${r.id} ${r.identity}`, note: r.note,
                                                   stale: r.stale, changes: changesOf(r.identity)})) : [];
    return {races, runs: list, defaults: {...DEFAULT_RUNS}, elements: Object.keys(PAGE_ELEMENTS)};
}


// Whether races.json in dataDir can be read as resolveRun reads it for its named references (a missing file has none).
function racesReadable(dataDir) {
    const file = path.join(dataDir, 'races.json');
    try {
        if (fs.existsSync(file)) {
            readRaces(fs.readFileSync(file, 'utf8'), {base: dataDir});
        }
        return true;
    } catch {
        return false;
    }
}


// A run spec resolved, or why not: {run} or {run: null, error}. A spec other than #<id> and next is first looked up
// among races.json's named references (query.mjs resolveRun): when that file cannot be read, the error is the fixed
// RACES_UNREADABLE, never the reader's message. The error names no path (withoutPaths: an unknown `next` names the
// repository the engines are looked up in).
export function resolveSide(runs, spec, {dataDir, repo}) {
    if (!runs) {
        return {run: null, error: NO_RUNS};
    }
    if (typeof spec === 'string' && spec && !spec.startsWith('#') && spec !== 'next' && !racesReadable(dataDir)) {
        return {run: null, error: RACES_UNREADABLE};
    }
    try {
        return {run: resolveRun(runs, spec, {dataDir, repo})};
    } catch (e) {
        return {run: null, error: withoutPaths(e?.message ?? e, {dataDir, repo})};
    }
}


// The start page: {A, B, figures, viewChecks, races}. A and B the resolved runs or {error}; figures the figures table
// of A and B with the section kinds, each row's stale booleans replaced by state strings (viewState: 'current',
// 'stale', 'gone', null when that run has no figures of the view). When only one run resolves the table is that run's
// (built with it on both sides): the other side's cells are null, its state null and its totals null, so the resolved
// run still draws; null when neither resolves. viewChecks per race with a
// pair of recorders: run B's made-up view check per pair, a pair B cannot check {made, own, error}; races: key, train
// and the flags (no notes).
export function startData({runs, inputs, ctx}, {a = DEFAULT_RUNS.a, b = DEFAULT_RUNS.b, dataDir, repo} = {}) {
    const sideA = resolveSide(runs, a ?? DEFAULT_RUNS.a, {dataDir, repo});
    const sideB = resolveSide(runs, b ?? DEFAULT_RUNS.b, {dataDir, repo});
    const A = sideA.run ?? {error: sideA.error};
    const B = sideB.run ?? {error: sideB.error};
    let figures = null;
    const one = sideA.run ?? sideB.run;
    if (one) {
        const has = {A: Boolean(sideA.run), B: Boolean(sideB.run)};
        const t = figuresTable(runs, sideA.run ?? one, sideB.run ?? one, {...ctx, kinds: true});
        const blank = cells => Object.fromEntries(Object.keys(cells).map(k => [k, null]));
        const state = (side, view) => (has[side] ? viewState(runs, side === 'A' ? sideA.run : sideB.run, view, ctx) : null);
        const sides = x => ({...x, A: has.A ? x.A : null, B: has.B ? x.B : null});
        figures = {
            rows: t.rows.map(({stale, ...row}) => ({...row, A: has.A ? row.A : blank(row.A), B: has.B ? row.B : blank(row.B),
                                                    state: {A: state('A', row.view), B: state('B', row.view)}})),
            totals: Object.fromEntries(Object.entries(t.totals).map(([k, x]) => [k, {
                ...sides(x), kinds: Object.fromEntries(Object.entries(x.kinds).map(([kind, y]) => [kind, sides(y)])),
            }])),
        };
    }
    const viewChecks = [];
    for (const key of ctx.races.keys()) {
        const views = listViews(inputs, {race: key});
        const pairs = viewCheckPairs(views);
        if (!pairs.length) {
            continue;
        }
        const r = sideB.run;
        const has = r ? runs.prepare('SELECT 1 FROM outputs WHERE run = ? AND view = ? LIMIT 1') : null;
        const checks = pairs.map(({made, own}) => {
            if (!r) {
                return {made, own, error: `run B: ${sideB.error}`};
            }
            if (!views.some(v => v.id === made)) {
                return {made, own, error: `no made-up view ${made} (the rider is never fresh in the other recording)`};
            }
            const missing = [made, own].filter(v => !has.get(r.id, v));
            if (missing.length) {
                return {made, own, error: `run #${r.id} has no output for ${missing.join(', ')}: run it with --views all or ` +
                                          `--views ${pairs.flatMap(p => [p.made, p.own]).join(',')}`};
            }
            try {
                return {made, own, state: {made: viewState(runs, r, made, ctx), own: viewState(runs, r, own, ctx)},
                        ...viewCheck(runs, r, {made, own})};
            } catch (e) {
                return {made, own, error: withoutPaths(e?.message ?? e, {dataDir, repo})};
            }
        });
        viewChecks.push({race: key, checks});
    }
    const races = [...ctx.races.values()].map(race => ({key: race.key, train: race.train, flags: race.flags}));
    return {A, B, figures, viewChecks, races};
}


// The terrain every page draws above its own lanes (static/lib/lanes.js terrainLanes; user, 2 Dec 2026: "a terrain
// graph is needed on every page to interpret it"): {alt, hills}. alt: the altitude (m, whole) per second of fromS..toS,
// the view's own position's, and where it has none the recording's own rider's (the road is the same; a made-up view's
// rider lacks rows where he was out of range); null where neither has one, all null without a known view. hills: the
// reference's hill windows (ref.hills, race seconds, the whole race).
export function terrainOf({inputs, pos}, {race, known, ref, fromS, toS}) {
    const alt = new Array(toS - fromS + 1).fill(null);
    if (known) {
        const own = inputs.prepare('SELECT pos FROM views WHERE id = ?').get(known.recording)?.pos ?? known.pos;
        const rows = pos.prepare(`SELECT s, pos, altitude FROM rider_s WHERE race = ? AND recording = ? AND pos IN (?, ?)
                                  AND s BETWEEN ? AND ? AND altitude IS NOT NULL`)
            .all(race, known.recording, known.pos, own, fromS, toS);
        for (const first of [true, false]) {
            for (const r of rows) {
                if ((r.pos === known.pos) === first && alt[r.s - fromS] === null) {
                    alt[r.s - fromS] = Math.round(r.altitude);
                }
            }
        }
    }
    return {alt, hills: Array.isArray(ref.hills) ? ref.hills : []};
}


// The view a page asked for, or the race's first counted view when it named none: {view, known}, known the input
// store's view ({id, recording, pos, ...}) or null for a view that is gone from it, which is allowed only when one of
// the resolved sides ({A, B} of resolveSide, or null) has figures of it under this race.
export function pickView({runs, inputs}, race, viewIn, sides) {
    const raceViews = listViews(inputs, {race: race.key});
    let view = viewIn;
    if (view === undefined || view === null || view === '') {
        view = raceViews.find(v => isCounted(race, v.id))?.id;
        if (!view) {
            throw new Error(`race ${race.key} has no counted view: give a view`);
        }
    }
    const known = raceViews.find(v => v.id === view) ?? null;
    if (!known) {
        const had = runs?.prepare('SELECT 1 FROM figures WHERE run = ? AND view = ? AND race = ?');
        const gone = sides && Object.values(sides).some(s => s.run && had.get(s.run.id, view, race.key));
        if (!gone) {
            throw new Error(`race ${race.key} has no view ${view}`);
        }
    }
    return {view, known};
}


// One resolved side (resolveSide's {run} or {run: null, error}) read for a view: {run, state, stored} with stored the
// fields as readOutput gives them (null for a field the run did not store), or {run: null, error} when the side did
// not resolve or its run has no output for the view.
export function runSide({runs, ctx}, s, view, fields) {
    if (!s.run) {
        return {run: null, error: s.error};
    }
    const any = runs.prepare('SELECT 1 FROM outputs WHERE run = ? AND view = ? LIMIT 1').get(s.run.id, view);
    if (!any) {
        return {run: null, error: `run #${s.run.id} ${s.run.identity} has no output for view ${view}: run it with --views ${view}`};
    }
    return {run: s.run, state: viewState(runs, s.run, view, ctx), stored: readOutput(runs, s.run.id, view, fields)};
}


// The second window: both absent the whole race; to past the end is cut at the race's last second.
function windowOf(fromS, toS, N) {
    const from = fromS ?? 0;
    const to = Math.min(toS ?? N - 1, N - 1);
    if (!Number.isInteger(from) || !Number.isInteger(toS ?? 0) || from < 0 || from > N - 1 || to < from) {
        throw new Error(`element: from and to must be whole seconds, from 0 to ${N - 1}, from <= to`);
    }
    return {fromS: from, toS: to};
}


// Whether a run's engine ran the change score's account (changescore.mjs), from its stored fields over the whole view
// (never the window): any second of x.sig with a score, or any change of x.chg made by it (v 'score'). Not the
// identity: an engine with the account on by default (since 3 Dec 2026) has no change.CHG_ON in it.
export function accountOf(stored) {
    const sig = stored?.['x.sig'];
    const chg = stored?.['x.chg'];
    return (Array.isArray(sig) && sig.some(w => Number.isFinite(w?.sc)))
        || (Array.isArray(chg) && chg.some(c => c?.v === 'score'));
}

// One element page's data: {element, race, view, self, N, fromS, toS, km, A, B, ref, inputs, sections, differ}. self: the
// view's own position (the plan position of the rider it is seen from, never an id; null for a view gone from the input
// store). A and B:
// {run, state, out: {field: values}} (the signals page also `account`: accountOf the side's whole stored run) or
// {run: null, error} (rider: both null, no run asked for); out the element's
// fields, per-second arrays cut to [fromS, toS], a list (drops) whole, a field the run did not store null. km: my
// distance per second of the window (x.km of A, else B, taken only from an array of the race's N seconds; null when
// neither has one). A run made on another N (a stale run) is cut by its seconds all the same, so it draws where its
// seconds are. ref: the element's reference keys,
// per-second arrays cut, lists and single values whole (myCountdown: the view's own row of the reference countdown). inputs: {<pos>: {col: values}} of the view's recording, the
// window's seconds (null where the recording has no row; power and draft whole, grade Sauce's fraction to 3 decimals,
// the rest to 1 decimal), only the view's own position for `self`; {} for a view
// that is gone from the input store. sections: {confirmed: the race's sections, flags: those its flags imply}. differ:
// the stretches where A and B differ (query.mjs stretchesOf) over the whole view in any per-second field the page
// draws (the element's out but its lists; ask.mjs diff's fields are fewer), [] when a side is missing. view: absent, the race's first counted
// view; a view the input store no longer has is allowed when A or B has figures of it under this race (state 'gone').
export function elementData({runs, inputs, pos, ctx},
                            {element, race: raceKey, view: viewIn, a = DEFAULT_RUNS.a, b = DEFAULT_RUNS.b, fromS, toS, dataDir, repo} = {}) {
    if (!Object.hasOwn(PAGE_ELEMENTS, element ?? '')) {
        throw new Error(`unknown element ${JSON.stringify(element)} (${Object.keys(PAGE_ELEMENTS).join(', ')})`);
    }
    const spec = PAGE_ELEMENTS[element];
    const race = ctx.races.get(raceKey);
    if (!race) {
        throw new Error(`no race ${raceKey} in the input store`);
    }
    const ref = referenceOf(inputs, raceKey);
    const N = ref.N;
    const win = windowOf(fromS, toS, N);
    const slice = v => v.slice(win.fromS, win.toS + 1);
    const cutOut = (name, v) => (Array.isArray(v) && !LISTS.has(name) ? slice(v) : v);
    const cutRef = (name, v) => (Array.isArray(v) && v.length === N && !LISTS.has(name) ? slice(v) : v);

    const withRuns = spec.out.length > 0;
    const sides = withRuns
        ? {A: resolveSide(runs, a ?? DEFAULT_RUNS.a, {dataDir, repo}), B: resolveSide(runs, b ?? DEFAULT_RUNS.b, {dataDir, repo})}
        : null;

    const {view, known} = pickView({runs, inputs}, race, viewIn, sides);

    let km = null;
    const side = s => {
        const r = runSide({runs, ctx}, s, view, [...new Set([...spec.out, 'x.km'])]);
        if (!r.run) {
            return r;
        }
        const stored = r.stored;
        if (km === null && Array.isArray(stored['x.km']) && stored['x.km'].length === N) {
            km = slice(stored['x.km']);
        }
        return {run: r.run, state: r.state, stored,
                out: Object.fromEntries(spec.out.map(f => [f, cutOut(f, stored[f])])),
                ...(spec.out.includes('x.sig') ? {account: accountOf(stored)} : {})};
    };
    const readA = sides ? side(sides.A) : null;
    const readB = sides ? side(sides.B) : null;
    const differ = readA?.run && readB?.run
        ? stretchesOf(readA.stored, readB.stored, spec.out.filter(f => !LISTS.has(f))) : [];
    const sent = r => (r?.run ? {run: r.run, state: r.state, out: r.out, ...('account' in r ? {account: r.account} : {})} : r);
    const A = sent(readA);
    const B = sent(readB);

    const inputsOut = {};
    if (spec.inputs && known) {
        const cols = spec.inputs.cols;
        const self = spec.inputs.who === 'self';
        const rows = pos.prepare(`SELECT s, pos, ${cols.join(', ')} FROM rider_s WHERE race = ? AND recording = ? AND s BETWEEN ? AND ?
                                  ${self ? 'AND pos = ?' : ''} ORDER BY pos, s`)
            .all(...[raceKey, known.recording, win.fromS, win.toS, ...(self ? [known.pos] : [])]);
        const len = win.toS - win.fromS + 1;
        for (const row of rows) {
            const k = String(row.pos);
            inputsOut[k] ??= Object.fromEntries(cols.map(c => [c, new Array(len).fill(null)]));
            for (const c of cols) {
                inputsOut[k][c][row.s - win.fromS] = roundCol(c, row[c]);
            }
        }
    }

    return {
        element, race: raceKey, view, self: known?.pos ?? null, N, fromS: win.fromS, toS: win.toS, km, A, B,
        ref: Object.fromEntries(spec.ref.map(k => [k, Object.hasOwn(SELF_REF, k)
            ? cutRef(k, known ? ref[SELF_REF[k]]?.[known.pos] ?? null : null)
            : Object.hasOwn(COMPUTED_REF, k) ? cutRef(k, COMPUTED_REF[k](ref))
            : cutRef(k, ref[k] ?? null)])),
        inputs: inputsOut,
        terrain: terrainOf({inputs, pos}, {race: raceKey, known, ref, fromS: win.fromS, toS: win.toS}),
        sections: {confirmed: race.sections, flags: effectiveSections(race).filter(s => s.source === 'flag')},
        differ,
    };
}
