// Pending sign-in requests (spec: device sign-in): a captain asks for a mail with a link and a
// 6-digit code; either one signs a browser in, once, within SIGNIN_MS. They live in memory only (a
// restart ends them), like the operator sessions (support.mjs). Only the sha256 of the link token
// and of the code is kept. Pure apart from the random draws: the time is `now` (ms).
//   - one live request per requester (the random value of the page that asked, cookie ASK_COOKIE):
//     a second ask from the same page replaces the first once its mail goes out, so a typed code
//     matches exactly one request; an ask for another address ends the older one at once, before
//     anything is looked up (asked), so what it finds never shows in the older code's answer
//   - at most REQUESTS_PER_ADDRESS per address (a 4th drops the oldest), REQUESTS_MAX in all
//   - wrong codes count twice, and either count reaching CODE_TRIES ends the page's request:
//     on the request itself (`tries`, so no request ever gets more than CODE_TRIES wrong codes,
//     whatever happens to the page's record), and per asking page (its requester), whether or not
//     it has a request, so the answers never tell whether the address has an account: an ask record
//     {tries, expires} per requester, made by every ask that is acted on (asked) and lasting
//     SIGNIN_MS after the last one, at most ASKS_MAX (the oldest goes). The CODE_TRIES-th wrong code
//     of the page ends its record too; asking again does not start the page's count anew before that
//   - a request asked on an invite page (its `next`) leaves the way back behind when it ends (used,
//     expired, replaced or dead): its link's hash -> that invite page for ENDED_MS (at most
//     REQUESTS_MAX), so a late or second click on the mail's link can offer the invite page again
//     (nextOfDead); nothing else of the request is kept
//   - a proven record (prove): a request for a new address whose link or code was used has proved
//     the mailbox; the name page (web.mjs) keeps the record's token in its hidden `proof` and
//     makes the account with it once (takeProven), within NAME_MS of the proof, at most REQUESTS_MAX
//     records (the oldest goes); only the token's hash is kept
import crypto from 'node:crypto';
import {newToken, tokenHash, TOKEN_RE} from './ids.mjs';

export const SIGNIN_MS = 15 * 60 * 1000;
export const CODE_TRIES = 5;
export const REQUESTS_PER_ADDRESS = 3;
export const REQUESTS_MAX = 200;
export const ASKS_MAX = 200;
export const ASK_COOKIE = '__Host-pl_ask';
// How long an ended request from an invite page remembers that page (nextOfDead).
export const ENDED_MS = 24 * 3600 * 1000;
// How long the name page of a proven new address works (prove).
export const NAME_MS = SIGNIN_MS;

const CODE_RE = /^\d{6}$/;


const newCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');


// The link token (and its hash) and the code of a request yet to be opened: drawn first, so the mail
// can be sent before the request is stored (web.mjs mailSignIn: a refused mail opens nothing, and so
// replaces nothing).
export function drawSignIn() {
    const {token, hash} = newToken();
    return {link: token, linkHash: hash, code: newCode()};
}


// Equal hex digests, in constant time.
function sameHash(a, b) {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}


