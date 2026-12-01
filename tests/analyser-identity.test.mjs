// Run with: node --test tests/analyser-identity.test.mjs
// The analyser's run identity string (tools/analyser/identity.mjs): engine, changed settings, mode switches.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MODES, formatIdentity, parseIdentity, canonicalIdentity, modesToOpts, isEngineName}
    from '../tools/analyser/identity.mjs';

const FULL = 'a19e52f1c0de|gaps.GAP_DV_N=4|gaps.GAP_ON_M=12|line.LINE_ON_M=8|mode.signals=off';

test('formatIdentity: engine only', () => {
    assert.equal(formatIdentity({engine: 'v0.2.13'}), 'v0.2.13');
    assert.equal(formatIdentity({engine: 'v0.2.13', params: {}, modes: {}}), 'v0.2.13');
    assert.equal(formatIdentity({engine: 'v0.2.13', params: {line: {}, gaps: {}}}), 'v0.2.13');
});

test('formatIdentity: sorted, shortest form', () => {
    const s = formatIdentity({
        engine: 'a19e52f1c0de',
        params: {line: {LINE_ON_M: 8}, gaps: {GAP_ON_M: 12, GAP_DV_N: 4}},
        modes: {signals: 'off'},
    });
    assert.equal(s, FULL);
    assert.equal(formatIdentity({engine: 'v1.0.0', params: {line: {A: 0.1 + 0.2}}}), 'v1.0.0|line.A=0.30000000000000004');
    assert.equal(formatIdentity({engine: 'v1.0.0', params: {line: {A: -0}}}), 'v1.0.0|line.A=0');
});

test('formatIdentity: order is module first, then key, whatever the input order', () => {
    const a = formatIdentity({engine: 'v1.0.0', params: {gapsx: {A: 1}, gaps: {Z: 2, B: 3}}, modes: {core: 'turns'}});
    const b = formatIdentity({engine: 'v1.0.0', modes: {core: 'turns'}, params: {gaps: {B: 3, Z: 2}, gapsx: {A: 1}}});
    assert.equal(a, 'v1.0.0|gaps.B=3|gaps.Z=2|gapsx.A=1|mode.core=turns');
    assert.equal(b, a);
});

test('formatIdentity: refuses what parseIdentity refuses', () => {
    const f = (o) => () => formatIdentity({engine: 'v1.0.0', ...o});
    assert.throws(() => formatIdentity({engine: 'next'}), /engine/);
    assert.throws(() => formatIdentity({engine: 'a19e52f'}), /engine/);
    assert.throws(() => formatIdentity({}), /engine/);
    assert.throws(f({params: {line: {A: Infinity}}}), /finite/);
    assert.throws(f({params: {line: {A: NaN}}}), /finite/);
    assert.throws(f({params: {line: {A: '8'}}}), /finite/);
    assert.throws(f({params: {line: {'bad key': 1}}}), /key/);
    assert.throws(f({params: {Line: {A: 1}}}), /module/);
    assert.throws(f({params: {mode: {A: 1}}}), /mode/);
    assert.throws(f({modes: {terrain: 'hilly'}}), /terrain/);
    assert.throws(f({modes: {speed: 'on'}}), /speed/);
    assert.throws(f({params: {line: 5}}), /line/);
});

test('parseIdentity: round trip', () => {
    const p = parseIdentity(FULL);
    assert.deepEqual(p, {
        engine: 'a19e52f1c0de',
        params: {gaps: {GAP_DV_N: 4, GAP_ON_M: 12}, line: {LINE_ON_M: 8}},
        modes: {signals: 'off'},
    });
    assert.equal(typeof p.params.gaps.GAP_ON_M, 'number');
    assert.equal(formatIdentity(p), FULL);
});

test('parseIdentity: no settings gives empty objects, never undefined', () => {
    assert.deepEqual(parseIdentity('v0.2.13'), {engine: 'v0.2.13', params: {}, modes: {}});
    assert.deepEqual(parseIdentity('v0.2.13|mode.core=turns'), {engine: 'v0.2.13', params: {}, modes: {core: 'turns'}});
    assert.deepEqual(parseIdentity('v0.2.13|line.A=1'), {engine: 'v0.2.13', params: {line: {A: 1}}, modes: {}});
});

