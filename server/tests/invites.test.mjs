// People and invites (captain accounts Task 7): the People card in the club settings (each member with
// name, role and, for the Club role, address; change role, Remove; Invite as Club or as Team for
// chosen teams, mailed or as a link shown once; Open invites with Withdraw) and the invite link
// /i/<token> (a GET asks and changes nothing; signed in, Join; not signed in, Sign in by mail or with
// Discord, which come back to the question). An invite works once, for 7 days; a club has at most
// 20 people and 10 open invites and mails at most 10 invites a day; a person is in at most 20
// clubs. A club always keeps a Club person. Kettenfett RC (Rollers, Sprockets) with Lena (Club);
// Mia (mia@example.org) is the person invited.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, fakeMailer, personJson, clubJson, changes, refuseWrites} from './helpers.mjs';
import {CID, CID2, LENA, NOW, makeClub, storeClub, addPerson, textOf, element, flashOf, iso, secondClub} from './manage-helpers.mjs';
import {newPerson} from '../people.mjs';
import {newToken, randomId} from '../ids.mjs';
import {addDevice} from '../devices.mjs';
import {newClub} from '../club.mjs';
import {addMember, addInvite} from '../members.mjs';
import {DiscordError} from '../discord.mjs';
import {allowSupport, OPERATOR_COOKIE} from '../support.mjs';
import {makeMailer} from '../mailer.mjs';
import {readConfig} from '../config.mjs';

const PUBLIC_URL = 'https://ttt-beta.example.org';
const ENV = {PUBLIC_URL, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const ADMIN = {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'};
const DAY = 86400000;
const I_RE = /https:\/\/ttt-beta\.example\.org\/i\/([A-Za-z0-9_-]{22})/;
const SIGNIN_LINK_RE = /https:\/\/ttt-beta\.example\.org\/s\/([A-Za-z0-9_-]{22})/;
const CODE_RE = /on the page where you asked for the link: (\d{6})/;
const T_RE = /https:\/\/ttt-beta\.example\.org\/t\/([A-Za-z0-9_-]{22})/;
const DEAD = 'This invite is no longer valid. Ask the club for a new one.';
const LAST_CLUB = 'Give the Club role to someone first, or delete the club';
const REFUSED = {kind: 'err', text: 'Not allowed in your role'};
const ID1 = '412345678901234567';


// A Discord without a network: `answers` maps a code to what identify gives.
function fakeDiscord(answers = {}) {
    return {
        authorizeUrl: s => 'https://discord.test/a?state=' + s,
        async identify(code) {
            if (answers[code] === undefined) {
                throw new DiscordError('unknown code');
            }
            return answers[code];
        },
    };
}


// Kettenfett RC with Lena (Club, her device in the cookie) on a server with a fake mailer, and Mia,
// a person with an account (one device) who is in no club yet (none with `withMia` false);
// `mailer(clock)` makes the mailer instead of fakeMailer (a real one, for its budgets). {srv
// (get, post, follow, clock, mailer), c, lena (cookie), mia ({pid, cookie}: __Host-pl_me only)}. `post` takes the fields as an
// object or as a list of pairs (a key more than once: teams); a /manage form gets the club field of
// the cookie's __Host-pl_at unless it has its own.
async function setup(t, {discord = null, env = {}, refuse = false, before = null, withMia = true, mailer: realMailer = null} = {}) {
    const c = makeClub();
    before?.(c);
    const clock = {now: NOW};
    const mailer = realMailer?.(clock) ?? fakeMailer({refuse});
    const started = await startServer({env: {...ENV, ...env}, clock, mailer, discord});
    t.after(() => started.stop());
    storeClub(started.store, c);
    const get = (p, cookie) => fetch(started.base + p, {redirect: 'manual', headers: cookie ? {cookie} : {}});
    const post = async (p, cookie, fields = {}, {site} = {}) => {
        const pairs = Array.isArray(fields) ? fields : Object.entries(fields);
        const body = new URLSearchParams();
        const at = /__Host-pl_at=([^;]+)/.exec(cookie ?? '')?.[1];
        if (p.startsWith('/manage/') && at && !pairs.some(([k]) => k === 'club')) {
            body.append('club', at);
        }
        for (const [k, v] of pairs) {
            body.append(k, String(v));
        }
        const res = await fetch(started.base + p, {
            method: 'POST', redirect: 'manual',
            headers: {'content-type': 'application/x-www-form-urlencoded', ...(cookie ? {cookie} : {}), ...(site ? {'sec-fetch-site': site} : {})},
            body: body.toString(),
        });
        return {status: res.status, body: await res.text(), headers: res.headers};
    };
    // a 303 with a flash, followed: {location, page (body), flash}
    const follow = async (res, cookie) => {
        assert.equal(res.status, 303, res.body);
        const location = res.headers.get('location');
        const pair = res.headers.getSetCookie().map(l => l.split(';')[0]).find(l => l.startsWith('__Host-pl_flash='));
        assert.ok(pair, JSON.stringify(res.headers.getSetCookie()));
        const got = await get(location, `${cookie}; ${pair}`);
        assert.equal(got.status, 200, location);
        const page = await got.text();
        return {location, page, flash: flashOf(page)};
    };
    const srv = {...started, clock, mailer, get, post, follow};
    const mia = withMia ? newcomer(srv, {name: 'Mia', email: 'mia@example.org'}) : null;
    return {srv, c, lena: c.cookie, mia};
}


// A person with an account and one device, in no club: {pid, cookie} (__Host-pl_me only).
function newcomer(srv, {name, email, discord = null}) {
    const pid = randomId(10);
    const person = newPerson({id: pid, name, email, now: NOW - 10 * DAY, confirmed: true});
    person.discord = discord;
    const tk = newToken();
    addDevice(person, {label: 'Chrome on Mac', via: 'mail'}, NOW, tk);
    srv.store.createPerson(person);
    return {pid, cookie: `__Host-pl_me=${tk.token}`};
}


// Lena's invite by mail: 303 to the club settings with "Invite mailed to …"; the token of the mail.
async function inviteByMail(srv, cookie, {role = 'team', teams = ['rollers'], email = 'mia@example.org'} = {}) {
    const res = await srv.post('/manage/people/invite', cookie, [['role', role], ...teams.map(s => ['teams', s]), ['email', email]]);
    const {location, flash} = await srv.follow(res, cookie);
    assert.equal(location, '/manage/settings');
    assert.equal(flash.kind, 'ok', flash.text);
    const mail = srv.mailer.sent.filter(m => m.kind === 'invite').at(-1);
    const tok = I_RE.exec(mail.text)?.[1];
    assert.ok(tok, mail.text);
    return tok;
}


// Lena's invite as a link: 200 with the link page; the token on it.
async function inviteByLink(srv, cookie, {role = 'team', teams = ['rollers']} = {}) {
    const res = await srv.post('/manage/people/invite', cookie, [['role', role], ...teams.map(s => ['teams', s]), ['email', '']]);
    assert.equal(res.status, 200, res.body.slice(0, 300));
    const tok = I_RE.exec(res.body)?.[1];
    assert.ok(tok, res.body);
    return tok;
}


const peopleCard = body => element(body, '<section class="card" aria-labelledby="people-h">');
const activityOf = body => textOf(element(body, '<section class="card" aria-labelledby="act-h">') ?? '');
const settingsOf = async (srv, cookie) => {
    const res = await srv.get('/manage/settings', cookie);
    assert.equal(res.status, 200);
    return res.text();
};
const memberOf = (srv, pid, cid = CID) => srv.store.get(cid).members.find(m => m.pid === pid) ?? null;


test('Lena invites Mia as Team for Rollers by mail: one \'invite\' mail with a /i/ link, the club logs "Invite: Team (Rollers)", the open invite is listed', async t => {
    const {srv, lena} = await setup(t);
    const res = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['teams', 'rollers'], ['email', ' mia@example.org ']]);
    const {location, flash, page} = await srv.follow(res, lena);
    assert.equal(location, '/manage/settings');
    assert.deepEqual(flash, {kind: 'ok', text: 'Invite mailed to m…@example.org'});
    const mails = srv.mailer.sent;
    assert.equal(mails.length, 1);
    const [m] = mails;
    assert.deepEqual([m.kind, m.to, m.budget, m.subject], ['invite', 'mia@example.org', 'other', 'Paceline: join Kettenfett RC']);
    assert.ok(m.text.startsWith('Lena invites you to Kettenfett RC on Paceline as Team (Rollers).\n\n'), m.text);
    const tok = I_RE.exec(m.text)?.[1];
    assert.ok(tok, m.text);
    assert.ok(m.text.includes('The link works once, for 7 days.'), m.text);
    assert.ok(m.html.includes(`href="${PUBLIC_URL}/i/${tok}"`));
    // only the hash of the token is kept
    const club = srv.store.get(CID);
    assert.equal(club.invites.length, 1);
    const [inv] = club.invites;
    assert.deepEqual({role: inv.role, teams: inv.teams, by: inv.by, to: inv.to, createdAt: inv.createdAt, expiresAt: inv.expiresAt},
        {role: 'team', teams: ['rollers'], by: LENA, to: 'mia@example.org', createdAt: iso(NOW), expiresAt: iso(NOW + 7 * DAY)});
    assert.ok(!clubJson(srv.server.db, CID).includes(tok));
    assert.deepEqual(club.log.at(-1), {at: iso(NOW), what: 'invite', label: 'Team (Rollers)', by: LENA});
    assert.ok(activityOf(page).includes('Lena: Invite: Team (Rollers)'), activityOf(page));
    // Open invites: the role, the address masked, until when, Withdraw
    const card = textOf(peopleCard(page));
    assert.ok(card.includes('Open invites'), card);
    assert.ok(card.includes('Team (Rollers) · m…@example.org · until Thu 26 Nov'), card);
    assert.ok(peopleCard(page).includes(`<input type="hidden" name="invite" value="${inv.id}">`));
    assert.ok(!page.includes(tok), 'the token is in no page');
});


