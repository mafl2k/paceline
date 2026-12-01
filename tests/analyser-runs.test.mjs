// Run with: node --test tests/analyser-runs.test.mjs
// The analyser's run store (tools/analyser/runs.mjs): runIdentity over the made-up data folder with this
// checkout as the engine (engineDirOf), the runner hash, the stored outputs and figures, and rescore.
// node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {RUNS_FILE, runnerFiles, runnerHash, openRuns, runIdentity, listRuns, readOutput, readFigures, rescore} from '../tools/analyser/runs.mjs';
import {importAll, openInputs, loadView} from '../tools/analyser/inputs.mjs';
import {analyse} from '../tools/ride-report/analyse.mjs';
import {runEngine} from '../tools/race-ref/engines.mjs';
import {score, sectionFigures} from '../tools/race-ref/score.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import {IDS} from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;

// One data folder for the whole file: the tests run in order and build on each other's runs (named
// below). The rescore tests change races.json and come last.
const data = makeDataDir();
importAll({dataDir: data.dir});
const dataDir = data.dir;
const made = [data.dir];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

const withRuns = fn => {
    const db = openRuns(dataDir);
    try {
        return fn(db);
    } finally {
        db.close();
    }
};

const withWrite = fn => {
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    try {
        return fn(db);
    } finally {
        db.close();
    }
};

// The engine's out of one view replayed directly, the way score.mjs run does it, with {ref, me, race}.
async function direct(viewId, {params = null} = {}) {
    const inputs = openInputs(dataDir);
    try {
        const v = loadView(inputs, viewId);
        const {result, ride} = analyse(v.text, {plans: v.plans});
        const plan = ride.plans.get(v.ref.planSig);
        const pos = Object.fromEntries(plan.riders.map((r, i) => [String(r.id), i + 1]));
        const t0 = v.ref.t0 ?? result.overview.rollOff.at;
        const me = pos[String(ride.selfId)] ?? 0;
        const out = await runEngine(ROOT, ride, {N: v.ref.N, t0, pos, plan, route: v.route, params, extras: true});
        return {out, ref: v.ref, me, race: v.race};
    } finally {
        inputs.close();
    }
}

const roundTrip = v => JSON.parse(JSON.stringify(v ?? null));
const OUTPUT_KEYS = out => [...Object.keys(out).filter(k => k !== 'x'), ...Object.keys(out.x ?? {}).map(k => `x.${k}`)];

// Filled by the first test: the plain run of 'v9.9.9' with today's runner.
let first = null;


test('RUNS_FILE and runnerHash: 12 hex over the runner closure', () => {
    assert.equal(RUNS_FILE, 'race-runs.sqlite');
    assert.match(runnerHash(ROOT), /^[0-9a-f]{12}$/);
    const h = crypto.createHash('sha256');
    for (const f of runnerFiles(ROOT)) {
        h.update(f);
        h.update('\0');
        h.update(fs.readFileSync(path.join(ROOT, f)));
    }
    assert.equal(runnerHash(ROOT), h.digest('hex').slice(0, 12), 'path, NUL, content per file of runnerFiles');
});


// A temp repo with the given files (repo-relative path -> text), registered for cleanup.
function tempRepo(files) {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-runner-'));
    made.push(repo);
    for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), {recursive: true});
        fs.writeFileSync(path.join(repo, rel), text);
    }
    return repo;
}


test('runnerFiles: the runner closure, without the query, command and page code', () => {
    const files = runnerFiles(ROOT);
    for (const f of ['tools/analyser/runs.mjs', 'tools/analyser/views.mjs', 'tools/analyser/inputs.mjs',
                     'tools/race-ref/engines.mjs', 'tools/race-ref/score.mjs', 'tools/ride-report/analyse.mjs',
                     'pages/src/engine/rotation.mjs']) {
        assert.ok(files.includes(f), f);
    }
    for (const f of ['tools/analyser/ask.mjs', 'tools/analyser/query.mjs', 'tools/analyser/refs.mjs']) {
        assert.ok(!files.includes(f), f);
    }
    assert.ok(!files.some(f => f.startsWith('tools/analyser/web/')));
    assert.deepEqual(files, [...files].sort());
});


