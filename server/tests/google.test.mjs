// Continue with Google (captain accounts, Task 10; register-simple, Task 2): makeGoogle against a
// stub fetch, the config, and POST /google/start, GET /google/back with a fake Google (no network),
// through the routes both ways share (ways-web.mjs): the person a Google account is linked to signs
// in; any other account signs in nobody, also when Google gives the address of an account (no account
// attaches itself by address), and gets Create account with the name and verified address it gave;
// Add and Remove on Your account are the signed-in person's; Continue from an invite; cancel, errors,
// the limiter (apart from Discord's), the CSP of pages with both buttons, Add with an operator cookie
// in the same browser, and what is stored and logged (the picture never).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import {startServer, fakeMailer, T, club as activeClub, personJson, changes, rows, refuseWrites} from './helpers.mjs';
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
import {DISCORD_LOGO, GOOGLE_G} from '../ways-web.mjs';
import {APP_CSS} from '../app-css.mjs';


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
// and the names Google reports in this file (never logged either)
for (const s of [SUB1, SUB2, SUB3, DID, ADDRESS, MIA_ADDRESS, 'Captain@Example.org', 'Captain@example.org', 'spokes@example.org', 'nobody@example.net', 'other@example.net',
    'Spokes@Example.org', 'Spokes@example.org', 'Mia Keller', 'Lena Keller', 'Made Up']) {
    SECRETS.add(s);
}
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ME_RE = /^__Host-pl_me=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/;
const DC_CLEARED = `${DC_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
const BUTTON = 'Continue with Google';
const OTHER_ACCOUNT = 'This Google account belongs to another Paceline account.';
const TOO_MANY = 'Too many tries, wait a bit';
const NO_ANSWER = 'Google did not answer, sign in by mail instead';
const CANCELLED = 'Google sign-in was cancelled.';
const LINK_CANCELLED = 'Add Google was cancelled. Nothing was added.';
const LINK_DONE = 'Google is added: this Google account signs in to your account.';
const UNLINK_DONE = 'Google is removed: that account no longer signs in to your account.';
const CREATE_INTRO = 'Google suggested this name and address. Keep them or change them: what you leave here becomes your account\'s.';
const UNVERIFIED_LINE = 'Google gave no verified address. Type yours: we mail it a code.';
const GOOGLE_CSP = /form-action 'self'[^;]* https:\/\/accounts\.google\.com[ ;]/;
const BOTH_CSP = /form-action 'self' https:\/\/accounts\.google\.com https:\/\/discord\.com;/;
const LINK_FORM = /<form method="post" action="\/google\/start"><input type="hidden" name="purpose" value="link"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Add Google<\/button><\/form>/;
const UNLINK_FORM = /<form method="post" action="\/account\/google\/remove"><button[^>]*type="submit">(?:(?!<\/button>)[\s\S])*Remove(?:(?!<\/button>)[\s\S])*<\/button><\/form>/;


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


test('makeGoogle: null without the pair or PUBLIC_URL; the authorize URL has scope openid email profile, prompt=select_account, the state and the redirect URI', () => {
    assert.equal(makeGoogle({cfg: {google: null, publicUrl: PUBLIC_URL}}), null);
    assert.equal(makeGoogle({cfg: {google: CFG.google, publicUrl: null}}), null);
    assert.equal(makeGoogle({cfg: {}}), null);
    const g = makeGoogle({cfg: CFG, fetch: stubFetch()});
    assert.equal(g.authorizeUrl('AbCdEfGhIjKlMnOpQrStUv'),
        'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=made-up-client.apps.googleusercontent.com'
        + '&scope=openid%20email%20profile&prompt=select_account&state=AbCdEfGhIjKlMnOpQrStUv&redirect_uri=https%3A%2F%2Fttt-beta.example.org%2Fgoogle%2Fback');
    const u = new URL(g.authorizeUrl('AbCdEfGhIjKlMnOpQrStUv'));
    assert.equal(u.searchParams.get('scope'), 'openid email profile');
    assert.equal(u.searchParams.get('prompt'), 'select_account');
    assert.equal(u.searchParams.get('redirect_uri'), REDIRECT);
});


test('makeGoogle identify with a stub fetch: the token request holds the grant, code and redirect URI; the name, never the picture; email_verified false gives verified false; a 401 throws GoogleError without the token', async () => {
    const f = stubFetch();
    const g = makeGoogle({cfg: CFG, fetch: f});
    assert.deepEqual(await g.identify('made-up-google-code-1'), {sub: SUB1, email: 'Captain@Example.org', verified: true, name: null});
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
        [{sub: SUB2, email: 'other@example.net', email_verified: false}, {sub: SUB2, email: 'other@example.net', verified: false, name: null}],
        [{sub: SUB2, email: 'other@example.net', email_verified: 'true'}, {sub: SUB2, email: 'other@example.net', verified: false, name: null}],
        [{sub: SUB2, email: 'other@example.net'}, {sub: SUB2, email: 'other@example.net', verified: false, name: null}],
        [{sub: SUB2, email_verified: true}, {sub: SUB2, email: null, verified: false, name: null}],
        // the name as Google gives it (profile), exactly these four fields: the picture is never read
        [{sub: 'g-1', email: 'Lena@Example.org', email_verified: true, name: 'Lena Keller', picture: 'https://lh3.example/p.png'},
            {sub: 'g-1', email: 'Lena@Example.org', verified: true, name: 'Lena Keller'}],
        [{sub: SUB2, email: 'other@example.net', email_verified: true, name: ''}, {sub: SUB2, email: 'other@example.net', verified: true, name: null}],
        [{sub: SUB2, email: 'other@example.net', email_verified: true, name: {given: 'Lena'}}, {sub: SUB2, email: 'other@example.net', verified: true, name: null}],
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
            for (const [p, c] of [['/', null], ['/signin', null], [`/i/${tok}`, null], ['/account', cookie]]) {
                const page = await get(srv.base, p, {cookie: c ?? undefined});
                const body = await page.text();
                assert.equal(page.status, 200, p);
                // the start page's text says what Google and Discord are for on every server (no
                // button there, register-simple); every other page names Google nowhere
                assert.ok(p === '/' || !textOf(body).includes('Google'), `${p}: ${textOf(body)}`);
                assert.doesNotMatch(body, /class="btn gbtn|Continue with Google/, p);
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


test('Google on from the config: the Sign in page has Continue with Google then Continue with Discord; /google/start goes to accounts.google.com with the state', async () => {
    const srv = await startServer({env: {...ENV, GOOGLE_CLIENT_ID: CFG.google.user, GOOGLE_CLIENT_SECRET: CFG.google.pass},
        clock: {now: START}, mailer: fakeMailer(), discord: fakeDiscord()});
    try {
        const page = await get(srv.base, '/signin');
        const body = await page.text();
        // Google's button in Google's own look (its branding guidelines): the standard colour "G" from
        // Google's download bundle inline, then the text; Discord's in Discord's look: its logo, then the text
        const g = '<form method="post" action="/google/start"><input type="hidden" name="purpose" value="continue">'
            + `<button class="btn gbtn block" type="submit">${GOOGLE_G}<span>Continue with Google</span></button></form>`;
        assert.ok(body.includes(g), body);
        assert.ok(GOOGLE_G.startsWith('<svg class="g" viewBox="10 10 20 20" width="20" height="20" fill="none" aria-hidden="true" focusable="false">'), GOOGLE_G.slice(0, 200));
        // the bundle's logo: its "G" outline as the mask, the conic gradient (app.css .g-conic) and the
        // six blurred ellipses in its colours; no style attribute (CSP style-src 'self')
        assert.ok(GOOGLE_G.includes('<path d="M29.3987 18.1814H19.9849V22.0445H25.3598C25.1286 23.294 24.4294 24.3596 23.3676 25.0712'), 'the G outline');
        assert.ok(GOOGLE_G.includes('<div xmlns="http://www.w3.org/1999/xhtml" class="g-conic"></div>'), 'the gradient');
        assert.deepEqual([...GOOGLE_G.matchAll(/<ellipse [^>]*fill="(#[0-9A-F]{6})"/g)].map(m => m[1]), ['#3186FF', '#3186FF', '#FF4641', '#FF5B8B', '#3186FF', '#FF4641']);
        assert.equal(GOOGLE_G.match(/<\/svg>/g).length, 1);
        assert.doesNotMatch(body, /\sstyle=/, 'no style attribute on the page');
        const d = '<form method="post" action="/discord/start"><input type="hidden" name="purpose" value="continue">'
            + `<button class="btn dbtn block" type="submit">${DISCORD_LOGO}<span>Continue with Discord</span></button></form>`;
        assert.ok(body.includes(d), body);
        // Discord's logo (Simple Icons' path, CC0) in currentColor, hidden from screen readers, one path
        assert.ok(DISCORD_LOGO.startsWith('<svg class="d" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false"><path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152'), DISCORD_LOGO.slice(0, 200));
        assert.equal(DISCORD_LOGO.match(/<path /g).length, 1);
        assert.ok(DISCORD_LOGO.endsWith('"/></svg>'));
        assert.ok(body.indexOf('class="btn gbtn block"') < body.indexOf('class="btn dbtn block"'), 'Google\'s button before Discord\'s');
        // Discord's colours: blurple #5865F2 with white text and logo, darker on hover, in light and dark
        assert.ok(APP_CSS.includes('.btn.dbtn{background:#5865f2;color:#fff;border-color:#5865f2}'));
        assert.ok(APP_CSS.includes('.btn.dbtn:hover{background:#4752c4;border-color:#4752c4}'));
        assert.ok(APP_CSS.includes('.btn.dbtn .d{width:20px;height:20px;flex:none}'));
        const darkBlocks = [...APP_CSS.matchAll(/@media \(prefers-color-scheme:dark\)\{((?:[^{}]*\{[^}]*\})*)\}/g)].map(m => m[1]);
        assert.ok(darkBlocks.length > 0, 'the dark blocks found');
        assert.ok(darkBlocks.every(b => !b.includes('.dbtn')), 'no dark override');
        // its colours: white, the grey stroke and the dark text; dark: #131314, #8E918F, #E3E3E3
        assert.ok(APP_CSS.includes('.btn.gbtn{background:#fff;color:#1f1f1f;border-color:#747775}'));
        const dark = APP_CSS.indexOf('@media (prefers-color-scheme:dark){.btn.gbtn{background:#131314;color:#e3e3e3;border-color:#8e918f}');
        assert.ok(dark > APP_CSS.indexOf('.btn.gbtn{background:#fff'), 'the dark rule after the light one');
        assert.ok(APP_CSS.includes('.btn.gbtn .g{width:20px;height:20px;flex:none}'));
        assert.ok(APP_CSS.includes('.btn.gbtn .g mask{mask-type:alpha}'));
        assert.ok(APP_CSS.includes('.btn.gbtn .g-conic{background:conic-gradient(from 90deg,rgba(255, 70, 65, 1) 0deg,'), 'the bundle\'s gradient');
        assert.ok(body.indexOf('Continue with Google') < body.indexOf('Continue with Discord'), 'Google first');
        assert.ok(body.indexOf('action="/signin"') < body.indexOf('Continue with Google'), 'under the mail form');
        assert.doesNotMatch(body, /name="(\d+)"/, 'no stray hidden fields');
        assert.doesNotMatch(body, /<script/i);
        assert.match(page.headers.get('content-security-policy'), BOTH_CSP);
        const res = await post(srv.base, '/google/start', {purpose: 'signin'});
        assert.equal(res.status, 303);
        const loc = new URL(res.headers.get('location'));
        assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
        assert.equal(loc.searchParams.get('scope'), 'openid email profile');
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
        assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'google', purpose: 'link', pid: LENA, back: '/account', next: null});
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

// The Create account page of a registration cookie (I am new to Paceline: ?as=new).
async function createPage(srv, dc) {
    const page = await get(srv.base, '/signin/new?as=new', {cookie: dc});
    assert.equal(page.status, 200);
    return page.text();
}


test('a linked Google account signs in its person (whatever it reports now) and mails "Chrome on Mac signed in to your Paceline account with Google."; an unlinked one gets Create account with the name and verified address it gave, also when that is Lena\'s', async () => {
    const srv = await setup({google: fakeGoogle({
        g1: {sub: SUB1, email: 'other@example.net', verified: false, name: 'Lena Keller'},
        u1: {sub: SUB2, email: 'Captain@Example.org', verified: true, name: 'Mia Keller'},
        u2: {sub: SUB2, email: ADDRESS, verified: false, name: 'Mia Keller'},
        u3: {sub: SUB2, email: null, verified: false, name: null},
        u4: {sub: SUB2, email: MIA_ADDRESS, verified: true, name: 'Mia Keller'},
    })});
    try {
        seed(srv.store, {google: {sub: SUB1, at: '2026-11-20T10:00:00.000Z'}});
        // unlinked: Create account, nobody signed in, nothing stored, whatever the address
        const before = [changes(srv.server.db), personJson(srv.server.db, LENA)];
        for (const code of ['u1', 'u2', 'u3', 'u4']) {
            const {res} = await signInWith(srv, code);
            const body = await createPage(srv, newcomerOf(res));
            assert.match(body, /<h1>Create account<\/h1>/, code);
            assert.match(body, new RegExp(`name="name" value="${code === 'u3' ? '' : 'Mia Keller'}"`), code);
            const verified = {u1: 'Captain@example.org', u4: MIA_ADDRESS}[code];
            if (verified) {
                assert.ok(body.includes(`name="email" value="${verified}"`), code);
                assert.ok(body.includes(esc(CREATE_INTRO)), code);
            } else {
                assert.ok(body.includes('name="email" value=""'), code);
                assert.ok(body.includes(UNVERIFIED_LINE), code);
                assert.ok(!body.includes(ADDRESS), `${code}: an unverified address is not offered`);
            }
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
        assert.equal(lena.name, 'Lena', 'nor its name');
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
        assert.deepEqual(srv.google.calls, ['u1', 'u2', 'u3', 'u4', 'g1']);
    } finally {
        await srv.stop();
    }
});


// A person who registered a club by mail before this version and never confirmed it (Tom as Thomas,
// spokes@example.org) with that club, pending; `status` 'active' or 'trashed' makes it a club that
// counts (a never-confirmed person it lists is no one to reuse: takeoverOf). Stored with `person`
// (or for an existing Tom, `pid`).
function tomsClub(srv, status = 'pending', {store = true} = {}) {
    const at = START - 3600000;
    const club = newClub({id: CID, name: 'Old Wheels', tz: 'Europe/Berlin', now: at, startedBy: TOM});
    if (status !== 'pending') {
        club.status = 'active';
        club.confirmedAt = new Date(at).toISOString();
    }
    addMember(club, TOM, {role: 'club'}, at);
    if (store) {
        const tom = srv.store.person(TOM);
        srv.store.changeTogether(tom === null ? {person: newPerson({id: TOM, name: 'Thomas', email: 'spokes@example.org', now: at}), club} : {pid: TOM, club}, () => {});
        if (status === 'trashed') {
            srv.store.trash(CID);
        }
    }
    return club;
}

// setup with `answers` for the way `way` (the other one off).
const setupWay = (way, answers) => setup(way === 'google' ? {google: fakeGoogle(answers)} : {google: null, discord: fakeDiscord(answers)});


test('kept, both ways: the address of a person never confirmed is that person again (confirmed, renamed, the way added), its pending club dropped in the same write', async () => {
    for (const way of ['google', 'discord']) {
        const ID = way === 'google' ? {sub: SUB1} : {id: DID};
        const srv = await setupWay(way, {r1: {...ID, email: 'Spokes@Example.org', verified: true, name: 'Made Up'}});
        try {
            tomsClub(srv);
            const old = srv.store.person(TOM);
            assert.ok(old.confirmedAt === null && srv.store.getAny(CID).status === 'pending', way);
            const {res: back1} = await signInWith(srv, 'r1', {way});
            const dc = newcomerOf(back1);
            const page = await createPage(srv, dc);
            assert.ok(page.includes('name="email" value="Spokes@example.org"'), way);

            // one write: paceline.db refusing the club's delete changes the person neither
            const undo = refuseWrites(srv.server.db, 'clubs', ['DELETE']);
            let refused;
            try {
                refused = await post(srv.base, '/signin/new', {name: 'Tom', email: 'Spokes@example.org'}, {cookie: dc});
            } finally {
                undo();
            }
            assert.equal(refused.status, 500, way);
            assert.equal(setCookie(refused, '__Host-pl_me'), undefined, `${way}: nobody signed in`);
            assert.deepEqual(srv.store.person(TOM), old, `${way}: Tom as he was`);
            assert.equal(JSON.parse(personJson(srv.server.db, TOM)).confirmedAt, null, way);
            assert.equal(srv.store.getAny(CID).status, 'pending', `${way}: the pending club stays`);
            assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM clubs'), [{cid: CID}], way);

            // the page sent again: Tom, confirmed, with the way; his pending club gone
            const writes = changes(srv.server.db);
            const res = await post(srv.base, '/signin/new', {name: 'Tom', email: 'Spokes@example.org'}, {cookie: dc});
            assert.equal(res.status, 303, `${way}: ${await res.clone().text()}`);
            assert.equal(res.headers.get('location'), '/manage');
            assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
            const {token} = meCookieOf(res);
            const at = new Date(START).toISOString();
            const tom = srv.store.person(TOM);
            assert.deepEqual({name: tom.name, email: tom.email, confirmedAt: tom.confirmedAt, link: tom[way]},
                {name: 'Tom', email: 'Spokes@example.org', confirmedAt: at, link: {...ID, at}}, `${way}: the same person, as left on the page`);
            assert.deepEqual(JSON.parse(personJson(srv.server.db, TOM))[way], {...ID, at}, `${way}: stored`);
            assert.equal(srv.store.people().length, 1, `${way}: no second person`);
            assert.deepEqual(devices(srv.store, TOM).map(d => [d.hash, d.via]), [[tokenHash(token), way]]);
            assert.equal(srv.store.getAny(CID), null, `${way}: the pending club went`);
            assert.equal(srv.store.pendingCount(), 0);
            assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM clubs'), [], `${way}: its row too`);
            assert.equal(changes(srv.server.db) - writes, 2 + 1, `${way}: the person and the club's delete in one write, then the device`);
            assert.deepEqual(srv.mailer.sent, [], `${way}: no mail`);
        } finally {
            await srv.stop();
        }
    }
});


