// Run with: node --test server/tests/signin.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ASK_COOKIE, ASKS_MAX, CODE_TRIES, ENDED_MS, NAME_MS, REQUESTS_MAX, REQUESTS_PER_ADDRESS, SIGNIN_MS, drawSignIn, makeSignInRequests,
} from '../signin.mjs';
import {NEW_PER_DAY} from '../mailer.mjs';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const MIN = 60 * 1000;

const ask = (over = {}) => ({address: 'captain@example.org', pid: 'n3c4b7p2q9', requester: 'asker-1', now: NOW, ...over});


test('constants', () => {
    assert.equal(SIGNIN_MS, 15 * MIN);
    assert.equal(CODE_TRIES, 5);
    assert.equal(REQUESTS_PER_ADDRESS, 3);
    assert.equal(REQUESTS_MAX, 200);
    assert.equal(ASKS_MAX, 200);
    assert.equal(ASK_COOKIE, '__Host-pl_ask');
});


// Every address gets a mail now, and a request opens only once its mail is accepted: a new address's
// mail comes from the mailer's 'new' budget (NEW_PER_DAY a day, all clients together), so a day of
// made-up addresses opens fewer requests than REQUESTS_MAX and never pushes out a captain's request.
test('a day of new addresses (the mailer\'s new budget) never pushes out a captain\'s request', () => {
    assert.ok(NEW_PER_DAY < REQUESTS_MAX, `${NEW_PER_DAY} < ${REQUESTS_MAX}`);
    const r = makeSignInRequests();
    const lena = r.open(ask());
    for (let i = 0; i < NEW_PER_DAY; i++) {
        const email = `new${i}@example.org`;
        r.open(ask({address: email, pid: null, requester: `flood-${i}`, now: NOW + i, create: {email}}));
    }
    assert.equal(r.size(), NEW_PER_DAY + 1);
    assert.equal(r.peekLink(lena.link, NOW + NEW_PER_DAY)?.pid, 'n3c4b7p2q9', 'Lena\'s request stays');
});


test('open: a 22-character link token and a 6-digit code, the request as stored', () => {
    const r = makeSignInRequests();
    const {link, code} = r.open(ask());
    assert.match(link, /^[A-Za-z0-9_-]{22}$/);
    assert.match(code, /^\d{6}$/);
    const req = r.peekLink(link, NOW);
    assert.equal(req.address, 'captain@example.org');
    assert.equal(req.pid, 'n3c4b7p2q9', 'the person the mail went to');
    assert.equal(req.requester, 'asker-1');
    assert.equal(req.expires, NOW + SIGNIN_MS);
    // wrong codes count on the request and on the asking page (its ask record)
    assert.deepEqual(Object.keys(req).sort(), ['address', 'codeHash', 'create', 'expires', 'linkHash', 'next', 'pid', 'requester', 'tries']);
    assert.equal(req.tries, 0);
    // where the browser goes once signed in: /manage (null), or the invite page it asked from
    assert.equal(req.next, null);
    const fromInvite = r.open({...ask(), requester: 'asker-2', next: '/i/AbCdEfGhIjKlMnOpQrStUv'});
    assert.equal(r.peekLink(fromInvite.link, NOW).next, '/i/AbCdEfGhIjKlMnOpQrStUv');
    r.takeLink(fromInvite.link, NOW);
    // a sign-in has no account to make; a new address (no person yet) keeps the address as typed
    assert.equal(req.create, null);
    const create = r.open({...ask(), pid: null, requester: 'asker-3', next: '/i/AbCdEfGhIjKlMnOpQrStUv', create: {email: 'Mia@example.org'}});
    const made = r.takeLink(create.link, NOW);
    assert.deepEqual([made.pid, made.create, made.next], [null, {email: 'Mia@example.org'}, '/i/AbCdEfGhIjKlMnOpQrStUv']);
    // neither the link nor the code is kept in the clear
    assert.equal(JSON.stringify(req).includes(link), false);
    assert.equal(JSON.stringify(req).includes(code), false);
    assert.equal(r.size(), 1);
});


