// Run with: node --test tests/analyser-search-change.test.mjs
// The change score's weight search (tools/analyser/search-change.mjs): the candidate sets, the ranking by the filter and
// the order of the task, the report, the output folder's guard, and one small search over the made-up data folder X1
// (this checkout as the engine, named v9.9.9; two sets). node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {candidateSets, rankSets, summarize, median, searchDir, reportMarkdown, runSearch, SEARCH_RACES} from '../tools/analyser/search-change.mjs';
import {DEFAULTS} from '../pages/src/engine/changescore.mjs';
import {formatIdentity} from '../tools/analyser/identity.mjs';
import {importAll} from '../tools/analyser/inputs.mjs';
import {makeDataDir} from './fixtures/analyser/data.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const made = [];
test.after(() => made.forEach(d => fs.rmSync(d, {recursive: true, force: true})));

// The values the search of 3 Dec 2026 started from (the account off, before the user's pick): candidateSets builds its
// sets from the defaults it is given. The engine's own DEFAULTS since the pick already hold W_WEAK -4 and W_COMPRESS -1,
// two of the values below.
const START = Object.freeze({...DEFAULTS, CHG_ON: 0, P_BACK: 2, W_WEAK: -2, W_COMPRESS: -0.5});
const ON = {...START, CHG_ON: 1};
const diffs = set => Object.keys(set).filter(k => set[k] !== ON[k]);

test('candidateSets: the defaults switched on, then one change at a time (27 sets)', () => {
    const sets = candidateSets(START);
    assert.equal(sets.length, 1 + 6 * 2 + 2 * 5 + 4);
    assert.equal(new Set(sets.map(s => s.name)).size, 27, 'names are unique');
    assert.equal(sets[0].name, 'defaults');
    assert.deepEqual(sets[0].set, ON);
    for (const {name, set} of sets) {
        assert.equal(set.CHG_ON, 1, name);
        assert.deepEqual(Object.keys(set), Object.keys(START), `${name} has every key of the defaults`);
        assert.ok(diffs(set).length <= 1, `${name} differs in at most one key`);
    }
    // The values of the task: the six prior/weight keys at half and one and a half, then the others.
    const values = key => sets.filter(s => s.name.startsWith(`${key} `)).map(s => s.set[key]);
    for (const key of ['P_NEXT1', 'P_NEXT2', 'P_BACK', 'W_FRONT', 'W_POWER']) {
        assert.deepEqual(values(key), [+(START[key] * 0.5).toFixed(6), +(START[key] * 1.5).toFixed(6)], key);
    }
    assert.deepEqual(values('W_FRONT'), [0.6, 1.8], 'no floating-point tail in a value');
    // P_FAR is 0 by default, where a factor gives the default again: it is probed at -2 and +2 (ruling of 3 Dec 2026).
    assert.equal(START.P_FAR, 0);
    assert.deepEqual(values('P_FAR'), [-2, 2]);
    assert.deepEqual(sets.filter(s => diffs(s.set).length === 0).map(s => s.name), ['defaults'], 'no other set equals the defaults');
    assert.equal(sets.filter(s => diffs(s.set).length === 1).length, 26, 'every other set differs in exactly one key');
    assert.equal(new Set(sets.map(s => JSON.stringify(s.set))).size, 27, 'no two sets are the same');
    assert.deepEqual(values('W_WEAK'), [-1, -4]);
    assert.deepEqual(values('W_ABREAST'), [-2, -5]);
    assert.deepEqual(values('W_DRAFTFRONT'), [-1, -5]);
    assert.deepEqual(values('W_COMPRESS'), [0, -1]);
    assert.deepEqual(values('W_FROMBACK'), [0, -1]);
    assert.deepEqual(values('THRESHOLD'), [8, 12]);
    assert.deepEqual(values('DECAY'), [0.8, 0.95]);
    assert.equal(START.CHG_ON, 0, 'the defaults are not changed');
    assert.ok(sets.every(s => s.set !== START));
});

