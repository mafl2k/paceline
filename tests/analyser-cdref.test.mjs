// Run with: node --test tests/analyser-cdref.test.mjs
// The countdown against the reference countdown, two runs side by side (tools/analyser/cdref.mjs, rule E of the
// descent sprint plan) and the `cdref` command. The rule on a made-up reference and made-up outputs; the command over
// the made-up data folder (X1, eight views; run 1 made once with this checkout as the engine, run 2 a copy of its rows
// with planted cases). node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {cdrefSeconds, cdrefStretches, cdrefTally} from '../tools/analyser/cdref.mjs';
import {run as ask} from '../tools/analyser/ask.mjs';
import {importAll, listViews, openInputs} from '../tools/analyser/inputs.mjs';
import {RUNS_FILE, runIdentity, readOutput} from '../tools/analyser/runs.mjs';
import {referenceOf} from '../tools/analyser/web/data.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';


// ---- the rule on a made-up reference: 40 s, me = #2; #1's turn 3..29, mine 30..34, #3's 35..39; the race start 0..2.
// The reference countdown is 100 wherever it is a number (null in my turn); both runs show 100 everywhere but in my turn,
// where their own clock runs (mine set). Every error is 0 until a test plants one.

const N = 40;
const ME = 2;
const CD = 100;

function refOf({hills = []} = {}) {
    return {
        N, hills,
        ctx: Array.from({length: N}, (_, s) => (s < 3 ? 'start' : 'flat')),
        turns: [{who: 1, start: 3, end: 29}, {who: ME, start: 30, end: 34}, {who: 3, start: 35, end: 39}],
        countdown: {1: Array(N).fill(50), [ME]: Array.from({length: N}, (_, s) => (s >= 30 && s <= 34 ? null : CD))},
    };
}
const runOf = () => ({
    toMy: Array(N).fill(CD),
    mine: Array.from({length: N}, (_, s) => (s >= 30 && s <= 34 ? 1 : 0)),
    terr: Array.from({length: N}, () => ({mode: null, descent: false})),
});
const CLIMB = {mode: 'flag', descent: false};
const DESCENT = {mode: 'pause', descent: true};
const tallyOf = (ref, a, b, opts) => cdrefTally(cdrefSeconds(ref, ME, a, b, opts));

// B minus A over the seconds both show, after A's countdown was set 7 s off at s: -7 where s is judged, else 0.
function plantedDiff(s, {ref = refOf(), edit = () => {}, opts} = {}) {
    const a = runOf();
    const b = runOf();
    edit(a, b);
    a.toMy[s] = CD + 7;
    const {both} = tallyOf(ref, a, b, opts).all;
    return both.errB - both.errA;
}


test('judged: the race start is not', () => {
    assert.equal(plantedDiff(2), 0);
    assert.equal(plantedDiff(3), -7);
    assert.equal(cdrefSeconds(refOf(), ME, runOf(), runOf()).filter(x => x.judged).length, N - 3);
});

test('judged: the climb part of a reference hill is not, start to climbEnd, both ends in', () => {
    const ref = refOf({hills: [{start: 10, end: 15, climbEnd: 12, gain: 20}]});
    assert.deepEqual([9, 10, 11, 12, 13, 15].map(s => plantedDiff(s, {ref})), [-7, 0, 0, 0, -7, -7]);
});

test('judged: a descentOnly window of the reference is not left out', () => {
    const hill = {start: 20, end: 25, climbEnd: 20, gain: -30};
    assert.equal(plantedDiff(20, {ref: refOf({hills: [{...hill, descentOnly: true}]})}), -7);
    assert.equal(plantedDiff(20, {ref: refOf({hills: [hill]})}), 0);      // the same window as a climb: out
});

