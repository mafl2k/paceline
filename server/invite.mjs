// The invite link /i/<token> (captain accounts spec "Invites"): the link a Club person mailed or
// passed on from the People card (manage-people.mjs). Its club is found by scanning the active
// clubs for a live invite with the token's hash (members.mjs inviteOf; no index of its own). A GET
// changes nothing (mail scanners and link previews open every link): with this browser signed in
// (web.mjs meOf: the person's own sign-in, never the operator cookie) it asks "Join Kettenfett RC as
// Team for Rollers?" with Join, or says "You are already in Kettenfett RC."; without, it asks the
// same and offers Sign in by mail (the Sign in form with the hidden `invite`) and, while Google or
// Discord is on, Sign in with it (purpose signin, the hidden `invite`): each comes back here once signed
// in (web.mjs inviteNext). Or Create account ("Your name" and the address): by mail (POST
// /i/<token>/account: the neutral answer with the code field, and after it the 'account-new' mail
// with a link and a code that make the account at use, or 'join-exists' for an address that has an
// account; web.mjs askMail) or, from the same form, with Google or Discord (purpose create,
// ways-web.mjs wayCreate); each signs the new account in and comes back here, and the invite is used only
// by Join. Join (POST, same origin, signed in) takes the invite and adds the person
// with its role in one write of the club; a refusal (the club's 20 people, the person's 20 clubs, a
// failed write) changes nothing and the invite stays usable. Who opens an invite is never checked
// against the address it was mailed to: a captain may forward it, and the club sees who joined.
// A public page: no script (publicPage), every value through esc(); the token stays in the path,
// which redactPath blanks in every log line.
import {readBody, BODY_MS, html, sameOrigin, parseForm} from './http.mjs';
import {esc, t, andList} from './pages.mjs';
import {publicPage, postForm, sevLine} from './ui.mjs';
import {ic} from './icons.mjs';
import {meOf, setAtCookie, refuseCrossSite, methodNotAllowed, askMail, mailAddress, FORM_BYTES} from './web.mjs';
import {wayButtons, waysHtml, waysOn} from './ways-web.mjs';
import {redirectWithFlash} from './flash.mjs';
import {TOKEN_RE, tokenHash, cleanName} from './ids.mjs';
import {isAddress} from './mail.mjs';
import {clientIp} from './limits.mjs';
import {PERSON_NAME_MAX} from './people.mjs';
import {ClubError, addLog} from './club.mjs';
import {addMember, inviteOf, memberOf, takeInvite, roleLabel, setGrant, MAX_CLUBS_PER_PERSON} from './members.mjs';
import {clubErrorText} from './manage-frame.mjs';

const iso = ms => new Date(ms).toISOString();


// The club and the live invite of the link token `tok`, or null (no token, used, withdrawn, expired,
// or a club that is no longer active). Changes nothing. Also ways-web.mjs (Create account with a way).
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


// Create account under the ways to sign in: "Your name" and the address (`typed`: as typed before
// a refusal), Create account (by mail, POST /i/<token>/account) and, for each way that is on (Google,
// then Discord), Create account with it from the same form (formaction /<way>/start, purpose create,
// with the hidden `invite`; formnovalidate, since the way gives the address: the server checks the
// name).
function createForm(ctx, tok, typed) {
    const ways = waysOn(ctx).map(P => `
      <button class="btn secondary block" type="submit" formaction="/${P.name}/start" formnovalidate name="purpose" value="create">${esc(t(`invite-create-${P.name}`))}</button>`).join('');
    return `<h2>${esc(t('invite-create-heading'))}</h2>
    <p class="hint">${esc(t('invite-create-hint'))}</p>
    <form class="stack" method="post" action="/i/${esc(tok)}/account"><input type="hidden" name="invite" value="${esc(tok)}">
      <label class="field">${esc(t('register-person-label'))} <span class="hint">${esc(t('register-person-hint'))}</span><input type="text" name="name" value="${esc(typed.name)}" maxlength="${PERSON_NAME_MAX}" required autocomplete="name"></label>
      <label class="field">${esc(t('signin-label'))}<input type="email" name="email" value="${esc(typed.email)}" maxlength="254" required autocomplete="email"></label>
      <button class="btn primary block" type="submit">${ic('plus')}${esc(t('invite-create'))}</button>${ways}
    </form>`;
}


// The page of a live invite for this browser: `me` (meOf) signed in, the question with Join, or
// "You are already in <club>." with the way into the club; nobody signed in, the question, the
// ways to sign in, which come back here, and Create account (createForm, filled with `typed`).
// `line` (HTML: a refusal) above it.
function invitePage(ctx, {club, invite}, tok, me, line = '', typed = {name: '', email: ''}) {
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
    </form>${wayButtons(ctx, 'signin', {invite: tok})}
    ${createForm(ctx, tok, typed)}`));
}


// The invite page as the answer, through waysHtml: with the buttons of the ways (nobody signed in)
// its CSP lets their 303 go on to the providers.
function answer(res, ctx, status, found, tok, me, line = '', typed = undefined) {
    waysHtml(res, ctx, status, invitePage(ctx, found, tok, me, line, typed));
}


// The page of the invite `tok` for this browser as the answer (`status`), `line` (HTML) on it; the
// dead-invite page (404) when it is no longer live. For ways-web.mjs: a Create account with a way that
// cannot go on.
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


// POST /i/<token>/account (name, email): Create account by mail. Same origin; the invite still live
// (else 404); "Your name" 1 to 60 characters and an address (else the invite page with the reason
// and what was typed, 400). Then as a sign-in request (POST /signin): the client's limit (web.lost:
// over it the same answer and nothing sent) and web.mjs askMail with the invite page as `next` and
// `create`: the neutral answer with the code field at once; the lookup and the mail after it, so
// neither tells whether the address has an account. Nothing is stored until the link or code is
// used, and the invite stays open until Join.
async function createAccount(req, res, ctx, tok) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const {store, cfg, now, web} = ctx;
    const found = inviteByToken(store, tok, now);
    if (found === null) {
        dead(res);
        return;
    }
    const typed = {name: String(form.get('name') ?? ''), email: String(form.get('email') ?? '')};
    const name = cleanName(typed.name, 1, PERSON_NAME_MAX);
    const email = mailAddress(typed.email);
    const key = name === null ? 'register-person-bad' : !isAddress(email) ? 'register-email-bad' : null;
    if (key !== null) {
        answer(res, ctx, 400, found, tok, meOf(req, ctx), sevLine('err', 'alert', t(key, {max: PERSON_NAME_MAX})), typed);
        return;
    }
    const allowed = web.lost.allow(clientIp(req, cfg.trustedProxyHops), now);
    askMail(req, res, ctx, allowed ? email.toLowerCase() : null, {next: `/i/${tok}`, create: {name, email, club: found.club.name}});
}


// The routes of this module; false when the path is not under /i/. The token is the raw path
// segment (as /m/: a token never needs decoding). `method` has HEAD as GET. ctx: {store, cfg,
// mailer, now (ms), web, discord, google}.
export async function handleInvite(req, res, ctx, p, method) {
    if (!p.startsWith('/i/')) {
        return false;
    }
    const a = /^\/i\/([^/]*)\/account$/.exec(p);
    if (a) {
        if (method === 'POST') {
            await createAccount(req, res, ctx, a[1]);
        } else {
            methodNotAllowed(res, 'POST');
        }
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
