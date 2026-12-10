// Support access (user, 25 Nov 2026): a captain allows the operator in from the club settings ("Get
// help from the operator", 7 days, Stop), the operator sees the running requests on /admin and opens
// the club with "Open club": an operator cookie of its own for 1 hour, no link made, none of the
// club's tokens and not the browser's club cookie touched. In the operator view the band on top
// says so and has Leave; what changes who owns the club stays the captain's.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import {makeClub, secondClub, storeClub, LENA, serve, post, followPost, textOf, flashOf, count, CID, NOW, CLUB_FIELD, iso, assertSetCookies, element} from './manage-helpers.mjs';
import {SUPPORT_MS, OPERATOR_MS, SUPPORT_NOTE_MAX, OPERATOR_COOKIE, supportOf, cleanNote, allowSupport, stopSupport, staleSupport} from '../support.mjs';
import {CODE_SECRET} from './helpers.mjs';
import {makeAdminState} from '../admin.mjs';
import {addDevice} from '../devices.mjs';

const ADMIN = {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'};
const AUTH = 'Basic ' + Buffer.from(`${ADMIN.ADMIN_USER}:${ADMIN.ADMIN_PASS}`).toString('base64');
const DAY = 24 * 3600 * 1000;
const NOTE = 'Make live says no start time';
const OP_RE = /^__Host-pl_op=([A-Za-z0-9_-]{22}); HttpOnly; Secure; SameSite=Lax; Path=\/$/;
const OP_CLEARED = '__Host-pl_op=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';

// What the server logs while a test runs (captured: the admin lines are checked).
function captureLog(t) {
    const lines = [];
    const old = {log: console.log, warn: console.warn, error: console.error};
    for (const k of Object.keys(old)) {
        console[k] = (...a) => {
            lines.push(util.format(...a));
        };
    }
    t.after(() => Object.assign(console, old));
    return lines;
}

// An /admin request with the operator login: GET, or a form POST.
function admin(srv, p, {form = null, site = null, auth = AUTH} = {}) {
    return fetch(srv.base + p, {
        method: form ? 'POST' : 'GET', redirect: 'manual',
        headers: {
            ...(auth ? {authorization: auth} : {}), ...(site ? {'sec-fetch-site': site} : {}),
            ...(form ? {'content-type': 'application/x-www-form-urlencoded'} : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
    });
}

// The Help requests section of /admin: between its heading and the Clubs heading.
function helpSection(body) {
    const from = body.indexOf('<h2>Help requests</h2>');
    const to = body.indexOf('<h2>Clubs</h2>');
    assert.ok(from >= 0 && to > from, 'Help requests above Clubs');
    return body.slice(from, to);
}

// Kettenfett RC with a running help request (allowed now), served with the operator login.
async function setup(t, {allowedAt = NOW, note = NOTE, env = ADMIN} = {}) {
    const c = makeClub();
    if (allowedAt !== null) {
        allowSupport(c.club, note, allowedAt);
    }
    const srv = await serve(t, c, {env});
    return {srv, c};
}

// Open club on /admin: the operator cookie ('__Host-pl_op=<token>').
async function openClub(srv, cid = CID) {
    const res = await admin(srv, '/admin/open', {form: {cid}});
    assert.equal(res.status, 303, await res.text());
    assert.equal(res.headers.get('location'), '/manage');
    const set = res.headers.getSetCookie();
    assert.equal(set.length, 1, JSON.stringify(set));
    const m = OP_RE.exec(set[0]);
    assert.ok(m, set[0]);
    return `${OPERATOR_COOKIE}=${m[1]}`;
}

const tokensOf = srv => structuredClone(srv.store.get(CID).tokens);
// the club log after the fixture's own lines (its teams added)
const logWhats = srv => srv.store.getAny(CID).log.map(e => e.what).filter(w => w !== 'team-add');


// ---- the pure parts ----

test('support: allow, renew, stop and the end after 7 days (fake now)', () => {
    const {club} = makeClub();
    assert.equal(Object.hasOwn(club, 'support'), false);
    assert.equal(supportOf(club, NOW), null, 'an old row without it reads as off');
    allowSupport(club, NOTE, NOW);
    assert.deepEqual(club.support, {until: iso(NOW + 7 * DAY), note: NOTE, at: iso(NOW)});
    assert.equal(SUPPORT_MS, 7 * DAY);
    assert.deepEqual(supportOf(club, NOW), {until: NOW + 7 * DAY, note: NOTE, at: iso(NOW)});
    assert.deepEqual(club.log.at(-1), {at: iso(NOW), what: 'support-on', label: iso(NOW + 7 * DAY)});
    // allowing again while on: 7 days from now, the new note, the same run (its start `at` stays)
    const later = NOW + 2 * DAY;
    allowSupport(club, 'Sprockets cannot upload', later);
    assert.deepEqual(club.support, {until: iso(later + 7 * DAY), note: 'Sprockets cannot upload', at: iso(NOW)});
    assert.equal(club.log.filter(e => e.what === 'support-on').length, 2);
    // the end by time: on until its last millisecond, then off, with no log line
    const until = later + 7 * DAY;
    assert.notEqual(supportOf(club, until - 1), null);
    assert.equal(supportOf(club, until), null);
    const logged = club.log.length;
    assert.equal(supportOf(club, until + 1), null);
    assert.equal(club.log.length, logged);
    // Stop
    assert.equal(stopSupport(club, later + DAY), true);
    assert.equal(club.support, null);
    assert.deepEqual(club.log.at(-1), {at: iso(later + DAY), what: 'support-off'});
    assert.equal(supportOf(club, later + DAY), null);
    // Stop when it is not on changes nothing
    assert.equal(stopSupport(club, later + DAY), false);
    assert.equal(club.log.at(-1).what, 'support-off');
    assert.equal(club.log.filter(e => e.what === 'support-off').length, 1);
    // an allow after the end starts a new run: a new `at`
    allowSupport(club, NOTE, later + 2 * DAY);
    assert.equal(club.support.at, iso(later + 2 * DAY));
    // a request ended by time: Stop clears its note, without a log line (Fix round 1, Minor 1)
    const ended = later + 9 * DAY + 1;
    const lines = club.log.length;
    assert.equal(stopSupport(club, ended), false);
    assert.equal(club.support, null);
    assert.equal(club.log.length, lines);
    // staleSupport: a value left after its end (or one that is no request)
    assert.equal(staleSupport(club, ended), false);
    allowSupport(club, NOTE, NOW);
    assert.equal(staleSupport(club, NOW + 7 * DAY - 1), false);
    assert.equal(staleSupport(club, NOW + 7 * DAY), true);
    assert.equal(staleSupport({support: 'yes'}, NOW), true);
    assert.equal(staleSupport({}, NOW), false);
    // a malformed value reads as off
    for (const bad of [null, 'yes', {until: 'never', note: ''}, {note: NOTE}, []]) {
        assert.equal(supportOf({...club, support: bad}, NOW), null, JSON.stringify(bad));
    }
});


test('support: the note is one line of at most 200 characters, cleaned', () => {
    assert.equal(SUPPORT_NOTE_MAX, 200);
    assert.equal(cleanNote(''), '');
    assert.equal(cleanNote('   '), '');
    assert.equal(cleanNote(undefined), '');
    assert.equal(cleanNote('  Make live\r\n  says   no\tstart time '), NOTE);
    assert.equal(cleanNote('x'.repeat(200)), 'x'.repeat(200));
    assert.equal(cleanNote('x'.repeat(201)), null);
    assert.equal(cleanNote(` ${'x'.repeat(200)}  `), 'x'.repeat(200), 'white space around does not count');
    assert.equal(cleanNote('Make live\u0000 says no'), null);
    assert.equal(cleanNote('Make live​ says no'), null);
});


test('admin state: operator sessions end after 1 hour, by club and in the sweep', () => {
    const state = makeAdminState();
    assert.equal(OPERATOR_MS, 3600 * 1000);
    const AT = iso(NOW - DAY);
    const tok = state.operators.open(CID, AT, NOW);
    assert.match(tok, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(state.operators.get(tok, NOW), {cid: CID, at: AT, expires: NOW + OPERATOR_MS});
    assert.deepEqual(state.operators.get(tok, NOW + OPERATOR_MS - 1), {cid: CID, at: AT, expires: NOW + OPERATOR_MS});
    assert.equal(state.operators.get(tok, NOW + OPERATOR_MS), null);
    assert.equal(state.operators.get('A'.repeat(22), NOW), null);
    const other = state.operators.open('p2m8c4t1v9', AT, NOW);
    const second = state.operators.open(CID, AT, NOW + 1000);
    state.operators.endClub(CID);
    assert.equal(state.operators.get(second, NOW + 1000), null);
    assert.notEqual(state.operators.get(other, NOW), null);
    state.operators.end(other);
    assert.equal(state.operators.get(other, NOW), null);
    state.operators.open(CID, AT, NOW);
    assert.equal(state.operators.size(), 1);
    state.sweep(NOW + OPERATOR_MS);
    assert.equal(state.operators.size(), 0);
});


// ---- the captain's card ----

test('club settings: Allow the operator in, the card while on, renew and Stop, with the log', async t => {
    const {srv, c} = await setup(t, {allowedAt: null});
    const before = await (await srv.get('/manage/settings')).text();
    assert.match(before, /<h2 id="help-h">Get help from the operator<\/h2>/);
    assert.match(before, /<form class="inline-form" method="post" action="\/manage\/support"><input type="hidden" name="club" value="k7f3q9x2m4">/);
    assert.match(before, /<input type="text" name="note" maxlength="200"/);
    assert.ok(textOf(before).includes('Allow the operator in'));
    assert.ok(!before.includes('/manage/support/stop'));
    assert.ok(!textOf(before).includes('The operator may open this club'));

    const allowed = await followPost(srv, c.cookie, '/manage/support', {note: `  ${NOTE}\n`});
    assert.equal(allowed.location, '/manage/settings');
    assert.deepEqual(allowed.flash, {kind: 'ok', text: 'The operator may open this club until Thu 26 Nov.'});
    assert.deepEqual(srv.store.get(CID).support, {until: iso(NOW + 7 * DAY), note: NOTE, at: iso(NOW)});
    const on = textOf(allowed.page);
    assert.ok(on.includes('The operator may open this club until Thu 26 Nov'), on);
    assert.ok(on.includes(`Your note: ${NOTE}`));
    assert.match(allowed.page, /action="\/manage\/support\/stop"><input type="hidden" name="club" value="k7f3q9x2m4"><button class="btn secondary" type="submit">Stop<\/button>/);
    // the activity: the help allowed, with its end
    assert.ok(on.includes('Operator help allowed until Thu 26 Nov'), on);

    // renewed two days on, the note replaced
    srv.clock.now = NOW + 2 * DAY;
    const renewed = await followPost(srv, c.cookie, '/manage/support', {note: 'Sprockets cannot upload'});
    assert.deepEqual(renewed.flash, {kind: 'ok', text: 'The operator may open this club until Sat 28 Nov.'});
    assert.deepEqual(srv.store.get(CID).support, {until: iso(NOW + 9 * DAY), note: 'Sprockets cannot upload', at: iso(NOW)});
    assert.ok(textOf(renewed.page).includes('Your note: Sprockets cannot upload'));
    assert.ok(!textOf(renewed.page).includes(`Your note: ${NOTE}`));

    const stopped = await followPost(srv, c.cookie, '/manage/support/stop');
    assert.deepEqual(stopped.flash, {kind: 'ok', text: 'The operator can no longer open this club.'});
    assert.equal(srv.store.get(CID).support, null);
    assert.ok(!textOf(stopped.page).includes('The operator may open this club'));
    assert.ok(textOf(stopped.page).includes('Operator help stopped'));
    assert.deepEqual(logWhats(srv).filter(w => w.startsWith('support')), ['support-on', 'support-on', 'support-off']);

    // Stop again: nothing to stop, nothing logged
    const again = await followPost(srv, c.cookie, '/manage/support/stop');
    assert.deepEqual(again.flash, {kind: 'ok', text: 'The operator can no longer open this club.'});
    assert.equal(logWhats(srv).filter(w => w === 'support-off').length, 1);
});


test('club settings: an empty note is fine; a note too long or not one line is refused, nothing stored', async t => {
    const {srv, c} = await setup(t, {allowedAt: null});
    for (const note of ['x'.repeat(201), 'Make live\u0000 says no']) {
        const res = await post(srv, c.cookie, '/manage/support', {note});
        assert.equal(res.status, 400);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'The note must be one line of at most 200 characters.'});
        assert.equal(srv.store.get(CID).support ?? null, null);
    }
    assert.deepEqual(logWhats(srv), []);
    const long = await followPost(srv, c.cookie, '/manage/support', {note: 'x'.repeat(200)});
    assert.equal(long.flash.kind, 'ok');
    assert.equal(srv.store.get(CID).support.note, 'x'.repeat(200));
    const none = await followPost(srv, c.cookie, '/manage/support', {});
    assert.equal(none.flash.kind, 'ok');
    assert.equal(srv.store.get(CID).support.note, '');
    assert.ok(!textOf(none.page).includes('Your note:'));
});


test('club settings: after 7 days the card is off by itself', async t => {
    const {srv} = await setup(t);
    srv.clock.now = NOW + 7 * DAY;
    const body = await (await srv.get('/manage/settings')).text();
    assert.ok(!textOf(body).includes('The operator may open this club'));
    assert.ok(!body.includes('/manage/support/stop'));
    assert.match(body, /action="\/manage\/support">/);
});


test('cross-site POSTs to the help card and to Open club are refused', async t => {
    const {srv, c} = await setup(t, {allowedAt: null});
    for (const p of ['/manage/support', '/manage/support/stop']) {
        const res = await post(srv, c.cookie, p, {note: NOTE}, {headers: {'sec-fetch-site': 'cross-site'}});
        assert.equal(res.status, 403, p);
    }
    assert.equal(srv.store.get(CID).support ?? null, null);
    allowSupportIn(srv);
    const res = await admin(srv, '/admin/open', {form: {cid: CID}, site: 'cross-site'});
    assert.equal(res.status, 403);
    assert.deepEqual(res.headers.getSetCookie(), []);
    assert.deepEqual(logWhats(srv), ['support-on']);
});

// A help request allowed in the stored club (as the captain would).
function allowSupportIn(srv, cid = CID, at = srv.clock.now) {
    srv.store.change(cid, c => allowSupport(c, NOTE, at));
}


// ---- the operator page ----

test('/admin: Help requests above Clubs lists only the running requests', async t => {
    const {srv} = await setup(t, {allowedAt: null});
    const none = helpSection(await (await admin(srv, '/admin')).text());
    assert.ok(textOf(none).includes('No club has asked for help.'));
    assert.ok(!none.includes('/admin/open'));

    allowSupportIn(srv, CID, NOW - 30 * 60000);
    const spokes = secondClub();
    storeClub(srv.store, spokes);
    srv.store.change(spokes.club.id, x => allowSupport(x, 'old', NOW - 8 * DAY));   // ended by time
    const body = await (await admin(srv, '/admin')).text();
    const section = helpSection(body);
    assert.match(section, /<tr id="help-k7f3q9x2m4"><td>Kettenfett RC<\/td><td>Make live says no start time<\/td><td>2026-11-26 17:55<\/td><td><form method="post" action="\/admin\/open"><input type="hidden" name="cid" value="k7f3q9x2m4"><button type="submit">Open club<\/button><\/form><\/td><\/tr>/);
    assert.equal(count(section, '<tr id="help-'), 1);
    assert.ok(!section.includes('Spokesmen'));
    assert.ok(!textOf(section).includes('No club has asked for help.'));
    // a trashed club's request is not running
    srv.store.trash(CID);
    assert.ok(textOf(helpSection(await (await admin(srv, '/admin')).text())).includes('No club has asked for help.'));
});


test('/admin/open refuses a club without a running request: nothing set', async t => {
    const {srv} = await setup(t, {allowedAt: null});
    const spokes = secondClub();
    storeClub(srv.store, spokes);
    srv.store.change(spokes.club.id, x => allowSupport(x, 'old', NOW - 7 * DAY));
    for (const [cid, status, text] of [
        [CID, 409, 'This club has no running help request.'],
        [spokes.club.id, 409, 'This club has no running help request.'],
        ['zzzzzzzzzz', 404, 'This club no longer exists.'],
        ['', 404, 'This club no longer exists.'],
    ]) {
        const res = await admin(srv, '/admin/open', {form: {cid}});
        assert.equal(res.status, status, cid);
        assert.deepEqual(res.headers.getSetCookie(), [], cid);
        assert.ok(textOf(await res.text()).includes(text), cid);
    }
    assert.deepEqual(logWhats(srv), []);
    assert.equal(srv.server.admin.operators.size(), 0);
    // the gate first: no login, wrong method
    assert.equal((await admin(srv, '/admin/open', {form: {cid: CID}, auth: null})).status, 401);
    assert.equal((await admin(srv, '/admin/open')).status, 405);
});


test('Open club: no link, no token and no club cookie changed, an operator cookie, logged once', async t => {
    const lines = captureLog(t);
    const {srv} = await setup(t);
    const tokens = tokensOf(srv);
    const res = await admin(srv, '/admin/open', {form: {cid: CID}});
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/manage');
    const set = res.headers.getSetCookie();
    assert.equal(set.length, 1, 'only the operator cookie, never the club cookie');
    const m = OP_RE.exec(set[0]);
    assert.ok(m, set[0]);
    assert.doesNotMatch(set[0], /Max-Age|Expires/i, 'a session cookie');
    assert.deepEqual(tokensOf(srv), tokens, 'the club\'s tokens as they were');
    assert.deepEqual(logWhats(srv), ['support-on', 'operator-opened']);
    assert.equal(srv.store.getAny(CID).log.at(-1).by, null, 'M8: by the operator, by: null');
    assert.ok(Object.hasOwn(srv.store.getAny(CID).log.at(-1), 'by'));
    assert.ok(lines.includes(`paceline-server: admin: opened ${CID}`), lines.join('\n'));
    assert.ok(!lines.some(l => l.includes(m[1])), 'the token is never logged');
    // a second Open club: a second line
    await openClub(srv);
    assert.deepEqual(logWhats(srv), ['support-on', 'operator-opened', 'operator-opened']);
    assert.deepEqual(tokensOf(srv), tokens);
});


// ---- the operator view ----

test('operator view: /manage opens with the band, without the club switch and Log out', async t => {
    const {srv, c} = await setup(t);
    const op = await openClub(srv);
    const res = await srv.get('/manage', op);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(textOf(body).includes('Operator view of Kettenfett RC · until 20:25 Leave'), textOf(body).slice(0, 400));
    assert.match(body, /<form method="post" action="\/manage\/operator\/leave"><input type="hidden" name="club" value="k7f3q9x2m4"><button class="btn secondary small" type="submit">Leave<\/button><\/form>/);
    assert.ok(!body.includes('action="/manage/logout"'));
    assert.ok(!body.includes('action="/switch"'));
    assert.ok(!body.includes('action="/logout-all"'));
    assert.ok(body.includes('href="/privacy"'));
    // every captain page has it
    for (const p of ['/manage/settings', `/manage/team/${c.slugs[0]}`, `/manage/team/${c.slugs[0]}/settings`, '/manage/new-team', `/manage/upload?team=${c.slugs[0]}`, '/manage/nowhere']) {
        const page = await (await srv.get(p, op)).text();
        assert.equal(count(page, 'Operator view of Kettenfett RC'), 1, p);
        assert.ok(!page.includes('action="/manage/logout"'), p);
    }
    // the band ends with the request when that comes first
    srv.store.change(CID, x => {
        x.support.until = iso(NOW + 20 * 60000);
    });
    assert.ok(textOf(await (await srv.get('/manage', op)).text()).includes('Operator view of Kettenfett RC · until 19:45'));
});


test('operator view: the operator can do what a captain can', async t => {
    const {srv} = await setup(t);
    const op = await openClub(srv);
    const res = await post(srv, op, '/manage/club', {club: CID, name: 'Kettenfett Racing', tz: 'Europe/Berlin'});
    assert.equal(res.status, 303, res.body);
    assert.equal(srv.store.get(CID).name, 'Kettenfett Racing');
    const pair = res.headers.getSetCookie().map(x => x.split(';')[0]).find(x => x.startsWith('__Host-pl_flash='));
    const page = await (await fetch(srv.base + '/manage/settings', {headers: {cookie: `${op}; ${pair}`}})).text();
    assert.deepEqual(flashOf(page), {kind: 'ok', text: 'Saved.'});
    assert.ok(textOf(page).includes('Operator view of Kettenfett Racing'));
});


test('the operator view acts as Club: a club-only form passes the role check, the barred ones stay 403 as before', async t => {
    const {srv} = await setup(t);
    const op = await openClub(srv);
    // Add a team and Delete team are the Club role's (not the operator's barred list)
    const add = await post(srv, op, '/manage/team', {club: CID, action: 'add', name: 'Cogs', kind: 'weekly', weekday: '4', start: '19:00'});
    assert.equal(add.status, 303, add.body);
    assert.ok(Object.hasOwn(srv.store.get(CID).teams, 'cogs'));
    const del = await post(srv, op, '/manage/team', {club: CID, action: 'delete', team: 'cogs', confirm: '1'});
    assert.equal(del.status, 303, del.body);
    assert.ok(!Object.hasOwn(srv.store.get(CID).teams, 'cogs'));
    // the operator's lines name no person
    assert.deepEqual(srv.store.get(CID).log.filter(e => e.team === 'cogs').map(e => [e.what, Object.hasOwn(e, 'by')]), [['team-add', false], ['team-delete', false]]);
    // its club pages list every team, with Add a team
    const hub = await (await srv.get('/manage', op)).text();
    assert.ok(hub.includes('/manage/team/rollers') && hub.includes('/manage/team/sprockets') && hub.includes('href="/manage/new-team"'));
    // the barred ones as before: 403 with "Not in the operator view."
    const row = structuredClone(srv.store.get(CID));
    for (const [p, fields] of [['/manage/code', {action: 'on', confirm: '1'}], ['/manage/team', {action: 'push-link', team: 'rollers', confirm: '1'}]]) {
        const res = await post(srv, op, p, {club: CID, ...fields});
        assert.equal(res.status, 403, p);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'Not in the operator view.'}, p);
    }
    assert.deepEqual(srv.store.get(CID), row);
});


