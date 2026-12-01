// Run with: node --test tests/analyser-inputs.test.mjs
// The analyser's input store (tools/analyser/inputs.mjs): importAll over a made-up data folder, the
// two sqlite files, and loadView. node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {IMPORT_VERSION, inputsVersion, INPUTS_FILE, POSITIONS_FILE, importAll, openInputs, listViews, loadView, shortReason,
        viewFingerprint} from '../tools/analyser/inputs.mjs';
import {VIEW_VERSION, toText} from '../tools/analyser/views.mjs';
import {analyse} from '../tools/ride-report/analyse.mjs';
import {parseRecording} from '../tools/ride-report/load.mjs';
import {readRecording} from '../tools/ride-report/report.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import {IDS} from './fixtures/ride-report/make.mjs';

// Runs fn(d) on a fresh data folder and removes it again.
function withData(fn, opts) {
    const d = makeDataDir(opts);
    try {
        return fn(d);
    } finally {
        d.cleanup();
    }
}

// Plan positions of the made-up plan P1TEST (the reference's plan): alma 1, bert 2, cleo 3, dora 4.
const VIEW_IDS = ['X1a', 'X1b', 'X1a#1', 'X1a#3', 'X1a#4', 'X1b#1', 'X1b#2', 'X1b#4'];
const sorted = a => [...a].sort();

function query(file, sql, ...args) {
    const db = new DatabaseSync(file, {readOnly: true});
    try {
        return db.prepare(sql).all(...args);
    } finally {
        db.close();
    }
}


test('versions and file names', () => {
    assert.equal(IMPORT_VERSION, 2);
    assert.equal(inputsVersion(), `2.${VIEW_VERSION}`);
    assert.equal(INPUTS_FILE, 'race-inputs.sqlite');
    assert.equal(POSITIONS_FILE, 'race-positions.sqlite');
});


test('importAll: counts', () => withData(({dir, files}) => {
    const r = importAll({dataDir: dir});
    // Two recorder views plus a made-up one for each of the other three plan riders, per recording.
    assert.deepEqual(r, {races: 1, recordings: 2, views: 8});
    assert.deepEqual(sorted(fs.readdirSync(dir).filter(f => f.endsWith('.sqlite'))), [INPUTS_FILE, POSITIONS_FILE]);
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp-')), [], 'no temp files left');
    const db = openInputs(dir);
    try {
        assert.deepEqual(sorted(listViews(db).map(v => v.id)), sorted(VIEW_IDS));
        assert.deepEqual(listViews(db, {race: 'nope'}), []);
        assert.equal(listViews(db, {race: 'X1'}).length, 8);
        const byId = Object.fromEntries(listViews(db).map(v => [v.id, v]));
        assert.equal(byId.X1a.pos, 2, 'Bert recorded a');
        assert.equal(byId.X1b.pos, 3, 'Cleo recorded b');
        assert.equal(byId['X1a#4'].pos, 4);
        assert.equal(byId['X1a#4'].race, 'X1');
        assert.equal(byId['X1a#4'].recording, 'X1a');
        assert.ok(byId['X1a#4'].covS > 400, 'Dora is in the data all race long');
        assert.ok(byId.X1a.covS > 400);
        assert.deepEqual(db.prepare('SELECT k, v FROM meta ORDER BY k').all().map(x => [x.k, x.v]),
            [['import_version', '2'], ['view_version', String(VIEW_VERSION)]]);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recordings').get().n, 2);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM proposals').get().n, 0);
        assert.deepEqual(db.prepare('SELECT pos, rider FROM plan_pos ORDER BY pos').all().map(x => [x.pos, x.rider]),
            [[1, IDS.alma], [2, IDS.bert], [3, IDS.cleo], [4, IDS.dora]], 'the bench rider has no position');
        const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get('X1a');
        assert.match(rec.sha256, /^[0-9a-f]{64}$/);
        assert.equal(rec.n_ticks, parseRecording(readRecording(files.a)).ticks.length);
        assert.deepEqual(db.prepare('SELECT sig FROM plans').all().map(x => x.sig), ['P1TEST']);
        assert.match(db.prepare('SELECT sha256 FROM refs').get().sha256, /^[0-9a-f]{64}$/);
    } finally {
        db.close();
    }
}));


