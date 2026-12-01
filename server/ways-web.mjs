// The ways in beside the mail (captain accounts spec "Signing in"): Discord (discord.mjs) and Google
// (google.mjs), each off unless configured (ctx.discord, ctx.google). Both run the same routes,
// POST /<way>/start and GET /<way>/back, with the same purposes: Sign in (the person that account
// is linked to), Register (a new person and club, the address the way has verified), Create (a new
// person from an invite page) and Link (Add Discord / Add Google in Your account). One flow store
// and one state cookie serve both (discord.mjs makeDiscordFlows, __Host-pl_dc): the flow keeps the
// way it went to, and a return on the other way's route is no return. Each way counts its starts and
// returns per client apart (20 an hour each). No account ever attaches itself by an address the way
// gives: Sign in finds the account by the way's own id only, Register and Create refuse an address
// that has an account (Register takes over the address of a person never confirmed, as Register by
// mail does: C2), and Link links whatever comes back to the signed-in person. A page with a way's
// button answers through waysHtml, whose CSP form-action allows that way's host (the 303 of the
// start goes on there). The server log names person and club ids only: never a code, a state, a
// token, an address, a Discord id or a Google sub.
import {readBody, BODY_MS, send, sameOrigin, parseForm, parseCookies, html, SEC_HEADERS} from './http.mjs';
import {esc, t} from './pages.mjs';
import {postForm, publicPage, sevLine} from './ui.mjs';
import {clientIp} from './limits.mjs';
import {isAddress} from './mail.mjs';
import {mailContent} from './mail-content.mjs';
import {cleanName, randomId} from './ids.mjs';
import {ClubError, newClub} from './club.mjs';
import {deviceLabel} from './devices.mjs';
import {redirectWithFlash} from './flash.mjs';
import {clubErrorText} from './manage-frame.mjs';
import {newPerson, linkWay, PERSON_NAME_MAX} from './people.mjs';
import {addMember} from './members.mjs';
import {DC_COOKIE, DiscordError, FLOW_MS, PURPOSES} from './discord.mjs';
import {GoogleError} from './google.mjs';
// a cycle (web.mjs imports this module): both only call each other's functions, never at load
import {
    meOf, principal, signInPerson, signInAnswer, answerSignIn, registerAnswer, registerClosedPage, registrationOpen,
    noLonger, inviteNext, mailAddress, freePid, checkClubName, newClubRefusal, answerRefusal, typedOf, putCookie,
    redirect, refuseCrossSite, methodNotAllowed, COOKIE_ATTRS, FORM_BYTES, takeoverOf,
} from './web.mjs';
import {inviteByToken, answerInvite} from './invite.mjs';

const iso = ms => new Date(ms).toISOString();


// The ways, in the order their buttons show (Google, then Discord). `client` the configured calls
// (null: off); `field` the person's field ({sub, at} / {id, at}, people.mjs linkWay) and `key` the
// id in it; `starts` and `backs` the per-client limiters in ctx.web; `byKey` the store's lookup;
// `signIn` the argument signInPerson takes; `Error` the provider's error class (an outage there).
export const PROVIDERS = {
    google: {
        name: 'google', label: 'Google', host: 'https://accounts.google.com', client: ctx => ctx.google ?? null,
        field: 'google', key: 'sub', starts: 'googleStarts', backs: 'googleBacks',
        byKey: (store, v) => store.personByGoogle(v), signIn: v => ({googleSub: v}), Error: GoogleError,
    },
    discord: {
        name: 'discord', label: 'Discord', host: 'https://discord.com', client: ctx => ctx.discord ?? null,
        field: 'discord', key: 'id', starts: 'discordStarts', backs: 'discordBacks',
        byKey: (store, v) => store.personByDiscord(v), signIn: v => ({discordId: v}), Error: DiscordError,
    },
};

// The ways that are on, in button order.
export const waysOn = ctx => Object.values(PROVIDERS).filter(P => P.client(ctx) !== null);


// ---- pages ----

const CSP = SEC_HEADERS['Content-Security-Policy'];

