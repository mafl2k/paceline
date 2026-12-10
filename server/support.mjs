// Support access (user, 25 Nov 2026): a captain allows the operator in from the club settings
// ("Get help from the operator", with an optional one-line note), for SUPPORT_MS (7 days) or until
// Stop; the operator opens a club with a running request from /admin ("Open club"), which makes no
// link and touches none of the club's tokens: it sets the operator cookie OPERATOR_COOKIE, whose
// token the server keeps in memory for OPERATOR_MS (1 hour; a restart ends it). The club JSON holds
// `support: {until, note, at} | null` (ISO times); a club stored before has none, read as off.
// This module: the club side (supportOf, allowSupport, stopSupport, cleanNote) and the operator
// sessions (makeOperatorSessions, kept in the admin state, admin.mjs). `at` is the start of a
// continuous run of the request: a renewal while on keeps it, an allow after the end or a Stop
// starts a new run. An operator session belongs to the run it was opened under (its `at`), so the
// end of a run ends it even when the club allows again before the operator's next request. The cookie and principal()
// are in web.mjs, the pages in settings-page.mjs, ui.mjs and admin.mjs.
import {addLog} from './club.mjs';
import {cleanName, newToken, tokenHash, TOKEN_RE} from './ids.mjs';

export const SUPPORT_MS = 7 * 24 * 3600 * 1000;
export const OPERATOR_MS = 3600 * 1000;
export const SUPPORT_NOTE_MAX = 200;
export const OPERATOR_COOKIE = '__Host-pl_op';
// Operator sessions kept at most; the oldest goes first (the operator's own clicks, behind the login).
export const OPERATOR_SESSIONS_MAX = 100;

const iso = ms => new Date(ms).toISOString();


// The club's help request while it runs at `now`: {until (ms), note, at}; else null (none, Stop,
// ended by time, or a value that is no request).
export function supportOf(club, now) {
    const s = club?.support;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) {
        return null;
    }
    const until = Date.parse(s.until);
    if (!Number.isFinite(until) || until <= now) {
        return null;
    }
    return {until, note: typeof s.note === 'string' ? s.note : '', at: s.at};
}


// The note as typed, cleaned to one line as other free text (cleanName: white space collapsed,
// control and hidden characters refused): '' for none, null when it is longer than
// SUPPORT_NOTE_MAX or holds what no line may.
export function cleanNote(s) {
    return cleanName(String(s ?? ''), 0, SUPPORT_NOTE_MAX);
}


// Whether the club holds a help request that no longer runs (ended by time, or a value that is no
// request): the store's sweep clears it, so an ended request's note is not kept.
export function staleSupport(club, now) {
    return club?.support != null && supportOf(club, now) === null;
}


// Allow the operator in for SUPPORT_MS from `now`, with `note` (cleaned): while on it renews to 7
// days from now and replaces the note, in the same run (`at` stays); else a new run starts now. The
// club log notes it with its end (label: the ISO time).
export function allowSupport(club, note, now) {
    const until = iso(now + SUPPORT_MS);
    const running = supportOf(club, now);
    club.support = {until, note, at: running !== null && typeof running.at === 'string' ? running.at : iso(now)};
    addLog(club, {at: iso(now), what: 'support-on', label: until});
}


// Stop: the request ends at once (and with it every operator session of the club, which the caller
// ends in the admin state). false when none was running: a request left after its end is cleared
// (its note goes), without a log line.
export function stopSupport(club, now) {
    if (supportOf(club, now) === null) {
        if (club.support != null) {
            club.support = null;
        }
        return false;
    }
    club.support = null;
    addLog(club, {at: iso(now), what: 'support-off'});
    return true;
}


// The operator sessions, in memory only: hash of the cookie's token -> {cid, at (the run's start,
// support.at), expires (ms)}. open(cid, at, now) gives the token for the cookie; get(token, now) the
// session while it lasts, else null; end(token), endClub(cid) (Stop, restore), sweep(now) drops the
// ended ones.
export function makeOperatorSessions() {
    const sessions = new Map();
    return {
        open(cid, at, now) {
            const {token, hash} = newToken();
            sessions.set(hash, {cid, at, expires: now + OPERATOR_MS});
            if (sessions.size > OPERATOR_SESSIONS_MAX) {
                sessions.delete(sessions.keys().next().value);
            }
            return token;
        },
        get(token, now) {
            if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
                return null;
            }
            const s = sessions.get(tokenHash(token));
            return s !== undefined && now < s.expires ? {cid: s.cid, at: s.at, expires: s.expires} : null;
        },
        end(token) {
            if (typeof token === 'string' && TOKEN_RE.test(token)) {
                sessions.delete(tokenHash(token));
            }
        },
        endClub(cid) {
            for (const [hash, s] of sessions) {
                if (s.cid === cid) {
                    sessions.delete(hash);
                }
            }
        },
        sweep(now) {
            let n = 0;
            for (const [hash, s] of sessions) {
                if (now >= s.expires) {
                    sessions.delete(hash);
                    n++;
                }
            }
            return n;
        },
        size: () => sessions.size,
    };
}
