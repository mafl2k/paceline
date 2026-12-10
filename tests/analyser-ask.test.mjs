// Run with: node --test tests/analyser-ask.test.mjs
// The analyser's command tool (tools/analyser/ask.mjs) and its query functions (tools/analyser/query.mjs) over the
// made-up data folder: runs made with this checkout as the engine (engineDirOf), engines named in a temp git repo
// (tag v9.9.9, branch next). The CLI is called in-process through run(argv, {log, warn, engineDirOf, repo}).
// node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {deflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {run, show} from '../tools/analyser/ask.mjs';
import {ELEMENTS, resolveRun, diffStretches, windowRows, viewCheck} from '../tools/analyser/query.mjs';
import {importAll, openInputs, INPUTS_FILE} from '../tools/analyser/inputs.mjs';
import {openRuns, runIdentity, readFigures, readOutput} from '../tools/analyser/runs.mjs';
import {effectiveSections, readRaces} from '../tools/analyser/flags.mjs';
import {referenceStates} from '../tools/analyser/refs.mjs';
import {alignLadder, LADDER_VERSION} from '../tools/race-ref/ladder.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import {IDS} from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;

const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// A temp git repo the engines are named in: the tag v9.9.9 on the first commit, the branch next on the second.
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-ask-repo-'));
    made.push(dir);
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'one.txt'), 'one\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    git(dir, 'tag', 'v9.9.9');
    fs.writeFileSync(path.join(dir, 'two.txt'), 'two\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'second');
    git(dir, 'branch', 'next');
    return {dir, next: git(dir, 'rev-parse', 'next').slice(0, 12)};
}
const repo = makeRepo();

// The data folder of most tests: race X1 with a chaos flag, unjudged seconds and a confirmed hill, races.json in the
// object form with one named reference run.
const FLAGS = {chaosUntilS: 60, unjudgedS: [[300, 320]], sections: [{kind: 'hill', fromS: 200, toS: 260, source: 'hand'}]};
const data = makeDataDir({extra: FLAGS});
made.push(data.dir);
const dataDir = data.dir;
fs.writeFileSync(path.join(dataDir, 'races.json'),
                 JSON.stringify({races: [data.race], references: [{name: 'base', run: 'v9.9.9'}]}, null, 2));

// Every line any command printed, for the names-and-ids test at the end.
const printed = [];

async function ask(argv, {dir = dataDir} = {}) {
    const out = [];
    const err = [];
    const code = await run([...argv, '--data', dir], {log: l => out.push(String(l)), warn: l => err.push(String(l)), engineDirOf, repo: repo.dir});
    printed.push(...out, ...err);
    return {code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n'))};
}

const withRuns = (fn, dir = dataDir) => {
    const db = openRuns(dir);
    try {
        return fn(db);
    } finally {
        db.close();
    }
};

const A = 'v9.9.9';
const B = 'v9.9.9|gaps.GAP_ON_M=2';
let runA = null;
let runB = null;
const FIGURE_FIELDS = ['pullerFlat', 'pullerRest', 'stalls', 'lostS', 'cdJumps', 'cdVsRef', 'dispHill', 'finishStartS', 'gapAll.full', 'dropLag.med'];
const fieldOf = (fig, f) => f.split('.').reduce((o, k) => (o == null ? null : o[k] ?? null), fig);
const pooled = (secs, ok, n) => {
    const N = secs.reduce((a, x) => a + x[n], 0);
    return N ? +(100 * secs.reduce((a, x) => a + x[ok], 0) / N).toFixed(1) : null;
};


test('ask import: counts', async () => {
    const r = await ask(['import', '--json']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.json(), {races: 1, recordings: 2, views: 8});
    const t = await ask(['import']);
    assert.equal(t.code, 0);
    assert.match(t.out, /1 race.*2 recordings.*8 views/);
});


test('ask run: the identity from the engine, --set wins over --params, modes', async () => {
    runA = await runIdentity(A, {dataDir, engineDirOf, views: 'all', tunedOn: ['X1']});
    const r = await ask(['run', '--engine', 'v9.9.9', '--params', '{"gaps":{"GAP_ON_M":5}}', '--set', 'gaps.GAP_ON_M=2',
                         '--views', 'all', '--note', 'trial', '--json']);
    assert.equal(r.code, 0, r.err);
    runB = r.json();
    assert.equal(runB.identity, B);
    assert.equal(runB.skipped, false);
    assert.equal(runB.views.length, 8);
    const again = await ask(['run', '--engine', 'v9.9.9', '--set', 'gaps.GAP_ON_M=2.0', '--views', 'all']);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /not run again|skipped/);
    // An unknown mode value is refused by formatIdentity, before anything runs.
    const bad = await ask(['run', '--engine', 'v9.9.9', '--mode', 'signals=maybe']);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /signals/);
    const mode = await ask(['run', '--engine', 'v9.9.9', '--mode', 'signals=off', '--views', 'X1a', '--json']);
    assert.equal(mode.code, 0, mode.err);
    assert.equal(mode.json().identity, 'v9.9.9|mode.signals=off');
    withRuns(db => assert.equal(db.prepare('SELECT note FROM runs WHERE identity = ?').get(B).note, 'trial'));
});


