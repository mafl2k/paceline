// The change score's weight search: the engine is run once per candidate set (an exact replay, so a set that changes
// later sees later candidates that the rule never saw), each run's owner changes are counted by distinct situation
// (changes.mjs), and the sets are ranked by the task's filter and order. The search only ranks: the user picks the final
// set. Positions only: no answer and no file holds a Zwift id or a name; the reports stay inside the data folder.
//
//   node tools/analyser/search-change.mjs --engine <commit> [--races F12,T12,H12,F19,T22,Z17] [--data <dir>] [--out <dir in race-data>]
//
// Writes search-<YYYYMMDD-HHMM>.json and .md into <data>/change-score/ (or --out, a relative one taken from the data
// folder). A run that is done is not run again, so a search that stopped can be started again and only runs what is
// missing.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {countsIn} from './flags.mjs';
import {formatIdentity} from './identity.mjs';
import {resolveEngine, engineDir} from './engines.mjs';
import {runIdentity, readFigures} from './runs.mjs';
import {viewState} from './query.mjs';
import {changeSituations} from './changes.mjs';
import {withStores} from './web/data.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const DEFAULT_DATA = path.resolve(ROOT, '..', 'race-data');
export const SEARCH_RACES = ['F12', 'T12', 'H12', 'F19', 'T22', 'Z17'];       // the training races (races.json `train`)
export const OUT_FOLDER = 'change-score';
export const LAG_LIMIT_S = 1;             // a set fails when its right next changes come this many seconds later than the baseline's
export const RIGHT_NEXT_SHARE = 0.98;     // ... or when it has fewer right next changes than this share of the baseline's (rounded down)
// The candidates: each of these keys times each factor, then each of the others at the given values, one change at a time
// (27 sets: the defaults, 5 keys x 2 factors, 8 keys x 2 values; fewer when a value is the engine's default already).
export const FACTOR_KEYS = ['P_NEXT1', 'P_NEXT2', 'P_BACK', 'W_FRONT', 'W_POWER'];
export const FACTORS = [0.5, 1.5];
// P_FAR is 0 by default, so a factor would give the default again: it is probed at -2 and +2.
export const VALUES = {P_FAR: [-2, 2], W_WEAK: [-1, -4], W_ABREAST: [-2, -5], W_DRAFTFRONT: [-1, -5], W_COMPRESS: [0, -1], W_FROMBACK: [0, -1],
                       THRESHOLD: [8, 12], DECAY: [0.8, 0.95]};

const round = v => Math.round(v * 1e6) / 1e6;       // 1.2 * 1.5 is 1.7999999999999998 in floating point


// The candidate sets: [{name, set}], set a full copy of `defaults` with CHG_ON 1. First the defaults switched on, then
// one key changed at a time. A value equal to the default is left out: that set would be the defaults again, with the
// same identity (e.g. W_WEAK -4 on an engine whose default it is, since the user's pick of 3 Dec 2026).
export function candidateSets(defaults) {
    const base = {...defaults, CHG_ON: 1};
    const sets = [{name: 'defaults', set: base}];
    const add = (name, key, v) => {
        if (v !== defaults[key]) {
            sets.push({name, set: {...base, [key]: v}});
        }
    };
    for (const key of FACTOR_KEYS) {
        for (const f of FACTORS) {
            add(`${key} x${f}`, key, round(defaults[key] * f));
        }
    }
    for (const [key, values] of Object.entries(VALUES)) {
        for (const v of values) {
            add(`${key} ${v}`, key, v);
        }
    }
    return sets;
}


// The median of numbers (the mean of the two middle ones for an even count); null for none.
export function median(list) {
    if (!list.length) {
        return null;
    }
    const a = [...list].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}


