// Run with: node --test tests/analyser-refs.test.mjs
// The analyser's reference runs, cleanup and add-race (tools/analyser/refs.mjs and the commands refs, cleanup and
// add-race of ask.mjs): a temp git repo with the tags v0.2.13, v0.2.20, v0.3.0, v0.3.1, the branches next and trial and a
// commit no branch holds; run rows inserted directly (with the `created` of the test); never the real repo or data folder.
// node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {referenceList, cleanupList, cleanup, addRace, CLEANUP_DAYS} from '../tools/analyser/refs.mjs';
import {run} from '../tools/analyser/ask.mjs';
import {openRuns, runIdentity} from '../tools/analyser/runs.mjs';
import {importAll, openInputs, listViews} from '../tools/analyser/inputs.mjs';
import {makeDataDir, REC_A} from './fixtures/analyser/data.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;
const DAY = 24 * 3600 * 1000;
const NOW = Date.now();

const made = [];
const tmp = prefix => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(dir);
    return dir;
};
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
                                           {encoding: 'utf8'}).trim();

// Five commits on next: a (v0.2.13), b (v0.2.20), c (v0.3.0), d (v0.3.1), e (next's head); the branch trial one commit
// further than e; `lost`, a commit on top of e that no branch holds.
function makeRepo() {
    const dir = tmp('analyser-refs-repo-');
    git(dir, 'init', '-q', '-b', 'next');
    const sha = {};
    for (const [name, tag] of [['a', 'v0.2.13'], ['b', 'v0.2.20'], ['c', 'v0.3.0'], ['d', 'v0.3.1'], ['e', null]]) {
        fs.writeFileSync(path.join(dir, `${name}.txt`), `${name}\n`);
        git(dir, 'add', '.');
        git(dir, 'commit', '-q', '-m', name);
        if (tag) {
            git(dir, 'tag', tag);
        }
        sha[name] = git(dir, 'rev-parse', 'HEAD');
    }
    git(dir, 'checkout', '-q', '-b', 'trial');
    fs.writeFileSync(path.join(dir, 't.txt'), 't\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'trial');
    sha.trial = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', 'next');
    sha.lost = git(dir, 'commit-tree', `${sha.e}^{tree}`, '-p', sha.e, '-m', 'lost');
    return {dir, sha, hex: Object.fromEntries(Object.entries(sha).map(([k, v]) => [k, v.slice(0, 12)]))};
}

// A data folder with no races and one named reference.
function makeDataFolder(references) {
    const dir = tmp('analyser-refs-data-');
    fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify({races: [], references}, null, 2));
    return dir;
}

