// Run with: node --test tests/analyser-web-pulls.test.mjs
// The Pull page's data (tools/analyser/web/pulls.mjs): false pulls on hand-made puller arrays, and the list and the
// window around one pull over the made-up data folder (runs made once with this checkout as the engine, engines named
// in a temp git repo: tag v9.9.9, branch next, which has no run). node:sqlite prints an ExperimentalWarning once; that
// is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {FALSE_MIN_S, falsePulls, matchFalse, pullList, pullWindow} from '../tools/analyser/web/pulls.mjs';
import {withStores} from '../tools/analyser/web/data.mjs';
import {ladderData} from '../tools/analyser/web/ladder.mjs';
import {STALL_S} from '../tools/race-ref/score.mjs';
import {importAll} from '../tools/analyser/inputs.mjs';
import {RUNS_FILE, runIdentity, readOutput, openRuns} from '../tools/analyser/runs.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;


// ---- false pulls on hand-made arrays

const turns = [{who: 1, start: 0, end: 59}, {who: 2, start: 60, end: 119}];
const pulOf = () => Array(120).fill(0).map((v, s) => (s < 60 ? 1 : 2));
const brief = p => [p.fromS, p.toS, p.shown, p.due];

test('FALSE_MIN_S and STALL_S: 3 s and 11 s', () => {
    assert.equal(FALSE_MIN_S, 3);
    assert.equal(STALL_S, 11);
});

test('falsePulls: seconds in the change allowance are not judged', () => {
    const pul = Array(120).fill(1).map((v, s) => (s >= 60 && s < 70 ? 1 : s >= 70 ? 2 : 1));
    assert.deepEqual(falsePulls(pul, turns), []);          // 1 still shown for 10 s after the change: allowed
});

test('falsePulls: 3 s of a wrong puller outside the allowance is a false pull, 2 s is not', () => {
    const pul = Array(120).fill(0).map((v, s) => (s < 60 ? 1 : 2));
    for (const s of [20, 21, 22]) pul[s] = 3;
    for (const s of [40, 41]) pul[s] = 3;
    assert.deepEqual(falsePulls(pul, turns).map(p => [p.fromS, p.toS, p.shown, p.due]), [[20, 22, 3, 1]]);
});

test('falsePulls: 11 s is a stall, 10 s is not; a shown 0 (or null) is no false pull', () => {
    const pul = pulOf();
    for (let s = 20; s <= 30; s++) pul[s] = 3;             // 11 s
    for (let s = 40; s <= 49; s++) pul[s] = 0;             // nobody shown
    for (let s = 80; s <= 89; s++) pul[s] = 4;             // 10 s
    for (let s = 92; s <= 99; s++) pul[s] = null;          // no output
    assert.deepEqual(falsePulls(pul, turns), [
        {fromS: 20, toS: 30, lengthS: 11, shown: 3, due: 1, startedS: 20, stall: true},
        {fromS: 80, toS: 89, lengthS: 10, shown: 4, due: 2, startedS: 80, stall: false},
    ]);
});

test('falsePulls: startedS is where the engine switched to the shown rider', () => {
    // Shown since 5, inside the allowance after the turn's start: judged from 10, started at 5.
    const a = pulOf();
    for (let s = 5; s <= 25; s++) a[s] = 3;
    assert.deepEqual(falsePulls(a, turns).map(p => [p.fromS, p.toS, p.startedS]), [[10, 25, 5]]);
    // Shown from the race's first second: no switch, startedS 0.
    const b = pulOf();
    for (let s = 0; s <= 15; s++) b[s] = 3;
    assert.deepEqual(falsePulls(b, turns).map(p => [p.fromS, p.toS, p.startedS]), [[10, 15, 0]]);
    // Shown over a turn's boundary: one false pull per turn, judged up to 3 s before the next start and again from
    // 10 s after it; the second one started where the first did.
    const c = pulOf();
    for (let s = 50; s <= 72; s++) c[s] = 3;
    assert.deepEqual(falsePulls(c, turns).map(p => [p.fromS, p.toS, p.due, p.startedS]), [[50, 56, 1, 50], [70, 72, 2, 50]]);
});