test('importAll: the positions file has its own views table and one row per plan rider and second', () => withData(({dir, files}) => {
    importAll({dataDir: dir});
    const pf = path.join(dir, POSITIONS_FILE);
    const views = query(pf, 'SELECT id, race, recording, pos, made, cov_s, validated FROM views ORDER BY id');
    assert.deepEqual(views.map(v => v.id), sorted(VIEW_IDS));
    assert.deepEqual(views.filter(v => v.made === 0).map(v => v.id), ['X1a', 'X1b']);
    assert.ok(views.every(v => v.validated === 0));
    // rider_s: the second's last tick; per plan rider (4 of the 5 rows: the bench rider is no plan rider).
    const ref = JSON.parse(fs.readFileSync(files.reference, 'utf8'));
    const ticks = parseRecording(readRecording(files.a)).ticks;
    const s = 100;
    const tick = ticks.filter(t => Math.round((t.ts - ref.t0) / 1000) === s).at(-1);
    const rows = query(pf, 'SELECT * FROM rider_s WHERE race = ? AND recording = ? AND s = ? ORDER BY pos', 'X1', 'X1a', s);
    assert.deepEqual(rows.map(r => r.pos), [1, 2, 3, 4]);
    const ids = [IDS.alma, IDS.bert, IDS.cleo, IDS.dora];
    rows.forEach((r, i) => {
        const src = tick.riders.find(x => x.id === ids[i]);
        assert.deepEqual({power: r.power, draft: r.draft, speed: r.speed, gap_m: r.gap_m, event_m: r.event_m, grade: r.grade, altitude: r.altitude},
            {power: src.power, draft: src.draft, speed: src.speed, gap_m: src.gapDistance, event_m: src.eventDistance, grade: src.grade, altitude: src.altitude});
    });
    assert.equal(rows[1].gap_m, 0, 'the recorder is 0 m from himself');
    assert.notEqual(rows[0].gap_m, 0, 'recorder-relative, as recorded');
    // Only seconds of the reference: 0 .. N - 1, every one of the recording's ticks in them.
    const range = query(pf, 'SELECT MIN(s) AS lo, MAX(s) AS hi, COUNT(DISTINCT s) AS n FROM rider_s WHERE recording = ?', 'X1a')[0];
    assert.equal(range.lo, 0);
    assert.equal(range.hi, ref.N - 1);
    assert.equal(range.n, ref.N);
    // rider_s is per recording, not per view.
    assert.deepEqual(query(pf, 'SELECT DISTINCT recording FROM rider_s ORDER BY recording').map(r => r.recording), ['X1a', 'X1b']);
}));


test('importAll: rider_s puts a tick in its rounded second, as the runner does', () => withData(({dir, files}) => {
    // Bert's ticks moved 600 ms later: a tick at t0 + 100.6 s is second 101 (rounded), not 100 (cut off).
    const ref = JSON.parse(fs.readFileSync(files.reference, 'utf8'));
    const rec = parseRecording(readRecording(files.a));
    const ticks = rec.ticks.map(t => ({...t, ts: t.ts + 600}));
    fs.writeFileSync(files.a, toText({head: rec.head, ticks}));
    importAll({dataDir: dir});
    const pf = path.join(dir, POSITIONS_FILE);
    const metresAt = s => query(pf, 'SELECT event_m FROM rider_s WHERE recording = ? AND s = ? AND pos = 1', 'X1a', s)[0]?.event_m;
    const alma = t => t.riders.find(r => r.id === IDS.alma).eventDistance;
    const at = ms => ticks.find(t => t.ts - ref.t0 === ms);
    assert.ok(at(100600) && at(99600));
    assert.notEqual(alma(at(100600)), alma(at(99600)), 'the two ticks differ (else the test proves nothing)');
    assert.equal(metresAt(101), alma(at(100600)));
    assert.equal(metresAt(100), alma(at(99600)));
}));


