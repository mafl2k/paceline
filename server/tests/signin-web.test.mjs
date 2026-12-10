// Sign in by mail (device sign-in, Task 3; captain accounts, Task 3; register-simple): the Sign in
// page, the neutral answer with the code field (the same for every address), the sign-in mail's link
// (/s/<token>: a GET only shows the button) and code, the name page of a new address (Create
// account, once), the person of one address (any case), one person per browser, the 11th device, a
// full person, the same-origin check and the wrong-code limiter; the start page of a signed-in person
// (its club, the club picker, no club yet), /switch, Log out; the hard cut (Task 4 of device
// sign-in): old club links and old cookies lead to a sign-in mail to the club's first Club person; a
// person never confirmed that only pending clubs list is treated as new; devices renew once a day on
// a GET and end after 30 days unused.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import util from 'node:util';
import {startServer, fakeMailer, T, club as activeClub, clubJson, personJson, changes, refuseWrites} from './helpers.mjs';
import {tokenHash} from '../ids.mjs';
import {addLink, openLink} from '../tokens.mjs';
import {addDevice, DEVICE_MS} from '../devices.mjs';
import {ASK_COOKIE, NAME_MS, SIGNIN_MS} from '../signin.mjs';
import {newPerson, MAX_PERSON_BYTES} from '../people.mjs';
import {newClub} from '../club.mjs';
import {addMember} from '../members.mjs';


// Everything the server logs during this file; the last test checks it for tokens, codes and addresses.
const captured = [];
for (const k of ['log', 'warn', 'error']) {
    console[k] = (...a) => {
        captured.push(util.format(...a));
    };
}
// every plain token and code a test sees
const SECRETS = new Set();

const ENV = {PUBLIC_URL: 'https://ttt-beta.example.org', SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const START = T('2026-11-29T10:00:00.000Z');
const CID = 'k7f3q9x2m4';
const CID2 = 'p2m8c4t1v9';
const CID3 = 'q9x2m4k7f3';
const LENA = 'n3c4b7p2q9';
const TOM = 't5m8r2k4w6';
const ADDRESS = 'captain@example.org';
const SIGNIN_LINK_RE = /https:\/\/ttt-beta\.example\.org\/s\/([A-Za-z0-9_-]{22})/;
const CODE_RE = /on the page where you asked for the link: (\d{6})/;
const ASK_RE = /^__Host-pl_ask=[A-Za-z0-9_-]{22}; HttpOnly; Secure; SameSite=Lax; Path=\/$/;
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WRONG = 'That code is wrong or has expired';
const DEAD = 'Too many wrong codes. Ask for a new mail.';
const FULL = 'This account is full';
const NEUTRAL = 'A mail is on its way to that address. Open its link, or type its code below.';
const SENT_TEXT = 'A mail is on its way to that address. Open its link, or type its code below.';
const PROOF_RE = /<input type="hidden" name="proof" value="([A-Za-z0-9_-]{22})">/;
const EXPIRED = 'This page has expired. Start again.';
const SIGNED_OUT = ['__Host-pl_me=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0', '__Host-pl_at=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'];
const iso = ms => new Date(ms).toISOString();


async function setup({refuse = false} = {}) {
    const clock = {now: START};
    const mailer = fakeMailer({refuse});
    const srv = await startServer({env: ENV, clock, mailer});
    return {...srv, clock, mailer};
}


// A person (confirmed unless said), stored when it is not there yet; its pid.
function seedPerson(store, {pid = LENA, name = 'Lena', email = ADDRESS, confirmed = true} = {}) {
    if (store.person(pid) === null) {
        store.createPerson(newPerson({id: pid, name, email, now: START - 30 * 86400000, confirmed}));
    }
    return pid;
}


// An active club (helpers' club(), without the address of before) with `pid` as its Club person
// (`role` 'team' with `teams`: a Team person), stored with that person (seedPerson's defaults).
function seed(store, {id = CID, name = 'Kettenfett RC', createdAt = '2026-11-01T10:00:00.000Z', pid = LENA, person = {}, role = 'club', teams = []} = {}) {
    seedPerson(store, {pid, ...person});
    const c = activeClub({id, name, createdAt});
    delete c.email;
    delete c.discord;
    c.startedBy = pid;
    c.members = [{pid, role, teams, at: createdAt}];
    store.create(c);
}


const settle = () => new Promise(r => setImmediate(r));

const textOf = s => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');

const get = (base, p, {cookie, ua = MAC_CHROME} = {}) => fetch(base + p, {
    redirect: 'manual', headers: {'user-agent': ua, ...(cookie ? {cookie} : {})},
});

const post = (base, p, form = {}, {cookie, site, xff, ua = MAC_CHROME} = {}) => fetch(base + p, {
    method: 'POST', redirect: 'manual',
    headers: {
        'content-type': 'application/x-www-form-urlencoded', 'user-agent': ua,
        ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {}), ...(xff ? {'x-forwarded-for': xff} : {}),
    },
    body: new URLSearchParams(form).toString(),
});

// The Set-Cookie line of cookie `name` in an answer, or undefined.
const setCookie = (res, name) => res.headers.getSetCookie().find(l => l.startsWith(`${name}=`));

// The __Host-pl_me an answer sets (30 days), as a Cookie header pair, and its token.
function meCookieOf(res) {
    const line = setCookie(res, '__Host-pl_me');
    assert.ok(line, 'a __Host-pl_me cookie');
    const m = ME_RE.exec(line);
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return {pair: line.split(';')[0], token: m[1]};
}

// POST /signin for `email`; then the lookup after the answer runs. The ask cookie pair (the one
// sent, or the new one the answer set), the answer and its body.
async function ask(srv, email, {ask: askPair, xff} = {}) {
    const res = await post(srv.base, '/signin', {email}, {cookie: askPair, xff});
    const body = await res.text();
    const line = setCookie(res, ASK_COOKIE);
    await settle();
    return {res, body, ask: line ? line.split(';')[0] : askPair};
}

// The link token and code of the last mail.
function lastMail(mailer) {
    const m = mailer.sent.at(-1);
    const link = SIGNIN_LINK_RE.exec(m.text)?.[1];
    const code = CODE_RE.exec(m.text)?.[1];
    assert.ok(link && code, m.text);
    SECRETS.add(link);
    SECRETS.add(code);
    return {link, code};
}

// A 6-digit code that is not `code`.
const otherCode = code => String((Number(code) + 1) % 1e6).padStart(6, '0');

// A person's devices.
const devicesOf = (store, pid = LENA) => store.person(pid).tokens.filter(tk => tk.kind === 'device');

async function clubShown(srv, cookie) {
    const res = await get(srv.base, '/manage', {cookie});
    assert.equal(res.status, 200);
    return /<h1>([^<]*)<\/h1>/.exec(await res.text())?.[1];
}

// A device of person `pid` signed in at `at` (usedAt = at): its plain token.
function seedDevice(store, pid = LENA, at = START) {
    let tok;
    store.changePerson(pid, p => {
        tok = addDevice(p, {label: 'Chrome on Mac', via: 'mail'}, at).token;
    });
    SECRETS.add(tok);
    return tok;
}

// A club with an active link, as /m/ left it before the hard cut: that link's token (an old link).
function seedLinkCookie(store, cid) {
    let tok;
    store.change(cid, c => {
        tok = addLink(c, START);
        openLink(c, tokenHash(tok), START);
    });
    SECRETS.add(tok);
    return tok;
}

const deviceOf = (store, tok, pid = LENA) => devicesOf(store, pid).find(d => d.hash === tokenHash(tok));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DAY = 24 * 3600 * 1000;

// A sign-in of Lena (or `email`'s person) by mail link from the browser with `cookie` (a Cookie
// header, or none): the new __Host-pl_me pair and token.
async function signInByLink(srv, {cookie, ua = MAC_CHROME, xff, email = ADDRESS} = {}) {
    await ask(srv, email, {xff});
    const {link} = lastMail(srv.mailer);
    const res = await post(srv.base, `/s/${link}`, {}, {cookie, ua});
    assert.equal(res.status, 303);
    return meCookieOf(res);
}


