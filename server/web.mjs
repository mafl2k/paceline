// The public pages and the club link (spec §5, §5.1; captain accounts): the start page (a browser
// signed in goes on to /manage, or to the club picker when it is in several clubs and has none
// chosen; one with only old club links in its cookie gets the old-cookie page), /m/<token> (an
// active club's link only: a GET shows a button, its POST sends a sign-in mail to the club's first
// Club person, the hard cut; a pending club's link of before starts nothing, register-simple),
// /t/<token> (a club's delete, a person's address change or Delete account, confirmed by mail), the
// one way in by mail (/signin, the code, /s/<token>: device sign-in of the person with that address,
// signin.mjs and devices.mjs; for an address without an account the name page, POST /signin/name,
// which makes the account; /lost of before goes to the start page, /register of before to Sign in;
// a request from Create account with Google or Discord carries create {name, way, key} for someone
// new or {way, key} for someone adding the way to their account, ways-web.mjs, which also has the
// routes of both ways, /discord/…, /google/… and /signin/new), the checks before
// a new club starts (newClubRefusal: Register a club, account.mjs),
// renewing the device on a captain page (renewSignIn), the privacy page (§9), the club worked in
// (POST /switch sets __Host-pl_at; /logout-all ends this browser's device, endSignIn), the operator
// cookie of Open club (support.mjs), and the gate in front of every /manage* request (the club's own
// routes are in manage.mjs).
// One browser holds one person: __Host-pl_me is one device token of that person (devices are the
// person's, people.mjs), __Host-pl_at the club it works in (a club id, not secret: every request
// checks that the person is still in it).
// Plain forms, no scripts, in the captain pages' look (publicPage in ui.mjs). No GET changes anything: mail scanners and link previews open every link.
// The one exception is a return from Discord or Google (GET /discord/back, /google/back, ways-web.mjs)
// whose state is this browser's own (its state cookie): only the browser that pressed the button can
// bring that back.
// Every POST passes the same-origin check first. Links and codes travel only by mail, built from
// PUBLIC_URL, never from the Host header; since the hard cut a club link signs in nobody: only a
// device token (a sign-in by mail, Discord or Google) signs a person in. Nothing here logs a token or
// an address.
import {domainToASCII} from 'node:url';
import {CID_RE, TOKEN_RE, tokenHash, newToken, randomId, cleanName, nameKey} from './ids.mjs';
import {ClubError, addLog} from './club.mjs';
import {isZone} from './time.mjs';
import {isAddress} from './mail.mjs';
import {mailContent, operatorAddress} from './mail-content.mjs';
import {clientIp, makeLimiter, makeSlots, SHEET_UPLOADS_MAX} from './limits.mjs';
import {readBody, BODY_MS, send, html, sameOrigin, parseForm, parseCookies} from './http.mjs';
import {esc, t, andList, maskAddress, retentionText, monthsText} from './pages.mjs';
import {logoHref} from './static.mjs';
import {usableLink, addConfirm, addEmailToken, liveToken, takeToken} from './tokens.mjs';
import {makeFlashes, redirectWithFlash} from './flash.mjs';
import {signedOutPage, publicPage, flashBlock, postForm, sevLine, th, backBar} from './ui.mjs';
import {ic} from './icons.mjs';
import {OPERATOR_COOKIE, supportOf} from './support.mjs';
import {DEVICE_MS, addDevice, deviceLabel, deviceOfHash, endAllDevices, endDevice, expiredDevices, liveDevice, needsRenew, renewDevice} from './devices.mjs';
import {ASK_COOKIE, drawSignIn, makeSignInRequests} from './signin.mjs';
import {makeDiscordFlows} from './discord.mjs';
import {newPerson, linkWay, PERSON_NAME_MAX} from './people.mjs';
import {clubPeople, isLastClub, memberOf, removeMember, roleLabel, isDeleteLinkOf, dropDeleteLinks, dropInvitesBy} from './members.mjs';
// cycles (invite.mjs and ways-web.mjs import this module): each only calls the other's functions,
// never at load
import {answerInvite} from './invite.mjs';
import {PROVIDERS, addWay, wayButtons, waysHtml, waysOn} from './ways-web.mjs';

// The club cookie of before captain accounts: only read (its devices become the sign-in once,
// upgradeOldCookie; old club links, the old-cookie page) and cleared, never written.
export const CLUB_COOKIE = '__Host-pl_club';
// One device token of the signed-in person, and the club it works in (a club id).
export const ME_COOKIE = '__Host-pl_me';
export const AT_COOKIE = '__Host-pl_at';
// as long as a device lasts (devices.mjs): 30 days, 2592000 s, set again on every renewing GET
export const COOKIE_MAX_AGE = DEVICE_MS / 1000;
export const COOKIE_ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/';
// urlencoded forms: small bodies, the default 30 s deadline
export const FORM_BYTES = 64 * 1024;

const iso = ms => new Date(ms).toISOString();

const HOUR_MS = 3600 * 1000;
// The sign-in requests per client address (POST /signin, an old link's Send a sign-in mail; spec §8:
// 5/h, 20/day), in web.lost (named after the Lost link of before).
const FORM_WINDOWS = [{ms: HOUR_MS, max: 5}, {ms: 24 * HOUR_MS, max: 20}];
// New clubs per client address (controller ruling, 16 Nov 2026): Register a club starts at most 3 a
// day from one client.
const NEW_CLUBS_PER_IP = [{ms: 24 * HOUR_MS, max: 3}];
// Team deletes per club a day (controller ruling, 16 Nov 2026): each retires a slug for good, and
// retired_slugs is read at every start, so an add-and-delete loop must not grow it without bound.
export const TEAM_DELETES_PER_DAY = 20;
const TEAM_DELETES = [{ms: 24 * HOUR_MS, max: TEAM_DELETES_PER_DAY}];
// Remove a rider per club a day (coordinator ruling, 19 Nov 2026): each costs a pass over the club's
// recordings, a line on the erasure list and an operator mail.
export const RIDER_REMOVALS_PER_DAY = 20;
const RIDER_REMOVALS = [{ms: 24 * HOUR_MS, max: RIDER_REMOVALS_PER_DAY}];
// Sheet uploads and their previews (the dry run) per club in 10 minutes (plan 3b, spec §5.4 "Calls
// made while planning"): each parses the files, so both count, when they get their slot; then 429.
export const SHEET_PARSES_PER_10_MIN = 60;
const SHEET_PARSES = [{ms: 10 * 60000, max: SHEET_PARSES_PER_10_MIN}];
// Invites mailed per club a day (captain accounts: People, manage-people.mjs), counted when the mail
// is queued; an invite with a link only counts nothing.
export const INVITES_MAILED_PER_DAY = 10;
const INVITES_MAILED = [{ms: 24 * HOUR_MS, max: INVITES_MAILED_PER_DAY}];

// Wrong sign-in codes per client address (device sign-in): 20 an hour, apart from the riders'
// codeFails. Each request has its own 5 tries (signin.mjs).
export const SIGNIN_CODE_FAILS = [{ms: HOUR_MS, max: 20}];

// Returns from Discord per client address (GET /discord/back, every one counts): 20 an hour.
export const DISCORD_BACKS = [{ms: HOUR_MS, max: 20}];
// Starts of a Discord flow per client address (POST /discord/start): 20 an hour, so one client
// cannot push every other browser's flow out of the FLOWS_MAX (discord.mjs).
export const DISCORD_STARTS = [{ms: HOUR_MS, max: 20}];
// Google's, the same and counted apart (GET /google/back, POST /google/start).
export const GOOGLE_BACKS = [{ms: HOUR_MS, max: 20}];
export const GOOGLE_STARTS = [{ms: HOUR_MS, max: 20}];

// The runtime's zone list; it lacks UTC and a few current ids (Europe/Kyiv, Asia/Kolkata).
const ZONES = new Set(Intl.supportedValuesOf('timeZone'));


// What the web routes keep while the server runs, in memory only: the sign-in requests per client
// address, the clubs each client address started, each club's team deletes, rider removals, sheet parses
// (uploads and previews) and invites mailed (by club id), the wrong sign-in codes and the Discord and Google starts and
// returns per client address, the pending sign-in requests (signin.mjs), the flows of both ways
// (discord.mjs makeDiscordFlows, kept as `discordFlows`) and the
// one-shot flashes of the captain pages (flash.mjs). sweep(now) drops expired counters, requests,
// flows and flashes.
export function makeWebState() {
    const limits = {
        lost: makeLimiter(FORM_WINDOWS), newClubs: makeLimiter(NEW_CLUBS_PER_IP),
        teamDeletes: makeLimiter(TEAM_DELETES), sheetParses: makeLimiter(SHEET_PARSES), riderRemovals: makeLimiter(RIDER_REMOVALS),
        codeFails: makeLimiter(SIGNIN_CODE_FAILS), discordBacks: makeLimiter(DISCORD_BACKS), discordStarts: makeLimiter(DISCORD_STARTS),
        googleBacks: makeLimiter(GOOGLE_BACKS), googleStarts: makeLimiter(GOOGLE_STARTS), invitesMailed: makeLimiter(INVITES_MAILED),
    };
    // sheetUploads: the sheet uploads in flight, one per club and SHEET_UPLOADS_MAX in all (manage.mjs);
    // sheetBodyMs: the deadline for an upload's body (a test shortens it)
    const flashes = makeFlashes();
    const signins = makeSignInRequests();
    const discordFlows = makeDiscordFlows();
    return {
        ...limits, sheetUploads: makeSlots(SHEET_UPLOADS_MAX), sheetBodyMs: BODY_MS, flashes, signins, discordFlows,
        sweep: now => Object.values(limits).reduce((n, l) => n + l.sweep(now), 0) + flashes.sweep(now) + signins.sweep(now)
            + discordFlows.sweep(now),
    };
}


// The club cookie of before captain accounts kept up to CLUB_COOKIE_MAX tokens, joined by '.' (never
// in a token, TOKEN_RE). It is only read now: its devices become the sign-in once (upgradeOldCookie),
// its old club links name their clubs on the start page.
export const CLUB_COOKIE_MAX = 5;
const COOKIE_SEP = '.';


// The well-formed tokens of the club cookie, in its order, each once, at most CLUB_COOKIE_MAX.
export function cookieTokens(req) {
    const raw = parseCookies(req.headers.cookie).get(CLUB_COOKIE);
    if (raw === undefined) {
        return [];
    }
    return [...new Set(raw.split(COOKIE_SEP).filter(tok => TOKEN_RE.test(tok)))].slice(0, CLUB_COOKIE_MAX);
}


// The old club links in the club cookie (from before the hard cut), in its order: {circle, tok,
// name} for each token that is a live link (tokens.mjs usableLink) of an active club, one per club.
// They open nothing; the start page offers a sign-in mail for each club instead. `now` is ctx.now (a
// caller without one reads the clock).
export function oldCookieClubs(req, {store, now = Date.now()}) {
    const out = [];
    for (const tok of cookieTokens(req)) {
        const hash = tokenHash(tok);
        const owner = store.tokenOwner(hash);
        const club = owner ? store.get(owner.cid) : null;
        if (!club || out.some(c => c.circle === owner.cid) || owner.token.kind !== 'link' || !usableLink(club, hash, now)) {
            continue;
        }
        out.push({circle: owner.cid, tok, name: club.name});
    }
    return out;
}