test('runnerFiles: pages/src files are hashed but not followed', () => {
    const repo = tempRepo({
        'tools/analyser/runs.mjs': "import {a} from '../ride-report/a.mjs';\nimport fs from 'node:fs';\nexport const r = 1;\n",
        'tools/ride-report/a.mjs': "import {p} from '../../pages/src/engine/p.mjs';\nexport {q} from './b.mjs';\n",
        'tools/ride-report/b.mjs': "export const q = 1;\n",
        'pages/src/engine/p.mjs': "import {z} from './z.mjs';\nexport const p = 1;\n",
        'pages/src/engine/z.mjs': 'export const z = 1;\n',
    });
    assert.deepEqual(runnerFiles(repo), ['pages/src/engine/p.mjs', 'tools/analyser/runs.mjs', 'tools/ride-report/a.mjs',
                                         'tools/ride-report/b.mjs']);
});


test('runnerHash: unchanged by a file outside the closure, changed by one inside', () => {
    const repo = tempRepo({});
    for (const d of ['tools', 'pages/src']) {
        fs.mkdirSync(path.dirname(path.join(repo, d)), {recursive: true});
        fs.cpSync(path.join(ROOT, d), path.join(repo, d), {recursive: true});
    }
    const want = runnerHash(repo);
    assert.equal(want, runnerHash(ROOT), 'a copy hashes like the checkout');
    const put = (rel, text) => {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), {recursive: true});
        fs.writeFileSync(path.join(repo, rel), text);
    };
    put('tools/analyser/web/x.mjs', 'export const x = 1;\n');
    fs.appendFileSync(path.join(repo, 'tools/analyser/query.mjs'), '\n// edited\n');
    fs.appendFileSync(path.join(repo, 'tools/analyser/ask.mjs'), '\n// edited\n');
    fs.appendFileSync(path.join(repo, 'pages/src/engine/turns.mjs'), '\n// the engine is the run identity\n');
    assert.equal(runnerHash(repo), want);
    fs.appendFileSync(path.join(repo, 'tools/analyser/views.mjs'), '\n// edited\n');
    const changed = runnerHash(repo);
    assert.notEqual(changed, want);
    fs.appendFileSync(path.join(repo, 'pages/src/engine/plan.mjs'), '\n// edited\n');
    assert.notEqual(runnerHash(repo), changed, 'the checkout\'s plan.mjs builds the ride: counted');
});


test('runnerFiles: a relative import that does not resolve is an error naming the importing file', () => {
    const repo = tempRepo({
        'tools/analyser/runs.mjs': "import {a} from '../ride-report/a.mjs';\n",
        'tools/ride-report/a.mjs': "import {b} from './gone.mjs';\n",
    });
    assert.throws(() => runnerFiles(repo), /tools\/ride-report\/a\.mjs/);
    assert.throws(() => runnerHash(repo), /tools\/ride-report\/a\.mjs/);
    const repo2 = tempRepo({'tools/analyser/runs.mjs': "import {a} from '../../pages/src/engine/gone.mjs';\n"});
    assert.throws(() => runnerFiles(repo2), /tools\/analyser\/runs\.mjs/, 'a pages/src import that is missing too');
});