test('an invite without an address shows its link once; the page is no-store and the link is in no later page', async t => {
    const {srv, lena} = await setup(t);
    const res = await srv.post('/manage/people/invite', lena, [['role', 'club'], ['email', '']]);
    assert.equal(res.status, 200, res.body.slice(0, 300));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const tok = I_RE.exec(res.body)?.[1];
    assert.ok(tok, res.body);
    const link = `${PUBLIC_URL}/i/${tok}`;
    assert.ok(textOf(res.body).includes(`Invite link for Kettenfett RC as Club: ${link}`), textOf(res.body));
    // the copy button needs the script: it ships hidden
    assert.match(res.body, new RegExp(`<button type="button" class="btn primary" data-js data-copy="${link.replace(/[.]/g, '\\.')}"[^>]* hidden>Copy the link</button>`));
    assert.equal(srv.mailer.sent.length, 0);
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(NOW), what: 'invite', label: 'Club', by: LENA});
    for (const p of ['/manage/settings', '/manage', '/account']) {
        const body = await (await srv.get(p, lena)).text();
        assert.ok(!body.includes(tok), p);
    }
    const card = textOf(peopleCard(await settingsOf(srv, lena)));
    assert.ok(card.includes('Club · link · until Thu 26 Nov'), card);
});


// The Invite form in an overlay (captain accounts UI, 2 Dec 2026: nobody found it in the card): the
// People card's head has "Invite someone", a button that opens a native popover holding the form; no
// script is needed to open or close it. A refused invite and ?invite=1 draw it with data-open, which
// the script shows on load.
const sheetOf = body => element(body, '<section class="sheet" id="invite-sheet"');

test('the People card: Invite someone opens the Invite form in a popover (Close, the form, More); the card shows the people and the open invites only', async t => {
    const {srv, lena} = await setup(t);
    const body = await settingsOf(srv, lena);
    const card = peopleCard(body);
    assert.match(card, /<div class="card-head"><h2 id="people-h">People<\/h2><button class="btn secondary small" type="button" popovertarget="invite-sheet" aria-haspopup="dialog">[\s\S]*?Invite someone<\/button><\/div>/);
    const sheet = sheetOf(card);
    assert.ok(sheet, 'the popover in the card');
    assert.match(sheet, /^<section class="sheet" id="invite-sheet" popover role="dialog" aria-labelledby="invite-h" tabindex="-1">/, 'closed: no data-open');
    assert.ok(sheet.includes('<h2 id="invite-h">Invite</h2>'));
    assert.match(sheet, /<button class="btn quiet small" type="button" popovertarget="invite-sheet" popovertargetaction="hide">[\s\S]*?Close<\/button>/);
    // the form: Role (Club, Team), the teams, the address, Invite, More
    const form = element(sheet, '<form class="stack" method="post" action="/manage/people/invite">');
    assert.ok(form, sheet);
    assert.ok(form.includes('name="role" value="club"') && form.includes('name="role" value="team" checked'), 'Team by default');
    assert.ok(form.includes('name="teams" value="rollers"') && form.includes('name="teams" value="sprockets"'));
    assert.ok(form.includes('<input type="email" name="email" maxlength="254" autocomplete="off">'), form);
    assert.ok(textOf(form).includes('Invite'));
    assert.ok(sheet.includes('<details class="fold more"><summary>More<span class="sr"> about People</span></summary>'));
    // nothing of the form outside the popover; no flash in it
    assert.equal(card.replace(sheet, '').includes('/manage/people/invite'), false);
    assert.equal(sheet.includes('class="flash'), false);
    // the card itself: the people, then the open invites
    const rest = textOf(card.replace(sheet, ''));
    assert.ok(rest.includes('Lena (you)') && rest.includes('Open invites') && !rest.includes('E-mail address (optional)'), rest);
});


test('GET /manage/settings?invite=1 (the hub\'s Invite someone) draws the Invite popover open; the hub links it for the Club role', async t => {
    const {srv, lena} = await setup(t);
    const res = await srv.get('/manage/settings?invite=1', lena);
    assert.equal(res.status, 200);
    const sheet = sheetOf(await res.text());
    assert.match(sheet, /^<section class="sheet" id="invite-sheet" popover role="dialog" aria-labelledby="invite-h" tabindex="-1" data-open>/);
    assert.equal(sheet.includes('class="flash'), false, 'no message: nothing was refused');
    // any other value: closed
    assert.ok(!sheetOf(await (await srv.get('/manage/settings?invite=0', lena)).text()).includes('data-open'));
    // the hub: Invite someone beside Club settings in its head
    const hub = await (await srv.get('/manage', lena)).text();
    const head = element(hub, '<header class="clubhead">');
    assert.match(head, /<div class="clubacts two">\s*<a class="btn quiet small" href="\/manage\/settings">[\s\S]*?Club settings<\/a>\s*<a class="btn quiet small" href="\/manage\/settings\?invite=1">[\s\S]*?Invite someone<\/a>/, head);
});


test('a refused invite draws the club settings with the Invite popover open, the message in it and the fields as posted', async t => {
    const {srv, lena} = await setup(t);
    // a bad address, Team for Sprockets
    const bad = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['teams', 'sprockets'], ['email', 'not an address']]);
    assert.equal(bad.status, 400);
    assert.deepEqual(flashOf(bad.body), {kind: 'err', text: 'Enter a valid e-mail address, or leave it empty for a link.'}, 'the page\'s flash (without the script)');
    const sheet = sheetOf(bad.body);
    assert.ok(sheet.includes(' data-open>'), sheet.slice(0, 200));
    assert.ok(textOf(element(sheet, '<div class="flash err">')).includes('Enter a valid e-mail address'), 'the message in the popover');
    assert.ok(sheet.includes('name="role" value="team" checked') && sheet.includes('name="teams" value="sprockets" checked') && !sheet.includes('name="teams" value="rollers" checked'));
    assert.ok(sheet.includes('name="email" maxlength="254" autocomplete="off" value="not an address"'), sheet);
    // the Team role without a team: the grant is refused, the same way
    const none = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['email', '']]);
    assert.equal(none.status, 400, none.body.slice(0, 200));
    assert.ok(sheetOf(none.body).includes(' data-open>'));
    assert.equal(srv.store.get(CID).invites.length, 0, 'nothing kept');
    // a refusal of another form of the page leaves it closed
    const other = await srv.post('/manage/club', lena, {name: '', tz: 'Europe/Berlin', unit: 'wkg'});
    assert.equal(other.status, 400, other.body.slice(0, 200));
    assert.ok(!sheetOf(other.body).includes('data-open'), 'closed');
});


test('GET /i/<token> changes nothing (no row, no cookie); signed in it asks "Join Kettenfett RC as Team for Rollers?"', async t => {
    const {srv, lena, mia} = await setup(t);
    const tok = await inviteByMail(srv, lena);
    const before = changes(srv.server.db);
    const anon = await srv.get(`/i/${tok}`);
    const body = await anon.text();
    assert.equal(anon.status, 200);
    assert.deepEqual(anon.headers.getSetCookie(), []);
    assert.ok(!/<script\b/i.test(body));
    const text = textOf(body);
    assert.ok(text.includes('Join Kettenfett RC as Team for Rollers?'), text);
    // not signed in: Sign in by mail, carrying the invite
    assert.match(body, new RegExp(`<form class="stack" method="post" action="/signin"><input type="hidden" name="invite" value="${tok}">`));
    assert.ok(!body.includes(`action="/i/${tok}"`), 'no Join without a sign-in');
    const signed = await srv.get(`/i/${tok}`, mia.cookie);
    const ask = await signed.text();
    assert.equal(signed.status, 200);
    assert.deepEqual(signed.headers.getSetCookie(), []);
    assert.ok(textOf(ask).includes('Join Kettenfett RC as Team for Rollers?'), textOf(ask));
    assert.match(ask, new RegExp(`<form method="post" action="/i/${tok}"><button class="btn primary block" type="submit">Join</button></form>`));
    assert.ok(!ask.includes('action="/signin"'));
    assert.equal(changes(srv.server.db), before, 'no row written');
    assert.equal(srv.store.get(CID).invites.length, 1);
    // a Club invite asks for the Club role; two teams are named both
    const club = await inviteByLink(srv, lena, {role: 'club'});
    assert.ok(textOf(await (await srv.get(`/i/${club}`, mia.cookie)).text()).includes('Join Kettenfett RC as Club?'));
    const two = await inviteByLink(srv, lena, {teams: ['rollers', 'sprockets']});
    assert.ok(textOf(await (await srv.get(`/i/${two}`, mia.cookie)).text()).includes('Join Kettenfett RC as Team for Rollers and Sprockets?'));
    // no live invite: 404 with why
    for (const p of ['/i/AbCdEfGhIjKlMnOpQrStUv', '/i/short', '/i/']) {
        const res = await srv.get(p, mia.cookie);
        assert.equal(res.status, 404, p);
        assert.ok(textOf(await res.text()).includes(DEAD), p);
    }
});


test('POST /i/<token> by a signed-in Mia: she joins as Team (Rollers), the log reads "Mia: Joined as Team (Rollers)", __Host-pl_at is the club; the link then is "This invite is no longer valid. Ask the club for a new one."', async t => {
    const {srv, lena, mia} = await setup(t);
    const tok = await inviteByMail(srv, lena);
    const before = personJson(srv.server.db, mia.pid);
    const res = await srv.post(`/i/${tok}`, mia.cookie);
    assert.equal(res.status, 303, res.body);
    assert.equal(res.headers.get('location'), '/manage');
    assert.ok(res.headers.getSetCookie().includes(`__Host-pl_at=${CID}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`), JSON.stringify(res.headers.getSetCookie()));
    assert.deepEqual(memberOf(srv, mia.pid), {pid: mia.pid, role: 'team', teams: ['rollers'], at: iso(NOW)});
    assert.deepEqual(srv.store.get(CID).invites, []);
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(NOW), what: 'joined', label: 'Team (Rollers)', by: mia.pid});
    assert.equal(personJson(srv.server.db, mia.pid), before, 'one row: the person is unchanged');
    // her hub: Rollers only, with the flash
    const hub = await srv.follow(res, `${mia.cookie}; __Host-pl_at=${CID}`);
    assert.deepEqual(hub.flash, {kind: 'ok', text: 'You joined Kettenfett RC as Team (Rollers).'});
    assert.ok(hub.page.includes('href="/manage/team/rollers"') && !hub.page.includes('/manage/team/sprockets'));
    assert.ok(activityOf(await settingsOf(srv, lena)).includes('Mia: Joined as Team (Rollers)'));
    // used: dead
    for (const r of [await srv.get(`/i/${tok}`, mia.cookie), await srv.post(`/i/${tok}`, mia.cookie)]) {
        assert.equal(r.status, 404);
        assert.ok(textOf(typeof r.body === 'string' ? r.body : await r.text()).includes(DEAD));
    }
    // cross-site: refused
    const other = await inviteByLink(srv, lena);
    const kai = newcomer(srv, {name: 'Kai', email: 'kai@example.org'});
    assert.equal((await srv.post(`/i/${other}`, kai.cookie, {}, {site: 'cross-site'})).status, 403);
    assert.equal(memberOf(srv, kai.pid), null);
    // not signed in: the page with the ways to sign in, nothing changes
    const anon = await srv.post(`/i/${other}`, null);
    assert.equal(anon.status, 403);
    assert.ok(anon.body.includes('action="/signin"'));
    assert.equal(srv.store.get(CID).invites.length, 1);
});


