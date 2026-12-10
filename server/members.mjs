// A club's people: members with a role (Club, or Team for chosen teams) and the invites that bring
// new ones. Pure: the functions change the club object they get (the clone inside store.change) and
// take the time as `now` (ms); times are stored as ISO strings. `club.members` and `club.invites`
// are arrays.
import {ClubError, addLog} from './club.mjs';
import {newToken, randomId} from './ids.mjs';

export const ROLES = ['club', 'team'];
export const MAX_MEMBERS = 20;
export const MAX_INVITES = 10;
export const MAX_CLUBS_PER_PERSON = 20;
export const MAX_STARTED = 3;
export const INVITE_MS = 7 * 24 * 3600 * 1000;
// what the Team role may do, always in one of its own teams
export const TEAM_ACTIONS = new Set(['team', 'plan', 'inbox']);

const iso = ms => new Date(ms).toISOString();

// An unreadable expiresAt counts as expired (as in tokens.mjs and devices.mjs).
const expired = (invite, now) => !(Date.parse(invite.expiresAt) >= now);


export function memberOf(club, pid) {
    return club.members.find(m => m.pid === pid) ?? null;
}


// The Club people, in `members` order.
export function clubPeople(club) {
    return club.members.filter(m => m.role === 'club').map(m => m.pid);
}


// The grant as it will be stored: Club has no teams; Team needs at least one team of the club,
// duplicates dropped, in the club's team order.
export function checkGrant(club, {role, teams}) {
    if (!ROLES.includes(role)) {
        throw new ClubError('bad-role');
    }
    if (role === 'club') {
        return {role, teams: []};
    }
    if (!Array.isArray(teams) || teams.length === 0) {
        throw new ClubError('no-teams');
    }
    if (!teams.every(s => typeof s === 'string' && Object.hasOwn(club.teams, s))) {
        throw new ClubError('no-teams');
    }
    const wanted = new Set(teams);
    return {role, teams: Object.keys(club.teams).filter(s => wanted.has(s))};
}


export function addMember(club, pid, grant, now) {
    const {role, teams} = checkGrant(club, grant);
    if (memberOf(club, pid) !== null) {
        throw new ClubError('already-member');
    }
    if (club.members.length >= MAX_MEMBERS) {
        throw new ClubError('cap-members', {max: MAX_MEMBERS});
    }
    const member = {pid, role, teams, at: iso(now)};
    club.members.push(member);
    return member;
}


// pid is the only person with the Club role.
export function isLastClub(club, pid) {
    const people = clubPeople(club);
    return people.length === 1 && people[0] === pid;
}


export function setGrant(club, pid, grant, now) {
    const member = memberOf(club, pid);
    if (member === null) {
        throw new ClubError('not-member');
    }
    const {role, teams} = checkGrant(club, grant);
    if (role !== 'club' && isLastClub(club, pid)) {
        throw new ClubError('last-club');
    }
    member.role = role;
    member.teams = teams;
    return member;
}


export function removeMember(club, pid) {
    const member = memberOf(club, pid);
    if (member === null) {
        throw new ClubError('not-member');
    }
    if (isLastClub(club, pid)) {
        throw new ClubError('last-club');
    }
    club.members.splice(club.members.indexOf(member), 1);
    return member;
}


// A delete confirmation of the club (a token `confirm`, action `delete`) that person `pid` asked for.
export const isDeleteLinkOf = (token, pid) => token?.kind === 'confirm' && token.action === 'delete' && token.by === pid;


// The club's delete confirmations that `pid` asked for go (it leaves the club, loses the Club role,
// or its address changes): a link mailed while it was Club must never work again, also after it
// gets the Club role back. How many went.
export function dropDeleteLinks(club, pid) {
    const before = club.tokens.length;
    club.tokens = club.tokens.filter(x => !isDeleteLinkOf(x, pid));
    return before - club.tokens.length;
}