test('runIdentity: stores outputs and figures', async () => {
    const statusAtFirstView = [];
    const r = await runIdentity('v9.9.9', {dataDir, engineDirOf, note: 'first', tunedOn: ['X1'], log: line => {
        if (!statusAtFirstView.length && /X1a/.test(line)) {
            statusAtFirstView.push(withRuns(db => listRuns(db).find(x => x.identity === 'v9.9.9').status));
        }
    }});
    first = r;
    assert.equal(r.skipped, false);
    assert.equal(r.identity, 'v9.9.9');
    assert.deepEqual(r.views, ['X1a', 'X1b'], 'the counted views: both recordings, no made-up view');
    assert.deepEqual(r.ran, ['X1a', 'X1b']);
    assert.deepEqual(statusAtFirstView, ['running'], 'the row is there, running, before the first view');
    const {ref} = await direct('X1a');
    withRuns(db => {
        for (const view of ['X1a', 'X1b']) {
            const o = readOutput(db, r.id, view, ['pul', 'toMy', 'x.sig']);
            assert.deepEqual(Object.keys(o), ['pul', 'toMy', 'x.sig']);
            for (const k of Object.keys(o)) {
                assert.ok(Array.isArray(o[k]) && o[k].length === ref.N, `${view} ${k}: an array of ref.N`);
            }
        }
        const f = readFigures(db, r.id);
        assert.deepEqual(f.map(x => x.view), ['X1a', 'X1b']);
        assert.ok(f.every(x => x.race === 'X1'));
        // score()'s figures (pinned against a direct run in the next test) and sectionFigures'.
        assert.ok(f.every(x => 'pullerFlat' in x.figures && 'byCause' in x.figures && x.sections.all.turns === ref.turns.length));
        const runs = listRuns(db);
        assert.equal(runs.length, 1);
        assert.deepEqual({...runs[0], created: null}, {id: r.id, identity: 'v9.9.9', runner: runnerHash(ROOT), stale: false,
                                                       engine: 'v9.9.9', created: null, note: 'first', status: 'done', error: null, views: 2});
        assert.ok(!Number.isNaN(Date.parse(runs[0].created)) && runs[0].created === new Date(runs[0].created).toISOString());
    });
    withWrite(db => {
        const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(r.id);
        assert.equal(row.commit_sha, null, 'no commit with engineDirOf');
        assert.equal(row.params, '{}');
        assert.equal(row.modes, '{}');
        assert.equal(row.tuned_on, '["X1"]');
        assert.match(row.inputs, /^\d+\.\d+$/);
        // Every view's figures carry the sha of the reference they were scored on.
        const sha = crypto.createHash('sha256').update(fs.readFileSync(data.files.reference)).digest('hex');
        assert.deepEqual(db.prepare('SELECT view, ref_sha FROM figures WHERE run = ? ORDER BY view').all(r.id).map(x => ({...x})),
                         [{view: 'X1a', ref_sha: sha}, {view: 'X1b', ref_sha: sha}]);
    });
});


test('runIdentity: figures equal score() of a direct run', async () => {
    const {out, ref, me} = await direct('X1a');
    withRuns(db => {
        const f = readFigures(db, first.id).find(x => x.view === 'X1a');
        assert.deepEqual(f.figures, roundTrip(score(ref, out, {me})));
        assert.deepEqual(f.sections, roundTrip(sectionFigures(ref, out, {me, sections: []})));
        // Every key of out is stored, x as one field per key, and reads back as it was.
        const keys = OUTPUT_KEYS(out);
        assert.ok(keys.includes('x.km') && keys.includes('pul'));
        const stored = db.prepare('SELECT field FROM outputs WHERE run = ? AND view = ? ORDER BY field').all(first.id, 'X1a').map(x => x.field);
        assert.deepEqual(stored, [...keys].sort());
        const o = readOutput(db, first.id, 'X1a', keys);
        for (const k of keys) {
            const want = k.startsWith('x.') ? out.x[k.slice(2)] : out[k];
            assert.deepEqual(o[k], roundTrip(want), k);
        }
    });
});


test('runIdentity: a run that exists is not run again', async () => {
    const again = await runIdentity('v9.9.9', {dataDir, engineDirOf});
    assert.deepEqual(again, {id: first.id, identity: 'v9.9.9', skipped: true, views: ['X1a', 'X1b'], ran: []});
    const other = await runIdentity('v9.9.9', {dataDir, engineDirOf, runner: 'other', views: ['X1a']});
    assert.equal(other.skipped, false);
    assert.notEqual(other.id, first.id);
    assert.deepEqual(other.views, ['X1a']);
    withRuns(db => {
        const byOther = listRuns(db, {runner: 'other'});
        assert.equal(byOther.find(x => x.id === first.id).stale, true, 'the old runner is stale for runner "other"');
        assert.equal(byOther.find(x => x.id === other.id).stale, false);
        const today = listRuns(db);
        assert.equal(today.find(x => x.id === first.id).stale, false);
        assert.equal(today.find(x => x.id === other.id).stale, true);
        assert.equal(today.find(x => x.id === other.id).views, 1);
    });
});


// The rows of a run's outputs and figures with their rowid: a replayed view is deleted and written again (new rowids),
// an untouched one keeps them.
const rowsOf = (runId, views) => withWrite(db => views.map(v => ({
    view: v,
    outputs: db.prepare('SELECT rowid, field, hex(data) AS h FROM outputs WHERE run = ? AND view = ? ORDER BY field').all(runId, v).map(x => ({...x})),
    figures: db.prepare('SELECT rowid, json, sections, ref_sha FROM figures WHERE run = ? AND view = ?').all(runId, v).map(x => ({...x})),
})));