test('kept, both ways: a person never confirmed whom an active or a trashed club lists counts as an account: the code page, and the code signs that person in with the way added', async () => {
    const SENT = 'A mail is on its way to that address. Open its link, or type its code below.';
    const settle = () => new Promise(r => setImmediate(r));
    for (const way of ['google', 'discord']) {
        for (const where of ['active', 'trashed', 'after-page']) {
            const what = `${way} ${where}`;
            const ID = way === 'google' ? {sub: SUB1} : {id: DID};
            const label = way === 'google' ? 'Google' : 'Discord';
            const srv = await setupWay(way, {r1: {...ID, email: 'Spokes@Example.org', verified: true, name: 'Made Up'}});
            try {
                let dc;
                if (where === 'after-page') {
                    // the club came while the Create account page was open
                    srv.store.createPerson(newPerson({id: TOM, name: 'Thomas', email: 'spokes@example.org', now: START - 3600000}));
                    dc = newcomerOf((await signInWith(srv, 'r1', {way})).res);
                    await createPage(srv, dc);
                    tomsClub(srv, 'active');
                } else {
                    tomsClub(srv, where);
                    dc = newcomerOf((await signInWith(srv, 'r1', {way})).res);
                    await createPage(srv, dc);
                }
                const writes = changes(srv.server.db);
                const res = await post(srv.base, '/signin/new', {name: 'Tom', email: 'Spokes@example.org'}, {cookie: dc});
                assert.equal(res.status, 200, what);
                const body = await res.text();
                assert.ok(textOf(body).includes(SENT), `${what}: ${textOf(body)}`);
                assert.equal(setCookie(res, '__Host-pl_me'), undefined, `${what}: nobody signed in`);
                const ask = setCookie(res, '__Host-pl_ask')?.split(';')[0];
                assert.ok(ask, `${what}: the ask cookie`);
                await settle();
                assert.equal(changes(srv.server.db), writes, `${what}: nothing stored`);
                assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget, m.subject]),
                    [['sign-in', 'spokes@example.org', 'signin', `Paceline: sign in and add ${label}`]], what);
                const code = /on the page where you asked for the link: (\d{6})/.exec(srv.mailer.sent[0].text)?.[1];
                assert.ok(code, what);
                SECRETS.add(code);
                const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
                assert.equal(done.status, 303, `${what}: ${await done.clone().text()}`);
                assert.equal(done.headers.get('location'), '/account', what);
                meCookieOf(done);
                const at = new Date(START).toISOString();
                const tom = srv.store.person(TOM);
                assert.deepEqual({name: tom.name, confirmedAt: tom.confirmedAt, link: tom[way]},
                    {name: 'Thomas', confirmedAt: at, link: {...ID, at}}, `${what}: not renamed, confirmed by the mail, the way added`);
                assert.deepEqual(devices(srv.store, TOM).map(d => d.via), ['mail'], what);
                assert.equal(srv.store.people().length, 1, what);
                assert.deepEqual(srv.mailer.sent.slice(1).map(m => [m.kind, m.to, m.budget]), [['way-added', 'spokes@example.org', 'other']], what);
                assert.deepEqual([srv.store.getAny(CID)?.status ?? null, srv.store.trashed().map(c => c.id)],
                    where === 'trashed' ? [null, [CID]] : ['active', []], `${what}: the club as it was`);
            } finally {
                await srv.stop();
            }
        }
    }
});


