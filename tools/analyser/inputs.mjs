// The analyser's input store: everything a later run needs of a race, read once from the local race
// folder into two SQLite files. race-inputs.sqlite holds the recordings (names stripped), the plans,
// the references, the routes and the list of views, with the riders' Zwift ids: it stays on this Mac.
// race-positions.sqlite holds positions only (a plan position k, never an id) and is the file that
// may be looked at and passed on. `importAll` rebuilds both from scratch (written under a temp name,
// renamed over the old ones only when everything worked); `loadView` hands a runner one view ready
// to replay: a recorder's own recording, or a made-up one re-centred on another rider of the plan.
// node:sqlite is still experimental in Node 22: it prints one ExperimentalWarning per process.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {parseRecording, readPlan} from '../ride-report/load.mjs';
import {racePositions} from '../race-ref/reference.mjs';
import {readRecording} from '../ride-report/report.mjs';
import {readRaces, viewId} from './flags.mjs';
import {VIEW_VERSION, stripNames, rebase, toText} from './views.mjs';

// Bump when the tables or what they hold change, so a stored file is known to be out of date (openInputs refuses it).
// 2: views.input_sha, rider_s seconds rounded as the runner rounds them.
export const IMPORT_VERSION = 2;
export const INPUTS_FILE = 'race-inputs.sqlite';
export const POSITIONS_FILE = 'race-positions.sqlite';
export const inputsVersion = () => `${IMPORT_VERSION}.${VIEW_VERSION}`;

const INPUTS_SCHEMA = `
    CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE races (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE recordings (id TEXT PRIMARY KEY, race TEXT NOT NULL, idx INTEGER NOT NULL,
        sha256 TEXT NOT NULL, head TEXT NOT NULL, n_ticks INTEGER NOT NULL);
    CREATE TABLE ticks (recording TEXT NOT NULL, i INTEGER NOT NULL, ts INTEGER NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (recording, i));
    CREATE TABLE plans (race TEXT NOT NULL, sig TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (race, sig));
    CREATE TABLE plan_pos (race TEXT NOT NULL, pos INTEGER NOT NULL, rider TEXT NOT NULL, PRIMARY KEY (race, pos));
    CREATE TABLE refs (race TEXT PRIMARY KEY, json TEXT NOT NULL, sha256 TEXT NOT NULL);
    CREATE TABLE routes (race TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE views (id TEXT PRIMARY KEY, race TEXT NOT NULL, recording TEXT NOT NULL, pos INTEGER NOT NULL,
        rider TEXT NOT NULL, cov_s INTEGER NOT NULL, version TEXT NOT NULL, input_sha TEXT NOT NULL);
    CREATE TABLE proposals (race TEXT PRIMARY KEY, version TEXT NOT NULL, json TEXT NOT NULL, created TEXT NOT NULL);
`;

const POSITIONS_SCHEMA = `
    CREATE TABLE views (id TEXT PRIMARY KEY, race TEXT NOT NULL, recording TEXT NOT NULL, pos INTEGER NOT NULL,
        made INTEGER NOT NULL, cov_s INTEGER NOT NULL, validated INTEGER NOT NULL);
    CREATE TABLE rider_s (race TEXT NOT NULL, recording TEXT NOT NULL, s INTEGER NOT NULL, pos INTEGER NOT NULL,
        power REAL, draft REAL, speed REAL, gap_m REAL, event_m REAL, grade REAL, altitude REAL,
        PRIMARY KEY (race, recording, s, pos));
`;

// The race as stored: every file path is null. Paceline's recordings are named after the recorder
// (paceline-<team>-<stamp>-<name>.jsonl), so a path would carry a rider's name into the stored files.
// A caller that needs a path reads races.json through flags.mjs.
export function pathFree(race) {
    return {
        ...race,
        reference: null,
        route: null,
        plans: Object.fromEntries(Object.keys(race.plans).map(sig => [sig, null])),
        recordings: race.recordings.map(r => ({...r, file: null})),
    };
}

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const num = v => (Number.isFinite(v) ? v : null);
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The reference second of a tick at ts: rounded, the runner's rule (race-ref/engines.mjs runTurns).
export const riderSecond = (ts, t0) => Math.round((ts - t0) / 1000);


// The fingerprint of everything a replay of one view reads from the input store (loadView, and the runner's plan and
// positions from the reference): the sha256 of the recording file's bytes, the rider the view is seen from, VIEW_VERSION
// (how a made-up view is built), the race's plans as stored ([[sig, json]] by sig), the route as stored (or null) and the
// sha256 of the reference file. Any of them changed, the view's stored figures are stale (runs.mjs compares it); the
// sections and flags are not in it (rescore re-scores those without a replay). 64 hex; it is never printed.
export function viewFingerprint({recSha, rider, plans, route, refSha}) {
    return sha256(JSON.stringify([recSha, String(rider), VIEW_VERSION, plans, route, refSha]));
}