test('runIdentity: asking for more views runs only the missing ones', async () => {
    const before = rowsOf(first.id, ['X1a', 'X1b']);
    assert.ok(before.every(v => v.outputs.length > 5 && v.figures.length === 1));
    const r = await runIdentity('v9.9.9', {dataDir, engineDirOf, views: 'all'});
    const madeUp = ['X1a#1', 'X1a#3', 'X1a#4', 'X1b#1', 'X1b#2', 'X1b#4'];
    assert.deepEqual(r, {id: first.id, identity: 'v9.9.9', skipped: false, views: ['X1a', ...madeUp.slice(0, 3), 'X1b', ...madeUp.slice(3)],
                         ran: madeUp});
    assert.deepEqual(rowsOf(first.id, ['X1a', 'X1b']), before, 'the recorder views were not replayed');
    withRuns(db => {
        const row = listRuns(db).find(x => x.id === first.id);
        assert.equal(row.status, 'done');
        assert.equal(row.views, 8);
    });
    const again = await runIdentity('v9.9.9', {dataDir, engineDirOf, views: 'all'});
    assert.equal(again.skipped, true);
    assert.deepEqual(again.ran, []);
});


test('runIdentity: hand-typed forms are one run', async () => {
    const a = await runIdentity('v9.9.9|gaps.GAP_ON_M=12.0', {dataDir, engineDirOf, views: ['X1a']});
    assert.equal(a.skipped, false);
    assert.equal(a.identity, 'v9.9.9|gaps.GAP_ON_M=12');
    const b = await runIdentity('v9.9.9|gaps.GAP_ON_M=1.2e1', {dataDir, engineDirOf, views: ['X1a']});
    assert.deepEqual(b, {id: a.id, identity: 'v9.9.9|gaps.GAP_ON_M=12', skipped: true, views: ['X1a'], ran: []});
    withWrite(db => assert.equal(db.prepare('SELECT params FROM runs WHERE id = ?').get(a.id).params, '{"gaps":{"GAP_ON_M":12}}'));
    // A setting reaches the engine: 12 leaves this race's gap view as the default (10) makes it, 2 does not.
    const c = await runIdentity('v9.9.9|gaps.GAP_ON_M=2', {dataDir, engineDirOf, views: ['X1a']});
    const {out} = await direct('X1a', {params: {gaps: {GAP_ON_M: 2}}});
    withRuns(db => {
        const gv = readOutput(db, c.id, 'X1a', ['gv']).gv;
        assert.deepEqual(gv, roundTrip(out.gv));
        assert.notDeepEqual(gv, readOutput(db, first.id, 'X1a', ['gv']).gv, 'GAP_ON_M=2 changes the gap view of this race');
    });
});


test('runIdentity: a run stopped half way is run again', async () => {
    const fieldsOf = (db, view) => db.prepare('SELECT COUNT(*) AS n FROM outputs WHERE run = ? AND view = ?').get(first.id, view).n;
    const full = withWrite(db => fieldsOf(db, 'X1a'));
    assert.ok(full > 5);
    withWrite(db => {
        db.prepare('UPDATE runs SET status = \'running\' WHERE id = ?').run(first.id);
        db.prepare('DELETE FROM outputs WHERE run = ? AND view = ?').run(first.id, 'X1b');
    });
    const r = await runIdentity('v9.9.9', {dataDir, engineDirOf});
    assert.equal(r.skipped, false);
    assert.equal(r.id, first.id, 'under the same id');
    assert.deepEqual(r.views, ['X1a', 'X1b']);
    withWrite(db => {
        assert.equal(fieldsOf(db, 'X1a'), full);
        assert.equal(fieldsOf(db, 'X1b'), full);
        assert.equal(db.prepare('SELECT status FROM runs WHERE id = ?').get(first.id).status, 'done');
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM figures WHERE run = ?').get(first.id).n, 2);
    });
});


test('runIdentity: an engine error marks the run failed', async () => {
    await assert.rejects(runIdentity('v9.9.9|gaps.NOPE=1', {dataDir, engineDirOf}), /NOPE/);
    withRuns(db => {
        const row = listRuns(db).find(x => x.identity === 'v9.9.9|gaps.NOPE=1');
        assert.equal(row.status, 'failed');
        assert.match(row.error, /NOPE/);
        assert.equal(row.views, 0);
    });
    // A failed run is tried again, not skipped.
    await assert.rejects(runIdentity('v9.9.9|gaps.NOPE=1', {dataDir, engineDirOf}), /NOPE/);
    withRuns(db => assert.equal(listRuns(db).filter(x => x.identity === 'v9.9.9|gaps.NOPE=1').length, 1));
});


