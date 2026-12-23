// The analyser's command tool: the input store, the runs, and the queries of query.mjs as short text tables (a row
// limit, default 20) or, with --json, everything as JSON. Riders are plan positions #k, seconds race time +h:mm:ss;
// no Zwift id and no name is ever printed (the run store holds none; of the input store only the races without file
// paths, the views' positions and the references are read, and `sql` never opens it). Exit codes: 0 ok, 1 an error
// (on stderr), 2 a usage error (the usage on stderr).
// node:sqlite is still experimental in Node 22: it prints one ExperimentalWarning per process.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {buildParams} from '../race-ref/score.mjs';
import {effectiveSections} from './flags.mjs';
import {formatIdentity} from './identity.mjs';
import {INPUTS_FILE, importAll, openInputs, listViews} from './inputs.mjs';
import {resolveEngine} from './engines.mjs';
import {RUNS_FILE, openRuns, runIdentity, listRuns, rescore} from './runs.mjs';
import {CLASSES, DISTANCES, WAYS, changeSituations, pageTarget, tallyBy, wrongChangesPage} from './changes.mjs';
import {STRETCH_MIN_S, cdref} from './cdref.mjs';
import {withStores} from './web/data.mjs';
import {referenceList, referenceStates, cleanupList, cleanup, addRace} from './refs.mjs';
import {ELEMENTS, FIGURES, VIEWCHECK_FIELDS, raceContext, isCounted, resolveRun, figuresTable, diffStretches,
        windowRows, viewCheck, viewCheckPairs, viewState, propose, sqlQuery} from './query.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
// The race-data folder next to the checkout (the worktrees sit side by side).
export const DEFAULT_DATA = path.resolve(ROOT, '..', 'race-data');
export const DEFAULT_LIMIT = 20;

const USAGE = `usage: node tools/analyser/ask.mjs <command> [--data <dir>] [--limit <n>] [--json]
  import
  rescore
  runs
  run --engine <tag|commit|branch|dir> [--set <module>.<KEY>=<number> ...] [--params <json>] [--mode <name>=<value> ...]
      [--views counted|all|<id>,<id>... | --races <key>,<key>...] [--note <text>]
  figures <A> <B> [--kinds]
  diff <A> <B> --element <e> --race <r> [--view <v>]
  window --element <e> --race <r> --from <s> --to <s> --runs <A>,<B> [--view <v>]
  propose --race <r>
  sections --race <r>
  viewcheck --race <r> [--run <A>]
  changes <run> [--races <key>,<key>...]
  wrong-changes <run> --out <file.html> [--races <key>,<key>...]
  cdref <A> <B> [--races <key>,<key>...] [--view <id>]
  sql "<SELECT or WITH query>"
  add-race --key <K> --recordings <file> [<file> ...] --plans <SIG>=<file> [<SIG>=<file> ...] [--route <file>] [--live-plans]
  refs [--dry]
  cleanup [--yes]
A run <A>, <B>: #<id>, next, a name of races.json's references, or an identity (v0.3.7|gaps.GAP_ON_M=12).
Elements: ${Object.keys(ELEMENTS).join(', ')}. Seconds: 95 or 0:01:35.`;

class UsageError extends Error {}

// Per command: the number of positional arguments, the options it takes and those it needs.
const COMMANDS = {
    import: {args: 0, opts: []},
    rescore: {args: 0, opts: []},
    runs: {args: 0, opts: []},
    run: {args: 0, opts: ['engine', 'set', 'params', 'mode', 'views', 'races', 'note'], need: ['engine']},
    figures: {args: 2, opts: ['kinds']},
    diff: {args: 2, opts: ['element', 'race', 'view'], need: ['element', 'race']},
    window: {args: 0, opts: ['element', 'race', 'view', 'from', 'to', 'runs'], need: ['element', 'race', 'from', 'to', 'runs']},
    propose: {args: 0, opts: ['race'], need: ['race']},
    sections: {args: 0, opts: ['race'], need: ['race']},
    viewcheck: {args: 0, opts: ['race', 'run'], need: ['race']},
    changes: {args: 1, opts: ['races']},
    'wrong-changes': {args: 1, opts: ['out', 'races'], need: ['out']},
    cdref: {args: 2, opts: ['races', 'view']},
    sql: {args: 1, opts: []},
    'add-race': {args: 0, opts: ['key', 'recordings', 'plans', 'route', 'live-plans'], need: ['key', 'recordings', 'plans']},
    refs: {args: 0, opts: ['dry']},
    cleanup: {args: 0, opts: ['yes']},
};
const COMMON = ['data', 'limit', 'json'];
const FLAG_OPTS = ['json', 'kinds', 'dry', 'yes', 'live-plans'];
const MULTI_OPTS = ['set', 'mode'];
// Options that take every following word up to the next option (--recordings a b c), and may be given again.
const LIST_OPTS = ['recordings', 'plans'];
// An option is --name or --name=value; anything else is a positional argument (a query may start with "-- comment").
const OPTION = /^--([a-z]+(?:-[a-z]+)*)(?:=(.*))?$/s;