// The figures of one run's situations (each counted once, changes.mjs): wrong (every kind and distance), wrongNext (the
// wrong ones whose new owner is the next rider in line), rightNext, rightJump (the right changes that are not next),
// lagNext (the median lagS of the right next changes), lagJump (the median lagS of the right changes that are not next)
// and the run's pooled pullerFlat and stalls.
export function summarize(situations, pullerFlat, stalls = null) {
    const right = situations.filter(x => x.cls === 'right');
    const wrong = situations.filter(x => x.cls === 'wrong');
    const next = list => list.filter(x => x.dist === 'next');
    const jump = right.filter(x => x.dist !== 'next');
    const lags = list => list.map(x => x.lagS).filter(l => typeof l === 'number');
    return {
        wrong: wrong.length, wrongNext: next(wrong).length, rightNext: next(right).length, rightJump: jump.length,
        lagNext: median(lags(next(right))), lagJump: median(lags(jump)),
        pullerFlat: pullerFlat ?? null, stalls: stalls ?? null,
    };
}


// The level the account reaches while the old owner only holds the front alone (only the term `front`, W_FRONT per
// sample, decayed by DECAY): W_FRONT / (1 − DECAY), to 6 decimals. At or below THRESHOLD such a change never comes, and
// the display can stick on the old owner (design anti-goal). values: a full set of the settings module `change`.
export function frontAloneLevel(values) {
    const {W_FRONT: w, DECAY: d} = values;
    if (d >= 1) {
        return w > 0 ? Infinity : w < 0 ? -Infinity : 0;
    }
    return round(w / (1 - d));
}


// Ranks the candidates against the baseline. A result is {name, set, situations, pullerFlat, stalls}; defaults: the
// engine's settings module `change` (a set's values over them). A set fails when
// - its wrong changes of distance next exceed the baseline's,
// - the median lag of its right next changes is more than LAG_LIMIT_S above the baseline's (a set with no right next
//   change has no lag to compare and is not failed on it),
// - it has fewer right next changes than RIGHT_NEXT_SHARE of the baseline's, rounded down (the plan's next not worse),
// - its pooled stalls are above the baseline's (when both have the figure), or
// - its front-alone level (frontAloneLevel) is at or below its THRESHOLD: the display can stick (an analytic check;
//   the set is run all the same). Only with W_FRONT, DECAY and THRESHOLD known (in the set or the defaults).
// Passing sets first, ordered by wrong ascending, then pullerFlat descending, then lagJump ascending (a missing figure
// last); failing sets after them in the given order. Returns [{name, set, pass, why, wrong, rightNext, rightJump,
// stalls, pullerFlat, lagJump}].
export function rankSets(results, baseline, defaults = null) {
    const base = summarize(baseline.situations, baseline.pullerFlat, baseline.stalls);
    const fewest = Math.floor(RIGHT_NEXT_SHARE * base.rightNext);
    const rows = results.map((r, i) => {
        const s = summarize(r.situations, r.pullerFlat, r.stalls);
        const why = [];
        if (s.wrongNext > base.wrongNext) {
            why.push(`wrong changes of distance next: ${s.wrongNext} against ${base.wrongNext}`);
        }
        if (s.lagNext !== null && base.lagNext !== null && s.lagNext - base.lagNext > LAG_LIMIT_S) {
            why.push(`median lag of right next changes: ${s.lagNext} s against ${base.lagNext} s (more than ${LAG_LIMIT_S} s later)`);
        }
        if (s.rightNext < fewest) {
            why.push(`right changes of distance next: ${s.rightNext} against ${base.rightNext} (fewer than ${fewest})`);
        }
        if (s.stalls !== null && base.stalls !== null && s.stalls > base.stalls) {
            why.push(`stalls: ${s.stalls} against ${base.stalls}`);
        }
        const v = {...(defaults ?? {}), ...(r.set ?? {})};
        if ([v.W_FRONT, v.DECAY, v.THRESHOLD].every(Number.isFinite)) {
            const level = frontAloneLevel(v);
            if (level <= v.THRESHOLD) {
                why.push(`display can stick: the front alone levels at ${level} (W_FRONT / (1 − DECAY)), not above THRESHOLD ${v.THRESHOLD}`);
            }
        }
        return {i, row: {name: r.name, set: r.set, pass: why.length === 0, why: why.length ? why.join('; ') : null,
                         wrong: s.wrong, rightNext: s.rightNext, rightJump: s.rightJump, stalls: s.stalls,
                         pullerFlat: s.pullerFlat, lagJump: s.lagJump}};
    });
    const asc = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);
    const desc = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a);
    return rows.sort((a, b) => (b.row.pass - a.row.pass) ||
        (a.row.pass ? asc(a.row.wrong, b.row.wrong) || desc(a.row.pullerFlat, b.row.pullerFlat) || asc(a.row.lagJump, b.row.lagJump) : 0) ||
        a.i - b.i).map(x => x.row);
}


