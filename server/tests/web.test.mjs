// The page frame, club links, the sign-in cookies, principal() and the lost link (plan 3, Task 3);
// the privacy page (Task 4). Since the hard cut (device sign-in, Task 4) a club link signs in nobody,
// /lost goes to the start page (sign in by mail: signin-web.test.mjs). Captain accounts (Task 3): the
// address change and the delete link are the person's, one person is in several clubs.
// register-simple (Task 4): /register leads to Sign in, and a pending club's link of before starts
// nothing ("This link is no longer valid."); the clubs here start in the store (startPending).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import util from 'node:util';
import {startServer, fakeMailer, T, pageFields, rows, refuseWrites, clubJson, personJson} from './helpers.mjs';
import {newClub, ClubError} from '../club.mjs';
import {tokenHash, newToken, randomId} from '../ids.mjs';
import {SEC_HEADERS} from '../http.mjs';
import {principal, storeThenMail} from '../web.mjs';
import {newPerson} from '../people.mjs';
import {addMember} from '../members.mjs';
import {esc, page, maskAddress, t} from '../pages.mjs';
import {addLink, openLink, addConfirm, addEmailToken, takeToken, endAllLinks, dropExpired, usableLink, TOKEN_MS} from '../tokens.mjs';
import {addDevice} from '../devices.mjs';


// Everything the server logs during this file; the last test checks it for tokens and addresses.
const captured = [];
for (const k of ['log', 'warn', 'error']) {
    console[k] = (...a) => {
        captured.push(util.format(...a));
    };
}
// every plain token a test sees (seeded or mailed)
const TOKENS = new Set();

const ENV = {PUBLIC_URL: 'https://ttt-beta.example.org', SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const START = T('2026-11-16T10:00:00.000Z');
const CID = 'k7f3q9x2m4';
const CID2 = 'm4x2k7f3q9';
const LENA = 'n3c4b7p2q9';
const TOM = 't5m8r2k4w6';


// each running server's store by its base URL: post() adds the page's club field (pageFields)
const STORES = new Map();

async function setup({env = ENV, refuse = false} = {}) {
    const clock = {now: START};
    const mailer = fakeMailer({refuse});
    const srv = await startServer({env, clock, mailer});
    STORES.set(srv.base, {store: srv.store, clock});
    return {...srv, clock, mailer};
}


// The pid of each made-up address: Lena for captain@example.org, Tom for second@example.org.
const PIDS = {'captain@example.org': LENA, 'second@example.org': TOM};

// A pending club with one pending link, as the registration of before left it: its starter (the
// person with `email`, its address not yet confirmed; made when there is none) as its Club person.
// The plain token.
function seedPending(store, now, {id = CID, name = 'Kettenfett RC', email = 'captain@example.org', pid = PIDS[email] ?? randomId(10)} = {}) {
    const known = store.personByAddress(email);
    const starter = known?.id ?? pid;
    const club = newClub({id, name, tz: 'Europe/Berlin', now, startedBy: starter});
    addMember(club, starter, {role: 'club'}, now);
    store.changeTogether({person: known ? null : newPerson({id: starter, name: 'Lena', email, now}), club}, () => {});
    let tok;
    store.change(id, c => {
        tok = addLink(c, now);
    });
    TOKENS.add(tok);
    return tok;
}


const get = (base, p, cookie) => fetch(base + p, {redirect: 'manual', headers: cookie ? {cookie} : {}});

const post = (base, p, form = {}, {cookie, site, xff} = {}) => fetch(base + p, {
    method: 'POST', redirect: 'manual',
    headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {}), ...(xff ? {'x-forwarded-for': xff} : {}),
    },
    body: new URLSearchParams(STORES.has(base) ? pageFields(STORES.get(base).store, cookie, p, form, STORES.get(base).clock.now) : form).toString(),
});

// /lost answers first and does its per-club work right after: let that run.
const settle = () => new Promise(r => setImmediate(r));

const CLEARED = '__Host-pl_club=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
const SIGNED_OUT = ['__Host-pl_me=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0', '__Host-pl_at=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'];

// The page as a reader sees it: tags gone, white space collapsed.
const textOf = s => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');

// A 303 answer followed with its flash cookie (and the club cookie): the page it leads to, as text.
async function followed(srv, res, cookie) {
    assert.equal(res.status, 303);
    const pair = res.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('__Host-pl_flash='));
    assert.ok(pair, 'the flash cookie');
    const page = await get(srv.base, res.headers.get('location'), `${cookie}; ${pair}`);
    assert.equal(page.status, 200);
    return page.text();
}

// The flash at the top of a page: {kind, text}, or null.
function flashOf(body) {
    const m = /<div class="flash (ok|err)" role="status">[\s\S]*?<p>([^<]*)<\/p><\/div>/.exec(body);
    return m ? {kind: m[1], text: m[2]} : null;
}

// The pending club of the link `tok` turned active in the store, as a club started before this
// version is (a pending club's link starts nothing since register-simple): in one write the club
// and its link turn active and its starter's address counts as confirmed. The starter's pid.
function startPending(srv, tok) {
    const now = srv.clock.now;
    const hash = tokenHash(tok);
    const {cid} = srv.store.tokenOwner(hash);
    const pid = srv.store.getAny(cid).startedBy;
    const at = new Date(now).toISOString();
    srv.store.changeTogether({pid, cids: [cid]}, ({person, clubs}) => {
        const c = clubs.get(cid);
        c.status = 'active';
        c.confirmedAt = at;
        assert.equal(openLink(c, hash, now), true);
        if (person.confirmedAt === null) {
            person.confirmedAt = at;
        }
    });
    return pid;
}

// startPending, then a device of its starter signed in by mail: the __Host-pl_me pair of that device
// (no HTTP).
async function activate(srv, tok) {
    const pid = startPending(srv, tok);
    const tk = newToken();
    srv.store.changePerson(pid, p => {
        addDevice(p, {label: 'Chrome on Mac', via: 'mail'}, srv.clock.now, tk);
    });
    TOKENS.add(tk.token);
    return `__Host-pl_me=${tk.token}`;
}

// The token of a __Host-pl_me pair.
const tokenOfCookie = cookie => cookie.slice(cookie.indexOf('=') + 1);

// A person's devices.
const devicesOf = (store, pid = LENA) => store.person(pid).tokens.filter(tk => tk.kind === 'device');


const liveTokenOf = (club, tok) => club.tokens.find(tk => tk.hash === tokenHash(tok));

test('tokens: pure rules', () => {
    const now = START;
    const club = newClub({id: CID, name: 'Kettenfett RC', tz: 'Europe/Berlin', now});
    const toks = [0, 1, 2, 3].map(i => addLink(club, now + i));
    assert.equal(club.tokens.length, 3);
    assert.ok(club.tokens.every(tk => tk.kind === 'link' && tk.state === 'pending'));
    assert.deepEqual(club.tokens.map(tk => tk.hash), toks.slice(1).map(tokenHash), 'the first one is gone');
    assert.deepEqual(club.tokens[0], {
        hash: tokenHash(toks[1]), kind: 'link', state: 'pending',
        createdAt: '2026-11-16T10:00:00.001Z', expiresAt: '2026-11-17T10:00:00.001Z',
    });

    assert.equal(openLink(club, tokenHash(toks[2]), now + 10), true);
    assert.deepEqual(club.tokens, [{
        hash: tokenHash(toks[2]), kind: 'link', state: 'active', createdAt: '2026-11-16T10:00:00.002Z', expiresAt: null,
    }]);
    // the active link opens again without a change (a second device); an ended one does not
    const before = structuredClone(club.tokens);
    assert.equal(openLink(club, tokenHash(toks[2]), now + TOKEN_MS * 10), true);
    assert.deepEqual(club.tokens, before);
    assert.equal(openLink(club, tokenHash(toks[3]), now + 10), false);

    // 24 h: a pending link expires
    const late = addLink(club, now);
    assert.equal(usableLink(club, tokenHash(late), now + TOKEN_MS)?.state, 'pending');
    assert.equal(openLink(club, tokenHash(late), now + TOKEN_MS + 1), false);

    // confirm and email tokens: 24 h, taken once, only by their kind
    const c1 = addConfirm(club, {action: 'delete'}, now);
    const c2 = addConfirm(club, {action: 'email', email: 'new@example.org'}, now);
    const e1 = addEmailToken(club, 'new@example.org', now);
    assert.throws(() => addConfirm(club, {action: 'rename'}, now), TypeError);
    assert.equal(takeToken(club, tokenHash(c1), 'email', now), null);
    assert.deepEqual(takeToken(club, tokenHash(c1), 'confirm', now), {
        hash: tokenHash(c1), kind: 'confirm', action: 'delete', email: null,
        createdAt: '2026-11-16T10:00:00.000Z', expiresAt: '2026-11-17T10:00:00.000Z',
    });
    assert.equal(takeToken(club, tokenHash(c1), 'confirm', now), null, 'taken once');
    // a club's delete link records who asked (I1: it works only while that person keeps the Club role)
    const c3 = addConfirm(club, {action: 'delete', by: LENA}, now);
    assert.equal(liveTokenOf(club, c3).by, LENA);
    assert.equal(takeToken(club, tokenHash(c2), 'confirm', now + TOKEN_MS + 1), null, 'after 24 h + 1 ms');
    assert.deepEqual(takeToken(club, tokenHash(e1), 'email', now + TOKEN_MS), {
        hash: tokenHash(e1), kind: 'email', email: 'new@example.org',
        createdAt: '2026-11-16T10:00:00.000Z', expiresAt: '2026-11-17T10:00:00.000Z',
    }, 'a captain\'s change carries no operator marker');
    // the operator's change carries the marker
    const e2 = addEmailToken(club, 'new@example.org', now, undefined, {byOperator: true});
    assert.equal(liveTokenOf(club, e2).byOperator, true);
    const e3 = addEmailToken(club, 'new@example.org', now, newToken(), {byOperator: false});
    assert.equal(Object.hasOwn(liveTokenOf(club, e3), 'byOperator'), false, 'stored only when set');

    // a pre-drawn token is the one stored; dropExpired and endAllLinks
    const pre = newToken();
    assert.equal(addLink(club, now, pre), pre.token);
    assert.ok(club.tokens.some(tk => tk.hash === pre.hash));
    dropExpired(club, now + TOKEN_MS + 1);
    assert.deepEqual(club.tokens.map(tk => tk.state), ['active'], 'only the active link outlives 24 h');
    endAllLinks(club);
    assert.deepEqual(club.tokens, []);
});


test('pages: frame, copy and the masked address', () => {
    const p = page('Kettenfett <RC>', '<p>x</p>');
    assert.match(p, /<title>Paceline<\/title>/);
    assert.match(p, /<h1>Kettenfett &lt;RC&gt;<\/h1>/);
    assert.doesNotMatch(p, /http-equiv/);
    assert.match(page('x', '', {refresh: '/manage'}), /<meta http-equiv="refresh" content="30;url=\/manage">/);
    assert.match(p, /<link rel="stylesheet" href="\/static\/app\.css\?v=[0-9a-f]{12}">/);
    assert.equal(esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
    assert.equal(maskAddress('captain@example.org'), 'c…@example.org');
    assert.equal(t('confirm-sent', {masked: 'c…@example.org'}), 'We sent a confirmation to c…@example.org.');
    assert.equal(t('confirm-delete', {club: '{masked}'}), 'Delete {masked}', 'filled once');
});


test('pages: neutral title, headers', async () => {
    const srv = await setup();
    try {
        for (const p of ['/', '/m/AAAAAAAAAAAAAAAAAAAAAA', '/signin']) {
            const res = await get(srv.base, p);
            const body = await res.text();
            assert.equal(res.status, p.startsWith('/m/') ? 404 : 200, p);
            assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8$/, p);
            assert.match(body, /<title>Paceline<\/title>/, p);
            assert.equal(res.headers.get('x-robots-tag'), 'noindex', p);
            assert.equal(res.headers.get('referrer-policy'), 'no-referrer', p);
            assert.equal(res.headers.get('content-security-policy'), SEC_HEADERS['Content-Security-Policy'], p);
            assert.doesNotMatch(body, /<script/i, p);
        }
        const home = textOf(await (await get(srv.base, '/')).text());
        assert.match(home, /Sign in or register/);
        assert.doesNotMatch(home, /Register a club/);
        assert.doesNotMatch(home, /Lost link/);
        assert.match(home, /Privacy/);
        assert.doesNotMatch(home, /Open /);
    } finally {
        await srv.stop();
    }
});