// The club cookie of before, read once more after the captain-accounts deploy (server.mjs, before
// every page's handlers): its live device tokens (moved to their persons by schema 6) become this
// browser's sign-in, so nobody signs in again. Only a request with __Host-pl_club:
//   - with a live __Host-pl_me (meOf): the club cookie is cleared, nothing else; false
//   - else without a live device token of a person in it (old club links only, dead tokens): nothing
//     (the start page names the links' clubs and clears it); false
//   - else the first live device in the cookie's order wins (the club the browser was working in):
//     __Host-pl_me = its token, __Host-pl_at = the club it signed in to while that club lists its
//     person, the club cookie cleared; every other live device token of the cookie ends on the
//     server (endSignIn; one browser, one person, also two devices of the same person); the
//     request's Cookie header is rewritten to the new sign-in, so this request's handlers see it;
//     true.
export function upgradeOldCookie(req, res, ctx) {
    if (parseCookies(req.headers.cookie).get(CLUB_COOKIE) === undefined) {
        return false;
    }
    if (meOf(req, ctx) !== null) {
        clearClubCookie(res);
        return false;
    }
    const live = [];
    for (const tok of cookieTokens(req)) {
        const hash = tokenHash(tok);
        const owner = ctx.store.personToken(hash);
        const person = owner?.token.kind === 'device' ? ctx.store.person(owner.pid) : null;
        const device = person ? liveDevice(person, hash, ctx.now) : null;
        if (device) {
            live.push({tok, hash, pid: owner.pid, cid: device.cid ?? null});
        }
    }
    if (!live.length) {
        return false;
    }
    const [first, ...rest] = live;
    for (const d of rest) {
        endSignIn(ctx, d.pid, d.hash);
    }
    const at = first.cid !== null && ctx.store.clubsOf(first.pid).some(c => c.cid === first.cid) ? first.cid : null;
    setMeCookie(res, first.tok);
    if (at !== null) {
        setAtCookie(res, at);
    }
    clearClubCookie(res);
    const replaced = new Set([CLUB_COOKIE, ME_COOKIE, ...(at !== null ? [AT_COOKIE] : [])]);
    const pairs = String(req.headers.cookie).split(';').map(pair => pair.trim())
        .filter(pair => pair !== '' && !replaced.has(pair.slice(0, Math.max(pair.indexOf('='), 0)).trim()));
    pairs.push(`${ME_COOKIE}=${first.tok}`);
    if (at !== null) {
        pairs.push(`${AT_COOKIE}=${at}`);
    }
    req.headers.cookie = pairs.join('; ');
    return true;
}


// This browser's person: the __Host-pl_me token when it is a live device (devices.mjs liveDevice) of
// a person, {pid, hash, tok}; else null. `now` as for oldCookieClubs.
export function meOf(req, {store, now = Date.now()}) {
    const tok = parseCookies(req.headers.cookie).get(ME_COOKIE);
    if (typeof tok !== 'string' || !TOKEN_RE.test(tok)) {
        return null;
    }
    const hash = tokenHash(tok);
    const owner = store.personToken(hash);
    const person = owner?.token.kind === 'device' ? store.person(owner.pid) : null;
    return person && liveDevice(person, hash, now) ? {pid: owner.pid, hash, tok} : null;
}


// The club id __Host-pl_at names (well formed), or null. Not secret: principal() checks membership.
function atOf(req) {
    const v = parseCookies(req.headers.cookie).get(AT_COOKIE);
    return typeof v === 'string' && CID_RE.test(v) ? v : null;
}


// A captain page answered to a real GET (handleManage, after the gate; GET /account, account.mjs;
// never HEAD or POST):
// __Host-pl_me is set again for 30 days, __Host-pl_at to the club worked in, and the device, when it
// was last renewed a day or more ago, gets usedAt = now and 30 days more, with the person's usedAt,
// in one store change (once a day at most: every change rewrites the person's row). A failed renew
// is logged by person id and the page is answered anyway.
export function renewSignIn(req, res, ctx) {
    const {store, now} = ctx;
    const me = meOf(req, ctx);
    if (me === null) {
        return;
    }
    setMeCookie(res, me.tok);
    const who = principal(req, ctx);
    if (who?.scope === 'club' && who.circle !== null) {
        setAtCookie(res, who.circle);
    }
    const person = store.person(me.pid);
    const device = person ? liveDevice(person, me.hash, now) : null;
    if (!device || !needsRenew(device, now)) {
        return;
    }
    try {
        store.changePerson(me.pid, p => {
            renewDevice(p, me.hash, now);
            p.usedAt = iso(now);
        });
    } catch (e) {
        console.error(`paceline-server: renew ${me.pid}: ${e?.code ?? e?.name ?? 'error'}`);
    }
}


// Sets cookie `name` with the Set-Cookie line `line`: another cookie the answer sets stays (the
// operator cookie beside the sign-in cookies), an earlier line for the same cookie goes. A bare sink
// with setHeader alone (web.test.mjs) gets the one line.
export function putCookie(res, name, line) {
    const prev = res.getHeader?.('Set-Cookie');
    const lines = (prev === undefined ? [] : Array.isArray(prev) ? prev : [String(prev)]).filter(l => !l.startsWith(`${name}=`));
    lines.push(line);
    res.setHeader('Set-Cookie', lines.length === 1 ? lines[0] : lines);
}


export function setMeCookie(res, tok) {
    putCookie(res, ME_COOKIE, `${ME_COOKIE}=${tok}; ${COOKIE_ATTRS}; Max-Age=${COOKIE_MAX_AGE}`);
}


export function setAtCookie(res, cid) {
    putCookie(res, AT_COOKIE, `${AT_COOKIE}=${cid}; ${COOKIE_ATTRS}; Max-Age=${COOKIE_MAX_AGE}`);
}


