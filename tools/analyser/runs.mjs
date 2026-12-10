// The analyser's run store, race-runs.sqlite. A run is one engine (a release tag or a 12-hex commit) with the
// settings and mode switches that differ from its defaults: its identity string (identity.mjs). It replays every
// chosen view of the input store through runEngine, stores the per-second output and the figures, and is keyed by
// its identity and the runner hash: the hash of today's replay and scoring code (the files runnerFiles lists).
// A run is per view: a view that is done under today's runner and on today's inputs of the view is never replayed
// again; asking a done run for more views replays only the missing ones and those whose inputs changed since
// (figures.input_sha against the input store's fingerprint of the view: its recording, rider, plans, route and
// reference, see inputs.mjs viewFingerprint). A stored view that is no longer a view of its race in the input store
// (a recording dropped or added renames the views) is gone: it is kept, never replayed, and left out of every judgement.
// A run that stopped half way (running) or failed is run again from scratch under the same id. The file holds plan
// positions only: runEngine's out has no Zwift id and no name, and the views are named by race key and letter. rescore
// re-computes the section figures from the stored outputs when the confirmed sections of a race change, without a
// replay.
// node:sqlite is still experimental in Node 22: it prints one ExperimentalWarning per process.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {deflateRawSync, inflateRawSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {analyse} from '../ride-report/analyse.mjs';
import {runEngine} from '../race-ref/engines.mjs';
import {score, sectionFigures} from '../race-ref/score.mjs';
import {racePositions} from '../race-ref/reference.mjs';
import {SECTION_KINDS, countsIn, effectiveSections} from './flags.mjs';
import {canonicalIdentity, isEngineName, parseIdentity, modesToOpts} from './identity.mjs';
import {openInputs, listViews, loadView, inputsVersion} from './inputs.mjs';
import {resolveEngine, engineDir} from './engines.mjs';

export const RUNS_FILE = 'race-runs.sqlite';

// This checkout: the runner hash of the code that runs, and the repository engines are resolved in by default.
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

// What sectionFigures reads of out (its own loop and pullerFigures): rescore reads only these.
const SECTION_FIELDS = ['pul', 'disp', 'mine', 'toMy'];

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, identity TEXT NOT NULL, runner TEXT NOT NULL,
        inputs TEXT NOT NULL, engine TEXT NOT NULL, commit_sha TEXT, params TEXT NOT NULL, modes TEXT NOT NULL,
        created TEXT NOT NULL, note TEXT, tuned_on TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')), error TEXT,
        UNIQUE (identity, runner));
    CREATE TABLE IF NOT EXISTS outputs (run INTEGER NOT NULL, view TEXT NOT NULL, field TEXT NOT NULL, data BLOB NOT NULL,
        PRIMARY KEY (run, view, field));
    CREATE TABLE IF NOT EXISTS figures (run INTEGER NOT NULL, view TEXT NOT NULL, race TEXT NOT NULL, json TEXT NOT NULL,
        sections TEXT NOT NULL, ref_sha TEXT NOT NULL, input_sha TEXT NOT NULL, PRIMARY KEY (run, view));