test('runIdentity: no names or ids in the runs file', () => {
    const file = path.join(dataDir, RUNS_FILE);
    const bytes = fs.readFileSync(file).toString('latin1');
    assert.ok(bytes.includes('v9.9.9|gaps.GAP_ON_M=12'), 'the file holds the runs (the search reads the right bytes)');
    // The outputs are deflated: their bytes are searched once inflated too.
    const inflated = withWrite(db => db.prepare('SELECT data FROM outputs').all().map(r => inflateRawSync(r.data).toString('utf8')).join('\n'));
    assert.ok(inflated.length > 1000);
    for (const text of [bytes, inflated]) {
        for (const id of Object.values(IDS)) {
            assert.ok(!text.includes(id), `id ${id} in the runs file`);
        }
        for (const part of [...NAMES, 'Bert_B', REC_A, 'b.jsonl.gz']) {
            assert.ok(!text.includes(part), `${part} in the runs file`);
        }
    }
});


test('runIdentity: counted views skip excluded recordings, keep chaos-only ones, add validated made-up views', async () => {
    const d = makeDataDir({extra: {recordings: [{file: `X1/${REC_A}`, exclude: 'test: left out'}, {file: 'X1/b.jsonl.gz', chaosOnly: true}],
                                   validatedViews: ['X1b#1', 'X1a#3']}});
    made.push(d.dir);
    importAll({dataDir: d.dir});
    const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf});
    assert.deepEqual(r.views, ['X1b', 'X1b#1'], 'X1a and its made-up view X1a#3 are excluded with their recording');
    await assert.rejects(runIdentity('v9.9.8', {dataDir: d.dir, engineDirOf, views: ['X1a', 'X9']}), /X9/);
});


// A race entry of races.json changed and imported again; the run store is not touched by that.
function changeRace(extra) {
    const file = path.join(dataDir, 'races.json');
    const [race] = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify([{...race, ...extra}], null, 2));
    importAll({dataDir});
}

const outputsSnapshot = () => withWrite(db => db.prepare('SELECT run, view, field, hex(data) AS h FROM outputs ORDER BY run, view, field').all());


test('rescore: a changed section re-scores without a replay', async () => {
    const {out, ref, me} = await direct('X1a');
    assert.ok(ref.turns.length > 0);
    const before = outputsSnapshot();
    const figsBefore = withRuns(db => readFigures(db, first.id));
    assert.equal(figsBefore[0].sections.chaos.turns, 0);
    changeRace({sections: [{kind: 'chaos', fromS: 0, toS: ref.N, source: 'hand'}]});
    const figureRows = withWrite(db => db.prepare('SELECT COUNT(*) AS n FROM figures').get().n);
    assert.deepEqual(rescore({dataDir}), {rescored: figureRows, staleViews: 0, goneViews: 0});
    const figs = withRuns(db => readFigures(db, first.id));
    assert.equal(figs[0].sections.chaos.turns, ref.turns.length);
    assert.equal(figs[0].sections.plain.turns, 0);
    assert.deepEqual(figs[0].sections, roundTrip(sectionFigures(ref, out, {me, sections: [{kind: 'chaos', fromS: 0, toS: ref.N}]})));
    assert.deepEqual(figs.map(f => f.figures), figsBefore.map(f => f.figures), 'score() figures stay');
    assert.deepEqual(outputsSnapshot(), before, 'outputs untouched');
});


