// The analyser's reference runs, the cleanup of trial runs and new races. The reference runs are kept for good (v0.2.13,
// the first and simplest rules; the head of next; and the runs races.json names under `references`, such as the beta a
// race was ridden with; user, 4 Dec 2026: the releases between are out); every other run is a trial and goes after
// CLEANUP_DAYS days, once its branch was merged into next or deleted, or at once when it is a release run (a bare tag)
// that is not kept. Of a kept identity only its newest run stays. addRace puts a new race into
// races.json and the input store. Nothing here prints or throws a recording's file path or name (Paceline names a
// recording after its recorder): a recording is `recording <index>` of a race key.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {run as buildReference} from '../race-ref/race-ref.mjs';
import {readRaces} from './flags.mjs';
import {racesText, updateRacesFile} from './racesfile.mjs';
import {canonicalIdentity, isEngineName, parseIdentity} from './identity.mjs';
import {RUNS_FILE, openRuns, runnerHash} from './runs.mjs';
import {resolveEngine} from './engines.mjs';
import {importAll, openInputs, listViews, shortReason} from './inputs.mjs';
import {raceContext, isCounted} from './query.mjs';

export const CLEANUP_DAYS = 14;
// An engine folder of a crashed extraction (engines.mjs: .tmp-<engine>-<pid>) is left alone for this long.
const TMP_MAX_AGE_MS = 3600 * 1000;
const FIRST_RELEASE = 'v0.2.13';
const TAG_RE = /^v\d+\.\d+\.\d+$/;      // a release run: a bare tag, no settings
const COMMIT_ENGINE_RE = /^[0-9a-f]{12}$/;
const FULL_COMMIT_RE = /^[0-9a-f]{40}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// This checkout: today's runner hash is that of the code that runs.
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));


function readReferences(dataDir) {
    const file = path.join(dataDir, 'races.json');
    return fs.existsSync(file) ? readRaces(fs.readFileSync(file, 'utf8'), {base: dataDir}).references : [];
}


// The identity a named reference's `run` means: `#<id>` (that run's identity), `next` (next's head), else an identity.
function namedIdentity(ref, {repo, db, dataDir}) {
    try {
        if (ref.run.startsWith('#')) {
            const id = Number(ref.run.slice(1));
            let own = null;
            let source = db;
            if (!source && fs.existsSync(path.join(dataDir, RUNS_FILE))) {
                own = openRuns(dataDir);
                source = own;
            }
            try {
                const row = Number.isInteger(id) && source ? source.prepare('SELECT identity FROM runs WHERE id = ?').get(id) : null;
                if (!row) {
                    throw new Error(`no run ${ref.run}`);
                }
                return row.identity;
            } finally {
                own?.close();
            }
        }
        return ref.run === 'next' ? resolveEngine('next', {repo}).engine : canonicalIdentity(ref.run);
    } catch (e) {
        throw new Error(`references: ${ref.name}: ${e.message}`);
    }
}


// The runs kept for good, as [{identity, why}]: v0.2.13, the head of next (its 12 hex), then each races.json reference
// (an identity is listed once, under its first reason). db: the run store when the caller has it open (a reference by
// `#id` needs it).
export function referenceList({dataDir, repo, db = null}) {
    const list = [{identity: FIRST_RELEASE, why: 'release'}];
    list.push({identity: resolveEngine('next', {repo}).engine, why: 'next head'});
    for (const ref of readReferences(dataDir)) {
        list.push({identity: namedIdentity(ref, {repo, db, dataDir}), why: `named ${ref.name}`});
    }
    return list.filter((r, i) => list.findIndex(x => x.identity === r.identity) === i);
}


