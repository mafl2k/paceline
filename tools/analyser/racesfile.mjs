// The one writer of races.json, the file that holds people's judgments: add-race's new entry (refs.mjs addRace) and the
// Ladder page's sections (web/ladder.mjs saveSections) go through updateRacesFile. The file keeps its form (an array,
// or {races, references}), its indent and its trailing newline; a backup copy races.json.bak-<yyyymmdd-hhmmss> is made
// first, and the new text is written to a temp file and renamed over it.
import fs from 'node:fs';
import path from 'node:path';
import {readRaces} from './flags.mjs';


// yyyymmdd-hhmmss in local time.
function stamp(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}


// A copy of races.json as races.json.bak-<stamp> (a second one in the same second gets -2, -3, ...).
function backup(file) {
    for (let n = 1; ; n++) {
        const target = `${file}.bak-${stamp()}${n > 1 ? `-${n}` : ''}`;
        try {
            fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
            return target;
        } catch (e) {
            if (e.code !== 'EEXIST') {
                throw e;
            }
        }
    }
}


// The text of data as the file `text` was written: its indent (default one space) and its trailing newline.
export function racesText(text, data) {
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? ' ';
    return JSON.stringify(data, null, indent) + (text.endsWith('\n') ? '\n' : '');
}


// Reads races.json in dataDir, lets mutate(data) change the parsed data in place, checks the result with readRaces and
// only then backs the file up and writes it (temp file, rename). A result readRaces refuses throws readRaces' message
// with races.json and the backups untouched; so does a file that cannot be read or is no JSON. Returns the data as
// written.
export function updateRacesFile(dataDir, mutate) {
    const file = path.join(dataDir, 'races.json');
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        throw new Error(`cannot read races.json in ${dataDir}`);
    }
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new Error(`races.json is not valid JSON: ${e.message}`);
    }
    mutate(data);
    const next = racesText(text, data);
    readRaces(next, {base: dataDir});
    backup(file);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, next);
    fs.renameSync(tmp, file);
    return data;
}
