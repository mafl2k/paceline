// Continue with Discord (device sign-in, Task 7; captain accounts, Task 3; register-simple, Task 2):
// makeDiscord against a stub fetch, the flows in memory, the config, POST /discord/start and GET
// /discord/back with a fake Discord (no network): the person a Discord account is linked to signs in;
// any other account signs in nobody, also when Discord gives the address of an account (no account
// attaches itself by address), and gets Create account (/signin/new) with the name and verified
// address Discord suggested: kept, the account is made with Discord added; changed or unverified, a
// code by mail first; Add and Remove on Your account are the signed-in person's; the state cookie,
// the limiter, Discord errors, the notice mail and what is stored and logged.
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
import {newClub, ClubError} from '../club.mjs';
import {newPerson, linkWay, MAX_PERSON_BYTES} from '../people.mjs';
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
const ID4 = '434567890123456789';
// and the names Discord reports in this file (they are never logged either)
for (const s of [ID1, ID2, ID3, ID4, ADDRESS, 'Captain@Example.org', 'Captain@example.org', 'spokes@example.org', 'nobody@example.net', 'other@example.net',
    'mia@example.org', 'MIA@example.org', 'Mia@example.org', 'mia@example.net', 'Mia K', 'Lena K', 'lena_k', 'made_up_name', 'L'.repeat(60),
    'tom@example.org', 'tom@example.net', 'not-an-address', `${'a'.repeat(243)}@example.org`]) {
    SECRETS.add(s);
}
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const DC_CLEARED = `${DC_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
const BUTTON = 'Continue with Discord';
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

// POST /discord/start (with `form`: an invite page's `invite`): the state (from the fake authorize
// URL) and the state cookie as a Cookie pair. 'signin' (a page from before) is read as continue.
async function begin(srv, {purpose = 'signin', cookie, form = {}} = {}) {
    const res = await post(srv.base, '/discord/start', {purpose, ...form}, {cookie});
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
    assert.deepEqual(who, {id: ID1, email: 'Captain@Example.org', verified: true, name: 'made_up_name'});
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
    assert.deepEqual(noMail, {id: ID2, email: null, verified: false, name: null});
    const unverified = await makeDiscord({cfg: CFG, fetch: stubFetch({me: {status: 200, body: {id: ID2, email: 'other@example.net', verified: false}}})}).identify('c');
    assert.deepEqual(unverified, {id: ID2, email: 'other@example.net', verified: false, name: null});
    // the name: the display name (global_name), else the username, else none
    const named = async body => makeDiscord({cfg: CFG, fetch: stubFetch({me: {status: 200, body}})}).identify('c');
    const mia = {id: '123', email: 'mia@example.org', verified: true};
    assert.deepEqual(await named({...mia, global_name: 'Lena K', username: 'lena_k'}), {...mia, name: 'Lena K'});
    assert.deepEqual(await named({...mia, global_name: null, username: 'lena_k'}), {...mia, name: 'lena_k'});
    assert.deepEqual(await named({...mia, global_name: '', username: 'lena_k'}), {...mia, name: 'lena_k'});
    assert.deepEqual(await named(mia), {...mia, name: null});
    assert.deepEqual(await named({...mia, global_name: 42, username: ['x']}), {...mia, name: null});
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
    const s = flows.start({purpose: 'continue', now: START});
    assert.match(s, TOKEN_RE);
    assert.deepEqual(flows.take(s, START + 1000), {provider: 'discord', purpose: 'continue', pid: null, back: null, next: null});
    assert.equal(flows.take(s, START + 1000), null, 'once');
    const l = flows.start({purpose: 'link', pid: LENA, back: '/account', now: START});
    assert.deepEqual(flows.take(l, START + FLOW_MS - 1), {provider: 'discord', purpose: 'link', pid: LENA, back: '/account', next: null});
    // a flow from an invite page keeps where it goes back to (captain accounts Task 7)
    const i = flows.start({purpose: 'continue', next: '/i/AbCdEfGhIjKlMnOpQrStUv', now: START});
    assert.deepEqual(flows.take(i, START + 1000), {provider: 'discord', purpose: 'continue', pid: null, back: null, next: '/i/AbCdEfGhIjKlMnOpQrStUv'});
    // a flow to Google keeps that (captain accounts Task 10: one store for both ways)
    const g = flows.start({provider: 'google', purpose: 'continue', now: START});
    assert.equal(flows.take(g, START + 1000).provider, 'google');
    assert.throws(() => flows.start({provider: 'other', purpose: 'continue', now: START}));
    const late = flows.start({purpose: 'continue', now: START});
    assert.equal(flows.take(late, START + FLOW_MS), null, 'expired after 10 minutes');
    assert.equal(flows.take('x', START), null);
    assert.equal(flows.take(undefined, START), null);
    // one purpose for the ways in: the old ones are read as continue before a flow starts (ways-web.mjs)
    for (const purpose of ['other', 'signin', 'register', 'create']) {
        assert.throws(() => flows.start({purpose, now: START}), purpose);
    }

    const first = flows.start({purpose: 'continue', now: START});
    for (let i = 0; i < FLOWS_MAX; i++) {
        flows.start({purpose: 'continue', now: START});
    }
    assert.equal(FLOWS_MAX, 200);
    assert.equal(flows.take(first, START), null, 'the oldest went');

    // a registration: the way's account, the address it verified (or none) and the name it gave,
    // and where the flow goes back to
    const swept = makeDiscordFlows();
    swept.start({purpose: 'continue', now: START});
    const key = swept.putRegistration({provider: 'discord', key: ID1, email: ADDRESS, name: 'Mia K', next: '/i/AbCdEfGhIjKlMnOpQrStUv', now: START});
    assert.match(key, TOKEN_RE);
    assert.deepEqual(swept.getRegistration(key, START + FLOW_MS - 1),
        {provider: 'discord', key: ID1, email: ADDRESS, name: 'Mia K', next: '/i/AbCdEfGhIjKlMnOpQrStUv'});
    const none = swept.putRegistration({provider: 'google', key: '110000000000000000001', email: null, name: '', next: null, now: START});
    assert.deepEqual(swept.getRegistration(none, START), {provider: 'google', key: '110000000000000000001', email: null, name: '', next: null});
    assert.equal(swept.dropRegistration(none), true);
    assert.equal(swept.dropRegistration(none), false);
    assert.equal(swept.getRegistration(none, START), null);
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
        assert.match(body, /<form method="post" action="\/discord\/start"><input type="hidden" name="purpose" value="continue"><button[^>]*type="submit"><svg class="d" .*?<\/svg><span>Continue with Discord<\/span><\/button><\/form>/);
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
            assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'discord', purpose: 'link', pid: LENA, back: '/account', next: null});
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


// ---- someone new: the Create account page (register-simple Task 2) ----

const CREATE_INTRO = 'Discord suggested this name and address. Keep them or change them: what you leave here becomes your account\'s.';
const UNVERIFIED_LINE = 'Discord gave no verified address. Type yours: we mail it a code.';
const EMAIL_HINT = 'Sign-in mails and notices go here. An address Discord has not verified, or one that has a Paceline account, gets a code by mail first.';
const NOT_ADDED = 'Your account is made. Discord was not added: the mail\'s link was opened in another browser than the one that went to Discord. Add Discord here.';
const NOT_ADDED_HERE = 'You are signed in. Discord was not added: the mail\'s link was opened in another browser than the one that went to Discord. Add Discord here.';
const ALREADY = 'You are signed in. Discord was not added: your account already has another Discord account. Remove that one here first, then add this one.';
const WAY_SUBJECT = 'Paceline: sign in and add Discord';
const EXPIRED = 'This page has expired. Start again.';
const SENT = 'A mail is on its way to that address. Open its link, or type its code below.';
const settle = () => new Promise(r => setImmediate(r));
const iso = ms => new Date(ms).toISOString();

// The registration cookie of a return for someone new (303 /signin/new), as a Cookie pair.
function newcomerOf(res) {
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/signin/new');
    assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
    const line = setCookie(res, DC_COOKIE);
    const m = new RegExp(`^${DC_COOKIE}=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600$`).exec(line ?? '');
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return `${DC_COOKIE}=${m[1]}`;
}

// begin (`form`: an invite), back with `code` for someone new: the registration cookie and the
// Create account page this browser then gets (I am new to Paceline: ?as=new).
async function newcomer(srv, code, {form = {}} = {}) {
    const {state, dc} = await begin(srv, {purpose: 'continue', form});
    const dcReg = newcomerOf(await back(srv, {code, state}, {cookie: dc}));
    const page = await get(srv.base, '/signin/new?as=new', {cookie: dcReg});
    assert.equal(page.status, 200);
    return {dc: dcReg, page, body: await page.text()};
}

// A sign-in mail's code and link.
function mailed(m) {
    const code = /on the page where you asked for the link: (\d{6})/.exec(m.text)?.[1];
    const link = /\/s\/([A-Za-z0-9_-]{22})/.exec(m.text)?.[1];
    assert.ok(code && link, m.text);
    SECRETS.add(code);
    SECRETS.add(link);
    return {code, link};
}

// The ask cookie of an answer, as a Cookie pair.
const askOf = res => setCookie(res, '__Host-pl_ask')?.split(';')[0];

// The ask cookie of another browser than the one with `ask`: well-formed and with its own ask record,
// from its own Sign in for an address without an account (whose mail goes to that address).
async function otherBrowserAsk(srv, ask) {
    const res = await post(srv.base, '/signin', {email: 'nobody@example.net'});
    assert.equal(res.status, 200);
    await res.text();
    const other = askOf(res);
    assert.ok(other && other !== ask, 'its own ask cookie');
    await settle();
    return other;
}


test('a linked account signs in whatever it reports now', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID1, email: 'other@example.net', verified: false, name: 'Lena K'}})});
    try {
        seed(srv.store, {discord: {id: ID1, at: '2026-11-20T10:00:00.000Z'}});
        const lena = personOf(srv);
        const {res} = await signInWith(srv);
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        meCookieOf(res);
        assert.deepEqual(devices(srv.store).map(d => d.via), ['discord']);
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to]), [['way-notice', ADDRESS]]);
        const now = personOf(srv);
        assert.deepEqual({name: now.name, email: now.email, discord: now.discord}, {name: lena.name, email: lena.email, discord: lena.discord},
            'nothing Discord reports changes the account');
    } finally {
        await srv.stop();
    }
});


test('an unlinked account: 303 /signin/new; the page prefills Discord\'s name and verified address; nothing stored', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'},
        c2: {id: ID2, email: 'Captain@Example.org', verified: true, name: 'Mia K'},
    })});
    try {
        seed(srv.store, {discord: {id: ID3, at: '2026-11-20T10:00:00.000Z'}});
        const before = changes(srv.server.db);
        const lena = personJson(srv.server.db, LENA);
        const {page, body} = await newcomer(srv, 'c1');
        assert.match(body, /<h1>Create account<\/h1>/);
        assert.match(body, /<form class="stack" method="post" action="\/signin\/new">/);
        assert.match(body, /<input type="text" name="name" value="Mia K" maxlength="60" required autocomplete="name">/);
        assert.match(body, /<input type="email" name="email" value="mia@example\.org" maxlength="254" required autocomplete="email">/);
        assert.ok(body.includes(esc(CREATE_INTRO)), body);
        assert.ok(body.includes(esc(EMAIL_HINT)), body);
        assert.ok(textOf(body).includes('Your name') && textOf(body).includes('E-mail address'));
        assert.match(body, /<a class="uplink" href="\/privacy">/);
        assert.ok(!body.includes(esc(UNVERIFIED_LINE)));
        assert.doesNotMatch(body, /<script/i);
        assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/, 'no way button on it');
        // Lena's verified address: the same page, nothing signs in by address
        const {state, dc} = await begin(srv);
        const res = await back(srv, {code: 'c2', state}, {cookie: dc});
        const dcLena = newcomerOf(res);
        const lenaPage = await (await get(srv.base, '/signin/new?as=new', {cookie: dcLena})).text();
        assert.match(lenaPage, /<h1>Create account<\/h1>/);
        assert.match(lenaPage, /name="email" value="Captain@example\.org"/);
        // nothing stored, nothing mailed, Discord linked to nobody
        assert.equal(changes(srv.server.db), before, 'nothing stored');
        assert.equal(personJson(srv.server.db, LENA), lena, 'nothing linked to Lena');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(srv.mailer.sent.length, 0);
        // without a registration: the Sign in page
        const none = await get(srv.base, '/signin/new');
        assert.deepEqual([none.status, none.headers.get('location')], [303, '/signin']);
        assert.equal((await fetch(`${srv.base}/signin/new`, {method: 'PUT', redirect: 'manual'})).status, 405);
    } finally {
        await srv.stop();
    }
});


const CHOICE_INTRO = 'This Discord account is not added to a Paceline account yet. Are you new to Paceline, or do you have an account already?';
const CHOICE_HINT = 'An account you made by mail counts: Discord then signs in to it too.';
const HAVE_INTRO = 'Enter the e-mail address of your Paceline account. We mail it a link and a code: used in this browser, they sign you in and add Discord to your account.';
const NO_ACCOUNT_SUBJECT = 'Paceline: no account with this address';
const BACK_TO_CHOICE = /<a class="uplink" href="\/signin\/new">(<svg[\s\S]*?<\/svg>)?Back to the choice<\/a>/;
const CHOICE_NEW = /<a class="btn primary block" href="\/signin\/new\?as=new">(<svg[\s\S]*?<\/svg>)?I am new to Paceline: create my account<\/a>/;
const CHOICE_HAVE = /<a class="btn primary block" href="\/signin\/new\?as=have">(<svg[\s\S]*?<\/svg>)?I have an account: add Discord to it<\/a>/;


test('an unlinked account lands on the choice: two equal buttons, nothing Discord reported; each choice has its page', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {state, dc: flow} = await begin(srv, {purpose: 'continue'});
        const dc = newcomerOf(await back(srv, {code: 'c1', state}, {cookie: flow}));
        const before = changes(srv.server.db);
        // the choice
        const choice = await get(srv.base, '/signin/new', {cookie: dc});
        assert.equal(choice.status, 200);
        const body = await choice.text();
        assert.match(body, /<h1>Continue with Discord<\/h1>/);
        assert.ok(body.includes(CHOICE_INTRO), body);
        const isNew = CHOICE_NEW.exec(body);
        const isHave = CHOICE_HAVE.exec(body);
        assert.ok(isNew && isHave, body);
        assert.ok(isNew.index < isHave.index, 'new first');
        assert.ok(body.includes(`<p class="hint">${CHOICE_HINT}</p>`), body);
        assert.doesNotMatch(body, /<form|<input|<script/i);
        assert.ok(!body.includes('Mia K') && !body.includes('mia@example.org'), 'nothing Discord reported');
        assert.doesNotMatch(choice.headers.get('content-security-policy'), /discord/, 'no way button on it');
        const nope = await get(srv.base, '/signin/new?as=nope', {cookie: dc});
        assert.equal(nope.status, 200);
        assert.equal(await nope.text(), body, 'any other as: the choice');
        // I am new to Paceline: today's form, and the way back to the choice
        const asNew = await get(srv.base, '/signin/new?as=new', {cookie: dc});
        assert.equal(asNew.status, 200);
        const newBody = await asNew.text();
        assert.match(newBody, /<h1>Create account<\/h1>/);
        assert.match(newBody, /<form class="stack" method="post" action="\/signin\/new">/);
        assert.match(newBody, /<input type="text" name="name" value="Mia K" maxlength="60" required autocomplete="name">/);
        assert.match(newBody, /<input type="email" name="email" value="mia@example\.org" maxlength="254" required autocomplete="email">/);
        assert.ok(newBody.includes(esc(CREATE_INTRO)), newBody);
        assert.ok(newBody.includes(esc(EMAIL_HINT)), newBody);
        assert.match(newBody, /<a class="uplink" href="\/privacy">/);
        assert.match(newBody, BACK_TO_CHOICE);
        assert.doesNotMatch(newBody, /<script/i);
        assert.doesNotMatch(asNew.headers.get('content-security-policy'), /discord/);
        // I have an account: the address only, empty, never the one Discord reported
        const asHave = await get(srv.base, '/signin/new?as=have', {cookie: dc});
        assert.equal(asHave.status, 200);
        const haveBody = await asHave.text();
        assert.match(haveBody, /<h1>Add Discord to your account<\/h1>/);
        assert.ok(haveBody.includes(`<p>${HAVE_INTRO}</p>`), haveBody);
        assert.ok(haveBody.includes('<form class="stack" method="post" action="/signin/new"><input type="hidden" name="as" value="have">'), haveBody);
        assert.ok(haveBody.includes('<input type="email" name="email" value="" maxlength="254" required autocomplete="email">'), haveBody);
        assert.match(haveBody, /<button class="btn primary block" type="submit">(<svg[\s\S]*?<\/svg>)?Continue<\/button>/);
        assert.match(haveBody, BACK_TO_CHOICE);
        assert.ok(!haveBody.includes('mia@example.org') && !haveBody.includes('Mia K'), 'nothing Discord reported');
        assert.doesNotMatch(haveBody, /<script/i);
        assert.doesNotMatch(asHave.headers.get('content-security-policy'), /discord/);
        // the GETs store nothing and use nothing up
        assert.equal(changes(srv.server.db), before, 'nothing stored');
        assert.equal((await get(srv.base, '/signin/new', {cookie: dc})).status, 200, 'the registration still works');
        assert.deepEqual(srv.mailer.sent, []);
        // without a registration: the Sign in page, whatever is asked
        for (const q of ['', '?as=new', '?as=have']) {
            const none = await get(srv.base, `/signin/new${q}`);
            assert.deepEqual([none.status, none.headers.get('location')], [303, '/signin'], q);
        }
    } finally {
        await srv.stop();
    }
});


test('kept: the account is made confirmed with Discord linked, signed in, no mail', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        // same origin only
        assert.equal((await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc, site: 'cross-site'})).status, 403);
        const writes = changes(srv.server.db);
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'MIA@example.org'}, {cookie: dc});
        assert.equal(res.status, 303, await res.clone().text());
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'the registration cookie goes');
        const {token} = meCookieOf(res);
        const mia = srv.store.personByDiscord(ID2);
        assert.ok(mia);
        assert.deepEqual({name: mia.name, email: mia.email, discord: mia.discord, confirmedAt: mia.confirmedAt},
            {name: 'Mia', email: 'MIA@example.org', discord: {id: ID2, at: iso(START)}, confirmedAt: iso(START)});
        assert.deepEqual(personOf(srv, mia.id).discord, {id: ID2, at: iso(START)}, 'stored: the id and the date only');
        assert.deepEqual(devices(srv.store, mia.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'discord']]);
        assert.deepEqual(mia.log.map(l => [l.what, l.by]), [['discord-added', mia.id], ['device-signin-discord', mia.id]]);
        assert.equal(changes(srv.server.db) - writes, 1 + 1, 'the person, then the device');
        assert.deepEqual(srv.mailer.sent, [], 'no mail');
        assert.deepEqual(srv.store.clubsOf(mia.id), [], 'in no club yet');
        const gone = await get(srv.base, '/signin/new', {cookie: dc});
        assert.deepEqual([gone.status, gone.headers.get('location')], [303, '/signin'], 'the registration is used up');
    } finally {
        await srv.stop();
    }
});


test('the no-club page of an account made with Discord says to remove Discord here first', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(res.status, 303, await res.clone().text());
        const {pair} = meCookieOf(res);
        const home = await get(srv.base, '/', {cookie: pair});
        assert.equal(home.status, 200);
        const body = await home.text();
        assert.ok(textOf(body).includes('You are in no club yet.'), textOf(body));
        assert.ok(body.includes('<p class="hint">Do you have a Paceline account under another address? To sign in to it with Discord: '
            + 'remove Discord in Your account here, log out, sign in with the other address and add Discord in Your account there.</p>'), textOf(body));
        assert.ok(!body.includes('Log out, then sign in with that address.'), 'not the plain line');
    } finally {
        await srv.stop();
    }
});


test('a server that cannot send a sign-in mail: the no-club page has no line for an account under another address, plain or with Discord', async () => {
    const OTHER = 'Do you have a Paceline account under another address?';
    const seen = [];
    // no mailer (PUBLIC_URL set), and a mailer without PUBLIC_URL (no link for a mail); Discord on in both
    for (const [what, env, mailer] of [['no mailer', {PUBLIC_URL}, null], ['no PUBLIC_URL', {SMTP_HOST: ENV.SMTP_HOST, MAIL_FROM: ENV.MAIL_FROM}, fakeMailer()]]) {
        const srv = await startServer({env, clock: {now: START}, mailer, discord: fakeDiscord()});
        try {
            assert.equal(srv.server.mailer, mailer, what);
            seedPerson(srv.store);
            seedPerson(srv.store, {pid: TOM, name: 'Tom', email: 'tom@example.org', discord: {id: ID2, at: iso(START)}});
            for (const pid of [LENA, TOM]) {
                const home = await get(srv.base, '/', {cookie: deviceCookie(srv.store, pid)});
                assert.equal(home.status, 200);
                const text = textOf(await home.text());
                assert.ok(text.includes('You are in no club yet.') && text.includes('Your account') && text.includes('Log out'), text);
                if (text.includes(OTHER)) {
                    seen.push([what, pid, text.slice(text.indexOf(OTHER), text.indexOf(OTHER) + 120)]);
                }
            }
        } finally {
            await srv.stop();
        }
    }
    assert.deepEqual(seen, []);
});


test('kept: paceline.db refusing the person row stores nothing and signs in nobody', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const undo = refuseWrites(srv.server.db, 'people', ['INSERT']);
        let res;
        try {
            res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        } finally {
            undo();
        }
        assert.notEqual(res.status, 303);
        await res.text();
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        assert.deepEqual(rows(srv.server.db, 'SELECT pid FROM people'), [], 'no person row');
        assert.deepEqual(srv.store.people(), [], 'nor in memory');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(srv.mailer.sent, []);
        // a failed write is an internal error (500): the browser keeps its cookie and the registration
        // stays, so the page still works: sent again once the database takes it, the account is made
        assert.equal(res.status, 500);
        assert.equal(setCookie(res, DC_COOKIE), undefined, 'the registration cookie stays');
        const again = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(again.status, 303);
        meCookieOf(again);
        assert.equal(srv.store.personByDiscord(ID2).name, 'Mia');
    } finally {
        await srv.stop();
    }
});


test('kept: a refusal the store gives (the person too big) is "This page has expired. Start again.": the cookie and the registration go, nothing made', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const createPerson = srv.store.createPerson;
        srv.store.createPerson = () => {
            throw new ClubError('too-big');
        };
        let res;
        try {
            res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        } finally {
            srv.store.createPerson = createPerson;
        }
        assert.equal(res.status, 400);
        assert.ok(textOf(await res.text()).includes(EXPIRED));
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'the registration cookie goes');
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        // the registration went with it: a page sent again with the old cookie (a browser that kept
        // it) gets the same and makes nothing, and the Create account page is gone
        const again = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(again.status, 400);
        assert.ok(textOf(await again.text()).includes(EXPIRED));
        assert.equal(setCookie(again, '__Host-pl_me'), undefined);
        const page = await get(srv.base, '/signin/new', {cookie: dc});
        assert.deepEqual([page.status, page.headers.get('location')], [303, '/signin']);
        assert.deepEqual(srv.store.people(), []);
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(srv.mailer.sent, []);
    } finally {
        await srv.stop();
    }
});


// After a Create account mail to Lena's address (the browser with the ask cookie `ask`): the mail says
// it adds Discord; its code in that browser signs Lena in by mail and adds Discord (the 'way-added'
// mail, Add's own flash on Your account); then Continue with Discord (`code`) signs her in.
// `others`: mails to other addresses this test sent before, left out.
async function codeAddsDiscord(srv, ask, {code: way = 'c1', others = []} = {}) {
    const mine = () => srv.mailer.sent.filter(m => !others.includes(m.to));
    assert.deepEqual(mine().map(m => [m.kind, m.to, m.budget, m.subject]), [['sign-in', ADDRESS, 'signin', WAY_SUBJECT]]);
    assert.ok(mine()[0].text.includes('to add Discord to it'), mine()[0].text);
    assert.ok(mine()[0].text.includes('Do not pass the code on'), mine()[0].text);
    const {code} = mailed(mine()[0]);
    const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
    assert.equal(done.status, 303, await done.clone().text());
    assert.equal(done.headers.get('location'), '/account');
    const {pair, token} = meCookieOf(done);
    const lena = srv.store.person(LENA);
    assert.deepEqual({name: lena.name, email: lena.email, discord: lena.discord},
        {name: 'Lena', email: ADDRESS, discord: {id: ID2, at: iso(START)}}, 'not renamed, Discord added');
    assert.deepEqual(devices(srv.store).map(d => [d.hash, d.via]), [[tokenHash(token), 'mail']]);
    assert.deepEqual(lena.log.slice(-2).map(l => [l.what, l.by]), [['device-signin', LENA], ['discord-added', LENA]], 'signed in first, then added');
    assert.equal(srv.store.people().length, 1, 'no new person');
    assert.deepEqual(mine().map(m => [m.kind, m.to, m.budget, m.subject]),
        [['sign-in', ADDRESS, 'signin', WAY_SUBJECT], ['way-added', ADDRESS, 'other', 'Discord was added to your account']]);
    const {body} = await follow(srv, done, pair);
    assert.ok(textOf(body).includes(LINK_DONE), textOf(body));
    assert.match(body, UNLINK_FORM);
    assert.doesNotMatch(body, LINK_FORM);
    // that Discord account signs Lena in from now on
    const {res} = await signInWith(srv, way);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/manage');
    meCookieOf(res);
}


test('kept but Lena\'s address: no refusal; the same answer as a changed address, her mail says it adds Discord; the code signs her in and adds Discord', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'Captain@Example.org', verified: true, name: 'Mia K'},
        c2: {id: ID3, email: 'mia@example.org', verified: true, name: 'Mia K'},
    })});
    try {
        seed(srv.store);
        // a second newcomer changes the address to one without an account: the answer to compare with
        const other = await newcomer(srv, 'c2');
        const changed = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: other.dc});
        assert.equal(changed.status, 200);
        const changedBody = await changed.text();
        await settle();

        const {dc} = await newcomer(srv, 'c1');
        const before = [changes(srv.server.db), personJson(srv.server.db, LENA)];
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'captain@example.org'}, {cookie: dc});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.equal(body, changedBody, 'byte for byte the answer for an address without an account');
        assert.ok(textOf(body).includes(SENT), textOf(body));
        assert.match(body, /action="\/signin\/code"/);
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'the registration cookie goes');
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        const ask = askOf(res);
        assert.ok(ask, 'the ask cookie');
        const gone = await get(srv.base, '/signin/new', {cookie: dc});
        assert.deepEqual([gone.status, gone.headers.get('location')], [303, '/signin'], 'the registration is used up');
        await settle();
        assert.deepEqual([changes(srv.server.db), personJson(srv.server.db, LENA)], before, 'nothing stored before the code, Discord not linked to Lena');
        assert.equal(srv.store.personByDiscord(ID2), null);
        await codeAddsDiscord(srv, ask, {others: ['mia@example.net']});
    } finally {
        await srv.stop();
    }
});


test('changed: the code page and one sign-in mail from the \'new\' budget; the code makes the account with Discord linked', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: dc});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes(SENT), textOf(body));
        assert.match(body, /action="\/signin\/code"/);
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const ask = askOf(res);
        assert.ok(ask, 'the ask cookie');
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget]), [['sign-in', 'mia@example.net', 'new']]);
        assert.equal(srv.store.people().length, 0, 'nothing made before the code');
        const gone = await get(srv.base, '/signin/new', {cookie: dc});
        assert.deepEqual([gone.status, gone.headers.get('location')], [303, '/signin'], 'the registration is gone');
        const {code} = mailed(srv.mailer.sent[0]);
        const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/manage');
        meCookieOf(done);
        const mia = srv.store.personByAddress('mia@example.net');
        assert.ok(mia);
        assert.deepEqual({name: mia.name, email: mia.email, discord: mia.discord, confirmedAt: mia.confirmedAt},
            {name: 'Mia', email: 'mia@example.net', discord: {id: ID2, at: iso(START)}, confirmedAt: iso(START)});
        assert.deepEqual(devices(srv.store, mia.id).map(d => d.via), ['mail']);
        assert.equal(srv.mailer.sent.length, 1, 'no other mail');
    } finally {
        await srv.stop();
    }
});


test('changed, the link opened in another browser: the account without Discord, Your account says so', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: dc});
        assert.equal(res.status, 200);
        await res.text();
        await settle();
        const {link} = mailed(srv.mailer.sent[0]);
        // the phone: no ask cookie of the browser that went to Discord
        const done = await post(srv.base, `/s/${link}`);
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        const mia = srv.store.personByAddress('mia@example.net');
        assert.deepEqual({name: mia.name, discord: mia.discord, confirmedAt: mia.confirmedAt}, {name: 'Mia', discord: null, confirmedAt: iso(START)});
        assert.equal(srv.store.personByDiscord(ID2), null);
        const {body} = await follow(srv, done, pair);
        assert.ok(textOf(body).includes(textOf(esc(NOT_ADDED))), textOf(body));
        assert.match(body, LINK_FORM, 'Add Discord is right there');
    } finally {
        await srv.stop();
    }
});


test('changed, the link opened in the browser that went to Discord: the account with Discord linked', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: dc});
        assert.equal(res.status, 200);
        await res.text();
        const ask = askOf(res);
        await settle();
        const {link} = mailed(srv.mailer.sent[0]);
        // the same browser: it holds the ask cookie of the request
        const done = await post(srv.base, `/s/${link}`, {}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/manage');
        const {token} = meCookieOf(done);
        const mia = srv.store.personByAddress('mia@example.net');
        assert.deepEqual({name: mia.name, email: mia.email, discord: mia.discord, confirmedAt: mia.confirmedAt},
            {name: 'Mia', email: 'mia@example.net', discord: {id: ID2, at: iso(START)}, confirmedAt: iso(START)});
        assert.equal(srv.store.personByDiscord(ID2)?.id, mia.id);
        assert.deepEqual(devices(srv.store, mia.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'mail']]);
        assert.equal(srv.store.people().length, 1, 'one person');
        assert.equal(srv.mailer.sent.length, 1, 'no other mail');
    } finally {
        await srv.stop();
    }
});


test('changed, the link opened in another browser that has its own ask cookie: the account without Discord, Your account says so', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: dc});
        assert.equal(res.status, 200);
        await res.text();
        const ask = askOf(res);
        await settle();
        const {link} = mailed(srv.mailer.sent[0]);
        // a laptop that asked for a sign-in itself: an ask cookie, but not the one of the request
        const other = await otherBrowserAsk(srv, ask);
        const done = await post(srv.base, `/s/${link}`, {}, {cookie: other});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        const mia = srv.store.personByAddress('mia@example.net');
        assert.deepEqual({name: mia.name, discord: mia.discord, confirmedAt: mia.confirmedAt}, {name: 'Mia', discord: null, confirmedAt: iso(START)});
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.ok(!mia.log.some(l => l.what === 'discord-added'), JSON.stringify(mia.log.map(l => l.what)));
        const {body} = await follow(srv, done, pair);
        assert.ok(textOf(body).includes(textOf(esc(NOT_ADDED))), textOf(body));
    } finally {
        await srv.stop();
    }
});


test('changed to Lena\'s address: her mail says it adds Discord; the code signs her in and adds Discord', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seed(srv.store);
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'Captain@example.org'}, {cookie: dc});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes(SENT), 'the same answer as for any address');
        const ask = askOf(res);
        await settle();
        await codeAddsDiscord(srv, ask);
    } finally {
        await srv.stop();
    }
});


// Lena's address on Create account of a newcomer back from Discord with `code` (Discord verified
// mia@example.org, so the address is a changed one): the ask cookie of that browser and the mail's
// code and link.
async function toLena(srv, code = 'c1') {
    const {dc} = await newcomer(srv, code);
    const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'Captain@example.org'}, {cookie: dc});
    assert.equal(res.status, 200);
    await res.text();
    const ask = askOf(res);
    assert.ok(ask, 'the ask cookie');
    await settle();
    assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['sign-in', ADDRESS, WAY_SUBJECT]]);
    return {ask, ...mailed(srv.mailer.sent[0])};
}

const wayAdded = mailer => mailer.sent.filter(m => m.kind === 'way-added');


test('Lena\'s address, the link opened in another browser: she is signed in there, Discord is not added, and the code is used up', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seed(srv.store);
        const {ask, code, link} = await toLena(srv);
        // the phone: no ask cookie of the browser that went to Discord
        const done = await post(srv.base, `/s/${link}`);
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        assert.deepEqual(devices(srv.store).map(d => d.via), ['mail'], 'signed in there');
        const {body} = await follow(srv, done, pair);
        assert.ok(textOf(body).includes(textOf(esc(NOT_ADDED_HERE))), textOf(body));
        assert.match(body, LINK_FORM, 'Add Discord is right there');
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(srv.mailer.sent.length, 1, 'no other mail');
        // the code of the same mail, typed in the browser that went to Discord: used up with the link
        const late = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(late.status, 400);
        assert.ok(textOf(await late.text()).includes('That code is wrong or has expired.'));
        assert.equal(setCookie(late, '__Host-pl_me'), undefined);
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.equal(srv.mailer.sent.length, 1);
    } finally {
        await srv.stop();
    }
});


test('Lena\'s address, the link opened in the browser that went to Discord: signed in and Discord added', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seed(srv.store);
        const {ask, link} = await toLena(srv);
        const done = await post(srv.base, `/s/${link}`, {}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair, token} = meCookieOf(done);
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID2, at: iso(START)});
        assert.deepEqual(personOf(srv).discord, {id: ID2, at: iso(START)}, 'stored: the id and the date only');
        assert.deepEqual(devices(srv.store).map(d => [d.hash, d.via]), [[tokenHash(token), 'mail']]);
        assert.deepEqual(wayAdded(srv.mailer).map(m => [m.to, m.budget]), [[ADDRESS, 'other']], 'one way-added mail');
        assert.ok(textOf((await follow(srv, done, pair)).body).includes(LINK_DONE));
    } finally {
        await srv.stop();
    }
});


test('a Discord account another account holds by then is never moved; an account that has another Discord account keeps it', async () => {
    const answers = {c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}};
    // (a) Tom adds that Discord account to his while Lena's mail is on its way
    let srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        seedPerson(srv.store, {pid: TOM, name: 'Tom', email: 'tom@example.org'});
        const {ask, code} = await toLena(srv);
        srv.store.changePerson(TOM, p => {
            p.discord = {id: ID2, at: iso(START)};
        });
        const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        assert.ok(textOf((await follow(srv, done, pair)).body).includes(OTHER_ACCOUNT));
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.personByDiscord(ID2).id, TOM, 'Tom keeps it');
        assert.deepEqual(srv.store.person(TOM).discord, {id: ID2, at: iso(START)});
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
    // (b) Lena has another Discord account: she keeps it
    srv = await setup({discord: fakeDiscord(answers)});
    try {
        const had = {id: ID3, at: '2026-11-20T10:00:00.000Z'};
        seed(srv.store, {discord: had});
        const {ask, code} = await toLena(srv);
        const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        const {body} = await follow(srv, done, pair);
        assert.ok(textOf(body).includes(ALREADY), textOf(body));
        assert.match(body, UNLINK_FORM, 'Remove is right there');
        assert.deepEqual(srv.store.person(LENA).discord, had, 'not swapped');
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
    // (c) Lena added that very Discord account meanwhile: nothing to add, nothing to say
    srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        const {ask, code} = await toLena(srv);
        const had = {id: ID2, at: '2026-11-20T10:00:00.000Z'};
        srv.store.changePerson(LENA, p => {
            p.discord = had;
        });
        const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/manage');
        meCookieOf(done);
        assert.deepEqual(srv.store.person(LENA).discord, had, 'its date unchanged');
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
});


test('the sign-in comes first: a full account or a refused link write adds nothing half', async () => {
    const answers = {c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}};
    // (a) Lena at her size cap: no device fits, so nothing is added either; also when the link alone
    // would still fit (room for it, not for a device)
    const linked = p => {
        const after = structuredClone(p);
        linkWay(after, 'discord', {id: ID2}, START, {by: LENA});
        return Buffer.byteLength(JSON.stringify(after)) - Buffer.byteLength(JSON.stringify(p));
    };
    for (const room of [10, 'link']) {
        const srv = await setup({discord: fakeDiscord(answers)});
        try {
            seed(srv.store);
            const {ask, code} = await toLena(srv);
            srv.store.changePerson(LENA, p => {
                p.log.push({at: iso(START), what: 'name', label: ''});
            });
            const free = room === 'link' ? linked(srv.store.person(LENA)) : room;
            const size = () => Buffer.byteLength(JSON.stringify(srv.store.person(LENA)));
            srv.store.changePerson(LENA, p => {
                p.log.at(-1).label = 'x'.repeat(MAX_PERSON_BYTES - free - size());
            });
            assert.equal(size(), MAX_PERSON_BYTES - free);
            const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
            assert.equal(done.status, 409, `room ${room}`);
            assert.ok(textOf(await done.text()).includes('This account is full'));
            assert.equal(setCookie(done, '__Host-pl_me'), undefined);
            assert.equal(srv.store.person(LENA).discord, null, `room ${room}`);
            assert.equal(srv.store.personByDiscord(ID2), null);
            assert.deepEqual(wayAdded(srv.mailer), []);
        } finally {
            await srv.stop();
        }
    }
    // (b, c) the write after the sign-in's (the link) refused by the store, or failing
    for (const error of [new ClubError('too-big'), new Error('disk')]) {
        const srv = await setup({discord: fakeDiscord(answers)});
        try {
            seed(srv.store);
            const {ask, code} = await toLena(srv);
            const changePerson = srv.store.changePerson;
            srv.store.changePerson = (pid, fn) => {
                if (pid === LENA && devices(srv.store).length > 0) {
                    throw error;
                }
                return changePerson.call(srv.store, pid, fn);
            };
            let done;
            try {
                done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
            } finally {
                srv.store.changePerson = changePerson;
            }
            if (error instanceof ClubError) {
                assert.equal(done.status, 303, await done.clone().text());
                assert.equal(done.headers.get('location'), '/account');
                const {pair} = meCookieOf(done);
                assert.match((await follow(srv, done, pair)).body, /<div class="flash err" role="status">/);
            } else {
                assert.equal(done.status, 500);
                await done.text();
            }
            assert.deepEqual(devices(srv.store).map(d => d.via), ['mail'], `${error.message}: signed in first`);
            assert.equal(srv.store.person(LENA).discord, null, error.message);
            assert.equal(srv.store.personByDiscord(ID2), null, error.message);
            assert.deepEqual(wayAdded(srv.mailer), [], error.message);
        } finally {
            await srv.stop();
        }
    }
});


test('no way without Create account: a plain sign-in from a browser with a registration adds nothing; a newer request replaces the one with the way', async () => {
    const answers = {c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}};
    // (a) a newcomer's browser signs in by mail on the Sign in page
    let srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        const {dc} = await newcomer(srv, 'c1');
        const asked = await post(srv.base, '/signin', {email: 'captain@example.org'}, {cookie: dc});
        assert.equal(asked.status, 200);
        await asked.text();
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['sign-in', ADDRESS, 'Your Paceline sign-in']]);
        const {code} = mailed(srv.mailer.sent[0]);
        const done = await post(srv.base, '/signin/code', {code}, {cookie: `${dc}; ${askOf(asked)}`});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/manage');
        meCookieOf(done);
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
    // (b) the page of the Create account mail asks again on the Sign in page: that request replaces it
    srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        const first = await toLena(srv);
        const asked = await post(srv.base, '/signin', {email: 'captain@example.org'}, {cookie: first.ask});
        assert.equal(asked.status, 200);
        await asked.text();
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => m.subject), [WAY_SUBJECT, 'Your Paceline sign-in']);
        const second = mailed(srv.mailer.sent[1]);
        const old = await post(srv.base, '/signin/code', {code: first.code}, {cookie: first.ask});
        assert.equal(old.status, 400);
        await old.text();
        const done = await post(srv.base, '/signin/code', {code: second.code}, {cookie: first.ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/manage');
        meCookieOf(done);
        assert.equal(srv.store.person(LENA).discord, null);
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
    // (c) the mail refused (over its budget): the same answer, nothing opened, nothing sent
    srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        srv.mailer.refuse = true;
        const plain = await post(srv.base, '/signin', {email: 'captain@example.org'});
        assert.equal(plain.status, 200);
        const plainBody = await plain.text();
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'Captain@example.org'}, {cookie: dc});
        assert.equal(res.status, 200);
        assert.equal(await res.text(), plainBody, 'the answer of the Sign in page');
        await settle();
        assert.equal(srv.server.web.signins.size(), 0, 'no request opened');
        assert.deepEqual(srv.mailer.sent, []);
        assert.equal(srv.store.person(LENA).discord, null);
    } finally {
        await srv.stop();
    }
});


// I have an account: POST /signin/new with `as` have and the address `email`, from the browser of the
// registration cookie `dc` (and `cookie` beside it, e.g. an ask cookie).
const askHave = (srv, dc, email, {cookie, site} = {}) => post(srv.base, '/signin/new', {as: 'have', email}, {cookie: cookie ? `${dc}; ${cookie}` : dc, site});

// Six digits that are not `code`.
const wrongCode = code => String((Number(code) + 1) % 1e6).padStart(6, '0');


test('I have an account, Lena\'s address: the same answer as any sign-in; the code signs her in and adds Discord', async () => {
    const answers = {c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}};
    let srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        // the answers to compare with: the Sign in page's, and another newcomer's for an address without an account
        const plain = await post(srv.base, '/signin', {email: 'nobody@example.net'});
        assert.equal(plain.status, 200);
        const plainBody = await plain.text();
        const other = await newcomer(srv, 'c1');
        const nobody = await askHave(srv, other.dc, 'nobody@example.net');
        assert.equal(nobody.status, 200);
        const nobodyBody = await nobody.text();
        await settle();
        const others = ['nobody@example.net'];

        const {dc} = await newcomer(srv, 'c1');
        // same origin only: refused, the registration stays
        const cross = await askHave(srv, dc, 'Captain@example.org', {site: 'cross-site'});
        assert.equal(cross.status, 403);
        await cross.text();
        assert.equal((await get(srv.base, '/signin/new?as=have', {cookie: dc})).status, 200, 'the registration stays');
        const before = [changes(srv.server.db), personJson(srv.server.db, LENA)];
        const res = await askHave(srv, dc, 'Captain@example.org');
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.equal(body, nobodyBody, 'byte for byte the answer for an address without an account');
        assert.equal(body, plainBody, 'byte for byte the Sign in page\'s answer');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, 'the registration cookie goes');
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'nobody signed in');
        const ask = askOf(res);
        assert.ok(ask, 'the ask cookie');
        assert.deepEqual(res.headers.getSetCookie().map(l => l.split('=')[0]).sort(), nobody.headers.getSetCookie().map(l => l.split('=')[0]).sort(),
            'the same cookies as for an address without an account');
        const gone = await get(srv.base, '/signin/new', {cookie: dc});
        assert.deepEqual([gone.status, gone.headers.get('location')], [303, '/signin'], 'the registration is used up');
        await settle();
        assert.deepEqual([changes(srv.server.db), personJson(srv.server.db, LENA)], before, 'nothing stored before the code');
        assert.deepEqual(srv.mailer.sent.filter(m => !others.includes(m.to)).map(m => [m.kind, m.to, m.budget, m.subject]),
            [['sign-in', ADDRESS, 'signin', WAY_SUBJECT]]);
        await codeAddsDiscord(srv, ask, {others});
        assert.deepEqual({name: srv.store.person(LENA).name, discord: srv.store.person(LENA).discord}, {name: 'Lena', discord: {id: ID2, at: iso(START)}});
        assert.equal(wayAdded(srv.mailer).length, 1, 'one way-added mail');
    } finally {
        await srv.stop();
    }
    // the link opened in another browser (no ask cookie): signed in there, Discord not added
    srv = await setup({discord: fakeDiscord(answers)});
    try {
        seed(srv.store);
        const {dc} = await newcomer(srv, 'c1');
        const res = await askHave(srv, dc, 'captain@example.org');
        assert.equal(res.status, 200);
        await res.text();
        await settle();
        const {link} = mailed(srv.mailer.sent[0]);
        const done = await post(srv.base, `/s/${link}`);
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        assert.ok(textOf((await follow(srv, done, pair)).body).includes(textOf(esc(NOT_ADDED_HERE))));
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
});


test('Lena\'s address, the link opened in another browser that has its own ask cookie: she is signed in there, Discord is not added', async t => {
    const answers = {c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}};
    for (const from of ['Create account', 'I have an account']) {
        await t.test(from, async () => {
            const srv = await setup({discord: fakeDiscord(answers)});
            try {
                seed(srv.store);
                let ask, link;
                if (from === 'Create account') {
                    ({ask, link} = await toLena(srv));
                } else {
                    const {dc} = await newcomer(srv, 'c1');
                    const res = await askHave(srv, dc, 'captain@example.org');
                    assert.equal(res.status, 200);
                    await res.text();
                    ask = askOf(res);
                    await settle();
                    assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['sign-in', ADDRESS, WAY_SUBJECT]]);
                    ({link} = mailed(srv.mailer.sent[0]));
                }
                // a laptop that asked for a sign-in itself: an ask cookie, but not the one of the request
                const other = await otherBrowserAsk(srv, ask);
                const done = await post(srv.base, `/s/${link}`, {}, {cookie: other});
                assert.equal(done.status, 303, await done.clone().text());
                assert.equal(done.headers.get('location'), '/account');
                const {pair} = meCookieOf(done);
                const {body} = await follow(srv, done, pair);
                assert.ok(textOf(body).includes(textOf(esc(NOT_ADDED_HERE))), textOf(body));
                assert.equal(srv.store.person(LENA).discord, null);
                assert.equal(srv.store.personByDiscord(ID2), null);
                assert.deepEqual(wayAdded(srv.mailer), []);
                assert.ok(!srv.store.person(LENA).log.some(l => l.what === 'discord-added'), 'no discord-added in her log');
            } finally {
                await srv.stop();
            }
        });
    }
});


test('I have an account, an address without one: the same answer; the mail says no account uses it and has no code; nothing is made', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seed(srv.store);
        const {dc} = await newcomer(srv, 'c1');
        const people = srv.store.people().map(p => p.id);
        const writes = changes(srv.server.db);
        const requests = srv.server.web.signins.size();
        const res = await askHave(srv, dc, 'nobody@example.net');
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes(SENT), textOf(body));
        const ask = askOf(res);
        assert.ok(ask, 'the ask cookie');
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget, m.subject]), [['sign-in', 'nobody@example.net', 'new', NO_ACCOUNT_SUBJECT]]);
        const {text, html} = srv.mailer.sent[0];
        assert.ok(text.includes('no Paceline account uses this address'), text);
        assert.deepEqual(text.match(/https?:\/\/\S+/g), [`${PUBLIC_URL}/signin`], 'the Sign in page its one link');
        for (const part of [text, html]) {
            assert.doesNotMatch(part, /\b\d{6}\b/, 'no code');
            assert.doesNotMatch(part, /\/s\//, 'no sign-in link');
        }
        assert.equal(srv.server.web.signins.size(), requests, 'no request opened');
        assert.deepEqual(srv.store.people().map(p => p.id), people, 'nobody made');
        assert.equal(changes(srv.server.db), writes, 'nothing stored');
        assert.equal(srv.store.personByDiscord(ID2), null);
        // a code typed on that page: the wrong-code answer, as on the page of an address that has an account
        const wrong = await post(srv.base, '/signin/code', {code: '123456'}, {cookie: ask});
        const wrongBody = await wrong.text();
        const lena = await newcomer(srv, 'c1');
        const asked = await askHave(srv, lena.dc, 'captain@example.org');
        assert.equal(asked.status, 200);
        await asked.text();
        await settle();
        const {code} = mailed(srv.mailer.sent.at(-1));
        const lenaWrong = await post(srv.base, '/signin/code', {code: wrongCode(code)}, {cookie: askOf(asked)});
        assert.deepEqual([wrong.status, wrongBody], [lenaWrong.status, await lenaWrong.text()], 'the same answer to a wrong code');
        assert.equal(wrong.status, 400);
    } finally {
        await srv.stop();
    }
});


test('I have an account: no address is the page again; over the client\'s limit the same answer and nothing sent', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'},
        c2: {id: ID3, email: 'Captain@Example.org', verified: true, name: 'Mia K'},
    })});
    try {
        seed(srv.store);
        const {dc} = await newcomer(srv, 'c1');
        const bad = await askHave(srv, dc, 'no address');
        assert.equal(bad.status, 400);
        const badBody = await bad.text();
        assert.match(badBody, /<h1>Add Discord to your account<\/h1>/);
        assert.ok(textOf(badBody).includes('Enter an e-mail address in Latin letters, digits and dots before the @.'), textOf(badBody));
        assert.ok(badBody.includes('<input type="email" name="email" value="no address" maxlength="254" required autocomplete="email">'), badBody);
        assert.ok(badBody.includes('<input type="hidden" name="as" value="have">'), 'the address form, not New account');
        assert.ok(!badBody.includes('name="name"'), 'not New account');
        assert.equal(setCookie(bad, DC_COOKIE), undefined, 'the registration cookie stays');
        // the registration still works: the answer below the limit
        const below = await askHave(srv, dc, 'captain@example.org');
        assert.equal(below.status, 200);
        const belowBody = await below.text();
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.to, m.subject]), [[ADDRESS, WAY_SUBJECT]]);
        // five more mail requests from this client: over its limit
        for (let i = 0; i < 5; i++) {
            const r = await post(srv.base, '/signin', {email: 'other@example.net'});
            assert.equal(r.status, 200);
            await r.text();
        }
        await settle();
        const sent = srv.mailer.sent.length;
        const requests = srv.server.web.signins.size();
        // I have an account over the limit: the same answer, nothing sent or opened, the registration gone
        const over = await newcomer(srv, 'c1');
        const res = await askHave(srv, over.dc, 'captain@example.org');
        assert.equal(res.status, 200);
        assert.equal(await res.text(), belowBody, 'the same answer as below the limit');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        await settle();
        assert.equal(srv.mailer.sent.length, sent, 'nothing sent');
        assert.equal(srv.server.web.signins.size(), requests, 'nothing opened');
        const gone = await get(srv.base, '/signin/new', {cookie: over.dc});
        assert.deepEqual([gone.status, gone.headers.get('location')], [303, '/signin'], 'the registration is used up');
        // New account keeping the verified address of Lena's account, over the limit: the same
        const kept = await newcomer(srv, 'c2');
        const keptRes = await post(srv.base, '/signin/new', {name: 'Mia', email: 'captain@example.org'}, {cookie: kept.dc});
        assert.equal(keptRes.status, 200);
        assert.equal(await keptRes.text(), belowBody, 'the same answer as below the limit');
        assert.equal(setCookie(keptRes, DC_COOKIE), DC_CLEARED);
        assert.equal(setCookie(keptRes, '__Host-pl_me'), undefined, 'nobody signed in');
        await settle();
        assert.equal(srv.mailer.sent.length, sent, 'nothing sent');
        assert.equal(srv.server.web.signins.size(), requests, 'nothing opened');
        const keptGone = await get(srv.base, '/signin/new', {cookie: kept.dc});
        assert.deepEqual([keptGone.status, keptGone.headers.get('location')], [303, '/signin'], 'the registration is used up');
        assert.equal(srv.store.person(LENA).discord, null);
        assert.equal(srv.store.people().length, 1);
    } finally {
        await srv.stop();
    }
});


test('I have an account, the account gone before the code: the plain name page, no Discord', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seedPerson(srv.store, {pid: TOM, name: 'Tom', email: 'tom@example.org'});
        const {dc} = await newcomer(srv, 'c1');
        const res = await askHave(srv, dc, 'tom@example.org');
        assert.equal(res.status, 200);
        await res.text();
        const ask = askOf(res);
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget, m.subject]), [['sign-in', 'tom@example.org', 'signin', WAY_SUBJECT]]);
        const {code} = mailed(srv.mailer.sent[0]);
        srv.store.changeTogether({pid: TOM, dropPerson: true}, () => {});
        assert.equal(srv.store.person(TOM), null);
        const named = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(named.status, 200, await named.clone().text());
        const page = await named.text();
        assert.match(page, /<h1>Create account<\/h1>/);
        assert.match(page, /action="\/signin\/name"/);
        const proof = /<input type="hidden" name="proof" value="([A-Za-z0-9_-]{22})">/.exec(page)?.[1];
        assert.ok(proof, page);
        SECRETS.add(proof);
        const made = await post(srv.base, '/signin/name', {proof, name: 'Tom'}, {cookie: ask});
        assert.equal(made.status, 303, await made.clone().text());
        meCookieOf(made);
        const tom = srv.store.personByAddress('tom@example.org');
        assert.ok(tom);
        assert.deepEqual({name: tom.name, discord: tom.discord}, {name: 'Tom', discord: null});
        assert.equal(srv.store.personByDiscord(ID2), null);
        assert.deepEqual(wayAdded(srv.mailer), []);
    } finally {
        await srv.stop();
    }
});


test('a Discord account added to another account meanwhile: kept, 409 and nothing made; by code, the account without Discord, Your account says so', async () => {
    const srv = await setup({discord: fakeDiscord({c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'}})});
    try {
        seed(srv.store);
        const taken = await newcomer(srv, 'c1');
        const changed = await newcomer(srv, 'c1');
        // Lena adds that Discord account to hers while both pages are open
        srv.store.changePerson(LENA, p => {
            p.discord = {id: ID2, at: iso(START)};
        });
        const writes = changes(srv.server.db);
        const kept = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: taken.dc});
        assert.equal(kept.status, 409);
        assert.ok(textOf(await kept.text()).includes(OTHER_ACCOUNT));
        assert.equal(setCookie(kept, '__Host-pl_me'), undefined);
        assert.equal(changes(srv.server.db), writes, 'nothing made');
        assert.equal(srv.store.personByAddress('mia@example.org'), null);
        // the other page types another address: the code makes the account, without Discord
        const asked = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.net'}, {cookie: changed.dc});
        assert.equal(asked.status, 200);
        await asked.text();
        await settle();
        const {code} = mailed(srv.mailer.sent.at(-1));
        const done = await post(srv.base, '/signin/code', {code}, {cookie: askOf(asked)});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        const mia = srv.store.personByAddress('mia@example.net');
        assert.deepEqual({name: mia.name, discord: mia.discord}, {name: 'Mia', discord: null});
        assert.equal(srv.store.personByDiscord(ID2).id, LENA, 'Lena keeps it');
        assert.ok(textOf((await follow(srv, done, pair)).body).includes(OTHER_ACCOUNT));
    } finally {
        await srv.stop();
    }
});


test('unverified or none: the line and an empty field; the typed address gets a code', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: false, name: 'Mia K'},
        c2: {id: ID2, email: null, verified: false, name: null},
    })});
    try {
        for (const code of ['c1', 'c2']) {
            const {body} = await newcomer(srv, code);
            assert.ok(body.includes(UNVERIFIED_LINE), code);
            assert.ok(!body.includes(esc(CREATE_INTRO)), code);
            assert.match(body, /<input type="email" name="email" value="" maxlength="254" required autocomplete="email">/, code);
            assert.ok(!body.includes('mia@example.org'), `${code}: the unverified address is not shown`);
            assert.match(body, new RegExp(`name="name" value="${code === 'c1' ? 'Mia K' : ''}"`), code);
        }
        // the address Discord gave, typed: still a code (nothing counts as kept)
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(res.status, 200);
        await res.text();
        await settle();
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget]), [['sign-in', 'mia@example.org', 'new']]);
        assert.equal(setCookie(res, '__Host-pl_me'), undefined);
        assert.deepEqual(srv.store.people(), []);
    } finally {
        await srv.stop();
    }
});


test('Review Focus 2: a reported name the form would refuse is cut or left out, never a 500; the stored name is the one sent', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'L'.repeat(70)},
        c2: {id: ID2, email: 'mia@example.org', verified: true, name: '‮evil'},
        c3: {id: ID2, email: 'mia@example.org', verified: true, name: '   '},
        c4: {id: ID2, email: 'mia@example.org', verified: true, name: '👩‍💻 Mia'},
    })});
    try {
        assert.match((await newcomer(srv, 'c1')).body, new RegExp(`name="name" value="${'L'.repeat(60)}"`));
        assert.match((await newcomer(srv, 'c2')).body, /name="name" value=""/);
        assert.match((await newcomer(srv, 'c3')).body, /name="name" value=""/);
        const {dc, body} = await newcomer(srv, 'c4');
        assert.ok(body.includes('name="name" value="👩‍💻 Mia"'), body);
        // a name the form refuses: the page again with the reason and what was typed, nothing made
        const bad = await post(srv.base, '/signin/new', {name: 'M'.repeat(61), email: 'mia@example.org'}, {cookie: dc});
        assert.equal(bad.status, 400);
        const badBody = await bad.text();
        assert.ok(textOf(badBody).includes('Your name: 1 to 60 characters.'), textOf(badBody));
        assert.ok(badBody.includes(`value="${'M'.repeat(61)}"`));
        assert.match(badBody, /name="email" value="mia@example\.org"/);
        const noMail = await post(srv.base, '/signin/new', {name: 'Mia', email: 'no address'}, {cookie: dc});
        assert.equal(noMail.status, 400);
        assert.ok(textOf(await noMail.text()).includes('Enter an e-mail address in Latin letters, digits and dots before the @.'));
        assert.deepEqual(srv.store.people(), []);
        // the name sent is the one kept
        const res = await post(srv.base, '/signin/new', {name: 'Mia K', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(res.status, 303);
        meCookieOf(res);
        assert.equal(srv.store.personByDiscord(ID2).name, 'Mia K');
    } finally {
        await srv.stop();
    }
});


test('Review Focus 3: the verified address in another spelling counts as kept; one unusable as reported counts as unverified', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'},
        c2: {id: ID3, email: 'not-an-address', verified: true, name: 'Mia K'},
        c3: {id: ID3, email: `${'a'.repeat(243)}@example.org`, verified: true, name: 'Mia K'},
    })});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const res = await post(srv.base, '/signin/new', {name: 'Mia', email: '  Mia@Example.ORG '}, {cookie: dc});
        assert.equal(res.status, 303, await res.clone().text());
        assert.equal(res.headers.get('location'), '/manage');
        meCookieOf(res);
        assert.deepEqual(srv.mailer.sent, [], 'kept: no code');
        // the local part as typed, the domain in its ASCII form (mailAddress)
        assert.equal(srv.store.personByDiscord(ID2).email, 'Mia@example.org');
        for (const code of ['c2', 'c3']) {
            assert.equal(`${'a'.repeat(243)}@example.org`.length, 255);
            const {body} = await newcomer(srv, code);
            assert.ok(body.includes(UNVERIFIED_LINE), code);
            assert.match(body, /name="email" value=""/, code);
        }
    } finally {
        await srv.stop();
    }
});


test('Review Focus 1: Create account sent again or too late: "This page has expired. Start again.", one account at most', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'},
        c2: {id: ID3, email: 'tom@example.org', verified: true, name: 'Tom'},
    })});
    try {
        const {dc} = await newcomer(srv, 'c1');
        const first = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: dc});
        assert.equal(first.status, 303);
        meCookieOf(first);
        for (const form of [{name: 'Mia', email: 'mia@example.org'}, {name: 'Mia', email: 'mia@example.net'}]) {
            const again = await post(srv.base, '/signin/new', form, {cookie: dc});
            assert.equal(again.status, 400);
            const text = textOf(await again.text());
            assert.ok(text.includes(EXPIRED) && text.includes('Sign in'), text);
            assert.equal(setCookie(again, DC_COOKIE), DC_CLEARED);
            assert.equal(setCookie(again, '__Host-pl_me'), undefined);
        }
        assert.equal(srv.store.people().length, 1);
        // the registration's 10 minutes
        const late = await newcomer(srv, 'c2');
        srv.clock.now = START + FLOW_MS;
        const res = await post(srv.base, '/signin/new', {name: 'Tom', email: 'tom@example.org'}, {cookie: late.dc});
        assert.equal(res.status, 400);
        assert.ok(textOf(await res.text()).includes(EXPIRED));
        assert.equal(srv.store.people().length, 1, 'one account at most');
        assert.equal(srv.store.personByDiscord(ID3), null);
        assert.deepEqual(srv.mailer.sent, []);
    } finally {
        await srv.stop();
    }
});


test('old purposes are read as continue', async () => {
    const srv = await setup();
    try {
        for (const purpose of ['signin', 'register', 'create']) {
            const res = await post(srv.base, '/discord/start', {purpose, name: 'Mia'});
            assert.equal(res.status, 303, purpose);
            const state = /^https:\/\/discord\.test\/a\?state=([A-Za-z0-9_-]{22})$/.exec(res.headers.get('location'))?.[1];
            assert.ok(state, purpose);
            SECRETS.add(state);
            assert.equal(setCookie(res, DC_COOKIE), `${DC_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
            assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'discord', purpose: 'continue', pid: null, back: null, next: null}, purpose);
        }
    } finally {
        await srv.stop();
    }
});


