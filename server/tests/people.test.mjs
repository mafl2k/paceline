import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PID_RE, PERSON_NAME_MAX, ACCOUNT_IDLE_MS, MAX_PERSON_BYTES, WAYS,
    newPerson, personDamage, renamePerson, linkWay, unlinkWay, idleAccount, suggestedName,
} from '../people.mjs';
import {ClubError} from '../club.mjs';
import {CID_RE} from '../ids.mjs';
import {T} from './helpers.mjs';
import {addDevice, DEVICE_MS} from '../devices.mjs';


const NOW = T('2026-12-01T10:00:00Z');
const PID = 'h7e3a7x3q9';
const ISO = new Date(NOW).toISOString();
const DAY = 86400000;

const person = (extra = {}) => newPerson({id: PID, name: 'Lena', email: 'captain@example.org', now: NOW, ...extra});

function codeOf(fn) {
    try {
        fn();
    } catch (e) {
        assert.ok(e instanceof ClubError, `ClubError, got ${e}`);
        return e;
    }
    assert.fail('did not throw');
}


test('the constants', () => {
    assert.equal(PID_RE, CID_RE);
    assert.equal(PERSON_NAME_MAX, 60);
    assert.equal(ACCOUNT_IDLE_MS, 30 * 24 * 3600 * 1000);
    assert.equal(MAX_PERSON_BYTES, 65536);
    assert.deepEqual(WAYS, ['discord', 'google']);
});


test('newPerson: the shape, unconfirmed unless asked', () => {
    assert.deepEqual(person(), {
        id: PID, name: 'Lena', email: 'captain@example.org', discord: null, google: null, tokens: [],
        createdAt: ISO, confirmedAt: null, usedAt: ISO, idleFrom: null, log: [],
    });
    const p = person({confirmed: true});
    assert.equal(p.confirmedAt, ISO);
    assert.equal(p.usedAt, p.createdAt);
    assert.equal(person({name: '  Lena   B  '}).name, 'Lena B');
});


test('newPerson: a name of 61 characters or only spaces is refused, a bad id is a programming error', () => {
    for (const name of ['x'.repeat(61), '   ', '', 5]) {
        const e = codeOf(() => person({name}));
        assert.equal(e.code, 'bad-person-name');
        assert.deepEqual(e.vars, {max: 60});
    }
    assert.equal(person({name: 'x'.repeat(60)}).name.length, 60);
    assert.throws(() => person({id: 'ABC'}), TypeError);
    assert.throws(() => person({id: undefined}), TypeError);
});


test('personDamage: null for a good person, the fault otherwise', () => {
    assert.equal(personDamage(person(), PID), null);
    const linked = person();
    linkWay(linked, 'discord', {id: '123'}, NOW);
    linkWay(linked, 'google', {sub: 'g-1'}, NOW);
    assert.equal(personDamage(linked, PID), null);

    const faults = [
        personDamage(null, PID),
        personDamage([], PID),
        personDamage(person(), 'k7f3q9x2m4'),
        personDamage({...person(), discord: {id: 1, at: ISO}}, PID),
        personDamage({...person(), discord: {id: '1'}}, PID),
        personDamage({...person(), discord: undefined}, PID),
        personDamage({...person(), google: {sub: 'x', at: 5}}, PID),
        personDamage({...person(), tokens: {}}, PID),
        personDamage({...person(), log: 'no'}, PID),
        personDamage({...person(), name: ''}, PID),
        personDamage({...person(), name: 'x'.repeat(61)}, PID),
        personDamage({...person(), email: null}, PID),
        // the times the store reads (people(), idleAccount): ISO strings, confirmedAt null until confirmed
        personDamage({...person(), createdAt: 5}, PID),
        personDamage({...person(), confirmedAt: undefined}, PID),
        personDamage({...person(), usedAt: null}, PID),
        personDamage({...person(), idleFrom: undefined}, PID),
    ];
    for (const f of faults) {
        assert.equal(typeof f, 'string');
    }
    assert.equal(new Set(faults).size, 12, 'each kind of fault is named');
    assert.equal(personDamage({...person(), idleFrom: ISO}, PID), null);
    assert.equal(personDamage(person({confirmed: true}), PID), null);
    // a pid that is no id, even when the record carries the same one
    assert.equal(typeof personDamage({...person(), id: 'ABC'}, 'ABC'), 'string');
});


test('renamePerson: the cleaned name and a log line; a refused name changes nothing', () => {
    const p = person();
    assert.equal(renamePerson(p, '  Lena  K ', NOW + 1000), 'Lena K');
    assert.equal(p.name, 'Lena K');
    assert.deepEqual(p.log, [{at: new Date(NOW + 1000).toISOString(), what: 'name', label: 'Lena K'}]);
    assert.equal(codeOf(() => renamePerson(p, ' ', NOW)).code, 'bad-person-name');
    assert.equal(p.name, 'Lena K');
    assert.equal(p.log.length, 1);
});