// A page as the answer. Each way whose start the page posts to (a form action or a button's
// formaction /<way>/start, while that way is on) answers 303 to its provider, and browsers check
// form-action on that redirect too: the CSP's form-action allows exactly those hosts. A page without
// such a button gets the plain CSP.
export function waysHtml(res, ctx, status, body) {
    const hosts = waysOn(ctx).filter(P => body.includes(`action="/${P.name}/start"`)).map(P => P.host);
    send(res, status, 'text/html; charset=utf-8', body,
        hosts.length ? {'Content-Security-Policy': CSP.replace("form-action 'self'", `form-action 'self' ${hosts.join(' ')}`)} : undefined);
}


// The buttons of `purpose` ('signin' or 'register') for every way that is on, Google first: each a
// POST /<way>/start with `fields` (an invite page's `invite`). '' when none is on.
export function wayButtons(ctx, purpose, fields = {}) {
    return waysOn(ctx).map(P => `
    ${postForm(`/${P.name}/start`, {purpose, ...fields}, t(`${purpose}-${P.name}`), {cls: 'btn secondary block'})}`).join('');
}

// The Register with … buttons: only while registration is open.
export const registerButtons = ctx => (registrationOpen(ctx) ? wayButtons(ctx, 'register') : '');


// The state cookie of a flow (and the key of a waiting registration): 10 minutes, as the flow.
function setWayCookie(res, value) {
    putCookie(res, DC_COOKIE, `${DC_COOKIE}=${value}; ${COOKIE_ATTRS}; Max-Age=${FLOW_MS / 1000}`);
}

