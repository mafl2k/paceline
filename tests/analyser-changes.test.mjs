// Run with: node --test tests/analyser-changes.test.mjs
// The analyser's changes by distinct situation (tools/analyser/changes.mjs) and the `changes` and `wrong-changes`
// commands, over the made-up data folder (X1: two recordings, each seen by four views; one run made once with this
// checkout as the engine, named v9.9.9) and a copy of it with hand-set changes, references and accounts. node:sqlite
// prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {changeSituations, lineDistance, tallyBy, wrongChangesPage, wrongType, pageTarget, signalsLink} from '../tools/analyser/changes.mjs';
import {run as ask} from '../tools/analyser/ask.mjs';
import {withStores, referenceOf} from '../tools/analyser/web/data.mjs';
import {changeFigures} from '../tools/race-ref/score.mjs';
import {importAll} from '../tools/analyser/inputs.mjs';
import {RUNS_FILE, runIdentity} from '../tools/analyser/runs.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;
const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

const data = makeDataDir();
made.push(data.dir);
const dataDir = data.dir;
let copyDir = null;
const at = (dir, fn) => withStores(dir, fn);
const sit = (dir, opts) => at(dir, s => changeSituations(s, 1, opts));
const find = (res, view, s) => res.situations.find(x => x.view === view && x.s === s);

// The run store keeps an output as deflate-raw JSON (runs.mjs pack); a test rewrites one to plant a case.
function setOutput(dir, view, field, edit) {
    const db = new DatabaseSync(path.join(dir, RUNS_FILE));
    const row = db.prepare('SELECT data FROM outputs WHERE run = 1 AND view = ? AND field = ?').get(view, field);
    const value = JSON.parse(zlib.inflateRawSync(row.data).toString('utf8'));
    edit(value);
    db.prepare('UPDATE outputs SET data = ? WHERE run = 1 AND view = ? AND field = ?')
        .run(zlib.deflateRawSync(Buffer.from(JSON.stringify(value))), view, field);
    db.close();
}
function setRef(dir, edit) {
    const db = new DatabaseSync(path.join(dir, 'race-inputs.sqlite'));
    const ref = JSON.parse(db.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json);
    edit(ref);
    db.prepare('UPDATE refs SET json = ? WHERE race = ?').run(JSON.stringify(ref), 'X1');
    db.close();
}
const TM = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];      // changescore.mjs TERMS: abreast is index 8

test.before(async () => {
    importAll({dataDir});
    // Today's rule (change.CHG_ON=0; the account is the engine's default since 3 Dec 2026): the expected changes below
    // are those of the fallback and the signals.
    assert.equal((await runIdentity('v9.9.9|change.CHG_ON=0', {dataDir, engineDirOf, views: 'all'})).id, 1);
    // The copy: hand-set cases on the stored outputs of run 1 and on the reference.
    copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-copy-'));
    made.push(copyDir);
    fs.cpSync(dataDir, copyDir, {recursive: true});
    // X1a (seen from #2) only: a wrong skip 1 -> 4 at 63 (the reference turn at 68 is #3's) in place of the right 1 -> 3;
    // a back 3 -> 2 at 40 (right: #2's turn); 3 -> 4 at 200 (wrong: #3's turn goes on to 209) and 4 -> 3 at 212 (wrong,
    // back to the old owner of the one before it, 1 s before the engine's own change 3 -> 4 at 213).
    setOutput(copyDir, 'X1a', 'x.chg', chg => {
        chg[63] = {k: 'skip', v: 'fallback', f: 1, t: 4};
        chg[40] = {k: 'back', v: 'score', f: 3, t: 2};
        chg[200] = {k: 'next', v: 'signals', f: 3, t: 4};
        chg[212] = {k: 'next', v: 'signals', f: 4, t: 3};
        chg[88] = {k: 'next', v: 'signals', f: 4, t: 2};
    });
    // The account in X1a: abreast on at 55..62 (a change follows at 63: the wrong one), 85..92 (the right change at 93)
    // and 150..155 (none follows); X1a#3 sees the same 85..92 (one situation).
    const stretch = (sig, from, to) => {
        for (let s = from; s <= to; s++) {
            sig[s] = {p: 3, on: [], sc: 2, th: 10, tm: TM};
        }
    };
    setOutput(copyDir, 'X1a', 'x.sig', sig => [[55, 62], [85, 92], [150, 155]].forEach(([a, b]) => stretch(sig, a, b)));
    setOutput(copyDir, 'X1a#3', 'x.sig', sig => stretch(sig, 85, 92));
    // Nobody drafts in the copy (the fixture's riders behind the front do, and a wrong change to one of them would be of
    // the type 'traffic / drafting'); the draft case is planted below.
    const pdb = new DatabaseSync(path.join(copyDir, 'race-positions.sqlite'));
    pdb.prepare('UPDATE rider_s SET draft = 0').run();
    pdb.close();
    // The reference: #2 not present at 63 (the line is #1 #3 #4), and a climb at 120..126 (the change at 123).
    setRef(copyDir, ref => {
        ref.present[2][63] = 0;
        for (let s = 120; s <= 126; s++) {
            ref.ctx[s] = 'climb';
        }
    });
});

