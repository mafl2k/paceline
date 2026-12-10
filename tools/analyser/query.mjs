// The analyser's query functions over the run store (race-runs.sqlite) and the input store (race-inputs.sqlite):
// which run a name means, the figures of two runs side by side, where two runs differ, a second-by-second window,
// the made-up view check, the ladder proposals and the read-only sql. ask.mjs prints them; the analyser's local web
// server (Part 3) will call the same functions. Every result is in plan positions (#k) and view ids, never a Zwift id
// or a name: the run store holds none, and from the input store only the races (path-free), the views' positions and
// fingerprints, the references and the reference hashes are read. A view's fingerprint is compared, never printed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {alignLadder} from '../race-ref/ladder.mjs';
import {FIGURE_KINDS} from '../race-ref/score.mjs';
import {SECTION_KINDS, countsIn, readRaces} from './flags.mjs';
import {canonicalIdentity} from './identity.mjs';
import {resolveEngine} from './engines.mjs';
import {POSITIONS_FILE, listViews} from './inputs.mjs';
import {RUNS_FILE, figureState, readOutput, runnerHash} from './runs.mjs';

// The output fields of each element (runEngine's out, x's keys as x.km, ...).
export const ELEMENTS = {countdown: ['toMy', 'mine', 'el'], puller: ['pul'], line: ['line'], gap: ['gap', 'gv'],
                         groups: ['grp', 'refN', 'timeP', 'outside'], signals: ['x.sig', 'x.chg'], terrain: ['disp', 'x.terr'],
                         finish: ['fin', 'x.fin']};
// The figures of score() shown per view, a dot for a nested one.
export const FIGURES = ['pullerFlat', 'pullerRest', 'stalls', 'changes.wrong', 'changes.ways.fallback.wrong', 'lostS', 'cdJumps',
                        'cdVsRef', 'dispHill', 'finishStartS',
                        'gapAll.full', 'dropLag.med'];
// Those of them that are counts, summed in the totals; pullerFlat and pullerRest are pooled from sections.all; the
// others (a median, a second) have no total.
const COUNTS = ['stalls', 'changes.wrong', 'changes.ways.fallback.wrong', 'lostS', 'cdJumps', 'dispHill', 'gapAll.full'];
// This checkout: today's runner hash is that of the code that runs.
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const WINDOW_MAX_S = 300;
export const MERGE_GAP_S = 2;
// The fields the made-up view check compares.
export const VIEWCHECK_FIELDS = ['pul', 'toMy', 'line', 'gap', 'grp'];

const pct = (ok, n) => (n ? +(100 * ok / n).toFixed(1) : null);
const fieldOf = (obj, name) => name.split('.').reduce((o, k) => (o == null ? null : o[k] ?? null), obj);
const idOf = run => (typeof run === 'number' ? run : run.id);


// What the queries need of the input store: {races: Map key -> race (path-free, as stored), refShas: Map key -> the
// sha256 of its reference today, views: Map view id -> {id, race, recording, pos, covS, inputSha} (listViews)}.
export function raceContext(inputs) {
    return {
        races: new Map(inputs.prepare('SELECT key, json FROM races').all().map(r => [r.key, JSON.parse(r.json)])),
        refShas: new Map(inputs.prepare('SELECT race, sha256 FROM refs').all().map(r => [r.race, r.sha256])),
        views: new Map(listViews(inputs).map(v => [v.id, v])),
    };
}


// The state of a run's figures of one view against the input store today: null (the run has no figures for it),
// 'current', 'stale' (made on other inputs) or 'gone' (no longer a view of that race); see runs.mjs figureState.
export function viewState(db, runId, view, {views}) {
    const row = db.prepare('SELECT race, input_sha FROM figures WHERE run = ? AND view = ?').get(idOf(runId), view);
    return row ? figureState(views, {view, race: row.race, inputSha: row.input_sha}) : null;
}


// Whether a view takes part in any judgement (as runs.mjs counts it): the whole race or a section kind.
export function isCounted(race, view) {
    return ['all', ...SECTION_KINDS].some(kind => countsIn(race, view, kind));
}