test('GET /signin: the Sign in page with the address field; the start page\'s one button, Sign in or register, leads here', async () => {
    const srv = await setup();
    try {
        const res = await get(srv.base, '/signin');
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.match(body, /<h1>Sign in<\/h1>/);
        assert.ok(textOf(body).includes('Enter your e-mail address. We mail it a link and a code: they sign you in, or make your account if you have none yet.'), textOf(body));
        assert.match(body, /<form class="stack" method="post" action="\/signin">[\s\S]*<input type="email" name="email"[^>]* required[^>]*>[\s\S]*<\/form>/);
        assert.match(body, /<button class="btn primary block" type="submit">(<svg[\s\S]*?<\/svg>)?Continue<\/button>/);
        assert.doesNotMatch(body, /Send a sign-in mail/);
        assert.doesNotMatch(body, /<script/i);
        assert.equal(res.headers.get('set-cookie'), null, 'a GET sets nothing');
        // the start page's one button: Sign in or register, to this page
        const home = await (await get(srv.base, '/')).text();
        assert.deepEqual([...home.matchAll(/<a class="btn[^"]*" href="([^"]+)">(?:<svg[\s\S]*?<\/svg>)?([^<>]+)<\/a>/g)].map(m => [m[1], m[2]]),
            [['/signin', 'Sign in or register']]);
        assert.doesNotMatch(home, /href="\/lost"/, 'no Lost link button since the hard cut');
        assert.equal((await fetch(`${srv.base}/signin`, {method: 'PUT'})).status, 405);
        assert.equal((await get(srv.base, '/signin/code')).status, 405);
    } finally {
        await srv.stop();
    }
});


test('POST /signin: every address gets the same answer and a mail; Lena\'s the sign-in, a new address the same kind from the \'new\' budget', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const known = await ask(srv, 'captain@example.org ');
        assert.equal(known.res.status, 200);
        assert.match(setCookie(known.res, ASK_COOKIE), ASK_RE);
        assert.ok(textOf(known.body).includes(SENT_TEXT), textOf(known.body));
        assert.match(known.body, /<form class="stack" method="post" action="\/signin\/code">[\s\S]*<input type="text" name="code"[^>]*autocomplete="one-time-code"[^>]*>[\s\S]*<\/form>/);
        assert.doesNotMatch(known.body, /captain|mia|example\.org|Kettenfett|Lena/i, 'the answer names neither address nor club nor person');
        lastMail(srv.mailer);
        assert.equal(srv.server.web.signins.size(), 1);
        // nothing stored: the request lives in memory only
        assert.deepEqual(srv.store.person(LENA).tokens, []);
        assert.deepEqual(srv.store.get(CID).tokens, []);

        const fresh = await ask(srv, 'Mia@Example.org');
        assert.equal(fresh.res.status, 200);
        assert.match(setCookie(fresh.res, ASK_COOKIE), ASK_RE);
        assert.equal(fresh.body, known.body, 'byte for byte the same');
        assert.notEqual(fresh.ask, known.ask, 'each browser its own ask cookie');
        lastMail(srv.mailer);
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget, m.subject]), [
            ['sign-in', 'captain@example.org', 'signin', 'Your Paceline sign-in'],
            ['sign-in', 'Mia@example.org', 'new', 'Your Paceline sign-in'],
        ]);
        for (const m of srv.mailer.sent) {
            assert.match(m.text, /^Someone asked to sign in to Paceline with this address\./);
            assert.doesNotMatch(m.text, /Kettenfett/, 'the mail names no club');
            assert.match(m.text, /If you did not ask for this, ignore it: nothing changes\./);
        }
        assert.equal(srv.server.web.signins.size(), 2, 'a request for the new address too');
        assert.equal(srv.store.personByAddress('mia@example.org'), null, 'no person yet');

        // not an address: the same bytes, no mail
        const nope = await ask(srv, 'nope', {xff: '203.0.113.21'});
        assert.equal(nope.body, known.body);
        assert.equal(srv.mailer.sent.length, 2, 'no mail for something that is no address');

        // an internationalized domain is mailed in its ASCII form
        await ask(srv, 'mia@bücher.de', {xff: '203.0.113.22'});
        assert.equal(srv.mailer.sent.length, 3);
        assert.deepEqual([srv.mailer.sent[2].to, srv.mailer.sent[2].budget], ['mia@xn--bcher-kva.de', 'new']);
        lastMail(srv.mailer);

        // a browser that has an ask cookie keeps it
        const again = await ask(srv, ADDRESS, {ask: known.ask, xff: '203.0.113.23'});
        assert.equal(setCookie(again.res, ASK_COOKIE), undefined);
        assert.equal(again.body, known.body);
        assert.equal(srv.mailer.sent.length, 4);
        lastMail(srv.mailer);
    } finally {
        await srv.stop();
    }
});


// The proof on a name page (a 200 answer to the code's or the link's POST), kept as a secret.
function proofOf(body) {
    const proof = PROOF_RE.exec(body)?.[1];
    assert.ok(proof, body);
    SECRETS.add(proof);
    return proof;
}

// Asks for `email` from a new page and types the mail's code there: the answer and its body.
async function codeFor(srv, email, {xff, cookie} = {}) {
    const asked = await ask(srv, email, {xff});
    const {code} = lastMail(srv.mailer);
    const res = await post(srv.base, '/signin/code', {code}, {cookie: [asked.ask, cookie].filter(Boolean).join('; '), xff});
    return {res, body: await res.text(), ask: asked.ask};
}


test('a new address: the code gives the name page; Create account makes the account confirmed and signs in; then the no-club page', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const n = srv.store.people().length;
        const page = await codeFor(srv, 'Mia@Example.org');
        assert.equal(page.res.status, 200);
        assert.equal(setCookie(page.res, '__Host-pl_me'), undefined, 'nobody signed in yet');
        assert.match(page.body, /<h1>Create account<\/h1>/);
        assert.ok(page.body.includes('<form class="stack" method="post" action="/signin/name">'), page.body);
        const proof = proofOf(page.body);
        assert.ok(textOf(page.body).includes('Mia@example.org'), 'the address as typed (the domain in its ASCII form)');
        assert.ok(textOf(page.body).includes('This address has no Paceline account yet. Give your name and the account is made, with this browser signed in.'));
        assert.match(page.body, /<input type="text" name="name"[^>]*maxlength="60"[^>]*>/);
        assert.match(page.body, /<button class="btn primary block" type="submit">(<svg[\s\S]*?<\/svg>)?Create account<\/button>/);
        assert.doesNotMatch(page.body, /<script/i);
        assert.equal(srv.store.people().length, n, 'no person stored yet');

        const made = await post(srv.base, '/signin/name', {proof, name: '  Mia  '});
        assert.equal(made.status, 303);
        assert.equal(made.headers.get('location'), '/manage');
        const {pair} = meCookieOf(made);
        assert.equal(srv.store.people().length, n + 1);
        const mia = srv.store.personByAddress('mia@example.org');
        assert.deepEqual({name: mia.name, email: mia.email, confirmedAt: mia.confirmedAt}, {name: 'Mia', email: 'Mia@example.org', confirmedAt: iso(START)});
        assert.deepEqual(devicesOf(srv.store, mia.id).map(d => d.via), ['mail']);
        assert.equal(mia.log.at(-1).what, 'device-signin');
        const home = await get(srv.base, '/', {cookie: pair});
        assert.equal(home.status, 200);
        assert.ok(textOf(await home.text()).includes('You are in no club yet.'));

        // the same by the mail's link
        await ask(srv, 'tom@example.org', {xff: '203.0.113.31'});
        const {link} = lastMail(srv.mailer);
        const byLink = await post(srv.base, `/s/${link}`);
        assert.equal(byLink.status, 200);
        const body = await byLink.text();
        assert.match(body, /<h1>Create account<\/h1>/);
        assert.ok(textOf(body).includes('tom@example.org'));
        const tomProof = proofOf(body);
        const tom = await post(srv.base, '/signin/name', {proof: tomProof, name: 'Tom'});
        assert.equal(tom.status, 303);
        meCookieOf(tom);
        assert.equal(srv.store.personByAddress('tom@example.org').name, 'Tom');
        assert.equal(srv.store.people().length, n + 2);
        // the name page answers POST only
        const g = await get(srv.base, '/signin/name');
        assert.equal(g.status, 405);
        assert.equal(g.headers.get('allow'), 'POST');
    } finally {
        await srv.stop();
    }
});


test('Review Focus 1: the name page twice, a bad name, too late', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const n = srv.store.people().length;
        const page = await codeFor(srv, 'mia@example.org');
        const proof = proofOf(page.body);
        for (const name of [' ', 'M'.repeat(61)]) {
            const bad = await post(srv.base, '/signin/name', {proof, name});
            assert.equal(bad.status, 400, JSON.stringify(name));
            const body = await bad.text();
            assert.ok(textOf(body).includes('Your name: 1 to 60 characters.'), textOf(body));
            assert.equal(PROOF_RE.exec(body)?.[1], proof, 'the same proof still in the page');
            assert.equal(setCookie(bad, '__Host-pl_me'), undefined);
            assert.equal(srv.store.people().length, n, 'nothing stored');
        }
        const good = await post(srv.base, '/signin/name', {proof, name: 'Mia'});
        assert.equal(good.status, 303);
        meCookieOf(good);
        // the back button: the same proof again
        const twice = await post(srv.base, '/signin/name', {proof, name: 'Mia'});
        assert.equal(twice.status, 400);
        const twiceBody = await twice.text();
        assert.ok(textOf(twiceBody).includes(EXPIRED), textOf(twiceBody));
        assert.ok(twiceBody.includes('<form class="stack" method="post" action="/signin">'), 'the Sign in form');
        assert.equal(setCookie(twice, '__Host-pl_me'), undefined);
        assert.equal(srv.store.people().length, n + 1, 'exactly one account');

        // too late: 15 minutes after the proof
        const late = await codeFor(srv, 'tom@example.org', {xff: '203.0.113.32'});
        const lateProof = proofOf(late.body);
        srv.clock.now = START + NAME_MS;
        const gone = await post(srv.base, '/signin/name', {proof: lateProof, name: 'Tom'});
        assert.equal(gone.status, 400);
        assert.ok(textOf(await gone.text()).includes(EXPIRED));
        assert.equal(srv.store.personByAddress('tom@example.org'), null, 'no person');
        // a made-up proof and none at all: the same
        for (const form of [{proof: 'AbCdEfGhIjKlMnOpQrStUv', name: 'Tom'}, {name: 'Tom'}]) {
            const r = await post(srv.base, '/signin/name', form);
            assert.equal(r.status, 400);
            assert.ok(textOf(await r.text()).includes(EXPIRED));
        }
        assert.equal(srv.store.people().length, n + 1);
        // cross-site: 403, nothing
        const cross = await post(srv.base, '/signin/name', {proof: lateProof, name: 'Tom'}, {site: 'cross-site'});
        assert.equal(cross.status, 403);
    } finally {
        await srv.stop();
    }
});


test('the name page: paceline.db refusing the person row is an internal error (500) that keeps the proof; sent again, the account is made', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const n = srv.store.people().length;
        const page = await codeFor(srv, 'mia@example.org');
        const proof = proofOf(page.body);
        const undo = refuseWrites(srv.server.db, 'people', ['INSERT']);
        let refused;
        try {
            refused = await post(srv.base, '/signin/name', {proof, name: 'Mia'});
        } finally {
            undo();
        }
        assert.equal(refused.status, 500);
        await refused.text();
        assert.equal(setCookie(refused, '__Host-pl_me'), undefined, 'nobody signed in');
        assert.equal(srv.store.people().length, n, 'nothing stored');
        assert.equal(srv.store.personByAddress('mia@example.org'), null);
        // the page sent again once the database takes it
        const again = await post(srv.base, '/signin/name', {proof, name: 'Mia'});
        assert.equal(again.status, 303);
        assert.equal(again.headers.get('location'), '/manage');
        meCookieOf(again);
        assert.equal(srv.store.personByAddress('mia@example.org').name, 'Mia');
        assert.equal(srv.store.people().length, n + 1);
        // and now it is used up
        const twice = await post(srv.base, '/signin/name', {proof, name: 'Mia'});
        assert.equal(twice.status, 400);
        assert.ok(textOf(await twice.text()).includes(EXPIRED));
        assert.equal(srv.store.people().length, n + 1, 'exactly one account');
    } finally {
        await srv.stop();
    }
});