test('falsePulls: the run-on before the next start is not judged; the last turn has no next start', () => {
    const pul = pulOf();
    for (let s = 55; s <= 59; s++) pul[s] = 3;             // 55, 56 judged: 2 s
    for (let s = 115; s <= 119; s++) pul[s] = 3;           // the last turn: judged to its end
    assert.deepEqual(falsePulls(pul, turns).map(brief), [[115, 119, 3, 2]]);
});

test('falsePulls: another wrong rider is another false pull (another engine change)', () => {
    const pul = pulOf();
    for (const s of [20, 21, 22]) pul[s] = 3;
    for (const s of [23, 24, 25]) pul[s] = 4;
    assert.deepEqual(falsePulls(pul, turns).map(p => [p.fromS, p.toS, p.shown, p.startedS]), [[20, 22, 3, 20], [23, 25, 4, 23]]);
});

test('matchFalse: overlapping pulls are both, the rest A or B', () => {
    const p = (fromS, toS, shown = 3) => ({fromS, toS, lengthS: toS - fromS + 1, shown, due: 1, startedS: fromS, stall: false});
    const A = [p(10, 20), p(50, 52), p(80, 90)];
    const B = [p(20, 30, 4), p(53, 60), p(5, 8)];          // 20..30 overlaps 10..20 by one second; 53 is next to 52
    assert.deepEqual(matchFalse(A, B), [
        {...p(5, 8), in: 'B', A: null, B: p(5, 8)},
        {...p(10, 20), in: 'both', A: p(10, 20), B: p(20, 30, 4)},   // A's seconds and rider on top; each side's own
        {...p(50, 52), in: 'A', A: p(50, 52), B: null},
        {...p(53, 60), in: 'B', A: null, B: p(53, 60)},
        {...p(80, 90), in: 'A', A: p(80, 90), B: null},
    ]);
    assert.deepEqual(matchFalse([], []), []);
    // A pair is one row; a second A pull over the same B pull keeps its own row and is both as well, never A only.
    assert.deepEqual(matchFalse([p(10, 12), p(14, 16)], [p(11, 15)]).map(r => [r.fromS, r.toS, r.in]),
                     [[10, 12, 'both'], [14, 16, 'both']]);
});

test('matchFalse: a pull overlapping any pull of the other side is never A or B only', () => {
    const p = (fromS, toS, shown = 3) => ({fromS, toS, lengthS: toS - fromS + 1, shown, due: 1, startedS: fromS, stall: false});
    // B right for the single second 27: both of B's pulls lie under A's. A's pull pairs with 28..35 (8 s of overlap
    // against 7 s), one row with A's seconds; 20..26 keeps its own row, both as well.
    assert.deepEqual(matchFalse([p(20, 35)], [p(20, 26), p(28, 35)]).map(r => [r.fromS, r.toS, r.shown, r.in]),
                     [[20, 35, 3, 'both'], [20, 26, 3, 'both']]);
    // B shows #3, then #4: two pulls of B, both under A's. The pair is A with 25..35; 20..24 is both, not B only.
    assert.deepEqual(matchFalse([p(20, 35)], [p(20, 24), p(25, 35, 4)]).map(r => [r.fromS, r.toS, r.shown, r.in]),
                     [[20, 35, 3, 'both'], [20, 24, 3, 'both']]);
    // The same the other way round: a B pull over two A pulls.
    assert.deepEqual(matchFalse([p(20, 24), p(25, 35, 4)], [p(20, 35)]).map(r => [r.fromS, r.toS, r.in]),
                     [[20, 24, 'both'], [25, 35, 'both']]);
    // A pull that overlaps nothing keeps its one-side label.
    assert.deepEqual(matchFalse([p(20, 35), p(60, 62)], [p(20, 24), p(25, 35, 4), p(70, 72)]).map(r => [r.fromS, r.toS, r.in]),
                     [[20, 35, 'both'], [20, 24, 'both'], [60, 62, 'A'], [70, 72, 'B']]);
});


