// The analyser's reader for the local race list races.json: the races with their recordings, and the
// flags that say what each recording may be judged on (excluded, chaos only, unjudged seconds), the
// named references, the confirmed sections and the made-up views that were checked. Every later
// analyser module reads races through here, so a typo in the file is an error naming the race and
// the key, never a flag that is silently ignored.
import path from 'node:path';

export const SECTION_KINDS = ['chaos', 'hill', 'downhill', 'wrongPuller'];

const RACE_KEYS = ['key', 'recordings', 'reference', 'plans', 'role', 'train', 'route', 'unjudgedS', 'chaosUntilS',
    'wrongPlanUntilS', 'validatedViews', 'sections', 'sectionsAligner', 'note'];
const REC_KEYS = ['file', 'exclude', 'chaosOnly', 'note'];
const SECTION_KEYS = ['kind', 'fromS', 'toS', 'note', 'source'];
// 'flag' is only made by effectiveSections from the race's flags, never accepted from the file.
const FILE_SOURCES = ['proposed', 'hand'];
const LETTERS = 'abcdefghij';


function fail(where, msg) {
    throw new Error(`${where}: ${msg}`);
}


function checkKeys(obj, allowed, where) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        fail(where, 'must be an object');
    }
    for (const k of Object.keys(obj)) {
        if (!allowed.includes(k)) {
            fail(where, `unknown key "${k}"`);
        }
    }
}


function isSecond(v) {
    return Number.isInteger(v) && v >= 0;
}


function str(v, where, what) {
    if (typeof v !== 'string' || !v) {
        fail(where, `${what} must be a non-empty string`);
    }
    return v;
}


// A string or null (a missing or null value); an empty string is refused.
function strOrNull(v, where, what) {
    return v == null ? null : str(v, where, what);
}


// The id of one view of a race: the key, plus the recording's letter when the race has several
// recordings, plus `#pos` for a made-up view (the same recording seen from another rider's position).
export function viewId(key, idx, nRec, pos) {
    const base = nRec > 1 ? key + LETTERS[idx] : key;
    return pos == null ? base : `${base}#${pos}`;
}


function readRecording(raw, idx, nRec, key, base) {
    const where = `race ${key}: recording ${idx}`;
    const o = typeof raw === 'string' ? {file: raw} : raw;
    checkKeys(o, REC_KEYS, where);
    const file = path.resolve(base, str(o.file, where, 'file'));
    // A reason is required: an exclusion nobody can explain is how real races get dropped by accident.
    if ('exclude' in o && o.exclude !== null) {
        str(o.exclude, where, 'exclude (a reason)');
    }
    if (o.chaosOnly !== undefined && typeof o.chaosOnly !== 'boolean') {
        fail(where, 'chaosOnly must be true or false');
    }
    return {
        idx,
        file,
        exclude: o.exclude ?? null,
        chaosOnly: o.chaosOnly === true,
        note: strOrNull(o.note, where, 'note'),
        view: viewId(key, idx, nRec),
    };
}


function readSection(raw, i, key) {
    const where = `race ${key}: section ${i}`;
    checkKeys(raw, SECTION_KEYS, where);
    if (!SECTION_KINDS.includes(raw.kind)) {
        fail(where, `kind must be one of ${SECTION_KINDS.join(', ')}`);
    }
    for (const f of ['fromS', 'toS']) {
        if (!isSecond(raw[f])) {
            fail(where, `${f} must be a whole number of seconds, 0 or more`);
        }
    }
    if (raw.fromS >= raw.toS) {
        fail(where, 'fromS must be below toS');
    }
    if (!FILE_SOURCES.includes(raw.source)) {
        fail(where, `source must be one of ${FILE_SOURCES.join(', ')}`);
    }
    return {kind: raw.kind, fromS: raw.fromS, toS: raw.toS, note: strOrNull(raw.note, where, 'note'), source: raw.source};
}


function bySecond(a, b) {
    return a.fromS - b.fromS || a.toS - b.toS;
}


function readSections(list, key) {
    if (list === undefined) {
        return [];
    }
    if (!Array.isArray(list)) {
        fail(`race ${key}`, 'sections must be an array');
    }
    const out = list.map((s, i) => readSection(s, i, key)).sort(bySecond);
    for (let i = 1; i < out.length; i++) {
        const a = out[i - 1];
        const b = out[i];
        if (b.fromS < a.toS) {
            fail(`race ${key}`, `overlapping sections ${a.kind} ${a.fromS}-${a.toS} and ${b.kind} ${b.fromS}-${b.toS}`);
        }
    }
    return out;
}


function readUnjudged(v, key) {
    if (v === undefined) {
        return [];
    }
    const where = `race ${key}: unjudgedS`;
    if (!Array.isArray(v)) {
        fail(where, 'must be a list of [from, to] seconds');
    }
    return v.map(p => {
        if (!Array.isArray(p) || p.length !== 2 || !isSecond(p[0]) || !isSecond(p[1]) || p[0] >= p[1]) {
            fail(where, 'each entry must be [from, to], whole seconds, from below to');
        }
        return [p[0], p[1]];
    });
}


function secondOrNull(v, where, what) {
    if (v == null) {
        return null;
    }
    if (!isSecond(v)) {
        fail(where, `${what} must be a whole number of seconds, 0 or more`);
    }
    return v;
}


