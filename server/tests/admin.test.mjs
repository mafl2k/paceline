// The operator page /admin (plan 3, Task 9, spec §5.3): HTTP Basic auth with a throttle, the club
// list with each club's Club people, the People section with Change address of a person, Invite to a
// club, Resend confirmation, restore (with its members; asking for an address when no Club person is
// left), purge, the registration switch and the last mail results (device sign-in, Task 6: no link
// is shown any more; captain accounts, Task 9: the operator acts on people).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import {startServer, fakeMailer, T, club as activeClub, rows, refuseWrites} from './helpers.mjs';
import {newClub, addTeam, MAX_CLUB_BYTES} from '../club.mjs';
import {newToken} from '../ids.mjs';
import {addLink, openLink, addConfirm, addEmailToken} from '../tokens.mjs';
import {addDevice} from '../devices.mjs';
import {zonedToUtc} from '../time.mjs';
import {newPerson} from '../people.mjs';
import {addMember, addInvite} from '../members.mjs';


// Everything the server logs during this file; tests check it for tokens.
const captured = [];
for (const k of ['log', 'warn', 'error']) {
    console[k] = (...a) => {
        captured.push(util.format(...a));
    };
}

const MAIL_ENV = {PUBLIC_URL: 'https://ttt-beta.example.org', SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'Paceline <paceline@example.org>'};
const ADMIN = {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'};
const ENV = {...MAIL_ENV, ...ADMIN};
const START = T('2026-11-16T10:00:00.000Z');
const CID = 'k7f3q9x2m4';
const CID2 = 'm4x2k7f3q9';
const CID3 = 's9pk2m4q7d';
const LENA = 'n3c4b7p2q9';
const TOM = 't5m8r2k4w6';
const MIA = 'w3m9a2k5q8';
const LINK_RE = /https:\/\/ttt-beta\.example\.org\/m\/([A-Za-z0-9_-]{22})/;
const XFF = '203.0.113.7';
const iso = ms => new Date(ms).toISOString();


async function setup({env = ENV, refuse = false} = {}) {
    const clock = {now: START};
    const mailer = fakeMailer({refuse});
    const srv = await startServer({env, clock, mailer});
    return {...srv, clock, mailer};
}


const basic = (user, pass) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const RIGHT = basic(ADMIN.ADMIN_USER, ADMIN.ADMIN_PASS);
const WRONG = basic(ADMIN.ADMIN_USER, 'not-the-pass');

function req(base, p, {auth = RIGHT, form = null, xff = XFF, site = null, cookie = null} = {}) {
    return fetch(base + p, {
        method: form ? 'POST' : 'GET', redirect: 'manual',
        headers: {
            ...(auth ? {authorization: auth} : {}), ...(xff ? {'x-forwarded-for': xff} : {}),
            ...(site ? {'sec-fetch-site': site} : {}), ...(cookie ? {cookie} : {}),
            ...(form ? {'content-type': 'application/x-www-form-urlencoded'} : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
    });
}

async function adminPage(srv, opts) {
    const res = await req(srv.base, '/admin', opts);
    assert.equal(res.status, 200);
    return res.text();
}

// The visible text: tags out, entities decoded, white space collapsed.
const textOf = html => html.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, '\'').replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// The table row of one club.
function rowOf(body, cid) {
    const m = new RegExp(`<tr id="club-${cid}">([\\s\\S]*?)</tr>`).exec(body);
    assert.ok(m, `row ${cid}`);
    return m[1];
}

// The People section's row of one person.
function personRowOf(body, pid) {
    const m = new RegExp(`<tr id="person-${pid}">([\\s\\S]*?)</tr>`).exec(body);
    assert.ok(m, `person row ${pid}`);
    return m[1];
}

// A person (confirmed), stored when not there yet; its pid.
function seedPerson(store, {pid = LENA, name = 'Lena', email = 'captain@example.org'} = {}) {
    if (store.person(pid) === null) {
        store.createPerson(newPerson({id: pid, name, email, now: START, confirmed: true}));
    }
    return pid;
}

// An active club with an active link (as a club from before the hard cut) and `people` as its Club
// people (Lena by default); the cookie holds the link, and opens nothing since the cut (deviceCookie
// signs a browser in).
function seedActive(store, {id = CID, name = 'Kettenfett RC', teams = [], createdAt = '2026-11-01T10:00:00.000Z', people = [LENA]} = {}) {
    const c = activeClub({id, name, createdAt});
    delete c.email;
    delete c.discord;
    for (const pid of people) {
        seedPerson(store, pid === TOM ? {pid, name: 'Tom', email: 'spokes@example.org'} : {pid});
        addMember(c, pid, {role: 'club'}, START);
    }
    c.startedBy = people[0] ?? null;
    const tk = newToken();
    addLink(c, START, tk);
    openLink(c, tk.hash, START);
    for (const n of teams) {
        addTeam(c, {name: n, start: '19:30'}, {slugTaken: () => false, now: START});
    }
    store.create(c);
    return {cookie: `__Host-pl_club=${tk.token}`, token: tk.token};
}

// A device of person `pid`, signed in now: the cookie that opens club `cid`.
function deviceCookie(store, pid = LENA, cid = CID) {
    let tok;
    store.changePerson(pid, p => {
        tok = addDevice(p, {label: 'Chrome on Mac', via: 'mail'}, START).token;
    });
    return `__Host-pl_me=${tok}; __Host-pl_at=${cid}`;
}

// A pending club as Register leaves it: its starter (a person, not yet confirmed) its Club person.
function seedPending(store, {id = CID2, name = 'Spokesmen CC', pid = TOM, email = 'second@example.org'} = {}) {
    const club = newClub({id, name, tz: 'Europe/Berlin', now: START, startedBy: pid});
    addMember(club, pid, {role: 'club'}, START);
    store.changeTogether({person: store.person(pid) ? null : newPerson({id: pid, name: 'Tom', email, now: START}), club}, () => {});
}

const kinds = club => club.tokens.map(x => `${x.kind}/${x.state ?? x.action ?? ''}`).sort();


test('404 without ADMIN_* and UPLOAD_*', async () => {
    const srv = await setup({env: MAIL_ENV});
    try {
        for (const p of ['/admin', '/admin/', '/admin/anything']) {
            assert.equal((await req(srv.base, p)).status, 404, p);
            assert.equal((await req(srv.base, p, {auth: null})).status, 404, p);
        }
        for (const p of ['/admin/person/address', '/admin/invite', '/admin/resend', '/admin/restore', '/admin/purge', '/admin/registration']) {
            const res = await req(srv.base, p, {form: {cid: CID, pid: LENA, confirm: '1', state: 'closed', email: 'new@example.org'}});
            assert.equal(res.status, 404, p);
        }
        assert.equal(srv.store.serverSettings().registration, null);
    } finally {
        await srv.stop();
    }
});


test('UPLOAD_* is the fallback', async () => {
    const upload = {UPLOAD_USER: 'captain', UPLOAD_PASS: 'made-up-upload-pass'};
    const srv = await setup({env: {...MAIL_ENV, ...upload}});
    try {
        assert.equal((await req(srv.base, '/admin', {auth: basic('captain', 'made-up-upload-pass')})).status, 200);
        assert.equal((await req(srv.base, '/admin', {auth: RIGHT})).status, 401);
    } finally {
        await srv.stop();
    }
    // ADMIN_* wins over UPLOAD_*
    const both = await setup({env: {...ENV, ...upload}});
    try {
        assert.equal((await req(both.base, '/admin', {auth: RIGHT})).status, 200);
        assert.equal((await req(both.base, '/admin', {auth: basic('captain', 'made-up-upload-pass')})).status, 401);
    } finally {
        await both.stop();
    }
});


test('auth: wrong user, wrong password, no colon, not Basic', async () => {
    const srv = await setup();
    try {
        for (const auth of [basic('someone', ADMIN.ADMIN_PASS), WRONG, basic(ADMIN.ADMIN_USER, ''),
            'Basic ' + Buffer.from(ADMIN.ADMIN_USER + ADMIN.ADMIN_PASS).toString('base64'), 'Bearer abc', 'Basic !!!']) {
            const res = await req(srv.base, '/admin', {auth, xff: '198.51.100.9'});
            assert.equal(res.status, 401, auth);
            assert.equal(res.headers.get('www-authenticate'), 'Basic realm="Paceline admin", charset="UTF-8"');
            assert.doesNotMatch(await res.text(), /Kettenfett|Operator/);
        }
    } finally {
        await srv.stop();
    }
});


test('throttle: correct credentials always pass', async () => {
    const srv = await setup();
    try {
        // without Authorization: 401, not counted
        for (let i = 0; i < 5; i++) {
            const res = await req(srv.base, '/admin', {auth: null});
            assert.equal(res.status, 401);
            assert.equal(res.headers.get('www-authenticate'), 'Basic realm="Paceline admin", charset="UTF-8"');
        }
        for (let i = 1; i <= 10; i++) {
            const res = await req(srv.base, '/admin', {auth: WRONG});
            assert.equal(res.status, 401, `wrong login ${i}`);
        }
        const eleventh = await req(srv.base, '/admin', {auth: WRONG});
        assert.equal(eleventh.status, 429);
        assert.equal(eleventh.headers.get('retry-after'), '900');
        // a POST is throttled the same way, and changes nothing
        const post = await req(srv.base, '/admin/registration', {auth: WRONG, form: {state: 'closed'}});
        assert.equal(post.status, 429);
        assert.equal(srv.store.serverSettings().registration, null);
        // the right credentials from the same address pass
        assert.equal((await req(srv.base, '/admin')).status, 200);
        assert.equal((await req(srv.base, '/admin/registration', {form: {state: 'closed'}})).status, 200);
        assert.equal(srv.store.serverSettings().registration, 'closed');
        // another address is not throttled
        assert.equal((await req(srv.base, '/admin', {auth: WRONG, xff: '198.51.100.9'})).status, 401);
        // 15 minutes after the failures the address may try again
        srv.clock.now += 15 * 60 * 1000;
        assert.equal((await req(srv.base, '/admin', {auth: WRONG})).status, 401);
    } finally {
        await srv.stop();
    }
});


test('the list', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store);
        srv.store.create(newClub({id: CID2, name: 'Spokes & <Co>', tz: 'Europe/Berlin', now: T('2026-11-16T09:00:00Z')}));
        seedActive(srv.store, {id: CID3, name: 'Sprockets CC', createdAt: '2026-11-05T08:00:00.000Z'});
        srv.server.logs.put(CID, 'rollers', '1763280000000-1001.jsonl.gz', Buffer.alloc(3000));
        srv.clock.now = T('2026-11-16T09:30:00Z');
        srv.store.trash(CID3);
        srv.clock.now = START;

        const body = await adminPage(srv);
        assert.match(body, /<title>Paceline<\/title>/);
        assert.ok(textOf(body).includes('Your address as the server sees it: 203.0.113.7'), textOf(body));
        assert.doesNotMatch(body, /<script/i);

        const active = textOf(rowOf(body, CID));
        assert.match(active, /Kettenfett RC/);
        assert.match(active, /active/);
        assert.match(active, /2026-11-01 10:00/);
        // club file plus recordings (each counted rounded up to 4 KiB), in KB
        const kb = Math.ceil((Buffer.byteLength(JSON.stringify(srv.store.get(CID))) + 4096) / 1024);
        assert.ok(active.includes(`${kb} KB`), active);
        // Invite as Club: a form with an email field; no link button, no Change address of the club
        assert.match(rowOf(body, CID), new RegExp(`<form method="post" action="/admin/invite"><input type="hidden" name="cid" value="${CID}"><input type="email" name="email"[^>]* required[^>]*><button type="submit">Invite as Club</button></form>`));
        assert.match(rowOf(body, CID), /action="\/admin\/purge"/);
        assert.doesNotMatch(rowOf(body, CID), /action="\/admin\/(restore|link|resend|address)"/);

        const pending = rowOf(body, CID2);
        assert.match(pending, /Spokes &amp; &lt;Co&gt;/);
        assert.match(textOf(pending), /pending/);
        assert.match(textOf(pending), /2026-11-16 09:00/);
        assert.match(pending, new RegExp(`<form method="post" action="/admin/resend"><input type="hidden" name="cid" value="${CID2}"><button type="submit">Resend confirmation</button></form>`));
        assert.match(pending, /action="\/admin\/purge"/);
        assert.doesNotMatch(pending, /action="\/admin\/(restore|link|address|invite)"/);

        const trashed = textOf(rowOf(body, CID3));
        assert.match(trashed, /Sprockets CC/);
        assert.match(trashed, /deleted 2026-11-16 09:30/);
        assert.match(trashed, /2026-11-05 08:00/);
        assert.match(rowOf(body, CID3), /action="\/admin\/restore"/);
        assert.match(rowOf(body, CID3), /action="\/admin\/purge"/);
        assert.doesNotMatch(rowOf(body, CID3), /action="\/admin\/(link|address|resend|invite)"/);
        // a link no longer signs anyone in: the page offers none
        assert.doesNotMatch(body, /Show a new link once|action="\/admin\/link"/);

        // active, pending, trashed in that order
        assert.ok(body.indexOf(`club-${CID}"`) < body.indexOf(`club-${CID2}"`));
        assert.ok(body.indexOf(`club-${CID2}"`) < body.indexOf(`club-${CID3}"`));
        // no token on the page (the addresses are shown since the people came: the next test)
        assert.doesNotMatch(body, /\/m\/|\/t\/|\/i\//);
        // HEAD as GET
        assert.equal((await fetch(srv.base + '/admin', {method: 'HEAD', headers: {authorization: RIGHT}})).status, 200);
    } finally {
        await srv.stop();
    }
});