test('ask runs: the stored runs', async () => {
    const r = await ask(['runs', '--json']);
    assert.equal(r.code, 0, r.err);
    const list = r.json();
    assert.deepEqual(list.map(x => x.identity), [A, B, 'v9.9.9|mode.signals=off']);
    assert.ok(list.every(x => x.stale === false && x.status === 'done'));
    const t = await ask(['runs', '--limit', '1']);
    assert.equal(t.code, 0);
    assert.ok(t.out.includes(A) && !t.out.includes('mode.signals=off'), 'one row only');
    assert.match(t.out, /2 more/);
});


test('resolveRun: #id, hand-typed identity, named reference, next', () => {
    withRuns(db => {
        const opts = {dataDir, repo: repo.dir};
        assert.equal(resolveRun(db, `#${runB.id}`, opts).id, runB.id);
        assert.equal(resolveRun(db, 'v9.9.9|gaps.GAP_ON_M=2.0', opts).id, runB.id);
        assert.equal(resolveRun(db, 'base', opts).id, runA.id);
        assert.deepEqual(resolveRun(db, A, opts).tunedOn, ['X1']);
        assert.throws(() => resolveRun(db, '#999', opts), /#999/);
        assert.throws(() => resolveRun(db, 'nonsense', opts), /nonsense/);
        assert.throws(() => resolveRun(db, 'next', opts), /ask\.mjs run --engine next/);
    });
});


test('ask figures: one row per counted view, totals', async () => {
    const r = await ask(['figures', A, B, '--json']);
    assert.equal(r.code, 0, r.err);
    const res = r.json();
    assert.deepEqual(res.rows.map(x => x.view), ['X1a', 'X1b'], 'the counted views: no made-up view (none validated)');
    const [figA, figB] = withRuns(db => [readFigures(db, runA.id), readFigures(db, runB.id)]);
    for (const row of res.rows) {
        const fa = figA.find(f => f.view === row.view);
        const fb = figB.find(f => f.view === row.view);
        for (const f of FIGURE_FIELDS) {
            assert.deepEqual(row.A[f], fieldOf(fa.figures, f), `${row.view} A ${f}`);
            assert.deepEqual(row.B[f], fieldOf(fb.figures, f), `${row.view} B ${f}`);
        }
        assert.equal(row.tuned, true, 'X1 is in A\'s tunedOn');
        assert.deepEqual(row.stale, {A: false, B: false});
        assert.equal(row.chaosOnly, false);
    }
    const t = res.totals;
    assert.equal(t.tuned.views, 2);
    assert.equal(t.held.views, 0);
    for (const [side, figs] of [['A', figA], ['B', figB]]) {
        const secs = figs.filter(f => !f.view.includes('#')).map(f => f.sections.all);
        assert.equal(t.tuned[side].pullerFlat, pooled(secs, 'okFlat', 'nFlat'));
        assert.equal(t.tuned[side].pullerRest, pooled(secs, 'okRest', 'nRest'));
        assert.ok(t.tuned[side].pullerRest > 0, 'the pooled figure is a number on this race (else the test proves nothing)');
        const counted = figs.filter(f => !f.view.includes('#')).map(f => f.figures);
        assert.equal(t.tuned[side].stalls, counted.reduce((a, f) => a + f.stalls, 0));
        assert.equal(t.tuned[side]['gapAll.full'], counted.reduce((a, f) => a + f.gapAll.full, 0));
    }
    assert.notEqual(t.tuned.A['gapAll.full'], t.tuned.B['gapAll.full'], 'GAP_ON_M=2 changes the gap figures');
    const text = await ask(['figures', A, B]);
    assert.equal(text.code, 0, text.err);
    assert.match(text.out, /X1a/);
    assert.match(text.out, /tuned/);
});


test('ask figures --kinds: puller per section kind', async () => {
    const r = await ask(['figures', A, B, '--kinds', '--json']);
    assert.equal(r.code, 0, r.err);
    const k = r.json().totals.tuned.kinds;
    assert.deepEqual(Object.keys(k), ['plain', 'chaos', 'hill', 'downhill', 'wrongPuller']);
    const figA = withRuns(db => readFigures(db, runA.id)).filter(f => !f.view.includes('#'));
    for (const kind of Object.keys(k)) {
        assert.equal(k[kind].views, 2);
        assert.equal(k[kind].A.pullerRest, pooled(figA.map(f => f.sections[kind]), 'okRest', 'nRest'), kind);
        assert.equal(k[kind].A.turns, figA.reduce((a, f) => a + f.sections[kind].turns, 0), kind);
    }
    assert.ok(k.chaos.A.turns > 0, 'the chaos flag holds turns (else the test proves nothing)');
    const text = await ask(['figures', A, B, '--kinds']);
    assert.equal(text.code, 0);
    assert.match(text.out, /wrongPuller/);
});


test('ask figures: a chaos-only view counts for chaos only, a stale view not at all', async () => {
    const d = makeDataDir({extra: {...FLAGS, recordings: [`X1/${REC_A}`, {file: 'X1/b.jsonl.gz', chaosOnly: true}]}});
    made.push(d.dir);
    importAll({dataDir: d.dir});
    await runIdentity(A, {dataDir: d.dir, engineDirOf});
    await runIdentity(B, {dataDir: d.dir, engineDirOf});
    const r = await ask(['figures', A, B, '--kinds', '--json'], {dir: d.dir});
    assert.equal(r.code, 0, r.err);
    const res = r.json();
    assert.deepEqual(res.rows.map(x => [x.view, x.chaosOnly]), [['X1a', false], ['X1b', true]], 'its own row is shown, marked');
    assert.equal(res.totals.held.views, 1, 'X1 is held back (not train, no tunedOn); only X1a in the whole-race totals');
    const figA = withRuns(db => readFigures(db, 1), d.dir);
    const xa = figA.find(f => f.view === 'X1a');
    assert.equal(res.totals.held.A.stalls, xa.figures.stalls);
    assert.equal(res.totals.held.A.pullerRest, pooled([xa.sections.all], 'okRest', 'nRest'));
    assert.equal(res.totals.held.kinds.chaos.views, 2, 'both views in the chaos totals');
    assert.equal(res.totals.held.kinds.hill.views, 1);
    assert.equal(res.totals.held.kinds.chaos.A.turns, figA.reduce((a, f) => a + f.sections.chaos.turns, 0));
    const text = await ask(['figures', A, B], {dir: d.dir});
    assert.match(text.out, /chaos only/);

    // The reference rebuilt and imported: the stored figures are on the old one.
    const ref = JSON.parse(fs.readFileSync(d.files.reference, 'utf8'));
    fs.writeFileSync(d.files.reference, JSON.stringify({...ref, rebuilt: 1}));
    importAll({dataDir: d.dir});
    const s = (await ask(['figures', A, B, '--kinds', '--json'], {dir: d.dir})).json();
    assert.ok(s.rows.every(x => x.stale.A && x.stale.B), 'every row marked stale');
    assert.equal(s.totals.held.views, 0, 'stale views stay out of the totals');
    assert.equal(s.totals.held.kinds.chaos.views, 0);
    assert.equal(s.totals.held.A.stalls, 0);
    assert.match((await ask(['figures', A, B], {dir: d.dir})).out, /stale/);
    // A replay of one run makes it current again; the view stays out while the other run is stale.
    await runIdentity(A, {dataDir: d.dir, engineDirOf});
    const half = (await ask(['figures', A, B, '--json'], {dir: d.dir})).json();
    assert.deepEqual(half.rows.map(x => x.stale), [{A: false, B: true}, {A: false, B: true}]);
    assert.equal(half.totals.held.views, 0);
});


// The seconds in which any field of the element differs between the two runs' outputs of a view.
function differing(element, view, idA, idB) {
    return withRuns(db => {
        const a = readOutput(db, idA, view, ELEMENTS[element]);
        const b = readOutput(db, idB, view, ELEMENTS[element]);
        const n = Math.max(...ELEMENTS[element].flatMap(f => [a[f]?.length ?? 0, b[f]?.length ?? 0]));
        const out = [];
        for (let s = 0; s < n; s++) {
            if (ELEMENTS[element].some(f => JSON.stringify(a[f]?.[s] ?? null) !== JSON.stringify(b[f]?.[s] ?? null))) {
                out.push(s);
            }
        }
        return out;
    });
}


test('ask diff: stretches longest first', async () => {
    const r = await ask(['diff', A, B, '--element', 'gap', '--race', 'X1', '--json']);
    assert.equal(r.code, 0, r.err);
    const res = r.json();
    assert.equal(res.view, 'X1a', 'the race\'s first counted view by default');
    const list = res.stretches;
    assert.ok(list.length > 0, 'GAP_ON_M=2 changes the gap element of X1a');
    const secs = differing('gap', 'X1a', runA.id, runB.id);
    const km = withRuns(db => readOutput(db, runA.id, 'X1a', ['x.km'])['x.km']);
    for (const [i, x] of list.entries()) {
        assert.ok(x.fromS <= x.toS);
        assert.equal(x.lengthS, x.toS - x.fromS + 1);
        assert.ok(secs.includes(x.fromS) && secs.includes(x.toS), 'a stretch starts and ends on a differing second');
        assert.equal(x.km, km[x.fromS]);
        if (i > 0) {
            assert.ok(list[i - 1].lengthS >= x.lengthS, 'longest first');
        }
    }
    for (const s of secs) {
        assert.ok(list.some(x => x.fromS <= s && s <= x.toS), `second ${s} is in a stretch`);
    }
    // Gaps of up to 2 s are merged, so no two stretches are closer than 3 s.
    const byStart = [...list].sort((a, b) => a.fromS - b.fromS);
    for (let i = 1; i < byStart.length; i++) {
        assert.ok(byStart[i].fromS - byStart[i - 1].toS > 3);
    }
    const same = await ask(['diff', A, A, '--element', 'puller', '--race', 'X1', '--json']);
    assert.equal(same.code, 0, same.err);
    assert.deepEqual(same.json().stretches, []);
    const other = await ask(['diff', A, B, '--element', 'countdown', '--race', 'X1', '--view', 'X1b#2', '--json']);
    assert.equal(other.code, 0, other.err);
    assert.equal(other.json().view, 'X1b#2');
    const text = await ask(['diff', A, B, '--element', 'gap', '--race', 'X1']);
    assert.equal(text.code, 0);
    assert.match(text.out, /\+0:\d\d:\d\d/, 'race time h:mm:ss');
});


// A run store with made-up outputs, for the merging, the order and the shares on known numbers.
function syntheticRuns(outputs) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-ask-syn-'));
    made.push(dir);
    const db = openRuns(dir, {write: true});
    const put = db.prepare('INSERT INTO outputs VALUES (?, ?, ?, ?)');
    for (const [id, views] of Object.entries(outputs)) {
        db.prepare(`INSERT INTO runs (id, identity, runner, inputs, engine, params, modes, created, tuned_on, status)
                    VALUES (?, ?, 'r', '1.1', 'v9.9.9', '{}', '{}', '2026-11-01T00:00:00.000Z', '[]', 'done')`).run(Number(id), `v9.9.${id}`);
        for (const [view, fields] of Object.entries(views)) {
            for (const [field, value] of Object.entries(fields)) {
                put.run(Number(id), view, field, deflateRawSync(Buffer.from(JSON.stringify(value))));
            }
        }
    }
    return db;
}