function readRace(raw, base) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        fail('races.json', 'a race must be an object');
    }
    const key = str(raw.key, 'races.json: a race', 'key');
    const where = `race ${key}`;
    checkKeys(raw, RACE_KEYS, where);
    if (!Array.isArray(raw.recordings) || !raw.recordings.length) {
        fail(where, 'recordings must be a non-empty array');
    }
    if (raw.recordings.length > LETTERS.length) {
        fail(where, `at most ${LETTERS.length} recordings`);
    }
    if (raw.train !== undefined && typeof raw.train !== 'boolean') {
        fail(where, 'train must be true or false');
    }
    const plans = {};
    if (raw.plans !== undefined) {
        if (!raw.plans || typeof raw.plans !== 'object' || Array.isArray(raw.plans)) {
            fail(where, 'plans must be an object of plan code to file');
        }
        for (const [sig, p] of Object.entries(raw.plans)) {
            plans[sig] = path.resolve(base, str(p, `${where}: plans`, sig));
        }
    }
    const views = raw.validatedViews ?? [];
    if (!Array.isArray(views) || views.some(v => typeof v !== 'string' || !v)) {
        fail(where, 'validatedViews must be a list of view ids');
    }
    if (raw.sectionsAligner != null && typeof raw.sectionsAligner !== 'number') {
        fail(where, 'sectionsAligner must be a number');
    }
    const n = raw.recordings.length;
    return {
        key,
        // '' is no role (ask.mjs add-race writes it for a race nobody has classified yet).
        role: raw.role === '' ? null : strOrNull(raw.role, where, 'role'),
        train: raw.train === true,
        route: raw.route == null ? null : path.resolve(base, str(raw.route, where, 'route')),
        reference: path.resolve(base, str(raw.reference, where, 'reference')),
        plans,
        flags: {
            unjudgedS: readUnjudged(raw.unjudgedS, key),
            chaosUntilS: secondOrNull(raw.chaosUntilS, where, 'chaosUntilS'),
            wrongPlanUntilS: secondOrNull(raw.wrongPlanUntilS, where, 'wrongPlanUntilS'),
        },
        recordings: raw.recordings.map((r, i) => readRecording(r, i, n, key, base)),
        validatedViews: [...views],
        sections: readSections(raw.sections, key),
        sectionsAligner: raw.sectionsAligner ?? null,
        note: strOrNull(raw.note, where, 'note'),
    };
}


function readReference(raw, i) {
    const where = `races.json: reference ${i}`;
    checkKeys(raw, ['name', 'run', 'note'], where);
    return {name: str(raw.name, where, 'name'), run: str(raw.run, where, 'run'), note: raw.note ?? null};
}


// text: the content of races.json, either the plain array of races or {races, references}. base:
// the folder relative paths in the file resolve against. Throws an Error naming the race and the key
// at fault.
export function readRaces(text, {base}) {
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new Error(`races.json is not valid JSON: ${e.message}`);
    }
    const list = Array.isArray(data) ? data : data?.races;
    if (!Array.isArray(list)) {
        fail('races.json', 'must be an array of races or {races, references}');
    }
    if (!Array.isArray(data)) {
        checkKeys(data, ['races', 'references'], 'races.json');
    }
    const refs = Array.isArray(data) ? [] : data.references ?? [];
    if (!Array.isArray(refs)) {
        fail('races.json', 'references must be an array');
    }
    const races = [];
    // Every recording's view id -> its race: a race key equal to another race's view id (X1b next to X1 with two
    // recordings) would give two views one id.
    const viewRace = new Map();
    for (const raw of list) {
        const race = readRace(raw, base);
        if (races.some(r => r.key === race.key)) {
            fail('races.json', `duplicate race key ${race.key}`);
        }
        for (const {view} of race.recordings) {
            const other = viewRace.get(view);
            if (other !== undefined) {
                fail('races.json', `races ${other} and ${race.key} both have view ${view}: choose another key`);
            }
            viewRace.set(view, race.key);
        }
        races.push(race);
    }
    return {races, references: refs.map(readReference)};
}


// The confirmed sections plus those the race's flags imply (chaosUntilS = chaos from the start,
// unjudgedS = seconds nobody judges), sorted by start. The flag ones are only derived here; they
// are never stored in the file.
export function effectiveSections(race) {
    const out = [...race.sections];
    if (race.flags.chaosUntilS > 0) {
        out.push({kind: 'chaos', fromS: 0, toS: race.flags.chaosUntilS, note: 'chaosUntilS', source: 'flag'});
    }
    for (const [fromS, toS] of race.flags.unjudgedS) {
        out.push({kind: 'unjudged', fromS, toS, note: 'unjudgedS', source: 'flag'});
    }
    return out.sort(bySecond);
}


// The recording a view id belongs to: the letter after the key, or the only recording.
function recordingOf(race, view) {
    const base = view.split('#')[0];
    const rest = base.startsWith(race.key) ? base.slice(race.key.length) : null;
    const rec = race.recordings.length === 1
        ? (rest === '' ? race.recordings[0] : null)
        : race.recordings.find(r => r.view === base);
    if (!rec) {
        throw new Error(`race ${race.key}: no recording for view ${view}`);
    }
    return rec;
}


// Whether a view takes part in the judgement of `kind` ('all' = the whole race, else a section kind).
// An excluded recording never does; a chaos-only one only for chaos; a made-up view (`#`) only once
// it is listed in validatedViews, and then it follows its recording's flags too.
export function countsIn(race, view, kind) {
    const rec = recordingOf(race, view);
    if (view.includes('#') && !race.validatedViews.includes(view)) {
        return false;
    }
    if (rec.exclude) {
        return false;
    }
    return rec.chaosOnly ? kind === 'chaos' : true;
}
