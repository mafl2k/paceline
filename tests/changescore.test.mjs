// The change score's account (pages/src/engine/changescore.mjs): priors, one step of the account, the evidence of one
// sample from the sensor history. Made-up riders only (ids 1 and 2 are the old owner and the new front rider).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TERMS, DEFAULTS, priorOf, evidenceOf, accountStep} from '../pages/src/engine/changescore.mjs';
import * as mod from '../pages/src/engine/changescore.mjs';

const NOW = 100000;
// A history row, `ago` ms before NOW.
const row = (ago, o = {}) => ({t: NOW - ago, d: null, x: null, w: null, v: null, ...o});
// One row per second for the last 3 s (t > NOW - 3000): 2900, 1900, 900 ms ago.
const recent = o => [row(2900, o), row(1900, o), row(900, o)];
const SIG = {on: [null, null, null, null], gone: false};
const ev = (hist, extra = {}) => evidenceOf(hist, {now: NOW, from: 1, to: 2, sig: SIG, planWatts: 200,
                                                    groupIds: [1, 2, 3], params: null, ...extra});
const only = (e, ...names) => TERMS.filter(t => e[t] === 1).join() === names.join();

test('changescore: DEFAULTS are the user\'s pick (run #59, 3 Dec 2026), frozen, each a named export', () => {
    // The starting values with the account on and the search's three best changes: W_WEAK -4, P_BACK 1, W_COMPRESS -1.
    assert.deepEqual(DEFAULTS, {CHG_ON: 1, DECAY: 0.9, THRESHOLD: 10, P_NEXT: 6, P_NEXT1: 3, P_NEXT2: 2, P_FAR: 0,
        P_BACK: 1, W_FRONT: 1.2, W_S1: 1, W_S2: 1, W_S3: 1, W_S4: 1, W_POWER: 1, W_WEAK: -4, W_DRAFTFRONT: -3,
        W_ABREAST: -3, W_COMPRESS: -1, W_FROMBACK: -0.5, W_OLDGONE: 2, POWER_PCT: 85, WEAK_PCT: 70,
        DRAFT_FRONT_W: 30, ABREAST_M: 3, LOOKBACK_MS: 20000, COMPRESS_FRAC: 0.7, BACK_RANK: 2});
    assert.ok(Object.isFrozen(DEFAULTS));
    for (const [k, v] of Object.entries(DEFAULTS)) assert.equal(mod[k], v, k);
    assert.deepEqual(TERMS, ['front', 's1', 's2', 's3', 's4', 'power', 'weak', 'draftFront', 'abreast', 'compress',
        'fromBack', 'oldGone']);
});

test('priorOf: by line distance', () => {
    assert.equal(priorOf({kind: 'next', skipped: []}), 6);
    assert.equal(priorOf({kind: 'skip', skipped: [5]}), 3);
    assert.equal(priorOf({kind: 'skip', skipped: [5, 6]}), 2);
    assert.equal(priorOf({kind: 'skip', skipped: [5, 6, 7]}), 0);
    assert.equal(priorOf({kind: 'back', skipped: []}), 1);
    assert.equal(priorOf({kind: 'other', skipped: []}), 0);
    // this run's values win over the defaults
    assert.equal(priorOf({kind: 'next', skipped: []}, {P_NEXT: 4}), 4);
    assert.equal(priorOf({kind: 'skip', skipped: [5]}, {P_NEXT1: 1}), 1);
});

const FRONT_ONLY = Object.fromEntries(TERMS.map(t => [t, t === 'front' ? 1 : 0]));
// The sample number (1-based) of the first go for the same evidence every sample, or 0 when none within 60.
function firstGo(prior, evidence) {
    let acc = null;
    for (let i = 1; i <= 60; i++) {
        const r = accountStep(acc, {key: 'a|1|o', prior, evidence});
        if (r.go) return i;
        acc = r.acc;
    }
    return 0;
}

test('accountStep: the clean plan\'s next fires at the first sample', () => {
    const evidence = {...FRONT_ONLY, s1: 1, s2: 1, s3: 1, s4: 1, power: 1};
    const r = accountStep(null, {key: 'a|1|o', prior: 6, evidence});
    assert.ok(Math.abs(r.score - 11.6) < 1e-9, String(r.score));
    assert.equal(r.go, true);
    assert.deepEqual(r.terms, ['front', 's1', 's2', 's3', 's4', 'power']);
    assert.deepEqual(r.acc, {key: 'a|1|o', score: r.score});
});

test('accountStep: front alone fires at sample 11 for the next, 18 for a far rider', () => {
    assert.equal(firstGo(6, FRONT_ONLY), 11);
    assert.equal(firstGo(0, FRONT_ONLY), 18);
});