export function clearWayCookie(res) {
    putCookie(res, DC_COOKIE, `${DC_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
}


// This browser's live registration with the way `P` (its token in the state cookie, made by that
// way): {token, provider, key, email}, or null (none, another way's, expired, or the way is off).
export function wayRegistration(req, ctx, P) {
    if (P.client(ctx) === null) {
        return null;
    }
    const token = parseCookies(req.headers.cookie).get(DC_COOKIE);
    const reg = typeof token === 'string' ? ctx.web.discordFlows.getRegistration(token, ctx.now) : null;
    return reg === null || reg.provider !== P.name ? null : {token, ...reg};
}


// ---- the start ----

// POST /<way>/start (purpose): a new flow to that way, its state in the cookie, and 303 to the
// provider. Every start counts for the client (the way's own limiter); over it, the page it came
// from (register, an invite page or Sign in) with "Too many tries", and no flow. A register while
// registration is closed gets the closed page. A link (Your account's Add Discord / Add Google) is
// for the person this browser itself is signed in as (meOf: an operator cookie beside it changes
// nothing); the operator cookie alone gets 403, a browser without a sign-in is signed out (noLonger);
// the flow keeps the person and comes back to /account. A sign-in from an invite page (its hidden
// `invite`) keeps the invite page as where it goes back to (inviteNext). A Create account (from an
// invite page: the hidden `invite` and "Your name", `name`) needs a live invite and a name of 1 to
// 60 characters (else the invite page with the reason, 400, or the dead-invite page); the flow
// keeps the name and the invite page as `next`.
async function wayStart(req, res, ctx, P) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const purpose = String(form.get('purpose') ?? '');
    if (!ctx.web[P.starts].allow(clientIp(req, ctx.cfg.trustedProxyHops), ctx.now)) {
        const line = sevLine('err', 'alert', t(`${P.name}-too-many`));
        if (purpose === 'register' && registrationOpen(ctx)) {
            registerAnswer(res, ctx, 429, {line});
        } else if (purpose === 'create' && inviteByToken(ctx.store, form.get('invite'), ctx.now) !== null) {
            answerInvite(req, res, ctx, 429, String(form.get('invite')), {line});
        } else {
            signInAnswer(res, ctx, 429, line);
        }
        return;
    }
    if (!PURPOSES.has(purpose)) {
        signInAnswer(res, ctx, 400, sevLine('err', 'alert', t(`${P.name}-dead`)));
        return;
    }
    if (purpose === 'register' && !registrationOpen(ctx)) {
        html(res, 200, registerClosedPage());
        return;
    }
    let pid = null;
    let back = null;
    if (purpose === 'link') {
        const me = meOf(req, ctx);
        if (me === null) {
            if (principal(req, ctx)?.scope === 'operator') {
                html(res, 403, publicPage(`<section class="card">
    <h1>${esc(t('signin-heading'))}</h1>
    ${sevLine('err', 'alert', t('op-not-here'))}
  </section>`));
            } else {
                noLonger(req, res, ctx);
            }
            return;
        }
        pid = me.pid;
        back = '/account';
    }
    let next = purpose === 'signin' ? inviteNext(form.get('invite')) : null;
    let name = null;
    if (purpose === 'create') {
        const tok = String(form.get('invite') ?? '');
        name = cleanName(form.get('name'), 1, PERSON_NAME_MAX);
        if (inviteByToken(ctx.store, tok, ctx.now) === null || name === null) {
            answerInvite(req, res, ctx, 400, tok, {line: sevLine('err', 'alert', t('register-person-bad', {max: PERSON_NAME_MAX}))});
            return;
        }
        next = inviteNext(tok);
    }
    const state = ctx.web.discordFlows.start({provider: P.name, purpose, pid, back, next, name, now: ctx.now});
    setWayCookie(res, state);
    redirect(res, P.client(ctx).authorizeUrl(state));
}


// ---- the returns, by purpose: each gets the way `P`, the provider's answer `who` ({key: the
// account's id there, email, verified}) and the flow ----

// After a sign-in of `person` with the way `label` by the device `label` that is new on this
// browser: the notice to the person's address, with the start page as its only link. Best effort:
// over its own 'notice' budget (mailer.mjs, apart from the sign-in mails, so such sign-ins never use
// up the mails that let the mailbox owner in) it is skipped (the device list and the person's log
// show the sign-in anyway); a failure logs the person id only.
function wayNotice(ctx, person, label, way) {
    const {cfg, mailer} = ctx;
    if (mailer === null || !cfg.publicUrl) {
        return;
    }
    try {
        mailer.send({
            kind: 'way-notice', to: person.email, budget: 'notice',
            ...mailContent('way-notice', {label, way, link: `${cfg.publicUrl}/`}, cfg),
        });
    } catch (e) {
        console.error(`paceline-server: ${way} notice for ${person.id}: ${e?.code ?? e?.name ?? 'error'}`);
    }
}


// Sign in: the person with that account linked signs in on this browser (signInPerson), and when
// this browser is a new device of it, its address gets the notice (wayNotice); then /manage, or the
// invite page the flow started on (its `next`). No such person: the Sign in page with the
// no-account line. The address the way gives is never compared with anything.
function waySignIn(req, res, ctx, P, {key}, flow) {
    const person = P.byKey(ctx.store, key);
    const none = () => signInAnswer(res, ctx, 200, sevLine('neutral', 'info', t('way-no-account', {way: P.label})));
    if (person === null) {
        none();
        return;
    }
    const done = signInPerson(req, res, ctx, {pid: person.id, ...P.signIn(key), via: P.name});
    // a device this browser had already (signed in again) is no new device: no notice for it
    if (done.ok && done.fresh) {
        wayNotice(ctx, ctx.store.person(person.id), deviceLabel(req.headers['user-agent']), P.label);
    }
    answerSignIn(res, done, none, flow?.next ?? null);
}


// Why a registration with the way `P` cannot go on, as a register page line key, or null: that
// account is linked to an account already (sign in with it), or the verified address belongs to an
// account (web.mjs takeoverOf: confirmed once, or listed by an active or a trashed club; sign in by
// mail and add the way there). A person never confirmed that only pending clubs list (from Register
// by mail) does not block: Register takes its address over (registerWithWay), as Register by mail
// does.
function registerBlock(store, P, {key, email}) {
    if (P.byKey(store, key) !== null) {
        return 'way-register-linked';
    }
    return takeoverOf(store, email).taken ? 'way-address-taken' : null;
}


// Register: registration closed meanwhile, the closed page. An account already linked, or a
// verified address that has an account, gets the register page with the reason and nothing is
// kept. Any other address the way has verified waits 10 minutes for the register form
// (putRegistration, its token in the state cookie) and the browser goes to /register?<way>=1; an
// unverified one gets the plain form with the reason.
function wayRegister(req, res, ctx, P, {key, email, verified}) {
    if (!registrationOpen(ctx)) {
        html(res, 200, registerClosedPage());
        return;
    }
    const address = email === null ? null : mailAddress(email);
    if (!verified || !isAddress(address)) {
        registerAnswer(res, ctx, 200, {line: sevLine('err', 'alert', t(`register-${P.name}-unverified`))});
        return;
    }
    const block = registerBlock(ctx.store, P, {key, email: address});
    if (block !== null) {
        registerAnswer(res, ctx, 409, {line: sevLine('err', 'alert', t(block, {way: P.label}))});
        return;
    }
    const token = ctx.web.discordFlows.putRegistration({provider: P.name, key, email: address, now: ctx.now});
    setWayCookie(res, token);
    redirect(res, `/register?${P.name}=1`);
}


// Create account (from an invite page): an account linked to a person already signs that person
// in, as a sign-in does (waySignIn: the notice for a new device), "Your name" changes nothing. Else
// an address the way has not verified (or none) gets the invite page with the reason, and a verified
// one that has an account (any case) "This address has a Paceline account: sign in by mail and add
// <way> in your account" (409): nothing attaches by address. Else a new person: the flow's name, the
// verified address (confirmed), the way linked, one write; this browser signs in as it
// (signInPerson; no notice and no mail: the account is new) and goes back to the invite page, where
// Join is its own step. The invite page answers dead (404) when the invite went meanwhile.
function wayCreate(req, res, ctx, P, who, flow) {
    const {store, now} = ctx;
    const {key, email, verified} = who;
    if (P.byKey(store, key) !== null) {
        waySignIn(req, res, ctx, P, who, flow);
        return;
    }
    const tok = flow.next.slice('/i/'.length);
    const address = email === null ? null : mailAddress(email);
    if (!verified || !isAddress(address)) {
        answerInvite(req, res, ctx, 200, tok, {line: sevLine('err', 'alert', t(`register-${P.name}-unverified`))});
        return;
    }
    if (store.personByAddress(address) !== null) {
        answerInvite(req, res, ctx, 409, tok, {line: sevLine('err', 'alert', t('way-address-taken', {way: P.label}))});
        return;
    }
    const pid = freePid(store);
    const person = newPerson({id: pid, name: flow.name, email: address, now, confirmed: true});
    linkWay(person, P.field, {[P.key]: key}, now, {by: pid});
    store.createPerson(person);
    const done = signInPerson(req, res, ctx, {pid, ...P.signIn(key), via: P.name});
    answerSignIn(res, done, () => signInAnswer(res, ctx, 200), flow.next);
}


// Link (Your account's Add …): this browser must still be signed in as the flow's person (meOf: its
// own sign-in, whatever operator cookie it also holds), else 403 with the Sign in page and nothing
// linked (the operator cookie alone: "Not in the operator view."). The person is signed in, so
// whatever account comes back is linked to it (people.mjs linkWay), its address verified or not,
// and it replaces the one linked before; an account another person holds is refused ("This <way>
// account belongs to another Paceline account."). No device signs in; a link mails the person's
// address "<way> was added to your account" (best effort). 303 to the flow's page (/account) with
// the flash, kept for the person.
function wayLink(req, res, ctx, P, {key}, flow) {
    const me = meOf(req, ctx);
    if (me === null || me.pid !== flow.pid) {
        const op = me === null && principal(req, ctx)?.scope === 'operator';
        signInAnswer(res, ctx, 403, sevLine('err', 'alert', t(op ? 'op-not-here' : `${P.name}-link-gone`)));
        return;
    }
    const other = P.byKey(ctx.store, key);
    const taken = {kind: 'err', text: t('way-other-account', {way: P.label})};
    let flash = {kind: 'ok', text: t(`${P.name}-link-done`)};
    if (other !== null && other.id !== me.pid) {
        flash = taken;
    } else {
        try {
            ctx.store.changePerson(me.pid, p => {
                linkWay(p, P.field, {[P.key]: key}, ctx.now, {by: me.pid});
            });
            wayMail(ctx, ctx.store.person(me.pid), 'way-added', P.label);
        } catch (e) {
            if (!(e instanceof ClubError)) {
                throw e;
            }
            flash = e.code === `${P.name}-taken` ? taken : {kind: 'err', text: clubErrorText(e)};
        }
    }
    flashBack(res, ctx, me.pid, flow.back, flash);
}


// A way added to or removed from the account of `person` (`kind` 'way-added' or 'way-removed',
// `way` 'Discord' or 'Google'): the mail to its address, with the account page as its link and no
// token. Best effort: refused (over its 'other' budget, mail off) it is skipped, the person's log has
// the change anyway; a failure logs the person id only. Also Remove on /account (account.mjs).
export function wayMail(ctx, person, kind, way) {
    const {cfg, mailer} = ctx;
    if (mailer === null || !cfg.publicUrl || !person) {
        return;
    }
    try {
        mailer.send({kind, to: person.email, budget: 'other', ...mailContent(kind, {way, link: `${cfg.publicUrl}/account`}, cfg)});
    } catch (e) {
        console.error(`paceline-server: ${kind} mail for ${person.id}: ${e?.code ?? e?.name ?? 'error'}`);
    }
}


// 303 to `path` with the flash kept for the person `pid` (Your account takes its flash by person);
// without a person to keep it for, the start page.
function flashBack(res, ctx, pid, path, flash) {
    if (pid === null || pid === undefined || typeof path !== 'string') {
        redirect(res, '/');
        return;
    }
    redirectWithFlash(res, ctx, pid, path, flash);
}


// A return without a code (the captain pressed Cancel on the provider's screen,
// `error=access_denied`): no outage, so no log line; the page the flow came from with a neutral line
// (Sign in, or the register form while registration is open, the invite page), or for a link Your
// account with a flash. Nothing is asked or stored; the flow is used up all the same.
function wayCancelled(req, res, ctx, P, flow) {
    const line = sevLine('neutral', 'info', t(`${P.name}-cancelled`));
    if (flow.purpose === 'link') {
        flashBack(res, ctx, meOf(req, ctx)?.pid ?? null, flow.back, {kind: 'err', text: t(`${P.name}-link-cancelled`)});
    } else if (flow.purpose === 'register') {
        if (registrationOpen(ctx)) {
            registerAnswer(res, ctx, 200, {line});
        } else {
            html(res, 200, registerClosedPage());
        }
    } else if (flow.purpose === 'create') {
        answerInvite(req, res, ctx, 200, flow.next.slice('/i/'.length), {line});
    } else {
        signInAnswer(res, ctx, 200, line);
    }
}


// What the return of each purpose does with the provider's answer.
const RETURNS = {signin: waySignIn, register: wayRegister, create: wayCreate, link: wayLink};


// GET /<way>/back?code&state: the way's per-client limiter first (every return counts); then the
// state must be this browser's (the cookie) and a live flow's to this way, else 400 with the Sign in
// page, nothing asked and nothing stored; the cookie goes either way. A return without a code is a
// cancel (wayCancelled). Then the provider's answer for the code (an error or a refusal there:
// "<way> did not answer"), and the flow's purpose decides. A link preview or a forged return never
// has the cookie, so it signs in nobody.
async function wayBack(req, res, ctx, P, query) {
    const {web, cfg, now} = ctx;
    clearWayCookie(res);
    if (!web[P.backs].allow(clientIp(req, cfg.trustedProxyHops), now)) {
        signInAnswer(res, ctx, 429, sevLine('err', 'alert', t(`${P.name}-too-many`)));
        return;
    }
    const state = query.get('state');
    const cookie = parseCookies(req.headers.cookie).get(DC_COOKIE);
    const flow = state !== null && cookie === state ? web.discordFlows.take(state, now) : null;
    const done = flow === null || flow.provider !== P.name ? undefined : RETURNS[flow.purpose];
    if (done === undefined) {
        signInAnswer(res, ctx, 400, sevLine('err', 'alert', t(`${P.name}-dead`)));
        return;
    }
    const code = query.get('code');
    if (!code) {
        wayCancelled(req, res, ctx, P, flow);
        return;
    }
    let who;
    try {
        who = await P.client(ctx).identify(code);
    } catch (e) {
        if (!(e instanceof P.Error)) {
            throw e;
        }
        console.warn(`paceline-server: ${P.name}: ${e.message}`);
        signInAnswer(res, ctx, 502, sevLine('err', 'alert', t(`${P.name}-no-answer`)));
        return;
    }
    done(req, res, ctx, P, {key: who[P.key], email: who.email, verified: who.verified}, flow);
}


// ---- Register with a way: POST /register (web.mjs) with a live registration ----

// POST /register with a live registration `reg` ({token, provider, key, email}): the address is the
// one the way has verified, whatever the form typed. The checks of the form (newClubRefusal: name,
// "Your name", time zone, riders, a taken name), then whether that account or that address has an
// account meanwhile (registerBlock), the clubs the client address `ip` started today and the
// server's room: each told on the form, not neutrally, since the address is the captain's own and
// the count the client's. Then the person (its address confirmed, the way linked) and the club
// (active, the person its Club person and starter) are stored in one write: a new person, or the
// person of that address never confirmed (C2: its pending clubs go in the same write, and it takes
// the name typed now). This browser signs in as the person (signInPerson; no notice), the address
// gets the welcome mail (budget 'new'), the registration is used up and the browser goes to
// /manage.
export function registerWithWay(req, res, ctx, form, reg, ip) {
    const {store, cfg, mailer, now, web} = ctx;
    const P = PROVIDERS[reg.provider];
    const typed = typedOf(form);
    const name = checkClubName(store, typed.name);
    const own = () => {
        const key = registerBlock(store, P, reg);
        return key === null ? null : {status: 409, key, vars: {way: P.label}};
    };
    const refused = newClubRefusal(ctx, typed, name, {ip, address: false, own});
    if (refused !== null) {
        answerRefusal(res, ctx, refused, {...typed, reg});
        return;
    }
    const at = iso(now);
    // a person of this address now is one Register may take over (registerBlock refused any other)
    const {known, stale} = takeoverOf(store, reg.email);
    const pid = known?.id ?? freePid(store);
    const club = newClub({id: randomId(10), name: name.name, tz: typed.tz, now, startedBy: pid});
    club.status = 'active';
    club.confirmedAt = at;
    addMember(club, pid, {role: 'club'}, now);
    if (known !== null) {
        store.changeTogether({pid, club, dropPending: stale}, ({person}) => {
            person.name = cleanName(typed.person, 1, PERSON_NAME_MAX);
            person.confirmedAt = at;
            linkWay(person, P.field, {[P.key]: reg.key}, now, {by: pid});
        });
    } else {
        const person = newPerson({id: pid, name: typed.person, email: reg.email, now, confirmed: true});
        linkWay(person, P.field, {[P.key]: reg.key}, now, {by: pid});
        store.changeTogether({person, club}, () => {});
    }
    web.newClubs.add(ip, now);
    web.discordFlows.dropRegistration(reg.token);
    clearWayCookie(res);
    const done = signInPerson(req, res, ctx, {pid, ...P.signIn(reg.key), via: P.name});
    const to = store.person(pid)?.email ?? reg.email;
    try {
        mailer.send({
            kind: 'welcome', to, budget: 'new',
            ...mailContent('welcome', {club: club.name, way: P.label, link: `${cfg.publicUrl}/signin`}, cfg),
        });
    } catch (e) {
        console.error(`paceline-server: welcome for ${club.id}: ${e?.code ?? e?.name ?? 'error'}`);
    }
    answerSignIn(res, done, () => signInAnswer(res, ctx, 200));
}


// ---- the routes ----

// POST /<way>/start and GET /<way>/back for each way; false when the path is none of them, or its
// way is off (the server answers 404). `method` has HEAD as GET. ctx: as handleWeb's, with
// `discord` and `google` (null: off).
export async function handleWays(req, res, ctx, p, method) {
    const m = /^\/(google|discord)\/(start|back)$/.exec(p);
    const P = m ? PROVIDERS[m[1]] : null;
    if (P === null || P.client(ctx) === null) {
        return false;
    }
    if (m[2] === 'start') {
        if (method === 'POST') {
            await wayStart(req, res, ctx, P);
        } else {
            methodNotAllowed(res, 'POST');
        }
    } else if (method === 'GET') {
        await wayBack(req, res, ctx, P, new URL(req.url, 'http://localhost').searchParams);
    } else {
        methodNotAllowed(res, 'GET');
    }
    return true;
}