// A hand-made situation list: n of the given class and distance, with the lag of each right one.
const sit = (cls, dist, lagS = null, extra = {}) => ({race: 'X1', rec: 'r', s: 10, f: 1, t: 2, kind: dist === 'back' ? 'back' : 'next', cls, dist, lagS, ...extra});
const many = (n, make) => Array.from({length: n}, (_, i) => make(i));
const result = (name, {wrongNext = 0, wrongOther = 0, rightLags = [4], jumpLags = [], pullerFlat = 80, stalls = 5, abreast = null} = {}) => ({
    name, set: {CHG_ON: 1}, pullerFlat, stalls, abreast,
    situations: [
        ...many(wrongNext, () => sit('wrong', 'next')),
        ...many(wrongOther, () => sit('wrong', 'far')),
        ...rightLags.map(l => sit('right', 'next', l)),
        ...jumpLags.map(l => sit('right', 'next+1', l)),
        sit('unjudged', 'next'),
    ],
});

test('candidateSets: no two sets have the same run identity', () => {
    const engine = 'abcdef012345';
    const ids = candidateSets(START).map(({set}) => formatIdentity({engine, params: {change: Object.fromEntries(
        Object.entries(set).filter(([k, v]) => k === 'CHG_ON' || v !== START[k]))}}));
    assert.equal(new Set(ids).size, 27);
    assert.equal(ids[0], `${engine}|change.CHG_ON=1`);
    assert.ok(ids.includes(`${engine}|change.CHG_ON=1|change.P_FAR=-2`) && ids.includes(`${engine}|change.CHG_ON=1|change.P_FAR=2`));
});

test('candidateSets: a value equal to the engine\'s default is left out (no two sets run the same identity)', () => {
    // The engine's DEFAULTS since the user's pick hold W_WEAK -4 and W_COMPRESS -1: those sets would be 'defaults' again.
    assert.equal(DEFAULTS.W_WEAK, -4);
    assert.equal(DEFAULTS.W_COMPRESS, -1);
    const sets = candidateSets(DEFAULTS);
    const names = sets.map(s => s.name);
    assert.ok(!names.includes('W_WEAK -4') && !names.includes('W_COMPRESS -1'), names.join());
    assert.ok(names.includes('W_WEAK -1') && names.includes('W_COMPRESS 0'));
    assert.equal(sets.length, 25);
    const engine = 'abcdef012345';
    const ids = sets.map(({set}) => formatIdentity({engine, params: {change: Object.fromEntries(
        Object.entries(set).filter(([k, v]) => k === 'CHG_ON' || v !== DEFAULTS[k]))}}));
    assert.equal(new Set(ids).size, sets.length, 'no duplicate identities');
    // Every set but the defaults differs from them in exactly one key.
    for (const {name, set} of sets.slice(1)) {
        assert.equal(Object.keys(set).filter(k => k !== 'CHG_ON' && set[k] !== DEFAULTS[k]).length, 1, name);
    }
});

test('median: of the numbers, null for none, the mean of the two middle ones for an even count', () => {
    assert.equal(median([]), null);
    assert.equal(median([5]), 5);
    assert.equal(median([9, 1, 5]), 5);
    assert.equal(median([1, 2, 3, 10]), 2.5);
});

test('summarize: wrong counts every kind and distance, rightNext, rightJump and the lags only the right ones of their distance', () => {
    const s = summarize([...result('a', {wrongNext: 2, wrongOther: 3, rightLags: [2, 6, 4], jumpLags: [10, 20]}).situations,
                         sit('wrong', 'back'), sit('right', 'back', 30)], 71.5, 7);
    assert.deepEqual(s, {wrong: 6, wrongNext: 2, rightNext: 3, rightJump: 3, lagNext: 4, lagJump: 20, pullerFlat: 71.5, stalls: 7});
    assert.deepEqual(summarize([], null), {wrong: 0, wrongNext: 0, rightNext: 0, rightJump: 0, lagNext: null, lagJump: null,
                                           pullerFlat: null, stalls: null});
});

