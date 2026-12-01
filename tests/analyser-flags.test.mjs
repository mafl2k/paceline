// Run with: node --test tests/analyser-flags.test.mjs
// The analyser's reader for the local race list races.json (tools/analyser/flags.mjs): made-up races only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readRaces, viewId, effectiveSections, countsIn, SECTION_KINDS} from '../tools/analyser/flags.mjs';
import * as score from '../tools/race-ref/score.mjs';

const read = (v, base = '/data') => readRaces(JSON.stringify(v), {base});
const race = (extra = {}) => ({key: 'X1', recordings: ['X1/a.jsonl'], reference: 'X1/ref.json', ...extra});
const one = (extra) => read([race(extra)]).races[0];

test('readRaces: the old form reads unchanged', () => {
    const r = read([{key: 'X1', recordings: ['/data/X1/a.jsonl'], reference: '/data/X1/ref.json'}]);
    assert.deepEqual(r.references, []);
    assert.equal(r.races.length, 1);
    const x = r.races[0];
    assert.deepEqual(x.recordings[0], {idx: 0, file: '/data/X1/a.jsonl', exclude: null, chaosOnly: false, note: null, view: 'X1'});
    assert.deepEqual(x.flags, {unjudgedS: [], chaosUntilS: null, wrongPlanUntilS: null});
    assert.equal(x.train, false);
    assert.equal(x.role, null);
    assert.equal(x.route, null);
    assert.deepEqual(x.validatedViews, []);
    assert.deepEqual(x.sections, []);
    assert.equal(x.sectionsAligner, null);
    assert.equal(x.note, null);
    assert.deepEqual(x.plans, {});
});

test('readRaces: an empty role is no role (add-race writes role: "")', () => {
    assert.equal(one({role: ''}).role, null);
    assert.equal(one({role: 'tuned'}).role, 'tuned');
    assert.throws(() => one({role: 7}), /role/);
});

test('readRaces: the object form {races, references}', () => {
    const r = read({races: [race()], references: [{name: 'base', run: 'v0.2.13', note: 'x'}]});
    assert.deepEqual(r.references, [{name: 'base', run: 'v0.2.13', note: 'x'}]);
    assert.equal(r.races[0].key, 'X1');
});

test('readRaces: relative paths resolve against base', () => {
    const x = one({plans: {abc: 'X1/plan.json'}, route: 'X1/route.json'});
    assert.equal(x.recordings[0].file, '/data/X1/a.jsonl');
    assert.equal(x.reference, '/data/X1/ref.json');
    assert.deepEqual(x.plans, {abc: '/data/X1/plan.json'});
    assert.equal(x.route, '/data/X1/route.json');
    // an absolute path stays as it is
    assert.equal(one({route: '/elsewhere/r.json'}).route, '/elsewhere/r.json');
});

test('readRaces: recording objects', () => {
    const x = one({
        key: 'X2',
        recordings: [{file: 'X2/a.jsonl', exclude: 'mock plan'}, {file: 'X2/b.jsonl', chaosOnly: true, note: 'n'}],
    });
    assert.deepEqual(x.recordings[0], {idx: 0, file: '/data/X2/a.jsonl', exclude: 'mock plan', chaosOnly: false, note: null, view: 'X2a'});
    assert.deepEqual(x.recordings[1], {idx: 1, file: '/data/X2/b.jsonl', exclude: null, chaosOnly: true, note: 'n', view: 'X2b'});
});

test('readRaces: errors name race and key', () => {
    assert.throws(() => one({trian: true}), /X1.*trian/);
    assert.throws(() => one({recordings: [{file: 'X1/a.jsonl', exlude: 'x'}]}), /X1.*recording 0.*exlude/);
    assert.throws(() => one({recordings: [{file: 'X1/a.jsonl', exclude: ''}]}), /X1.*recording 0.*exclude/);
    assert.throws(() => read([{recordings: ['a.jsonl'], reference: 'r.json'}]), /key/);
    assert.throws(() => read([race(), race()]), /duplicate.*X1/);
    // A race whose key is another race's view id: both races' views would be X1b.
    const two = race({recordings: ['X1/a.jsonl', 'X1/b.jsonl']});
    assert.throws(() => read([two, {key: 'X1b', recordings: ['b.jsonl'], reference: 'r.json'}]), /races X1 and X1b.*view X1b/);
    assert.throws(() => read([{key: 'X1b', recordings: ['b.jsonl'], reference: 'r.json'}, two]), /races X1b and X1.*view X1b/);
    assert.equal(read([two, {key: 'X1c', recordings: ['c.jsonl'], reference: 'r.json'}]).races.length, 2, 'X1c is no view of X1');
    assert.throws(() => one({train: 'yes'}), /X1.*train/);
    assert.throws(() => one({recordings: []}), /X1.*recordings/);
    assert.throws(() => one({chaosUntilS: -1}), /X1.*chaosUntilS/);
    assert.throws(() => one({unjudgedS: [[10, 5]]}), /X1.*unjudgedS/);
    assert.throws(() => readRaces('{not json', {base: '/data'}), /races\.json/);
});

