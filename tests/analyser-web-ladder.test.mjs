// Run with: node --test tests/analyser-web-ladder.test.mjs
// The Ladder page's data and the sections save (tools/analyser/web/ladder.mjs) and the races.json writer
// (tools/analyser/racesfile.mjs) over the made-up data folder: one run made once with this checkout as the engine
// (engineDirOf), each test on its own copy of the folder. node:sqlite prints an ExperimentalWarning once; that is
// expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {ladderData, saveSections} from '../tools/analyser/web/ladder.mjs';
import {RACES_UNREADABLE, metaData, withStores} from '../tools/analyser/web/data.mjs';
import {updateRacesFile} from '../tools/analyser/racesfile.mjs';
import {importAll, INPUTS_FILE, POSITIONS_FILE} from '../tools/analyser/inputs.mjs';
import {RUNS_FILE, runIdentity} from '../tools/analyser/runs.mjs';
import {alignLadder, LADDER_VERSION} from '../tools/race-ref/ladder.mjs';
import {makeDataDir, NAMES, REC_A} from './fixtures/analyser/data.mjs';
import * as M from './fixtures/ride-report/make.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const engineDirOf = () => ROOT;

const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// The race has a hand section, a chaos flag and notes that name people (they must never reach an answer).
const HAND = {kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'};
const base = makeDataDir({extra: {
    recordings: [{file: `X1/${REC_A}`, note: 'Bert B recorded this'}, 'X1/b.jsonl.gz'],
    note: 'Alma A rode with a cold',
    chaosUntilS: 30,
    sections: [HAND],
}});
made.push(base.dir);

test.before(async () => {
    importAll({dataDir: base.dir});
    assert.equal((await runIdentity('v9.9.9', {dataDir: base.dir, engineDirOf, views: ['X1a', 'X1b']})).id, 1);
});

// A fresh copy of the made-up folder (with the run store unless noRuns).
function copyOf({noRuns = false} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-ladder-'));
    made.push(dir);
    fs.cpSync(base.dir, dir, {recursive: true});
    if (noRuns) {
        fs.rmSync(path.join(dir, RUNS_FILE));
    }
    return dir;
}

const inputsRow = dir => {
    const db = new DatabaseSync(path.join(dir, INPUTS_FILE), {readOnly: true});
    try {
        return db.prepare('SELECT json FROM races WHERE key = ?').get('X1').json;
    } finally {
        db.close();
    }
};
const hillSeconds = dir => {
    const db = new DatabaseSync(path.join(dir, RUNS_FILE), {readOnly: true});
    try {
        return JSON.parse(db.prepare('SELECT sections FROM figures WHERE run = 1 AND view = ?').get('X1a').sections).hill.seconds;
    } finally {
        db.close();
    }
};
const others = dir => fs.readdirSync(dir).filter(f => f.startsWith('races.') && f !== 'races.json');
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const leaks = [...NAMES, ...Object.values(M.IDS).map(String), REC_A, 'Bert_B', 'cold', 'recorded this'];
const noLeak = (res, dir) => {
    const text = JSON.stringify(res);
    for (const s of [...leaks, dir]) {
        assert.ok(!text.includes(s), `answer holds ${s}`);
    }
};


// ---- saveSections

test('saveSections: writes races.json in its form, backs it up, updates the input store and re-scores', () => {
    const dataDir = copyOf();
    const racesFile = path.join(dataDir, 'races.json');
    const before = fs.readFileSync(racesFile, 'utf8');
    assert.equal(hillSeconds(dataDir), 60);                 // the hand section 200..260 as imported
    const res = saveSections({dataDir, race: 'X1', aligner: LADDER_VERSION, sections: [
        {kind: 'chaos', fromS: 100, toS: 160, source: 'hand'},
        {kind: 'hill', fromS: 10, toS: 50, note: 'the climb', source: 'proposed'},
    ]});
    const want = [{kind: 'hill', fromS: 10, toS: 50, note: 'the climb', source: 'proposed'},
                  {kind: 'chaos', fromS: 100, toS: 160, note: null, source: 'hand'}];
    assert.deepEqual(res.sections, want);
    assert.equal(res.rescored.rescored, 2);
    // races.json: still an array with 2 spaces and no trailing newline, only sections and sectionsAligner changed.
    const text = fs.readFileSync(racesFile, 'utf8');
    assert.ok(text.startsWith('[\n  {\n    "key": "X1"'));
    assert.ok(!text.endsWith('\n'));
    const [entry] = JSON.parse(text);
    assert.deepEqual(entry.sections, want);
    assert.equal(entry.sectionsAligner, LADDER_VERSION);
    assert.deepEqual(without(entry, 'sections', 'sectionsAligner'), without(JSON.parse(before)[0], 'sections'));
    // One backup holding the file as it was, no temp file left.
    const baks = others(dataDir);
    assert.equal(baks.length, 1);
    assert.match(baks[0], /^races\.json\.bak-\d{8}-\d{6}$/);
    assert.equal(fs.readFileSync(path.join(dataDir, baks[0]), 'utf8'), before);
    // The input store's row is the one an import of the new races.json makes.
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-web-ladder-import-'));
    made.push(fresh);
    fs.cpSync(dataDir, fresh, {recursive: true});
    importAll({dataDir: fresh});
    assert.equal(inputsRow(dataDir), inputsRow(fresh));
    assert.deepEqual(JSON.parse(inputsRow(dataDir)).sections, want);
    // Re-scored: the hill is 10..50 now.
    assert.equal(hillSeconds(dataDir), 40);
    // The page's stores see the new sections at once.
    const d = withStores(dataDir, s => ladderData(s, {race: 'X1'}));
    assert.deepEqual(d.confirmed, want);
    // The terrain over the whole race, as every page draws it (data.mjs terrainOf).
    assert.equal(d.terrain.alt.length, d.N);
    assert.ok(Array.isArray(d.terrain.hills));

    // Sections by hand only: no aligner proposed them, so the key goes. An empty list is allowed.
    saveSections({dataDir, race: 'X1', aligner: LADDER_VERSION, sections: [{kind: 'downhill', fromS: 300, toS: 330, source: 'hand'}]});
    const [hand] = JSON.parse(fs.readFileSync(racesFile, 'utf8'));
    assert.deepEqual(hand.sections, [{kind: 'downhill', fromS: 300, toS: 330, note: null, source: 'hand'}]);
    assert.ok(!Object.hasOwn(hand, 'sectionsAligner'));
    assert.deepEqual(saveSections({dataDir, race: 'X1', sections: []}).sections, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(racesFile, 'utf8'))[0].sections, []);
    assert.equal(hillSeconds(dataDir), 0);
    assert.equal(others(dataDir).length, 3);
});