function parseArgs(argv) {
    const [command, ...rest] = argv;
    const spec = COMMANDS[command];
    if (!spec) {
        throw new UsageError(command === undefined ? 'no command' : `unknown command ${JSON.stringify(command)}`);
    }
    const allowed = [...COMMON, ...spec.opts];
    const opts = {set: [], mode: [], recordings: [], plans: []};
    const args = [];
    for (let i = 0; i < rest.length; i++) {
        const m = OPTION.exec(rest[i]);
        if (!m) {
            args.push(rest[i]);
            continue;
        }
        const [, name, inline] = m;
        if (!allowed.includes(name)) {
            throw new UsageError(`${command}: unknown option --${name}`);
        }
        if (FLAG_OPTS.includes(name)) {
            if (inline !== undefined) {
                throw new UsageError(`--${name} takes no value`);
            }
            opts[name] = true;
            continue;
        }
        let value = inline;
        if (value === undefined) {
            if (i + 1 >= rest.length) {
                throw new UsageError(`--${name} needs a value`);
            }
            value = rest[++i];
        }
        if (LIST_OPTS.includes(name)) {
            opts[name].push(value);
            while (i + 1 < rest.length && !OPTION.test(rest[i + 1])) {
                opts[name].push(rest[++i]);
            }
        } else if (MULTI_OPTS.includes(name)) {
            opts[name].push(value);
        } else if (name in opts) {
            throw new UsageError(`--${name} given twice`);
        } else {
            opts[name] = value;
        }
    }
    if (args.length !== spec.args) {
        throw new UsageError(`${command}: needs ${spec.args} argument${spec.args === 1 ? '' : 's'}, got ${args.length}`);
    }
    for (const name of spec.need ?? []) {
        if (opts[name] === undefined || opts[name]?.length === 0) {
            throw new UsageError(`${command}: --${name} is needed`);
        }
    }
    if (opts.limit !== undefined && !/^[1-9]\d*$/.test(opts.limit)) {
        throw new UsageError('--limit needs a whole number above 0');
    }
    return {command, args, opts};
}


// Race time as score.mjs writes it: +h:mm:ss.
const fmt = s => `+${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const time = s => (Number.isFinite(s) ? fmt(s) : '–');

// Seconds as 95, 1:35, 0:01:35 or +0:01:35.
function parseSecond(text, name) {
    const m = /^\+?(?:(?:(\d+):)?(\d{1,2}):)?(\d+)$/.exec(text);
    if (!m || (m[2] !== undefined && Number(m[3]) > 59) || (m[1] !== undefined && Number(m[2]) > 59)) {
        throw new UsageError(`--${name} needs seconds (95) or a race time (0:01:35), not ${JSON.stringify(text)}`);
    }
    return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3]);
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const cell = v => (v === null || v === undefined ? '–' : String(v));


function table(head, rows) {
    const all = [head, ...rows].map(r => r.map(cell));
    const width = head.map((_, i) => Math.max(...all.map(r => r[i].length)));
    return all.map(r => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(width[i]))).join('  ').trimEnd());
}


// A table of at most `limit` rows, then how many were left out.
function limited(head, rows, limit) {
    const lines = table(head, rows.slice(0, limit));
    if (rows.length > limit) {
        lines.push(`… ${rows.length - limit} more (--limit <n>, or --json for all)`);
    }
    return lines;
}


// One output value for the text tables: riders as #k, the gap warning and the waited-for signals shortly, the rest as
// JSON (cut at 40 characters; --json has it all).
export function show(field, v) {
    if (v === null || v === undefined) {
        return '–';
    }
    if (field === 'pul' || field === 'timeP') {
        return v ? `#${v}` : '–';
    }
    if (field === 'line' && Array.isArray(v)) {
        return v.length ? v.map(k => `#${k}`).join(' ') : '–';
    }
    if (field === 'gv') {
        return `${v.lv}${v.c ? ' crit' : ''} #${v.p} ${v.m}m`;
    }
    if (field === 'x.sig') {
        // With the change account (change.CHG_ON 1) the score over its threshold: `#3 [..] 7.5/10`.
        return `#${v.p} ${JSON.stringify(v.on)}${Number.isFinite(v.sc) ? ` ${v.sc}/${v.th}` : ''}`;
    }
    const text = JSON.stringify(v);
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}