test('diffStretches: gaps of up to 2 s merged, longest first, then by start', () => {
    const N = 50;
    const pulA = new Array(N).fill(1);
    const pulB = [...pulA];
    for (const s of [2, 3, 6, 10, ...Array.from({length: 10}, (_, i) => 20 + i), 40]) {
        pulB[s] = 2;
    }
    const km = Array.from({length: N}, (_, s) => s / 100);
    const db = syntheticRuns({1: {V: {pul: pulA, 'x.km': km}}, 2: {V: {pul: pulB, 'x.km': km}}});
    try {
        assert.deepEqual(diffStretches(db, 1, 2, {element: 'puller', view: 'V'}), [
            {fromS: 20, toS: 29, km: 0.2, lengthS: 10},
            {fromS: 2, toS: 6, km: 0.02, lengthS: 5},     // 4 and 5 the same: merged
            {fromS: 10, toS: 10, km: 0.1, lengthS: 1},    // 7, 8 and 9 the same: a stretch of its own
            {fromS: 40, toS: 40, km: 0.4, lengthS: 1},
        ]);
        assert.deepEqual(diffStretches(db, 1, 1, {element: 'puller', view: 'V'}), []);
        assert.deepEqual(windowRows(db, 1, 2, {element: 'puller', view: 'V', fromS: 5, toS: 6}),
                         [{s: 5, km: 0.05, differ: false, A: {pul: 1}, B: {pul: 1}}, {s: 6, km: 0.06, differ: true, A: {pul: 1}, B: {pul: 2}}]);
        assert.throws(() => windowRows(db, 1, 2, {element: 'puller', view: 'V', fromS: 0, toS: 300}), /300/);
        assert.equal(windowRows(db, 1, 2, {element: 'puller', view: 'V', fromS: 0, toS: 299}).length, N, 'cut at the end of the outputs');
    } finally {
        db.close();
    }
});


