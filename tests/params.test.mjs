// The engine settings tree (pages/src/engine/params.mjs) and the DEFAULTS of the eight modules it covers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as line from '../pages/src/engine/inline.mjs';
import * as signals from '../pages/src/engine/signals.mjs';
import * as gaps from '../pages/src/engine/gaps.mjs';
import * as groups from '../pages/src/engine/groups.mjs';
import * as terrain from '../pages/src/engine/terrainlive.mjs';
import * as finish from '../pages/src/engine/finishscore.mjs';
import * as own from '../pages/src/engine/ownpull.mjs';
import * as change from '../pages/src/engine/changescore.mjs';
import {RATE_MAX} from '../pages/src/engine/climbdisplay.mjs';
import {PARAM_DEFAULTS, checkParams, resolveParams} from '../pages/src/engine/params.mjs';

const MODULES = {line, signals, gaps, groups, terrain, finish, own, change};

test('params: every module\'s DEFAULTS equals its exported constants', () => {
    for (const [name, mod] of Object.entries(MODULES)) {
        assert.ok(mod.DEFAULTS, name);
        assert.equal(PARAM_DEFAULTS[name], mod.DEFAULTS, name);
        for (const [key, value] of Object.entries(mod.DEFAULTS)) {
            if (key === 'SHORT_PULL_S') {
                assert.equal(value, 3, 'signals.SHORT_PULL_S');   // not exported
            } else if (key === 'RATE_MAX') {
                assert.equal(value, RATE_MAX, 'finish.RATE_MAX is climbdisplay.mjs\'s');   // not re-exported by finishscore
            } else {
                assert.equal(mod[key], value, `${name}.${key}`);
            }
        }
    }
    assert.deepEqual(Object.keys(PARAM_DEFAULTS), ['line', 'signals', 'gaps', 'groups', 'terrain', 'finish', 'own', 'change']);
});

test('params: DEFAULTS list what they should', () => {
    assert.equal(Object.keys(line.DEFAULTS).length, 13);
    assert.ok(!('SIG_HISTORY_MS' in signals.DEFAULTS));
    assert.ok('SIG_FALLBACK_MS' in signals.DEFAULTS);
    assert.equal(Object.keys(groups.DEFAULTS).length, 5);
    assert.ok('GAP_GONE_M' in gaps.DEFAULTS);
    assert.ok(!('GAP_CORE_DEFAULTS' in gaps.DEFAULTS));
    assert.deepEqual(Object.keys(finish.DEFAULTS), finish.FINISH_OPT_KEYS);
    assert.ok(!('SCORE_MAX' in terrain.DEFAULTS));
    // every numeric constant a module exports under its prefix is a setting
    const sweeps = [[line, 'LINE_', ['LINE_CORE']], [signals, 'SIG_', ['SIG_HISTORY_MS']], [gaps, 'GAP_', []],
                    [groups, 'GROUP_', []]];
    for (const [mod, prefix, not] of sweeps) {
        let n = 0;
        for (const [k, v] of Object.entries(mod)) {
            if (k.startsWith(prefix) && typeof v === 'number' && !not.includes(k)) {
                assert.equal(mod.DEFAULTS[k], v, k);
                n++;
            }
        }
        assert.ok(n > 4, prefix);
    }
});

test('params: DEFAULTS are frozen and hold only finite numbers', () => {
    assert.ok(Object.isFrozen(PARAM_DEFAULTS));
    for (const [name, mod] of Object.entries(MODULES)) {
        assert.ok(Object.isFrozen(mod.DEFAULTS), name);
        for (const [key, value] of Object.entries(mod.DEFAULTS)) {
            assert.ok(Number.isFinite(value), `${name}.${key}`);
        }
    }
});

test('params: unknown module or key is an error', () => {
    assert.throws(() => checkParams({gap: {GAP_ON_M: 12}}), /gap/);
    assert.throws(() => checkParams({gaps: {GAP_ONM: 12}}), /gaps\.GAP_ONM/);
    assert.throws(() => checkParams({signals: {SIG_HISTORY_MS: 1}}), /signals\.SIG_HISTORY_MS/);
    assert.throws(() => checkParams({line: {GAP_ON_M: 12}}), /line\.GAP_ON_M/);
    assert.throws(() => checkParams({finish: {SCORE_MAX: 12}}), /finish\.SCORE_MAX/);
    assert.throws(() => checkParams({gaps: 12}), /gaps/);
    assert.throws(() => resolveParams({gaps: {GAP_ONM: 12}}), /gaps\.GAP_ONM/);
});