test('the clubs table names each club\'s Club people with their addresses; the People section lists Lena with Kettenfett RC (Club) and Spokesmen CC (Club)', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {teams: ['Rollers'], people: [LENA, TOM]});
        srv.store.createPerson(newPerson({id: MIA, name: 'Mia & <Co>', email: 'mia@example.org', now: START, confirmed: true}));
        srv.store.change(CID, c => {
            addMember(c, MIA, {role: 'team', teams: ['rollers']}, START);
        });
        srv.clock.now = T('2026-11-17T08:15:00Z');
        seedActive(srv.store, {id: CID2, name: 'Spokesmen CC', createdAt: '2026-11-03T10:00:00.000Z'});
        srv.store.changePerson(LENA, p => {
            p.usedAt = '2026-11-20T07:45:00.000Z';
        });
        seedPending(srv.store, {id: CID3, name: 'Sprockets CC', pid: 'w6x8y2z4k1', email: 'kai@example.org'});
        srv.clock.now = START;

        const body = await adminPage(srv);
        assert.doesNotMatch(body, /<script/i);
        // the clubs table: each club's Club people, name and address in full; a Team person is not one
        const kettenfett = textOf(rowOf(body, CID));
        assert.ok(kettenfett.includes('Lena <captain@example.org>') && kettenfett.includes('Tom <spokes@example.org>'), kettenfett);
        assert.ok(kettenfett.indexOf('Lena <') < kettenfett.indexOf('Tom <'), 'in members order');
        assert.doesNotMatch(kettenfett, /Mia|mia@/);
        assert.ok(textOf(rowOf(body, CID2)).includes('Lena <captain@example.org>'));
        assert.doesNotMatch(textOf(rowOf(body, CID2)), /Tom/);
        assert.ok(textOf(rowOf(body, CID3)).includes('Tom <kai@example.org>'), 'a pending club: the person who registered it');
        assert.match(body, /<th>Club people<\/th>/);

        // the People section, after Clubs: name, address, clubs with the role, created, last used, Change address
        assert.match(body, /<h2>Clubs<\/h2>[\s\S]*<h2>People<\/h2>[\s\S]*<h2>Database<\/h2>/);
        const lena = personRowOf(body, LENA);
        const text = textOf(lena);
        assert.ok(text.includes('Lena'), text);
        assert.ok(text.includes('captain@example.org'), text);
        assert.ok(text.includes('Kettenfett RC (Club), Spokesmen CC (Club)'), text);
        assert.ok(text.includes('2026-11-16 10:00'), 'created');
        assert.ok(text.includes('2026-11-20 07:45'), 'last used');
        assert.match(lena, new RegExp(`<form method="post" action="/admin/person/address"><input type="hidden" name="pid" value="${LENA}"><input type="email" name="email"[^>]* required[^>]*><button type="submit">Change address</button></form>`));
        // Mia: escaped, her Team role with its teams
        const mia = personRowOf(body, MIA);
        assert.match(mia, /Mia &amp; &lt;Co&gt;/);
        assert.ok(textOf(mia).includes('Kettenfett RC (Team (Rollers))'), textOf(mia));
        assert.ok(textOf(personRowOf(body, TOM)).includes('Kettenfett RC (Club)'));
        // the person who registered a pending club: in no active club yet
        const starter = textOf(personRowOf(body, 'w6x8y2z4k1'));
        assert.ok(starter.includes('kai@example.org') && !starter.includes('Sprockets'), starter);
        // oldest first
        assert.ok(body.indexOf(`person-${LENA}"`) < body.indexOf(`person-${MIA}"`));
        // no token on the page; the addresses never go to a cache
        assert.doesNotMatch(body, /\/m\/|\/t\/|\/i\//);
        assert.equal((await req(srv.base, '/admin')).headers.get('cache-control'), 'no-store');
    } finally {
        await srv.stop();
    }
});


