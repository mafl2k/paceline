// The two roles of a club (captain accounts, spec "Roles on every route"): Club does everything; Team
// works only in its teams (plans, team settings, their received plans and their lines of the
// activity) and sees only those teams. One role table (manage.mjs FORM_ROLES) covers every captain
// form; a refused request is 403 with the hub and "Not allowed in your role", and changes nothing.
// Kettenfett RC with Rollers and Sprockets; Lena (Club) and Mia (Team for Rollers).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planJson, T} from './helpers.mjs';
import {
    CID, DATE, NOW, ROLLERS, makeClub, LENA, upload, serve, textOf, flashOf, post, postUpload, storeUpload, storedClub, addPerson, element,
} from './manage-helpers.mjs';
import {FORMS, FORM_ROLES} from '../manage.mjs';
import {uploadSheet, addEntry, receiveEntry, addLog} from '../club.mjs';
import {randomId} from '../ids.mjs';
import {setGrant, addInvite} from '../members.mjs';
import {allowSupport, OPERATOR_COOKIE} from '../support.mjs';

const REFUSED = {kind: 'err', text: 'Not allowed in your role'};


// Kettenfett RC with a live plan in Rollers (and a second version of it, not live) and in Sprockets;
// Mia is the Team person for Rollers. {srv, c, lena (cookie), mia ({pid, cookie}), ids}.
async function setup(t) {
    const c = makeClub();
    const rollers = upload(c.club, 'rollers', {riders: ROLLERS.slice(0, 4), at: T('2026-11-18T20:00:00Z')});
    const v2 = uploadSheet(c.club, {
        slug: 'rollers', json: planJson('Rollers', ROLLERS.slice(0, 5)), text: null, date: DATE, base: c.club.teams.rollers.version,
        via: 'file', type: null, as: c.club.sheets[rollers].plan, live: false, pinnedEventId: null,
    }, {now: T('2026-11-18T20:01:00Z'), newId: () => randomId(6)}).id;
    const sprockets = upload(c.club, 'sprockets', {riders: ROLLERS.slice(4, 8), at: T('2026-11-18T20:02:00Z')});
    const srv = await serve(t, c);
    const mia = addPerson(srv, {name: 'Mia', email: 'mia@example.org', teams: ['rollers']});
    return {srv, c, lena: c.cookie, mia, ids: {rollers, v2, sprockets}};
}


// The activity card of a club settings page, as text.
const activityOf = body => textOf(element(body, '<section class="card" aria-labelledby="act-h">') ?? '');


test('every FORMS path has a FORM_ROLES rule', () => {
    const missing = Object.keys(FORMS).filter(p => !Object.hasOwn(FORM_ROLES, p));
    assert.deepEqual(missing, []);
    // 21 until Task 6 moved the person's four forms to /account (account.mjs)
    assert.ok(Object.keys(FORMS).length >= 17, String(Object.keys(FORMS).length));
    for (const p of ['/manage/email', '/manage/device/end', '/manage/device/end-others', '/manage/discord/unlink']) {
        assert.ok(!Object.hasOwn(FORMS, p), p);
    }
    // and no rule for a path that has no form
    assert.deepEqual(Object.keys(FORM_ROLES).filter(p => !Object.hasOwn(FORMS, p)), []);
    const form = o => new URLSearchParams(o);
    assert.deepEqual(FORM_ROLES['/manage/live'](form({team: 'rollers'})), ['plan', 'rollers']);
    assert.deepEqual(FORM_ROLES['/manage/team'](form({action: 'add'})), ['teams', null]);
    assert.deepEqual(FORM_ROLES['/manage/team'](form({action: 'delete', team: 'rollers'})), ['teams', null]);
    assert.deepEqual(FORM_ROLES['/manage/team'](form({action: 'rename', team: 'rollers'})), ['team', 'rollers']);
    assert.deepEqual(FORM_ROLES['/manage/logs/delete'](form({slug: 'rollers'})), ['records']);
    // People and invites: the Club role's (Task 7)
    for (const p of ['/manage/people/invite', '/manage/people/withdraw', '/manage/people/role', '/manage/people/remove']) {
        assert.deepEqual(FORM_ROLES[p](form({role: 'team', teams: 'rollers', team: 'rollers'})), ['people'], p);
    }
    // (the person's own forms, /manage/email, /manage/device/end, /manage/device/end-others and
    // /manage/discord/unlink, left for Your account in Task 6: account.mjs, no club role)
    for (const p of ['/manage/live/undo', '/manage/plan/back', '/manage/undo', '/manage/upload/preview']) {
        assert.equal(FORM_ROLES[p](form({})), null, p);
    }
});