test('accountStep: abreast is as slow as front alone', () => {
    // front + s1 + s2 + power = 1.2 + 3 = 4.2, abreast -3: 1.2 per sample, the same sum as front alone
    const evidence = {...FRONT_ONLY, s1: 1, s2: 1, power: 1, abreast: 1};
    assert.equal(firstGo(6, evidence), 11);
    assert.ok(firstGo(6, evidence) > 8, 'later than today\'s 8 s fallback');
});

test('accountStep: a new stint starts over', () => {
    let acc = null;
    for (let i = 0; i < 5; i++) acc = accountStep(acc, {key: 'a|1|o', prior: 6, evidence: FRONT_ONLY}).acc;
    assert.ok(acc.score > 6);
    const evidence = {...FRONT_ONLY, s1: 1};
    const r = accountStep(acc, {key: 'b|2|o', prior: 0, evidence});
    assert.ok(Math.abs(r.score - (0 * 0.9 + 1.2 + 1)) < 1e-9, String(r.score));
    assert.equal(r.acc.key, 'b|2|o');
    // the same key goes on from the account, not from the prior
    const same = accountStep(acc, {key: 'a|1|o', prior: 0, evidence});
    assert.ok(Math.abs(same.score - (acc.score * 0.9 + 2.2)) < 1e-9);
});

test('accountStep: this run\'s params win; missing evidence counts 0; terms list only the 1s', () => {
    const r = accountStep(null, {key: 'k', prior: 10, evidence: {front: 1, weak: 1}, params: {DECAY: 0.5, W_WEAK: -1}});
    assert.ok(Math.abs(r.score - (10 * 0.5 + 1.2 - 1)) < 1e-9, String(r.score));
    assert.deepEqual(r.terms, ['front', 'weak']);
    const none = accountStep(null, {key: 'k', prior: 3, evidence: {}});
    assert.equal(none.score, 2.7);
    assert.equal(none.go, false);
    assert.deepEqual(none.terms, []);
});

test('evidenceOf: missing data counts 0', () => {
    for (const hist of [{}, null, undefined, {1: [], 2: []}]) {
        const e = evidenceOf(hist, {now: NOW, from: 1, to: 2, sig: {on: [null, null, null, null], gone: false},
                                    planWatts: 200, groupIds: [1, 2], params: null});
        assert.deepEqual(Object.keys(e), TERMS);
        assert.ok(only(e, 'front'), JSON.stringify(e));
        for (const t of TERMS) assert.ok(e[t] === 0 || e[t] === 1, t);
    }
    // rows full of nulls, no signal object, no group
    const nulls = {1: recent({}), 2: recent({})};
    const e = evidenceOf(nulls, {now: NOW, from: 1, to: 2, sig: null, planWatts: undefined, groupIds: undefined});
    assert.ok(only(e, 'front'), JSON.stringify(e));
});

test('evidenceOf: s1-s4 and oldGone come from the signals', () => {
    const e = ev({}, {sig: {on: [true, false, null, true], gone: false}});
    assert.ok(only(e, 'front', 's1', 's4'), JSON.stringify(e));
    const g = ev({}, {sig: {on: [true, null, null, null], gone: true}});
    assert.ok(only(g, 'front', 's1', 'oldGone'), JSON.stringify(g));
});

test('evidenceOf: off-plan rider and no plan watts', () => {
    const hist = {2: recent({w: 300})};
    for (const planWatts of [null, undefined, 0, NaN]) {
        const e = ev(hist, {planWatts});
        assert.equal(e.power, 0, String(planWatts));
        assert.equal(e.weak, 0, String(planWatts));
    }
    // sanity: with the plan watts the same history is power
    assert.equal(ev(hist, {planWatts: 200}).power, 1);
});

test('evidenceOf: power and weak at the boundaries (85 %, 70 % of the plan watts)', () => {
    const at = w => ev({2: recent({w})}, {planWatts: 100});
    assert.ok(only(at(85), 'front', 'power'));
    assert.ok(only(at(84), 'front'));
    assert.ok(only(at(70), 'front'));
    assert.ok(only(at(69), 'front', 'weak'));
    assert.ok(only(at(120), 'front', 'power'));
    // the mean over the last 3 s: a row older than that does not count
    const old = [row(3500, {w: 10}), ...recent({w: 90})];
    assert.ok(only(ev({2: old}, {planWatts: 100}), 'front', 'power'));
    // fewer than 2 samples: neither
    assert.ok(only(ev({2: [row(900, {w: 300})]}, {planWatts: 100}), 'front'));
    assert.ok(only(ev({2: [row(900, {w: 10})]}, {planWatts: 100}), 'front'));
    // rows without power do not count as samples
    assert.ok(only(ev({2: [row(2900, {w: 90}), row(1900), row(900)]}, {planWatts: 100}), 'front'));
});