test('params: values must be finite numbers', () => {
    for (const bad of ['12', NaN, Infinity, -Infinity, null, true, undefined]) {
        assert.throws(() => checkParams({gaps: {GAP_ON_M: bad}}), /gaps\.GAP_ON_M/, String(bad));
    }
    // the message shows the value with its type: "12" is a string, not the number 12
    assert.throws(() => checkParams({gaps: {GAP_ON_M: '12'}}), e => e.message.includes('"12"') && e.message.includes('string'));
    assert.throws(() => checkParams({gaps: {GAP_ON_M: ''}}), e => e.message.includes('""') && e.message.includes('string'));
    for (const [bad, text] of [[NaN, 'NaN'], [Infinity, 'Infinity'], [-Infinity, '-Infinity']]) {
        assert.throws(() => checkParams({gaps: {GAP_ON_M: bad}}), e => e.message.includes(`not ${text}`), text);
    }
    const ok = {gaps: {GAP_ON_M: 12}, line: {LINE_ON_M: 0}};
    assert.equal(checkParams(ok), ok);
});

test('params: terrain accepts SCORE_MAX', () => {
    const tree = {terrain: {SCORE_IN: 14, SCORE_MAX: 30}};
    assert.equal(checkParams(tree), tree);
    assert.deepEqual(resolveParams(tree).terrain, {SCORE_IN: 14, SCORE_MAX: 30});
    assert.throws(() => checkParams({terrain: {SCORE_MAX: '30'}}), /terrain\.SCORE_MAX/);
});

test('params: terrain accepts ROLLER_DOWN_S (default 15); DESCENT_RULE is gone', () => {
    assert.equal(PARAM_DEFAULTS.terrain.ROLLER_DOWN_S, 15);
    assert.equal(terrain.ROLLER_S, 45);
    assert.ok(!('DESCENT_RULE' in PARAM_DEFAULTS.terrain));
    const tree = {terrain: {ROLLER_DOWN_S: 45}};
    assert.equal(checkParams(tree), tree);
    assert.deepEqual(resolveParams(tree).terrain, {ROLLER_DOWN_S: 45});
    assert.equal(checkParams({terrain: {ROLLER_DOWN_S: 0}}).terrain.ROLLER_DOWN_S, 0);
    assert.throws(() => checkParams({terrain: {DESCENT_RULE: 1}}), /unknown setting terrain\.DESCENT_RULE/);
    assert.throws(() => checkParams({terrain: {DESCENT_RULE: 0}}), /unknown setting terrain\.DESCENT_RULE/);
    assert.throws(() => checkParams({terrain: {ROLLER_DOWN_S: NaN}}), /terrain\.ROLLER_DOWN_S/);
});

test('params: terrain accepts the descent sprint trigger SPRINT_ON (0, 1 or 2), SPRINT_F, SPRINT_S, SPRINT_MIN_W', () => {
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_ON, 1);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_F, 1.75);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_S, 5);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_MIN_W, 250);
    const tree = {terrain: {SPRINT_ON: 1, SPRINT_F: 1.75, SPRINT_S: 4, SPRINT_MIN_W: 0}};
    assert.equal(checkParams(tree), tree);
    assert.deepEqual(resolveParams(tree).terrain, {SPRINT_ON: 1, SPRINT_F: 1.75, SPRINT_S: 4, SPRINT_MIN_W: 0});
    for (const on of [0, 1, 2]) {
        assert.equal(checkParams({terrain: {SPRINT_ON: on}}).terrain.SPRINT_ON, on);
    }
    for (const bad of [3, 0.5, -1]) {
        assert.throws(() => checkParams({terrain: {SPRINT_ON: bad}}), /terrain\.SPRINT_ON must be 0, 1 or 2/, String(bad));
    }
    assert.throws(() => checkParams({terrain: {SPRINT_ON: '1'}}), /terrain\.SPRINT_ON/);
    assert.throws(() => checkParams({terrain: {SPRINT_F: NaN}}), /terrain\.SPRINT_F/);
});