test('Mia posting each club-only form gets 403 "Not allowed in your role" and the club row is unchanged', async t => {
    const {srv, mia} = await setup(t);
    const before = storedClub(srv);
    for (const [p, fields] of [
        ['/manage/club', {name: 'Mia RC', tz: 'Europe/Berlin', unit: 'watts'}],
        ['/manage/code', {action: 'on', confirm: '1'}],
        ['/manage/rider/remove', {zwiftId: '1001', confirm: '1'}],
        ['/manage/logs/delete', {slug: 'rollers', file: 'x.json.gz', confirm: '1'}],
        ['/manage/support', {note: 'please'}],
        ['/manage/support/stop', {}],
        ['/manage/delete', {}],
        ['/manage/team', {action: 'add', name: 'Cogs', kind: 'weekly', weekday: '4', start: '19:00'}],
        ['/manage/team', {action: 'delete', team: 'rollers', confirm: '1'}],
        // People and invites (Task 7)
        ['/manage/people/invite', {role: 'team', teams: 'rollers', email: ''}],
        ['/manage/people/invite', {role: 'club', email: 'kai@example.org'}],
        ['/manage/people/withdraw', {invite: 'abcdefgh'}],
        ['/manage/people/role', {person: LENA, role: 'team', teams: 'rollers'}],
        ['/manage/people/role', {person: mia.pid, role: 'club'}],
        ['/manage/people/remove', {person: LENA, confirm: '1'}],
    ]) {
        const res = await post(srv, mia.cookie, p, fields);
        assert.equal(res.status, 403, `${p} ${fields.action ?? ''}: ${res.body.slice(0, 200)}`);
        assert.deepEqual(flashOf(res.body), REFUSED, p);
        // the answer is the hub, filtered to her teams
        assert.ok(res.body.includes('href="/manage/team/rollers"') && !res.body.includes('/manage/team/sprockets'), p);
        assert.equal(storedClub(srv), before, `${p}: the club row is unchanged`);
    }
});