test('saveSections: overlapping, unknown kind, toS <= fromS or past the race end is refused, files untouched', () => {
    const dataDir = copyOf();
    const racesFile = path.join(dataDir, 'races.json');
    const before = fs.readFileSync(racesFile, 'utf8');
    const row = inputsRow(dataDir);
    const stores = [INPUTS_FILE, POSITIONS_FILE, RUNS_FILE].map(f => fs.readFileSync(path.join(dataDir, f)));
    for (const bad of [[{kind: 'hill', fromS: 10, toS: 50, source: 'hand'}, {kind: 'chaos', fromS: 40, toS: 60, source: 'hand'}],
                       [{kind: 'storm', fromS: 10, toS: 20, source: 'hand'}],
                       [{kind: 'hill', fromS: 20, toS: 20, source: 'hand'}],
                       [{kind: 'hill', fromS: 10, toS: 1e6, source: 'hand'}]]) {
        assert.throws(() => saveSections({dataDir, race: 'X1', sections: bad, aligner: 1}));
    }
    assert.equal(fs.readFileSync(racesFile, 'utf8'), before);
    assert.ok(!fs.readdirSync(dataDir).some(f => f.startsWith('races.') && f !== 'races.json'));
    // The messages name the race, the kinds and the seconds.
    const msg = sections => {
        try {
            saveSections({dataDir, race: 'X1', sections, aligner: 1});
        } catch (e) {
            return e.message;
        }
        assert.fail('not refused');
    };
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 50, source: 'hand'}, {kind: 'chaos', fromS: 40, toS: 60, source: 'hand'}]),
                 /race X1: overlapping sections hill 10-50 and chaos 40-60/);
    assert.match(msg([{kind: 'storm', fromS: 10, toS: 20, source: 'hand'}]), /race X1: section 0: kind must be one of/);
    assert.match(msg([{kind: 'hill', fromS: 20, toS: 20, source: 'hand'}]), /race X1: section 0: fromS must be below toS/);
    // A section's end is exclusive (fromS <= s < toS): toS = N is the race's end, N + 1 is past it.
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 1e6, source: 'hand'}]), /race X1: section hill 10-1000000 ends after the race's end at 472 s/);
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 473, source: 'hand'}]), /race X1: section hill 10-473 ends after the race's end at 472 s/);
    // More refusals: a wrong source, a note that is no text, half seconds, no list, a proposed section without the
    // aligner's version, an unknown race, an unknown key in a section.
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 20, source: 'flag'}]), /race X1: section 0: source must be one of proposed, hand/);
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 20, note: 5, source: 'hand'}]), /race X1: section 0: note/);
    assert.match(msg([{kind: 'hill', fromS: 10.5, toS: 20, source: 'hand'}]), /race X1: section 0: fromS must be a whole number/);
    assert.match(msg({kind: 'hill'}), /sections must be a list/);
    assert.throws(() => saveSections({dataDir, race: 'X1', sections: [{kind: 'hill', fromS: 10, toS: 20, source: 'proposed'}]}),
                  /aligner/);
    assert.throws(() => saveSections({dataDir, race: 'X9', sections: []}), /no race X9 in races.json/);
    assert.match(msg([{kind: 'hill', fromS: 10, toS: 20, source: 'hand', who: 'Alma A'}]), /race X1: section 0: unknown key "who"/);
    // Nothing of it was written: races.json, no backup or temp file, the stores as they were.
    assert.equal(fs.readFileSync(racesFile, 'utf8'), before);
    assert.deepEqual(others(dataDir), []);
    assert.equal(inputsRow(dataDir), row);
    [INPUTS_FILE, POSITIONS_FILE, RUNS_FILE].forEach((f, i) => assert.ok(fs.readFileSync(path.join(dataDir, f)).equals(stores[i]), f));
});


