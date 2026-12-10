// The accounts conversion (captain accounts spec, Migration): every club's address becomes a person.
// A fresh openDb gives the people table (schema 6, nothing to convert yet); the old-shape rows are
// inserted by SQL and accountsStep is called directly (it is also schema step 6, db.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb} from '../db.mjs';
import {openStore} from '../store.mjs';
import {accountsStep} from '../migrate-accounts.mjs';
import {newPerson} from '../people.mjs';
import {addDevice} from '../devices.mjs';
import {addLink, openLink, addConfirm, addEmailToken} from '../tokens.mjs';
import {tokenHash} from '../ids.mjs';
import {club, T, changes} from './helpers.mjs';
import {makeClub, serve, textOf, element, NOW as PAGE_NOW, iso as isoOf} from './manage-helpers.mjs';


const NOW = T('2026-12-02T08:00:00Z');
const ISO = new Date(NOW).toISOString();
const CID = 'k7f3q9x2m4';
const CID2 = 's9pk2m4q7d';
const CID3 = 'p2m8c4t1v9';
const LENA = 'h7e3a7x3q9';
const PREFIX = 'paceline-server: paceline.db: schema 6 (accounts):';

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paceline-accounts-'));
    const db = openDb(dir, {now: () => NOW});
    t.after(() => {
        if (db.sql.isOpen) {
            db.close();
        }
        fs.rmSync(dir, {recursive: true, force: true});
    });
    return db;
}

// A club as 0.3 stored it: its address, its Discord link, its tokens (helpers.mjs club, active).
function oldClub({id = CID, email = 'captain@example.org', discord = null, createdAt = '2026-11-01T10:00:00.000Z', status = 'active', name} = {}) {
    const c = club({id, createdAt, ...(name ? {name} : {})});
    delete c.members;
    delete c.invites;
    delete c.startedBy;
    c.email = email;
    c.discord = discord;
    c.status = status;
    if (status === 'pending') {
        c.confirmedAt = null;
    }
    return c;
}