test('parseIdentity: negative and -0 values', () => {
    assert.equal(parseIdentity('v1.0.0|line.A=-2.5').params.line.A, -2.5);
    assert.ok(Object.is(parseIdentity('v1.0.0|line.A=-0').params.line.A, 0));
});

test('canonicalIdentity: other forms become one', () => {
    const want = 'v0.3.7|gaps.GAP_ON_M=12|line.LINE_ON_M=8';
    assert.equal(canonicalIdentity('v0.3.7|line.LINE_ON_M=8|gaps.GAP_ON_M=12.0'), want);
    assert.equal(canonicalIdentity('v0.3.7|gaps.GAP_ON_M=1.2e1|line.LINE_ON_M=8'), want);
    assert.equal(canonicalIdentity(want), want);
});

test('parseIdentity: errors', () => {
    const bad = (s, re) => assert.throws(() => parseIdentity(s), re, s);
    bad('next', /engine/);
    bad('a19e52f', /engine/);
    bad('', /engine/);
    bad('|line.A=1', /engine/);
    bad('v0.3.7|gaps.GAP_ON_M=', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=abc', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=Infinity', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=NaN', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=0x10', /value/);
    bad('v0.3.7|gaps.GAP_ON_M= 5', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=1e999', /value/);
    bad('v0.3.7|gaps.GAP_ON_M=1|gaps.GAP_ON_M=2', /duplicate/);
    bad('v0.3.7|gaps.GAP_ON_M=1|gaps.GAP_ON_M=1', /duplicate/);
    bad('v0.3.7|mode.signals=on|mode.signals=off', /duplicate/);
    bad('v0.3.7|mode.terrain=hilly', /terrain/);
    bad('v0.3.7|mode.speed=on', /speed/);
    bad('v0.3.7|GAP_ON_M=1', /entry/);
    bad('v0.3.7|gaps.GAP_ON_M', /entry/);
    bad('v0.3.7|', /entry/);
    bad('v0.3.7||line.A=1', /entry/);
    bad('v0.3.7|Gaps.A=1', /module/);
    bad('v0.3.7|gaps.1A=1', /key/);
    bad('v0.3.7|gaps.A.B=1', /key/);
});

test('isEngineName', () => {
    for (const ok of ['v0.2.13', 'v1.0.0-beta.3', 'a19e52f1c0de', '000000000000']) {
        assert.equal(isEngineName(ok), true, ok);
    }
    for (const no of ['next', 'a19e52f', 'A19E52F1C0DE', 'a19e52f1c0dea', 'v1.0', '0.2.13', 'v1.0.0-', '', null, 5]) {
        assert.equal(isEngineName(no), false, String(no));
    }
});

test('MODES lists every switch with its allowed values', () => {
    assert.deepEqual(MODES, {
        core: ['rotation', 'turns'], filter: ['on'], provisional: ['on', 'off'], signals: ['on', 'off'],
        terrain: ['live', 'profile'], hillEnd: ['on', 'off'], finish: ['score', 'fixed'],
    });
});

test('modesToOpts', () => {
    assert.deepEqual(
        modesToOpts({core: 'rotation', filter: 'on', provisional: 'off', signals: 'on', terrain: 'profile', hillEnd: 'off', finish: 'fixed'}),
        {core: 'rotation', filter: true, provisional: false, signals: true, terrainMode: 'profile', hillEnd: false, finishRule: 'fixed'});
    assert.deepEqual(modesToOpts({}), {});
    assert.deepEqual(modesToOpts({terrain: 'live'}), {terrainMode: 'live'});
});

test('parseIdentity: names that exist on every object stay ordinary entries', () => {
    const p = parseIdentity('v1.0.0|constructor.A=1|line.__proto__=2');
    assert.equal(Object.hasOwn(p.params, 'constructor'), true);
    assert.deepEqual(Object.keys(p.params.constructor), ['A']);
    assert.deepEqual(Object.keys(p.params.line), ['__proto__']);
    assert.equal(Object.A, undefined);
    assert.equal(canonicalIdentity('v1.0.0|line.__proto__=2|constructor.A=1'), 'v1.0.0|constructor.A=1|line.__proto__=2');
});
