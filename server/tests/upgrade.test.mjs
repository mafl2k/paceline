// The first start after the captain-accounts deploy (Task 4): a data dir at schema 4, as production
// and beta hold it, is converted at start (schema 6: each club's address becomes a person), and the
// club cookie of before (__Host-pl_club) is rewritten once: its first live device token becomes the
// browser's __Host-pl_me (and its club __Host-pl_at), the other devices in it end, and old club links
// alone keep the old-cookie page (Review Focus 3).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import util from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {startServer, fakeMailer, T, club} from './helpers.mjs';
import {migrate, MIGRATIONS} from '../db.mjs';
import {tokenHash} from '../ids.mjs';
import {addDevice} from '../devices.mjs';
import {addLink, openLink} from '../tokens.mjs';


// Everything the server logs during this file; the last test checks it for tokens.
const captured = [];
for (const k of ['log', 'warn', 'error']) {
    console[k] = (...a) => {
        captured.push(util.format(...a));
    };
}
const SECRETS = new Set();

const ENV = {PUBLIC_URL: 'https://ttt-beta.example.org', SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const START = T('2026-12-02T10:00:00.000Z');
const KETTENFETT = 'k7f3q9x2m4';
const JUNIORS = 'q9x2m4k7f3';
const SPOKESMEN = 'p2m8c4t1v9';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const CLEARED = '__Host-pl_club=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
const atLine = cid => `__Host-pl_at=${cid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;


// A club as the server stored it before captain accounts (helpers' club(), with the address).
function oldClub(id, name, email) {
    const c = club({id, name});
    delete c.members;
    delete c.invites;
    delete c.startedBy;
    c.email = email;
    return c;
}


// The server on a data dir at schema 4, seeded through SQL: Kettenfett RC and Kettenfett Juniors of
// captain@example.org, Spokesmen CC of spokes@example.org, each with a device signed in by the same
// browser a day ago, and Kettenfett RC with an active club link (an old link). The plain tokens.
async function setup() {
    const tokens = {};
    const prepare = dataDir => {
        const sql = new DatabaseSync(path.join(dataDir, 'paceline.db'));
        migrate(sql, MIGRATIONS.slice(0, 4));
        const put = sql.prepare('INSERT INTO clubs (cid, json) VALUES (?, ?)');
        for (const [cid, name, email] of [[KETTENFETT, 'Kettenfett RC', 'captain@example.org'], [JUNIORS, 'Kettenfett Juniors', 'captain@example.org'],
            [SPOKESMEN, 'Spokesmen CC', 'spokes@example.org']]) {
            const c = oldClub(cid, name, email);
            tokens[cid] = addDevice(c, {label: 'Chrome on Mac', via: 'mail'}, START - 86400000).token;
            if (cid === KETTENFETT) {
                tokens.link = addLink(c, START - 2 * 86400000);
                openLink(c, tokenHash(tokens.link), START - 2 * 86400000);
            }
            put.run(cid, JSON.stringify(c));
        }
        sql.close();
    };
    const clock = {now: START};
    const mailer = fakeMailer();
    const srv = await startServer({env: ENV, clock, mailer, prepare});
    for (const tok of Object.values(tokens)) {
        SECRETS.add(tok);
    }
    const captain = srv.store.personByAddress('captain@example.org');
    const spokes = srv.store.personByAddress('spokes@example.org');
    if (!captain || !spokes) {
        await srv.stop();
        assert.fail('the start converted the clubs');
    }
    return {...srv, clock, mailer, tokens, captain: captain.id, spokes: spokes.id};
}


const get = (base, p, {cookie} = {}) => fetch(base + p, {
    redirect: 'manual', headers: {'user-agent': MAC_CHROME, ...(cookie ? {cookie} : {})},
});

const setCookie = (res, name) => res.headers.getSetCookie().find(l => l.startsWith(`${name}=`));
const textOf = s => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');

// The hashes of a person's devices, sorted.
const deviceHashes = (store, pid) => store.person(pid).tokens.filter(tk => tk.kind === 'device').map(tk => tk.hash).sort();

// The __Host-pl_me token an answer sets.
function meOfAnswer(res) {
    const line = setCookie(res, '__Host-pl_me');
    assert.ok(line, 'a __Host-pl_me cookie');
    const m = ME_RE.exec(line);
    assert.ok(m, line);
    return m[1];
}


test('GET /manage with __Host-pl_club=<Kettenfett token>.<Juniors token>: 200; __Host-pl_me is the first token, __Host-pl_at Kettenfett RC, __Host-pl_club cleared; the person\'s second device of that browser is ended', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain, spokes} = srv;
        assert.deepEqual(deviceHashes(store, captain), [tokenHash(tokens[KETTENFETT]), tokenHash(tokens[JUNIORS])].sort(), 'both devices moved to the person');
        const res = await get(srv.base, '/manage', {cookie: `__Host-pl_club=${tokens[KETTENFETT]}.${tokens[JUNIORS]}`});
        assert.equal(res.status, 200);
        assert.equal(/<h1>([^<]*)<\/h1>/.exec(await res.text())?.[1], 'Kettenfett RC');
        assert.equal(meOfAnswer(res), tokens[KETTENFETT]);
        assert.equal(setCookie(res, '__Host-pl_at'), atLine(KETTENFETT));
        assert.equal(setCookie(res, '__Host-pl_club'), CLEARED);
        assert.deepEqual(deviceHashes(store, captain), [tokenHash(tokens[KETTENFETT])], 'the Juniors device of this browser ended');
        assert.equal(store.person(captain).idleFrom, new Date(START).toISOString());
        assert.deepEqual(deviceHashes(store, spokes), [tokenHash(tokens[SPOKESMEN])], 'Spokesmen CC\'s person is untouched');
        // the new cookies alone open the club; the old one is not needed again
        const again = await get(srv.base, '/manage', {cookie: `__Host-pl_me=${tokens[KETTENFETT]}; __Host-pl_at=${KETTENFETT}`});
        assert.equal(again.status, 200);
        assert.equal(setCookie(again, '__Host-pl_club'), undefined);
    } finally {
        await srv.stop();
    }
});


test('a cookie with the Spokesmen token first and Kettenfett\'s second: that person is kept, the Kettenfett device ends', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain, spokes} = srv;
        const res = await get(srv.base, '/manage', {cookie: `__Host-pl_club=${tokens[SPOKESMEN]}.${tokens[KETTENFETT]}`});
        assert.equal(res.status, 200);
        assert.equal(/<h1>([^<]*)<\/h1>/.exec(await res.text())?.[1], 'Spokesmen CC');
        assert.equal(meOfAnswer(res), tokens[SPOKESMEN]);
        assert.equal(setCookie(res, '__Host-pl_at'), atLine(SPOKESMEN));
        assert.equal(setCookie(res, '__Host-pl_club'), CLEARED);
        assert.deepEqual(deviceHashes(store, spokes), [tokenHash(tokens[SPOKESMEN])]);
        assert.deepEqual(deviceHashes(store, captain), [tokenHash(tokens[JUNIORS])], 'the Kettenfett device ended; the other is not in the cookie');
        // the ended token opens nothing any more
        const dead = await get(srv.base, '/manage', {cookie: `__Host-pl_me=${tokens[KETTENFETT]}`});
        assert.equal(dead.status, 303);
        assert.equal(dead.headers.get('location'), '/');
    } finally {
        await srv.stop();
    }
});


test('Review Focus 3: a live __Host-pl_me and a stale __Host-pl_club: the club cookie is cleared, nothing ended', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain, spokes} = srv;
        const before = [deviceHashes(store, captain), deviceHashes(store, spokes)];
        // signed in with the Juniors device; the old cookie still holds Kettenfett's and Spokesmen's devices
        const res = await get(srv.base, '/', {cookie: `__Host-pl_me=${tokens[JUNIORS]}; __Host-pl_club=${tokens[KETTENFETT]}.${tokens[SPOKESMEN]}`});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.match(textOf(body), /Your clubs/, 'the club picker of the person signed in');
        assert.equal(setCookie(res, '__Host-pl_club'), CLEARED);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'the sign-in stays as it is');
        assert.equal(setCookie(res, '__Host-pl_at'), undefined);
        assert.deepEqual([deviceHashes(store, captain), deviceHashes(store, spokes)], before, 'no device ended');
        assert.equal(store.person(captain).idleFrom, null);
    } finally {
        await srv.stop();
    }
});


test('Review Focus 3: a cookie of old link tokens only gets the old-cookie page at / as before, and the link\'s club is named', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain} = srv;
        const before = deviceHashes(store, captain);
        const res = await get(srv.base, '/', {cookie: `__Host-pl_club=${tokens.link}`});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.match(textOf(body), /Kettenfett RC/);
        assert.ok(body.includes(`<form method="post" action="/m/${tokens.link}"><button class="btn primary block" type="submit">Send a sign-in mail to c…@example.org</button></form>`), body);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        assert.equal(setCookie(res, '__Host-pl_club'), CLEARED, 'cleared by the old-cookie page, as before');
        assert.deepEqual(deviceHashes(store, captain), before);
        // at the gate the link cookie stays for the start page, as before
        const gate = await get(srv.base, '/manage', {cookie: `__Host-pl_club=${tokens.link}`});
        assert.equal(gate.status, 303);
        assert.equal(gate.headers.get('location'), '/');
        assert.equal(setCookie(gate, '__Host-pl_club'), undefined);
    } finally {
        await srv.stop();
    }
});


test('Review Focus 3: a cookie <link>.<device> opens the device\'s person; no old-cookie page', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain} = srv;
        const res = await get(srv.base, '/', {cookie: `__Host-pl_club=${tokens.link}.${tokens[JUNIORS]}`});
        assert.equal(res.status, 303, 'not the old-cookie page');
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(meOfAnswer(res), tokens[JUNIORS]);
        assert.equal(setCookie(res, '__Host-pl_at'), atLine(JUNIORS));
        assert.equal(setCookie(res, '__Host-pl_club'), CLEARED);
        assert.deepEqual(deviceHashes(store, captain), [tokenHash(tokens[KETTENFETT]), tokenHash(tokens[JUNIORS])].sort(), 'a link ends nothing');
    } finally {
        await srv.stop();
    }
});


test('GET / after the rewrite, the person in two clubs, goes to /manage of the club the browser was working in', async () => {
    const srv = await setup();
    try {
        const {tokens, store, captain} = srv;
        assert.deepEqual(store.clubsOf(captain).map(c => c.cid).sort(), [KETTENFETT, JUNIORS].sort());
        const res = await get(srv.base, '/', {cookie: `__Host-pl_club=${tokens[JUNIORS]}.${tokens[KETTENFETT]}`});
        assert.equal(res.status, 303, 'no club picker');
        assert.equal(res.headers.get('location'), '/manage');
        const me = meOfAnswer(res);
        assert.equal(me, tokens[JUNIORS]);
        assert.equal(setCookie(res, '__Host-pl_at'), atLine(JUNIORS));
        const page = await get(srv.base, '/manage', {cookie: `__Host-pl_me=${me}; __Host-pl_at=${JUNIORS}`});
        assert.equal(page.status, 200);
        assert.equal(/<h1>([^<]*)<\/h1>/.exec(await page.text())?.[1], 'Kettenfett Juniors');
    } finally {
        await srv.stop();
    }
});


test('the log never holds a token', () => {
    assert.ok(SECRETS.size > 0);
    const all = captured.join('\n');
    for (const s of SECRETS) {
        assert.ok(!all.includes(s), 'a token in the log');
    }
});