function toRun(r, today) {
    return {id: r.id, identity: r.identity, runner: r.runner, stale: r.runner !== today, engine: r.engine,
            created: r.created, note: r.note, status: r.status, tunedOn: JSON.parse(r.tuned_on)};
}


// Of the rows of one identity: the done one of today's runner, else the newest done one.
function pickRun(rows, what, today) {
    if (!rows.length) {
        return null;
    }
    const done = rows.filter(r => r.status === 'done');
    const row = done.find(r => r.runner === today) ?? done.at(-1);
    if (!row) {
        const last = rows.at(-1);
        throw new Error(`run #${last.id} (${what}) is ${last.status}: run it again`);
    }
    return toRun(row, today);
}


function namedReferences(dataDir) {
    const file = path.join(dataDir, 'races.json');
    if (!fs.existsSync(file)) {
        return [];
    }
    return readRaces(fs.readFileSync(file, 'utf8'), {base: dataDir}).references;
}


// The run a spec names, as {id, identity, runner, stale, engine, created, note, status, tunedOn}: `#<id>`; `next`
// (the run whose identity is exactly the 12 hex of next's head in `repo`, no settings); a name from races.json's
// `references` (its `run` resolved as an id or identity); else an identity, canonical or hand-typed. Of several rows
// of one identity (other runners) the one of today's runner, else the newest; only a done run is returned.
export function resolveRun(db, spec, {dataDir, repo, runner = null} = {}) {
    const today = runner ?? runnerHash(ROOT);
    const byIdentity = identity => db.prepare('SELECT * FROM runs WHERE identity = ? ORDER BY id').all(identity);
    const resolve = (s, {names}) => {
        if (typeof s !== 'string' || !s) {
            throw new Error('run: an empty run name');
        }
        if (s.startsWith('#')) {
            const id = Number(s.slice(1));
            const row = Number.isInteger(id) ? db.prepare('SELECT * FROM runs WHERE id = ?').get(id) : null;
            if (!row) {
                throw new Error(`run: no run ${s}`);
            }
            return pickRun([row], s, today);
        }
        if (s === 'next') {
            const {engine} = resolveEngine('next', {repo});
            const run = pickRun(byIdentity(engine), `next ${engine}`, today);
            if (!run) {
                throw new Error(`run: no run of next (${engine}) yet: run "ask.mjs run --engine next" first`);
            }
            return run;
        }
        if (names) {
            const ref = namedReferences(dataDir).find(r => r.name === s);
            if (ref) {
                return resolve(ref.run, {names: false});
            }
        }
        let identity;
        try {
            identity = canonicalIdentity(s);
        } catch (e) {
            throw new Error(`run: unknown run ${JSON.stringify(s)}: not #<id>, next, a named reference or an identity (${e.message})`);
        }
        const run = pickRun(byIdentity(identity), identity, today);
        if (!run) {
            throw new Error(`run: no run of ${identity} yet`);
        }
        return run;
    };
    return resolve(spec, {names: true});
}


// The stored figures of a run: Map view -> {race, figures, sections, inputSha}.
function figuresOf(db, runId) {
    return new Map(db.prepare('SELECT view, race, json, sections, input_sha FROM figures WHERE run = ? ORDER BY rowid').all(runId)
        .map(r => [r.view, {race: r.race, figures: JSON.parse(r.json), sections: JSON.parse(r.sections), inputSha: r.input_sha}]));
}


function emptyTotals(kinds) {
    const side = () => ({...Object.fromEntries(FIGURES.map(f => [f, null])), ...Object.fromEntries(COUNTS.map(f => [f, 0]))});
    const t = {views: 0, A: side(), B: side(), pool: {A: {okFlat: 0, nFlat: 0, okRest: 0, nRest: 0}, B: {okFlat: 0, nFlat: 0, okRest: 0, nRest: 0}}};
    if (kinds) {
        t.kinds = Object.fromEntries(FIGURE_KINDS.map(k => [k, {views: 0, A: kindSide(), B: kindSide()}]));
    }
    return t;
}