test('from an invite: Create account kept or by code, and I have an account, go back to the invite page; a cancel lands there too', async () => {
    const srv = await setup({discord: fakeDiscord({
        c1: {id: ID2, email: 'mia@example.org', verified: true, name: 'Mia K'},
        c2: {id: ID3, email: 'tom@example.org', verified: true, name: 'Tom'},
        c3: {id: ID4, email: 'mia@example.org', verified: true, name: 'Mia K'},
    })});
    try {
        seed(srv.store);
        let tok;
        srv.store.change(CID, c => {
            ({token: tok} = addInvite(c, {role: 'club', teams: [], by: LENA}, START));
        });
        SECRETS.add(tok);
        // the invite page's button carries the invite
        const page = await (await get(srv.base, `/i/${tok}`)).text();
        assert.match(page, new RegExp(`<form method="post" action="/discord/start"><input type="hidden" name="purpose" value="continue"><input type="hidden" name="invite" value="${tok}"><button[^>]*type="submit"><svg class="d" .*?</svg><span>Continue with Discord</span></button></form>`));
        // kept
        const kept = await newcomer(srv, 'c1', {form: {invite: tok}});
        const made = await post(srv.base, '/signin/new', {name: 'Mia', email: 'mia@example.org'}, {cookie: kept.dc});
        assert.equal(made.status, 303);
        assert.equal(made.headers.get('location'), `/i/${tok}`);
        const mia = meCookieOf(made);
        assert.ok(textOf(await (await get(srv.base, `/i/${tok}`, {cookie: mia.pair})).text()).includes('Join Kettenfett RC as Club?'));
        // by code
        const changed = await newcomer(srv, 'c2', {form: {invite: tok}});
        const asked = await post(srv.base, '/signin/new', {name: 'Tom', email: 'tom@example.net'}, {cookie: changed.dc});
        assert.equal(asked.status, 200);
        const askBody = await asked.text();
        assert.match(askBody, new RegExp(`<input type="hidden" name="invite" value="${tok}">`), 'the code page knows the way back');
        await settle();
        const {code} = mailed(srv.mailer.sent.at(-1));
        const done = await post(srv.base, '/signin/code', {code, invite: tok}, {cookie: askOf(asked)});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), `/i/${tok}`);
        meCookieOf(done);
        assert.equal(srv.store.personByAddress('tom@example.net').discord.id, ID3);
        // I have an account (Lena's address): the code goes back to the invite page, Discord added
        const have = await newcomer(srv, 'c3', {form: {invite: tok}});
        const haveAsked = await askHave(srv, have.dc, 'captain@example.org');
        assert.equal(haveAsked.status, 200);
        assert.match(await haveAsked.text(), new RegExp(`<input type="hidden" name="invite" value="${tok}">`), 'the code page knows the way back');
        await settle();
        assert.deepEqual([srv.mailer.sent.at(-1).to, srv.mailer.sent.at(-1).subject], [ADDRESS, WAY_SUBJECT]);
        const lenaCode = mailed(srv.mailer.sent.at(-1)).code;
        const added = await post(srv.base, '/signin/code', {code: lenaCode, invite: tok}, {cookie: askOf(haveAsked)});
        assert.equal(added.status, 303, await added.clone().text());
        assert.equal(added.headers.get('location'), `/i/${tok}`);
        meCookieOf(added);
        assert.deepEqual(srv.store.person(LENA).discord, {id: ID4, at: iso(START)});
        assert.deepEqual(wayAdded(srv.mailer).map(m => m.to), [ADDRESS], 'one way-added mail');
        // a cancel on Discord: the invite page with the line
        const {state, dc} = await begin(srv, {purpose: 'continue', form: {invite: tok}});
        const cancelled = await back(srv, {error: 'access_denied', state}, {cookie: dc});
        assert.equal(cancelled.status, 200);
        const text = textOf(await cancelled.text());
        assert.ok(text.includes(CANCELLED) && text.includes('Join Kettenfett RC as Club?'), text);
        assert.equal(srv.store.get(CID).invites.length, 1, 'nothing joined by signing in');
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


// ---- the starts ----

test('POST /discord/start: the 21st start in an hour from one client gets "Too many tries" on its page', async () => {
    const srv = await setup();
    try {
        seed(srv.store);
        let tok;
        srv.store.change(CID, c => {
            ({token: tok} = addInvite(c, {role: 'club', teams: [], by: LENA}, START));
        });
        SECRETS.add(tok);
        for (let i = 0; i < 20; i++) {
            await begin(srv, {purpose: i % 2 ? 'signin' : 'continue'});
        }
        const flows = srv.server.web.discordFlows.size();
        const signin = await post(srv.base, '/discord/start', {purpose: 'continue'});
        assert.equal(signin.status, 429);
        const sBody = textOf(await signin.text());
        assert.ok(sBody.includes(TOO_MANY) && sBody.includes('Sign in'), sBody);
        assert.equal(setCookie(signin, DC_COOKIE), undefined);
        // from a live invite: the invite page with the line; a dead or malformed one, the Sign in page
        const invited = await post(srv.base, '/discord/start', {purpose: 'continue', invite: tok});
        assert.equal(invited.status, 429);
        const iBody = textOf(await invited.text());
        assert.ok(iBody.includes(TOO_MANY) && iBody.includes('Join Kettenfett RC as Club?'), iBody);
        for (const invite of ['AbCdEfGhIjKlMnOpQrStUv', '../manage']) {
            const other = await post(srv.base, '/discord/start', {purpose: 'continue', invite});
            assert.equal(other.status, 429, invite);
            const oBody = textOf(await other.text());
            assert.ok(oBody.includes(TOO_MANY) && oBody.includes('Sign in') && !oBody.includes('Join'), oBody);
        }
        assert.equal(srv.server.web.discordFlows.size(), flows, 'no flow pushed out');
        // an hour later it starts again
        srv.clock.now = START + 3600 * 1000;
        await begin(srv);
    } finally {
        await srv.stop();
    }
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
        // the old account signs in to nothing (it gets Create account), the new one signs in
        const old = await signInWith(srv, 'c2');
        newcomerOf(old.res);
        assert.equal(setCookie(old.res, '__Host-pl_me'), undefined);
        const now = await signInWith(srv, 'c3');
        assert.equal(now.res.status, 303);
        meCookieOf(now.res);
        assert.equal(devices(srv.store).filter(d => d.via === 'discord').length, 1);
    } finally {
        await srv.stop();
    }
});