// The start page is for a browser without a club open (18 Nov 2026): a person signed in goes
// straight to /manage when it has a club to work in (GET and HEAD); without a sign-in it is the start
// page with one button, Sign in or register (register-simple; device sign-in, 29 Nov 2026: Lost link
// went with the hard cut).
test('start page: / goes to /manage when a club is open, else the start page', async () => {
    const srv = await setup();
    try {
        const tok = await bothClubs(srv);
        for (const [what, cookie] of [['one club worked in', at(tok, CID)], ['the other', at(tok, CID2)]]) {
            for (const method of ['GET', 'HEAD']) {
                const res = await fetch(`${srv.base}/`, {method, redirect: 'manual', headers: {cookie}});
                assert.equal(res.status, 303, `${what} ${method}`);
                assert.equal(res.headers.get('location'), '/manage', `${what} ${method}`);
                assert.equal(res.headers.get('set-cookie'), null, `${what} ${method}`);
                assert.equal(await res.text(), '', `${what} ${method}`);
            }
        }
        // the redirect leads to the club worked in
        assert.equal(await clubShown(srv, at(tok, CID2)), 'Spokesmen CC');
        // no cookie, or one that opens nothing: the start page
        for (const [what, cookie] of [['no cookie', undefined], ['no sign-in', '__Host-pl_me=AAAAAAAAAAAAAAAAAAAAAA']]) {
            const res = await get(srv.base, '/', cookie);
            assert.equal(res.status, 200, what);
            const body = await res.text();
            assert.deepEqual([...body.matchAll(/<a class="btn[^"]*" href="([^"]+)">(?:<svg[\s\S]*?<\/svg>)?([^<>]+)<\/a>/g)].map(m => [m[1], m[2]]),
                [['/signin', 'Sign in or register']], what);
            assert.doesNotMatch(body, /action="\/switch"|action="\/logout-all"|Open |Kettenfett RC|Spokesmen CC/, what);
            const head = await fetch(`${srv.base}/`, {method: 'HEAD', redirect: 'manual', headers: cookie ? {cookie} : {}});
            assert.equal(head.status, 200, `${what} HEAD`);
        }
        // a POST to / is no route
        assert.equal((await post(srv.base, '/', {}, {cookie: at(tok, CID)})).status, 405);
    } finally {
        await srv.stop();
    }
});


test('GET /m is inert', async () => {
    const srv = await setup();
    try {
        // a token that is no link: the Sign in page with the reason, nothing set
        const bad = await get(srv.base, '/m/AAAAAAAAAAAAAAAAAAAAAA');
        assert.equal(bad.status, 404);
        assert.equal(bad.headers.get('set-cookie'), null);
        const badBody = await bad.text();
        assert.match(textOf(badBody), /This link is no longer valid\. Enter your e-mail address\./);
        assert.match(badBody, /<form class="stack" method="post" action="\/signin">/);
        for (const p of ['/m/short', '/m/AAAAAAAAAAAAAAAAAAAAAA/x']) {
            const res = await get(srv.base, p);
            assert.equal(res.status, 404, p);
            assert.ok(textOf(await res.text()).includes('This link is no longer valid.'), p);
        }
    } finally {
        await srv.stop();
    }
});


// register-simple: no club is pending any more after this version; a pending club's link (its
// registration mail, from before) starts nothing and signs in nobody until the sweep takes the club.
test('a pending club\'s link from before this version opens nothing', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        const club = structuredClone(srv.store.getAny(CID));
        const lena = structuredClone(srv.store.person(LENA));
        const row = clubJson(srv.server.db, CID);
        srv.clock.now = START + 60000;
        // GET, POST, and a POST with a name (the name page of before): the Sign in page with the reason
        const gone = async when => {
            for (const [what, res] of [['GET', await get(srv.base, `/m/${tok}`)], ['POST', await post(srv.base, `/m/${tok}`)],
                ['POST with a name', await post(srv.base, `/m/${tok}`, {name: 'Kettenfett RC Zwei'})]]) {
                assert.equal(res.status, 404, `${when} ${what}`);
                assert.equal(res.headers.get('set-cookie'), null, `${when} ${what}: no cookie`);
                const body = await res.text();
                assert.match(body, /<h1>Sign in<\/h1>/, `${when} ${what}`);
                assert.ok(textOf(body).includes('This link is no longer valid.'), `${when} ${what}: ${textOf(body)}`);
                assert.match(body, /<form class="stack" method="post" action="\/signin">/, `${when} ${what}`);
                assert.doesNotMatch(body, /action="\/m\//, `${when} ${what}: no button that starts it`);
            }
            await settle();
            assert.deepEqual(srv.mailer.sent, [], `${when}: no mail`);
        };
        await gone('pending');
        assert.deepEqual(srv.store.getAny(CID), club, 'the club still pending, its link as it was');
        assert.equal(clubJson(srv.server.db, CID), row, 'nothing written');
        assert.deepEqual(srv.store.person(LENA), lena, 'its starter still unconfirmed, without a device');
        // the sweep takes it within 24 hours; its link then answers the same
        srv.clock.now = START + TOKEN_MS + 1000;
        srv.store.sweep();
        assert.equal(srv.store.getAny(CID), null);
        await gone('swept');
    } finally {
        await srv.stop();
    }
});


test('a refused mail stores no confirmation', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        const cookie = await activate(srv, tok);
        const earlier = [];
        srv.store.change(CID, c => {
            for (let i = 0; i < 3; i++) {
                earlier.push(addLink(c, START + i));
            }
        });
        earlier.forEach(x => TOKENS.add(x));
        const before = structuredClone(srv.store.get(CID).tokens);
        const lena = structuredClone(srv.store.person(LENA));
        srv.mailer.refuse = true;
        const email = await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie});
        assert.match(flashOf(await followed(srv, email, cookie)).text, /^No mail was sent/);
        assert.deepEqual(srv.store.get(CID).tokens, before);
        assert.deepEqual(srv.store.person(LENA), lena, 'I2: her tokens and log as they were');
        for (const l of earlier) {
            assert.equal((await get(srv.base, `/m/${l}`)).status, 200);
        }
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('a confirmation without mail', async () => {
    const clock = {now: START};
    const plain = {...await startServer({clock}), clock};
    STORES.set(plain.base, {store: plain.store, clock});
    try {
        assert.equal(plain.server.mailer, null);
        const cookie = await activate(plain, seedPending(plain.store, START));
        const before = structuredClone(plain.store.person(LENA));
        const email = await post(plain.base, '/account/email', {email: 'new@example.org'}, {cookie});
        assert.match(flashOf(await followed(plain, email, cookie)).text, /^No mail was sent/);
        assert.deepEqual(plain.store.person(LENA), before);
    } finally {
        await plain.stop();
    }
});


test('same origin for every POST', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        const cookie = await activate(srv, tok);
        for (const p of [`/m/${tok}`, '/account/device/end-others', '/manage/logout', '/new-club']) {
            const res = await post(srv.base, p, {name: 'Spokesmen CC', tz: 'Europe/Berlin', riders: 'on', email: 'captain@example.org'}, {cookie, site: 'cross-site'});
            assert.equal(res.status, 403, p);
            assert.equal(res.headers.get('set-cookie'), null, p);
        }
        await settle();
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual([srv.store.activeCount(), srv.store.pendingCount()], [1, 0], 'no club registered cross-site');
        assert.equal((await get(srv.base, '/manage', cookie)).status, 200, 'still signed in');
    } finally {
        await srv.stop();
    }
});


test('the club pages need the cookie', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        await activate(srv, tok);
        // a link never opens the club as the cookie itself (pending or active): the gate keeps such a
        // cookie for the start page, which names the club and clears it (signin-web.test.mjs)
        let pending;
        srv.store.change(CID, c => {
            pending = addLink(c, START);
        });
        TOKENS.add(pending);
        const active = srv.store.get(CID).tokens.find(tk => tk.kind === 'link' && tk.state === 'active');
        assert.ok(active, 'the registration link is the active link');
        for (const p of ['/manage', '/manage/settings', '/manage/anything']) {
            for (const cookie of [undefined, '__Host-pl_club=AAAAAAAAAAAAAAAAAAAAAA', '__Host-pl_club=bad', `__Host-pl_club=${pending}`, `__Host-pl_club=${tok}`]) {
                const res = await get(srv.base, p, cookie);
                assert.equal(res.status, 303, p);
                assert.equal(res.headers.get('location'), '/', p);
                // a dead cookie is cleared, an old link kept for the start page; without one nothing is set
                const link = cookie?.endsWith(pending) || cookie?.endsWith(tok);
                assert.equal(res.headers.get('set-cookie'), cookie && !link ? CLEARED : null, `${p} ${cookie}`);
            }
        }
        // a dead sign-in: both its cookies go
        const deadMe = await get(srv.base, '/manage', `__Host-pl_me=AAAAAAAAAAAAAAAAAAAAAA; __Host-pl_at=${CID}`);
        assert.deepEqual([deadMe.status, deadMe.headers.get('location'), deadMe.headers.getSetCookie()], [303, '/', SIGNED_OUT]);
        for (const p of ['/manage/delete', '/manage/club']) {
            const res = await post(srv.base, p, {}, {cookie: '__Host-pl_club=AAAAAAAAAAAAAAAAAAAAAA'});
            assert.equal(res.status, 403, p);
            assert.equal(res.headers.get('set-cookie'), CLEARED, p);
            const none = await post(srv.base, p);
            assert.equal(none.status, 403, p);
            assert.equal(none.headers.get('set-cookie'), null, p);
            const body = await res.text();
            assert.match(textOf(body), /Signed out This browser is no longer signed in\. Someone ended this device, or you logged out, or it went unused for 30 days, or the operator changed your address, or it was signed in with a club link, and club links no longer sign in: sign in again\./, p);
            assert.match(body, /<a class="btn primary block" href="\/signin">/);
        }
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('logout', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const res = await post(srv.base, '/manage/logout', {}, {cookie});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/');
        assert.deepEqual(res.headers.getSetCookie(), SIGNED_OUT);
        // the browser drops the cookies
        const after = await get(srv.base, '/manage');
        assert.equal(after.status, 303);
        assert.equal(after.headers.get('location'), '/');
        // the device ended on the server too: the old cookie value opens nothing
        assert.equal(devicesOf(srv.store).length, 0);
        assert.equal((await get(srv.base, '/manage', cookie)).status, 303);

        // a stale tab: the device ended meanwhile; Log out is always honoured: 303 and the cookies go
        const stale = await post(srv.base, '/manage/logout', {}, {cookie});
        assert.equal(stale.status, 303);
        assert.deepEqual(stale.headers.getSetCookie(), SIGNED_OUT);
    } finally {
        await srv.stop();
    }
});