// The reference list with the state of each: `present` (a done run of today's runner whose counted views all have
// figures on the view's inputs as the input store holds them today: its fingerprint), `stale` (a run exists but of
// another runner, or a counted view is missing or on older inputs) or `missing` (no run). Figures of a view the input
// store no longer has (gone) are not looked at: they make nothing present. Adds `state` to every entry.
export function referenceStates(list, {dataDir, runner = null}) {
    const today = runner ?? runnerHash(ROOT);
    const file = path.join(dataDir, RUNS_FILE);
    if (!fs.existsSync(file)) {
        return list.map(r => ({...r, state: 'missing'}));
    }
    const db = openRuns(dataDir);
    let inputs = null;
    try {
        let counted = null;
        const countedViews = () => {
            if (!counted) {
                inputs ??= openInputs(dataDir);
                const {races} = raceContext(inputs);
                counted = listViews(inputs).filter(v => isCounted(races.get(v.race), v.id))
                    .map(v => ({view: v.id, inputSha: v.inputSha}));
            }
            return counted;
        };
        return list.map(r => {
            const rows = db.prepare('SELECT id, runner, status FROM runs WHERE identity = ?').all(r.identity);
            if (!rows.length) {
                return {...r, state: 'missing'};
            }
            const mine = rows.find(x => x.runner === today);
            if (mine?.status !== 'done') {
                return {...r, state: 'stale'};
            }
            const have = new Map(db.prepare('SELECT view, input_sha FROM figures WHERE run = ?').all(mine.id).map(f => [f.view, f.input_sha]));
            return {...r, state: countedViews().every(v => have.get(v.view) === v.inputSha) ? 'present' : 'stale'};
        });
    } finally {
        inputs?.close();
        db.close();
    }
}


// Whether `repo` has a commit; its output when it ran at all.
function git(repo, ...args) {
    const r = spawnSync('git', ['-C', repo, ...args], {encoding: 'utf8'});
    return {status: r.status, out: String(r.stdout ?? '').trim()};
}


// The runs to delete, as [{id, identity, reason}] by id: those whose identity is no reference and that are older than
// CLEANUP_DAYS, whose commit next contains (but is not next's head: 'merged into next') or that no local branch contains
// ('branch deleted'), the first reason in that order. A tag engine is judged by age only, a commit engine without a
// stored commit (commit_sha) as well.
export function cleanupList(db, {dataDir, repo, now = Date.now()}) {
    const keep = new Set(referenceList({dataDir, repo, db}).map(r => r.identity));
    const head = git(repo, 'rev-parse', '--verify', '--quiet', 'next^{commit}').out;
    const limit = now - CLEANUP_DAYS * 24 * 3600 * 1000;
    const out = [];
    const rows = db.prepare('SELECT id, identity, engine, commit_sha, created FROM runs ORDER BY id').all();
    const newest = new Map(rows.map(r => [r.identity, r.id]));    // ordered by id: the last one wins
    for (const r of rows) {
        if (keep.has(r.identity)) {
            if (newest.get(r.identity) !== r.id) {
                out.push({id: r.id, identity: r.identity, reason: `superseded by #${newest.get(r.identity)}`});
            }
            continue;
        }
        let reason = null;
        if (Date.parse(r.created) < limit) {
            reason = `older than ${CLEANUP_DAYS} days`;
        } else if (TAG_RE.test(r.identity)) {
            reason = 'release not kept';
        } else if (COMMIT_ENGINE_RE.test(r.engine) && FULL_COMMIT_RE.test(r.commit_sha ?? '')) {
            if (r.commit_sha !== head && git(repo, 'merge-base', '--is-ancestor', r.commit_sha, 'next').status === 0) {
                reason = 'merged into next';
            } else if (git(repo, 'branch', '--contains', r.commit_sha, '--format=%(refname:short)').out === '') {
                reason = 'branch deleted';
            }
        }
        if (reason) {
            out.push({id: r.id, identity: r.identity, reason});
        }
    }
    return out;
}