test('saveSections: up to the race end is allowed, an empty note is none; an unreadable races.json is a fixed message', () => {
    const dataDir = copyOf();
    const racesFile = path.join(dataDir, 'races.json');
    assert.deepEqual(saveSections({dataDir, race: 'X1', sections: [{kind: 'hill', fromS: 400, toS: 472, source: 'hand', note: ''}]}).sections,
                     [{kind: 'hill', fromS: 400, toS: 472, note: null, source: 'hand'}]);
    assert.deepEqual(JSON.parse(fs.readFileSync(racesFile, 'utf8'))[0].sections, [{kind: 'hill', fromS: 400, toS: 472, note: null, source: 'hand'}]);
    // Broken JSON with a name in it, and a valid JSON the reader refuses (an unknown key with a name).
    for (const text of ['[{"key": "X1", "note": "Alma A",}]',
                        JSON.stringify([{...JSON.parse(fs.readFileSync(racesFile, 'utf8'))[0], nick: 'Alma A'}])]) {
        fs.writeFileSync(racesFile, text);
        assert.throws(() => saveSections({dataDir, race: 'X1', sections: []}), e => e.message === RACES_UNREADABLE);
        assert.equal(fs.readFileSync(racesFile, 'utf8'), text);
    }
    fs.rmSync(racesFile);
    assert.throws(() => saveSections({dataDir, race: 'X1', sections: []}), e => e.message === RACES_UNREADABLE);
});