const kindSide = () => ({pullerFlat: null, pullerRest: null, turns: 0, stalls: 0, cdJumps: 0, okFlat: 0, nFlat: 0, okRest: 0, nRest: 0});


function addKind(k, sec) {
    for (const f of ['turns', 'stalls', 'cdJumps', 'okFlat', 'nFlat', 'okRest', 'nRest']) {
        k[f] += sec[f];
    }
    k.pullerFlat = pct(k.okFlat, k.nFlat);
    k.pullerRest = pct(k.okRest, k.nRest);
}


// The figures of two runs side by side: {rows, totals}. rows: one per counted view that either run has figures for
// (made-up views only once validated, as the run store counts them), in A's order and then B's, then one per gone view
// either run has figures for (a made-up one only when the race lists it in validatedViews): {view, race, tuned, chaosOnly, gone, stale: {A, B}, inTotals, A, B}, A and B the FIGURES
// of that run's view ({...: null} when it has none). tuned: tuned for A or for B, where a run with a non-empty tunedOn
// (the races a search used) is tuned on exactly those races, and a run without on the races with train set. gone: the
// view is no longer a view of its race in the input store (a recording dropped or added renames the views); its row is
// never counted and never in the totals. stale: the view's figures were made on other inputs than the input store's
// fingerprint of the view today (its recording, rider, plans, route or reference changed; a gone view is stale too),
// null when the run has no figures for it. totals:
// {tuned, held}, each {views, A, B}: over the views that both runs have, neither stale, that count for the whole race
// (a chaosOnly view does not): the counts summed (null when a view has none, an old engine), pullerFlat and pullerRest
// pooled from sections.all (100 * sum ok / sum n, 1 decimal), the other figures null. With kinds, each also has
// kinds {plain, chaos, hill, downhill, wrongPuller}: {views, A, B} with {pullerFlat, pullerRest, turns, stalls, cdJumps}
// and the sums they are pooled from, over the views that count for that kind (a chaosOnly view for chaos only).
export function figuresTable(db, runA, runB, {races, views, kinds = false}) {
    const A = figuresOf(db, idOf(runA));
    const B = figuresOf(db, idOf(runB));
    const tunedFor = run => {
        const on = run.tunedOn ?? [];
        return on.length ? raceKey => on.includes(raceKey) : raceKey => Boolean(races.get(raceKey)?.train);
    };
    const tunedA = tunedFor(runA);
    const tunedB = tunedFor(runB);
    const totals = {tuned: emptyTotals(kinds), held: emptyTotals(kinds)};
    const rows = [];
    const goneRows = [];
    const side = f => Object.fromEntries(FIGURES.map(name => [name, f ? fieldOf(f.figures, name) : null]));
    for (const view of new Set([...A.keys(), ...B.keys()])) {
        const a = A.get(view) ?? null;
        const b = B.get(view) ?? null;
        const raceKey = (a ?? b).race;
        const state = {A: a && figureState(views, {view, race: a.race, inputSha: a.inputSha}),
                       B: b && figureState(views, {view, race: b.race, inputSha: b.inputSha})};
        const tuned = tunedA(raceKey) || tunedB(raceKey);
        if (state.A === 'gone' || state.B === 'gone') {
            // A made-up view counted only once validated: a gone one that the race does not list is no row either.
            if (view.includes('#') && !races.get(raceKey)?.validatedViews?.includes(view)) {
                continue;
            }
            goneRows.push({view, race: raceKey, tuned, chaosOnly: false, gone: true,
                           stale: {A: a ? true : null, B: b ? true : null}, inTotals: false, A: side(a), B: side(b)});
            continue;
        }
        const race = races.get(raceKey);
        if (!isCounted(race, view)) {
            continue;
        }
        const stale = {A: a ? state.A === 'stale' : null, B: b ? state.B === 'stale' : null};
        const current = a && b && !stale.A && !stale.B;
        const row = {
            view, race: raceKey, tuned,
            chaosOnly: !countsIn(race, view, 'all') && countsIn(race, view, 'chaos'), gone: false,
            stale, inTotals: Boolean(current && countsIn(race, view, 'all')),
            A: side(a),
            B: side(b),
        };
        rows.push(row);
        if (!current) {
            continue;
        }
        const t = totals[row.tuned ? 'tuned' : 'held'];
        if (row.inTotals) {
            t.views++;
            for (const [side, f] of [['A', a], ['B', b]]) {
                for (const c of COUNTS) {
                    const v = fieldOf(f.figures, c);
                    t[side][c] = t[side][c] === null || v === null ? null : t[side][c] + v;
                }
                const p = t.pool[side];
                for (const k of Object.keys(p)) {
                    p[k] += f.sections.all[k];
                }
                t[side].pullerFlat = pct(p.okFlat, p.nFlat);
                t[side].pullerRest = pct(p.okRest, p.nRest);
            }
        }
        if (kinds) {
            for (const kind of FIGURE_KINDS) {
                if (countsIn(race, view, kind)) {
                    t.kinds[kind].views++;
                    addKind(t.kinds[kind].A, a.sections[kind]);
                    addKind(t.kinds[kind].B, b.sections[kind]);
                }
            }
        }
    }
    for (const t of Object.values(totals)) {
        delete t.pool;
    }
    return {rows: [...rows, ...goneRows], totals};
}


