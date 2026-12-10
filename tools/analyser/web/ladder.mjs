// The Ladder page's data and its one write: the ladder aligner's view of a race (the plan's pull ladder laid over the
// reference's turns, the due rider per second, the proposed sections) next to the race's confirmed sections, and the
// save of the sections the user confirms. The save is the only place the pages write races.json (racesfile.mjs
// updateRacesFile: form kept, backup, temp file + rename); it then puts the race into the input store as an import
// would and re-scores every stored run's section figures (no replay). Answers hold plan positions only: of the race
// only its sections go out (section notes are the user's own text), never the race's or the recordings' notes.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {alignLadder, LADDER_VERSION} from '../../race-ref/ladder.mjs';
import {effectiveSections, readRaces} from '../flags.mjs';
import {INPUTS_FILE, listViews, openInputs, pathFree} from '../inputs.mjs';
import {isCounted} from '../query.mjs';
import {updateRacesFile} from '../racesfile.mjs';
import {RUNS_FILE, rescore} from '../runs.mjs';
import {RACES_UNREADABLE, pickView, referenceOf, terrainOf} from './data.mjs';

// A grade as sent: Sauce's fraction (0.034 = 3.4 %), kept a fraction, to 3 decimals.
const round3 = v => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);


// The Ladder page's data of one race: {N, n, front, pulls, due, grade, terrain, proposals, proposalsStored, version,
// confirmed, flags} (terrain: data.mjs terrainOf over the whole race, of the view the grade is from). pulls and due as
// alignLadder gives them, front the reference's; grade the race's first counted view's own position per second
// (Sauce's fraction, 0.034 = 3.4 %, to 3 decimals; null where its recording has no row; null when the race has no
// counted view).
// proposals: the input store's stored ones (ask.mjs propose) when made by today's aligner (proposalsStored true), else
// alignLadder's (false; nothing is stored). version: LADDER_VERSION. confirmed: the race's sections; flags: the
// sections its flags imply.
export function ladderData({runs, inputs, pos, ctx}, {race: raceKey} = {}) {
    const race = ctx.races.get(raceKey);
    if (!race) {
        throw new Error(`no race ${raceKey} in the input store`);
    }
    const ref = referenceOf(inputs, raceKey);
    const N = ref.N;
    const aligned = alignLadder(ref);
    const row = inputs.prepare('SELECT version, json FROM proposals WHERE race = ?').get(raceKey);
    const proposalsStored = Boolean(row) && row.version === String(LADDER_VERSION);

    // pickView's choice of the first counted view; a race without one has no grade.
    const counted = listViews(inputs, {race: raceKey}).some(v => isCounted(race, v.id));
    const view = counted ? pickView({runs, inputs}, race, null, null).known : null;
    let grade = null;
    if (view) {
        grade = new Array(N).fill(null);
        const rows = pos.prepare('SELECT s, grade FROM rider_s WHERE race = ? AND recording = ? AND pos = ? AND s BETWEEN 0 AND ?')
            .all(raceKey, view.recording, view.pos, N - 1);
        for (const r of rows) {
            grade[r.s] = round3(r.grade);
        }
    }

    return {
        N, n: ref.n, front: ref.front, pulls: aligned.pulls, due: aligned.due, grade,
        terrain: terrainOf({inputs, pos}, {race: raceKey, known: view, ref, fromS: 0, toS: N - 1}),
        proposals: proposalsStored ? JSON.parse(row.json) : aligned.proposals, proposalsStored,
        version: LADDER_VERSION,
        confirmed: race.sections,
        flags: effectiveSections(race).filter(s => s.source === 'flag'),
    };
}


const STALE = 'races.json has changes the input store does not have yet: run import, then save';

// A section list as compared with the page's base: the five keys, a note '' or absent as null.
const asSent = list => list.map(s => ({kind: s?.kind, fromS: s?.fromS, toS: s?.toS, note: s?.note === '' ? null : s?.note ?? null,
                                       source: s?.source}));


// The input store open for writing, after openInputs checked it is there and made by today's import.
function openInputsForWrite(dataDir) {
    openInputs(dataDir).close();
    return new DatabaseSync(path.join(dataDir, INPUTS_FILE));
}