test('Review Focus 5: the name page in a browser signed in as Lena', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const lena = await signInByLink(srv);
        const before = structuredClone(srv.store.person(LENA));
        assert.ok(deviceOf(srv.store, lena.token), 'Lena signed in on this browser');
        const page = await codeFor(srv, 'mia@example.org', {cookie: lena.pair, xff: '203.0.113.33'});
        const proof = proofOf(page.body);
        const made = await post(srv.base, '/signin/name', {proof, name: 'Mia'}, {cookie: lena.pair});
        assert.equal(made.status, 303);
        const mia = meCookieOf(made);
        const miaPid = srv.store.personByAddress('mia@example.org').id;
        assert.ok(deviceOf(srv.store, mia.token, miaPid), 'Mia signed in');
        assert.equal(deviceOf(srv.store, lena.token), undefined, 'Lena\'s device of this browser is gone');
        assert.equal(srv.store.person(LENA).tokens.some(tk => tk.hash === tokenHash(lena.token)), false);
        const after = srv.store.person(LENA);
        const rest = ({tokens, idleFrom, ...x}) => x;
        assert.deepEqual(rest(after), rest(before), 'nothing else of Lena changes');
        assert.equal(after.idleFrom, iso(START));
    } finally {
        await srv.stop();
    }
});


test('Review Focus 4: Captain@Example.org typed finds Lena; the mail goes to her stored spelling', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'Tom.Spokes@Example.org'}});
        await ask(srv, 'Captain@Example.org');
        assert.equal(srv.mailer.sent.length, 1);
        assert.equal(srv.mailer.sent[0].to, 'captain@example.org', 'Lena\'s stored spelling');
        const {link} = lastMail(srv.mailer);
        const res = await post(srv.base, `/s/${link}`);
        assert.equal(res.status, 303);
        meCookieOf(res);
        assert.equal(devicesOf(srv.store).length, 1, 'Lena signed in');
        // and the other way round: a stored spelling with capitals, typed in lower case
        await ask(srv, 'tom.spokes@example.org');
        assert.equal(srv.mailer.sent.length, 2);
        assert.equal(srv.mailer.sent[1].to, 'Tom.Spokes@Example.org', 'never lower-cased');
        const tom = lastMail(srv.mailer);
        const r2 = await post(srv.base, `/s/${tom.link}`);
        assert.equal(r2.status, 303);
        meCookieOf(r2);
        assert.equal(devicesOf(srv.store, TOM).length, 1);
        assert.equal(srv.store.person(TOM).email, 'Tom.Spokes@Example.org');
    } finally {
        await srv.stop();
    }
});


test('POST /signin: over the per-client limit the same answer, no mail; a refused mail leaves no request', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const first = await ask(srv, ADDRESS, {xff: '203.0.113.7'});
        lastMail(srv.mailer);
        for (let i = 2; i <= 6; i++) {
            srv.clock.now += 1000;
            const r = await ask(srv, ADDRESS, {xff: '203.0.113.7', ask: first.ask});
            assert.equal(r.res.status, 200);
            assert.equal(r.body, first.body, `answer ${i}`);
            if (i <= 5) {
                lastMail(srv.mailer);
            }
        }
        assert.equal(srv.mailer.sent.length, 5, 'the 6th POST from that client mails nothing');
        // an empty or missing address: the same answer, nothing looked up
        const empty = await ask(srv, '', {xff: '203.0.113.8'});
        assert.equal(empty.body, first.body);
        assert.equal(srv.mailer.sent.length, 5);

        srv.mailer.refuse = true;
        const before = srv.server.web.signins.size();
        const refused = await ask(srv, ADDRESS, {xff: '203.0.113.9'});
        assert.equal(refused.body, first.body);
        assert.equal(srv.server.web.signins.size(), before, 'a refused mail drops its request again');
    } finally {
        await srv.stop();
    }
});


test('POST /s/<link> signs this browser in as Lena: __Host-pl_me is a new device token (Max-Age=2592000), 303 /manage, Lena\'s log has device-signin with the label', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        await ask(srv, ADDRESS);
        const {link} = lastMail(srv.mailer);
        const row = personJson(srv.server.db, LENA);
        const club = clubJson(srv.server.db, CID);

        for (const method of ['GET', 'HEAD']) {
            const res = await fetch(`${srv.base}/s/${link}`, {method, redirect: 'manual'});
            assert.equal(res.status, 200, method);
            assert.equal(res.headers.get('set-cookie'), null, method);
        }
        const page = await (await get(srv.base, `/s/${link}`)).text();
        assert.match(page, new RegExp(`<form method="post" action="/s/${link}"><button class="btn primary block" type="submit">Sign in this device</button></form>`));
        assert.doesNotMatch(page, /<script/i);
        assert.equal(personJson(srv.server.db, LENA), row, 'the GET changed nothing');
        assert.equal(srv.server.web.signins.size(), 1);

        srv.clock.now = START + 60000;
        const res = await post(srv.base, `/s/${link}`);
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        const {pair, token} = meCookieOf(res);
        const lena = srv.store.person(LENA);
        const [d] = devicesOf(srv.store);
        assert.equal(devicesOf(srv.store).length, 1);
        assert.equal(d.hash, tokenHash(token), 'the cookie holds the device token');
        assert.deepEqual({label: d.label, via: d.via}, {label: 'Chrome on Mac', via: 'mail'});
        assert.deepEqual(lena.log.at(-1), {at: iso(START + 60000), what: 'device-signin', label: 'Chrome on Mac', by: LENA});
        assert.equal(lena.usedAt, iso(START + 60000));
        assert.doesNotMatch(JSON.stringify(lena.log), /@/, 'no address in the log');
        assert.equal(clubJson(srv.server.db, CID), club, 'the club is not touched: devices are the person\'s');
        assert.equal(await clubShown(srv, pair), 'Kettenfett RC', 'her only club opens without __Host-pl_at');
        // the start page goes on to the club
        const home = await get(srv.base, '/', {cookie: pair});
        assert.equal(home.status, 303);
        assert.equal(home.headers.get('location'), '/manage');

        // used once: the link and its code are gone
        const second = await post(srv.base, `/s/${link}`);
        assert.equal(second.status, 404);
        assert.equal(setCookie(second, '__Host-pl_me'), undefined);
        assert.match(await second.text(), /action="\/signin"/, 'the Sign in page');
        assert.equal((await get(srv.base, `/s/${link}`)).status, 404);
        assert.equal(devicesOf(srv.store).length, 1);

        // a token that was never mailed, a malformed one
        for (const p of ['/s/AAAAAAAAAAAAAAAAAAAAAA', '/s/short', '/s/', '/s/AAAAAAAAAAAAAAAAAAAAAA/x']) {
            const bad = await get(srv.base, p);
            assert.equal(bad.status, 404, p);
            assert.match(await bad.text(), /action="\/signin"/, p);
            assert.equal((await post(srv.base, p)).status, 404, `POST ${p}`);
        }
    } finally {
        await srv.stop();
    }
});


test('the code signs in only the page that asked, once', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS);
        const {code} = lastMail(srv.mailer);
        const other = await ask(srv, 'nobody@example.org');

        const elsewhere = await post(srv.base, '/signin/code', {code}, {cookie: other.ask});
        assert.equal(elsewhere.status, 400);
        assert.equal(setCookie(elsewhere, '__Host-pl_me'), undefined);
        const wrongBody = await elsewhere.text();
        assert.match(textOf(wrongBody), new RegExp(WRONG));
        assert.match(wrongBody, /action="\/signin\/code"/, 'the code field again');
        const none = await post(srv.base, '/signin/code', {code});
        assert.equal(none.status, 400, 'no ask cookie');
        assert.match(textOf(await none.text()), new RegExp(WRONG));
        assert.equal(devicesOf(srv.store).length, 0);

        // spaces typed in the code are fine
        const res = await post(srv.base, '/signin/code', {code: ` ${code.slice(0, 3)} ${code.slice(3)} `}, {cookie: asked.ask});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        const {pair} = meCookieOf(res);
        assert.equal(await clubShown(srv, pair), 'Kettenfett RC');
        assert.equal(devicesOf(srv.store).length, 1);
        assert.equal(srv.store.person(LENA).log.at(-1).what, 'device-signin');

        const again = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask});
        assert.equal(again.status, 400, 'the code works once');
        assert.match(textOf(await again.text()), new RegExp(WRONG));
        assert.equal(devicesOf(srv.store).length, 1);
    } finally {
        await srv.stop();
    }
});


test('asking again from the same page replaces its older request', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const first = await ask(srv, ADDRESS);
        const old = lastMail(srv.mailer);
        await ask(srv, ADDRESS, {ask: first.ask});
        const fresh = lastMail(srv.mailer);
        if (old.code !== fresh.code) {
            const res = await post(srv.base, '/signin/code', {code: old.code}, {cookie: first.ask});
            assert.equal(res.status, 400);
        }
        assert.equal((await get(srv.base, `/s/${old.link}`)).status, 404, 'the older link is gone');
        const res = await post(srv.base, '/signin/code', {code: fresh.code}, {cookie: first.ask});
        assert.equal(res.status, 303);
        meCookieOf(res);
    } finally {
        await srv.stop();
    }
});


