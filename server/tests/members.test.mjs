import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ROLES, MAX_MEMBERS, MAX_INVITES, MAX_CLUBS_PER_PERSON, MAX_STARTED, INVITE_MS, TEAM_ACTIONS,
    memberOf, clubPeople, checkGrant, addMember, isLastClub, setGrant, removeMember, dropTeamGrants, roleLabel,
    addInvite, inviteOf, takeInvite, withdrawInvite, openInvites, hasExpiredInvites, dropExpiredInvites, allowed,
} from '../members.mjs';
import {ClubError, newClub, addTeam} from '../club.mjs';
import {newToken} from '../ids.mjs';
import {T} from './helpers.mjs';


const NOW = T('2026-12-01T10:00:00Z');
const DAY = 86400000;
const LENA = 'h7e3a7x3q9';
const MIA = 'm1a8p2c4t1';
const TOM = 't0m6v9k3h5';

// Kettenfett RC with the teams Rollers A and Sprockets; no member yet
function kettenfett() {
    const c = newClub({id: 'k7f3q9x2m4', name: 'Kettenfett RC', email: 'captain@example.org', tz: 'Europe/Berlin', now: NOW});
    for (const name of ['Rollers A', 'Sprockets']) {
        addTeam(c, {name}, {slugTaken: () => false, now: NOW});
    }
    c.members = [];
    c.invites = [];
    return c;
}

function codeOf(fn, code, vars) {
    try {
        fn();
    } catch (e) {
        assert.ok(e instanceof ClubError, `ClubError, got ${e}`);
        assert.equal(e.code, code);
        if (vars) {
            assert.deepEqual(e.vars, vars);
        }
        return;
    }
    assert.fail(`did not throw ${code}`);
}

const CLUB = {role: 'club', teams: []};
const team = (...teams) => ({role: 'team', teams});
const invite = (c, extra = {}, now = NOW) => addInvite(c, {role: 'club', teams: [], by: LENA, ...extra}, now);


test('the constants', () => {
    assert.deepEqual(ROLES, ['club', 'team']);
    assert.deepEqual([MAX_MEMBERS, MAX_INVITES, MAX_CLUBS_PER_PERSON, MAX_STARTED], [20, 10, 20, 3]);
    assert.equal(INVITE_MS, 7 * DAY);
    assert.deepEqual([...TEAM_ACTIONS].sort(), ['inbox', 'plan', 'team']);
});


test('checkGrant: Club ignores teams; Team sorts into the club order and drops duplicates', () => {
    const c = kettenfett();
    assert.deepEqual(checkGrant(c, {role: 'club', teams: ['rollers-a', 'nope']}), CLUB);
    assert.deepEqual(checkGrant(c, {role: 'club'}), CLUB);
    assert.deepEqual(checkGrant(c, team('sprockets', 'rollers-a', 'sprockets')), team('rollers-a', 'sprockets'));
    assert.deepEqual(checkGrant(c, team('sprockets')), team('sprockets'));
});


test('checkGrant: Team without a team of the club, or a role that does not exist', () => {
    const c = kettenfett();
    codeOf(() => checkGrant(c, team()), 'no-teams');
    codeOf(() => checkGrant(c, {role: 'team'}), 'no-teams');
    codeOf(() => checkGrant(c, team('nope')), 'no-teams');
    codeOf(() => checkGrant(c, team('rollers-a', 'nope')), 'no-teams');
    codeOf(() => checkGrant(c, team('toString')), 'no-teams');
    codeOf(() => checkGrant(c, {role: 'owner', teams: []}), 'bad-role');
    codeOf(() => checkGrant(c, {}), 'bad-role');
});