test('Google: the choice, and I have an account adds Google', async () => {
    const srv = await setup({google: fakeGoogle({u1: {sub: SUB2, email: MIA_ADDRESS, verified: true, name: 'Mia Keller'}})});
    try {
        seed(srv.store);
        const dc = newcomerOf((await signInWith(srv, 'u1')).res);
        const choice = await get(srv.base, '/signin/new', {cookie: dc});
        assert.equal(choice.status, 200);
        const body = await choice.text();
        assert.match(body, /<h1>Continue with Google<\/h1>/);
        assert.ok(body.includes('This Google account is not added to a Paceline account yet.'), body);
        assert.match(body, /<a class="btn primary block" href="\/signin\/new\?as=have">(<svg[\s\S]*?<\/svg>)?I have an account: add Google to it<\/a>/);
        assert.ok(!body.includes('Mia Keller') && !body.includes(MIA_ADDRESS), 'nothing Google reported');
        const have = await get(srv.base, '/signin/new?as=have', {cookie: dc});
        assert.match(await have.text(), /<h1>Add Google to your account<\/h1>/);
        const res = await post(srv.base, '/signin/new', {as: 'have', email: 'captain@example.org'}, {cookie: dc});
        assert.equal(res.status, 200);
        await res.text();
        assert.equal(setCookie(res, DC_COOKIE), DC_CLEARED);
        const ask = setCookie(res, '__Host-pl_ask')?.split(';')[0];
        assert.ok(ask, 'the ask cookie');
        await new Promise(r => setImmediate(r));
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget, m.subject]), [['sign-in', ADDRESS, 'signin', 'Paceline: sign in and add Google']]);
        const code = /on the page where you asked for the link: (\d{6})/.exec(srv.mailer.sent[0].text)?.[1];
        assert.ok(code);
        SECRETS.add(code);
        const done = await post(srv.base, '/signin/code', {code}, {cookie: ask});
        assert.equal(done.status, 303, await done.clone().text());
        assert.equal(done.headers.get('location'), '/account');
        const {pair} = meCookieOf(done);
        assert.deepEqual(srv.store.person(LENA).google, {sub: SUB2, at: new Date(START).toISOString()});
        assert.deepEqual(srv.mailer.sent.slice(1).map(m => [m.kind, m.to]), [['way-added', ADDRESS]]);
        assert.ok(textOf((await follow(srv, done, pair)).body).includes(LINK_DONE));
    } finally {
        await srv.stop();
    }
});