test('expired after 7 days; withdrawn; already a member: "You are already in Kettenfett RC."', async t => {
    const {srv, lena, mia} = await setup(t);
    const tok = await inviteByMail(srv, lena);
    // live to its last millisecond (members.mjs: expiresAt is the last moment it works)
    srv.clock.now = NOW + 7 * DAY;
    assert.equal((await srv.get(`/i/${tok}`, mia.cookie)).status, 200);
    srv.clock.now = NOW + 7 * DAY + 1;
    for (const r of [await srv.get(`/i/${tok}`, mia.cookie), await srv.post(`/i/${tok}`, mia.cookie)]) {
        assert.equal(r.status, 404);
        assert.ok(textOf(typeof r.body === 'string' ? r.body : await r.text()).includes(DEAD));
    }
    assert.equal(memberOf(srv, mia.pid), null);
    // withdrawn (a day later: the expired one stays out of everything)
    const later = NOW + 8 * DAY;
    srv.clock.now = later;
    const second = await inviteByLink(srv, lena, {role: 'club'});
    const id = srv.store.get(CID).invites.find(i => i.role === 'club').id;
    const res = await srv.post('/manage/people/withdraw', lena, {invite: id});
    const {flash, page} = await srv.follow(res, lena);
    assert.deepEqual(flash, {kind: 'ok', text: 'Invite withdrawn: Club'});
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(later), what: 'invite-withdrawn', label: 'Club', by: LENA});
    assert.ok(activityOf(page).includes('Lena: Invite withdrawn: Club'));
    assert.equal((await srv.get(`/i/${second}`, mia.cookie)).status, 404);
    assert.equal((await srv.post(`/i/${second}`, mia.cookie)).status, 404);
    // withdrawn again (a page left open): nothing to do, 409
    const again = await srv.post('/manage/people/withdraw', lena, {invite: id});
    assert.equal(again.status, 409);
    assert.equal(flashOf(again.body).text, 'This invite is no longer open. Nothing was changed.');
    // already a member: the page says so, a Join changes nothing and the invite stays
    const third = await inviteByLink(srv, lena);
    const own = await srv.get(`/i/${third}`, lena);
    assert.equal(own.status, 200);
    const ownText = textOf(await own.text());
    assert.ok(ownText.includes('You are already in Kettenfett RC.'), ownText);
    assert.ok(!ownText.includes('Join Kettenfett RC'));
    const joined = await srv.post(`/i/${third}`, lena);
    assert.equal(joined.status, 409);
    assert.ok(textOf(joined.body).includes('You are already in Kettenfett RC.'));
    assert.equal(srv.store.get(CID).invites.filter(i => Date.parse(i.expiresAt) >= later).length, 1, 'the third stays');
    assert.deepEqual(srv.store.get(CID).members.map(m => m.pid), [LENA]);
});


test('Fix 1: a Club invite opened by a Team member of the club makes her Club (one write: role, invite used, "Mia: Role changed: Mia is now Club"); a Team invite to a Team member and a Club invite to a Club member stay "You are already in Kettenfett RC."', async t => {
    const {srv, lena, mia} = await setup(t);
    // Mia joins as Team (Rollers)
    const first = await inviteByMail(srv, lena);
    assert.equal((await srv.post(`/i/${first}`, mia.cookie)).status, 303);
    const miaAt = `${mia.cookie}; __Host-pl_at=${CID}`;

    // a Team invite to the Team member: refused, the invite stays, she stays Team
    const team = await inviteByLink(srv, lena, {teams: ['sprockets']});
    const teamPage = await srv.get(`/i/${team}`, mia.cookie);
    assert.equal(teamPage.status, 200);
    assert.ok(textOf(await teamPage.text()).includes('You are already in Kettenfett RC.'));
    const teamJoin = await srv.post(`/i/${team}`, mia.cookie);
    assert.equal(teamJoin.status, 409);
    assert.ok(textOf(teamJoin.body).includes('You are already in Kettenfett RC.'));
    assert.deepEqual(memberOf(srv, mia.pid), {pid: mia.pid, role: 'team', teams: ['rollers'], at: iso(NOW)});
    assert.equal(srv.store.get(CID).invites.length, 1, 'the Team invite stays');

    // a captain's Club invite: the Team member is asked "Join Kettenfett RC as Club?" and becomes Club
    const club = await inviteByLink(srv, lena, {role: 'club', teams: []});
    const ask = await srv.get(`/i/${club}`, mia.cookie);
    assert.equal(ask.status, 200);
    const askText = textOf(await ask.text());
    assert.ok(askText.includes('Join Kettenfett RC as Club?') && !askText.includes('You are already in'), askText);
    const before = clubJson(srv.server.db, CID);
    const miaRow = personJson(srv.server.db, mia.pid);
    const res = await srv.post(`/i/${club}`, mia.cookie);
    assert.equal(res.status, 303, res.body);
    assert.equal(res.headers.get('location'), '/manage');
    assert.deepEqual(memberOf(srv, mia.pid), {pid: mia.pid, role: 'club', teams: [], at: iso(NOW)});
    assert.deepEqual(srv.store.get(CID).invites.map(i => i.role), ['team'], 'the Club invite is used, the Team one stays');
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(NOW), what: 'role', label: 'Club', by: mia.pid, whom: mia.pid});
    assert.notEqual(clubJson(srv.server.db, CID), before);
    assert.equal(personJson(srv.server.db, mia.pid), miaRow, 'one row: the person is unchanged');
    const hub = await srv.follow(res, miaAt);
    assert.deepEqual(hub.flash, {kind: 'ok', text: 'You are Club in Kettenfett RC now.'});
    assert.ok(activityOf(await settingsOf(srv, lena)).includes('Mia: Role changed: Mia is now Club'));
    // used: dead
    assert.equal((await srv.post(`/i/${club}`, mia.cookie)).status, 404);

    // a Club invite to a Club member: refused, the invite stays
    const again = await inviteByLink(srv, lena, {role: 'club', teams: []});
    const refused = await srv.post(`/i/${again}`, mia.cookie);
    assert.equal(refused.status, 409);
    assert.ok(textOf(refused.body).includes('You are already in Kettenfett RC.'));
    assert.equal(srv.store.get(CID).invites.length, 2);
    assert.deepEqual(memberOf(srv, mia.pid).role, 'club');
});


test('not signed in: Sign in by mail from the invite page lands back on the question (link and code); by Discord the same', async t => {
    const discord = fakeDiscord({c1: {id: ID1, email: null, verified: false}});
    const {srv, lena, mia} = await setup(t, {discord});
    srv.store.changePerson(mia.pid, p => {
        p.discord = {id: ID1, at: iso(NOW - DAY)};
    });
    const tok = await inviteByMail(srv, lena);
    const page = await srv.get(`/i/${tok}`);
    const body = await page.text();
    // I4: the Discord button posts to /discord/start, which goes on to discord.com
    assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/);
    assert.match(body, new RegExp(`<form method="post" action="/discord/start"><input type="hidden" name="purpose" value="continue"><input type="hidden" name="invite" value="${tok}"><button[^>]*type="submit"><svg class="d" .*?</svg><span>Continue with Discord</span></button></form>`));
    const settle = () => new Promise(r => setImmediate(r));
    const ask = async (invite = tok) => {
        const res = await srv.post('/signin', null, {email: 'mia@example.org', invite});
        assert.equal(res.status, 200);
        const pair = res.headers.getSetCookie().find(l => l.startsWith('__Host-pl_ask=')).split(';')[0];
        await settle();
        const m = srv.mailer.sent.at(-1);
        assert.deepEqual([m.kind, m.to], ['sign-in', 'mia@example.org']);
        return {pair, code: CODE_RE.exec(m.text)[1], link: SIGNIN_LINK_RE.exec(m.text)[1]};
    };
    const back = async res => {
        assert.equal(res.status, 303, res.body);
        assert.equal(res.headers.get('location'), `/i/${tok}`);
        const me = res.headers.getSetCookie().find(l => l.startsWith('__Host-pl_me=')).split(';')[0];
        const q = await srv.get(`/i/${tok}`, me);
        const text = textOf(await q.text());
        assert.ok(text.includes('Join Kettenfett RC as Team for Rollers?') && text.includes('Join'), text);
    };
    // by the code
    const one = await ask();
    await back(await srv.post('/signin/code', one.pair, {code: one.code}));
    // by the link
    const two = await ask();
    await back(await srv.post(`/s/${two.link}`, null));
    // with Discord
    const start = await srv.post('/discord/start', null, {purpose: 'signin', invite: tok});
    assert.equal(start.status, 303);
    const state = /state=([A-Za-z0-9_-]{22})$/.exec(start.headers.get('location'))[1];
    const returned = await srv.get(`/discord/back?code=c1&state=${state}`, `__Host-pl_dc=${state}`);
    await back({status: returned.status, body: await returned.text(), headers: returned.headers});
    // an invite field that is no token: the sign-in goes to /manage as before
    const odd = await ask('../manage/delete');
    const res = await srv.post('/signin/code', odd.pair, {code: odd.code});
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/manage');
    // nothing joined by signing in
    assert.equal(memberOf(srv, mia.pid), null);
    assert.equal(srv.store.get(CID).invites.length, 1);
});