test('viewCheck: shares over the seconds both views have, median countdown difference', () => {
    // 10 seconds; the made-up view has no tick in 0 and 1, so 8 seconds count.
    const own = {seen: Array(10).fill(1), pul: Array(10).fill(1), toMy: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
                 line: Array(10).fill([]), gap: Array(10).fill(0), grp: Array(10).fill(1)};
    const madeUp = {...own, seen: [0, 0, 1, 1, 1, 1, 1, 1, 1, 1], pul: [1, 1, 2, 2, 1, 1, 1, 1, 1, 1],
                    toMy: [9, 8, 10, 9, 8, null, 3, 2, 1, 4], line: [[], [], [2], [], [], [], [], [], [], []], gap: null};
    const db = syntheticRuns({1: {own, made: madeUp}});
    try {
        assert.deepEqual(viewCheck(db, 1, {made: 'made', own: 'own'}), {
            seconds: 8,
            // pul differs in 2 and 3; toMy in 2, 3, 4, 5 (null) and 9; line in 2; gap is null throughout (0 in own); grp never.
            equal: {pul: 75, toMy: 37.5, line: 87.5, gap: 0, grp: 100},
            // |diff| where both are numbers: 3, 3, 3, 0, 0, 0, 4 -> sorted 0 0 0 3 3 3 4 -> median 3.
            toMyMedAbs: 3,
            // Only where they differ (both numbers): 3, 3, 3, 4 -> median (index 2) 3, p90 (index 3) 4.
            toMyDiff: {n: 4, med: 3, p90: 4},
        });
        const same = syntheticRuns({1: {own, made: {...own}}});
        try {
            assert.deepEqual(viewCheck(same, 1, {made: 'made', own: 'own'}).toMyDiff, {n: 0, med: null, p90: null});
        } finally {
            same.close();
        }
    } finally {
        db.close();
    }
});