test('codes are zero-padded 6 digits, over many draws', () => {
    const r = makeSignInRequests();
    const codes = new Set();
    for (let i = 0; i < 300; i++) {
        const {code} = r.open(ask({requester: `asker-${i}`, address: `a${i}@example.org`}));
        assert.match(code, /^\d{6}$/);
        codes.add(code);
    }
    assert.ok(codes.size > 250, 'not a constant');
});


test('takeLink works once; peekLink does not remove', () => {
    const r = makeSignInRequests();
    const {link} = r.open(ask());
    assert.ok(r.peekLink(link, NOW + MIN));
    assert.ok(r.peekLink(link, NOW + MIN), 'still there after a peek');
    assert.equal(r.size(), 1);
    const req = r.takeLink(link, NOW + 2 * MIN);
    assert.equal(req.address, 'captain@example.org');
    assert.equal(r.takeLink(link, NOW + 2 * MIN), null, 'once');
    assert.equal(r.peekLink(link, NOW + 2 * MIN), null);
    assert.equal(r.size(), 0);
});


test('link and code both end 15 minutes after the request', () => {
    const r = makeSignInRequests();
    const a = r.open(ask());
    const b = r.open(ask({requester: 'asker-2', address: 'other@example.org'}));
    assert.ok(r.peekLink(a.link, NOW + SIGNIN_MS - 1));
    assert.equal(r.peekLink(a.link, NOW + SIGNIN_MS), null);
    assert.equal(r.takeLink(a.link, NOW + SIGNIN_MS), null);
    assert.deepEqual(r.tryCode('asker-2', b.code, NOW + SIGNIN_MS), {ok: false, dead: false});
    assert.equal(r.size(), 0, 'an expired request is gone once touched');
});


test('bad link values find nothing', () => {
    const r = makeSignInRequests();
    r.open(ask());
    for (const v of [undefined, null, '', 'short', 42, {}, 'x'.repeat(200), '../etc/passwd']) {
        assert.equal(r.peekLink(v, NOW), null);
        assert.equal(r.takeLink(v, NOW), null);
    }
    assert.equal(r.size(), 1);
});


test('tryCode: the right code from its requester signs in and ends the request, link included', () => {
    const r = makeSignInRequests();
    const {link, code} = r.open(ask());
    const res = r.tryCode('asker-1', code, NOW + MIN);
    assert.equal(res.ok, true);
    assert.equal(res.req.address, 'captain@example.org');
    assert.equal(res.req.pid, 'n3c4b7p2q9');
    assert.equal(r.peekLink(link, NOW + MIN), null, 'the link ends with it');
    assert.equal(r.takeLink(link, NOW + MIN), null);
    assert.deepEqual(r.tryCode('asker-1', code, NOW + MIN), {ok: false, dead: false}, 'once');
});


test('takeLink ends the request, so the code fails after it', () => {
    const r = makeSignInRequests();
    const {link, code} = r.open(ask());
    assert.ok(r.takeLink(link, NOW));
    assert.deepEqual(r.tryCode('asker-1', code, NOW), {ok: false, dead: false});
});


test('tryCode: another requester\'s value fails, whatever the code, and costs the owner no try', () => {
    const r = makeSignInRequests();
    const {code} = r.open(ask());
    assert.deepEqual(r.tryCode('asker-2', code, NOW), {ok: false, dead: false});
    assert.deepEqual(r.tryCode('', code, NOW), {ok: false, dead: false});
    assert.deepEqual(r.tryCode(undefined, code, NOW), {ok: false, dead: false});
    assert.equal(r.size(), 1);
    assert.equal(r.tryCode('asker-1', code, NOW).ok, true, 'the owner still has all its tries');
});


test('tryCode: 5 wrong codes kill the request, the right one then fails too', () => {
    const r = makeSignInRequests();
    const {link, code} = r.open(ask());
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 1; i < CODE_TRIES; i++) {
        assert.deepEqual(r.tryCode('asker-1', wrong, NOW + i), {ok: false, dead: false}, `miss ${i}`);
        assert.equal(r.size(), 1);
    }
    assert.deepEqual(r.tryCode('asker-1', wrong, NOW + 6), {ok: false, dead: true}, 'the 5th miss');
    assert.equal(r.size(), 0);
    assert.deepEqual(r.tryCode('asker-1', code, NOW + 7), {ok: false, dead: false});
    assert.equal(r.peekLink(link, NOW + 7), null, 'the link died with it');
});