function withDb(open, fn) {
    const db = open();
    try {
        return fn(db);
    } finally {
        db.close();
    }
}


const runLine = (label, r) => `${label} #${r.id} ${r.identity}${r.stale ? ' (stale: another runner)' : ''}`;


// The view a diff or window looks at and the input store's context: the one given (a view of the race in the input
// store, or a gone one that run A or B has figures of under that race), else the race's first counted view.
function raceView(db, inputs, raceKey, view, runs) {
    const ctx = raceContext(inputs);
    const race = ctx.races.get(raceKey);
    if (!race) {
        throw new Error(`no race ${raceKey} in the input store`);
    }
    const views = listViews(inputs, {race: raceKey});
    if (view !== undefined) {
        const had = db.prepare('SELECT 1 FROM figures WHERE run = ? AND view = ? AND race = ?');
        if (!views.some(v => v.id === view) && !runs.some(r => had.get(r.id, view, raceKey))) {
            throw new Error(`race ${raceKey} has no view ${view}`);
        }
        return {view, ctx};
    }
    const first = views.find(v => isCounted(race, v.id));
    if (!first) {
        throw new Error(`race ${raceKey} has no counted view: give --view`);
    }
    return {view: first.id, ctx};
}


// The lines that say a side's figures of the view are stale or gone (viewState).
function stateLines(state) {
    const sides = what => ['A', 'B'].filter(k => state[k] === what);
    const lines = [];
    if (sides('gone').length) {
        lines.push(`gone: ${sides('gone').join(' and ')} of a view the race no longer has (a recording was dropped or added)`);
    }
    if (sides('stale').length) {
        lines.push(`stale: ${sides('stale').join(' and ')} on older inputs of the view (recording, plan, route or reference changed: run again)`);
    }
    return lines;
}


function element(name) {
    if (!Object.hasOwn(ELEMENTS, name)) {
        throw new UsageError(`unknown element ${JSON.stringify(name)}`);
    }
    return name;
}


function viewsOpt(text) {
    if (text === undefined || text === 'counted' || text === 'all') {
        return text ?? 'counted';
    }
    const ids = text.split(',').map(s => s.trim());
    if (ids.some(s => !s)) {
        throw new UsageError('--views needs counted, all or view ids joined by commas');
    }
    return ids;
}


function racesOpt(text) {
    if (text === undefined) {
        return null;
    }
    const races = text.split(',').map(k => k.trim());
    if (races.some(k => !k)) {
        throw new UsageError('--races needs race keys joined by commas');
    }
    return races;
}


async function cmdRun(o, {dataDir, repo, engineDirOf, progress}) {
    let json = null;
    if (o.params !== undefined) {
        try {
            json = JSON.parse(o.params);
        } catch {
            json = undefined;
        }
        if (!json || typeof json !== 'object' || Array.isArray(json)) {
            throw new UsageError('--params needs a JSON object (--params \'{"gaps":{"GAP_ON_M":12}}\')');
        }
    }
    const params = buildParams({json, sets: o.set}) ?? {};
    const modes = {};
    for (const text of o.mode) {
        const eq = text.indexOf('=');
        if (eq < 1) {
            throw new UsageError(`--mode needs <name>=<value>, not ${JSON.stringify(text)}`);
        }
        const name = text.slice(0, eq);
        if (Object.hasOwn(modes, name)) {
            throw new Error(`--mode ${name} given twice`);
        }
        modes[name] = text.slice(eq + 1);
    }
    if (o.views !== undefined && o.races !== undefined) {
        throw new UsageError('run: --races or --views, not both');
    }
    const views = viewsOpt(o.views);
    const races = racesOpt(o.races);
    const {engine} = resolveEngine(o.engine, {repo});
    const identity = formatIdentity({engine, params, modes});
    const r = await runIdentity(identity, {dataDir, repo, views, races, note: o.note ?? null, log: progress, engineDirOf});
    const text = r.skipped
        ? [`run #${r.id} ${r.identity}: done before, not run again (${plural(r.views.length, 'view')})`]
        : [`run #${r.id} ${r.identity}: ran ${plural(r.ran.length, 'view')} of ${r.views.length} (${r.ran.join(', ')})`];
    return {result: r, text};
}