const leaks = [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B'];
const noLeak = (res, dir = dataDir) => {
    const text = JSON.stringify(res);
    for (const s of [...leaks, dir]) {
        assert.ok(!text.includes(s), `answer holds ${s}`);
    }
};


// ---- the line distance on a hand-made presence

test('lineDistance: next, next+1, next+2, far and back in the line of the riders present', () => {
    const all = Array.from({length: 7}, (_, k) => (k === 0 ? [0] : [1]));       // positions 1..6 present at second 0
    const d = (f, t, present = all, n = 6) => lineDistance(present, n, 0, f, t);
    assert.deepEqual([d(2, 3), d(2, 4), d(2, 5), d(2, 6), d(2, 1)], ['next', 'next+1', 'next+2', 'far', 'back']);
    assert.equal(d(2, 1), 'back');
    assert.equal(d(6, 1), 'next');                               // the line goes round: 1 follows 6
    assert.equal(d(1, 6), 'back');
    assert.equal(d(1, 5), 'far');
    // Riders who are not present are not counted: 3 and 4 gone, 2 -> 5 is the next one.
    const gone = all.map((a, k) => (k === 3 || k === 4 ? [0] : a));
    assert.equal(d(2, 5, gone), 'next');
    assert.equal(d(2, 6, gone), 'next+1');
    assert.equal(d(2, 1, gone), 'back');
    // The old and the new owner count in the line even when the reference has them away (a rider the engine takes).
    assert.equal(d(3, 4, gone), 'next');
    // Three in the line: the one before the old owner is back, not next+1; two in the line: the other one is next.
    assert.equal(lineDistance(all.map((a, k) => (k >= 4 ? [0] : a)), 6, 0, 2, 1), 'back');
    assert.equal(lineDistance(all.map((a, k) => (k >= 3 ? [0] : a)), 6, 0, 2, 1), 'next');
    // No owner or new rider in the plan (position 0): far.
    assert.equal(d(0, 3), 'far');
    assert.equal(d(2, 0), 'far');
    assert.equal(d(3, 3), 'far');
});


// ---- distinct situations

test('changeSituations: one situation per recording, 5 s and from > to, counted over its views', () => {
    const res = sit(dataDir);
    assert.equal(res.views, 8);
    assert.deepEqual(res.skipped, []);
    // The total of the views seen is every in-scope change of every view (the fixture's own 'self' changes are not).
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE), {readOnly: true});
    let all = 0;
    for (const {view} of db.prepare('SELECT DISTINCT view FROM outputs WHERE run = 1').all()) {
        const row = db.prepare('SELECT data FROM outputs WHERE run = 1 AND view = ? AND field = \'x.chg\'').get(view);
        all += JSON.parse(zlib.inflateRawSync(row.data).toString('utf8')).filter(c => c && ['next', 'skip', 'back'].includes(c.k)).length;
    }
    db.close();
    assert.equal(res.situations.reduce((n, x) => n + x.views, 0), all);
    assert.ok(res.situations.length < all);
    // The skip 1 -> 3 at 63 of X1a: four of its views saw it (the recorder's own and three made-up ones), once as a situation.
    const x = find(res, 'X1a', 63);
    assert.equal(x.views, 4);
    assert.equal(res.situations.filter(y => y.rec === 'X1a' && y.f === 1 && y.t === 3).length, 1);
    assert.deepEqual({...x, powerPct: null, aheadM: null}, {
        race: 'X1', view: 'X1a', rec: 'X1a', s: 63, f: 1, t: 3, kind: 'skip', way: 'signals', dist: 'next+1', cls: 'right', ref: 3, lad: 3,
        heldS: 30, backToOld: false, powerPct: null, aheadM: null, lagS: 3, traffic: false, draftW: 0, type: null, turnStart: null, views: 4});
    assert.equal(x.powerPct, 107);                                  // #3's 320 W over his 300 W
    assert.equal(x.aheadM, 4);                                      // 4 m ahead of #1 on the road
    // The same change second of the other recording is its own situation.
    assert.equal(find(res, 'X1b', 63).views, 4);
    // Only the three kinds: no 'self' change, no 'start'.
    assert.deepEqual([...new Set(res.situations.map(y => y.kind))].sort(), ['next', 'skip']);
    assert.deepEqual(tallyBy(res.tally, ['cls']), {right: 12, unjudged: 16});
    assert.deepEqual(tallyBy(res.tally, ['cls', 'dist']), {right: {'next+1': 2, next: 10}, unjudged: {next: 16}});
    assert.deepEqual(res.tally.right.skip, {signals: {'next+1': 2}});
    assert.equal(res.abreast, null);                                // the run has no change account (no tm)
    noLeak(res);
});