test('ask window: rows from–to, at most 300 s', async () => {
    const r = await ask(['window', '--element', 'gap', '--race', 'X1', '--from', '100', '--to', '0:01:49', '--runs', `${A},${B}`, '--json']);
    assert.equal(r.code, 0, r.err);
    const rows = r.json().rows;
    assert.deepEqual(rows.map(x => x.s), [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
    const [oa, ob] = withRuns(db => [readOutput(db, runA.id, 'X1a', ['gap', 'gv']), readOutput(db, runB.id, 'X1a', ['gap', 'gv'])]);
    for (const x of rows) {
        assert.deepEqual(x.A, {gap: oa.gap[x.s], gv: oa.gv[x.s]});
        assert.deepEqual(x.B, {gap: ob.gap[x.s], gv: ob.gv[x.s]});
    }
    const text = await ask(['window', '--element', 'puller', '--race', 'X1', '--from', '100', '--to', '109', '--runs', `${A},${B}`]);
    assert.equal(text.code, 0, text.err);
    assert.match(text.out, /\+0:01:40/);
    assert.match(text.out, /#\d/, 'riders as #k');
    const long = await ask(['window', '--element', 'gap', '--race', 'X1', '--from', '0', '--to', '300', '--runs', `${A},${B}`]);
    assert.equal(long.code, 1);
    assert.match(long.err, /300/);
});


test('ask propose / sections', async () => {
    const r = await ask(['propose', '--race', 'X1', '--json']);
    assert.equal(r.code, 0, r.err);
    const res = r.json();
    const inputs = openInputs(dataDir);
    try {
        const ref = JSON.parse(inputs.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json);
        const row = inputs.prepare('SELECT * FROM proposals WHERE race = ?').get('X1');
        assert.equal(row.version, String(LADDER_VERSION));
        assert.deepEqual(JSON.parse(row.json), alignLadder(ref).proposals);
        assert.equal(res.version, LADDER_VERSION);
        assert.deepEqual(res.proposals, alignLadder(ref).proposals);
    } finally {
        inputs.close();
    }
    // Replaced by the next propose: still one row.
    assert.equal((await ask(['propose', '--race', 'X1'])).code, 0);
    const inputs2 = new DatabaseSync(path.join(dataDir, INPUTS_FILE), {readOnly: true});
    assert.equal(inputs2.prepare('SELECT COUNT(*) AS n FROM proposals').get().n, 1);
    inputs2.close();

    const s = await ask(['sections', '--race', 'X1', '--json']);
    assert.equal(s.code, 0, s.err);
    const [race] = readRaces(fs.readFileSync(path.join(dataDir, 'races.json'), 'utf8'), {base: dataDir}).races;
    assert.deepEqual(s.json(), effectiveSections(race));
    assert.deepEqual(s.json().map(x => [x.kind, x.fromS, x.toS, x.source]),
                     [['chaos', 0, 60, 'flag'], ['hill', 200, 260, 'hand'], ['unjudged', 300, 320, 'flag']]);
    const t = await ask(['sections', '--race', 'X1']);
    assert.match(t.out, /hill.*\+0:03:20.*\+0:04:20/);
    assert.equal((await ask(['sections', '--race', 'X9'])).code, 1);
});


test('ask viewcheck: shares per field', async () => {
    const r = await ask(['viewcheck', '--race', 'X1', '--run', A, '--json']);
    assert.equal(r.code, 0, r.err);
    const checks = r.json().checks;
    // X1a's recorder is #2, X1b's #3: b's recorder made up from a, and a's from b.
    assert.deepEqual(checks.map(c => [c.made, c.own]), [['X1a#3', 'X1b'], ['X1b#2', 'X1a']]);
    for (const c of checks) {
        assert.ok(c.seconds > 0);
        assert.deepEqual(Object.keys(c.equal), ['pul', 'toMy', 'line', 'gap', 'grp']);
        for (const v of Object.values(c.equal)) {
            assert.ok(v >= 0 && v <= 100, `share ${v}`);
        }
        assert.ok(c.toMyMedAbs === null || c.toMyMedAbs >= 0);
        assert.deepEqual(Object.keys(c.toMyDiff), ['n', 'med', 'p90']);
        assert.ok(c.toMyDiff.n >= 0 && c.toMyDiff.n <= c.seconds);
    }
    const text = await ask(['viewcheck', '--race', 'X1', '--run', A]);
    assert.equal(text.code, 0);
    assert.match(text.out, /X1a#3/);
    // The default run is next: none yet, then one with just the four views.
    const none = await ask(['viewcheck', '--race', 'X1']);
    assert.equal(none.code, 1);
    assert.match(none.err, /run --engine next/);
    const mk = await ask(['run', '--engine', 'next', '--views', 'X1a,X1b,X1a#3,X1b#2', '--json']);
    assert.equal(mk.code, 0, mk.err);
    assert.equal(mk.json().identity, repo.next);
    const next = await ask(['viewcheck', '--race', 'X1', '--json']);
    assert.equal(next.code, 0, next.err);
    assert.equal(next.json().run.identity, repo.next);
    // A run without the made-up views says how to add them.
    const missing = await ask(['viewcheck', '--race', 'X1', '--run', 'v9.9.9|mode.signals=off']);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /--views/);
});


test('ask sql: read only', async () => {
    const count = () => withRuns(db => db.prepare('SELECT COUNT(*) AS n FROM runs').get().n);
    const posCount = () => {
        const db = new DatabaseSync(path.join(dataDir, 'race-positions.sqlite'), {readOnly: true});
        try {
            return db.prepare('SELECT COUNT(*) AS n FROM views').get().n;
        } finally {
            db.close();
        }
    };
    const n = count();
    const p = posCount();
    const ok = await ask(['sql', 'SELECT count(*) AS n FROM runs', '--json']);
    assert.equal(ok.code, 0, ok.err);
    assert.deepEqual(ok.json().rows, [{n}]);
    const commented = await ask(['sql', '  /* the views */ -- of every race\n  SELECT count(*) AS n, \';\' AS semi FROM pos.views', '--json']);
    assert.equal(commented.code, 0, commented.err);
    assert.deepEqual(commented.json().rows, [{n: p, semi: ';'}]);
    const withQ = await ask(['sql', 'WITH r AS (SELECT id FROM runs) SELECT count(*) AS n FROM r;', '--json']);
    assert.equal(withQ.code, 0, withQ.err);
    const text = await ask(['sql', 'SELECT id, identity FROM runs ORDER BY id']);
    assert.equal(text.code, 0);
    assert.match(text.out, /identity/);
    for (const q of ['DELETE FROM runs', `ATTACH DATABASE '${path.join(dataDir, INPUTS_FILE)}' AS i`, 'SELECT 1; DELETE FROM runs',
                     'WITH a AS (SELECT 1) DELETE FROM runs', 'WITH a AS (SELECT 1) DELETE FROM pos.views',
                     'WITH a AS (SELECT 1) INSERT INTO pos.views SELECT * FROM pos.views', 'PRAGMA table_info(runs)', '/* unclosed SELECT 1']) {
        const r = await ask(['sql', q]);
        assert.equal(r.code, 1, `${q} refused or failed`);
    }
    assert.equal(count(), n);
    assert.equal(posCount(), p);
    const ticks = await ask(['sql', 'SELECT * FROM ticks']);
    assert.equal(ticks.code, 1);
    assert.match(ticks.err, /no such table/);
});


test('ask import: a missing or broken recording or plan is exit 1 with no path in the message', async () => {
    const cases = [
        ['missing recording', d => fs.rmSync(d.files.a), /recording X1a: file not found/],
        ['broken recording', d => fs.writeFileSync(d.files.a, 'garbage from Bert B\n'), /recording X1a: the first line is no JSON/],
        ['missing plan', d => fs.rmSync(d.files.plan), /plan P1TEST: file not found/],
    ];
    for (const [what, breakIt, want] of cases) {
        const d = makeDataDir();
        made.push(d.dir);
        breakIt(d);
        const r = await ask(['import'], {dir: d.dir});
        assert.equal(r.code, 1, what);
        assert.match(r.err, want, what);
        for (const part of [d.dir, 'Bert_B', REC_A, ...NAMES]) {
            assert.ok(!r.err.includes(part) && !r.out.includes(part), `${what}: ${part} in ${JSON.stringify(r.err)}`);
        }
    }
});


test('ask import re-scores the stored runs; ask rescore', async () => {
    const d = makeDataDir();
    made.push(d.dir);
    assert.equal((await ask(['rescore'], {dir: d.dir})).code, 1, 'no run store yet');
    importAll({dataDir: d.dir});
    const first = await runIdentity(A, {dataDir: d.dir, engineDirOf});
    // A confirmed chaos section over the whole race, then import: the stored run sees it as a new one would.
    const file = path.join(d.dir, 'races.json');
    const [race] = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ref = JSON.parse(fs.readFileSync(d.files.reference, 'utf8'));
    fs.writeFileSync(file, JSON.stringify([{...race, sections: [{kind: 'chaos', fromS: 0, toS: ref.N, source: 'hand'}]}], null, 2));
    const imp = await ask(['import', '--json'], {dir: d.dir});
    assert.equal(imp.code, 0, imp.err);
    assert.deepEqual(imp.json(), {races: 1, recordings: 2, views: 8, rescore: {rescored: 2, staleViews: 0, goneViews: 0}});
    assert.match((await ask(['import'], {dir: d.dir})).out, /re-scored 2 views, 0 stale, 0 gone/);
    const fresh = await runIdentity(B, {dataDir: d.dir, engineDirOf});
    const k = (await ask(['figures', `#${first.id}`, `#${fresh.id}`, '--kinds', '--json'], {dir: d.dir})).json().totals.held.kinds;
    assert.ok(k.chaos.A.turns > 0);
    assert.equal(k.chaos.A.turns, k.chaos.B.turns, 'chaos turns: the old run as the new one');
    assert.equal(k.plain.A.turns, 0);
    assert.equal(k.plain.B.turns, 0);
    const r = await ask(['rescore', '--json'], {dir: d.dir});
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.json(), {rescored: 4, staleViews: 0, goneViews: 0});
    assert.match((await ask(['rescore'], {dir: d.dir})).out, /re-scored 4 views, 0 stale, 0 gone/);
});


test('ask run --races: the counted views of those races', async () => {
    const d = makeDataDir();
    made.push(d.dir);
    // A second race X2: Cleo's recording on its own, on the same reference.
    fs.writeFileSync(path.join(d.dir, 'races.json'), JSON.stringify([d.race, {...d.race, key: 'X2', recordings: ['X1/b.jsonl.gz']}], null, 2));
    importAll({dataDir: d.dir});
    const two = await ask(['run', '--engine', 'v9.9.9', '--races', 'X2', '--json'], {dir: d.dir});
    assert.equal(two.code, 0, two.err);
    assert.deepEqual(two.json().views, ['X2']);
    const both = await ask(['run', '--engine', 'v9.9.9', '--races', 'X2,X1', '--json'], {dir: d.dir});
    assert.equal(both.code, 0, both.err);
    assert.deepEqual(both.json().views, ['X1a', 'X1b', 'X2'], 'in the input store\'s order');
    assert.deepEqual(both.json().ran, ['X1a', 'X1b']);
    const unknown = await ask(['run', '--engine', 'v9.9.9', '--races', 'X1,X9'], {dir: d.dir});
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /unknown race X9/);
    const twice = await ask(['run', '--engine', 'v9.9.9', '--races', 'X1', '--views', 'all'], {dir: d.dir});
    assert.equal(twice.code, 2);
    assert.match(twice.err, /--races or --views/);
    assert.equal((await ask(['run', '--engine', 'v9.9.9', '--races', 'X1,'], {dir: d.dir})).code, 2);
});


// A data folder of its own whose races.json is changed by hand and imported again.
function editable() {
    const d = makeDataDir();
    made.push(d.dir);
    importAll({dataDir: d.dir});
    const file = path.join(d.dir, 'races.json');
    d.edit = fn => {
        const [race] = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify([fn(race)], null, 2));
        importAll({dataDir: d.dir});
    };
    return d;
}