test('importAll: validatedViews of races.json mark views as validated in the positions file', () => withData(({dir}) => {
    importAll({dataDir: dir});
    const v = query(path.join(dir, POSITIONS_FILE), 'SELECT id FROM views WHERE validated = 1 ORDER BY id');
    assert.deepEqual(v.map(r => r.id), ['X1a#3']);
}, {extra: {validatedViews: ['X1a#3']}}));


test('importAll: no names anywhere', () => withData(({dir, files}) => {
    // The fixture holds the names in the recordings (head, plan riders, bench) and in the plan file.
    const source = [files.a, files.plan].map(f => fs.readFileSync(f, 'utf8')).join('');
    for (const n of NAMES) {
        assert.ok(source.includes(n), `the fixture holds ${n}`);
    }
    importAll({dataDir: dir});
    // The recording's file name carries the recorder's name (Paceline's default style): not stored either.
    assert.ok(REC_A.includes('Bert_B'));
    const parts = [...NAMES, 'Bert_B', REC_A, REC_A.replace(/\.jsonl$/, '')];
    for (const f of [INPUTS_FILE, POSITIONS_FILE]) {
        const bytes = fs.readFileSync(path.join(dir, f)).toString('latin1');
        for (const n of parts) {
            assert.ok(!bytes.includes(n), `${f} holds no "${n}"`);
        }
    }
    // Not even through loadView: the plan text and the recording text of any view.
    const db = openInputs(dir);
    try {
        for (const v of listViews(db)) {
            const view = loadView(db, v.id);
            const all = JSON.stringify(view);
            for (const n of parts) {
                assert.ok(!all.includes(n), `${v.id} holds no "${n}"`);
            }
        }
    } finally {
        db.close();
    }
}));


test('importAll: no ids in the positions file', () => withData(({dir}) => {
    importAll({dataDir: dir});
    const bytes = fs.readFileSync(path.join(dir, POSITIONS_FILE)).toString('latin1');
    for (const id of Object.values(IDS)) {
        assert.ok(!bytes.includes(id), `no id ${id}`);
    }
    assert.ok(fs.readFileSync(path.join(dir, INPUTS_FILE)).toString('latin1').includes(IDS.bert), 'the inputs file does hold ids');
}));


test('importAll: rebuilds from scratch', () => withData(({dir, race}) => {
    assert.equal(importAll({dataDir: dir}).views, 8);
    fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify([{...race, recordings: race.recordings.slice(0, 1)}]));
    assert.deepEqual(importAll({dataDir: dir}), {races: 1, recordings: 1, views: 4});
    const db = openInputs(dir);
    try {
        // One recording: the view id has no letter any more.
        assert.deepEqual(sorted(listViews(db).map(v => v.id)), ['X1', 'X1#1', 'X1#3', 'X1#4']);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recordings').get().n, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ticks WHERE recording = ?').get('X1b').n, 0);
    } finally {
        db.close();
    }
    assert.deepEqual(query(path.join(dir, POSITIONS_FILE), "SELECT id FROM views WHERE id LIKE 'X1b%'"), []);
    assert.deepEqual(query(path.join(dir, POSITIONS_FILE), "SELECT DISTINCT recording FROM rider_s").map(r => r.recording), ['X1']);
}));


test('importAll: bad races.json is an error and the old files stay', () => withData(({dir, race}) => {
    importAll({dataDir: dir});
    const before = fs.readFileSync(path.join(dir, INPUTS_FILE));
    const posBefore = fs.readFileSync(path.join(dir, POSITIONS_FILE));
    fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify([{...race, sections: [{kind: 'bogus', fromS: 0, toS: 5, source: 'hand'}]}]));
    assert.throws(() => importAll({dataDir: dir}), /race X1: section 0: kind must be one of/);
    assert.ok(before.equals(fs.readFileSync(path.join(dir, INPUTS_FILE))), 'inputs file untouched');
    assert.ok(posBefore.equals(fs.readFileSync(path.join(dir, POSITIONS_FILE))), 'positions file untouched');
    const db = openInputs(dir);
    try {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recordings').get().n, 2);
        assert.equal(listViews(db).length, 8);
    } finally {
        db.close();
    }
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp-')), []);
}));