test('judged: a live climb second of A only or of B only takes the second out for both; a live descent does not', () => {
    assert.equal(plantedDiff(5, {edit: a => (a.terr[5] = CLIMB)}), 0);
    assert.equal(plantedDiff(6, {edit: (a, b) => (b.terr[6] = CLIMB)}), 0);
    assert.equal(plantedDiff(6, {edit: (a, b) => (b.terr[5] = CLIMB)}), -7);       // only the second itself
    assert.equal(plantedDiff(7, {edit: a => (a.terr[7] = DESCENT)}), -7);
    assert.equal(plantedDiff(7, {edit: a => (a.terr[7] = null)}), -7);             // no terrain at s: no climb
});

test('judged: an unjudgedS range [from, to) of the race, the end open', () => {
    const opts = {unjudgedS: [[36, 38]]};
    assert.deepEqual([35, 36, 37, 38].map(s => plantedDiff(s, {opts})), [-7, 0, 0, -7]);
});

test('class 1: the seconds both show, only A and only B, each with its mean error; neither counts nowhere', () => {
    const a = runOf();
    const b = runOf();
    a.toMy[4] = CD + 7;                   // both: A 7, B 2
    b.toMy[4] = CD - 2;
    a.toMy[8] = CD + 4;                   // only A (B shows nothing)
    b.toMy[8] = null;
    a.mine[9] = 1;                        // only B (A's own clock runs)
    b.toMy[9] = CD - 9;
    a.toMy[11] = null;                    // neither
    b.mine[11] = 1;
    const t = tallyOf(refOf(), a, b).all;
    // 32 seconds with a reference countdown (3..29, 35..39), 3 of them not both.
    assert.deepEqual(t.both, {n: 29, errA: 7, errB: 2});
    assert.deepEqual(t.onlyA, {n: 1, err: 4});
    assert.deepEqual(t.onlyB, {n: 1, err: 9});
    assert.deepEqual(t.cls2, {A: 0, B: 0});
});

test('class 2: a countdown shown in my own reference turn, start and end in, judged seconds only', () => {
    const a = runOf();
    const b = runOf();
    a.mine[31] = 0;                       // A shows its countdown at 31
    for (const s of [30, 32, 34]) {
        b.mine[s] = 0;                    // B at 30, 32 and 34 ...
    }
    a.terr[32] = CLIMB;                   // ... but 32 is a live climb second (of A): not judged
    b.mine[33] = 0;
    b.toMy[33] = null;                    // no number: no countdown shown
    const t = tallyOf(refOf(), a, b).all;
    assert.deepEqual(t.cls2, {A: 1, B: 2});
    assert.equal(t.both.n, 32);           // class 1 does not see these seconds (the reference countdown is null)
    assert.equal(t.both.errA + t.both.errB, 0);
});

test('the descent share: the seconds with a descent in A or B, both classes', () => {
    const a = runOf();
    const b = runOf();
    a.terr[4] = DESCENT;
    a.terr[5] = DESCENT;
    b.terr[6] = {mode: 'flag', descent: true};
    a.toMy[4] = CD + 7;                   // descent, A 7
    b.toMy[6] = CD - 6;                   // descent, B 6
    b.toMy[10] = CD + 20;                 // no descent, B 20
    a.terr[31] = DESCENT;                 // my turn on a descent, A shows a countdown
    a.mine[31] = 0;
    a.mine[12] = 1;                       // only B, on a descent of B
    b.terr[12] = DESCENT;
    b.toMy[12] = CD + 3;
    const t = tallyOf(refOf(), a, b);
    assert.deepEqual(t.descent.both, {n: 3, errA: 7, errB: 6});
    assert.deepEqual(t.descent.onlyB, {n: 1, err: 3});
    assert.deepEqual(t.descent.cls2, {A: 1, B: 0});
    assert.deepEqual(t.all.both, {n: 31, errA: 7, errB: 26});
    assert.deepEqual(t.all.onlyB, {n: 1, err: 3});
    assert.deepEqual(t.all.cls2, {A: 1, B: 0});
});

