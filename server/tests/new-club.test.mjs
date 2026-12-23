// Register a club (captain accounts Task 8 as "New club"; register-simple Task 3): a signed-in
// person starts a club from the start page's signed-in states (the picker, the no-club page) or Your
// account, /new-club: club name, time zone and the riders box, no address and no mail. The club
// starts at once, active, with the person as its Club person and starter, and this browser works in
// it. The page loads the captain pages' script, which sets the time zone to the browser's on a freshly
// drawn form (data-browser-zone, never on a refusal's redraw; client.mjs zonePick). The checks as
// Register's (registration switch, name, zone, riders box, the server's room, 3 new clubs a day per
// client), plus the person's own: at most 3 clubs it started that are still active (a pending one and
// a club it joined by invite do not count) and at most 20 clubs. Kettenfett RC with Lena (Club);
// Spokesmen CC with Tom; Mia in no club.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, fakeMailer, changes} from './helpers.mjs';
import {CID, CID2, LENA, TOM, NOW, makeClub, secondClub, storeClub, textOf, iso} from './manage-helpers.mjs';
import {newClub} from '../club.mjs';
import {addMember} from '../members.mjs';
import {randomId, newToken} from '../ids.mjs';
import {newPerson} from '../people.mjs';
import {esc} from '../pages.mjs';
import {addDevice} from '../devices.mjs';

const PUBLIC_URL = 'https://ttt-beta.example.org';
const ENV = {PUBLIC_URL, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const DAY = 86400000;
const FORM = {name: 'Rollers CC', tz: 'Europe/Berlin', riders: 'on'};
const STARTED_FULL = 'You have started 3 clubs; that is the most.';
const TODAY_FULL = 'This connection has started 3 clubs today, the most it can. Try again tomorrow.';
const CLOSED = 'Registration is closed.';
const INVITE_LINE = 'A club\'s captain can also invite you: the invite comes by mail or as a link.';
const OTHER_LINE = 'Do you have a Paceline account under another address? Log out, then sign in with that address.';
// the way to Register a club, as a link or a button: its icon, then its words
const REGISTER_LINK = /href="\/new-club">(?:<svg[^>]*>[\s\S]*?<\/svg>)?Register a club<\/a>/;


// Kettenfett RC with Lena (Club, her device in the cookie, the club worked in) on a server with a
// fake mailer. {srv (get, post, clock, mailer), lena (cookie)}.
async function setup(t, {env = {}} = {}) {
    const c = makeClub();
    const clock = {now: NOW};
    const mailer = fakeMailer();
    const started = await startServer({env: {...ENV, ...env}, clock, mailer});
    t.after(() => started.stop());
    storeClub(started.store, c);
    const get = (p, cookie) => fetch(started.base + p, {redirect: 'manual', headers: cookie ? {cookie} : {}});
    const post = async (p, cookie, fields = {}, {site} = {}) => {
        const res = await fetch(started.base + p, {
            method: 'POST', redirect: 'manual',
            headers: {'content-type': 'application/x-www-form-urlencoded', ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {})},
            body: new URLSearchParams(fields).toString(),
        });
        return {status: res.status, body: await res.text(), headers: res.headers};
    };
    return {srv: {...started, clock, mailer, get, post}, lena: c.cookie};
}

// The active clubs named `name`.
const named = (srv, name) => srv.store.active().filter(c => c.name === name);

// The club id an answer's __Host-pl_at names.
const atOf = res => /^__Host-pl_at=([a-z0-9]{10}); /.exec(res.headers.getSetCookie().find(l => l.startsWith('__Host-pl_at=')) ?? '')?.[1] ?? null;

// Lena's __Host-pl_me alone (no club chosen).
const meOnly = cookie => /__Host-pl_me=[^;]+/.exec(cookie)[0];

// Mia, in no club, with a device of hers (and `discord` linked when given): {pid, cookie}.
function miaInNoClub(srv, {discord} = {}) {
    const pid = randomId(10);
    const mia = newPerson({id: pid, name: 'Mia', email: 'mia@example.org', now: NOW - DAY, confirmed: true});
    if (discord !== undefined) {
        mia.discord = discord;
    }
    const tk = newToken();
    addDevice(mia, {label: 'Chrome on Mac', via: 'mail'}, NOW, tk);
    srv.store.createPerson(mia);
    return {pid, cookie: `__Host-pl_me=${tk.token}`};
}