function cmdFigures(o, [specA, specB], {dataDir, repo, limit}) {
    const res = withDb(() => openRuns(dataDir), db => {
        const A = resolveRun(db, specA, {dataDir, repo});
        const B = resolveRun(db, specB, {dataDir, repo});
        const ctx = withDb(() => openInputs(dataDir), raceContext);
        return {A, B, ...figuresTable(db, A, B, {...ctx, kinds: Boolean(o.kinds)})};
    });
    const val = (f, v) => (f === 'finishStartS' ? time(v) : cell(v));
    const pair = (a, b, f) => `${val(f, a[f])} / ${val(f, b[f])}`;
    const marks = row => [row.tuned ? 'tuned' : 'held back', row.gone && 'gone', row.chaosOnly && 'chaos only',
                          !row.gone && row.stale.A && 'stale A', !row.gone && row.stale.B && 'stale B',
                          row.stale.A === null && 'no A', row.stale.B === null && 'no B',
                          !row.inTotals && 'not in totals'].filter(Boolean).join(', ');
    const text = [runLine('A', res.A), runLine('B', res.B), 'each cell: A / B', '',
                  ...limited(['view', ...FIGURES, 'marks'], res.rows.map(r => [r.view, ...FIGURES.map(f => pair(r.A, r.B, f)), marks(r)]), limit), ''];
    const groups = [['tuned', 'tuned'], ['held', 'held back']];
    text.push(...table(['totals', 'views', ...FIGURES],
                       groups.map(([k, label]) => [label, res.totals[k].views, ...FIGURES.map(f => pair(res.totals[k].A, res.totals[k].B, f))])));
    if (o.kinds) {
        const KF = ['pullerFlat', 'pullerRest', 'turns', 'stalls', 'cdJumps'];
        for (const [k, label] of groups) {
            const kinds = res.totals[k].kinds;
            text.push('', `${label} by section kind`,
                      ...table(['kind', 'views', ...KF], Object.entries(kinds).map(([kind, t]) => [kind, t.views, ...KF.map(f => pair(t.A, t.B, f))])));
        }
    }
    return {result: res, text};
}


function cmdDiff(o, [specA, specB], {dataDir, repo, limit}) {
    const el = element(o.element);
    const res = withDb(() => openRuns(dataDir), db => {
        const A = resolveRun(db, specA, {dataDir, repo});
        const B = resolveRun(db, specB, {dataDir, repo});
        const {view, ctx} = withDb(() => openInputs(dataDir), inputs => raceView(db, inputs, o.race, o.view, [A, B]));
        const state = {A: viewState(db, A, view, ctx), B: viewState(db, B, view, ctx)};
        return {A, B, element: el, race: o.race, view, state, stretches: diffStretches(db, A, B, {element: el, view})};
    });
    const text = [runLine('A', res.A), runLine('B', res.B), ...stateLines(res.state),
                  `${res.element} (${ELEMENTS[res.element].join(', ')}) of ${res.view}: ${plural(res.stretches.length, 'stretch', 'stretches')} where A and B differ, longest first`,
                  ...limited(['from', 'to', 'length s', 'km'], res.stretches.map(x => [fmt(x.fromS), fmt(x.toS), x.lengthS, x.km]), limit)];
    return {result: res, text};
}


function cmdWindow(o, {dataDir, repo, limit}) {
    const el = element(o.element);
    const specs = o.runs.split(',');
    if (specs.length !== 2 || specs.some(s => !s)) {
        throw new UsageError('--runs needs two runs joined by a comma (--runs <A>,<B>)');
    }
    const fromS = parseSecond(o.from, 'from');
    const toS = parseSecond(o.to, 'to');
    const res = withDb(() => openRuns(dataDir), db => {
        const A = resolveRun(db, specs[0], {dataDir, repo});
        const B = resolveRun(db, specs[1], {dataDir, repo});
        const {view, ctx} = withDb(() => openInputs(dataDir), inputs => raceView(db, inputs, o.race, o.view, [A, B]));
        const state = {A: viewState(db, A, view, ctx), B: viewState(db, B, view, ctx)};
        return {A, B, element: el, race: o.race, view, fromS, toS, state, rows: windowRows(db, A, B, {element: el, view, fromS, toS})};
    });
    const fields = ELEMENTS[el];
    const head = ['s', 'km', '', ...fields.flatMap(f => [`${f} A`, `${f} B`])];
    const rows = res.rows.map(r => [fmt(r.s), r.km, r.differ ? '*' : '', ...fields.flatMap(f => [show(f, r.A[f]), show(f, r.B[f])])]);
    const text = [runLine('A', res.A), runLine('B', res.B), ...stateLines(res.state),
                  `${el} of ${res.view}, ${fmt(fromS)} to ${fmt(toS)} (* A and B differ)`, ...limited(head, rows, limit)];
    return {result: res, text};
}