// ---- Add and Remove on Your account ----

async function linkWith(srv, cookie, code, returnCookie = cookie) {
    const {state, dc} = await begin(srv, {purpose: 'link', cookie});
    return back(srv, {code, state}, {cookie: returnCookie ? `${returnCookie}; ${dc}` : dc});
}


test('the no-club page names both ways when both are added', async () => {
    const srv = await setup({google: fakeGoogle(), discord: fakeDiscord()});
    try {
        const mia = newPerson({id: 'w6k4r2m8t5', name: 'Mia', email: MIA_ADDRESS, now: START - 86400000, confirmed: true});
        mia.google = {sub: SUB3, at: '2026-11-20T10:00:00.000Z'};
        mia.discord = {id: DID, at: '2026-11-21T10:00:00.000Z'};
        srv.store.createPerson(mia);
        const home = await get(srv.base, '/', {cookie: deviceCookie(srv.store, mia.id)});
        assert.equal(home.status, 200);
        const body = await home.text();
        assert.ok(textOf(body).includes('You are in no club yet.'), textOf(body));
        assert.ok(body.includes('<p class="hint">Do you have a Paceline account under another address? To sign in to it with Google and Discord: '
            + 'remove Google and Discord in Your account here, log out, sign in with the other address and add Google and Discord in Your account there.</p>'), textOf(body));
        assert.ok(!body.includes('Log out, then sign in with that address.'), 'not the plain line');
    } finally {
        await srv.stop();
    }
});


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
        // that account signs in to nothing now: it gets Create account
        const {res: none} = await signInWith(srv, 'c2');
        newcomerOf(none);
        assert.equal(srv.store.personByGoogle(SUB2), null);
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