test('changeSituations: a change a few seconds apart in another view is the same situation only within its 5 s bucket', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-bucket-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    // X1a#1 sees the skip 1 -> 3 at 64 (the same bucket as 63: 12.8 and 12.6 round to 13) and X1a#3 at 66 (13.2: 13).
    // X1a#4 at 68 (13.6: 14) is another situation. Their old second is cleared.
    for (const [view, s] of [['X1a#1', 64], ['X1a#3', 66], ['X1a#4', 68]]) {
        setOutput(copy, view, 'x.chg', chg => {
            const c = chg[63];
            chg[63] = null;
            chg[s] = c;
        });
    }
    const res = sit(copy);
    const list = res.situations.filter(x => x.rec === 'X1a' && x.f === 1 && x.t === 3).map(x => [x.s, x.views]);
    assert.deepEqual(list, [[63, 3], [68, 1]]);
});

test('changeSituations: the races option takes the races named and refuses an unknown one', () => {
    assert.equal(sit(dataDir, {races: ['X1']}).views, 8);
    assert.throws(() => sit(dataDir, {races: ['X9']}), /no race X9/);
});

test('changeSituations: a recording that is excluded or only for the chaos check, and a stale view, are left out', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-left-'));
    made.push(copy);
    fs.cpSync(dataDir, copy, {recursive: true});
    const db = new DatabaseSync(path.join(copy, 'race-inputs.sqlite'));
    const race = JSON.parse(db.prepare('SELECT json FROM races WHERE key = ?').get('X1').json);
    race.recordings.find(r => r.view === 'X1b').chaosOnly = true;
    db.prepare('UPDATE races SET json = ? WHERE key = ?').run(JSON.stringify(race), 'X1');
    db.prepare('UPDATE views SET input_sha = ? WHERE id = ?').run('changed', 'X1a#1');
    db.close();
    const res = sit(copy);
    assert.equal(res.views, 3);
    assert.deepEqual(res.skipped.map(s => [s.view, s.why]),
                     [['X1a#1', 'stale'], ['X1b', 'chaos only'], ['X1b#1', 'chaos only'], ['X1b#2', 'chaos only'], ['X1b#4', 'chaos only']]);
    assert.ok(res.situations.every(x => x.rec === 'X1a'));
});


// ---- the hand-set copy