test('matchFalse: each row carries each side\'s own pull (A, B), so a both row never shows one side\'s as the other\'s', () => {
    const p = (fromS, toS, shown, startedS = fromS) => ({fromS, toS, lengthS: toS - fromS + 1, shown, due: 2, startedS,
                                                         stall: toS - fromS + 1 >= 11});
    // Case 1: A has a 17 s stall by #1 at 40..56, B a 6 s false pull by #3 at 45..50, engine change at 44: one pair.
    const one = matchFalse([p(40, 56, 1, 0)], [p(45, 50, 3, 44)]);
    assert.deepEqual(one.map(r => [r.fromS, r.toS, r.in]), [[40, 56, 'both']]);
    assert.deepEqual(one[0].A, p(40, 56, 1, 0));
    assert.deepEqual(one[0].B, p(45, 50, 3, 44));
    assert.equal(one[0].B.stall, false);
    // Case 2: A one pull at 40..56, B two at 42..45 and 50..55. A pairs with 50..55 (6 s against 4 s); 42..45 is a row
    // of its own, both (it lies under A's), with B's pull only.
    const two = matchFalse([p(40, 56, 1)], [p(42, 45, 3), p(50, 55, 4)]);
    assert.deepEqual(two.map(r => [r.fromS, r.toS, r.in, r.A && [r.A.fromS, r.A.toS], r.B && [r.B.fromS, r.B.toS]]),
                     [[40, 56, 'both', [40, 56], [50, 55]], [42, 45, 'both', null, [42, 45]]]);
    // Rows of one side's pull: the other side null.
    assert.deepEqual(matchFalse([p(10, 12, 3)], []).map(r => [r.A?.fromS, r.B]), [[10, null]]);
    assert.deepEqual(matchFalse([], [p(10, 12, 3)]).map(r => [r.A, r.B?.fromS]), [[null, 10]]);
});

// ---- the made-up data folder

const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-pulls-repo-'));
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
const data = makeDataDir();
made.push(data.dir);
const dataDir = data.dir;
const A = 'v9.9.9';
const B = 'v9.9.9|gaps.GAP_ON_M=2';
const C = 'v9.9.9|mode.signals=off';
const opts = {dataDir, repo};
const at = (dir, fn) => withStores(dir, fn);
let N = null;
let refTurns = null;
let front = null;

// The run store keeps an output as deflate-raw JSON (runs.mjs pack); a test rewrites one to plant false pulls.
function setPul(runId, view, edit) {
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    const row = db.prepare('SELECT data FROM outputs WHERE run = ? AND view = ? AND field = \'pul\'').get(runId, view);
    const pul = JSON.parse(zlib.inflateRawSync(row.data).toString('utf8'));
    edit(pul);
    db.prepare('UPDATE outputs SET data = ? WHERE run = ? AND view = ? AND field = \'pul\'')
        .run(zlib.deflateRawSync(Buffer.from(JSON.stringify(pul))), runId, view);
    db.close();
}

test.before(async () => {
    importAll({dataDir});
    assert.equal((await runIdentity(A, {dataDir, engineDirOf, views: ['X1a', 'X1b']})).id, 1);
    assert.equal((await runIdentity(B, {dataDir, engineDirOf, views: ['X1a', 'X1b']})).id, 2);
    assert.equal((await runIdentity(C, {dataDir, engineDirOf, views: ['X1a']})).id, 3);
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    db.prepare('DELETE FROM outputs WHERE run = 3 AND field LIKE \'x.%\'').run();   // as the old adapter stores it
    db.close();
    // The made-up engine output of view X1a: rider 1 shown over the whole of #2's first turn (30..59) in both runs.
    // Planted: run 1 shows #3 at 130..132 (turn 4, #1's), run 2 shows #2 at 100..103 (turn 3, #4's).
    setPul(1, 'X1a', pul => [130, 131, 132].forEach(s => (pul[s] = 3)));
    setPul(2, 'X1a', pul => [100, 101, 102, 103].forEach(s => (pul[s] = 2)));
    // X1b's rows made unrounded every 7th second, so the rounding shows.
    const pdb = new DatabaseSync(path.join(dataDir, 'race-positions.sqlite'));
    pdb.prepare(`UPDATE rider_s SET power = power + 0.37, draft = draft + 0.6, gap_m = gap_m - 0.06
                 WHERE recording = 'X1b' AND s % 7 = 0`).run();
    pdb.close();
    const ref = JSON.parse(fs.readFileSync(data.files.reference, 'utf8'));
    N = ref.N;
    refTurns = ref.turns;
    front = ref.front;
});