const CONFIRM_RE = /https:\/\/ttt-beta\.example\.org\/t\/([A-Za-z0-9_-]{22})/;
const DISCORD = {id: '80351110224678912', at: '2026-11-10T10:00:00.000Z'};
const GOOGLE = {sub: '109876543210987654321', at: '2026-11-11T10:00:00.000Z'};

// A /manage GET with a club cookie: the status and where it leads.
async function manage(srv, cookie) {
    const res = await req(srv.base, '/manage', {auth: null, cookie});
    return [res.status, res.headers.get('location')];
}


test('Change address of a person: the new address confirms; every device of the person ends; Discord and Google removed; the old address hears of it; logged on the person', async () => {
    const srv = await setup({env: {...ENV, PRIVACY_CONTACT: 'privacy@example.org'}});
    try {
        // Lena in two clubs, Tom a second Club person of the first: the change is Lena's
        seedActive(srv.store, {people: [LENA, TOM]});
        seedActive(srv.store, {id: CID2, name: 'Spokesmen CC'});
        const tom = structuredClone(srv.store.person(TOM));
        const phone = deviceCookie(srv.store);
        const laptop = deviceCookie(srv.store, LENA, CID2);
        srv.store.changePerson(LENA, p => {
            p.discord = {...DISCORD};
            p.google = {...GOOGLE};
        });
        // delete confirmations Lena asked for in both clubs, and Tom's in the first
        srv.store.change(CID, c => {
            addConfirm(c, {action: 'delete', by: LENA}, START);
            addConfirm(c, {action: 'delete', by: TOM}, START);
        });
        srv.store.change(CID2, c => {
            addConfirm(c, {action: 'delete', by: LENA}, START);
        });
        assert.deepEqual(await manage(srv, phone), [200, null]);
        const clubs = [CID, CID2].map(cid => structuredClone(srv.store.get(cid)));

        const logFrom = captured.length;
        const res = await req(srv.base, '/admin/person/address', {form: {pid: LENA, email: ' New@Example.org '}});
        assert.equal(res.status, 200);
        const body = await res.text();
        // the address in full, as it was mailed (trimmed, the domain in its ASCII form): the operator sees a typo
        assert.ok(textOf(body).includes('A confirmation went to New@example.org. Once it is confirmed, it is the address of Lena: every device of theirs is signed out, and Discord and Google are removed.'), textOf(body));
        assert.doesNotMatch(body, /\/t\//i, 'no confirmation link on the page');
        // nothing changes before the new address confirms itself
        let lena = srv.store.person(LENA);
        assert.equal(lena.email, 'captain@example.org');
        assert.deepEqual(kinds(lena), ['device/', 'device/', 'email/']);
        assert.equal(lena.tokens.find(x => x.kind === 'email').byOperator, true);
        assert.equal(lena.tokens.find(x => x.kind === 'email').email, 'New@example.org', 'trimmed, the domain in its ASCII form');
        assert.deepEqual([CID, CID2].map(cid => srv.store.get(cid)), clubs, 'nothing on the clubs');
        assert.ok(captured.includes(`paceline-server: admin: address of person ${LENA}`), 'the server log names the id');
        assert.equal(srv.mailer.sent.length, 1);
        const [m0] = srv.mailer.sent;
        assert.deepEqual({kind: m0.kind, to: m0.to, budget: m0.budget, subject: m0.subject}, {
            kind: 'new-address', to: 'New@example.org', budget: 'other',
            subject: 'Paceline: confirm the new address of your account',
        });
        const tok = CONFIRM_RE.exec(m0.text)?.[1];
        assert.ok(tok, m0.text);
        assert.deepEqual(await manage(srv, phone), [200, null], 'the devices work until it is confirmed');

        // a GET only shows the button
        assert.equal((await req(srv.base, `/t/${tok}`, {auth: null})).status, 200);
        assert.equal(srv.store.person(LENA).email, 'captain@example.org');
        const done = await fetch(`${srv.base}/t/${tok}`, {method: 'POST', redirect: 'manual'});
        assert.equal(done.status, 200);
        assert.match(textOf(await done.text()), /The address is changed\. Every device was signed out: sign in with this address on the start page\./);
        lena = srv.store.person(LENA);
        assert.equal(lena.email, 'New@example.org');
        assert.deepEqual(kinds(lena), [], 'every device ended, the email token used');
        assert.equal(lena.discord, null, 'Discord removed');
        assert.equal(lena.google, null, 'Google removed');
        assert.equal(lena.idleFrom, iso(START), 'she lost her devices now');
        assert.deepEqual(lena.log.at(-1), {at: iso(START), what: 'operator-address', by: null}, 'logged on the person, no address in it');
        assert.ok(!lena.log.some(e => e.what === 'address-changed'));
        // I1: her delete confirmations end in every club, in the same write; Tom's stays
        assert.deepEqual(srv.store.get(CID).tokens.filter(x => x.kind === 'confirm').map(x => x.by), [TOM]);
        assert.deepEqual(srv.store.get(CID2).tokens.filter(x => x.kind === 'confirm'), []);
        assert.deepEqual(srv.store.get(CID).members, clubs[0].members, 'still Club');
        assert.deepEqual(srv.store.get(CID).log, clubs[0].log, 'nothing in the club logs');
        assert.deepEqual(srv.store.get(CID2).log, clubs[1].log);
        assert.deepEqual(srv.store.person(TOM), tom, 'Tom, the second Club person, untouched');
        assert.deepEqual(await manage(srv, phone), [303, '/']);
        assert.deepEqual(await manage(srv, laptop), [303, '/']);
        // the old address hears (best effort)
        assert.equal(srv.mailer.sent.length, 2);
        const m1 = srv.mailer.sent[1];
        assert.deepEqual({kind: m1.kind, to: m1.to, budget: m1.budget}, {kind: 'address-changed', to: 'captain@example.org', budget: 'other'});
        assert.match(m1.text, /N…@example\.org/);
        assert.doesNotMatch(m1.text, /New@example\.org/);
        assert.equal((await fetch(`${srv.base}/t/${tok}`, {method: 'POST', redirect: 'manual'})).status, 404, 'once');
        // a sign-in mail now goes to the new address
        await fetch(`${srv.base}/signin`, {method: 'POST', redirect: 'manual', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: 'email=new%40example.org'});
        await new Promise(r => setImmediate(r));
        assert.equal(srv.mailer.sent.at(-1).to, 'New@example.org');
        assert.ok(!captured.slice(logFrom).some(l => l.includes(tok) || /captain@|new@/i.test(l)), 'no token or address in the log');
    } finally {
        await srv.stop();
    }
});


test('I3: change address again: the earlier confirmation dies, a captain\'s own stays; the flash shows the address in full', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store);
        const phone = deviceCookie(srv.store);
        // Lena's own address change, waiting for its new address
        srv.store.changePerson(LENA, p => {
            addEmailToken(p, 'lena.new@example.org', START, newToken());
        });
        const r1 = await req(srv.base, '/admin/person/address', {form: {pid: LENA, email: 'captian@example.net'}});
        assert.equal(r1.status, 200);
        assert.ok(textOf(await r1.text()).includes('A confirmation went to captian@example.net. Once it is confirmed'), 'the typo shows');
        const first = CONFIRM_RE.exec(srv.mailer.sent.at(-1).text)[1];
        const r2 = await req(srv.base, '/admin/person/address', {form: {pid: LENA, email: 'captain@example.net'}});
        assert.equal(r2.status, 200);
        const body2 = await r2.text();
        assert.ok(textOf(body2).includes('A confirmation went to captain@example.net. Once it is confirmed'));
        assert.doesNotMatch(body2, /\/t\//, 'no confirmation link on the page');
        const second = CONFIRM_RE.exec(srv.mailer.sent.at(-1).text)[1];
        const emails = srv.store.person(LENA).tokens.filter(x => x.kind === 'email');
        assert.deepEqual(emails.map(x => [x.email, x.byOperator === true]).sort(), [['captain@example.net', true], ['lena.new@example.org', false]]);
        // twenty hours later the mistyped address's link changes nothing
        srv.clock.now = START + 20 * 3600 * 1000;
        const dead = await fetch(`${srv.base}/t/${first}`, {method: 'POST', redirect: 'manual'});
        assert.equal(dead.status, 404);
        assert.equal(srv.store.person(LENA).email, 'captain@example.org');
        assert.deepEqual(await manage(srv, phone), [200, null], 'no device ended');
        const done = await fetch(`${srv.base}/t/${second}`, {method: 'POST', redirect: 'manual'});
        assert.equal(done.status, 200);
        assert.equal(srv.store.person(LENA).email, 'captain@example.net');
        assert.ok(!captured.some(l => /captian@|captain@example\.net/.test(l)), 'no address in the server log');
    } finally {
        await srv.stop();
    }
});