test('addMember: stored with the time, twice refused, 20 at most', () => {
    const c = kettenfett();
    const m = addMember(c, LENA, CLUB, NOW);
    assert.deepEqual(m, {pid: LENA, role: 'club', teams: [], at: new Date(NOW).toISOString()});
    assert.equal(memberOf(c, LENA), m);
    assert.equal(memberOf(c, MIA), null);
    addMember(c, MIA, team('sprockets', 'rollers-a'), NOW);
    assert.deepEqual(memberOf(c, MIA).teams, ['rollers-a', 'sprockets']);
    codeOf(() => addMember(c, LENA, CLUB, NOW), 'already-member');
    codeOf(() => addMember(c, 'zz00000000', {role: 'owner'}, NOW), 'bad-role');
    codeOf(() => addMember(c, 'zz00000000', team(), NOW), 'no-teams');
    assert.equal(c.members.length, 2);

    for (let i = c.members.length; i < MAX_MEMBERS; i++) {
        addMember(c, `p${String(i).padStart(9, '0')}`, CLUB, NOW);
    }
    assert.equal(c.members.length, 20);
    codeOf(() => addMember(c, 'zz00000000', CLUB, NOW), 'cap-members', {max: 20});
    assert.equal(c.members.length, 20);
});


test('clubPeople: the Club role only, in members order', () => {
    const c = kettenfett();
    addMember(c, MIA, team('sprockets'), NOW);
    addMember(c, TOM, CLUB, NOW);
    addMember(c, LENA, CLUB, NOW);
    assert.deepEqual(clubPeople(c), [TOM, LENA]);
});


test('the last Club person cannot be demoted or removed; with a second one both work', () => {
    const c = kettenfett();
    addMember(c, LENA, CLUB, NOW);
    addMember(c, MIA, team('sprockets'), NOW);
    assert.equal(isLastClub(c, LENA), true);
    assert.equal(isLastClub(c, MIA), false);
    codeOf(() => setGrant(c, LENA, team('sprockets'), NOW), 'last-club');
    codeOf(() => removeMember(c, LENA), 'last-club');
    assert.equal(memberOf(c, LENA).role, 'club', 'nothing changed');
    assert.equal(c.members.length, 2);

    // a role change that keeps Club is no downgrade
    assert.deepEqual(setGrant(c, LENA, CLUB, NOW), {pid: LENA, role: 'club', teams: [], at: new Date(NOW).toISOString()});

    addMember(c, TOM, CLUB, NOW);
    assert.equal(isLastClub(c, LENA), false);
    const m = setGrant(c, LENA, team('rollers-a'), NOW);
    assert.deepEqual([m.role, m.teams], ['team', ['rollers-a']]);
    assert.equal(isLastClub(c, TOM), true);
    codeOf(() => removeMember(c, TOM), 'last-club');
    assert.deepEqual(removeMember(c, LENA).pid, LENA);
    assert.equal(memberOf(c, LENA), null);

    assert.equal(isLastClub(c, MIA), false, 'a Team person is never the last Club person');
    assert.deepEqual(setGrant(c, MIA, CLUB, NOW).role, 'club');
    assert.deepEqual(clubPeople(c), [MIA, TOM]);
});


test('setGrant and removeMember: a person who is not a member', () => {
    const c = kettenfett();
    addMember(c, LENA, CLUB, NOW);
    codeOf(() => setGrant(c, MIA, CLUB, NOW), 'not-member');
    codeOf(() => removeMember(c, MIA), 'not-member');
    // a refused grant changes nothing
    addMember(c, MIA, team('sprockets'), NOW);
    codeOf(() => setGrant(c, MIA, team('nope'), NOW), 'no-teams');
    assert.deepEqual(memberOf(c, MIA).teams, ['sprockets']);
});