test('5 wrong codes end the request; an empty code burns no try', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS);
        const {code, link} = lastMail(srv.mailer);
        for (const empty of ['', '   ']) {
            const res = await post(srv.base, '/signin/code', {code: empty}, {cookie: asked.ask});
            assert.equal(res.status, 400);
            assert.match(textOf(await res.text()), new RegExp(WRONG));
        }
        const missing = await post(srv.base, '/signin/code', {}, {cookie: asked.ask});
        assert.equal(missing.status, 400);
        for (let i = 1; i <= 4; i++) {
            const res = await post(srv.base, '/signin/code', {code: otherCode(code)}, {cookie: asked.ask});
            assert.equal(res.status, 400, `wrong code ${i}`);
            const body = textOf(await res.text());
            assert.match(body, new RegExp(WRONG), `wrong code ${i}`);
            assert.doesNotMatch(body, /Too many wrong codes/, `wrong code ${i}`);
        }
        const fifth = await post(srv.base, '/signin/code', {code: otherCode(code)}, {cookie: asked.ask});
        assert.equal(fifth.status, 400);
        const deadBody = await fifth.text();
        assert.match(textOf(deadBody), new RegExp(DEAD.replace('.', '\\.')));
        assert.match(deadBody, /<form class="stack" method="post" action="\/signin">[\s\S]*name="email"/, 'the address field to ask again');
        assert.doesNotMatch(deadBody, /action="\/signin\/code"/);

        const right = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask});
        assert.equal(right.status, 400, 'the request is dead');
        assert.match(textOf(await right.text()), new RegExp(WRONG));
        assert.equal(setCookie(right, '__Host-pl_me'), undefined);
        assert.equal((await post(srv.base, `/s/${link}`)).status, 404, 'its link went with it');
        assert.equal(devicesOf(srv.store).length, 0);
    } finally {
        await srv.stop();
    }
});


test('the link and the code last 15 minutes', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        await ask(srv, ADDRESS);
        const ma = lastMail(srv.mailer);
        const b = await ask(srv, ADDRESS);
        const mb = lastMail(srv.mailer);
        const c = await ask(srv, ADDRESS);
        const mc = lastMail(srv.mailer);
        srv.clock.now = START + SIGNIN_MS - 1;
        const r1 = await post(srv.base, `/s/${ma.link}`);
        assert.equal(r1.status, 303, 'just inside');
        meCookieOf(r1);
        const r2 = await post(srv.base, '/signin/code', {code: mb.code}, {cookie: b.ask});
        assert.equal(r2.status, 303, 'just inside');
        meCookieOf(r2);
        assert.equal(SIGNIN_MS, 15 * 60000);
        srv.clock.now = START + 15 * 60000;
        assert.equal((await get(srv.base, `/s/${mc.link}`)).status, 404);
        const code = await post(srv.base, '/signin/code', {code: mc.code}, {cookie: c.ask});
        assert.equal(code.status, 400);
        assert.match(textOf(await code.text()), new RegExp(WRONG));
        assert.equal((await post(srv.base, `/s/${mc.link}`)).status, 404);
        assert.equal(devicesOf(srv.store).length, 2);
    } finally {
        await srv.stop();
    }
});


test('an address changed after the request: the wrong-code answer, nothing set; a person gone meanwhile: the dead link', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS);
        const {code} = lastMail(srv.mailer);
        srv.store.changePerson(LENA, p => {
            p.email = 'new-captain@example.org';
        });
        const row = personJson(srv.server.db, LENA);
        const res = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask});
        assert.equal(res.status, 400);
        assert.match(textOf(await res.text()), new RegExp(WRONG));
        assert.equal(res.headers.get('set-cookie'), null, 'nothing set');
        assert.equal(personJson(srv.server.db, LENA), row, 'nothing stored');

        // by link: the person went meanwhile (an account in no club, swept)
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        await ask(srv, 'spokes@example.org');
        const m2 = lastMail(srv.mailer);
        srv.store.changeTogether({pid: TOM, dropPerson: true}, () => {});
        const gone = await post(srv.base, `/s/${m2.link}`);
        assert.equal(gone.status, 404);
        assert.equal(gone.headers.get('set-cookie'), null);
        assert.match(await gone.text(), /action="\/signin"/);
    } finally {
        await srv.stop();
    }
});


test('one person per browser: signing in as Tom ends this browser\'s device of Lena on the server', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const lena = await signInByLink(srv);
        assert.equal(devicesOf(srv.store).length, 1);
        await ask(srv, 'spokes@example.org', {xff: '203.0.113.60'});
        const {link} = lastMail(srv.mailer);
        const res = await post(srv.base, `/s/${link}`, {}, {cookie: `${lena.pair}; __Host-pl_at=${CID}`});
        assert.equal(res.status, 303);
        const tom = meCookieOf(res);
        assert.equal(setCookie(res, '__Host-pl_at'), SIGNED_OUT[1], 'Kettenfett RC is no club of Tom\'s: __Host-pl_at goes');
        assert.equal(devicesOf(srv.store).length, 0, 'Lena\'s device of this browser ended on the server');
        assert.equal(srv.store.person(LENA).idleFrom, iso(START), 'she lost a device');
        assert.equal(devicesOf(srv.store, TOM).length, 1);
        assert.equal(await clubShown(srv, tom.pair), 'Spokesmen CC');
        const old = await get(srv.base, '/manage', {cookie: lena.pair});
        assert.equal(old.status, 303, 'Lena\'s old token opens nothing');
    } finally {
        await srv.stop();
    }
});


test('the 11th device of a person ends the one used longest ago (device-over on the person); an expired one is logged and dropped first', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        srv.store.changePerson(LENA, p => {
            addDevice(p, {label: 'Safari on iPhone', via: 'mail'}, START - 9 * 86400000);
            for (let i = 1; i < 10; i++) {
                addDevice(p, {label: 'Firefox on Linux', via: 'mail'}, START - i * 3600000);
            }
        });
        assert.equal(devicesOf(srv.store).length, 10);
        await ask(srv, ADDRESS);
        const {link} = lastMail(srv.mailer);
        const res = await post(srv.base, `/s/${link}`);
        assert.equal(res.status, 303);
        meCookieOf(res);
        const p = srv.store.person(LENA);
        assert.equal(devicesOf(srv.store).length, 10);
        assert.ok(!devicesOf(srv.store).some(d => d.label === 'Safari on iPhone'), 'the oldest-used went');
        assert.deepEqual(p.log.slice(-2).map(l => [l.what, l.label]),
            [['device-signin', 'Chrome on Mac'], ['device-over', 'Safari on iPhone']]);

        // a device past its 30 days: logged as expired and dropped, so no device is ended for room
        srv.clock.now = START + 3600000;
        srv.store.changePerson(LENA, x => {
            const old = x.tokens.find(tk => tk.kind === 'device' && tk.label === 'Firefox on Linux');
            old.label = 'Edge on Windows';
            old.expiresAt = new Date(srv.clock.now - 1).toISOString();
        });
        await ask(srv, ADDRESS);
        const m2 = lastMail(srv.mailer);
        const res2 = await post(srv.base, `/s/${m2.link}`);
        assert.equal(res2.status, 303);
        meCookieOf(res2);
        const p2 = srv.store.person(LENA);
        assert.equal(devicesOf(srv.store).length, 10);
        assert.ok(!devicesOf(srv.store).some(d => d.label === 'Edge on Windows'));
        assert.equal(devicesOf(srv.store).filter(d => d.label === 'Firefox on Linux').length, 8, 'no live device ended');
        assert.deepEqual(p2.log.slice(-2).map(l => [l.what, l.label]),
            [['device-expired', 'Edge on Windows'], ['device-signin', 'Chrome on Mac']]);
        assert.equal(DEVICE_MS, 30 * 86400000);
    } finally {
        await srv.stop();
    }
});


test('a person at MAX_PERSON_BYTES answers 409, not 500', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        srv.store.changePerson(LENA, p => {
            p.log.push({at: iso(START), what: 'name', label: ''});
        });
        const size = () => Buffer.byteLength(JSON.stringify(srv.store.person(LENA)));
        srv.store.changePerson(LENA, p => {
            p.log.at(-1).label = 'x'.repeat(MAX_PERSON_BYTES - 10 - size());
        });
        assert.equal(size(), MAX_PERSON_BYTES - 10);
        const row = personJson(srv.server.db, LENA);

        const asked = await ask(srv, ADDRESS);
        const {code} = lastMail(srv.mailer);
        const byCode = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask});
        assert.equal(byCode.status, 409);
        assert.match(textOf(await byCode.text()), new RegExp(FULL));
        assert.equal(byCode.headers.get('set-cookie'), null);

        await ask(srv, ADDRESS);
        const {link} = lastMail(srv.mailer);
        const byLink = await post(srv.base, `/s/${link}`);
        assert.equal(byLink.status, 409);
        assert.match(textOf(await byLink.text()), new RegExp(FULL));
        assert.equal(byLink.headers.get('set-cookie'), null);
        assert.equal(personJson(srv.server.db, LENA), row, 'nothing stored');
    } finally {
        await srv.stop();
    }
});


test('GET / with one club goes to /manage; with two and no __Host-pl_at shows the picker (names, Club/Team, a /switch each); with none "You are in no club yet." and Register a club', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const tok = seedDevice(srv.store);
        const me = `__Host-pl_me=${tok}`;
        const one = await get(srv.base, '/', {cookie: me});
        assert.equal(one.status, 303);
        assert.equal(one.headers.get('location'), '/manage');

        // a second club where Lena is Team for Rollers
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', role: 'team', teams: ['rollers']});
        srv.store.change(CID2, c => {
            c.teams.rollers = {name: 'Rollers', start: '19:30', races: {}, version: 0, kind: 'weekly'};
        });
        const pick = await get(srv.base, '/', {cookie: me});
        assert.equal(pick.status, 200);
        const body = await pick.text();
        assert.doesNotMatch(body, /<script/i);
        assert.match(body, /<h1>Your clubs<\/h1>/);
        const rows = body.match(/<li>[\s\S]*?<\/li>/g) ?? [];
        assert.deepEqual(rows.map(r => r.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()),
            ['Kettenfett RC Club Open Kettenfett RC', 'Spokesmen CC Team (Rollers) Open Spokesmen CC']);
        for (const [i, cid] of [[0, CID], [1, CID2]]) {
            assert.ok(rows[i].includes(`<form method="post" action="/switch"><input type="hidden" name="club" value="${cid}">`), rows[i]);
        }
        assert.match(body, /<form method="post" action="\/logout-all"><button class="btn secondary block" type="submit"><svg[^>]*>[\s\S]*?<\/svg>Log out<\/button><\/form>/);
        assert.match(body, /<a class="uplink" href="\/new-club"><svg[^>]*>[\s\S]*?<\/svg>Register a club<\/a>/, 'Register a club under the clubs');
        const gate = await get(srv.base, '/manage', {cookie: me});
        assert.deepEqual([gate.status, gate.headers.get('location')], [303, '/'], 'no club chosen: /manage goes to the picker');

        // in no club (yet)
        for (const cid of [CID, CID2]) {
            srv.store.change(cid, c => {
                c.members = [];
            });
        }
        const none = await get(srv.base, '/', {cookie: me});
        assert.equal(none.status, 200);
        const noneBody = await none.text();
        assert.ok(textOf(noneBody).includes('You are in no club yet.'), textOf(noneBody));
        assert.match(noneBody, /action="\/logout-all"/);
        assert.doesNotMatch(noneBody, /action="\/switch"/);
        assert.match(noneBody, /<a class="btn primary block" href="\/new-club"><svg[^>]*>[\s\S]*?<\/svg>Register a club<\/a>/, 'Register a club, the primary button');
        assert.ok(!noneBody.includes('New club'));
    } finally {
        await srv.stop();
    }
});