const putClub = (db, c) => db.sql.prepare('INSERT INTO clubs (cid, json) VALUES (?, ?)').run(c.id, JSON.stringify(c));
const putTrash = (db, cid, json) => db.sql.prepare(
    'INSERT INTO trash (cid, json, name, name_key, slugs, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(cid, json, 'Kettenfett RC', 'kettenfett rc', '[]', null, '2026-11-20T10:00:00.000Z');
const clubRow = (db, cid) => JSON.parse(db.sql.prepare('SELECT json FROM clubs WHERE cid = ?').get(cid).json);
const trashRow = (db, cid) => JSON.parse(db.sql.prepare('SELECT json FROM trash WHERE cid = ?').get(cid).json);
const peopleRows = db => db.sql.prepare('SELECT pid, json FROM people ORDER BY pid').all().map(r => JSON.parse(r.json));
const personOf = (db, email) => peopleRows(db).find(p => p.email.toLowerCase() === email.toLowerCase());

function run(db, now = NOW) {
    const lines = [];
    const warned = [];
    const result = accountsStep(db.sql, {now, log: l => lines.push(l), warn: l => warned.push(l)});
    return {result, lines, warned};
}


test('one club: one person "Captain" with its address, the Club member, startedBy; email, discord, discordOff and its email tokens gone; its devices on the person with cid', t => {
    const db = setup(t);
    const c = oldClub({discord: {id: '4711', at: '2026-11-10T10:00:00.000Z'}});
    c.discordOff = true;
    const {token} = addDevice(c, {label: 'Safari on iPhone', via: 'mail'}, T('2026-11-30T10:00:00Z'));
    addEmailToken(c, 'new@example.org', T('2026-12-01T10:00:00Z'));
    addConfirm(c, {action: 'email', email: 'new@example.org'}, T('2026-12-01T10:00:00Z'));
    putClub(db, c);

    const {result, lines, warned} = run(db);
    assert.deepEqual(result, {people: 1, clubs: 1, trashed: 0});
    assert.deepEqual(lines, [`${PREFIX} 1 people for 1 clubs and 0 trashed clubs`]);
    assert.deepEqual(warned, []);

    const people = peopleRows(db);
    assert.equal(people.length, 1);
    const p = people[0];
    assert.match(p.id, /^[0-9a-hjkmnp-tv-z]{10}$/);
    const device = c.tokens.find(x => x.kind === 'device');
    assert.deepEqual(p, {
        id: p.id, name: 'Captain', email: 'captain@example.org', discord: {id: '4711', at: '2026-11-10T10:00:00.000Z'}, google: null,
        tokens: [{...device, cid: CID}],
        createdAt: c.createdAt, confirmedAt: ISO, usedAt: ISO, idleFrom: null, log: [],
    });
    const after = clubRow(db, CID);
    for (const key of ['email', 'discord', 'discordOff']) {
        assert.equal(Object.hasOwn(after, key), false, key);
    }
    assert.deepEqual(after.members, [{pid: p.id, role: 'club', teams: [], at: c.confirmedAt}]);
    assert.deepEqual(after.invites, []);
    assert.equal(after.startedBy, p.id);
    assert.deepEqual(after.tokens, []);
    assert.deepEqual(after.log, []);

    // the store reads the result
    const store = openStore({db, now: () => NOW});
    assert.equal(store.personByAddress('Captain@example.org').id, p.id);
    assert.deepEqual(store.clubsOf(p.id), [{cid: CID, role: 'club', teams: []}]);
    assert.deepEqual(store.personToken(tokenHash(token)).pid, p.id);
    assert.equal(store.personByDiscord('4711').id, p.id);
});


test('Review Focus 4: two clubs of Captain@Example.org and captain@example.org share one person; the person keeps the oldest club\'s spelling; a browser\'s device of each club is kept', t => {
    const db = setup(t);
    const a = oldClub({id: CID, email: 'captain@example.org', createdAt: '2026-11-01T10:00:00.000Z'});
    const b = oldClub({id: CID2, email: 'Captain@Example.org', createdAt: '2026-10-01T10:00:00.000Z', name: 'Spokesmen CC'});
    const da = addDevice(a, {label: 'Safari on iPhone', via: 'mail'}, T('2026-11-30T10:00:00Z'));
    const dbb = addDevice(b, {label: 'Safari on iPhone', via: 'mail'}, T('2026-11-29T10:00:00Z'));
    putClub(db, a);
    putClub(db, b);

    const {result} = run(db);
    assert.deepEqual(result, {people: 1, clubs: 2, trashed: 0});
    const people = peopleRows(db);
    assert.equal(people.length, 1);
    const p = people[0];
    assert.equal(p.email, 'Captain@Example.org', 'the oldest club\'s spelling, not lower-cased');
    assert.equal(p.createdAt, '2026-10-01T10:00:00.000Z', 'the oldest club\'s createdAt');
    assert.deepEqual(p.tokens.map(x => [x.hash, x.cid]).sort(), [[da.token, CID], [dbb.token, CID2]].map(([tk, cid]) => [tokenHash(tk), cid]).sort());
    for (const cid of [CID, CID2]) {
        assert.deepEqual(clubRow(db, cid).members.map(m => m.pid), [p.id]);
        assert.equal(clubRow(db, cid).startedBy, p.id);
    }
    const store = openStore({db, now: () => NOW});
    for (const address of ['captain@example.org', 'Captain@Example.org', 'CAPTAIN@EXAMPLE.ORG']) {
        assert.equal(store.personByAddress(address)?.id, p.id, address);
    }
    assert.deepEqual(store.clubsOf(p.id).map(x => x.cid), [CID2, CID]);
});


test('Discord on both clubs of one address with different ids: the newer stays on the person, the other club logs discord-replaced', t => {
    const db = setup(t);
    putClub(db, oldClub({id: CID, discord: {id: '111', at: '2026-11-12T10:00:00.000Z'}}));
    putClub(db, oldClub({id: CID2, name: 'Spokesmen CC', discord: {id: '222', at: '2026-11-10T10:00:00.000Z'}}));
    run(db);
    const p = personOf(db, 'captain@example.org');
    assert.deepEqual(p.discord, {id: '111', at: '2026-11-12T10:00:00.000Z'});
    assert.deepEqual(clubRow(db, CID2).log, [{at: ISO, what: 'discord-replaced'}]);
    assert.deepEqual(clubRow(db, CID).log, []);
});


test('one Discord id on clubs of two addresses: the newest link\'s person keeps it; the other club logs discord-moved with label Captain; the other person keeps its devices and has discord null', t => {
    const db = setup(t);
    const a = oldClub({id: CID, discord: {id: '4711', at: '2026-11-10T10:00:00.000Z'}});
    addDevice(a, {label: 'Safari on iPhone', via: 'discord'}, T('2026-11-30T10:00:00Z'));
    putClub(db, a);
    putClub(db, oldClub({id: CID2, name: 'Spokesmen CC', email: 'spokes@example.org', discord: {id: '4711', at: '2026-11-12T10:00:00.000Z'}}));
    run(db);
    const lena = personOf(db, 'captain@example.org');
    const tom = personOf(db, 'spokes@example.org');
    assert.deepEqual(tom.discord, {id: '4711', at: '2026-11-12T10:00:00.000Z'});
    assert.equal(lena.discord, null);
    assert.deepEqual(lena.tokens.map(x => [x.label, x.cid]), [['Safari on iPhone', CID]]);
    assert.deepEqual(clubRow(db, CID).log, [{at: ISO, what: 'discord-moved', label: 'Captain'}]);
    assert.deepEqual(clubRow(db, CID2).log, []);
    // a tie: the lower cid wins
    const db2 = setup(t);
    putClub(db2, oldClub({id: CID2, discord: {id: '4711', at: '2026-11-10T10:00:00.000Z'}}));
    putClub(db2, oldClub({id: CID, name: 'Spokesmen CC', email: 'spokes@example.org', discord: {id: '4711', at: '2026-11-10T10:00:00.000Z'}}));
    run(db2);
    assert.equal(personOf(db2, 'spokes@example.org').discord.id, '4711');
    assert.equal(personOf(db2, 'captain@example.org').discord, null);
    assert.deepEqual(clubRow(db2, CID2).log, [{at: ISO, what: 'discord-moved', label: 'Captain'}]);
});


test('the activity has words for the two Discord lines the conversion writes: "Discord link moved to Captain\'s account", and the replaced one', async t => {
    const k = makeClub();
    k.club.log.push({at: isoOf(PAGE_NOW - 60000), what: 'discord-moved', label: 'Captain'});
    k.club.log.push({at: isoOf(PAGE_NOW - 30000), what: 'discord-replaced'});
    const srv = await serve(t, k);
    const res = await srv.get('/manage/settings');
    assert.equal(res.status, 200);
    const act = textOf(element(await res.text(), '<section class="card" aria-labelledby="act-h">'));
    assert.ok(act.includes('Discord link moved to Captain\'s account'), act);
    assert.ok(act.includes('Discord link replaced: the account keeps the Discord link of another of its clubs'), act);
    assert.ok(!act.includes('discord-moved') && !act.includes('discord-replaced'), act);
});


test('a pending club: its person has confirmedAt null; with an active club of the same address it is confirmed', t => {
    const db = setup(t);
    const pending = oldClub({id: CID, status: 'pending', createdAt: '2026-12-02T07:00:00.000Z'});
    putClub(db, pending);
    putClub(db, oldClub({id: CID2, name: 'Spokesmen CC', email: 'spokes@example.org', status: 'pending'}));
    putClub(db, oldClub({id: CID3, name: 'Rollers RC', email: 'SPOKES@example.org'}));
    run(db);
    const lena = personOf(db, 'captain@example.org');
    assert.equal(lena.confirmedAt, null);
    assert.equal(lena.createdAt, '2026-12-02T07:00:00.000Z');
    assert.deepEqual(clubRow(db, CID).members, [{pid: lena.id, role: 'club', teams: [], at: '2026-12-02T07:00:00.000Z'}], 'at: createdAt when never confirmed');
    assert.equal(personOf(db, 'spokes@example.org').confirmedAt, ISO);
});


test('a trash row: its members written in its JSON, its devices dropped', t => {
    const db = setup(t);
    const live = oldClub({id: CID});
    addDevice(live, {label: 'Chrome on Mac', via: 'mail'}, T('2026-11-30T10:00:00Z'));
    putClub(db, live);
    const gone = oldClub({id: CID2, name: 'Spokesmen CC', discord: {id: '4711', at: '2026-11-12T10:00:00.000Z'}});
    addDevice(gone, {label: 'Safari on iPhone', via: 'mail'}, T('2026-11-30T10:00:00Z'));
    putTrash(db, CID2, JSON.stringify(gone));
    // a trashed club alone: its person is confirmed
    putTrash(db, CID3, JSON.stringify(oldClub({id: CID3, name: 'Rollers RC', email: 'spokes@example.org'})));

    const {result, lines} = run(db);
    assert.deepEqual(result, {people: 2, clubs: 1, trashed: 2});
    assert.deepEqual(lines, [`${PREFIX} 2 people for 1 clubs and 2 trashed clubs`]);
    const lena = personOf(db, 'captain@example.org');
    assert.deepEqual(lena.tokens.map(x => [x.label, x.cid]), [['Chrome on Mac', CID]]);
    assert.deepEqual(lena.discord, {id: '4711', at: '2026-11-12T10:00:00.000Z'}, 'a trashed club\'s link moves too');
    const tr = trashRow(db, CID2);
    assert.deepEqual(tr.members.map(m => [m.pid, m.role]), [[lena.id, 'club']]);
    assert.equal(tr.startedBy, lena.id);
    assert.deepEqual(tr.tokens, []);
    assert.equal(Object.hasOwn(tr, 'email'), false);
    assert.equal(personOf(db, 'spokes@example.org').confirmedAt, ISO);
});


// M3 (final review): a delete confirmation from before accounts names nobody (`by`), so it could
// never work (web.mjs answers it "no longer has the Club role", which is not why): it goes with the
// address tokens. One that names its person (hand-made data only) stays, as do link tokens.
test('link tokens stay; delete confirmations without `by` (from before accounts) go with the address tokens', t => {
    const db = setup(t);
    const c = oldClub();
    const link = addLink(c, T('2026-11-01T10:00:00Z'));
    openLink(c, tokenHash(link), T('2026-11-01T10:00:00Z'));
    addConfirm(c, {action: 'delete'}, T('2026-12-01T10:00:00Z'));
    addConfirm(c, {action: 'delete', by: 'h7e3a7x3q9'}, T('2026-12-01T10:00:00Z'));
    addConfirm(c, {action: 'email', email: 'new@example.org'}, T('2026-12-01T10:00:00Z'));
    addEmailToken(c, 'new@example.org', T('2026-12-01T10:00:00Z'), undefined, {byOperator: true});
    const keep = c.tokens.filter(x => x.kind === 'link' || (x.kind === 'confirm' && x.action === 'delete' && x.by === 'h7e3a7x3q9'));
    assert.deepEqual(keep.map(x => [x.kind, x.action ?? null]), [['link', null], ['confirm', 'delete']]);
    assert.equal(c.tokens.filter(x => x.kind === 'confirm' && x.action === 'delete' && !('by' in x)).length, 1);
    putClub(db, c);
    run(db);
    assert.deepEqual(clubRow(db, CID).tokens, keep);
});


test('a person with 12 devices keeps the 10 newest by usedAt', t => {
    const db = setup(t);
    const a = oldClub({id: CID});
    const b = oldClub({id: CID2, name: 'Spokesmen CC'});
    const base = T('2026-11-20T10:00:00Z');
    // 6 in each club, used one hour apart, the clubs taking turns: the two oldest are one of each
    for (let i = 0; i < 12; i++) {
        addDevice(i % 2 === 0 ? a : b, {label: `Device ${i}`, via: 'mail'}, base + i * 3600000);
    }
    assert.equal(a.tokens.length + b.tokens.length, 12);
    putClub(db, a);
    putClub(db, b);
    const {warned} = run(db);
    const p = personOf(db, 'captain@example.org');
    assert.equal(p.tokens.length, 10);
    assert.deepEqual(p.tokens.map(x => x.label).sort(), Array.from({length: 10}, (_, i) => `Device ${i + 2}`).sort());
    assert.deepEqual(warned, [`${PREFIX} person ${p.id}: 2 devices over the 10 dropped (the oldest used)`]);
});


test('an existing people row with the address is reused, not doubled', t => {
    const db = setup(t);
    const lena = newPerson({id: LENA, name: 'Lena', email: 'CAPTAIN@example.org', now: T('2026-11-15T10:00:00Z'), confirmed: true});
    db.sql.prepare('INSERT INTO people (pid, json) VALUES (?, ?)').run(LENA, JSON.stringify(lena));
    const c = oldClub();
    addDevice(c, {label: 'Safari on iPhone', via: 'mail'}, T('2026-11-30T10:00:00Z'));
    putClub(db, c);
    const {result} = run(db);
    assert.equal(result.people, 1);
    const people = peopleRows(db);
    assert.equal(people.length, 1);
    assert.equal(people[0].id, LENA);
    assert.equal(people[0].name, 'Lena');
    assert.equal(people[0].email, 'CAPTAIN@example.org');
    assert.deepEqual(people[0].tokens.map(x => x.cid), [CID]);
    assert.deepEqual(clubRow(db, CID).members.map(m => m.pid), [LENA]);
});


test('a second run changes nothing and logs nothing; rows that are no JSON or not club-shaped are left as they are and warned', t => {
    const db = setup(t);
    putClub(db, oldClub());
    db.sql.prepare('INSERT INTO clubs (cid, json) VALUES (?, ?)').run(CID2, '{');
    putTrash(db, CID3, '[1]');
    const first = run(db);
    assert.deepEqual(first.result, {people: 1, clubs: 1, trashed: 0});
    const odd = [
        `${PREFIX} clubs row ${CID2} is not JSON; left as it is`,
        `${PREFIX} trash row ${CID3} is not club-shaped; left as it is`,
    ];
    assert.deepEqual(first.warned, odd);
    assert.equal(db.sql.prepare('SELECT json FROM clubs WHERE cid = ?').get(CID2).json, '{');
    assert.equal(db.sql.prepare('SELECT json FROM trash WHERE cid = ?').get(CID3).json, '[1]');

    const rows = db.sql.prepare('SELECT cid, json FROM clubs ORDER BY cid').all();
    const people = db.sql.prepare('SELECT pid, json FROM people ORDER BY pid').all();
    const n = changes(db);
    const second = run(db, NOW + 3600000);
    assert.deepEqual(second.result, {people: 0, clubs: 0, trashed: 0});
    assert.deepEqual(second.lines, []);
    assert.deepEqual(second.warned, odd);
    assert.equal(changes(db), n);
    assert.deepEqual(db.sql.prepare('SELECT cid, json FROM clubs ORDER BY cid').all(), rows);
    assert.deepEqual(db.sql.prepare('SELECT pid, json FROM people ORDER BY pid').all(), people);
});