test('changeSituations: cls is the judging of changeFigures for every change, wrong, right and unjudged', () => {
    const res = sit(copyDir);
    const ref = at(copyDir, s => referenceOf(s.inputs, 'X1'));
    const judge = x => {
        const chg = new Array(ref.N).fill(null);
        chg[x.s] = {k: x.kind, v: x.way, f: x.f, t: x.t};
        const f = changeFigures(ref, {x: {chg}});
        return f.wrong ? 'wrong' : f.unjudged ? 'unjudged' : 'right';
    };
    for (const x of res.situations) {
        assert.equal(x.cls, judge(x), `${x.view} ${x.s} #${x.f} -> #${x.t}`);
    }
    assert.deepEqual(tallyBy(res.tally, ['cls']), {right: 11, wrong: 4, unjudged: 18});
    // The planted wrong skip: the reference's turn at 68 is #3's; the right 1 -> 3 is still seen by the other three views.
    const wrong = find(res, 'X1a', 63);
    assert.deepEqual([wrong.f, wrong.t, wrong.way, wrong.cls, wrong.ref, wrong.views, wrong.dist], [1, 4, 'fallback', 'wrong', 3, 1, 'back']);
    assert.equal(wrong.lagS, null);
    const right = res.situations.find(x => x.s === 63 && x.t === 3 && x.rec === 'X1a');
    assert.deepEqual([right.cls, right.views, right.dist, right.lagS], ['right', 3, 'next', 3]);   // #2 not present: #1 #3 #4
    // The back change at 40 (3 -> 2): #2's turn holds it, the line goes round.
    const back = find(res, 'X1a', 40);
    assert.deepEqual([back.kind, back.way, back.dist, back.cls, back.lagS, back.heldS], ['back', 'score', 'back', 'right', 10, 23]);
    // A climb makes the change at 123 unjudged in every view; the engine's change at 93 stays right.
    const climb = find(res, 'X1a', 123);
    assert.deepEqual([climb.cls, climb.ref, climb.lagS], ['unjudged', null, null]);
    assert.equal(find(res, 'X1a', 93).cls, 'right');
    noLeak(res, copyDir);
});

test('changeSituations: the figures of a wrong change and its type', () => {
    const res = sit(copyDir);
    // 3 -> 4 at 200: #3's turn runs on to 209; the engine goes back to #3 at 212, 12 s on (a blip, the way of 3 Dec: but
    // #4's real turn starts at 210, 10 s on: early).
    const early = find(res, 'X1a', 200);
    assert.deepEqual([early.cls, early.ref, early.lad, early.heldS, early.backToOld, early.type, early.turnStart],
                     ['wrong', 3, 3, 12, true, 'early', 210]);
    // 4 -> 3 at 212 and back to #4 at 213 (1 s): no turn of #3 follows, but the reference front still has him until 209.
    const followed = find(res, 'X1a', 212);
    assert.deepEqual([followed.cls, followed.ref, followed.heldS, followed.backToOld, followed.type, followed.turnStart],
                     ['wrong', 4, 1, true, 'interjection followed', null]);
    // 4 -> 2 at 88 and back to #4 at 93: #2 is not in front by the reference between 78 and 148, and has no turn there.
    const blip = find(res, 'X1a', 88);
    assert.deepEqual([blip.cls, blip.ref, blip.heldS, blip.backToOld, blip.type, blip.turnStart], ['wrong', 4, 5, true, 'blip without a reference front', null]);
    // The skip at 63: #4's real turn starts at 90, 27 s on (more than the early 25 s), the reference has him in front from 90.
    const skip = find(res, 'X1a', 63);
    assert.deepEqual([skip.type, skip.turnStart, skip.backToOld], ['early', 90, false]);
    // Only the wrong ones have a type.
    assert.ok(res.situations.every(x => (x.cls === 'wrong') === (x.type !== null)));
    // Traffic ahead or a draft over 30 W is its own type.
    const draft = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-draft-'));
    made.push(draft);
    fs.cpSync(copyDir, draft, {recursive: true});
    const ddb = new DatabaseSync(path.join(draft, 'race-positions.sqlite'));
    ddb.prepare('UPDATE rider_s SET draft = 40 WHERE recording = ? AND pos = 4 AND s BETWEEN 197 AND 200').run('X1a');
    ddb.close();
    const drafting = find(sit(draft), 'X1a', 200);
    assert.deepEqual([drafting.draftW, drafting.type], [40, 'traffic / drafting']);
    const traffic = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-traffic-'));
    made.push(traffic);
    fs.cpSync(copyDir, traffic, {recursive: true});
    setRef(traffic, ref => {
        ref.traffic = ref.traffic ?? new Array(ref.N).fill(null);
        ref.traffic[200] = {ahead: true, inLine: false};
    });
    assert.equal(find(sit(traffic), 'X1a', 200).type, 'traffic / drafting');
});