test('tryCode: 4 misses then the right code still signs in', () => {
    const r = makeSignInRequests();
    const {code} = r.open(ask());
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < CODE_TRIES - 1; i++) {
        r.tryCode('asker-1', wrong, NOW);
    }
    assert.equal(r.tryCode('asker-1', code, NOW).ok, true);
});


test('tryCode: a malformed value counts as a miss; spaces inside a typed code are ignored', () => {
    const r = makeSignInRequests();
    const {code} = r.open(ask());
    assert.deepEqual(r.tryCode('asker-1', 'abc', NOW), {ok: false, dead: false});
    assert.deepEqual(r.tryCode('asker-1', undefined, NOW), {ok: false, dead: false});
    assert.equal(r.peekLink('x', NOW), null);
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
    assert.equal(r.tryCode('asker-1', ` ${spaced} `, NOW).ok, true);
});


test('a second open from the same requester replaces the first', () => {
    const r = makeSignInRequests();
    const first = r.open(ask());
    const second = r.open(ask({pid: 't5m8r2k4w6', now: NOW + MIN}));
    assert.equal(r.size(), 1);
    assert.equal(r.peekLink(first.link, NOW + MIN), null, 'the first link fails');
    if (first.code !== second.code) {
        assert.equal(r.tryCode('asker-1', first.code, NOW + MIN).ok, false, 'the first code fails');
    }
    assert.equal(r.peekLink(second.link, NOW + MIN).pid, 't5m8r2k4w6');
    assert.equal(r.tryCode('asker-1', second.code, NOW + MIN).ok, true);
});


test('a requester may keep requests for other requesters at the same address', () => {
    const r = makeSignInRequests();
    const a = r.open(ask({requester: 'asker-1'}));
    const b = r.open(ask({requester: 'asker-2'}));
    assert.equal(r.size(), 2);
    assert.ok(r.peekLink(a.link, NOW));
    assert.ok(r.peekLink(b.link, NOW));
});


test('3 requests per address: a 4th drops the oldest (any letter case of the address)', () => {
    const r = makeSignInRequests();
    const links = [];
    for (let i = 1; i <= 3; i++) {
        links.push(r.open(ask({requester: `asker-${i}`, address: i === 2 ? 'Captain@Example.org' : 'captain@example.org', now: NOW + i})).link);
    }
    assert.equal(r.size(), 3);
    const other = r.open(ask({requester: 'asker-9', address: 'cleo@example.org', now: NOW + 4}));
    assert.equal(r.size(), 4, 'another address is not counted');
    const fourth = r.open(ask({requester: 'asker-4', address: 'CAPTAIN@example.org', now: NOW + 5}));
    assert.equal(r.size(), 4);
    assert.equal(r.peekLink(links[0], NOW + 5), null, 'the oldest went');
    assert.ok(r.peekLink(links[1], NOW + 5));
    assert.ok(r.peekLink(links[2], NOW + 5));
    assert.ok(r.peekLink(fourth.link, NOW + 5));
    assert.ok(r.peekLink(other.link, NOW + 5));
});


test('a replacing request from the same requester does not count twice against its address', () => {
    const r = makeSignInRequests();
    const a = r.open(ask({requester: 'asker-1'}));
    const b = r.open(ask({requester: 'asker-2'}));
    r.open(ask({requester: 'asker-3'}));
    r.open(ask({requester: 'asker-3'}));
    r.open(ask({requester: 'asker-3'}));
    assert.equal(r.size(), 3);
    assert.ok(r.peekLink(a.link, NOW));
    assert.ok(r.peekLink(b.link, NOW));
});