test('ask figures, viewcheck: changed recordings or a changed route make the views stale', async () => {
    const d = editable();
    await runIdentity(A, {dataDir: d.dir, engineDirOf, views: 'all'});
    d.edit(race => ({...race, recordings: [race.recordings[1], race.recordings[0]]}));
    const f = await ask(['figures', A, A, '--json'], {dir: d.dir});
    assert.equal(f.code, 0, f.err);
    assert.deepEqual(f.json().rows.map(x => [x.view, x.stale, x.gone]), [['X1a', {A: true, B: true}, false], ['X1b', {A: true, B: true}, false]]);
    assert.equal(f.json().totals.held.views, 0);
    assert.match((await ask(['diff', A, A, '--element', 'puller', '--race', 'X1'], {dir: d.dir})).out, /stale: A and B on older inputs/);

    // Back to the old order and current again; then a route: every view stale.
    d.edit(race => ({...race, recordings: [race.recordings[1], race.recordings[0]]}));
    assert.deepEqual((await ask(['figures', A, A, '--json'], {dir: d.dir})).json().rows.map(x => x.stale), [{A: false, B: false}, {A: false, B: false}]);
    fs.writeFileSync(path.join(d.dir, 'route.json'), JSON.stringify({segments: []}));
    d.edit(race => ({...race, route: 'route.json'}));
    const r = (await ask(['figures', A, A, '--json'], {dir: d.dir})).json();
    assert.equal(r.rows.length, 2);
    assert.ok(r.rows.every(x => x.stale.A && x.stale.B && !x.gone));
    const v = await ask(['viewcheck', '--race', 'X1', '--run', A, '--json'], {dir: d.dir});
    assert.equal(v.code, 0, v.err);
    assert.deepEqual(v.json().checks.map(c => c.state), [{made: 'stale', own: 'stale'}, {made: 'stale', own: 'stale'}]);
    assert.match((await ask(['viewcheck', '--race', 'X1', '--run', A], {dir: d.dir})).out, /stale/);
});