// The output of the element's fields of one view in both runs, and the length of the longest array.
function bothOutputs(db, runA, runB, {element, view}) {
    const fields = ELEMENTS[element];
    if (!fields) {
        throw new Error(`unknown element ${JSON.stringify(element)} (${Object.keys(ELEMENTS).join(', ')})`);
    }
    const a = readOutput(db, idOf(runA), view, [...fields, 'x.km']);
    const b = readOutput(db, idOf(runB), view, [...fields, 'x.km']);
    const n = Math.max(0, ...fields.flatMap(f => [a[f]?.length ?? 0, b[f]?.length ?? 0]));
    const at = (o, f, s) => (Array.isArray(o[f]) ? o[f][s] ?? null : null);
    return {fields, a, b, n, at, km: s => at(a, 'x.km', s) ?? at(b, 'x.km', s)};
}


// The stretches of a view where any field of the element differs between the two runs (JSON per second), runs of
// differing seconds merged across gaps of up to MERGE_GAP_S, longest first (then by start): [{fromS, toS, km,
// lengthS}], km my distance at fromS (x.km of A, else B; null without one).
export function diffStretches(db, runA, runB, {element, view}) {
    const {fields, a, b} = bothOutputs(db, runA, runB, {element, view});
    return stretchesOf(a, b, fields);
}


// diffStretches over two stored outputs already read ({field: value} as readOutput gives them, x.km among them for
// km): the stretches where any of fields (per-second arrays; a field a side did not store is null throughout) differs.
// The pages' marker row uses it with the fields the page draws.
export function stretchesOf(a, b, fields) {
    const at = (o, f, s) => (Array.isArray(o[f]) ? o[f][s] ?? null : null);
    const n = Math.max(0, ...fields.flatMap(f => [a[f]?.length ?? 0, b[f]?.length ?? 0]));
    const km = s => at(a, 'x.km', s) ?? at(b, 'x.km', s);
    const out = [];
    let cur = null;
    for (let s = 0; s < n; s++) {
        if (fields.every(f => JSON.stringify(at(a, f, s)) === JSON.stringify(at(b, f, s)))) {
            continue;
        }
        if (cur && s - cur.toS - 1 <= MERGE_GAP_S) {
            cur.toS = s;
        } else {
            cur = {fromS: s, toS: s};
            out.push(cur);
        }
    }
    return out.map(x => ({fromS: x.fromS, toS: x.toS, km: km(x.fromS), lengthS: x.toS - x.fromS + 1}))
        .sort((x, y) => y.lengthS - x.lengthS || x.fromS - y.fromS);
}