test('Continue with Google from an invite lands back on the question; a Create account start from before is a continue', async () => {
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
        assert.ok(!body.includes('value="create"') && !body.includes('value="signin"'), 'one purpose');
        assert.ok(body.includes(`<form method="post" action="/google/start"><input type="hidden" name="purpose" value="continue"><input type="hidden" name="invite" value="${tok}">`
            + `<button class="btn gbtn block" type="submit">${GOOGLE_G}<span>Continue with Google</span></button></form>`), body);
        assert.doesNotMatch(body, /<script/i);

        // a start for the purpose create (a Create account form from before, Ruling 7): a continue
        // that keeps the invite; nothing stored, nothing asked of Google yet
        const people = srv.store.people().length;
        const create = await post(srv.base, '/google/start', {purpose: 'create', invite: tok, name: 'Mia'});
        assert.equal(create.status, 303);
        const state = new URL(create.headers.get('location')).searchParams.get('state');
        assert.match(state, TOKEN_RE);
        SECRETS.add(state);
        assert.deepEqual(srv.server.web.discordFlows.take(state, START), {provider: 'google', purpose: 'continue', pid: null, back: null, next: `/i/${tok}`});
        assert.equal(srv.store.people().length, people);

        // Sign in with Google from Tom's invite: Lena signs in and is back on its question
        const tok2 = inviteOf(srv.store, CID2, TOM);
        const signin = await begin(srv, {purpose: 'signin', form: {invite: tok2}});
        const signed = await back(srv, {code: 's1', state: signin.state}, {cookie: signin.dc});
        assert.equal(signed.status, 303);
        assert.equal(signed.headers.get('location'), `/i/${tok2}`);
        const lena = meCookieOf(signed);
        assert.ok(textOf(await (await get(srv.base, `/i/${tok2}`, {cookie: lena.pair})).text()).includes('Join Spokesmen CC as Club?'));
        assert.deepEqual(notices(srv.mailer).map(m => m.to), [ADDRESS]);
        assert.deepEqual(srv.google.calls, ['s1']);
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
        newcomerOf(viaDiscord.res);
        assert.equal(srv.store.personByDiscord(DID), null, 'Discord\'s returns count apart: Create account, nothing linked');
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
        for (const [p, c] of [['/signin', null], [`/i/${tok}`, null], ['/account', cookie]]) {
            const page = await get(srv.base, p, {cookie: c ?? undefined});
            const body = await page.text();
            assert.equal(page.status, 200, p);
            assert.match(page.headers.get('content-security-policy'), BOTH_CSP, p);
            assert.match(body, /action="\/google\/start"|formaction="\/google\/start"/, p);
            assert.match(body, /action="\/discord\/start"|formaction="\/discord\/start"/, p);
        }
        // the start page carries no way button any more (Register with … went, and with it the
        // register page: /register leads to Sign in): the plain CSP
        for (const p of ['/']) {
            const page = await get(srv.base, p);
            const body = await page.text();
            assert.equal(page.status, 200, p);
            assert.doesNotMatch(body, /\/(google|discord)\/start/, p);
            assert.doesNotMatch(page.headers.get('content-security-policy'), /google|discord/, p);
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

test('through the real makeGoogle (stub fetch): no Google token, picture or address is stored; a reported name only as kept on Create account', async () => {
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
    // someone new: before Create account the reported name and the picture are in no row; the page
    // offers the name and address, never the picture; only what is sent is kept
    const g2 = makeGoogle({cfg: CFG, fetch: stubFetch({me: {status: 200, body: {sub: SUB3, email: 'Other@Example.net', email_verified: true, picture: 'https://example.net/made-up.png', name: 'Made Up'}}})});
    const fresh = await setup({google: g2});
    try {
        const res = await post(fresh.base, '/google/start', {purpose: 'continue'});
        const state = new URL(res.headers.get('location')).searchParams.get('state');
        SECRETS.add(state);
        const dc = newcomerOf(await back(fresh, {code: 'made-up-google-code-5', state}, {cookie: `${DC_COOKIE}=${state}`}));
        SECRETS.add('made-up-google-code-5');
        const stored = () => rows(fresh.server.db, 'SELECT json FROM people').map(r => r.json).join('');
        assert.equal(stored(), '', 'no person row yet');
        const page = await createPage(fresh, dc);
        assert.ok(page.includes('name="name" value="Made Up"') && page.includes('name="email" value="Other@example.net"'), page);
        assert.ok(!page.includes('made-up.png'), 'the picture is never shown');
        const made = await post(fresh.base, '/signin/new', {name: 'Mia', email: 'Other@example.net'}, {cookie: dc});
        assert.equal(made.status, 303, await made.clone().text());
        meCookieOf(made);
        const json = stored();
        assert.ok(json.includes('"name":"Mia"') && json.includes(SUB3), json);
        for (const s of [ACCESS, 'made.up.jwt', 'made-up.png', 'Made Up', 'made-up-google-code-5']) {
            assert.ok(!json.includes(s), s);
            assert.ok(!captured.some(l => l.includes(s)), `${s} in the log`);
        }
    } finally {
        await fresh.stop();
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