test('rankSets: a set with more wrong next changes fails and says so; wrong changes of other distances do not count for the filter', () => {
    const base = result('base', {wrongNext: 3, rightLags: [4, 4]});
    const out = rankSets([result('worse', {wrongNext: 4, rightLags: [4, 4]}),
                          result('same', {wrongNext: 3, wrongOther: 9, rightLags: [4, 4]})], base);
    const worse = out.find(r => r.name === 'worse');
    assert.equal(worse.pass, false);
    assert.match(worse.why, /wrong changes of distance next: 4 against 3/);
    const same = out.find(r => r.name === 'same');
    assert.equal(same.pass, true);
    assert.equal(same.why, null);
    assert.equal(same.wrong, 12);
    assert.deepEqual(out.map(r => r.name), ['same', 'worse'], 'a passing set before a failing one');
});

test('rankSets: a set more than 1 s slower on next changes fails; exactly 1 s does not; a set with no lag to compare is not failed on the lag', () => {
    const base = result('base', {rightLags: [3, 5]});         // median 4
    const out = rankSets([result('slow', {rightLags: [5, 7]}),   // 6: 2 s slower
                          result('edge', {rightLags: [4, 6]}),   // 5: exactly 1 s
                          result('fast', {rightLags: [1, 1]}),
                          {...result('none', {rightLags: []}), situations: []}], base);
    const by = n => out.find(r => r.name === n);
    assert.equal(by('slow').pass, false);
    assert.match(by('slow').why, /median lag of right next changes: 6 s against 4 s/);
    assert.equal(by('edge').pass, true);
    assert.equal(by('fast').pass, true);
    // No right next change: no lag to compare, so not failed on the lag; it fails on losing the right next changes
    // (ruling of 3 Dec 2026: 0 against the baseline's 2).
    assert.equal(by('none').pass, false);
    assert.doesNotMatch(by('none').why, /lag/);
    assert.match(by('none').why, /^right changes of distance next: 0 against 2/);
    const both = rankSets([result('both', {wrongNext: 1, rightLags: [9]})], base)[0];
    assert.equal(both.pass, false);
    assert.match(both.why, /wrong changes of distance next.*; median lag/);
});

test('rankSets: passing sets by wrong ascending, then pullerFlat descending, then lagJump ascending; failing ones last in the given order', () => {
    const base = result('base', {wrongNext: 5, wrongOther: 5, rightLags: [4]});
    const out = rankSets([
        result('f1', {wrongNext: 9}),
        result('c', {wrongOther: 5, pullerFlat: 70, jumpLags: [3]}),
        result('a', {wrongOther: 2, pullerFlat: 60}),
        result('b2', {wrongOther: 5, pullerFlat: 80, jumpLags: [9]}),
        result('b1', {wrongOther: 5, pullerFlat: 80, jumpLags: [2]}),
        result('f2', {wrongNext: 6}),
        result('nopuller', {wrongOther: 5, pullerFlat: null}),
    ], base);
    assert.deepEqual(out.map(r => r.name), ['a', 'b1', 'b2', 'c', 'nopuller', 'f1', 'f2']);
    assert.deepEqual(out.map(r => r.pass), [true, true, true, true, true, false, false]);
    assert.deepEqual(Object.keys(out[0]), ['name', 'set', 'pass', 'why', 'wrong', 'rightNext', 'rightJump', 'stalls', 'pullerFlat', 'lagJump']);
    assert.equal(out[1].lagJump, 2);
    assert.equal(out[0].wrong, 2);
});