test('Review Focus 2: a Join the club refuses (20 members) leaves the invite usable and the person unchanged', async t => {
    const {srv, lena, mia} = await setup(t);
    const tok = await inviteByLink(srv, lena);
    for (let i = 0; i < 19; i++) {
        addPerson(srv, {name: `Rider ${i}`, email: `rider${i}@example.org`, teams: ['sprockets']});
    }
    assert.equal(srv.store.get(CID).members.length, 20);
    const club = clubJson(srv.server.db, CID);
    const person = personJson(srv.server.db, mia.pid);
    const full = await srv.post(`/i/${tok}`, mia.cookie);
    assert.equal(full.status, 409);
    assert.ok(textOf(full.body).includes('A club has at most 20 people.'), textOf(full.body));
    assert.deepEqual(full.headers.getSetCookie(), []);
    assert.equal(clubJson(srv.server.db, CID), club);
    assert.equal(personJson(srv.server.db, mia.pid), person);
    // a write SQLite refuses: an error, and nothing changes in memory either
    const last = srv.store.get(CID).members.at(-1).pid;
    srv.store.change(CID, c => {
        c.members = c.members.filter(m => m.pid !== last);
    });
    const back = refuseWrites(srv.server.db, 'clubs');
    const error = console.error;
    console.error = () => {};
    try {
        const failed = await srv.post(`/i/${tok}`, mia.cookie);
        assert.equal(failed.status, 500);
    } finally {
        console.error = error;
        back();
    }
    assert.equal(memberOf(srv, mia.pid), null);
    assert.equal(srv.store.get(CID).invites.length, 1);
    // in 20 clubs: refused, the invite stays
    for (let i = 0; i < 20; i++) {
        const other = newClub({id: randomId(10), name: `Club ${i}`, tz: 'Europe/Berlin', now: NOW, startedBy: LENA});
        other.status = 'active';
        other.confirmedAt = iso(NOW);
        addMember(other, mia.pid, {role: 'club'}, NOW);
        srv.store.changeTogether({club: other}, () => {});
    }
    const many = await srv.post(`/i/${tok}`, mia.cookie);
    assert.equal(many.status, 409);
    assert.ok(textOf(many.body).includes('You are in 20 clubs, the most there can be.'), textOf(many.body));
    assert.equal(srv.store.get(CID).invites.length, 1);
    // room again: the same invite works
    const lastClub = srv.store.clubsOf(mia.pid)[0].cid;
    srv.store.change(lastClub, c => {
        c.members = [];
    });
    assert.equal((await srv.post(`/i/${tok}`, mia.cookie)).status, 303);
    assert.equal(memberOf(srv, mia.pid).role, 'team');
});


test('11 open invites: the 11th is refused; the 11th invite mailed in a day (withdrawing between) is refused and not kept', async t => {
    const {srv, lena} = await setup(t);
    for (let i = 0; i < 10; i++) {
        await inviteByLink(srv, lena);
    }
    const eleventh = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['teams', 'rollers'], ['email', '']]);
    assert.equal(eleventh.status, 400);
    assert.deepEqual(flashOf(eleventh.body), {kind: 'err', text: 'A club has at most 10 open invites.'});
    assert.equal(srv.store.get(CID).invites.length, 10);
    // an expired one makes room
    srv.clock.now = NOW + 7 * DAY + 1;
    await inviteByLink(srv, lena);
    srv.store.change(CID, c => {
        c.invites = [];
    });
    // mailed: 10 a day per club, counted when the mail is queued
    const withdrawAll = () => srv.store.change(CID, c => {
        c.invites = [];
    });
    for (let i = 0; i < 10; i++) {
        await inviteByMail(srv, lena, {email: `rider${i}@example.org`});
        withdrawAll();
    }
    const logged = srv.store.get(CID).log.length;
    const over = await srv.post('/manage/people/invite', lena, [['role', 'club'], ['email', 'kai@example.org']]);
    assert.equal(over.status, 429);
    assert.deepEqual(flashOf(over.body), {kind: 'err', text: 'Kettenfett RC has mailed 10 invites today, the most for a day. Make an invite with a link instead, or try again tomorrow.'});
    assert.equal(srv.mailer.sent.filter(m => m.kind === 'invite').length, 10);
    assert.deepEqual(srv.store.get(CID).invites, []);
    assert.equal(srv.store.get(CID).log.length, logged);
    // a link still works, and the next day the mail again
    await inviteByLink(srv, lena);
    srv.clock.now += DAY;
    await inviteByMail(srv, lena, {email: 'kai@example.org'});
});


// Two older activity lines nobody's name is on: one from before accounts (no `by`), one of the
// operator's (`by: null`). A refused mail's take-back must leave them as they were.
const OLD_LINES = ({club: c}) => {
    c.log.push({at: iso(NOW - DAY), what: 'team-add', team: 'gears', label: 'Gears'});
    c.log.push({at: iso(NOW - DAY), what: 'operator-opened', by: null});
};
const storedLog = srv => JSON.parse(clubJson(srv.server.db, CID)).log;


test('a refused invite mail (mailer refuses) leaves no open invite and no "Invite:" log line; the settings say the mail failed, the Invite overlay open again', async t => {
    const {srv, lena} = await setup(t, {refuse: true, before: OLD_LINES});
    const logBefore = storedLog(srv);
    assert.ok(logBefore.some(e => e.what === 'team-add' && e.label === 'Gears' && !('by' in e)));
    assert.ok(logBefore.some(e => e.what === 'operator-opened' && e.by === null));
    const res = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['teams', 'rollers'], ['email', 'mia@example.org']]);
    // (fix round, 2 Dec 2026: answered as every other refusal, no 303 that would close the overlay)
    assert.equal(res.status, 503);
    const page = res.body;
    const failed = 'The invite mail could not be sent, so no invite was made. Try again later, or make an invite with a link.';
    assert.deepEqual(flashOf(page), {kind: 'err', text: failed});
    const sheet = element(page, '<section class="sheet" id="invite-sheet"');
    assert.ok(sheet.includes(' data-open>') && textOf(element(sheet, '<div class="flash err">')).includes('could not be sent'), sheet.slice(0, 300));
    assert.ok(sheet.includes('name="teams" value="rollers" checked') && sheet.includes('value="mia@example.org"'), 'the typed values');
    assert.deepEqual(srv.store.get(CID).invites, []);
    // the stored log is the one from before, entry by entry: no line got Lena's name
    assert.deepEqual(storedLog(srv), logBefore);
    assert.deepEqual(srv.store.get(CID).log, logBefore);
    assert.ok(!activityOf(page).includes('Lena: Operator'), activityOf(page));
    assert.ok(!activityOf(page).includes('Invite:'));
    assert.ok(textOf(peopleCard(page)).includes('No open invites.'));
    // a refused mail counts nothing: ten more go out once the mailer takes them
    srv.mailer.refuse = false;
    for (let i = 0; i < 10; i++) {
        await inviteByMail(srv, lena, {email: `rider${i}@example.org`});
        srv.store.change(CID, c => {
            c.invites = [];
        });
    }
});


test('a refused Delete club mail stores no confirm token and leaves every older log line as it was', async t => {
    const {srv, lena} = await setup(t, {refuse: true, before: OLD_LINES});
    const logBefore = storedLog(srv);
    const tokensBefore = JSON.parse(clubJson(srv.server.db, CID)).tokens;
    const res = await srv.post('/manage/delete', lena);
    const {flash} = await srv.follow(res, lena);
    assert.equal(flash.kind, 'err');
    assert.deepEqual(storedLog(srv), logBefore);
    assert.deepEqual(srv.store.get(CID).log, logBefore);
    assert.deepEqual(JSON.parse(clubJson(srv.server.db, CID)).tokens, tokensBefore);
});


test('an address that is no address, a Team invite without a team, a role that is none: refused, nothing kept', async t => {
    const {srv, lena} = await setup(t);
    const before = clubJson(srv.server.db, CID);
    for (const [fields, text] of [
        [[['role', 'team'], ['teams', 'rollers'], ['email', 'not an address']], 'Enter a valid e-mail address, or leave it empty for a link.'],
        [[['role', 'team'], ['email', '']], 'Pick at least one team for the Team role.'],
        [[['role', 'team'], ['teams', 'cogs'], ['email', '']], 'Pick at least one team for the Team role.'],
        [[['role', 'boss'], ['email', '']], 'Choose the Club or the Team role.'],
    ]) {
        const res = await srv.post('/manage/people/invite', lena, fields);
        assert.equal(res.status, 400, JSON.stringify(fields));
        assert.deepEqual(flashOf(res.body), {kind: 'err', text}, JSON.stringify(fields));
    }
    assert.equal(clubJson(srv.server.db, CID), before);
    assert.equal(srv.mailer.sent.length, 0);
});