test('Mia posting a team form for Sprockets gets 403; the same for Rollers works', async t => {
    const {srv, mia, ids} = await setup(t);
    const before = storedClub(srv);
    const version = String(srv.store.get(CID).teams.sprockets.version);
    const plan = srv.store.get(CID).sheets[ids.sprockets].plan;
    for (const [p, fields] of [
        ['/manage/live', {team: 'sprockets', sheet: ids.sprockets, version, confirm: '1'}],
        ['/manage/plan/rename', {team: 'sprockets', plan, type: 'fast', version}],
        ['/manage/race', {team: 'sprockets', date: DATE, newDate: '2026-11-20', start: '19:30', confirm: '1'}],
        ['/manage/sheet/delete', {team: 'sprockets', sheet: ids.sprockets, version, confirm: '1'}],
        ['/manage/sheet/unpin', {team: 'sprockets', sheet: ids.sprockets}],
        ['/manage/team', {action: 'rename', team: 'sprockets', name: 'Mia Express'}],
        ['/manage/team', {action: 'rhythm', team: 'sprockets', kind: 'weekly', weekday: '2', start: '18:00'}],
        ['/manage/team', {action: 'push-link', team: 'sprockets', confirm: '1'}],
    ]) {
        const res = await post(srv, mia.cookie, p, fields);
        assert.equal(res.status, 403, `${p} ${fields.action ?? ''}: ${res.body.slice(0, 200)}`);
        assert.deepEqual(flashOf(res.body), REFUSED, p);
        assert.equal(storedClub(srv), before, `${p}: the club row is unchanged`);
    }
    const up = await postUpload(srv, mia.cookie, {team: 'sprockets', json: planJson('Sprockets', ['1001', '1002'])});
    const upBody = await up.text();
    assert.equal(up.status, 403, upBody.slice(0, 200));
    assert.deepEqual(flashOf(upBody), REFUSED);
    assert.equal(storedClub(srv), before, 'the upload made no entry');

    // her own team: each of these goes through
    const rename = await post(srv, mia.cookie, '/manage/team', {action: 'rename', team: 'rollers', name: 'Rollers A'});
    assert.equal(rename.status, 303, rename.body);
    assert.equal(srv.store.get(CID).teams.rollers.name, 'Rollers A');
    const live = await post(srv, mia.cookie, '/manage/live', {team: 'rollers', sheet: ids.v2, version: String(srv.store.get(CID).teams.rollers.version), confirm: '1'});
    assert.equal(live.status, 303, live.body);
    const upOwn = await postUpload(srv, mia.cookie, {team: 'rollers', json: planJson('Rollers', ['1001', '1002'])});
    assert.equal(upOwn.status, 303, await upOwn.text());
    assert.match(upOwn.headers.get('location'), /^\/manage\/team\/rollers\?e=/);
    // and what she did is hers in the log
    const log = srv.store.get(CID).log;
    assert.deepEqual(log.slice(-2).map(e => [e.what, e.by]), [['team-rename', mia.pid], ['live', mia.pid]]);
});


test('Mia\'s GETs of Sprockets\' page, settings, an old plan URL and its upload page, and of /manage/new-team, get 403', async t => {
    const {srv, lena, mia, ids} = await setup(t);
    for (const p of ['/manage/team/sprockets', '/manage/team/sprockets/settings', `/manage/team/sprockets/plan/${ids.sprockets}`,
        '/manage/upload?team=sprockets', '/manage/new-team', `/manage/team/sprockets?v=${ids.sprockets}&panel=1&tv=${srv.store.get(CID).teams.sprockets.version}`]) {
        const res = await srv.get(p, mia.cookie);
        const body = await res.text();
        assert.equal(res.status, 403, `${p}: ${body.slice(0, 200)}`);
        assert.deepEqual(flashOf(body), REFUSED, p);
        assert.ok(!body.includes('/manage/team/sprockets'), `${p}: nothing of Sprockets`);
    }
    // her own team's pages, the hub and the club settings open; an unknown team keeps its 404
    for (const p of ['/manage', '/manage/settings', '/manage/team/rollers', '/manage/team/rollers/settings', '/manage/upload?team=rollers']) {
        assert.equal((await srv.get(p, mia.cookie)).status, 200, p);
    }
    assert.equal((await srv.get(`/manage/team/rollers/plan/${ids.rollers}`, mia.cookie)).status, 303);
    assert.equal((await srv.get('/manage/team/cogs', mia.cookie)).status, 404);
    assert.equal((await srv.get('/manage/team/cogs/settings', mia.cookie)).status, 404);
    // Lena opens all of it
    for (const p of ['/manage/team/sprockets', '/manage/team/sprockets/settings', '/manage/upload?team=sprockets', '/manage/new-team']) {
        assert.equal((await srv.get(p, lena)).status, 200, p);
    }
});