test('wrongType: the types from the reference front, the turns and what the engine did next', () => {
    const front = new Array(300).fill(0);
    const ref = {front, turns: [{who: 4, start: 100, end: 129}]};
    const r = {s: 90, t: 4, traffic: false, draftW: 0, backToOld: false, heldS: 40};
    assert.deepEqual(wrongType(r, ref), {type: 'early', turnStart: 100});                       // a turn of his 10 s on
    assert.deepEqual(wrongType({...r, s: 50}, ref), {type: 'early', turnStart: 100});            // 50 s on is still his turn: early too
    assert.equal(wrongType({...r, s: 30}, {...ref, turns: []}).type, 'other');
    assert.equal(wrongType({...r, traffic: true}, ref).type, 'traffic / drafting');
    assert.equal(wrongType({...r, draftW: 31}, ref).type, 'traffic / drafting');
    assert.equal(wrongType({...r, draftW: 30}, ref).type, 'early');
    // In front by the reference at 95 but his turn only at 100: within 3 s of it, early (it is the turn).
    front[95] = 4;
    assert.equal(wrongType(r, ref).type, 'early');
    // The same without a turn of his: an interjection, followed by going back or held.
    const noTurn = {front, turns: []};
    assert.equal(wrongType({...r, backToOld: true}, noTurn).type, 'interjection followed');
    assert.equal(wrongType(r, noTurn).type, 'interjection followed, then held');
    assert.equal(wrongType({...r, t: 3, backToOld: true, heldS: 30}, noTurn).type, 'blip without a reference front');
    assert.equal(wrongType({...r, t: 3, backToOld: true, heldS: 31}, noTurn).type, 'other');
});

test('changeSituations: the account\'s abreast stretches, each once, ended by a change within 2 s, and right or not', () => {
    const res = sit(copyDir);
    // 55..62 (8 s, the wrong change at 63), 85..92 (8 s, the right change at 93; X1a#3 saw it too: once), 150..155 (6 s,
    // none follows: the engine's change at 151 is of the kind 'self').
    assert.deepEqual(res.abreast, {stretches: 3, seconds: 22, ended: 2, endedRight: 1});
    // Without the stretch of X1a#3 nothing else changes.
    assert.equal(res.views, 8);
    // A view with the account's score but no tm (an older account) counts no stretch; a run with none at all is null.
    const noTm = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-notm-'));
    made.push(noTm);
    fs.cpSync(dataDir, noTm, {recursive: true});
    setOutput(noTm, 'X1a', 'x.sig', sig => {
        sig[60] = {p: 3, on: [], sc: 2, th: 10};
    });
    assert.equal(sit(noTm).abreast, null);
});


// ---- the commands

const lines = [];
const warns = [];
const cmd = async (...argv) => {
    lines.length = 0;
    warns.length = 0;
    const code = await ask(argv, {log: l => lines.push(l), warn: l => warns.push(l), engineDirOf});
    return {code, text: lines.join('\n'), err: warns.join('\n')};
};