// The invites person `pid` made go (it leaves the club or loses the Club role; the same doors as
// dropDeleteLinks, in the same write): a link made while it was Club must never bring anyone in
// again, the maker included. Each one still open is logged "Invite withdrawn: <role>" with `by`
// (whoever's act ended it). The operator's invites (`by: null`) and other people's stay. How many
// open ones went.
export function dropInvitesBy(club, pid, {now, by}) {
    const at = iso(now);
    let open = 0;
    club.invites = club.invites.filter(inv => {
        if (inv.by !== pid || pid === null) {
            return true;
        }
        if (!expired(inv, now)) {
            addLog(club, {at, what: 'invite-withdrawn', label: roleLabel(club, inv), by});
            open++;
        }
        return false;
    });
    return open;
}


// A team is gone: its slug leaves every Team member and every invite. An invite left with no team
// goes; a member stays, with `teams: []` (it sees "No team is shared with you yet").
export function dropTeamGrants(club, slug) {
    for (const m of club.members) {
        if (m.role === 'team') {
            m.teams = m.teams.filter(s => s !== slug);
        }
    }
    club.invites = club.invites.filter(inv => {
        if (inv.role !== 'team' || !inv.teams.includes(slug)) {
            return true;
        }
        inv.teams = inv.teams.filter(s => s !== slug);
        return inv.teams.length > 0;
    });
}


// 'Club', 'Team (Rollers A, Sprockets)'; a team that is no longer there is left out, and a Team
// grant with none left is 'Team'.
export function roleLabel(club, {role, teams}) {
    if (role === 'club') {
        return 'Club';
    }
    const names = (teams ?? []).filter(s => Object.hasOwn(club.teams, s)).map(s => club.teams[s].name);
    return names.length > 0 ? `Team (${names.join(', ')})` : 'Team';
}


// Only the hash of the link token is stored; the token is returned once, for the link.
export function addInvite(club, {role, teams, by, to = null}, now, t = newToken()) {
    const grant = checkGrant(club, {role, teams});
    if (club.invites.filter(inv => !expired(inv, now)).length >= MAX_INVITES) {
        throw new ClubError('cap-invites', {max: MAX_INVITES});
    }
    const id = randomId(8);
    club.invites.push({
        hash: t.hash, id, role: grant.role, teams: grant.teams, by,
        createdAt: iso(now), expiresAt: iso(now + INVITE_MS), to,
    });
    return {token: t.token, id};
}


// A live invite by the hash of its token. Changes nothing.
export function inviteOf(club, hash, now) {
    return club.invites.find(inv => inv.hash === hash && !expired(inv, now)) ?? null;
}


// The invite, removed: it works once.
export function takeInvite(club, hash, now) {
    const invite = inviteOf(club, hash, now);
    if (invite === null) {
        return null;
    }
    club.invites.splice(club.invites.indexOf(invite), 1);
    return invite;
}


export function withdrawInvite(club, id) {
    const invite = club.invites.find(inv => inv.id === id);
    if (!invite) {
        return null;
    }
    club.invites.splice(club.invites.indexOf(invite), 1);
    return invite;
}


// The live invites, newest first (the later one of two made at the same time comes first).
export function openInvites(club, now) {
    return club.invites
        .filter(inv => !expired(inv, now))
        .reverse()
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}


export function hasExpiredInvites(club, now) {
    return club.invites.some(inv => expired(inv, now));
}


// How many went.
export function dropExpiredInvites(club, now) {
    const before = club.invites.length;
    club.invites = club.invites.filter(inv => !expired(inv, now));
    return before - club.invites.length;
}


// The one place a role is checked. `team` is the slug the action works in, null for none.
export function allowed(who, action, team = null) {
    if (who?.role === 'club') {
        return true;
    }
    if (who?.role === 'team') {
        return TEAM_ACTIONS.has(action) && typeof team === 'string' && Array.isArray(who.teams) && who.teams.includes(team);
    }
    return false;
}