export function clearAtCookie(res) {
    putCookie(res, AT_COOKIE, `${AT_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
}


// Signed out: both sign-in cookies go.
export function clearSignIn(res) {
    putCookie(res, ME_COOKIE, `${ME_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
    clearAtCookie(res);
}


export function clearClubCookie(res) {
    putCookie(res, CLUB_COOKIE, `${CLUB_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
}


// The operator cookie of Open club (admin.mjs): a session cookie (no Max-Age), its token known to
// the server for an hour (support.mjs makeOperatorSessions).
export function setOperatorCookie(res, token) {
    putCookie(res, OPERATOR_COOKIE, `${OPERATOR_COOKIE}=${token}; ${COOKIE_ATTRS}`);
}


export function clearOperatorCookie(res) {
    putCookie(res, OPERATOR_COOKIE, `${OPERATOR_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
}


// The operator cookie's state: {state: 'none'} without one; {state: 'ok', cid, until} while it
// works: a token the server knows (ctx.admin.operators) that has not expired, an operator login
// configured (cfg.admin), the club still active and the run of its help request that the session
// was opened under still running (support.mjs: the same `at`; `until` the earlier of the session's
// end and the request's); else {state: 'dead'}, and the session is ended. A new run after an end,
// a Stop or a restore never revives an old session: its `at` differs (restore also clears the
// request and ends the club's sessions).
export function operatorSession(req, ctx) {
    const raw = parseCookies(req.headers.cookie).get(OPERATOR_COOKIE);
    if (raw === undefined) {
        return {state: 'none'};
    }
    const sessions = ctx.admin?.operators;
    const s = ctx.cfg?.admin && sessions ? sessions.get(raw, ctx.now) : null;
    if (s === null) {
        return {state: 'dead'};
    }
    const club = ctx.store.get(s.cid);
    const support = club ? supportOf(club, ctx.now) : null;
    if (support === null || support.at !== s.at) {
        sessions.end(raw);
        return {state: 'dead'};
    }
    return {state: 'ok', cid: s.cid, until: Math.min(s.expires, support.until)};
}


// Leave: the operator cookie's session ends and the cookie goes.
export function endOperator(req, res, ctx) {
    const raw = parseCookies(req.headers.cookie).get(OPERATOR_COOKIE);
    if (raw !== undefined) {
        ctx.admin?.operators.end(raw);
    }
    clearOperatorCookie(res);
}


// An operator cookie that no longer works is cleared (as clearDeadCookie does for the sign-in).
export function clearDeadOperator(req, res, ctx) {
    if (operatorSession(req, ctx).state === 'dead') {
        clearOperatorCookie(res);
    }
}


// Cookies that can never work again go: a __Host-pl_me that is no live device (both sign-in cookies
// then), and the club cookie of before (it opens nothing since captain accounts; the callers keep
// one that holds old club links, for the start page to name their clubs).
export function clearDeadCookie(req, res, ctx) {
    const jar = parseCookies(req.headers.cookie);
    if (jar.get(ME_COOKIE) !== undefined && meOf(req, ctx) === null) {
        clearSignIn(res);
    }
    if (jar.get(CLUB_COOKIE) !== undefined) {
        clearClubCookie(res);
    }
}


// Who is asking: a working operator cookie first (operatorSession): {pid: null, circle, scope:
// 'operator', role: 'club', teams: null, hash: null, others: [], until (ms)}, the operator view of
// that club as the Club role. Else the person of __Host-pl_me (meOf): {pid, circle, scope: 'club',
// role, teams, hash, others}: `circle` is the club __Host-pl_at names while the person is in it
// (store.clubsOf: active clubs that list it), else its only club when it has exactly one, else null
// (the start page's club picker, or "in no club yet"); `role` and `teams` are its membership there
// (`teams` null for the Club role, the slugs for Team; both null without a circle); `others` the ids
// of its other clubs (the captain footer's club switch). Else null. Handlers re-read
// store.get(circle) after an await: a store change replaces the club object.
export function principal(req, ctx) {
    const op = operatorSession(req, ctx);
    if (op.state === 'ok') {
        return {pid: null, circle: op.cid, scope: 'operator', role: 'club', teams: null, hash: null, others: [], until: op.until};
    }
    const me = meOf(req, ctx);
    if (me === null) {
        return null;
    }
    const {clubs, mine} = clubChoice(req, ctx, me);
    return {
        pid: me.pid, circle: mine?.cid ?? null, scope: 'club', role: mine?.role ?? null,
        teams: mine === null || mine.role === 'club' ? null : mine.teams, hash: me.hash,
        others: clubs.filter(c => c !== mine).map(c => c.cid),
    };
}


// The club the person `me` (meOf) of this browser works in, as principal() chooses it: {clubs
// (store.clubsOf: every club it is in), mine (the one __Host-pl_at names while the person is in it,
// else its only club, else null)}. The start page (homeSignedIn) and Your account (account.mjs)
// choose with it too, so they never disagree.
export function clubChoice(req, ctx, me) {
    const clubs = ctx.store.clubsOf(me.pid);
    const at = atOf(req);
    return {clubs, mine: clubs.find(c => c.cid === at) ?? (clubs.length === 1 ? clubs[0] : null)};
}


export function redirect(res, location, extra) {
    send(res, 303, 'text/plain; charset=utf-8', '', {Location: location, ...extra});
}


export function refuseCrossSite(res) {
    send(res, 403, 'text/plain; charset=utf-8', 'cross-site request refused');
}


// The gate in front of every /manage* request: a GET without a working sign-in (or operator cookie)
// goes to the start page; anything else must come from this site and carry one. A dead operator
// cookie is cleared, and the sign-in decides. A GET whose club cookie holds old club links keeps
// them, so the start page can name their clubs (and clear them); other dead cookies go. A person
// signed in but without a club to work in (none chosen among several, or it left the one
// __Host-pl_at names): a GET goes to the start page (the picker), anything else gets 403 and
// changes nothing. The principal, or null when the answer is already sent.
export function clubGate(req, res, ctx, method) {
    if (method !== 'GET' && !sameOrigin(req)) {
        refuseCrossSite(res);
        return null;
    }
    clearDeadOperator(req, res, ctx);
    const who = principal(req, ctx);
    if (who && who.circle !== null) {
        return who;
    }
    if (who) {
        if (method === 'GET') {
            redirect(res, '/');
        } else {
            html(res, 403, noClubPage());
        }
        return null;
    }
    if (method === 'GET') {
        if (!oldCookieClubs(req, ctx).length) {
            clearDeadCookie(req, res, ctx);
        }
        redirect(res, '/');
    } else {
        noLonger(req, res, ctx);
    }
    return null;
}


// 403 for a /manage* POST without a working sign-in; dead cookies go (clearDeadCookie), and a dead
// operator cookie (clearDeadOperator). A club cookie that holds old club links keeps them, as
// clubGate's GET does (a tab left open from before the hard cut): the start page then names their
// clubs and clears it.
export function noLonger(req, res, ctx) {
    clearDeadOperator(req, res, ctx);
    if (!oldCookieClubs(req, ctx).length) {
        clearDeadCookie(req, res, ctx);
    }
    html(res, 403, signedOutPage());
}


// A club name as typed on a form: {ok: true, name} (cleaned) or {ok: false, error} with a copy key.
// Unique among active and trashed clubs (nameKey), except the club `exceptCid` itself.
export function checkClubName(store, name, exceptCid = null) {
    const clean = cleanName(name, 2, 60);
    const key = clean === null ? null : nameKey(clean);
    if (key === null) {
        return {ok: false, error: 'name-bad'};
    }
    return store.nameTaken(key, exceptCid) ? {ok: false, error: 'name-taken'} : {ok: true, name: clean};
}


// Who a sign-in request and Create account (ways-web.mjs) find at the address `email` (C2): {known:
// null, taken: false, stale: []} for an address without a person. A person whose address was never
// confirmed and that only pending clubs list (a Register of before nobody confirmed) may be taken
// over: {known, taken: false, stale}, `stale` the ids of its pending clubs, which go in the same write
// as its account (makeAccount). Any other person counts as an account ({known, taken: true}): one
// confirmed once, and one never confirmed that an active or a trashed club lists (an import can leave
// such a person; taking it over would drop it from nothing and rename it).
export function takeoverOf(store, email) {
    const known = store.personByAddress(email);
    if (known === null) {
        return {known: null, taken: false, stale: []};
    }
    if (known.confirmedAt !== null || store.inActiveOrTrashed(known.id)) {
        return {known, taken: true, stale: []};
    }
    return {known, taken: false, stale: store.pending().filter(c => c.members.some(m => m.pid === known.id)).map(c => c.id)};
}


// A token by mail, on the club `cid` or the person `pid`: `add(x)` stores it first, so no mail
// carries a token that was never stored (a row at its size cap, a failed write); when `mail()` is
// then refused (over a limit, mail off), everything the add may have touched goes back to what it
// was (a club's tokens, invites and log; a person's tokens and log), so a refused mail neither
// pushes out a token the captain already has nor leaves an invite or a log line behind. All of it
// is synchronous: nothing else touches the row in between. true when the mail went out. Never
// throws; a failure logs the id, `what` and the error kind only. Also the operator's Change address
// and Invite as Club (admin.mjs).
export function storeThenMail(ctx, {cid = null, pid = null}, what, add, mail) {
    const {store, cfg, mailer} = ctx;
    if (mailer === null || !cfg.publicUrl) {
        return false;
    }
    const id = cid ?? pid;
    const fields = cid !== null ? ['tokens', 'invites', 'log'] : ['tokens', 'log'];
    const row = cid !== null ? store.getAny(cid) : store.person(pid);
    const before = Object.fromEntries(fields.map(f => [f, structuredClone(row?.[f] ?? [])]));
    // The take-back is no one's act: `by: null` keeps a captain's acting store (manage-page.mjs
    // actingAs) from stamping her id on every restored log line, which it would take for new.
    const change = (fn, opts = {}) => (cid !== null ? store.change(cid, fn, opts) : store.changePerson(pid, fn));
    try {
        change(add);
    } catch (e) {
        console.error(`paceline-server: ${what} for ${id} not stored: ${e?.code ?? e?.name ?? 'error'}`);
        return false;
    }
    let sent = false;
    try {
        sent = mail();
    } catch (e) {
        console.error(`paceline-server: ${what} for ${id} not mailed: ${e?.code ?? e?.name ?? 'error'}`);
    }
    if (sent) {
        return true;
    }
    try {
        change(x => {
            for (const f of fields) {
                x[f] = before[f];
            }
        }, {by: null});
    } catch (e) {
        console.error(`paceline-server: ${what} for ${id} not taken back: ${e?.code ?? e?.name ?? 'error'}`);
    }
    return false;
}


// A confirmation by mail to the address `to` (spec §5.1): 'email' on the person `pid` (its address
// change, the new address `email` shown in full: the owner of the current address sees what it
// approves, a typo included), 'delete-account' on the person `pid` (Delete account, account.mjs),
// or 'delete' on the club `cid`, asked by the person `by` (its pid: the link works only while that
// person keeps the Club role). The confirm token is stored first (storeThenMail). true when the
// mail went out.
export function confirmByMail(ctx, {cid = null, pid = null, to}, {action, email = null, by = null}) {
    const {store, cfg, mailer, now} = ctx;
    const tk = newToken();
    const vars = {link: `${cfg.publicUrl}/t/${tk.token}`, signin: `${cfg.publicUrl}/signin`};
    const mail = action === 'email' ? {kind: 'confirm-email', ...mailContent('confirm-email', {...vars, email}, cfg)}
        : action === 'delete-account' ? {kind: 'confirm-delete-account', ...mailContent('confirm-delete-account', vars, cfg)}
            : {kind: 'confirm-delete', ...mailContent('confirm-delete', {...vars, club: store.get(cid)?.name ?? ''}, cfg)};
    return storeThenMail(ctx, action === 'delete' ? {cid} : {pid}, `confirm ${action}`, x => addConfirm(x, {action, email, by}, now, tk),
        () => mailer.send({...mail, to, budget: 'other'}));
}


// The first Club person of `club` that still exists (its address gets an old link's sign-in mail),
// or null.
export function clubContact(store, club) {
    for (const pid of clubPeople(club)) {
        const person = store.person(pid);
        if (person) {
            return person;
        }
    }
    return null;
}


// This browser's ask cookie (signin.mjs ASK_COOKIE), or null when it has none that is well formed.
function askOf(req) {
    const v = parseCookies(req.headers.cookie).get(ASK_COOKIE);
    return typeof v === 'string' && TOKEN_RE.test(v) ? v : null;
}


// Signs this browser in as the person `pid` after a sign-in mail (`address`, via 'mail'), a
// Discord sign-in (`discordId`, via 'discord') or a Google sign-in (`googleSub`, via 'google'). The
// person must still exist and still have that address (any case) or that linked Discord or Google
// account (the address changed, or the way went, since the request: nothing is signed in). One change of the person: the device this browser holds of it ends
// (a sign-in again on the same browser replaces its device, so it never leaves one behind), its
// expired devices are logged and dropped (so only a live 11th device ends another, device-over), a
// new device token labelled from the User-Agent is added and logged, usedAt = now, and confirmedAt
// is set when the mail proved the address for the first time. A device this browser holds of
// another person ends on the server (endSignIn): one browser, one person. Then __Host-pl_me holds the
// new token; __Host-pl_at stays only when it names a club of this person. {ok: true, fresh: false
// when this browser's device of the person was replaced}, or {ok: false, error: 'none' | 'too-big'
// (the person at its size cap)} with nothing set.
export function signInPerson(req, res, ctx, {pid, address = null, discordId = null, googleSub = null, via}) {
    const {store, now} = ctx;
    const person = store.person(pid);
    const key = address === null ? null : String(address).toLowerCase();
    const matches = person !== null && ((key !== null && person.email.toLowerCase() === key)
        || (discordId !== null && person.discord?.id === discordId)
        || (googleSub !== null && person.google?.sub === googleSub));
    if (!matches) {
        return {ok: false, error: 'none'};
    }
    const label = deviceLabel(req.headers['user-agent']);
    const what = via === 'discord' || via === 'google' ? `device-signin-${via}` : 'device-signin';
    const at = iso(now);
    const me = meOf(req, ctx);
    const tk = newToken();
    let replaced = false;
    try {
        store.changePerson(pid, p => {
            const mine = me !== null && me.pid === pid ? deviceOfHash(p, me.hash) : null;
            replaced = mine !== null;
            if (mine) {
                endDevice(p, mine.id);
            }
            const gone = expiredDevices(p, now);
            for (const d of gone) {
                addLog(p, {at, what: 'device-expired', label: d.label, by: pid});
            }
            p.tokens = p.tokens.filter(x => !gone.includes(x));
            const {ended} = addDevice(p, {label, via}, now, tk);
            addLog(p, {at, what, label, by: pid});
            if (ended !== null) {
                addLog(p, {at, what: 'device-over', label: ended, by: pid});
            }
            if (gone.length || ended !== null) {
                p.idleFrom = at;
            }
            p.usedAt = at;
            if (p.confirmedAt === null && via === 'mail') {
                p.confirmedAt = at;
            }
        });
    } catch (e) {
        if (!(e instanceof ClubError) || e.code !== 'too-big') {
            throw e;
        }
        console.warn(`paceline-server: sign-in for ${pid} not stored: too-big`);
        return {ok: false, error: 'too-big'};
    }
    if (me !== null && me.pid !== pid) {
        endSignIn(ctx, me.pid, me.hash);
    }
    setMeCookie(res, tk.token);
    const atCid = atOf(req);
    if (atCid !== null && !store.clubsOf(pid).some(c => c.cid === atCid)) {
        clearAtCookie(res);
    }
    return {ok: true, fresh: !replaced};
}


// Where a sign-in started on an invite page goes back to: '/i/<token>' for a well-formed token
// (the invite page's hidden `invite`), else null (/manage). Nothing else is ever a `next`, so a
// crafted value cannot send a browser elsewhere.
export function inviteNext(value) {
    return typeof value === 'string' && TOKEN_RE.test(value) ? `/i/${value}` : null;
}


// After the answer to a sign-in request: one sign-in mail (link and code, signin.mjs) for the page
// with the ask cookie `requester`; `next` (inviteNext) is kept on the request. An address that has
// an account (takeoverOf: taken; case ignored) gets it at the person's stored spelling, budget
// 'signin', and the request signs that person in. Any other address (none, or a person never
// confirmed that only pending clubs list) gets the same mail at `address` as typed when it is one
// (isAddress), budget 'new' (new people must not use up the mails that let captains back in), and
// the request carries `create` ({email: address}): its link or code leads to the name page
// (signInRequest). `create` from Create account with a way goes on the request in both cases, with
// the address (`{email: address, ...create}`), in one of two shapes: {name, way, key} (New account)
// or {way, key} (I have an account, no name). For a new address a New account request's link or code
// makes the account at once; for an account's address either shape's signs that account in and adds
// the way to it, in the browser that went to the way only (signInRequest); without `create` a request
// for an account's address carries none. I have an account for an address without an account opens
// no request and draws no link or code: its mail says no account uses the address, with the Sign in
// page as its link ('way-no-account'), so this path never makes an account. The text: for an
// account's address with a way on the request, 'sign-in-way' (it says the link or code also adds that
// way); for I have an account and an address without one, 'way-no-account'; else 'sign-in'. Kind,
// budget and recipient are the same for all three (the mail limits never tell). Nothing without mail.
// The link and code are drawn first and the request is stored only once the mail is accepted: a
// refused mail (over its budget) opens nothing, so it never replaces or pushes out a request whose
// mail went out before.
function mailSignIn(ctx, address, requester, next = null, create = null) {
    const {store, cfg, mailer, now, web} = ctx;
    if (mailer === null || !cfg.publicUrl) {
        return;
    }
    const {known, taken} = takeoverOf(store, address);
    if (!taken && !isAddress(address)) {
        return;
    }
    const P = typeof create?.way === 'string' && Object.hasOwn(PROVIDERS, create.way) ? PROVIDERS[create.way] : null;
    if (!taken && P !== null && !create.name) {
        mailer.send({kind: 'sign-in', to: address, budget: 'new', ...mailContent('way-no-account', {link: `${cfg.publicUrl}/signin`, way: P.label}, cfg)});
        return;
    }
    const drawn = drawSignIn();
    const vars = {link: `${cfg.publicUrl}/s/${drawn.link}`, code: drawn.code};
    const sent = mailer.send({
        kind: 'sign-in', to: taken ? known.email : address, budget: taken ? 'signin' : 'new',
        ...(taken && P !== null ? mailContent('sign-in-way', {...vars, way: P.label}, cfg) : mailContent('sign-in', vars, cfg)),
    });
    if (sent) {
        web.signins.open({
            address: String(address).toLowerCase(), pid: taken ? known.id : null, requester, now, drawn, next,
            create: taken && create === null ? null : {email: address, ...create},
        });
    }
}


// The answer to a sign-in request: this browser gets its ask cookie when it has none (before
// anything is looked up, so a request never has an empty requester), then the neutral page with
// the code field, the same for every address. `address` (as typed: mailAddress, not lower-cased)
// is null when nothing may be sent (over the client's limit, nothing typed). An ask that is acted on renews this page's ask
// record (signin.mjs asked: its wrong codes count there, for every address alike) and ends the
// page's older request when that was for another address, before the lookup. The lookup and
// the mail run after the answer, so neither the answer nor its time tells whether the address has an
// account. `next`: where the sign-in goes once the link or code is used (inviteNext), else /manage.
// `create`, from Create account with a way (ways-web.mjs) only: {name, way, key} (New account) or
// {way, key} (I have an account); it goes on the request, or picks the mail's text (mailSignIn).
export function askMail(req, res, ctx, address, {next = null, create = null} = {}) {
    let requester = askOf(req);
    if (requester === null) {
        requester = newToken().token;
        putCookie(res, ASK_COOKIE, `${ASK_COOKIE}=${requester}; ${COOKIE_ATTRS}`);
    }
    html(res, 200, signInSentPage(null, {invite: inviteOfNext(next)}));
    if (!address) {
        return;
    }
    ctx.web.signins.asked(requester, ctx.now, address);
    // after the answer: a throw here would end the process, so nothing may escape
    setImmediate(() => {
        try {
            mailSignIn(ctx, address, requester, next, create);
        } catch (e) {
            console.error(`paceline-server: sign-in mail: ${e?.code ?? e?.name ?? 'error'}`);
        }
    });
}


// An address as typed, trimmed, with an internationalized domain in its ASCII form (bücher.de →
// xn--bcher-kva.de, lower case), so it passes isAddress and the mail can go out. Unchanged when
// the domain does not convert; isAddress then decides.
export function mailAddress(s) {
    const v = String(s ?? '').trim();
    const at = v.lastIndexOf('@');
    if (at < 1) {
        return v;
    }
    const domain = domainToASCII(v.slice(at + 1));
    return domain ? `${v.slice(0, at)}@${domain}` : v;
}


// The time zones a form offers: the runtime's list plus UTC (clubs racing WTRL/ZRL times fixed in
// UTC), the server's zone and `current` (a club's zone), sorted. A zone is valid when it is one of
// them and the runtime knows it.
export function zoneOptions(cfg, current = null) {
    return [...new Set([...ZONES, 'UTC', cfg.tz, ...(current ? [current] : [])])].sort();
}

export function zoneOk(cfg, tz, current = null) {
    return isZone(tz) && (ZONES.has(tz) || tz === 'UTC' || tz === cfg.tz || tz === current);
}

// The zones most clubs race in (user, 23 Nov 2026), first in the select, in this order: Western,
// Central and Eastern Europe, the US, Australia, Japan, UTC. Only those the runtime knows are shown
// (the runtime's own names stay: a stored zone must keep working).
const COMMON_ZONES = ['Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'Europe/Amsterdam', 'Europe/Madrid', 'Europe/Helsinki',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Tokyo', 'UTC'];

// The time zone select: a group "Common" (COMMON_ZONES), then "All zones" (zoneOptions); `selected`
// is selected once, where it first stands. `browser` (a freshly drawn Register a club form, never a
// refusal's redraw: register-simple Ruling 11) marks it data-browser-zone, which client.mjs
// browserZone moves to the browser's zone while it still shows `selected`.
export function zoneSelect(cfg, selected, current = null, {browser = false} = {}) {
    const all = zoneOptions(cfg, current);
    let done = false;
    const option = z => {
        const on = !done && z === selected;
        done ||= on;
        return `<option value="${esc(z)}"${on ? ' selected' : ''}>${esc(z)}</option>`;
    };
    const common = COMMON_ZONES.filter(z => all.includes(z)).map(option).join('');
    const rest = all.map(option).join('');
    return `<select name="tz" required${browser ? ' data-browser-zone' : ''}><optgroup label="${esc(t('tz-common'))}">${common}</optgroup><optgroup label="${esc(t('tz-all'))}">${rest}</optgroup></select>`;
}


// Open when the admin switch (the registration setting) or else REGISTRATION says so, mail is on
// and the server has room for another active club.
export function registrationOpen({store, cfg, mailer}) {
    return (store.serverSettings().registration ?? cfg.registration) === 'open'
        && mailer !== null && Boolean(cfg.publicUrl) && store.activeCount() < cfg.maxCircles;
}


// A person id no stored person has.
export function freePid(store) {
    let pid = randomId(10);
    while (store.person(pid) !== null) {
        pid = randomId(10);
    }
    return pid;
}


// ---- pages ----
// The public pages, in publicPage() (ui.mjs): the captain pages' cards, buttons and fields, without
// the script (every form is a plain POST). Each has one h1.

// A card with `heading` as the page's h1, then `inner` (HTML).
const card = (heading, inner) => `<section class="card">
    <h1>${esc(heading)}</h1>
    ${inner}
  </section>`;

// The way on from a link that no longer works: the Sign in page.
const signInButton = () => `<a class="btn primary block" href="/signin">${ic('lock')}${esc(t('home-signin'))}</a>`;

// The button of an old club link (/m/<tok> of an active club): a sign-in mail to the club's first
// Club person (clubContact); a club without one gets the Sign in button instead (its POST answers
// the Sign in page).
function sendButton(store, club, tok) {
    const contact = clubContact(store, club);
    return contact === null ? signInButton()
        : postForm(`/m/${tok}`, {}, t('old-send', {masked: maskAddress(contact.email)}), {cls: 'btn primary block'});
}


// Where the start page links to: the mod's public repository and the planner the plans come from.
const PACELINE_URL = 'https://github.com/mafl2k/paceline';
const PLANNER_URL = 'https://zwiftgopher.com/TTT/';
const SAUCE_URL = 'https://www.sauce.llc/products/sauce4zwift/';


// The start page, for a browser without a club open (GET / sends one with a club to /manage): the
// Paceline logo (only here; user, 22 Nov 2026), what Paceline and this server are for in two short
// lines (user, 8 Dec 2026: no more), and one button, Sign in or register (Google and Discord are on the Sign in page); the
// footer's Privacy and Impressum.
function homePage() {
    const ext = (href, key) => `<a href="${href}" rel="noopener noreferrer">${esc(t(key))}</a>`;
    const prose = s => `<p class="prose">${s}</p>`;
    // the hand-drawn banner (docs/images/banner.png at 832 x 260), as wide as the card under it
    const logo = `<img class="home-logo" src="${logoHref}" alt="Paceline" width="832" height="260">`;
    return publicPage(logo + card(t('home-heading'), `${prose(th('home-what', {paceline: ext(PACELINE_URL, 'home-paceline'), sauce: ext(SAUCE_URL, 'home-sauce')}))}
    ${prose(th('home-server', {planner: ext(PLANNER_URL, 'home-planner')}))}
    <a class="btn primary block" href="/signin">${ic('lock')}${esc(t('home-start'))}</a>`), {here: '/'});
}


// /t/<token> that is no live confirmation: the reason, and Sign in.
const badLinkPage = () => publicPage(card(t('home-heading'), `${sevLine('err', 'alert', t('link-bad'))}
    ${signInButton()}`));


export const noRoomPage = () => publicPage(card(t('home-heading'), sevLine('err', 'alert', t('link-no-room'))));


// GET / with only old club links in the cookie (the hard cut): each of their clubs by name, with
// its button for a sign-in mail.
function oldCookiePage(store, clubs) {
    const rows = clubs.map(c => `<h2>${esc(c.club.name)}</h2>
    ${sendButton(store, c.club, c.tok)}`).join('\n    ');
    return publicPage(card(t('old-heading'), `<p>${esc(t('old-intro'))}</p>
    ${rows}`));
}


// GET /m/<tok> of an active club: the club by name and the button for a sign-in mail.
const oldLinkPage = (store, club, tok) => publicPage(card(club.name, `<p>${esc(t('old-link-intro'))}</p>
    ${sendButton(store, club, tok)}`));


// Log out on a public page (the club picker, the no-club page): POST /logout-all.
const logoutButton = () => postForm('/logout-all', {}, t('manage-logout'), {cls: 'btn secondary block', icon: 'logout'});

// The way to Your account (account.mjs) on the start page's signed-in states.
const accountLink = () => `<a class="uplink" href="/account">${ic('users')}${esc(t('account-link'))}</a>`;

// The way to Register a club (account.mjs /new-club) on the club picker.
export const newClubLink = () => `<a class="uplink" href="/new-club">${ic('plus')}${esc(t('new-club-link'))}</a>`;


// GET / for a person in several clubs without one chosen (__Host-pl_at): each club by name with the
// person's role there (members.mjs roleLabel) and a POST /switch that opens it; Register a club,
// Your account and Log out below.
function pickerPage(store, clubs) {
    const rows = clubs.map(({cid, role, teams}) => {
        const club = store.get(cid);
        return `<li><div><p class="nm">${esc(club.name)}</p><p class="meta">${esc(roleLabel(club, {role, teams}))}</p></div>`
            + `<span class="rowbtns">${postForm('/switch', {club: cid}, t('home-pick-open'), {cls: 'btn primary small', sr: club.name})}</span></li>`;
    });
    return publicPage(card(t('home-pick-heading'), `<ul class="rows">
      ${rows.join('\n      ')}
    </ul>
    ${newClubLink()}
    ${accountLink()}
    ${logoutButton()}`));
}


// GET / for a person in no club (yet): the line, then Register a club as the primary button (with
// registration closed the line that says so instead), the hint that a club's captain can invite
// them, the hint for an account under another address, Your account and Log out. A public page:
// there is no club to frame. The last hint names the ways that are on and `person` has linked
// (Google first): a way another account holds is never moved, so it says to remove them here first.
// It is only there when the server can send a sign-in mail (as mailSignIn): both variants say to
// sign in with the other address, which needs that mail.
function noClubHomePage(ctx, person) {
    const register = registrationOpen(ctx)
        ? `<a class="btn primary block" href="/new-club">${ic('plus')}${esc(t('new-club-link'))}</a>`
        : sevLine('neutral', 'info', t('register-closed'));
    const mail = ctx.mailer !== null && Boolean(ctx.cfg.publicUrl);
    const ways = waysOn(ctx).filter(P => person?.[P.field]).map(P => P.label);
    const other = ways.length ? t('home-no-club-other-way', {way: andList(ways)}) : t('home-no-club-other');
    return publicPage(card(t('home-heading'), `${sevLine('neutral', 'info', t('home-no-club'))}
    ${register}
    <p class="hint">${esc(t('home-no-club-invite'))}</p>
    ${mail ? `<p class="hint">${esc(other)}</p>
    ` : ''}${accountLink()}
    ${logoutButton()}`));
}


// 403 for a /manage* POST of a person without a club to work in (clubGate): the way to the start
// page, where the picker is.
const noClubPage = () => publicPage(card(t('home-heading'), `${sevLine('err', 'alert', t('manage-no-club'))}
    <a class="btn primary block" href="/">${esc(t('manage-no-club-button'))}</a>`));


// The Sign in page: the address field, below `line` (HTML: an error or a note) when given; under it
// Continue with Google and Continue with Discord, each while it is on (wayButtons).
function signInPage(ctx, line = '') {
    return publicPage(card(t('signin-heading'), `${line ? `${line}
    ` : ''}<p>${esc(t('signin-intro'))}</p>
    <form class="stack" method="post" action="/signin">
      <label class="field">${esc(t('signin-label'))}<input type="email" name="email" maxlength="254" required autocomplete="email"></label>
      <button class="btn primary block" type="submit">${ic('mail')}${esc(t('signin-button'))}</button>
    </form>${wayButtons(ctx)}`));
}


// The Sign in page as the answer, `line` above the field (signInPage), through waysHtml (its buttons
// go on to Google and Discord).
export const signInAnswer = (res, ctx, status, line = '') => waysHtml(res, ctx, status, signInPage(ctx, line));


// After a request: the neutral answer and the code field, or `error` (a wrong code) above the
// field. The same page for every address. Asked on an invite page (`invite`, its token): the
// code form carries it (hidden `invite`), so a wrong or dead code still knows the way back, and
// Send another mail goes back to the invite page, whose address form asks again with the invite.
function signInSentPage(error = null, {invite = null} = {}) {
    const top = error ? flashBlock({kind: 'err', text: error}) : sevLine('neutral', 'mail', t('signin-sent'));
    const hidden = invite ? `<input type="hidden" name="invite" value="${esc(invite)}">` : '';
    return publicPage(card(t('signin-heading'), `${top}
    <form class="stack" method="post" action="/signin/code">${hidden}
      <label class="field">${esc(t('signin-code-label'))} <span class="hint">${esc(t('signin-code-hint'))}</span><input type="text" name="code" inputmode="numeric" maxlength="12" required autocomplete="one-time-code"></label>
      <button class="btn primary block" type="submit">${esc(t('signin-code-button'))}</button>
    </form>
    <a class="uplink" href="${invite ? `/i/${esc(invite)}` : '/signin'}">${ic('mail')}${esc(t('signin-again'))}</a>`));
}


// The name page of a proven new address (signInName): the address as text, "Your name" (`name`: as
// typed before a refusal, `error` above it), Create account; the proof in the hidden `proof`.
function accountNamePage(email, proof, {name = '', error = null} = {}) {
    const top = error ? `${flashBlock({kind: 'err', text: error})}
    ` : '';
    return publicPage(card(t('create-heading'), `${top}<div class="field">${esc(t('signin-label'))}<p class="value">${ic('mail')}<span>${esc(email)}</span></p></div>
    <p>${esc(t('create-intro'))}</p>
    <form class="stack" method="post" action="/signin/name"><input type="hidden" name="proof" value="${esc(proof)}">
      <label class="field">${esc(t('register-person-label'))} <span class="hint">${esc(t('register-person-hint'))}</span><input type="text" name="name" value="${esc(name)}" maxlength="${PERSON_NAME_MAX}" required autocomplete="name"></label>
      <button class="btn primary block" type="submit">${ic('plus')}${esc(t('create-button'))}</button>
    </form>`));
}


// The invite token of a `next` (inviteNext: '/i/<token>'), else null.
const inviteOfNext = next => (typeof next === 'string' && next.startsWith('/i/') ? next.slice('/i/'.length) : null);


// A sign-in link that no longer works (expired, used, replaced): the invite page it was asked from
// with the reason (signin.mjs nextOfDead: its address form asks again with the invite), else the
// Sign in page with it. 404 either way.
function linkDeadAnswer(req, res, ctx, tok) {
    const invite = inviteOfNext(ctx.web.signins.nextOfDead(tok, ctx.now));
    if (invite !== null) {
        answerInvite(req, res, ctx, 404, invite, {line: signInLinkDead()});
    } else {
        signInAnswer(res, ctx, 404, signInLinkDead());
    }
}


// GET /s/<token>: the button that signs in, nothing else (mail scanners and link previews open it).
const signInLinkPage = tok => publicPage(card(t('signin-heading'), `${postForm(`/s/${tok}`, {}, t('signin-link-button'), {cls: 'btn primary block'})}
    <p class="hint">${esc(t('signin-link-hint'))}</p>`));

const signInLinkDead = () => sevLine('err', 'alert', t('signin-link-dead'));

// /m/<tok> that is no live link of an active club (unknown, ended, or a pending club's of before;
// register-simple Ruling 9): the Sign in page with the reason.
const linkDead = () => sevLine('err', 'alert', t('link-gone'));

const signInDead = () => flashBlock({kind: 'err', text: t('signin-code-dead')});

const signInFullPage = () => publicPage(card(t('signin-heading'), sevLine('err', 'alert', t('signin-full'))));


// The heading of a /t/ page: the club's name for a club's delete, "Your Paceline account" for a
// person's address change or Delete account.
const confirmHeading = found => (found.club ? found.club.name : t('confirm-account-heading'));


// GET /t/<token>: the button that confirms, nothing else.
function confirmPage(found, tok) {
    const {club, token} = found;
    const del = club !== null || token.action === 'delete-account';
    const button = token.kind === 'email' ? t('confirm-email')
        : token.action === 'email' ? t('confirm-change', {masked: maskAddress(token.email)})
            : token.action === 'delete-account' ? t('confirm-delete-account') : t('confirm-delete', {club: club.name});
    return publicPage(card(confirmHeading(found), postForm(`/t/${tok}`, {}, button, {cls: del ? 'btn danger block' : 'btn primary block'})));
}


// The answer to a POST /t/<token>: `text` under `heading`, an error when `err`.
const confirmDonePage = (heading, text, err) => publicPage(card(heading, err ? sevLine('err', 'alert', text) : sevLine('ok', 'checkCircle', text)));


export const registerClosedPage = () => publicPage(card(t('register-heading'), sevLine('neutral', 'info', t('register-closed'))));


// The imprint (Impressum): the lines of IMPRINT (the operator's name, postal address, contact), and
// PRIVACY_CONTACT under them when it is not one of them; without IMPRINT, a note that the operator
// has not given them, and the contact when there is one.
function imprintPage({cfg}) {
    const lines = cfg.imprint ?? [];
    const contact = cfg.privacyContact && !lines.includes(cfg.privacyContact)
        ? `<p>${esc(t('imprint-contact', {contact: cfg.privacyContact}))}</p>` : '';
    const main = lines.length > 0
        ? `<address class="imprint">${lines.map(esc).join('<br>')}</address>`
        : `<p>${esc(t('imprint-none'))}</p>`;
    return publicPage(card(t('imprint-heading'), `<p class="prose">${esc(t('imprint-intro'))}</p>
    ${main}
    ${contact}`), {here: '/imprint'});
}


const PRIVACY_ROWS = ['club', 'people', 'address', 'devices', 'discord', 'google', 'sheets', 'inbox', 'zglink', 'code', 'delivery', 'recordings', 'deleted', 'backups', 'limits'];

// The heading and its intro on top, then a card per section.
// Without an operator address for the notices of removals (or without mail) a full restore relies on
// the operator's own records: the backup texts say so.
// `captain` (the club cookie opens a club): a back bar to /manage above the page, as on the captain
// pages; the public footer stays for everyone.
function privacyPage({cfg, mailer}, {captain = false} = {}) {
    const months = monthsText(cfg.backupRetentionMonths);
    const noMail = mailer === null || operatorAddress(cfg) === null ? '-nomail' : '';
    const kept = r => r === 'recordings'
        ? retentionText('privacy-recordings-kept', cfg.logRetentionDays)
        : t(`privacy-${r}-kept${r === 'backups' ? noMail : ''}`, {months});
    const section = (key, body) => `<section class="card">\n<h2>${esc(t(`privacy-${key}-heading`))}</h2>\n${body}\n</section>\n`;
    const p = s => `<p>${esc(s)}</p>`;
    // a way's six points (Google's checklist for the privacy page): its own "What we get", the rest
    // with the way's name filled in
    const way = name => `<dl class="pv-way">${['get', 'use', 'share', 'protect', 'keep', 'not'].map(k => `<dt>${esc(t(`privacy-way-${k}-label`))}</dt>`
        + `<dd>${esc(k === 'get' ? t(`privacy-${name.toLowerCase()}-get`) : t(`privacy-way-${k}`, {way: name}))}</dd>`).join('')}</dl>`;
    const rows = PRIVACY_ROWS.map(r => `<tr><td>${esc(t(`privacy-${r}-data`))}</td><td>${esc(t(`privacy-${r}-who`))}</td><td>${esc(kept(r))}</td></tr>`).join('\n');
    const who = cfg.privacyContact ? t('privacy-who', {contact: cfg.privacyContact}) : t('privacy-who-none');
    const mail = mailer !== null && cfg.smtp ? t('privacy-processors-mail', {smtp: cfg.smtp.host}) : t('privacy-processors-no-mail');
    return publicPage(`<header class="pagehead"><h1>${esc(t('privacy-heading'))}</h1>${p(t('privacy-intro'))}</header>\n`
        + section('who', p(who))
        + section('data', `<table class="ptable">
<thead><tr><th>${esc(t('privacy-col-data'))}</th><th>${esc(t('privacy-col-who'))}</th><th>${esc(t('privacy-col-kept'))}</th></tr></thead>
<tbody>${rows}</tbody>
</table>`)
        + section('bases', p(t('privacy-bases')) + p(t('privacy-bases-why')))
        + section('source', p(t('privacy-source')))
        + section('processors', `<ul class="pv-list"><li>${esc(mail)}</li><li>${esc(t('privacy-processors-host'))}</li></ul>`)
        + section('mod', p(t('privacy-mod')))
        + section('google', way('Google'))
        + section('discord', way('Discord'))
        + section('lookup', p(t('privacy-lookup')))
        + section('where', p(cfg.privacyWhere ?? t('privacy-where-none')))
        + section('retention', p(t(`privacy-retention${noMail}`, {months})))
        + section('cookie', p(t('privacy-cookie')))
        + section('rights', p(t('privacy-rights'))), {here: '/privacy', wide: true, bar: captain ? backBar('/manage', t('tp-all-teams')) : ''});
}


// ---- routes ----

export function methodNotAllowed(res, allow) {
    send(res, 405, 'text/plain; charset=utf-8', 'method not allowed', {Allow: allow});
}


// The club for a /m/ token that is a live link (a pending one that has not expired, or the active
// one) of an active club, else null: a pending club's link (its registration mail of before) starts
// nothing since register-simple, and the sweep takes such a club within 24 hours.
function linkOf(store, tok, now) {
    if (!TOKEN_RE.test(tok)) {
        return null;
    }
    const hash = tokenHash(tok);
    const owner = store.tokenOwner(hash);
    const club = owner ? store.get(owner.cid) : null;
    return club && usableLink(club, hash, now) ? club : null;
}


// The old link (/m/<tok>, GET or POST) of an active club the person signed in on this browser is in
// (a captain's bookmark): that club becomes the one worked in (__Host-pl_at) and 303 to /manage, no
// sign-in mail. true when answered so.
function openHeld(req, res, ctx, club) {
    const me = meOf(req, ctx);
    if (me === null || !ctx.store.clubsOf(me.pid).some(c => c.cid === club.id)) {
        return false;
    }
    setAtCookie(res, club.id);
    redirect(res, '/manage');
    return true;
}


// POST /m/<token>, a live link of an active club (linkOf): the signed-in person in that club just
// opens it (openHeld). Any other (an old link of before the hard cut, or a club's registration link
// used once more) signs in nobody: the per-client limit of /signin, then a sign-in mail to the club's
// first Club person (askMail); a club without one answers the Sign in page. Anything else (unknown,
// expired, a pending club's link of before) 404 with the Sign in page and "This link is no longer
// valid." (linkDead).
async function openClub(req, res, ctx, tok) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    const {store, cfg, now} = ctx;
    const club = linkOf(store, tok, now);
    if (!club) {
        signInAnswer(res, ctx, 404, linkDead());
        return;
    }
    if (openHeld(req, res, ctx, club)) {
        return;
    }
    const contact = clubContact(store, club);
    if (contact === null) {
        signInAnswer(res, ctx, 200);
        return;
    }
    const allowed = ctx.web.lost.allow(clientIp(req, cfg.trustedProxyHops), now);
    askMail(req, res, ctx, allowed ? contact.email.toLowerCase() : null);
}


// What a /t/ token confirms, while it lasts: a club's delete ({club, person: null, hash, token}: a
// confirm token with action 'delete' of an active club), a person's address change ({club: null,
// person, hash, token}: a confirm token with action 'email', or an email token) or a person's Delete
// account (the same, a confirm token with action 'delete-account'). Else null (a club link, a
// device, anything expired, a club's address change of before captain accounts).
function confirmationOf(store, tok, now) {
    if (!TOKEN_RE.test(tok)) {
        return null;
    }
    const hash = tokenHash(tok);
    const owner = store.tokenOwner(hash);
    if (owner?.token.kind === 'confirm' && owner.token.action === 'delete') {
        const club = store.get(owner.cid);
        const token = club ? liveToken(club, hash, 'confirm', now) : null;
        return token ? {club, person: null, hash, token} : null;
    }
    const mine = store.personToken(hash);
    const kind = mine?.token.kind;
    if ((kind === 'confirm' && ['email', 'delete-account'].includes(mine.token.action)) || kind === 'email') {
        const person = store.person(mine.pid);
        const token = person ? liveToken(person, hash, kind, now) : null;
        return token ? {club: null, person, hash, token} : null;
    }
    return null;
}


// The active clubs where `pid` holds a delete confirmation (they go with an address change of the
// person: the old mailbox keeps no power).
const deleteLinksOf = (store, pid) => store.active()
    .filter(c => c.tokens.some(x => isDeleteLinkOf(x, pid)))
    .map(c => c.id);


// POST /t/<token> (spec §5.1), each token once:
//   confirm/email  (a person's) the current address agrees: an email token goes to the new address
//   email          (a person's) the new address confirms itself: it becomes the person's address,
//                  and the old one gets a notice. An address another person has meanwhile: 409,
//                  nothing changes. The old address keeps no power: the person's confirm and email
//                  tokens go, and so do the delete confirmations it holds in every club, in the same
//                  write. A captain's change keeps the devices and the ways; the operator's
//                  (byOperator, /admin: the captain lost access) ends every device and removes
//                  Discord and Google, so every way in ends.
//   confirm/delete-account (a person's) the account goes (deleteAccount), unless the person is now
//                  the last Club person of an active club: 409, nothing changes.
//   confirm/delete (a club's) the club goes to the trash (a tombstone first: riders get gone: true
//                  at once), but only while the person who asked (`by`) still has the Club role
//                  there: else 409 and nothing changes. Its links end with it. When the trash fails,
//                  the club stays as it was, the confirm link included.
async function confirmAction(req, res, ctx, tok) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    const {store, cfg, mailer, now} = ctx;
    const found = confirmationOf(store, tok, now);
    if (!found) {
        html(res, 404, badLinkPage());
        return;
    }
    const {club, person, hash, token} = found;
    const heading = confirmHeading(found);
    const answer = (status, key, cls = null) =>
        html(res, status, confirmDonePage(heading, t(key, {club: club?.name ?? ''}), cls === 'err'));
    const at = iso(now);

    if (person !== null && token.kind === 'confirm' && token.action === 'delete-account') {
        deleteAccount(req, res, ctx, person, answer);
        return;
    }

    if (person !== null && token.kind === 'confirm') {
        const tk = newToken();
        const sent = storeThenMail(ctx, {pid: person.id}, 'new address', p => {
            takeToken(p, hash, 'confirm', now);
            addEmailToken(p, token.email, now, tk);
        }, () => mailer.send({
            kind: 'new-address', to: token.email, budget: 'other',
            ...mailContent('new-address', {link: `${cfg.publicUrl}/t/${tk.token}`}, cfg),
        }));
        answer(sent ? 200 : 503, sent ? 'confirm-email-sent' : 'confirm-failed', sent ? null : 'err');
        return;
    }

    if (person !== null) {
        const pid = person.id;
        const old = person.email;
        const byOperator = token.byOperator === true;
        const other = store.personByAddress(token.email);
        if (other !== null && other.id !== pid) {
            answer(409, 'club-address-taken', 'err');
            return;
        }
        try {
            store.changeTogether({pid, cids: deleteLinksOf(store, pid)}, ({person: p, clubs}) => {
                p.email = token.email;
                p.tokens = p.tokens.filter(x => x?.kind !== 'confirm' && x?.kind !== 'email');
                if (byOperator) {
                    if (endAllDevices(p) > 0) {
                        p.idleFrom = at;
                    }
                    p.discord = null;
                    p.google = null;
                }
                addLog(p, {at, what: byOperator ? 'operator-address' : 'address-changed', by: byOperator ? null : pid});
                for (const c of clubs.values()) {
                    dropDeleteLinks(c, pid);
                }
            });
        } catch (e) {
            if (!(e instanceof ClubError) || (e.code !== 'too-big' && e.code !== 'address-taken')) {
                throw e;
            }
            answer(409, e.code === 'address-taken' ? 'club-address-taken' : 'club-too-big', 'err');
            return;
        }
        answer(200, byOperator ? 'confirm-email-done-operator' : 'confirm-email-done');
        // the notice carries no token: a refused one changes nothing
        const sent = mailer !== null && mailer.send({
            kind: 'address-changed', to: old, budget: 'other',
            ...mailContent('address-changed', {masked: maskAddress(token.email)}, cfg),
        });
        if (!sent) {
            console.warn(`paceline-server: address change notice for ${pid} not sent`);
        }
        return;
    }

    // confirm/delete: only while its asker is a Club person of the club
    const cid = club.id;
    if (memberOf(club, token.by)?.role !== 'club') {
        answer(409, 'confirm-delete-not-club', 'err');
        return;
    }
    // no confirmation goes into the trash (a restore would bring it back)
    const before = {tokens: structuredClone(club.tokens), log: structuredClone(club.log)};
    store.change(cid, c => {
        c.tokens = c.tokens.filter(x => x?.kind !== 'confirm' && x?.kind !== 'email');
        addLog(c, {at, what: 'club-deleted', by: token.by});
    });
    try {
        store.trash(cid);
    } catch (e) {
        console.error(`paceline-server: delete of ${cid} failed: ${e?.code ?? e?.name ?? 'error'}`);
        try {
            store.change(cid, c => {
                c.tokens = before.tokens;
                c.log = before.log;
            });
        } catch (e2) {
            console.error(`paceline-server: delete of ${cid} not taken back: ${e2?.code ?? e2?.name ?? 'error'}`);
        }
        answer(500, 'confirm-delete-failed', 'err');
        return;
    }
    if (atOf(req) === cid) {
        clearAtCookie(res);
    }
    answer(200, 'confirm-deleted');
}


// Delete account, confirmed (POST /t/ of a person's confirm token with action 'delete-account'):
// checked again for the last-Club rule in its active clubs (a Club person may have left since the
// mail): 409 with "Give the Club role to someone first, or delete the club" and nothing changes.
// Else one change: the person leaves every active club (removeMember, its delete links and the
// invites it made there go, the club log 'left' by it) and every pending club that lists it with others (only the
// membership); a pending club it is the only member of goes (controller ruling I3); the person's
// row goes with its devices and tokens. A trashed club keeps listing it (a restore brings back only
// people whose accounts exist). This browser's sign-in cookies go when they were that person's.
function deleteAccount(req, res, ctx, person, answer) {
    const {store, now} = ctx;
    const pid = person.id;
    const at = iso(now);
    const active = store.clubsOf(pid).map(c => c.cid);
    if (active.some(cid => isLastClub(store.get(cid), pid))) {
        answer(409, 'club-last-club', 'err');
        return;
    }
    const pending = store.pending().filter(c => memberOf(c, pid) !== null);
    const alone = pending.filter(c => c.members.every(m => m.pid === pid)).map(c => c.id);
    const shared = pending.map(c => c.id).filter(cid => !alone.includes(cid));
    const me = meOf(req, ctx);
    try {
        store.changeTogether({pid, cids: [...active, ...shared], dropPending: alone, dropPerson: true}, ({clubs}) => {
            for (const [cid, c] of clubs) {
                if (active.includes(cid)) {
                    removeMember(c, pid);
                    dropDeleteLinks(c, pid);
                    dropInvitesBy(c, pid, {now, by: pid});
                } else {
                    c.members = c.members.filter(m => m.pid !== pid);
                }
                addLog(c, {at, what: 'left', by: pid});
            }
        });
    } catch (e) {
        if (!(e instanceof ClubError) || (e.code !== 'last-club' && e.code !== 'too-big')) {
            throw e;
        }
        answer(409, e.code === 'last-club' ? 'club-last-club' : 'club-too-big', 'err');
        return;
    }
    if (me?.pid === pid) {
        clearSignIn(res);
    }
    answer(200, 'confirm-account-deleted');
}


// POST /switch (club=<id>): a club of the person signed in on this browser becomes the one worked in
// (__Host-pl_at), then /manage. Anything else (an id of no club of the person, nobody signed in)
// changes nothing: back to / (the picker, the open club's /manage, or the start page).
async function switchClub(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const id = String(form.get('club') ?? '');
    const me = meOf(req, ctx);
    if (me === null || !ctx.store.clubsOf(me.pid).some(c => c.cid === id)) {
        redirect(res, '/');
        return;
    }
    setAtCookie(res, id);
    redirect(res, '/manage');
}


// Log out (and ending a device): the person's device with `hash` (this browser's) ends on the
// server, so its token opens nothing even where the cookie survives, and the person's idleFrom is
// now (it lost a device). Gone already (ended meanwhile, or the person), nothing to do. Never
// throws: a failed write is logged with the person id, and the caller's cookies go anyway.
export function endSignIn(ctx, pid, hash) {
    try {
        if (ctx.store.person(pid) === null) {
            return;
        }
        ctx.store.changePerson(pid, p => {
            const d = deviceOfHash(p, hash);
            if (d) {
                endDevice(p, d.id);
                p.idleFrom = iso(ctx.now);
            }
        });
    } catch (e) {
        console.error(`paceline-server: logout ${pid}: ${e?.code ?? e?.name ?? 'error'}`);
    }
}


// Log out (POST /logout-all, and POST /manage/logout through manage.mjs): this browser's device ends
// on the server (endSignIn) and both sign-in cookies go; then the start page. Same origin only.
export async function logOut(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    const me = meOf(req, ctx);
    if (me !== null) {
        endSignIn(ctx, me.pid, me.hash);
    }
    clearSignIn(res);
    redirect(res, '/');
}


// POST /signin (email, and `invite` from an invite page: the sign-in then goes back to it,
// inviteNext): the per-client limit web.lost, then askMail; over the limit the same answer and
// nothing sent.
async function signIn(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const address = mailAddress(form.get('email'));
    const allowed = ctx.web.lost.allow(clientIp(req, ctx.cfg.trustedProxyHops), ctx.now);
    askMail(req, res, ctx, allowed && address ? address : null, {next: inviteNext(form.get('invite'))});
}


// A sign-in request whose link or code was taken (signin.mjs): signInPerson of its person by mail.
// A request for an address without an account (`create`, no person) proved the mailbox: unless the
// address has an account by now (takeoverOf: taken; registered or made meanwhile, any case), which
// then signs in, nothing is made yet: {ok: false, error: 'name', proof}, the proof of a proven
// record (signin.mjs prove) for the name page (answerRequest). A request from Create account with a
// way (`create` with `name`, `way`, `key`; register-simple Settled 2) makes the account at once
// (makeAccount, confirmed, the name and address as sent), with the way added only when the link or
// code is used in the browser that asked (its ask cookie is the request's requester: the browser that
// went to the way; Ruling 3), and signs it in by mail. A link opened in another browser makes the
// account without the way, as does a way that another account holds by now; either says so on Your
// account (`flash`). A way is added to an account that exists only on both proofs: the mail's link or
// code for the account's address (the request's), used in the browser that went to the way. So an
// account's address on Create account signs that account in first, and only once that succeeded:
// the same way's account already there adds nothing and says nothing; another account of that way
// there is kept (never swapped), and says so; the link opened in another browser adds nothing, and
// says so; else addWay with the key the request carries (a way's account another person holds is
// never moved), whose flash goes to Your account. The answer: signInPerson's, with `pid` and `flash`
// ({kind: 'ok' | 'err', text}) when there is something to say; a store refusal (logged with the
// person id and its code) is {ok: false, error: 'none'}.
function signInRequest(req, res, ctx, r) {
    const {store, now, web} = ctx;
    if (!r.create) {
        return signInPerson(req, res, ctx, {pid: r.pid, address: r.address, via: 'mail'});
    }
    const P = typeof r.create.way === 'string' ? PROVIDERS[r.create.way] ?? null : null;
    const said = (done, pid, key) => (done.ok && key !== null ? {...done, pid, flash: {kind: 'err', text: t(key, {way: P.label})}} : done);
    const {known, taken} = takeoverOf(store, r.address);
    if (taken) {
        // the first proof: the mail; nothing of the way before the sign-in succeeded
        const done = signInPerson(req, res, ctx, {pid: known.id, address: r.address, via: 'mail'});
        if (P === null || !done.ok) {
            return done;
        }
        const had = store.person(known.id)?.[P.field] ?? null;
        if (had !== null && had[P.key] === r.create.key) {
            return done;
        }
        if (had !== null) {
            return said(done, known.id, 'way-already-linked');
        }
        // the second proof: the browser that went to the way (no ask cookie is no match)
        if (askOf(req) !== r.requester) {
            return said(done, known.id, 'way-signed-in-not-added');
        }
        return {...done, pid: known.id, flash: addWay(ctx, known.id, P, r.create.key)};
    }
    if (!r.create.name) {
        return {ok: false, error: 'name', proof: web.signins.prove({address: r.address, email: r.create.email, next: r.next, now})};
    }
    const here = P !== null && askOf(req) === r.requester;
    let note = P !== null && !here ? 'way-not-added' : null;
    let pid;
    try {
        try {
            ({pid} = makeAccount(store, {name: r.create.name, email: r.create.email, way: here ? P.name : null, key: here ? r.create.key : null, now}));
        } catch (e) {
            if (!(here && e instanceof ClubError && e.code === `${P.name}-taken`)) {
                throw e;
            }
            ({pid} = makeAccount(store, {name: r.create.name, email: r.create.email, now}));
            note = 'way-other-account';
        }
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        console.warn(`paceline-server: account for ${e.pid} not stored: ${e.code}`);
        return {ok: false, error: 'none'};
    }
    return said(signInPerson(req, res, ctx, {pid, address: r.address, via: 'mail'}), pid, note);
}


// Makes the account of a proven address `email` (as typed; `name` cleaned by the caller), with the
// way `way` ('google' | 'discord', its id `key`) linked when given; {pid, made}. An address that has
// an account by now (takeoverOf: taken) makes nothing: {pid: that person's, made: false}. A person
// never confirmed that only pending clubs list is reused in one write: named `name`, its address as
// typed, confirmed now, the way linked, its pending clubs dropped (dropPending). Else a new person,
// confirmed. A ClubError of the store passes through, with the person id on it (`pid`) for the log.
export function makeAccount(store, {name, email, way = null, key = null, now}) {
    const {known, taken, stale} = takeoverOf(store, email);
    if (taken) {
        return {pid: known.id, made: false};
    }
    const P = way === null ? null : PROVIDERS[way];
    const link = (person, pid) => {
        if (P) {
            linkWay(person, P.field, {[P.key]: key}, now, {by: pid});
        }
    };
    const pid = known?.id ?? freePid(store);
    try {
        if (known !== null) {
            store.changeTogether({pid, dropPending: stale}, ({person}) => {
                person.name = name;
                person.email = email;
                person.confirmedAt = iso(now);
                link(person, pid);
            });
        } else {
            const person = newPerson({id: pid, name, email, now, confirmed: true});
            link(person, pid);
            store.createPerson(person);
        }
    } catch (e) {
        if (e instanceof ClubError) {
            e.pid = pid;
        }
        throw e;
    }
    return {pid, made: true};
}


// The answer once a link or code was taken: /manage when the person was signed in (it goes on to the
// start page's picker when it has several clubs), or `next` (an invite page the sign-in started on);
// 409 for a person too big for another device; else `none()`.
export function answerSignIn(res, done, none, next = null) {
    if (done.ok) {
        redirect(res, next ?? '/manage');
    } else if (done.error === 'too-big') {
        html(res, 409, signInFullPage());
    } else {
        none();
    }
}


// The answer to a used link or code (`done`, signInRequest): a new address gets the name page
// (200, its proof hidden in the form; nothing signed in or stored yet); a sign-in with something to
// say (`flash`: Create account with a way, register-simple Rulings 2 and 3) goes to Your account with
// it, unless it came from an invite (`next`), whose page wins (F4: the flash goes); anything else
// answerSignIn.
export function answerRequest(req, res, ctx, done, none, next = null) {
    const rec = !done.ok && done.error === 'name' ? ctx.web.signins.peekProven(done.proof, ctx.now) : null;
    if (done.ok && done.flash && next === null) {
        redirectWithFlash(res, ctx, done.pid, '/account', done.flash);
    } else if (rec !== null) {
        html(res, 200, accountNamePage(rec.email, done.proof));
    } else if (!done.ok && done.error === 'name') {
        none();
    } else {
        answerSignIn(res, done, none, next);
    }
}


// POST /signin/name (proof, name): the name page's Create account. Same origin; the proof must be a
// live proven record (signin.mjs: 15 minutes, once), else 400 "This page has expired. Start again."
// on the Sign in page, nothing made (a second send, the back button, too late). "Your name" 1 to 60
// characters, else the name page again (400) with the reason and the same proof. Then the account
// is made (makeAccount: or the account the address has by now), the record used up and this browser
// signed in as it (signInPerson by mail: a device another person had here ends), then the invite page
// it came from (`next`) or /manage. A store refusal (ClubError) logs the person id and its code only,
// uses up the record and answers the expired page; any other throw (a failed write: 500) leaves the
// record, so the page sent again still works.
async function signInName(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const {store, web, now} = ctx;
    const proof = form.get('proof');
    const dead = () => signInAnswer(res, ctx, 400, sevLine('err', 'alert', t('create-dead')));
    const rec = web.signins.peekProven(proof, now);
    if (rec === null) {
        dead();
        return;
    }
    const typed = String(form.get('name') ?? '');
    const name = cleanName(typed, 1, PERSON_NAME_MAX);
    if (name === null) {
        html(res, 400, accountNamePage(rec.email, proof, {name: typed, error: t('register-person-bad', {max: PERSON_NAME_MAX})}));
        return;
    }
    // nothing awaits between the peek above and the take below: a second send cannot come between
    let pid;
    try {
        ({pid} = makeAccount(store, {name, email: rec.email, now}));
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        console.warn(`paceline-server: account for ${e.pid} not stored: ${e.code}`);
        web.signins.takeProven(proof, now);
        dead();
        return;
    }
    web.signins.takeProven(proof, now);
    answerSignIn(res, signInPerson(req, res, ctx, {pid, address: rec.address, via: 'mail'}), dead, rec.next);
}


// POST /signin/code (code): the code typed on the page that asked (its ask cookie). A client with
// 20 wrong codes in the hour gets the wrong-code answer without a try. Nothing typed is no try:
// neither the request's nor the client's count. The 5th wrong code of a request ends it: the page
// then asks for a new mail: on the invite page when the code page came from one (its hidden
// `invite`, the same for every address), else on the Sign in page.
async function signInCode(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const {web, cfg, now} = ctx;
    const code = String(form.get('code') ?? '').replace(/\s+/g, '');
    const ip = clientIp(req, cfg.trustedProxyHops);
    const invite = inviteOfNext(inviteNext(form.get('invite')));
    const wrong = () => html(res, 400, signInSentPage(t('signin-code-wrong'), {invite}));
    if (code === '' || SIGNIN_CODE_FAILS.some(w => web.codeFails.count(ip, now, w.ms) >= w.max)) {
        wrong();
        return;
    }
    const tried = web.signins.tryCode(askOf(req) ?? '', code, now);
    if (!tried.ok) {
        web.codeFails.add(ip, now);
        if (tried.dead && invite !== null) {
            answerInvite(req, res, ctx, 400, invite, {line: signInDead()});
        } else if (tried.dead) {
            signInAnswer(res, ctx, 400, signInDead());
        } else {
            wrong();
        }
        return;
    }
    answerRequest(req, res, ctx, signInRequest(req, res, ctx, tried.req), wrong, tried.req.next ?? null);
}


// POST /s/<token>: the sign-in mail's link, once (the request ends, its code with it). A link that
// no longer works: linkDeadAnswer.
async function signInLink(req, res, ctx, tok) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    const found = ctx.web.signins.takeLink(tok, ctx.now);
    const dead = () => linkDeadAnswer(req, res, ctx, tok);
    if (found === null) {
        dead();
        return;
    }
    answerRequest(req, res, ctx, signInRequest(req, res, ctx, found), dead, found.next ?? null);
}


// The fields of Register a club's form in the order of the plan: the club name's form, the zone, the
// riders box, then a taken club name. The key of the first error, or null; `name` is checkClubName's
// answer.
function registerError(ctx, typed, name) {
    if (!name.ok && name.error === 'name-bad') {
        return 'name-bad';
    }
    if (!zoneOk(ctx.cfg, typed.tz)) {
        return 'register-tz-bad';
    }
    if (!typed.riders) {
        return 'register-riders-missing';
    }
    return name.ok ? null : name.error;
}


// The client address `ip` has started NEW_CLUBS_PER_IP clubs today (web.newClubs; each counts once
// its club is stored).
function todayFull({web, now}, ip) {
    return web.newClubs.count(ip, now, NEW_CLUBS_PER_IP[0].ms) >= NEW_CLUBS_PER_IP[0].max;
}


// The one chain of checks before a new club starts (controller ruling M6; Register a club,
// account.mjs), `typed` = {name, tz, riders} as the form sent them. In this order: the registration
// switch (registrationOpen: mail on, open, room for an active club), the form's fields
// (registerError), the way's own rules (`own()`: the active clubs the person started and the clubs it
// is in; {status, key, vars} or null), the clubs the client `ip` started today (todayFull; `ip` null:
// not counted), and the server's room for another active club. null when all pass; else {page,
// status, text}: `page` 'closed' (registerClosedPage), 'room' (noRoomPage) or 'form' (the form again
// with `text` on it).
export function newClubRefusal(ctx, typed, name, {ip = null, own = null} = {}) {
    if (!registrationOpen(ctx)) {
        return {page: 'closed', status: 200, text: t('register-closed')};
    }
    const vars = {n: NEW_CLUBS_PER_IP[0].max};
    const field = registerError(ctx, typed, name);
    if (field !== null) {
        return {page: 'form', status: field === 'name-taken' ? 409 : 400, text: t(field, vars)};
    }
    const mine = own === null ? null : own();
    if (mine) {
        return {page: 'form', status: mine.status, text: t(mine.key, {...vars, ...mine.vars})};
    }
    if (ip !== null && todayFull(ctx, ip)) {
        return {page: 'form', status: 429, text: t('new-club-today', vars)};
    }
    // registrationOpen counts the room too; this holds should that check ever move
    if (ctx.store.activeCount() >= ctx.cfg.maxCircles) {
        return {page: 'room', status: 503, text: t('link-no-room')};
    }
    return null;
}


// GET / of a browser signed in (meOf): a club to work in (principal's choice, clubChoice: the one
// __Host-pl_at names while the person is in it, or its only club) goes on to /manage; several and
// none chosen, the club picker; none, "You are in no club yet". An __Host-pl_at naming no club of
// the person is cleared.
function homeSignedIn(req, res, ctx, me) {
    const {clubs, mine} = clubChoice(req, ctx, me);
    const at = atOf(req);
    if (at !== null && !clubs.some(c => c.cid === at)) {
        clearAtCookie(res);
    }
    if (mine !== null) {
        redirect(res, '/manage');
    } else if (clubs.length) {
        html(res, 200, pickerPage(ctx.store, clubs));
    } else {
        html(res, 200, noClubHomePage(ctx, ctx.store.person(me.pid)));
    }
}


// The routes of this module; false when the path is not one of them. `method` has HEAD as GET.
// ctx: {store, cfg, mailer, now (ms), web (makeWebState(), one per server), discord (discord.mjs
// makeDiscord, or null: off), google (google.mjs makeGoogle, or null: off)}. The routes of the ways
// (/discord/…, /google/…) are ways-web.mjs handleWays.
export async function handleWeb(req, res, ctx, p, method) {
    if (p === '/') {
        if (method !== 'GET') {
            methodNotAllowed(res, 'GET');
            return true;
        }
        // a browser signed in goes to its club, or picks one (homeSignedIn). A cookie of old club
        // links only: their clubs, each with a sign-in mail, and the cookie goes.
        const me = meOf(req, ctx);
        if (me !== null) {
            homeSignedIn(req, res, ctx, me);
            return true;
        }
        const old = oldCookieClubs(req, ctx);
        if (old.length) {
            clearClubCookie(res);
            html(res, 200, oldCookiePage(ctx.store, old.map(c => ({club: ctx.store.get(c.circle), tok: c.tok}))));
        } else {
            html(res, 200, homePage());
        }
        return true;
    }
    if (p === '/switch' || p === '/logout-all') {
        if (method === 'POST') {
            await (p === '/switch' ? switchClub(req, res, ctx) : logOut(req, res, ctx));
        } else {
            methodNotAllowed(res, 'POST');
        }
        return true;
    }
    // the raw path: a token never needs decoding
    const m = /^\/m\/([^/]*)$/.exec(p);
    if (m || p.startsWith('/m/')) {
        const tok = m ? m[1] : '';
        if (method === 'POST') {
            await openClub(req, res, ctx, tok);
        } else if (method === 'GET') {
            const club = linkOf(ctx.store, tok, ctx.now);
            if (!club) {
                signInAnswer(res, ctx, 404, linkDead());
            } else if (!openHeld(req, res, ctx, club)) {
                html(res, 200, oldLinkPage(ctx.store, club, tok));
            }
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    const c = /^\/t\/([^/]*)$/.exec(p);
    if (c || p.startsWith('/t/')) {
        const tok = c ? c[1] : '';
        if (method === 'POST') {
            await confirmAction(req, res, ctx, tok);
        } else if (method === 'GET') {
            const found = confirmationOf(ctx.store, tok, ctx.now);
            html(res, found ? 200 : 404, found ? confirmPage(found, tok) : badLinkPage());
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    // Lost link of before became Sign in: old forms and bookmarks go to the start page
    if (p === '/lost') {
        if (method === 'POST' || method === 'GET') {
            redirect(res, '/');
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    if (p === '/signin') {
        if (method === 'POST') {
            await signIn(req, res, ctx);
        } else if (method === 'GET') {
            signInAnswer(res, ctx, 200);
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    if (p === '/signin/code' || p === '/signin/name') {
        if (method === 'POST') {
            await (p === '/signin/code' ? signInCode(req, res, ctx) : signInName(req, res, ctx));
        } else {
            methodNotAllowed(res, 'POST');
        }
        return true;
    }
    // the raw path, as /m/
    const s = /^\/s\/([^/]*)$/.exec(p);
    if (s || p.startsWith('/s/')) {
        const tok = s ? s[1] : '';
        if (method === 'POST') {
            await signInLink(req, res, ctx, tok);
        } else if (method === 'GET') {
            if (ctx.web.signins.peekLink(tok, ctx.now) !== null) {
                html(res, 200, signInLinkPage(tok));
            } else {
                linkDeadAnswer(req, res, ctx, tok);
            }
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    // the register page of before (a bookmark, a form left open at the deploy; register-simple
    // Ruling 7): Sign in, whatever the method; Register a club follows the sign-in
    if (p === '/register') {
        redirect(res, '/signin');
        return true;
    }
    if (p === '/imprint') {
        if (method === 'GET') {
            html(res, 200, imprintPage(ctx));
        } else {
            methodNotAllowed(res, 'GET');
        }
        return true;
    }
    if (p === '/privacy') {
        if (method === 'GET') {
            html(res, 200, privacyPage(ctx, {captain: principal(req, ctx) !== null}));
        } else {
            methodNotAllowed(res, 'GET');
        }
        return true;
    }
    return false;
}