// The figures of the run's views that the pooled figures count: the views of the chosen races that count for the
// whole race, whose figures are current and have section figures. runs: the run store, ctx: raceContext.
function countedFigures(runs, runId, ctx, keys) {
    return readFigures(runs, runId).filter(f => {
        const race = ctx.races.get(f.race);
        return keys.includes(f.race) && race && f.sections?.all && countsIn(race, f.view, 'all') &&
            viewState(runs, runId, f.view, ctx) === 'current';
    });
}


// The run's pullerFlat as the figures table pools it: 100 * sum okFlat / sum nFlat (1 decimal) over the counted views.
export function pooledPuller(runs, runId, ctx, keys) {
    let ok = 0;
    let n = 0;
    for (const f of countedFigures(runs, runId, ctx, keys)) {
        ok += f.sections.all.okFlat;
        n += f.sections.all.nFlat;
    }
    return n ? +(100 * ok / n).toFixed(1) : null;
}


// The run's stalls (score.mjs `stalls`) summed over the same views; null when none of them has the figure.
export function pooledStalls(runs, runId, ctx, keys) {
    const list = countedFigures(runs, runId, ctx, keys).map(f => f.figures?.stalls).filter(Number.isFinite);
    return list.length ? list.reduce((a, b) => a + b, 0) : null;
}


const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const fig = v => (v === null || v === undefined ? '–' : String(v));
const abreastLine = a => (a ? `abreast: ${a.stretches} ${a.stretches === 1 ? 'stretch' : 'stretches'}, ${a.seconds} s, ${a.ended} ended by a change, ${a.endedRight} of them right`
                             : 'abreast: – (no change account)');


// The report as Markdown: the baseline first, then the ranking (passing sets, then failing), each with its figures, the
// identity of its run and the abreast line. results: every result (baseline included) with its identity and abreast.
// defaults: the engine's change DEFAULTS (the baseline is them: today's rule when their CHG_ON is 0).
export function reportMarkdown({baseline, results, ranking, races, engine, stamp, defaults = null}) {
    const byName = new Map(results.map(r => [r.name, r]));
    const figures = s => `wrong ${s.wrong}, rightNext ${s.rightNext}, rightJump ${s.rightJump}, stalls ${fig(s.stalls)}, ` +
        `pullerFlat ${fig(s.pullerFlat)}, lagJump ${fig(s.lagJump)}`;
    const b = summarize(baseline.situations, baseline.pullerFlat, baseline.stalls);
    const lines = [
        `# Change score weight search ${stamp}`, '',
        `Engine ${engine}, races ${races.join(', ')}. Each set is a full engine run; a situation is counted once however many views saw it. Positions only.`,
        'A set fails when it has more wrong changes of distance next than the baseline, when the median lag of its right ' +
            `next changes is more than ${LAG_LIMIT_S} s above the baseline's, when it has fewer right changes of distance next ` +
            'than the baseline\'s less 2 % (rounded down), when it has more stalls than the baseline, or when its front alone ' +
            'levels at or below its THRESHOLD (W_FRONT / (1 − DECAY): the display can stick; known before the run). ' +
            'Passing sets are ordered by wrong (ascending), pullerFlat (descending), lagJump (ascending).', '',
        `## Baseline (no settings: the engine's defaults${defaults?.CHG_ON === 0 ? ', today\'s rule' : ''})`, '',
        `- ${figures(b)}, wrong next ${b.wrongNext}, median lag of right next changes ${fig(b.lagNext)} s`,
        `- ${baseline.identity}`, `- ${abreastLine(baseline.abreast)}`, '',
        `## Ranking (${ranking.filter(r => r.pass).length} of ${ranking.length} pass)`, '',
    ];
    ranking.forEach((r, i) => {
        const res = byName.get(r.name);
        const s = summarize(res.situations, res.pullerFlat, res.stalls);
        lines.push(`### ${i + 1}. ${r.name}: ${r.pass ? 'pass' : 'fail'}`, '',
                   ...(r.pass ? [] : [`- why: ${r.why}`]),
                   `- ${figures(r)}, wrong next ${s.wrongNext}, median lag of right next changes ${fig(s.lagNext)} s`,
                   `- ${res.identity}`, `- ${abreastLine(res.abreast)}`, '');
    });
    return lines.join('\n');
}