test('a confirmation: a person or club whose change fails', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const before = structuredClone(srv.store.person(LENA).tokens);
        const clubTokens = structuredClone(srv.store.get(CID).tokens);
        // Lena and Kettenfett RC at their size caps: every change of them fails
        const {change, changePerson} = srv.store;
        srv.store.changePerson = (pid, fn) => {
            if (pid === LENA) {
                throw new ClubError('too-big');
            }
            return changePerson(pid, fn);
        };
        srv.store.change = (cid, fn) => {
            if (cid === CID) {
                throw new ClubError('too-big');
            }
            return change(cid, fn);
        };
        const logged = captured.length;
        // the club page says no mail went out; the confirmation was not stored
        const email = await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie});
        assert.match(flashOf(await followed(srv, email, cookie)).text, /^No mail was sent/);
        const del = await post(srv.base, '/manage/delete', {}, {cookie});
        assert.match(flashOf(await followed(srv, del, cookie)).text, /^No mail was sent/);
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(srv.store.person(LENA).tokens, before);
        assert.deepEqual(srv.store.get(CID).tokens, clubTokens);
        assert.deepEqual(captured.slice(logged), [`paceline-server: confirm email for ${LENA} not stored: too-big`,
            `paceline-server: confirm delete for ${CID} not stored: too-big`]);
        srv.store.change = change;
        srv.store.changePerson = changePerson;
    } finally {
        await srv.stop();
    }
});


test('unconfirmed clubs go after 24 h', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        srv.clock.now = START + TOKEN_MS + 1000;
        srv.store.sweep();
        assert.equal(srv.store.getAny(CID), null);
        assert.equal((await get(srv.base, `/m/${tok}`)).status, 404);
        assert.equal((await post(srv.base, `/m/${tok}`)).status, 404);
    } finally {
        await srv.stop();
    }
});


test('an expired pending link does not open the club', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        let late;
        srv.store.change(CID, c => {
            late = addLink(c, START);
        });
        TOKENS.add(late);
        srv.clock.now = START + TOKEN_MS + 1;
        assert.equal((await get(srv.base, `/m/${late}`)).status, 404);
        assert.equal((await post(srv.base, `/m/${late}`)).status, 404);
        assert.equal((await get(srv.base, '/manage', cookie)).status, 200);
    } finally {
        await srv.stop();
    }
});


test('I2: storeThenMail takes back everything the add touched when the mail is refused (club: tokens, invites, log; person: tokens, log); a mail that goes keeps it', async () => {
    const srv = await setup();
    try {
        await activate(srv, seedPending(srv.store, START));
        srv.store.change(CID, c => {
            c.invites.push({hash: 'a'.repeat(64), id: 'inv00001', role: 'club', teams: [], by: LENA, createdAt: new Date(START).toISOString(),
                expiresAt: new Date(START + 7 * 86400000).toISOString(), to: null});
            c.log.push({at: new Date(START).toISOString(), what: 'club-rename', label: 'Kettenfett RC', by: LENA});
        });
        const ctx = {store: srv.store, cfg: {publicUrl: 'https://ttt-beta.example.org'}, mailer: {}};
        const add = c => {
            c.invites.push({hash: 'b'.repeat(64), id: 'inv00002', role: 'club', teams: [], by: LENA, createdAt: new Date(START).toISOString(),
                expiresAt: new Date(START + 7 * 86400000).toISOString(), to: 'mia@example.org'});
            c.log.push({at: new Date(START).toISOString(), what: 'invite', label: 'Club', by: LENA});
            addConfirm(c, {action: 'delete', by: LENA}, START);
        };
        const club = [structuredClone(srv.store.get(CID)), clubJson(srv.server.db, CID)];
        assert.equal(storeThenMail(ctx, {cid: CID}, 'test', add, () => false), false);
        assert.deepEqual([srv.store.get(CID), clubJson(srv.server.db, CID)], club, 'the club as it was, in memory and in paceline.db');
        const person = [structuredClone(srv.store.person(LENA)), personJson(srv.server.db, LENA)];
        const addToPerson = p => {
            p.log.push({at: new Date(START).toISOString(), what: 'name', label: 'Lena', by: LENA});
            addConfirm(p, {action: 'email', email: 'new@example.org'}, START);
        };
        assert.equal(storeThenMail(ctx, {pid: LENA}, 'test', addToPerson, () => false), false);
        assert.deepEqual([srv.store.person(LENA), personJson(srv.server.db, LENA)], person, 'the person as she was');
        // a mail that throws counts as refused
        assert.equal(storeThenMail(ctx, {cid: CID}, 'test', add, () => {
            throw new Error('boom');
        }), false);
        assert.deepEqual(srv.store.get(CID), club[0]);
        // a mail that goes: the add stays
        assert.equal(storeThenMail(ctx, {cid: CID}, 'test', add, () => true), true);
        const kept = srv.store.get(CID);
        assert.deepEqual([kept.invites.length, kept.log.at(-1).what, kept.tokens.at(-1).kind], [2, 'invite', 'confirm']);
        assert.equal(clubJson(srv.server.db, CID), JSON.stringify(kept));
    } finally {
        await srv.stop();
    }
});


test('POST-only routes: a GET of /switch, /logout-all and /manage/logout is 405 (Allow: POST) and ends nothing', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        for (const p of ['/switch', '/logout-all', '/manage/logout']) {
            const res = await get(srv.base, p, `${cookie}; __Host-pl_at=${CID}`);
            assert.equal(res.status, 405, p);
            assert.equal(res.headers.get('allow'), 'POST', p);
            if (p !== '/manage/logout') {
                assert.equal(res.headers.get('set-cookie'), null, p);
            }
            assert.equal(devicesOf(srv.store).length, 1, `${p}: the device lives`);
            assert.equal((await get(srv.base, '/manage', cookie)).status, 200, `${p}: still signed in`);
        }
    } finally {
        await srv.stop();
    }
});


// ---- the privacy page (Task 4); /register of before (register-simple: Sign in, then Register a club) ----

// What the register form of before sent.
const REG = {name: 'Kettenfett RC', person: 'Lena', email: 'captain@example.org', tz: 'Europe/Berlin', riders: 'on'};


test('/signin and privacy pages: neutral title, headers, no scripts', async () => {
    const srv = await setup();
    try {
        for (const p of ['/signin', '/privacy']) {
            const res = await get(srv.base, p);
            const body = await res.text();
            assert.equal(res.status, 200, p);
            assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8$/, p);
            assert.match(body, /<title>Paceline<\/title>/, p);
            assert.equal(res.headers.get('x-robots-tag'), 'noindex', p);
            assert.equal(res.headers.get('referrer-policy'), 'no-referrer', p);
            assert.equal(res.headers.get('content-security-policy'), SEC_HEADERS['Content-Security-Policy'], p);
            assert.equal(res.headers.get('cache-control'), 'no-store', p);
            assert.doesNotMatch(body, /<script/i, p);
            // sign in in the narrow column, privacy in the wide one (its table)
            assert.match(body, p === '/privacy' ? /<main class="page wide" id="main">/ : /<main class="page narrow" id="main">/, p);
        }
        // /register of before (a bookmark, a form left open at the deploy): Sign in, whatever the
        // method; nothing stored, no mail, nothing counted
        for (const method of ['GET', 'HEAD', 'POST', 'PUT']) {
            const res = method === 'POST' ? await post(srv.base, '/register', REG)
                : await fetch(`${srv.base}/register`, {method, redirect: 'manual'});
            assert.equal(res.status, 303, method);
            assert.equal(res.headers.get('location'), '/signin', method);
            assert.equal(res.headers.get('set-cookie'), null, method);
            assert.equal(await res.text(), '', method);
        }
        await settle();
        assert.deepEqual(srv.mailer.sent, [], 'no mail');
        assert.deepEqual([srv.store.people(), srv.store.pending(), srv.store.active()], [[], [], []], 'nothing stored');
        assert.deepEqual([rows(srv.server.db, 'SELECT pid FROM people'), rows(srv.server.db, 'SELECT cid FROM clubs')], [[], []], 'nor in paceline.db');
        assert.deepEqual([srv.server.web.lost.size(), srv.server.web.newClubs.size()], [0, 0], 'counted for no client');
        assert.equal((await post(srv.base, '/privacy')).status, 405);
    } finally {
        await srv.stop();
    }
});


test('rate-limit counters go once their windows have passed', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const club = await post(srv.base, '/new-club', {name: 'Spokesmen CC', tz: 'Europe/Berlin', riders: 'on'}, {cookie, xff: '203.0.113.7'});
        assert.equal(club.status, 303, 'Register a club');
        await post(srv.base, '/signin', {email: 'nobody@example.org'}, {xff: '203.0.113.7'});
        await settle();
        const {web} = srv.server;
        assert.deepEqual([web.lost.size(), web.newClubs.size()], [1, 1]);
        srv.clock.now = START + 24 * 3600000 - 1;
        srv.server.sweepLimits();
        assert.deepEqual([web.lost.size(), web.newClubs.size()], [1, 1], 'inside the day');
        srv.clock.now = START + 24 * 3600000;
        const sweeps = srv.mailer.sweeps;
        srv.server.sweepLimits();
        assert.deepEqual([web.lost.size(), web.newClubs.size()], [0, 0]);
        assert.equal(srv.mailer.sweeps, sweeps + 1, 'the mailer\'s counters are swept too');
    } finally {
        await srv.stop();
    }
});


