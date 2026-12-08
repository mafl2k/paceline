// Your account (/account, captain accounts Task 6): the person's own page, apart from any club: the
// name, the address with Change e-mail (both addresses confirm), the ways in (mail; Discord Add and
// Remove), the devices (End, End all other devices, Log out everywhere), the clubs with their role and
// Leave, the account's activity, and Delete account (confirmed by mail). It works only with this
// browser's own sign-in (never the operator view), and a club always keeps a Club person: Leave and
// Delete account of the last one are refused ("Give the Club role to someone first, or delete the
// club"). Kettenfett RC with Lena (Club) and Mia (Team for Rollers); Spokesmen CC with Tom.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, fakeMailer, personJson, clubJson} from './helpers.mjs';
import {
    CID, CID2, LENA, TOM, NOW, makeClub, secondClub, storeClub, addPerson, textOf, element, elements, flashOf, count, iso,
} from './manage-helpers.mjs';
import {addDevice} from '../devices.mjs';
import {newClub, addLog} from '../club.mjs';
import {addMember} from '../members.mjs';
import {newPerson} from '../people.mjs';
import {DiscordError} from '../discord.mjs';
import {allowSupport, OPERATOR_COOKIE} from '../support.mjs';
import {mailContent} from '../mail-content.mjs';