test('saveSections: an object-form races.json keeps its references', () => {
    const dataDir = copyOf({noRuns: true});
    const racesFile = path.join(dataDir, 'races.json');
    const form = {races: JSON.parse(fs.readFileSync(racesFile, 'utf8')), references: [{name: 'base', run: 'v0.2.13', note: 'the old one'}]};
    const before = `${JSON.stringify(form, null, 4)}\n`;
    fs.writeFileSync(racesFile, before);
    const res = saveSections({dataDir, race: 'X1', aligner: LADDER_VERSION,
                              sections: [{kind: 'wrongPuller', fromS: 60, toS: 90, note: null, source: 'proposed'}]});
    assert.equal(res.rescored, null);                       // no run store: nothing to re-score
    const text = fs.readFileSync(racesFile, 'utf8');
    assert.ok(text.startsWith('{\n    "races": [\n        {\n            "key": "X1"'));
    assert.ok(text.endsWith('}\n'));
    const data = JSON.parse(text);
    assert.deepEqual(Object.keys(data), ['races', 'references']);
    assert.deepEqual(data.references, form.references);
    assert.deepEqual(data.races[0].sections, [{kind: 'wrongPuller', fromS: 60, toS: 90, note: null, source: 'proposed'}]);
    assert.equal(data.races[0].sectionsAligner, LADDER_VERSION);
    assert.equal(fs.readFileSync(path.join(dataDir, others(dataDir)[0]), 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(dataDir, RUNS_FILE)));
});


test('saveSections: an input store made by another import is refused before races.json is written', () => {
    const dataDir = copyOf();
    const before = fs.readFileSync(path.join(dataDir, 'races.json'), 'utf8');
    const db = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    db.prepare('UPDATE meta SET v = ? WHERE k = ?').run('0', 'import_version');
    db.close();
    assert.throws(() => saveSections({dataDir, race: 'X1', sections: []}), /another import.*run import again/);
    assert.equal(fs.readFileSync(path.join(dataDir, 'races.json'), 'utf8'), before);
    assert.deepEqual(others(dataDir), []);
});


test('saveSections: races.json edited by hand and not imported yet is refused, files and stores untouched', () => {
    const STALE = /^races\.json has changes the input store does not have yet: run import, then save$/;
    const edits = [
        // X1's second recording dropped by hand (the reviewer's case: the pages broke after the save).
        entry => ({...entry, recordings: entry.recordings.slice(0, 1)}),
        // A view marked as checked by hand.
        entry => ({...entry, validatedViews: ['X1a#1']}),
        // A section typed in by hand: the save would replace the list and drop it (the page never showed it).
        entry => ({...entry, sections: [{kind: 'downhill', fromS: 150, toS: 180, source: 'hand', note: null}, ...entry.sections]}),
        // A section's note changed by hand.
        entry => ({...entry, sections: entry.sections.map(x => ({...x, note: 'steeper than it looks'}))}),
    ];
    for (const edit of edits) {
        const dataDir = copyOf();
        const racesFile = path.join(dataDir, 'races.json');
        const [entry] = JSON.parse(fs.readFileSync(racesFile, 'utf8'));
        const before = JSON.stringify([edit(entry)], null, 2);
        fs.writeFileSync(racesFile, before);
        const stores = [INPUTS_FILE, POSITIONS_FILE, RUNS_FILE].map(f => fs.readFileSync(path.join(dataDir, f)));
        assert.throws(() => saveSections({dataDir, race: 'X1', sections: []}), e => STALE.test(e.message));
        assert.equal(fs.readFileSync(racesFile, 'utf8'), before);
        assert.deepEqual(others(dataDir), []);
        [INPUTS_FILE, POSITIONS_FILE, RUNS_FILE].forEach((f, i) => assert.ok(fs.readFileSync(path.join(dataDir, f)).equals(stores[i]), f));
        // The pages still work, and after an import the save goes through.
        assert.ok(withStores(dataDir, s => metaData(s)).races.length === 1);
        importAll({dataDir});
        assert.deepEqual(saveSections({dataDir, race: 'X1', sections: [{kind: 'hill', fromS: 10, toS: 20, source: 'hand'}]}).sections,
                         [{kind: 'hill', fromS: 10, toS: 20, note: null, source: 'hand'}]);
        assert.equal(others(dataDir).length, 1);
    }
});