test('privacy page', async () => {
    const srv = await setup({env: {...ENV, PRIVACY_CONTACT: 'Paceline beta, privacy@example.org'}});
    try {
        const res = await get(srv.base, '/privacy');
        const body = await res.text();
        const text = textOf(body);
        assert.equal(res.status, 200);
        assert.ok(text.includes('Paceline beta, privacy@example.org'), 'the contact');
        // the text keeps the apostrophe as an entity
        assert.match(text, /6\(1\)\(b\) for the club, 6\(1\)\(f\) for plans and delivery, 6\(1\)\(a\) for the uploading rider(&#39;|')s own data in recordings, 6\(1\)\(f\) for the rows of the other plan riders in them/, 'the legal bases');
        assert.match(text, /own team and in the same race, the data is what every rider in the race sees, there is no heart rate or cadence, only the operator opens the files/);
        // the anonymous traffic rows: in the data column, in the kept column and in the legal bases
        assert.match(text, /rows of riders outside the team(&#39;|')s plans, with their Zwift ID: the server drops them\), with the plan codes found in them, and anonymous rows/);
        assert.match(text, /anonymous rows of other riders near the uploader \(Paceline sends up to 20 at each moment, within 100 m ahead and 50 m behind\): a number valid for that recording only, the distance to the uploader, speed, power, draft and whether they ride in the same event; no name, no Zwift ID, no map position/);
        assert.match(text, /but nothing out of the anonymous rows of other riders, which name nobody \(backups: see below\)/);
        assert.match(text, /and 6\(1\)\(f\) for the anonymous rows of other riders near the team\./);
        assert.match(text, /disturb the team(&#39;|')s line when analysing its rides\. That is a small step too: the rows carry no name, Zwift ID or map position, only a number that is valid for that one recording, only the operator opens the files/);
        assert.match(text, /Recordings of a race[^.]*The operator\. The club sees the list and can delete a recording\./, 'who sees recordings');
        assert.doesNotMatch(text, /Recordings of a race[^.]*That club/);
        assert.match(text, /untick the box in Paceline/);
        assert.match(text, /already uploaded are deleted by your captain or, on request, by the operator/);
        assert.match(text, /deleted data can stay in backups for up to 6 months\./);
        assert.match(text, /Database dumps: 7 days; the operator(&#39;|')s backups of the whole server \(recordings included\): 6 months/);
        assert.doesNotMatch(text, /An archive file that cannot be read/);
        assert.doesNotMatch(text, /in backups for up to 14 days/);
        assert.match(text, /from 30 minutes before the start/);
        assert.match(text, /smtp\.example\.org/, 'the mail provider');
        assert.match(text, /W\/kg/);
        // the claim is about what riders get (user, 19 Nov 2026: the captain's ZwiftGopher link holds both)
        assert.match(text, /The plans riders get carry no height and no FTP\./);
        assert.match(text, /only its hash is stored/i);
        assert.match(text, /only of riders the club lists/);
        assert.match(text, /listed by your club/);
        assert.match(text, /supervisory authority/);
        assert.match(text, /__Host-pl_me keeps this browser(&#39;|')s sign-in to your Paceline account and __Host-pl_at the club you work in; each visit keeps them for another 30 days, and a sign-in not used for 30 days ends on the server too\. Log out ends this browser(&#39;|')s sign-in\. __Host-pl_club, from before, is only read once and then cleared\./);
        assert.doesNotMatch(text, /Log out of all clubs|up to 5 clubs/);
        assert.doesNotMatch(text, /400 days|the links of up to 5 clubs/);
        // the sign-in cookies: the code's page, the trip to Discord or Google
        assert.match(text, /__Host-pl_ask holds a random value while this browser signs in by mail, so that only the page that asked can take the code; it goes when the browser closes\./);
        assert.match(text, /__Host-pl_dc holds a random value for at most 10 minutes on the way to Discord or Google and back, and another for at most 10 minutes on the Create account page after it\./);
        // and the flash after an action
        assert.match(text, /__Host-pl_flash carries the id of a one-line message after an action for up to 5 minutes/);
        assert.match(body, /<h2>Cookies<\/h2>/);
        // the people of a club (captain accounts): what each member sees of the others, and how long
        assert.ok(body.includes('<tr><td>Your name, and in each club your role and teams; an invite&#39;s address for its 7 days</td>'
            + '<td>The members of a club see each other&#39;s names and roles; its Club people also see the addresses; the operator</td>'
            + '<td>until the account is deleted, or 30 days after it is in no club and its last sign-in has ended</td></tr>'), 'the people row');
        assert.doesNotMatch(text, /GDPR compliant/i);
        for (const h of ['Who is responsible', 'What is kept', 'Legal bases', 'Where the data comes from',
            'Who processes it', 'How long', 'Cookie', 'Your rights']) {
            assert.match(body, new RegExp(`<h2>${h}`), h);
        }
        assert.match(body, /<table class="ptable">/);
    } finally {
        await srv.stop();
    }
    const plain = await startServer({clock: {now: START}, env: {PRIVACY_CONTACT: '<b>Kettenfett</b>'}});
    try {
        const body = await (await get(plain.base, '/privacy')).text();
        assert.ok(body.includes('&lt;b&gt;Kettenfett&lt;/b&gt;'), 'escaped');
        assert.match(textOf(body), /No mail provider is set up/);
    } finally {
        await plain.stop();
    }
    const none = await startServer({clock: {now: START}});
    try {
        const text = textOf(await (await get(none.base, '/privacy')).text());
        assert.match(text, /has not named a contact/);
        assert.match(text, /delete a recording\.90 days/, 'recordings: the default retention');
    } finally {
        await none.stop();
    }
    // backups: BACKUP_RETENTION_MONTHS
    const month = await startServer({clock: {now: START}, env: {BACKUP_RETENTION_MONTHS: '1'}});
    try {
        const text = textOf(await (await get(month.base, '/privacy')).text());
        assert.match(text, /deleted data can stay in backups for up to 1 month\./);
        assert.match(text, /Database dumps: 7 days; the operator(&#39;|')s backups of the whole server \(recordings included\): 1 month/);
        assert.doesNotMatch(text, /1 months|6 months/);
    } finally {
        await month.stop();
    }
    // recordings: LOG_RETENTION_DAYS, and 0 keeps them
    for (const [days, kept] of [['30', /delete a recording\.30 days/], ['0', /delete a recording\.until the club deletes them/]]) {
        const srv2 = await startServer({clock: {now: START}, env: {LOG_RETENTION_DAYS: days}});
        try {
            const text = textOf(await (await get(srv2.base, '/privacy')).text());
            assert.match(text, kept, days);
            assert.doesNotMatch(text, /delete a recording\.90 days/, days);
        } finally {
            await srv2.stop();
        }
    }
});


test('privacy page: what the mod sends, the lookup by Zwift ID, where data is processed', async () => {
    const wording = 'When you are in a Zwift event, and when you open these settings, Paceline sends the plan server your Zwift ID, '
        + 'the clubs you ticked, the codes of private clubs you added, your event\'s start time and id, your plan code and the '
        + 'Paceline version. A club you ticked sees when you last checked.';
    const where = 'The plan server and its mail server run on example servers in Germany (EU). No data leaves the EU.';
    const srv = await setup({env: {...ENV, PRIVACY_WHERE: `  ${where} <b>x</b> `}});
    try {
        const body = await (await get(srv.base, '/privacy')).text();
        const text = textOf(body).replaceAll('&#39;', "'");
        assert.ok(text.includes(wording), 'the mod\'s check text, verbatim');
        assert.match(body, /<h2>When Paceline checks/);
        assert.match(body, /<h2>Looking up a Zwift ID/);
        assert.match(text, /Anyone who knows a Zwift ID can ask the server which open clubs list it, and sees the label, team and start time/);
        assert.match(text, /goes only to a check in its race, from 30 minutes before the start/);
        assert.match(text, /A private club shows nothing without its code\. Weight is in the plans for W\/kg\./);
        assert.match(body, /<h2>Where data is processed<\/h2>\n<p>The plan server and its mail server run on example servers in Germany \(EU\)\. No data leaves the EU\. &lt;b&gt;x&lt;\/b&gt;<\/p>/,
            'trimmed and escaped');
        assert.doesNotMatch(text, /Ask the contact above/);
    } finally {
        await srv.stop();
    }
    const none = await startServer({clock: {now: START}});
    try {
        const body = await (await get(none.base, '/privacy')).text();
        assert.match(body, /<h2>Where data is processed<\/h2>\n<p>Ask the contact above where the plan server and its mail server are hosted\.<\/p>/);
        assert.ok(textOf(body).replaceAll('&#39;', "'").includes(wording));
    } finally {
        await none.stop();
    }
});


test('privacy: the account, its devices, Discord and Google (captain accounts; register-simple: a section each, Google first)', async () => {
    const srv = await setup({env: ENV});
    try {
        const body = await (await get(srv.base, '/privacy')).text();
        const text = textOf(body).replaceAll('&#39;', "'");
        // the account's rows, in this order
        assert.match(body, /<tr><td>Your account&#39;s name and e-mail address<\/td><td>The operator; you, in full in Your account; the Club people of each club you are in\. Never in the answers to Paceline or on public pages\.<\/td><td>until the account is deleted, or 30 days after it is in no club and its last sign-in has ended<\/td><\/tr>\n<tr><td>Your account&#39;s signed-in devices: label, signed in, last used \(the label names the browser and system, such as Chrome on Mac, read from the browser; only a hash of the sign-in is stored, its token stays in the browser&#39;s cookie\)<\/td><td>You, in your account<\/td><td>until ended, or 30 days without a visit<\/td><\/tr>\n<tr><td>With Discord: [^<]*<\/td><td>[^<]*<\/td><td>[^<]*<\/td><\/tr>\n<tr><td>With Google: [^<]*<\/td><td>[^<]*<\/td><td>[^<]*<\/td><\/tr>\n<tr><td>Plans and their versions/);
        // Google and Discord (register-simple, Google's brand check): a section each, Google first,
        // six labelled points in this order, the way filled in
        const gAt = body.indexOf('<h2>Google</h2>');
        const dAt = body.indexOf('<h2>Discord</h2>');
        assert.ok(gAt > 0 && dAt > gAt, 'Google before Discord');
        assert.ok(body.indexOf('<h2>When Paceline checks</h2>') < gAt && dAt < body.indexOf('<h2>Looking up a Zwift ID</h2>'), 'after the mod, before the lookup');
        const labels = ['What we get', 'What we use it for', 'Sharing', 'Protection', 'Keeping and deleting', 'Not done'];
        const ways = {
            Google: 'Your Google account\'s ID (its "sub"). Each time you come back from Google also the name and e-mail address Google reports and whether Google has verified the address: we use and keep these only when you make a Paceline account with Google, and drop them otherwise. Google also offers your profile picture with the name; we never read it.',
            Discord: 'Your Discord user ID. Each time you come back from Discord also the name (its display name, else its username) and e-mail address Discord reports and whether Discord has verified the address: we use and keep these only when you make a Paceline account with Discord, and drop them otherwise.',
        };
        for (const [way, get] of Object.entries(ways)) {
            const sec = new RegExp(`<h2>${way}</h2>\\n<dl class="pv-way">([\\s\\S]*?)</dl>\\n</section>`).exec(body);
            assert.ok(sec, way);
            const pairs = [...sec[1].matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map(m => [m[1], m[2].replaceAll('&#39;', "'").replaceAll('&quot;', '"')]);
            assert.deepEqual(pairs.map(x => x[0]), labels, way);
            assert.deepEqual(pairs.map(x => x[1]), [get,
                `To recognise that ${way} account when you sign in with it, and to suggest your name and address when you make an account. A verified address you keep there needs no confirmation mail, unless it already has a Paceline account: then the mail's link or code adds ${way} to that account. Nothing else.`,
                `With nobody but the processors named above. No page shows the ID, not even Your account, which shows only that ${way} is added and since when.`,
                `HTTPS only. ${way}'s token is used once to read these details and is never stored; this browser's sign-in is kept on the server only as a hash.`,
                `The ID until you remove ${way} in Your account, the account is deleted (by you, or as the table says) or the operator changes the account's address; backups as "How long" says. A name or address only if you kept it for your account, and then as any account's (see the table). To have it deleted, ask the contact above.`,
                'No advertising, no selling or passing on to data brokers, no credit decisions, no training of AI or machine learning models, no use for anything but signing in and making your account.'], way);
        }
        for (const s of ['Google\'s token is used once', 'we never read it', 'no training of AI or machine learning models']) {
            assert.ok(text.includes(s), s);
        }
        // the table's rows of the ways, and where a sign-in under way keeps what (Ruling 12, F9)
        assert.ok(body.includes('<tr><td>With Discord: the Discord user ID added to your account, and its date</td>'
            + '<td>The operator holds it, but no page shows it: you see that Discord is added and since when</td>'
            + '<td>until you remove it, the account is deleted (by you, or as the row of the name and address says) or the operator changes the account&#39;s address</td></tr>\n'
            + '<tr><td>With Google: the Google account ID (its &quot;sub&quot;) added to your account, and its date</td>'
            + '<td>The operator holds it, but no page shows it: you see that Google is added and since when</td>'
            + '<td>until you remove it, the account is deleted (by you, or as the row of the name and address says) or the operator changes the account&#39;s address</td></tr>'), 'the ways\' rows');
        assert.ok(text.includes('sign-ins under way: a request by mail (the address, and hashes of its link and code; from Continue with Google or Discord, also that Google or Discord ID and, for a new account, the name typed)'
            + ' and a trip to Discord or Google and back (with Create account, that Google or Discord ID and the name and address it reported until the form is sent)'), text);
        assert.ok(text.includes('about 24 hours; a sign-in request and its name page 15 minutes, a trip to Discord or Google with its Create account form 10 minutes'), text);
        assert.ok(text.includes('a captain\'s name and address from the captain (or the name and address Discord or Google suggested, when kept for a new account)'), text);
        assert.doesNotMatch(text, /Register with|register a club or add|Signing in with (Google|Discord)/);
        assert.ok(text.includes('The mail provider that sends the sign-in and confirmation mails (smtp.example.org).'));
        // nothing on the page still speaks of club links
        assert.doesNotMatch(text, /club link|People with the/);
    } finally {
        await srv.stop();
    }
});


test('privacy: plans with versions, the inbox, plan codes in recordings', async () => {
    const srv = await setup({env: ENV});
    try {
        const body = await (await get(srv.base, '/privacy')).text();
        const text = textOf(body).replaceAll('&#39;', "'");
        for (const s of ['Plans and their versions', 'every version of the team\'s plans of this race', 'until stored or discarded, an upload at most 24 hours, a plan from ZwiftGopher at most 7 days',
            'with the plan codes found in them', 'should never hold rider names']) {
            assert.ok(text.includes(s), s);
        }
        // the inbox row comes right after the plans' row
        assert.match(body, /should never hold rider names\.<\/td><\/tr>\n<tr><td>Plans waiting to be stored \(inbox\), uploaded or sent from ZwiftGopher: the same plan data and the import warnings<\/td><td>Captains signed in to the club<\/td><td>until stored or discarded, an upload at most 24 hours, a plan from ZwiftGopher at most 7 days<\/td><\/tr>\n<tr><td>A plan&#39;s ZwiftGopher link, when its export has one/);
        assert.match(text, /sees the label, team and start time of the plans that list it/);
        for (const gone of [/an undo copy/i, /last two/i, /\bsheets?\b/i]) {
            assert.doesNotMatch(text, gone);
        }
    } finally {
        await srv.stop();
    }
});


// ---- address change and delete, confirmed by mail (Task 8; captain accounts: the address is the
// person's, the delete link the presser's) ----

const CONFIRM_RE = /https:\/\/ttt-beta\.example\.org\/t\/([A-Za-z0-9_-]{22})/;

// The /t/ token of the mailer's n-th mail (kept for the log check).
function confirmOf(mailer, n) {
    const tok = CONFIRM_RE.exec(mailer.sent[n].text)?.[1];
    assert.ok(tok, `mail ${n} carries a /t/ link`);
    TOKENS.add(tok);
    return tok;
}

// The kinds of a club's or a person's tokens, as kind/action or kind/state.
const tokenKinds = x => x.tokens.map(tk => `${tk.kind}/${tk.action ?? tk.state ?? ''}`);

const ENV_CONTACT = {...ENV, PRIVACY_CONTACT: 'privacy@example.org'};


test('GET /t is inert', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        assert.equal((await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie})).status, 303);
        assert.equal((await post(srv.base, '/manage/delete', {}, {cookie})).status, 303);
        const change = confirmOf(srv.mailer, 0);
        const del = confirmOf(srv.mailer, 1);
        const before = structuredClone(srv.store.get(CID));
        const lena = structuredClone(srv.store.person(LENA));

        const a = await get(srv.base, `/t/${change}`);
        const aBody = await a.text();
        assert.equal(a.status, 200);
        assert.match(aBody, /<h1>Your Paceline account<\/h1>/);
        assert.match(aBody, /<form method="post" action="\/t\/[A-Za-z0-9_-]{22}"><button class="btn primary block" type="submit">Change the address to n…@example\.org<\/button><\/form>/);
        assert.doesNotMatch(aBody, /new@example/);
        assert.equal(a.headers.get('set-cookie'), null);
        const d = await get(srv.base, `/t/${del}`, cookie);
        assert.equal(d.status, 200);
        assert.match(await d.text(), /<form method="post" action="\/t\/[A-Za-z0-9_-]{22}"><button class="btn danger block" type="submit">Delete Kettenfett RC<\/button><\/form>/);
        assert.equal(d.headers.get('set-cookie'), null);
        assert.deepEqual(srv.store.get(CID), before, 'nothing changed');
        assert.deepEqual(srv.store.person(LENA), lena, 'nothing changed');
        assert.equal(srv.mailer.sent.length, 2, 'no mail from a GET');

        const bad = await get(srv.base, '/t/AAAAAAAAAAAAAAAAAAAAAA');
        assert.equal(bad.status, 404);
        const badBody = await bad.text();
        assert.match(textOf(badBody), /This link is not valid\./);
        // the way on is Sign in (the Lost link of before is gone)
        assert.match(badBody, /<a class="btn primary block" href="\/signin"><svg[^>]*>[\s\S]*?<\/svg>Sign in<\/a>/);
        assert.doesNotMatch(badBody, /href="\/lost"|Lost your link/);
        // a device is no confirmation (F5), and a confirmation no club link
        const deviceTok = tokenOfCookie(cookie);
        assert.equal((await get(srv.base, `/t/${deviceTok}`)).status, 404);
        assert.equal((await post(srv.base, `/t/${deviceTok}`)).status, 404);
        assert.equal((await get(srv.base, `/m/${change}`)).status, 404);
        for (const p of ['/t/short', `/t/${change}/x`, '/t/']) {
            assert.equal((await get(srv.base, p)).status, 404, p);
        }
        assert.equal((await fetch(`${srv.base}/t/${change}`, {method: 'PUT'})).status, 405);
        assert.deepEqual(srv.store.get(CID), before, 'still nothing changed');
        assert.deepEqual(srv.store.person(LENA), lena, 'still nothing changed');
    } finally {
        await srv.stop();
    }
});


test('address change: Lena\'s current address confirms, then the new one; her devices stay; the old address hears of it', async () => {
    const srv = await setup({env: ENV_CONTACT});
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const res = await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie});
        const body = await followed(srv, res, cookie);
        assert.deepEqual(flashOf(body), {kind: 'ok', text: 'We sent a confirmation to c…@example.org.'});
        // the new address nowhere; the current one in full only in the E-mail card and Delete account,
        // Lena's own address on her own page (captain accounts UI, 2 Dec 2026)
        assert.doesNotMatch(body, /new@/);
        assert.deepEqual(body.match(/captain@[a-z.]+/g), ['captain@example.org', 'captain@example.org']);
        assert.ok(body.includes('Your e-mail <strong>captain@example.org</strong>') && body.includes('We mail a link to captain@example.org first'));
        assert.equal(srv.mailer.sent.length, 1);
        const m0 = srv.mailer.sent[0];
        assert.deepEqual({kind: m0.kind, to: m0.to, subject: m0.subject, budget: m0.budget}, {
            kind: 'confirm-email', to: 'captain@example.org', budget: 'other',
            subject: 'Paceline: confirm: change the address of your account',
        });
        // the owner of the current address sees in full what it approves (a typo included); the
        // mail carries nothing else: not its own address, no club link, no club
        assert.match(m0.text, /^Someone signed in to your Paceline account asked to change its address to new@example\.org\./);
        assert.doesNotMatch(m0.text, /captain@|\/m\/|Kettenfett/);
        assert.equal(m0.text.match(/[A-Za-z0-9_-]{22}/g).length, 1, 'one token: the confirm link');
        const confirm = confirmOf(srv.mailer, 0);
        assert.equal(srv.store.person(LENA).email, 'captain@example.org', 'unchanged before the confirmation');
        assert.deepEqual(tokenKinds(srv.store.person(LENA)), ['device/', 'confirm/email']);
        assert.deepEqual(tokenKinds(srv.store.get(CID)), ['link/active'], 'nothing on the club');

        const first = await post(srv.base, `/t/${confirm}`);
        assert.equal(first.status, 200);
        assert.match(textOf(await first.text()), /Now confirm from the new address: we sent it a link\./);
        assert.equal(srv.mailer.sent.length, 2);
        const m1 = srv.mailer.sent[1];
        assert.deepEqual({kind: m1.kind, to: m1.to, subject: m1.subject, budget: m1.budget}, {
            kind: 'new-address', to: 'new@example.org', budget: 'other',
            subject: 'Paceline: confirm the new address of your account',
        });
        const email = confirmOf(srv.mailer, 1);
        assert.equal(srv.store.person(LENA).email, 'captain@example.org', 'unchanged until the new address confirms');
        assert.deepEqual(tokenKinds(srv.store.person(LENA)), ['device/', 'email/']);
        assert.equal((await post(srv.base, `/t/${confirm}`)).status, 404, 'the confirm link works once');
        assert.equal(srv.mailer.sent.length, 2);
        // what the old address holds meanwhile: Lena's delete confirmation of the club
        assert.equal((await post(srv.base, '/manage/delete', {}, {cookie})).status, 303);
        const oldDelete = confirmOf(srv.mailer, 2);
        assert.deepEqual(srv.mailer.sent.slice(2).map(m => m.to), ['captain@example.org']);
        assert.deepEqual(tokenKinds(srv.store.get(CID)), ['link/active', 'confirm/delete']);
        assert.equal(srv.store.get(CID).tokens[1].by, LENA, 'the delete link records who asked');

        const page = await get(srv.base, `/t/${email}`);
        assert.equal(page.status, 200);
        assert.match(await page.text(), /<button class="btn primary block" type="submit">Confirm the new address<\/button>/);
        const second = await post(srv.base, `/t/${email}`);
        assert.equal(second.status, 200);
        assert.match(textOf(await second.text()), /The address is changed\./);
        const lena = srv.store.person(LENA);
        assert.equal(lena.email, 'new@example.org');
        assert.deepEqual(tokenKinds(lena), ['device/'], 'her device stays, the old address keeps nothing');
        assert.deepEqual(lena.log.at(-1), {at: '2026-11-16T10:00:00.000Z', what: 'address-changed', by: LENA}, 'no address in the log');
        assert.equal(srv.store.personByAddress('new@example.org')?.id, LENA);
        assert.equal(srv.store.personByAddress('captain@example.org'), null);
        assert.equal(srv.mailer.sent.length, 4);
        const m2 = srv.mailer.sent[3];
        assert.deepEqual({kind: m2.kind, to: m2.to, subject: m2.subject, budget: m2.budget}, {
            kind: 'address-changed', to: 'captain@example.org', budget: 'other',
            subject: 'Paceline: the address of your account was changed',
        });
        assert.match(m2.text, /^The address of your Paceline account is now n…@example\.org\./);
        assert.doesNotMatch(m2.text, /new@example\.org/);
        assert.match(m2.text, /Not you\? Contact privacy@example\.org\.\n$/);
        assert.equal((await post(srv.base, `/t/${email}`)).status, 404, 'the email link works once');
        assert.equal(srv.store.person(LENA).email, 'new@example.org');

        // I1: after an address change the old delete link is dead (dropped in the same write)
        assert.deepEqual(tokenKinds(srv.store.get(CID)), ['link/active']);
        assert.equal((await post(srv.base, `/t/${oldDelete}`)).status, 404);
        assert.ok(srv.store.get(CID), 'not deleted');
        const manage = await get(srv.base, '/account', cookie);
        assert.equal(manage.status, 200, 'the device still works');
        assert.match(await manage.text(), /Your e-mail <strong>new@example\.org<\/strong>/);
        // the next sign-in mail goes to the new address
        await post(srv.base, '/signin', {email: 'new@example.org'});
        await settle();
        assert.equal(srv.mailer.sent.at(-1).to, 'new@example.org');
        TOKENS.add(/\/s\/([A-Za-z0-9_-]{22})/.exec(srv.mailer.sent.at(-1).text)[1]);
    } finally {
        await srv.stop();
    }
});


test('address change by the captain keeps every device and the Discord link', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        let other;
        srv.store.changePerson(LENA, p => {
            other = addDevice(p, {label: 'Safari on iPhone', via: 'mail'}, START).token;
            p.discord = {id: '80351110224678912', at: '2026-11-10T10:00:00.000Z'};
        });
        TOKENS.add(other);
        assert.equal((await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie})).status, 303);
        assert.equal((await post(srv.base, `/t/${confirmOf(srv.mailer, 0)}`)).status, 200);
        assert.equal(Object.hasOwn(srv.store.person(LENA).tokens.find(tk => tk.kind === 'email'), 'byOperator'), false);
        const done = await post(srv.base, `/t/${confirmOf(srv.mailer, 1)}`);
        assert.equal(done.status, 200);
        assert.match(textOf(await done.text()), /The address is changed\./);
        const lena = srv.store.person(LENA);
        assert.equal(lena.email, 'new@example.org');
        assert.deepEqual(tokenKinds(lena), ['device/', 'device/'], 'both devices stay');
        assert.deepEqual(lena.discord, {id: '80351110224678912', at: '2026-11-10T10:00:00.000Z'}, 'the Discord link stays');
        assert.equal(lena.log.at(-1).what, 'address-changed');
        for (const c of [cookie, `__Host-pl_me=${other}`]) {
            assert.equal((await get(srv.base, '/manage', c)).status, 200);
        }
    } finally {
        await srv.stop();
    }
});


test('address change to Tom\'s address is refused at the new address\'s confirmation (409), nothing changes', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        srv.store.createPerson(newPerson({id: TOM, name: 'Tom', email: 'Spokes@Example.org', now: START, confirmed: true}));
        // the captain's form takes any address (F32): only the last step knows
        assert.equal((await post(srv.base, '/account/email', {email: 'spokes@example.org'}, {cookie})).status, 303);
        assert.equal((await post(srv.base, `/t/${confirmOf(srv.mailer, 0)}`)).status, 200);
        const email = confirmOf(srv.mailer, 1);
        assert.equal(srv.mailer.sent[1].to, 'spokes@example.org');
        const lena = structuredClone(srv.store.person(LENA));
        const tom = structuredClone(srv.store.person(TOM));
        const res = await post(srv.base, `/t/${email}`);
        assert.equal(res.status, 409);
        assert.ok(textOf(await res.text()).includes('This address belongs to another Paceline account.'));
        assert.deepEqual(srv.store.person(LENA), lena, 'Lena unchanged, her email token too');
        assert.deepEqual(srv.store.person(TOM), tom);
        assert.equal(srv.mailer.sent.length, 2, 'no notice');
        // once Tom has another address, the same link goes through
        srv.store.changePerson(TOM, p => {
            p.email = 'tom@example.org';
        });
        assert.equal((await post(srv.base, `/t/${email}`)).status, 200);
        assert.equal(srv.store.person(LENA).email, 'spokes@example.org');
    } finally {
        await srv.stop();
    }
});


test('address change: the notice without PRIVACY_CONTACT, a bad address, an internationalized domain', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const bad = await post(srv.base, '/account/email', {email: 'not an address'}, {cookie});
        assert.equal(bad.status, 400);
        assert.match(textOf(await bad.text()), /Enter an e-mail address/);
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(tokenKinds(srv.store.person(LENA)), ['device/']);

        assert.equal((await post(srv.base, '/account/email', {email: ' eva@bücher.de '}, {cookie})).status, 303);
        assert.equal(srv.store.person(LENA).tokens[1].email, 'eva@xn--bcher-kva.de');
        assert.equal((await post(srv.base, `/t/${confirmOf(srv.mailer, 0)}`)).status, 200);
        assert.equal(srv.mailer.sent[1].to, 'eva@xn--bcher-kva.de');
        assert.equal((await post(srv.base, `/t/${confirmOf(srv.mailer, 1)}`)).status, 200);
        assert.equal(srv.store.person(LENA).email, 'eva@xn--bcher-kva.de');
        assert.match(srv.mailer.sent[2].text, /Not you\? See https:\/\/ttt-beta\.example\.org\/privacy\.\n$/);
        assert.ok(srv.mailer.sent[2].html.includes('Not you? See <a href="https://ttt-beta.example.org/privacy"'));
    } finally {
        await srv.stop();
    }
});