const leaks = [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B'];
const noLeak = res => {
    const text = JSON.stringify(res);
    for (const s of [...leaks, dataDir]) {
        assert.ok(!text.includes(s), `response holds ${s}`);
    }
};


test('the fixture: run 1 and 2 show the same puller on X1a but for the planted seconds', () => {
    const runs = openRuns(dataDir);
    const one = readOutput(runs, 1, 'X1a', ['pul']).pul;
    const two = readOutput(runs, 2, 'X1a', ['pul']).pul;
    runs.close();
    const differ = one.map((v, s) => (v !== two[s] ? s : null)).filter(s => s !== null);
    assert.deepEqual(differ, [100, 101, 102, 103, 130, 131, 132]);
    assert.deepEqual(refTurns.map(t => [t.who, t.start, t.end]),
                     [[1, 0, 29], [2, 30, 59], [3, 60, 89], [4, 90, 119], [1, 120, 149], [2, 150, 179], [3, 180, 209], [4, 210, 239]]);
});

test('pullList: the reference turns with the false pulls of A and B per turn, and the matched list', () => {
    const res = at(dataDir, s => pullList(s, {race: 'X1', view: 'X1a', a: A, b: B, ...opts}));
    assert.equal(res.view, 'X1a');
    assert.equal(res.A.run.id, 1);
    assert.equal(res.B.run.id, 2);
    assert.equal(res.turns.length, 8);
    assert.deepEqual(res.turns[1], {i: 1, who: 2, start: 30, end: 59, s: 30, planS: 30, planW: 300, falseA: 1, falseB: 1});
    assert.deepEqual(res.turns.map(t => [t.i, t.falseA, t.falseB]),
                     [[0, 0, 0], [1, 1, 1], [2, 0, 0], [3, 0, 1], [4, 1, 0], [5, 0, 0], [6, 0, 0], [7, 0, 0]]);
    assert.deepEqual(res.falsePulls, [
        {fromS: 40, toS: 56, lengthS: 17, shown: 1, due: 2, startedS: 0, stall: true, in: 'both',
         A: {fromS: 40, toS: 56, lengthS: 17, shown: 1, due: 2, startedS: 0, stall: true},
         B: {fromS: 40, toS: 56, lengthS: 17, shown: 1, due: 2, startedS: 0, stall: true}},
        {fromS: 100, toS: 103, lengthS: 4, shown: 2, due: 4, startedS: 100, stall: false, in: 'B',
         A: null, B: {fromS: 100, toS: 103, lengthS: 4, shown: 2, due: 4, startedS: 100, stall: false}},
        {fromS: 130, toS: 132, lengthS: 3, shown: 3, due: 1, startedS: 130, stall: false, in: 'A',
         A: {fromS: 130, toS: 132, lengthS: 3, shown: 3, due: 1, startedS: 130, stall: false}, B: null},
    ]);
    noLeak(res);
});

test('pullList: filter false keeps the turns holding a false pull of A or B', () => {
    const res = at(dataDir, s => pullList(s, {race: 'X1', view: 'X1a', a: A, b: B, filter: 'false', ...opts}));
    assert.deepEqual(res.turns.map(t => t.i), [1, 3, 4]);
    assert.equal(res.falsePulls.length, 3);
    assert.throws(() => at(dataDir, s => pullList(s, {race: 'X1', view: 'X1a', a: A, b: B, filter: 'some', ...opts})), /filter/);
});

test('pullList: a side without a run, or without the view, has null false pulls and its error; the other side works', () => {
    const noNext = at(dataDir, s => pullList(s, {race: 'X1', view: 'X1a', a: A, b: 'next', ...opts}));
    assert.equal(noNext.B.run, null);
    assert.match(noNext.B.error, /no run of next/);
    assert.equal(noNext.A.run.id, 1);
    assert.deepEqual(noNext.turns.map(t => t.falseB), Array(8).fill(null));
    assert.deepEqual(noNext.turns.map(t => t.falseA), [0, 1, 0, 0, 1, 0, 0, 0]);
    assert.deepEqual(noNext.falsePulls.map(p => [p.fromS, p.in]), [[40, 'A'], [130, 'A']]);
    // Run #3 was made on X1a only.
    const noView = at(dataDir, s => pullList(s, {race: 'X1', view: 'X1b', a: '#3', b: A, ...opts}));
    assert.equal(noView.A.run, null);
    assert.match(noView.A.error, /has no output for view X1b/);
    assert.deepEqual(noView.turns.map(t => t.falseA), Array(8).fill(null));
    assert.deepEqual(noView.falsePulls.map(p => [p.fromS, p.toS, p.in]), [[40, 56, 'B']]);
    // Defaults: the race's first counted view.
    assert.equal(at(dataDir, s => pullList(s, {race: 'X1', a: A, b: B, ...opts})).view, 'X1a');
    assert.throws(() => at(dataDir, s => pullList(s, {race: 'X9', a: A, b: B, ...opts})), /no race X9/);
    assert.throws(() => at(dataDir, s => pullList(s, {race: 'X1', view: 'X1z', a: A, b: B, ...opts})), /no view X1z/);
});

test('pullWindow: 20 s before to 10 s after, clamped; riders by road order; no ids', () => {
    // Turn 1 (#2, 30..59): A and B show #1 there. Road order at 30: #2 0 m, #3 2 m, #4 4 m, #1 6 m.
    const one = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 1, ...opts}));
    // The terrain over the window, as every page draws it (data.mjs terrainOf).
    assert.equal(one.terrain.alt.length, one.toS - one.fromS + 1);
    assert.ok(Array.isArray(one.terrain.hills));
    assert.equal(one.fromS, 10);
    assert.equal(one.toS, 69);
    assert.deepEqual(one.riders.map(r => [r.pos, r.role, r.planW]),
                     [[2, 'due', 300], [3, 'behind', 300], [4, 'ahead', 300], [1, 'pulA pulB', 300]]);
    const r1 = one.riders.find(r => r.pos === 1);
    for (const k of ['power', 'draft', 'gap_m', 'gapAhead']) {
        assert.equal(r1[k].length, 60, k);
    }
    // At 30 (index 20): #1 rides 6 m back, 2 m behind #4; #2 in front has no one ahead.
    assert.deepEqual([r1.power[20], r1.draft[20], r1.gap_m[20], r1.gapAhead[20]], [250, 120, 6, 2]);
    assert.equal(one.riders[0].gapAhead[20], null);
    // At 69 (index 59) the road is #3 -6 m, #4 -4 m, #1 -2 m, #2 0 m: #2's gap is to #1, the next rider ahead.
    assert.deepEqual(one.riders[0].gap_m[59], 0);
    assert.equal(one.riders[0].gapAhead[59], 2);
    assert.deepEqual(one.lanes.front, front.slice(10, 70));
    assert.equal(one.lanes.pulA.length, 60);
    assert.deepEqual(one.lanes.pulA.slice(20, 50), Array(30).fill(1));
    assert.equal(one.lanes.sigA.length, 60);
    assert.equal(one.lanes.sigB.length, 60);
    noLeak(one);

    // Turn 5 (#2, 150..179), right in A and B: #2 and the rider behind only.
    const five = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 5, ...opts}));
    assert.deepEqual([five.fromS, five.toS], [130, 189]);
    assert.deepEqual(five.riders.map(r => [r.pos, r.role]), [[2, 'due pulA pulB'], [3, 'behind']]);
    assert.deepEqual(five.lanes.pulA.slice(0, 3), [3, 3, 3]);   // the planted seconds of run 1
    assert.equal(five.turn.who, 2);

    // Clamped at the race's start.
    const zero = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 0, ...opts}));
    assert.deepEqual([zero.fromS, zero.toS], [0, 39]);
    assert.equal(zero.lanes.front.length, 40);

    assert.throws(() => at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 8, ...opts})), /turn/);
    assert.throws(() => at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: '1', ...opts})), /turn/);
});