test('change address: a bad address, a person who no longer exists, mail refused or off', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {people: [LENA, TOM]});
        const before = structuredClone(srv.store.person(LENA));

        for (const email of ['', 'not an address', 'captain@']) {
            const res = await req(srv.base, '/admin/person/address', {form: {pid: LENA, email}});
            assert.equal(res.status, 400, email);
            assert.ok(textOf(await res.text()).includes('Enter an e-mail address in Latin letters, digits and dots before the @.'));
        }
        for (const pid of ['q7d2m4x9k3', 'not a pid', '']) {
            const res = await req(srv.base, '/admin/person/address', {form: {pid, email: 'new@example.org'}});
            assert.equal(res.status, 404, pid);
            assert.match(textOf(await res.text()), /This person no longer exists\./);
        }
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(srv.store.person(LENA), before);
        assert.deepEqual(srv.store.person(TOM).tokens, []);

        // an internationalized domain is mailed in its ASCII form
        assert.equal((await req(srv.base, '/admin/person/address', {form: {pid: LENA, email: 'eva@bücher.de'}})).status, 200);
        assert.equal(srv.mailer.sent[0].to, 'eva@xn--bcher-kva.de');

        // refused: nothing stored (the earlier token stays as it was), and the page says so
        srv.mailer.refuse = true;
        const stored = structuredClone(srv.store.person(LENA));
        const refused = await req(srv.base, '/admin/person/address', {form: {pid: LENA, email: 'other@example.org'}});
        assert.equal(refused.status, 503);
        assert.match(textOf(await refused.text()), /No mail went out: the server cannot send mail right now\. Nothing changed\./);
        assert.deepEqual(srv.store.person(LENA), stored, 'I2: her tokens and log as they were');
    } finally {
        await srv.stop();
    }
    // mail off
    const off = await startServer({env: ADMIN, clock: {now: START}});
    try {
        seedActive(off.store);
        const res = await req(off.base, '/admin/person/address', {form: {pid: LENA, email: 'new@example.org'}});
        assert.equal(res.status, 503);
        assert.deepEqual(kinds(off.store.person(LENA)), []);
    } finally {
        await off.stop();
    }
});


const I_RE = /https:\/\/ttt-beta\.example\.org\/i\/([A-Za-z0-9_-]{22})/;
const KAI = 'k2a9r4b7c1';

// Lena's settings page (her device in Kettenfett RC): its visible text.
async function settingsText(srv, cookie) {
    const res = await req(srv.base, '/manage/settings', {auth: null, cookie});
    assert.equal(res.status, 200);
    return textOf(await res.text());
}


test('Invite to a club mails a Club invite to the address; opening it and Join makes that person Club', async () => {
    const srv = await setup({env: {...ENV, PRIVACY_CONTACT: 'privacy@example.org'}});
    try {
        seedActive(srv.store, {teams: ['Rollers']});
        const lena = deviceCookie(srv.store);
        const logFrom = captured.length;
        const res = await req(srv.base, '/admin/invite', {form: {cid: CID, email: ' Kai@Example.org '}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes('An invite to Kettenfett RC as Club went to Kai@example.org.'), textOf(body));
        assert.doesNotMatch(body, /\/i\//, 'no invite link on the page');
        // the invite: Club, by nobody (the operator), to the address
        const club = srv.store.get(CID);
        assert.equal(club.invites.length, 1);
        const [inv] = club.invites;
        assert.deepEqual({role: inv.role, teams: inv.teams, by: inv.by, to: inv.to, createdAt: inv.createdAt, expiresAt: inv.expiresAt},
            {role: 'club', teams: [], by: null, to: 'Kai@example.org', createdAt: iso(START), expiresAt: iso(START + 7 * 86400000)});
        assert.deepEqual(club.log.at(-1), {at: iso(START), what: 'operator-invite', label: 'Club', by: null});
        // the mail: 'invite' from the operator, budget 'other'; not on the club's 10 a day
        assert.equal(srv.mailer.sent.length, 1);
        const [mail] = srv.mailer.sent;
        assert.deepEqual({kind: mail.kind, to: mail.to, budget: mail.budget, subject: mail.subject},
            {kind: 'invite', to: 'Kai@example.org', budget: 'other', subject: 'Paceline: join Kettenfett RC'});
        assert.ok(mail.text.includes('The Paceline operator invites you to Kettenfett RC on Paceline as Club.'), mail.text);
        const tok = I_RE.exec(mail.text)?.[1];
        assert.ok(tok, mail.text);
        assert.equal(srv.server.web.invitesMailed.count(CID, START, 86400000), 0, 'the club\'s 10 a day untouched');
        assert.ok(captured.includes(`paceline-server: admin: invite to ${CID}`));
        assert.ok(!captured.slice(logFrom).some(l => l.includes(tok) || /kai@/i.test(l)), 'no token or address in the log');
        // the club's activity names the operator's invite
        assert.ok((await settingsText(srv, lena)).includes('Operator invite: Club'));

        // Kai, signed in to an account of his own, opens it and joins as Club
        seedPerson(srv.store, {pid: KAI, name: 'Kai', email: 'kai@example.org'});
        const kai = deviceCookie(srv.store, KAI, CID).split('; ')[0];
        const ask = await req(srv.base, `/i/${tok}`, {auth: null, cookie: kai});
        assert.equal(ask.status, 200);
        assert.ok(textOf(await ask.text()).includes('Join Kettenfett RC as Club?'));
        const join = await req(srv.base, `/i/${tok}`, {auth: null, cookie: kai, form: {}});
        assert.equal(join.status, 303);
        assert.deepEqual(srv.store.get(CID).members.find(m => m.pid === KAI), {pid: KAI, role: 'club', teams: [], at: iso(START)});
        assert.deepEqual(srv.store.get(CID).invites, []);
        assert.ok((await settingsText(srv, lena)).includes('Kai: Joined as Club'));
    } finally {
        await srv.stop();
    }
});


test('Invite to a club: I2 a refused mail leaves no open invite and no log line; a bad address, a club that is not active, 10 open invites', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store);
        seedPending(srv.store);
        seedActive(srv.store, {id: CID3, name: 'Sprockets CC'});
        srv.store.trash(CID3);

        srv.mailer.refuse = true;
        const before = structuredClone(srv.store.get(CID));
        const refused = await req(srv.base, '/admin/invite', {form: {cid: CID, email: 'kai@example.org'}});
        assert.equal(refused.status, 503);
        assert.match(textOf(await refused.text()), /No mail went out: the server cannot send mail right now\. Nothing changed\./);
        assert.deepEqual(srv.store.get(CID), before, 'no invite, no log line');
        srv.mailer.refuse = false;

        for (const email of ['', 'not an address', 'kai@']) {
            const res = await req(srv.base, '/admin/invite', {form: {cid: CID, email}});
            assert.equal(res.status, 400, email);
            assert.ok(textOf(await res.text()).includes('Enter an e-mail address in Latin letters, digits and dots before the @.'));
        }
        for (const cid of [CID2, CID3, 'zzzzzzzzzz', '']) {
            const res = await req(srv.base, '/admin/invite', {form: {cid, email: 'kai@example.org'}});
            assert.equal(res.status, 404, cid);
            assert.match(textOf(await res.text()), /This club no longer exists\./);
        }
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(srv.store.get(CID), before);
        assert.deepEqual(srv.store.getAny(CID2).invites, []);

        // the club's cap of 10 open invites holds for the operator too
        for (let i = 0; i < 10; i++) {
            assert.equal((await req(srv.base, '/admin/invite', {form: {cid: CID, email: `kai${i}@example.org`}})).status, 200, String(i));
        }
        const full = await req(srv.base, '/admin/invite', {form: {cid: CID, email: 'kai10@example.org'}});
        assert.equal(full.status, 409);
        assert.ok(textOf(await full.text()).includes('Kettenfett RC has 10 open invites already. Nothing changed.'));
        assert.equal(srv.store.get(CID).invites.length, 10);
        assert.equal(srv.mailer.sent.length, 10);
    } finally {
        await srv.stop();
    }
    // mail off: nothing stored
    const off = await startServer({env: ADMIN, clock: {now: START}});
    try {
        seedActive(off.store);
        const res = await req(off.base, '/admin/invite', {form: {cid: CID, email: 'kai@example.org'}});
        assert.equal(res.status, 503);
        assert.deepEqual(off.store.get(CID).invites, []);
    } finally {
        await off.stop();
    }
});