test('importAll: a recording that is missing is an error naming its view, the old files stay and no temp file is left', () => withData(({dir, race}) => {
    importAll({dataDir: dir});
    const before = fs.readFileSync(path.join(dir, INPUTS_FILE));
    fs.rmSync(path.join(dir, 'X1', 'b.jsonl.gz'));
    assert.throws(() => importAll({dataDir: dir}), {message: 'race X1: recording X1b: file not found'});
    assert.ok(before.equals(fs.readFileSync(path.join(dir, INPUTS_FILE))));
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp-')), []);
}));


test('importAll: removes temp files of a stopped import older than an hour, keeps newer ones', () => withData(({dir}) => {
    const old = Date.now() / 1000 - 2 * 3600;
    const put = (name, mtime) => {
        fs.writeFileSync(path.join(dir, name), 'left over');
        if (mtime) {
            fs.utimesSync(path.join(dir, name), mtime, mtime);
        }
    };
    put(`${INPUTS_FILE}.tmp-1`, old);
    put(`${POSITIONS_FILE}.tmp-2`, old);
    put(`${INPUTS_FILE}.tmp-3`, null);
    put('races.json.tmp-4', old);
    importAll({dataDir: dir});
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.tmp-')).sort(), [`${INPUTS_FILE}.tmp-3`, 'races.json.tmp-4'],
                     'the old ones of the two stores gone; a newer one (another import may be writing it) and other files kept');
}));


// The error of a broken race file, checked for every part of a path: Paceline names a recording after its recorder.
function pathFree(message, dir) {
    for (const part of [dir, 'Bert_B', REC_A, 'b.jsonl.gz', 'P1TEST.json', 'reference.json', ...NAMES]) {
        assert.ok(!message.includes(part), `${part} in ${JSON.stringify(message)}`);
    }
}

test('importAll: a missing or broken file is named by its part, never by its path', () => {
    const cases = [
        ['missing recording', ({files}) => fs.rmSync(files.a), 'race X1: recording X1a: file not found'],
        ['broken recording', ({files}) => fs.writeFileSync(files.a, 'not json, Bert B\n'),
         'race X1: recording X1a: the first line is no JSON (not a Paceline recording)'],
        ['broken gzip', ({files}) => fs.writeFileSync(files.b, Buffer.from([0x1f, 0x8b, 1, 2, 3, 4])),
         'race X1: recording X1b: not a valid gzip file'],
        ['missing plan', ({files}) => fs.rmSync(files.plan), 'race X1: plan P1TEST: file not found'],
        ['broken reference', ({files}) => fs.writeFileSync(files.reference, '{"name": "Bert B", '), 'race X1: reference: not valid JSON'],
        ['a folder for a recording', ({files}) => {
            fs.rmSync(files.a);
            fs.mkdirSync(files.a);
        }, 'race X1: recording X1a: a folder, not a file'],
    ];
    for (const [what, breakIt, message] of cases) {
        withData(d => {
            breakIt(d);
            let err = null;
            try {
                importAll({dataDir: d.dir});
            } catch (e) {
                err = e;
            }
            assert.ok(err, `${what}: an error`);
            assert.equal(err.message, message, what);
            pathFree(err.message, d.dir);
        });
    }
});

test('shortReason: no path in any reason', () => {
    const file = '/data/X1/paceline-testers-1794508670026-Bert_B.jsonl';
    const enoent = Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), {code: 'ENOENT'});
    assert.equal(shortReason(enoent, {paths: [file]}), 'file not found');
    assert.equal(shortReason(Object.assign(new Error(`EMFILE: too many open files, open '${file}'`), {code: 'EMFILE'})),
                 'cannot read the file (EMFILE)');
    assert.equal(shortReason(new SyntaxError('Unexpected token \'B\', "Bert B" is not valid JSON')), 'not valid JSON');
    assert.equal(shortReason(new Error(`cannot use ${file}\nsecond line`), {paths: [file]}), 'cannot use <file>');
    assert.equal(shortReason(new Error('bad paceline-testers-1794508670026-Bert_B.jsonl here'), {paths: [file]}), 'bad <file> here');
    assert.equal(shortReason(new Error('bad /some/other/place.json here')), 'bad <file> here');
});