test('inbox: Mia stores a Rollers entry; storing it into Sprockets, or a Sprockets entry, or one with no team, gets 403; Discard of a Sprockets entry gets 403', async t => {
    const {srv, mia} = await setup(t);
    const newId = () => randomId(6);
    const entry = team => srv.store.change(CID, c => addEntry(c, {source: 'upload', team, via: 'file', json: planJson('Plan', ['1001', '1002']), text: null},
        {now: NOW, newId}));
    const sprocketsEntry = entry('sprockets');
    const noTeam = entry(null);
    const rollersEntry = entry('rollers');
    const before = storedClub(srv);
    const store = (id, team) => post(srv, mia.cookie, `/manage/inbox/${id}`, {
        team, as: 'new', live: '', type: 'tempo', date: DATE, startFor: DATE, drawn: `${team}:new`, base: String(srv.store.get(CID).teams[team]?.version ?? ''),
    });
    for (const [id, team, what] of [[rollersEntry, 'sprockets', 'a Rollers entry into Sprockets'], [sprocketsEntry, 'sprockets', 'a Sprockets entry'],
        [sprocketsEntry, 'rollers', 'a Sprockets entry into Rollers'], [noTeam, 'rollers', 'an entry of no team']]) {
        const res = await store(id, team);
        assert.equal(res.status, 403, `${what}: ${res.body.slice(0, 200)}`);
        assert.deepEqual(flashOf(res.body), REFUSED, what);
        assert.equal(storedClub(srv), before, `${what}: nothing changed`);
    }
    for (const id of [sprocketsEntry, noTeam]) {
        const res = await post(srv, mia.cookie, `/manage/inbox/${id}/discard`, {back: '/manage', confirm: '1'});
        assert.equal(res.status, 403, res.body.slice(0, 200));
        assert.deepEqual(flashOf(res.body), REFUSED);
        const get = await srv.get(`/manage/inbox/${id}`, mia.cookie);
        assert.equal(get.status, 403);
    }
    assert.equal(storedClub(srv), before);
    // her own entry stores into her own team
    const ok = await store(rollersEntry, 'rollers');
    assert.equal(ok.status, 303, JSON.stringify(flashOf(ok.body)));
    assert.ok(!srv.store.get(CID).inbox.some(e => e.id === rollersEntry));
    // and a Rollers upload of hers goes through the intake and Store
    const stored = await storeUpload(srv, mia.cookie, {team: 'rollers', json: planJson('Rollers', ['1001', '1003'])}, {live: '', type: 'easy'});
    assert.equal(stored.status, 303, stored.body.slice(0, 300));
});


test('the hub and the sidebar list Rollers only, no Add a team; its received plans are Rollers\' only', async t => {
    const {srv, lena, mia} = await setup(t);
    const newId = () => randomId(6);
    srv.store.change(CID, c => {
        receiveEntry(c, {team: 'rollers', via: 'push', json: planJson('Rollers new', ['1001', '1002']), text: null}, {now: NOW, newId});
        receiveEntry(c, {team: 'sprockets', via: 'push', json: planJson('Sprockets new', ['1005', '1006']), text: null}, {now: NOW, newId});
    });
    const res = await srv.get('/manage', mia.cookie);
    const body = await res.text();
    assert.equal(res.status, 200);
    assert.ok(body.includes('href="/manage/team/rollers"'));
    assert.ok(!body.includes('/manage/team/sprockets') && !textOf(body).includes('Sprockets'), 'nothing of Sprockets');
    assert.ok(!body.includes('href="/manage/new-team"') && !body.includes('action="/manage/team"'), 'no Add a team');
    // no Invite someone either (captain accounts UI, 2 Dec 2026: the Club role's only), on the hub
    // and in her club settings; Lena has both
    assert.ok(!body.includes('/manage/settings?invite=1') && !textOf(body).includes('Invite someone'), 'no Invite on Mia\'s hub');
    const miaSettings = await (await srv.get('/manage/settings?invite=1', mia.cookie)).text();
    assert.ok(!miaSettings.includes('popovertarget') && !miaSettings.includes('invite-sheet') && !miaSettings.includes('/manage/people/invite'), 'no Invite in Mia\'s settings');
    assert.ok((await (await srv.get('/manage', lena)).text()).includes('href="/manage/settings?invite=1"'), 'Lena\'s hub has it');
    const received = element(body, '<section class="card" aria-labelledby="recv-h">');
    assert.ok(received, 'the received plans');
    assert.equal((received.match(/\?e=/g) ?? []).length, 1, 'one received plan: Rollers\'');
    // the sidebar of a team page too
    const team = await (await srv.get('/manage/team/rollers', mia.cookie)).text();
    const side = element(team, '<aside class="side"');
    assert.ok(side.includes('/manage/team/rollers') && !side.includes('/manage/team/sprockets'));
    // Lena sees both, and Add a team
    const hub = await (await srv.get('/manage', lena)).text();
    assert.ok(hub.includes('/manage/team/sprockets') && hub.includes('href="/manage/new-team"'));
    assert.equal((element(hub, '<section class="card" aria-labelledby="recv-h">').match(/\?e=/g) ?? []).length, 2);
});