test('a leaked link alone can\'t take the address or delete', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const before = structuredClone(srv.store.get(CID));
        assert.equal((await post(srv.base, '/account/email', {email: 'thief@example.net'}, {cookie})).status, 303);
        assert.equal((await post(srv.base, '/manage/delete', {}, {cookie})).status, 303);
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to]), [
            ['confirm-email', 'captain@example.org'], ['confirm-delete', 'captain@example.org'],
        ], 'only the current address hears of it');
        assert.match(srv.mailer.sent[0].text, /to thief@example\.net\./, 'the current address sees the new one in full');
        assert.doesNotMatch(srv.mailer.sent[1].text, /thief@/);
        const club = srv.store.get(CID);
        assert.equal(srv.store.person(LENA).email, 'captain@example.org');
        assert.equal(club.status, 'active');
        assert.deepEqual({...club, tokens: before.tokens}, before, 'only a confirmation was added');
        assert.deepEqual(tokenKinds(club), ['link/active', 'confirm/delete']);
        assert.deepEqual(tokenKinds(srv.store.person(LENA)), ['device/', 'confirm/email']);
        assert.equal((await get(srv.base, '/manage', cookie)).status, 200);

        // a cross-site POST with a mailed token changes nothing either
        const tok = confirmOf(srv.mailer, 1);
        assert.equal((await post(srv.base, `/t/${tok}`, {}, {cookie, site: 'cross-site'})).status, 403);
        assert.ok(srv.store.get(CID), 'still there');
        // only the /t/ POST acts
        assert.equal((await post(srv.base, `/t/${tok}`)).status, 200);
        assert.equal(srv.store.get(CID), null);
    } finally {
        await srv.stop();
    }
});


