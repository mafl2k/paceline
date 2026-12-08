// A person (captain account): name, address, the ways to sign in, devices and tokens, a log. Pure:
// no files, no clock, no network. The functions change the person object they get (the clone inside
// a store change) and take the time as `now` (ms); times are stored as ISO strings.
import {ClubError, addLog} from './club.mjs';
import {CID_RE, cleanName} from './ids.mjs';

export const PID_RE = CID_RE;
export const PERSON_NAME_MAX = 60;
export const ACCOUNT_IDLE_MS = 30 * 24 * 3600 * 1000;
export const MAX_PERSON_BYTES = 65536;
export const WAYS = ['discord', 'google'];

// the key of each way's value: {id, at} for Discord, {sub, at} for Google
const WAY_KEY = {discord: 'id', google: 'sub'};

const iso = ms => new Date(ms).toISOString();


// A new person: no way linked, no device, never signed in elsewhere. `confirmed` when the address
// was just proven (the confirm link or a Discord/Google sign-in).
export function newPerson({id, name, email, now, confirmed = false}) {
    if (typeof id !== 'string' || !PID_RE.test(id)) {
        throw new TypeError(`bad person id ${id}`);
    }
    const clean = cleanName(name, 1, PERSON_NAME_MAX);
    if (clean === null) {
        throw new ClubError('bad-person-name', {max: PERSON_NAME_MAX});
    }
    return {
        id, name: clean, email, discord: null, google: null, tokens: [],
        createdAt: iso(now), confirmedAt: confirmed ? iso(now) : null, usedAt: iso(now), idleFrom: null, log: [],
    };
}


const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);


// What is wrong with a person as the store read it for `pid`, or null.
export function personDamage(p, pid) {
    if (!isObject(p)) {
        return 'not an object';
    }
    if (p.id !== pid) {
        return 'id differs from its key';
    }
    if (typeof pid !== 'string' || !PID_RE.test(pid)) {
        return 'bad id';
    }
    if (typeof p.name !== 'string' || [...p.name].length < 1 || [...p.name].length > PERSON_NAME_MAX) {
        return 'bad name';
    }
    if (typeof p.email !== 'string') {
        return 'bad email';
    }
    if (p.discord !== null && !(isObject(p.discord) && typeof p.discord.id === 'string' && typeof p.discord.at === 'string')) {
        return 'bad discord';
    }
    if (p.google !== null && !(isObject(p.google) && typeof p.google.sub === 'string' && typeof p.google.at === 'string')) {
        return 'bad google';
    }
    if (!Array.isArray(p.tokens)) {
        return 'bad tokens';
    }
    if (!Array.isArray(p.log)) {
        return 'bad log';
    }
    if (typeof p.createdAt !== 'string') {
        return 'bad createdAt';
    }
    if (p.confirmedAt !== null && typeof p.confirmedAt !== 'string') {
        return 'bad confirmedAt';
    }
    if (typeof p.usedAt !== 'string') {
        return 'bad usedAt';
    }
    if (p.idleFrom !== null && typeof p.idleFrom !== 'string') {
        return 'bad idleFrom';
    }
    return null;
}


// The cleaned name; ClubError('bad-person-name') when the name is not allowed.
export function renamePerson(person, name, now) {
    const clean = cleanName(name, 1, PERSON_NAME_MAX);
    if (clean === null) {
        throw new ClubError('bad-person-name', {max: PERSON_NAME_MAX});
    }
    person.name = clean;
    addLog(person, {at: iso(now), what: 'name', label: clean});
    return clean;
}


// The name Google or Discord reported, as the Create account page suggests it (register-simple
// Ruling 13): trimmed, white space collapsed, cut to PERSON_NAME_MAX code points, then the rules of
// "Your name" (cleanName); '' when there is none or they refuse it (a control or bidi character).
export function suggestedName(raw) {
    if (typeof raw !== 'string') {
        return '';
    }
    const cut = [...raw.trim().replace(/\s+/g, ' ')].slice(0, PERSON_NAME_MAX).join('');
    return cleanName(cut, 1, PERSON_NAME_MAX) ?? '';
}


// `value` is {id} for Discord and {sub} for Google. Replaces a link already there. `by` (a pid, or
// null for the operator), when given, goes into the log entry.
export function linkWay(person, way, value, now, {by} = {}) {
    if (!WAYS.includes(way)) {
        throw new TypeError(`bad way ${way}`);
    }
    const key = WAY_KEY[way];
    if (!isObject(value) || typeof value[key] !== 'string' || value[key] === '') {
        throw new TypeError(`bad ${way} value`);
    }
    person[way] = {[key]: value[key], at: iso(now)};
    addLog(person, {at: iso(now), what: `${way}-added`, ...(by !== undefined ? {by} : {})});
}


// False when no such link was there. `by` as for linkWay.
export function unlinkWay(person, way, now, {by} = {}) {
    if (!WAYS.includes(way)) {
        throw new TypeError(`bad way ${way}`);
    }
    if (person[way] === null || person[way] === undefined) {
        return false;
    }
    person[way] = null;
    addLog(person, {at: iso(now), what: `${way}-removed`, ...(by !== undefined ? {by} : {})});
    return true;
}


// An account in no club (active, pending or trashed) goes when it was never confirmed, or when it
// has no live device and the later of usedAt (last sign-in, renewal …) and idleFrom (the last time
// it lost a device or its last club) is more than 30 days ago. An unreadable or missing time counts
// as long ago.
export function idleAccount(person, inClub, now) {
    if (inClub) {
        return false;
    }
    if (person.confirmedAt === null) {
        return true;
    }
    const tokens = Array.isArray(person.tokens) ? person.tokens : [];
    if (tokens.some(tk => tk !== null && typeof tk === 'object' && tk.kind === 'device' && Date.parse(tk.expiresAt) >= now)) {
        return false;
    }
    const last = Math.max(Date.parse(person.usedAt) || 0, Date.parse(person.idleFrom) || 0);
    return now - last > ACCOUNT_IDLE_MS;
}
