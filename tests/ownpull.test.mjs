// Own pull time (pages/src/engine/ownpull.mjs) and its use in rotationView.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ownBook, ownExpected, ownRecord, ownUndo, OWN_KEEP} from '../pages/src/engine/ownpull.mjs';
import * as R from '../pages/src/engine/rotation.mjs';

const book = (own, kind, from, to, {prevSince = 1000, since = 41000, climb = false} = {}) =>
    ownBook(own, {change: {kind, from, to}, prevFront: {puller: from, since: prevSince}, front: {puller: to, since}, climb});

test('ownpull: records the old owner\'s pull start to start, keeps the last OWN_KEEP', () => {
    assert.deepEqual(book(null, 'next', 'a', 'b').pulls, {a: [40]});
    assert.deepEqual(book({pulls: {a: [30]}}, 'skip', 'a', 'b').pulls, {a: [30, 40]});
    const same = {pulls: {a: [30]}, skip: null, rec: null, skipWas: null};
    assert.equal(ownBook(same, {change: null}), same);
    let pulls = {};
    for (let i = 1; i <= OWN_KEEP + 2; i++) {
        pulls = ownRecord(pulls, 'a', i);
    }
    assert.deepEqual(pulls.a, [3, 4, 5, 6, 7]);
    assert.deepEqual(ownUndo({}, 'a'), {});
});

test('ownpull: the race start clears the warm-up; the start puller\'s and a first owner\'s pull are not recorded', () => {
    const warm = {pulls: {a: [60, 60], b: [60, 60]}, skip: null, rec: null, skipWas: null};
    let o = ownBook(warm, {change: {kind: 'start', from: null, to: 'a'}, prevFront: {puller: null, since: null},
                           front: {puller: 'a', since: 0}});
    assert.deepEqual(o, {pulls: {}, skip: 'a', rec: null, skipWas: null});
    o = book(o, 'next', 'a', 'b');                  // the start puller's bonus pull: not recorded
    assert.deepEqual(o.pulls, {});
    o = book(o, 'next', 'b', 'c');
    assert.deepEqual(o.pulls, {b: [40]});
    // A reset mid-race: the first owner's since is only when this window saw him, so his pull is not recorded.
    o = ownBook(o, {change: {kind: 'first', from: null, to: 'd'}, prevFront: {puller: null, since: null},
                    front: {puller: 'd', since: 90000}});
    assert.deepEqual(o.pulls, {b: [40]});
    assert.equal(o.skip, 'd');
    o = book(o, 'next', 'd', 'e', {prevSince: 90000, since: 113000});
    assert.deepEqual(o.pulls, {b: [40]});
    assert.equal(o.skip, null);
});

test('ownpull: a return takes back only what its change did; a climb stint is no pull', () => {
    let o = book({pulls: {a: [30]}}, 'next', 'a', 'b');
    assert.deepEqual(o.pulls, {a: [30, 40]});
    o = ownBook(o, {change: {kind: 'return', from: 'b', to: 'a'}});
    assert.deepEqual(o.pulls, {a: [30]});
    // The change taken back recorded nothing (a's start bonus pull): a's older pull stays, and he is skip again.
    o = book({pulls: {a: [30]}, skip: 'a'}, 'next', 'a', 'b');
    assert.deepEqual(o.pulls, {a: [30]});
    o = ownBook(o, {change: {kind: 'return', from: 'b', to: 'a'}});
    assert.deepEqual(o.pulls, {a: [30]});
    assert.equal(o.skip, 'a');
    // A stint next to the climb display is no pull; the display's leader is skip, also when it ends on him.
    assert.deepEqual(book({pulls: {}}, 'next', 'a', 'b', {since: 211000, climb: true}).pulls, {});
    o = book({pulls: {}}, 'climb', 'a', 'd', {climb: true});
    assert.deepEqual(o, {pulls: {}, skip: 'd', rec: null, skipWas: null});
    assert.deepEqual(book(o, 'next', 'd', 'e', {prevSince: 41000, since: 251000}).pulls, {});
});

test('ownpull: a pull is recorded in whole seconds (the clocks count whole seconds; 3 Dec: +4.9999… on the standing clock)', () => {
    // The front starts are real timestamps: 46.003 s between two owners is a pull of 46 s.
    const o = ownBook(null, {change: {kind: 'next', from: 'a', to: 'b'}, prevFront: {puller: 'a', since: 1000},
                             front: {puller: 'b', since: 47003}});
    assert.deepEqual(o.pulls, {a: [46]});
    assert.ok(Number.isInteger(o.pulls.a[0]));
});

test('ownpull: only stable riders get their own time, and only when on (the default)', () => {
    const own = {pulls: {a: [30, 45], b: [30, 60], c: [40]}};
    assert.deepEqual(ownExpected(own), {a: 45});                  // on by default
    assert.deepEqual(ownExpected(own, {OWN_ON: 0}), {});
    assert.deepEqual(ownExpected(own, {OWN_ON: 1}), {a: 45});
    assert.deepEqual(ownExpected(own, {OWN_ON: 1, OWN_TOL_S: 30}), {a: 45, b: 60});
    assert.deepEqual(ownExpected(own, {OWN_ON: 1, OWN_MEAN: 1}), {a: 37.5});
    assert.deepEqual(ownExpected({pulls: {a: [10, 30, 45, 40]}}, {OWN_ON: 1, OWN_N: 3}), {a: 40});
    assert.deepEqual(ownExpected({pulls: {a: [30, 45]}}, {OWN_ON: 1, OWN_N: 3}), {});
    assert.deepEqual(ownExpected(undefined), {});
});

test('rotationView: a stable rider\'s own time replaces his plan and overhead, not the start bonus', () => {
    const plan = {riders: [{id: 'a', pullS: 30}, {id: 'b', pullS: 60}, {id: 'me', pullS: 30}]};
    const all = ['a', 'b', 'me'];
    const view = (front, ownS) => R.rotationView(plan, {selfId: 'me', chainIds: all, wheelId: null, front, now: 10000, ownS});
    const front = {puller: 'a', since: 0};
    assert.equal(view(front, null).toMyPullS, 60 + (30 + R.CHANGE_ALLOWANCE_S - 10));   // b before me: plan alone
    assert.equal(view(front, {}).toMyPullS, 90);
    assert.equal(view(front, {a: 50, b: 45}).toMyPullS, 45 + (50 - 10));
    assert.equal(view(front, {b: 45}).toMyPullS, 45 + (30 + R.CHANGE_ALLOWANCE_S - 10));
    // The standing clock's +N counts from his own time: at 60 s, 10 s over his own 50 s (plan: 30 s over).
    const later = ownS => R.rotationView(plan, {selfId: 'me', chainIds: all, wheelId: null, front, now: 60000, ownS}).overS;
    assert.equal(later({a: 50}), 10);
    // A length with a fraction (the mean of two pulls, OWN_MEAN 1) still gives whole seconds over it.
    assert.equal(later({a: 47.5}), 13);
    assert.ok(Number.isInteger(later({a: 46.003})));
    assert.equal(later(null), 30);
    const withBonus = {puller: 'a', since: 0, bonus: {id: 'a', since: 0, s: 20}};
    assert.equal(view(withBonus, {a: 50}).toMyPullS, 60 + (50 + R.CHANGE_ALLOWANCE_S - 10));
});