test('pullWindow and ladderData: the terrain\'s altitude of the right seconds and rider, the recorder\'s in the holes', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-pulls-terrain-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    // Altitudes that tell second and rider apart (the fixture's are one constant): 1000 * pos + s; #3 has none
    // before second 200, so the made-up view of #3 takes the recorder's there.
    const db = new DatabaseSync(path.join(copy, 'race-positions.sqlite'));
    db.prepare('UPDATE rider_s SET altitude = 1000 * pos + s WHERE race = ?').run('X1');
    db.prepare('UPDATE rider_s SET altitude = NULL WHERE race = ? AND pos = 3 AND s < 200').run('X1');
    db.close();
    const inputs = new DatabaseSync(path.join(copy, 'race-inputs.sqlite'), {readOnly: true});
    const posOf = id => inputs.prepare('SELECT pos FROM views WHERE id = ?').get(id).pos;
    const recorder = posOf('X1a');
    inputs.close();
    const want = (k, s) => 1000 * (k === 3 && s < 200 ? recorder : k) + s;
    for (const [view, k] of [['X1a', recorder], ['X1a#3', 3]]) {
        const w = at(copy, st => pullWindow(st, {race: 'X1', view, a: A, b: B, i: 5, dataDir: copy, repo}));
        assert.equal(w.terrain.alt.length, w.toS - w.fromS + 1, view);
        w.terrain.alt.forEach((v, j) => assert.equal(v, want(k, w.fromS + j), `${view} ${w.fromS + j}`));
    }
    // The ladder: the whole race, of the race's first counted view (X1a, the recorder's own).
    const d = at(copy, st => ladderData(st, {race: 'X1'}));
    assert.equal(d.terrain.alt.length, d.N);
    d.terrain.alt.forEach((v, s) => assert.equal(v, want(recorder, s), `ladder ${s}`));
});