test('200 requests in all: the 201st drops the oldest', () => {
    const r = makeSignInRequests();
    const first = r.open(ask({requester: 'asker-0', address: 'a0@example.org', now: NOW}));
    const second = r.open(ask({requester: 'asker-1', address: 'a1@example.org', now: NOW + 1}));
    for (let i = 2; i < REQUESTS_MAX; i++) {
        r.open(ask({requester: `asker-${i}`, address: `a${i}@example.org`, now: NOW + i}));
    }
    assert.equal(r.size(), 200);
    assert.ok(r.peekLink(first.link, NOW + 300));
    r.open(ask({requester: 'asker-200', address: 'a200@example.org', now: NOW + 200}));
    assert.equal(r.size(), 200);
    assert.equal(r.peekLink(first.link, NOW + 300), null, 'the oldest went');
    assert.ok(r.peekLink(second.link, NOW + 300));
});


test('sweep drops the expired requests and counts them', () => {
    const r = makeSignInRequests();
    const old = r.open(ask({requester: 'asker-1', address: 'a1@example.org', now: NOW}));
    const young = r.open(ask({requester: 'asker-2', address: 'a2@example.org', now: NOW + 10 * MIN}));
    assert.equal(r.sweep(NOW + 14 * MIN), 0);
    assert.equal(r.sweep(NOW + SIGNIN_MS), 1);
    assert.equal(r.size(), 1);
    assert.equal(r.peekLink(old.link, NOW + SIGNIN_MS), null);
    assert.ok(r.peekLink(young.link, NOW + SIGNIN_MS));
    assert.equal(r.sweep(NOW + 10 * MIN + SIGNIN_MS), 1);
    assert.equal(r.size(), 0);
});


test('expired requests do not hold an address slot or a requester slot', () => {
    const r = makeSignInRequests();
    for (let i = 1; i <= 3; i++) {
        r.open(ask({requester: `asker-${i}`, now: NOW + i}));
    }
    const later = NOW + SIGNIN_MS + 10;
    const fresh = r.open(ask({requester: 'asker-4', now: later}));
    assert.equal(r.size(), 1, 'the 3 expired ones went');
    assert.ok(r.peekLink(fresh.link, later));
});


// ---- wrong codes per asking page (final review I4) ----

const missesOf = (r, requester, n, at = NOW) => Array.from({length: n}, () => r.tryCode(requester, '000000', at).dead);

test('wrong codes count per asking page: the same answers with and without a request', () => {
    const r = makeSignInRequests();
    r.asked('with-club', NOW);
    r.asked('no-club', NOW);
    const {code} = r.open(ask({requester: 'with-club'}));
    assert.notEqual(code, '000000');
    assert.deepEqual(missesOf(r, 'with-club', 6), [false, false, false, false, true, false]);
    assert.deepEqual(missesOf(r, 'no-club', 6), [false, false, false, false, true, false]);
    assert.equal(r.size(), 0, 'the dead miss ended the request');
    assert.equal(r.asks(), 0, 'and both ask records');
});


test('asking again keeps the page\'s count; after the dead miss a new ask starts anew', () => {
    const r = makeSignInRequests();
    r.asked('asker-1', NOW);
    r.open(ask());
    assert.deepEqual(missesOf(r, 'asker-1', 3), [false, false, false]);
    r.asked('asker-1', NOW + MIN);
    const {code} = r.open(ask({now: NOW + MIN}));
    assert.notEqual(code, '000000');
    assert.deepEqual(missesOf(r, 'asker-1', 2, NOW + MIN), [false, true], 'a request never gets more than 5 wrong codes');
    assert.equal(r.tryCode('asker-1', code, NOW + MIN).ok, false, 'the request died with it');
    r.asked('asker-1', NOW + 2 * MIN);
    assert.deepEqual(missesOf(r, 'asker-1', 5, NOW + 2 * MIN), [false, false, false, false, true]);
});