test('linkWay and unlinkWay', () => {
    const p = person();
    linkWay(p, 'discord', {id: '123'}, NOW);
    assert.deepEqual(p.discord, {id: '123', at: ISO});
    assert.deepEqual(p.log, [{at: ISO, what: 'discord-added'}]);
    linkWay(p, 'google', {sub: 'g-1'}, NOW);
    assert.deepEqual(p.google, {sub: 'g-1', at: ISO});
    assert.equal(p.log[1].what, 'google-added');

    assert.equal(unlinkWay(p, 'discord', NOW), true);
    assert.equal(p.discord, null);
    assert.equal(unlinkWay(p, 'discord', NOW), false);
    assert.deepEqual(p.log.map(e => e.what), ['discord-added', 'google-added', 'discord-removed']);
    assert.equal(p.google.sub, 'g-1', 'the other way stays');

    assert.throws(() => linkWay(p, 'github', {id: 'x'}, NOW), TypeError);
    assert.throws(() => linkWay(p, 'discord', {sub: 'x'}, NOW), TypeError);
    assert.throws(() => linkWay(p, 'google', {id: 'x'}, NOW), TypeError);
    assert.throws(() => linkWay(p, 'discord', {id: 5}, NOW), TypeError);
    assert.throws(() => unlinkWay(p, 'github', NOW), TypeError);
    assert.equal(p.log.length, 3, 'a refused call logs nothing');
    // `by` (who did it: a pid, or null for the operator) goes into the entry when given
    linkWay(p, 'discord', {id: '456'}, NOW, {by: 'h7e3a7x3q9'});
    assert.deepEqual(p.log.at(-1), {at: ISO, what: 'discord-added', by: 'h7e3a7x3q9'});
    unlinkWay(p, 'google', NOW, {by: null});
    assert.deepEqual(p.log.at(-1), {at: ISO, what: 'google-removed', by: null});
});


test('idleAccount: in a club never; unconfirmed at once; confirmed with no live device 30 days after the later of usedAt and idleFrom', () => {
    const fresh = person();
    assert.equal(idleAccount(fresh, true, NOW + 365 * DAY), false);
    assert.equal(idleAccount(fresh, false, NOW), true, 'never confirmed');

    // usedAt alone (idleFrom null)
    const p = person({confirmed: true});
    assert.equal(idleAccount(p, false, NOW), false);
    assert.equal(idleAccount(p, false, NOW + ACCOUNT_IDLE_MS), false, '30 days exactly');
    assert.equal(idleAccount(p, false, NOW + ACCOUNT_IDLE_MS + 1), true, '1 ms later');
    assert.equal(idleAccount(p, true, NOW + ACCOUNT_IDLE_MS + 1), false);
    assert.equal(idleAccount({...p, usedAt: 'not a time'}, false, NOW), true);
    assert.equal(idleAccount({...p, usedAt: undefined}, false, NOW), true);

    // idleFrom later than usedAt (a device that ran out, the last club gone): 30 days after it
    const lost = NOW + 40 * DAY;
    const q = {...p, idleFrom: new Date(lost).toISOString()};
    assert.equal(idleAccount(q, false, lost + ACCOUNT_IDLE_MS), false);
    assert.equal(idleAccount(q, false, lost + ACCOUNT_IDLE_MS + 1), true);
    // usedAt later than idleFrom counts instead
    const r = {...p, idleFrom: new Date(NOW - 10 * DAY).toISOString()};
    assert.equal(idleAccount(r, false, NOW + ACCOUNT_IDLE_MS), false);
    assert.equal(idleAccount(r, false, NOW + ACCOUNT_IDLE_MS + 1), true);
    // an unreadable idleFrom reads as long ago
    assert.equal(idleAccount({...p, idleFrom: 'never'}, false, NOW + ACCOUNT_IDLE_MS + 1), true);

    // a live device: never; one that ran out (not yet swept) does not count by its expiresAt
    const d = person({confirmed: true});
    addDevice(d, {label: 'Safari on iPhone', via: 'mail'}, NOW + 20 * DAY);
    assert.equal(idleAccount(d, false, NOW + 45 * DAY), false, 'live device, usedAt 45 days ago');
    assert.equal(idleAccount(d, false, NOW + 20 * DAY + DEVICE_MS + 1), true, 'the device ran out, usedAt and idleFrom old');
    // the log does not count
    const named = person({confirmed: true});
    named.log.push({at: new Date(NOW + 20 * DAY).toISOString(), what: 'device-expired', label: 'Safari on iPhone'});
    assert.equal(idleAccount(named, false, NOW + ACCOUNT_IDLE_MS + 1), true);
});


// Ruling 13: the name Google or Discord reports, as the Create account page offers it: trimmed,
// white space collapsed, cut to 60 code points, then the rules of "Your name"; '' when they refuse it.
test('suggestedName', () => {
    assert.equal(suggestedName('  Lena   Keller '), 'Lena Keller');
    assert.equal(suggestedName('Lena\tKeller\n'), 'Lena Keller');
    assert.equal(suggestedName('L'.repeat(70)), 'L'.repeat(60));
    assert.equal(suggestedName(`${'L'.repeat(59)}   Keller`), `${'L'.repeat(59)}`, 'cut, then trimmed');
    assert.equal(suggestedName('   '), '');
    assert.equal(suggestedName(''), '');
    assert.equal(suggestedName(null), '');
    assert.equal(suggestedName(undefined), '');
    assert.equal(suggestedName(42), '');
    assert.equal(suggestedName('\u202Eevil'), '', 'a bidi control');
    assert.equal(suggestedName('Mia\u0000'), '', 'a control character');
    assert.equal(suggestedName('👩‍💻 Mia'), '👩‍💻 Mia', 'an emoji with a ZWJ stays');
    assert.equal(suggestedName('😀'.repeat(61)), '😀'.repeat(60), 'code points, not UTF-16 units');
});