function cmdPropose(o, {dataDir, limit}) {
    const file = path.join(dataDir, INPUTS_FILE);
    if (!fs.existsSync(file)) {
        throw new Error(`${file} does not exist: import the race data first`);
    }
    const res = withDb(() => new DatabaseSync(file), db => propose(db, o.race));
    const text = [`race ${res.race}: ${plural(res.proposals.length, 'proposal')} (ladder version ${res.version}), none confirmed`,
                  ...limited(['kind', 'from', 'to', 'why'], res.proposals.map(p => [p.kind, fmt(p.fromS), fmt(p.toS), p.why]), limit)];
    return {result: res, text};
}


function cmdSections(o, {dataDir, limit}) {
    const race = withDb(() => openInputs(dataDir), inputs => raceContext(inputs).races.get(o.race));
    if (!race) {
        throw new Error(`no race ${o.race} in the input store`);
    }
    const list = effectiveSections(race);
    const text = [`race ${o.race}: ${plural(list.length, 'section')}`,
                  ...limited(['kind', 'from', 'to', 'source', 'note'], list.map(s => [s.kind, fmt(s.fromS), fmt(s.toS), s.source, s.note]), limit)];
    return {result: list, text};
}


function cmdViewcheck(o, {dataDir, repo, limit}) {
    const res = withDb(() => openRuns(dataDir), db => {
        const r = resolveRun(db, o.run ?? 'next', {dataDir, repo});
        const {views, ctx} = withDb(() => openInputs(dataDir), inputs => ({views: listViews(inputs, {race: o.race}), ctx: raceContext(inputs)}));
        const pairs = viewCheckPairs(views).map(p => [p.made, p.own]);
        if (pairs.length < 2) {
            throw new Error(`viewcheck: race ${o.race} needs two recordings, it has ${views.filter(v => v.id === v.recording).length}`);
        }
        const has = db.prepare('SELECT 1 FROM outputs WHERE run = ? AND view = ? LIMIT 1');
        for (const [made, own] of pairs) {
            if (!views.some(v => v.id === made)) {
                throw new Error(`viewcheck: no made-up view ${made} (the rider is never fresh in the other recording)`);
            }
            const missing = [made, own].filter(v => !has.get(r.id, v));
            if (missing.length) {
                throw new Error(`viewcheck: run #${r.id} has no output for ${missing.join(', ')}: run it with --views all or ` +
                                `--views ${pairs.flat().join(',')}`);
            }
        }
        // A view whose figures are stale or gone is shown marked (its outputs are of other inputs).
        const state = v => viewState(db, r, v, ctx);
        return {run: r, race: o.race, checks: pairs.map(([made, own]) => ({made, own, state: {made: state(made), own: state(own)},
                                                                          ...viewCheck(db, r.id, {made, own})}))};
    });
    const mark = c => [c.state.made, c.state.own].some(x => x === 'gone') ? 'gone'
        : [c.state.made, c.state.own].some(x => x === 'stale') ? 'stale' : '';
    const text = [runLine('run', res.run), `made-up view against the recorder's own (percent of the seconds equal)`,
                  ...limited(['made', 'own', 'seconds', ...VIEWCHECK_FIELDS, 'toMy med |diff|', 'differ n', 'med', 'p90', 'marks'],
                             res.checks.map(c => [c.made, c.own, c.seconds, ...VIEWCHECK_FIELDS.map(f => c.equal[f]), c.toMyMedAbs,
                                                  c.toMyDiff.n, c.toMyDiff.med, c.toMyDiff.p90, mark(c)]), limit),
                  'differ: the seconds where both countdowns are numbers and differ, median and p90 of |diff|'];
    return {result: res, text};
}


