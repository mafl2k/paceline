// Run with: node --test tests/analyser-web-data.test.mjs
// The analyser pages' data layer (tools/analyser/web/data.mjs) and query.mjs viewCheckPairs over the made-up data
// folder: runs made once with this checkout as the engine (engineDirOf), engines named in a temp git repo (tag v9.9.9,
// branch next, which has no run). node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {PAGE_ELEMENTS, RACES_UNREADABLE, withStores, metaData, startData, elementData, terrainOf} from '../tools/analyser/web/data.mjs';
import {viewCheckPairs} from '../tools/analyser/query.mjs';
import {alignLadder} from '../tools/race-ref/ladder.mjs';
import {importAll, openInputs, listViews} from '../tools/analyser/inputs.mjs';
import {RUNS_FILE, runIdentity, readOutput, openRuns} from '../tools/analyser/runs.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;

const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// A temp git repo the engines are named in: the tag v9.9.9 on the first commit, the branch next on the second.
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-data-repo-'));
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
    return dir;
}
const repo = makeRepo();

// Race X1 with a chaos flag, unjudged seconds and a confirmed hill (with a section note), and a race note and a
// recording note that must never be sent.
const RACE_NOTE = 'race note Zelda Z';
const REC_NOTE = 'recording note Yorick Y';
const data = makeDataDir({extra: {chaosUntilS: 60, unjudgedS: [[300, 320]], train: true, note: RACE_NOTE,
                                  sections: [{kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'}]}});
made.push(data.dir);
const dataDir = data.dir;
{
    const race = {...data.race, recordings: [{file: data.race.recordings[0], note: REC_NOTE}, data.race.recordings[1]]};
    fs.writeFileSync(path.join(dataDir, 'races.json'), JSON.stringify([race], null, 2));
}

// Run #1 and #2 on the two recorders' views and the two made-up views the view check pairs; #3 only on X1a.
const VIEWS = ['X1a', 'X1b', 'X1a#3', 'X1b#2'];
const A = 'v9.9.9';
const B = 'v9.9.9|gaps.GAP_ON_M=2';
const C = 'v9.9.9|mode.signals=off';
let N = null;
let stores = null;
// Every test reads through one open set of stores; withStores is tested on its own.
let closeStores = null;

test.before(async () => {
    importAll({dataDir});
    assert.equal((await runIdentity(A, {dataDir, engineDirOf, views: VIEWS})).id, 1);
    assert.equal((await runIdentity(B, {dataDir, engineDirOf, views: VIEWS})).id, 2);
    assert.equal((await runIdentity(C, {dataDir, engineDirOf, views: ['X1a']})).id, 3);
    // Run #3 as the old adapter stores it: no x.* fields.
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    db.prepare('DELETE FROM outputs WHERE run = 3 AND field LIKE \'x.%\'').run();
    db.close();
    // The made-up recordings hold round numbers only: every 7th second of X1b's rows made unrounded, so the rounding of
    // the inputs shows.
    const pdb = new DatabaseSync(path.join(dataDir, 'race-positions.sqlite'));
    pdb.prepare(`UPDATE rider_s SET power = power + 0.37, draft = draft + 0.6, speed = speed + 0.04, gap_m = gap_m - 0.06,
                 event_m = event_m + 0.123, grade = grade + 0.051 WHERE recording = 'X1b' AND s % 7 = 0`).run();
    // A grade as Sauce gives it, a fraction (0.034 = 3.4 %), in X1a's recording at second 5.
    pdb.prepare('UPDATE rider_s SET grade = 0.034 WHERE recording = \'X1a\' AND s = 5').run();
    pdb.close();
    N = JSON.parse(fs.readFileSync(data.files.reference, 'utf8')).N;
    // Held open over the tests: withStores closes them when fn returns, so the tests run inside a pending promise.
    await new Promise(ready => {
        const done = new Promise(resolve => {
            closeStores = resolve;
        });
        withStores(dataDir, s => {
            stores = s;
            ready();
            return done;
        });
    });
});
test.after(() => closeStores?.());

const opts = {dataDir, repo};


test('PAGE_ELEMENTS: the elements of the pages with their outputs, reference keys and inputs', () => {
    assert.deepEqual(Object.keys(PAGE_ELEMENTS), ['countdown', 'line', 'gap', 'groups', 'signals', 'terrain', 'finish', 'rider']);
    assert.deepEqual(PAGE_ELEMENTS.countdown, {out: ['pul', 'prov', 'mine', 'toMy', 'el', 'chaos'], ref: ['ladderDue', 'front', 'turns', 'myCountdown'], inputs: null});
    assert.deepEqual(PAGE_ELEMENTS.line, {out: ['line', 'below', 'hang', 'x.cut'], ref: ['traffic'], inputs: {who: 'all', cols: ['gap_m']}});
    assert.deepEqual(PAGE_ELEMENTS.gap, {out: ['gap', 'gv', 'left', 'drops'], ref: ['drops'], inputs: {who: 'all', cols: ['gap_m', 'power', 'draft']}});
    assert.deepEqual(PAGE_ELEMENTS.groups, {out: ['grp', 'refN', 'timeP', 'outside', 'groups'], ref: [], inputs: {who: 'all', cols: ['gap_m']}});
    assert.deepEqual(PAGE_ELEMENTS.signals, {out: ['pul', 'x.sig', 'x.chg'], ref: ['ladderDue', 'front', 'turns'], inputs: null});
    assert.deepEqual(PAGE_ELEMENTS.terrain, {out: ['disp', 'x.terr'], ref: ['hills', 'ctx'], inputs: {who: 'self', cols: ['grade', 'altitude']}});
    assert.deepEqual(PAGE_ELEMENTS.finish, {out: ['fin', 'x.fin', 'left'], ref: ['raceS'], inputs: {who: 'self', cols: ['event_m']}});
    assert.deepEqual(PAGE_ELEMENTS.rider, {out: [], ref: [], inputs: {who: 'all', cols: ['power', 'draft', 'speed', 'gap_m', 'event_m', 'grade']}});
});


test('withStores: opens the three stores read-only, closes them after fn, also on a throw; no runs file gives runs null', async () => {
    let kept = null;
    const r = withStores(dataDir, s => {
        kept = s;
        assert.ok(s.ctx.races.has('X1'));
        assert.ok(s.ctx.views.has('X1a'));
        assert.equal(s.pos.prepare('SELECT COUNT(*) AS n FROM views').get().n, 8);
        assert.throws(() => s.runs.exec('CREATE TABLE t (a)'), /readonly|read-only/i);
        assert.throws(() => s.inputs.exec('CREATE TABLE t (a)'), /readonly|read-only/i);
        assert.throws(() => s.pos.exec('CREATE TABLE t (a)'), /readonly|read-only/i);
        return 7;
    });
    assert.equal(r, 7);
    for (const db of [kept.runs, kept.inputs, kept.pos]) {
        assert.throws(() => db.prepare('SELECT 1'), /not open/i);
    }
    assert.throws(() => withStores(dataDir, s => {
        kept = s;
        throw new Error('boom');
    }), /boom/);
    assert.throws(() => kept.inputs.prepare('SELECT 1'), /not open/i);
    // An async fn: closed once its promise settles, also when it rejects.
    const p = withStores(dataDir, async s => {
        kept = s;
        await null;
        assert.ok(s.ctx.races.has('X1'), 'still open while fn runs');
        return 8;
    });
    assert.equal(await p, 8);
    assert.throws(() => kept.pos.prepare('SELECT 1'), /not open/i);
    await assert.rejects(withStores(dataDir, async s => {
        kept = s;
        await null;
        throw new Error('late boom');
    }), /late boom/);
    assert.throws(() => kept.runs.prepare('SELECT 1'), /not open/i);
    // A data folder without a run store yet.
    const d = makeDataDir();
    made.push(d.dir);
    importAll({dataDir: d.dir});
    withStores(d.dir, s => {
        assert.equal(s.runs, null);
        assert.ok(s.ctx.races.has('X1'));
    });
});


test('elementData countdown: both sides, cut to the window, differ over the whole view', () => {
    const d = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2', fromS: 100, toS: 159, ...opts});
    assert.equal(d.A.out.pul.length, 60);
    assert.equal(d.B.out.toMy.length, 60);
    assert.equal(d.ref.front.length, 60);
    assert.ok(Array.isArray(d.ref.turns));
    assert.ok(Array.isArray(d.differ));
    assert.deepEqual([d.element, d.race, d.view, d.N, d.fromS, d.toS], ['countdown', 'X1', 'X1a', N, 100, 159]);
    assert.deepEqual(Object.keys(d.A.out), PAGE_ELEMENTS.countdown.out);
    assert.deepEqual(Object.keys(d.ref), ['ladderDue', 'front', 'turns', 'myCountdown']);
    // The ladder: the ladder page's due over the window (alignLadder of the reference), positions only.
    const inputsDb = openInputs(dataDir);
    const fullRef = JSON.parse(inputsDb.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json);
    inputsDb.close();
    assert.deepEqual(d.ref.ladderDue, alignLadder(fullRef).due.slice(d.fromS, d.toS + 1));
    assert.ok(d.ref.ladderDue.every(k => Number.isInteger(k) && k >= 0));
    // The window is the stored arrays' seconds 100..159, the reference's too, and the turns list whole.
    withRuns(db => {
        const full = readOutput(db, 1, 'X1a', ['pul', 'toMy', 'x.km']);
        assert.deepEqual(d.A.out.pul, full.pul.slice(100, 160));
        assert.deepEqual(d.km, full['x.km'].slice(100, 160));
    });
    const ref = JSON.parse(fs.readFileSync(data.files.reference, 'utf8'));
    assert.deepEqual(d.ref.front, ref.front.slice(100, 160));
    assert.deepEqual(d.ref.turns, ref.turns);
    // myCountdown: the reference countdown of the view's own position only, cut like the rest.
    assert.ok(Number.isInteger(d.self) && d.self > 0);
    assert.deepEqual(d.ref.myCountdown, ref.countdown[d.self].slice(100, 160));
    assert.ok(ref.countdown[d.self].some(v => v !== null), 'the fixture has a reference countdown');
    assert.equal(d.A.run.id, 1);
    assert.equal(d.B.run.id, 2);
    assert.equal(d.A.state, 'current');
    assert.equal(d.B.state, 'current');
    // Countdown: no inputs; the sections confirmed and from the flags.
    assert.deepEqual(d.inputs, {});
    assert.deepEqual(d.sections.confirmed, [{kind: 'hill', fromS: 200, toS: 260, note: 'the wall', source: 'hand'}]);
    assert.deepEqual(d.sections.flags.map(s => [s.kind, s.fromS, s.toS, s.source]), [['chaos', 0, 60, 'flag'], ['unjudged', 300, 320, 'flag']]);
    // No window: the whole race; differ is the same over the whole view whatever the window.
    const whole = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2', ...opts});
    assert.deepEqual([whole.fromS, whole.toS, whole.A.out.pul.length, whole.ref.front.length], [0, N - 1, N, N]);
    assert.deepEqual(whole.differ, d.differ);
    // The gap element: drops is a list, passed whole; gv cut.
    const g = elementData(stores, {element: 'gap', race: 'X1', view: 'X1a', a: '#1', b: '#2', fromS: 0, toS: 9, ...opts});
    withRuns(db => assert.deepEqual(g.A.out.drops, readOutput(db, 1, 'X1a', ['drops']).drops));
    assert.equal(g.A.out.gv.length, 10);
    assert.deepEqual(g.ref.drops, ref.drops);
    assert.ok(Object.keys(g.inputs).length > 1, 'all positions');
    // A differing run pair has stretches (GAP_ON_M=2 changes the gap warning).
    const gw = elementData(stores, {element: 'gap', race: 'X1', view: 'X1a', a: '#1', b: '#2', ...opts});
    assert.ok(gw.differ.length > 0, 'the gap element differs');
    assert.ok(gw.differ.every(x => Number.isInteger(x.fromS) && x.toS >= x.fromS));
});


test('elementData: the window is checked', () => {
    const base = {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2', ...opts};
    assert.throws(() => elementData(stores, {...base, fromS: 50, toS: 10}), /from/);
    assert.throws(() => elementData(stores, {...base, fromS: -1, toS: 10}), /from/);
    assert.throws(() => elementData(stores, {...base, fromS: 1.5, toS: 10}), /from/);
    assert.throws(() => elementData(stores, {...base, fromS: N, toS: N + 5}), /from/);
    // A window past the end is cut at the race's last second.
    const d = elementData(stores, {...base, fromS: N - 5, toS: N + 100});
    assert.equal(d.toS, N - 1);
    assert.equal(d.A.out.pul.length, 5);
    assert.throws(() => elementData(stores, {...base, element: 'storm'}), /element/);
    assert.throws(() => elementData(stores, {...base, race: 'X9'}), /X9/);
    assert.throws(() => elementData(stores, {...base, view: 'X1c'}), /X1c/);
});


test('elementData: a run without the view gives that side an error, the other side draws', () => {
    const d = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1b', a: '#1', b: '#3', fromS: 0, toS: 29, ...opts});
    assert.equal(d.A.out.pul.length, 30);
    assert.deepEqual(Object.keys(d.B), ['run', 'error']);
    assert.equal(d.B.run, null);
    assert.match(d.B.error, /#3.*X1b/);
    assert.deepEqual(d.differ, []);
    // A run spec nobody knows, and no spec at all for B: next, which has no run.
    const u = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', a: '#99', ...opts});
    assert.deepEqual(u.A, {run: null, error: 'run: no run #99'});
    assert.equal(u.B.run, null);
    assert.match(u.B.error, /ask\.mjs run --engine next/);
    assert.deepEqual(u.differ, []);
    // The default A is v0.2.13: the repo has no such tag.
    const v = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', b: '#2', ...opts});
    assert.equal(v.A.run, null);
    assert.match(v.A.error, /v0\.2\.13/);
    assert.equal(v.B.run.id, 2);
});


test('elementData: an old-adapter run has x fields null', () => {
    const d = elementData(stores, {element: 'terrain', race: 'X1', view: 'X1a', a: '#3', b: '#1', fromS: 0, toS: 59, ...opts});
    assert.equal(d.A.out['x.terr'], null);
    assert.equal(d.A.out.disp.length, 60);
    assert.equal(d.B.out['x.terr'].length, 60);
    // km from the side that has it.
    withRuns(db => assert.deepEqual(d.km, readOutput(db, 1, 'X1a', ['x.km'])['x.km'].slice(0, 60)));
    const both = elementData(stores, {element: 'signals', race: 'X1', view: 'X1a', a: '#3', b: '#3', fromS: 0, toS: 59, ...opts});
    assert.equal(both.A.out['x.sig'], null);
    assert.equal(both.km, null);
    // Terrain: the view's own position only.
    const own = stores.ctx.views.get('X1a').pos;
    assert.deepEqual(Object.keys(d.inputs), [String(own)]);
    assert.deepEqual(Object.keys(d.inputs[own]), ['grade', 'altitude']);
    assert.equal(d.inputs[own].grade.length, 60);
    // A made-up view's own position is the rider it is seen from.
    const m = elementData(stores, {element: 'finish', race: 'X1', view: 'X1a#3', a: '#1', b: '#2', ...opts});
    assert.deepEqual(Object.keys(m.inputs), ['3']);
    assert.equal(m.ref.raceS, JSON.parse(fs.readFileSync(data.files.reference, 'utf8')).raceS);
    // Terrain: a grade of 0.034 (3.4 %) arrives as 0.034, a fraction to 3 decimals.
    const g = elementData(stores, {element: 'terrain', race: 'X1', view: 'X1a', a: '#1', b: '#2', fromS: 0, toS: 9, ...opts});
    assert.equal(g.inputs[own].grade[5], 0.034);
    // Finish: the run's metres to the line (out.left) on both sides, as the runs stored them.
    const f = elementData(stores, {element: 'finish', race: 'X1', view: 'X1a', a: '#1', b: '#2', fromS: 100, toS: 159, ...opts});
    assert.deepEqual(Object.keys(f.A.out), ['fin', 'x.fin', 'left']);
    withRuns(db => {
        assert.deepEqual(f.A.out.left, readOutput(db, 1, 'X1a', ['left']).left.slice(100, 160));
        assert.deepEqual(f.B.out.left, readOutput(db, 2, 'X1a', ['left']).left.slice(100, 160));
    });
    assert.ok(f.A.out.left.some(v => typeof v === 'number' && v > 0), 'metres to the line');
});


test('elementData: self is the view\'s own position, a plan position, for a recorder\'s view and a made-up one', () => {
    const selfOf = view => elementData(stores, {element: 'line', race: 'X1', view, a: '#1', b: '#2', fromS: 0, toS: 9, ...opts}).self;
    for (const view of ['X1a', 'X1b']) {
        const own = stores.ctx.views.get(view).pos;
        assert.ok(Number.isInteger(own) && own > 0, view);
        assert.equal(selfOf(view), own, view);
    }
    assert.notEqual(selfOf('X1a'), selfOf('X1b'));
    // A made-up view is seen from the rider its id names.
    assert.equal(selfOf('X1a#3'), 3);
    assert.equal(selfOf('X1b#2'), 2);
    // Also on a page without runs.
    assert.equal(elementData(stores, {element: 'rider', race: 'X1', view: 'X1a#3', fromS: 0, toS: 9, ...opts}).self, 3);
});


test('elementData: every element has the terrain, the view\'s altitude with the recorder\'s where it has none, and the hills', () => {
    const posDb = new DatabaseSync(path.join(dataDir, 'race-positions.sqlite'), {readOnly: true});
    const rows = posDb.prepare('SELECT s, pos, altitude FROM rider_s WHERE race = ? AND recording = ?').all('X1', 'X1a');
    posDb.close();
    const recorder = stores.ctx.views.get('X1a').pos;
    const altOf = (k, s) => rows.find(r => r.pos === k && r.s === s && r.altitude !== null)?.altitude ?? null;
    const inputsDb = openInputs(dataDir);
    const hills = JSON.parse(inputsDb.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json).hills;
    inputsDb.close();
    for (const view of ['X1a', 'X1a#3']) {
        const own = view === 'X1a' ? recorder : 3;
        for (const element of Object.keys(PAGE_ELEMENTS)) {
            const d = elementData(stores, {element, race: 'X1', view, a: '#1', b: '#2', fromS: 5, toS: 44, ...opts});
            assert.deepEqual(Object.keys(d.terrain), ['alt', 'hills'], element);
            assert.equal(d.terrain.alt.length, 40, element);
            assert.deepEqual(d.terrain.hills, hills ?? [], element);
            d.terrain.alt.forEach((v, j) => {
                const want = altOf(own, 5 + j) ?? altOf(recorder, 5 + j);
                assert.equal(v, want === null ? null : Math.round(want), `${view} ${element} ${5 + j}`);
            });
        }
    }
    assert.ok(rows.some(r => r.altitude !== null), 'the fixture has altitudes');
});


test('terrainOf: the view\'s own altitude, the recorder\'s where it has none, null where neither has one', () => {
    const inputs = new DatabaseSync(':memory:');
    inputs.exec('CREATE TABLE views (id TEXT, pos INTEGER)');
    inputs.prepare('INSERT INTO views VALUES (?, ?)').run('R', 1);
    const pos = new DatabaseSync(':memory:');
    pos.exec('CREATE TABLE rider_s (race TEXT, recording TEXT, pos INTEGER, s INTEGER, altitude REAL)');
    const add = pos.prepare('INSERT INTO rider_s VALUES (?, ?, ?, ?, ?)');
    [[1, 0, 100.4], [1, 1, 101.6], [1, 2, 102], [2, 1, 50], [2, 2, null], [3, 0, 7]].forEach(([k, s, a]) => add.run('X', 'R', k, s, a));
    const hills = [{start: 1, end: 2}];
    const of = known => terrainOf({inputs, pos}, {race: 'X', known, ref: {hills}, fromS: 0, toS: 3});
    assert.deepEqual(of({recording: 'R', pos: 2}), {alt: [100, 50, 102, null], hills});   // #2's own, #1's in the holes
    assert.deepEqual(of({recording: 'R', pos: 1}).alt, [100, 102, 102, null]);
    assert.deepEqual(of(null), {alt: [null, null, null, null], hills});
    assert.deepEqual(terrainOf({inputs, pos}, {race: 'X', known: null, ref: {}, fromS: 0, toS: 0}).hills, []);
    inputs.close();
    pos.close();
});


test('elementData rider: inputs per position, rounded, no ids', () => {
    const d = elementData(stores, {element: 'rider', race: 'X1', view: 'X1b', fromS: 0, toS: N - 1, ...opts});
    assert.equal(d.A, null);
    assert.equal(d.B, null);
    assert.deepEqual(d.differ, []);
    assert.deepEqual(d.ref, {});
    assert.deepEqual(Object.keys(d.inputs), ['1', '2', '3', '4']);
    const cols = PAGE_ELEMENTS.rider.inputs.cols;
    // Against the stored rows of X1b's recording: power and draft whole, grade (a fraction) 3 decimals, the rest 1
    // decimal; a second without a row null.
    const posDb = new DatabaseSync(path.join(dataDir, 'race-positions.sqlite'), {readOnly: true});
    const rows = posDb.prepare('SELECT * FROM rider_s WHERE race = ? AND recording = ?').all('X1', 'X1b');
    posDb.close();
    assert.ok(rows.length > 0);
    const r1 = d => Math.round(d * 10) / 10;
    const r3 = d => Math.round(d * 1000) / 1000;
    let checked = 0;
    for (const row of rows) {
        for (const c of cols) {
            const want = row[c] === null ? null : ['power', 'draft'].includes(c) ? Math.round(row[c]) : c === 'grade' ? r3(row[c]) : r1(row[c]);
            assert.equal(d.inputs[row.pos][c][row.s], want, `${c} #${row.pos} ${row.s}`);
            checked++;
        }
    }
    assert.ok(checked > 1000);
    assert.ok(rows.some(r => r.power !== Math.round(r.power) || r.gap_m !== r1(r.gap_m)), 'the fixture holds unrounded values');
    // The grade keeps its fraction: 0.051 arrives as 0.051, not rounded away to 0.1.
    assert.ok(rows.some(r => r.grade === 0.051 && d.inputs[r.pos].grade[r.s] === 0.051), 'a grade of 0.051 arrives');
    for (const k of Object.keys(d.inputs)) {
        assert.deepEqual(Object.keys(d.inputs[k]), cols);
        assert.ok(cols.every(c => d.inputs[k][c].length === N));
    }
    const text = JSON.stringify(d);
    for (const s of [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', RACE_NOTE, REC_NOTE]) {
        assert.ok(!text.includes(s), s);
    }
    // A window cuts the inputs too.
    const w = elementData(stores, {element: 'rider', race: 'X1', view: 'X1b', fromS: 10, toS: 19, ...opts});
    assert.deepEqual(w.inputs['1'].power, d.inputs['1'].power.slice(10, 20));
});


test('startData: next without a run gives B {error} naming ask.mjs run --engine next', () => {
    const d = startData(stores, {a: '#1', b: 'next', ...opts});
    assert.equal(d.A.id, 1);
    assert.deepEqual(Object.keys(d.B), ['error']);
    assert.match(d.B.error, /ask\.mjs run --engine next/);
    // Run A's figures still draw; B's cells, state and totals are null.
    assert.ok(d.figures.rows.length >= 2);
    assert.ok(d.figures.rows.every(r => Object.values(r.B).every(v => v === null) && r.state.B === null));
    assert.ok(d.figures.rows.some(r => Object.values(r.A).some(v => v !== null)));
    assert.equal(d.figures.totals.tuned.B, null);
    // The view check needs run B: each pair says why it has none.
    assert.deepEqual(d.viewChecks.map(v => [v.race, v.checks.map(c => [c.made, c.own, Boolean(c.error)])]),
                     [['X1', [['X1a#3', 'X1b', true], ['X1b#2', 'X1a', true]]]]);
    // The defaults: b is next.
    const def = startData(stores, {a: '#1', ...opts});
    assert.deepEqual(def.B, d.B);
    // No run store: both sides say so.
    const e = makeDataDir();
    made.push(e.dir);
    importAll({dataDir: e.dir});
    withStores(e.dir, s => {
        const r = startData(s, {a: '#1', b: '#2', dataDir: e.dir, repo});
        assert.match(r.A.error, /race-runs\.sqlite does not exist/);
        assert.match(r.B.error, /race-runs\.sqlite does not exist/);
        assert.equal(r.figures, null);
        const el = elementData(s, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2', dataDir: e.dir, repo});
        assert.match(el.A.error, /race-runs\.sqlite does not exist/);
        assert.equal(el.B.run, null);
    });
});


test('startData: only one run resolves: its figures and state as with a run of its own, the other side null', () => {
    const base = startData(stores, {a: '#1', b: '#1', ...opts}).figures;
    for (const [a, b, have, miss] of [['#1', '#99', 'A', 'B'], ['#99', '#1', 'B', 'A']]) {
        const d = startData(stores, {a, b, ...opts});
        assert.deepEqual(d[miss], {error: 'run: no run #99'});
        assert.equal(d[have].id, 1);
        assert.deepEqual(d.figures.rows.map(r => r.view), base.rows.map(r => r.view));
        d.figures.rows.forEach((r, i) => {
            assert.deepEqual(r[have], base.rows[i].A, `${r.view} ${have}`);
            assert.deepEqual(Object.keys(r[miss]), Object.keys(base.rows[i].A));
            assert.ok(Object.values(r[miss]).every(v => v === null), `${r.view} ${miss} cells`);
            assert.equal(r.state[have], base.rows[i].state.A);
            assert.equal(r.state[miss], null);
            assert.ok(!('stale' in r));
        });
        assert.ok(d.figures.rows.some(r => r.state[have] === 'current'));
        for (const k of ['tuned', 'held']) {
            const t = d.figures.totals[k];
            assert.equal(t.views, base.totals[k].views);
            assert.deepEqual(t[have], base.totals[k].A);
            assert.equal(t[miss], null);
            for (const [kind, y] of Object.entries(t.kinds)) {
                assert.deepEqual(y[have], base.totals[k].kinds[kind].A, `${k} ${kind}`);
                assert.equal(y[miss], null);
            }
        }
    }
    // Neither resolves: no table.
    assert.equal(startData(stores, {a: '#98', b: '#99', ...opts}).figures, null);
});


test('a races.json that cannot be read never quotes its text: a fixed error, the stored answers keep no name', () => {
    const file = path.join(dataDir, 'races.json');
    const good = fs.readFileSync(file, 'utf8');
    const name = NAMES[0];
    // A hand edit gone wrong: a stray token beside a name in a note (JSON's error quotes the text around it); and valid
    // JSON with a key that is a name (readRaces names an unknown key).
    const broken = [good.replace(`"${RACE_NOTE}"`, `${name} rod"`), good.replace('"key": "X1"', `"${name}": 1, "key": "X1"`)];
    try {
        for (const text of broken) {
            assert.notEqual(text, good);
            fs.writeFileSync(file, text);
            const start = startData(stores, {a: 'v0.2.13', b: 'base', ...opts});
            assert.deepEqual(start.A, {error: RACES_UNREADABLE});
            assert.deepEqual(start.B, {error: RACES_UNREADABLE});
            assert.ok(start.viewChecks[0].checks.every(c => c.error === `run B: ${RACES_UNREADABLE}`));
            // A spec that never reads races.json still resolves.
            const byId = startData(stores, {a: '#1', b: 'v9.9.9', ...opts});
            assert.equal(byId.A.id, 1);
            assert.deepEqual(byId.B, {error: RACES_UNREADABLE});
            const el = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', ...opts});
            assert.deepEqual([el.A.error, el.B.run], [RACES_UNREADABLE, null]);
            assert.match(el.B.error, /run --engine next/);
            const text2 = JSON.stringify([metaData(stores, {repo}), start, byId, el]);
            assert.ok(!text2.includes(name), name);
            assert.ok(!text2.includes('rod'), 'the stray token');
        }
    } finally {
        fs.writeFileSync(file, good);
    }
    assert.equal(startData(stores, {a: 'v9.9.9', b: '#2', ...opts}).A.id, 1);
});


test('startData: figures rows carry state strings, never stale booleans', () => {
    // X1b's figures of run #2 made on other inputs: stale.
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    const sha = db.prepare('SELECT input_sha FROM figures WHERE run = 2 AND view = ?').get('X1b').input_sha;
    db.prepare('UPDATE figures SET input_sha = ? WHERE run = 2 AND view = ?').run('0'.repeat(64), 'X1b');
    try {
        const d = startData(stores, {a: '#1', b: '#2', ...opts});
        assert.equal(d.A.id, 1);
        assert.equal(d.B.id, 2);
        assert.ok(d.figures.rows.length >= 2);
        for (const row of d.figures.rows) {
            assert.ok(!('stale' in row), row.view);
            for (const side of ['A', 'B']) {
                assert.ok([null, 'current', 'stale', 'gone'].includes(row.state[side]), `${row.view} ${side}`);
            }
        }
        const byView = Object.fromEntries(d.figures.rows.map(r => [r.view, r.state]));
        assert.deepEqual(byView.X1a, {A: 'current', B: 'current'});
        assert.deepEqual(byView.X1b, {A: 'current', B: 'stale'});
        assert.ok(d.figures.totals.tuned.kinds, 'with kinds');
        // The view check of run B per pair.
        assert.deepEqual(d.viewChecks.map(v => v.race), ['X1']);
        const checks = d.viewChecks[0].checks;
        assert.deepEqual(checks.map(c => [c.made, c.own]), [['X1a#3', 'X1b'], ['X1b#2', 'X1a']]);
        assert.ok(checks.every(c => !c.error && c.seconds > 0 && c.equal));
        assert.deepEqual(checks[0].state, {made: 'current', own: 'stale'});
        // A run without the made-up views: those pairs carry an error.
        const c = startData(stores, {a: '#1', b: '#3', ...opts});
        assert.ok(c.viewChecks[0].checks.every(x => typeof x.error === 'string' && x.error.includes('--views')));
        assert.deepEqual(d.races, [{key: 'X1', train: true, flags: {unjudgedS: [[300, 320]], chaosUntilS: 60, wrongPlanUntilS: null}}]);
    } finally {
        db.prepare('UPDATE figures SET input_sha = ? WHERE run = 2 AND view = ?').run(sha, 'X1b');
        db.close();
    }
});


test('metaData: races with their views, runs with labels and changes, the defaults and the elements', () => {
    const m = metaData(stores, {repo});
    assert.deepEqual(m.defaults, {a: 'v0.2.13', b: 'next'});
    assert.deepEqual(m.elements, Object.keys(PAGE_ELEMENTS));
    assert.equal(m.races.length, 1);
    const race = m.races[0];
    assert.deepEqual([race.key, race.N, race.train], ['X1', N, true]);
    // Only the count of the race's confirmed sections goes out (the fixture has one hill, with a note that stays home).
    assert.equal(race.sections, 1);
    assert.equal(typeof race.sections, 'number');
    const views = withInputs(inputs => listViews(inputs, {race: 'X1'}));
    assert.deepEqual(race.views.map(v => v.id), views.map(v => v.id));
    const x1a = race.views.find(v => v.id === 'X1a');
    assert.deepEqual(Object.keys(x1a), ['id', 'pos', 'made', 'counted', 'chaosOnly', 'excluded', 'covS']);
    assert.deepEqual([x1a.pos, x1a.made, x1a.counted, x1a.chaosOnly, x1a.excluded], [2, false, true, false, false]);
    const madeUp = race.views.find(v => v.id === 'X1a#3');
    assert.deepEqual([madeUp.pos, madeUp.made, madeUp.counted], [3, true, false]);
    assert.ok(race.views.every(v => Number.isInteger(v.covS) && v.covS > 0));
    assert.deepEqual(m.runs.map(r => [r.id, r.identity, r.label, r.stale]),
                     [[1, A, `#1 ${A}`, false], [2, B, `#2 ${B}`, false], [3, C, `#3 ${C}`, false]]);
    assert.deepEqual(m.runs.map(r => r.changes), [[], ['gaps.GAP_ON_M=2'], ['mode.signals=off']]);
    assert.deepEqual(Object.keys(m.runs[0]), ['id', 'identity', 'label', 'note', 'stale', 'changes']);
    // Excluded and chaos-only recordings, in a data folder of their own (no runs: runs is []).
    const e = makeDataDir();
    made.push(e.dir);
    const race2 = {...e.race, recordings: [{file: e.race.recordings[0], exclude: 'sensor broke'}, {file: e.race.recordings[1], chaosOnly: true}]};
    fs.writeFileSync(path.join(e.dir, 'races.json'), JSON.stringify([race2]));
    importAll({dataDir: e.dir});
    const m2 = withStores(e.dir, s => metaData(s, {repo}));
    assert.deepEqual(m2.runs, []);
    const v2 = Object.fromEntries(m2.races[0].views.map(v => [v.id, v]));
    assert.deepEqual([v2.X1a.excluded, v2.X1a.chaosOnly, v2.X1a.counted], [true, false, false]);
    assert.deepEqual([v2.X1b.excluded, v2.X1b.chaosOnly, v2.X1b.counted], [false, true, true]);
    assert.ok(!JSON.stringify(m2).includes('sensor broke'), 'the exclusion reason is free text');
});


test('metaData and startData hold no fixture name, id or file name', () => {
    const text = JSON.stringify([metaData(stores, {repo}), startData(stores, {a: '#1', b: '#2', dataDir, repo})]);
    for (const s of [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', RACE_NOTE, REC_NOTE, dataDir]) {
        assert.ok(!text.includes(s), s);
    }
    // Every element answer too.
    for (const element of Object.keys(PAGE_ELEMENTS)) {
        for (const view of VIEWS) {
            const t = JSON.stringify(elementData(stores, {element, race: 'X1', view, a: '#1', b: '#2', ...opts}));
            for (const s of [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', RACE_NOTE, REC_NOTE, dataDir]) {
                assert.ok(!t.includes(s), `${element} ${view}: ${s}`);
            }
        }
    }
});


test('viewCheckPairs: two recorders give both pairs, one gives none', () => {
    const views = withInputs(inputs => listViews(inputs, {race: 'X1'}));
    assert.deepEqual(viewCheckPairs(views), [{made: 'X1a#3', own: 'X1b'}, {made: 'X1b#2', own: 'X1a'}]);
    assert.deepEqual(viewCheckPairs(views.filter(v => v.recording === 'X1a')), []);
    assert.deepEqual(viewCheckPairs([]), []);
    const three = [...views, {id: 'X1c', race: 'X1', recording: 'X1c', pos: 4, covS: 1}];
    assert.deepEqual(viewCheckPairs(three), []);
});


function withRuns(fn) {
    const db = openRuns(dataDir);
    try {
        return fn(db);
    } finally {
        db.close();
    }
}


function withInputs(fn) {
    const db = openInputs(dataDir);
    try {
        return fn(db);
    } finally {
        db.close();
    }
}


test('start page helpers read what startData really sends: both runs, one run missing, a check that has no output', async () => {
    const {figureRows, checkRows, raceRows, runRows, pageLinks, FIGURE_COLUMNS} =
        await import('../tools/analyser/web/static/pages/start.js');
    const meta = metaData(stores);
    const both = startData(stores, {a: '#1', b: '#2', ...opts});
    const rows = figureRows(both);
    assert.ok(rows.some(r => r.type === 'view' && r.race === 'X1' && r.cells.length === FIGURE_COLUMNS.length));
    assert.ok(rows.some(r => r.group === 'tuned' && r.type === 'total') && rows.some(r => r.group === 'held' && r.type === 'total'));
    // Race X1 is train: its views are the tuned group's; the held group has none but its total row.
    assert.ok(rows.filter(r => r.type === 'view').every(r => r.group === 'tuned'));
    const checks = checkRows(both);
    assert.deepEqual(checks.map(c => [c.race, c.made, c.own]), [['X1', 'X1a#3', 'X1b'], ['X1', 'X1b#2', 'X1a']]);
    assert.ok(checks.every(c => c.error === null && c.cells.length === 8));
    assert.equal(raceRows(meta, both)[0].flags[0], 'train');
    assert.ok(raceRows(meta, both)[0].flags.includes('chaos until 0:01:00'));
    assert.ok(raceRows(meta, both)[0].flags.includes('unjudged 0:05:00 to 0:05:20'));
    assert.deepEqual(runRows(meta, both).map(r => [r.id, r.side]), [[1, 'A'], [2, 'B'], [3, '']]);
    assert.ok(pageLinks(meta, {race: 'X1', a: '#1'}).length === meta.elements.length + 2);
    // Run B missing: its cells are empty, its error stays in words in the answer, the checks say why.
    const one = startData(stores, {a: '#1', b: '#99', ...opts});
    assert.ok(figureRows(one).every(r => r.cells.every(c => c.B === '')));
    assert.ok(figureRows(one).some(r => r.cells.some(c => c.A !== '')));
    assert.ok(checkRows(one).every(c => /^run B: /.test(c.error) && c.cells === null));
    // Neither: no rows, no checks.
    const none = startData(stores, {a: '#98', b: '#99', ...opts});
    assert.deepEqual(figureRows(none), []);
    assert.ok(checkRows(none).every(c => c.error));
});


// A copy of the data folder whose run #2 holds run #1's outputs of X1a with edit(put) planted on top: put(field, fn)
// rewrites one stored field (deflate-raw JSON, runs.mjs pack); fn gets the array and returns the new one.
function plantedCopy(edit) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-data-planted-'));
    made.push(dir);
    fs.cpSync(dataDir, dir, {recursive: true});
    const db = new DatabaseSync(path.join(dir, RUNS_FILE));
    try {
        db.prepare(`UPDATE outputs SET data = (SELECT o.data FROM outputs o WHERE o.run = 1 AND o.view = outputs.view
                                                AND o.field = outputs.field)
                    WHERE run = 2 AND view = 'X1a'`).run();
        const put = (run, field, fn) => {
            const row = db.prepare('SELECT data FROM outputs WHERE run = ? AND view = ? AND field = ?').get(run, 'X1a', field);
            assert.ok(row, `run ${run} stored ${field}`);
            const value = fn(JSON.parse(zlib.inflateRawSync(row.data).toString('utf8')));
            db.prepare('UPDATE outputs SET data = ? WHERE run = ? AND view = ? AND field = ?')
                .run(zlib.deflateRawSync(Buffer.from(JSON.stringify(value))), run, 'X1a', field);
        };
        edit(put);
    } finally {
        db.close();
    }
    return dir;
}
const plantAt = (seconds, value = 'planted') => arr => {
    const out = [...arr];
    for (const s of seconds) {
        out[s] = value;
    }
    return out;
};
const range = (a, b) => Array.from({length: b - a + 1}, (_, k) => a + k);
const differOf = (dir, element) => withStores(dir, s => elementData(s, {element, race: 'X1', view: 'X1a', a: '#1', b: '#2',
                                                                         fromS: 0, toS: 9, dataDir: dir, repo}).differ)
    .map(x => [x.fromS, x.toS, x.lengthS]);


test('elementData differ: the marker row covers every per-second field the page draws, not only ask.mjs diff\'s', () => {
    // The copy without plants: #1 and #2 hold the same outputs of X1a, so no element differs.
    const same = plantedCopy(() => {});
    for (const element of Object.keys(PAGE_ELEMENTS).filter(e => PAGE_ELEMENTS[e].out.length)) {
        assert.deepEqual(differOf(same, element), [], element);
    }
    // Countdown: pul at 100..105 and prov at 40..42 (ask.mjs diff's countdown is toMy, mine, el only).
    const cd = plantedCopy(put => {
        put(2, 'pul', plantAt(range(100, 105)));
        put(2, 'prov', plantAt(range(40, 42)));
    });
    assert.deepEqual(differOf(cd, 'countdown'), [[100, 105, 6], [40, 42, 3]]);
    assert.deepEqual(differOf(cd, 'signals'), [[100, 105, 6]], 'the signals page draws pul too');
    assert.deepEqual(differOf(cd, 'line'), []);
    // Line: below at 300..301, x.cut at 500; groups: the membership at 200..203; gap: left at 10.
    const more = plantedCopy(put => {
        put(2, 'below', plantAt([300, 301]));
        put(2, 'x.cut', plantAt([500]));
        put(2, 'groups', plantAt(range(200, 203)));
        put(2, 'left', plantAt([10]));
    });
    assert.deepEqual(differOf(more, 'line'), [[300, 301, 2], [500, 500, 1]]);
    assert.deepEqual(differOf(more, 'groups'), [[200, 203, 4]]);
    assert.deepEqual(differOf(more, 'gap'), [[10, 10, 1]]);
    assert.deepEqual(differOf(more, 'countdown'), []);
    // A list (drops) is no per-second field: a changed list marks no second.
    const drops = plantedCopy(put => put(2, 'drops', list => [...list, {s: 50, who: 3, planted: true}]));
    assert.deepEqual(differOf(drops, 'gap'), []);
});


test('elementData: a run made on another N is cut by its seconds; km only from an array of the race\'s N seconds', () => {
    // Run #2's puller ten seconds short, as a run made on an older reference would be; run #1's x.km short too.
    const dir = plantedCopy(put => {
        put(2, 'pul', pul => pul.slice(0, N - 10));
        put(1, 'x.km', km => km.slice(0, N - 10));
    });
    const d = withStores(dir, s => elementData(s, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2',
                                                   fromS: 100, toS: 159, dataDir: dir, repo}));
    const full = withStores(dir, s => ({one: readOutput(s.runs, 1, 'X1a', ['pul', 'x.km']), two: readOutput(s.runs, 2, 'X1a', ['pul', 'x.km'])}));
    assert.equal(full.two.pul.length, N - 10);
    assert.deepEqual(d.B.out.pul, full.two.pul.slice(100, 160), 'the window\'s seconds of the short run');
    assert.deepEqual(d.A.out.pul, full.one.pul.slice(100, 160));
    assert.deepEqual(d.km, full.two['x.km'].slice(100, 160), 'km from B: A\'s x.km is not of N seconds');
    // The window's end past the short run's end: what it has, cut there.
    const end = withStores(dir, s => elementData(s, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: '#2',
                                                     fromS: N - 20, dataDir: dir, repo}));
    assert.deepEqual(end.B.out.pul, full.two.pul.slice(N - 20));
    assert.equal(end.A.out.pul.length, 20);
});


test('a side\'s error and the answers name no path: not the repository the engines are named in, nor the data folder', () => {
    // A repository without a branch next: resolveEngine's message names the repository's path.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-data-bare-'));
    made.push(bare);
    git(bare, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(bare, 'one.txt'), 'one\n');
    git(bare, 'add', '.');
    git(bare, 'commit', '-q', '-m', 'first');
    const el = elementData(stores, {element: 'countdown', race: 'X1', view: 'X1a', a: '#1', b: 'next', dataDir, repo: bare});
    assert.equal(el.B.run, null);
    assert.match(el.B.error, /unknown engine "next".* in the checkout$/);
    const start = startData(stores, {a: '#1', b: 'next', dataDir, repo: bare});
    assert.match(start.B.error, /in the checkout$/);
    assert.ok(start.viewChecks[0].checks.every(c => /^run B: .*in the checkout$/.test(c.error)));
    for (const [what, answer] of [['element', el], ['start', start]]) {
        const text = JSON.stringify(answer);
        for (const s of [bare, path.basename(bare), dataDir, ROOT]) {
            assert.ok(!text.includes(s), `${what} holds ${s}`);
        }
    }
});


test('withoutPaths: the data folder, the repository and this checkout as words, paths inside them relative', async () => {
    const {withoutPaths} = await import('../tools/analyser/web/data.mjs');
    const sep = path.sep;
    assert.equal(withoutPaths(`${dataDir}${sep}race-runs.sqlite does not exist`, {dataDir, repo}), 'race-runs.sqlite does not exist');
    assert.equal(withoutPaths(`not a commit in ${repo}`, {dataDir, repo}), 'not a commit in the checkout');
    assert.equal(withoutPaths(`runner: tools/x.mjs missing in ${ROOT}`, {}), 'runner: tools/x.mjs missing in the checkout');
    assert.equal(withoutPaths(`in ${dataDir}${sep}`, {dataDir: `${dataDir}${sep}`}), 'in ');
    // A folder inside another: the inner one first.
    const inner = path.join(repo, 'race-data');
    assert.equal(withoutPaths(`${inner}${sep}races.json in ${inner} of ${repo}`, {dataDir: inner, repo}),
                 'races.json in the data folder of the checkout');
    assert.equal(withoutPaths('nothing to hide', {dataDir, repo}), 'nothing to hide');
});