// A Rollers entry for Mia's Store form, and a Sprockets plan 'secretplan' whose rider has a name no
// other plan has (Zelda Quarzbach): what a crafted team=sprockets would draw.
function storeFormSetup(srv) {
    const json = planJson('Sprockets secretplan', ['1009']);
    json.riders['1009'].name = 'Zelda Quarzbach';
    srv.store.change(CID, c => uploadSheet(c, {
        slug: 'sprockets', json, text: null, date: DATE, base: c.teams.sprockets.version,
        via: 'file', type: 'secretplan', as: 'new', live: true, pinnedEventId: null,
    }, {now: NOW, newId: () => randomId(6)}));
    return srv.store.change(CID, c => addEntry(c, {source: 'upload', team: 'rollers', via: 'file', json: planJson('Rollers', ['1001', '1002']), text: null},
        {now: NOW, newId: () => randomId(6)}));
}

// The posted team choices of a Store form: the values of its team radios, or of its hidden team field.
const teamChoices = body => [...body.matchAll(/<input type="(?:radio|hidden)" name="team" value="([^"]*)"/g)].map(m => m[1]);


test('Mia\'s Store form with a crafted team=sprockets draws nothing of Sprockets (page and panel); its team choices are Rollers only', async t => {
    const {srv, lena, mia} = await setup(t);
    const id = storeFormSetup(srv);
    const tv = srv.store.get(CID).teams.rollers.version;
    for (const p of [`/manage/team/rollers?e=${id}&team=sprockets`, `/manage/team/rollers?e=${id}&team=sprockets&panel=1&tv=${tv}`]) {
        const res = await srv.get(p, mia.cookie);
        const body = await res.text();
        assert.equal(res.status, 200, `${p}: ${body.slice(0, 200)}`);
        const text = textOf(body);
        assert.ok(body.includes('name="team"'), `${p}: the Store form is drawn`);
        for (const secret of ['secretplan', 'Zelda Quarzbach', 'Sprockets']) {
            assert.ok(!text.includes(secret), `${p}: ${secret}`);
        }
        assert.deepEqual([...new Set(teamChoices(body))], ['rollers'], p);
        // the same query for Lena does draw Sprockets' plan: the check above is not vacuous
        const all = textOf(await (await srv.get(p, lena)).text());
        assert.ok(all.includes('secretplan') && all.includes('Zelda Quarzbach'), `${p} (Lena)`);
    }
    // without a crafted team: Mia's form posts Rollers only, Lena's offers both teams
    const own = await (await srv.get(`/manage/team/rollers?e=${id}`, mia.cookie)).text();
    assert.deepEqual([...new Set(teamChoices(own))], ['rollers']);
    const lenas = await (await srv.get(`/manage/team/rollers?e=${id}`, lena)).text();
    assert.deepEqual([...new Set(teamChoices(lenas))].sort(), ['rollers', 'sprockets']);
});