// The run <spec> and its changes by distinct situation, from the three stores.
function situationsOf(o, spec, {dataDir, repo}) {
    return withStores(dataDir, stores => {
        if (!stores.runs) {
            throw new Error(`${RUNS_FILE} does not exist: no run was made yet`);
        }
        const run = resolveRun(stores.runs, spec, {dataDir, repo});
        return {run, ...changeSituations(stores, run.id, {races: racesOpt(o.races)})};
    });
}


// changes: the tally of a run's changes by class against distance, kind and way, and the account's abreast stretches.
// Every figure counts a situation once, however many views of a recording saw it.
function cmdChanges(o, [spec], ctx) {
    const res = situationsOf(o, spec, ctx);
    const total = tallyBy(res.tally, ['cls']);
    const by = (axis, keys) => {
        const t = tallyBy(res.tally, ['cls', axis]);
        const cols = [...keys, ...new Set(Object.values(t).flatMap(Object.keys))].filter((k, i, all) => all.indexOf(k) === i);
        const used = cols.filter(k => CLASSES.some(c => t[c]?.[k]));
        return table([axis, ...used, 'all'], CLASSES.map(c => [c, ...used.map(k => t[c]?.[k] ?? 0), total[c] ?? 0]));
    };
    const text = [runLine('run', res.run),
                  `${plural(res.situations.length, 'situation')} of ${plural(res.views, 'view')} (a situation once: same recording, 5 s, from and to)`,
                  ...(res.skipped.length ? [`left out: ${res.skipped.map(s => `${s.view} (${s.why})`).join(', ')}`] : []), '',
                  ...by('dist', DISTANCES), '', ...by('kind', ['next', 'skip', 'back']), '', ...by('way', [...WAYS, 'none']), ''];
    const a = res.abreast;
    text.push(a ? `abreast: ${plural(a.stretches, 'stretch', 'stretches')}, ${a.seconds} s, ${a.ended} ended by a change, ${a.endedRight} of them right`
                : 'abreast: – (the run has no change account)');
    return {result: res, text};
}


// Seconds as m:ss (95 -> 1:35, 7735 -> 128:55).
const mss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;


// cdref: the countdown of run B against run A, both against the reference countdown, per view and in total, for all
// judged seconds and for the descent seconds (cdref.mjs); --view lists that view's stretches.
function cmdCdref(o, [specA, specB], {dataDir, repo, limit}) {
    const res = withStores(dataDir, stores => {
        if (!stores.runs) {
            throw new Error(`${RUNS_FILE} does not exist: no run was made yet`);
        }
        const A = resolveRun(stores.runs, specA, {dataDir, repo});
        const B = resolveRun(stores.runs, specB, {dataDir, repo});
        return {A, B, ...cdref(stores, A, B, {races: racesOpt(o.races), view: o.view ?? null})};
    });
    const signed = n => (n > 0 ? `+${n}` : String(n));
    const head = ['view', 'both s', 'err A', 'err B', 'B-A s', 'only A', 'err', 'only B', 'err', 'own A', 'own B'];
    const one = v => (v === null ? null : v.toFixed(1));
    const row = (label, t) => [label, t.both.n, one(t.both.meanA), one(t.both.meanB), signed(t.both.diff),
                               t.onlyA.n, one(t.onlyA.mean), t.onlyB.n, one(t.onlyB.mean), t.cls2.A, t.cls2.B];
    const part = scope => table(head, [...res.views.map(v => row(v.view, v[scope])), row('total', res.total[scope])]);
    const text = [runLine('A', res.A), runLine('B', res.B),
                  'the countdown against the reference countdown: mean error over the seconds both show, B-A the summed',
                  'difference (minus: B nearer), only A / only B the seconds one shows; own A / own B a countdown in my own turn',
                  '', 'all judged seconds', ...part('all'), '', 'descent seconds (a descent in A or B)', ...part('descent')];
    if (res.skipped.length) {
        text.push('', `left out: ${res.skipped.map(s => `${s.view} (${s.why})`).join(', ')}`);
    }
    if (res.stretches) {
        text.push('', `${o.view}: ${plural(res.stretches.length, 'stretch', 'stretches')} (B-A of one sign and at least ${STRETCH_MIN_S} s, ` +
                      'or shown by one side; sum: B-A, or the error of the side that shows)',
                  ...limited(['from', 'to', 'length s', 'kind', 'sum', 'descent s'],
                             res.stretches.map(x => [mss(x.from), mss(x.to), x.lengthS, x.kind, x.diff === null ? x.err : signed(x.diff), x.descentS]),
                             limit));
    }
    return {result: res, text};
}