test('pullWindow: clamped at the race\'s last second', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-pulls-end-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    const db = new DatabaseSync(path.join(copy, 'race-inputs.sqlite'));
    const ref = JSON.parse(db.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json);
    ref.turns[7].end = N - 3;
    db.prepare('UPDATE refs SET json = ? WHERE race = ?').run(JSON.stringify(ref), 'X1');
    db.close();
    const res = at(copy, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 7, dataDir: copy, repo}));
    assert.deepEqual([res.fromS, res.toS], [190, N - 1]);
    assert.equal(res.lanes.front.length, N - 190);
});

test('pullWindow: the race\'s confirmed sections and the sections its flags imply, whole', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-pulls-sections-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    const file = path.join(copy, 'races.json');
    const [race] = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify([{...race, chaosUntilS: 20,
                                            sections: [{kind: 'hill', fromS: 40, toS: 90, source: 'hand', note: 'the wall'}]}], null, 2));
    importAll({dataDir: copy});
    const w = at(copy, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 1, dataDir: copy, repo}));
    assert.deepEqual(w.sections.confirmed, [{kind: 'hill', fromS: 40, toS: 90, note: 'the wall', source: 'hand'}]);
    assert.deepEqual(w.sections.flags.map(x => [x.kind, x.fromS, x.toS, x.source]), [['chaos', 0, 20, 'flag']]);
    // Without any: both lists empty.
    const none = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: B, i: 1, ...opts}));
    assert.deepEqual(none.sections, {confirmed: [], flags: []});
});

test('pullWindow: a run without x.sig, a missing side, rounding of the rider columns', () => {
    const old = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: '#3', i: 1, ...opts}));
    assert.equal(old.B.run.id, 3);
    assert.equal(old.lanes.sigB, null);
    assert.equal(old.lanes.sigA.length, 60);
    assert.equal(old.lanes.pulB.length, 60);

    const noNext = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1a', a: A, b: 'next', i: 5, ...opts}));
    assert.match(noNext.B.error, /no run of next/);
    assert.equal(noNext.lanes.pulB, null);
    assert.equal(noNext.lanes.sigB, null);
    assert.deepEqual(noNext.riders.map(r => [r.pos, r.role]), [[2, 'due pulA'], [3, 'behind']]);

    // X1b (#3's view), turn 5 window 130..189: second 133 is a multiple of 7 (index 3).
    const b = at(dataDir, s => pullWindow(s, {race: 'X1', view: 'X1b', a: A, b: B, i: 5, ...opts}));
    for (const r of b.riders) {
        assert.ok(Number.isInteger(r.power[3]), `power #${r.pos}`);
        assert.ok(Number.isInteger(r.draft[3]), `draft #${r.pos}`);
        // gap_m - 0.06 sent to 1 decimal: k.94 as k.9, -0.06 as -0.1.
        const g = r.gap_m[3];
        assert.ok(!Number.isInteger(g) && String(g).split('.')[1].length === 1, `gap_m #${r.pos} ${g}`);
    }
    noLeak(b);
});