test('params: terrain accepts the sprint in W/kg SPRINT_WKG (0 or 1), SPRINT_MIN_WKG and SPRINT_COAST_WKG', () => {
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_WKG, 1);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_MIN_WKG, 4.5);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_COAST_WKG, 0);
    const tree = {terrain: {SPRINT_WKG: 1, SPRINT_MIN_WKG: 3.5, SPRINT_COAST_WKG: 1}};
    assert.equal(checkParams(tree), tree);
    assert.deepEqual(resolveParams(tree).terrain, {SPRINT_WKG: 1, SPRINT_MIN_WKG: 3.5, SPRINT_COAST_WKG: 1});
    for (const on of [0, 1]) {
        assert.equal(checkParams({terrain: {SPRINT_WKG: on}}).terrain.SPRINT_WKG, on);
    }
    for (const bad of [2, 0.5, -1]) {
        assert.throws(() => checkParams({terrain: {SPRINT_WKG: bad}}), /terrain\.SPRINT_WKG must be 0 or 1/, String(bad));
    }
    assert.throws(() => checkParams({terrain: {SPRINT_WKG: '1'}}), /terrain\.SPRINT_WKG/);
    assert.throws(() => checkParams({terrain: {SPRINT_MIN_WKG: NaN}}), /terrain\.SPRINT_MIN_WKG/);
});

test('params: terrain accepts the descent hold HOLD_LO and HOLD_HI; HOLD_HI under HOLD_LO is an error', () => {
    assert.equal(PARAM_DEFAULTS.terrain.HOLD_LO, 0.7);
    assert.equal(PARAM_DEFAULTS.terrain.HOLD_HI, 1.3);
    for (const part of [{HOLD_LO: 0.7}, {HOLD_LO: 0.85, HOLD_HI: 0.85}, {HOLD_LO: 0, HOLD_HI: 0.5}]) {
        const tree = {terrain: part};
        assert.equal(checkParams(tree), tree, JSON.stringify(part));
        assert.deepEqual(resolveParams(tree).terrain, part);
    }
    for (const part of [{HOLD_LO: 0.9, HOLD_HI: 0.8}, {HOLD_LO: 1.4}, {HOLD_HI: 0.5}]) {
        assert.throws(() => checkParams({terrain: part}), /terrain\.HOLD_HI \(.+\) must be at least terrain\.HOLD_LO/,
                      JSON.stringify(part));
    }
    assert.throws(() => checkParams({terrain: {HOLD_LO: 0.9, HOLD_HI: 0.8}}),
                  {message: 'params: terrain.HOLD_HI (0.8) must be at least terrain.HOLD_LO (0.9): the hold would never be on'});
    assert.throws(() => checkParams({terrain: {HOLD_LO: NaN}}), /terrain\.HOLD_LO/);
});

test('params: terrain accepts the own-baseline mode SPRINT_OWN (0 or 1) and its sample counts as whole numbers of 1 or more', () => {
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_OWN, 1);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_OWN_LO, 0.6);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_OWN_HI, 1.5);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_OWN_BASE_S, 10);
    assert.equal(PARAM_DEFAULTS.terrain.SPRINT_OWN_S, 4);
    for (const on of [0, 1]) {
        assert.equal(checkParams({terrain: {SPRINT_OWN: on}}).terrain.SPRINT_OWN, on);
    }
    for (const bad of [2, 0.5]) {
        assert.throws(() => checkParams({terrain: {SPRINT_OWN: bad}}),
                      {message: `params: terrain.SPRINT_OWN must be 0 or 1, not ${bad}`}, String(bad));
    }
    for (const key of ['SPRINT_OWN_S', 'SPRINT_OWN_BASE_S']) {
        for (const ok of [1, 10]) {
            assert.equal(checkParams({terrain: {[key]: ok}}).terrain[key], ok, `${key} ${ok}`);
        }
        for (const bad of [0, -1, 2.5]) {
            assert.throws(() => checkParams({terrain: {[key]: bad}}),
                          {message: `params: terrain.${key} must be a whole number of 1 or more, not ${bad}`}, `${key} ${bad}`);
        }
    }
    const tree = {terrain: {SPRINT_OWN: 1, SPRINT_OWN_LO: 0.5, SPRINT_OWN_HI: 1.75, SPRINT_OWN_BASE_S: 15, SPRINT_OWN_S: 3}};
    assert.deepEqual(resolveParams(tree).terrain, tree.terrain);
    assert.throws(() => checkParams({terrain: {SPRINT_OWN_LO: NaN}}), /terrain\.SPRINT_OWN_LO/);
});