`;
// figures.input_sha is the view's fingerprint the figures were made on: it decides whether they are current.
// figures.ref_sha (the reference file's sha256 then) is kept for looking at only: input_sha holds it too.

// The runner: the files a run executes. runnerFiles follows the static imports of tools/analyser/runs.mjs through
// tools/ (race-ref, ride-report, analyser); the pages/src files they import (the ride is built with this checkout's
// plan.mjs, planserver.mjs and rotation.mjs, FINISH_M and the checks' replays with the others) are listed but not
// followed: what those import in turn is the engine, which a run names by its identity. Dynamic import() is not
// followed either: the engine files runEngine loads from the extracted engine folder are never part of the runner.
// So the query, command and page code (query.mjs, ask.mjs, refs.mjs, web/) is not in it: editing it keeps every stored
// run current.
const RUNNER_ROOT = 'tools/analyser/runs.mjs';

// A static `import ... from '<spec>'`, `export ... from '<spec>'` or bare `import '<spec>'`.
const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)\s[^;'"`]*?from\s*(['"])([^'"]+)\1|(?:^|[\n;])\s*import\s*(['"])([^'"]+)\3/g;

// Plain string compare, so the order is the same on every machine (no locale).
function byName(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}


// The runner's files of repo, repo-relative with '/', sorted by plain string compare. A relative import that does not
// resolve to a file is an error naming the importing file.
export function runnerFiles(repo) {
    const seen = new Set();
    const todo = [RUNNER_ROOT];
    while (todo.length) {
        const file = todo.pop();
        if (seen.has(file)) {
            continue;
        }
        seen.add(file);
        if (!file.startsWith('tools/')) {
            continue;
        }
        let text;
        try {
            text = fs.readFileSync(path.join(repo, file), 'utf8');
        } catch (e) {
            throw new Error(`runner: ${file} missing in ${repo}`);
        }
        for (const m of text.matchAll(STATIC_IMPORT)) {
            const spec = m[2] ?? m[4];
            if (!spec.startsWith('./') && !spec.startsWith('../')) {
                continue;
            }
            const rel = path.relative(repo, path.resolve(repo, path.dirname(file), spec)).split(path.sep).join('/');
            if (!fs.existsSync(path.join(repo, rel)) || !fs.statSync(path.join(repo, rel)).isFile()) {
                throw new Error(`runner: ${file} imports ${spec}, which is not a file in ${repo}`);
            }
            todo.push(rel);
        }
    }
    return [...seen].sort(byName);
}


// sha256 over the runner's files (runnerFiles), sorted by repo-relative path: per file the path, a NUL byte, the
// content. The first 12 hex.
export function runnerHash(repo) {
    const h = crypto.createHash('sha256');
    for (const f of runnerFiles(repo)) {
        h.update(f);
        h.update('\0');
        h.update(fs.readFileSync(path.join(repo, f)));
    }
    return h.digest('hex').slice(0, 12);
}


// The runs file of dataDir. write: made when missing, with its tables; else read-only, and it must exist. The caller
// closes it.
export function openRuns(dataDir, {write = false} = {}) {
    const file = path.join(dataDir, RUNS_FILE);
    let db;
    if (!write) {
        if (!fs.existsSync(file)) {
            throw new Error(`${file} does not exist: no run was made yet`);
        }
        db = new DatabaseSync(file, {readOnly: true});
    } else {
        db = new DatabaseSync(file);
        db.exec(SCHEMA);
    }
    // A file made before figures had input_sha cannot tell changed inputs: refused, not silently trusted.
    if (!db.prepare('PRAGMA table_info(figures)').all().some(c => c.name === 'input_sha')) {
        db.close();
        throw new Error(`${file} was made by an older run store (figures without input_sha): remove it and run again`);
    }
    return db;
}


function inTransaction(db, fn) {
    db.exec('BEGIN');
    try {
        const r = fn();
        db.exec('COMMIT');
        return r;
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}


const pack = value => deflateRawSync(Buffer.from(JSON.stringify(value ?? null)));
const unpack = data => JSON.parse(inflateRawSync(data).toString('utf8'));


// The sections handed to sectionFigures, in precedence order (the first one holding a second wins): the unjudged
// seconds first (they never count), then the confirmed sections (proposed or by hand), then the chaos flag
// (chaosUntilS), so a confirmed section beats the old flag.
function judgedSections(race) {
    const all = effectiveSections(race);
    return [
        ...all.filter(s => s.kind === 'unjudged'),
        ...all.filter(s => s.source !== 'flag'),
        ...all.filter(s => s.source === 'flag' && s.kind !== 'unjudged'),
    ];
}


function racesOf(inputs) {
    return new Map(inputs.prepare('SELECT key, json FROM races').all().map(r => [r.key, JSON.parse(r.json)]));
}


// race key -> the sha256 of its reference file, as the input store holds it today.
function refShasOf(inputs) {
    return new Map(inputs.prepare('SELECT race, sha256 FROM refs').all().map(r => [r.race, r.sha256]));
}


// The state of a stored view's figures against the input store today: 'gone' (the view is no longer a view of that
// race: a recording dropped or added renames the views), 'stale' (made on other inputs: inputSha differs) or 'current'.
// views: Map view id -> {race, inputSha} (listViews).
export function figureState(views, {view, race, inputSha}) {
    const now = views.get(view);
    if (!now || now.race !== race) {
        return 'gone';
    }
    return now.inputSha === inputSha ? 'current' : 'stale';
}


// Whether a view takes part in any judgement: its recording is not excluded (a chaos-only one counts for chaos),
// and a made-up view only once it is validated (countsIn).
function counted(race, view) {
    return ['all', ...SECTION_KINDS].some(kind => countsIn(race, view, kind));
}


// The view ids a run replays, in the input store's order: 'counted', 'all' or a list of ids. races (a list of race
// keys, with 'counted' only): the counted views of those races.
function chooseViews(inputs, views, log, races = null) {
    const all = listViews(inputs);
    let ids;
    if (races !== null) {
        if (views !== 'counted') {
            throw new Error('run: races go with the counted views only');
        }
        const known = racesOf(inputs);
        const unknown = races.filter(k => !known.has(k));
        if (unknown.length) {
            throw new Error(`run: unknown race ${unknown.join(', ')}`);
        }
        ids = all.filter(v => races.includes(v.race) && counted(known.get(v.race), v.id)).map(v => v.id);
        if (!ids.length) {
            throw new Error('run: no views to run');
        }
        return ids;
    }
    if (views === 'all') {
        ids = all.map(v => v.id);
    } else if (views === 'counted') {
        const races = racesOf(inputs);
        ids = all.filter(v => counted(races.get(v.race), v.id)).map(v => v.id);
        for (const race of races.values()) {
            for (const v of race.validatedViews) {
                if (!all.some(x => x.id === v)) {
                    log(`race ${race.key}: validated view ${v} is not in the input store (no coverage), not run`);
                }
            }
        }
    } else if (Array.isArray(views)) {
        ids = [...new Set(views)];
        const unknown = ids.filter(id => !all.some(v => v.id === id));
        if (unknown.length) {
            throw new Error(`run: unknown view ${unknown.join(', ')}`);
        }
    } else {
        throw new Error('run: views must be \'counted\', \'all\' or a list of view ids');
    }
    if (!ids.length) {
        throw new Error('run: no views to run');
    }
    return ids;
}


// {dir, commit} of the identity's engine: the injected folder (tests, commit null), else the engine store's folder
// of the tag or commit as `repo` names it. An engine git cannot name any more (a tag deleted, a commit gone with its
// branch) whose folder <dataDir>/engines/<engine> is there is run from that frozen folder, commit null (the caller keeps
// the run's stored commit).
function engineOf(engine, {dataDir, repo, engineDirOf}) {
    if (engineDirOf) {
        return {dir: engineDirOf(engine), commit: null};
    }
    let resolved;
    try {
        resolved = resolveEngine(engine, {repo});
    } catch (e) {
        const frozen = path.join(dataDir, 'engines', engine);
        if (isEngineName(engine) && fs.existsSync(frozen)) {
            return {dir: frozen, commit: null};
        }
        throw e;
    }
    if (resolved.engine !== engine) {
        throw new Error(`run: engine ${engine} resolves to ${resolved.engine} in ${repo}`);
    }
    return {dir: engineDir(resolved, {dataDir, repo}), commit: resolved.commit};
}


// One view replayed as score.mjs run does it: the plan the reference was built on, positions by its riders' order,
// the reference's grid; a reference on live plans (ref.plans) replays the plan each tick ran, on the race positions
// (racePositions). Returns {race, out, figures, sections}.
async function replayView(inputs, viewId, {dir, params, modes, log}) {
    const v = loadView(inputs, viewId);
    const ref = v.ref;
    const {result, ride} = analyse(v.text, {plans: v.plans});
    if (!ride) {
        throw new Error(`view ${viewId}: no ticks in the recording`);
    }
    let placed;
    try {
        placed = racePositions(ref, sig => ride.plans.get(sig));
    } catch (e) {
        throw new Error(`view ${viewId}: ${e.message}`);
    }
    const {pos, plan, follow} = placed;
    const t0 = ref.t0 ?? result.overview.rollOff.at;
    const me = pos[String(ride.selfId)] ?? 0;
    // follow only when true: the call of a single-plan race stays as it was.
    const out = await runEngine(dir, ride, {N: ref.N, t0, pos, plan, ...(follow ? {follow} : {}), route: v.route, params,
                                            ...modesToOpts(modes), extras: true, warn: log});
    return {
        race: v.race.key,
        out,
        figures: score(ref, out, {me}),
        sections: sectionFigures(ref, out, {me, sections: judgedSections(v.race)}),
    };
}


// The out of runEngine as [field, value]: every top-level key but x, then x's keys as x.km, x.sig, ...
function outputRows(out) {
    const rows = Object.entries(out).filter(([k]) => k !== 'x');
    if (out.x) {
        rows.push(...Object.entries(out.x).map(([k, v]) => [`x.${k}`, v]));
    }
    return rows;
}


// Runs `identity` over the chosen views (see chooseViews; races: the counted views of those race keys only). Returns {id, identity (canonical), skipped, views (all
// asked for), ran (those replayed by this call)}. For a run that is done under this runner only the views without
// figures, or with figures on other inputs than the input store's fingerprint of the view today (input_sha), are replayed,
// under the same id; skipped when there is none. A run that is running or failed is run again from scratch. While it
// works the row is running (written before the first view); each view's outputs and figures are replaced in one
// transaction once its replay is finished; done after the last view; any error in a replay marks the run failed with
// the message and is thrown again.
export async function runIdentity(identity, {dataDir, repo = ROOT, views = 'counted', races = null, note = null, tunedOn = [],
                                             log = () => {}, engineDirOf = null, runner = null} = {}) {
    const canonical = canonicalIdentity(identity);
    const {engine, params, modes} = parseIdentity(canonical);
    const runnerId = runner ?? runnerHash(ROOT);
    const db = openRuns(dataDir, {write: true});
    let inputs = null;
    try {
        inputs = openInputs(dataDir);
        const ids = chooseViews(inputs, views, log, races);
        const refShas = refShasOf(inputs);
        const shaOf = new Map(listViews(inputs).map(v => [v.id, v.inputSha]));
        const row = db.prepare('SELECT id, status, commit_sha FROM runs WHERE identity = ? AND runner = ?').get(canonical, runnerId);
        const extend = row?.status === 'done';
        let todo = ids;
        if (extend) {
            const have = new Map(db.prepare('SELECT view, input_sha FROM figures WHERE run = ?').all(row.id).map(r => [r.view, r.input_sha]));
            todo = ids.filter(v => have.get(v) !== shaOf.get(v));
            if (!todo.length) {
                log(`run ${row.id} ${canonical}: done, not run again`);
                return {id: row.id, identity: canonical, skipped: true, views: ids, ran: []};
            }
        }
        const engined = engineOf(engine, {dataDir, repo, engineDirOf});
        const dir = engined.dir;
        const commit = engined.commit ?? row?.commit_sha ?? null;
        const fields = [runnerId, inputsVersion(), engine, commit, JSON.stringify(params), JSON.stringify(modes),
                        new Date().toISOString(), note, JSON.stringify(tunedOn)];
        const id = inTransaction(db, () => {
            if (extend) {
                // More views of a done run: its other views, its creation time and note stay as they are.
                db.prepare('UPDATE runs SET inputs = ?, commit_sha = ?, status = \'running\', error = NULL WHERE id = ?')
                    .run(inputsVersion(), commit, row.id);
                return row.id;
            }
            if (row) {
                db.prepare('DELETE FROM outputs WHERE run = ?').run(row.id);
                db.prepare('DELETE FROM figures WHERE run = ?').run(row.id);
                db.prepare(`UPDATE runs SET runner = ?, inputs = ?, engine = ?, commit_sha = ?, params = ?, modes = ?,
                            created = ?, note = ?, tuned_on = ?, status = 'running', error = NULL WHERE id = ?`).run(...fields, row.id);
                return row.id;
            }
            return Number(db.prepare(`INSERT INTO runs (identity, runner, inputs, engine, commit_sha, params, modes, created,
                                      note, tuned_on, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')`)
                .run(canonical, ...fields).lastInsertRowid);
        });
        // An empty tree is no settings: an engine that cannot take any (v0.2.13, v0.3.x) runs.
        const engineParams = Object.keys(params).length ? params : null;
        const putOutput = db.prepare('INSERT INTO outputs VALUES (?, ?, ?, ?)');
        const putFigures = db.prepare('INSERT INTO figures VALUES (?, ?, ?, ?, ?, ?, ?)');
        try {
            for (const [i, viewId] of todo.entries()) {
                log(`run ${id} ${canonical}: view ${viewId} (${i + 1}/${todo.length})`);
                const r = await replayView(inputs, viewId, {dir, params: engineParams, modes, log});
                inTransaction(db, () => {
                    db.prepare('DELETE FROM outputs WHERE run = ? AND view = ?').run(id, viewId);
                    db.prepare('DELETE FROM figures WHERE run = ? AND view = ?').run(id, viewId);
                    for (const [field, value] of outputRows(r.out)) {
                        putOutput.run(id, viewId, field, pack(value));
                    }
                    putFigures.run(id, viewId, r.race, JSON.stringify(r.figures), JSON.stringify(r.sections), refShas.get(r.race),
                                   shaOf.get(viewId));
                });
            }
            db.prepare('UPDATE runs SET status = \'done\' WHERE id = ?').run(id);
        } catch (e) {
            db.prepare('UPDATE runs SET status = \'failed\', error = ? WHERE id = ?').run(String(e?.message ?? e), id);
            throw e;
        }
        return {id, identity: canonical, skipped: false, views: ids, ran: todo};
    } finally {
        inputs?.close();
        db.close();
    }
}


// The runs, oldest first, as [{id, identity, runner, stale, engine, created, note, status, error, views}]. stale: made
// by another runner than `runner` (default today's, this checkout's runnerHash); views: the views with figures.
export function listRuns(db, {runner = null} = {}) {
    const today = runner ?? runnerHash(ROOT);
    return db.prepare(`SELECT r.*, (SELECT COUNT(DISTINCT f.view) FROM figures f WHERE f.run = r.id) AS n_views
                       FROM runs r ORDER BY r.id`).all().map(r => ({
        id: r.id, identity: r.identity, runner: r.runner, stale: r.runner !== today, engine: r.engine, created: r.created,
        note: r.note, status: r.status, error: r.error, views: r.n_views,
    }));
}


// The stored outputs of one view of a run as {field: value}: 'pul', 'toMy', ... and x's keys as 'x.km', 'x.sig', ...
// A field the run did not store (x of the old adapter, or no such key) is null; a view without any outputs is an error.
export function readOutput(db, runId, viewId, fields) {
    const get = db.prepare('SELECT data FROM outputs WHERE run = ? AND view = ? AND field = ?');
    const any = db.prepare('SELECT 1 FROM outputs WHERE run = ? AND view = ? LIMIT 1').get(runId, viewId);
    if (!any) {
        throw new Error(`run ${runId} has no outputs for view ${viewId}`);
    }
    const res = {};
    for (const f of fields) {
        const row = get.get(runId, viewId, f);
        res[f] = row ? unpack(row.data) : null;
    }
    return res;
}


// The figures of a run, in the order its views were run: [{view, race, figures (score), sections (sectionFigures)}].
export function readFigures(db, runId) {
    return db.prepare('SELECT view, race, json, sections FROM figures WHERE run = ? ORDER BY rowid').all(runId)
        .map(r => ({view: r.view, race: r.race, figures: JSON.parse(r.json), sections: JSON.parse(r.sections)}));
}


// The section figures of every stored view of every run again, from its stored outputs and the races' sections as the
// input store holds them today (after an import). Only `figures.sections` is written; the outputs and score's figures
// stay. A view replayed on other inputs than today's (input_sha: stale) is left alone: its outputs may be on another
// reference's grid or of another recording, and runIdentity replays it. A view that is gone from its race (figureState)
// is left alone as well. Returns {rescored, staleViews, goneViews}: the number of views re-scored and of those left
// alone.
export function rescore({dataDir}) {
    const db = openRuns(dataDir, {write: true});
    const inputs = openInputs(dataDir);
    try {
        const races = racesOf(inputs);
        const refs = new Map(inputs.prepare('SELECT race, json FROM refs').all().map(r => [r.race, JSON.parse(r.json)]));
        const views = new Map(listViews(inputs).map(v => [v.id, v]));
        const rows = db.prepare('SELECT run, view, race, input_sha FROM figures ORDER BY run, rowid').all();
        const counts = {rescored: 0, staleViews: 0, goneViews: 0};
        const put = db.prepare('UPDATE figures SET sections = ? WHERE run = ? AND view = ?');
        inTransaction(db, () => {
            for (const {run, view, race, input_sha: inputSha} of rows) {
                const state = figureState(views, {view, race, inputSha});
                if (state !== 'current') {
                    counts[state === 'gone' ? 'goneViews' : 'staleViews']++;
                    continue;
                }
                const out = readOutput(db, run, view, SECTION_FIELDS);
                const sections = sectionFigures(refs.get(race), out, {me: views.get(view).pos, sections: judgedSections(races.get(race))});
                put.run(JSON.stringify(sections), run, view);
                counts.rescored++;
            }
        });
        return counts;
    } finally {
        inputs.close();
        db.close();
    }
}