test('role change and Remove: Mia becomes Club, then Team again; Remove takes her out at the next request (Review Focus 1: her open page\'s POST gets 403)', async t => {
    const {srv, lena} = await setup(t);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', teams: ['rollers']});
    const club = await srv.follow(await srv.post('/manage/people/role', lena, {person: mia.pid, role: 'club'}), lena);
    assert.deepEqual(club.flash, {kind: 'ok', text: 'Mia is now Club.'});
    assert.deepEqual(memberOf(srv, mia.pid), {pid: mia.pid, role: 'club', teams: [], at: iso(NOW)});
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(NOW), what: 'role', whom: mia.pid, label: 'Club', by: LENA});
    assert.ok(activityOf(club.page).includes('Lena: Role changed: Mia is now Club'), activityOf(club.page));
    const team = await srv.follow(await srv.post('/manage/people/role', lena, [['person', mia.pid], ['role', 'team'], ['teams', 'sprockets'], ['teams', 'rollers']]), lena);
    assert.deepEqual(team.flash, {kind: 'ok', text: 'Mia is now Team (Rollers, Sprockets).'});
    assert.deepEqual(memberOf(srv, mia.pid).teams, ['rollers', 'sprockets']);
    assert.ok(activityOf(team.page).includes('Lena: Role changed: Mia is now Team (Rollers, Sprockets)'));
    // Team without a team: refused
    const none = await srv.post('/manage/people/role', lena, {person: mia.pid, role: 'team'});
    assert.equal(none.status, 400);
    assert.equal(flashOf(none.body).text, 'Pick at least one team for the Team role.');

    // Mia's page, drawn before she is removed
    const open = await srv.get('/manage/team/rollers/settings', mia.cookie);
    assert.equal(open.status, 200);
    // Remove asks first without confirm=1, and changes nothing
    const asked = await srv.post('/manage/people/remove', lena, {person: mia.pid});
    assert.equal(asked.status, 200);
    assert.ok(textOf(asked.body).includes('Remove Mia from Kettenfett RC?'), textOf(asked.body));
    assert.notEqual(memberOf(srv, mia.pid), null);
    const removed = await srv.follow(await srv.post('/manage/people/remove', lena, {person: mia.pid, confirm: '1'}), lena);
    assert.deepEqual(removed.flash, {kind: 'ok', text: 'Mia is no longer in Kettenfett RC.'});
    assert.equal(memberOf(srv, mia.pid), null);
    assert.deepEqual(srv.store.get(CID).log.at(-1), {at: iso(NOW), what: 'removed', whom: mia.pid, by: LENA});
    assert.ok(activityOf(removed.page).includes('Lena: Removed: Mia'));
    // in no club now: used and idle from now (the sweep's clock), in the same write
    const p = srv.store.person(mia.pid);
    assert.deepEqual([p.usedAt, p.idleFrom], [iso(NOW), iso(NOW)]);
    assert.equal(JSON.parse(personJson(srv.server.db, mia.pid)).idleFrom, iso(NOW));
    // her open page: 403, nothing changes; her GET lands on the start page, never a 500
    const before = clubJson(srv.server.db, CID);
    const late = await srv.post('/manage/team', mia.cookie, {action: 'rename', team: 'rollers', name: 'Mia Express'});
    assert.equal(late.status, 403);
    assert.equal(clubJson(srv.server.db, CID), before);
    const hub = await srv.get('/manage', mia.cookie);
    assert.equal(hub.status, 303);
    assert.equal(hub.headers.get('location'), '/');
    // removed again (a page left open): 409, nothing changes
    const again = await srv.post('/manage/people/remove', lena, {person: mia.pid, confirm: '1'});
    assert.equal(again.status, 409);
    assert.equal(flashOf(again.body).text, 'This person is no longer in the club. Nothing was changed.');
    assert.equal(clubJson(srv.server.db, CID), before);
});


test('Remove of a person in another club too: usedAt now, idleFrom stays', async t => {
    const {srv, lena} = await setup(t);
    const kai = addPerson(srv, {name: 'Kai', email: 'kai@example.org', teams: ['rollers']});
    const spokes = secondClub();
    storeClub(srv.store, spokes);
    srv.store.change(CID2, c => {
        addMember(c, kai.pid, {role: 'club'}, NOW);
    });
    srv.clock.now = NOW + DAY;
    await srv.follow(await srv.post('/manage/people/remove', lena, {person: kai.pid, confirm: '1'}), lena);
    const p = srv.store.person(kai.pid);
    assert.deepEqual([p.usedAt, p.idleFrom], [iso(NOW + DAY), null]);
    assert.deepEqual(srv.store.clubsOf(kai.pid).map(x => x.cid), [CID2]);
});


test('Review Focus 5: Lena and Mia both Club; Lena demotes Mia, then Mia\'s page (drawn while both were Club) demoting Lena is refused; the last Club person cannot demote or remove herself: "Give the Club role to someone first, or delete the club"', async t => {
    const {srv, lena} = await setup(t);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', role: 'club'});
    // both pages drawn while both are Club: each has the other's forms
    const lenaPage = peopleCard(await settingsOf(srv, lena));
    const miaPage = peopleCard(await settingsOf(srv, mia.cookie));
    assert.ok(lenaPage.includes(`name="person" value="${mia.pid}"`));
    assert.ok(miaPage.includes(`name="person" value="${LENA}"`));
    await srv.follow(await srv.post('/manage/people/role', lena, [['person', mia.pid], ['role', 'team'], ['teams', 'rollers']]), lena);
    const before = clubJson(srv.server.db, CID);
    for (const [p, fields] of [
        ['/manage/people/role', [['person', LENA], ['role', 'team'], ['teams', 'rollers']]],
        ['/manage/people/remove', [['person', LENA], ['confirm', '1']]],
    ]) {
        const res = await srv.post(p, mia.cookie, fields);
        assert.equal(res.status, 403, p);
        assert.deepEqual(flashOf(res.body), REFUSED, p);
    }
    assert.equal(clubJson(srv.server.db, CID), before);
    assert.equal(memberOf(srv, LENA).role, 'club');
    // Lena, the last Club person, from her page drawn while Mia was Club: refused in the write
    for (const [p, fields] of [
        ['/manage/people/role', [['person', LENA], ['role', 'team'], ['teams', 'rollers']]],
        ['/manage/people/remove', [['person', LENA], ['confirm', '1']]],
    ]) {
        const res = await srv.post(p, lena, fields);
        assert.equal(res.status, 409, p);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: LAST_CLUB}, p);
    }
    assert.equal(clubJson(srv.server.db, CID), before);
    // and her page now has no role form or Remove on her own row (the last Club person's)
    const now = peopleCard(await settingsOf(srv, lena));
    assert.ok(!now.includes(`name="person" value="${LENA}"`));
    assert.ok(now.includes(`name="person" value="${mia.pid}"`));
});


// Lena presses Delete club while Mia is Club too: the confirmation link mailed to her (its token).
async function lenaDeleteLink(srv, lena) {
    assert.equal((await srv.post('/manage/delete', lena)).status, 303);
    const mail = srv.mailer.sent.filter(m => m.kind === 'confirm-delete' && m.to === 'captain@example.org').at(-1);
    return T_RE.exec(mail.text)[1];
}

// The delete link `tok` is dead: GET and POST /t/ answer 404 "This link is not valid." and the club
// stays active.
async function deadLink(srv, tok) {
    const get = await srv.get(`/t/${tok}`);
    assert.equal(get.status, 404);
    assert.ok(textOf(await get.text()).includes('This link is not valid.'));
    const res = await srv.post(`/t/${tok}`, null);
    assert.equal(res.status, 404, res.body.slice(0, 200));
    assert.ok(textOf(res.body).includes('This link is not valid.'));
    assert.equal(srv.store.get(CID)?.status, 'active');
}

const deleteLinksOf = (srv, pid) => srv.store.get(CID).tokens.filter(x => x?.kind === 'confirm' && x.action === 'delete' && x.by === pid);


test('I1: Lena\'s delete link dies when Mia demotes her to Team, and stays dead after Mia gives her the Club role back; the club stays', async t => {
    const {srv, lena} = await setup(t);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', role: 'club'});
    const tok = await lenaDeleteLink(srv, lena);
    // Mia's own demotion (Lena demotes her back later) leaves Lena's link alone
    assert.equal(deleteLinksOf(srv, LENA).length, 1);
    await srv.follow(await srv.post('/manage/people/role', mia.cookie, [['person', LENA], ['role', 'team'], ['teams', 'rollers']]), mia.cookie);
    assert.deepEqual(deleteLinksOf(srv, LENA), [], 'dropped in the same write as the role');
    await deadLink(srv, tok);
    await srv.follow(await srv.post('/manage/people/role', mia.cookie, {person: LENA, role: 'club'}), mia.cookie);
    assert.equal(srv.store.get(CID).members.find(m => m.pid === LENA).role, 'club');
    await deadLink(srv, tok);
    // a link of Lena's new press works (asks with its button); a role change of Mia's leaves it
    const fresh = await lenaDeleteLink(srv, lena);
    await srv.follow(await srv.post('/manage/people/role', lena, [['person', mia.pid], ['role', 'team'], ['teams', 'rollers']]), lena);
    assert.equal((await srv.get(`/t/${fresh}`)).status, 200);
    // and her own step down to Team takes it too
    await srv.follow(await srv.post('/manage/people/role', lena, {person: mia.pid, role: 'club'}), lena);
    await srv.follow(await srv.post('/manage/people/role', lena, [['person', LENA], ['role', 'team'], ['teams', 'sprockets']]), lena);
    await deadLink(srv, fresh);
});


test('I1: Lena\'s delete link dies when Mia removes her, and stays dead after Lena joins again as Club by invite', async t => {
    const {srv, lena} = await setup(t);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', role: 'club'});
    const tok = await lenaDeleteLink(srv, lena);
    await srv.follow(await srv.post('/manage/people/remove', mia.cookie, {person: LENA, confirm: '1'}), mia.cookie);
    assert.deepEqual(deleteLinksOf(srv, LENA), []);
    await deadLink(srv, tok);
    // Mia invites Lena again as Club; Lena joins
    const again = await inviteByLink(srv, mia.cookie, {role: 'club'});
    const joined = await srv.post(`/i/${again}`, lena);
    assert.equal(joined.status, 303, joined.body);
    assert.equal(srv.store.get(CID).members.find(m => m.pid === LENA).role, 'club');
    await deadLink(srv, tok);
    assert.deepEqual(srv.store.get(CID).members.map(m => m.pid), [mia.pid, LENA]);
});