test('POST /switch to a club of the person sets __Host-pl_at; another id changes nothing', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC'});
        seed(srv.store, {id: CID3, name: 'Freilauf Racing', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const me = `__Host-pl_me=${seedDevice(srv.store)}`;
        const sw = await post(srv.base, '/switch', {club: CID2}, {cookie: me});
        assert.equal(sw.status, 303);
        assert.equal(sw.headers.get('location'), '/manage');
        assert.deepEqual(sw.headers.getSetCookie(), [`__Host-pl_at=${CID2}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`]);
        assert.equal(await clubShown(srv, `${me}; __Host-pl_at=${CID2}`), 'Spokesmen CC');
        // Tom's club, an unknown id, nothing: back to /, nothing set
        for (const club of [CID3, 'a2b3c4d5e6', '', 'bad']) {
            const res = await post(srv.base, '/switch', {club}, {cookie: me});
            assert.deepEqual([res.status, res.headers.get('location'), res.headers.get('set-cookie')], [303, '/', null], club);
        }
        // signed out: nothing
        const anon = await post(srv.base, '/switch', {club: CID});
        assert.deepEqual([anon.status, anon.headers.get('location'), anon.headers.get('set-cookie')], [303, '/', null]);
        // a crafted __Host-pl_at naming Tom's club opens nothing of his: Lena has two clubs, so the picker
        const crafted = await get(srv.base, '/manage', {cookie: `${me}; __Host-pl_at=${CID3}`});
        assert.deepEqual([crafted.status, crafted.headers.get('location')], [303, '/']);
        // cross-site: refused
        assert.equal((await post(srv.base, '/switch', {club: CID}, {cookie: me, site: 'cross-site'})).status, 403);
        assert.equal((await get(srv.base, '/switch')).status, 405);
    } finally {
        await srv.stop();
    }
});


test('Review Focus 1: __Host-pl_at naming a club Lena left: with one club left GET /manage opens it, with two left it goes to / (the picker); never 500', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC'});
        seed(srv.store, {id: CID3, name: 'Freilauf Racing'});
        const tok = seedDevice(srv.store);
        const cookie = `__Host-pl_me=${tok}; __Host-pl_at=${CID}`;
        assert.equal(await clubShown(srv, cookie), 'Kettenfett RC');
        srv.store.change(CID, c => {
            c.members = [];
        });
        // two left: the picker, and / clears the stale __Host-pl_at
        for (const p of ['/manage', '/manage/settings', '/manage/team/rollers']) {
            const res = await get(srv.base, p, {cookie});
            assert.deepEqual([res.status, res.headers.get('location')], [303, '/'], p);
        }
        const home = await get(srv.base, '/', {cookie});
        assert.equal(home.status, 200);
        assert.equal(setCookie(home, '__Host-pl_at'), SIGNED_OUT[1]);
        assert.match(await home.text(), /<h1>Your clubs<\/h1>/);
        // a POST of a page left open: 403, nothing changes
        const before = clubJson(srv.server.db, CID2);
        const refused = await post(srv.base, '/manage/club', {club: CID, name: 'Renamed', tz: 'UTC'}, {cookie});
        assert.equal(refused.status, 403);
        assert.ok(textOf(await refused.text()).includes('You are not in this club any more. Pick a club on the start page.'));
        assert.equal(clubJson(srv.server.db, CID2), before);
        assert.equal(srv.store.get(CID).name, 'Kettenfett RC');
        // one left: it opens
        srv.store.trash(CID3);
        assert.equal(await clubShown(srv, cookie), 'Spokesmen CC');
        const leftHome = await get(srv.base, '/', {cookie});
        assert.equal(leftHome.status, 303);
        assert.equal(leftHome.headers.get('location'), '/manage');
    } finally {
        await srv.stop();
    }
});


test('Log out and POST /logout-all end this device on the server and clear both cookies', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        for (const p of ['/manage/logout', '/logout-all']) {
            const tok = seedDevice(srv.store);
            const cookie = `__Host-pl_me=${tok}; __Host-pl_at=${CID}`;
            const res = await post(srv.base, p, {club: CID}, {cookie});
            assert.equal(res.status, 303, p);
            assert.equal(res.headers.get('location'), '/', p);
            assert.deepEqual(res.headers.getSetCookie(), SIGNED_OUT, p);
            assert.equal(deviceOf(srv.store, tok), undefined, `${p}: the device ended`);
            assert.equal(srv.store.person(LENA).idleFrom, iso(START), p);
            assert.equal((await get(srv.base, '/manage', {cookie})).status, 303, `${p}: the token opens nothing`);
        }
        // without a sign-in: only the cookies go
        const anon = await post(srv.base, '/logout-all', {});
        assert.deepEqual([anon.status, anon.headers.getSetCookie()], [303, SIGNED_OUT]);
        const cross = await post(srv.base, '/logout-all', {}, {cookie: `__Host-pl_me=${seedDevice(srv.store)}`, site: 'cross-site'});
        assert.equal(cross.status, 403);
        assert.equal(devicesOf(srv.store).length, 1, 'cross-site ends nothing');
    } finally {
        await srv.stop();
    }
});


test('renew: two GETs on one day make one store write; ME and AT are set again; HEAD and POST never renew', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const tok = seedDevice(srv.store, LENA, START - 2 * DAY);
        const cookie = `__Host-pl_me=${tok}; __Host-pl_at=${CID}`;
        const before = deviceOf(srv.store, tok).expiresAt;

        // HEAD and POST: nothing written
        let n = changes(srv.server.db);
        const head = await fetch(`${srv.base}/manage`, {method: 'HEAD', redirect: 'manual', headers: {cookie}});
        assert.equal(head.status, 200);
        assert.equal(setCookie(head, '__Host-pl_me'), undefined, 'HEAD sets no cookie');
        assert.equal((await post(srv.base, '/manage', {}, {cookie})).status, 405);
        assert.equal(changes(srv.server.db), n, 'HEAD and POST write nothing');
        assert.equal(deviceOf(srv.store, tok).expiresAt, before);

        // two GETs on one day: one write; both cookies set again both times
        n = changes(srv.server.db);
        for (const at of [START, START + 3600000]) {
            srv.clock.now = at;
            const res = await get(srv.base, '/manage', {cookie});
            assert.equal(res.status, 200);
            assert.deepEqual(res.headers.getSetCookie(), [
                `__Host-pl_me=${tok}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`,
                `__Host-pl_at=${CID}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`,
            ]);
        }
        assert.equal(changes(srv.server.db) - n, 1, 'one store change');
        let d = deviceOf(srv.store, tok);
        assert.deepEqual({usedAt: d.usedAt, expiresAt: d.expiresAt}, {usedAt: iso(START), expiresAt: iso(START + DEVICE_MS)});
        assert.equal(srv.store.person(LENA).usedAt, iso(START), 'the person\'s usedAt in the same write (M13)');

        // without __Host-pl_at: her only club, and the GET sets it
        srv.clock.now = START + 2 * 3600000;
        const bare = await get(srv.base, '/manage', {cookie: `__Host-pl_me=${tok}`});
        assert.equal(bare.status, 200);
        assert.equal(setCookie(bare, '__Host-pl_at'), `__Host-pl_at=${CID}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`);

        // 24 h later: renewed again
        srv.clock.now = START + DAY;
        assert.equal((await get(srv.base, '/manage/settings', {cookie})).status, 200);
        d = deviceOf(srv.store, tok);
        assert.equal(d.expiresAt, iso(START + DAY + DEVICE_MS));
        // a HEAD 2 days later does not
        srv.clock.now = START + 3 * DAY;
        n = changes(srv.server.db);
        assert.equal((await fetch(`${srv.base}/manage`, {method: 'HEAD', redirect: 'manual', headers: {cookie}})).status, 200);
        assert.equal(changes(srv.server.db), n);
        assert.equal(deviceOf(srv.store, tok).expiresAt, d.expiresAt);
    } finally {
        await srv.stop();
    }
});


test('a device 30 days unused no longer signs in', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const tok = seedDevice(srv.store, LENA, START);
        srv.clock.now = START + DEVICE_MS - 1;
        assert.equal(await clubShown(srv, `__Host-pl_me=${tok}`), 'Kettenfett RC', 'just inside');
        const tok2 = seedDevice(srv.store, LENA, START);
        // expiresAt itself still counts (devices.mjs); the ms after it does not
        srv.clock.now = START + DEVICE_MS + 1;
        const res = await get(srv.base, '/manage', {cookie: `__Host-pl_me=${tok2}; __Host-pl_at=${CID}`});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/');
        assert.deepEqual(res.headers.getSetCookie(), SIGNED_OUT);
        const home = await get(srv.base, '/', {cookie: `__Host-pl_me=${tok2}`});
        assert.equal(home.status, 200);
        assert.match(await home.text(), /href="\/signin">(<svg[\s\S]*?<\/svg>)?Sign in or register<\/a>/, 'the start page, no old-cookie page');
    } finally {
        await srv.stop();
    }
});


test('cross-site POSTs to /signin, /signin/code and /s/… get 403 and change nothing', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS);
        const {code, link} = lastMail(srv.mailer);
        const sent = srv.mailer.sent.length;
        for (const [p, form] of [['/signin', {email: ADDRESS}], ['/signin/code', {code}], [`/s/${link}`, {}]]) {
            const res = await post(srv.base, p, form, {site: 'cross-site', cookie: asked.ask});
            assert.equal(res.status, 403, p);
            assert.equal(res.headers.get('set-cookie'), null, p);
        }
        await settle();
        assert.equal(srv.mailer.sent.length, sent, 'no mail');
        assert.equal(devicesOf(srv.store).length, 0);
        assert.equal((await get(srv.base, `/s/${link}`)).status, 200, 'the request is still there');
        const ok = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask, site: 'same-origin'});
        assert.equal(ok.status, 303);
        meCookieOf(ok);
    } finally {
        await srv.stop();
    }
});