// The element's fields of a view in both runs, second by second from fromS to toS (both included, at most
// WINDOW_MAX_S seconds, cut at the end of the outputs): [{s, km, differ, A: {field: value}, B: {field: value}}].
export function windowRows(db, runA, runB, {element, view, fromS, toS}) {
    if (!Number.isInteger(fromS) || !Number.isInteger(toS) || fromS < 0 || toS < fromS) {
        throw new Error('window: from and to must be whole seconds, from 0 and from <= to');
    }
    if (toS - fromS + 1 > WINDOW_MAX_S) {
        throw new Error(`window: at most ${WINDOW_MAX_S} seconds, asked for ${toS - fromS + 1}`);
    }
    const {fields, a, b, n, at, km} = bothOutputs(db, runA, runB, {element, view});
    const rows = [];
    for (let s = fromS; s <= toS && s < n; s++) {
        const va = Object.fromEntries(fields.map(f => [f, at(a, f, s)]));
        const vb = Object.fromEntries(fields.map(f => [f, at(b, f, s)]));
        rows.push({s, km: km(s), differ: JSON.stringify(va) !== JSON.stringify(vb), A: va, B: vb});
    }
    return rows;
}


// The made-up view check's pairs of a race (its views as listViews gives them): with exactly two recorders a and b,
// [{made: a's recording seen from b's position, own: b's view}, {made: b's seen from a's, own: a's}]; else [] (one
// recording or more than two). Whether the made-up views exist is the caller's to check.
export function viewCheckPairs(views) {
    const recorders = views.filter(v => v.id === v.recording);
    if (recorders.length !== 2) {
        return [];
    }
    const [a, b] = recorders;
    return [{made: `${a.id}#${b.pos}`, own: b.id}, {made: `${b.id}#${a.pos}`, own: a.id}];
}


// A made-up view against the recorder's own view of the same rider, in one run: {seconds, equal: {pul, toMy, line,
// gap, grp}, toMyMedAbs, toMyDiff}. seconds: those in which both views have output (seen); the made-up view has a tick
// only where the recording holds that rider's row, so these are also the seconds it covers. equal: per field the share
// of those seconds with the same value (percent, 1 decimal); toMyMedAbs: the median of |toMy made - toMy own| where both
// are numbers (null when never); toMyDiff {n, med, p90}: the same differences over only the seconds where they are not
// 0 (both numbers, the countdowns differ): how many, their median and 90th percentile (null when none; a second with a
// number on one side only differs too but has no difference, see equal.toMy).
export function viewCheck(db, runId, {made, own}) {
    const m = readOutput(db, idOf(runId), made, [...VIEWCHECK_FIELDS, 'seen']);
    const o = readOutput(db, idOf(runId), own, [...VIEWCHECK_FIELDS, 'seen']);
    if (!Array.isArray(m.seen) || !Array.isArray(o.seen)) {
        throw new Error(`viewcheck: run ${idOf(runId)} has no seen output for ${made} or ${own}`);
    }
    const at = (x, f, s) => (Array.isArray(x[f]) ? x[f][s] ?? null : null);
    const n = Math.min(m.seen.length, o.seen.length);
    const same = Object.fromEntries(VIEWCHECK_FIELDS.map(f => [f, 0]));
    const diffs = [];
    let seconds = 0;
    for (let s = 0; s < n; s++) {
        if (!m.seen[s] || !o.seen[s]) {
            continue;
        }
        seconds++;
        for (const f of VIEWCHECK_FIELDS) {
            same[f] += JSON.stringify(at(m, f, s)) === JSON.stringify(at(o, f, s)) ? 1 : 0;
        }
        const tm = at(m, 'toMy', s);
        const to = at(o, 'toMy', s);
        if (Number.isFinite(tm) && Number.isFinite(to)) {
            diffs.push(Math.abs(tm - to));
        }
    }
    diffs.sort((x, y) => x - y);
    const differ = diffs.filter(d => d !== 0);
    return {seconds, equal: Object.fromEntries(VIEWCHECK_FIELDS.map(f => [f, pct(same[f], seconds) ?? 0])),
            toMyMedAbs: diffs.length ? diffs[diffs.length >> 1] : null,
            // As score.mjs takes a median and a 90th percentile (dropLag).
            toMyDiff: {n: differ.length, med: differ[differ.length >> 1] ?? null, p90: differ[Math.floor(differ.length * 0.9)] ?? null}};
}