test('rescore and runIdentity: unjudged first, then confirmed sections, then the chaos flag', async () => {
    const {out, ref, me} = await direct('X1a');
    // In start order the chaos flag (from 0) would come first and take the hill's seconds.
    const hill = {kind: 'hill', fromS: 10, toS: 300, source: 'hand'};
    const unjudged = {kind: 'unjudged', fromS: 20, toS: 60};
    const chaos = {kind: 'chaos', fromS: 0, toS: 400};
    changeRace({sections: [hill], chaosUntilS: 400, unjudgedS: [[20, 60]]});
    const want = roundTrip(sectionFigures(ref, out, {me, sections: [unjudged, hill, chaos]}));
    const byStart = roundTrip(sectionFigures(ref, out, {me, sections: [chaos, hill, unjudged]}));
    assert.notDeepEqual(want, byStart, 'the order matters for this race (else the test proves nothing)');
    rescore({dataDir});
    withRuns(db => assert.deepEqual(readFigures(db, first.id).find(f => f.view === 'X1a').sections, want));
    const r = await runIdentity('v9.9.9|gaps.GAP_ON_M=13', {dataDir, engineDirOf, views: ['X1a']});
    const {out: out13} = await direct('X1a', {params: {gaps: {GAP_ON_M: 13}}});
    withRuns(db => assert.deepEqual(readFigures(db, r.id)[0].sections,
                                    roundTrip(sectionFigures(ref, out13, {me, sections: [unjudged, hill, chaos]}))));
});


// The race's reference built again: the same content with one key more, so its sha changes (as a rebuilt reference's
// does), then imported.
function rebuildReference() {
    const ref = JSON.parse(fs.readFileSync(data.files.reference, 'utf8'));
    fs.writeFileSync(data.files.reference, JSON.stringify({...ref, rebuilt: (ref.rebuilt ?? 0) + 1}));
    importAll({dataDir});
    return crypto.createHash('sha256').update(fs.readFileSync(data.files.reference)).digest('hex');
}

const allSections = () => withWrite(db => db.prepare('SELECT run, view, sections, ref_sha FROM figures ORDER BY run, view').all().map(x => ({...x})));


test('rescore: leaves views with another reference alone', async () => {
    const {ref} = await direct('X1a');
    const before = allSections();
    assert.ok(before.length > 2);
    // New sections that would change the figures, and a new reference: nothing may be re-scored on old outputs.
    changeRace({sections: [{kind: 'chaos', fromS: 0, toS: ref.N, source: 'hand'}], chaosUntilS: null, unjudgedS: []});
    rebuildReference();
    assert.deepEqual(rescore({dataDir}), {rescored: 0, staleViews: before.length, goneViews: 0});
    assert.deepEqual(allSections(), before);
});


test('runIdentity: a rebuilt reference re-runs that race\'s views', async () => {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(data.files.reference)).digest('hex');
    assert.ok(allSections().every(f => f.ref_sha !== sha), 'the previous test left every view on the old reference');
    const r = await runIdentity('v9.9.9', {dataDir, engineDirOf});
    assert.equal(r.id, first.id);
    assert.equal(r.skipped, false);
    assert.deepEqual(r.ran, ['X1a', 'X1b']);
    const {out, ref, me} = await direct('X1a');
    withWrite(db => {
        const rows = db.prepare('SELECT view, ref_sha, sections FROM figures WHERE run = ? AND view IN (\'X1a\', \'X1b\')').all(first.id);
        assert.ok(rows.length === 2 && rows.every(x => x.ref_sha === sha));
        assert.deepEqual(JSON.parse(rows.find(x => x.view === 'X1a').sections),
                         roundTrip(sectionFigures(ref, out, {me, sections: [{kind: 'chaos', fromS: 0, toS: ref.N}]})));
    });
    assert.equal((await runIdentity('v9.9.9', {dataDir, engineDirOf})).skipped, true);
    // Only those views are current now: rescore takes them and leaves the others.
    const rows = allSections();
    const current = rows.filter(f => f.ref_sha === sha).length;
    assert.ok(current >= 2 && current < rows.length);
    assert.deepEqual(rescore({dataDir}), {rescored: current, staleViews: rows.length - current, goneViews: 0});
});


// The fingerprint of a view: its own data folder, races.json changed by hand and imported.
function freshData() {
    const d = makeDataDir();
    made.push(d.dir);
    importAll({dataDir: d.dir});
    const file = path.join(d.dir, 'races.json');
    const edit = fn => {
        const [race] = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify([fn(race)], null, 2));
        importAll({dataDir: d.dir});
    };
    const figs = id => {
        const db = openRuns(d.dir);
        try {
            return Object.fromEntries(readFigures(db, id).map(f => [f.view, f.figures]));
        } finally {
            db.close();
        }
    };
    return {...d, edit, figs};
}