test('the 21st wrong code in an hour from one client gets the wrong-code answer even with the right code', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const xff = '203.0.113.7';
        for (let i = 1; i <= 19; i++) {
            const res = await post(srv.base, '/signin/code', {code: '000000'}, {xff});
            assert.equal(res.status, 400, `miss ${i}`);
        }
        const asked = await ask(srv, ADDRESS, {xff: '203.0.113.20'});
        const {code} = lastMail(srv.mailer);
        // the 20th miss still reaches the request (its first wrong try)
        assert.equal((await post(srv.base, '/signin/code', {code: otherCode(code)}, {xff, cookie: asked.ask})).status, 400);
        const blocked = await post(srv.base, '/signin/code', {code}, {xff, cookie: asked.ask});
        assert.equal(blocked.status, 400);
        assert.match(textOf(await blocked.text()), new RegExp(WRONG));
        assert.equal(blocked.headers.get('set-cookie'), null);
        assert.equal(devicesOf(srv.store).length, 0);
        // the limiter refused before the request was tried: from another client the code still works
        const ok = await post(srv.base, '/signin/code', {code}, {xff: '203.0.113.8', cookie: asked.ask});
        assert.equal(ok.status, 303);
        meCookieOf(ok);
        // empty codes never count
        for (let i = 0; i < 25; i++) {
            await post(srv.base, '/signin/code', {code: ''}, {xff: '203.0.113.9'});
        }
        const later = await ask(srv, ADDRESS, {xff: '203.0.113.21'});
        const m2 = lastMail(srv.mailer);
        const r2 = await post(srv.base, '/signin/code', {code: m2.code}, {xff: '203.0.113.9', cookie: later.ask});
        assert.equal(r2.status, 303);
        meCookieOf(r2);
        // an hour later the client may try again
        srv.clock.now = START + 3600000;
        const fresh = await ask(srv, ADDRESS, {xff: '203.0.113.22'});
        const m3 = lastMail(srv.mailer);
        const r3 = await post(srv.base, '/signin/code', {code: m3.code}, {xff, cookie: fresh.ask});
        assert.equal(r3.status, 303);
        meCookieOf(r3);
    } finally {
        await srv.stop();
    }
});


test('the sweep drops ended requests and old wrong-code counts', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        await ask(srv, ADDRESS);
        lastMail(srv.mailer);
        await post(srv.base, '/signin/code', {code: '000000'}, {xff: '203.0.113.7'});
        const {web} = srv.server;
        assert.deepEqual([web.signins.size(), web.codeFails.size()], [1, 1]);
        srv.clock.now = START + SIGNIN_MS;
        srv.server.sweepLimits();
        assert.deepEqual([web.signins.size(), web.codeFails.size()], [0, 1]);
        srv.clock.now = START + 3600000;
        srv.server.sweepLimits();
        assert.deepEqual([web.signins.size(), web.codeFails.size()], [0, 0]);
    } finally {
        await srv.stop();
    }
});


// A POST whose client goes away in the middle of its body: the server logs the abort.
async function abortedPost(base, p, partial) {
    const {port} = new URL(base);
    const before = captured.length;
    const socket = net.connect(Number(port), '127.0.0.1');
    await new Promise(r => socket.once('connect', r));
    socket.write(`POST ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/x-www-form-urlencoded\r\n`
        + `Content-Length: 1000\r\n\r\n${partial}`);
    await new Promise(r => setTimeout(r, 50));
    socket.destroy();
    for (let i = 0; i < 100 && captured.length === before; i++) {
        await new Promise(r => setTimeout(r, 20));
    }
    return captured.slice(before);
}


test('an aborted POST /s/<link> logs the path without its token', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        await ask(srv, ADDRESS);
        const {link} = lastMail(srv.mailer);
        const lines = await abortedPost(srv.base, `/s/${link}`, 'x=');
        assert.ok(lines.some(l => l.includes('POST /s/…')), lines.join('\n'));
        assert.ok(!lines.join('\n').includes(link));
        // the link was not taken: it still signs in
        const res = await post(srv.base, `/s/${link}`);
        assert.equal(res.status, 303);
        meCookieOf(res);
    } finally {
        await srv.stop();
    }
});


// ---- the hard cut (Task 4 of device sign-in): links no longer sign in; old links and old cookies lead
// to a sign-in mail to the club's first Club person ----

const CLEARED = '__Host-pl_club=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
const SEND = 'Send a sign-in mail to c…@example.org';


test('hard cut: an old link cookie on /manage goes to / and is kept; / names the club, offers the sign-in mail to Lena and clears it', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const tok = seedLinkCookie(srv.store, CID);
        const cookie = `__Host-pl_club=${tok}`;
        for (const method of ['GET', 'HEAD']) {
            const res = await fetch(`${srv.base}/manage`, {method, redirect: 'manual', headers: {cookie}});
            assert.equal(res.status, 303, method);
            assert.equal(res.headers.get('location'), '/', method);
            assert.equal(setCookie(res, '__Host-pl_club'), undefined, `${method}: the cookie stays for /`);
        }
        const row = clubJson(srv.server.db, CID);
        const home = await get(srv.base, '/', {cookie});
        assert.equal(home.status, 200);
        assert.equal(setCookie(home, '__Host-pl_club'), CLEARED);
        const body = await home.text();
        assert.match(textOf(body), /Kettenfett RC/);
        assert.ok(body.includes(`<form method="post" action="/m/${tok}"><button class="btn primary block" type="submit">${SEND}</button></form>`), body);
        assert.doesNotMatch(body, /href="\/lost"/);
        assert.doesNotMatch(body, /<script/i);
        assert.equal(clubJson(srv.server.db, CID), row, 'the GET changed nothing');
        assert.equal(srv.mailer.sent.length, 0);

        // the button: one sign-in mail to Lena, the club's first Club person; the neutral page
        const res = await post(srv.base, `/m/${tok}`);
        assert.equal(res.status, 200);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        const askLine = setCookie(res, ASK_COOKIE);
        assert.match(askLine, ASK_RE);
        const sent = await res.text();
        assert.match(textOf(sent), new RegExp(NEUTRAL));
        assert.match(sent, /action="\/signin\/code"/);
        await settle();
        assert.equal(srv.mailer.sent.length, 1);
        const mail = srv.mailer.sent[0];
        assert.deepEqual({kind: mail.kind, to: mail.to, budget: mail.budget}, {kind: 'sign-in', to: ADDRESS, budget: 'signin'});
        // the code on that page signs this browser in as Lena
        const {code} = lastMail(srv.mailer);
        const signed = await post(srv.base, '/signin/code', {code}, {cookie: askLine.split(';')[0]});
        assert.equal(signed.status, 303);
        const {token} = meCookieOf(signed);
        assert.deepEqual(devicesOf(srv.store).map(d => d.hash), [tokenHash(token)]);
    } finally {
        await srv.stop();
    }
});


test('hard cut: the old-cookie page lists each club of its links once; a cookie of dead tokens gets the start page', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const a = seedLinkCookie(srv.store, CID);
        const b = seedLinkCookie(srv.store, CID2);
        let pending;
        srv.store.change(CID, c => {
            pending = addLink(c, START);
        });
        SECRETS.add(pending);
        const home = await get(srv.base, '/', {cookie: `__Host-pl_club=${b}.${a}.${pending}`});
        assert.equal(home.status, 200);
        const body = await home.text();
        assert.deepEqual([...body.matchAll(/action="\/m\/([A-Za-z0-9_-]{22})"/g)].map(m => m[1]), [b, a], 'in the cookie\'s order, one per club');
        assert.ok(body.includes('Send a sign-in mail to s…@example.org'), 'Tom for Spokesmen CC');
        assert.ok(body.includes(SEND), 'Lena for Kettenfett RC');
        assert.ok(textOf(body).indexOf('Spokesmen CC') < textOf(body).indexOf('Kettenfett RC'));

        const dead = await get(srv.base, '/', {cookie: '__Host-pl_club=AAAAAAAAAAAAAAAAAAAAAA'});
        assert.equal(dead.status, 200);
        assert.match(await dead.text(), /href="\/signin">(<svg[\s\S]*?<\/svg>)?Sign in or register<\/a>/, 'the start page');
        const gate = await get(srv.base, '/manage', {cookie: '__Host-pl_club=AAAAAAAAAAAAAAAAAAAAAA'});
        assert.equal(gate.status, 303);
        assert.equal(setCookie(gate, '__Host-pl_club'), CLEARED, 'dead tokens still go at the gate');
    } finally {
        await srv.stop();
    }
});