test('Club settings for Mia: the activity has only Rollers\' lines, no club forms', async t => {
    const {srv, lena, mia} = await setup(t);
    const renamed = await post(srv, lena, '/manage/club', {name: 'Kettenfett Racing', tz: 'Europe/Berlin', unit: 'wkg'});
    assert.equal(renamed.status, 303, renamed.body);
    const body = await (await srv.get('/manage/settings', mia.cookie)).text();
    for (const action of ['/manage/club', '/manage/code', '/manage/support', '/manage/support/stop', '/manage/rider/remove', '/manage/logs/delete', '/manage/delete']) {
        assert.ok(!body.includes(`action="${action}"`), action);
    }
    for (const id of ['club-h', 'who-h', 'help-h', 'rec-h', 'rm-h', 'dz']) {
        assert.ok(!body.includes(`id="${id}"`), id);
    }
    // her own address and devices are on Your account (Task 6), linked from the footer
    assert.ok(!body.includes('id="sign-h"') && body.includes('<a href="/account">'));
    const account = await (await srv.get('/account', mia.cookie)).text();
    assert.ok(account.includes('action="/account/email"') && account.includes('class="rows devices"'));
    const act = activityOf(body);
    assert.ok(act.includes('Rollers'), act);
    assert.ok(!act.includes('Sprockets') && !act.includes('Kettenfett Racing'), act);
    // Lena's activity has every line
    const all = activityOf(await (await srv.get('/manage/settings', lena)).text());
    assert.ok(all.includes('Sprockets') && all.includes('Kettenfett Racing'), all);
});


test('Mia with no team left sees "No team is shared with you yet"; Delete team of Rollers by Lena takes the grant (Mia stays a member with no teams)', async t => {
    const {srv, lena, mia} = await setup(t);
    const del = await post(srv, lena, '/manage/team', {action: 'delete', team: 'rollers', confirm: '1'});
    assert.equal(del.status, 303, del.body);
    const member = srv.store.get(CID).members.find(m => m.pid === mia.pid);
    assert.deepEqual({role: member.role, teams: member.teams}, {role: 'team', teams: []});
    const res = await srv.get('/manage', mia.cookie);
    const body = await res.text();
    assert.equal(res.status, 200);
    assert.ok(textOf(body).includes('No team is shared with you yet'), textOf(body).slice(0, 400));
    // not the first run: no add-team form, no team of the club
    assert.ok(!body.includes('action="/manage/team"') && !body.includes('/manage/team/sprockets') && !body.includes('href="/manage/new-team"'));
    assert.equal((await srv.get('/manage/team/sprockets', mia.cookie)).status, 403);
    assert.equal((await srv.get('/manage/settings', mia.cookie)).status, 200);
});


test('Review Focus 1: Mia\'s page of Rollers posted after Lena removed Rollers from her grant gets 403, nothing changes', async t => {
    const {srv, mia} = await setup(t);
    const page = await (await srv.get('/manage/team/rollers/settings', mia.cookie)).text();
    assert.ok(page.includes('name="action" value="rename"'));
    srv.store.change(CID, c => setGrant(c, mia.pid, {role: 'team', teams: ['sprockets']}, NOW));
    const before = storedClub(srv);
    const res = await post(srv, mia.cookie, '/manage/team', {action: 'rename', team: 'rollers', name: 'Mia Express'});
    assert.equal(res.status, 403, res.body.slice(0, 200));
    assert.deepEqual(flashOf(res.body), REFUSED);
    assert.equal(storedClub(srv), before);
    // the hub she lands on is her teams' now
    assert.ok(res.body.includes('/manage/team/sprockets') && !res.body.includes('href="/manage/team/rollers"'));
    // a GET of the page she had open: 403, never a 500
    assert.equal((await srv.get('/manage/team/rollers/settings', mia.cookie)).status, 403);
});