test('an ask record lasts 15 minutes after the last ask; without one a page counts nothing', () => {
    const r = makeSignInRequests();
    r.asked('asker-1', NOW);
    assert.deepEqual(missesOf(r, 'asker-1', 4), [false, false, false, false]);
    r.asked('asker-1', NOW + 10 * MIN);
    assert.deepEqual(missesOf(r, 'asker-1', 1, NOW + 24 * MIN), [true], 'renewed by the ask: still counting');
    r.asked('asker-2', NOW);
    assert.deepEqual(missesOf(r, 'asker-2', 4), [false, false, false, false]);
    assert.equal(r.sweep(NOW + SIGNIN_MS), 0, 'the sweep counts requests only');
    assert.equal(r.asks(), 0, 'the expired record went');
    assert.deepEqual(missesOf(r, 'asker-2', 6, NOW + SIGNIN_MS), [false, false, false, false, false, false], 'no ask, no request: nothing counts');
    assert.deepEqual(missesOf(r, '', 6), [false, false, false, false, false, false]);
    r.asked('', NOW);
    assert.equal(r.asks(), 0);
});


test('at most 200 ask records: the oldest goes; the request keeps its own count, so it still dies at its 5th wrong code', () => {
    const r = makeSignInRequests();
    r.asked('asker-1', NOW);
    const {code} = r.open(ask());
    assert.notEqual(code, '000000');
    r.tryCode('asker-1', '000000', NOW);
    for (let i = 0; i < ASKS_MAX; i++) {
        r.asked(`other-${i}`, NOW + 1);
    }
    assert.equal(r.asks(), ASKS_MAX);
    assert.deepEqual(missesOf(r, 'asker-1', 4, NOW + 2), [false, false, false, true], 'the request\'s 5th wrong code is dead');
    assert.equal(r.size(), 0);
    assert.equal(r.tryCode('asker-1', code, NOW + 3).ok, false, 'the right code then fails');
});


test('N1: floods that push the page\'s record out again and again never give one request more than 5 wrong codes', () => {
    const r = makeSignInRequests();
    r.asked('page', NOW);
    const {code} = r.open(ask({requester: 'page'}));
    assert.notEqual(code, '000000');
    const answers = [];
    for (let flood = 0; flood < 3; flood++) {
        answers.push(...missesOf(r, 'page', 2, NOW + flood));
        for (let i = 0; i < ASKS_MAX; i++) {
            r.asked(`flood-${flood}-${i}`, NOW + flood);
        }
    }
    assert.deepEqual(answers, [false, false, false, false, true, false], 'dead at the 5th wrong code of the request');
    assert.equal(r.size(), 0);
    assert.equal(r.tryCode('page', code, NOW + 4).ok, false, 'the right code then fails');
});


test('OOS-1: an ask for another address from the same page ends that page\'s request, whatever the lookup finds', () => {
    const r = makeSignInRequests();
    r.asked('page', NOW, 'attacker@example.net');
    const {code} = r.open(ask({requester: 'page', address: 'attacker@example.net'}));
    r.asked('page', NOW + 1, 'Nobody@Example.org');
    assert.equal(r.size(), 0, 'ended before any lookup');
    assert.equal(r.tryCode('page', code, NOW + 2).ok, false);
    // the same address again (any case) keeps it: a refused mail then replaces nothing
    r.asked('page2', NOW, 'captain@example.org');
    const kept = r.open(ask({requester: 'page2'}));
    r.asked('page2', NOW + 1, 'Captain@Example.org');
    assert.equal(r.size(), 1);
    assert.equal(r.tryCode('page2', kept.code, NOW + 2).ok, true);
});


test('drawSignIn: the link, its hash and a code, opened as drawn', () => {
    const r = makeSignInRequests();
    const drawn = drawSignIn();
    assert.match(drawn.link, /^[A-Za-z0-9_-]{22}$/);
    assert.match(drawn.code, /^\d{6}$/);
    assert.equal(r.size(), 0, 'drawing stores nothing');
    assert.deepEqual(r.open({...ask(), drawn}), {link: drawn.link, code: drawn.code});
    assert.equal(r.peekLink(drawn.link, NOW).linkHash, drawn.linkHash);
    assert.equal(r.tryCode('asker-1', drawn.code, NOW).ok, true);
});


