// The invite link /i/<token> (captain accounts spec "Invites"): the link a Club person mailed or
// passed on from the People card (manage-people.mjs). Its club is found by scanning the active
// clubs for a live invite with the token's hash (members.mjs inviteOf; no index of its own). A GET
// changes nothing (mail scanners and link previews open every link): with this browser signed in
// (web.mjs meOf: the person's own sign-in, never the operator cookie) it asks "Join Kettenfett RC as
// Team for Rollers?" with Join, or says "You are already in Kettenfett RC."; without, it asks the
// same and offers the one way in by mail (the Sign in form with the hidden `invite`: an address
// with an account signs in, a new one gets the name page and its account, web.mjs) and, while
// Google or Discord is on, Continue with it (purpose continue, the hidden `invite`; someone new makes
// the account on Create account, ways-web.mjs): each comes back here once signed in (web.mjs
// inviteNext), and the invite is used only by Join. The Create account
// form of before (POST /i/<token>/account) went: that path answers 303 to the invite page. Join
// (POST, same origin, signed in) takes the invite and adds the person
// with its role in one write of the club; a refusal (the club's 20 people, the person's 20 clubs, a
// failed write) changes nothing and the invite stays usable. Who opens an invite is never checked
// against the address it was mailed to: a captain may forward it, and the club sees who joined.
// A public page: no script (publicPage), every value through esc(); the token stays in the path,
// which redactPath blanks in every log line.
import {readBody, BODY_MS, html, sameOrigin} from './http.mjs';
import {esc, t, andList} from './pages.mjs';
import {publicPage, postForm, sevLine} from './ui.mjs';
import {ic} from './icons.mjs';
import {meOf, setAtCookie, refuseCrossSite, methodNotAllowed, redirect, FORM_BYTES} from './web.mjs';
import {wayButtons, waysHtml} from './ways-web.mjs';
import {redirectWithFlash} from './flash.mjs';
import {TOKEN_RE, tokenHash} from './ids.mjs';
import {ClubError, addLog} from './club.mjs';
import {addMember, inviteOf, memberOf, takeInvite, roleLabel, setGrant, MAX_CLUBS_PER_PERSON} from './members.mjs';
import {clubErrorText} from './manage-frame.mjs';

const iso = ms => new Date(ms).toISOString();


// The club and the live invite of the link token `tok`, or null (no token, used, withdrawn, expired,
// or a club that is no longer active). Changes nothing.
export function inviteByToken(store, tok, now) {
    if (typeof tok !== 'string' || !TOKEN_RE.test(tok)) {
        return null;
    }
    const hash = tokenHash(tok);
    for (const club of store.active()) {
        const invite = inviteOf(club, hash, now);
        if (invite !== null) {
            return {club, invite, hash};
        }
    }
    return null;
}


// A card with `heading` as the page's h1, then `inner` (HTML).
const card = (heading, inner) => `<section class="card">
    <h1>${esc(heading)}</h1>
    ${inner}
  </section>`;


// A Club invite opened by a Team member of the same club makes that member Club (the operator's
// invite to a club whose Club people are gone may reach someone already in it); every other invite
// to a member is "You are already in <club>." and stays unused.
const upgrades = (club, invite, pid) => invite.role === 'club' && memberOf(club, pid)?.role === 'team';


// "Join Kettenfett RC as Team for Rollers and Sprockets?", or "… as Club?".
function question(club, invite) {
    if (invite.role === 'club') {
        return t('invite-ask-club', {club: club.name});
    }
    const names = invite.teams.filter(s => Object.hasOwn(club.teams, s)).map(s => club.teams[s].name);
    return t('invite-ask-team', {club: club.name, teams: andList(names)});
}


// The page of a live invite for this browser: `me` (meOf) signed in, the question with Join, or
// "You are already in <club>." with the way into the club; nobody signed in, the question and the
// ways in (the address form, Google, Discord), which come back here. `line` (HTML: a refusal) above
// it.
function invitePage(ctx, {club, invite}, tok, me, line = '') {
    const top = line ? `${line}
    ` : '';
    if (me !== null && memberOf(club, me.pid) !== null && !upgrades(club, invite, me.pid)) {
        return publicPage(card(club.name, `${top}${sevLine('neutral', 'info', t('invite-member', {club: club.name}))}
    ${postForm('/switch', {club: club.id}, t('invite-open', {club: club.name}), {cls: 'btn primary block'})}`));
    }
    const ask = `<p>${esc(question(club, invite))}</p>`;
    if (me !== null) {
        return publicPage(card(club.name, `${top}${ask}
    ${postForm(`/i/${tok}`, {}, t('invite-join'), {cls: 'btn primary block'})}`));
    }
    return publicPage(card(club.name, `${top}${ask}
    <p class="hint">${esc(t('invite-signin'))}</p>
    <form class="stack" method="post" action="/signin"><input type="hidden" name="invite" value="${esc(tok)}">
      <label class="field">${esc(t('signin-label'))}<input type="email" name="email" maxlength="254" required autocomplete="email"></label>
      <button class="btn primary block" type="submit">${ic('mail')}${esc(t('signin-button'))}</button>
    </form>${wayButtons(ctx, {invite: tok})}`));
}


// The invite page as the answer, through waysHtml: with the buttons of the ways (nobody signed in)
// its CSP lets their 303 go on to the providers.
function answer(res, ctx, status, found, tok, me, line = '') {
    waysHtml(res, ctx, status, invitePage(ctx, found, tok, me, line));
}