// F2: open invites end with their maker's Club role. Lena and Max are both Club; Lena makes two
// invite links (Club, Team), Max one, the operator one (by: null). `act(srv, lena, max)` takes Lena's
// Club role or her place in the club. Then Lena's two links are dead (also for herself: no way back
// in as Club with her own link), Max's and the operator's still work, and the club logs one
// "Invite withdrawn: <role>" per invite of hers, named after `by(max)`.
async function invitesEndWithMaker(t, act, by) {
    const {srv, lena, mia} = await setup(t);
    const max = addPerson(srv, {name: 'Max', email: 'max@example.org', role: 'club'});
    const own = [await inviteByLink(srv, lena, {role: 'club'}), await inviteByLink(srv, lena, {role: 'team'})];
    const maxs = await inviteByLink(srv, max.cookie, {role: 'club'});
    const op = newToken();
    srv.store.change(CID, c => {
        addInvite(c, {role: 'club', teams: [], by: null, to: null}, NOW, op);
    });
    const at = NOW + 60000;
    srv.clock.now = at;
    await act(srv, lena, max);
    const stored = JSON.parse(clubJson(srv.server.db, CID));
    assert.deepEqual(stored.invites.map(inv => inv.by), [max.pid, null], 'her invites went in the same write');
    const withdrawn = stored.log.filter(e => e.what === 'invite-withdrawn');
    assert.deepEqual(withdrawn, [
        {at: iso(at), what: 'invite-withdrawn', label: 'Club', by: by(max)},
        {at: iso(at), what: 'invite-withdrawn', label: 'Team (Rollers)', by: by(max)},
    ]);
    for (const tok of own) {
        for (const r of [await srv.get(`/i/${tok}`, lena), await srv.post(`/i/${tok}`, lena), await srv.get(`/i/${tok}`, mia.cookie)]) {
            assert.equal(r.status, 404);
            assert.ok(textOf(typeof r.body === 'string' ? r.body : await r.text()).includes(DEAD));
        }
    }
    assert.equal((await srv.get(`/i/${maxs}`, mia.cookie)).status, 200, 'Max\'s invite still works');
    assert.equal((await srv.get(`/i/${op.token}`, mia.cookie)).status, 200, 'the operator\'s invite still works');
    assert.ok(srv.store.get(CID).members.some(m => m.pid === max.pid && m.role === 'club'));
    return {srv, lena, max};
}


test('F2: Max demotes Lena to Team: her open invites end in the same write ("Max: Invite withdrawn: Club"); she cannot come back as Club with her own link', async t => {
    const {srv, max} = await invitesEndWithMaker(t, async (srv, lena, max) => {
        await srv.follow(await srv.post('/manage/people/role', max.cookie, [['person', LENA], ['role', 'team'], ['teams', 'rollers']]), max.cookie);
    }, max => max.pid);
    assert.equal(memberOf(srv, LENA).role, 'team');
    const act = activityOf(await settingsOf(srv, max.cookie));
    assert.ok(act.includes('Max: Invite withdrawn: Club') && act.includes('Max: Role changed: Lena is now Team (Rollers)'), act);
});


test('F2: a role change that keeps Lena Club, or demotes someone else, leaves her invites', async t => {
    const {srv, lena} = await setup(t);
    const max = addPerson(srv, {name: 'Max', email: 'max@example.org', role: 'club'});
    const tok = await inviteByLink(srv, lena, {role: 'club'});
    await srv.follow(await srv.post('/manage/people/role', max.cookie, [['person', max.pid], ['role', 'club']]), max.cookie);
    await srv.follow(await srv.post('/manage/people/role', lena, [['person', max.pid], ['role', 'team'], ['teams', 'rollers']]), lena);
    assert.deepEqual(srv.store.get(CID).invites.map(inv => inv.by), [LENA]);
    assert.equal((await srv.get(`/i/${tok}`, lena)).status, 200);
});


test('F2: Max removes Lena: her open invites end in the same write; she cannot rejoin with her own link', async t => {
    const {srv} = await invitesEndWithMaker(t, async (srv, lena, max) => {
        await srv.follow(await srv.post('/manage/people/remove', max.cookie, {person: LENA, confirm: '1'}), max.cookie);
    }, max => max.pid);
    assert.equal(memberOf(srv, LENA), null);
});


test('F2: Lena leaves: her open invites end in the same write ("Lena: Invite withdrawn: …")', async t => {
    const {srv} = await invitesEndWithMaker(t, async (srv, lena) => {
        const res = await srv.post('/account/leave', lena, {club: CID, confirm: '1'});
        assert.equal(res.status, 303, res.body);
    }, () => LENA);
    assert.equal(memberOf(srv, LENA), null);
});


test('F2: Lena deletes her account: her open invites end in the same write', async t => {
    const {srv} = await invitesEndWithMaker(t, async (srv, lena) => {
        assert.equal((await srv.post('/account/delete', lena)).status, 303);
        const m = srv.mailer.sent.filter(x => x.kind === 'confirm-delete-account' && x.to === 'captain@example.org').at(-1);
        const tok = T_RE.exec(m.text)[1];
        const done = await srv.post(`/t/${tok}`, lena);
        assert.equal(done.status, 200, done.body);
    }, () => LENA);
    assert.equal(srv.store.person(LENA), null);
});


test('M8: a removed person who no longer exists reads "someone" in the activity; the one who removed is named', async t => {
    const {srv, lena} = await setup(t);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', teams: ['rollers']});
    await srv.follow(await srv.post('/manage/people/remove', lena, {person: mia.pid, confirm: '1'}), lena);
    srv.store.changeTogether({pid: mia.pid, dropPerson: true}, () => {});
    assert.equal(srv.store.person(mia.pid), null);
    const act = activityOf(await settingsOf(srv, lena));
    assert.ok(act.includes('Lena: Removed: someone'), act);
});


test('People card: Lena sees addresses and forms; Mia (Team) sees names and roles, no address, no form; the operator view sees it read only', async t => {
    const {srv, lena} = await setup(t, {env: ADMIN, before: c => allowSupport(c.club, '', NOW)});
    const mia = addPerson(srv, {name: 'Mia', email: 'mia2@example.org', teams: ['rollers']});
    await inviteByMail(srv, lena, {email: 'kai@example.org'});
    const own = peopleCard(await settingsOf(srv, lena));
    const text = textOf(own);
    assert.ok(text.includes('People'), text);
    assert.ok(text.includes('Lena (you) captain@example.org · Club'), text);
    assert.ok(text.includes('Mia mia2@example.org · Team (Rollers)'), text);
    // forms: a role form and Remove on Mia's row (Lena is the last Club person: none on hers), Invite, Withdraw
    assert.equal((own.match(/action="\/manage\/people\/role"/g) ?? []).length, 1);
    assert.equal((own.match(/action="\/manage\/people\/remove"/g) ?? []).length, 1);
    assert.match(own, /<form class="stack" method="post" action="\/manage\/people\/invite">/);
    assert.ok(own.includes('<input type="radio" name="role" value="club">') && own.includes('<input type="radio" name="role" value="team" checked>'));
    assert.ok(own.includes('<input type="checkbox" name="teams" value="rollers">') && own.includes('<input type="checkbox" name="teams" value="sprockets">'));
    assert.ok(own.includes('<input type="email" name="email"'));
    assert.match(own, /action="\/manage\/people\/withdraw"/);
    // Mia: names and roles, no address, no form, no invites
    const hers = peopleCard(await settingsOf(srv, mia.cookie));
    const herText = textOf(hers);
    assert.ok(herText.includes('Lena Club') && herText.includes('Mia (you) Team (Rollers)'), herText);
    assert.ok(!hers.includes('@'), herText);
    assert.ok(!hers.includes('<form'), hers);
    assert.ok(!herText.includes('Open invites'));
    // the operator view: read only, with the addresses
    const op = srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, NOW);
    const opRes = await srv.get('/manage/settings', `${OPERATOR_COOKIE}=${op}`);
    assert.equal(opRes.status, 200);
    const opCard = peopleCard(await opRes.text());
    const opText = textOf(opCard);
    assert.ok(opText.includes('captain@example.org') && opText.includes('mia2@example.org'), opText);
    assert.ok(opText.includes('Team (Rollers) · k…@example.org'), opText);
    assert.ok(!opCard.includes('<form'), opCard);
    assert.ok(opText.includes('Not in the operator view.'), opText);
    assert.ok(!opText.includes('(you)'));
});


// ---- A new address from an invite (one way in: the sign-in mail, the name page) ----

const SENT = 'A mail is on its way to that address. Open its link, or type its code below.';
const NAME_BAD = 'Your name: 1 to 60 characters.';
const SIGNIN_LEAD = 'Someone asked to sign in to Paceline with this address.';
const PROOF_RE = /<input type="hidden" name="proof" value="([A-Za-z0-9_-]{22})">/;

// POST /signin from the invite page `tok` (its address form, the hidden `invite`) from a browser
// without cookies: the answer and its ask cookie (as a Cookie pair), once the mail work after the
// answer has run.
async function askOnInvite(srv, tok, email) {
    const res = await srv.post('/signin', null, {invite: tok, email});
    const pair = res.headers.getSetCookie().find(l => l.startsWith('__Host-pl_ask='))?.split(';')[0] ?? null;
    await new Promise(r => setImmediate(r));
    return {...res, pair};
}

// The proof of a name page (a 200 answer to the code's or the link's POST).
function proofOf(body) {
    const proof = PROOF_RE.exec(body)?.[1];
    assert.ok(proof, body);
    return proof;
}

// The __Host-pl_me pair an answer sets.
const meSet = res => res.headers.getSetCookie().find(l => l.startsWith('__Host-pl_me='))?.split(';')[0] ?? null;

// The invite page's address form, which carries the invite.
const addressForm = tok => `<form class="stack" method="post" action="/signin"><input type="hidden" name="invite" value="${tok}">`;