test('dropTeamGrants: a member keeps its place with no team, an invite with none goes', () => {
    const c = kettenfett();
    addMember(c, LENA, CLUB, NOW);
    addMember(c, MIA, team('rollers-a'), NOW);
    addMember(c, TOM, team('rollers-a', 'sprockets'), NOW);
    const only = invite(c, {role: 'team', teams: ['rollers-a']});
    const both = invite(c, {role: 'team', teams: ['rollers-a', 'sprockets']});
    const club = invite(c);
    dropTeamGrants(c, 'rollers-a');
    assert.deepEqual(memberOf(c, MIA), {pid: MIA, role: 'team', teams: [], at: new Date(NOW).toISOString()});
    assert.deepEqual(memberOf(c, TOM).teams, ['sprockets']);
    assert.deepEqual(memberOf(c, LENA).teams, []);
    assert.deepEqual(c.invites.map(i => i.id), [both.id, club.id]);
    assert.deepEqual(c.invites[0].teams, ['sprockets']);
    assert.equal(c.invites.some(i => i.id === only.id), false);
    // a slug nobody holds changes nothing
    dropTeamGrants(c, 'nope');
    assert.equal(c.invites.length, 2);
});


test('roleLabel: Club, Team with the team names, Team alone with no team left', () => {
    const c = kettenfett();
    assert.equal(roleLabel(c, CLUB), 'Club');
    assert.equal(roleLabel(c, team('rollers-a')), 'Team (Rollers A)');
    assert.equal(roleLabel(c, team('rollers-a', 'sprockets')), 'Team (Rollers A, Sprockets)');
    assert.equal(roleLabel(c, team('rollers-a', 'gone')), 'Team (Rollers A)', 'a slug no longer there is left out');
    assert.equal(roleLabel(c, team()), 'Team');
    assert.equal(roleLabel(c, team('gone')), 'Team');
    assert.equal(roleLabel(c, memberOf({members: [{pid: MIA, role: 'team', teams: []}]}, MIA)), 'Team');
});


test('addInvite: only the hash is stored; inviteOf finds it, takeInvite once', () => {
    const c = kettenfett();
    const t = newToken();
    const made = addInvite(c, {role: 'team', teams: ['sprockets', 'rollers-a'], by: LENA, to: 'mia@example.org'}, NOW, t);
    assert.equal(made.token, t.token);
    assert.match(made.id, /^[0-9a-hjkmnp-tv-z]{8}$/);
    assert.equal(JSON.stringify(c).includes(t.token), false, 'no plain token in the club');
    assert.deepEqual(c.invites, [{
        hash: t.hash, id: made.id, role: 'team', teams: ['rollers-a', 'sprockets'], by: LENA,
        createdAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + INVITE_MS).toISOString(), to: 'mia@example.org',
    }]);
    assert.equal(invite(c).id.length, 8);
    assert.equal(c.invites[1].to, null);

    assert.equal(inviteOf(c, t.hash, NOW + DAY), c.invites[0]);
    assert.equal(inviteOf(c, t.hash, NOW + DAY), c.invites[0], 'inviteOf changes nothing');
    assert.equal(c.invites.length, 2);
    assert.equal(inviteOf(c, 'a'.repeat(64), NOW), null);
    assert.equal(inviteOf(c, undefined, NOW), null);

    const taken = takeInvite(c, t.hash, NOW + DAY);
    assert.equal(taken.id, made.id);
    assert.equal(takeInvite(c, t.hash, NOW + DAY), null, 'once');
    assert.equal(c.invites.length, 1);
});


test('addInvite: a bad grant is refused before anything is stored', () => {
    const c = kettenfett();
    codeOf(() => addInvite(c, {role: 'team', teams: [], by: LENA}, NOW), 'no-teams');
    codeOf(() => addInvite(c, {role: 'owner', teams: [], by: LENA}, NOW), 'bad-role');
    assert.deepEqual(c.invites, []);
});


