// A made-up data folder for the analyser's tests: what race-data holds in small. One race X1 with two
// recordings of the made-up race (tests/fixtures/ride-report/make.mjs): Bert's plain file and
// Cleo's gzip'd file (the same race seen by another rider), plans/P1TEST.json, and the reference
// built from both by tools/race-ref/race-ref.mjs. races.json uses paths relative to the folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {run} from '../../../tools/race-ref/race-ref.mjs';
import {parseRecording} from '../../../tools/ride-report/load.mjs';
import {rebase, toText} from '../../../tools/analyser/views.mjs';
import * as M from '../ride-report/make.mjs';

export const RACE = 'X1';
// Rider names only: a team name (head.team, plan.team) is no name key and stays as recorded.
// Bert's recording is named the way Paceline names a download: team, stamp, the recorder's name.
export const REC_A = 'paceline-testers-1794508670026-Bert_B.jsonl';
export const NAMES = ['Alma A', 'Bert B', 'Cleo C', 'Dora D', 'Benno B'];

// extra: more keys for the race entry of races.json (flags, validatedViews, ...). Returns
// {dir, files: {a, b, plan, reference}, cleanup()}.
export function makeDataDir({extra = {}} = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyser-data-'));
    fs.mkdirSync(path.join(dir, RACE), {recursive: true});
    fs.mkdirSync(path.join(dir, 'plans'));
    const text = M.makeRecording();
    // Cleo's recording: the same race through her eyes, with her name in the head as a real file has it.
    const cleo = rebase(parseRecording(text), M.IDS.cleo);
    const files = {
        a: path.join(dir, RACE, REC_A),
        b: path.join(dir, RACE, 'b.jsonl.gz'),
        plan: path.join(dir, 'plans', 'P1TEST.json'),
        reference: path.join(dir, RACE, 'reference', 'reference.json'),
    };
    fs.writeFileSync(files.a, text);
    fs.writeFileSync(files.b, zlib.gzipSync(toText({head: {...cleo.head, selfName: 'Cleo C'}, ticks: cleo.ticks})));
    fs.writeFileSync(files.plan, JSON.stringify(M.PLAN1));
    run([files.a, files.b, '--plan', `P1TEST=${files.plan}`, '--out', path.dirname(files.reference)], {log: () => {}});
    const race = {
        key: RACE,
        recordings: [`${RACE}/${REC_A}`, `${RACE}/b.jsonl.gz`],
        reference: `${RACE}/reference/reference.json`,
        plans: {P1TEST: 'plans/P1TEST.json'},
        ...extra,
    };
    fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify([race], null, 2));
    return {dir, files, race, cleanup: () => fs.rmSync(dir, {recursive: true, force: true})};
}