test('params: SPRINT_OWN_LO and SPRINT_OWN_HI are above 0 and LO under HI, each against the other\'s default', () => {
    for (const bad of [0, -0.6]) {
        assert.throws(() => checkParams({terrain: {SPRINT_OWN_LO: bad}}),
                      {message: `params: terrain.SPRINT_OWN_LO must be above 0, not ${bad}`}, `LO ${bad}`);
        assert.throws(() => checkParams({terrain: {SPRINT_OWN_HI: bad}}),
                      {message: `params: terrain.SPRINT_OWN_HI must be above 0, not ${bad}`}, `HI ${bad}`);
    }
    assert.throws(() => checkParams({terrain: {SPRINT_OWN_LO: Infinity}}), /terrain\.SPRINT_OWN_LO must be a finite number/);
    for (const part of [{SPRINT_OWN_LO: 1.5, SPRINT_OWN_HI: 1.5}, {SPRINT_OWN_LO: 0.9, SPRINT_OWN_HI: 0.8},
                        {SPRINT_OWN_LO: 1.5}, {SPRINT_OWN_HI: 0.6}]) {
        assert.throws(() => checkParams({terrain: part}), /terrain\.SPRINT_OWN_LO \(.+\) must be under terrain\.SPRINT_OWN_HI/,
                      JSON.stringify(part));
    }
    assert.throws(() => checkParams({terrain: {SPRINT_OWN_HI: 0.5}}),
                  {message: 'params: terrain.SPRINT_OWN_LO (0.6) must be under terrain.SPRINT_OWN_HI (0.5): a rider at a ' +
                            'steady power would be low and a jumper at once'});
    for (const part of [{SPRINT_OWN_LO: 1.4}, {SPRINT_OWN_HI: 0.7}, {SPRINT_OWN_LO: 0.01, SPRINT_OWN_HI: 0.02}]) {
        const tree = {terrain: part};
        assert.equal(checkParams(tree), tree, JSON.stringify(part));
    }
});

test('params: an empty or missing tree resolves to empty parts', () => {
    const empty = {line: {}, signals: {}, gaps: {}, groups: {}, terrain: {}, finish: {}, own: {}, change: {}};
    assert.deepEqual(resolveParams(undefined), empty);
    assert.deepEqual(resolveParams(null), empty);
    assert.deepEqual(resolveParams({}), empty);
    assert.equal(resolveParams(undefined), resolveParams(null));
    assert.ok(Object.isFrozen(resolveParams(undefined)));
    assert.deepEqual(checkParams(null), {});
    assert.deepEqual(checkParams(undefined), {});
});

test('params: resolveParams holds only the given keys, frozen', () => {
    const r = resolveParams({gaps: {GAP_ON_M: 12}, line: {LINE_ON_M: 8}});
    assert.deepEqual(r.gaps, {GAP_ON_M: 12});
    assert.deepEqual(r.line, {LINE_ON_M: 8});
    assert.deepEqual(r.signals, {});
    for (const part of Object.values(r)) assert.ok(Object.isFrozen(part));
    assert.ok(Object.isFrozen(r));
});

test('params: resolveParams is memoised by identity', () => {
    const tree = {gaps: {GAP_ON_M: 12}};
    assert.equal(resolveParams(tree), resolveParams(tree));
    assert.notEqual(resolveParams({gaps: {GAP_ON_M: 12}}), resolveParams(tree));
});

