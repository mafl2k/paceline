// Sign in with Discord (device sign-in, Task 7; captain accounts, Task 3): makeDiscord against a
// stub fetch, the flows in memory, the config, POST /discord/start and GET /discord/back with a fake
// Discord (no network): the person a Discord account is linked to signs in; any other account signs
// in nobody, also when Discord gives the address of an account (no account attaches itself by
// address); Register with Discord makes a person and its club; Add and Remove on Your account are
// the signed-in person's; the state cookie, the limiter, Discord errors, the notice mail and what is
// stored and logged.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import {startServer, fakeMailer, T, club as activeClub, clubJson, personJson, changes, rows, refuseWrites} from './helpers.mjs';
import {DC_COOKIE, DiscordError, FLOW_MS, FLOWS_MAX, makeDiscord, makeDiscordFlows} from '../discord.mjs';
import {readConfig, modeLine} from '../config.mjs';
import {makeMailer} from '../mailer.mjs';
import {normalizeLoaded} from '../store.mjs';
import {redactPath, logPath} from '../http.mjs';
import {mailContent} from '../mail-content.mjs';
import {esc} from '../pages.mjs';
import {allowSupport, OPERATOR_COOKIE} from '../support.mjs';
import {TOKEN_RE, tokenHash} from '../ids.mjs';
import {addDevice} from '../devices.mjs';
import {newClub} from '../club.mjs';
import {newPerson} from '../people.mjs';
import {addInvite} from '../members.mjs';


// Everything the server logs during this file; the last test checks it for codes, states, ids and addresses.
const captured = [];
for (const k of ['log', 'warn', 'error']) {
    console[k] = (...a) => {
        captured.push(util.format(...a));
    };
}
const SECRETS = new Set();

const PUBLIC_URL = 'https://ttt-beta.example.org';
const ENV = {PUBLIC_URL, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const START = T('2026-11-29T10:00:00.000Z');
const CID = 'k7f3q9x2m4';
const CID2 = 'm4x2k7f3q9';
const CID3 = 'q9x2m4k7f3';
const LENA = 'n3c4b7p2q9';
const TOM = 't5m8r2k4w6';
const ADDRESS = 'captain@example.org';
// made-up Discord user ids
const ID1 = '412345678901234567';
const ID2 = '498765432109876543';
const ID3 = '423456789012345678';
for (const s of [ID1, ID2, ID3, ADDRESS, 'Captain@Example.org', 'spokes@example.org', 'nobody@example.net', 'other@example.net']) {
    SECRETS.add(s);
}
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const DC_CLEARED = `${DC_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
const BUTTON = 'Sign in with Discord';
const NO_ACCOUNT = 'No account is linked to this Discord account. Sign in by mail and add Discord in your account.';
const TOO_MANY = 'Too many tries, wait a bit';
const NO_ANSWER = 'Discord did not answer, sign in by mail instead';
const NOT_YOU = 'Not you? End that device and remove Discord in your account.';
const CANCELLED = 'Discord sign-in was cancelled.';
const LINK_CANCELLED = 'Add Discord was cancelled. Nothing was added.';


// A Discord without a network: `answers` maps a code to what identify gives (an Error is thrown;
// an unknown code throws DiscordError). `calls` collects the codes identify got.
function fakeDiscord(answers = {}) {
    const d = {
        calls: [],
        authorizeUrl: s => 'https://discord.test/a?state=' + s,
        async identify(code) {
            d.calls.push(code);
            const a = answers[code];
            if (a instanceof Error) {
                throw a;
            }
            if (a === undefined) {
                throw new DiscordError('unknown code');
            }
            return a;
        },
    };
    return d;
}


async function setup({discord = fakeDiscord(), env = {}, refuse = false, prepare} = {}) {
    const clock = {now: START};
    const mailer = fakeMailer({refuse});
    const srv = await startServer({env: {...ENV, ...env}, clock, mailer, discord, prepare});
    return {...srv, clock, mailer, discord};
}


// A person (confirmed), stored when not there yet; `discord` is its link ({id, at}) or left out.
function seedPerson(store, {pid = LENA, name = 'Lena', email = ADDRESS, discord} = {}) {
    if (store.person(pid) === null) {
        const p = newPerson({id: pid, name, email, now: START - 30 * 86400000, confirmed: true});
        if (discord !== undefined) {
            p.discord = discord;
        }
        store.createPerson(p);
    }
    return pid;
}

// An active club (helpers' club(), without the address of before) with `pid` its Club person (made
// by seedPerson with `person`, Lena by default; `discord` goes on that person).
function seed(store, {id = CID, name = 'Kettenfett RC', createdAt = '2026-11-01T10:00:00.000Z', pid = LENA, person = {}, discord} = {}) {
    seedPerson(store, {pid, ...person, discord});
    const c = activeClub({id, name, createdAt});
    delete c.email;
    delete c.discord;
    c.startedBy = pid;
    c.members = [{pid, role: 'club', teams: [], at: createdAt}];
    store.create(c);
}

const textOf = s => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');

const get = (base, p, {cookie, xff, ua = MAC_CHROME} = {}) => fetch(base + p, {
    redirect: 'manual', headers: {'user-agent': ua, ...(cookie ? {cookie} : {}), ...(xff ? {'x-forwarded-for': xff} : {})},
});

const post = (base, p, form = {}, {cookie, site, ua = MAC_CHROME} = {}) => fetch(base + p, {
    method: 'POST', redirect: 'manual',
    headers: {
        'content-type': 'application/x-www-form-urlencoded', 'user-agent': ua,
        ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {}),
    },
    body: new URLSearchParams(form).toString(),
});

const setCookie = (res, name) => res.headers.getSetCookie().find(l => l.startsWith(`${name}=`));

// The __Host-pl_me an answer sets, as a Cookie pair, and its token.
function meCookieOf(res) {
    const line = setCookie(res, '__Host-pl_me');
    assert.ok(line, 'a __Host-pl_me cookie');
    const m = ME_RE.exec(line);
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return {pair: line.split(';')[0], token: m[1]};
}

// POST /discord/start: the state (from the fake authorize URL) and the state cookie as a Cookie pair.
async function begin(srv, {purpose = 'signin', cookie} = {}) {
    const res = await post(srv.base, '/discord/start', {purpose}, {cookie});
    assert.equal(res.status, 303);
    const loc = res.headers.get('location');
    const state = /^https:\/\/discord\.test\/a\?state=([A-Za-z0-9_-]{22})$/.exec(loc)?.[1];
    assert.ok(state, loc);
    assert.equal(setCookie(res, DC_COOKIE), `${DC_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
    SECRETS.add(state);
    return {state, dc: `${DC_COOKIE}=${state}`};
}

// GET /discord/back with the query `q` (left-out keys are not sent).
function back(srv, q, opts = {}) {
    const query = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined)).toString();
    return get(srv.base, `/discord/back${query ? `?${query}` : ''}`, opts);
}

// begin, then back with code `code`.
async function signInWith(srv, code = 'c1', {cookie, xff} = {}) {
    const {state, dc} = await begin(srv, {cookie});
    const res = await back(srv, {code, state}, {cookie: cookie ? `${cookie}; ${dc}` : dc, xff});
    return {res, state, dc};
}

// A person's devices.
const devices = (store, pid = LENA) => store.person(pid).tokens.filter(tk => tk.kind === 'device');
const notices = mailer => mailer.sent.filter(m => m.kind === 'way-notice');
const personOf = (srv, pid = LENA) => JSON.parse(personJson(srv.server.db, pid));


// A device of person `pid` signed in by mail now, as a mail sign-in leaves it: its cookie pair,
// working in club `cid` when given.
function deviceCookie(store, pid = LENA, cid = null) {
    let plain;
    store.changePerson(pid, p => {
        plain = addDevice(p, {label: 'Chrome on Mac', via: 'mail'}, START).token;
    });
    SECRETS.add(plain);
    return `__Host-pl_me=${plain}${cid ? `; __Host-pl_at=${cid}` : ''}`;
}



// ---- makeDiscord (stub fetch) ----

const CFG = {discord: {user: '1300000000000000001', pass: 'made-up-client-secret'}, publicUrl: PUBLIC_URL};
const REDIRECT = `${PUBLIC_URL}/discord/back`;
const ACCESS = 'made-up-access-token-0123456789';
SECRETS.add(ACCESS);
SECRETS.add(CFG.discord.pass);

// A fetch that answers the token call with `token` and the user call with `me` (status, body).
function stubFetch({token = {status: 200, body: {access_token: ACCESS, token_type: 'Bearer'}}, me = {status: 200, body: {id: ID1, username: 'made_up_name', avatar: 'a1b2c3made', email: 'Captain@Example.org', verified: true}}, fail = null} = {}) {
    const calls = [];
    const f = async (url, init = {}) => {
        calls.push({url: String(url), init});
        if (fail) {
            throw fail;
        }
        const r = String(url) === 'https://discord.com/api/oauth2/token' ? token : me;
        return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}});
    };
    f.calls = calls;
    return f;
}


test('makeDiscord: null without the Discord pair or without PUBLIC_URL; the authorize URL', () => {
    assert.equal(makeDiscord({cfg: {discord: null, publicUrl: PUBLIC_URL}}), null);
    assert.equal(makeDiscord({cfg: {discord: CFG.discord, publicUrl: null}}), null);
    const d = makeDiscord({cfg: CFG, fetch: stubFetch()});
    assert.equal(d.authorizeUrl('AbCdEfGhIjKlMnOpQrStUv'),
        'https://discord.com/oauth2/authorize?response_type=code&client_id=1300000000000000001&scope=identify%20email'
        + '&state=AbCdEfGhIjKlMnOpQrStUv&redirect_uri=https%3A%2F%2Fttt-beta.example.org%2Fdiscord%2Fback');
});