test('readRaces: sections are checked', () => {
    const sec = (extra = {}) => ({kind: 'hill', fromS: 100, toS: 200, source: 'hand', ...extra});
    assert.throws(() => one({sections: [sec({kind: 'swamp'})]}), /X1.*section 0.*kind/);
    assert.throws(() => one({sections: [sec({fromS: 200, toS: 200})]}), /X1.*section 0.*fromS/);
    assert.throws(() => one({sections: [sec({fromS: 300, toS: 200})]}), /X1.*section 0.*fromS/);
    assert.throws(() => one({sections: [sec({fromS: -1})]}), /X1.*section 0.*fromS/);
    assert.throws(() => one({sections: [sec({toS: 200.5})]}), /X1.*section 0.*toS/);
    assert.throws(() => one({sections: [sec({source: 'flag'})]}), /X1.*section 0.*source/);
    assert.throws(() => one({sections: [sec({source: undefined})]}), /X1.*section 0.*source/);
    assert.throws(() => one({sections: [sec({color: 'red'})]}), /X1.*section 0.*color/);
    assert.throws(() => one({sections: [sec(), sec({kind: 'chaos', fromS: 150, toS: 250})]}), /X1.*overlap.*hill.*chaos/);
    // sections that only touch are fine; the result is sorted by fromS
    const x = one({sections: [sec({kind: 'chaos', fromS: 200, toS: 300, source: 'proposed', note: 'n'}), sec()]});
    assert.deepEqual(x.sections, [
        {kind: 'hill', fromS: 100, toS: 200, note: null, source: 'hand'},
        {kind: 'chaos', fromS: 200, toS: 300, note: 'n', source: 'proposed'},
    ]);
    assert.deepEqual(SECTION_KINDS, ['chaos', 'hill', 'downhill', 'wrongPuller']);
});

test('SECTION_KINDS (the kinds of a section) and score.mjs FIGURE_KINDS (the figures per kind) are two names', () => {
    assert.deepEqual(score.FIGURE_KINDS, ['plain', ...SECTION_KINDS]);
    assert.equal('SECTION_KINDS' in score, false, 'one name, one list');
});

test('viewId', () => {
    assert.equal(viewId('T22', 0, 2), 'T22a');
    assert.equal(viewId('T22', 1, 2, 3), 'T22b#3');
    assert.equal(viewId('F12', 0, 1), 'F12');
    assert.equal(viewId('F12', 0, 1, 2), 'F12#2');
});

test('effectiveSections', () => {
    const x = one({
        chaosUntilS: 1092,
        unjudgedS: [[7735, 7980]],
        sections: [{kind: 'hill', fromS: 2000, toS: 2300, source: 'hand'}],
    });
    assert.deepEqual(effectiveSections(x), [
        {kind: 'chaos', fromS: 0, toS: 1092, note: 'chaosUntilS', source: 'flag'},
        {kind: 'hill', fromS: 2000, toS: 2300, note: null, source: 'hand'},
        {kind: 'unjudged', fromS: 7735, toS: 7980, note: 'unjudgedS', source: 'flag'},
    ]);
    assert.deepEqual(effectiveSections(one()), []);
    // no chaos section for chaosUntilS 0
    assert.deepEqual(effectiveSections(one({chaosUntilS: 0})), []);
});

test('countsIn', () => {
    const x = one({
        key: 'X2',
        recordings: [{file: 'a.jsonl', exclude: 'mock plan'}, {file: 'b.jsonl', chaosOnly: true}, 'c.jsonl'],
        validatedViews: ['X2c#3'],
    });
    for (const kind of ['all', ...SECTION_KINDS]) {
        assert.equal(countsIn(x, 'X2a', kind), false, `excluded ${kind}`);
        assert.equal(countsIn(x, 'X2c', kind), true, `plain ${kind}`);
        assert.equal(countsIn(x, 'X2b', kind), kind === 'chaos', `chaosOnly ${kind}`);
    }
    // a made-up view counts only when validated, then by its recording's flags
    assert.equal(countsIn(x, 'X2c#3', 'all'), true);
    assert.equal(countsIn(x, 'X2c#4', 'all'), false);
    assert.equal(countsIn(x, 'X2a#3', 'all'), false);
    assert.equal(countsIn(x, 'X2b#3', 'chaos'), false);
    // the only recording needs no letter
    const y = one({key: 'F12', validatedViews: ['F12#2']});
    assert.equal(countsIn(y, 'F12', 'all'), true);
    assert.equal(countsIn(y, 'F12#2', 'hill'), true);
    assert.equal(countsIn(y, 'F12#9', 'hill'), false);
    // a view that belongs to no recording is a bug in the caller
    assert.throws(() => countsIn(x, 'X2z', 'all'), /X2z/);
    assert.throws(() => countsIn(x, 'Y9', 'all'), /Y9/);
});

test('countsIn: a validated made-up view of an excluded recording still does not count', () => {
    const x = one({key: 'X3', recordings: [{file: 'a.jsonl', exclude: 'r'}, 'b.jsonl'], validatedViews: ['X3a#1']});
    assert.equal(countsIn(x, 'X3a#1', 'all'), false);
});
