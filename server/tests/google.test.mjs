// Sign in with Google (captain accounts, Task 10): makeGoogle against a stub fetch, the config, and
// POST /google/start, GET /google/back with a fake Google (no network), through the routes both
// ways share (ways-web.mjs): the person a Google account is linked to signs in; any other account
// signs in nobody, also when Google gives the address of an account (no account attaches itself by
// address); Register with Google makes a person and its club; Add and Remove on Your account are the
// signed-in person's; Create account and Sign in from an invite; cancel, errors, the limiter (apart
// from Discord's), the CSP of pages with both buttons, the C2 takeover of a never-confirmed address
// (both ways), Add with an operator cookie in the same browser, and what is stored and logged.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import {startServer, fakeMailer, T, club as activeClub, personJson, changes, rows} from './helpers.mjs';
import {DC_COOKIE, DiscordError, FLOW_MS} from '../discord.mjs';
import {GoogleError, makeGoogle} from '../google.mjs';
import {readConfig, modeLine} from '../config.mjs';
import {redactPath, logPath} from '../http.mjs';
import {esc} from '../pages.mjs';
import {allowSupport, OPERATOR_COOKIE} from '../support.mjs';
import {TOKEN_RE, tokenHash} from '../ids.mjs';
import {addDevice} from '../devices.mjs';
import {newPerson} from '../people.mjs';
import {addInvite, addMember} from '../members.mjs';
import {newClub} from '../club.mjs';


// Everything the server logs during this file; the last test checks it for codes, states, subs and addresses.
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
const LENA = 'n3c4b7p2q9';
const TOM = 't5m8r2k4w6';
const ADDRESS = 'captain@example.org';
const MIA_ADDRESS = 'mia@example.org';
// made-up Google subjects (Google's account ids: digits, up to 255 characters)
const SUB1 = '110000000000000000001';
const SUB2 = '110000000000000000002';
const SUB3 = '110000000000000000003';
// a made-up Discord user id (the both-ways tests)
const DID = '412345678901234567';
for (const s of [SUB1, SUB2, SUB3, DID, ADDRESS, MIA_ADDRESS, 'Captain@Example.org', 'spokes@example.org', 'nobody@example.net', 'other@example.net']) {
    SECRETS.add(s);
}
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const DC_CLEARED = `${DC_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
const BUTTON = 'Sign in with Google';
const NO_ACCOUNT = 'No account is linked to this Google account. Sign in by mail and add Google in your account.';
const ADDRESS_TAKEN = 'This address has a Paceline account: sign in by mail and add Google in your account';
const OTHER_ACCOUNT = 'This Google account belongs to another Paceline account.';
const TOO_MANY = 'Too many tries, wait a bit';
const NO_ANSWER = 'Google did not answer, sign in by mail instead';
const CANCELLED = 'Google sign-in was cancelled.';
const LINK_CANCELLED = 'Add Google was cancelled. Nothing was added.';
const LINK_DONE = 'Google is added: this Google account signs in to your account.';
const UNLINK_DONE = 'Google is removed: that account no longer signs in to your account.';
const UNVERIFIED = 'Google has not verified this account\'s address. Register with the form below instead.';
const REG_BUTTON = 'Register with Google';
const CREATE_BUTTON = 'Create account with Google';
const GOOGLE_CSP = /form-action 'self'[^;]* https:\/\/accounts\.google\.com[ ;]/;
const BOTH_CSP = /form-action 'self' https:\/\/accounts\.google\.com https:\/\/discord\.com;/;
const LINK_FORM = /<form method="post" action="\/google\/start"><input type="hidden" name="purpose" value="link"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Add Google<\/button><\/form>/;
const UNLINK_FORM = /<form method="post" action="\/account\/google\/remove"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Remove(?:(?!<\/button>)[\s\S])*<\/button><\/form>/;
const REG_FORM = {google: '1', name: 'Spokesmen CC', person: 'Tom', tz: 'Europe/Berlin', riders: 'on'};


// A provider without a network: `answers` maps a code to what identify gives (an Error is thrown;
// an unknown code throws `Unknown`). `calls` collects the codes identify got.
function fakeWay(host, Unknown, answers = {}) {
    const d = {
        calls: [],
        authorizeUrl: s => `https://${host}/a?state=${s}`,
        async identify(code) {
            d.calls.push(code);
            const a = answers[code];
            if (a instanceof Error) {
                throw a;
            }
            if (a === undefined) {
                throw new Unknown('unknown code');
            }
            return a;
        },
    };
    return d;
}
const fakeGoogle = (answers = {}) => fakeWay('google.test', GoogleError, answers);
const fakeDiscord = (answers = {}) => fakeWay('discord.test', DiscordError, answers);


async function setup({google = fakeGoogle(), discord = null, env = {}} = {}) {
    const clock = {now: START};
    const mailer = fakeMailer();
    const srv = await startServer({env: {...ENV, ...env}, clock, mailer, discord, google});
    return {...srv, clock, mailer, google, discord};
}


// A person (confirmed unless `confirmed` false), stored when not there yet; `google` its link.
function seedPerson(store, {pid = LENA, name = 'Lena', email = ADDRESS, google, confirmed = true} = {}) {
    if (store.person(pid) === null) {
        const p = newPerson({id: pid, name, email, now: START - 30 * 86400000, confirmed});
        if (google !== undefined) {
            p.google = google;
        }
        store.createPerson(p);
    }
    return pid;
}

// An active club with `pid` its Club person (made by seedPerson with `person`; `google` on it).
function seed(store, {id = CID, name = 'Kettenfett RC', createdAt = '2026-11-01T10:00:00.000Z', pid = LENA, person = {}, google} = {}) {
    seedPerson(store, {pid, ...person, google});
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

const post = (base, p, form = {}, {cookie, site, ua = MAC_CHROME, xff} = {}) => fetch(base + p, {
    method: 'POST', redirect: 'manual',
    headers: {
        'content-type': 'application/x-www-form-urlencoded', 'user-agent': ua,
        ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {}), ...(xff ? {'x-forwarded-for': xff} : {}),
    },
    body: new URLSearchParams(form).toString(),
});

const setCookie = (res, name) => res.headers.getSetCookie().find(l => l.startsWith(`${name}=`));

function meCookieOf(res) {
    const line = setCookie(res, '__Host-pl_me');
    assert.ok(line, 'a __Host-pl_me cookie');
    const m = ME_RE.exec(line);
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return {pair: line.split(';')[0], token: m[1]};
}