test('resend confirmation: a pending club gets a new registration link, mailed to its starter', async () => {
    const srv = await setup();
    try {
        seedPending(srv.store);
        srv.store.change(CID2, c => {
            addLink(c, START);
        });
        const res = await req(srv.base, '/admin/resend', {form: {cid: CID2}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes('A new registration link for Spokesmen CC went to s…@example.org.'), textOf(body));
        assert.doesNotMatch(body, /\/m\//);
        // the flash masks the address (the People section lists it in full since Task 9)
        assert.match(body, /<p class="ok">A new registration link for Spokesmen CC went to s…@example\.org\.<\/p>/);
        assert.equal(srv.mailer.sent.length, 1);
        const [mail] = srv.mailer.sent;
        assert.deepEqual({kind: mail.kind, to: mail.to, budget: mail.budget, subject: mail.subject}, {
            kind: 'confirm-club', to: 'second@example.org', budget: 'new', subject: 'Paceline: confirm your club Spokesmen CC',
        });
        const tok = LINK_RE.exec(mail.text)?.[1];
        assert.ok(tok, mail.text);
        assert.deepEqual(kinds(srv.store.getAny(CID2)), ['link/pending', 'link/pending']);
        assert.ok(captured.includes(`paceline-server: admin: confirmation resent for ${CID2}`));
        assert.ok(!captured.some(l => l.includes(tok)), 'no token in the log');

        // it works: the club starts, its starter is confirmed and this browser is signed in as him
        const started = await fetch(`${srv.base}/m/${tok}`, {method: 'POST', redirect: 'manual'});
        assert.equal(started.status, 303);
        assert.equal(srv.store.get(CID2).status, 'active');
        assert.deepEqual(kinds(srv.store.get(CID2)), ['link/active']);
        assert.deepEqual(kinds(srv.store.person(TOM)), ['device/']);
        assert.ok(srv.store.person(TOM).confirmedAt);
        const cookie = started.headers.getSetCookie().find(l => l.startsWith('__Host-pl_me=')).split(';')[0];
        assert.deepEqual(await manage(srv, cookie), [200, null]);

        // an active, trashed or unknown club gets nothing; nor a pending one whose starter is gone
        seedActive(srv.store);
        seedActive(srv.store, {id: CID3, name: 'Sprockets CC'});
        srv.store.trash(CID3);
        seedPending(srv.store, {id: 'h8j4n6c2b7', name: 'Draft Dodgers'});
        srv.store.change('h8j4n6c2b7', c => {
            c.startedBy = null;
        });
        for (const cid of [CID2, CID, CID3, 'h8j4n6c2b7', 'zzzzzzzzzz', '']) {
            const r = await req(srv.base, '/admin/resend', {form: {cid}});
            assert.equal(r.status, 404, cid);
        }
        assert.equal(srv.mailer.sent.length, 1);

        // refused: no new link stays
        seedPending(srv.store, {id: 'q7d2m4x9k3', name: 'Chainring CC', pid: 'w6x8y2z4k1', email: 'third@example.org'});
        srv.mailer.refuse = true;
        const refused = await req(srv.base, '/admin/resend', {form: {cid: 'q7d2m4x9k3'}});
        assert.equal(refused.status, 503);
        assert.match(textOf(await refused.text()), /No mail went out: the server cannot send mail right now\. Nothing changed\./);
        assert.deepEqual(srv.store.getAny('q7d2m4x9k3').tokens, []);
    } finally {
        await srv.stop();
    }
});


test('restore: members whose person exists come back; club-back mailed to every Club person (no device ends, no link is shown)', async () => {
    const srv = await setup({env: {...ENV, PRIVACY_CONTACT: 'privacy@example.org'}});
    try {
        seedActive(srv.store, {teams: ['Rollers'], people: [LENA, TOM]});
        // a third member whose account is gone by the restore
        srv.store.createPerson(newPerson({id: 'w6x8y2z4k1', name: 'Mia', email: 'mia@example.org', now: START, confirmed: true}));
        srv.store.change(CID, c => {
            addMember(c, 'w6x8y2z4k1', {role: 'team', teams: ['rollers']}, START);
        });
        const cookie = deviceCookie(srv.store);
        srv.store.change(CID, c => {
            addLink(c, START);
            addConfirm(c, {action: 'delete', by: LENA}, START);
        });
        assert.deepEqual(await manage(srv, cookie), [200, null], 'signed in before the delete');
        const logs = path.join(srv.dataDir, 'logs', CID, 'rollers');
        srv.server.logs.put(CID, 'rollers', '1763280000000-1001.jsonl.gz', Buffer.from('x'));
        srv.store.trash(CID);
        srv.store.changeTogether({pid: 'w6x8y2z4k1', dropPerson: true}, () => {});
        srv.clock.now += 3600000;

        const res = await req(srv.base, '/admin/restore', {form: {cid: CID}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.doesNotMatch(body, LINK_RE);
        assert.doesNotMatch(body, /\/m\//);
        assert.ok(textOf(body).includes('Kettenfett RC is restored. A mail told its Club people that it is back.'), textOf(body));

        const club = srv.store.get(CID);
        assert.equal(club.status, 'active');
        assert.deepEqual(kinds(club), [], 'every link and confirmation ended, no new link');
        assert.deepEqual(club.members.map(m => m.pid), [LENA, TOM], 'Mia\'s account is gone: she is not brought back');
        assert.equal(club.support, null);
        assert.deepEqual(club.log.at(-1), {at: iso(START + 3600000), what: 'club-restored', by: null}, 'M8: by the operator');
        assert.ok(fs.existsSync(path.join(logs, '1763280000000-1001.jsonl.gz')), 'recordings back');
        assert.deepEqual(srv.server.logs.list(CID).map(r => r.file), ['1763280000000-1001.jsonl.gz'], 'and in the index');
        assert.equal(srv.store.gone(CID), false);
        assert.deepEqual(srv.store.trashed(), []);

        // Lena's device was never the club's: it opens the club again
        assert.deepEqual(await manage(srv, cookie), [200, null]);
        assert.deepEqual(srv.store.clubsOf(LENA).map(c => c.cid), [CID]);
        // the mail to every Club person: the club is back, sign in at the start page; no token in it
        assert.deepEqual(srv.mailer.sent.map(m => m.to), ['captain@example.org', 'spokes@example.org']);
        const [mail] = srv.mailer.sent;
        assert.deepEqual({kind: mail.kind, to: mail.to, budget: mail.budget, subject: mail.subject}, {
            kind: 'club-back', to: 'captain@example.org', budget: 'other', subject: 'Paceline: Kettenfett RC is back',
        });
        assert.equal(mail.text, 'Kettenfett RC is back on Paceline: the operator restored it. Sign in at the start page:\n\n'
            + 'https://ttt-beta.example.org/\n\n'
            + 'Sign in there with this address: we mail you a link and a code.\n\n'
            + 'Not you? Contact privacy@example.org.\n');
        assert.ok(mail.html.includes('href="https://ttt-beta.example.org/"'));
        assert.doesNotMatch(mail.text, /\/m\/|\/t\/|[A-Za-z0-9_-]{22}/);
        assert.doesNotMatch(mail.html, /\/m\/|\/t\//);
        assert.ok(captured.includes(`paceline-server: admin: ${CID} restored`));

        // restoring again: not in the trash
        const again = await req(srv.base, '/admin/restore', {form: {cid: CID}});
        assert.equal(again.status, 404);
    } finally {
        await srv.stop();
    }
});


test('restore: mail refused, the page says so; a failed restore shows why', async () => {
    const srv = await setup({refuse: true});
    try {
        seedActive(srv.store);
        srv.store.trash(CID);
        const res = await req(srv.base, '/admin/restore', {form: {cid: CID}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.doesNotMatch(body, LINK_RE);
        assert.ok(textOf(body).includes('Kettenfett RC is restored. No mail went out: tell the club yourself that it is back.'), textOf(body));
        assert.match(body, /<p class="warn">Kettenfett RC is restored\./);
        assert.deepEqual(kinds(srv.store.get(CID)), []);

        seedActive(srv.store, {id: CID2, name: 'Spokesmen CC'});
        srv.store.trash(CID2);
        // paceline.db refuses the club row (a full disk)
        const undo = refuseWrites(srv.server.db, 'clubs', ['INSERT']);
        let failed;
        try {
            failed = await req(srv.base, '/admin/restore', {form: {cid: CID2}});
        } finally {
            undo();
        }
        assert.equal(failed.status, 409);
        const text = textOf(await failed.text());
        assert.match(text, /test: write refused/);
        assert.doesNotMatch(text, /\/m\//);
        assert.deepEqual(srv.store.trashed().map(x => x.id), [CID2]);
        assert.equal(srv.store.get(CID2), null);
        assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM trash'), [{cid: CID2}]);
    } finally {
        await srv.stop();
    }
});


test('restore: when the reset does not fit, nothing is restored', async () => {
    const srv = await setup();
    try {
        // a club without tokens (the reset removes every token, which would make room), padded to 10
        // bytes under the cap: the reset adds a log entry. Lena is its Club person, so the restore
        // asks for no address.
        const fat = activeClub({id: CID});
        seedPerson(srv.store);
        addMember(fat, LENA, {role: 'club'}, START);
        srv.store.create(fat);
        srv.store.change(CID, c => {
            c.log.push({at: iso(START), what: 'upload', label: ''});
        });
        const size = () => Buffer.byteLength(JSON.stringify(srv.store.get(CID)));
        srv.store.change(CID, c => {
            c.log.at(-1).label = 'x'.repeat(MAX_CLUB_BYTES - 10 - size());
        });
        assert.equal(size(), MAX_CLUB_BYTES - 10);
        srv.store.trash(CID);
        const res = await req(srv.base, '/admin/restore', {form: {cid: CID}});
        assert.equal(res.status, 409);
        const body = await res.text();
        assert.match(textOf(body), /The club is at its size limit/);
        assert.doesNotMatch(body, LINK_RE);
        // still in the trash, no mail
        assert.equal(srv.store.get(CID), null);
        assert.deepEqual(srv.store.trashed().map(x => x.id), [CID]);
        assert.equal(srv.mailer.sent.length, 0);
    } finally {
        await srv.stop();
    }
});


test('restore of a club with no Club person left asks for an address; with one it restores and mails the invite', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {teams: ['Rollers']});
        srv.store.createPerson(newPerson({id: MIA, name: 'Mia', email: 'mia@example.org', now: START, confirmed: true}));
        srv.store.change(CID, c => {
            addMember(c, MIA, {role: 'team', teams: ['rollers']}, START);
        });
        srv.store.trash(CID);
        // Lena, its only Club person, deletes her account
        srv.store.changeTogether({pid: LENA, dropPerson: true}, () => {});

        // without an address: a page that asks for one; nothing restored, no mail
        const ask = await req(srv.base, '/admin/restore', {form: {cid: CID}});
        assert.equal(ask.status, 400);
        const askBody = await ask.text();
        assert.ok(textOf(askBody).includes('No Club person of Kettenfett RC is left. Give an address: the club is restored and an invite as Club goes there.'), textOf(askBody));
        assert.match(askBody, new RegExp(`<form method="post" action="/admin/restore"><input type="hidden" name="cid" value="${CID}"><input type="email" name="email"[^>]* required[^>]*><button type="submit">Restore and invite</button></form>`));
        assert.doesNotMatch(askBody, /<script/i);
        assert.deepEqual(srv.store.trashed().map(x => x.id), [CID]);
        assert.equal(srv.store.get(CID), null);
        // a bad address: asked again, nothing restored
        const bad = await req(srv.base, '/admin/restore', {form: {cid: CID, email: 'not an address'}});
        assert.equal(bad.status, 400);
        const badText = textOf(await bad.text());
        assert.ok(badText.includes('Enter an e-mail address in Latin letters, digits and dots before the @.') && badText.includes('No Club person of Kettenfett RC is left.'), badText);
        assert.deepEqual(srv.store.trashed().map(x => x.id), [CID]);
        assert.equal(srv.mailer.sent.length, 0);

        // with an address: restored with Mia, and an operator invite as Club goes to it
        const res = await req(srv.base, '/admin/restore', {form: {cid: CID, email: 'kai@example.org'}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes('Kettenfett RC is restored. An invite as Club went to kai@example.org.'), textOf(body));
        assert.doesNotMatch(body, /\/i\//);
        const club = srv.store.get(CID);
        assert.equal(club.status, 'active');
        assert.deepEqual(club.members.map(m => [m.pid, m.role]), [[MIA, 'team']]);
        assert.deepEqual(club.invites.map(inv => [inv.role, inv.by, inv.to]), [['club', null, 'kai@example.org']]);
        assert.deepEqual(club.log.slice(-2).map(e => [e.what, e.label ?? null, e.by]), [['club-restored', null, null], ['operator-invite', 'Club', null]]);
        // the invite mail only: no Club person is left to hear that it is back
        assert.deepEqual(srv.mailer.sent.map(m => [m.kind, m.to, m.budget]), [['invite', 'kai@example.org', 'other']]);
        assert.ok(srv.mailer.sent[0].text.includes('The Paceline operator invites you to Kettenfett RC on Paceline as Club.'));
        assert.ok(captured.includes(`paceline-server: admin: ${CID} restored`));
        assert.ok(captured.includes(`paceline-server: admin: invite to ${CID}`));
    } finally {
        await srv.stop();
    }
});


test('Fix 1: restore with the address of Mia, its Team member: her Join of the operator invite makes her Club; an invite from before the trash is dead', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {teams: ['Rollers']});
        srv.store.createPerson(newPerson({id: MIA, name: 'Mia', email: 'mia@example.org', now: START, confirmed: true}));
        srv.store.change(CID, c => {
            addMember(c, MIA, {role: 'team', teams: ['rollers']}, START);
        });
        // a captain's invite from before the trash
        const old = newToken();
        srv.store.change(CID, c => {
            addInvite(c, {role: 'club', teams: [], by: LENA, to: 'kai@example.org'}, START, old);
        });
        srv.store.trash(CID);
        srv.store.changeTogether({pid: LENA, dropPerson: true}, () => {});

        const res = await req(srv.base, '/admin/restore', {form: {cid: CID, email: 'mia@example.org'}});
        assert.equal(res.status, 200);
        assert.ok(textOf(await res.text()).includes('Kettenfett RC is restored. An invite as Club went to mia@example.org.'));
        assert.deepEqual(srv.store.get(CID).invites.map(i => [i.role, i.by, i.to]), [['club', null, 'mia@example.org']], 'the old invite ended');
        const mia = deviceCookie(srv.store, MIA, CID).split('; ')[0];
        // the old link is dead
        const dead = await req(srv.base, `/i/${old.token}`, {auth: null, cookie: mia});
        assert.equal(dead.status, 404);
        assert.ok(textOf(await dead.text()).includes('This invite is no longer valid. Ask the club for a new one.'));

        const tok = I_RE.exec(srv.mailer.sent.at(-1).text)?.[1];
        assert.ok(tok);
        const ask = await req(srv.base, `/i/${tok}`, {auth: null, cookie: mia});
        assert.equal(ask.status, 200);
        assert.ok(textOf(await ask.text()).includes('Join Kettenfett RC as Club?'));
        const join = await req(srv.base, `/i/${tok}`, {auth: null, cookie: mia, form: {}});
        assert.equal(join.status, 303);
        const club = srv.store.get(CID);
        assert.deepEqual(club.members.map(m => [m.pid, m.role, m.teams]), [[MIA, 'club', []]], 'Mia is the club\'s Club person');
        assert.deepEqual(club.invites, [], 'the invite is used');
        assert.deepEqual(club.log.at(-1), {at: iso(START), what: 'role', label: 'Club', by: MIA, whom: MIA});
    } finally {
        await srv.stop();
    }
});


test('restore with no Club person left: mail off asks again and restores nothing; a refused invite mail restores the club without the invite and says so', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {people: [TOM]});
        srv.store.trash(CID);
        srv.store.changeTogether({pid: TOM, dropPerson: true}, () => {});

        srv.mailer.refuse = true;
        const res = await req(srv.base, '/admin/restore', {form: {cid: CID, email: 'kai@example.org'}});
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(textOf(body).includes('Kettenfett RC is restored, but no invite went out: the mail to kai@example.org was refused. Invite as Club again.'), textOf(body));
        assert.match(body, /<p class="warn">Kettenfett RC is restored, but/);
        const club = srv.store.get(CID);
        assert.equal(club.status, 'active');
        assert.deepEqual(club.invites, [], 'I2: no open invite');
        assert.equal(club.log.at(-1).what, 'club-restored', 'I2: no invite line');
    } finally {
        await srv.stop();
    }
    const off = await startServer({env: ADMIN, clock: {now: START}});
    try {
        seedActive(off.store, {people: [TOM]});
        off.store.trash(CID);
        off.store.changeTogether({pid: TOM, dropPerson: true}, () => {});
        const res = await req(off.base, '/admin/restore', {form: {cid: CID, email: 'kai@example.org'}});
        assert.equal(res.status, 503);
        const text = textOf(await res.text());
        assert.ok(text.includes('No mail went out: the server cannot send mail right now. Nothing changed.') && text.includes('No Club person of Kettenfett RC is left.'), text);
        assert.deepEqual(off.store.trashed().map(x => x.id), [CID]);
    } finally {
        await off.stop();
    }
});


test('purge frees the name, slugs stay retired', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store, {teams: ['Rollers']});
        assert.equal(srv.store.slugTaken('rollers'), true);
        // without confirm=1: a page that asks, nothing purged
        const ask = await req(srv.base, '/admin/purge', {form: {cid: CID}});
        assert.equal(ask.status, 200);
        const askBody = await ask.text();
        assert.match(askBody, new RegExp(`<form method="post" action="/admin/purge"><input type="hidden" name="cid" value="${CID}"><input type="hidden" name="confirm" value="1">`));
        assert.ok(srv.store.get(CID));

        const res = await req(srv.base, '/admin/purge', {form: {cid: CID, confirm: '1'}});
        assert.equal(res.status, 200);
        assert.match(textOf(await res.text()), /Kettenfett RC is purged/);
        assert.equal(srv.store.get(CID), null);
        assert.equal(srv.store.nameTaken('kettenfettrc'), false);
        assert.equal(srv.store.slugTaken('rollers'), true);
        assert.equal(srv.store.gone(CID), true);
        assert.equal(srv.store.person(LENA)?.email, 'captain@example.org', 'its people stay');

        // a trashed club: its name is free at once
        seedActive(srv.store, {id: CID2, name: 'Spokesmen CC'});
        srv.store.trash(CID2);
        assert.equal(srv.store.nameTaken('spokesmencc'), true);
        assert.equal((await req(srv.base, '/admin/purge', {form: {cid: CID2, confirm: '1'}})).status, 200);
        assert.equal(srv.store.nameTaken('spokesmencc'), false);
        assert.deepEqual(srv.store.trashed(), []);
        assert.deepEqual(rows(srv.server.db, 'SELECT cid FROM trash WHERE cid = ?', CID2), []);

        // a pending club (a squatted name or slot): gone at once
        srv.store.create(newClub({id: CID3, name: 'Sprockets CC', email: 'third@example.org', tz: 'Europe/Berlin', now: START}));
        assert.equal((await req(srv.base, '/admin/purge', {form: {cid: CID3, confirm: '1'}})).status, 200);
        assert.equal(srv.store.getAny(CID3), null);
        assert.equal(srv.store.pendingCount(), 0);

        // unknown
        assert.equal((await req(srv.base, '/admin/purge', {form: {cid: CID3, confirm: '1'}})).status, 404);
    } finally {
        await srv.stop();
    }
});