test('invites live 7 days; an unreadable expiry counts as expired', () => {
    const c = kettenfett();
    const t = newToken();
    addInvite(c, {role: 'club', by: LENA}, NOW, t);
    assert.equal(hasExpiredInvites(c, NOW), false);
    assert.notEqual(inviteOf(c, t.hash, NOW + 7 * DAY), null, 'on the last millisecond');
    assert.equal(inviteOf(c, t.hash, NOW + 7 * DAY + 1), null);
    assert.equal(takeInvite(c, t.hash, NOW + 7 * DAY + 1), null);
    assert.equal(c.invites.length, 1, 'a take of an expired invite leaves it for the sweep');
    assert.equal(hasExpiredInvites(c, NOW + 7 * DAY + 1), true);
    assert.deepEqual(openInvites(c, NOW + 7 * DAY + 1), []);

    c.invites[0].expiresAt = 'garbage';
    assert.equal(inviteOf(c, t.hash, NOW), null);
    assert.equal(hasExpiredInvites(c, NOW), true);
    assert.equal(dropExpiredInvites(c, NOW), 1);
    assert.deepEqual(c.invites, []);
    assert.equal(dropExpiredInvites(c, NOW), 0);
});


test('the 11th live invite is refused; an expired one does not count', () => {
    const c = kettenfett();
    for (let i = 0; i < MAX_INVITES; i++) {
        invite(c, {}, NOW + i * 1000);
    }
    codeOf(() => invite(c, {}, NOW + 20000), 'cap-invites', {max: 10});
    assert.equal(c.invites.length, 10);
    // the first one expires; room for one more
    const later = NOW + 7 * DAY + 500;
    assert.equal(openInvites(c, later).length, 9);
    invite(c, {}, later);
    assert.equal(c.invites.length, 11, 'the expired one stays until the sweep');
    codeOf(() => invite(c, {}, later), 'cap-invites', {max: 10});
});


test('openInvites newest first; withdrawInvite; dropExpiredInvites keeps the live ones', () => {
    const c = kettenfett();
    const a = invite(c, {}, NOW);
    const b = invite(c, {}, NOW + DAY);
    const d = invite(c, {}, NOW + 2 * DAY);
    assert.deepEqual(openInvites(c, NOW + 3 * DAY).map(i => i.id), [d.id, b.id, a.id]);
    assert.equal(withdrawInvite(c, b.id).id, b.id);
    assert.equal(withdrawInvite(c, b.id), null);
    assert.deepEqual(openInvites(c, NOW + 3 * DAY).map(i => i.id), [d.id, a.id]);

    const at = NOW + 7 * DAY + DAY / 2;
    assert.equal(hasExpiredInvites(c, at), true);
    assert.equal(dropExpiredInvites(c, at), 1);
    assert.deepEqual(c.invites.map(i => i.id), [d.id]);
    assert.equal(hasExpiredInvites(c, at), false);
});


test('allowed: Club everything, Team only team/plan/inbox in a team of its own', () => {
    const lena = {role: 'club', teams: []};
    const mia = {role: 'team', teams: ['rollers-a']};
    for (const action of ['club', 'people', 'teams', 'team', 'plan', 'inbox', 'anything']) {
        assert.equal(allowed(lena, action), true);
        assert.equal(allowed(lena, action, 'sprockets'), true);
    }
    for (const action of ['team', 'plan', 'inbox']) {
        assert.equal(allowed(mia, action, 'rollers-a'), true, action);
        assert.equal(allowed(mia, action, 'sprockets'), false, action);
        assert.equal(allowed(mia, action, null), false, action);
        assert.equal(allowed(mia, action), false, action);
    }
    for (const action of ['club', 'people', 'teams', 'support', 'delete']) {
        assert.equal(allowed(mia, action, 'rollers-a'), false, action);
        assert.equal(allowed(mia, action, null), false, action);
    }
    assert.equal(allowed({role: 'team', teams: []}, 'team', 'rollers-a'), false);
    assert.equal(allowed({role: 'team', teams: ['rollers-a']}, 'team', ['rollers-a']), false, 'a slug is a string');
    assert.equal(allowed({role: 'owner', teams: []}, 'team', 'rollers-a'), false);
    assert.equal(allowed({}, 'team', 'rollers-a'), false);
    assert.equal(allowed(null, 'team', 'rollers-a'), false);
});