test('ask figures, diff, window, refs, run: a dropped recording leaves gone rows, exit 0', async () => {
    const d = editable();
    await runIdentity(A, {dataDir: d.dir, engineDirOf});
    d.edit(race => ({...race, recordings: [race.recordings[0]]}));
    const f = await ask(['figures', A, A, '--json'], {dir: d.dir});
    assert.equal(f.code, 0, f.err);
    assert.deepEqual(f.json().rows.map(x => [x.view, x.gone, x.inTotals]), [['X1a', true, false], ['X1b', true, false]]);
    assert.equal(f.json().totals.held.views + f.json().totals.tuned.views, 0);
    const text = await ask(['figures', A, A], {dir: d.dir});
    assert.equal(text.code, 0, text.err);
    assert.match(text.out, /X1a .*gone/);
    const diff = await ask(['diff', A, A, '--element', 'puller', '--race', 'X1', '--view', 'X1a', '--json'], {dir: d.dir});
    assert.equal(diff.code, 0, diff.err);
    assert.deepEqual(diff.json().state, {A: 'gone', B: 'gone'});
    assert.match((await ask(['diff', A, A, '--element', 'puller', '--race', 'X1', '--view', 'X1a'], {dir: d.dir})).out, /gone: A and B/);
    const win = await ask(['window', '--element', 'puller', '--race', 'X1', '--view', 'X1b', '--from', '100', '--to', '101', '--runs', `${A},${A}`],
                          {dir: d.dir});
    assert.equal(win.code, 0, win.err);
    assert.match(win.out, /gone/);
    assert.equal((await ask(['diff', A, A, '--element', 'puller', '--race', 'X1', '--view', 'X1c'], {dir: d.dir})).code, 1, 'a view nobody has');
    assert.equal((await ask(['refs', '--dry'], {dir: d.dir})).code, 0);
    // Gone figures make no reference present: X1, the counted view now, has none yet.
    assert.equal(referenceStates([{identity: A}], {dataDir: d.dir})[0].state, 'stale');
    const again = await ask(['run', '--engine', 'v9.9.9', '--json'], {dir: d.dir});
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(again.json().ran, ['X1']);
    const after = (await ask(['figures', A, A, '--json'], {dir: d.dir})).json();
    assert.deepEqual(after.rows.map(x => [x.view, x.gone, x.inTotals]), [['X1', false, true], ['X1a', true, false], ['X1b', true, false]]);
    assert.equal(after.totals.held.views, 1);
    assert.equal(referenceStates([{identity: A}], {dataDir: d.dir})[0].state, 'present');
});