test('registration switch wins over REGISTRATION', async () => {
    const srv = await setup({env: {...ENV, REGISTRATION: 'closed'}});
    try {
        assert.match(textOf(await (await req(srv.base, '/register', {auth: null})).text()), /Registration is closed\./);
        assert.match(textOf(await adminPage(srv)), /Registration is closed \(REGISTRATION\)/);
        const res = await req(srv.base, '/admin/registration', {form: {state: 'open'}});
        assert.equal(res.status, 200);
        assert.match(textOf(await res.text()), /Registration is open \(set here\)/);
        assert.deepEqual(rows(srv.server.db, "SELECT value FROM settings WHERE name = 'registration'"), [{value: '"open"'}]);
        assert.match(await (await req(srv.base, '/register', {auth: null})).text(), /<form class="stack" method="post" action="\/register">/);

        assert.equal((await req(srv.base, '/admin/registration', {form: {state: 'closed'}})).status, 200);
        assert.match(textOf(await (await req(srv.base, '/register', {auth: null})).text()), /Registration is closed\./);
        assert.equal(srv.store.serverSettings().registration, 'closed');

        const bad = await req(srv.base, '/admin/registration', {form: {state: 'maybe'}});
        assert.equal(bad.status, 400);
        assert.equal(srv.store.serverSettings().registration, 'closed');
    } finally {
        await srv.stop();
    }
});