test('importAll: a reference built on a plan nobody holds is an error naming the plan', () => withData(({dir, race}) => {
    fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify([{...race, plans: {}}]));
    // The recordings' own heads hold P1TEST: the plan file is not needed.
    assert.deepEqual(importAll({dataDir: dir}), {races: 1, recordings: 2, views: 8});
    const ref = path.join(dir, 'X1', 'reference', 'reference.json');
    const j = JSON.parse(fs.readFileSync(ref, 'utf8'));
    fs.writeFileSync(ref, JSON.stringify({...j, planSig: 'ZZZZZZ'}));
    assert.throws(() => importAll({dataDir: dir}), /race X1.*ZZZZZZ/);
}));


test('importAll: no races.json is an error', () => {
    assert.throws(() => importAll({dataDir: path.join(path.sep, 'nonexistent-analyser-dir')}), /races\.json/);
});


// The fingerprints of the views by id.
function fingerprints(dir) {
    const db = openInputs(dir);
    try {
        return Object.fromEntries(listViews(db).map(v => [v.id, v.inputSha]));
    } finally {
        db.close();
    }
}


test('importAll: every view has a fingerprint over its recording, rider, plans, route and reference', () => withData(({dir, files, race}) => {
    importAll({dataDir: dir});
    const fp = fingerprints(dir);
    assert.deepEqual(sorted(Object.keys(fp)), sorted(VIEW_IDS));
    assert.ok(Object.values(fp).every(h => /^[0-9a-f]{64}$/.test(h)));
    assert.equal(new Set(Object.values(fp)).size, 8, 'every view its own: another recording or another rider');
    const db = openInputs(dir);
    try {
        assert.equal(loadView(db, 'X1a#3').inputSha, fp['X1a#3']);
        // The recorder's own view, from the stored parts.
        const rec = db.prepare('SELECT sha256 FROM recordings WHERE id = ?').get('X1a').sha256;
        const plans = db.prepare('SELECT sig, json FROM plans WHERE race = ? ORDER BY sig').all('X1').map(p => [p.sig, p.json]);
        const refSha = db.prepare('SELECT sha256 FROM refs WHERE race = ?').get('X1').sha256;
        assert.equal(fp.X1a, viewFingerprint({recSha: rec, rider: IDS.bert, plans, route: null, refSha}));
    } finally {
        db.close();
    }
    importAll({dataDir: dir});
    assert.deepEqual(fingerprints(dir), fp, 'the same files: the same fingerprints');

    // The recordings swapped: X1a is Cleo's recording now, seen from Cleo, as X1b was.
    const file = path.join(dir, 'races.json');
    fs.writeFileSync(file, JSON.stringify([{...race, recordings: [race.recordings[1], race.recordings[0]]}]));
    importAll({dataDir: dir});
    const swapped = fingerprints(dir);
    assert.equal(swapped.X1a, fp.X1b);
    assert.equal(swapped.X1b, fp.X1a);
    assert.notEqual(swapped['X1a#1'], fp['X1a#1'], 'Alma made up from another recording');
    fs.writeFileSync(file, JSON.stringify([race]));

    // A plan file changed: every view of the race.
    const plan = JSON.parse(fs.readFileSync(files.plan, 'utf8'));
    fs.writeFileSync(files.plan, JSON.stringify({...plan, riders: plan.riders.map((r, i) => (i === 0 ? {...r, pullS: r.pullS + 5} : r))}));
    importAll({dataDir: dir});
    const planned = fingerprints(dir);
    assert.ok(VIEW_IDS.every(v => planned[v] !== fp[v]), 'a changed plan: every view');

    // A route added, then changed: every view each time.
    fs.writeFileSync(path.join(dir, 'route.json'), JSON.stringify({segments: []}));
    fs.writeFileSync(file, JSON.stringify([{...race, route: 'route.json'}]));
    importAll({dataDir: dir});
    const routed = fingerprints(dir);
    assert.ok(VIEW_IDS.every(v => routed[v] !== planned[v]), 'a route: every view');
    fs.writeFileSync(path.join(dir, 'route.json'), JSON.stringify({segments: [], distance: 1}));
    importAll({dataDir: dir});
    const rerouted = fingerprints(dir);
    assert.ok(VIEW_IDS.every(v => rerouted[v] !== routed[v]), 'another route: every view');
}));