// Where the reports may be written: a folder inside the data folder (a real path; no symbolic link, not a file). A
// relative `out` is taken from the data folder. A missing folder is made when its parent exists inside the data
// folder. Returns the real path of the folder.
export function searchDir(out, dataDir) {
    const dataReal = fs.realpathSync(dataDir);
    const inside = p => p === dataReal || p.startsWith(dataReal + path.sep);
    const target = path.resolve(dataDir, out);
    let st = null;
    try {
        st = fs.lstatSync(target);
    } catch (e) {
        if (e.code !== 'ENOENT') {
            throw e;
        }
    }
    if (st) {
        if (st.isSymbolicLink()) {
            throw new Error('--out is a symbolic link: refused');
        }
        if (!st.isDirectory()) {
            throw new Error('--out is not a folder');
        }
        const real = fs.realpathSync(target);
        if (!inside(real)) {
            throw new Error('--out must be inside the data folder: race data never leaves it');
        }
        return real;
    }
    let parentReal;
    try {
        parentReal = fs.realpathSync(path.dirname(target));
    } catch {
        throw new Error('--out: its parent folder must exist inside the data folder');
    }
    if (!inside(parentReal)) {
        throw new Error('--out must be inside the data folder: race data never leaves it');
    }
    // lstat above: a dangling link was an entry already (refused), so this makes a new folder or fails.
    const dir = path.join(parentReal, path.basename(target));
    fs.mkdirSync(dir);
    return dir;
}


const stampOf = (d = new Date()) => {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};


// The identity of a set: the engine and the settings that differ from the engine's defaults (and CHG_ON 1).
function identityOf(engine, set, defaults) {
    const change = Object.fromEntries(Object.entries(set).filter(([k, v]) => k === 'CHG_ON' || v !== defaults[k]));
    return formatIdentity({engine, params: {change}});
}


// The defaults of the engine under test: the settings module `change` of its own changescore.mjs.
async function defaultsOf(engine, {dataDir, repo, engineDirOf}) {
    const dir = engineDirOf ? engineDirOf(engine) : engineDir(resolveEngine(engine, {repo}), {dataDir, repo});
    return (await import(pathToFileURL(path.join(dir, 'pages', 'src', 'engine', 'changescore.mjs')).href)).DEFAULTS;
}