test('saveSections: with the list the page loaded as base, a list changed since (another tab) is refused', () => {
    const dataDir = copyOf();
    const racesFile = path.join(dataDir, 'races.json');
    const loaded = [{...HAND}];
    // Tab 1 saves first; tab 2 still has the list it loaded.
    const one = [{kind: 'chaos', fromS: 0, toS: 30, source: 'hand', note: ''}, HAND];
    assert.equal(saveSections({dataDir, race: 'X1', sections: one, base: loaded}).sections.length, 2);
    const before = fs.readFileSync(racesFile, 'utf8');
    const had = others(dataDir);
    const row = inputsRow(dataDir);
    const REFUSED = /^race X1: its sections were changed since this page loaded them \(another tab\?\): reload the page, then save$/;
    assert.throws(() => saveSections({dataDir, race: 'X1', sections: [HAND], base: loaded}), e => REFUSED.test(e.message));
    assert.throws(() => saveSections({dataDir, race: 'X1', sections: [HAND], base: 'all'}), e => REFUSED.test(e.message));
    assert.equal(fs.readFileSync(racesFile, 'utf8'), before);
    assert.deepEqual(others(dataDir), had);
    assert.equal(inputsRow(dataDir), row);
    // The list as saved (the page's '' note is none) goes through; no base at all is not checked.
    const now = [{kind: 'chaos', fromS: 0, toS: 30, source: 'hand', note: ''}, {...HAND}];
    assert.equal(saveSections({dataDir, race: 'X1', sections: [HAND], base: now}).sections.length, 1);
    assert.equal(saveSections({dataDir, race: 'X1', sections: []}).sections.length, 0);
});


test('saveSections: a re-score that fails after the write is a save with rescoreError, not a refusal', () => {
    const dataDir = copyOf();
    // A run store of an older kind (figures without input_sha): rescore refuses it, after races.json is written.
    const db = new DatabaseSync(path.join(dataDir, RUNS_FILE));
    db.exec('ALTER TABLE figures DROP COLUMN input_sha');
    db.close();
    const sections = [{kind: 'hill', fromS: 10, toS: 40, source: 'hand', note: null}];
    const res = saveSections({dataDir, race: 'X1', sections});
    assert.deepEqual(res.sections, sections);
    assert.equal(res.rescored, null);
    assert.match(res.rescoreError, /race-runs\.sqlite was made by an older run store/);
    // Written all the same: races.json (with its backup) and the input store's row.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'races.json'), 'utf8'))[0].sections, sections);
    assert.equal(others(dataDir).length, 1);
    assert.deepEqual(JSON.parse(inputsRow(dataDir)).sections, sections);
    // A save that re-scores has no rescoreError.
    const fine = copyOf();
    assert.ok(!('rescoreError' in saveSections({dataDir: fine, race: 'X1', sections})));
});


// ---- ladderData