test('makeDiscord identify: the token request holds the grant, the code and the redirect URI; then the user with the bearer token', async () => {
    const f = stubFetch();
    const d = makeDiscord({cfg: CFG, fetch: f});
    const who = await d.identify('made-up-code-1');
    assert.deepEqual(who, {id: ID1, email: 'Captain@Example.org', verified: true});
    assert.equal(f.calls.length, 2);
    const [tok, me] = f.calls;
    assert.equal(tok.url, 'https://discord.com/api/oauth2/token');
    assert.equal(tok.init.method, 'POST');
    assert.equal(new Headers(tok.init.headers).get('content-type'), 'application/x-www-form-urlencoded');
    const body = new URLSearchParams(String(tok.init.body));
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'made-up-code-1');
    assert.equal(body.get('redirect_uri'), REDIRECT);
    assert.equal(body.get('client_id'), CFG.discord.user);
    assert.equal(body.get('client_secret'), CFG.discord.pass);
    assert.ok(tok.init.signal instanceof AbortSignal, 'the token call has a timeout');
    assert.equal(me.url, 'https://discord.com/api/users/@me');
    assert.equal((me.init.method ?? 'GET').toUpperCase(), 'GET');
    assert.equal(new Headers(me.init.headers).get('authorization'), `Bearer ${ACCESS}`);
    assert.ok(me.init.signal instanceof AbortSignal, 'the user call has a timeout');
    // no address, or one Discord has not verified: never verified
    const noMail = await makeDiscord({cfg: CFG, fetch: stubFetch({me: {status: 200, body: {id: ID2, verified: true}}})}).identify('c');
    assert.deepEqual(noMail, {id: ID2, email: null, verified: false});
    const unverified = await makeDiscord({cfg: CFG, fetch: stubFetch({me: {status: 200, body: {id: ID2, email: 'other@example.net', verified: false}}})}).identify('c');
    assert.deepEqual(unverified, {id: ID2, email: 'other@example.net', verified: false});
});