// Replaces the sections of race in races.json and returns {sections, rescored} (and rescoreError, see below).
// sections: [{kind, fromS, toS, note?, source: 'proposed' | 'hand'}], written as readRaces reads them (sorted by start,
// note null when none); aligner: the ladder version that proposed them, stored as the race's sectionsAligner when a
// section is 'proposed' (the key goes when none is). A race without sections gets the key. base: the sections the page
// loaded (optional): when given, the race's sections now must be that list, else the save is refused (another tab or
// a hand edit saved other sections since). Everything is checked before anything is written: races.json must read and
// give the race exactly as the input store holds it, its sections too (a hand edit not imported yet is refused: the
// save would replace hand-typed sections the page never showed, or carry another edit into one table of the store
// only), the sections must read (kind, whole seconds, fromS < toS, no overlap; an empty note is none) and end by the
// race's end N (toS is exclusive), the input store must be today's import's; a refused save leaves races.json, its
// backups and the stores as they were. Then the race's row in the input store is replaced by the race as the import
// stores it, and every stored run's section figures are re-scored (rescored: rescore's counts, null without a run
// store). When the re-score fails after races.json and the input store were written, the save stands: rescored is null
// and rescoreError says why (a plain Error's message, else 'internal error'; run ask.mjs rescore). The messages name
// the race, kinds and seconds only: a races.json the reader refuses is the fixed RACES_UNREADABLE.
export function saveSections({dataDir, race: key, sections, aligner = null, base = undefined}) {
    const file = path.join(dataDir, 'races.json');
    let text;
    let current;
    try {
        text = fs.readFileSync(file, 'utf8');
        current = readRaces(text, {base: dataDir}).races.find(r => r.key === key) ?? null;
    } catch {
        throw new Error(RACES_UNREADABLE);
    }
    if (!Array.isArray(sections)) {
        throw new Error(`race ${key}: sections must be a list`);
    }
    // The page sends '' for a note left empty; races.json has null for none (readRaces refuses '').
    sections = sections.map(s => (s && typeof s === 'object' && s.note === '' ? {...s, note: null} : s));
    const proposed = sections.some(s => s?.source === 'proposed');
    if (proposed && !Number.isInteger(aligner)) {
        throw new Error(`race ${key}: proposed sections need the aligner version that proposed them`);
    }
    const put = (data, list) => {
        const entry = (Array.isArray(data) ? data : data.races).find(r => r?.key === key);
        if (!entry) {
            throw new Error(`no race ${key} in races.json`);
        }
        entry.sections = list;
        if (proposed) {
            entry.sectionsAligner = aligner;
        } else {
            delete entry.sectionsAligner;
        }
    };

    // The new sections read on a copy first. The file itself reads, so what the reader refuses now is in the
    // sections (its message names the race, the section's index, kind and seconds).
    const trial = JSON.parse(text);
    put(trial, sections);
    let checked;
    try {
        checked = readRaces(JSON.stringify(trial), {base: dataDir}).races.find(r => r.key === key);
    } catch (e) {
        throw new Error(String(e.message).startsWith(`race ${key}:`) ? e.message : `race ${key}: the sections could not be read`);
    }

    const inputs = openInputsForWrite(dataDir);
    try {
        const row = inputs.prepare('SELECT json FROM races WHERE key = ?').get(key);
        if (!row) {
            throw new Error(`no race ${key} in the input store`);
        }
        if (!current || !isDeepStrictEqual(JSON.parse(JSON.stringify(pathFree(current))), JSON.parse(row.json))) {
            throw new Error(STALE);
        }
        if (base !== undefined && base !== null
            && (!Array.isArray(base) || !isDeepStrictEqual(asSent(base), asSent(current.sections ?? [])))) {
            throw new Error(`race ${key}: its sections were changed since this page loaded them (another tab?): reload the page, then save`);
        }
        // A section holds the seconds fromS <= s < toS (score.mjs sectionFigures): it may end at the race's end N.
        const N = referenceOf(inputs, key).N;
        for (const s of checked.sections) {
            if (s.toS > N) {
                throw new Error(`race ${key}: section ${s.kind} ${s.fromS}-${s.toS} ends after the race's end at ${N} s`);
            }
        }
        updateRacesFile(dataDir, data => put(data, checked.sections));
        const race = readRaces(fs.readFileSync(file, 'utf8'), {base: dataDir}).races.find(r => r.key === key);
        inputs.prepare('UPDATE races SET json = ? WHERE key = ?').run(JSON.stringify(pathFree(race)), key);
    } finally {
        inputs.close();
    }
    if (!fs.existsSync(path.join(dataDir, RUNS_FILE))) {
        return {sections: checked.sections, rescored: null};
    }
    try {
        return {sections: checked.sections, rescored: rescore({dataDir})};
    } catch (e) {
        const plain = e instanceof Error && e.constructor === Error;
        return {sections: checked.sections, rescored: null, rescoreError: plain ? e.message : 'internal error'};
    }
}