test('stretches: one sign of B minus A and at least 3 s, or one side showing; a smaller difference or a sign change ends one', () => {
    const a = runOf();
    const b = runOf();
    [103, 104, 105].forEach((v, i) => (a.toMy[4 + i] = v));    // 4..6: B lower by 3, 4, 5
    a.terr[5] = DESCENT;
    a.toMy[7] = CD + 2;                                         // 7: 2 s only, no stretch
    b.toMy[8] = CD + 3;                                         // 8..9: B higher by 3
    b.toMy[9] = CD - 3;
    a.toMy[10] = CD + 3;                                        // 10: B lower again
    b.toMy[12] = null;                                          // 12..13: only A, its errors 0 and 1
    b.toMy[13] = null;
    a.toMy[13] = CD + 1;
    a.mine[14] = 1;                                             // 14: only B, error 6
    b.toMy[14] = CD + 6;
    b.toMy[16] = CD + 9;                                        // 16 and 17 B higher, but 17 is not judged
    b.toMy[17] = CD + 9;
    b.terr[17] = CLIMB;
    b.toMy[18] = CD + 9;                                        // 18 on its own
    assert.deepEqual(cdrefStretches(cdrefSeconds(refOf(), ME, a, b)), [
        {from: 4, to: 6, lengthS: 3, kind: 'B lower', diff: -12, err: null, descentS: 1},
        {from: 8, to: 9, lengthS: 2, kind: 'B higher', diff: 6, err: null, descentS: 0},
        {from: 10, to: 10, lengthS: 1, kind: 'B lower', diff: -3, err: null, descentS: 0},
        {from: 12, to: 13, lengthS: 2, kind: 'only A', diff: null, err: 1, descentS: 0},
        {from: 14, to: 14, lengthS: 1, kind: 'only B', diff: null, err: 6, descentS: 0},
        {from: 16, to: 16, lengthS: 1, kind: 'B higher', diff: 9, err: null, descentS: 0},
        {from: 18, to: 18, lengthS: 1, kind: 'B higher', diff: 9, err: null, descentS: 0},
    ]);
});


// ---- the command over the made-up data folder

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;
const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

const data = makeDataDir();
made.push(data.dir);
const dataDir = data.dir;

function editOutput(run, view, field, edit) {
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    const row = db.prepare('SELECT data FROM outputs WHERE run = ? AND view = ? AND field = ?').get(run, view, field);
    const value = edit(JSON.parse(zlib.inflateRawSync(row.data).toString('utf8')));
    if (value === undefined) {
        db.prepare('DELETE FROM outputs WHERE run = ? AND view = ? AND field = ?').run(run, view, field);
    } else {
        db.prepare('UPDATE outputs SET data = ? WHERE run = ? AND view = ? AND field = ?')
            .run(zlib.deflateRawSync(Buffer.from(JSON.stringify(value))), run, view, field);
    }
    db.close();
}

async function cmd(argv) {
    const out = [];
    const err = [];
    const code = await ask([...argv, '--data', dataDir], {log: l => out.push(String(l)), warn: l => err.push(String(l)), engineDirOf});
    return {code, out, err};
}

let views;
let planted;