// wrong-changes: the page of the wrong changes (changes.mjs), written inside the data folder only.
function cmdWrongChanges(o, [spec], ctx) {
    const target = pageTarget(o.out, ctx.dataDir);
    const res = situationsOf(o, spec, ctx);
    const wrong = res.situations.filter(x => x.cls === 'wrong');
    // O_NOFOLLOW: never through a link, even one made after pageTarget looked.
    const flag = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW;
    fs.writeFileSync(target, wrongChangesPage(res.situations, {runId: res.run.id, identity: res.run.identity}), {flag});
    const result = {run: res.run, out: path.relative(fs.realpathSync(ctx.dataDir), target), wrong: wrong.length, views: wrong.reduce((m, x) => m + x.views, 0)};
    return {result, text: [runLine('run', res.run), `${plural(result.wrong, 'wrong situation')} (${plural(result.views, 'view')}) written to ${result.out} in the data folder`]};
}


function cmdSql([query], {dataDir, limit}) {
    const res = sqlQuery(dataDir, query);
    const text = [...limited(res.columns, res.rows.map(r => res.columns.map(c => {
        const v = r[c];
        return v instanceof Uint8Array ? `<${v.length} bytes>` : v;
    })), limit), plural(res.rows.length, 'row')];
    return {result: res, text};
}


// add-race: the plans as --plans SIG=file; the files and the folder are only ever named by race key and index.
function cmdAddRace(o, {dataDir}) {
    const plans = o.plans.map(text => {
        const eq = text.indexOf('=');
        if (eq < 1 || eq === text.length - 1) {
            throw new UsageError('--plans needs <SIG>=<file> (--plans P1TEST=plans/P1TEST.json)');
        }
        return {sig: text.slice(0, eq), file: text.slice(eq + 1)};
    });
    const race = addRace({dataDir, key: o.key, recordings: o.recordings, plans, route: o.route ?? null,
                          livePlans: o['live-plans'] === true});
    // The import ran inside addRace; its counts are read from the input store.
    const imported = withDb(() => openInputs(dataDir), inputs => ({
        races: inputs.prepare('SELECT COUNT(*) AS n FROM races').get().n,
        recordings: inputs.prepare('SELECT COUNT(*) AS n FROM recordings').get().n,
        views: listViews(inputs).length,
    }));
    const result = {key: race.key, recordings: race.recordings.length, plans: plans.map(p => p.sig), route: race.route !== null, imported};
    const text = [`race ${race.key} added: ${plural(result.recordings, 'recording')}, ${plural(plans.length, 'plan')}${result.route ? ', a route' : ''}`,
                  `imported: ${plural(imported.races, 'race')}, ${plural(imported.recordings, 'recording')}, ${plural(imported.views, 'view')}`];
    return {result, text};
}


async function cmdRefs(o, {dataDir, repo, engineDirOf, progress, limit}) {
    const rows = referenceStates(referenceList({dataDir, repo}), {dataDir}).map(r => ({...r, run: null}));
    if (!o.dry) {
        for (const row of rows.filter(r => r.state !== 'present')) {
            try {
                row.run = await runIdentity(row.identity, {dataDir, repo, views: 'counted', log: progress, engineDirOf});
            } catch (e) {
                throw new Error(`refs: ${row.identity}: ${e?.message ?? e}`);
            }
        }
    }
    const did = r => (r.run ? `ran ${plural(r.run.ran.length, 'view')} of ${r.run.views.length} (#${r.run.id})` : o.dry || r.state === 'present' ? '–' : '');
    return {result: rows, text: limited(['identity', 'why', 'state', o.dry ? '' : 'run'], rows.map(r => [r.identity, r.why, r.state, o.dry ? '' : did(r)]), limit)};
}


function cmdCleanup(o, {dataDir, repo, limit}) {
    openRuns(dataDir).close();
    const db = openRuns(dataDir, {write: Boolean(o.yes)});
    try {
        const list = cleanupList(db, {dataDir, repo});
        const lines = list.length ? limited(['id', 'identity', 'reason'], list.map(r => [`#${r.id}`, r.identity, r.reason]), limit)
                                  : ['no trial run to delete'];
        if (!o.yes) {
            return {result: list, text: [...lines, plural(list.length, 'run') + ' would be deleted: run again with --yes']};
        }
        const done = cleanup(db, list, {dataDir, repo});
        return {result: {deleted: list, ...done},
                text: [...lines, `deleted ${plural(done.runs, 'run')}, removed ${plural(done.engines, 'engine folder')}`]};
    } finally {
        db.close();
    }
}