test('evidenceOf: draft at the front above 30 W', () => {
    assert.ok(only(ev({2: recent({d: 31})}), 'front', 'draftFront'));
    assert.ok(only(ev({2: recent({d: 30})}), 'front'));
    assert.ok(only(ev({2: [row(2900, {d: 40}), row(1900, {d: 40}), row(900, {d: null})]}), 'front', 'draftFront'));
});

test('evidenceOf: abreast = under 3 m apart and both in the wind (drafts at most 5 W)', () => {
    const hist = (dx, dFrom = 0, dTo = 0) => ({
        1: recent({x: 500, d: dFrom}),
        2: recent({x: 500 + dx, d: dTo}),
    });
    assert.ok(only(ev(hist(2.9)), 'front', 'abreast'));
    assert.ok(only(ev(hist(3)), 'front'));
    assert.ok(only(ev(hist(-2.9)), 'front', 'abreast'), 'ahead or behind alike');
    assert.ok(only(ev(hist(2, 6, 0)), 'front'), 'the old owner in the draft');
    assert.ok(only(ev(hist(2, 0, 6)), 'front'), 'the new rider in the draft');
    assert.ok(only(ev(hist(2, 5, 5)), 'front', 'abreast'), '5 W is still the wind');
    // no position of the old owner: unknown
    assert.ok(only(ev({2: recent({x: 502, d: 0})}), 'front'));
});

// A group of three riders on a road, x in metres (larger = further ahead). `ago` rows are LOOKBACK_MS back.
const groupHist = (nowX, agoX) => Object.fromEntries([1, 2, 3].map((id, i) => [id, [row(20000, {x: agoX[i]}), row(900, {x: nowX[i]})]]));

test('evidenceOf: compress = the group\'s length now at most 70 % of its length 20 s ago', () => {
    // length 10 m then (rider 1 at 0, rider 3 at 10), 7 and 7.1 m now
    assert.ok(only(ev(groupHist([0, 3, 7], [0, 5, 10])), 'front', 'compress'));
    assert.ok(only(ev(groupHist([0, 3, 7.1], [0, 5, 10])), 'front'));
    // a rider with no sample 20 s ago or now is not in the length
    const partial = groupHist([0, 3, 7], [0, 5, 10]);
    partial[3] = [row(900, {x: 7})];
    assert.ok(only(ev(partial), 'front'), 'then the length is 5 m, now 7 m');
    // nobody 20 s ago: unknown
    assert.ok(only(ev({1: [row(900, {x: 0})], 2: [row(900, {x: 3})], 3: [row(900, {x: 7})]}), 'front'));
    // a group that was one point long cannot shrink
    assert.ok(only(ev(groupHist([0, 0, 0], [5, 5, 5])), 'front'));
});

test('evidenceOf: fromBack = the new rider was at road rank 2 or more 20 s ago (0 = in front)', () => {
    // 20 s ago: rider 2 behind riders 3 and 1 (rank 2), x now the same for all
    const now = [0, 10, 20];   // spread out: the group does not compress
    assert.ok(only(ev(groupHist(now, [10, 5, 12])), 'front', 'fromBack'));
    // rank 1: behind one rider only
    assert.ok(only(ev(groupHist(now, [10, 5, 3])), 'front'));
    // in front: rank 0
    assert.ok(only(ev(groupHist(now, [3, 8, 5])), 'front'));
    // ties are not ahead
    assert.ok(only(ev(groupHist(now, [5, 5, 5])), 'front'));
    // the rider has no sample 20 s ago: unknown; a newer sample is not the "ago" sample
    const noAgo = groupHist(now, [10, 5, 12]);
    noAgo[2] = [row(900, {x: 0})];
    assert.ok(only(ev(noAgo), 'front'));
    // the latest sample at or before 20 s back counts, not an older one
    const two = groupHist(now, [10, 5, 12]);
    two[2] = [row(30000, {x: 99}), row(21000, {x: 5}), row(900, {x: 0})];
    assert.ok(only(ev(two), 'front', 'fromBack'));
});

test('evidenceOf: the params\' values win', () => {
    const hist = {2: recent({w: 90})};
    assert.ok(only(ev(hist, {planWatts: 100, params: {POWER_PCT: 95}}), 'front'));
    assert.ok(only(ev(hist, {planWatts: 100, params: {WEAK_PCT: 95}}), 'front', 'power', 'weak'));   // 90 % is still power at 85 %
});