test('ask changes: the tally of the situations by class against distance, kind and way', async () => {
    const r = await cmd('changes', '#1', '--data', copyDir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.text, /^run #1 v9\.9\.9\|change\.CHG_ON=0$/m);
    assert.match(r.text, /33 situations of 8 views/);
    assert.match(r.text, /^dist\s+next\s+next\+1\s+back\s+all$/m);
    assert.match(r.text, /^right\s+/m);
    assert.match(r.text, /^wrong\s+/m);
    assert.match(r.text, /abreast: 3 stretches, 22 s, 2 ended by a change, 1 of them right/);
    assert.match(r.text, /^way\s+signals\s+fallback\s+score\s+all$/m);
    noLeak(r.text, copyDir);
    const plain = await cmd('changes', '#1', '--data', dataDir);
    assert.match(plain.text, /abreast: – \(the run has no change account\)/);
    const json = await cmd('changes', '#1', '--data', dataDir, '--json');
    assert.deepEqual(Object.keys(JSON.parse(json.text)), ['run', 'situations', 'tally', 'abreast', 'views', 'skipped']);
    const one = await cmd('changes', '#1', '--races', 'X1', '--data', dataDir);
    assert.equal(one.code, 0);
    const bad = await cmd('changes', '#1', '--races', 'X9', '--data', dataDir);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /no race X9/);
    assert.equal((await cmd('changes', '--data', dataDir)).code, 2);
    assert.equal((await cmd('changes', '#7', '--data', dataDir)).code, 1);
});

test('ask wrong-changes: the page of the wrong situations by type, with links to the signals page', async () => {
    const out = path.join(copyDir, 'wrong.html');
    const r = await cmd('wrong-changes', '#1', '--out', out, '--data', copyDir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.text, /4 wrong situations \(4 views\) written to wrong\.html in the data folder/);
    const html = fs.readFileSync(out, 'utf8');
    assert.match(html, /<h2>early: 2 situations, 2 views<\/h2>/);
    assert.match(html, /<h2>interjection followed: 1 situations, 1 views<\/h2>/);
    assert.match(html, /<h2>blip without a reference front: 1 situations, 1 views<\/h2>/);
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1].replaceAll('&amp;', '&'));
    assert.deepEqual(hrefs.map(h => new URL(h).search.slice(1)).sort(), [
        'race=X1&view=X1a&a=%231&b=%231&side=B&from=170&to=230',
        'race=X1&view=X1a&a=%231&b=%231&side=B&from=182&to=242',
        'race=X1&view=X1a&a=%231&b=%231&side=B&from=58&to=118',
        'race=X1&view=X1a&a=%231&b=%231&side=B&from=33&to=93',
    ].sort());
    assert.ok(hrefs.every(h => h.startsWith('http://localhost:8799/e/signals?')));
    noLeak(html, copyDir);
    assert.ok(!/<script/i.test(html));
    // The same page from the unedited folder: no wrong change.
    const none = path.join(dataDir, 'none.html');
    assert.equal((await cmd('wrong-changes', '#1', '--out', none, '--data', dataDir)).code, 0);
    assert.match(fs.readFileSync(none, 'utf8'), /No wrong change/);
});

test('ask wrong-changes: a relative --out lands in the data folder, whatever the working folder', async () => {
    fs.mkdirSync(path.join(copyDir, 'change-score'), {recursive: true});
    const inCwd = path.resolve('change-score', 'rel.html');
    const before = fs.existsSync(inCwd);
    const r = await cmd('wrong-changes', '#1', '--out', 'change-score/rel.html', '--data', copyDir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.text, /written to change-score\/rel\.html in the data folder/);
    assert.match(fs.readFileSync(path.join(copyDir, 'change-score', 'rel.html'), 'utf8'), /<h2>early: 2 situations/);
    assert.equal(fs.existsSync(inCwd), before, 'nothing in the working folder');
    // Relative, but leading out of the data folder: refused, nothing written.
    const up = await cmd('wrong-changes', '#1', '--out', '../rel-out.html', '--data', copyDir);
    assert.equal(up.code, 1);
    assert.match(up.err, /--out must be inside the data folder/);
    assert.ok(!fs.existsSync(path.join(copyDir, '..', 'rel-out.html')));
});