test.before(async () => {
    importAll({dataDir});
    assert.equal((await runIdentity('v9.9.9', {dataDir, engineDirOf, views: 'all'})).id, 1);
    // Run 2: run 1's rows under another identity.
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    db.exec(`INSERT INTO runs (id, identity, runner, inputs, engine, commit_sha, params, modes, created, note, tuned_on, status, error)
             SELECT 2, identity || '|terrain.HOLD_LO=0.5', runner, inputs, engine, commit_sha, params, modes, created, note, tuned_on, status, error
             FROM runs WHERE id = 1;
             INSERT INTO outputs SELECT 2, view, field, data FROM outputs WHERE run = 1;
             INSERT INTO figures SELECT 2, view, race, json, sections, ref_sha, input_sha FROM figures WHERE run = 1;`);
    const inputs = openInputs(dataDir);
    views = listViews(inputs);
    const ref = referenceOf(inputs, 'X1');
    inputs.close();
    const own = views[0];
    const out = readOutput(db, 1, own.id, ['toMy', 'mine', 'x.terr']);
    db.close();
    // Two seconds of the first view the rule judges, no descent, run 1 showing a countdown and the reference having
    // one: B 1000 s off at both; the second one then becomes the race's unjudgedS (a flag: the views stay current).
    const cd = ref.countdown[own.pos];
    const ok = s => ref.ctx[s] !== 'start' && Number.isFinite(cd[s]) && Number.isFinite(out.toMy[s]) && !out.mine[s]
        && !out['x.terr'][s]?.mode && !ref.hills.some(h => !h.descentOnly && h.start <= s && s <= h.climbEnd);
    const [s, off] = [...Array(ref.N).keys()].filter(ok);
    assert.ok(off > s, 'two judged seconds');
    planted = {view: own.id, s, diff: 1000 - Math.abs(out.toMy[s] - cd[s])};
    editOutput(2, own.id, 'toMy', toMy => {
        toMy[s] = cd[s] + 1000;
        toMy[off] = cd[off] + 1000;
        return toMy;
    });
    fs.writeFileSync(path.join(dataDir, 'races.json'), JSON.stringify([{...data.race, unjudgedS: [[off, off + 1]]}], null, 2));
    importAll({dataDir});
    // The last view missing in B; the one before it without B's terrain.
    const db2 = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    db2.prepare('DELETE FROM outputs WHERE run = 2 AND view = ?').run(views.at(-1).id);
    db2.prepare('DELETE FROM figures WHERE run = 2 AND view = ?').run(views.at(-1).id);
    db2.close();
    editOutput(2, views.at(-2).id, 'x.terr', () => undefined);
});


test('cdref: views of both runs, one missing in B and one without terrain left out with the reason', async () => {
    const {code, out, err} = await cmd(['cdref', '#1', '#2', '--json']);
    assert.equal(code, 0, err.join('\n'));
    const res = JSON.parse(out.join('\n'));
    assert.equal(views.length, 8);
    assert.deepEqual(res.views.map(v => v.view), views.slice(0, -2).map(v => v.id));
    assert.deepEqual(res.views.map(v => v.pos), views.slice(0, -2).map(v => v.pos));
    assert.deepEqual(res.skipped, [{view: views.at(-1).id, why: 'not in B'}, {view: views.at(-2).id, why: 'no terrain stored'}]);
    // The planted second counts in the first view only, the unjudged one nowhere.
    assert.equal(res.views[0].all.both.diff, planted.diff);
    assert.ok(res.views.slice(1).every(v => v.all.both.diff === 0 && v.all.onlyA.n === 0 && v.all.onlyB.n === 0));
    assert.equal(res.total.all.both.diff, planted.diff);
    assert.equal(res.total.all.both.n, res.views.reduce((n, v) => n + v.all.both.n, 0));
    assert.equal(res.stretches, null);
    // Positions and seconds only.
    const text = JSON.stringify(res);
    for (const s of [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', dataDir]) {
        assert.ok(!text.includes(s), `answer holds ${s}`);
    }
});

test('cdref: the text tables, --view lists the stretches, a view left out or unknown is an error', async () => {
    const {code, out} = await cmd(['cdref', '#1', '#2', '--view', planted.view]);
    assert.equal(code, 0);
    assert.ok(out.includes('all judged seconds'));
    assert.ok(out.includes('descent seconds (a descent in A or B)'));
    assert.ok(out.some(l => l.startsWith('left out: ') && l.includes(`${views.at(-1).id} (not in B)`)));
    const m = Math.floor(planted.s / 60);
    const at = `${m}:${String(planted.s % 60).padStart(2, '0')}`;
    assert.ok(out.some(l => l.split(/\s+/).join(' ') === `${at} ${at} 1 B higher +${planted.diff} 0`), out.join('\n'));
    const left = await cmd(['cdref', '#1', '#2', '--view', views.at(-1).id]);
    assert.equal(left.code, 1);
    assert.match(left.err.join('\n'), /left out: not in B/);
    assert.equal((await cmd(['cdref', '#1', '#2', '--view', 'Y9'])).code, 1);
    assert.equal((await cmd(['cdref', '#1', '#2', '--races', 'Y9'])).code, 1);
    assert.equal((await cmd(['cdref', '#1'])).code, 2);
});