test('a new address from the invite page: the sign-in mail, the name page, back on the question, Join works', async t => {
    const {srv, lena} = await setup(t, {withMia: false});
    const tok = await inviteByMail(srv, lena);
    // the invite page: the address form with the invite, no Create account form
    const page = await (await srv.get(`/i/${tok}`)).text();
    assert.ok(!/<script\b/i.test(page));
    assert.ok(page.includes(addressForm(tok)), page);
    assert.ok(!page.includes(`action="/i/${tok}/account"`), 'no Create account form');
    assert.ok(!textOf(page).includes('Create account'), textOf(page));
    assert.ok(textOf(page).includes('Sign in or make your account to answer it: we mail your address a link and a code, and you come back here.'), textOf(page));
    assert.match(element(page, addressForm(tok)), /<button class="btn primary block" type="submit">(<svg[\s\S]*?<\/svg>)?Continue<\/button>/);
    const people = srv.store.people().length;

    const sent = await askOnInvite(srv, tok, ' Mia@example.org ');
    assert.equal(sent.status, 200, sent.body);
    assert.ok(sent.pair, 'the ask cookie');
    assert.ok(!/<script\b/i.test(sent.body));
    assert.ok(textOf(sent.body).includes(SENT), textOf(sent.body));
    assert.match(sent.body, new RegExp(`<form class="stack" method="post" action="/signin/code"><input type="hidden" name="invite" value="${tok}">`));
    const mail = srv.mailer.sent.at(-1);
    assert.deepEqual([mail.kind, mail.to, mail.budget, mail.subject], ['sign-in', 'Mia@example.org', 'new', 'Your Paceline sign-in']);
    assert.ok(mail.text.startsWith(SIGNIN_LEAD), mail.text);
    assert.ok(!mail.text.includes('Kettenfett'), 'the mail names no club');
    const code = CODE_RE.exec(mail.text)?.[1];
    assert.ok(code && SIGNIN_LINK_RE.test(mail.text), mail.text);
    assert.equal(srv.store.personByAddress('mia@example.org'), null, 'no account before the mailbox proves the address');
    // the same bytes as for an address that has an account (Lena's): the answer tells nothing
    const known = await askOnInvite(srv, tok, 'captain@example.org');
    assert.equal(known.status, 200);
    assert.equal(known.body, sent.body, 'an address with an account and a new one get the same page');
    assert.equal(srv.mailer.sent.at(-1).budget, 'signin', 'Lena\'s own sign-in mail');

    // the code: the name page, nothing stored yet
    const named = await srv.post('/signin/code', sent.pair, {code, invite: tok});
    assert.equal(named.status, 200, named.body);
    assert.match(named.body, /<h1>Create account<\/h1>/);
    assert.equal(meSet(named), null);
    assert.equal(srv.store.people().length, people);
    const proof = proofOf(named.body);
    // Create account: Mia's account (confirmed, the address as typed), this browser signed in, back on the question
    const used = await srv.post('/signin/name', null, {proof, name: 'Mia'});
    assert.equal(used.status, 303, used.body);
    assert.equal(used.headers.get('location'), `/i/${tok}`);
    const me = meSet(used);
    assert.ok(me);
    const mia = srv.store.personByAddress('mia@example.org');
    assert.ok(mia, 'the account');
    assert.deepEqual({name: mia.name, email: mia.email, confirmedAt: mia.confirmedAt, discord: mia.discord},
        {name: 'Mia', email: 'Mia@example.org', confirmedAt: iso(NOW), discord: null});
    assert.deepEqual(mia.tokens.filter(x => x.kind === 'device').map(d => d.via), ['mail']);
    assert.equal(JSON.parse(personJson(srv.server.db, mia.id)).email, 'Mia@example.org', 'stored as typed, not lower-cased');
    assert.deepEqual(srv.store.clubsOf(mia.id), [], 'not in the club yet');
    assert.equal(srv.store.get(CID).invites.length, 1, 'the invite is not used by making the account');
    const ask = await srv.get(`/i/${tok}`, me);
    assert.ok(textOf(await ask.text()).includes('Join Kettenfett RC as Team for Rollers?'));
    // Join, its own step
    const joined = await srv.post(`/i/${tok}`, me);
    assert.equal(joined.status, 303, joined.body);
    assert.equal(joined.headers.get('location'), '/manage');
    assert.deepEqual(memberOf(srv, mia.id), {pid: mia.id, role: 'team', teams: ['rollers'], at: iso(NOW)});
    assert.deepEqual(srv.store.get(CID).invites, []);

    // by the link: Kai's account the same way, from another invite
    const other = await inviteByLink(srv, lena, {role: 'club'});
    const kaiSent = await askOnInvite(srv, other, 'kai@example.org');
    assert.equal(kaiSent.status, 200);
    const kaiMail = srv.mailer.sent.at(-1);
    assert.deepEqual([kaiMail.kind, kaiMail.to, kaiMail.budget], ['sign-in', 'kai@example.org', 'new']);
    const link = SIGNIN_LINK_RE.exec(kaiMail.text)[1];
    const opened = await srv.get(`/s/${link}`);
    assert.equal(opened.status, 200, 'the link page: a button, nothing made');
    assert.equal(srv.store.personByAddress('kai@example.org'), null);
    const byLink = await srv.post(`/s/${link}`, null);
    assert.equal(byLink.status, 200, 'the name page');
    assert.equal(srv.store.personByAddress('kai@example.org'), null);
    const kaiMade = await srv.post('/signin/name', null, {proof: proofOf(byLink.body), name: 'Kai'});
    assert.equal(kaiMade.status, 303);
    assert.equal(kaiMade.headers.get('location'), `/i/${other}`);
    const kai = srv.store.personByAddress('kai@example.org');
    assert.deepEqual([kai?.name, kai?.confirmedAt], ['Kai', iso(NOW)]);
    assert.ok(textOf(await (await srv.get(`/i/${other}`, meSet(kaiMade))).text()).includes('Join Kettenfett RC as Club?'));
    // the link works once
    assert.equal((await srv.post(`/s/${link}`, null)).status, 404);
    assert.equal(srv.store.people().filter(p => p.email === 'kai@example.org').length, 1);

    // an address that got an account between the mail and its code: that account signs in, no name page
    srv.clock.now += 3600 * 1000;
    const third = await inviteByLink(srv, lena);
    const late = await askOnInvite(srv, third, 'ida@example.org');
    const lateCode = CODE_RE.exec(srv.mailer.sent.at(-1).text)[1];
    const ida = newcomer(srv, {name: 'Ida Early', email: 'ida@example.org'});
    const lateUsed = await srv.post('/signin/code', late.pair, {code: lateCode, invite: third});
    assert.equal(lateUsed.status, 303, lateUsed.body);
    assert.equal(lateUsed.headers.get('location'), `/i/${third}`);
    assert.equal(srv.store.people().filter(p => p.email.toLowerCase() === 'ida@example.org').length, 1);
    assert.equal(srv.store.person(ida.pid).name, 'Ida Early', 'that person, as it was');
    assert.equal(srv.store.person(ida.pid).tokens.filter(x => x.kind === 'device').length, 2, 'signed in as Ida');
    // and between the name page and Create account: that account signs in, nothing made, its name kept
    const fourth = await inviteByLink(srv, lena);
    const ole = await askOnInvite(srv, fourth, 'ole@example.org');
    const oleCode = CODE_RE.exec(srv.mailer.sent.at(-1).text)[1];
    const olePage = await srv.post('/signin/code', ole.pair, {code: oleCode, invite: fourth});
    assert.equal(olePage.status, 200);
    const early = newcomer(srv, {name: 'Ole Early', email: 'Ole@example.org'});
    const oleUsed = await srv.post('/signin/name', null, {proof: proofOf(olePage.body), name: 'Ole'});
    assert.equal(oleUsed.status, 303, oleUsed.body);
    assert.equal(oleUsed.headers.get('location'), `/i/${fourth}`);
    assert.equal(srv.store.people().filter(p => p.email.toLowerCase() === 'ole@example.org').length, 1);
    assert.equal(srv.store.person(early.pid).name, 'Ole Early');
    assert.equal(srv.store.person(early.pid).tokens.filter(x => x.kind === 'device').length, 2, 'signed in as that person');
});


test('the name page from an invite: "Your name" is required, the proof keeps the invite', async t => {
    const {srv, lena} = await setup(t, {withMia: false});
    const tok = await inviteByMail(srv, lena);
    const sent = await askOnInvite(srv, tok, 'mia@example.org');
    const code = CODE_RE.exec(srv.mailer.sent.at(-1).text)[1];
    const named = await srv.post('/signin/code', sent.pair, {code, invite: tok});
    assert.equal(named.status, 200);
    const proof = proofOf(named.body);
    const people = srv.store.people().length;
    for (const name of ['', '   ', 'x'.repeat(61)]) {
        const res = await srv.post('/signin/name', null, {proof, name});
        assert.equal(res.status, 400, JSON.stringify(name));
        assert.ok(textOf(res.body).includes(NAME_BAD), textOf(res.body));
        assert.match(res.body, /<h1>Create account<\/h1>/);
        assert.equal(PROOF_RE.exec(res.body)?.[1], proof, 'the same proof');
        assert.ok(textOf(res.body).includes('mia@example.org'), 'the address shown');
        assert.equal(meSet(res), null);
        assert.equal(srv.store.people().length, people, 'nothing stored');
    }
    // cross-site: refused, nothing made
    assert.equal((await srv.post('/signin/name', null, {proof, name: 'Mia'}, {site: 'cross-site'})).status, 403);
    assert.equal(srv.store.people().length, people);
    // a good name: back on the invite the proof kept
    const made = await srv.post('/signin/name', null, {proof, name: 'Mia'});
    assert.equal(made.status, 303);
    assert.equal(made.headers.get('location'), `/i/${tok}`);
    assert.equal(srv.store.personByAddress('mia@example.org').name, 'Mia');
    // an address that is none: the same answer as any, no mail
    const mails = srv.mailer.sent.length;
    const bad = await askOnInvite(srv, tok, 'not an address');
    assert.equal(bad.status, 200);
    assert.ok(textOf(bad.body).includes(SENT), textOf(bad.body));
    assert.equal(srv.mailer.sent.length, mails, 'nothing mailed');
    // the sign-in limits of the client: the 6th ask in an hour gets the same answer and no mail
    for (let i = 0; i < 3; i++) {
        assert.equal((await askOnInvite(srv, tok, `mia${i}@example.org`)).status, 200);
    }
    const before = srv.mailer.sent.length;
    const over = await askOnInvite(srv, tok, 'mia9@example.org');
    assert.equal(over.status, 200);
    assert.ok(textOf(over.body).includes(SENT));
    assert.equal(srv.mailer.sent.length, before);
    assert.equal(srv.store.personByAddress('mia9@example.org'), null);
});


test('POST and GET /i/<token>/account (the old Create account form): 303 to the invite page', async t => {
    const {srv, lena} = await setup(t, {withMia: false});
    const tok = await inviteByMail(srv, lena);
    const people = srv.store.people().length;
    const posted = await srv.post(`/i/${tok}/account`, null, {name: 'Mia', email: 'mia@example.org'});
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.get('location'), `/i/${tok}`);
    await new Promise(r => setImmediate(r));
    const got = await srv.get(`/i/${tok}/account`);
    assert.equal(got.status, 303);
    assert.equal(got.headers.get('location'), `/i/${tok}`);
    // a dead invite's too: the invite page then says why
    const dead = await srv.get('/i/AbCdEfGhIjKlMnOpQrStUv/account');
    assert.equal(dead.status, 303);
    assert.equal(dead.headers.get('location'), '/i/AbCdEfGhIjKlMnOpQrStUv');
    assert.equal(srv.mailer.sent.filter(m => m.kind !== 'invite').length, 0, 'nothing mailed');
    assert.equal(srv.store.people().length, people);
});