const rescoreLine = c => `re-scored ${plural(c.rescored, 'view')}, ${c.staleViews} stale, ${c.goneViews} gone (left alone)`;


// import: the input store rebuilt, then the stored runs' section figures re-scored on it (when there is a run store),
// so a changed section reaches them; a stale or gone view is left alone (run it again).
function cmdImport({dataDir}) {
    const c = importAll({dataDir});
    const text = [`${plural(c.races, 'race')}, ${plural(c.recordings, 'recording')}, ${plural(c.views, 'view')}`];
    if (!fs.existsSync(path.join(dataDir, RUNS_FILE))) {
        return {result: c, text};
    }
    let counts;
    try {
        counts = rescore({dataDir});
    } catch (e) {
        throw new Error(`imported (${text[0]}), but rescore failed: ${e?.message ?? e}`);
    }
    return {result: {...c, rescore: counts}, text: [...text, rescoreLine(counts)]};
}


// rescore: the section figures of every stored view again (as import does), {rescored, staleViews, goneViews}.
function cmdRescore({dataDir}) {
    openRuns(dataDir).close();
    const counts = rescore({dataDir});
    return {result: counts, text: [rescoreLine(counts)]};
}


// argv: the command line after `ask.mjs`. log: stdout lines, warn: stderr lines. engineDirOf and repo are for tests
// (runIdentity's engine folder, the repository engines and `next` are resolved in); never a command-line flag.
export async function run(argv, {log = console.log, warn = line => console.error(line), engineDirOf = null, repo = ROOT} = {}) {
    try {
        const {command, args, opts} = parseArgs(argv);
        const ctx = {dataDir: path.resolve(opts.data ?? DEFAULT_DATA), repo, engineDirOf,
                     limit: opts.limit ? Number(opts.limit) : DEFAULT_LIMIT,
                     progress: opts.json ? warn : log};
        let out;
        if (command === 'import') {
            out = cmdImport(ctx);
        } else if (command === 'rescore') {
            out = cmdRescore(ctx);
        } else if (command === 'runs') {
            const list = withDb(() => openRuns(ctx.dataDir), db => listRuns(db));
            out = {result: list, text: limited(['id', 'identity', 'status', 'views', 'runner', 'created', 'note'],
                                               list.map(r => [`#${r.id}`, r.identity, r.status, r.views, r.stale ? 'stale' : 'today',
                                                              r.created.slice(0, 16).replace('T', ' '), r.note]), ctx.limit)};
        } else if (command === 'run') {
            out = await cmdRun(opts, ctx);
        } else if (command === 'figures') {
            out = cmdFigures(opts, args, ctx);
        } else if (command === 'diff') {
            out = cmdDiff(opts, args, ctx);
        } else if (command === 'window') {
            out = cmdWindow(opts, ctx);
        } else if (command === 'propose') {
            out = cmdPropose(opts, ctx);
        } else if (command === 'sections') {
            out = cmdSections(opts, ctx);
        } else if (command === 'viewcheck') {
            out = cmdViewcheck(opts, ctx);
        } else if (command === 'changes') {
            out = cmdChanges(opts, args, ctx);
        } else if (command === 'wrong-changes') {
            out = cmdWrongChanges(opts, args, ctx);
        } else if (command === 'cdref') {
            out = cmdCdref(opts, args, ctx);
        } else if (command === 'add-race') {
            out = cmdAddRace(opts, ctx);
        } else if (command === 'refs') {
            out = await cmdRefs(opts, ctx);
        } else if (command === 'cleanup') {
            out = cmdCleanup(opts, ctx);
        } else {
            out = cmdSql(args, ctx);
        }
        if (opts.json) {
            log(JSON.stringify(out.result, null, 2));
        } else {
            out.text.forEach(line => log(line));
        }
        return 0;
    } catch (e) {
        if (e instanceof UsageError) {
            warn(`ask: ${e.message}`);
            warn(USAGE);
            return 2;
        }
        warn(`ask: ${e?.message ?? e}`);
        return 1;
    }
}


if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/analyser/ask.mjs')) {
    process.exitCode = await run(process.argv.slice(2));
}