test('delete: the confirmation goes to the person who pressed Delete; gone at once for riders', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        // Tom, a second Club person of Kettenfett RC, presses Delete: the link goes to him
        srv.store.createPerson(newPerson({id: TOM, name: 'Tom', email: 'spokes@example.org', now: START, confirmed: true}));
        let tomTok;
        srv.store.changePerson(TOM, p => {
            tomTok = addDevice(p, {label: 'Firefox on Linux', via: 'mail'}, START).token;
        });
        TOKENS.add(tomTok);
        srv.store.change(CID, c => {
            addMember(c, TOM, {role: 'club'}, START);
        });
        const tom = `__Host-pl_me=${tomTok}; __Host-pl_at=${CID}`;
        const res = await post(srv.base, '/manage/delete', {}, {cookie: tom});
        assert.deepEqual(flashOf(await followed(srv, res, tom)), {kind: 'ok', text: 'We sent a confirmation to s…@example.org.'});
        const settings = await (await get(srv.base, '/manage/settings', tom)).text();
        assert.ok(textOf(settings).includes('We mail a link to s…@example.org first; you delete from there.'), 'the danger zone names his address');
        const m = srv.mailer.sent[0];
        assert.deepEqual({kind: m.kind, to: m.to, subject: m.subject, budget: m.budget}, {
            kind: 'confirm-delete', to: 'spokes@example.org', budget: 'other', subject: 'Paceline: confirm: delete Kettenfett RC',
        });
        const tok = confirmOf(srv.mailer, 0);
        assert.equal(srv.store.get(CID).tokens.find(tk => tk.kind === 'confirm').by, TOM);
        assert.ok(srv.store.get(CID), 'still there before the confirmation');

        const done = await post(srv.base, `/t/${tok}`, {}, {cookie});
        assert.equal(done.status, 200);
        assert.match(textOf(await done.text()), /Kettenfett RC is deleted\. The operator can restore it within 7 days\./);
        assert.equal(srv.store.get(CID), null);
        const [row] = rows(srv.server.db, 'SELECT json FROM trash WHERE cid = ?', CID);
        const trashed = JSON.parse(row.json);
        assert.deepEqual(tokenKinds(trashed), ['link/active'], 'no confirmation goes into the trash');
        assert.deepEqual([trashed.log.at(-1).what, trashed.log.at(-1).by], ['club-deleted', TOM]);

        const api = await fetch(`${srv.base}/api/v3/rider/1001?mod=0.3.0&joined=${CID}`);
        assert.equal(api.status, 200);
        assert.deepEqual((await api.json()).circles, [{id: CID, gone: true}]);
        // Lena stays signed in, in no club now
        assert.equal(devicesOf(srv.store).length, 1);
        const manage = await get(srv.base, '/manage', cookie);
        assert.equal(manage.status, 303);
        assert.equal(manage.headers.get('location'), '/');
        assert.ok(textOf(await (await get(srv.base, '/', cookie)).text()).includes('You are in no club yet.'));
        assert.equal((await post(srv.base, '/manage/club', {}, {cookie})).status, 403);
        assert.equal((await get(srv.base, '/account', cookie)).status, 200, 'her account stays hers');
        assert.equal((await post(srv.base, `/t/${tok}`)).status, 404, 'the delete link works once');
        assert.equal(srv.mailer.sent.length, 1);
    } finally {
        await srv.stop();
    }
});


test('delete: the link of someone no longer a Club person of the club is refused (409), the club stays', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        srv.store.createPerson(newPerson({id: TOM, name: 'Tom', email: 'spokes@example.org', now: START, confirmed: true}));
        srv.store.change(CID, c => {
            addMember(c, TOM, {role: 'club'}, START);
        });
        await post(srv.base, '/manage/delete', {}, {cookie});
        const tok = confirmOf(srv.mailer, 0);
        // Lena leaves the club (as Remove of a later task does): her link is dead
        srv.store.change(CID, c => {
            c.members = c.members.filter(m => m.pid !== LENA);
        });
        const before = structuredClone(srv.store.get(CID));
        const res = await post(srv.base, `/t/${tok}`);
        assert.equal(res.status, 409);
        assert.ok(textOf(await res.text()).includes('Nothing was deleted: whoever asked no longer has the Club role in Kettenfett RC.'));
        assert.deepEqual(srv.store.get(CID), before, 'the club stays, nothing changes');
        // a delete token from before captain accounts (no `by`): refused the same way
        let old;
        srv.store.change(CID, c => {
            old = addConfirm(c, {action: 'delete'}, START);
        });
        TOKENS.add(old);
        assert.equal((await post(srv.base, `/t/${old}`)).status, 409);
        assert.ok(srv.store.get(CID));
    } finally {
        await srv.stop();
    }
});


test('delete: a failed trash changes nothing', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        await post(srv.base, '/manage/delete', {}, {cookie});
        const tok = confirmOf(srv.mailer, 0);
        const before = structuredClone(srv.store.get(CID));
        // paceline.db refuses the trash row (a full disk): trash() changes nothing, and the delete
        // takes its first change back
        const undo = refuseWrites(srv.server.db, 'trash', ['INSERT']);
        let res;
        try {
            res = await post(srv.base, `/t/${tok}`, {}, {cookie});
        } finally {
            undo();
        }
        assert.equal(res.status, 500);
        assert.match(textOf(await res.text()), /The club could not be deleted\. Nothing changed; try again later\./);
        assert.equal(res.headers.get('set-cookie'), null, 'the cookie stays');
        assert.deepEqual(srv.store.get(CID), before, 'the club as it was, the confirm link included');
        assert.equal((await get(srv.base, '/manage', cookie)).status, 200);
        assert.equal((await get(srv.base, `/t/${tok}`)).status, 200, 'the confirm link still works');
        assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM trash'), []);
        assert.equal((await post(srv.base, `/t/${tok}`)).status, 200);
        assert.equal(srv.store.get(CID), null);
    } finally {
        await srv.stop();
    }
});