// The state: requests (linkHash -> {linkHash, codeHash, address, pid, expires, tries, requester, next, create}, oldest
// first), the linkHash of each requester's live request, and the ask records (requester -> {tries,
// expires}, oldest first), and the ways back of ended requests from an invite page (linkHash ->
// {next, until}, oldest first), and the proven records (hash of the proof -> {address, email, next,
// expires}, oldest first).
export function makeSignInRequests() {
    const requests = new Map();
    const byRequester = new Map();
    const asks = new Map();
    const ended = new Map();
    const proven = new Map();

    function drop(req) {
        requests.delete(req.linkHash);
        if (byRequester.get(req.requester) === req.linkHash) {
            byRequester.delete(req.requester);
        }
        if (req.next) {
            ended.delete(req.linkHash);
            ended.set(req.linkHash, {next: req.next, until: req.expires + ENDED_MS});
            while (ended.size > REQUESTS_MAX) {
                ended.delete(ended.keys().next().value);
            }
        }
    }

    const live = (req, now) => req !== undefined && now < req.expires;

    // Expired requests and ask records go; the number of requests that went.
    function sweep(now) {
        let n = 0;
        for (const req of [...requests.values()]) {
            if (!live(req, now)) {
                drop(req);
                n++;
            }
        }
        for (const [requester, a] of [...asks]) {
            if (now >= a.expires) {
                asks.delete(requester);
            }
        }
        for (const [h, e] of [...ended]) {
            if (now >= e.until) {
                ended.delete(h);
            }
        }
        for (const [h, p] of [...proven]) {
            if (now >= p.expires) {
                proven.delete(h);
            }
        }
        return n;
    }

    function putAsk(requester, a) {
        asks.delete(requester);
        asks.set(requester, a);
        while (asks.size > ASKS_MAX) {
            asks.delete(asks.keys().next().value);
        }
    }

    // `requester` asked for a mail for `address` (called before anything is looked up): its ask
    // record lasts SIGNIN_MS from now, its wrong codes so far still count. Its live request for
    // another address ends now, whether or not `address` has an account; one for the same address (any
    // case) stays until a new mail replaces it (open).
    function asked(requester, now, address = null) {
        if (typeof requester !== 'string' || requester === '') {
            return;
        }
        const mine = requests.get(byRequester.get(requester));
        if (mine !== undefined && address !== null && String(mine.address).toLowerCase() !== String(address).toLowerCase()) {
            drop(mine);
        }
        const a = asks.get(requester);
        putAsk(requester, {tries: a !== undefined && now < a.expires ? a.tries : 0, expires: now + SIGNIN_MS});
    }

    // A new request of the person `pid` with the address `address` (the one it was mailed to);
    // {link (the token for the mail), code}. `drawn` (drawSignIn) when the mail went out with them
    // already. `next`: where the browser goes once signed in (an invite page, /i/<token>; the
    // caller checks it), null for /manage. `create`: null, or {email} for an address without an
    // account (`pid` null, `email` the address as typed): at use the caller asks for the name
    // first (web.mjs, prove). Every other rule is a sign-in's.
    function open({address, pid, requester, now, drawn = drawSignIn(), next = null, create = null}) {
        sweep(now);
        const same = requests.get(byRequester.get(requester));
        if (same !== undefined) {
            drop(same);
        }
        const {link: token, linkHash: hash, code} = drawn;
        const req = {linkHash: hash, codeHash: tokenHash(code), address, pid, expires: now + SIGNIN_MS, tries: 0, requester, next, create};
        requests.set(hash, req);
        byRequester.set(requester, hash);
        const key = String(address).toLowerCase();
        const ofAddress = [...requests.values()].filter(r => String(r.address).toLowerCase() === key);
        for (const old of ofAddress.slice(0, Math.max(0, ofAddress.length - REQUESTS_PER_ADDRESS))) {
            drop(old);
        }
        while (requests.size > REQUESTS_MAX) {
            drop(requests.values().next().value);
        }
        return {link: token, code};
    }

    // The live request of the link, else null. Nothing changes (a GET only looks).
    function peekLink(token, now) {
        if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
            return null;
        }
        const req = requests.get(tokenHash(token));
        return live(req, now) ? req : null;
    }

    // The same, and the request ends: the link works once (and the code with it). An expired
    // request found by its link goes too.
    function takeLink(token, now) {
        const req = peekLink(token, now);
        if (req !== null) {
            drop(req);
        } else if (typeof token === 'string' && TOKEN_RE.test(token)) {
            const old = requests.get(tokenHash(token));
            if (old !== undefined) {
                drop(old);
            }
        }
        return req;
    }

    // The invite page a link that no longer works was asked from (an expired request not swept yet,
    // or an ended one), else null. Nothing changes.
    function nextOfDead(token, now) {
        if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
            return null;
        }
        const h = tokenHash(token);
        const req = requests.get(h);
        if (req !== undefined) {
            return live(req, now) ? null : req.next ?? null;
        }
        const e = ended.get(h);
        return e !== undefined && now < e.until ? e.next : null;
    }

    // `requester` types `code`. {ok: true, req} (the request ends) | {ok: false, dead} (a miss).
    // A miss counts on the page's request, when it has one, and on its ask record, request or not;
    // a record is made for a page that has a live request but no record (it went as the oldest).
    // Either count at CODE_TRIES is dead: the record and the page's request end. A page with
    // neither counts nothing (no ask, no request).
    function tryCode(requester, code, now) {
        if (typeof requester !== 'string' || requester === '') {
            return {ok: false, dead: false};
        }
        let req = requests.get(byRequester.get(requester));
        if (req !== undefined && !live(req, now)) {
            drop(req);
            req = undefined;
        }
        const typed = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
        if (req !== undefined && CODE_RE.test(typed) && sameHash(tokenHash(typed), req.codeHash)) {
            drop(req);
            asks.delete(requester);
            return {ok: true, req};
        }
        let a = asks.get(requester);
        if (a !== undefined && now >= a.expires) {
            asks.delete(requester);
            a = undefined;
        }
        if (a === undefined && req !== undefined) {
            a = {tries: 0, expires: req.expires};
            putAsk(requester, a);
        }
        if (a === undefined) {
            return {ok: false, dead: false};
        }
        a.tries++;
        if (req !== undefined) {
            req.tries++;
        }
        if (a.tries >= CODE_TRIES || (req !== undefined && req.tries >= CODE_TRIES)) {
            asks.delete(requester);
            if (req !== undefined) {
                drop(req);
            }
            return {ok: false, dead: true};
        }
        return {ok: false, dead: false};
    }

    // A request for a new address whose link or code was used: the mailbox `address` (lower case)
    // is proved, `email` as typed, `next` as the request had it. Its token (22 characters) for the
    // name page; at most REQUESTS_MAX records, the oldest goes.
    function prove({address, email, next = null, now}) {
        sweep(now);
        const {token, hash} = newToken();
        proven.set(hash, {address, email, next, expires: now + NAME_MS});
        while (proven.size > REQUESTS_MAX) {
            proven.delete(proven.keys().next().value);
        }
        return token;
    }

    const provenOf = (token, now) => {
        if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
            return null;
        }
        const p = proven.get(tokenHash(token));
        return p !== undefined && now < p.expires ? p : null;
    };

    // The live record of `token` ({address, email, next}), else null. Nothing changes.
    function peekProven(token, now) {
        const p = provenOf(token, now);
        return p === null ? null : {address: p.address, email: p.email, next: p.next};
    }

    // The same, and the record goes: it makes one account.
    function takeProven(token, now) {
        const p = peekProven(token, now);
        if (p !== null) {
            proven.delete(tokenHash(token));
        }
        return p;
    }

    return {
        open, asked, peekLink, takeLink, nextOfDead, tryCode, prove, peekProven, takeProven, sweep,
        size: () => requests.size, asks: () => asks.size, provenSize: () => proven.size,
    };
}