test('figuresTable: a run with tunedOn is tuned on exactly those races, else on train', async () => {
    const d = makeDataDir({extra: {train: true}});
    made.push(d.dir);
    importAll({dataDir: d.dir});
    const other = await runIdentity(A, {dataDir: d.dir, engineDirOf, views: ['X1a'], tunedOn: ['Z9']});
    const plain = await runIdentity(B, {dataDir: d.dir, engineDirOf, views: ['X1a']});
    const tuned = async (a, b) => (await ask(['figures', a, b, '--json'], {dir: d.dir})).json().rows[0].tuned;
    assert.equal(await tuned(`#${other.id}`, `#${other.id}`), false, 'tunedOn Z9 overrides train: X1 held back');
    assert.equal(await tuned(`#${plain.id}`, `#${plain.id}`), true, 'no tunedOn: train');
    assert.equal(await tuned(`#${other.id}`, `#${plain.id}`), true, 'tuned for B');
});


test('ask: no names or ids in any output', () => {
    const text = printed.join('\n');
    assert.ok(text.length > 2000 && text.includes('X1a#3') && text.includes(B), 'the outputs were collected');
    for (const id of Object.values(IDS)) {
        assert.ok(!text.includes(id), `id ${id} in the output`);
    }
    for (const part of [...NAMES, 'Bert_B', REC_A, 'b.jsonl.gz']) {
        assert.ok(!text.includes(part), `${part} in the output`);
    }
});


test('ask: unknown command or element → usage and exit code 2', async () => {
    for (const argv of [[], ['nope'], ['diff', A, B, '--element', 'nope', '--race', 'X1'],
                        ['window', '--element', 'nope', '--race', 'X1', '--from', '0', '--to', '9', '--runs', `${A},${B}`],
                        ['runs', '--bogus'], ['figures', A], ['sql'], ['diff', A, B, '--race', 'X1']]) {
        const out = [];
        const err = [];
        const code = await run(argv, {log: l => out.push(l), warn: l => err.push(l), engineDirOf, repo: repo.dir});
        assert.equal(code, 2, argv.join(' '));
        assert.match(err.join('\n'), /usage/);
    }
});


test('ask show: x.sig as the waiting rider and the four signals, with the change account its score over the threshold', () => {
    assert.equal(show('x.sig', {p: 3, on: [true, false, null, true]}), '#3 [true,false,null,true]');
    assert.equal(show('x.sig', {p: 3, on: [true, false, null, true], sc: 7.5, th: 10, tm: new Array(12).fill(0)}),
                 '#3 [true,false,null,true] 7.5/10');
    assert.equal(show('x.sig', {p: 0, on: [false, false, false, false], sc: 0, th: 10, tm: new Array(12).fill(0)}),
                 '#0 [false,false,false,false] 0/10', 'a score of 0 is shown');
    assert.equal(show('x.sig', null), '–');
});