test('rankSets: a set with fewer right next changes than the baseline less 2 % (rounded down) fails and says so', () => {
    const lags = n => new Array(n).fill(4);
    const base = result('base', {rightLags: lags(100)});            // 98 % of 100 is 98
    const out = rankSets([result('r98', {rightLags: lags(98)}), result('r97', {rightLags: lags(97)}),
                          result('r120', {rightLags: lags(120)})], base);
    const by = n => out.find(r => r.name === n);
    assert.equal(by('r98').pass, true);
    assert.equal(by('r120').pass, true);
    assert.equal(by('r97').pass, false);
    assert.equal(by('r97').why, 'right changes of distance next: 97 against 100 (fewer than 98)');
    // 98 % of 10 is 9.8, rounded down 9: 9 passes, 8 fails.
    const small = rankSets([result('r9', {rightLags: lags(9)}), result('r8', {rightLags: lags(8)})], result('b', {rightLags: lags(10)}));
    assert.deepEqual(small.map(r => [r.name, r.pass]), [['r9', true], ['r8', false]]);
    // Right changes of other distances do not stand in for next ones.
    const jump = rankSets([result('jump', {rightLags: lags(5), jumpLags: lags(50)})], result('b', {rightLags: lags(10)}))[0];
    assert.equal(jump.pass, false);
    assert.equal(jump.rightJump, 50);
});

test('rankSets: a set with more stalls than the baseline fails; as many or fewer pass; a missing figure is not compared', () => {
    const base = result('base', {stalls: 6});
    const out = rankSets([result('more', {stalls: 7}), result('same', {stalls: 6}), result('fewer', {stalls: 0}),
                          result('none', {stalls: null})], base);
    const by = n => out.find(r => r.name === n);
    assert.equal(by('more').pass, false);
    assert.equal(by('more').why, 'stalls: 7 against 6');
    assert.equal(by('more').stalls, 7);
    assert.deepEqual(['same', 'fewer', 'none'].map(n => by(n).pass), [true, true, true]);
    assert.equal(rankSets([result('more', {stalls: 7})], result('base', {stalls: null}))[0].pass, true);
    // Every reason at once, joined.
    const all = rankSets([result('all', {wrongNext: 2, rightLags: [9], stalls: 9})], result('b', {wrongNext: 1, rightLags: [4, 4, 4], stalls: 6}))[0];
    assert.equal(all.pass, false);
    assert.match(all.why, new RegExp('^wrong changes of distance next: 2 against 1; median lag .*; ' +
                                     'right changes of distance next: 1 against 3 \\(fewer than 2\\); stalls: 9 against 6$'));
});

test('rankSets: a set whose front alone levels at or below THRESHOLD fails as "display can stick" (the defaults pass)', () => {
    // W_FRONT / (1 − DECAY): defaults 1.2 / 0.1 = 12 > 10. Halved W_FRONT 6, DECAY 0.8 6, THRESHOLD 12 at 12: stuck.
    const sets = candidateSets(DEFAULTS);
    const same = sets.map(({name, set}) => ({...result(name), set}));
    const out = rankSets(same, result('baseline'), DEFAULTS);
    const failed = out.filter(r => !r.pass);
    assert.deepEqual(failed.map(r => r.name).sort(), ['DECAY 0.8', 'THRESHOLD 12', 'W_FRONT x0.5']);
    for (const r of failed) {
        assert.match(r.why, /^display can stick: the front alone levels at \d+ \(W_FRONT \/ \(1 − DECAY\)\), not above THRESHOLD \d+$/, r.name);
    }
    assert.match(out.find(r => r.name === 'THRESHOLD 12').why, /levels at 12 .* THRESHOLD 12$/, 'equal is stuck, floating point aside');
    assert.match(out.find(r => r.name === 'W_FRONT x0.5').why, /levels at 6 .* THRESHOLD 10$/);
    assert.equal(out.find(r => r.name === 'defaults').pass, true);
    assert.equal(out.find(r => r.name === 'DECAY 0.95').pass, true);
    assert.equal(out.find(r => r.name === 'W_FRONT x1.5').pass, true);
    // A set with only the changed keys takes the others from the engine's defaults.
    const part = rankSets([{...result('half'), set: {CHG_ON: 1, W_FRONT: 0.6}}, {...result('dec'), set: {CHG_ON: 1, DECAY: 0.95}}],
                          result('baseline'), DEFAULTS);
    assert.deepEqual(part.map(r => [r.name, r.pass]), [['dec', true], ['half', false]]);
});

