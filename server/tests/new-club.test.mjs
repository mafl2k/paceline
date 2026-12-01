// New club (captain accounts Task 8): a signed-in person starts another club from the start page's
// signed-in states or Your account, /new-club: club name, time zone and the riders box, no address
// and no mail. The club starts at once, active, with the person as its Club person and starter, and
// this browser works in it. The same checks as Register (registration switch, name, zone, riders
// box, the server's room, 3 new clubs a day per client, Register and New club together), plus the
// person's own: at most 3 clubs it started that are still active or pending (a club it joined by
// invite does not count) and at most 20 clubs. Kettenfett RC with Lena (Club); Spokesmen CC with Tom.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, fakeMailer, changes} from './helpers.mjs';
import {CID, CID2, LENA, TOM, NOW, makeClub, secondClub, storeClub, textOf, iso} from './manage-helpers.mjs';
import {newClub} from '../club.mjs';
import {addMember} from '../members.mjs';
import {randomId, newToken} from '../ids.mjs';
import {newPerson} from '../people.mjs';
import {addDevice} from '../devices.mjs';

const PUBLIC_URL = 'https://ttt-beta.example.org';
const ENV = {PUBLIC_URL, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const DAY = 86400000;
const FORM = {name: 'Rollers CC', tz: 'Europe/Berlin', riders: 'on'};
const STARTED_FULL = 'You have started 3 clubs; that is the most.';
const TODAY_FULL = 'This connection has started 3 clubs today, the most it can. Try again tomorrow.';
const CLOSED = 'Registration is closed.';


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


test('New club starts an active club with Lena as Club and opens it; no mail', async t => {
    const {srv, lena} = await setup(t);
    const page = await srv.get('/new-club', lena);
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.ok(!/<script\b/i.test(body), 'a public page: no script');
    assert.match(body, /<h1>New club<\/h1>/);
    assert.match(body, /<form class="stack" method="post" action="\/new-club">/);
    assert.match(body, /<input type="text" name="name" value="" maxlength="60" required autocomplete="organization">/);
    assert.match(body, /<select name="tz" required>/);
    assert.ok(body.includes('name="riders"') && textOf(body).includes('I will tell my riders that their Zwift IDs and names are in the plans.'));
    assert.ok(!body.includes('name="email"') && !body.includes('name="person"'), 'no address, no "Your name"');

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

    // linked from Your account, the picker (two clubs, none chosen) and the no-club page
    assert.ok((await (await srv.get('/account', lena)).text()).includes('href="/new-club"'), 'Your account');
    const picker = await (await srv.get('/', meOnly(lena))).text();
    assert.ok(textOf(picker).includes('Your clubs') && picker.includes('href="/new-club"'), 'the picker');
    const pid = randomId(10);
    const mia = newPerson({id: pid, name: 'Mia', email: 'mia@example.org', now: NOW - DAY, confirmed: true});
    const tk = newToken();
    addDevice(mia, {label: 'Chrome on Mac', via: 'mail'}, NOW, tk);
    srv.store.createPerson(mia);
    const none = await (await srv.get('/', `__Host-pl_me=${tk.token}`)).text();
    assert.ok(textOf(none).includes('You are in no club yet.') && none.includes('href="/new-club"'), 'the no-club page');
});


test('the 4th club Lena started while three are active or pending is refused; a club she joined by invite does not count', async t => {
    const {srv, lena} = await setup(t);
    // Spokesmen CC, started by Tom; Lena joined it (as Club)
    const two = secondClub();
    storeClub(srv.store, two);
    srv.store.change(CID2, c => {
        addMember(c, LENA, {role: 'club'}, NOW);
    });
    // a pending club Lena started (registered, not yet confirmed)
    const pending = newClub({id: randomId(10), name: 'Chainring CC', tz: 'Europe/Berlin', now: NOW, startedBy: LENA});
    addMember(pending, LENA, {role: 'club'}, NOW);
    srv.store.create(pending);
    assert.equal(srv.store.startedCount(LENA), 2, 'Kettenfett RC and Chainring CC; Spokesmen CC is Tom\'s');
    assert.equal(srv.store.startedCount(TOM), 1);

    const third = await srv.post('/new-club', lena, FORM);
    assert.equal(third.status, 303, third.body);
    assert.equal(srv.store.startedCount(LENA), 3);
    const writes = changes(srv.server.db);
    const fourth = await srv.post('/new-club', lena, {...FORM, name: 'Sprockets CC'});
    assert.equal(fourth.status, 409);
    assert.ok(!/<script\b/i.test(fourth.body));
    assert.ok(textOf(fourth.body).includes(STARTED_FULL), textOf(fourth.body));
    assert.ok(fourth.body.includes('value="Sprockets CC"'), 'the form keeps what was typed');
    assert.deepEqual(named(srv, 'Sprockets CC'), []);
    assert.equal(changes(srv.server.db), writes, 'nothing written');
    assert.equal(atOf(fourth), null);

    // the pending club goes (not confirmed in time): Lena may start one again
    srv.store.removePending(pending.id, {person: LENA});
    const again = await srv.post('/new-club', lena, {...FORM, name: 'Sprockets CC'});
    assert.equal(again.status, 303, again.body);
    assert.equal(named(srv, 'Sprockets CC').length, 1);
});


test('in 20 clubs New club is refused', async t => {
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
});


test('the 4th new club from one client in a day (Register and New club together) is refused', async t => {
    const {srv, lena} = await setup(t);
    // two registrations by mail from this client: each counts once its mail goes out
    for (const [name, email] of [['Spokesmen CC', 'spokes@example.org'], ['Chainring CC', 'chain@example.org']]) {
        const res = await srv.post('/register', null, {name, person: 'Tom', email, tz: 'Europe/Berlin', riders: 'on'});
        assert.equal(res.status, 200);
    }
    await new Promise(r => setImmediate(r));
    assert.equal(srv.store.pendingCount(), 2);
    const third = await srv.post('/new-club', lena, FORM);
    assert.equal(third.status, 303, third.body);
    const fourth = await srv.post('/new-club', lena, {...FORM, name: 'Sprockets CC'});
    assert.equal(fourth.status, 429);
    assert.ok(textOf(fourth.body).includes(TODAY_FULL), textOf(fourth.body));
    assert.deepEqual(named(srv, 'Sprockets CC'), []);
    assert.equal(srv.store.startedCount(LENA), 2, 'not her own limit');
    // and a registration by mail after it starts nothing either (neutral answer)
    const byMail = await srv.post('/register', null, {name: 'Derailleur CC', person: 'Kai', email: 'kai@example.org', tz: 'Europe/Berlin', riders: 'on'});
    assert.equal(byMail.status, 200);
    await new Promise(r => setImmediate(r));
    assert.equal(srv.store.pendingCount(), 2);
    // the next day the client may start clubs again
    srv.clock.now = NOW + DAY;
    const next = await srv.post('/new-club', lena, {...FORM, name: 'Sprockets CC'});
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