test('Remove: that account then signs in to nothing (it gets Create account); the devices stay; Your account offers Add Discord again; the address hears of it', async () => {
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
        // that account signs in to nothing now (it gets Create account), though Discord has verified Lena's address
        const {res: none} = await signInWith(srv, 'c1');
        newcomerOf(none);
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
        // that account signs in to nothing (it gets Create account)
        const {res} = await signInWith(srv, 'c2');
        newcomerOf(res);
        assert.equal(devices(srv.store).length, 0);
        assert.equal(srv.store.personByDiscord(ID2), null);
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
        assert.deepEqual(out.slice(before).map(m => [m.to, m.subject]), [[ADDRESS, 'Your Paceline sign-in']], 'the owner still gets the sign-in mail');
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
        // a flow from a register page of before is a continue: the Sign in page
        const reg = await begin(srv, {purpose: 'register'});
        const res = await back(srv, {error: 'access_denied', state: reg.state}, {cookie: reg.dc});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes(CANCELLED));
        assert.match(body, /<form class="stack" method="post" action="\/signin">/);
        assert.doesNotMatch(body, /action="\/register"/);
        // one from an invite page: that page again, with the line
        let tok;
        srv.store.change(CID, c => {
            ({token: tok} = addInvite(c, {role: 'club', teams: [], by: LENA}, START));
        });
        SECRETS.add(tok);
        const inv = await begin(srv, {purpose: 'continue', form: {invite: tok}});
        const onInvite = await back(srv, {error: 'access_denied', state: inv.state}, {cookie: inv.dc});
        assert.equal(onInvite.status, 200);
        const invText = textOf(await onInvite.text());
        assert.ok(invText.includes(CANCELLED) && invText.includes('Join Kettenfett RC as Club?'), invText);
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


test('the server log never names a code, a state, a token, a Discord id or an address', () => {
    for (const s of SECRETS) {
        for (const l of captured) {
            assert.ok(!l.includes(s), `${s} in: ${l}`);
        }
    }
});