test('ask wrong-changes: refuses an --out outside the data folder, a file that is no .html, a symbolic link', async () => {
    const outside = path.join(os.tmpdir(), `x-${process.pid}.html`);
    for (const out of ['/tmp/x.html', outside, path.join(copyDir, '..', 'x.html'), path.join(copyDir, 'nope', 'x.html')]) {
        const before = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
        const r = await cmd('wrong-changes', '#1', '--out', out, '--data', copyDir);
        assert.equal(r.code, 1, out);
        assert.match(r.err, /--out must be/);
        assert.equal(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null, before, `${out} was written`);
    }
    const races = fs.readFileSync(path.join(copyDir, 'races.json'), 'utf8');
    const r = await cmd('wrong-changes', '#1', '--out', path.join(copyDir, 'races.json'), '--data', copyDir);
    assert.equal(r.code, 1);
    assert.match(r.err, /\.html/);
    assert.equal(fs.readFileSync(path.join(copyDir, 'races.json'), 'utf8'), races);
    // A folder in the data folder that is a link out of it, and a link as the file itself.
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-changes-elsewhere-'));
    made.push(elsewhere);
    fs.symlinkSync(elsewhere, path.join(copyDir, 'away'));
    const viaDir = await cmd('wrong-changes', '#1', '--out', path.join(copyDir, 'away', 'x.html'), '--data', copyDir);
    assert.equal(viaDir.code, 1);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    fs.writeFileSync(path.join(elsewhere, 'target.html'), 'kept');
    fs.symlinkSync(path.join(elsewhere, 'target.html'), path.join(copyDir, 'link.html'));
    const viaFile = await cmd('wrong-changes', '#1', '--out', path.join(copyDir, 'link.html'), '--data', copyDir);
    assert.equal(viaFile.code, 1);
    assert.equal(fs.readFileSync(path.join(elsewhere, 'target.html'), 'utf8'), 'kept');
    // A link to a file that is not there yet: refused, and nothing is created outside.
    const dangling = path.join(elsewhere, 'new.html');
    fs.symlinkSync(dangling, path.join(copyDir, 'dangling.html'));
    const viaDangling = await cmd('wrong-changes', '#1', '--out', path.join(copyDir, 'dangling.html'), '--data', copyDir);
    assert.equal(viaDangling.code, 1);
    assert.match(viaDangling.err, /symbolic link/);
    assert.ok(!fs.existsSync(dangling), 'the dangling link was followed');
    assert.throws(() => pageTarget(path.join(copyDir, 'dangling.html'), copyDir), /symbolic link/);
    // No --out: a usage error.
    assert.equal((await cmd('wrong-changes', '#1', '--data', copyDir)).code, 2);
});

test('pageTarget, signalsLink and the page: a relative --out is against the data folder, the page escapes its text', () => {
    // A relative --out is taken from the data folder, not the working folder (ruling of 3 Dec 2026); the guard still holds.
    const real = fs.realpathSync(dataDir);
    assert.equal(pageTarget('x.html', dataDir), path.join(real, 'x.html'));
    assert.throws(() => pageTarget('../x.html', dataDir), /--out must be inside the data folder/);
    assert.throws(() => pageTarget('nope/x.html', dataDir), /existing folder inside the data folder/);
    assert.equal(pageTarget(path.join(dataDir, 'a.html'), dataDir), path.join(real, 'a.html'));
    assert.equal(signalsLink({race: 'X1', view: 'X1a#3', s: 10}, 4),
                 'http://localhost:8799/e/signals?race=X1&view=X1a%233&a=%234&b=%234&side=B&from=0&to=40');
    const html = wrongChangesPage([{race: 'X<1', view: 'v"', s: 5, f: 1, t: 2, kind: 'next', way: null, dist: 'next', cls: 'wrong', ref: 3,
                                    lad: null, heldS: 4, backToOld: true, powerPct: null, aheadM: null, views: 2, type: 'other'}],
                                  {runId: 1, identity: 'v<1>'});
    assert.ok(html.includes('X&lt;1') && html.includes('v&lt;1&gt;') && !html.includes('X<1'));
    assert.ok(html.includes('4 s ↩') && html.includes('#3') && html.includes('<td>–</td>'));
});