// The page of the invite `tok` for this browser as the answer (`status`), `line` (HTML) on it; the
// dead-invite page (404) when it is no longer live. For web.mjs: a sign-in from an invite page
// that cannot go on.
export function answerInvite(req, res, ctx, status, tok, {line = '', me = undefined} = {}) {
    const found = inviteByToken(ctx.store, tok, ctx.now);
    if (found === null) {
        dead(res);
    } else {
        answer(res, ctx, status, found, tok, me === undefined ? meOf(req, ctx) : me, line);
    }
}


// No live invite for the link: 404 with why and the way to the start page.
function dead(res) {
    html(res, 404, publicPage(card(t('invite-heading'), `${sevLine('err', 'alert', t('invite-dead'))}
    <a class="btn secondary block" href="/">${esc(t('home-heading'))}</a>`)));
}


// POST /i/<token>: Join. Same origin, signed in (else 403 with the ways to sign in), the invite
// still live (else 404), the person not in the club yet (409), in fewer than MAX_CLUBS_PER_PERSON
// clubs (409). Then one store.change of the club: the invite is taken (it works once), the person is
// added with its role and teams (members.mjs addMember: at most 20 people, 409), the club logs
// "Joined as Team (Rollers)" by the person. A Team member of the club who opens a Club invite
// (upgrades) becomes Club instead, in one store.change too: the invite is taken, the role set
// (setGrant) and the club logs "Role changed: Mia is now Club" by and whom the person; any other
// member gets "You are already in <club>." (409) and the invite stays. A refusal answers the invite
// page with its reason and the invite stays; a write that fails changes nothing (an error, the
// invite still there). Then __Host-pl_at is the club and the answer 303 /manage with "You joined …"
// (or "You are Club in …").
async function join(req, res, ctx, tok) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    const {store, now} = ctx;
    const found = inviteByToken(store, tok, now);
    if (found === null) {
        dead(res);
        return;
    }
    const me = meOf(req, ctx);
    if (me === null) {
        answer(res, ctx, 403, found, tok, null);
        return;
    }
    const {club, hash} = found;
    const refused = text => answer(res, ctx, 409, found, tok, me, sevLine('err', 'alert', text));
    if (upgrades(club, found.invite, me.pid)) {
        upgrade(res, ctx, found, tok, me);
        return;
    }
    if (memberOf(club, me.pid) !== null) {
        answer(res, ctx, 409, found, tok, me);
        return;
    }
    if (store.clubsOf(me.pid).length >= MAX_CLUBS_PER_PERSON) {
        refused(clubErrorText(new ClubError('cap-clubs', {max: MAX_CLUBS_PER_PERSON})));
        return;
    }
    const at = iso(now);
    let label = '';
    try {
        store.change(club.id, c => {
            const invite = takeInvite(c, hash, now);
            if (invite === null) {
                throw new ClubError('invite-gone');
            }
            label = roleLabel(c, invite);
            addMember(c, me.pid, {role: invite.role, teams: invite.teams}, now);
            addLog(c, {at, what: 'joined', label, by: me.pid});
        });
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        if (e.code === 'invite-gone') {
            dead(res);
        } else {
            refused(clubErrorText(e));
        }
        return;
    }
    setAtCookie(res, club.id);
    redirectWithFlash(res, ctx, club.id, '/manage', {kind: 'ok', text: t('invite-joined', {club: club.name, label})});
}


// Join of a Club invite by a Team member of its club (join): one write; the clone is checked again
// (still a Team member, the invite still live), else the invite page as it is now (409) or the dead
// page, and nothing changes.
function upgrade(res, ctx, {club, hash}, tok, me) {
    const {store, now} = ctx;
    let label = '';
    try {
        store.change(club.id, c => {
            const invite = takeInvite(c, hash, now);
            if (invite === null) {
                throw new ClubError('invite-gone');
            }
            if (!upgrades(c, invite, me.pid)) {
                throw new ClubError('already-member');
            }
            setGrant(c, me.pid, {role: 'club', teams: []}, now);
            label = roleLabel(c, {role: 'club'});
            addLog(c, {at: iso(now), what: 'role', label, by: me.pid, whom: me.pid});
        });
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        if (e.code === 'invite-gone') {
            dead(res);
        } else {
            answerInvite(null, res, ctx, 409, tok, {me});
        }
        return;
    }
    setAtCookie(res, club.id);
    redirectWithFlash(res, ctx, club.id, '/manage', {kind: 'ok', text: t('invite-upgraded', {club: club.name, label})});
}


// The routes of this module; false when the path is not under /i/. The token is the raw path
// segment (as /m/: a token never needs decoding). `method` has HEAD as GET. ctx: {store, cfg,
// mailer, now (ms), web, discord, google}.
export async function handleInvite(req, res, ctx, p, method) {
    if (!p.startsWith('/i/')) {
        return false;
    }
    // the Create account form of before (an open page, a bookmark): the invite page, whose
    // address form is the way in now; any method, nothing read or changed (only a well-formed token
    // goes into the Location header: anything else gets the dead-invite page's path)
    const a = /^\/i\/([^/]*)\/account$/.exec(p);
    if (a) {
        redirect(res, TOKEN_RE.test(a[1]) ? `/i/${a[1]}` : '/i/');
        return true;
    }
    const m = /^\/i\/([^/]*)$/.exec(p);
    const tok = m ? m[1] : '';
    if (method === 'POST') {
        await join(req, res, ctx, tok);
    } else if (method === 'GET') {
        const found = inviteByToken(ctx.store, tok, ctx.now);
        if (found === null) {
            dead(res);
        } else {
            answer(res, ctx, 200, found, tok, meOf(req, ctx));
        }
    } else {
        methodNotAllowed(res, 'GET, POST');
    }
    return true;
}
