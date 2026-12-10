import test from 'node:test';
import assert from 'node:assert/strict';
import {widestFit, FIT_WDTH_MIN, FIT_WDTH_MAX, FIT_WDTH_STEP} from '../pages/src/engine/fitwidth.mjs';

// fits(w) recording every width it was asked for.
const spy = ok => {
    const calls = [];
    return {calls, fits: w => (calls.push(w), ok(w))};
};

test('the constants', () => {
    assert.deepEqual([FIT_WDTH_MIN, FIT_WDTH_MAX, FIT_WDTH_STEP], [70, 100, 5]);
});

test('all fit: the widest', () => {
    const s = spy(() => true);
    assert.equal(widestFit(s.fits), 100);
    assert.deepEqual(s.calls, [75, 80, 85, 90, 95, 100]);
});

test('none fits: the narrowest, after trying only the first step', () => {
    const s = spy(() => false);
    assert.equal(widestFit(s.fits), 70);
    assert.deepEqual(s.calls, [75]);
});

test('fits up to 85: 85', () => {
    const s = spy(w => w <= 85);
    assert.equal(widestFit(s.fits), 85);
    assert.deepEqual(s.calls, [75, 80, 85, 90]);
});

test('stops at the first failure even if a later width would fit', () => {
    const s = spy(w => w !== 80);
    assert.equal(widestFit(s.fits), 75);
    assert.deepEqual(s.calls, [75, 80]);
});

test('never asks for the narrowest width', () => {
    for (const ok of [() => true, () => false, w => w <= 90]) {
        const s = spy(ok);
        widestFit(s.fits);
        assert.ok(!s.calls.includes(70), JSON.stringify(s.calls));
    }
});

test('custom min, max and step', () => {
    const s = spy(w => w <= 90);
    assert.equal(widestFit(s.fits, {min: 60, max: 100, step: 10}), 90);
    assert.deepEqual(s.calls, [70, 80, 90, 100]);
    // max not on the step grid: never past max.
    const t = spy(() => true);
    assert.equal(widestFit(t.fits, {min: 70, max: 88, step: 5}), 85);
    assert.deepEqual(t.calls, [75, 80, 85]);
    // min = max: nothing to try.
    const u = spy(() => true);
    assert.equal(widestFit(u.fits, {min: 80, max: 80}), 80);
    assert.deepEqual(u.calls, []);
});