test('params: the gap warning\'s series lengths stay within what the sensors keep', async () => {
    // The sensor store keeps SENSOR_KEEP_N values per rider (sensors.mjs); a longer series would silently run as that.
    const {SENSOR_KEEP_N} = await import('../pages/src/engine/sensors.mjs');
    assert.equal(SENSOR_KEEP_N, 30);
    for (const key of ['GAP_POWER_N', 'GAP_DV_N', 'GAP_DRAFT_N', 'GAP_POWER_MIN']) {
        const tree = {gaps: {[key]: SENSOR_KEEP_N}};
        assert.equal(checkParams(tree), tree, `${key} = ${SENSOR_KEEP_N} is allowed`);
        assert.throws(() => checkParams({gaps: {[key]: SENSOR_KEEP_N + 1}}),
                      e => e.message.includes(`gaps.${key}`) && e.message.includes(String(SENSOR_KEEP_N)), key);
    }
    assert.equal(checkParams({gaps: {GAP_ON_M: 31}}).gaps.GAP_ON_M, 31, 'other keys have no such bound');
});


test('params: LINE_DRAFT_N is bounded like the gap series (the in-line score reads the same store)', () => {
    const tree = {line: {LINE_DRAFT_N: 30}};
    assert.equal(checkParams(tree), tree);
    assert.throws(() => checkParams({line: {LINE_DRAFT_N: 31}}),
                  e => e.message.includes('line.LINE_DRAFT_N') && e.message.includes('30') && e.message.includes('window'));
    assert.equal(checkParams({line: {LINE_ON_M: 31}}).line.LINE_ON_M, 31, 'other line keys have no such bound');
});

test('params: GAP_POWER_MIN above GAP_POWER_N is an error naming both (merged over the defaults)', () => {
    assert.equal(gaps.GAP_POWER_MIN, 10);
    assert.equal(gaps.GAP_POWER_N, 30);
    const both = e => e.message.includes('gaps.GAP_POWER_MIN') && e.message.includes('gaps.GAP_POWER_N');
    // N given alone, under the default MIN of 10
    assert.throws(() => checkParams({gaps: {GAP_POWER_N: 9}}), both);
    // both given, MIN over N; and MIN over a N that is not under the default MIN
    assert.throws(() => checkParams({gaps: {GAP_POWER_MIN: 12, GAP_POWER_N: 11}}), both);
    assert.throws(() => resolveParams({gaps: {GAP_POWER_MIN: 20, GAP_POWER_N: 5}}), both);
    // equal is fine: the mean needs MIN samples and N are kept
    for (const g of [{GAP_POWER_N: 10}, {GAP_POWER_MIN: 5, GAP_POWER_N: 5}, {GAP_POWER_MIN: 30}, {GAP_POWER_MIN: 1, GAP_POWER_N: 3}]) {
        assert.deepEqual(checkParams({gaps: g}).gaps, g, JSON.stringify(g));
    }
    // another module's tree, or none of the two keys, is not looked at
    assert.deepEqual(checkParams({line: {LINE_ON_M: 8}}), {line: {LINE_ON_M: 8}});
    assert.deepEqual(checkParams({gaps: {GAP_ON_M: 8}}), {gaps: {GAP_ON_M: 8}});
});

test('params: change.CHG_ON is 0 or 1, never another number', () => {
    assert.equal(change.CHG_ON, 1, 'on by default (the user\'s pick, 3 Dec 2026)');
    for (const ok of [0, 1]) {
        const tree = {change: {CHG_ON: ok}};
        assert.equal(checkParams(tree), tree);
    }
    for (const bad of [2, -1, 0.5]) {
        assert.throws(() => checkParams({change: {CHG_ON: bad}}), /change\.CHG_ON must be 0 or 1/, String(bad));
    }
    assert.throws(() => checkParams({change: {CHG_ON: '1'}}), /change\.CHG_ON/);
    assert.throws(() => resolveParams({change: {CHG_ON: 2}}), /change\.CHG_ON must be 0 or 1/);
    assert.deepEqual(resolveParams({change: {THRESHOLD: 8}}).change, {THRESHOLD: 8});
    assert.throws(() => checkParams({change: {THRESHOLDS: 8}}), /change\.THRESHOLDS/);
});