test('runIdentity: swapped recordings make their views stale and are replayed', async () => {
    const d = freshData();
    const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf});
    const before = d.figs(r.id);
    assert.notDeepEqual(before.X1a, before.X1b, 'two recorders, two sets of figures (else the test proves nothing)');
    d.edit(race => ({...race, recordings: [race.recordings[1], race.recordings[0]]}));
    assert.deepEqual(rescore({dataDir: d.dir}), {rescored: 0, staleViews: 2, goneViews: 0}, 'stale: not re-scored on old outputs');
    const again = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf});
    assert.equal(again.id, r.id);
    assert.equal(again.skipped, false, 'not skipped as done');
    assert.deepEqual(again.ran, ['X1a', 'X1b']);
    const after = d.figs(r.id);
    assert.deepEqual(after.X1a, before.X1b, 'X1a is the other recording now');
    assert.deepEqual(after.X1b, before.X1a);
    assert.equal((await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf})).skipped, true);
});


test('runIdentity: a changed plan file makes the race\'s views stale', async () => {
    const d = freshData();
    const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf, views: 'all'});
    assert.equal(r.ran.length, 8);
    const plan = JSON.parse(fs.readFileSync(d.files.plan, 'utf8'));
    fs.writeFileSync(d.files.plan, JSON.stringify({...plan, riders: plan.riders.map((x, i) => (i === 0 ? {...x, pullS: x.pullS + 5} : x))}));
    importAll({dataDir: d.dir});
    const again = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf, views: 'all'});
    assert.equal(again.skipped, false);
    assert.equal(again.ran.length, 8, 'every view of the race');
});


test('rescore and runIdentity: a dropped recording leaves gone views, never an error', async () => {
    const d = freshData();
    const r = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf});
    d.edit(race => ({...race, recordings: [race.recordings[0]]}));
    // X1a and X1b are no views any more (the one recording is X1): gone, kept, left alone.
    assert.deepEqual(rescore({dataDir: d.dir}), {rescored: 0, staleViews: 0, goneViews: 2});
    const again = await runIdentity('v9.9.9', {dataDir: d.dir, engineDirOf});
    assert.equal(again.id, r.id);
    assert.deepEqual(again.ran, ['X1']);
    assert.deepEqual(Object.keys(d.figs(r.id)).sort(), ['X1', 'X1a', 'X1b']);
    assert.deepEqual(rescore({dataDir: d.dir}), {rescored: 1, staleViews: 0, goneViews: 2});
});


test('runIdentity: a frozen engine folder is used when git no longer knows the engine', async () => {
    const d = freshData();
    // A repo that knows neither the tag nor the commit (deleted, or a commit gone with its branch).
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-runs-repo-'));
    made.push(repo);
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                          {encoding: 'utf8'}).trim();
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'one.txt'), 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    await assert.rejects(runIdentity('v9.9.7', {dataDir: d.dir, repo, views: ['X1a']}), /unknown engine/, 'no folder: an error');
    fs.mkdirSync(path.join(d.dir, 'engines'), {recursive: true});
    for (const engine of ['v9.9.7', 'abcdefabcdef']) {
        fs.symlinkSync(ROOT, path.join(d.dir, 'engines', engine));
        const r = await runIdentity(engine, {dataDir: d.dir, repo, views: ['X1a']});
        assert.equal(r.skipped, false, engine);
        assert.deepEqual(r.ran, ['X1a']);
    }
    const db = new DatabaseSync(path.join(d.dir, RUNS_FILE));
    try {
        assert.deepEqual(db.prepare('SELECT identity, status, commit_sha FROM runs ORDER BY id').all().map(x => ({...x})),
                         [{identity: 'v9.9.7', status: 'done', commit_sha: null}, {identity: 'abcdefabcdef', status: 'done', commit_sha: null}]);
        // A commit stored by an earlier run stays when the run is made again.
        db.prepare('UPDATE runs SET commit_sha = ? WHERE identity = ?').run('abcdefabcdef'.padEnd(40, '0'), 'abcdefabcdef');
    } finally {
        db.close();
    }
    const more = await runIdentity('abcdefabcdef', {dataDir: d.dir, repo, views: ['X1a', 'X1b']});
    assert.deepEqual(more.ran, ['X1b']);
    const check = openRuns(d.dir);
    try {
        assert.equal(check.prepare('SELECT commit_sha FROM runs WHERE identity = ?').get('abcdefabcdef').commit_sha, 'abcdefabcdef'.padEnd(40, '0'));
    } finally {
        check.close();
    }
});