test('reportMarkdown: the baseline first, every set with pass or fail, why, its figures and the abreast line', () => {
    const base = {...result('baseline', {wrongNext: 3, rightLags: [4], pullerFlat: 75, abreast: null}), identity: 'abcdef012345'};
    const good = {...result('W_WEAK -4', {wrongNext: 1, rightLags: [4], jumpLags: [7], pullerFlat: 78,
                                          abreast: {stretches: 5, seconds: 40, ended: 3, endedRight: 2}}), identity: 'abcdef012345|change.CHG_ON=1|change.W_WEAK=-4'};
    const bad = {...result('THRESHOLD 8', {wrongNext: 7, rightLags: [4], pullerFlat: 70,
                                           abreast: {stretches: 0, seconds: 0, ended: 0, endedRight: 0}}), identity: 'abcdef012345|change.CHG_ON=1|change.THRESHOLD=8'};
    const ranking = rankSets([bad, good], base);
    const md = reportMarkdown({baseline: base, results: [bad, good], ranking, races: ['F12', 'T12'], engine: 'abcdef012345', stamp: '20261203-1015'});
    assert.ok(md.indexOf('baseline') < md.indexOf('W_WEAK -4') && md.indexOf('W_WEAK -4') < md.indexOf('THRESHOLD 8'), 'baseline, passing, failing');
    assert.match(md, /### 1\. W_WEAK -4: pass/);
    assert.match(md, /### 2\. THRESHOLD 8: fail\n\n- why: wrong changes of distance next: 7 against 3/);
    assert.match(md, /### 1\. W_WEAK -4: pass\n\n- wrong 1, rightNext 1, rightJump 1, stalls 5, pullerFlat 78, lagJump 7,/);
    assert.match(md, /- wrong 3, rightNext 1, rightJump 0, stalls 5, pullerFlat 75, lagJump –, wrong next 3/, 'the baseline');
    assert.match(md, /fewer right changes of distance next than the baseline's less 2 %/);
    assert.match(md, /more stalls than the baseline/);
    assert.match(md, /W_FRONT \/ \(1 − DECAY\)/);
    assert.doesNotMatch(md, /kind next/);
    assert.match(md, /abreast: 5 stretches, 40 s, 3 ended by a change, 2 of them right/);
    assert.match(md, /abreast: – \(no change account\)/);
    assert.match(md, /abcdef012345\|change\.CHG_ON=1\|change\.W_WEAK=-4/);
    assert.match(md, /F12, T12/);
    assert.ok(!/\bZwift\b.*\bid\b/i.test(md));
    // The baseline is the engine's defaults: today's rule only when they have the account off.
    assert.match(md, /^## Baseline \(no settings: the engine's defaults\)$/m);
    assert.doesNotMatch(md, /today's rule/);
    const off = reportMarkdown({baseline: base, results: [bad, good], ranking, races: ['F12'], engine: 'abcdef012345',
                                stamp: '20261203-1015', defaults: START});
    assert.match(off, /^## Baseline \(no settings: the engine's defaults, today's rule\)$/m);
    const on = reportMarkdown({baseline: base, results: [bad, good], ranking, races: ['F12'], engine: 'abcdef012345',
                               stamp: '20261203-1015', defaults: DEFAULTS});
    assert.match(on, /^## Baseline \(no settings: the engine's defaults\)$/m);
});

test('searchDir: a folder inside the data folder (made when it is missing); outside, a link, a file and a missing parent are refused', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-data-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'search-other-'));
    made.push(dataDir, other);
    const real = fs.realpathSync(dataDir);
    const made1 = searchDir(path.join(dataDir, 'change-score'), dataDir);
    assert.equal(made1, path.join(real, 'change-score'));
    assert.ok(fs.statSync(made1).isDirectory());
    assert.equal(searchDir(path.join(dataDir, 'change-score'), dataDir), made1, 'an existing folder is used');
    assert.equal(searchDir(dataDir, dataDir), real);
    assert.throws(() => searchDir(path.join(other, 'change-score'), dataDir), /must be inside the data folder/);
    assert.ok(!fs.existsSync(path.join(other, 'change-score')), 'nothing was made outside');
    assert.throws(() => searchDir(path.join(dataDir, '..', 'x'), dataDir), /must be inside the data folder/);
    fs.symlinkSync(other, path.join(dataDir, 'link'));
    assert.throws(() => searchDir(path.join(dataDir, 'link'), dataDir), /symbolic link/);
    assert.throws(() => searchDir(path.join(dataDir, 'link', 'sub'), dataDir), /must be inside the data folder/);
    fs.symlinkSync(path.join(other, 'nowhere'), path.join(dataDir, 'dangling'));
    assert.throws(() => searchDir(path.join(dataDir, 'dangling'), dataDir), /symbolic link/);
    fs.writeFileSync(path.join(dataDir, 'file'), 'x');
    assert.throws(() => searchDir(path.join(dataDir, 'file'), dataDir), /not a folder/);
    assert.throws(() => searchDir(path.join(dataDir, 'a', 'b'), dataDir), /parent folder/);
    assert.ok(!fs.existsSync(path.join(dataDir, 'a')));
    // A relative --out is taken from the data folder, not the working folder (ruling of 3 Dec 2026).
    assert.equal(searchDir('rel', dataDir), path.join(real, 'rel'));
    assert.ok(fs.statSync(path.join(real, 'rel')).isDirectory());
    assert.equal(searchDir('change-score', dataDir), made1);
    assert.equal(searchDir('.', dataDir), real);
    assert.throws(() => searchDir('../x', dataDir), /must be inside the data folder/);
    assert.throws(() => searchDir('link', dataDir), /symbolic link/);
});

test('SEARCH_RACES are the training races of the task', () => {
    assert.deepEqual(SEARCH_RACES, ['F12', 'T12', 'H12', 'F19', 'T22', 'Z17']);
});

test('runSearch: the baseline and each set run as a change.* identity, the files are written inside the data folder', async () => {
    const data = makeDataDir();
    made.push(data.dir);
    importAll({dataDir: data.dir});
    // W_WEAK -2: one key off the engine's defaults (-4 since the user's pick of 3 Dec 2026); 'rule': today's rule.
    const sets = [{name: 'defaults', set: {...DEFAULTS, CHG_ON: 1}}, {name: 'W_WEAK -2', set: {...DEFAULTS, CHG_ON: 1, W_WEAK: -2}},
                  {name: 'rule', set: {...DEFAULTS, CHG_ON: 0}}];
    const logs = [];
    const res = await runSearch({dataDir: data.dir, repo: ROOT, engine: 'v9.9.9', races: ['X1'], sets, stamp: '20261203-1015',
                                 engineDirOf: () => ROOT, log: l => logs.push(l)});
    assert.deepEqual(res.results.map(r => r.name), ['baseline', 'defaults', 'W_WEAK -2', 'rule']);
    assert.deepEqual(res.results.map(r => r.identity), ['v9.9.9', 'v9.9.9|change.CHG_ON=1', 'v9.9.9|change.CHG_ON=1|change.W_WEAK=-2',
                                                        'v9.9.9|change.CHG_ON=0']);
    assert.deepEqual(res.ranking.map(r => r.name).sort(), ['W_WEAK -2', 'defaults', 'rule']);
    for (const r of res.results) {
        assert.ok(Array.isArray(r.situations), r.name);
        assert.ok(r.runId >= 1);
        assert.ok(Number.isInteger(r.stalls) && r.stalls >= 0, `${r.name}: pooled stalls ${r.stalls}`);
    }
    assert.ok(res.ranking.every(r => Number.isInteger(r.stalls) && Number.isInteger(r.rightJump)));
    // The account's abreast terms exist only in a run with the account on: today's rule has none; the baseline (the
    // engine's default, the account since 3 Dec 2026) has them.
    assert.equal(res.results[3].abreast, null);
    assert.notEqual(res.results[1].abreast, null);
    assert.notEqual(res.results[0].abreast, null);
    const dir = path.join(fs.realpathSync(data.dir), 'change-score');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['search-20261203-1015.json', 'search-20261203-1015.md']);
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'search-20261203-1015.json'), 'utf8'));
    assert.deepEqual(json.results.map(r => r.name), ['baseline', 'defaults', 'W_WEAK -2', 'rule']);
    assert.deepEqual(json.results.map(r => r.summary.stalls), res.results.map(r => r.stalls));
    assert.ok(json.results.every(r => Number.isInteger(r.summary.rightJump)));
    assert.equal(json.engine, 'v9.9.9');
    assert.ok(json.ranking.length === 3);
    const md = fs.readFileSync(path.join(dir, 'search-20261203-1015.md'), 'utf8');
    assert.ok(md.indexOf('baseline') < md.indexOf('defaults'));
    assert.ok(logs.length >= 3);
    // The same search again: every run is done already and is only read.
    // A set with the identity of an earlier one (W_WEAK -4 is the engine's default) is left out.
    const twice = [...sets, {name: 'W_WEAK -4', set: {...DEFAULTS, CHG_ON: 1, W_WEAK: -4}}];
    const again = await runSearch({dataDir: data.dir, repo: ROOT, engine: 'v9.9.9', races: ['X1'], sets: twice, stamp: '20261203-1016', engineDirOf: () => ROOT});
    assert.deepEqual(again.results.map(r => r.runId), res.results.map(r => r.runId));
    assert.deepEqual(again.results.map(r => r.name), ['baseline', 'defaults', 'W_WEAK -2', 'rule']);
    // A relative --out is taken from the data folder, whatever the working folder.
    const rel = await runSearch({dataDir: data.dir, repo: ROOT, engine: 'v9.9.9', races: ['X1'], sets, out: 'change-score/rel',
                                 stamp: '20261203-1017', engineDirOf: () => ROOT});
    assert.deepEqual(rel.files, ['json', 'md'].map(e => path.join(dir, 'rel', `search-20261203-1017.${e}`)));
    assert.ok(!fs.existsSync(path.resolve('change-score', 'rel')), 'nothing in the working folder');
    // --out outside the data folder: nothing is run.
    await assert.rejects(runSearch({dataDir: data.dir, repo: ROOT, engine: 'v9.9.9', races: ['X1'], sets, out: os.tmpdir(), engineDirOf: () => ROOT}),
                         /must be inside the data folder/);
});


test('runSearch: with a relative data folder the default output folder is change-score in it, not the folder twice', async () => {
    const data = makeDataDir();
    made.push(data.dir);
    importAll({dataDir: data.dir});
    const rel = path.relative(process.cwd(), data.dir);
    assert.ok(!path.isAbsolute(rel));
    const res = await runSearch({dataDir: rel, repo: ROOT, engine: 'v9.9.9', races: ['X1'], sets: [], stamp: '20261203-1018',
                                 engineDirOf: () => ROOT});
    const dir = path.join(fs.realpathSync(data.dir), 'change-score');
    assert.deepEqual(res.files, ['json', 'md'].map(e => path.join(dir, `search-20261203-1018.${e}`)));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['search-20261203-1018.json', 'search-20261203-1018.md']);
});