test('mail results', async () => {
    const srv = await setup();
    try {
        assert.match(textOf(await adminPage(srv)), /No mail results yet\./);
        srv.mailer.resultList.push(
            {at: T('2026-11-16T09:59:00Z'), kind: 'confirm-email', code: 250},
            {at: T('2026-11-16T09:58:00Z'), kind: 'confirm-club', code: 451},
            {at: T('2026-11-16T09:57:00Z'), kind: 'confirm-delete', code: 'network'},
        );
        const text = textOf(await adminPage(srv));
        assert.ok(text.includes('2026-11-16 09:59:00 confirm-email 250'), text);
        assert.ok(text.includes('2026-11-16 09:58:00 confirm-club 451'));
        assert.ok(text.includes('2026-11-16 09:57:00 confirm-delete network'));
        // at most 20
        srv.mailer.resultList.length = 0;
        for (let i = 0; i < 25; i++) {
            srv.mailer.resultList.push({at: START - i * 1000, kind: `kind${i}`, code: 250});
        }
        const many = await adminPage(srv);
        assert.match(many, /kind19</);
        assert.doesNotMatch(many, /kind20</);
    } finally {
        await srv.stop();
    }
    // mail off
    const off = await startServer({env: ADMIN});
    try {
        assert.match(textOf(await adminPage(off)), /Mail is off\./);
    } finally {
        await off.stop();
    }
});