// The ladder aligner on the race's stored reference; its proposals replace the race's row in the input store's
// proposals table (lost on the next import, which builds the file again: they are recomputed). `inputs` must be open
// for writing. Returns {race, version (alignLadder's, LADDER_VERSION), proposals, created}.
export function propose(inputs, race) {
    const ref = inputs.prepare('SELECT json FROM refs WHERE race = ?').get(race);
    if (!ref) {
        throw new Error(`propose: no race ${race} in the input store`);
    }
    const {version, proposals} = alignLadder(JSON.parse(ref.json));
    const created = new Date().toISOString();
    inputs.prepare('INSERT OR REPLACE INTO proposals (race, version, json, created) VALUES (?, ?, ?, ?)')
        .run(race, String(version), JSON.stringify(proposals), created);
    return {race, version, proposals, created};
}


// The query without its leading whitespace and comments (-- to the end of the line, /* ... */). An unclosed comment
// is an error.
function stripLeading(q) {
    let s = q;
    for (;;) {
        s = s.replace(/^\s+/, '');
        if (s.startsWith('--')) {
            const nl = s.indexOf('\n');
            s = nl < 0 ? '' : s.slice(nl + 1);
        } else if (s.startsWith('/*')) {
            const end = s.indexOf('*/', 2);
            if (end < 0) {
                throw new Error('sql: an unclosed /* comment');
            }
            s = s.slice(end + 2);
        } else {
            return s;
        }
    }
}


// Whether anything but whitespace and comments follows the first `;` outside strings, quoted names and comments.
function hasSecondStatement(q) {
    let i = 0;
    while (i < q.length) {
        const c = q[i];
        if (c === '\'' || c === '"' || c === '`') {
            const end = q.indexOf(c, i + 1);
            i = end < 0 ? q.length : end + 1;
        } else if (c === '[') {
            const end = q.indexOf(']', i + 1);
            i = end < 0 ? q.length : end + 1;
        } else if (q.startsWith('--', i)) {
            const nl = q.indexOf('\n', i);
            i = nl < 0 ? q.length : nl + 1;
        } else if (q.startsWith('/*', i)) {
            const end = q.indexOf('*/', i + 2);
            i = end < 0 ? q.length : end + 2;
        } else if (c === ';') {
            return stripLeading(q.slice(i + 1)).replace(/^;+/, '').trim() !== '';
        } else {
            i++;
        }
    }
    return false;
}


// One read-only query: race-runs.sqlite opened read-only, race-positions.sqlite attached as `pos` (read-only too: an
// attached file takes the connection's flags). race-inputs.sqlite, which holds the ids, is never opened. The query must
// start with SELECT or WITH (after whitespace and comments) and be one statement. Returns {columns, rows}.
export function sqlQuery(dataDir, query) {
    if (typeof query !== 'string') {
        throw new Error('sql: no query');
    }
    const body = stripLeading(query);
    if (!/^(SELECT|WITH)\b/i.test(body)) {
        throw new Error('sql: only a SELECT or WITH query');
    }
    if (hasSecondStatement(body)) {
        throw new Error('sql: one statement only');
    }
    const runsFile = path.join(dataDir, RUNS_FILE);
    const posFile = path.join(dataDir, POSITIONS_FILE);
    for (const f of [runsFile, posFile]) {
        if (!fs.existsSync(f)) {
            throw new Error(`sql: ${f} does not exist`);
        }
    }
    const db = new DatabaseSync(runsFile, {readOnly: true});
    try {
        db.prepare('ATTACH DATABASE ? AS pos').run(posFile);
        const st = db.prepare(body);
        return {columns: st.columns().map(c => c.name), rows: st.all().map(r => ({...r}))};
    } finally {
        db.close();
    }
}
