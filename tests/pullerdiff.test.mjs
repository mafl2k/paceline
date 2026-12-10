// The puller against his plan for captain mode (pages/src/engine/pullerdiff.mjs).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pullerAvgW, pullerDiffText, PULLER_DIFF_MS, PULLER_DIFF_MIN_N} from '../pages/src/engine/pullerdiff.mjs';

const rows = (from, to, w) => Array.from({length: to - from + 1}, (_, i) => ({t: (from + i) * 1000, w: typeof w === 'function' ? w(from + i) : w}));

test('pullerAvgW: the mean over the last 10 s, at least 5 samples', () => {
    assert.equal(PULLER_DIFF_MS, 10000);
    assert.equal(PULLER_DIFF_MIN_N, 5);
    // 0..20 s: 200 W until 10 s, 300 W after; at 20 s the window (10, 20] holds 11..20: all 300 W.
    assert.equal(pullerAvgW(rows(0, 20, s => (s <= 10 ? 200 : 300)), {now: 20000}), 300);
    // A sample exactly 10 s back is outside; one in the future is not counted.
    assert.equal(pullerAvgW([...rows(10, 10, 100), ...rows(11, 15, 300), {t: 21000, w: 999}], {now: 20000}), 300);
    // Fewer than 5 samples with a power: no figure; missing powers do not count.
    assert.equal(pullerAvgW([...rows(16, 19, 300), {t: 20000, w: null}], {now: 20000}), null);
    assert.equal(pullerAvgW(null, {now: 20000}), null);
});


test('pullerAvgW: only his pull counts, not the draft before it', () => {
    const r = rows(0, 20, s => (s < 14 ? 150 : 300));
    // His pull started at 14 s: 14..20 are 7 samples at 300 W, the 150 W in the draft before do not count.
    assert.equal(pullerAvgW(r, {now: 20000, since: 14000}), 300);
    // Three seconds into his pull: too few samples, no figure yet.
    assert.equal(pullerAvgW(r, {now: 16000, since: 14000}), null);
    // A pull longer than 10 s: the last 10 s as before.
    assert.equal(pullerAvgW(rows(0, 30, 250), {now: 30000, since: 2000}), 250);
});

test('pullerDiffText: W/kg with one decimal, whole watts, sign and a real minus; null without the figures', () => {
    assert.equal(pullerDiffText({avgW: 315, planW: 350, weightKg: 70, unit: 'Wkg'}), '−0.5');
    assert.equal(pullerDiffText({avgW: 371, planW: 350, weightKg: 70, unit: 'Wkg'}), '+0.3');
    assert.equal(pullerDiffText({avgW: 351, planW: 350, weightKg: 70, unit: 'Wkg'}), '0.0');
    assert.equal(pullerDiffText({avgW: 315, planW: 350, weightKg: 70, unit: 'W'}), '−35');
    assert.equal(pullerDiffText({avgW: 362, planW: 350, weightKg: null, unit: 'W'}), '+12');
    assert.equal(pullerDiffText({avgW: 350.4, planW: 350, weightKg: 70, unit: 'W'}), '0');
    assert.equal(pullerDiffText({avgW: null, planW: 350, weightKg: 70, unit: 'Wkg'}), null);
    assert.equal(pullerDiffText({avgW: 300, planW: null, weightKg: 70, unit: 'Wkg'}), null);
    assert.equal(pullerDiffText({avgW: 300, planW: 350, weightKg: null, unit: 'Wkg'}), null);
});