test('Fix 1: mails to new addresses from the invite page come from the \'new\' budget: made-up addresses use up no sign-in mail (real mail budgets)', async t => {
    const log = [];
    let real;
    const {srv, lena} = await setup(t, {withMia: false, mailer: clock => {
        // a server that sends 3 sign-in mails a day in all (MAIL_MAX_PER_DAY); 'new' has its own 50
        real = makeMailer({cfg: readConfig({DATA_DIR: '/nonexistent', ...ENV, MAIL_MAX_PER_DAY: '3'}), now: () => clock.now, transport: async () => ({code: 250})});
        return {...real, send(m) {
            const ok = real.send(m);
            log.push([m.kind, m.budget, ok]);
            return ok;
        }};
    }});
    t.after(() => real.close());
    const tok = await inviteByLink(srv, lena);
    const settle = () => new Promise(r => setImmediate(r));
    // three made-up addresses, as many as the server's sign-in mails of a day: each mailed from 'new'
    for (let i = 0; i < 3; i++) {
        assert.equal((await askOnInvite(srv, tok, `kai${i}@example.org`)).status, 200);
    }
    assert.deepEqual(log, [['sign-in', 'new', true], ['sign-in', 'new', true], ['sign-in', 'new', true]]);
    // the captain's own sign-in mail still goes out
    assert.equal((await srv.post('/signin', null, {email: 'captain@example.org'})).status, 200);
    await settle();
    assert.deepEqual(log.at(-1), ['sign-in', 'signin', true], 'the sign-in mails are untouched');
    // the sign-in mails of the day used up: a new address still gets its mail
    for (let i = 0; i < 2; i++) {
        assert.ok(real.send({kind: 'sign-in', to: `fill${i}@example.org`, subject: 's', text: 't', budget: 'signin'}));
    }
    assert.equal(real.send({kind: 'sign-in', to: 'fill9@example.org', subject: 's', text: 't', budget: 'signin'}), false, 'signin is full');
    await askOnInvite(srv, tok, 'kai3@example.org');
    assert.deepEqual(log.at(-1), ['sign-in', 'new', true]);
    // 'new' used up (50 a day): a new address gets no mail and no request
    for (let i = 0; real.send({kind: 'confirm-club', to: `club${i}@example.org`, subject: 's', text: 't', budget: 'new'}); i++) {
        assert.ok(i < 50);
    }
    srv.clock.now = NOW + 3600 * 1000 + 1;
    const requests = srv.server.web.signins.size();
    const refused = await askOnInvite(srv, tok, 'kai4@example.org');
    assert.equal(refused.status, 200, 'the same answer');
    assert.deepEqual(log.at(-1), ['sign-in', 'new', false]);
    assert.equal(srv.server.web.signins.size(), requests, 'no request without its mail');
});


test('the mail budgets tell nothing about an account: after three sign-in asks for an address, an invite and a Change e-mail mail to it still go, with or without an account (real mail budgets)', async t => {
    const outcomes = [];
    for (const hasAccount of [false, true]) {
        const sent = [];
        let real;
        const {srv, lena} = await setup(t, {withMia: hasAccount, mailer: clock => {
            real = makeMailer({cfg: readConfig({DATA_DIR: '/nonexistent', ...ENV}), now: () => clock.now, transport: async () => ({code: 250})});
            return {...real, sent, send(m) {
                const ok = real.send(m);
                sent.push({...m, ok});
                return ok;
            }};
        }});
        t.after(() => real.close());
        // three asks for Mia's address on the Sign in page (the client may ask 5 an hour)
        for (let i = 0; i < 3; i++) {
            assert.equal((await srv.post('/signin', null, {email: 'mia@example.org'})).status, 200);
            await new Promise(r => setImmediate(r));
        }
        const signins = sent.filter(m => m.kind === 'sign-in');
        assert.deepEqual(signins.map(m => [m.budget, m.ok]), Array(3).fill([hasAccount ? 'signin' : 'new', true]));
        // Lena invites that address by mail
        const invited = await srv.post('/manage/people/invite', lena, [['role', 'team'], ['teams', 'rollers'], ['email', 'mia@example.org']]);
        // Lena changes her address to it: her own address confirms, then the new one gets its mail
        await srv.post('/account/email', lena, {email: 'mia@example.org'});
        const confirm = sent.findLast(m => m.kind === 'confirm-email');
        assert.ok(confirm?.ok, 'the confirmation to Lena\'s own address');
        const changed = await srv.post(`/t/${T_RE.exec(confirm.text)[1]}`, null);
        const outcome = {
            invite: invited.status, inviteMail: sent.findLast(m => m.kind === 'invite')?.ok ?? null,
            change: changed.status, changeMail: sent.findLast(m => m.kind === 'new-address')?.ok ?? null,
        };
        assert.deepEqual(outcome, {invite: 303, inviteMail: true, change: 200, changeMail: true}, `has an account: ${hasAccount}`);
        outcomes.push(outcome);
    }
    assert.deepEqual(outcomes[0], outcomes[1], 'the same with and without an account');
});


test('Fix 2: a new address from the invite page: the code page carries the invite; Send another mail and a wrong or dead code lead back to the invite page, which asks again', async t => {
    const {srv, lena} = await setup(t, {withMia: false});
    const tok = await inviteByLink(srv, lena);
    const sent = await askOnInvite(srv, tok, 'mia@example.org');
    const code = CODE_RE.exec(srv.mailer.sent.at(-1).text)[1];
    const onCodePage = body => {
        assert.match(body, new RegExp(`<form class="stack" method="post" action="/signin/code"><input type="hidden" name="invite" value="${tok}">`));
        assert.ok(body.includes(`<a class="uplink" href="/i/${tok}">`) && textOf(body).includes('Send another mail'), body);
        assert.ok(!body.includes('href="/signin"'), 'back to the invite page, not the Sign in page');
    };
    onCodePage(sent.body);
    // Send another mail: the invite page, whose address form asks again and mails again
    const page = await (await srv.get(`/i/${tok}`)).text();
    assert.ok(page.includes(addressForm(tok)));
    await askOnInvite(srv, tok, 'mia@example.org');
    assert.equal(srv.mailer.sent.filter(m => m.kind === 'sign-in' && m.to === 'mia@example.org').length, 2);
    // a wrong code: the code page again, with the way back
    const bad = code === '000000' ? '111111' : '000000';
    for (let i = 1; i < 5; i++) {
        const wrong = await srv.post('/signin/code', sent.pair, {code: bad, invite: tok});
        assert.equal(wrong.status, 400);
        assert.ok(textOf(wrong.body).includes('That code is wrong or has expired.'));
        onCodePage(wrong.body);
    }
    // the 5th: the invite page with "Too many wrong codes. Ask for a new mail." and its address form
    const dead = await srv.post('/signin/code', sent.pair, {code: bad, invite: tok});
    assert.equal(dead.status, 400);
    const deadText = textOf(dead.body);
    assert.ok(deadText.includes('Too many wrong codes. Ask for a new mail.') && deadText.includes('Join Kettenfett RC as Team for Rollers?'), deadText);
    assert.ok(dead.body.includes(addressForm(tok)));
    assert.equal(srv.store.personByAddress('mia@example.org'), null);
    // a code page without an invite (a plain sign-in) keeps the Sign in page
    const plain = await srv.post('/signin/code', 'x=1', {code: bad});
    assert.ok(plain.body.includes('href="/signin"') && !plain.body.includes('name="invite"'));
});


test('Fix 2: a new address from the invite page: the mail\'s link once expired or used leads back to the invite page, which asks again', async t => {
    const {srv, lena} = await setup(t, {withMia: false});
    const tok = await inviteByLink(srv, lena);
    const LINK_DEAD = 'This sign-in link has expired or was used. Ask for a new mail.';
    const onInvitePage = async (res, what) => {
        const body = typeof res.body === 'string' ? res.body : await res.text();
        assert.equal(res.status, 404, what);
        const text = textOf(body);
        assert.ok(text.includes(LINK_DEAD) && text.includes('Join Kettenfett RC as Team for Rollers?'), `${what}: ${text}`);
        assert.ok(body.includes(addressForm(tok)), what);
    };
    await askOnInvite(srv, tok, 'mia@example.org');
    const link = SIGNIN_LINK_RE.exec(srv.mailer.sent.at(-1).text)[1];
    srv.clock.now = NOW + 15 * 60 * 1000;
    await onInvitePage(await srv.get(`/s/${link}`), 'GET, expired');
    srv.server.web.sweep(srv.clock.now);
    await onInvitePage(await srv.get(`/s/${link}`), 'GET, expired and swept');
    await onInvitePage(await srv.post(`/s/${link}`, null), 'POST, expired');
    assert.equal(srv.store.personByAddress('mia@example.org'), null);
    // used: a second click
    await askOnInvite(srv, tok, 'mia@example.org');
    const second = SIGNIN_LINK_RE.exec(srv.mailer.sent.at(-1).text)[1];
    const first = await srv.post(`/s/${second}`, null);
    assert.equal(first.status, 200, 'the name page');
    assert.match(first.body, /<h1>Create account<\/h1>/);
    await onInvitePage(await srv.post(`/s/${second}`, null), 'POST, used');
    // a plain sign-in link that died: the Sign in page, as before
    await srv.post('/signin', null, {email: 'mia@example.org'});
    await new Promise(r => setImmediate(r));
    const plain = SIGNIN_LINK_RE.exec(srv.mailer.sent.at(-1).text)[1];
    assert.equal(srv.mailer.sent.at(-1).kind, 'sign-in');
    srv.clock.now += 15 * 60 * 1000;
    const res = await srv.post(`/s/${plain}`, null);
    assert.equal(res.status, 404);
    assert.ok(res.body.includes('action="/signin"') && !res.body.includes('action="/i/'), res.body);
});