test('nextOfDead: a request from an invite page leaves its way back when it ends (used, expired, replaced), for ENDED_MS; a plain sign-in leaves none', () => {
    const r = makeSignInRequests();
    const next = '/i/AbCdEfGhIjKlMnOpQrStUv';
    const used = r.open({...ask(), next});
    assert.equal(r.nextOfDead(used.link, NOW), null, 'live: not dead');
    r.takeLink(used.link, NOW);
    assert.equal(r.nextOfDead(used.link, NOW), next, 'used');
    const late = r.open({...ask(), requester: 'asker-2', next});
    assert.equal(r.nextOfDead(late.link, NOW + SIGNIN_MS), next, 'expired, not swept yet');
    r.sweep(NOW + SIGNIN_MS);
    assert.equal(r.nextOfDead(late.link, NOW + SIGNIN_MS), next, 'expired and swept');
    const first = r.open({...ask(), requester: 'asker-3', next});
    r.open({...ask(), requester: 'asker-3', next});
    assert.equal(r.nextOfDead(first.link, NOW), next, 'replaced by a new mail of the same page');
    // a day after it would have expired, it is forgotten
    r.sweep(NOW + SIGNIN_MS + ENDED_MS);
    assert.equal(r.nextOfDead(used.link, NOW + SIGNIN_MS + ENDED_MS), null);
    const plain = r.open({...ask(), requester: 'asker-4'});
    r.takeLink(plain.link, NOW);
    assert.equal(r.nextOfDead(plain.link, NOW), null);
    assert.equal(r.nextOfDead('nonsense', NOW), null);
});


test('proven records: once, 15 minutes, at most 200', () => {
    assert.equal(NAME_MS, SIGNIN_MS);
    const r = makeSignInRequests();
    const tok = r.prove({address: 'mia@example.org', email: 'Mia@Example.org', next: null, now: NOW});
    assert.match(tok, /^[A-Za-z0-9_-]{22}$/);
    const rec = {address: 'mia@example.org', email: 'Mia@Example.org', next: null};
    assert.deepEqual(r.peekProven(tok, NOW), rec);
    assert.deepEqual(r.peekProven(tok, NOW + 1), rec, 'a peek changes nothing');
    assert.equal(r.provenSize(), 1);
    assert.equal(r.size(), 0, 'no sign-in request');
    assert.deepEqual(r.takeProven(tok, NOW + 2), rec);
    assert.equal(r.takeProven(tok, NOW + 2), null, 'once');
    assert.equal(r.peekProven(tok, NOW + 2), null);
    assert.equal(r.provenSize(), 0);

    // 15 minutes from the proof
    const late = r.prove({address: 'mia@example.org', email: 'Mia@Example.org', next: '/i/AbCdEfGhIjKlMnOpQrStUv', now: NOW});
    assert.deepEqual(r.peekProven(late, NOW + NAME_MS - 1), {address: 'mia@example.org', email: 'Mia@Example.org', next: '/i/AbCdEfGhIjKlMnOpQrStUv'});
    assert.equal(r.peekProven(late, NOW + NAME_MS), null);
    assert.equal(r.takeProven(late, NOW + NAME_MS), null);
    const swept = r.prove({address: 'mia@example.org', email: 'Mia@Example.org', now: NOW});
    assert.deepEqual(r.peekProven(swept, NOW), {address: 'mia@example.org', email: 'Mia@Example.org', next: null}, 'next defaults to null');
    r.sweep(NOW + NAME_MS);
    assert.equal(r.provenSize(), 0);

    // at most 200: the 201st proof drops the oldest
    const first = r.prove({address: 'a0@example.org', email: 'a0@example.org', now: NOW});
    for (let i = 1; i < REQUESTS_MAX; i++) {
        r.prove({address: `a${i}@example.org`, email: `a${i}@example.org`, now: NOW});
    }
    assert.equal(r.provenSize(), 200);
    assert.ok(r.peekProven(first, NOW));
    const last = r.prove({address: 'a200@example.org', email: 'a200@example.org', now: NOW});
    assert.equal(r.provenSize(), 200);
    assert.equal(r.peekProven(first, NOW), null, 'the first one went');
    assert.ok(r.peekProven(last, NOW));
    assert.equal(r.peekProven('nope', NOW), null);
    assert.equal(r.takeProven('nope', NOW), null);
    assert.equal(r.peekProven(undefined, NOW), null);
    // only the token's hash is kept: nothing in the record names it
    assert.equal(JSON.stringify(r.peekProven(last, NOW)).includes(last), false);
});