test('makeDiscord identify: a non-2xx, a network error or timeout and a malformed answer throw DiscordError, without the token', async () => {
    const refused = async (opts, what) => {
        const d = makeDiscord({cfg: CFG, fetch: stubFetch(opts)});
        await assert.rejects(d.identify('made-up-code-2'), e => {
            assert.ok(e instanceof DiscordError, `${what}: ${e?.name}`);
            assert.ok(!String(e.message).includes(ACCESS) && !String(e.message).includes(CFG.discord.pass), what);
            return true;
        });
    };
    await refused({token: {status: 401, body: {error: 'invalid_grant'}}}, 'a 401 from the token call');
    await refused({token: {status: 429, body: {message: 'You are being rate limited.'}}}, 'a 429 from the token call');
    await refused({me: {status: 401, body: {}}}, 'a 401 from the user call');
    await refused({me: {status: 500, body: 'oops'}}, 'a 500 from the user call');
    await refused({fail: Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'})}, 'a timeout');
    await refused({fail: new TypeError('fetch failed')}, 'a network error');
    await refused({token: {status: 200, body: 'not json'}}, 'a token answer that is no JSON');
    await refused({token: {status: 200, body: {token_type: 'Bearer'}}}, 'no access token');
    await refused({me: {status: 200, body: {email: ADDRESS, verified: true}}}, 'no id');
    await refused({me: {status: 200, body: {id: 412345678901234567, email: ADDRESS, verified: true}}}, 'an id that is no string');
    await refused({me: {status: 200, body: {id: '../x', email: ADDRESS, verified: true}}}, 'an id that is no number');
    const d = makeDiscord({cfg: CFG, fetch: stubFetch()});
    await assert.rejects(d.identify(''), DiscordError, 'no code');
});


// ---- the flows ----

test('makeDiscordFlows: a state of 22 characters for 10 minutes, taken once; at most 200, the oldest goes; registrations', () => {
    const flows = makeDiscordFlows();
    const s = flows.start({purpose: 'signin', now: START});
    assert.match(s, TOKEN_RE);
    assert.deepEqual(flows.take(s, START + 1000), {provider: 'discord', purpose: 'signin', pid: null, back: null, next: null, name: null});
    assert.equal(flows.take(s, START + 1000), null, 'once');
    const l = flows.start({purpose: 'link', pid: LENA, back: '/account', now: START});
    assert.deepEqual(flows.take(l, START + FLOW_MS - 1), {provider: 'discord', purpose: 'link', pid: LENA, back: '/account', next: null, name: null});
    // a sign-in from an invite page keeps where it goes back to (captain accounts Task 7)
    const i = flows.start({purpose: 'signin', next: '/i/AbCdEfGhIjKlMnOpQrStUv', now: START});
    assert.deepEqual(flows.take(i, START + 1000), {provider: 'discord', purpose: 'signin', pid: null, back: null, next: '/i/AbCdEfGhIjKlMnOpQrStUv', name: null});
    // a flow to Google keeps that (captain accounts Task 10: one store for both ways)
    const g = flows.start({provider: 'google', purpose: 'register', now: START});
    assert.equal(flows.take(g, START + 1000).provider, 'google');
    assert.throws(() => flows.start({provider: 'other', purpose: 'signin', now: START}));
    const late = flows.start({purpose: 'signin', now: START});
    assert.equal(flows.take(late, START + FLOW_MS), null, 'expired after 10 minutes');
    assert.equal(flows.take('x', START), null);
    assert.equal(flows.take(undefined, START), null);
    assert.throws(() => flows.start({purpose: 'other', now: START}));

    const first = flows.start({purpose: 'signin', now: START});
    for (let i = 0; i < FLOWS_MAX; i++) {
        flows.start({purpose: 'register', now: START});
    }
    assert.equal(FLOWS_MAX, 200);
    assert.equal(flows.take(first, START), null, 'the oldest went');

    const swept = makeDiscordFlows();
    swept.start({purpose: 'signin', now: START});
    const key = swept.putRegistration({provider: 'discord', key: ID1, email: ADDRESS, now: START});
    assert.match(key, TOKEN_RE);
    assert.deepEqual(swept.getRegistration(key, START + FLOW_MS - 1), {provider: 'discord', key: ID1, email: ADDRESS});
    assert.equal(swept.getRegistration(key, START + FLOW_MS), null);
    assert.equal(swept.getRegistration('nope', START), null);
    assert.equal(swept.sweep(START + 1), 0);
    assert.equal(swept.sweep(START + FLOW_MS), 2, 'the flow and the registration');
});


// ---- config ----

test('readConfig: DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET both or neither; the start log says discord on or off', () => {
    const DATA_DIR = '/tmp/paceline-config-test';
    assert.equal(readConfig({DATA_DIR}).discord, null);
    const both = {DATA_DIR, PUBLIC_URL, DISCORD_CLIENT_ID: '1300000000000000001', DISCORD_CLIENT_SECRET: 'made-up-client-secret'};
    assert.deepEqual(readConfig(both).discord, {user: '1300000000000000001', pass: 'made-up-client-secret'});
    assert.throws(() => readConfig({DATA_DIR, DISCORD_CLIENT_ID: '1300000000000000001'}), /DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET must be set together/);
    assert.throws(() => readConfig({DATA_DIR, DISCORD_CLIENT_SECRET: 'made-up-client-secret'}), /must be set together/);
    const on = modeLine(readConfig(both));
    assert.match(on, /; discord: on(;|$)/);
    assert.ok(!on.includes('made-up-client-secret') && !on.includes('1300000000000000001'));
    assert.match(modeLine(readConfig({DATA_DIR})), /; discord: off(;|$)/);
    assert.match(modeLine(readConfig({...both, PUBLIC_URL: ''})), /; discord: off \(PUBLIC_URL unset\)(;|$)/);
});


// ---- off ----

test('Discord off: no button on the Sign in page, /discord/start and /discord/back answer 404', async () => {
    const clock = {now: START};
    for (const env of [ENV, {...ENV, PUBLIC_URL: '', DISCORD_CLIENT_ID: '1300000000000000001', DISCORD_CLIENT_SECRET: 'made-up-client-secret'}]) {
        const srv = await startServer({env, clock, mailer: fakeMailer()});
        try {
            assert.equal(srv.server.discord, null);
            const page = await get(srv.base, '/signin');
            const body = await page.text();
            assert.equal(page.status, 200);
            assert.ok(!body.includes(BUTTON));
            assert.doesNotMatch(body, /\/discord\//);
            assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/);
            assert.equal((await post(srv.base, '/discord/start', {purpose: 'signin'})).status, 404);
            assert.equal((await get(srv.base, '/discord/back?code=c1&state=AbCdEfGhIjKlMnOpQrStUv')).status, 404);
            assert.equal((await get(srv.base, '/discord/start')).status, 404);
        } finally {
            await srv.stop();
        }
    }
});


test('Discord on from the config: the Sign in page has the button; /discord/start goes to discord.com with the state', async () => {
    const srv = await startServer({env: {...ENV, DISCORD_CLIENT_ID: '1300000000000000001', DISCORD_CLIENT_SECRET: 'made-up-client-secret'},
        clock: {now: START}, mailer: fakeMailer()});
    try {
        const page = await get(srv.base, '/signin');
        const body = await page.text();
        assert.match(body, /<form method="post" action="\/discord\/start"><input type="hidden" name="purpose" value="signin"><button[^>]*type="submit">[^<]*Sign in with Discord<\/button><\/form>/);
        assert.doesNotMatch(body, /<script/i);
        // the form posts here and is sent on to discord.com: form-action must allow that redirect
        assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
        const res = await post(srv.base, '/discord/start', {purpose: 'signin'});
        assert.equal(res.status, 303);
        const loc = new URL(res.headers.get('location'));
        assert.equal(loc.origin + loc.pathname, 'https://discord.com/oauth2/authorize');
        assert.equal(loc.searchParams.get('scope'), 'identify email');
        assert.equal(loc.searchParams.get('redirect_uri'), REDIRECT);
        const state = loc.searchParams.get('state');
        assert.match(state, TOKEN_RE);
        SECRETS.add(state);
        assert.equal(setCookie(res, DC_COOKIE), `${DC_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
    } finally {
        await srv.stop();
    }
});




// ---- POST /discord/start ----

test('POST /discord/start: same origin, a known purpose; link needs a signed-in person (the operator gets 403)', async () => {
    const srv = await setup({env: {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'}});
    try {
        seed(srv.store);
        assert.equal((await post(srv.base, '/discord/start', {purpose: 'signin'}, {site: 'cross-site'})).status, 403);
        assert.equal((await post(srv.base, '/discord/start', {purpose: 'other'})).status, 400);
        assert.equal((await post(srv.base, '/discord/start', {})).status, 400);
        assert.equal((await get(srv.base, '/discord/start')).status, 405);
        // link without a sign-in: signed out, no flow
        const out = await post(srv.base, '/discord/start', {purpose: 'link'});
        assert.equal(out.status, 403);
        assert.equal(setCookie(out, DC_COOKIE), undefined);
        // link signed in as Lena: the flow carries her and comes back to Your account; a `club`
        // field (a page of before) changes nothing
        const cookie = deviceCookie(srv.store);
        for (const club of [undefined, CID2]) {
            // (an invite field is a sign-in's only: a link never goes back to an invite)
            const res = await post(srv.base, '/discord/start', {purpose: 'link', invite: 'AbCdEfGhIjKlMnOpQrStUv', ...(club ? {club} : {})}, {cookie});
            assert.equal(res.status, 303);
            const state = /state=([A-Za-z0-9_-]{22})$/.exec(res.headers.get('location'))[1];
            SECRETS.add(state);
            assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'discord', purpose: 'link', pid: LENA, back: '/account', next: null, name: null});
        }
        // the operator view: 403, no flow
        srv.store.change(CID, c => {
            allowSupport(c, '', START);
        });
        const op = srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, START);
        SECRETS.add(op);
        const barred = await post(srv.base, '/discord/start', {purpose: 'link'}, {cookie: `${OPERATOR_COOKIE}=${op}`});
        assert.equal(barred.status, 403);
        assert.match(textOf(await barred.text()), /Not in the operator view\./);
        assert.equal(setCookie(barred, DC_COOKIE), undefined);
    } finally {
        await srv.stop();
    }
});


// ---- GET /discord/back: forged, missing and expired returns ----

test('GET /discord/back: a state mismatch, a missing cookie or an expired flow signs in nobody and asks Discord nothing', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const before = changes(srv.server.db);
        const a = await begin(srv);
        const b = await begin(srv);
        const tries = [
            ['mismatch', {code: 'c1', state: b.state}, a.dc],
            ['no cookie', {code: 'c1', state: a.state}, undefined],
            ['no state', {code: 'c1'}, a.dc],
        ];
        for (const [what, q, cookie] of tries) {
            const res = await back(srv, q, {cookie});
            assert.equal(res.status, 400, what);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined, what);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, `${what}: the state cookie is cleared`);
            assert.match(textOf(await res.text()), /Sign in/, what);
        }
        // expired: 10 minutes after the start
        srv.clock.now = START + FLOW_MS;
        const late = await back(srv, {code: 'c1', state: a.state}, {cookie: a.dc});
        assert.equal(late.status, 400);
        assert.equal(setCookie(late, '__Host-pl_me'), undefined);
        assert.deepEqual(srv.discord.calls, [], 'Discord was never asked');
        assert.equal(changes(srv.server.db), before, 'nothing stored');
        assert.equal(devices(srv.store).length, 0);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('GET /discord/back without a flow (a link preview, a scanner) signs in nobody (Review Focus 1)', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        for (const p of ['/discord/back', '/discord/back?code=c1', '/discord/back?code=c1&state=AbCdEfGhIjKlMnOpQrStUv']) {
            const res = await get(srv.base, p, {cookie: `${DC_COOKIE}=AbCdEfGhIjKlMnOpQrStUv`});
            assert.equal(res.status, 400, p);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined, p);
        }
        assert.deepEqual(srv.discord.calls, []);
        assert.equal(devices(srv.store).length, 0);
    } finally {
        await srv.stop();
    }
});


// ---- signing in ----

test('a linked Discord account signs in its person (both of Lena\'s clubs on the picker), logs device-signin-discord on the person and mails "Chrome on Mac signed in to your Paceline account with Discord."', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: 'other@example.net', verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-02T10:00:00.000Z'});
        const clubs = [clubJson(srv.server.db, CID), clubJson(srv.server.db, CID2)];
        const {res} = await signInWith(srv);
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const {pair, token} = meCookieOf(res);
        const lena = srv.store.person(LENA);
        const ds = devices(srv.store);
        assert.equal(ds.length, 1);
        assert.deepEqual({hash: ds[0].hash, via: ds[0].via, label: ds[0].label}, {hash: tokenHash(token), via: 'discord', label: 'Chrome on Mac'});
        assert.deepEqual(lena.log.at(-1), {at: new Date(START).toISOString(), what: 'device-signin-discord', label: 'Chrome on Mac', by: LENA});
        assert.deepEqual(lena.discord, {id: ID1, at: '2026-11-20T10:00:00.000Z'}, 'the link stays as it was');
        assert.equal(lena.email, ADDRESS, 'Discord\'s address changes nothing');
        assert.deepEqual([clubJson(srv.server.db, CID), clubJson(srv.server.db, CID2)], clubs, 'the clubs are not touched');
        assert.deepEqual(srv.discord.calls, ['c1']);
        // the notice: one mail to her address, under its own budget (apart from the sign-in mails),
        // the start page only
        const sent = notices(srv.mailer);
        assert.equal(srv.mailer.sent.length, 1);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, ADDRESS);
        assert.equal(sent[0].budget, 'notice');
        assert.ok(sent[0].text.includes('Chrome on Mac signed in to your Paceline account with Discord.'), sent[0].text);
        assert.ok(!sent[0].text.includes('Kettenfett'), 'no club named');
        assert.ok(sent[0].text.includes(NOT_YOU), sent[0].text);
        const links = sent[0].text.match(/https?:\/\/\S+/g);
        assert.deepEqual(links, [`${PUBLIC_URL}/`], 'the start page, no sign-in link');
        assert.doesNotMatch(sent[0].html, /\/(s|m|t)\/[A-Za-z0-9_-]{22}/);
        assert.ok(!sent[0].text.includes(token));
        // two clubs and none chosen: /manage goes on to the picker with both
        const manage = await get(srv.base, '/manage', {cookie: pair});
        assert.deepEqual([manage.status, manage.headers.get('location')], [303, '/']);
        const picker = textOf(await (await get(srv.base, '/', {cookie: pair})).text());
        assert.ok(picker.includes('Your clubs') && picker.includes('Kettenfett RC') && picker.includes('Spokesmen CC'), picker);
        // Your account lists the device as a Discord sign-in
        const settings = textOf(await (await get(srv.base, '/account', {cookie: `${pair}; __Host-pl_at=${CID}`})).text());
        assert.match(settings, /Signed in with Discord/);
    } finally {
        await srv.stop();
    }
});


test('an unlinked account is "No account is linked to this Discord account. Sign in by mail and add Discord in your account.", also when its verified address is Lena\'s (no account attaches by address)', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'Captain@Example.org', verified: true},
        c2: {id: ID2, email: ADDRESS, verified: false},
        c3: {id: ID2, email: 'nobody@example.net', verified: true},
        c4: {id: ID2, email: null, verified: false},
    })});
    try {
        seed(srv.store, {discord: {id: ID3, at: '2026-11-20T10:00:00.000Z'}});
        const before = changes(srv.server.db);
        const lena = personJson(srv.server.db, LENA);
        for (const code of ['c1', 'c2', 'c3', 'c4']) {
            const {res} = await signInWith(srv, code);
            assert.equal(res.status, 200, code);
            const body = await res.text();
            assert.ok(textOf(body).includes(NO_ACCOUNT), code);
            assert.ok(body.includes(BUTTON), 'the Sign in page with its Discord button');
            assert.equal(setCookie(res, '__Host-pl_me'), undefined, code);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, code);
        }
        assert.equal(personJson(srv.server.db, LENA), lena, 'nothing linked to Lena');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(changes(srv.server.db), before, 'nothing stored');
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('the 21st Discord return in an hour from one client gets "Too many tries"', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        for (let i = 0; i < 20; i++) {
            assert.equal((await back(srv, {code: 'c1'}, {xff: '203.0.113.7'})).status, 400);
        }
        const {res} = await signInWith(srv, 'c1', {xff: '203.0.113.7'});
        assert.equal(res.status, 429);
        assert.ok(textOf(await res.text()).includes(TOO_MANY));
        assert.equal(setCookie(res, '__Host-pl_me'), undefined);
        assert.deepEqual(srv.discord.calls, []);
        // another client is not held back; an hour later this one is not either
        assert.equal((await back(srv, {code: 'c1'}, {xff: '203.0.113.8'})).status, 400);
        srv.clock.now = START + 3600 * 1000;
        const later = await signInWith(srv, 'c1', {xff: '203.0.113.7'});
        assert.equal(later.res.status, 303);
        meCookieOf(later.res);
    } finally {
        await srv.stop();
    }
});


test('a Discord error: "Discord did not answer", nothing stored', async () => {
    const srv = await setup({discord: fakeDiscord({c1: new DiscordError('discord: 429')})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const before = changes(srv.server.db);
        const {res} = await signInWith(srv);
        assert.equal(res.status, 502);
        assert.ok(textOf(await res.text()).includes(NO_ANSWER));
        assert.equal(setCookie(res, '__Host-pl_me'), undefined);
        assert.equal(changes(srv.server.db), before);
        assert.equal(srv.mailer.sent.length, 0);
        // a return without a code is a Cancel, no outage: its own test (M1)
    } finally {
        await srv.stop();
    }
});


test('through the real makeDiscord (stub fetch): no Discord token, name, avatar or address is stored or logged', async () => {
    const f = stubFetch({me: {status: 200, body: {id: ID2, username: 'made_up_name', global_name: 'Made Up', avatar: 'a1b2c3made', email: 'Other@Example.net', verified: true}}});
    const discord = makeDiscord({cfg: CFG, fetch: f});
    const srv = await setup({discord});
    try {
        seed(srv.store, {discord: {id: ID2, at: '2026-11-20T10:00:00.000Z'}});
        const res = await post(srv.base, '/discord/start', {purpose: 'signin'});
        const state = new URL(res.headers.get('location')).searchParams.get('state');
        SECRETS.add(state);
        const done = await back(srv, {code: 'made-up-code-3', state}, {cookie: `${DC_COOKIE}=${state}`});
        assert.equal(done.status, 303);
        meCookieOf(done);
        const json = personJson(srv.server.db, LENA) + clubJson(srv.server.db, CID);
        for (const s of [ACCESS, 'made_up_name', 'Made Up', 'a1b2c3made', 'Other@Example.net', 'made-up-code-3']) {
            assert.ok(!json.includes(s), s);
            assert.ok(!captured.some(l => l.includes(s)), `${s} in the log`);
        }
        assert.deepEqual(personOf(srv).discord, {id: ID2, at: '2026-11-20T10:00:00.000Z'});
        SECRETS.add('made-up-code-3');
        SECRETS.add('Other@Example.net');
    } finally {
        await srv.stop();
    }
});


test('a renew sends no notice', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: null, verified: false}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const {res} = await signInWith(srv);
        const {pair} = meCookieOf(res);
        assert.equal(notices(srv.mailer).length, 1);
        srv.clock.now = START + 25 * 3600 * 1000;
        assert.equal((await get(srv.base, '/manage', {cookie: pair})).status, 200);
        assert.equal(devices(srv.store)[0].usedAt, new Date(srv.clock.now).toISOString(), 'renewed');
        assert.equal(srv.mailer.sent.length, 1, 'no second mail');
    } finally {
        await srv.stop();
    }
});


test('the notice is skipped over its budget; the sign-in works and the person\'s log shows it', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: null, verified: false}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        srv.mailer.refuse = true;
        const logged = captured.length;
        const {res} = await signInWith(srv);
        assert.equal(res.status, 303);
        const {pair} = meCookieOf(res);
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(captured.slice(logged), [], 'skipped silently');
        assert.equal(srv.store.person(LENA).log.at(-1).what, 'device-signin-discord');
        const settings = textOf(await (await get(srv.base, '/account', {cookie: pair})).text());
        assert.match(settings, /Signed in with Discord/);
    } finally {
        await srv.stop();
    }
});


test('normalizeLoaded leaves a club\'s discord and discordOff as stored (only the accounts conversion reads them)', () => {
    const old = {...activeClub(), email: ADDRESS, discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}, discordOff: true};
    const c = structuredClone(old);
    normalizeLoaded(c, START);
    assert.deepEqual({email: c.email, discord: c.discord, discordOff: c.discordOff}, {email: old.email, discord: old.discord, discordOff: true});
    const none = activeClub();
    delete none.discord;
    normalizeLoaded(none, START);
    assert.equal(Object.hasOwn(none, 'discord'), false, 'no discord: null is added any more');
    const odd = {...activeClub(), discordOff: 'yes'};
    normalizeLoaded(odd, START);
    assert.equal(odd.discordOff, 'yes', 'left alone');
});


test('the query of /discord/back never reaches the server log', async () => {
    assert.equal(redactPath('/discord/back?code=made-up-code-4&state=AbCdEfGhIjKlMnOpQrStUv'), '/discord/back');
    assert.equal(logPath('/discord/back?code=made-up-code-4&state=AbCdEfGhIjKlMnOpQrStUv'), '/discord/back');
    // a failure while the return is handled: the error line names the path only
    const srv = await setup({discord: fakeDiscord({'made-up-code-4': new TypeError('boom')})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const logged = captured.length;
        const {res, state} = await signInWith(srv, 'made-up-code-4');
        assert.equal(res.status, 500);
        const lines = captured.slice(logged).join('\n');
        assert.match(lines, /request failed: GET \/discord\/back: TypeError/);
        assert.ok(!lines.includes('made-up-code-4') && !lines.includes(state), lines);
        SECRETS.add('made-up-code-4');
    } finally {
        await srv.stop();
    }
});


test('the notice mail: the device and the way, Not you, the start page as its one link', () => {
    const m = mailContent('way-notice', {label: 'Safari on iPhone', way: 'Discord', link: `${PUBLIC_URL}/`},
        {publicUrl: PUBLIC_URL, privacyContact: null});
    assert.equal(m.subject, 'Paceline: signed in with Discord');
    assert.ok(m.text.startsWith('Safari on iPhone signed in to your Paceline account with Discord.'), m.text);
    assert.ok(m.text.includes(NOT_YOU));
    assert.match(m.html, new RegExp(`href="${PUBLIC_URL}/"`));
    assert.doesNotMatch(m.html, /href="(?!https:\/\/ttt-beta\.example\.org\/")/);
});


// ---- Register with Discord (Task 8; captain accounts: a person and its club) ----

const REG_BUTTON = 'Register with Discord';
const UNVERIFIED = 'Discord has not verified this account\'s address. Verify it in Discord, or register with the form below.';
const WELCOME = 'Spokesmen CC is set up; you can also sign in by mail';
const TODAY_FULL = 'This connection has started 3 clubs today, the most it can. Try again tomorrow.';
const ADDRESS_TAKEN = 'This address has a Paceline account: sign in by mail and add Discord in your account';
const ALREADY_LINKED = 'This Discord account belongs to a Paceline account: sign in with Discord.';
const REG_BUTTON_RE = /<form method="post" action="\/discord\/start"><input type="hidden" name="purpose" value="register"><button[^>]*type="submit">[^<]*Register with Discord<\/button><\/form>/;
const REG_FORM = {discord: '1', name: 'Spokesmen CC', person: 'Tom', tz: 'Europe/Berlin', riders: 'on'};
const welcomes = mailer => mailer.sent.filter(m => m.kind === 'welcome');
const clubsNamed = (srv, name) => srv.store.active().filter(c => c.name === name);

// begin a register flow and come back with `code`: the answer of the return.
async function registerBack(srv, code = 'r1', {xff} = {}) {
    const {state, dc} = await begin(srv, {purpose: 'register'});
    return back(srv, {code, state}, {cookie: dc, xff});
}

// The registration cookie of a verified return (303 to /register?discord=1), as a Cookie pair.
function registrationOf(res) {
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/register?discord=1');
    const line = setCookie(res, DC_COOKIE);
    const m = new RegExp(`^${DC_COOKIE}=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600$`).exec(line ?? '');
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return `${DC_COOKIE}=${m[1]}`;
}


test('the start page and /register show Register with Discord while Discord is on and registration open; the CSP allows discord.com there', async () => {
    const srv = await setup();
    try {
        for (const p of ['/', '/register']) {
            const page = await get(srv.base, p);
            const body = await page.text();
            assert.equal(page.status, 200, p);
            assert.match(body, REG_BUTTON_RE, p);
            assert.doesNotMatch(body, /<script/i);
            assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/, p);
        }
    } finally {
        await srv.stop();
    }
    // Discord off: no button, no wider CSP
    const off = await setup({discord: null});
    try {
        for (const p of ['/', '/register']) {
            const page = await get(off.base, p);
            const body = await page.text();
            assert.equal(page.status, 200, p);
            assert.ok(!body.includes(REG_BUTTON), p);
            assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/, p);
        }
    } finally {
        await off.stop();
    }
});


test('register with Discord: a verified address without an account makes the person (Discord linked) and an active club in one write, signs in, one welcome mail, no notice; "Your name" required', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        const reg = registrationOf(await registerBack(srv));
        // the form shows the address fixed: as text, no field to type it in; "Your name" to fill
        const form = await get(srv.base, '/register?discord=1', {cookie: reg});
        const body = await form.text();
        assert.equal(form.status, 200);
        assert.ok(textOf(body).includes('spokes@example.org'), 'the address is shown');
        assert.doesNotMatch(body, /name="email"/);
        assert.match(body, /<input type="hidden" name="discord" value="1">/);
        assert.match(body, /name="name"/);
        assert.match(body, /<input type="text" name="person" value="" maxlength="60" required autocomplete="name">/);
        assert.match(body, /<select name="tz"/);
        assert.match(body, /name="riders"/);
        assert.ok(!body.includes(REG_BUTTON), 'no second Discord button');
        assert.equal(srv.mailer.sent.length, 0);

        // "Your name" left empty: told on the form, nothing stored
        const {person, ...noName} = REG_FORM;
        assert.ok(person);
        const nameless = await post(srv.base, '/register', noName, {cookie: reg});
        assert.equal(nameless.status, 400);
        assert.ok(textOf(await nameless.text()).includes('Your name: 1 to 60 characters.'));
        assert.deepEqual(srv.store.people(), []);
        assert.equal(srv.store.activeCount(), 0);

        const writes = changes(srv.server.db);
        const res = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'the registration cookie goes');
        const {pair, token} = meCookieOf(res);

        const [club] = clubsNamed(srv, 'Spokesmen CC');
        assert.ok(club, 'an active club');
        assert.equal(club.status, 'active');
        assert.equal(club.tz, 'Europe/Berlin');
        assert.equal(club.confirmedAt, new Date(START).toISOString());
        assert.equal(Object.hasOwn(club, 'email') || Object.hasOwn(club, 'discord'), false);
        assert.equal(club.tokens.length, 0, 'no club link');
        const tom = srv.store.personByDiscord(ID1);
        assert.ok(tom, 'a person with Discord linked');
        assert.deepEqual({name: tom.name, email: tom.email, discord: tom.discord, confirmedAt: tom.confirmedAt},
            {name: 'Tom', email: 'spokes@example.org', discord: {id: ID1, at: new Date(START).toISOString()}, confirmedAt: new Date(START).toISOString()});
        assert.deepEqual(club.members.map(m => [m.pid, m.role]), [[tom.id, 'club']]);
        assert.equal(club.startedBy, tom.id);
        assert.deepEqual(tom.log.map(l => [l.what, l.by]), [['discord-added', tom.id], ['device-signin-discord', tom.id]], 'every entry names who');
        assert.deepEqual(devices(srv.store, tom.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'discord']]);
        // stored as it is in memory: person and club in one write, the sign-in in a second
        assert.deepEqual(personOf(srv, tom.id).discord, tom.discord);
        assert.equal(changes(srv.server.db) - writes, 2 + 1, 'the person row and the club row together, then the device');

        // one welcome mail to the address, budget 'new'; no notice
        assert.equal(srv.mailer.sent.length, 1);
        const [w] = welcomes(srv.mailer);
        assert.equal(w.to, 'spokes@example.org');
        assert.equal(w.budget, 'new');
        assert.ok(w.text.includes(WELCOME), w.text);
        assert.deepEqual(notices(srv.mailer), []);

        // the device opens the club
        const manage = await get(srv.base, '/manage', {cookie: pair});
        assert.equal(manage.status, 200);
        assert.ok((await manage.text()).includes('Spokesmen CC'));
    } finally {
        await srv.stop();
    }
});


test('register with Discord: person and club in one write: paceline.db refusing the club row stores no person, no club and signs in nobody', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        const reg = registrationOf(await registerBack(srv));
        const undo = refuseWrites(srv.server.db, 'clubs', ['INSERT']);
        let res;
        try {
            res = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        } finally {
            undo();
        }
        assert.notEqual(res.status, 303);
        await res.text();
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        assert.deepEqual(rows(srv.server.db, 'SELECT pid FROM people'), [], 'no person row');
        assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM clubs'), []);
        assert.deepEqual([srv.store.people(), srv.store.active()], [[], []], 'nor in memory');
        assert.equal(srv.store.personByDiscord(ID1), null);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: the typed email field is ignored', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        const reg = registrationOf(await registerBack(srv));
        const res = await post(srv.base, '/register', {...REG_FORM, email: 'other@example.net'}, {cookie: reg});
        assert.equal(res.status, 303);
        meCookieOf(res);
        assert.equal(srv.store.personByDiscord(ID1).email, 'spokes@example.org');
        assert.ok(srv.mailer.sent.every(m => m.to === 'spokes@example.org'));
        assert.ok(!JSON.stringify([srv.store.active(), srv.store.people()]).includes('other@example.net'));
    } finally {
        await srv.stop();
    }
});


test('register with Discord: an address Discord has not verified gets the message on the plain form, and no club', async () => {
    const srv = await setup({discord: fakeDiscord({
        r1: {id: ID1, email: ADDRESS, verified: false},
        r2: {id: ID2, email: null, verified: false},
    })});
    try {
        for (const code of ['r1', 'r2']) {
            const res = await registerBack(srv, code);
            const body = await res.text();
            assert.equal(res.status, 200, code);
            assert.ok(body.includes(esc(UNVERIFIED)), code);
            assert.match(body, /<input type="email" name="email"/, 'the plain form');
            assert.match(body, REG_BUTTON_RE, 'with its Discord button');
            assert.match(res.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'no registration');
            assert.ok(!body.includes(ADDRESS), 'the unverified address is not shown');
        }
        assert.equal(srv.store.activeCount(), 0);
        assert.equal(srv.store.pendingCount(), 0);
        assert.deepEqual(srv.store.people(), []);
        assert.equal(srv.mailer.sent.length, 0);
        // a crafted POST without a registration starts nothing either
        const crafted = await post(srv.base, '/register', REG_FORM, {cookie: `${DC_COOKIE}=AbCdEfGhIjKlMnOpQrStUv`});
        assert.equal(crafted.status, 400);
        assert.equal(srv.store.activeCount() + srv.store.pendingCount(), 0);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: Lena\'s address gets "This address has a Paceline account: sign in by mail and add Discord in your account", nothing stored', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID2, email: 'Captain@Example.org', verified: true}})});
    try {
        seed(srv.store);
        const before = [personJson(srv.server.db, LENA), changes(srv.server.db)];
        const res = await registerBack(srv);
        assert.equal(res.status, 409);
        const body = await res.text();
        assert.ok(textOf(body).includes(ADDRESS_TAKEN), textOf(body));
        assert.match(body, /<input type="email" name="email"/, 'the plain form');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'no registration kept');
        assert.equal(setCookie(res, '__Host-pl_me'), undefined);
        assert.deepEqual([personJson(srv.server.db, LENA), changes(srv.server.db)], before, 'nothing stored, Discord not linked to Lena');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: an account already linked gets "This Discord account belongs to a Paceline account: sign in with Discord."; also when it got linked meanwhile', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const writes = changes(srv.server.db);
        const res = await registerBack(srv);
        assert.equal(res.status, 409);
        assert.ok(textOf(await res.text()).includes(ALREADY_LINKED));
        assert.equal(changes(srv.server.db), writes);
        // the registration made while it was free; Lena links it meanwhile; the form's POST is refused
        srv.store.changePerson(LENA, p => {
            p.discord = null;
        });
        const reg = registrationOf(await registerBack(srv));
        srv.store.changePerson(LENA, p => {
            p.discord = {id: ID1, at: '2026-11-29T10:00:00.000Z'};
        });
        const late = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(late.status, 409);
        assert.ok(textOf(await late.text()).includes(ALREADY_LINKED));
        assert.deepEqual(clubsNamed(srv, 'Spokesmen CC'), []);
        assert.equal(srv.store.people().length, 1);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('register with Discord while registration is closed: no button, and the flow gives the closed page', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        // a flow started while open, a registration made while open
        const {state, dc} = await begin(srv, {purpose: 'register'});
        const reg = registrationOf(await registerBack(srv));
        srv.store.setRegistration('closed');
        for (const p of ['/', '/register', '/register?discord=1']) {
            const page = await get(srv.base, p, {cookie: reg});
            const body = await page.text();
            assert.ok(!body.includes(REG_BUTTON), p);
            assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/, p);
        }
        const start = await post(srv.base, '/discord/start', {purpose: 'register'});
        assert.equal(start.status, 200);
        assert.ok(textOf(await start.text()).includes('Registration is closed.'));
        assert.equal(setCookie(start, DC_COOKIE), undefined, 'no flow');
        const late = await back(srv, {code: 'r1', state}, {cookie: dc});
        assert.equal(late.status, 200);
        assert.ok(textOf(await late.text()).includes('Registration is closed.'));
        const posted = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(posted.status, 200);
        assert.ok(textOf(await posted.text()).includes('Registration is closed.'));
        assert.equal(srv.store.activeCount(), 0);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: the registration is used once', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        const reg = registrationOf(await registerBack(srv));
        const first = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(first.status, 303);
        meCookieOf(first);
        const again = await post(srv.base, '/register', {...REG_FORM, name: 'Rollers CC'}, {cookie: reg});
        const body = await again.text();
        assert.equal(again.status, 400);
        assert.ok(textOf(body).includes('This Discord sign-in has expired or was already used. Try again.'));
        assert.match(body, /<input type="email" name="email"/, 'the plain form');
        assert.equal(setCookie(again, '__Host-pl_me'), undefined);
        assert.equal(srv.store.activeCount(), 1);
        assert.deepEqual(clubsNamed(srv, 'Rollers CC'), []);
        assert.equal(welcomes(srv.mailer).length, 1);
        // the form is the plain one now
        const form = await (await get(srv.base, '/register?discord=1', {cookie: reg})).text();
        assert.match(form, /<input type="email" name="email"/);
        assert.ok(!form.includes('spokes@example.org'));
        // and so after 10 minutes, unused (another Discord account)
        srv.discord.identify = async () => ({id: ID2, email: 'other@example.net', verified: true});
        const reg2 = registrationOf(await registerBack(srv));
        srv.clock.now = START + FLOW_MS;
        const expired = await post(srv.base, '/register', {...REG_FORM, name: 'Rollers CC'}, {cookie: reg2});
        assert.equal(expired.status, 400);
        assert.equal(srv.store.activeCount(), 1);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: a taken name answers 409 on the form with the address still fixed; errors are told on the page', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: 'spokes@example.org', verified: true}})});
    try {
        seed(srv.store, {person: {email: 'nobody@example.net'}});
        const reg = registrationOf(await registerBack(srv));
        const taken = await post(srv.base, '/register', {...REG_FORM, name: 'Kettenfett RC'}, {cookie: reg});
        const body = await taken.text();
        assert.equal(taken.status, 409);
        assert.ok(textOf(body).includes('This name is taken. Choose another.'));
        assert.ok(textOf(body).includes('spokes@example.org'), 'the address is still shown');
        assert.doesNotMatch(body, /name="email"/);
        assert.match(body, /<input type="hidden" name="discord" value="1">/);
        assert.match(body, /value="Kettenfett RC"/, 'what was typed stays');
        assert.match(body, /<input type="text" name="person" value="Tom"/);
        assert.equal(setCookie(taken, DC_COOKIE), undefined, 'the registration stays');
        // the other fields: on the page too
        const noBox = await post(srv.base, '/register', {discord: '1', name: 'Spokesmen CC', person: 'Tom', tz: 'Europe/Berlin'}, {cookie: reg});
        assert.equal(noBox.status, 400);
        assert.ok(textOf(await noBox.text()).includes('Tick the box'));
        const badTz = await post(srv.base, '/register', {...REG_FORM, tz: 'Mars/Olympus'}, {cookie: reg});
        assert.equal(badTz.status, 400);
        assert.ok(textOf(await badTz.text()).includes('Choose a time zone from the list.'));
        assert.equal(srv.store.activeCount(), 1);
        // then another name works with the same registration
        const ok = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(ok.status, 303);
        meCookieOf(ok);
        assert.equal(clubsNamed(srv, 'Spokesmen CC').length, 1);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: a client starts at most 3 clubs a day, Discord and mail together; the 4th is refused on the form', async () => {
    const answers = {};
    for (const i of [1, 2, 3, 4]) {
        answers[`r${i}`] = {id: `41234567890123456${i}`, email: `club${i}@example.org`, verified: true};
    }
    const srv = await setup({discord: fakeDiscord(answers)});
    try {
        const names = ['Spokesmen CC', 'Rollers CC', 'Chainring CC'];
        for (const [i, name] of names.entries()) {
            const reg = registrationOf(await registerBack(srv, `r${i + 1}`));
            const res = await post(srv.base, '/register', {...REG_FORM, name}, {cookie: reg});
            assert.equal(res.status, 303, name);
            meCookieOf(res);
        }
        assert.equal(srv.store.activeCount(), 3);
        const reg = registrationOf(await registerBack(srv, 'r4'));
        const fourth = await post(srv.base, '/register', {...REG_FORM, name: 'Sprockets CC'}, {cookie: reg});
        const body = await fourth.text();
        assert.equal(fourth.status, 429);
        assert.ok(textOf(body).includes(TODAY_FULL), textOf(body));
        assert.ok(textOf(body).includes('club4@example.org'), 'the address is still fixed');
        assert.doesNotMatch(body, /name="email"/);
        assert.equal(setCookie(fourth, '__Host-pl_me'), undefined);
        assert.deepEqual(clubsNamed(srv, 'Sprockets CC'), []);
        assert.equal(srv.store.activeCount(), 3);
        assert.equal(welcomes(srv.mailer).length, 3);
        // a mail registration from the same client is held by the same count (neutral answer, no club)
        const byMail = await post(srv.base, '/register', {name: 'Derailleur CC', person: 'Mia', email: 'other@example.net', tz: 'Europe/Berlin', riders: 'on'});
        assert.equal(byMail.status, 200);
        await new Promise(r => setImmediate(r));
        assert.equal(srv.store.pendingCount(), 0);
        assert.equal(srv.mailer.sent.filter(m => m.kind === 'confirm-club').length, 0);
        // the next day the client may start clubs again
        srv.clock.now = START + 24 * 3600 * 1000;
        const next = registrationOf(await registerBack(srv, 'r4'));
        const res = await post(srv.base, '/register', {...REG_FORM, name: 'Sprockets CC'}, {cookie: next});
        assert.equal(res.status, 303);
        meCookieOf(res);
        assert.equal(clubsNamed(srv, 'Sprockets CC').length, 1);
    } finally {
        await srv.stop();
    }
});


test('register with Discord: over the per-client register limit the form says so, nothing is started', async () => {
    const srv = await setup({discord: fakeDiscord({r1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        const reg = registrationOf(await registerBack(srv));
        const {riders, ...noBox} = REG_FORM;
        assert.ok(riders);
        for (let i = 0; i < 5; i++) {
            assert.equal((await post(srv.base, '/register', noBox, {cookie: reg})).status, 400);
        }
        const res = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(res.status, 429);
        assert.ok(textOf(await res.text()).includes(TOO_MANY));
        assert.equal(srv.store.activeCount(), 0);
    } finally {
        await srv.stop();
    }
});


test('POST /discord/start: the 21st start in an hour from one client gets "Too many tries" on its page', async () => {
    const srv = await setup();
    try {
        for (let i = 0; i < 20; i++) {
            await begin(srv, {purpose: i % 2 ? 'signin' : 'register'});
        }
        const flows = srv.server.web.discordFlows.size();
        const signin = await post(srv.base, '/discord/start', {purpose: 'signin'});
        assert.equal(signin.status, 429);
        const sBody = textOf(await signin.text());
        assert.ok(sBody.includes(TOO_MANY) && sBody.includes('Sign in'), sBody);
        assert.equal(setCookie(signin, DC_COOKIE), undefined);
        const register = await post(srv.base, '/discord/start', {purpose: 'register'});
        assert.equal(register.status, 429);
        const rBody = textOf(await register.text());
        assert.ok(rBody.includes(TOO_MANY) && rBody.includes('Register a club'), rBody);
        assert.equal(srv.server.web.discordFlows.size(), flows, 'no flow pushed out');
        // an hour later it starts again
        srv.clock.now = START + 3600 * 1000;
        await begin(srv);
    } finally {
        await srv.stop();
    }
});


test('the welcome mail: the club is set up, sign in by mail, the Sign in page as its one link', () => {
    const m = mailContent('welcome', {club: 'Spokesmen CC', way: 'Discord', link: `${PUBLIC_URL}/signin`}, {publicUrl: PUBLIC_URL, privacyContact: null});
    assert.ok(m.subject.includes('Spokesmen CC') && !m.subject.includes('\n'), m.subject);
    assert.ok(m.text.includes(WELCOME), m.text);
    assert.ok(m.text.includes('On a device without Discord, or when Discord is down, sign in here:'), m.text);
    assert.ok(m.text.includes(`${PUBLIC_URL}/signin`));
    assert.match(m.html, new RegExp(`href="${PUBLIC_URL}/signin"`));
    assert.doesNotMatch(m.html, /href="(?!https:\/\/ttt-beta\.example\.org\/(signin|privacy)")/);
});


test('newClub: a new club has no Discord link and no address (they are the person\'s), the shape the store reads back', () => {
    const c = newClub({id: CID, name: 'Kettenfett RC', email: ADDRESS, tz: 'Europe/Berlin', now: START});
    assert.equal(Object.hasOwn(c, 'discord'), false);
    assert.equal(Object.hasOwn(c, 'email'), false, 'an email an old caller passes is ignored');
    const read = structuredClone(c);
    normalizeLoaded(read, START);
    assert.deepEqual(read, c);
});


// ---- Add and Remove on Your account (Task 9; captain accounts: the signed-in person's, /account since Task 6) ----

const LINK_FORM = /<form method="post" action="\/discord\/start"><input type="hidden" name="purpose" value="link"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Add Discord<\/button><\/form>/;
const UNLINK_FORM = /<form method="post" action="\/account\/discord\/remove"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Remove(?:(?!<\/button>)[\s\S])*<\/button><\/form>/;
const LINK_DONE = 'Discord is added: this Discord account signs in to your account.';
const UNLINK_DONE = 'Discord is removed: that account no longer signs in to your account.';
const LINK_GONE = 'Nothing was added: this browser is no longer signed in to that account. Sign in and add Discord again.';
const OTHER_ACCOUNT = 'This Discord account belongs to another Paceline account.';
const WIDE_CSP = /form-action 'self' https:\/\/discord\.com;/;

// A 303 with a flash, followed with the sign-in cookie and the flash cookie: {page, body}.
async function follow(srv, res, cookie) {
    const flash = res.headers.getSetCookie().map(l => l.split(';')[0]).find(c => c.startsWith('__Host-pl_flash='));
    assert.ok(flash, JSON.stringify(res.headers.getSetCookie()));
    const page = await get(srv.base, res.headers.get('location'), {cookie: `${cookie}; ${flash}`});
    assert.equal(page.status, 200);
    return {page, body: await page.text()};
}

// A link flow from Your account of the browser with `cookie`, back with `code` and `returnCookie`
// (the sign-in cookie the browser has on the way back; `cookie` by default).
async function linkWith(srv, cookie, code, returnCookie = cookie) {
    const {state, dc} = await begin(srv, {purpose: 'link', cookie});
    return back(srv, {code, state}, {cookie: returnCookie ? `${returnCookie}; ${dc}` : dc});
}


test('Add Discord links the returning account to the signed-in person (verified or not), logs it on her and mails "Discord was added to your account"; one linked to Tom gets "This Discord account belongs to another Paceline account."', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: null, verified: false}, c2: {id: ID2, email: 'nobody@example.net', verified: true},
        c3: {id: ID3, email: 'spokes@example.org', verified: true},
    })});
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}, discord: {id: ID3, at: '2026-11-20T10:00:00.000Z'}});
        const cookie = deviceCookie(srv.store, LENA, CID);
        const page = await get(srv.base, '/account', {cookie});
        assert.equal(page.status, 200);
        const body = await page.text();
        assert.match(body, LINK_FORM);
        assert.ok(!/<form[^>]*action="\/discord\/start"[^>]*><input type="hidden" name="club"/.test(body), 'no club field: the link is the person\'s');
        assert.ok(!body.includes('action="/account/discord/remove"'));
        assert.ok(!textOf(body).includes('Discord: added'));
        // the button posts here and is sent on to discord.com: the page allows that redirect
        assert.match(page.headers.get('content-security-policy'), WIDE_CSP);
        // a refusal on the account page carries the button too, and so the wider form-action
        const refused = await post(srv.base, '/account/email', {email: 'not an address'}, {cookie});
        assert.equal(refused.status, 400);
        assert.match(await refused.text(), LINK_FORM);
        assert.match(refused.headers.get('content-security-policy'), WIDE_CSP);

        // an account Tom holds: refused, nothing changes
        const club = clubJson(srv.server.db, CID);
        const taken = await linkWith(srv, cookie, 'c3');
        assert.equal(taken.status, 303);
        assert.equal(taken.headers.get('location'), '/account');
        assert.ok(textOf((await follow(srv, taken, cookie)).body).includes(OTHER_ACCOUNT));
        assert.equal(srv.store.person(LENA).discord, null);
        assert.deepEqual(srv.store.person(TOM).discord, {id: ID3, at: '2026-11-20T10:00:00.000Z'});

        assert.equal(srv.mailer.sent.length, 0, 'refused: no mail');
        const res = await linkWith(srv, cookie, 'c1');
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/account');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'no device is signed in');
        const at = new Date(START).toISOString();
        const lena = srv.store.person(LENA);
        assert.deepEqual(lena.discord, {id: ID2, at});
        assert.deepEqual(lena.log.at(-1), {at, what: 'discord-added', by: LENA});
        assert.deepEqual(personOf(srv).discord, {id: ID2, at}, 'stored: the id and the date only');
        assert.equal(clubJson(srv.server.db, CID), club, 'the club is not touched');
        assert.equal(devices(srv.store).length, 1);
        // no sign-in notice (nobody signed in), but the address hears that Discord was added
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['way-added', ADDRESS, 'Discord was added to your account']]);
        assert.deepEqual(srv.discord.calls, ['c3', 'c1']);

        const {page: shown, body: after} = await follow(srv, res, cookie);
        const text = textOf(after);
        assert.ok(text.includes(LINK_DONE), text);
        assert.ok(text.includes('Discord: added on Sun 29 Nov'), text);
        assert.match(after, UNLINK_FORM);
        assert.doesNotMatch(after, LINK_FORM);
        assert.doesNotMatch(shown.headers.get('content-security-policy'), /discord/, 'no Link button, no wider form-action');

        // another browser signs in with that account (its address is not Lena's)
        const {res: signed} = await signInWith(srv, 'c2');
        assert.equal(signed.status, 303);
        assert.equal(signed.headers.get('location'), '/manage');
        meCookieOf(signed);
        const ds = devices(srv.store);
        assert.equal(ds.length, 2);
        assert.equal(ds.filter(d => d.via === 'discord').length, 1);
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID2, at}, 'the link stays as it was');
    } finally {
        await srv.stop();
    }
});


test('Add Discord: adding another Discord account replaces the one linked before', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID3, email: null, verified: false},
        c2: {id: ID1, email: 'nobody@example.net', verified: true},
        c3: {id: ID3, email: 'nobody@example.net', verified: true},
    })});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const cookie = deviceCookie(srv.store, LENA, CID);
        const settings = textOf(await (await get(srv.base, '/account', {cookie})).text());
        assert.ok(settings.includes('Discord: added on Fri 20 Nov'), settings);
        // a link flow while linked (a page left open from before): the new account replaces the old one
        const res = await linkWith(srv, cookie, 'c1');
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/account');
        const at = new Date(START).toISOString();
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID3, at});
        assert.deepEqual(personOf(srv).discord, {id: ID3, at});
        assert.equal(srv.store.personByDiscord(ID1), null);
        // the old account signs in to nothing, the new one signs in
        const old = await signInWith(srv, 'c2');
        assert.equal(old.res.status, 200);
        assert.ok(textOf(await old.res.text()).includes(NO_ACCOUNT));
        assert.equal(setCookie(old.res, '__Host-pl_me'), undefined);
        const now = await signInWith(srv, 'c3');
        assert.equal(now.res.status, 303);
        meCookieOf(now.res);
        assert.equal(devices(srv.store).filter(d => d.via === 'discord').length, 1);
    } finally {
        await srv.stop();
    }
});


test('Remove: that account then gets the no-account message; the devices stay; Your account offers Add Discord again; the address hears of it', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: 'Captain@Example.org', verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const cookie = deviceCookie(srv.store, LENA, CID);
        const page = await (await get(srv.base, '/account', {cookie})).text();
        assert.match(page, UNLINK_FORM);
        // same site only
        const cross = await post(srv.base, '/account/discord/remove', {}, {cookie, site: 'cross-site'});
        assert.equal(cross.status, 403);
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID1, at: '2026-11-20T10:00:00.000Z'});
        // GET is not how it is done
        assert.equal((await get(srv.base, '/account/discord/remove', {cookie})).status, 405);

        const club = clubJson(srv.server.db, CID);
        const res = await post(srv.base, '/account/discord/remove', {}, {cookie});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/account');
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['way-removed', ADDRESS, 'Discord was removed from your account']]);
        const lena = srv.store.person(LENA);
        assert.equal(lena.discord, null);
        assert.equal(personOf(srv).discord, null);
        assert.deepEqual(lena.log.at(-1), {at: new Date(START).toISOString(), what: 'discord-removed', by: LENA});
        assert.equal(devices(srv.store).length, 1, 'the devices stay');
        assert.equal(clubJson(srv.server.db, CID), club, 'nothing on the club, no discordOff');
        const {page: shown, body} = await follow(srv, res, cookie);
        const text = textOf(body);
        assert.ok(text.includes(UNLINK_DONE), text);
        assert.ok(!text.includes('Discord: added'), text);
        assert.match(body, LINK_FORM);
        assert.match(shown.headers.get('content-security-policy'), WIDE_CSP);
        // that account signs in to nothing now, though Discord has verified Lena's address
        const {res: none} = await signInWith(srv, 'c1');
        assert.equal(none.status, 200);
        assert.ok(textOf(await none.text()).includes(NO_ACCOUNT));
        assert.equal(setCookie(none, '__Host-pl_me'), undefined);
        assert.equal(devices(srv.store).length, 1);
        assert.equal(srv.store.person(LENA).discord, null, 'and it links nothing by address');
        // Remove again: nothing linked, nothing changes, no log line, no mail
        const logLength = srv.store.person(LENA).log.length;
        const mails = srv.mailer.sent.length;
        const again = await post(srv.base, '/account/discord/remove', {}, {cookie});
        assert.equal(again.status, 303);
        assert.ok(textOf((await follow(srv, again, cookie)).body).includes('No Discord account is linked. Nothing was changed.'));
        assert.equal(srv.store.person(LENA).log.length, logLength);
        assert.equal(srv.mailer.sent.length, mails);
        // Add Discord from Your account links it again
        const linked = await linkWith(srv, cookie, 'c1');
        assert.equal(linked.status, 303);
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID1, at: new Date(START).toISOString()});
        const signed = await signInWith(srv, 'c1');
        assert.equal(signed.res.status, 303);
        meCookieOf(signed.res);
    } finally {
        await srv.stop();
    }
});


test('a link flow that returns while this browser is signed in as another person (or none) gets 403 with the Sign in page; nothing linked', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: null, verified: false}})});
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-02T10:00:00.000Z', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const mine = deviceCookie(srv.store, LENA, CID);
        const other = deviceCookie(srv.store, TOM, CID2);
        const rows = [personJson(srv.server.db, LENA), personJson(srv.server.db, TOM)];
        // started by Lena, back with Tom signed in, or signed out
        for (const returnCookie of [other, null]) {
            const res = await linkWith(srv, mine, 'c1', returnCookie);
            assert.equal(res.status, 403);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined);
            const text = textOf(await res.text());
            assert.ok(text.includes(LINK_GONE), text);
            assert.ok(text.includes(BUTTON), 'the Sign in page');
            assert.match(res.headers.get('content-security-policy'), WIDE_CSP);
        }
        assert.deepEqual([personJson(srv.server.db, LENA), personJson(srv.server.db, TOM)], rows, 'neither person changed');
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('M9: Add Discord is the person\'s: started with one club open and back with another, its flash lands on Your account (kept for the person)', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: null, verified: false}})});
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-02T10:00:00.000Z'});
        const fromA = deviceCookie(srv.store, LENA, CID);
        const tok = /__Host-pl_me=([^;]+)/.exec(fromA)[1];
        const {state, dc} = await begin(srv, {purpose: 'link', cookie: fromA});
        // another tab switched to Spokesmen CC meanwhile
        const inB = `__Host-pl_me=${tok}; __Host-pl_at=${CID2}`;
        const res = await back(srv, {code: 'c1', state}, {cookie: `${inB}; ${dc}`});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/account');
        assert.equal(srv.store.person(LENA).discord.id, ID2, 'linked to Lena, whatever club is open');
        const {body} = await follow(srv, res, inB);
        assert.match(body, /<h1>Your account<\/h1>/);
        assert.ok(textOf(body).includes(LINK_DONE), 'the flash shows on Your account');
        assert.ok(textOf(body).includes('Spokesmen CC'), 'the club worked in now is the way back');
    } finally {
        await srv.stop();
    }
});


test('Discord off: Your account has no Discord line, linked or not', async () => {
    const srv = await setup({discord: null});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-02T10:00:00.000Z', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        for (const [pid, cid] of [[LENA, CID], [TOM, CID2]]) {
            const page = await get(srv.base, '/account', {cookie: deviceCookie(srv.store, pid, cid)});
            assert.equal(page.status, 200);
            const body = await page.text();
            assert.ok(!textOf(body).includes('Discord'), textOf(body));
            assert.doesNotMatch(body, /\/discord\/|discord\/unlink/);
            assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/);
        }
    } finally {
        await srv.stop();
    }
});


test('the operator\'s address change removes the Discord link of the person', async () => {
    const auth = 'Basic ' + Buffer.from('operator:made-up-admin-pass').toString('base64');
    const srv = await setup({
        env: {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'},
        discord: fakeDiscord({c1: {id: ID2, email: null, verified: false}, c2: {id: ID2, email: 'nobody@example.net', verified: true}}),
    });
    try {
        seed(srv.store);
        const cookie = deviceCookie(srv.store, LENA, CID);
        assert.equal((await linkWith(srv, cookie, 'c1')).status, 303);
        assert.equal(srv.store.person(LENA).discord.id, ID2);
        const asked = await fetch(srv.base + '/admin/person/address', {
            method: 'POST', redirect: 'manual',
            headers: {authorization: auth, 'content-type': 'application/x-www-form-urlencoded'},
            body: new URLSearchParams({pid: LENA, email: 'new@example.org'}).toString(),
        });
        assert.equal(asked.status, 200);
        const mail = srv.mailer.sent.find(m => m.kind === 'new-address');
        const tok = /\/t\/([A-Za-z0-9_-]{22})/.exec(mail.text)?.[1];
        assert.ok(tok, mail.text);
        SECRETS.add(tok);
        assert.equal(srv.store.person(LENA).discord.id, ID2, 'linked until the new address confirms');
        const confirmed = await fetch(`${srv.base}/t/${tok}`, {method: 'POST', redirect: 'manual'});
        assert.equal(confirmed.status, 200);
        const lena = srv.store.person(LENA);
        assert.equal(lena.email, 'new@example.org');
        assert.equal(lena.discord, null);
        assert.equal(personOf(srv).discord, null);
        // that account signs in to nothing
        const {res} = await signInWith(srv, 'c2');
        assert.equal(res.status, 200);
        assert.ok(textOf(await res.text()).includes(NO_ACCOUNT));
        assert.equal(devices(srv.store).length, 0);
    } finally {
        await srv.stop();
    }
});


// ---- fix wave (final review I1, I5, M1) ----

test('I1: three Discord sign-ins on one browser keep one device and send one notice', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: ADDRESS, verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        let pair;
        const pairs = [];
        for (let i = 0; i < 3; i++) {
            const {res} = await signInWith(srv, 'c1', {cookie: pair});
            assert.equal(res.status, 303, `sign-in ${i + 1}`);
            pair = meCookieOf(res).pair;
            pairs.push(pair);
        }
        const ds = devices(srv.store);
        assert.equal(ds.length, 1);
        assert.equal(ds[0].via, 'discord');
        assert.equal(notices(srv.mailer).length, 1, 'a replaced device is no new device');
        assert.deepEqual(srv.store.person(LENA).log.map(l => l.what), ['device-signin-discord', 'device-signin-discord', 'device-signin-discord']);
        for (const old of pairs.slice(0, 2)) {
            assert.equal((await get(srv.base, '/manage', {cookie: old})).status, 303);
        }
        // another browser is a new device: its notice goes out
        const {res} = await signInWith(srv, 'c1');
        meCookieOf(res);
        assert.equal(devices(srv.store).length, 2);
        assert.equal(notices(srv.mailer).length, 2);
    } finally {
        await srv.stop();
    }
});


test('I5: six Discord sign-ins in an hour leave the owner\'s sign-in mails alone (real mail budgets)', async () => {
    const out = [];
    const clock = {now: START};
    const mailer = makeMailer({
        cfg: readConfig({DATA_DIR: '/nonexistent', ...ENV}), now: () => clock.now,
        transport: async (smtp, {to, data}) => {
            out.push({to, subject: /^Subject: (.*)$/m.exec(String(data))?.[1] ?? ''});
            return {code: 250};
        },
    });
    const discord = fakeDiscord({c1: {id: ID1, email: 'other@example.net', verified: true}});
    const srv = await startServer({env: ENV, clock, mailer, discord});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        for (let i = 0; i < 6; i++) {
            // each from a new browser: a new device, so a notice each
            const {res} = await signInWith(srv, 'c1', {xff: '203.0.113.50'});
            assert.equal(res.status, 303, `sign-in ${i + 1}`);
            meCookieOf(res);
        }
        const flush = async () => {
            for (let i = 0; i < 20; i++) {
                await new Promise(r => setImmediate(r));
            }
        };
        await flush();
        assert.equal(out.filter(m => /Discord/.test(m.subject)).length, 5, 'five notices in the hour, the sixth skipped');
        const before = out.length;
        const asked = await post(srv.base, '/signin', {email: ADDRESS});
        await asked.text();
        await flush();
        assert.deepEqual(out.slice(before).map(m => [m.to, m.subject]), [[ADDRESS, 'Sign in to Paceline']], 'the owner still gets the sign-in mail');
    } finally {
        await srv.stop();
        mailer.close();
    }
});


test('M1: a return without a code (Cancel on Discord) is a cancel: no warn line, the page it came from, the flow used up', async () => {
    const srv = await setup({discord: fakeDiscord({})});
    try {
        seed(srv.store);
        const logged = captured.length;
        for (const q of [{error: 'access_denied', error_description: 'The resource owner denied the request'}, {code: ''}, {}]) {
            const {state, dc} = await begin(srv);
            const res = await back(srv, {...q, state}, {cookie: dc});
            assert.equal(res.status, 200, JSON.stringify(q));
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined);
            const text = textOf(await res.text());
            assert.ok(text.includes(CANCELLED), text);
            assert.ok(!text.includes(NO_ANSWER), text);
            assert.ok(text.includes(BUTTON) && text.includes('Sign in'), 'the Sign in page');
            // the flow was taken once: its state does nothing again
            const again = await back(srv, {code: 'c1', state}, {cookie: dc});
            assert.equal(again.status, 400);
        }
        // a register flow goes back to the register page
        const reg = await begin(srv, {purpose: 'register'});
        const res = await back(srv, {error: 'access_denied', state: reg.state}, {cookie: reg.dc});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes(CANCELLED));
        assert.match(body, /action="\/register"/);
        assert.match(body, /name="email"/, 'the plain form');
        // a link flow goes back to Your account with a flash, nothing linked
        const cookie = deviceCookie(srv.store, LENA, CID);
        const was = personOf(srv);
        const {state, dc} = await begin(srv, {purpose: 'link', cookie});
        const linked = await back(srv, {error: 'access_denied', state}, {cookie: `${cookie}; ${dc}`});
        assert.equal(linked.status, 303);
        assert.equal(linked.headers.get('location'), '/account');
        const {body: after} = await follow(srv, linked, cookie);
        assert.ok(textOf(after).includes(LINK_CANCELLED), textOf(after));
        assert.equal(srv.store.person(LENA).discord, null);
        const p = personOf(srv);
        assert.deepEqual({discord: p.discord, log: p.log}, {discord: was.discord, log: was.log}, 'nothing linked or logged');
        assert.deepEqual(srv.discord.calls, [], 'Discord was asked nothing');
        assert.deepEqual(captured.slice(logged).filter(l => /discord/.test(l)), [], 'no warn line');
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


// ---- Create account with Discord from an invite (captain accounts Task 8) ----

const CREATE_BUTTON = 'Create account with Discord';
const MIA_ADDRESS = 'mia@example.org';
SECRETS.add(MIA_ADDRESS);

// An open invite of Kettenfett RC (seed's) for the Club role: its token.
function inviteOf(store) {
    let token;
    store.change(CID, c => {
        ({token} = addInvite(c, {role: 'club', teams: [], by: LENA}, START));
    });
    SECRETS.add(token);
    return token;
}

// Create account with Discord on the invite page `tok` with "Your name" `name`: the start (303 to
// Discord), then the return with `code`; the answer of the return.
async function createBack(srv, tok, code, {name = 'Mia'} = {}) {
    const res = await post(srv.base, '/discord/start', {purpose: 'create', invite: tok, name});
    assert.equal(res.status, 303);
    const state = /^https:\/\/discord\.test\/a\?state=([A-Za-z0-9_-]{22})$/.exec(res.headers.get('location'))?.[1];
    assert.ok(state, res.headers.get('location'));
    SECRETS.add(state);
    return back(srv, {code, state}, {cookie: `${DC_COOKIE}=${state}`});
}


test('makeDiscordFlows: a create flow keeps "Your name" and the invite page to go back to; take gives them once', () => {
    const flows = makeDiscordFlows();
    const state = flows.start({purpose: 'create', name: 'Mia', next: '/i/AbCdEfGhIjKlMnOpQrStUv', now: START});
    assert.deepEqual(flows.take(state, START + 1), {provider: 'discord', purpose: 'create', pid: null, back: null, next: '/i/AbCdEfGhIjKlMnOpQrStUv', name: 'Mia'});
    assert.equal(flows.take(state, START + 2), null);
    // the other purposes carry no name
    assert.equal(flows.take(flows.start({purpose: 'signin', now: START}), START).name, null);
});


test('Create account with Discord from an invite: a new person with the Discord link and the verified address, signed in, back on the question', async () => {
    const srv = await setup({discord: fakeDiscord({k1: {id: ID2, email: MIA_ADDRESS, verified: true}})});
    try {
        seed(srv.store);
        const tok = inviteOf(srv.store);
        // the invite page: Create account with Discord in the Create account form, the CSP allows discord.com
        const page = await get(srv.base, `/i/${tok}`);
        const body = await page.text();
        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
        assert.match(body, new RegExp(`<button class="btn secondary block" type="submit" formaction="/discord/start" formnovalidate name="purpose" value="create">[^<]*${CREATE_BUTTON}</button>`));
        assert.ok(body.includes(`<input type="hidden" name="invite" value="${tok}">`));
        assert.doesNotMatch(body, /<script/i);

        const people = srv.store.people().length;
        const res = await createBack(srv, tok, 'k1');
        assert.equal(res.status, 303, await res.clone().text());
        assert.equal(res.headers.get('location'), `/i/${tok}`);
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const {pair, token} = meCookieOf(res);
        const mia = srv.store.personByDiscord(ID2);
        assert.ok(mia, 'a person with Discord linked');
        assert.equal(srv.store.people().length, people + 1);
        assert.deepEqual({name: mia.name, email: mia.email, discord: mia.discord, confirmedAt: mia.confirmedAt},
            {name: 'Mia', email: MIA_ADDRESS, discord: {id: ID2, at: new Date(START).toISOString()}, confirmedAt: new Date(START).toISOString()});
        assert.deepEqual(devices(srv.store, mia.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'discord']]);
        assert.deepEqual(mia.log.map(l => [l.what, l.by]), [['discord-added', mia.id], ['device-signin-discord', mia.id]]);
        assert.deepEqual(personOf(srv, mia.id).discord, mia.discord, 'stored');
        assert.deepEqual(srv.store.clubsOf(mia.id), [], 'Join is its own step');
        assert.equal(srv.store.get(CID).invites.length, 1, 'the invite is still open');
        assert.deepEqual(srv.mailer.sent, [], 'no mail');
        // back on the question, with Join
        const ask = await get(srv.base, `/i/${tok}`, {cookie: pair});
        const askText = textOf(await ask.text());
        assert.ok(askText.includes('Join Kettenfett RC as Club?'), askText);
        const joined = await post(srv.base, `/i/${tok}`, {}, {cookie: pair});
        assert.equal(joined.status, 303);
        assert.deepEqual(srv.store.clubsOf(mia.id).map(c => [c.cid, c.role]), [[CID, 'club']]);

        // "Your name" left empty, or an invite that is no longer open: no flow, nothing asked of Discord
        const tok2 = inviteOf(srv.store);
        const nameless = await post(srv.base, '/discord/start', {purpose: 'create', invite: tok2, name: ' '});
        assert.equal(nameless.status, 400);
        assert.equal(setCookie(nameless, DC_COOKIE), undefined);
        const namelessText = textOf(await nameless.text());
        assert.ok(namelessText.includes('Your name: 1 to 60 characters.') && namelessText.includes('Join Kettenfett RC as Club?'), namelessText);
        const dead = await post(srv.base, '/discord/start', {purpose: 'create', invite: 'AbCdEfGhIjKlMnOpQrStUv', name: 'Kai'});
        assert.equal(dead.status, 404);
        assert.equal(setCookie(dead, DC_COOKIE), undefined);
        assert.ok(textOf(await dead.text()).includes('This invite is no longer valid. Ask the club for a new one.'));
        assert.deepEqual(srv.discord.calls, ['k1']);
    } finally {
        await srv.stop();
    }
});


test('the same with Lena\'s address: "This address has a Paceline account: sign in by mail and add Discord in your account"', async () => {
    const srv = await setup({discord: fakeDiscord({
        k1: {id: ID2, email: 'Captain@Example.org', verified: true},
        k2: {id: ID2, email: MIA_ADDRESS, verified: false},
        k3: {id: ID2, email: null, verified: false},
    })});
    try {
        seed(srv.store);
        const tok = inviteOf(srv.store);
        const before = [personJson(srv.server.db, LENA), changes(srv.server.db)];
        const res = await createBack(srv, tok, 'k1');
        assert.equal(res.status, 409);
        const body = await res.text();
        assert.ok(textOf(body).includes(ADDRESS_TAKEN), textOf(body));
        assert.ok(textOf(body).includes('Join Kettenfett RC as Club?'), 'the invite page');
        assert.match(res.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined);
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        // an address Discord has not verified (or none): the invite page with the reason
        for (const code of ['k2', 'k3']) {
            const r = await createBack(srv, tok, code);
            assert.equal(r.status, 200, code);
            const b = await r.text();
            assert.ok(b.includes(esc(UNVERIFIED)), code);
            assert.ok(textOf(b).includes('Join Kettenfett RC as Club?'), code);
            assert.ok(!b.includes(MIA_ADDRESS), 'the unverified address is not shown');
            assert.equal(setCookie(r, '__Host-pl_me'), undefined);
        }
        assert.deepEqual([personJson(srv.server.db, LENA), changes(srv.server.db)], before, 'nothing stored, Discord not linked to Lena');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(srv.store.people().length, 1);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('the same with an account already linked: that person signs in and is back on the question', async () => {
    const srv = await setup({discord: fakeDiscord({k1: {id: ID1, email: 'other@example.net', verified: true}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {name: 'Tom', email: 'spokes@example.org'}});
        let tok;
        srv.store.change(CID2, c => {
            ({token: tok} = addInvite(c, {role: 'club', teams: [], by: TOM}, START));
        });
        SECRETS.add(tok);
        const people = srv.store.people().length;
        const res = await createBack(srv, tok, 'k1', {name: 'Someone Else'});
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), `/i/${tok}`);
        const {pair, token} = meCookieOf(res);
        assert.equal(srv.store.people().length, people, 'no new person');
        assert.equal(srv.store.person(LENA).name, 'Lena', 'the name typed changes nothing');
        assert.deepEqual(devices(srv.store).map(d => [d.hash, d.via]), [[tokenHash(token), 'discord']]);
        // a new device of hers signed in with Discord: the notice, as for any Discord sign-in
        assert.deepEqual(notices(srv.mailer).map(m => m.to), [ADDRESS]);
        const ask = textOf(await (await get(srv.base, `/i/${tok}`, {cookie: pair})).text());
        assert.ok(ask.includes('Join Spokesmen CC as Club?'), ask);
    } finally {
        await srv.stop();
    }
});


test('the server log never names a code, a state, a token, a Discord id or an address', () => {
    for (const s of SECRETS) {
        for (const l of captured) {
            assert.ok(!l.includes(s), `${s} in: ${l}`);
        }
    }
});