const PUBLIC_URL = 'https://ttt-beta.example.org';
const ENV = {PUBLIC_URL, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const ADMIN = {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'};
const DAY = 86400000;
const LAST_CLUB = 'Give the Club role to someone first, or delete the club';
const OTHER_ACCOUNT = 'This Discord account belongs to another Paceline account.';
const T_RE = /https:\/\/ttt-beta\.example\.org\/t\/([A-Za-z0-9_-]{22})/;
// made-up Discord user ids
const ID1 = '412345678901234567';
const ID2 = '498765432109876543';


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


// Kettenfett RC with Lena (Club, her device in the cookie) and Mia (Team for Rollers), on a server
// with a fake mailer. {srv (get, post, follow, clock, mailer), c, lena (cookie), mia ({pid, cookie})}.
async function setup(t, {discord = null, env = {}, refuse = false} = {}) {
    const c = makeClub();
    const clock = {now: NOW};
    const mailer = fakeMailer({refuse});
    const started = await startServer({env: {...ENV, ...env}, clock, mailer, discord});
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
    const mia = addPerson(srv, {name: 'Mia', email: 'mia@example.org', teams: ['rollers']});
    return {srv, c, lena: c.cookie, mia};
}


const devicesOf = (srv, pid) => srv.store.person(pid).tokens.filter(tk => tk?.kind === 'device');
const setCookie = (res, name) => res.headers.getSetCookie().find(l => l.startsWith(`${name}=`)) ?? null;
const CLEARED = name => `${name}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

// A second device of person `pid` ("Safari on iPhone", signed in a day ago): {id, cookie}.
function phoneOf(srv, pid, cid = CID) {
    let tk;
    srv.store.changePerson(pid, p => {
        tk = addDevice(p, {label: 'Safari on iPhone', via: 'mail'}, NOW - DAY);
    });
    const d = devicesOf(srv, pid).find(x => x.label === 'Safari on iPhone');
    return {id: d.id, cookie: `__Host-pl_me=${tk.token}; __Host-pl_at=${cid}`};
}

// The /t/ token of the last mail of `kind` to `to`.
function mailedToken(srv, kind, to) {
    const m = srv.mailer.sent.filter(x => x.kind === kind && x.to === to).at(-1);
    assert.ok(m, `a ${kind} mail to ${to}: ${JSON.stringify(srv.mailer.sent.map(x => [x.kind, x.to]))}`);
    const tok = T_RE.exec(m.text)?.[1];
    assert.ok(tok, m.text);
    return tok;
}

// Kai, a second Club person of Kettenfett RC: {pid, cookie}.
const addKai = srv => addPerson(srv, {name: 'Kai', email: 'kai@example.org', role: 'club'});


test('GET /account without a sign-in goes to /signin; with one it shows Lena\'s name, her address, devices, clubs with roles; it needs no script', async t => {
    const {srv, lena, mia} = await setup(t);
    for (const cookie of [null, '__Host-pl_me=AAAAAAAAAAAAAAAAAAAAAA', `__Host-pl_at=${CID}`]) {
        const res = await srv.get('/account', cookie);
        assert.equal(res.status, 303, String(cookie));
        assert.equal(res.headers.get('location'), '/signin');
    }
    // HEAD as GET
    assert.equal((await fetch(srv.base + '/account', {method: 'HEAD', redirect: 'manual'})).status, 303);
    phoneOf(srv, LENA);
    const res = await srv.get('/account', lena);
    assert.equal(res.status, 200);
    const body = await res.text();
    // a club is open: the captain frame, which loads the captain pages' one script, but the page
    // needs none (no note that it does)
    assert.equal(count(body, '<script'), 1, 'only the app\'s own script');
    assert.ok(body.includes('<script type="module" src="/static/app.js?v='), 'the app\'s own script');
    assert.ok(!body.includes('class="nojs"'), 'no "needs the script" note');
    assert.doesNotMatch(res.headers.get('content-security-policy'), /discord/, 'Discord is off: no wider form-action');
    const text = textOf(body);
    assert.match(body, /<h1>Your account<\/h1>/);
    assert.ok(body.includes('name="name" value="Lena"'), 'the name form, filled');
    // (captain accounts UI, 2 Dec 2026: her own address in full on her own page)
    assert.ok(text.includes('Your e-mail captain@example.org'), 'her own address in full');
    assert.ok(body.includes('action="/account/email"'));
    // the devices: this one without End, the phone with End, End all other devices, Log out everywhere
    const rows = elements(element(body, '<ul class="rows devices"'), '<li>');
    assert.equal(rows.length, 2);
    assert.ok(textOf(rows[0]).includes('Chrome on Mac') && textOf(rows[0]).includes('This device') && !rows[0].includes('/account/device/end'), rows[0]);
    assert.ok(textOf(rows[1]).includes('Safari on iPhone') && rows[1].includes('action="/account/device/end"'), rows[1]);
    assert.ok(body.includes('action="/account/device/end-others"') && body.includes('action="/account/logout-all"'));
    // her clubs with the role and Leave; the activity; Delete account
    const clubs = textOf(element(body, '<section class="card" aria-labelledby="clubs-h"'));
    assert.ok(clubs.includes('Kettenfett RC') && clubs.includes('Club') && clubs.includes('Leave'), clubs);
    assert.ok(body.includes(`<input type="hidden" name="club" value="${CID}">`) && body.includes('action="/account/leave"'));
    assert.ok(body.includes('aria-labelledby="act-h"') && body.includes('action="/account/delete"'));
    // a club is open: the way back to its teams
    assert.ok(body.includes('<a class="back" href="/manage">'), 'back bar to /manage');
    // no form of this page posts to /manage but the footer's Log out (the sidebar's and the phone's)
    assert.deepEqual([...body.matchAll(/action="(\/manage[^"]*)"/g)].map(m => m[1]), ['/manage/logout', '/manage/logout']);

    // Mia: her role in Kettenfett RC is Team (Rollers)
    const miaBody = await (await srv.get('/account', mia.cookie)).text();
    const miaPage = textOf(miaBody);
    assert.ok(miaBody.includes('name="name" value="Mia"') && miaPage.includes('Team (Rollers)'), miaPage);
    assert.ok(miaPage.includes('mia@example.org'));
});


test('GET /account renews this browser\'s device once a day, as a captain page does (a person in no club has only this page)', async t => {
    const {srv, mia} = await setup(t);
    await srv.post('/account/leave', mia.cookie, {club: CID, confirm: '1'});
    srv.clock.now = NOW + 2 * DAY;
    const res = await srv.get('/account', mia.cookie);
    assert.equal(res.status, 200);
    assert.match(setCookie(res, '__Host-pl_me') ?? '', /^__Host-pl_me=[A-Za-z0-9_-]{22}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
    const d = devicesOf(srv, mia.pid)[0];
    assert.equal(d.usedAt, iso(NOW + 2 * DAY));
    assert.equal(srv.store.person(mia.pid).usedAt, iso(NOW + 2 * DAY));
    // a HEAD renews nothing
    srv.clock.now = NOW + 4 * DAY;
    await fetch(srv.base + '/account', {method: 'HEAD', redirect: 'manual', headers: {cookie: mia.cookie}});
    assert.equal(devicesOf(srv, mia.pid)[0].usedAt, iso(NOW + 2 * DAY));
});


test('/account answers: POSTs same origin only, signed out 403, GET of a form 405, unknown paths 404', async t => {
    const {srv, lena} = await setup(t);
    const before = personJson(srv.server.db, LENA);
    const cross = await srv.post('/account/name', lena, {name: 'Lena K'}, {site: 'cross-site'});
    assert.equal(cross.status, 403);
    const out = await srv.post('/account/name', null, {name: 'Lena K'});
    assert.equal(out.status, 403);
    assert.ok(textOf(out.body).includes('This browser is no longer signed in.'), out.body);
    assert.equal(personJson(srv.server.db, LENA), before, 'nothing changed');
    for (const p of ['/account/name', '/account/email', '/account/device/end', '/account/device/end-others', '/account/logout-all',
        '/account/discord/remove', '/account/leave', '/account/delete']) {
        const res = await srv.get(p, lena);
        assert.equal(res.status, 405, p);
        assert.equal(res.headers.get('allow'), 'POST', p);
    }
    assert.equal((await srv.post('/account', lena)).status, 405);
    assert.equal((await srv.get('/account/nothing', lena)).status, 404);
    assert.equal(personJson(srv.server.db, LENA), before);
});


test('rename: the name changes, a blank one is refused', async t => {
    const {srv, lena} = await setup(t);
    const done = await srv.follow(await srv.post('/account/name', lena, {name: '  Lena Kraus  '}), lena);
    assert.equal(done.location, '/account');
    assert.deepEqual(done.flash, {kind: 'ok', text: 'Your name is now Lena Kraus.'});
    assert.equal(srv.store.person(LENA).name, 'Lena Kraus');
    assert.equal(JSON.parse(personJson(srv.server.db, LENA)).name, 'Lena Kraus');
    assert.ok(done.page.includes('name="name" value="Lena Kraus"'));
    assert.ok(textOf(element(done.page, '<section class="card" aria-labelledby="act-h"')).includes('Name changed to Lena Kraus'));
    const before = personJson(srv.server.db, LENA);
    for (const name of ['', '   ', 'x'.repeat(61)]) {
        const res = await srv.post('/account/name', lena, {name});
        assert.equal(res.status, 400, JSON.stringify(name));
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'Your name: 1 to 60 characters.'});
        assert.ok(res.body.includes('<h1>Your account</h1>'));
    }
    assert.equal(personJson(srv.server.db, LENA), before, 'nothing changed');
});


test('address change from /account: the current address confirms, then the new one; devices stay', async t => {
    const {srv, lena} = await setup(t);
    phoneOf(srv, LENA);
    const bad = await srv.post('/account/email', lena, {email: 'not an address'});
    assert.equal(bad.status, 400);
    assert.deepEqual(flashOf(bad.body), {kind: 'err', text: 'Enter an e-mail address in Latin letters, digits and dots before the @.'});
    const asked = await srv.follow(await srv.post('/account/email', lena, {email: 'lena.new@example.org'}), lena);
    assert.equal(asked.location, '/account');
    assert.deepEqual(asked.flash, {kind: 'ok', text: 'We sent a confirmation to c…@example.org.'});
    assert.equal(srv.store.person(LENA).email, 'captain@example.org', 'nothing changed yet');
    // the current address agrees, then the new one confirms itself
    const first = mailedToken(srv, 'confirm-email', 'captain@example.org');
    assert.ok(srv.mailer.sent.at(-1).text.includes('lena.new@example.org'));
    assert.equal((await srv.post(`/t/${first}`, null)).status, 200);
    assert.equal(srv.store.person(LENA).email, 'captain@example.org');
    const second = mailedToken(srv, 'new-address', 'lena.new@example.org');
    assert.equal((await srv.post(`/t/${second}`, null)).status, 200);
    assert.equal(srv.store.person(LENA).email, 'lena.new@example.org');
    assert.equal(srv.mailer.sent.at(-1).kind, 'address-changed');
    assert.equal(srv.mailer.sent.at(-1).to, 'captain@example.org');
    assert.equal(devicesOf(srv, LENA).length, 2, 'the devices stay');
    assert.equal((await srv.get('/account', lena)).status, 200, 'this browser stays signed in');
    // mail off: the confirmation is not sent, the page says so
    srv.mailer.refuse = true;
    const off = await srv.follow(await srv.post('/account/email', lena, {email: 'third@example.org'}), lena);
    assert.equal(off.flash.kind, 'err');
    assert.equal(off.flash.text, 'No mail was sent: the server cannot send mail right now. Try again later.');
});


test('End a device, End all other devices, Log out everywhere (every device of Lena gone, both cookies cleared)', async t => {
    const {srv, lena} = await setup(t);
    const phone = phoneOf(srv, LENA);
    // End: the phone's device goes, its cookie opens nothing; the person's log names it; idleFrom now
    const ended = await srv.follow(await srv.post('/account/device/end', lena, {device: phone.id}), lena);
    assert.deepEqual(ended.flash, {kind: 'ok', text: 'Safari on iPhone is signed out.'});
    assert.equal(devicesOf(srv, LENA).length, 1);
    assert.equal(srv.store.person(LENA).idleFrom, iso(NOW));
    assert.deepEqual(srv.store.person(LENA).log.at(-1), {at: iso(NOW), what: 'device-end', label: 'Safari on iPhone', by: LENA});
    assert.equal((await srv.get('/account', phone.cookie)).headers.get('location'), '/signin');
    // ended meanwhile (a page left open): 409, nothing changes
    const gone = await srv.post('/account/device/end', lena, {device: phone.id});
    assert.equal(gone.status, 409);
    assert.deepEqual(flashOf(gone.body), {kind: 'err', text: 'That device is no longer signed in. Nothing was changed.'});

    // End all other devices: two phones go, this browser stays
    const a = phoneOf(srv, LENA);
    const b = phoneOf(srv, LENA);
    srv.clock.now = NOW + 60000;
    const others = await srv.follow(await srv.post('/account/device/end-others', lena), lena);
    assert.deepEqual(others.flash, {kind: 'ok', text: 'All other devices are signed out.'});
    assert.equal(devicesOf(srv, LENA).length, 1);
    assert.equal(srv.store.person(LENA).idleFrom, iso(NOW + 60000));
    for (const x of [a, b]) {
        assert.equal((await srv.get('/manage', x.cookie)).headers.get('location'), '/');
    }
    const none = await srv.follow(await srv.post('/account/device/end-others', lena), lena);
    assert.deepEqual(none.flash, {kind: 'ok', text: 'No other device is signed in.'});

    // this browser's own device (a crafted form): signed out, both cookies go
    const own = devicesOf(srv, LENA)[0];
    const p2 = phoneOf(srv, LENA);
    const self = await srv.post('/account/device/end', lena, {device: own.id});
    assert.equal(self.status, 303);
    assert.equal(self.headers.get('location'), '/');
    assert.equal(setCookie(self, '__Host-pl_me'), CLEARED('__Host-pl_me'));
    assert.equal(setCookie(self, '__Host-pl_at'), CLEARED('__Host-pl_at'));

    // Log out everywhere (from the phone): every device of Lena goes, both cookies cleared, /
    srv.clock.now = NOW + 120000;
    const p3 = phoneOf(srv, LENA);
    assert.equal(devicesOf(srv, LENA).length, 2);
    const all = await srv.post('/account/logout-all', p2.cookie);
    assert.equal(all.status, 303);
    assert.equal(all.headers.get('location'), '/');
    assert.equal(setCookie(all, '__Host-pl_me'), CLEARED('__Host-pl_me'));
    assert.equal(setCookie(all, '__Host-pl_at'), CLEARED('__Host-pl_at'));
    assert.equal(devicesOf(srv, LENA).length, 0, 'every device of Lena is gone');
    assert.equal(JSON.parse(personJson(srv.server.db, LENA)).tokens.filter(tk => tk.kind === 'device').length, 0);
    assert.equal(srv.store.person(LENA).idleFrom, iso(NOW + 120000));
    assert.equal(srv.store.person(LENA).log.at(-1).what, 'logout-all');
    for (const x of [p2, p3]) {
        assert.equal((await srv.get('/account', x.cookie)).headers.get('location'), '/signin');
    }
    // the club is untouched by all of it
    assert.equal(srv.store.get(CID).members.length, 2);
});


test('Add Discord: the returning account is linked, "Discord was added to your account" mailed; an account Tom holds gets "This Discord account belongs to another Paceline account."; Remove unlinks and mails', async t => {
    const discord = fakeDiscord({c1: {id: ID1, email: null, verified: false}, c2: {id: ID2, email: 'spokes@example.org', verified: true}});
    const {srv, lena} = await setup(t, {discord});
    const tom = secondClub();
    tom.person.discord = {id: ID2, at: iso(NOW - DAY)};
    storeClub(srv.store, tom);
    const page = await srv.get('/account', lena);
    const body = await page.text();
    assert.match(body, /<form method="post" action="\/discord\/start"><input type="hidden" name="purpose" value="link"><button[^>]*>[\s\S]*?Add Discord<\/button><\/form>/);
    assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/discord\.com;/, 'the button goes on to discord.com');
    // the captain frame's one script, from this site only; the rest of the policy as on every page
    assert.equal(count(body, '<script'), 1);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
    const linkWith = async code => {
        const start = await srv.post('/discord/start', lena, {purpose: 'link'});
        assert.equal(start.status, 303);
        const state = /state=([A-Za-z0-9_-]{22})$/.exec(start.headers.get('location'))[1];
        const back = await srv.get(`/discord/back?code=${code}&state=${state}`, `${lena}; __Host-pl_dc=${state}`);
        return {status: back.status, body: await back.text(), headers: back.headers};
    };
    // Tom's: refused, nothing linked, no mail
    const taken = await srv.follow(await linkWith('c2'), lena);
    assert.equal(taken.location, '/account');
    assert.deepEqual(taken.flash, {kind: 'err', text: OTHER_ACCOUNT});
    assert.equal(srv.store.person(LENA).discord, null);
    assert.equal(srv.mailer.sent.length, 0);
    // her own: linked, mailed
    const linked = await srv.follow(await linkWith('c1'), lena);
    assert.equal(linked.location, '/account');
    assert.deepEqual(linked.flash, {kind: 'ok', text: 'Discord is added: this Discord account signs in to your account.'});
    assert.deepEqual(srv.store.person(LENA).discord, {id: ID1, at: iso(NOW)});
    const added = srv.mailer.sent.at(-1);
    assert.deepEqual([added.kind, added.to, added.budget, added.subject], ['way-added', 'captain@example.org', 'other', 'Discord was added to your account']);
    assert.ok(added.text.includes('Discord was added to your account'), added.text);
    assert.ok(added.text.includes(`${PUBLIC_URL}/account`), 'the link is the account page, no token');
    assert.ok(textOf(linked.page).includes('Discord: added on Thu 19 Nov'), textOf(linked.page));
    assert.ok(linked.page.includes('action="/account/discord/remove"') && !linked.page.includes('Add Discord'));
    // Remove: unlinked, mailed, the devices stay
    const removed = await srv.follow(await srv.post('/account/discord/remove', lena), lena);
    assert.deepEqual(removed.flash, {kind: 'ok', text: 'Discord is removed: that account no longer signs in to your account.'});
    assert.equal(srv.store.person(LENA).discord, null);
    assert.deepEqual(srv.store.person(LENA).log.at(-1), {at: iso(NOW), what: 'discord-removed', by: LENA});
    const gone = srv.mailer.sent.at(-1);
    assert.deepEqual([gone.kind, gone.to, gone.budget, gone.subject], ['way-removed', 'captain@example.org', 'other', 'Discord was removed from your account']);
    assert.equal(devicesOf(srv, LENA).length, 1);
    // Remove again: nothing linked, nothing changes, no mail
    const mails = srv.mailer.sent.length;
    const again = await srv.follow(await srv.post('/account/discord/remove', lena), lena);
    assert.deepEqual(again.flash, {kind: 'ok', text: 'No Discord account is linked. Nothing was changed.'});
    assert.equal(srv.mailer.sent.length, mails);
    // a refused mail (over its budget) changes nothing of the removal: best effort
    await linkWith('c1');
    srv.mailer.refuse = true;
    const quiet = await srv.follow(await srv.post('/account/discord/remove', lena), lena);
    assert.equal(quiet.flash.kind, 'ok');
    assert.equal(srv.store.person(LENA).discord, null);
});


test('Add Discord: cancelled on Discord, the flash is on /account; a link started from a person in no club works too', async t => {
    const discord = fakeDiscord({c1: {id: ID1, email: null, verified: false}});
    const {srv, mia, lena} = await setup(t, {discord});
    const start = await srv.post('/discord/start', lena, {purpose: 'link'});
    const state = /state=([A-Za-z0-9_-]{22})$/.exec(start.headers.get('location'))[1];
    const res = await srv.get(`/discord/back?error=access_denied&state=${state}`, `${lena}; __Host-pl_dc=${state}`);
    const back = await srv.follow({status: res.status, body: '', headers: res.headers}, lena);
    assert.equal(back.location, '/account');
    assert.deepEqual(back.flash, {kind: 'err', text: 'Add Discord was cancelled. Nothing was added.'});
    // Mia leaves her only club, then adds Discord from her account
    await srv.post('/account/leave', mia.cookie, {club: CID, confirm: '1'});
    assert.deepEqual(srv.store.clubsOf(mia.pid), []);
    const s2 = await srv.post('/discord/start', mia.cookie, {purpose: 'link'});
    assert.equal(s2.status, 303);
    const st2 = /state=([A-Za-z0-9_-]{22})$/.exec(s2.headers.get('location'))[1];
    const r2 = await srv.get(`/discord/back?code=c1&state=${st2}`, `${mia.cookie}; __Host-pl_dc=${st2}`);
    const done = await srv.follow({status: r2.status, body: '', headers: r2.headers}, mia.cookie);
    assert.equal(done.location, '/account');
    assert.equal(done.flash.kind, 'ok');
    assert.equal(srv.store.person(mia.pid).discord.id, ID1);
});


test('Leave: Mia leaves, her membership goes, the club logs it; Review Focus 5: Lena, the last Club person, gets "Give the Club role to someone first, or delete the club"', async t => {
    const {srv, lena, mia} = await setup(t);
    srv.clock.now = NOW + 60000;
    const left = await srv.post('/account/leave', mia.cookie, {club: CID, confirm: '1'});
    assert.equal(left.status, 303);
    assert.equal(left.headers.get('location'), '/account');
    // she worked in it: __Host-pl_at goes
    assert.equal(setCookie(left, '__Host-pl_at'), CLEARED('__Host-pl_at'));
    assert.equal(setCookie(left, '__Host-pl_me'), null, 'still signed in');
    const club = srv.store.get(CID);
    assert.deepEqual(club.members.map(m => m.pid), [LENA]);
    assert.deepEqual(club.log.at(-1), {at: iso(NOW + 60000), what: 'left', by: mia.pid});
    assert.deepEqual(JSON.parse(clubJson(srv.server.db, CID)).members.map(m => m.pid), [LENA]);
    const p = srv.store.person(mia.pid);
    assert.equal(p.usedAt, iso(NOW + 60000));
    assert.equal(p.idleFrom, iso(NOW + 60000), 'in no club now');
    const shown = await srv.follow(left, `__Host-pl_me=${/__Host-pl_me=([^;]+)/.exec(mia.cookie)[1]}`);
    assert.deepEqual(shown.flash, {kind: 'ok', text: 'You left Kettenfett RC.'});
    assert.ok(textOf(shown.page).includes('You are in no club yet.'));
    assert.ok(!shown.page.includes('<a class="back" href="/manage">'), 'no club open: no way back to one');
    // the club's activity names her ("Mia: Left the club")
    const settings = await (await srv.get('/manage/settings', lena)).text();
    assert.ok(textOf(settings).includes('Mia: Left the club'), textOf(settings));
    // a club she is not in: 409, nothing changes
    const again = await srv.post('/account/leave', mia.cookie, {club: CID});
    assert.equal(again.status, 409);
    assert.deepEqual(flashOf(again.body), {kind: 'err', text: 'You are not in that club. Nothing was changed.'});

    // Lena, the last Club person: refused, nothing changes
    const before = clubJson(srv.server.db, CID);
    const refused = await srv.post('/account/leave', lena, {club: CID});
    assert.equal(refused.status, 409);
    assert.deepEqual(flashOf(refused.body), {kind: 'err', text: LAST_CLUB});
    assert.equal(clubJson(srv.server.db, CID), before);

    // Review Focus 5: Lena and Kai both Club, each with a page drawn then; Kai leaves first, Lena's
    // Leave is then the last Club person's and is refused
    const kai = addKai(srv);
    // Kai asked to delete the club before he leaves: his delete link goes with him
    assert.equal((await srv.post('/manage/delete', kai.cookie, {club: CID})).status, 303);
    assert.ok(srv.store.get(CID).tokens.some(x => x.kind === 'confirm' && x.by === kai.pid));
    const kaiLeft = await srv.post('/account/leave', kai.cookie, {club: CID, confirm: '1'});
    assert.equal(kaiLeft.status, 303);
    assert.ok(!srv.store.get(CID).tokens.some(x => x.kind === 'confirm' && x.by === kai.pid), 'his delete link went');
    const second = await srv.post('/account/leave', lena, {club: CID});
    assert.equal(second.status, 409);
    assert.deepEqual(flashOf(second.body), {kind: 'err', text: LAST_CLUB});
    assert.deepEqual(srv.store.get(CID).members.map(m => m.pid), [LENA]);
});


// Your account in the captain frame (captain accounts UI, 2 Dec 2026: it did not fit the other
// captain pages): with a club open it is drawn as the club settings are; with none, the public page.
test('with a club open /account is a captain page of it: the sidebar (a Team person\'s teams only), "All teams" and the breadcrumb, the cards in .setcols, Delete account after them, the footer with Your account marked', async t => {
    const {srv, lena, mia} = await setup(t);
    const spokes = secondClub({person: srv.store.person(LENA), cookie: lena});
    storeClub(srv.store, spokes);
    const res = await srv.get('/account', lena);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.text();
    assert.match(body, /<body class="formpage accountpage">/);
    // the sidebar: the club (the way to its hub) and its teams
    const side = element(body, '<aside class="side"');
    assert.ok(side.includes('<a href="/manage">') && side.includes('Kettenfett RC'), side.slice(0, 300));
    assert.ok(side.includes('href="/manage/team/rollers"') && side.includes('href="/manage/team/sprockets"'), 'every team for Lena');
    // phones: back to All teams, the club named; from 1024 px the breadcrumb
    assert.ok(textOf(element(body, '<nav class="topbar plain"')).includes('All teams') && body.includes('<span class="topbar-club">Kettenfett RC</span>'));
    assert.ok(body.includes('<nav class="crumbs desk" aria-label="Breadcrumb"><ol><li><a href="/manage">Kettenfett RC</a><span class="sep" aria-hidden="true">›</span></li>'
        + '<li><span aria-current="page">Your account</span></li></ol></nav>'), 'the breadcrumb');
    assert.ok(body.includes('<main class="page settings" id="main">') && body.includes('<header class="pagehead"><h1>Your account</h1></header>'));
    // the cards in the columns' box, Delete account after it
    const cols = element(body, '<div class="setcols">');
    const ids = html => [...html.matchAll(/<section class="(?:card|danger-zone)[^"]*" aria-labelledby="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(ids(cols), ['name-h', 'email-h', 'ways-h', 'dev-h', 'clubs-h', 'act-h']);
    assert.deepEqual(ids(body), ['name-h', 'email-h', 'ways-h', 'dev-h', 'clubs-h', 'act-h', 'dz']);
    assert.ok(body.indexOf('<section class="danger-zone"') > body.indexOf(cols) + cols.length - 1);
    // the footer (in the sidebar and at the page's end): the other club, Your account marked as this
    // page, Privacy, Log out
    for (const foot of [element(side, '<footer class="foot">'), element(element(body, '<main class="page settings"'), '<footer class="foot">')]) {
        assert.ok(foot.includes('<a href="/account" aria-current="page">Your account</a>'), foot);
        assert.ok(foot.includes(`<input type="hidden" name="club" value="${CID2}"><button type="submit">`) && textOf(foot).includes('Spokesmen CC'), 'the other club');
        assert.ok(foot.includes('<a href="/privacy">') && foot.includes('action="/manage/logout"'));
    }
    // other pages leave the link unmarked
    assert.ok(!(await (await srv.get('/manage/settings', lena)).text()).includes('aria-current="page">Your account'));
    // Mia (Team for Rollers): her teams only in the sidebar
    const miaSide = element(await (await srv.get('/account', mia.cookie)).text(), '<aside class="side"');
    assert.ok(miaSide.includes('href="/manage/team/rollers"') && !miaSide.includes('sprockets'), miaSide);
});


test('with no club open (none chosen of two, or in none) /account stays the public page: no sidebar, no script', async t => {
    const {srv, lena, mia} = await setup(t);
    storeClub(srv.store, secondClub({person: srv.store.person(LENA), cookie: lena}));
    // the picker state: two clubs, none chosen
    const picker = await (await srv.get('/account', lena.replace(/; __Host-pl_at=[^;]+/, ''))).text();
    // Mia in no club
    assert.equal((await srv.post('/account/leave', mia.cookie, {club: CID, confirm: '1'})).status, 303);
    const none = await (await srv.get('/account', mia.cookie)).text();
    for (const body of [picker, none]) {
        assert.match(body, /<body class="public">/);
        assert.ok(!body.includes('<aside class="side"') && !/<script\b/i.test(body) && !body.includes('class="crumbs'), body.slice(0, 300));
        assert.ok(body.includes('<h1>Your account</h1>') && body.includes('aria-labelledby="clubs-h"'));
    }
    // in the picker state no club is open: each club's name is the way into it
    const clubs = element(picker, '<section class="card" aria-labelledby="clubs-h"');
    for (const cid of [CID, CID2]) {
        assert.ok(clubs.includes(`<form method="post" action="/switch"><input type="hidden" name="club" value="${cid}"><button class="linkbtn" type="submit">`), cid);
    }
    assert.ok(!textOf(clubs).includes('open now'));
});


test('the cards: Name with its hint once, her own address in full, the ways as one-line rows, "This device" as a tag by the name, Log out everywhere a small button', async t => {
    const {srv, lena} = await setup(t);
    phoneOf(srv, LENA);
    const body = await (await srv.get('/account', lena)).text();
    // Name: no doubled heading; the hint under the heading; the field's own label for screen readers
    const name = element(body, '<section class="card" aria-labelledby="name-h">');
    assert.ok(name.includes('<h2 id="name-h">Name</h2>\n    <p class="hint" id="name-hint">The other people of your clubs see it.</p>'), name);
    assert.ok(name.includes('<label class="field"><span class="sr">Your name</span><input type="text" name="name" value="Lena"'), name);
    assert.ok(name.includes('aria-describedby="name-hint"'));
    assert.equal(count(textOf(name), 'The other people of your clubs see it.'), 1);
    // E-mail: in full, Change e-mail as before
    const email = element(body, '<section class="card" aria-labelledby="email-h">');
    assert.ok(email.includes('<span>Your e-mail <strong>captain@example.org</strong></span>'), email);
    assert.ok(email.includes('action="/account/email"'));
    // the ways: a status line (icon and words in one row)
    const ways = element(body, '<section class="card" aria-labelledby="ways-h">');
    assert.ok(ways.includes('<p class="sevline neutral">') && textOf(ways).includes('Mail: a link and a code to your address, always.'), ways);
    // the devices: "This device" a tag in the name's line, never at the row's end; the buttons small
    const rows = elements(element(body, '<ul class="rows devices"'), '<li>');
    assert.match(rows[0], /<p class="nm">Chrome on Mac<\/p><p class="meta">signed in Thu 19 Nov · last used today <span class="tag mine">This device<\/span><\/p>/);
    assert.ok(!rows[0].includes('rowbtns'), rows[0]);
    const dev = element(body, '<section class="card" aria-labelledby="dev-h">');
    assert.match(dev, /<form method="post" action="\/account\/logout-all"><button class="btn secondary small" type="submit">/);
    assert.match(dev, /<form method="post" action="\/account\/device\/end-others"><button class="btn secondary small danger-text" type="submit">/);
    assert.ok(!dev.includes('btn secondary block'), 'no full-width button');
    assert.ok(dev.indexOf('action="/account/logout-all"') < dev.indexOf('Signs out every device of your account, this one too.'), 'its hint under it');
    // Register a club as the hub's Add a team
    assert.ok(body.includes('<a class="btn secondary hub-add" href="/new-club">'), 'Register a club');
    // Delete account names her own address in full too (fix round, 2 Dec 2026)
    assert.ok(textOf(element(body, '<section class="danger-zone"')).includes('We mail a link to captain@example.org first; you delete from there.'));
});


test('Your clubs: the open club says so, another club\'s name switches to it; Leave asks first (in place, and on the server without the script)', async t => {
    const {srv, lena} = await setup(t);
    const kai = addKai(srv);
    storeClub(srv.store, secondClub({person: srv.store.person(LENA), cookie: lena}));
    const body = await (await srv.get('/account', lena)).text();
    const rows = elements(element(body, '<ul class="rows clubs"'), '<li>');
    assert.equal(rows.length, 2);
    const [open, other] = [rows.find(r => r.includes('Kettenfett RC')), rows.find(r => r.includes('Spokesmen CC'))];
    assert.ok(open.includes('<p class="nm">Kettenfett RC</p><p class="meta">Club <span class="tag mine">open now</span></p>') && !open.includes('action="/switch"'), open);
    assert.ok(other.includes(`<form method="post" action="/switch"><input type="hidden" name="club" value="${CID2}"><button class="linkbtn" type="submit">Spokesmen CC<span class="sr"> (open this club)</span></button></form>`), other);
    assert.ok(textOf(open).includes('Club') && textOf(other).includes('Club'), 'the role stays');
    // Leave: an in-place question (armForm), its words and its confirm
    for (const [row, cid, club] of [[open, CID, 'Kettenfett RC'], [other, CID2, 'Spokesmen CC']]) {
        const form = element(row, '<form method="post" action="/account/leave" data-arm>');
        assert.ok(form, row);
        assert.ok(form.includes(`<input type="hidden" name="club" value="${cid}">`));
        assert.ok(form.includes('data-arm-strip hidden') && textOf(form).includes(`You leave ${club} and can no longer open it.`), form);
        assert.ok(form.includes(`name="confirm" value="1"`) && textOf(form).includes(`Leave ${club}`));
    }
    // the switch: that club open, then its hub
    const sw = await srv.post('/switch', lena, {club: CID2});
    assert.equal(sw.status, 303);
    assert.equal(sw.headers.get('location'), '/manage');
    assert.ok(sw.headers.getSetCookie().some(l => l.startsWith(`__Host-pl_at=${CID2};`)));
    // without the script: Leave without confirm asks on the server, in the open club's frame; nothing changes
    const before = clubJson(srv.server.db, CID);
    const ask = await srv.post('/account/leave', kai.cookie, {club: CID});
    assert.equal(ask.status, 200);
    assert.equal(clubJson(srv.server.db, CID), before, 'nothing changed');
    assert.ok(ask.body.includes('<h1>Leave Kettenfett RC?</h1>') && textOf(ask.body).includes('You leave Kettenfett RC and can no longer open it.'), textOf(ask.body));
    assert.ok(ask.body.includes('<form method="post" action="/account/leave"><input type="hidden" name="club" value="' + CID + '"><input type="hidden" name="confirm" value="1"><button class="btn danger" type="submit">Leave Kettenfett RC</button></form>'), ask.body);
    assert.ok(ask.body.includes('<a class="btn secondary" href="/account">') && textOf(ask.body).includes('Back to Your account'));
    assert.ok(ask.body.includes('<aside class="side"') && ask.body.includes('<span aria-current="page">Confirm</span>'), 'the captain frame');
    // the last Club person is refused before any question
    const last = await srv.post('/account/leave', lena, {club: CID2});
    assert.equal(last.status, 409);
    assert.deepEqual(flashOf(last.body), {kind: 'err', text: LAST_CLUB});
    // confirmed: Kai leaves
    const left = await srv.post('/account/leave', kai.cookie, {club: CID, confirm: '1'});
    assert.equal(left.status, 303);
    assert.ok(!srv.store.get(CID).members.some(m => m.pid === kai.pid));
    // with no club open (Ola in two clubs, none chosen) the question is a public page
    const ola = addPerson(srv, {name: 'Ola', email: 'ola@example.org', role: 'club'});
    srv.store.change(CID2, c => addMember(c, ola.pid, {role: 'club'}, NOW));
    const ask2 = await srv.post('/account/leave', ola.cookie.replace(/; __Host-pl_at=[^;]+/, ''), {club: CID});
    assert.equal(ask2.status, 200);
    assert.match(ask2.body, /<body class="public">/);
    assert.ok(ask2.body.includes('<h1>Leave Kettenfett RC?</h1>') && !ask2.body.includes('<aside class="side"'), ask2.body.slice(0, 400));
    assert.ok(ask2.body.includes('<input type="hidden" name="confirm" value="1"><button class="btn danger" type="submit">Leave Kettenfett RC</button>'));
    assert.ok(srv.store.get(CID).members.some(m => m.pid === ola.pid), 'nothing changed');
});


test('Leave of a club that is not the one worked in keeps __Host-pl_at; a person still in another club keeps idleFrom', async t => {
    const {srv, lena} = await setup(t);
    const kai = addKai(srv);
    const spokes = secondClub({teams: [['Cogs', '19:00']], person: srv.store.person(LENA), cookie: lena});
    storeClub(srv.store, spokes);
    srv.store.changeTogether({pid: kai.pid, cids: [CID2]}, x => {
        addMember(x.clubs.get(CID2), kai.pid, {role: 'team', teams: spokes.slugs}, NOW);
    });
    const res = await srv.post('/account/leave', kai.cookie.replace(CID, CID2), {club: CID, confirm: '1'});
    assert.equal(res.status, 303);
    assert.equal(setCookie(res, '__Host-pl_at'), null);
    assert.equal(srv.store.person(kai.pid).idleFrom, null, 'still in Spokesmen CC');
    assert.deepEqual(srv.store.clubsOf(kai.pid).map(c => c.cid), [CID2]);
});


test('Delete account: refused for the last Club person; Mia\'s request mails a confirmation; its POST removes her from every club and deletes her row, her devices with it; the old cookie opens nothing', async t => {
    const {srv, lena, mia} = await setup(t);
    // Lena: the last Club person of Kettenfett RC, refused at once, no mail
    const refused = await srv.post('/account/delete', lena);
    assert.equal(refused.status, 409);
    assert.deepEqual(flashOf(refused.body), {kind: 'err', text: LAST_CLUB});
    assert.equal(srv.mailer.sent.length, 0);
    // Mia is in a second club as well
    const spokes = secondClub({teams: [['Cogs', '19:00']]});
    storeClub(srv.store, spokes);
    srv.store.changeTogether({pid: mia.pid, cids: [CID2]}, x => {
        addMember(x.clubs.get(CID2), mia.pid, {role: 'team', teams: spokes.slugs}, NOW);
    });
    const phone = phoneOf(srv, mia.pid);
    const asked = await srv.follow(await srv.post('/account/delete', mia.cookie), mia.cookie);
    assert.deepEqual(asked.flash, {kind: 'ok', text: 'We sent a confirmation to m…@example.org.'});
    assert.ok(srv.store.person(mia.pid), 'nothing deleted yet');
    const m = srv.mailer.sent.at(-1);
    assert.deepEqual([m.kind, m.to, m.budget, m.subject], ['confirm-delete-account', 'mia@example.org', 'other', 'Paceline: confirm: delete your account']);
    const tok = mailedToken(srv, 'confirm-delete-account', 'mia@example.org');
    // the link's page: one button, nothing changes by a GET
    const shown = await srv.get(`/t/${tok}`);
    assert.equal(shown.status, 200);
    const page = await shown.text();
    assert.ok(page.includes(`action="/t/${tok}"`) && textOf(page).includes('Delete your account') && page.includes('btn danger block'), page);
    assert.ok(srv.store.person(mia.pid));
    // confirmed (in Mia's own browser): she leaves both clubs, her row goes, the sign-in cookies go
    srv.clock.now = NOW + 60000;
    const done = await srv.post(`/t/${tok}`, mia.cookie);
    assert.equal(done.status, 200);
    assert.ok(textOf(done.body).includes('Your Paceline account is deleted.'), done.body);
    assert.equal(setCookie(done, '__Host-pl_me'), CLEARED('__Host-pl_me'));
    assert.equal(srv.store.person(mia.pid), null);
    assert.equal(personJson(srv.server.db, mia.pid), null, 'her row is gone');
    for (const cid of [CID, CID2]) {
        assert.ok(!srv.store.get(cid).members.some(x => x.pid === mia.pid), cid);
        assert.ok(!JSON.parse(clubJson(srv.server.db, cid)).members.some(x => x.pid === mia.pid), cid);
        assert.deepEqual(srv.store.get(cid).log.at(-1), {at: iso(NOW + 60000), what: 'left', by: mia.pid}, cid);
    }
    assert.equal(srv.store.personByAddress('mia@example.org'), null);
    // her devices went with her: both cookies open nothing
    for (const cookie of [mia.cookie, phone.cookie]) {
        assert.equal((await srv.get('/account', cookie)).headers.get('location'), '/signin');
        assert.equal((await srv.get('/manage', cookie)).headers.get('location'), '/');
    }
    // the link works once
    assert.equal((await srv.post(`/t/${tok}`, null)).status, 404);
    // the club's activity drops the name of a person who is gone
    const act = textOf(element(await (await srv.get('/manage/settings', lena)).text(), '<section class="card" aria-labelledby="act-h"'));
    assert.ok(act.includes('Left the club') && !act.includes('Mia'), act);
});


test('Delete account confirmed in another browser signed in as Lena: Lena stays signed in', async t => {
    const {srv, lena, mia} = await setup(t);
    await srv.post('/account/delete', mia.cookie);
    const tok = mailedToken(srv, 'confirm-delete-account', 'mia@example.org');
    const done = await srv.post(`/t/${tok}`, lena);
    assert.equal(done.status, 200);
    assert.equal(setCookie(done, '__Host-pl_me'), null, 'Lena\'s sign-in is not touched');
    assert.equal(srv.store.person(mia.pid), null);
    assert.equal((await srv.get('/account', lena)).status, 200);
});


test('Review Focus 5: a delete-account confirmation opened after Mia became the last Club person is refused (409), nothing changes', async t => {
    const {srv, lena} = await setup(t);
    const kai = addKai(srv);
    // Kai asks while Lena is Club too
    assert.equal((await srv.post('/account/delete', kai.cookie)).status, 303);
    const tok = mailedToken(srv, 'confirm-delete-account', 'kai@example.org');
    // then Lena leaves: Kai is the last Club person now
    assert.equal((await srv.post('/account/leave', lena, {club: CID, confirm: '1'})).status, 303);
    const club = clubJson(srv.server.db, CID);
    const person = personJson(srv.server.db, kai.pid);
    const res = await srv.post(`/t/${tok}`, null);
    assert.equal(res.status, 409);
    assert.ok(textOf(res.body).includes(LAST_CLUB), res.body);
    assert.equal(clubJson(srv.server.db, CID), club);
    assert.equal(personJson(srv.server.db, kai.pid), person);
    assert.ok(srv.store.person(kai.pid));
    // and his request again is refused at once now
    const again = await srv.post('/account/delete', kai.cookie);
    assert.equal(again.status, 409);
    assert.deepEqual(flashOf(again.body), {kind: 'err', text: LAST_CLUB});
});


test('I3: Delete account of the only member of a pending club drops that club; a pending club with others only loses the membership', async t => {
    const {srv, mia} = await setup(t);
    // a pending club Mia started (only she in it), and one where she and Kai are listed
    const alone = newClub({id: 'q9x2m4k7f3', name: 'Cogs CC', tz: 'Europe/Berlin', now: NOW, startedBy: mia.pid});
    addMember(alone, mia.pid, {role: 'club'}, NOW);
    srv.store.create(alone);
    const kai = addKai(srv);
    const shared = newClub({id: 'w6r2k4t5m8', name: 'Gears CC', tz: 'Europe/Berlin', now: NOW, startedBy: kai.pid});
    addMember(shared, kai.pid, {role: 'club'}, NOW);
    addMember(shared, mia.pid, {role: 'club'}, NOW);
    srv.store.create(shared);
    assert.equal(srv.store.getAny('q9x2m4k7f3').status, 'pending');
    // the last-Club rule counts active clubs only: she may delete
    assert.equal((await srv.post('/account/delete', mia.cookie)).status, 303);
    const tok = mailedToken(srv, 'confirm-delete-account', 'mia@example.org');
    const res = await srv.post(`/t/${tok}`, null);
    assert.equal(res.status, 200, res.body);
    assert.equal(srv.store.person(mia.pid), null);
    assert.equal(srv.store.getAny('q9x2m4k7f3'), null, 'her pending club went');
    assert.equal(clubJson(srv.server.db, 'q9x2m4k7f3'), null);
    assert.deepEqual(srv.store.getAny('w6r2k4t5m8').members.map(m => m.pid), [kai.pid], 'the other pending club only lost her');
    assert.deepEqual(JSON.parse(clubJson(srv.server.db, 'w6r2k4t5m8')).members.map(m => m.pid), [kai.pid]);
    assert.ok(!srv.store.get(CID).members.some(m => m.pid === mia.pid));
});


test('Delete account: mail off, nothing is asked; a Club person with another Club person may delete', async t => {
    const {srv, lena} = await setup(t);
    addKai(srv);
    srv.mailer.refuse = true;
    const off = await srv.follow(await srv.post('/account/delete', lena), lena);
    assert.deepEqual(off.flash, {kind: 'err', text: 'No mail was sent: the server cannot send mail right now. Try again later.'});
    assert.ok(!srv.store.person(LENA).tokens.some(tk => tk.kind === 'confirm'), 'no confirm token kept');
    srv.mailer.refuse = false;
    assert.equal((await srv.post('/account/delete', lena)).status, 303);
    const tok = mailedToken(srv, 'confirm-delete-account', 'captain@example.org');
    assert.equal((await srv.post(`/t/${tok}`, null)).status, 200);
    assert.equal(srv.store.person(LENA), null);
    assert.deepEqual(srv.store.get(CID).members.map(m => m.role), ['team', 'club'], 'Mia and Kai stay');
});


test('the operator view has no way to /account changes: the operator cookie alone gets 303 /signin', async t => {
    const c = makeClub();
    allowSupport(c.club, '', NOW);
    const clock = {now: NOW};
    const mailer = fakeMailer();
    const srv = await startServer({env: {...ENV, ...ADMIN}, clock, mailer});
    t.after(() => srv.stop());
    storeClub(srv.store, c);
    const op = srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, NOW);
    const cookie = `${OPERATOR_COOKIE}=${op}`;
    // the operator view works on /manage
    assert.equal((await fetch(srv.base + '/manage', {redirect: 'manual', headers: {cookie}})).status, 200);
    const res = await fetch(srv.base + '/account', {redirect: 'manual', headers: {cookie}});
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/signin');
    const before = personJson(srv.server.db, LENA);
    for (const [p, fields] of [['/account/name', {name: 'Operator'}], ['/account/email', {email: 'op@example.org'}], ['/account/logout-all', {}],
        ['/account/delete', {}], ['/account/leave', {club: CID, confirm: '1'}], ['/account/device/end-others', {}]]) {
        const r = await fetch(srv.base + p, {method: 'POST', redirect: 'manual', headers: {cookie, 'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams(fields).toString()});
        assert.equal(r.status, 403, p);
    }
    assert.equal(personJson(srv.server.db, LENA), before);
    assert.equal(mailer.sent.length, 0);
    // the operator view's footer has no Your account
    const hub = await (await fetch(srv.base + '/manage', {redirect: 'manual', headers: {cookie}})).text();
    assert.ok(!hub.includes('href="/account"'));
});


test('/manage/email, /manage/device/end, /manage/device/end-others and /manage/discord/unlink answer the 404 manage page', async t => {
    const {srv, lena} = await setup(t);
    const phone = phoneOf(srv, LENA);
    const before = personJson(srv.server.db, LENA);
    for (const p of ['/manage/email', '/manage/device/end', '/manage/device/end-others', '/manage/discord/unlink']) {
        const res = await srv.post(p, lena, {club: CID, email: 'new@example.org', device: phone.id});
        assert.equal(res.status, 404, p);
        assert.ok(res.body.includes('href="/manage"'), p);
    }
    assert.equal(personJson(srv.server.db, LENA), before);
    assert.equal(srv.mailer.sent.length, 0);
});


test('Club settings have no Sign-in card; the footer links Your account', async t => {
    const {srv, lena, mia} = await setup(t);
    for (const cookie of [lena, mia.cookie]) {
        const body = await (await srv.get('/manage/settings', cookie)).text();
        assert.ok(!body.includes('aria-labelledby="sign-h"') && !body.includes('class="rows devices"'), 'no Sign-in card');
        assert.ok(!body.includes('action="/manage/email"') && !body.includes('/discord/start'));
        assert.ok(body.includes('<a href="/account">'), 'the footer links Your account');
    }
    for (const p of ['/manage', '/manage/team/rollers']) {
        const body = await (await srv.get(p, lena)).text();
        assert.ok(count(body, '<a href="/account">') >= 1, p);
    }
    // the start page's signed-in states: the picker (two clubs, none chosen) and in no club
    const spokes = secondClub({person: srv.store.person(LENA), cookie: lena});
    storeClub(srv.store, spokes);
    const only = lena.replace(/; __Host-pl_at=[^;]+/, '');
    const picker = await (await srv.get('/', only)).text();
    assert.ok(textOf(picker).includes('Your clubs') && picker.includes('href="/account"'), picker);
    await srv.post('/account/leave', mia.cookie, {club: CID, confirm: '1'});
    const none = await (await srv.get('/', mia.cookie)).text();
    assert.ok(textOf(none).includes('You are in no club yet.') && none.includes('href="/account"'));
});


test('the account\'s activity: the newest 6, the rest folded', async t => {
    const {srv, lena} = await setup(t);
    srv.store.changePerson(LENA, p => {
        for (let i = 0; i < 8; i++) {
            addLog(p, {at: iso(NOW - (8 - i) * 60000), what: 'name', label: `Lena ${i}`});
        }
    });
    const body = await (await srv.get('/account', lena)).text();
    const act = element(body, '<section class="card" aria-labelledby="act-h"');
    const shown = element(act, '<ul class="log">');
    assert.equal(count(shown, '<li>'), 6);
    assert.ok(textOf(shown).includes('Name changed to Lena 7'), 'newest first');
    assert.ok(act.includes('<details class="all-log">') && textOf(act).includes('Name changed to Lena 0'));
});


test('mails of Task 6: way-added, way-removed, confirm-delete-account', () => {
    const cfg = {publicUrl: PUBLIC_URL, privacyContact: null};
    const added = mailContent('way-added', {way: 'Discord', link: `${PUBLIC_URL}/account`}, cfg);
    assert.equal(added.subject, 'Discord was added to your account');
    assert.ok(added.text.startsWith('Discord was added to your account'), added.text);
    assert.ok(added.html.includes(`href="${PUBLIC_URL}/account"`));
    const removed = mailContent('way-removed', {way: 'Discord', link: `${PUBLIC_URL}/account`}, cfg);
    assert.equal(removed.subject, 'Discord was removed from your account');
    const del = mailContent('confirm-delete-account', {link: `${PUBLIC_URL}/t/abc`, signin: `${PUBLIC_URL}/signin`}, cfg);
    assert.equal(del.subject, 'Paceline: confirm: delete your account');
    assert.ok(del.text.includes(`${PUBLIC_URL}/t/abc`) && del.text.includes('24 hours'), del.text);
    for (const m of [added, removed, del]) {
        assert.ok(!m.text.includes('Club settings'), m.text);
    }
});