test('openInputs: a file of another import version is refused', () => withData(({dir}) => {
    importAll({dataDir: dir});
    const db = new DatabaseSync(path.join(dir, INPUTS_FILE));
    db.prepare('UPDATE meta SET v = ? WHERE k = ?').run('1', 'import_version');
    db.close();
    assert.throws(() => openInputs(dir), /version 1.*run import again/);
}));


test('openInputs: no import yet is an error that says to import', () => withData(({dir}) => {
    assert.throws(() => openInputs(dir), /import/);
}));


test('loadView: the recorder view replays like the file', () => withData(({dir, files}) => {
    importAll({dataDir: dir});
    const db = openInputs(dir);
    try {
        const view = loadView(db, 'X1a');
        assert.equal(view.made, false);
        assert.equal(view.pos, 2);
        assert.equal(view.race.key, 'X1');
        assert.equal(view.rec.view, 'X1a');
        assert.equal(view.rec.file, null, 'no path is stored: file names carry rider names');
        assert.equal(view.rec.view, 'X1a');
        assert.equal(view.race.reference, null);
        assert.equal(view.race.route, null);
        assert.deepEqual(view.race.plans, {P1TEST: null});
        assert.deepEqual(view.race.recordings.map(r => r.file), [null, null]);
        assert.equal(Object.keys(db.prepare('SELECT * FROM recordings LIMIT 1').get()).includes('file'), false);
        assert.equal(view.route, null);
        assert.equal(view.ref.planSig, 'P1TEST');
        assert.deepEqual(view.plans.map(p => p.sig), ['P1TEST']);
        const direct = analyse(readRecording(files.a), {plans: [{sig: 'P1TEST', text: fs.readFileSync(files.plan, 'utf8')}]});
        const stored = analyse(view.text, {plans: view.plans});
        assert.ok(direct.ride.ticks.length > 400);
        assert.equal(stored.ride.ticks.length, direct.ride.ticks.length);
        assert.equal(stored.ride.selfId, direct.ride.selfId);
        assert.deepEqual([...stored.ride.plans.keys()].sort(), [...direct.ride.plans.keys()].sort());
        assert.equal(stored.result.overview.rollOff.at, direct.result.overview.rollOff.at);
        assert.deepEqual(stored.result.pulls.turns ?? stored.result.pulls, direct.result.pulls.turns ?? direct.result.pulls);
        // Cleo's own recording is a recorder view too.
        const b = loadView(db, 'X1b');
        assert.equal(b.made, false);
        assert.equal(b.pos, 3);
        assert.equal(parseRecording(b.text).head.selfId, IDS.cleo);
    } finally {
        db.close();
    }
}));


test('loadView: a made-up view is rebased', () => withData(({dir}) => {
    importAll({dataDir: dir});
    const db = openInputs(dir);
    try {
        const view = loadView(db, 'X1a#3');
        assert.equal(view.made, true);
        assert.equal(view.pos, 3);
        assert.equal(view.rec.view, 'X1a');
        const p = parseRecording(view.text);
        assert.equal(p.head.selfId, IDS.cleo);
        assert.ok(p.ticks.length > 400);
        assert.ok(p.ticks.every(t => t.selfId === IDS.cleo && t.watchingId === IDS.cleo));
        assert.deepEqual(p.ticks[200].riders.filter(r => r.self).map(r => r.id), [IDS.cleo]);
        // It replays: the engine's reader takes it.
        const {ride} = analyse(view.text, {plans: view.plans});
        assert.equal(ride.selfId, IDS.cleo);
        // Another rider of the same recording, and the same rider from the other recording.
        assert.equal(parseRecording(loadView(db, 'X1a#4').text).head.selfId, IDS.dora);
        assert.equal(parseRecording(loadView(db, 'X1b#1').text).head.selfId, IDS.alma);
    } finally {
        db.close();
    }
}));


test('loadView: unknown view id → error naming it', () => withData(({dir}) => {
    importAll({dataDir: dir});
    const db = openInputs(dir);
    try {
        assert.throws(() => loadView(db, 'X9z#7'), /X9z#7/);
    } finally {
        db.close();
    }
}));