// Deletes the runs of `list` with their outputs and figures, VACUUMs, then removes from <dataDir>/engines every folder
// whose name is an engine name that no remaining run uses and that is no reference engine, and every .tmp-* folder older
// than an hour (a crashed extraction). Any other name (next-2c264cc) is never touched. Returns {runs, engines}: how many
// of each were removed.
export function cleanup(db, list, {dataDir, repo, now = Date.now()}) {
    const refEngines = new Set(referenceList({dataDir, repo, db}).map(r => parseIdentity(r.identity).engine));
    db.exec('BEGIN');
    try {
        for (const {id} of list) {
            db.prepare('DELETE FROM outputs WHERE run = ?').run(id);
            db.prepare('DELETE FROM figures WHERE run = ?').run(id);
            db.prepare('DELETE FROM runs WHERE id = ?').run(id);
        }
        db.exec('COMMIT');
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
    db.exec('VACUUM');
    const used = new Set(db.prepare('SELECT DISTINCT engine FROM runs').all().map(r => r.engine));
    const root = path.join(dataDir, 'engines');
    let engines = 0;
    if (fs.existsSync(root)) {
        for (const e of fs.readdirSync(root, {withFileTypes: true})) {
            if (!e.isDirectory()) {
                continue;
            }
            const dir = path.join(root, e.name);
            const unused = isEngineName(e.name) && !used.has(e.name) && !refEngines.has(e.name);
            const leftover = e.name.startsWith('.tmp-') && fs.statSync(dir).mtimeMs < now - TMP_MAX_AGE_MS;
            if (unused || leftover) {
                fs.rmSync(dir, {recursive: true, force: true});
                engines++;
            }
        }
    }
    return {runs: list.length, engines};
}


function isFile(p) {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}


// A new race: its reference is built (race-ref) into <dataDir>/<key>/reference, races.json (an array, or
// {races, references}, kept in its form with its indent, default one space, and its trailing newline) gets the entry
// {key, recordings, reference, plans, route?, role: '', train: false} with absolute paths after a backup copy
// races.json.bak-<yyyymmdd-hhmmss> (racesfile.mjs updateRacesFile), then the input store is rebuilt. recordings: files;
// plans: [{sig, file}]; route: a file or null; livePlans: the reference judges each second on the plan the recordings
// ran then (race-ref --live-plans: a plan replaced mid-race). A key races.json has is refused. Returns the new race as
// flags.mjs reads it. If the import fails the new entry stays in races.json (fix the files, run `import`), and the error says so.
export function addRace({dataDir, key, recordings, plans, route = null, livePlans = false}) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) {
        throw new Error('add-race: the key must be letters, digits, - and _ (starting with a letter or digit)');
    }
    const file = path.join(dataDir, 'races.json');
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        throw new Error(`add-race: cannot read races.json in ${dataDir}`);
    }
    const {races} = readRaces(text, {base: dataDir});
    // A key differing only in case is the same folder on macOS: refused as well.
    if (races.some(r => r.key.toLowerCase() === key.toLowerCase())) {
        throw new Error(`race ${key} already exists in races.json (keys are compared ignoring case)`);
    }
    // The reference folder is never reused: not when it is on disk (whatever the case of its name), not when a race's
    // reference file already sits in it.
    const refDir = path.join(dataDir, key, 'reference');
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const onDisk = fs.readdirSync(dataDir).some(n => same(n, key) && fs.existsSync(path.join(dataDir, n, 'reference')));
    if (fs.existsSync(refDir) || onDisk || races.some(r => same(path.dirname(r.reference), refDir))) {
        throw new Error(`race ${key}: the reference folder ${key}/reference is already in use: choose another key`);
    }
    if (!Array.isArray(recordings) || !recordings.length) {
        throw new Error(`race ${key}: at least one recording is needed`);
    }
    const recFiles = recordings.map(f => path.resolve(f));
    recFiles.forEach((f, i) => {
        if (!isFile(f)) {
            throw new Error(`race ${key}: recording ${i}: file not found`);
        }
    });
    const planFiles = {};
    for (const {sig, file: f} of plans ?? []) {
        if (typeof sig !== 'string' || !sig) {
            throw new Error(`race ${key}: a plan needs its code`);
        }
        if (Object.hasOwn(planFiles, sig)) {
            throw new Error(`race ${key}: plan ${sig} given twice`);
        }
        if (!isFile(path.resolve(f))) {
            throw new Error(`race ${key}: plan ${sig}: file not found`);
        }
        planFiles[sig] = path.resolve(f);
    }
    if (route !== null && !isFile(path.resolve(route))) {
        throw new Error(`race ${key}: route: file not found`);
    }
    const entry = {key, recordings: recFiles, reference: path.join(refDir, 'reference.json'), plans: planFiles,
                   ...(route === null ? {} : {route: path.resolve(route)}), role: '', train: false};
    const append = data => (Array.isArray(data) ? data : data.races).push(entry);
    const data = JSON.parse(text);
    append(data);
    const next = racesText(text, data);
    // The file must read again with the new entry before anything is built or written.
    readRaces(next, {base: dataDir});

    try {
        buildReference([...recFiles, ...Object.entries(planFiles).flatMap(([sig, f]) => ['--plan', `${sig}=${f}`]), '--out', refDir,
                        ...(livePlans ? ['--live-plans'] : [])],
                       {log: () => {}});
    } catch (e) {
        throw new Error(`race ${key}: reference: ${shortReason(e, {paths: [...recFiles, ...Object.values(planFiles)], dataDir})}`);
    }
    updateRacesFile(dataDir, append);
    try {
        importAll({dataDir});
    } catch (e) {
        throw new Error(`race ${key} was added to races.json, but the import failed (${e.message}): fix the files, then run import`);
    }
    return readRaces(next, {base: dataDir}).races.find(r => r.key === key);
}