test('ladderData: proposals computed when none are stored, stored ones used when the version matches', () => {
    const dataDir = copyOf();
    // Two pulls out of order in the input store's reference: a chaos stretch for the aligner.
    const db = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    const ref = JSON.parse(db.prepare('SELECT json FROM refs WHERE race = ?').get('X1').json);
    ref.turns[2].kind = 'back';
    ref.turns[3].kind = 'back';
    db.prepare('UPDATE refs SET json = ? WHERE race = ?').run(JSON.stringify(ref), 'X1');
    db.close();
    // A grade as Sauce gives it, a fraction (0.034 = 3.4 %), at second 5 of the first counted view's own position.
    const pw = new DatabaseSync(path.join(dataDir, POSITIONS_FILE));
    pw.prepare('UPDATE rider_s SET grade = 0.034 WHERE race = ? AND recording = ? AND pos = ? AND s = 5').run('X1', 'X1a', 2);
    pw.close();
    const aligned = alignLadder(ref);
    assert.ok(aligned.proposals.length >= 1);
    const proposalRows = () => {
        const d = new DatabaseSync(path.join(dataDir, INPUTS_FILE), {readOnly: true});
        try {
            return d.prepare('SELECT * FROM proposals').all();
        } finally {
            d.close();
        }
    };

    const d = withStores(dataDir, s => ladderData(s, {race: 'X1'}));
    assert.equal(d.N, 472);
    assert.equal(d.n, 4);
    assert.deepEqual(d.front, ref.front);
    assert.deepEqual(d.pulls, aligned.pulls);
    assert.deepEqual(d.due, aligned.due);
    assert.equal(d.version, LADDER_VERSION);
    assert.deepEqual(d.proposals, aligned.proposals);
    assert.equal(d.proposalsStored, false);
    assert.deepEqual(proposalRows(), []);                  // nothing written
    assert.deepEqual(d.confirmed, [HAND]);
    assert.deepEqual(d.flags, [{kind: 'chaos', fromS: 0, toS: 30, note: 'chaosUntilS', source: 'flag'}]);
    // The grade of the first counted view's own position (X1a, #2), a fraction to 3 decimals, null where it has no row.
    const pos = new DatabaseSync(path.join(dataDir, POSITIONS_FILE), {readOnly: true});
    const rows = pos.prepare('SELECT s, grade FROM rider_s WHERE race = ? AND recording = ? AND pos = ? ORDER BY s').all('X1', 'X1a', 2);
    pos.close();
    const grade = new Array(472).fill(null);
    for (const r of rows) {
        grade[r.s] = r.grade === null ? null : Math.round(r.grade * 1000) / 1000;
    }
    assert.ok(rows.length > 400);
    assert.deepEqual(d.grade, grade);
    assert.equal(d.grade[5], 0.034);
    noLeak(d, dataDir);

    // A stored proposal of today's version is used as stored; one of another version is not.
    const stored = [{kind: 'hill', fromS: 5, toS: 25, why: 'stored', pulls: []}];
    const w = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    w.prepare('INSERT INTO proposals VALUES (?, ?, ?, ?)').run('X1', String(LADDER_VERSION), JSON.stringify(stored), '2026-11-29T10:00:00.000Z');
    w.close();
    const e = withStores(dataDir, s => ladderData(s, {race: 'X1'}));
    assert.deepEqual(e.proposals, stored);
    assert.equal(e.proposalsStored, true);
    const o = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    o.prepare('UPDATE proposals SET version = ? WHERE race = ?').run(String(LADDER_VERSION + 1), 'X1');
    o.close();
    const f = withStores(dataDir, s => ladderData(s, {race: 'X1'}));
    assert.deepEqual(f.proposals, aligned.proposals);
    assert.equal(f.proposalsStored, false);
    assert.equal(proposalRows()[0].version, String(LADDER_VERSION + 1));

    assert.throws(() => withStores(dataDir, s => ladderData(s, {race: 'X9'})), /no race X9/);
    // A broken view lookup is an error, not a missing grade; a race without a counted view has none.
    const b = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    const saved = JSON.parse(b.prepare('SELECT json FROM races WHERE key = ?').get('X1').json);
    b.prepare('UPDATE races SET json = ? WHERE key = ?').run(JSON.stringify({...saved, recordings: saved.recordings.slice(0, 1)}), 'X1');
    b.close();
    assert.throws(() => withStores(dataDir, s => ladderData(s, {race: 'X1'})), /race X1: no recording for view X1a/);
    const c = new DatabaseSync(path.join(dataDir, INPUTS_FILE));
    c.prepare('UPDATE races SET json = ? WHERE key = ?')
        .run(JSON.stringify({...saved, recordings: saved.recordings.map(r => ({...r, exclude: 'made-up reason'}))}), 'X1');
    c.close();
    assert.equal(withStores(dataDir, s => ladderData(s, {race: 'X1'})).grade, null);
});


// ---- updateRacesFile (addRace writes through it; tests/analyser-refs.test.mjs and analyser-ask.test.mjs cover addRace)

test('updateRacesFile: keeps the form, backs up, refuses a result readRaces refuses with both files untouched', () => {
    const dataDir = copyOf({noRuns: true});
    const racesFile = path.join(dataDir, 'races.json');
    const before = fs.readFileSync(racesFile, 'utf8');
    assert.throws(() => updateRacesFile(dataDir, data => { data[0].sections = [{kind: 'storm', fromS: 1, toS: 2, source: 'hand'}]; }),
                  /race X1: section 0: kind must be one of/);
    assert.throws(() => updateRacesFile(dataDir, data => { data.push({...data[0]}); }), /duplicate race key X1/);
    assert.equal(fs.readFileSync(racesFile, 'utf8'), before);
    assert.deepEqual(others(dataDir), []);
    const data = updateRacesFile(dataDir, d => { d[0].role = 'league'; });
    assert.equal(data[0].role, 'league');
    const text = fs.readFileSync(racesFile, 'utf8');
    assert.equal(text, JSON.stringify(data, null, 2));
    assert.equal(others(dataDir).length, 1);
    assert.equal(fs.readFileSync(path.join(dataDir, others(dataDir)[0]), 'utf8'), before);
});