test('Register a club starts an active club with Lena as Club and opens it; no mail', async t => {
    const {srv, lena} = await setup(t);
    const page = await srv.get('/new-club', lena);
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.match(body, /<script type="module" src="\/static\/app\.js\?v=/, 'the captain pages\' script (it sets the browser\'s zone)');
    assert.ok(!body.includes('class="nojs"'), 'it works without the script: no note that it needs one');
    assert.match(body, /<h1>Register a club<\/h1>/);
    assert.ok(textOf(body).includes('The club is active at once, with you in its Club role. No mail is needed.'), textOf(body));
    assert.match(body, /<form class="stack" method="post" action="\/new-club">/);
    assert.match(body, /<input type="text" name="name" value="" maxlength="60" required autocomplete="organization">/);
    assert.match(body, /<select name="tz" required data-browser-zone>/);
    assert.match(body, /<option value="Europe\/Berlin" selected>/, 'the server\'s zone');
    assert.equal(body.match(/ selected>/g).length, 1, 'one zone selected');
    assert.ok(body.includes('name="riders"') && textOf(body).includes('I will tell my riders that their Zwift IDs and names are in the plans.'));
    assert.match(body, /<button class="btn primary block" type="submit">(?:<svg[^>]*>[\s\S]*?<\/svg>)?Register a club<\/button>/);
    assert.ok(!body.includes('name="email"') && !body.includes('name="person"'), 'no address, no "Your name"');
    assert.ok(!body.includes('New club'));

    // cross-site: refused, nothing stored
    const cross = await srv.post('/new-club', lena, FORM, {site: 'cross-site'});
    assert.equal(cross.status, 403);
    assert.deepEqual(named(srv, 'Rollers CC'), []);

    const res = await srv.post('/new-club', lena, FORM);
    assert.equal(res.status, 303, res.body);
    assert.equal(res.headers.get('location'), '/manage');
    const [club] = named(srv, 'Rollers CC');
    assert.ok(club, 'an active club');
    assert.equal(atOf(res), club.id, 'this browser works in it');
    assert.ok(res.headers.getSetCookie().includes(`__Host-pl_at=${club.id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`));
    assert.deepEqual(
        {status: club.status, tz: club.tz, confirmedAt: club.confirmedAt, startedBy: club.startedBy, tokens: club.tokens, invites: club.invites},
        {status: 'active', tz: 'Europe/Berlin', confirmedAt: iso(NOW), startedBy: LENA, tokens: [], invites: []});
    assert.deepEqual(club.members.map(m => [m.pid, m.role, m.teams]), [[LENA, 'club', []]]);
    assert.deepEqual(srv.mailer.sent, [], 'no mail');
    assert.equal(srv.store.startedCount(LENA), 2);
    // stored: the row reads back as in memory
    assert.equal(JSON.parse(srv.server.db.sql.prepare('SELECT json FROM clubs WHERE cid = ?').get(club.id).json).status, 'active');
    // the browser opens it
    const manage = await srv.get('/manage', `${meOnly(lena)}; __Host-pl_at=${club.id}`);
    assert.equal(manage.status, 200);
    assert.ok((await manage.text()).includes('Rollers CC'));

    // linked from Your account, the picker (two clubs, none chosen) and the no-club page, as
    // "Register a club" everywhere, "New club" nowhere
    const account = await (await srv.get('/account', lena)).text();
    assert.match(account, REGISTER_LINK, 'Your account');
    const picker = await (await srv.get('/', meOnly(lena))).text();
    assert.ok(textOf(picker).includes('Your clubs'), 'the picker');
    assert.match(picker, REGISTER_LINK, 'the picker');
    const none = await (await srv.get('/', miaInNoClub(srv).cookie)).text();
    assert.ok(textOf(none).includes('You are in no club yet.'), 'the no-club page');
    assert.match(none, REGISTER_LINK, 'the no-club page');
    for (const [what, b] of [['Your account', account], ['the picker', picker], ['the no-club page', none]]) {
        assert.ok(!b.includes('New club'), what);
    }

    // a server zone outside the runtime's list (PACELINE_TZ=Asia/Kolkata; the runtime lists it as
    // Asia/Calcutta) is offered, and selected, all the same
    const kolkata = await setup(t, {env: {PACELINE_TZ: 'Asia/Kolkata'}});
    const zoned = await (await kolkata.srv.get('/new-club', kolkata.lena)).text();
    assert.ok(zoned.includes('<option value="Asia/Kolkata" selected>'), 'the server\'s zone, selected');
    assert.equal(zoned.match(/ selected>/g).length, 1);
});


test('Register a club: the fields are required; a refusal draws what was typed, without data-browser-zone', async t => {
    const {srv, lena} = await setup(t);
    // a trashed club keeps its name
    storeClub(srv.store, secondClub());
    srv.store.trash(CID2);
    const typed = {name: 'Rollers CC', tz: 'Europe/London', riders: 'on'};
    const writes = changes(srv.server.db);
    for (const [fields, status, text] of [
        [{name: typed.name, tz: typed.tz}, 400, 'Tick the box'],
        [{...typed, tz: 'Mars/Base'}, 400, 'Choose a time zone from the list.'],
        [{...typed, name: 'K'}, 400, 'Use 2 to 60 characters'],
        [{...typed, name: 'Kettenf\u0435tt RC'}, 400, 'Use 2 to 60 characters'],
        [{...typed, name: 'KETTENFETT R.C.'}, 409, 'This name is taken.'],
        [{...typed, name: 'spokesmen cc'}, 409, 'This name is taken.'],
    ]) {
        const what = JSON.stringify(fields);
        const res = await srv.post('/new-club', lena, fields);
        assert.equal(res.status, status, what);
        assert.ok(textOf(res.body).includes(text), `${what}: ${textOf(res.body)}`);
        assert.ok(res.body.includes('action="/new-club"'), `${what}: the form again`);
        assert.ok(res.body.includes(`<input type="text" name="name" value="${esc(fields.name)}"`), `${what}: the name typed`);
        assert.ok(res.body.includes('<select name="tz" required>'), `${what}: no data-browser-zone (the zone typed stays)`);
        assert.ok(!res.body.includes('data-browser-zone'), what);
        if (fields.tz === 'Europe/London') {
            assert.ok(res.body.includes('<option value="Europe/London" selected>'), `${what}: the zone typed`);
            assert.equal(res.body.match(/ selected>/g).length, 1, what);
        }
        assert.equal(res.body.includes('<input type="checkbox" name="riders" required checked>'), fields.riders === 'on', `${what}: the box as sent`);
        assert.match(res.body, /<script type="module" src="\/static\/app\.js\?v=/, `${what}: the script on every draw`);
        assert.equal(atOf(res), null, what);
    }
    assert.equal(changes(srv.server.db), writes, 'nothing stored');
    assert.equal(srv.store.activeCount(), 1);
    assert.deepEqual(srv.mailer.sent, []);
});


test('the 4th club Lena started while three are active is refused; a pending one and one she joined do not count', async t => {
    const {srv, lena} = await setup(t);
    // Spokesmen CC, started by Tom; Lena joined it (as Club)
    const two = secondClub();
    storeClub(srv.store, two);
    srv.store.change(CID2, c => {
        addMember(c, LENA, {role: 'club'}, NOW);
    });
    // a pending club Lena started (registered before this version, never confirmed)
    const pending = newClub({id: randomId(10), name: 'Chainring CC', tz: 'Europe/Berlin', now: NOW, startedBy: LENA});
    addMember(pending, LENA, {role: 'club'}, NOW);
    srv.store.create(pending);
    assert.equal(srv.store.startedCount(LENA), 1, 'Kettenfett RC; Chainring CC is pending, Spokesmen CC is Tom\'s');
    assert.equal(srv.store.startedCount(TOM), 1);

    const second = await srv.post('/new-club', lena, FORM);
    assert.equal(second.status, 303, second.body);
    // two active started clubs and a pending one: a third active one goes
    const third = await srv.post('/new-club', lena, {...FORM, name: 'Sprockets CC'});
    assert.equal(third.status, 303, third.body);
    assert.equal(srv.store.startedCount(LENA), 3);
    const writes = changes(srv.server.db);
    const fourth = await srv.post('/new-club', lena, {...FORM, name: 'Derailleur CC'});
    assert.equal(fourth.status, 409);
    assert.ok(textOf(fourth.body).includes(STARTED_FULL), textOf(fourth.body));
    assert.ok(fourth.body.includes('value="Derailleur CC"'), 'the form keeps what was typed');
    assert.deepEqual(named(srv, 'Derailleur CC'), []);
    assert.equal(changes(srv.server.db), writes, 'nothing written');
    assert.equal(atOf(fourth), null);
});


test('the no-club page: Register a club as the primary button, the invite line; closed: the line instead', async t => {
    const {srv} = await setup(t);
    const {cookie} = miaInNoClub(srv);
    const res = await srv.get('/', cookie);
    assert.equal(res.status, 200);
    const body = await res.text();
    const text = textOf(body);
    assert.doesNotMatch(body, /<script\b/i, 'a public page: no script');
    assert.match(body, /<a class="btn primary block" href="\/new-club">(?:<svg[^>]*>[\s\S]*?<\/svg>)?Register a club<\/a>/);
    assert.equal(body.match(/href="\/new-club"/g).length, 1, 'one way to it');
    // in this order: the line, Register a club, the invite line, Your account, Log out
    const at = [text.indexOf('You are in no club yet.'), body.indexOf('href="/new-club"'), body.indexOf(esc(INVITE_LINE)),
        body.indexOf('href="/account"'), body.indexOf('action="/logout-all"')];
    assert.ok(at.every(i => i >= 0), JSON.stringify(at));
    assert.ok(body.indexOf('You are in no club yet.') < at[1] && at.slice(1).every((i, n, a) => n === 0 || a[n - 1] < i), JSON.stringify(at));
    assert.ok(text.includes('Your account') && text.includes('Log out'), text);
    // the account under another address: a hint after the invite line, before Your account
    const other = body.indexOf(`<p class="hint">${esc(OTHER_LINE)}</p>`);
    assert.ok(other > at[2] && other < at[3], JSON.stringify([other, ...at]));

    const closed = await setup(t, {env: {REGISTRATION: 'closed'}});
    const shut = await closed.srv.get('/', miaInNoClub(closed.srv).cookie);
    assert.equal(shut.status, 200);
    const shutBody = await shut.text();
    assert.ok(!shutBody.includes('href="/new-club"'), 'no way to Register a club');
    assert.ok(textOf(shutBody).includes('You are in no club yet.') && textOf(shutBody).includes(CLOSED), textOf(shutBody));
    assert.ok(shutBody.includes(esc(INVITE_LINE)), 'the invite line stays');
    assert.ok(shutBody.includes('href="/account"') && shutBody.includes('action="/logout-all"'));
    const shutOther = shutBody.indexOf(`<p class="hint">${esc(OTHER_LINE)}</p>`);
    assert.ok(shutOther > shutBody.indexOf(esc(INVITE_LINE)) && shutOther < shutBody.indexOf('href="/account"'), 'the line, also closed');

    // Mia with Discord linked on a server where no way is on: the plain line, no Discord
    const off = await setup(t);
    const linked = await off.srv.get('/', miaInNoClub(off.srv, {discord: {id: '498765432109876543', at: '2026-11-20T10:00:00.000Z'}}).cookie);
    assert.equal(linked.status, 200);
    const linkedBody = await linked.text();
    assert.ok(linkedBody.includes(`<p class="hint">${esc(OTHER_LINE)}</p>`), textOf(linkedBody));
    assert.ok(!linkedBody.includes('Discord'), 'no Discord on the page');
});


test('in 20 clubs Register a club is refused', async t => {
    const {srv, lena} = await setup(t);
    for (let i = 1; i <= 19; i++) {
        const c = newClub({id: randomId(10), name: `Club ${i}`, tz: 'Europe/Berlin', now: NOW, startedBy: null});
        c.status = 'active';
        c.confirmedAt = iso(NOW);
        addMember(c, LENA, {role: 'club'}, NOW);
        srv.store.create(c);
    }
    assert.equal(srv.store.clubsOf(LENA).length, 20);
    const writes = changes(srv.server.db);
    const res = await srv.post('/new-club', lena, FORM);
    assert.equal(res.status, 409);
    assert.ok(textOf(res.body).includes('You are in 20 clubs, the most there can be.'), textOf(res.body));
    assert.deepEqual(named(srv, 'Rollers CC'), []);
    assert.equal(changes(srv.server.db), writes);
});


test('registration closed: the closed page', async t => {
    const {srv, lena} = await setup(t, {env: {REGISTRATION: 'closed'}});
    const page = await srv.get('/new-club', lena);
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.ok(textOf(body).includes(CLOSED), textOf(body));
    assert.ok(!body.includes('action="/new-club"'), 'no form');
    const res = await srv.post('/new-club', lena, FORM);
    assert.equal(res.status, 200);
    assert.ok(textOf(res.body).includes(CLOSED));
    assert.deepEqual(named(srv, 'Rollers CC'), []);
    // the server without room for another active club: registration is closed the same way
    const full = await setup(t, {env: {MAX_CIRCLES: '1'}});
    const refused = await full.srv.post('/new-club', full.lena, FORM);
    assert.equal(refused.status, 200);
    assert.ok(textOf(refused.body).includes(CLOSED), textOf(refused.body));
    assert.equal(full.srv.store.activeCount(), 1);
    // a server without mail (no SMTP_HOST, no mailer): closed the same way
    const c = makeClub();
    const plain = await startServer({env: {PUBLIC_URL}, clock: {now: NOW}});
    t.after(() => plain.stop());
    storeClub(plain.store, c);
    assert.equal(plain.server.mailer, null);
    const shut = await fetch(`${plain.base}/new-club`, {redirect: 'manual', headers: {cookie: c.cookie}});
    assert.equal(shut.status, 200);
    const shutBody = await shut.text();
    assert.ok(textOf(shutBody).includes(CLOSED), textOf(shutBody));
    assert.ok(!shutBody.includes('action="/new-club"'), 'no form');
});


test('the 4th new club from one client in a day is refused, whoever starts it; the next day it goes', async t => {
    const {srv, lena} = await setup(t);
    // Lena starts two clubs, Mia one, all from this client
    for (const name of ['Spokesmen CC', 'Chainring CC']) {
        const res = await srv.post('/new-club', lena, {...FORM, name});
        assert.equal(res.status, 303, res.body);
    }
    const mia = miaInNoClub(srv);
    const third = await srv.post('/new-club', mia.cookie, FORM);
    assert.equal(third.status, 303, third.body);
    const writes = changes(srv.server.db);
    const fourth = await srv.post('/new-club', mia.cookie, {...FORM, name: 'Sprockets CC'});
    assert.equal(fourth.status, 429);
    assert.ok(textOf(fourth.body).includes(TODAY_FULL), textOf(fourth.body));
    assert.ok(fourth.body.includes('value="Sprockets CC"'), 'the form keeps what was typed');
    assert.deepEqual(named(srv, 'Sprockets CC'), []);
    assert.equal(changes(srv.server.db), writes, 'nothing written');
    assert.equal(srv.store.startedCount(mia.pid), 1, 'not her own limit');
    // the next day the client may start clubs again
    srv.clock.now = NOW + DAY;
    const next = await srv.post('/new-club', mia.cookie, {...FORM, name: 'Sprockets CC'});
    assert.equal(next.status, 303, next.body);
    assert.equal(named(srv, 'Sprockets CC').length, 1);
});


test('without a sign-in /new-club goes to /signin', async t => {
    const {srv, lena} = await setup(t);
    for (const cookie of [null, '__Host-pl_me=AAAAAAAAAAAAAAAAAAAAAA', `__Host-pl_at=${CID}`]) {
        const res = await srv.get('/new-club', cookie);
        assert.equal(res.status, 303, String(cookie));
        assert.equal(res.headers.get('location'), '/signin');
        const posted = await srv.post('/new-club', cookie, FORM);
        assert.equal(posted.status, 403, String(cookie));
        assert.ok(textOf(posted.body).includes('This browser is no longer signed in.'), posted.body);
    }
    assert.deepEqual(named(srv, 'Rollers CC'), []);
    // a form's errors are told on the page: the name, the zone, the box; a taken name 409
    for (const [fields, status, text] of [
        [{...FORM, name: 'x'}, 400, '2 to 60 characters'],
        [{...FORM, tz: 'Mars/Olympus'}, 400, 'Choose a time zone from the list.'],
        [{name: FORM.name, tz: FORM.tz}, 400, 'Tick the box'],
        [{...FORM, name: 'Kettenfett RC'}, 409, ''],
    ]) {
        const res = await srv.post('/new-club', lena, fields);
        assert.equal(res.status, status, JSON.stringify(fields));
        assert.ok(textOf(res.body).includes(text), textOf(res.body));
        assert.ok(res.body.includes('action="/new-club"'), 'the form again');
    }
    assert.equal(srv.store.activeCount(), 1);
    // GET and POST only
    assert.equal((await fetch(srv.base + '/new-club', {method: 'PUT', redirect: 'manual', headers: {cookie: lena}})).status, 405);
});