test('expired after 24 h', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie});
        await post(srv.base, '/manage/delete', {}, {cookie});
        await post(srv.base, '/account/email', {email: 'other@example.org'}, {cookie});
        const [change, del, change2] = [0, 1, 2].map(i => confirmOf(srv.mailer, i));
        // the new address's link, 1 h later
        srv.clock.now = START + 3600 * 1000;
        assert.equal((await post(srv.base, `/t/${change2}`)).status, 200);
        const email = confirmOf(srv.mailer, 3);

        srv.clock.now = START + TOKEN_MS;
        assert.equal((await get(srv.base, `/t/${del}`)).status, 200, 'still open at 24 h');
        srv.clock.now = START + TOKEN_MS + 1;
        for (const tok of [change, del]) {
            assert.equal((await get(srv.base, `/t/${tok}`)).status, 404);
            const res = await post(srv.base, `/t/${tok}`);
            assert.equal(res.status, 404);
            assert.match(textOf(await res.text()), /This link is not valid\./);
        }
        srv.clock.now = START + 3600 * 1000 + TOKEN_MS + 1;
        assert.equal((await post(srv.base, `/t/${email}`)).status, 404);
        assert.ok(srv.store.get(CID), 'not deleted');
        assert.equal(srv.store.person(LENA).email, 'captain@example.org');
        assert.equal(srv.mailer.sent.length, 4);
    } finally {
        await srv.stop();
    }
});


test('a refused confirmation mail stores no token', async () => {
    const srv = await setup();
    try {
        const cookie = await activate(srv, seedPending(srv.store, START));
        const before = structuredClone(srv.store.get(CID));
        const lena = structuredClone(srv.store.person(LENA));
        srv.mailer.refuse = true;
        for (const [p, form] of [['/account/email', {email: 'new@example.org'}], ['/manage/delete', {}]]) {
            const res = await post(srv.base, p, form, {cookie});
            assert.deepEqual(flashOf(await followed(srv, res, cookie)),
                {kind: 'err', text: 'No mail was sent: the server cannot send mail right now. Try again later.'}, p);
            assert.deepEqual(srv.store.get(CID), before, p);
            assert.deepEqual(srv.store.person(LENA), lena, p);
        }
        // the current address confirmed, but the mail to the new address is refused: the confirm
        // link stays usable, and no email token was kept
        srv.mailer.refuse = false;
        await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie});
        const confirm = confirmOf(srv.mailer, 0);
        const withConfirm = structuredClone(srv.store.person(LENA));
        srv.mailer.refuse = true;
        const refused = await post(srv.base, `/t/${confirm}`);
        assert.equal(refused.status, 503);
        assert.match(textOf(await refused.text()), /No mail was sent/);
        assert.deepEqual(srv.store.person(LENA), withConfirm);
        srv.mailer.refuse = false;
        assert.equal((await post(srv.base, `/t/${confirm}`)).status, 200, 'works once the mail goes out');
        assert.equal(srv.mailer.sent.at(-1).to, 'new@example.org');
    } finally {
        await srv.stop();
    }
});


// ---- several clubs, one person: __Host-pl_me holds her device, __Host-pl_at the club she works in ----

// Lena's sign-in working in club `cid`.
const at = (tok, cid) => `__Host-pl_me=${tok}; __Host-pl_at=${cid}`;

// Kettenfett RC (CID) and Spokesmen CC (CID2), both started by Lena (startPending), with one device
// of hers on one browser: its token.
async function bothClubs(srv) {
    const first = seedPending(srv.store, START);
    const second = seedPending(srv.store, START, {id: CID2, name: 'Spokesmen CC'});
    const tok = tokenOfCookie(await activate(srv, first));
    assert.equal(startPending(srv, second), LENA);
    assert.equal(devicesOf(srv.store).length, 1, 'one device');
    assert.deepEqual(srv.store.clubsOf(LENA).map(c => c.cid).sort(), [CID, CID2].sort());
    return tok;
}

// The h1 of the team picker: which club /manage shows.
async function clubShown(srv, cookie) {
    const res = await get(srv.base, '/manage', cookie);
    assert.equal(res.status, 200);
    return /<h1>([^<]*)<\/h1>/.exec(await res.text())?.[1];
}

// The sidebar's footer of /manage in a browser that holds `cookie`.
async function footOf(srv, cookie) {
    const res = await get(srv.base, '/manage', cookie);
    assert.equal(res.status, 200);
    const side = /<aside class="side"[\s\S]*?<\/aside>/.exec(await res.text())[0];
    return /<footer class="foot">[\s\S]*?<\/footer>/.exec(side)[0];
}

// The club switches of a footer: [club id, the name as it stands in the page] for each.
const switchesOf = foot => [...foot.matchAll(/<form method="post" action="\/switch"><input type="hidden" name="club" value="([^"]*)"><button type="submit"><svg[^>]*>[\s\S]*?<\/svg>([^<]*)<\/button><\/form>/g)]
    .map(m => [m[1], m[2]]);


test('several clubs: Lena in both; who is asking is the club __Host-pl_at names, the other is in `others`', async () => {
    const srv = await setup();
    try {
        const tok = await bothClubs(srv);
        const ctx = {store: srv.store, now: START};
        assert.deepEqual(principal({headers: {cookie: at(tok, CID)}}, ctx), {
            pid: LENA, circle: CID, scope: 'club', role: 'club', teams: null, hash: tokenHash(tok), others: [CID2],
        });
        assert.deepEqual(principal({headers: {cookie: at(tok, CID2)}}, ctx).others, [CID]);
        // no club chosen: no circle, both in others
        assert.deepEqual(principal({headers: {cookie: `__Host-pl_me=${tok}`}}, ctx),
            {pid: LENA, circle: null, scope: 'club', role: null, teams: null, hash: tokenHash(tok), others: [CID, CID2]});
        // a Team membership: its teams
        srv.store.change(CID2, c => {
            c.teams.spokes = {name: 'Spokes', start: '19:30', races: {}, version: 0, kind: 'weekly'};
            c.members = [{pid: LENA, role: 'team', teams: ['spokes'], at: c.createdAt}];
        });
        assert.deepEqual(principal({headers: {cookie: at(tok, CID2)}}, ctx),
            {pid: LENA, circle: CID2, scope: 'club', role: 'team', teams: ['spokes'], hash: tokenHash(tok), others: [CID]});
        // a dead or malformed token: nobody
        for (const cookie of ['__Host-pl_me=AAAAAAAAAAAAAAAAAAAAAA', '__Host-pl_me=bad', `__Host-pl_club=${tok}`, '']) {
            assert.equal(principal({headers: {cookie}}, ctx), null, cookie);
        }
        assert.equal(await clubShown(srv, at(tok, CID)), 'Kettenfett RC');
        assert.equal(await clubShown(srv, at(tok, CID2)), 'Spokesmen CC');
    } finally {
        await srv.stop();
    }
});