test('the admin page shows the database size and the last dump, or its failure, and folders left to delete by hand', async () => {
    const clock = {now: zonedToUtc('2026-11-16', '03:10', 'Europe/Berlin')};
    const srv = await startServer({env: ADMIN, clock});
    try {
        const first = await adminPage(srv);
        const text = textOf(first);
        // between the clubs and the mail
        assert.match(first, /<h2>Clubs<\/h2>[\s\S]*<h2>Database<\/h2>[\s\S]*<h2>Mail<\/h2>/);
        assert.match(text, /paceline\.db holds \d+ KB\./);
        assert.ok(text.includes('No dump yet; the first is written after 03:00.'), text);
        assert.doesNotMatch(text, /Last dump|failed/);

        const blocker = path.join(srv.dataDir, 'dumps');
        fs.writeFileSync(blocker, 'in the way');
        assert.equal(srv.server.dumpJob.tick(), false);
        const failed = await adminPage(srv);
        assert.match(failed, /<p class="warn">The last dump failed at 2026-11-16 02:10 \(UTC\): /);
        assert.ok(textOf(failed).includes('No dump yet; the first is written after 03:00.'));

        fs.rmSync(blocker);
        clock.now += 3600 * 1000;
        assert.equal(srv.server.dumpJob.tick(), true);
        const done = textOf(await adminPage(srv));
        assert.match(done, /Last dump: 2026-11-16, \d+ KB\./);
        assert.doesNotMatch(done, /No dump yet|failed/);
        const kb = Math.ceil(fs.statSync(path.join(srv.dataDir, 'dumps', 'paceline-2026-11-16.db')).size / 1024);
        assert.ok(done.includes(`Last dump: 2026-11-16, ${kb} KB.`), done);
        assert.ok(done.includes(`paceline.db holds ${Math.ceil(srv.server.db.bytes() / 1024)} KB.`), done);
        assert.doesNotMatch(done, /still in the data folder/);

        // a folder an import or a restore left: a warning in the Database section while it is there
        fs.mkdirSync(path.join(srv.dataDir, 'imported-2026-11-16'));
        fs.mkdirSync(path.join(srv.dataDir, 'before-restore-2026-11-17-0930'));
        const left = await adminPage(srv);
        assert.match(left, /<h2>Database<\/h2>[\s\S]*<p class="warn">before-restore-2026-11-17-0930\/ is still in the data folder\. It holds old club data: delete it by hand within 7 days of 2026-11-17 \(see server\/README\.md\)\.<\/p>\n<p class="warn">imported-2026-11-16\/ is still in the data folder\. It holds old club data: delete it by hand within 7 days of 2026-11-16 \(see server\/README\.md\)\.<\/p>[\s\S]*<h2>Mail<\/h2>/);
        fs.rmSync(path.join(srv.dataDir, 'imported-2026-11-16'), {recursive: true});
        fs.rmSync(path.join(srv.dataDir, 'before-restore-2026-11-17-0930'), {recursive: true});
        assert.doesNotMatch(await adminPage(srv), /still in the data folder/);
    } finally {
        await srv.stop();
    }
});


test('cross-site POSTs refused; the basic-auth gate holds on /admin/person/address and /admin/invite; /admin/address answers 404', async () => {
    const srv = await setup();
    try {
        seedActive(srv.store);
        srv.store.create(newClub({id: CID2, name: 'Spokesmen CC', tz: 'Europe/Berlin', now: START}));
        seedActive(srv.store, {id: CID3, name: 'Sprockets CC', people: [TOM]});
        srv.store.trash(CID3);
        srv.store.changeTogether({pid: TOM, dropPerson: true}, () => {});
        const actions = [['/admin/registration', {state: 'closed'}], ['/admin/person/address', {pid: LENA, email: 'new@example.org'}],
            ['/admin/invite', {cid: CID, email: 'kai@example.org'}], ['/admin/restore', {cid: CID3, email: 'kai@example.org'}],
            ['/admin/resend', {cid: CID2}], ['/admin/purge', {cid: CID, confirm: '1'}]];
        const lena = structuredClone(srv.store.person(LENA));
        for (const [p, form] of actions) {
            const res = await req(srv.base, p, {form, site: 'cross-site'});
            assert.equal(res.status, 403, p);
            assert.doesNotMatch(await res.text(), /\/m\//);
        }
        // the login gate holds on every action: none without the login, none with a wrong one
        for (const [p, form] of actions) {
            for (const auth of [null, WRONG]) {
                const res = await req(srv.base, p, {form, auth, xff: '198.51.100.20'});
                assert.equal(res.status, 401, `${p} ${auth}`);
                assert.equal(res.headers.get('www-authenticate'), 'Basic realm="Paceline admin", charset="UTF-8"');
            }
        }
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(srv.store.getAny(CID2).tokens, []);
        assert.deepEqual(srv.store.person(LENA), lena, 'no address change asked');
        assert.deepEqual(srv.store.get(CID).invites, [], 'no invite');
        assert.deepEqual(srv.store.trashed().map(x => x.id), [CID3], 'not restored');
        // the link route and the club's Change address are gone
        assert.equal((await req(srv.base, '/admin/link', {form: {cid: CID}})).status, 404);
        assert.equal((await req(srv.base, '/admin/address', {form: {cid: CID, email: 'new@example.org'}})).status, 404);
        assert.equal(srv.mailer.sent.length, 0);
        assert.deepEqual(kinds(srv.store.person(LENA)), []);
        // Origin of another site, without Sec-Fetch-Site
        const other = await fetch(srv.base + '/admin/registration', {
            method: 'POST',
            headers: {authorization: RIGHT, origin: 'https://evil.example.org', 'content-type': 'application/x-www-form-urlencoded'},
            body: 'state=closed',
        });
        assert.equal(other.status, 403);
        assert.equal(srv.store.serverSettings().registration, null);
        assert.deepEqual(kinds(srv.store.get(CID)), ['link/active']);
        // GETs change nothing: the action paths answer 405
        for (const p of ['/admin/registration', '/admin/person/address', '/admin/invite', '/admin/resend', '/admin/restore', '/admin/purge']) {
            const res = await req(srv.base, `${p}?cid=${CID}&pid=${LENA}&email=kai%40example.org&state=closed&confirm=1`);
            assert.equal(res.status, 405, p);
            assert.equal(res.headers.get('allow'), 'POST');
        }
        assert.equal((await req(srv.base, '/admin', {form: {x: '1'}})).status, 405);
        assert.equal((await req(srv.base, '/admin/nothing')).status, 404);
        assert.equal(srv.store.serverSettings().registration, null);
        assert.deepEqual(kinds(srv.store.get(CID)), ['link/active']);
    } finally {
        await srv.stop();
    }
});