function openNew(file) {
    fs.rmSync(file, {force: true});
    const db = new DatabaseSync(file);
    // The file is built under a temp name and thrown away on any error: no journal, no syncing.
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
    return db;
}


// The reference of a race as {text, json}: the file must hold the grid its positions are numbered on.
function readReference(race) {
    const buf = fs.readFileSync(race.reference);
    const json = JSON.parse(buf.toString('utf8'));
    if (json.planSig === undefined) {
        throw new Error('the reference has no planSig (made by an older race-ref): build it again');
    }
    if (!Number.isFinite(json.t0) || !Number.isInteger(json.N)) {
        throw new Error('the reference has no t0 and N');
    }
    return {sha: sha256(buf), json};
}


// One plan file as the engine plan, names stripped. The key of races.json is the plan's code (as --plan
// SIG=file gives it).
function readOnePlan(file, sig) {
    return stripNames({...readPlan(fs.readFileSync(file, 'utf8')).plan, sig});
}


// Every file path a race names (recordings, plans, reference, route), longest first.
function racePaths(race) {
    return [race.reference, race.route, ...Object.values(race.plans), ...race.recordings.map(r => r.file)]
        .filter(Boolean).sort((a, b) => b.length - a.length);
}


// Why reading a race's file failed, in a few words and without any path: Paceline names a recording after its
// recorder (paceline-<team>-<stamp>-<name>.jsonl), and Node's own messages repeat the path (ENOENT: ..., open '<path>').
// A JSON error is not quoted either: Node 22 quotes a piece of the file's text. Anything else: the first line of its
// message with the race's paths, their file names, dataDir and any other absolute path taken out.
export function shortReason(e, {paths = [], dataDir = null} = {}) {
    const code = typeof e?.code === 'string' ? e.code : null;
    if (code === 'ENOENT') {
        return 'file not found';
    }
    if (code === 'EACCES' || code === 'EPERM') {
        return 'no permission to read the file';
    }
    if (code === 'EISDIR') {
        return 'a folder, not a file';
    }
    if (code?.startsWith('Z_')) {
        return 'not a valid gzip file';
    }
    if (code) {
        return `cannot read the file (${code})`;
    }
    if (e instanceof SyntaxError) {
        return 'not valid JSON';
    }
    let text = String(e?.message ?? e).split('\n')[0];
    for (const p of [...paths, ...paths.map(f => path.basename(f)), dataDir].filter(Boolean)) {
        text = text.split(p).join('<file>');
    }
    return text.replace(/(?:[A-Za-z]:)?[\\/][^\s'"`]*[\\/][^\s'"`]*/g, '<file>');
}


// One recording as stored: {head, ticks} without names, the hash of the file's bytes, the recorder's id.
function readOneRecording(file) {
    const sha = sha256(fs.readFileSync(file));
    const parsed = parseRecording(readRecording(file));
    const head = stripNames(parsed.head);
    const ticks = stripNames(parsed.ticks);
    // As the ride report names the recorder.
    const selfId = String(head.selfId ?? ticks.find(t => t.selfId)?.selfId ?? '');
    return {sha, head, ticks, selfId};
}


// A temp file of an import stopped half way (Ctrl-C: no clean-up ran) is removed once it is this old; a newer one may
// belong to an import that is still writing.
const TMP_MAX_AGE_MS = 3600 * 1000;


// Removes the <store>.tmp-* files of both stores in dataDir older than TMP_MAX_AGE_MS.
function removeOldTemps(dataDir, now = Date.now()) {
    const prefixes = [INPUTS_FILE, POSITIONS_FILE].map(f => `${f}.tmp-`);
    for (const name of fs.readdirSync(dataDir)) {
        if (!prefixes.some(p => name.startsWith(p))) {
            continue;
        }
        const file = path.join(dataDir, name);
        try {
            if (fs.statSync(file).mtimeMs < now - TMP_MAX_AGE_MS) {
                fs.rmSync(file, {force: true});
            }
        } catch {
            // gone meanwhile
        }
    }
}


// Rebuilds both files in dataDir from races.json there (old temp files of a stopped import removed first). Returns
// the counts.
export function importAll({dataDir}) {
    let text;
    try {
        text = fs.readFileSync(path.join(dataDir, 'races.json'), 'utf8');
    } catch (e) {
        throw new Error(`cannot read races.json in ${dataDir}: ${e.message}`);
    }
    const {races} = readRaces(text, {base: dataDir});
    removeOldTemps(dataDir);
    const finals = [INPUTS_FILE, POSITIONS_FILE].map(f => path.join(dataDir, f));
    const temps = finals.map(f => `${f}.tmp-${process.pid}`);
    const dbs = [];
    try {
        const inputs = openNew(temps[0]);
        dbs.push(inputs);
        const positions = openNew(temps[1]);
        dbs.push(positions);
        inputs.exec(INPUTS_SCHEMA);
        positions.exec(POSITIONS_SCHEMA);
        const count = {races: 0, recordings: 0, views: 0};
        const put = (db, sql) => {
            const st = db.prepare(sql);
            return (...a) => st.run(...a);
        };
        const inRace = put(inputs, 'INSERT INTO races VALUES (?, ?)');
        const inRec = put(inputs, 'INSERT INTO recordings VALUES (?, ?, ?, ?, ?, ?)');
        const inTick = put(inputs, 'INSERT INTO ticks VALUES (?, ?, ?, ?)');
        const inPlan = put(inputs, 'INSERT INTO plans VALUES (?, ?, ?)');
        const inPos = put(inputs, 'INSERT INTO plan_pos VALUES (?, ?, ?)');
        const inRef = put(inputs, 'INSERT INTO refs VALUES (?, ?, ?)');
        const inRoute = put(inputs, 'INSERT INTO routes VALUES (?, ?)');
        const inView = put(inputs, 'INSERT INTO views VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        const poView = put(positions, 'INSERT INTO views VALUES (?, ?, ?, ?, ?, ?, ?)');
        const poRider = put(positions, 'INSERT INTO rider_s VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const version = inputsVersion();
        inputs.prepare('INSERT INTO meta VALUES (?, ?)').run('import_version', String(IMPORT_VERSION));
        inputs.prepare('INSERT INTO meta VALUES (?, ?)').run('view_version', String(VIEW_VERSION));

        for (const race of races) {
            const key = race.key;
            const n = race.recordings.length;
            // A file's error names the race and the file's part (the recording by its view id, a plan by its code),
            // never its path: see shortReason.
            const paths = racePaths(race);
            const wrap = (what, fn) => {
                try {
                    return fn();
                } catch (e) {
                    throw new Error(`race ${key}: ${what}: ${shortReason(e, {paths, dataDir})}`);
                }
            };
            const ref = wrap('reference', () => readReference(race));
            const plans = Object.fromEntries(Object.entries(race.plans).map(([sig, file]) => [sig, wrap(`plan ${sig}`, () => readOnePlan(file, sig))]));
            const recs = race.recordings.map(r => wrap(`recording ${r.view}`, () => readOneRecording(r.file)));
            // The positions are those of the plan the reference was built on (score.mjs numbers them the
            // same way), or with live plans the race positions over every plan it ran (racePositions): a plan file of
            // the race first, else the plan a recording's head holds. By position, so the views keep their order.
            const planOfSig = sig => plans[sig] ?? recs.map(r => r.head)
                .find(h => Array.isArray(h.plan?.riders) && (h.plan.sig ?? h.planSig ?? null) === sig)?.plan ?? null;
            let placed;
            try {
                placed = racePositions(ref.json, planOfSig);
            } catch (e) {
                throw new Error(`race ${key}: ${e.message.replace('which the recording does not hold', 'which neither the race\'s plans nor a recording holds')}`);
            }
            const posOf = new Map(Object.entries(placed.pos).sort((a, b) => a[1] - b[1]));
            const route = race.route ? wrap('route', () => JSON.parse(fs.readFileSync(race.route, 'utf8'))) : null;

            inRace(key, JSON.stringify(pathFree(race)));
            inRef(key, JSON.stringify(ref.json), ref.sha);
            // The plans and the route as stored (and as loadView hands them on), for the views' fingerprints.
            const planRows = Object.entries(plans).map(([sig, p]) => [sig, JSON.stringify(p)]).sort((a, b) => byName(a[0], b[0]));
            const routeText = route ? JSON.stringify(route) : null;
            for (const [sig, text] of planRows) {
                inPlan(key, sig, text);
            }
            if (routeText !== null) {
                inRoute(key, routeText);
            }
            for (const [id, pos] of posOf) {
                inPos(key, pos, id);
            }

            race.recordings.forEach((rec, idx) => {
                const {sha, head, ticks, selfId} = recs[idx];
                const id = rec.view;
                inputs.exec('BEGIN');
                positions.exec('BEGIN');
                inRec(id, key, idx, sha, JSON.stringify(head), ticks.length);
                ticks.forEach((t, i) => inTick(id, i, t.ts, JSON.stringify(t)));
                // Per reference second the last tick's rows, plan riders only, as recorded (the gap is the
                // recorder's own: rider_s is per recording, not per view). A tick's second is rounded, as the
                // runner (race-ref/engines.mjs runTurns) and the reference (race-ref/input.mjs) put it.
                const last = new Map();
                for (const t of ticks) {
                    const s = riderSecond(t.ts, ref.json.t0);
                    if (s >= 0 && s < ref.json.N) {
                        last.set(s, t);
                    }
                }
                for (const [s, t] of last) {
                    for (const r of t.riders) {
                        const pos = posOf.get(String(r.id));
                        if (pos !== undefined) {
                            poRider(key, id, s, pos, num(r.power), num(r.draft), num(r.speed), num(r.gapDistance),
                                num(r.eventDistance), num(r.grade), num(r.altitude));
                        }
                    }
                }
                const view = (vid, pos, rider, made) => {
                    const cov = rebase({head, ticks}, rider).coverage.seconds;
                    if (made && cov <= 0) {
                        return;
                    }
                    inView(vid, key, id, pos, rider, cov, version,
                           viewFingerprint({recSha: sha, rider, plans: planRows, route: routeText, refSha: ref.sha}));
                    poView(vid, key, id, pos, made ? 1 : 0, cov, race.validatedViews.includes(vid) ? 1 : 0);
                    count.views++;
                };
                view(id, posOf.get(selfId) ?? 0, selfId, false);
                for (const [rider, pos] of posOf) {
                    if (rider !== selfId) {
                        view(viewId(key, idx, n, pos), pos, rider, true);
                    }
                }
                inputs.exec('COMMIT');
                positions.exec('COMMIT');
                count.recordings++;
            });
            count.races++;
        }
        for (const db of dbs.splice(0)) {
            db.close();
        }
        temps.forEach((t, i) => fs.renameSync(t, finals[i]));
        return count;
    } catch (e) {
        for (const db of dbs) {
            try {
                db.close();
            } catch {
                // already closed
            }
        }
        for (const t of temps) {
            fs.rmSync(t, {force: true});
        }
        throw e;
    }
}


// The input file, read-only. The caller closes it.
export function openInputs(dataDir) {
    const file = path.join(dataDir, INPUTS_FILE);
    if (!fs.existsSync(file)) {
        throw new Error(`${file} does not exist: import the race data first`);
    }
    const db = new DatabaseSync(file, {readOnly: true});
    let version = null;
    try {
        version = db.prepare('SELECT v FROM meta WHERE k = ?').get('import_version')?.v ?? null;
    } catch {
        // no meta table: not an input store of this tool
    }
    if (version !== String(IMPORT_VERSION)) {
        db.close();
        throw new Error(`${file} was made by another import (version ${version ?? 'none'}, today ${IMPORT_VERSION}): run import again`);
    }
    return db;
}


// The views as [{id, race, recording, pos, covS, inputSha}], in the order they were made (a recording's own
// view, then its made-up ones); only those of `race` when given.
export function listViews(db, {race = null} = {}) {
    const rows = race === null
        ? db.prepare('SELECT * FROM views ORDER BY rowid').all()
        : db.prepare('SELECT * FROM views WHERE race = ? ORDER BY rowid').all(race);
    return rows.map(v => ({id: v.id, race: v.race, recording: v.recording, pos: v.pos, covS: v.cov_s, inputSha: v.input_sha}));
}


// One view ready to replay: {race, rec, pos, made, text, plans, route, ref, inputSha}. race is the race as
// races.json gave it (normalized) with every file path null (see pathFree), rec its recording entry (file null too), text the recording file's text (a made-up
// view is built here, not stored), plans [{sig, text}] for ride-report's analyse, route the route
// or null, ref the reference.
export function loadView(db, id) {
    const v = db.prepare('SELECT * FROM views WHERE id = ?').get(id);
    if (!v) {
        throw new Error(`unknown view ${id}`);
    }
    const race = JSON.parse(db.prepare('SELECT json FROM races WHERE key = ?').get(v.race).json);
    const rec = race.recordings.find(r => r.view === v.recording);
    const head = JSON.parse(db.prepare('SELECT head FROM recordings WHERE id = ?').get(v.recording).head);
    const ticks = db.prepare('SELECT json FROM ticks WHERE recording = ? ORDER BY i').all(v.recording).map(t => JSON.parse(t.json));
    const made = v.id !== v.recording;
    const text = toText(made ? rebase({head, ticks}, v.rider) : {head, ticks});
    const plans = db.prepare('SELECT sig, json FROM plans WHERE race = ? ORDER BY sig').all(v.race)
        .map(p => ({sig: p.sig, text: p.json}));
    const route = db.prepare('SELECT json FROM routes WHERE race = ?').get(v.race);
    const ref = JSON.parse(db.prepare('SELECT json FROM refs WHERE race = ?').get(v.race).json);
    return {race, rec, pos: v.pos, made, text, plans, route: route ? JSON.parse(route.json) : null, ref, inputSha: v.input_sha};
}