test('operator view: the captain\'s address, the devices, Delete club and the help card are not the operator\'s (the account\'s own on /account, Task 6)', async t => {
    const {srv, c} = await setup(t);
    // a second device of the captain's, so the captain's list has an End
    let phone;
    srv.store.changePerson(LENA, x => {
        phone = addDevice(x, {label: 'Safari on iPhone', via: 'mail'}, NOW - DAY);
    });
    const op = await openClub(srv);
    const body = await (await srv.get('/manage/settings', op)).text();
    for (const action of ['/account/email', '/account/device/end', '/account/device/end-others', '/manage/delete', '/manage/support', '/manage/support/stop']) {
        assert.ok(!body.includes(`action="${action}"`), action);
    }
    assert.ok(!body.includes('class="rows devices"') && !textOf(body).includes('This device') && !textOf(body).includes('Safari on iPhone')
        && !textOf(body).includes('Chrome on Mac') && !textOf(body).includes('End all other devices'), 'no device rows');
    // the addresses only on the People card, read only (captain accounts Task 7: the operator view
    // sees who is in the club, with their addresses)
    const people = element(body, '<section class="card" aria-labelledby="people-h">');
    assert.ok(textOf(people).includes('captain@example.org') && !people.includes('<form'), 'People, read only');
    assert.ok(!textOf(body.replace(people, '')).includes('@example.org') && !textOf(body).includes('Your e-mail'), 'no address elsewhere');
    assert.ok(!body.includes('href="/account"'), 'no way to an account');
    assert.equal(count(textOf(body), 'Not in the operator view.'), 3, 'People, the help card, Delete club');
    assert.ok(textOf(body).includes('Get help from the operator'));
    const tokens = tokensOf(srv);
    const support = srv.store.get(CID).support;
    const row = structuredClone(srv.store.get(CID));
    const lena = structuredClone(srv.store.person(LENA));
    for (const p of ['/manage/delete', '/manage/logout', '/manage/support', '/manage/support/stop']) {
        const res = await post(srv, op, p, {club: CID, email: 'new@example.org', note: 'mine now', device: phone.id});
        assert.equal(res.status, 403, p);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'Not in the operator view.'}, p);
        assert.deepEqual(res.headers.getSetCookie(), [], p);
    }
    // Your account never takes the operator cookie: its forms answer as signed out, its page goes to Sign in
    for (const p of ['/account/email', '/account/device/end', '/account/device/end-others', '/account/logout-all', '/account/delete']) {
        const res = await post(srv, op, p, {email: 'new@example.org', device: phone.id});
        assert.equal(res.status, 403, p);
        assert.ok(textOf(res.body).includes('This browser is no longer signed in.'), p);
    }
    assert.equal((await srv.get('/account', op)).headers.get('location'), '/signin');
    assert.deepEqual(tokensOf(srv), tokens);
    assert.deepEqual(srv.store.person(LENA), lena, 'Lena unchanged');
    assert.equal(lena.tokens.filter(tk => tk.kind === 'device').length, 2, 'both devices stay');
    assert.deepEqual(srv.store.get(CID), row, 'the club unchanged');
    assert.deepEqual(srv.store.get(CID).support, support);
    assert.deepEqual(logWhats(srv), ['support-on', 'operator-opened']);
    // the captain still can: the club's forms in the club settings, her own on Your account
    const captain = await (await srv.get('/manage/settings', c.cookie)).text();
    for (const action of ['/manage/delete', '/manage/support', '/manage/support/stop']) {
        assert.ok(captain.includes(`action="${action}"`), action);
    }
    assert.ok(!textOf(captain).includes('Not in the operator view.'));
    assert.ok(textOf(captain).includes('c…@example.org'));
    const account = await (await srv.get('/account', c.cookie)).text();
    for (const action of ['/account/email', '/account/device/end', '/account/device/end-others']) {
        assert.ok(account.includes(`action="${action}"`), action);
    }
});