test('hard cut: GET /m/<active link> names the club and signs in nobody; its POST sends a sign-in mail to Lena; a club without a Club person offers Sign in', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        // Tom, a second Club person: the mail goes to the first one, Lena
        seedPerson(srv.store, {pid: TOM, name: 'Tom', email: 'spokes@example.org'});
        srv.store.change(CID, c => {
            c.members.push({pid: TOM, role: 'club', teams: [], at: c.createdAt});
        });
        const tok = seedLinkCookie(srv.store, CID);
        const row = clubJson(srv.server.db, CID);
        for (const method of ['GET', 'HEAD']) {
            const res = await fetch(`${srv.base}/m/${tok}`, {method, redirect: 'manual'});
            assert.equal(res.status, 200, method);
            assert.equal(res.headers.get('set-cookie'), null, method);
        }
        const page = await (await get(srv.base, `/m/${tok}`)).text();
        assert.match(page, /<h1>Kettenfett RC<\/h1>/);
        assert.ok(page.includes(`<form method="post" action="/m/${tok}"><button class="btn primary block" type="submit">${SEND}</button></form>`), page);
        assert.equal(clubJson(srv.server.db, CID), row, 'the GET changed nothing');

        const res = await post(srv.base, `/m/${tok}`);
        assert.equal(res.status, 200);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'a link signs in nobody');
        assert.match(textOf(await res.text()), new RegExp(NEUTRAL));
        await settle();
        assert.equal(srv.mailer.sent.length, 1);
        assert.deepEqual([srv.mailer.sent[0].kind, srv.mailer.sent[0].to], ['sign-in', ADDRESS]);
        lastMail(srv.mailer);
        assert.equal(devicesOf(srv.store).length, 0);
        assert.equal(srv.store.get(CID).log.length, 0, 'nothing logged');

        // cross-site: refused, nothing sent
        assert.equal((await post(srv.base, `/m/${tok}`, {}, {site: 'cross-site'})).status, 403);
        await settle();
        assert.equal(srv.mailer.sent.length, 1);

        // over the per-client limit (web.lost: 5 an hour): the same answer, nothing sent
        for (let i = 0; i < 5; i++) {
            assert.equal((await post(srv.base, `/m/${tok}`, {}, {xff: '203.0.113.9'})).status, 200);
        }
        await settle();
        const n = srv.mailer.sent.length;
        const over = await post(srv.base, `/m/${tok}`, {}, {xff: '203.0.113.9'});
        assert.equal(over.status, 200);
        assert.match(textOf(await over.text()), new RegExp(NEUTRAL));
        await settle();
        assert.equal(srv.mailer.sent.length, n, 'over the limit: no mail');
        for (const m of srv.mailer.sent) {
            SECRETS.add(SIGNIN_LINK_RE.exec(m.text)?.[1]);
            SECRETS.add(CODE_RE.exec(m.text)?.[1]);
        }

        // the first Club person's account gone: the next one that exists, Tom, gets the mail
        srv.store.change(CID, c => {
            c.members = [{pid: 'a2b3c4d5e6', role: 'club', teams: [], at: c.createdAt}, ...c.members.filter(m => m.pid === TOM)];
        });
        const toTom = await (await get(srv.base, `/m/${tok}`)).text();
        assert.ok(toTom.includes('Send a sign-in mail to s…@example.org'), 'Tom, the first Club person that exists');
        const tomSent = srv.mailer.sent.length;
        assert.equal((await post(srv.base, `/m/${tok}`, {}, {xff: '203.0.113.11'})).status, 200);
        await settle();
        assert.deepEqual(srv.mailer.sent.slice(tomSent).map(m => [m.kind, m.to]), [['sign-in', 'spokes@example.org']]);
        lastMail(srv.mailer);
        // a club whose Club person is gone: the Sign in button, and its POST the Sign in page, no mail
        srv.store.change(CID, c => {
            c.members = [{pid: 'a2b3c4d5e6', role: 'club', teams: [], at: c.createdAt}];
        });
        const orphan = await (await get(srv.base, `/m/${tok}`)).text();
        assert.ok(!orphan.includes(`action="/m/${tok}"`), 'no send button');
        assert.match(orphan, /<a class="btn primary block" href="\/signin">/);
        const sent = srv.mailer.sent.length;
        const pressed = await post(srv.base, `/m/${tok}`, {}, {xff: '203.0.113.10'});
        assert.equal(pressed.status, 200);
        assert.match(await pressed.text(), /<form class="stack" method="post" action="\/signin">/);
        await settle();
        assert.equal(srv.mailer.sent.length, sent);

        // a token that is no link: 404 with the Sign in page
        for (const p of ['/m/AAAAAAAAAAAAAAAAAAAAAA', '/m/short', '/m/AAAAAAAAAAAAAAAAAAAAAA/x']) {
            const bad = await get(srv.base, p);
            assert.equal(bad.status, 404, p);
            assert.match(await bad.text(), /action="\/signin"/, p);
            assert.equal((await post(srv.base, p)).status, 404, `POST ${p}`);
        }
    } finally {
        await srv.stop();
    }
});


test('hard cut: /lost goes to the start page, which has no Lost link button', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const g = await get(srv.base, '/lost');
        assert.equal(g.status, 303);
        assert.equal(g.headers.get('location'), '/');
        const p = await post(srv.base, '/lost', {email: ADDRESS});
        assert.equal(p.status, 303);
        assert.equal(p.headers.get('location'), '/');
        await settle();
        assert.equal(srv.mailer.sent.length, 0);
        const home = await (await get(srv.base, '/')).text();
        assert.deepEqual([...home.matchAll(/<a class="btn[^"]*" href="([^"]+)">(?:<svg[\s\S]*?<\/svg>)?([^<>]+)<\/a>/g)].map(m => [m[1], m[2]]),
            [['/signin', 'Sign in or register']]);
        assert.doesNotMatch(home, /href="\/lost"/);
    } finally {
        await srv.stop();
    }
});


test('a person never confirmed that only pending clubs list is treated as new: the name page; Create account reuses that person, confirmed and renamed, and its pending club goes in the same write', async () => {
    const srv = await setup();
    try {
        const person = newPerson({id: TOM, name: 'Thomas', email: 'pending@example.org', now: START - DAY, confirmed: false});
        const club = newClub({id: CID2, name: 'Spokesmen CC', tz: 'Europe/Berlin', now: START, startedBy: TOM});
        addMember(club, TOM, {role: 'club'}, START);
        srv.store.changeTogether({person, club}, () => {});
        assert.equal(srv.store.getAny(CID2).status, 'pending');
        const n = srv.store.people().length;
        const page = await codeFor(srv, 'pending@example.org');
        assert.deepEqual([srv.mailer.sent[0].to, srv.mailer.sent[0].budget], ['pending@example.org', 'new']);
        assert.equal(page.res.status, 200);
        assert.match(page.body, /<h1>Create account<\/h1>/);
        const proof = proofOf(page.body);
        assert.equal(srv.store.person(TOM).confirmedAt, null, 'nothing changes before the name');
        const made = await post(srv.base, '/signin/name', {proof, name: 'Tom'});
        assert.equal(made.status, 303);
        assert.equal(made.headers.get('location'), '/manage');
        const {pair} = meCookieOf(made);
        const tom = srv.store.person(TOM);
        assert.deepEqual([tom.name, tom.email, tom.confirmedAt], ['Tom', 'pending@example.org', iso(START)]);
        assert.equal(srv.store.getAny(CID2), null, 'his pending club went');
        assert.equal(srv.store.people().length, n, 'the same person, no new one');
        assert.equal(devicesOf(srv.store, TOM).length, 1);
        assert.equal(tom.log.at(-1).what, 'device-signin');
        const home = await get(srv.base, '/', {cookie: pair});
        assert.ok(textOf(await home.text()).includes('You are in no club yet.'));
    } finally {
        await srv.stop();
    }
});


test('an unconfirmed person in an active club still gets the plain sign-in', async () => {
    const srv = await setup();
    try {
        seed(srv.store, {person: {confirmed: false}});
        assert.equal(srv.store.person(LENA).confirmedAt, null);
        await ask(srv, ADDRESS);
        assert.deepEqual([srv.mailer.sent[0].to, srv.mailer.sent[0].budget], [ADDRESS, 'signin']);
        const {link} = lastMail(srv.mailer);
        const res = await post(srv.base, `/s/${link}`);
        assert.equal(res.status, 303, 'no name page');
        assert.equal(res.headers.get('location'), '/manage');
        meCookieOf(res);
        assert.equal(srv.store.person(LENA).confirmedAt, iso(START), 'the mailbox proved the address');
        assert.equal(srv.store.person(LENA).name, 'Lena');
        assert.equal(devicesOf(srv.store).length, 1);
    } finally {
        await srv.stop();
    }
});


test('a tab from before the deploy: its POST with an old link cookie gets 403, the cookie stays, / then names the club', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const tok = seedLinkCookie(srv.store, CID);
        const cookie = `__Host-pl_club=${tok}`;
        const row = clubJson(srv.server.db, CID);
        const res = await post(srv.base, '/manage/team', {club: CID, action: 'add', name: 'Rollers'}, {cookie});
        assert.equal(res.status, 403);
        assert.equal(setCookie(res, '__Host-pl_club'), undefined, 'the old link stays for /');
        const body = await res.text();
        assert.match(body, /<h1>Signed out<\/h1>/);
        // the signed-out page leads to Sign in
        assert.match(body, /<a class="btn primary block" href="\/signin"><svg[^>]*>[\s\S]*?<\/svg>Sign in<\/a>/);
        assert.doesNotMatch(body, /href="\/lost"|new club link|new link/);
        assert.equal(clubJson(srv.server.db, CID), row, 'nothing changed');
        const home = await get(srv.base, '/', {cookie});
        assert.equal(home.status, 200);
        assert.match(textOf(await home.text()), /Kettenfett RC/);
        assert.equal(setCookie(home, '__Host-pl_club'), CLEARED);
        // a dead token alone is still cleared by the POST
        const dead = await post(srv.base, '/manage/team', {club: CID, action: 'add', name: 'Rollers'}, {cookie: '__Host-pl_club=AAAAAAAAAAAAAAAAAAAAAA'});
        assert.equal(dead.status, 403);
        assert.equal(setCookie(dead, '__Host-pl_club'), CLEARED);
    } finally {
        await srv.stop();
    }
});


// ---- fix wave (final review I1, T3, I4; captain accounts) ----

test('I1: signing in again on one browser replaces its device; the old token opens nothing', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const first = await signInByLink(srv);
        assert.equal(devicesOf(srv.store).length, 1);
        const second = await signInByLink(srv, {cookie: first.pair, xff: '203.0.113.31'});
        const third = await signInByLink(srv, {cookie: second.pair, xff: '203.0.113.32'});
        const ds = devicesOf(srv.store);
        assert.equal(ds.length, 1, 'one device for one browser');
        assert.equal(ds[0].hash, tokenHash(third.token));
        for (const old of [first.pair, second.pair]) {
            const res = await get(srv.base, '/manage', {cookie: old});
            assert.equal(res.status, 303, 'the replaced token opens nothing');
            assert.equal(res.headers.get('location'), '/');
        }
        assert.equal(await clubShown(srv, third.pair), 'Kettenfett RC');
        assert.deepEqual(srv.store.person(LENA).log.map(l => l.what), ['device-signin', 'device-signin', 'device-signin']);
        const account = await (await get(srv.base, '/account', {cookie: third.pair})).text();
        assert.equal(account.split('<ul class="rows devices"')[1].split('</ul>')[0].split('<li>').length - 1, 1, 'one device listed');
        assert.equal(account.split('action="/account/device/end"').length - 1, 0, 'no other device to end');
    } finally {
        await srv.stop();
    }
});