function insertRun(db, {identity, engine = identity.split('|')[0], commit = null, days, runner = 'r1'}) {
    const created = new Date(NOW - days * DAY).toISOString();
    const id = Number(db.prepare(`INSERT INTO runs (identity, runner, inputs, engine, commit_sha, params, modes, created, note, tuned_on, status)
                                  VALUES (?, ?, '1.1', ?, ?, '{}', '{}', ?, NULL, '[]', 'done')`)
        .run(identity, runner, engine, commit, created).lastInsertRowid);
    db.prepare('INSERT INTO outputs VALUES (?, ?, ?, ?)').run(id, 'X1a', 'pul', Buffer.from('x'));
    db.prepare('INSERT INTO figures VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'X1a', 'X1', '{}', '[]', 'sha', 'sha');
    return id;
}

const PINNED = 'v0.3.1|gaps.GAP_ON_M=9';
const repo = makeRepo();


test('referenceList: v0.2.13, next head and named runs; no other release (user, 4 Dec 2026)', () => {
    const dataDir = makeDataFolder([{name: 'pinned', run: PINNED}]);
    const list = referenceList({dataDir, repo: repo.dir});
    assert.deepEqual(list.map(r => r.identity), ['v0.2.13', repo.hex.e, PINNED]);
    assert.deepEqual(list.map(r => r.why), ['release', 'next head', 'named pinned']);
    assert.ok(!list.some(r => ['v0.2.20', 'v0.3.0', 'v0.3.1'].includes(r.identity)));
    assert.equal(CLEANUP_DAYS, 14);
});


test('referenceList: tags are not listed, a named #id and next, a data folder without races.json', () => {
    const r2 = makeRepo();
    git(r2.dir, 'tag', 'v0.3.10', r2.sha.e);
    git(r2.dir, 'tag', 'v0.3.9', r2.sha.d);
    git(r2.dir, 'tag', 'v0.4.0', r2.sha.e);
    const dataDir = tmp('analyser-refs-data-');
    assert.deepEqual(referenceList({dataDir, repo: r2.dir}).map(r => r.identity), ['v0.2.13', r2.hex.e]);
    // A named reference by #id is the identity of that run; `next` is next's head again (listed once).
    fs.writeFileSync(path.join(dataDir, 'races.json'), JSON.stringify({races: [], references: [
        {name: 'by-id', run: '#1'}, {name: 'head', run: 'next'}, {name: 'canon', run: 'v0.3.1|gaps.GAP_ON_M=9.0'}]}));
    const db = openRuns(dataDir, {write: true});
    insertRun(db, {identity: 'v0.3.0|line.LINE_ON_M=8', days: 1});
    db.close();
    const list = referenceList({dataDir, repo: r2.dir});
    assert.deepEqual(list.map(r => [r.identity, r.why]).slice(2),
                     [['v0.3.0|line.LINE_ON_M=8', 'named by-id'], ['v0.3.1|gaps.GAP_ON_M=9', 'named canon']]);
    // A name that is neither: an error naming it.
    fs.writeFileSync(path.join(dataDir, 'races.json'), JSON.stringify({races: [], references: [{name: 'bad', run: 'nonsense'}]}));
    assert.throws(() => referenceList({dataDir, repo: r2.dir}), /bad/);
});


test('cleanupList: age, merged, deleted, releases not kept, older runs of a reference', () => {
    const dataDir = makeDataFolder([{name: 'pinned', run: PINNED}]);
    const db = openRuns(dataDir, {write: true});
    const {hex, sha} = repo;
    const ids = {
        fresh: insertRun(db, {identity: hex.trial, commit: sha.trial, days: 3}),
        old: insertRun(db, {identity: `${hex.trial}|gaps.GAP_ON_M=3`, commit: sha.trial, days: 20}),
        merged: insertRun(db, {identity: hex.b, commit: sha.b, days: 1}),
        deleted: insertRun(db, {identity: hex.lost, commit: sha.lost, days: 1}),
        // A merged commit that is old: the age is the first reason.
        mergedOld: insertRun(db, {identity: `${hex.c}|gaps.GAP_ON_M=1`, commit: sha.c, days: 30}),
        release: insertRun(db, {identity: 'v0.3.0', days: 100}),
        releaseTrial: insertRun(db, {identity: 'v0.3.1|gaps.GAP_ON_M=2', days: 100}),
        // A tag run stores the tag's commit (runs.mjs): one next contains, so only the age-only rule for tags keeps it.
        freshTag: insertRun(db, {identity: 'v0.2.20|gaps.GAP_ON_M=2', commit: sha.b, days: 5}),
        head: insertRun(db, {identity: hex.e, commit: sha.e, days: 100}),
        headTrial: insertRun(db, {identity: `${hex.e}|gaps.GAP_ON_M=4`, commit: sha.e, days: 1}),
        named: insertRun(db, {identity: PINNED, days: 100, runner: 'r0'}),
        // A release that is no reference: goes at once (bare tag), also when fresh; with settings only by age.
        freshRelease: insertRun(db, {identity: 'v0.3.1', days: 1}),
        // v0.2.13 twice and the named one again (an older runner, then today's): the older run of each goes.
        firstOld: insertRun(db, {identity: 'v0.2.13', days: 50, runner: 'r0'}),
        firstNew: insertRun(db, {identity: 'v0.2.13', days: 1}),
        namedNew: insertRun(db, {identity: PINNED, days: 1}),
        // A commit engine without commit_sha (made through engineDirOf in tests): judged by age only.
        noCommit: insertRun(db, {identity: `${hex.d}|gaps.GAP_ON_M=5`, days: 1}),
    };
    const list = cleanupList(db, {dataDir, repo: repo.dir, now: NOW});
    db.close();
    assert.deepEqual(list.map(r => [r.id, r.reason]), [
        [ids.old, 'older than 14 days'],
        [ids.merged, 'merged into next'],
        [ids.deleted, 'branch deleted'],
        [ids.mergedOld, 'older than 14 days'],
        [ids.release, 'older than 14 days'],
        [ids.releaseTrial, 'older than 14 days'],
        [ids.named, `superseded by #${ids.namedNew}`],
        [ids.freshRelease, 'release not kept'],
        [ids.firstOld, `superseded by #${ids.firstNew}`],
    ]);
    assert.equal(list[0].identity, `${hex.trial}|gaps.GAP_ON_M=3`);
});


test('cleanup: deletes rows and unused engine folders only', () => {
    const dataDir = makeDataFolder([]);
    const db = openRuns(dataDir, {write: true});
    const {hex, sha} = repo;
    const gone = insertRun(db, {identity: hex.lost, commit: sha.lost, days: 1});
    const goneOld = insertRun(db, {identity: `${hex.trial}|gaps.GAP_ON_M=3`, commit: sha.trial, days: 40});
    const keep = insertRun(db, {identity: hex.trial, commit: sha.trial, days: 1});
    const keepRelease = insertRun(db, {identity: 'v0.2.13', days: 100});
    const engines = path.join(dataDir, 'engines');
    const folder = name => {
        fs.mkdirSync(path.join(engines, name), {recursive: true});
        fs.writeFileSync(path.join(engines, name, 'x.mjs'), 'x\n');
    };
    for (const name of [hex.lost, 'v0.2.13', 'next-2c264cc', hex.trial, hex.e, 'abcdef012345', '.tmp-old-1', '.tmp-fresh-2', 'notes']) {
        folder(name);
    }
    fs.writeFileSync(path.join(engines, 'stray.txt'), 'file\n');
    fs.utimesSync(path.join(engines, '.tmp-old-1'), new Date(NOW - 2 * 3600 * 1000), new Date(NOW - 2 * 3600 * 1000));
    const list = cleanupList(db, {dataDir, repo: repo.dir, now: NOW});
    assert.deepEqual(list.map(r => r.id), [gone, goneOld]);
    const res = cleanup(db, list, {dataDir, repo: repo.dir, now: NOW});
    const count = (table, id) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'runs' ? 'id' : 'run'} = ?`).get(id).n;
    for (const id of [gone, goneOld]) {
        assert.deepEqual(['runs', 'outputs', 'figures'].map(t => count(t, id)), [0, 0, 0]);
    }
    for (const id of [keep, keepRelease]) {
        assert.deepEqual(['runs', 'outputs', 'figures'].map(t => count(t, id)), [1, 1, 1]);
    }
    db.close();
    // The engine of a deleted run, an engine nobody uses and an old leftover temp folder go; the release's folder, the
    // reference engine (next's head, no run), the trial's (a run left), a fresh temp folder and other names stay.
    assert.deepEqual(fs.readdirSync(engines).sort(), ['.tmp-fresh-2', 'next-2c264cc', 'notes', 'stray.txt', 'v0.2.13', hex.e, hex.trial].sort());
    assert.deepEqual(res, {runs: 2, engines: 3});
});


test('ask cleanup without --yes deletes nothing, with --yes deletes', async () => {
    const dataDir = makeDataFolder([]);
    const db = openRuns(dataDir, {write: true});
    const {hex, sha} = repo;
    insertRun(db, {identity: hex.lost, commit: sha.lost, days: 1});
    db.close();
    fs.mkdirSync(path.join(dataDir, 'engines', hex.lost), {recursive: true});
    const ask = async argv => {
        const out = [];
        const err = [];
        const code = await run([...argv, '--data', dataDir], {log: l => out.push(String(l)), warn: l => err.push(String(l)), repo: repo.dir});
        return {code, out: out.join('\n'), err: err.join('\n')};
    };
    const runs = () => {
        const d = openRuns(dataDir);
        try {
            return d.prepare('SELECT COUNT(*) AS n FROM runs').get().n;
        } finally {
            d.close();
        }
    };
    const dry = await ask(['cleanup']);
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.out, /branch deleted/);
    assert.match(dry.out, /--yes/);
    assert.equal(runs(), 1);
    assert.ok(fs.existsSync(path.join(dataDir, 'engines', hex.lost)));
    const json = await ask(['cleanup', '--json']);
    assert.deepEqual(JSON.parse(json.out).map(r => r.reason), ['branch deleted']);
    assert.equal(runs(), 1);
    const yes = await ask(['cleanup', '--yes']);
    assert.equal(yes.code, 0, yes.err);
    assert.match(yes.out, /1 run/);
    assert.equal(runs(), 0);
    assert.ok(!fs.existsSync(path.join(dataDir, 'engines', hex.lost)));
    // Nothing to delete: still fine.
    assert.equal((await ask(['cleanup', '--yes'])).code, 0);
    // A usage error: --yes belongs to cleanup only.
    assert.equal((await ask(['runs', '--yes'])).code, 2);
});


// The data folder of the refs tests: race X1 of the fixture, the repo's tags and next, runs made through engineDirOf.
const fx = makeDataDir();
made.push(fx.dir);

async function ask(argv, dir = fx.dir) {
    const out = [];
    const err = [];
    const code = await run([...argv, '--data', dir], {log: l => out.push(String(l)), warn: l => err.push(String(l)), engineDirOf, repo: repo.dir});
    return {code, out: out.join('\n'), err: err.join('\n'), json: () => JSON.parse(out.join('\n'))};
}

test('ask refs: missing, present, stale; without --dry it runs the missing and stale ones', async () => {
    importAll({dataDir: fx.dir});
    const dry = await ask(['refs', '--dry', '--json']);
    assert.equal(dry.code, 0, dry.err);
    assert.deepEqual(dry.json().map(r => [r.identity, r.state]), [['v0.2.13', 'missing'], [repo.hex.e, 'missing']]);
    // One release with only one of the two counted views: stale (a counted view is missing).
    await runIdentity('v0.2.13', {dataDir: fx.dir, engineDirOf, views: ['X1a']});
    const first = await ask(['refs', '--dry']);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /v0\.2\.13 +release +stale/);
    assert.match(first.out, new RegExp(`${repo.hex.e} +next head +missing`));
    // Without --dry: both run (the stale one only for its missing view).
    const real = await ask(['refs', '--json']);
    assert.equal(real.code, 0, real.err);
    const rows = real.json();
    assert.deepEqual(rows.map(r => r.state), ['stale', 'missing']);
    assert.deepEqual(rows[0].run.ran, ['X1b']);
    assert.ok(rows.slice(1).every(r => r.run.ran.length === 2 && r.run.skipped === false));
    const again = await ask(['refs', '--dry', '--json']);
    assert.deepEqual(again.json().map(r => r.state), ['present', 'present']);
    // A run of another runner is stale, and a new one of today's runner is made for it.
    const db = openRuns(fx.dir, {write: true});
    db.prepare('UPDATE runs SET runner = ? WHERE identity = ?').run('oldrunner', repo.hex.e);
    db.close();
    assert.deepEqual((await ask(['refs', '--dry', '--json'])).json().map(r => r.state), ['present', 'stale']);
    const fixed = await ask(['refs']);
    assert.equal(fixed.code, 0, fixed.err);
    assert.match(fixed.out, new RegExp(`${repo.hex.e} +next head +stale`));
    assert.deepEqual((await ask(['refs', '--dry', '--json'])).json().map(r => r.state), ['present', 'present']);
    const check = openRuns(fx.dir);
    assert.equal(check.prepare('SELECT COUNT(*) AS n FROM runs WHERE identity = ?').get(repo.hex.e).n, 2);
    check.close();
});


// races.json forms and the way addRace writes them.
const fixtureInputs = d => ({recordings: [d.files.a, d.files.b], plans: [{sig: 'P1TEST', file: d.files.plan}]});

test('addRace: appends one entry and keeps the form', () => {
    const d = makeDataDir();
    made.push(d.dir);
    const before = fs.readFileSync(path.join(d.dir, 'races.json'), 'utf8');
    const race = addRace({dataDir: d.dir, key: 'X2', ...fixtureInputs(d)});
    assert.equal(race.key, 'X2');
    const text = fs.readFileSync(path.join(d.dir, 'races.json'), 'utf8');
    const parsed = JSON.parse(text);
    assert.deepEqual(parsed.map(r => r.key), ['X1', 'X2']);
    assert.deepEqual(Object.keys(parsed[1]), ['key', 'recordings', 'reference', 'plans', 'role', 'train']);
    assert.equal(parsed[1].role, '');
    assert.equal(parsed[1].train, false);
    assert.deepEqual(parsed[1].recordings, [d.files.a, d.files.b]);
    assert.equal(parsed[1].reference, path.join(d.dir, 'X2', 'reference', 'reference.json'));
    assert.deepEqual(parsed[1].plans, {P1TEST: d.files.plan});
    assert.ok(fs.existsSync(parsed[1].reference));
    assert.ok(fs.existsSync(path.join(d.dir, 'X2', 'reference', 'reference.md')));
    // The form of the file: an array, 2 spaces, no trailing newline (as before); X1 untouched.
    assert.ok(text.startsWith('[\n  {\n    "key": "X1"'));
    assert.ok(!text.endsWith('\n'));
    assert.deepEqual(parsed[0], JSON.parse(before)[0]);
    // The backup holds the file as it was.
    const baks = fs.readdirSync(d.dir).filter(f => /^races\.json\.bak-\d{8}-\d{6}$/.test(f));
    assert.equal(baks.length, 1);
    assert.equal(fs.readFileSync(path.join(d.dir, baks[0]), 'utf8'), before);
    // The input store lists the new race's views.
    const inputs = openInputs(d.dir);
    const views = listViews(inputs, {race: 'X2'});
    inputs.close();
    assert.equal(views.length, 8);
    assert.ok(views.some(v => v.id === 'X2a') && views.some(v => v.id === 'X2b'));
    // The same key again: an error, the file and the folder of backups unchanged.
    assert.throws(() => addRace({dataDir: d.dir, key: 'X2', ...fixtureInputs(d)}), /X2.*already/);
    assert.equal(fs.readFileSync(path.join(d.dir, 'races.json'), 'utf8'), text);
    assert.equal(fs.readdirSync(d.dir).filter(f => f.includes('.bak-')).length, 1);
});


test('addRace: the {races, references} form, 4 spaces, the trailing newline, a route', () => {
    const d = makeDataDir();
    made.push(d.dir);
    const file = path.join(d.dir, 'races.json');
    const form = {races: JSON.parse(fs.readFileSync(file, 'utf8')), references: [{name: 'base', run: 'v0.2.13'}]};
    fs.writeFileSync(file, `${JSON.stringify(form, null, 4)}\n`);
    const route = path.join(d.dir, 'route.json');
    fs.writeFileSync(route, JSON.stringify({points: []}));
    addRace({dataDir: d.dir, key: 'X3', ...fixtureInputs(d), route});
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.endsWith('}\n') && !text.endsWith('\n\n'));
    assert.ok(text.startsWith('{\n    "races": [\n        {'));
    const parsed = JSON.parse(text);
    assert.deepEqual(parsed.references, [{name: 'base', run: 'v0.2.13'}]);
    assert.deepEqual(parsed.races.map(r => r.key), ['X1', 'X3']);
    assert.equal(parsed.races[1].route, route);
    assert.deepEqual(Object.keys(parsed.races[1]), ['key', 'recordings', 'reference', 'plans', 'route', 'role', 'train']);
    // A file with no indented line: one space.
    fs.writeFileSync(file, '[]');
    addRace({dataDir: d.dir, key: 'X4', ...fixtureInputs(d)});
    assert.ok(fs.readFileSync(file, 'utf8').startsWith('[\n {\n  "key": "X4"'));
});


test('addRace: refuses a bad key and files that are not there, naming the recording by index, never by path', () => {
    const d = makeDataDir();
    made.push(d.dir);
    const file = path.join(d.dir, 'races.json');
    const before = fs.readFileSync(file, 'utf8');
    const secret = path.join(d.dir, 'paceline-testers-1-Secret_Name.jsonl');
    for (const bad of ['', '../x', 'a/b', 'X 2', 'X#1']) {
        assert.throws(() => addRace({dataDir: d.dir, key: bad, ...fixtureInputs(d)}), /key/);
    }
    const attempts = [
        {recordings: [d.files.a, secret], plans: fixtureInputs(d).plans},
        {recordings: [], plans: fixtureInputs(d).plans},
        {recordings: [d.files.a, d.files.b], plans: [{sig: 'P1TEST', file: `${secret}.plan`}]},
        {recordings: [d.files.a, d.files.b], plans: fixtureInputs(d).plans, route: `${secret}.route`},
    ];
    for (const a of attempts) {
        let message = null;
        try {
            addRace({dataDir: d.dir, key: 'X2', ...a});
        } catch (e) {
            message = e.message;
        }
        assert.ok(message, 'should throw');
        assert.ok(!message.includes('Secret_Name') && !message.includes(d.dir), message);
    }
    assert.match((() => { try { addRace({dataDir: d.dir, key: 'X2', ...attempts[0]}); } catch (e) { return e.message; } })(), /recording 1/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(d.dir, 'X2')));
    // A file race-ref cannot read: its error is shortened, without the file's name or path.
    const junk = path.join(d.dir, 'paceline-testers-2-Junk_Name.jsonl');
    fs.writeFileSync(junk, 'this is not a recording\n');
    let message = null;
    try {
        addRace({dataDir: d.dir, key: 'X2', recordings: [junk], plans: fixtureInputs(d).plans});
    } catch (e) {
        message = e.message;
    }
    assert.ok(message && message.includes('X2'), message);
    assert.ok(!message.includes('Junk_Name') && !message.includes(d.dir), message);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
});


test('addRace: a key equal ignoring case, or a reference folder in use, is refused and nothing is written', () => {
    const d = makeDataDir();
    made.push(d.dir);
    const file = path.join(d.dir, 'races.json');
    const before = fs.readFileSync(file, 'utf8');
    const refFile = d.files.reference;
    const refBytes = fs.readFileSync(refFile);
    const snapshot = () => [fs.readFileSync(file, 'utf8'), fs.readdirSync(d.dir).sort().join(), fs.readFileSync(refFile).toString('hex')];
    const expected = snapshot();
    assert.throws(() => addRace({dataDir: d.dir, key: 'x1', ...fixtureInputs(d)}), /x1.*already exists/);
    // A key equal to another race's view id (X1 has two recordings: X1a and X1b), with one recording: its view is X1b.
    assert.throws(() => addRace({dataDir: d.dir, key: 'X1b', ...fixtureInputs(d), recordings: [d.files.a]}), /races X1 and X1b.*view X1b/);
    assert.ok(!fs.existsSync(path.join(d.dir, 'X1b')), 'no reference built');
    assert.deepEqual(snapshot(), expected);
    // The folder of an existing reference on disk, under a key no race has.
    fs.mkdirSync(path.join(d.dir, 'Y9', 'reference'), {recursive: true});
    fs.writeFileSync(path.join(d.dir, 'Y9', 'reference', 'reference.json'), 'sentinel');
    fs.writeFileSync(path.join(d.dir, 'Y9', 'reference', 'keep.txt'), 'kept');
    const afterY9 = snapshot();
    for (const key of ['Y9', 'y9']) {
        assert.throws(() => addRace({dataDir: d.dir, key, ...fixtureInputs(d)}), /reference folder.*in use/);
    }
    assert.equal(fs.readFileSync(path.join(d.dir, 'Y9', 'reference', 'reference.json'), 'utf8'), 'sentinel');
    assert.equal(fs.readdirSync(path.join(d.dir, 'Y9', 'reference')).length, 2);
    // A race whose reference file is configured in that folder, though nothing is on disk yet.
    const data = JSON.parse(before);
    data.push({key: 'Q1', recordings: ['X1/b.jsonl.gz'], reference: 'Z1/reference/reference.json'});
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    const withQ1 = fs.readFileSync(file, 'utf8');
    assert.throws(() => addRace({dataDir: d.dir, key: 'Z1', ...fixtureInputs(d)}), /reference folder.*in use/);
    assert.ok(!fs.existsSync(path.join(d.dir, 'Z1')));
    assert.equal(fs.readFileSync(file, 'utf8'), withQ1);
    // Nothing was written by any refusal: races.json, backups, X1's reference.
    assert.equal(fs.readdirSync(d.dir).filter(f => f.includes('.bak-')).length, 0);
    assert.deepEqual(fs.readFileSync(refFile), refBytes);
    assert.equal(snapshot()[2], expected[2]);
    assert.equal(afterY9[0], expected[0]);
});


test('addRace: a failing import leaves the new entry and says so', () => {
    const d = makeDataDir();
    made.push(d.dir);
    const bad = path.join(d.dir, 'paceline-route-Bad_Name.json');
    fs.writeFileSync(bad, 'not json');
    let message = null;
    try {
        addRace({dataDir: d.dir, key: 'X5', ...fixtureInputs(d), route: bad});
    } catch (e) {
        message = e.message;
    }
    assert.match(message, /X5.*added to races\.json/);
    assert.ok(!message.includes('Bad_Name') && !message.includes(d.dir), message);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d.dir, 'races.json'), 'utf8')).map(r => r.key), ['X1', 'X5']);
});


test('ask add-race: through the command line, no path in any output', async () => {
    const d = makeDataDir();
    made.push(d.dir);
    const go = async argv => {
        const out = [];
        const err = [];
        const code = await run([...argv, '--data', d.dir], {log: l => out.push(String(l)), warn: l => err.push(String(l)), repo: repo.dir});
        return {code, out: out.join('\n'), err: err.join('\n')};
    };
    const base = ['add-race', '--key', 'X6', '--recordings', d.files.a, d.files.b, '--plans', `P1TEST=${d.files.plan}`];
    const r = await go([...base, '--json']);
    assert.equal(r.code, 0, r.err);
    const json = JSON.parse(r.out);
    assert.equal(json.key, 'X6');
    assert.equal(json.recordings, 2);
    assert.deepEqual(json.imported, {races: 2, recordings: 4, views: 16});
    for (const text of [r.out, r.err]) {
        assert.ok(!text.includes(REC_A) && !text.includes(d.dir) && !text.includes('Bert'), text);
    }
    const again = await go(base);
    assert.equal(again.code, 1);
    assert.match(again.err, /X6.*already/);
    assert.ok(!again.err.includes(REC_A) && !again.err.includes(d.dir), again.err);
    // Usage: --key, --recordings and --plans are needed; a plan is SIG=file.
    for (const argv of [['add-race', '--recordings', d.files.a, '--plans', `P1TEST=${d.files.plan}`],
                        ['add-race', '--key', 'X7', '--plans', `P1TEST=${d.files.plan}`],
                        ['add-race', '--key', 'X7', '--recordings', d.files.a],
                        ['add-race', '--key', 'X7', '--recordings', d.files.a, '--plans', 'nofile']]) {
        const u = await go(argv);
        assert.equal(u.code, 2, u.err);
        assert.ok(!u.err.includes(d.dir), u.err);
    }
    const text = await go(['add-race', '--key', 'X8', '--recordings', d.files.a, '--recordings', d.files.b, '--plans', `P1TEST=${d.files.plan}`]);
    assert.equal(text.code, 0, text.err);
    assert.match(text.out, /X8/);
    assert.ok(!text.out.includes(REC_A) && !text.out.includes(d.dir), text.out);
});