test('operator view: ends after 1 hour; the dead cookie is cleared', async t => {
    const {srv} = await setup(t);
    const op = await openClub(srv);
    srv.clock.now = NOW + OPERATOR_MS - 1;
    assert.equal((await srv.get('/manage', op)).status, 200);
    srv.clock.now = NOW + OPERATOR_MS;
    const res = await srv.get('/manage', op);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/');
    assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
    // a POST: 403, the cookie cleared too
    const posted = await post(srv, op, '/manage/club', {club: CID, name: 'Kettenfett Racing', tz: 'Europe/Berlin'});
    assert.equal(posted.status, 403);
    assert.deepEqual(posted.headers.getSetCookie(), [OP_CLEARED]);
    assert.equal(srv.store.get(CID).name, 'Kettenfett RC');
});


test('operator view: ends when the captain stops, after the 7 days, when the club is trashed', async t => {
    await t.test('Stop', async t => {
        const {srv, c} = await setup(t);
        const op = await openClub(srv);
        await followPost(srv, c.cookie, '/manage/support/stop');
        const res = await srv.get('/manage', op);
        assert.equal(res.status, 303);
        assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
        // allowed again: the old operator cookie stays dead
        await followPost(srv, c.cookie, '/manage/support', {note: NOTE});
        assert.equal((await srv.get('/manage', op)).status, 303);
    });
    await t.test('7 days', async t => {
        const {srv} = await setup(t, {allowedAt: NOW - 7 * DAY + 30 * 60000});
        const op = await openClub(srv);
        srv.clock.now = NOW + 30 * 60000 - 1;
        assert.equal((await srv.get('/manage', op)).status, 200);
        srv.clock.now = NOW + 30 * 60000;
        const res = await srv.get('/manage', op);
        assert.equal(res.status, 303);
        assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
    });
    await t.test('trashed', async t => {
        const {srv} = await setup(t);
        const op = await openClub(srv);
        srv.store.trash(CID);
        const res = await srv.get('/manage', op);
        assert.equal(res.status, 303);
        assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
    });
});