// POST /<way>/start: the state (from the fake authorize URL) and the state cookie as a Cookie pair.
async function begin(srv, {purpose = 'signin', cookie, way = 'google', form = {}, xff} = {}) {
    const res = await post(srv.base, `/${way}/start`, {purpose, ...form}, {cookie, xff});
    assert.equal(res.status, 303, await res.clone().text());
    const loc = res.headers.get('location');
    const state = new RegExp(`^https://${way}\\.test/a\\?state=([A-Za-z0-9_-]{22})$`).exec(loc)?.[1];
    assert.ok(state, loc);
    assert.equal(setCookie(res, DC_COOKIE), `${DC_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
    SECRETS.add(state);
    return {state, dc: `${DC_COOKIE}=${state}`};
}

// GET /<way>/back with the query `q` (left-out keys are not sent).
function back(srv, q, {way = 'google', ...opts} = {}) {
    const query = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined)).toString();
    return get(srv.base, `/${way}/back${query ? `?${query}` : ''}`, opts);
}

// begin, then back with code `code`.
async function signInWith(srv, code = 'g1', {cookie, xff, way = 'google'} = {}) {
    const {state, dc} = await begin(srv, {cookie, way, xff});
    const res = await back(srv, {code, state}, {cookie: cookie ? `${cookie}; ${dc}` : dc, xff, way});
    return {res, state, dc};
}

const devices = (store, pid = LENA) => store.person(pid).tokens.filter(tk => tk.kind === 'device');
const notices = mailer => mailer.sent.filter(m => m.kind === 'way-notice');
const personOf = (srv, pid = LENA) => JSON.parse(personJson(srv.server.db, pid));

// A device of person `pid` signed in by mail now: its cookie pair, working in club `cid` when given.
function deviceCookie(store, pid = LENA, cid = null) {
    let plain;
    store.changePerson(pid, p => {
        plain = addDevice(p, {label: 'Chrome on Mac', via: 'mail'}, START).token;
    });
    SECRETS.add(plain);
    return `__Host-pl_me=${plain}${cid ? `; __Host-pl_at=${cid}` : ''}`;
}

// A 303 with a flash, followed with `cookie` and the flash cookie: {page, body}.
async function follow(srv, res, cookie) {
    const flash = res.headers.getSetCookie().map(l => l.split(';')[0]).find(c => c.startsWith('__Host-pl_flash='));
    assert.ok(flash, JSON.stringify(res.headers.getSetCookie()));
    const page = await get(srv.base, res.headers.get('location'), {cookie: `${cookie}; ${flash}`});
    assert.equal(page.status, 200);
    return {page, body: await page.text()};
}

// An open invite of Kettenfett RC for the Club role: its token.
function inviteOf(store, cid = CID, by = LENA) {
    let token;
    store.change(cid, c => {
        ({token} = addInvite(c, {role: 'club', teams: [], by}, START));
    });
    SECRETS.add(token);
    return token;
}


// ---- makeGoogle (stub fetch) ----

const CFG = {google: {user: 'made-up-client.apps.googleusercontent.com', pass: 'made-up-google-secret'}, publicUrl: PUBLIC_URL};
const REDIRECT = `${PUBLIC_URL}/google/back`;
const ACCESS = 'made-up-google-access-0123456789';
SECRETS.add(ACCESS);
SECRETS.add(CFG.google.pass);
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

// A fetch that answers the token call with `token` and the userinfo call with `me` (status, body).
function stubFetch({token = {status: 200, body: {access_token: ACCESS, token_type: 'Bearer', id_token: 'made.up.jwt'}},
    me = {status: 200, body: {sub: SUB1, email: 'Captain@Example.org', email_verified: true, picture: 'https://example.net/p.png'}}, fail = null} = {}) {
    const calls = [];
    const f = async (url, init = {}) => {
        calls.push({url: String(url), init});
        if (fail) {
            throw fail;
        }
        const r = String(url) === TOKEN_URL ? token : me;
        return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}});
    };
    f.calls = calls;
    return f;
}


test('makeGoogle: null without the pair or PUBLIC_URL; the authorize URL has scope openid email, prompt=select_account, the state and the redirect URI', () => {
    assert.equal(makeGoogle({cfg: {google: null, publicUrl: PUBLIC_URL}}), null);
    assert.equal(makeGoogle({cfg: {google: CFG.google, publicUrl: null}}), null);
    assert.equal(makeGoogle({cfg: {}}), null);
    const g = makeGoogle({cfg: CFG, fetch: stubFetch()});
    assert.equal(g.authorizeUrl('AbCdEfGhIjKlMnOpQrStUv'),
        'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=made-up-client.apps.googleusercontent.com'
        + '&scope=openid%20email&prompt=select_account&state=AbCdEfGhIjKlMnOpQrStUv&redirect_uri=https%3A%2F%2Fttt-beta.example.org%2Fgoogle%2Fback');
    const u = new URL(g.authorizeUrl('AbCdEfGhIjKlMnOpQrStUv'));
    assert.equal(u.searchParams.get('scope'), 'openid email');
    assert.equal(u.searchParams.get('prompt'), 'select_account');
    assert.equal(u.searchParams.get('redirect_uri'), REDIRECT);
});


test('makeGoogle identify with a stub fetch: the token request holds the grant, code and redirect URI; email_verified false gives verified false; a 401 throws GoogleError without the token', async () => {
    const f = stubFetch();
    const g = makeGoogle({cfg: CFG, fetch: f});
    assert.deepEqual(await g.identify('made-up-google-code-1'), {sub: SUB1, email: 'Captain@Example.org', verified: true});
    assert.equal(f.calls.length, 2);
    const [tok, me] = f.calls;
    assert.equal(tok.url, TOKEN_URL);
    assert.equal(tok.init.method, 'POST');
    assert.equal(new Headers(tok.init.headers).get('content-type'), 'application/x-www-form-urlencoded');
    const body = new URLSearchParams(String(tok.init.body));
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'made-up-google-code-1');
    assert.equal(body.get('redirect_uri'), REDIRECT);
    assert.equal(body.get('client_id'), CFG.google.user);
    assert.equal(body.get('client_secret'), CFG.google.pass);
    assert.ok(tok.init.signal instanceof AbortSignal, 'the token call has a timeout');
    assert.equal(me.url, USERINFO_URL);
    assert.equal((me.init.method ?? 'GET').toUpperCase(), 'GET');
    assert.equal(new Headers(me.init.headers).get('authorization'), `Bearer ${ACCESS}`);
    assert.ok(me.init.signal instanceof AbortSignal, 'the userinfo call has a timeout');
    // verified only for email_verified === true
    for (const [answer, want] of [
        [{sub: SUB2, email: 'other@example.net', email_verified: false}, {sub: SUB2, email: 'other@example.net', verified: false}],
        [{sub: SUB2, email: 'other@example.net', email_verified: 'true'}, {sub: SUB2, email: 'other@example.net', verified: false}],
        [{sub: SUB2, email: 'other@example.net'}, {sub: SUB2, email: 'other@example.net', verified: false}],
        [{sub: SUB2, email_verified: true}, {sub: SUB2, email: null, verified: false}],
    ]) {
        assert.deepEqual(await makeGoogle({cfg: CFG, fetch: stubFetch({me: {status: 200, body: answer}})}).identify('c'), want, JSON.stringify(answer));
    }
    // a 401, a network error or timeout, an answer of the wrong shape: GoogleError, without the token
    const refused = async (opts, what, code = 'made-up-google-code-2') => {
        const r = makeGoogle({cfg: CFG, fetch: stubFetch(opts)});
        await assert.rejects(r.identify(code), e => {
            assert.ok(e instanceof GoogleError, `${what}: ${e?.name}`);
            assert.ok(!String(e.message).includes(ACCESS) && !String(e.message).includes(CFG.google.pass), what);
            assert.ok(!String(e.message).includes('made-up-google-code-2'), what);
            return true;
        });
    };
    await refused({me: {status: 401, body: {error: 'invalid_token'}}}, 'a 401 from userinfo');
    await refused({token: {status: 400, body: {error: 'invalid_grant'}}}, 'a 400 from the token call');
    await refused({fail: new TypeError('fetch failed')}, 'a network error');
    await refused({fail: Object.assign(new Error('timed out'), {name: 'TimeoutError'})}, 'a timeout');
    await refused({token: {status: 200, body: {token_type: 'Bearer'}}}, 'no access token');
    await refused({token: {status: 200, body: 'not json'}}, 'no JSON');
    await refused({me: {status: 200, body: {email: ADDRESS, email_verified: true}}}, 'no sub');
    await refused({me: {status: 200, body: {sub: '', email: ADDRESS, email_verified: true}}}, 'an empty sub');
    await refused({me: {status: 200, body: {sub: 'x'.repeat(256), email: ADDRESS, email_verified: true}}}, 'a sub too long');
    await refused({me: {status: 200, body: {sub: 12345, email: ADDRESS, email_verified: true}}}, 'a sub not a string');
    await refused({}, 'no code', '');
    await refused({}, 'a code too long', 'x'.repeat(2049));
});


test('readConfig: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET both or neither; the start line says google on or off', () => {
    const DATA_DIR = '/tmp/paceline-config-test';
    assert.equal(readConfig({DATA_DIR}).google, null);
    const both = {DATA_DIR, PUBLIC_URL, GOOGLE_CLIENT_ID: CFG.google.user, GOOGLE_CLIENT_SECRET: CFG.google.pass};
    assert.deepEqual(readConfig(both).google, CFG.google);
    assert.throws(() => readConfig({DATA_DIR, GOOGLE_CLIENT_ID: CFG.google.user}), /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together/);
    assert.throws(() => readConfig({DATA_DIR, GOOGLE_CLIENT_SECRET: CFG.google.pass}), /must be set together/);
    const on = modeLine(readConfig(both));
    assert.match(on, /; google: on(;|$)/);
    assert.ok(!on.includes(CFG.google.pass) && !on.includes(CFG.google.user));
    assert.match(modeLine(readConfig({DATA_DIR})), /; discord: off; google: off(;|$)/);
    assert.match(modeLine(readConfig({...both, PUBLIC_URL: ''})), /; google: off \(PUBLIC_URL unset\)(;|$)/);
});


// ---- off and on ----

test('Google off: no button anywhere; /google/start and /google/back answer 404', async () => {
    const clock = {now: START};
    const discord = fakeDiscord();
    for (const env of [ENV, {...ENV, PUBLIC_URL: '', GOOGLE_CLIENT_ID: CFG.google.user, GOOGLE_CLIENT_SECRET: CFG.google.pass}]) {
        const srv = await startServer({env, clock, mailer: fakeMailer(), discord});
        try {
            assert.equal(srv.server.google, null);
            seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
            const tok = inviteOf(srv.store);
            const cookie = deviceCookie(srv.store, LENA, CID);
            for (const [p, c] of [['/', null], ['/signin', null], ['/register', null], [`/i/${tok}`, null], ['/account', cookie]]) {
                const page = await get(srv.base, p, {cookie: c ?? undefined});
                const body = await page.text();
                assert.equal(page.status, 200, p);
                assert.ok(!textOf(body).includes('Google'), `${p}: ${textOf(body)}`);
                assert.doesNotMatch(body, /\/google\//, p);
                assert.doesNotMatch(page.headers.get('content-security-policy'), /google/, p);
            }
            assert.equal((await post(srv.base, '/google/start', {purpose: 'signin'})).status, 404);
            assert.equal((await get(srv.base, '/google/back?code=g1&state=AbCdEfGhIjKlMnOpQrStUv')).status, 404);
            assert.equal((await get(srv.base, '/google/start')).status, 404);
            assert.equal((await post(srv.base, '/google/back')).status, 404);
        } finally {
            await srv.stop();
        }
    }
});


test('Google on from the config: the Sign in page has Sign in with Google then Sign in with Discord; /google/start goes to accounts.google.com with the state', async () => {
    const srv = await startServer({env: {...ENV, GOOGLE_CLIENT_ID: CFG.google.user, GOOGLE_CLIENT_SECRET: CFG.google.pass},
        clock: {now: START}, mailer: fakeMailer(), discord: fakeDiscord()});
    try {
        const page = await get(srv.base, '/signin');
        const body = await page.text();
        assert.match(body, /<form method="post" action="\/google\/start"><input type="hidden" name="purpose" value="signin"><button[^>]*type="submit">[^<]*Sign in with Google<\/button><\/form>/);
        assert.ok(body.indexOf('Sign in with Google') < body.indexOf('Sign in with Discord'), 'Google first');
        assert.ok(body.indexOf('action="/signin"') < body.indexOf('Sign in with Google'), 'under the mail form');
        assert.doesNotMatch(body, /<script/i);
        assert.match(page.headers.get('content-security-policy'), BOTH_CSP);
        const res = await post(srv.base, '/google/start', {purpose: 'signin'});
        assert.equal(res.status, 303);
        const loc = new URL(res.headers.get('location'));
        assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
        assert.equal(loc.searchParams.get('scope'), 'openid email');
        assert.equal(loc.searchParams.get('prompt'), 'select_account');
        assert.equal(loc.searchParams.get('redirect_uri'), REDIRECT);
        const state = loc.searchParams.get('state');
        assert.match(state, TOKEN_RE);
        SECRETS.add(state);
        assert.equal(setCookie(res, DC_COOKIE), `${DC_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`);
        assert.equal(srv.server.web.discordFlows.take(state, START).provider, 'google', 'the flow keeps its provider');
    } finally {
        await srv.stop();
    }
});


test('POST /google/start: same origin, a known purpose; link needs a signed-in person (the operator alone gets 403)', async () => {
    const srv = await setup({env: {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'}});
    try {
        seed(srv.store);
        assert.equal((await post(srv.base, '/google/start', {purpose: 'signin'}, {site: 'cross-site'})).status, 403);
        assert.equal((await post(srv.base, '/google/start', {purpose: 'other'})).status, 400);
        assert.equal((await post(srv.base, '/google/start', {})).status, 400);
        assert.equal((await get(srv.base, '/google/start')).status, 405);
        assert.equal((await post(srv.base, '/google/back')).status, 405);
        const out = await post(srv.base, '/google/start', {purpose: 'link'});
        assert.equal(out.status, 403);
        assert.equal(setCookie(out, DC_COOKIE), undefined);
        const cookie = deviceCookie(srv.store);
        const res = await post(srv.base, '/google/start', {purpose: 'link'}, {cookie});
        assert.equal(res.status, 303);
        const state = /state=([A-Za-z0-9_-]{22})$/.exec(res.headers.get('location'))[1];
        SECRETS.add(state);
        assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'google', purpose: 'link', pid: LENA, back: '/account', next: null, name: null});
        srv.store.change(CID, c => {
            allowSupport(c, '', START);
        });
        const op = srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, START);
        SECRETS.add(op);
        const barred = await post(srv.base, '/google/start', {purpose: 'link'}, {cookie: `${OPERATOR_COOKIE}=${op}`});
        assert.equal(barred.status, 403);
        assert.match(textOf(await barred.text()), /Not in the operator view\./);
        assert.equal(setCookie(barred, DC_COOKIE), undefined);
    } finally {
        await srv.stop();
    }
});


// ---- forged, missing and expired returns ----

test('a forged or missing state, or an expired flow, signs in nobody and asks Google nothing; a GET without a flow sets no cookie', async () => {
    const discord = fakeDiscord({g1: {id: DID, email: ADDRESS, verified: true}});
    const srv = await setup({google: fakeGoogle({g1: {sub: SUB1, email: ADDRESS, verified: true}}), discord});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        const before = changes(srv.server.db);
        const a = await begin(srv);
        const b = await begin(srv);
        // a Discord flow's state, brought back to Google's return: not Google's flow
        const d = await begin(srv, {way: 'discord'});
        const tries = [
            ['mismatch', {code: 'g1', state: b.state}, a.dc],
            ['no cookie', {code: 'g1', state: a.state}, undefined],
            ['no state', {code: 'g1'}, a.dc],
            ['a Discord flow', {code: 'g1', state: d.state}, d.dc],
        ];
        for (const [what, q, cookie] of tries) {
            const res = await back(srv, q, {cookie});
            assert.equal(res.status, 400, what);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined, what);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, `${what}: the state cookie is cleared`);
            assert.match(textOf(await res.text()), /Sign in/, what);
        }
        srv.clock.now = START + FLOW_MS;
        const late = await back(srv, {code: 'g1', state: a.state}, {cookie: a.dc});
        assert.equal(late.status, 400);
        assert.equal(setCookie(late, '__Host-pl_me'), undefined);
        // a GET without a flow (a link preview, a scanner): nothing but the cleared state cookie
        for (const p of ['/google/back', '/google/back?code=g1', '/google/back?code=g1&state=AbCdEfGhIjKlMnOpQrStUv']) {
            const res = await get(srv.base, p, {cookie: `${DC_COOKIE}=AbCdEfGhIjKlMnOpQrStUv`});
            assert.equal(res.status, 400, p);
            assert.deepEqual(res.headers.getSetCookie(), [DC_CLEARED], p);
        }
        assert.deepEqual(srv.google.calls, [], 'Google was never asked');
        assert.deepEqual(discord.calls, [], 'nor Discord');
        assert.equal(changes(srv.server.db), before, 'nothing stored');
        assert.equal(devices(srv.store).length, 0);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


// ---- signing in ----

test('a linked Google account signs in its person and mails "Chrome on Mac signed in to your Paceline account with Google."; an unlinked one gets the no-account line, also when its address is Lena\'s', async () => {
    const srv = await setup({google: fakeGoogle({
        g1: {sub: SUB1, email: 'other@example.net', verified: true},
        u1: {sub: SUB2, email: 'Captain@Example.org', verified: true},
        u2: {sub: SUB2, email: ADDRESS, verified: false},
        u3: {sub: SUB2, email: null, verified: false},
    })});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        // unlinked: nobody, nothing stored, whatever the address
        const before = [changes(srv.server.db), personJson(srv.server.db, LENA)];
        for (const code of ['u1', 'u2', 'u3']) {
            const {res} = await signInWith(srv, code);
            assert.equal(res.status, 200, code);
            const body = await res.text();
            assert.ok(textOf(body).includes(NO_ACCOUNT), code);
            assert.ok(body.includes(BUTTON), 'the Sign in page with its Google button');
            assert.match(res.headers.get('content-security-policy'), GOOGLE_CSP);
            assert.equal(setCookie(res, '__Host-pl_me'), undefined, code);
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED, code);
        }
        assert.deepEqual([changes(srv.server.db), personJson(srv.server.db, LENA)], before, 'nothing stored or linked');
        assert.equal(srv.store.personByGoogle(SUB2), null);
        assert.equal(srv.mailer.sent.length, 0);

        const {res} = await signInWith(srv, 'g1');
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const {pair, token} = meCookieOf(res);
        const lena = srv.store.person(LENA);
        const ds = devices(srv.store);
        assert.deepEqual(ds.map(d => [d.hash, d.via, d.label]), [[tokenHash(token), 'google', 'Chrome on Mac']]);
        assert.deepEqual(lena.log.at(-1), {at: new Date(START).toISOString(), what: 'device-signin-google', label: 'Chrome on Mac', by: LENA});
        assert.deepEqual(lena.google, {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}, 'the link stays as it was');
        assert.equal(lena.email, ADDRESS, 'Google\'s address changes nothing');
        const sent = notices(srv.mailer);
        assert.equal(srv.mailer.sent.length, 1);
        assert.deepEqual(sent.map(m => [m.to, m.budget, m.subject]), [[ADDRESS, 'notice', 'Paceline: signed in with Google']]);
        assert.ok(sent[0].text.includes('Chrome on Mac signed in to your Paceline account with Google.'), sent[0].text);
        assert.ok(sent[0].text.includes('Not you? End that device and remove Google in your account.'), sent[0].text);
        assert.deepEqual(sent[0].text.match(/https?:\/\/\S+/g), [`${PUBLIC_URL}/`]);
        // Your account lists the device as a Google sign-in, and its activity the sign-in
        const account = textOf(await (await get(srv.base, '/account', {cookie: `${pair}; __Host-pl_at=${CID}`})).text());
        assert.match(account, /Signed in with Google/);
        assert.match(account, /Signed in with Google: Chrome on Mac/);
        assert.deepEqual(srv.google.calls, ['u1', 'u2', 'u3', 'g1']);
    } finally {
        await srv.stop();
    }
});


// ---- Register with Google ----

// The registration cookie of a verified register return (303 to /register?google=1), as a Cookie pair.
function registrationOf(res) {
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/register?google=1');
    const line = setCookie(res, DC_COOKIE);
    const m = new RegExp(`^${DC_COOKIE}=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600$`).exec(line ?? '');
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return `${DC_COOKIE}=${m[1]}`;
}

async function registerBack(srv, code = 'r1', {way = 'google'} = {}) {
    const {state, dc} = await begin(srv, {purpose: 'register', way});
    return back(srv, {code, state}, {cookie: dc, way});
}


test('register with Google: a verified address without an account makes person and club in one write; Lena\'s address gets the address-taken line; an unverified address registers nothing', async () => {
    const srv = await setup({google: fakeGoogle({
        r1: {sub: SUB1, email: 'spokes@example.org', verified: true},
        r2: {sub: SUB2, email: 'Captain@Example.org', verified: true},
        r3: {sub: SUB3, email: 'nobody@example.net', verified: false},
        r4: {sub: SUB3, email: null, verified: false},
    })});
    try {
        seed(srv.store);
        // the start page and the register page carry the button
        for (const p of ['/', '/register']) {
            const page = await get(srv.base, p);
            const body = await page.text();
            assert.match(body, /<form method="post" action="\/google\/start"><input type="hidden" name="purpose" value="register"><button[^>]*type="submit">[^<]*Register with Google<\/button><\/form>/, p);
            assert.match(page.headers.get('content-security-policy'), GOOGLE_CSP, p);
        }
        // Lena's address (any case): refused, nothing stored, Google not linked to her
        const lena = [personJson(srv.server.db, LENA), changes(srv.server.db)];
        const taken = await registerBack(srv, 'r2');
        assert.equal(taken.status, 409);
        const takenBody = await taken.text();
        assert.ok(textOf(takenBody).includes(ADDRESS_TAKEN), textOf(takenBody));
        assert.match(takenBody, /<input type="email" name="email"/, 'the plain form');
        assert.equal(setCookie(taken, DC_COOKIE), DC_CLEARED);
        // not verified (or no address): the plain form with the reason
        for (const code of ['r3', 'r4']) {
            const res = await registerBack(srv, code);
            assert.equal(res.status, 200, code);
            const body = await res.text();
            assert.ok(body.includes(esc(UNVERIFIED)), code);
            assert.ok(!body.includes('nobody@example.net'), 'the unverified address is not shown');
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        }
        assert.deepEqual([personJson(srv.server.db, LENA), changes(srv.server.db)], lena, 'nothing stored');
        assert.equal(srv.store.personByGoogle(SUB2), null);

        const reg = registrationOf(await registerBack(srv, 'r1'));
        const form = await get(srv.base, '/register?google=1', {cookie: reg});
        const body = await form.text();
        assert.equal(form.status, 200);
        assert.ok(textOf(body).includes('spokes@example.org'), 'the address is shown');
        assert.ok(textOf(body).includes('Google has verified this address.'), textOf(body));
        assert.doesNotMatch(body, /name="email"/);
        assert.match(body, /<input type="hidden" name="google" value="1">/);
        assert.ok(!body.includes(REG_BUTTON), 'no second Google button');
        // a Discord form field does not use a Google registration (Discord is off here: there is none)
        const {google: g, ...plain} = REG_FORM;
        assert.equal(g, '1');
        const crossed = await post(srv.base, '/register', {...plain, discord: '1'}, {cookie: reg});
        assert.equal(crossed.status, 400);
        assert.equal(srv.store.active().filter(c => c.name === 'Spokesmen CC').length, 0, 'nothing started');

        const writes = changes(srv.server.db);
        const res = await post(srv.base, '/register', REG_FORM, {cookie: reg});
        assert.equal(res.status, 303, await res.clone().text());
        assert.equal(res.headers.get('location'), '/manage');
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const {token} = meCookieOf(res);
        const [club] = srv.store.active().filter(c => c.name === 'Spokesmen CC');
        const tom = srv.store.personByGoogle(SUB1);
        const at = new Date(START).toISOString();
        assert.deepEqual({name: tom.name, email: tom.email, google: tom.google, discord: tom.discord, confirmedAt: tom.confirmedAt},
            {name: 'Tom', email: 'spokes@example.org', google: {sub: SUB1, at}, discord: null, confirmedAt: at});
        assert.deepEqual(club.members.map(m => [m.pid, m.role]), [[tom.id, 'club']]);
        assert.equal(club.status, 'active');
        assert.deepEqual(tom.log.map(l => [l.what, l.by]), [['google-added', tom.id], ['device-signin-google', tom.id]]);
        assert.deepEqual(devices(srv.store, tom.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'google']]);
        assert.deepEqual(personOf(srv, tom.id).google, {sub: SUB1, at});
        assert.equal(changes(srv.server.db) - writes, 2 + 1, 'the person row and the club row together, then the device');
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget]), [['welcome', 'spokes@example.org', 'new']]);
        assert.ok(srv.mailer.sent[0].text.includes('Spokesmen CC is set up; you can also sign in by mail. On a device without Google, or when Google is down'), srv.mailer.sent[0].text);
        // used once
        const again = await post(srv.base, '/register', {...REG_FORM, name: 'Cogs CC'}, {cookie: reg});
        assert.equal(again.status, 400);
        assert.equal(srv.store.active().filter(c => c.name === 'Cogs CC').length, 0);
    } finally {
        await srv.stop();
    }
});


// C2: a verified address that belongs to a person never confirmed (only pending clubs) is taken
// over, as Register by mail does; a confirmed person's stays refused. Both ways.
test('C2: Register with Discord or Google takes over a never-confirmed address (its pending club goes); a confirmed one stays address-taken', async () => {
    for (const way of ['google', 'discord']) {
        const ID = way === 'google' ? {sub: SUB1} : {id: DID};
        const answers = {r1: {...ID, email: 'Spokes@Example.org', verified: true}};
        const srv = await setup(way === 'google' ? {google: fakeGoogle(answers)} : {google: null, discord: fakeDiscord(answers)});
        try {
            // Tom registered by mail and never confirmed: a pending club, an unconfirmed person
            const asked = await post(srv.base, '/register', {name: 'Old Wheels', person: 'Thomas', email: 'spokes@example.org', tz: 'Europe/Berlin', riders: 'on'});
            assert.equal(asked.status, 200);
            await new Promise(r => setImmediate(r));
            const old = srv.store.personByAddress('spokes@example.org');
            assert.ok(old && old.confirmedAt === null, 'a person never confirmed');
            const [pending] = srv.store.pending();
            assert.ok(pending, 'its pending club');
            srv.mailer.sent.length = 0;

            const reg = registrationOf2(await registerBack(srv, 'r1', {way}), way);
            const res = await post(srv.base, '/register', {[way]: '1', name: 'Spokesmen CC', person: 'Tom', tz: 'Europe/Berlin', riders: 'on'}, {cookie: reg});
            assert.equal(res.status, 303, `${way}: ${await res.clone().text()}`);
            assert.equal(res.headers.get('location'), '/manage');
            meCookieOf(res);
            const tom = srv.store.person(old.id);
            const at = new Date(START).toISOString();
            assert.equal(tom.id, old.id, `${way}: the same person`);
            assert.equal(srv.store.people().length, 1);
            assert.deepEqual({name: tom.name, confirmedAt: tom.confirmedAt, link: tom[way]}, {name: 'Tom', confirmedAt: at, link: {...ID, at}}, way);
            assert.equal(srv.store.pending().length, 0, `${way}: the old pending club went`);
            assert.equal(srv.store.get(pending.id), null);
            const [club] = srv.store.active();
            assert.deepEqual([club.name, club.startedBy, club.members.map(m => [m.pid, m.role])], ['Spokesmen CC', tom.id, [[tom.id, 'club']]]);
            assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to]), [['welcome', tom.email]]);

            // now confirmed: another registration with that address is refused
            const answers2 = {r2: {...(way === 'google' ? {sub: SUB2} : {id: '498765432109876543'}), email: 'spokes@example.org', verified: true}};
            Object.assign(answers, answers2);
            const writes = changes(srv.server.db);
            const refused = await registerBack(srv, 'r2', {way});
            assert.equal(refused.status, 409, way);
            const label = way === 'google' ? 'Google' : 'Discord';
            assert.ok(textOf(await refused.text()).includes(`This address has a Paceline account: sign in by mail and add ${label} in your account`), way);
            assert.equal(changes(srv.server.db), writes, `${way}: nothing stored`);
        } finally {
            await srv.stop();
        }
    }
});

// M4 (final review): a never-confirmed person that an active or a trashed club lists is no one
// Register may take over: with either way the register page says the address has an account, and
// nothing is stored; a register form already open when such a club came gets the same on its POST.
test('M4: Register with Discord or Google: a never-confirmed address in an active or a trashed club is address-taken, no takeover', async () => {
    for (const way of ['google', 'discord']) {
        for (const where of ['active', 'trashed', 'after-start']) {
            const ID = way === 'google' ? {sub: SUB1} : {id: DID};
            const answers = {r1: {...ID, email: 'Spokes@Example.org', verified: true}};
            const srv = await setup(way === 'google' ? {google: fakeGoogle(answers)} : {google: null, discord: fakeDiscord(answers)});
            try {
                const tom = newPerson({id: TOM, name: 'Thomas', email: 'spokes@example.org', now: START});
                const club = newClub({id: CID, name: 'Old Wheels', tz: 'Europe/Berlin', now: START, startedBy: TOM});
                club.status = 'active';
                club.confirmedAt = new Date(START).toISOString();
                addMember(club, TOM, {role: 'club'}, START);
                const label = way === 'google' ? 'Google' : 'Discord';
                const taken = `This address has a Paceline account: sign in by mail and add ${label} in your account`;
                if (where === 'after-start') {
                    srv.store.createPerson(tom);
                    const reg = registrationOf2(await registerBack(srv, 'r1', {way}), way);
                    srv.store.changeTogether({pid: TOM, club}, () => {});
                    const writes = changes(srv.server.db);
                    const res = await post(srv.base, '/register', {[way]: '1', name: 'Spokesmen CC', person: 'Tom', tz: 'Europe/Berlin', riders: 'on'}, {cookie: reg});
                    assert.equal(res.status, 409, `${way} ${where}`);
                    assert.ok(textOf(await res.text()).includes(taken), `${way} ${where}`);
                    assert.equal(changes(srv.server.db), writes, `${way} ${where}: nothing stored`);
                } else {
                    srv.store.changeTogether({person: tom, club}, () => {});
                    if (where === 'trashed') {
                        srv.store.trash(CID);
                    }
                    const writes = changes(srv.server.db);
                    const refused = await registerBack(srv, 'r1', {way});
                    assert.equal(refused.status, 409, `${way} ${where}`);
                    assert.ok(textOf(await refused.text()).includes(taken), `${way} ${where}`);
                    assert.equal(changes(srv.server.db), writes, `${way} ${where}: nothing stored`);
                }
                assert.equal(srv.store.person(TOM).name, 'Thomas', `${way} ${where}`);
                assert.equal(srv.store.person(TOM).confirmedAt, null, `${way} ${where}`);
                assert.equal(srv.store.active().length, where === 'trashed' ? 0 : 1, `${way} ${where}`);
                assert.deepEqual(srv.mailer.sent, [], `${way} ${where}`);
            } finally {
                await srv.stop();
            }
        }
    }
});


// registrationOf for either way.
function registrationOf2(res, way) {
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `/register?${way}=1`);
    const line = setCookie(res, DC_COOKIE);
    const m = new RegExp(`^${DC_COOKIE}=([A-Za-z0-9_-]{22});`).exec(line ?? '');
    assert.ok(m, line);
    SECRETS.add(m[1]);
    return `${DC_COOKIE}=${m[1]}`;
}


// ---- Add and Remove on Your account ----

async function linkWith(srv, cookie, code, returnCookie = cookie) {
    const {state, dc} = await begin(srv, {purpose: 'link', cookie});
    return back(srv, {code, state}, {cookie: returnCookie ? `${returnCookie}; ${dc}` : dc});
}


test('Add Google in the account; one Tom holds gets "This Google account belongs to another Paceline account."; Remove; each mails the address', async () => {
    const srv = await setup({google: fakeGoogle({
        c1: {sub: SUB2, email: null, verified: false},
        c2: {sub: SUB2, email: 'nobody@example.net', verified: true},
        c3: {sub: SUB3, email: 'spokes@example.org', verified: true},
    })});
    try {
        seed(srv.store);
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}, google: {sub: SUB3, at: '2026-11-20T10:00:00.000Z'}});
        const cookie = deviceCookie(srv.store, LENA, CID);
        const page = await get(srv.base, '/account', {cookie});
        const body = await page.text();
        assert.match(body, LINK_FORM);
        assert.doesNotMatch(body, UNLINK_FORM);
        assert.match(page.headers.get('content-security-policy'), GOOGLE_CSP, 'the account page allows the way on to Google');

        const taken = await linkWith(srv, cookie, 'c3');
        assert.equal(taken.status, 303);
        assert.equal(taken.headers.get('location'), '/account');
        assert.ok(textOf((await follow(srv, taken, cookie)).body).includes(OTHER_ACCOUNT));
        assert.equal(srv.store.person(LENA).google, null);
        assert.deepEqual(srv.store.person(TOM).google, {sub: SUB3, at: '2026-11-20T10:00:00.000Z'});
        assert.equal(srv.mailer.sent.length, 0, 'refused: no mail');

        const res = await linkWith(srv, cookie, 'c1');
        assert.equal(res.status, 303);
        assert.equal(res.headers.get('location'), '/account');
        assert.equal(setCookie(res, '__Host-pl_me'), undefined, 'no device is signed in');
        const at = new Date(START).toISOString();
        assert.deepEqual(srv.store.person(LENA).google, {sub: SUB2, at});
        assert.deepEqual(srv.store.person(LENA).log.at(-1), {at, what: 'google-added', by: LENA});
        assert.deepEqual(personOf(srv).google, {sub: SUB2, at});
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['way-added', ADDRESS, 'Google was added to your account']]);
        const {page: shown, body: after} = await follow(srv, res, cookie);
        assert.ok(textOf(after).includes(LINK_DONE), textOf(after));
        assert.ok(textOf(after).includes('Google: added on Sun 29 Nov'), textOf(after));
        assert.match(after, UNLINK_FORM);
        assert.doesNotMatch(after, LINK_FORM);
        assert.doesNotMatch(shown.headers.get('content-security-policy'), /google/, 'no Add button, no wider form-action');
        assert.ok(textOf(after).includes('Google added'), 'the activity');

        // that account signs in another browser now
        const {res: signed} = await signInWith(srv, 'c2');
        assert.equal(signed.status, 303);
        meCookieOf(signed);

        // Remove: same site only, then the link goes, the devices stay, the address hears of it
        assert.equal((await post(srv.base, '/account/google/remove', {}, {cookie, site: 'cross-site'})).status, 403);
        assert.equal((await get(srv.base, '/account/google/remove', {cookie})).status, 405);
        srv.mailer.sent.length = 0;
        const removed = await post(srv.base, '/account/google/remove', {}, {cookie});
        assert.equal(removed.status, 303);
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.subject]), [['way-removed', ADDRESS, 'Google was removed from your account']]);
        assert.equal(srv.store.person(LENA).google, null);
        assert.equal(personOf(srv).google, null);
        assert.deepEqual(srv.store.person(LENA).log.at(-1), {at, what: 'google-removed', by: LENA});
        assert.equal(devices(srv.store).length, 2, 'the devices stay');
        const {page: again, body: gone} = await follow(srv, removed, cookie);
        assert.ok(textOf(gone).includes(UNLINK_DONE), textOf(gone));
        assert.match(gone, LINK_FORM);
        assert.match(again.headers.get('content-security-policy'), GOOGLE_CSP);
        const {res: none} = await signInWith(srv, 'c2');
        assert.equal(none.status, 200);
        assert.ok(textOf(await none.text()).includes(NO_ACCOUNT));
        // Remove again: nothing linked, nothing changes
        const mails = srv.mailer.sent.length;
        const twice = await post(srv.base, '/account/google/remove', {}, {cookie});
        assert.ok(textOf((await follow(srv, twice, cookie)).body).includes('No Google account is linked. Nothing was changed.'));
        assert.equal(srv.mailer.sent.length, mails);
    } finally {
        await srv.stop();
    }
});


test('Add with an operator cookie in the same browser: the captain\'s own sign-in adds the way; the operator cookie alone is refused', async () => {
    for (const way of ['google', 'discord']) {
        const answers = {c1: way === 'google' ? {sub: SUB2, email: null, verified: false} : {id: DID, email: null, verified: false}};
        const srv = await setup({env: {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'},
            ...(way === 'google' ? {google: fakeGoogle(answers)} : {google: null, discord: fakeDiscord(answers)})});
        try {
            seed(srv.store);
            srv.store.change(CID, c => {
                allowSupport(c, '', START);
            });
            const op = `${OPERATOR_COOKIE}=${srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, START)}`;
            SECRETS.add(op.split('=')[1]);
            const mine = deviceCookie(srv.store, LENA, CID);
            // started and back with both cookies: the captain's own sign-in decides
            const {state, dc} = await begin(srv, {purpose: 'link', cookie: `${op}; ${mine}`, way});
            const res = await back(srv, {code: 'c1', state}, {cookie: `${op}; ${mine}; ${dc}`, way});
            assert.equal(res.status, 303, `${way}: ${await res.clone().text()}`);
            assert.equal(res.headers.get('location'), '/account');
            assert.ok(srv.store.person(LENA)[way], `${way}: added to Lena`);
            // the operator cookie alone: start and return refused, nothing changes
            const lena = personJson(srv.server.db, LENA);
            const start = await post(srv.base, `/${way}/start`, {purpose: 'link'}, {cookie: op});
            assert.equal(start.status, 403);
            assert.ok(textOf(await start.text()).includes('Not in the operator view.'));
            const begun = await begin(srv, {purpose: 'link', cookie: mine, way});
            const alone = await back(srv, {code: 'c1', state: begun.state}, {cookie: `${op}; ${begun.dc}`, way});
            assert.equal(alone.status, 403);
            assert.ok(textOf(await alone.text()).includes('Not in the operator view.'));
            assert.equal(personJson(srv.server.db, LENA), lena);
        } finally {
            await srv.stop();
        }
    }
});


// ---- from an invite ----

test('Create account with Google from an invite; Sign in with Google from an invite lands back on the question', async () => {
    const srv = await setup({google: fakeGoogle({
        k1: {sub: SUB2, email: MIA_ADDRESS, verified: true},
        s1: {sub: SUB1, email: 'other@example.net', verified: true},
    })});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        seed(srv.store, {id: CID2, name: 'Spokesmen CC', pid: TOM, person: {pid: TOM, name: 'Tom', email: 'spokes@example.org'}});
        const tok = inviteOf(srv.store);
        const page = await get(srv.base, `/i/${tok}`);
        const body = await page.text();
        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-security-policy'), GOOGLE_CSP);
        assert.match(body, new RegExp(`<button class="btn secondary block" type="submit" formaction="/google/start" formnovalidate name="purpose" value="create">[^<]*${CREATE_BUTTON}</button>`));
        assert.match(body, new RegExp(`<form method="post" action="/google/start"><input type="hidden" name="purpose" value="signin"><input type="hidden" name="invite" value="${tok}"><button[^>]*type="submit">[^<]*Sign in with Google</button></form>`));
        assert.doesNotMatch(body, /<script/i);

        // Create account: a new person, Google linked, the verified address confirmed, back on the question
        const {state, dc} = await begin(srv, {purpose: 'create', form: {invite: tok, name: 'Mia'}});
        const res = await back(srv, {code: 'k1', state}, {cookie: dc});
        assert.equal(res.status, 303, await res.clone().text());
        assert.equal(res.headers.get('location'), `/i/${tok}`);
        const {pair, token} = meCookieOf(res);
        const mia = srv.store.personByGoogle(SUB2);
        const at = new Date(START).toISOString();
        assert.deepEqual({name: mia.name, email: mia.email, google: mia.google, confirmedAt: mia.confirmedAt},
            {name: 'Mia', email: MIA_ADDRESS, google: {sub: SUB2, at}, confirmedAt: at});
        assert.deepEqual(devices(srv.store, mia.id).map(d => [d.hash, d.via]), [[tokenHash(token), 'google']]);
        assert.deepEqual(srv.store.clubsOf(mia.id), [], 'Join is its own step');
        assert.deepEqual(srv.mailer.sent, [], 'no mail');
        assert.ok(textOf(await (await get(srv.base, `/i/${tok}`, {cookie: pair})).text()).includes('Join Kettenfett RC as Club?'));

        // Sign in with Google from Tom's invite: Lena signs in and is back on its question
        const tok2 = inviteOf(srv.store, CID2, TOM);
        const signin = await begin(srv, {purpose: 'signin', form: {invite: tok2}});
        const signed = await back(srv, {code: 's1', state: signin.state}, {cookie: signin.dc});
        assert.equal(signed.status, 303);
        assert.equal(signed.headers.get('location'), `/i/${tok2}`);
        const lena = meCookieOf(signed);
        assert.ok(textOf(await (await get(srv.base, `/i/${tok2}`, {cookie: lena.pair})).text()).includes('Join Spokesmen CC as Club?'));
        assert.deepEqual(notices(srv.mailer).map(m => m.to), [ADDRESS]);

        // Lena's address with an unlinked Google account: refused on the invite page, nothing stored
        srv.google.identify = async () => ({sub: SUB3, email: 'Captain@Example.org', verified: true});
        const writes = changes(srv.server.db);
        const third = await begin(srv, {purpose: 'create', form: {invite: tok, name: 'Lena two'}});
        const refused = await back(srv, {code: 'k3', state: third.state}, {cookie: third.dc});
        assert.equal(refused.status, 409);
        const refusedText = textOf(await refused.text());
        assert.ok(refusedText.includes(ADDRESS_TAKEN) && refusedText.includes('Join Kettenfett RC as Club?'), refusedText);
        assert.equal(changes(srv.server.db), writes);
    } finally {
        await srv.stop();
    }
});


// ---- cancel, errors, limits ----

test('cancel (error=access_denied) is a cancel; a Google error is "Google did not answer, sign in by mail instead", nothing stored; the 21st return in an hour is "Too many tries, wait a bit", counted apart from Discord\'s', async () => {
    const discord = fakeDiscord({d1: {id: DID, email: null, verified: false}});
    const srv = await setup({google: fakeGoogle({e1: new GoogleError('google: 503'), g1: {sub: SUB1, email: ADDRESS, verified: true}}), discord});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        const logged = captured.length;
        const before = changes(srv.server.db);
        // cancel: no warn line, the Sign in page, the flow used up
        const {state, dc} = await begin(srv);
        const cancelled = await back(srv, {error: 'access_denied', state}, {cookie: dc});
        assert.equal(cancelled.status, 200);
        const text = textOf(await cancelled.text());
        assert.ok(text.includes(CANCELLED) && !text.includes(NO_ANSWER), text);
        assert.equal((await back(srv, {code: 'g1', state}, {cookie: dc})).status, 400, 'used up');
        // a link cancelled: Your account with its flash
        const cookie = deviceCookie(srv.store, LENA, CID);
        const link = await begin(srv, {purpose: 'link', cookie});
        const linkCancelled = await back(srv, {error: 'access_denied', state: link.state}, {cookie: `${cookie}; ${link.dc}`});
        assert.equal(linkCancelled.status, 303);
        assert.ok(textOf((await follow(srv, linkCancelled, cookie)).body).includes(LINK_CANCELLED));
        assert.deepEqual(captured.slice(logged).filter(l => /google/i.test(l)), [], 'no warn line for a cancel');
        // an error: the line, nothing stored, a warn line naming the status only
        const {res: failed} = await signInWith(srv, 'e1');
        assert.equal(failed.status, 502);
        assert.ok(textOf(await failed.text()).includes(NO_ANSWER));
        assert.equal(setCookie(failed, '__Host-pl_me'), undefined);
        assert.equal(changes(srv.server.db), before + 1, 'only the test\'s own device');
        assert.deepEqual(captured.slice(logged).filter(l => /google/i.test(l)), ['paceline-server: google: google: 503']);
        assert.equal(srv.mailer.sent.length, 0);

        // the limiter: 20 Google returns from one client, then Google is held back but Discord is not
        const xff = '203.0.113.7';
        for (let i = 0; i < 20; i++) {
            assert.equal((await back(srv, {code: 'g1'}, {xff})).status, 400);
        }
        const {res: held} = await signInWith(srv, 'g1', {xff});
        assert.equal(held.status, 429);
        assert.ok(textOf(await held.text()).includes(TOO_MANY));
        assert.equal(setCookie(held, '__Host-pl_me'), undefined);
        const viaDiscord = await signInWith(srv, 'd1', {xff, way: 'discord'});
        assert.equal(viaDiscord.res.status, 200, 'Discord\'s returns count apart');
        assert.ok(textOf(await viaDiscord.res.text()).includes('No account is linked to this Discord account.'));
        // 20 Discord returns from another client do not hold back its Google returns
        const other = '203.0.113.8';
        for (let i = 0; i < 20; i++) {
            assert.equal((await back(srv, {code: 'd1'}, {xff: other, way: 'discord'})).status, 400);
        }
        const {res: fine} = await signInWith(srv, 'g1', {xff: other});
        assert.equal(fine.status, 303);
        meCookieOf(fine);
        // the starts: 20 an hour per client, apart from Discord's
        const starter = '203.0.113.9';
        for (let i = 0; i < 20; i++) {
            assert.equal((await post(srv.base, '/google/start', {purpose: 'signin'}, {xff: starter})).status, 303);
        }
        const over = await post(srv.base, '/google/start', {purpose: 'signin'}, {xff: starter});
        assert.equal(over.status, 429);
        assert.ok(textOf(await over.text()).includes(TOO_MANY));
        assert.equal(setCookie(over, DC_COOKIE), undefined);
        assert.equal((await post(srv.base, '/discord/start', {purpose: 'signin'}, {xff: starter})).status, 303);
    } finally {
        await srv.stop();
    }
});


// ---- the CSP of pages with both buttons (I4) ----

test('the CSP form-action of a page with both buttons allows https://discord.com and https://accounts.google.com', async () => {
    const srv = await setup({discord: fakeDiscord()});
    try {
        seed(srv.store);
        const tok = inviteOf(srv.store);
        const cookie = deviceCookie(srv.store, LENA, CID);
        for (const [p, c] of [['/', null], ['/signin', null], ['/register', null], [`/i/${tok}`, null], ['/account', cookie]]) {
            const page = await get(srv.base, p, {cookie: c ?? undefined});
            const body = await page.text();
            assert.equal(page.status, 200, p);
            assert.match(page.headers.get('content-security-policy'), BOTH_CSP, p);
            assert.match(body, /action="\/google\/start"|formaction="\/google\/start"/, p);
            assert.match(body, /action="\/discord\/start"|formaction="\/discord\/start"/, p);
        }
        // the account page with Google added carries only Add Discord: only discord.com
        srv.store.changePerson(LENA, p => {
            p.google = {sub: SUB1, at: '2026-11-20T10:00:00.000Z'};
        });
        const account = await get(srv.base, '/account', {cookie});
        const body = await account.text();
        assert.doesNotMatch(body, /action="\/google\/start"/);
        assert.match(account.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
        // a signed-in page without a button keeps the plain CSP
        const manage = await get(srv.base, '/manage', {cookie});
        assert.doesNotMatch(manage.headers.get('content-security-policy'), /google|discord/);
    } finally {
        await srv.stop();
    }
});


// ---- what is stored and logged ----

test('through the real makeGoogle (stub fetch): no Google token, picture or address is stored', async () => {
    const f = stubFetch({me: {status: 200, body: {sub: SUB2, email: 'Other@Example.net', email_verified: true, picture: 'https://example.net/made-up.png', name: 'Made Up'}}});
    const google = makeGoogle({cfg: CFG, fetch: f});
    const srv = await setup({google});
    try {
        seed(srv.store, {google: {sub: SUB2, at: '2026-11-20T10:00:00.000Z'}});
        const res = await post(srv.base, '/google/start', {purpose: 'signin'});
        const state = new URL(res.headers.get('location')).searchParams.get('state');
        SECRETS.add(state);
        const done = await back(srv, {code: 'made-up-google-code-3', state}, {cookie: `${DC_COOKIE}=${state}`});
        assert.equal(done.status, 303);
        meCookieOf(done);
        const json = rows(srv.server.db, 'SELECT json FROM people').map(r => r.json).join('') + rows(srv.server.db, 'SELECT json FROM clubs').map(r => r.json).join('');
        for (const s of [ACCESS, 'made.up.jwt', 'made-up.png', 'Made Up', 'Other@Example.net', 'made-up-google-code-3']) {
            assert.ok(!json.includes(s), s);
            assert.ok(!captured.some(l => l.includes(s)), `${s} in the log`);
        }
        SECRETS.add('made-up-google-code-3');
        SECRETS.add('Other@Example.net');
    } finally {
        await srv.stop();
    }
});


test('the server log never names a code, state, token, sub or address; redactPath drops /google/back\'s query', async () => {
    assert.equal(redactPath('/google/back?code=made-up-google-code-4&state=AbCdEfGhIjKlMnOpQrStUv'), '/google/back');
    assert.equal(logPath('/google/back?code=made-up-google-code-4&state=AbCdEfGhIjKlMnOpQrStUv'), '/google/back');
    const srv = await setup({google: fakeGoogle({'made-up-google-code-4': new TypeError('boom')})});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        const logged = captured.length;
        const {res, state} = await signInWith(srv, 'made-up-google-code-4');
        assert.equal(res.status, 500);
        const lines = captured.slice(logged).join('\n');
        assert.match(lines, /request failed: GET \/google\/back: TypeError/);
        assert.ok(!lines.includes('made-up-google-code-4') && !lines.includes(state), lines);
        SECRETS.add('made-up-google-code-4');
    } finally {
        await srv.stop();
    }
    for (const s of SECRETS) {
        for (const l of captured) {
            assert.ok(!l.includes(s), `${s} in: ${l}`);
        }
    }
});