test('several clubs: the captain footer offers the other club and one Log out, with no token in any page', async () => {
    const srv = await setup();
    try {
        const tok = await bothClubs(srv);
        const foot = await footOf(srv, at(tok, CID));
        assert.deepEqual(switchesOf(foot), [[CID2, 'Spokesmen CC']]);
        assert.deepEqual([...foot.matchAll(/action="([^"]*)"/g)].map(m => m[1]), ['/switch', '/manage/logout']);
        assert.match(foot, /<\/svg>Log out<\/button><\/form>/);
        assert.doesNotMatch(foot, /Log out of|logout-all/);
        assert.deepEqual(switchesOf(await footOf(srv, at(tok, CID2))), [[CID, 'Kettenfett RC']]);
        for (const p of ['/manage', '/manage/settings', '/manage/new-team']) {
            const body = await (await get(srv.base, p, at(tok, CID))).text();
            assert.ok(!body.includes(tok), `${p}: no token`);
        }
        // switching: POST /switch sets __Host-pl_at
        const sw = await post(srv.base, '/switch', {club: CID2}, {cookie: at(tok, CID)});
        assert.deepEqual([sw.status, sw.headers.get('location')], [303, '/manage']);
        assert.deepEqual(sw.headers.getSetCookie(), [`__Host-pl_at=${CID2}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`]);
    } finally {
        await srv.stop();
    }
});


test('several clubs: deleting a club leaves her signed in to the other', async () => {
    const srv = await setup();
    try {
        const tok = await bothClubs(srv);
        const cookie = at(tok, CID);
        assert.equal((await post(srv.base, '/manage/delete', {}, {cookie})).status, 303);
        const del = CONFIRM_RE.exec(srv.mailer.sent.at(-1).text)[1];
        TOKENS.add(del);
        const done = await post(srv.base, `/t/${del}`, {}, {cookie});
        assert.equal(done.status, 200);
        assert.deepEqual(done.headers.getSetCookie(), [SIGNED_OUT[1]], 'the deleted club is no longer the one worked in');
        assert.equal(srv.store.get(CID), null);
        assert.equal(devicesOf(srv.store).length, 1, 'her device stays');
        // her only club now opens, with or without the stale __Host-pl_at
        assert.equal(await clubShown(srv, cookie), 'Spokesmen CC');
        assert.equal(await clubShown(srv, `__Host-pl_me=${tok}`), 'Spokesmen CC');
        assert.deepEqual(switchesOf(await footOf(srv, at(tok, CID2))), [], 'no other club to switch to');
    } finally {
        await srv.stop();
    }
});


// A GET with a Cookie header of raw bytes (latin1: one byte per character, 0xA0 as itself), as no
// browser API would send it. {status, location, setCookie}.
async function rawGet(base, p, cookieBytes) {
    const {port} = new URL(base);
    const socket = net.connect(Number(port), '127.0.0.1');
    await new Promise(r => socket.once('connect', r));
    socket.write(Buffer.concat([Buffer.from(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nCookie: `, 'latin1'),
        Buffer.from(cookieBytes, 'latin1'), Buffer.from('\r\n\r\n', 'latin1')]));
    const chunks = [];
    socket.on('data', d => chunks.push(d));
    await new Promise(r => socket.once('close', r));
    const head = Buffer.concat(chunks).toString('latin1').split('\r\n\r\n')[0].split('\r\n');
    const header = name => head.filter(l => l.toLowerCase().startsWith(`${name}:`)).map(l => l.slice(name.length + 1).trim());
    return {status: Number(head[0].split(' ')[1]), location: header('location')[0] ?? null, setCookie: header('set-cookie')};
}


test('the sign-in cookie in raw bytes: U+00A0 is no white space; the name twice is no cookie', async () => {
    const srv = await setup();
    try {
        const a = await bothClubs(srv);
        const b = tokenOfCookie(await activate(srv, seedPending(srv.store, START, {id: 'p2r5t8v1w3', name: 'Rollbahn Racing', email: 'second@example.org'})));
        TOKENS.add(b);
        // the plain cookie, and with space and tab around it: Lena
        for (const bytes of [`__Host-pl_me=${a}; __Host-pl_at=${CID}`, ` \t__Host-pl_me=${a}\t ;__Host-pl_at=${CID}`, `x=1;\t__Host-pl_me = ${a} ;__Host-pl_at=${CID};y=2`]) {
            const res = await rawGet(srv.base, '/manage', bytes);
            assert.equal(res.status, 200, JSON.stringify(bytes));
        }
        // 0xA0 (U+00A0) before or after the value, or around the name: not trimmed, so nobody
        for (const bytes of [`__Host-pl_me=\xa0${a}`, `__Host-pl_me=${a}\xa0`, `\xa0__Host-pl_me=${a}`, `__Host-pl_me\xa0=${a}`]) {
            const res = await rawGet(srv.base, '/manage', bytes);
            assert.equal(res.status, 303, JSON.stringify(bytes));
            assert.equal(res.location, '/');
        }
        // the cookie's name twice, in either order, the same token or not: treated as absent
        for (const bytes of [`__Host-pl_me=${a}; __Host-pl_me=${b}`, `__Host-pl_me=${b}; __Host-pl_me=${a}`,
            `__Host-pl_me=${a}; x=1; __Host-pl_me=${a}`, `__Host-pl_me=${a}; __Host-pl_me=`]) {
            const res = await rawGet(srv.base, '/manage', bytes);
            assert.equal(res.status, 303, bytes);
            assert.equal(res.location, '/');
            assert.deepEqual(res.setCookie, [], 'absent: nothing to clear');
            const home = await rawGet(srv.base, '/', bytes);
            assert.equal(home.status, 200);
        }
        // nobody: the start page itself, naming no club
        const homeText = await (await get(srv.base, '/', `__Host-pl_me=${a}; __Host-pl_me=${b}`)).text();
        assert.match(textOf(homeText), /Sign in or register/);
        assert.doesNotMatch(homeText, /Kettenfett RC|Spokesmen CC|Rollbahn Racing/);
    } finally {
        await srv.stop();
    }
});


// A body that never completes: the server logs the aborted request (with its path).
async function abortedPost(base, p, partial) {
    const {port} = new URL(base);
    const before = captured.length;
    const socket = net.connect(Number(port), '127.0.0.1');
    await new Promise(r => socket.once('connect', r));
    socket.write(`POST ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/x-www-form-urlencoded\r\n` +
        `Content-Length: 1000\r\n\r\n${partial}`);
    await new Promise(r => setTimeout(r, 50));
    socket.destroy();
    for (let i = 0; i < 100 && captured.length === before; i++) {
        await new Promise(r => setTimeout(r, 20));
    }
}


test('no tokens or addresses in logs', async () => {
    const srv = await setup();
    try {
        const tok = seedPending(srv.store, START);
        await abortedPost(srv.base, `/m/${tok}`, 'name=Kettenfett');
        await abortedPost(srv.base, '/signin', 'email=captain%40example.org&x=');
        await activate(srv, tok);
        let confirm;
        srv.store.change(CID, c => {
            confirm = addConfirm(c, {action: 'delete', by: LENA}, START);
        });
        TOKENS.add(confirm);
        await abortedPost(srv.base, `/t/${confirm}`, 'x=');
    } finally {
        await srv.stop();
    }
    assert.ok(captured.some(l => l.includes('POST /m/…')), 'the aborted /m/ request was logged, redacted');
    assert.ok(captured.some(l => l.includes('POST /t/…')), 'the aborted /t/ request was logged, redacted');
    assert.ok(TOKENS.size >= 10, `tokens seen: ${TOKENS.size}`);
    for (const line of captured) {
        for (const tok of TOKENS) {
            assert.ok(!line.includes(tok), `a token in the log: ${line}`);
        }
        assert.ok(!line.includes('@example.org'), `an address in the log: ${line}`);
    }
});


// The public pages share the captain pages' frame (publicPage in ui.mjs): the stylesheet, the skip
// link to main#main, one h1, the footer, no script, and none of the old plain frame.
test('public pages: the app frame, not the plain one', async () => {
    const frame = (body, what) => {
        assert.match(body, /<link rel="stylesheet" href="\/static\/app\.css\?v=[0-9a-f]{12}">/, what);
        assert.match(body, /<body class="public">\n<a class="skip" href="#main">Skip to content<\/a>\n<main class="page (narrow|wide)" id="main">/, what);
        assert.equal(body.match(/<h1[\s>]/g)?.length, 1, `${what}: one h1`);
        assert.match(body, /<footer class="foot">/, what);
        assert.doesNotMatch(body, /class="plain"|<script/i, what);
    };
    const srv = await setup();
    try {
        const seen = [];
        const check = async (what, res, status) => {
            assert.equal(res.status, status, what);
            frame(await res.text(), what);
            seen.push(what);
        };
        await check('start page', await get(srv.base, '/'), 200);
        // /register of before: Sign in
        const reg = await get(srv.base, '/register');
        assert.deepEqual([reg.status, reg.headers.get('location')], [303, '/signin'], '/register');
        await check('sign in', await get(srv.base, '/signin'), 200);
        await check('sign-in sent', await post(srv.base, '/signin', {email: 'nobody@example.org'}), 200);
        // a new address: its code answers with the name page
        const asked = await post(srv.base, '/signin', {email: 'mia@example.org'});
        await asked.text();
        await settle();
        const askPair = asked.headers.getSetCookie().find(l => l.startsWith('__Host-pl_ask=')).split(';')[0];
        const code = /on the page where you asked for the link: (\d{6})/.exec(srv.mailer.sent.at(-1).text)[1];
        TOKENS.add(code);
        await check('create account (mail)', await post(srv.base, '/signin/code', {code}, {cookie: askPair}), 200);
        await check('privacy', await get(srv.base, '/privacy'), 200);
        const badM = await get(srv.base, '/m/AAAAAAAAAAAAAAAAAAAAAA');
        const badMBody = await badM.text();
        assert.ok(textOf(badMBody).includes('This link is no longer valid.'), 'bad /m link: the reason');
        await check('bad /m link', {status: badM.status, text: async () => badMBody}, 404);
        await check('bad /t link', await get(srv.base, '/t/AAAAAAAAAAAAAAAAAAAAAA'), 404);
        const tok1 = seedPending(srv.store, START);
        const cookie = await activate(srv, tok1);
        await check('old link page', await get(srv.base, `/m/${tok1}`), 200);
        await check('old cookie page', await get(srv.base, '/', `__Host-pl_club=${tok1}`), 200);
        // the club picker and "no club yet" of a person signed in: Lena in a second club, with a
        // second device of hers (no club chosen)
        const lena = await activate(srv, seedPending(srv.store, START, {id: 'p2r5t8v1w3', name: 'Rollbahn Racing'}));
        await check('club picker', await get(srv.base, '/', lena), 200);
        await check('no club page', await post(srv.base, '/manage/club', {club: CID, name: 'X', tz: 'UTC'}, {cookie: lena}), 403);
        // a browser with a club open: / goes to it
        const open = at(tokenOfCookie(cookie), CID);
        assert.equal((await get(srv.base, '/', open)).headers.get('location'), '/manage');
        assert.equal((await post(srv.base, '/account/email', {email: 'new@example.org'}, {cookie: open})).status, 303);
        const change = confirmOf(srv.mailer, srv.mailer.sent.findIndex(m => m.kind === 'confirm-email'));
        await check('confirm page', await get(srv.base, `/t/${change}`), 200);
        await check('confirm answer', await post(srv.base, `/t/${change}`), 200);
        assert.equal(seen.length, 13);
    } finally {
        await srv.stop();
    }
    // the Create account page of someone new back from Discord (a fake Discord, no network)
    const discord = {
        authorizeUrl: s => `https://discord.test/a?state=${s}`,
        identify: async () => ({id: '498765432109876543', email: 'mia@example.org', verified: true, name: 'Mia K'}),
    };
    const ways = await startServer({env: ENV, clock: {now: START}, mailer: fakeMailer(), discord});
    try {
        const started = await post(ways.base, '/discord/start', {purpose: 'continue'});
        const state = /state=([A-Za-z0-9_-]{22})$/.exec(started.headers.get('location'))[1];
        TOKENS.add(state);
        const back = await get(ways.base, `/discord/back?code=c1&state=${state}`, `__Host-pl_dc=${state}`);
        assert.equal(back.headers.get('location'), '/signin/new');
        const dc = back.headers.getSetCookie().find(l => l.startsWith('__Host-pl_dc=')).split(';')[0];
        TOKENS.add(dc.split('=')[1]);
        for (const [q, h1] of [['', 'Continue with Discord'], ['?as=new', 'Create account'], ['?as=have', 'Add Discord to your account']]) {
            const what = `create account (Discord) ${q || 'choice'}`;
            const page = await get(ways.base, `/signin/new${q}`, dc);
            assert.equal(page.status, 200, what);
            const body = await page.text();
            frame(body, what);
            assert.ok(body.includes(`<h1>${h1}</h1>`), what);
        }
    } finally {
        await ways.stop();
    }
});


test('start page: what Paceline is, what the server does; one button', async () => {
    const {startServer} = await import('./helpers.mjs');
    const way = host => ({authorizeUrl: s => `https://${host}/a?state=${s}`, identify: async () => {
        throw new Error('not asked');
    }});
    const plain = await startServer();
    const both = await startServer({env: ENV, mailer: fakeMailer(), discord: way('discord.test'), google: way('google.test')});
    try {
        for (const [what, srv] of [['no ways', plain], ['Google and Discord on', both]]) {
            const body = await (await fetch(`${srv.base}/`)).text();
            assert.equal(body.match(/<h1>/g).length, 1, what);
            assert.match(body, /<h1>Paceline<\/h1>/, what);
            const prose = [...body.matchAll(/<p class="prose">([\s\S]*?)<\/p>/g)].map(m => m[1]);
            assert.equal(prose.length, 2, what);
            assert.equal(prose[0], '<a href="https://github.com/mafl2k/paceline" rel="noopener noreferrer">Paceline</a> is a <a href="https://www.sauce.llc/products/sauce4zwift/" rel="noopener noreferrer">Sauce for Zwift</a> mod: '
                + 'a team time trial (TTT) coach that shows each rider their pulls and turns in the race.', what);
            assert.ok(prose[1].includes('<a href="https://zwiftgopher.com/TTT/" rel="noopener noreferrer">ZwiftGopher TTT planner</a>'), prose[1]);
            assert.equal(prose[1], 'This server holds the team plans made with the <a href="https://zwiftgopher.com/TTT/" rel="noopener noreferrer">ZwiftGopher TTT planner</a> and sends them to the mod.', what);
            // one button, Sign in or register, to the Sign in page; the footer's Privacy link
            assert.equal(body.match(/class="btn/g).length, 1, what);
            assert.match(body, /<a class="btn primary block" href="\/signin">(<svg[\s\S]*?<\/svg>)?Sign in or register<\/a>/, what);
            assert.match(body, /<footer class="foot"><a href="\/privacy">Privacy<\/a><a href="\/imprint">Impressum<\/a><\/footer>/, what);
            assert.doesNotMatch(body, /\/google\/start|\/discord\/start|\/register|<script/, what);
        }
    } finally {
        await plain.stop();
        await both.stop();
    }
});


test('imprint: the lines of IMPRINT, the contact under them, linked from every footer', async () => {
    const {startServer} = await import('./helpers.mjs');
    const set = await startServer({env: {...ENV, IMPRINT: 'Kim Example | Musterweg 1 |  | 12345 Beispielstadt | Germany', PRIVACY_CONTACT: 'Kim Example <kim@example.org>'}});
    const none = await startServer({env: {PRIVACY_CONTACT: ''}});
    try {
        const body = await (await fetch(`${set.base}/imprint`)).text();
        assert.equal(body.match(/<h1>/g).length, 1);
        assert.match(body, /<h1>Impressum<\/h1>/);
        assert.ok(body.includes('Legal notice (Impressum) of this Paceline plan server, a free, non-commercial service.'));
        assert.ok(body.includes('<address class="imprint">Kim Example<br>Musterweg 1<br>12345 Beispielstadt<br>Germany</address>'), body);
        assert.ok(body.includes('<p>Contact: Kim Example &lt;kim@example.org&gt;</p>'), body);
        // its own footer leaves itself out
        assert.match(body, /<footer class="foot"><a href="\/">Paceline<\/a><a href="\/privacy">Privacy<\/a><\/footer>/);
        assert.doesNotMatch(body, /<script/);
        // only GET
        const post = await fetch(`${set.base}/imprint`, {method: 'POST', redirect: 'manual'});
        assert.equal(post.status, 405);
        // the privacy page links it
        assert.match(await (await fetch(`${set.base}/privacy`)).text(), /<a href="\/imprint">Impressum<\/a>/);

        const empty = await (await fetch(`${none.base}/imprint`)).text();
        assert.ok(empty.includes('<p>The operator of this server has not given the details here yet.</p>'), empty);
        assert.doesNotMatch(empty, /<address|Contact:/);
    } finally {
        await set.stop();
        await none.stop();
    }
});