test('a change by Lena logs by: <her pid>; the activity reads "Lena: Make live \'Rollers v2\'"; a line by a person that no longer exists reads without a name; old lines keep their words', async t => {
    const {srv, lena, mia, ids} = await setup(t);
    const live = await post(srv, lena, '/manage/live', {team: 'rollers', sheet: ids.v2, version: String(srv.store.get(CID).teams.rollers.version), confirm: '1'});
    assert.equal(live.status, 303, live.body);
    const entry = srv.store.get(CID).log.at(-1);
    assert.deepEqual([entry.what, entry.by], ['live', LENA]);
    srv.store.change(CID, c => {
        addLog(c, {at: new Date(NOW).toISOString(), what: 'team-rename', team: 'rollers', label: 'Gone Express', by: 'zzzzzzzzzz'});
        addLog(c, {at: new Date(NOW).toISOString(), what: 'team-rename', team: 'rollers', label: 'Old Express'});
    });
    for (const cookie of [lena, mia.cookie]) {
        const act = activityOf(await (await srv.get('/manage/settings', cookie)).text());
        assert.ok(act.includes('Rollers · Lena: Make live \'Rollers v2\''), act);
        assert.ok(act.includes('Rollers · Renamed to Gone Express') && !act.includes(': Renamed to Gone Express'), act);
        assert.ok(act.includes('Rollers · Renamed to Old Express'), act);
        assert.ok(!act.includes('someone: '), act);
    }
    // the name is the person's now
    srv.store.changePerson(LENA, p => {
        p.name = 'Lena K';
    });
    const act = activityOf(await (await srv.get('/manage/settings', mia.cookie)).text());
    assert.ok(act.includes('Lena K: Make live \'Rollers v2\''), act);
    // the setup's own lines (written by the fixture, no person) have no name
    assert.ok(act.includes('Rollers · Team added: Rollers'), act);
});



test('the operator view: each /manage/people/* POST gets 403 "Not in the operator view." and changes nothing', async t => {
    const c = makeClub();
    allowSupport(c.club, '', NOW);
    addInvite(c.club, {role: 'club', teams: [], by: LENA}, NOW);
    const srv = await serve(t, c, {env: {ADMIN_USER: 'operator', ADMIN_PASS: 'made-up-admin-pass'}});
    const mia = addPerson(srv, {name: 'Mia', email: 'mia@example.org', teams: ['rollers']});
    const op = `${OPERATOR_COOKIE}=${srv.server.admin.operators.open(CID, srv.store.get(CID).support.at, NOW)}`;
    assert.equal((await srv.get('/manage/settings', op)).status, 200, 'the operator view works');
    const before = storedClub(srv);
    const invite = srv.store.get(CID).invites[0].id;
    for (const [p, fields] of [
        ['/manage/people/invite', {club: CID, role: 'club', email: ''}],
        ['/manage/people/invite', {club: CID, role: 'club', email: 'kai@example.org'}],
        ['/manage/people/withdraw', {club: CID, invite}],
        ['/manage/people/role', {club: CID, person: mia.pid, role: 'club'}],
        ['/manage/people/remove', {club: CID, person: mia.pid, confirm: '1'}],
    ]) {
        const res = await post(srv, op, p, fields);
        assert.equal(res.status, 403, `${p}: ${res.body.slice(0, 200)}`);
        assert.deepEqual(flashOf(res.body), {kind: 'err', text: 'Not in the operator view.'}, p);
        assert.equal(storedClub(srv), before, p);
    }
    // and no Invite someone anywhere in the operator view: not on the hub, not in the club settings
    // (also not with ?invite=1)
    for (const p of ['/manage', '/manage/settings', '/manage/settings?invite=1']) {
        const body = await (await srv.get(p, op)).text();
        assert.ok(!body.includes('/manage/settings?invite=1') && !body.includes('popovertarget') && !body.includes('invite-sheet')
            && !textOf(body).includes('Invite someone'), p);
    }
});