test('operator view: never without an operator login configured', async t => {
    const {srv} = await setup(t, {env: {}});
    const tok = srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, NOW);
    const res = await srv.get('/manage', `${OPERATOR_COOKIE}=${tok}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/');
    assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
});


test('operator cookie and club cookie: a working operator cookie wins; a dead one falls back to the club cookie', async t => {
    const {srv} = await setup(t);
    const spokes = secondClub();
    storeClub(srv.store, spokes);
    const op = await openClub(srv);
    const both = await srv.get('/manage', `${spokes.cookie}; ${op}`);
    assert.equal(both.status, 200);
    const page = await both.text();
    assert.ok(textOf(page).includes('Operator view of Kettenfett RC'));
    assert.ok(page.includes(CLUB_FIELD));
    assert.deepEqual(both.headers.getSetCookie(), []);
    srv.clock.now = NOW + OPERATOR_MS;
    const dead = await srv.get('/manage', `${spokes.cookie}; ${op}`);
    assert.equal(dead.status, 200);
    const captain = await dead.text();
    assert.ok(!captain.includes('Operator view'));
    assert.ok(captain.includes('Spokesmen CC'));
    assert.ok(captain.includes('action="/manage/logout"'));
    assertSetCookies(dead, spokes.cookie, [OP_CLEARED]);
    // a malformed operator cookie is dead too
    const junk = await srv.get('/manage', `${spokes.cookie}; ${OPERATOR_COOKIE}=nope`);
    assert.equal(junk.status, 200);
    assertSetCookies(junk, spokes.cookie, [OP_CLEARED]);
});


test('Leave: clears the operator cookie and ends the session; same site only', async t => {
    const {srv} = await setup(t);
    const op = await openClub(srv);
    const cross = await post(srv, op, '/manage/operator/leave', {club: CID}, {headers: {'sec-fetch-site': 'cross-site'}});
    assert.equal(cross.status, 403);
    assert.deepEqual(cross.headers.getSetCookie(), []);
    assert.equal((await srv.get('/manage', op)).status, 200);
    assert.equal((await srv.get('/manage/operator/leave', op)).status, 405);
    const res = await post(srv, op, '/manage/operator/leave', {club: CID});
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/admin');
    assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
    assert.equal((await srv.get('/manage', op)).status, 303, 'the old cookie opens nothing any more');
    // Leave without a working cookie still clears it
    const again = await post(srv, op, '/manage/operator/leave', {club: CID});
    assert.equal(again.status, 303);
    assert.deepEqual(again.headers.getSetCookie(), [OP_CLEARED]);
});


test('a captain\'s own pages without an operator cookie: no band, the footer and the sign-in as before', async t => {
    const {srv, c} = await setup(t);
    for (const p of ['/manage', '/manage/settings', `/manage/team/${c.slugs[0]}`]) {
        const res = await srv.get(p);
        assert.equal(res.status, 200, p);
        assertSetCookies(res, c.cookie, [], p);
        const body = await res.text();
        assert.ok(!body.includes('Operator view'), p);
        assert.ok(!body.includes('/manage/operator/leave'), p);
        assert.ok(body.includes('action="/manage/logout"'), p);
    }
    const settings = await (await srv.get('/manage/settings')).text();
    assert.ok(settings.includes('<a href="/account">Your account</a>') && settings.includes('action="/manage/delete"'));
    assert.ok(!textOf(settings).includes('Not in the operator view.'));
    const account = await (await srv.get('/account')).text();
    assert.ok(account.includes('action="/account/email"') && account.includes('class="rows devices"'));
    // the captain's Log out still works
    const out = await post(srv, c.cookie, '/manage/logout', {});
    assert.equal(out.status, 303);
});


test('privacy: the club row\'s note and the operator cookie are named', async t => {
    const {srv} = await setup(t);
    const body = textOf(await (await srv.get('/privacy', null)).text());
    assert.ok(body.includes('a note for the operator'), body);
    assert.ok(body.includes('__Host-pl_op'));
});


// ---- Fix round 1 ----

test('operator view: a session belongs to its run; the request ends by time, the captain allows again, the old cookie stays dead', async t => {
    const {srv, c} = await setup(t, {allowedAt: NOW - 7 * DAY + 30 * 60000});
    const op = await openClub(srv);
    // no operator request between the end (NOW + 30 min) and the new allow
    srv.clock.now = NOW + 35 * 60000;
    await followPost(srv, c.cookie, '/manage/support', {note: 'again'});
    srv.clock.now = NOW + 40 * 60000;
    const res = await srv.get('/manage', op);
    assert.equal(res.status, 303);
    assert.deepEqual(res.headers.getSetCookie(), [OP_CLEARED]);
    // a new Open club works under the new run
    assert.equal((await srv.get('/manage', await openClub(srv))).status, 200);
});


test('operator view: a renewal while on keeps the session (the same run)', async t => {
    const {srv, c} = await setup(t);
    const op = await openClub(srv);
    srv.clock.now = NOW + 10 * 60000;
    await followPost(srv, c.cookie, '/manage/support', {note: 'more'});
    assert.equal((await srv.get('/manage', op)).status, 200);
});


test('restore from the trash clears the help request and ends the operator sessions', async t => {
    const {srv} = await setup(t);
    const op = await openClub(srv);
    srv.store.trash(CID);
    const res = await admin(srv, '/admin/restore', {form: {cid: CID}});
    assert.equal(res.status, 200);
    assert.equal(srv.store.get(CID).support, null);
    assert.equal(srv.server.admin.operators.size(), 0);
    const got = await srv.get('/manage', op);
    assert.equal(got.status, 303);
    assert.deepEqual(got.headers.getSetCookie(), [OP_CLEARED]);
    assert.ok(textOf(helpSection(await (await admin(srv, '/admin')).text())).includes('No club has asked for help.'));
});


test('an ended request\'s note goes: the store sweep clears it, without a log line', async t => {
    const {srv} = await setup(t, {allowedAt: NOW - 8 * DAY, note: 'Hanna cannot upload'});
    assert.notEqual(srv.store.get(CID).support, null);
    const lines = srv.store.get(CID).log.length;
    srv.store.sweep();
    assert.equal(srv.store.get(CID).support, null);
    assert.equal(srv.store.get(CID).log.length, lines);
    assert.ok(!(await (await srv.get('/manage/settings')).text()).includes('Hanna'));
    // a running request stays
    srv.store.change(CID, x => allowSupport(x, NOTE, NOW));
    srv.store.sweep();
    assert.equal(srv.store.get(CID).support.note, NOTE);
});


test('Stop after the end clears the note, without a log line', async t => {
    const {srv, c} = await setup(t, {allowedAt: NOW - 8 * DAY, note: 'Hanna cannot upload'});
    const stopped = await followPost(srv, c.cookie, '/manage/support/stop');
    assert.deepEqual(stopped.flash, {kind: 'ok', text: 'The operator can no longer open this club.'});
    assert.equal(srv.store.get(CID).support, null);
    assert.deepEqual(logWhats(srv), ['support-on']);
});


test('operator view: the rider code and New ZwiftGopher link are not the operator\'s', async t => {
    const {srv, c} = await setup(t, {env: {...ADMIN, CODE_SECRET, PUBLIC_URL: 'https://paceline.example.org'}});
    const op = await openClub(srv);
    const settings = await (await srv.get('/manage/settings', op)).text();
    assert.ok(!settings.includes('action="/manage/code"'));
    assert.match(settings, /<h2 id="who-h">Who gets your plans<\/h2>/);
    assert.equal(count(textOf(settings), 'Not in the operator view.'), 4, 'People, who gets the plans, the help card, Delete club (sign-in is on Your account, Task 6)');
    const team = await (await srv.get(`/manage/team/${c.slugs[0]}/settings`, op)).text();
    assert.ok(!team.includes('push-link'));
    assert.match(team, /<h2 id="push-h">[^<]+<\/h2>\s*<p class="hint">Not in the operator view.<\/p>/);
    const before = structuredClone(srv.store.get(CID));
    for (const [p, fields] of [
        ['/manage/code', {action: 'on', confirm: '1'}],
        ['/manage/code', {action: 'new', confirm: '1'}],
        ['/manage/code', {action: 'off'}],
        ['/manage/team', {action: 'push-link', team: c.slugs[0], confirm: '1'}],
    ]) {
        const res = await post(srv, op, p, {club: CID, ...fields});
        assert.equal(res.status, 403, `${p} ${fields.action}`);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'Not in the operator view.'});
    }
    assert.deepEqual(srv.store.get(CID), before);
    // the other team forms stay the operator's
    const renamed = await post(srv, op, '/manage/team', {club: CID, action: 'rename', team: c.slugs[0], name: 'Rollers Two'});
    assert.equal(renamed.status, 303, renamed.body);
    // the captain still has them
    const captain = await (await srv.get('/manage/settings', c.cookie)).text();
    assert.ok(captain.includes('action="/manage/code"'));
    assert.ok((await (await srv.get(`/manage/team/${c.slugs[0]}/settings`, c.cookie)).text()).includes('push-link'));
});


test('operator view: no Discord controls; Remove, a link start and a link return answer 403 and change nothing, even crafted', async t => {
    // a Discord without a network: every code is a made-up account other than the linked one
    const discord = {
        authorizeUrl: s => 'https://discord.test/a?state=' + s,
        identify: async () => ({id: '498765432109876543', email: null, verified: false}),
    };
    const c = makeClub();
    allowSupport(c.club, NOTE, NOW);
    c.person.discord = {id: '412345678901234567', at: iso(NOW - DAY)};
    const srv = await serve(t, c, {env: ADMIN, discord});
    const op = await openClub(srv);
    const page = await srv.get('/manage/settings', op);
    const body = await page.text();
    for (const action of ['/discord/start', '/account/discord/remove']) {
        assert.ok(!body.includes(`action="${action}"`), action);
    }
    assert.ok(!textOf(body).includes('Add Discord') && !textOf(body).includes('Discord: added'), 'no Discord line');
    assert.doesNotMatch(page.headers.get('content-security-policy'), /discord/);
    // the captain has Remove, on Your account
    const captain = await (await srv.get('/account', c.cookie)).text();
    assert.ok(captain.includes('action="/account/discord/remove"'));
    assert.ok(textOf(captain).includes('Discord: added on Wed 18 Nov'));

    const row = structuredClone(srv.store.get(CID));
    const lena = structuredClone(srv.store.person(LENA));
    // Remove with the operator cookie alone: signed out, nothing changes
    const unlink = await post(srv, op, '/account/discord/remove', {});
    assert.equal(unlink.status, 403);
    assert.ok(textOf(unlink.body).includes('This browser is no longer signed in.'));
    assert.ok(!unlink.body.includes('action="/discord/start"'));
    for (const form of [{purpose: 'link'}, {purpose: 'link', club: CID}]) {
        const start = await post(srv, op, '/discord/start', form);
        assert.equal(start.status, 403, JSON.stringify(form));
        assert.ok(textOf(start.body).includes('Not in the operator view.'));
        assert.ok(!start.headers.getSetCookie().some(l => l.startsWith('__Host-pl_dc=') && !l.includes('Max-Age=0')), 'no flow');
    }
    // a link the captain started in this browser, back with the operator cookie alone: 403
    // (captain accounts Task 10: the captain's own sign-in decides, an operator cookie beside it
    // changes nothing; the operator view alone adds no way, see the end of this test)
    const begun = await post(srv, c.cookie, '/discord/start', {purpose: 'link'});
    assert.equal(begun.status, 303);
    const state = /state=([A-Za-z0-9_-]{22})$/.exec(begun.headers.get('location'))?.[1];
    assert.ok(state);
    const back = await srv.get(`/discord/back?code=c1&state=${state}`, `${op}; __Host-pl_dc=${state}`);
    assert.equal(back.status, 403);
    assert.ok(textOf(await back.text()).includes('Not in the operator view.'));
    assert.deepEqual(srv.store.get(CID), row, 'the club unchanged');
    assert.deepEqual(srv.store.person(LENA), lena, 'Lena unchanged: her link stays');
    assert.deepEqual(logWhats(srv), ['support-on', 'operator-opened']);
    // a captain with no account linked: no Add Discord for the operator either
    srv.store.changePerson(LENA, x => {
        x.discord = null;
    });
    const unlinked = await srv.get('/manage/settings', op);
    assert.ok(!(await unlinked.text()).includes('action="/discord/start"'));
    assert.doesNotMatch(unlinked.headers.get('content-security-policy'), /discord/);
    assert.equal((await srv.get('/account', op)).headers.get('location'), '/signin');
    assert.match((await (await srv.get('/account', c.cookie)).text()), /action="\/discord\/start"/, 'the captain has it');
    // the captain's own Add Discord in a browser that also holds the operator cookie: hers, linked
    const both = await post(srv, `${op}; ${c.cookie}`, '/discord/start', {purpose: 'link'});
    assert.equal(both.status, 303);
    const bothState = /state=([A-Za-z0-9_-]{22})$/.exec(both.headers.get('location'))?.[1];
    const linked = await srv.get(`/discord/back?code=c1&state=${bothState}`, `${op}; ${c.cookie}; __Host-pl_dc=${bothState}`);
    assert.equal(linked.status, 303);
    assert.equal(linked.headers.get('location'), '/account');
    assert.equal(srv.store.person(LENA).discord.id, '498765432109876543');
    assert.deepEqual(logWhats(srv), ['support-on', 'operator-opened'], 'nothing on the club');
});