test('I1: ten days of sign-ins on one laptop end no other device (no device-over)', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const phone = await signInByLink(srv, {ua: IPHONE, xff: '198.51.100.1'});
        let laptop;
        for (let day = 1; day <= 10; day++) {
            srv.clock.now = START + day * DAY;
            laptop = await signInByLink(srv, {cookie: laptop?.pair, xff: `198.51.100.${10 + day}`});
        }
        assert.deepEqual(devicesOf(srv.store).map(d => d.label).sort(), ['Chrome on Mac', 'Safari on iPhone']);
        assert.equal(srv.store.person(LENA).log.filter(l => l.what === 'device-over').length, 0);
        const res = await get(srv.base, '/manage', {cookie: phone.pair, ua: IPHONE});
        assert.equal(res.status, 200, 'the idle phone still opens the club');
    } finally {
        await srv.stop();
    }
});


test('I1: GET and POST /m/<old link> of a club the signed-in person is in: that club worked in, 303 /manage, no mail', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC'});
        seed(srv.store, {id: CID3, name: 'Freilauf Racing', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const link = seedLinkCookie(srv.store, CID);
        const cookie = `__Host-pl_me=${seedDevice(srv.store)}; __Host-pl_at=${CID2}`;
        const row = clubJson(srv.server.db, CID);
        const atKett = `__Host-pl_at=${CID}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;
        const opened = await get(srv.base, `/m/${link}`, {cookie});
        assert.equal(opened.status, 303);
        assert.equal(opened.headers.get('location'), '/manage');
        assert.deepEqual(opened.headers.getSetCookie(), [atKett], 'the link\'s club is the one worked in');
        const pressed = await post(srv.base, `/m/${link}`, {}, {cookie});
        assert.equal(pressed.status, 303);
        assert.equal(pressed.headers.get('location'), '/manage');
        assert.deepEqual(pressed.headers.getSetCookie(), [atKett]);
        await settle();
        assert.equal(srv.mailer.sent.length, 0, 'no sign-in mail');
        assert.equal(clubJson(srv.server.db, CID), row, 'nothing stored');
        // Tom, signed in on another browser, is not in Kettenfett RC: still the send page
        const tom = `__Host-pl_me=${seedDevice(srv.store, TOM)}`;
        const other = await get(srv.base, `/m/${link}`, {cookie: tom});
        assert.equal(other.status, 200);
        assert.ok((await other.text()).includes(SEND));
        assert.equal((await post(srv.base, `/m/${link}`, {}, {cookie: tom})).status, 200);
        await settle();
        assert.equal(srv.mailer.sent.length, 1);
        assert.equal(srv.mailer.sent[0].to, ADDRESS, 'to Lena, the club\'s Club person');
        lastMail(srv.mailer);
        // cross-site: refused as before
        assert.equal((await post(srv.base, `/m/${link}`, {}, {cookie, site: 'cross-site'})).status, 403);
    } finally {
        await srv.stop();
    }
});


test('T3: a refused sign-in mail keeps the request delivered before it', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS);
        const {code, link} = lastMail(srv.mailer);
        // the same page asks again, its mail refused (over the budget): the first mail still works
        srv.mailer.refuse = true;
        await ask(srv, ADDRESS, {ask: asked.ask});
        // three more pages ask: none of their mails go out, none pushes the first request out
        for (let i = 0; i < 3; i++) {
            await ask(srv, ADDRESS);
        }
        assert.equal(srv.mailer.sent.length, 1);
        assert.equal(srv.server.web.signins.size(), 1);
        srv.mailer.refuse = false;
        assert.equal((await get(srv.base, `/s/${link}`)).status, 200, 'the link still shows its button');
        const res = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask});
        assert.equal(res.status, 303, 'the delivered code still signs in');
        meCookieOf(res);
    } finally {
        await srv.stop();
    }
});


test('I4: wrong codes answer byte for byte the same for an address with and without an account', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        // ask; 3 wrong; ask again on the same page; 3 wrong (the 2nd is the 5th of the page); 1 wrong;
        // ask again; 5 wrong. For Lena's address each wrong code differs from the mail's code.
        const run = async (email, xff) => {
            const out = [];
            let page;
            const askAgain = async () => {
                const before = srv.mailer.sent.length;
                page = (await ask(srv, email, {ask: page, xff})).ask;
                return srv.mailer.sent.length > before ? otherCode(lastMail(srv.mailer).code) : '000000';
            };
            const miss = async (n, wrongCode) => {
                for (let i = 0; i < n; i++) {
                    const res = await post(srv.base, '/signin/code', {code: wrongCode}, {cookie: page, xff});
                    out.push(`${res.status} ${await res.text()}`);
                }
            };
            let w = await askAgain();
            await miss(3, w);
            w = await askAgain();
            await miss(3, w);
            w = await askAgain();
            await miss(5, w);
            return out;
        };
        const known = await run(ADDRESS, '203.0.113.41');
        assert.equal(srv.mailer.sent.length, 3, 'Lena\'s address got its mails');
        const unknown = await run('nobody@example.org', '203.0.113.42');
        assert.equal(srv.mailer.sent.length, 6, 'the address without an account got the same mails');
        assert.equal(unknown.length, 11);
        assert.deepEqual(unknown, known);
        const dead = known.map((a, i) => (a.includes(DEAD) ? i : -1)).filter(i => i >= 0);
        assert.deepEqual(dead, [4, 10], 'the 5th wrong code of the page, then the 5th after the dead one');
        for (const [i, a] of known.entries()) {
            assert.ok(a.startsWith('400 '), `answer ${i + 1}`);
            if (!dead.includes(i)) {
                assert.ok(textOf(a).includes(WRONG), `answer ${i + 1}`);
                assert.ok(!a.includes('Too many wrong codes'), `answer ${i + 1}`);
            }
        }
    } finally {
        await srv.stop();
    }
});


test('M2: the row of this device says "last used today" while it is in use; another device keeps its day', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        // both used last at 20:00 the evening before (Berlin), less than a day ago: not renewed
        const evening = START - 15 * 3600 * 1000;
        const mine = seedDevice(srv.store, LENA, evening);
        seedDevice(srv.store, LENA, evening);
        const res = await get(srv.base, '/account', {cookie: `__Host-pl_me=${mine}`});
        assert.equal(res.status, 200);
        const rows = /<ul class="rows devices"[\s\S]*?<\/ul>/.exec(await res.text())[0];
        const items = (rows.match(/<li>[\s\S]*?<\/li>/g) ?? []).map(li => li.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
        assert.equal(items.length, 2);
        assert.ok(items.includes('Chrome on Mac signed in Sat 28 Nov · last used today This device'), JSON.stringify(items));
        assert.ok(items.some(i => i.startsWith('Chrome on Mac signed in Sat 28 Nov · last used Sat 28 Nov End')), JSON.stringify(items));
        assert.equal(deviceOf(srv.store, mine).usedAt, new Date(evening).toISOString(), 'not renewed: only the row says today');
    } finally {
        await srv.stop();
    }
});


test('N1: ask floods that push the page\'s count out never give one request more than 5 wrong codes', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        const asked = await ask(srv, ADDRESS, {xff: '2001:db8::1'});
        const {code} = lastMail(srv.mailer);
        const wrong = otherCode(code);
        const out = [];
        let ip = 0;
        for (let flood = 0; flood < 3; flood++) {
            for (let i = 0; i < 2; i++) {
                const res = await post(srv.base, '/signin/code', {code: wrong}, {cookie: asked.ask, xff: `2001:db8:1::${flood}`});
                out.push((await res.text()).includes(DEAD));
            }
            // 200 asks without an ask cookie from 40 client addresses (5 each, under the limit); their
            // mails to new addresses are refused, as the 'new' budget (50 a day) refuses all but the
            // first few on a real server, so they open no requests and push out only ask records
            srv.mailer.refuse = true;
            for (let i = 0; i < 200; i++) {
                await (await post(srv.base, '/signin', {email: `nobody${ip}@example.net`}, {xff: `2001:db8:2::${Math.floor(ip / 5)}`})).text();
                ip++;
            }
            await settle();
            srv.mailer.refuse = false;
        }
        assert.deepEqual(out, [false, false, false, false, true, false], 'the request dies at its 5th wrong code');
        const right = await post(srv.base, '/signin/code', {code}, {cookie: asked.ask, xff: '2001:db8:3::1'});
        assert.equal(right.status, 400, 'the right code then fails');
        assert.equal(setCookie(right, '__Host-pl_me'), undefined);
        assert.equal(devicesOf(srv.store).length, 0);
    } finally {
        await srv.stop();
    }
});


test('OOS-1: asking for another address on the same page ends its older request the same whether or not that address has an account', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-02T10:00:00.000Z', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'attacker@example.net'}});
        const probe = async (target, xff) => {
            const own = await ask(srv, 'attacker@example.net', {xff});
            const {code} = lastMail(srv.mailer);
            const before = srv.mailer.sent.length;
            await ask(srv, target, {ask: own.ask, xff});
            if (srv.mailer.sent.length > before) {
                lastMail(srv.mailer);
            }
            const res = await post(srv.base, '/signin/code', {code}, {cookie: own.ask, xff});
            return `${res.status} ${await res.text()}`;
        };
        const known = await probe(ADDRESS, '203.0.113.70');
        const unknown = await probe('nobody@example.org', '203.0.113.71');
        assert.equal(unknown, known);
        assert.ok(known.startsWith('400 ') && textOf(known).includes(WRONG), known.slice(0, 80));
        assert.equal(devicesOf(srv.store, TOM).length, 0, 'the older code signed in nobody');
    } finally {
        await srv.stop();
    }
});


test('the server log names no token, code or address', () => {
    const all = captured.join('\n');
    for (const s of SECRETS) {
        assert.ok(!all.includes(s), 'a token or code in the log');
    }
    assert.doesNotMatch(all, /@example\.(org|net)/i);
});