// Runs the baseline (no settings) and every set on the races and writes the two files. engine: an engine name (a tag
// or 12 hex of a commit); sets: the candidates (default candidateSets of the engine's defaults). Returns {engine, races,
// results (baseline first), ranking, files}. A result: {name, set, identity, runId, situations, tally, abreast, views,
// skipped, pullerFlat, stalls}.
export async function runSearch({dataDir, repo = ROOT, engine, races = SEARCH_RACES, sets = null, out = null, stamp = null,
                                 log = () => {}, engineDirOf = null}) {
    // The folder first: a wrong --out must not cost an hour of runs.
    // searchDir resolves a relative folder against the data folder: the default is the folder's name alone.
    const dir = searchDir(out ?? OUT_FOLDER, dataDir);
    const defaults = await defaultsOf(engine, {dataDir, repo, engineDirOf});
    // A set whose identity an earlier one has (the baseline included) is left out: it would be the same run.
    const todo = [];
    for (const c of [{name: 'baseline', set: null, identity: formatIdentity({engine})},
                     ...(sets ?? candidateSets(defaults)).map(s => ({...s, identity: identityOf(engine, s.set, defaults)}))]) {
        if (todo.some(t => t.identity === c.identity)) {
            log(`search: ${c.name} left out, the same run as ${todo.find(t => t.identity === c.identity).name} (${c.identity})`);
        } else {
            todo.push(c);
        }
    }
    const results = [];
    for (const [i, c] of todo.entries()) {
        log(`search: ${c.name} (${i + 1}/${todo.length}) ${c.identity}`);
        const r = await runIdentity(c.identity, {dataDir, repo, views: 'counted', races, note: `change score search: ${c.name}`,
                                                 tunedOn: races, log, engineDirOf});
        const counted = withStores(dataDir, stores => {
            const res = changeSituations(stores, r.id, {races});
            return {...res, pullerFlat: pooledPuller(stores.runs, r.id, stores.ctx, races),
                    stalls: pooledStalls(stores.runs, r.id, stores.ctx, races)};
        });
        results.push({name: c.name, set: c.set, identity: c.identity, runId: r.id, ...counted});
    }
    const [baseline, ...rest] = results;
    const ranking = rankSets(rest, baseline, defaults);
    const name = stamp ?? stampOf();
    const raw = {engine, races, stamp: name, results: results.map(r => ({
        name: r.name, set: r.set, identity: r.identity, runId: r.runId, summary: summarize(r.situations, r.pullerFlat, r.stalls),
        tally: r.tally, abreast: r.abreast, views: r.views, skipped: r.skipped})), ranking};
    const files = [];
    // O_NOFOLLOW: never through a link, even one made after searchDir looked.
    const flag = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW;
    for (const [ext, text] of [['json', JSON.stringify(raw, null, 2) + '\n'],
                               ['md', reportMarkdown({baseline, results, ranking, races, engine, stamp: name, defaults}) + '\n']]) {
        const file = path.join(dir, `search-${name}.${ext}`);
        fs.writeFileSync(file, text, {flag});
        files.push(file);
    }
    return {engine, races, results, ranking, files};
}


const USAGE = `usage: node tools/analyser/search-change.mjs --engine <tag|commit|branch|dir> [--races ${SEARCH_RACES.join(',')}] [--data <dir>] [--out <dir in the data folder>]`;

// The command line. Exit codes: 0 ok, 1 an error (on stderr), 2 a usage error.
export async function cli(argv, {log = console.log, warn = console.error, engineDirOf = null} = {}) {
    const opts = {};
    for (let i = 0; i < argv.length; i++) {
        const m = /^--(engine|races|data|out)(?:=(.*))?$/s.exec(argv[i]);
        if (!m || Object.hasOwn(opts, m[1]) || (m[2] === undefined && i + 1 >= argv.length)) {
            warn(`search-change: bad argument ${JSON.stringify(argv[i])}`);
            warn(USAGE);
            return 2;
        }
        opts[m[1]] = m[2] ?? argv[++i];
    }
    if (!opts.engine) {
        warn('search-change: --engine is needed');
        warn(USAGE);
        return 2;
    }
    const races = opts.races === undefined ? SEARCH_RACES : opts.races.split(',').map(k => k.trim());
    if (races.some(k => !k)) {
        warn('search-change: --races needs race keys joined by commas');
        return 2;
    }
    try {
        const dataDir = path.resolve(opts.data ?? DEFAULT_DATA);
        const {engine} = resolveEngine(opts.engine, {repo: ROOT});
        const res = await runSearch({dataDir, repo: ROOT, engine, races, out: opts.out ?? null, log, engineDirOf});
        const pass = res.ranking.filter(r => r.pass).length;
        log(`${plural(res.results.length, 'run')}: ${pass} of ${res.ranking.length} sets pass the filter`);
        res.files.forEach(f => log(`written: ${path.relative(fs.realpathSync(dataDir), f)} (in the data folder)`));
        return 0;
    } catch (e) {
        warn(`search-change: ${e?.message ?? e}`);
        return 1;
    }
}


if (import.meta.url === `file://${process.argv[1]}`) {
    process.exitCode = await cli(process.argv.slice(2));
}
