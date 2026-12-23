// The ways in beside the mail (captain accounts spec "Signing in"; register-simple "With Google or
// Discord"): Discord (discord.mjs) and Google (google.mjs), each off unless configured (ctx.discord,
// ctx.google). Both run the same routes, POST /<way>/start and GET /<way>/back, with two purposes:
// Continue (the person that account is linked to signs in; anyone else gets Create account,
// /signin/new: the question first, then New account with the name and verified address the way
// suggested, or I have an account with the account's address only) and Link (Add Discord / Add
// Google in Your account). The purposes of before (signin, register, create) are read as continue.
// One flow store and one state cookie serve both (discord.mjs makeDiscordFlows, __Host-pl_dc): the
// flow keeps the way it went to, and a return on the other way's route is no return. Each way counts
// its starts and returns per client apart (20 an hour each). No account ever attaches itself by an
// address the way gives: Continue finds the account by the way's own id only; Create account makes
// the account with the way added only for the verified address kept as it is when that address has
// no account; any other address (changed, unverified, or one that has an account), and every address
// typed on I have an account, gets the one sign-in mail first (web.mjs askMail, the way carried in the
// request's `create`; I have an account never makes an account). A way is added to an account
// that exists only on both proofs: the mail's link or code for the account's address, used in the
// browser that went to the way (web.mjs signInRequest, addWay); Link links whatever comes back to the
// signed-in person (addWay too).
// What a way reports is kept only as the person leaves it on Create account. A page with a way's
// button answers through waysHtml, whose CSP form-action allows that way's host (the 303 of the start
// goes on there). The server log names person and club ids only: never a code, a state, a token, an
// address, a name the way reported, a Discord id or a Google sub.
import {readBody, BODY_MS, send, sameOrigin, parseForm, parseCookies, html, SEC_HEADERS} from './http.mjs';
import {esc, t} from './pages.mjs';
import {flashBlock, hidden, publicPage, sevLine} from './ui.mjs';
import {ic} from './icons.mjs';
import {clientIp} from './limits.mjs';
import {isAddress} from './mail.mjs';
import {mailContent} from './mail-content.mjs';
import {cleanName} from './ids.mjs';
import {ClubError} from './club.mjs';
import {deviceLabel} from './devices.mjs';
import {redirectWithFlash} from './flash.mjs';
import {clubErrorText} from './manage-frame.mjs';
import {linkWay, suggestedName, PERSON_NAME_MAX} from './people.mjs';
import {DC_COOKIE, DiscordError, FLOW_MS, PURPOSES} from './discord.mjs';
import {GoogleError} from './google.mjs';
// cycles (web.mjs and invite.mjs import this module): each only calls the other's functions, never
// at load
import {
    meOf, principal, signInPerson, signInAnswer, answerSignIn, noLonger, inviteNext, mailAddress, makeAccount, askMail,
    putCookie, redirect, refuseCrossSite, methodNotAllowed, COOKIE_ATTRS, FORM_BYTES, takeoverOf,
} from './web.mjs';
import {answerInvite, inviteByToken} from './invite.mjs';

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


// Google's standard colour "G" (the gradient "super G" its branding guidelines ask for), taken from
// Google's download bundle (developers.google.com/identity/branding-guidelines, signin-assets.zip,
// "Theme=Light, Show text=No, Shape=Square, Platform=Android+Web.svg", 8 Dec 2026): the 20 x 20 logo
// inside that 40 x 40 button, its elements and coordinates unchanged, the viewBox cut to the logo.
// Changed for the CSP (style-src 'self' allows no style attribute): the mask's style mask-type:alpha
// and the conic gradient's inline style are rules in app.css (.btn.gbtn .g mask, .g-conic); Figma's
// data-figma-* attributes (export metadata, nothing drawn) are left out. Rendered in Chrome it is
// the bundle's logo to within 1/255 per channel.
export const GOOGLE_G = '<svg class="g" viewBox="10 10 20 20" width="20" height="20" fill="none" aria-hidden="true" focusable="false">'
    + '<mask id="mask0_1298_12516" maskUnits="userSpaceOnUse" x="10" y="10" width="20" height="20"><path d="M29.3987 18.1814H19.9849V22.0445H25.3598C25.1286 23.294 24.4294 24.3596 23.3676 25.0712C22.4746 25.6716 21.3266 26.0211 19.9849 26.0211C17.3864 26.0211 15.1823 24.2666 14.3947 21.9004C14.1952 21.2989 14.0853 20.6599 14.0853 19.9983C14.0853 19.3367 14.1952 18.6966 14.3947 18.0962C15.1823 15.7311 17.3864 13.9755 19.9849 13.9755C21.4524 13.9755 22.767 14.4816 23.8039 15.4713L26.6653 12.6057C24.936 10.9908 22.6786 10 19.9849 10C16.0832 10 12.705 12.2414 11.0618 15.5076C10.383 16.8592 10 18.3834 10 19.9994C10 21.6155 10.383 23.1396 11.0618 24.4913C12.705 27.7597 16.0832 30 19.9849 30C22.6797 30 24.9485 29.1137 26.6018 27.5861C28.4887 25.8452 29.5732 23.2702 29.5732 20.2275C29.5732 19.5182 29.5131 18.835 29.3987 18.1825V18.1814Z" fill="#E94FFF"/></mask>'
    + '<g mask="url(#mask0_1298_12516)">'
    + '<g filter="url(#filter0_f_1298_12516)"><g clip-path="url(#paint0_angular_1298_12516_clip_path)"><g transform="matrix(0.00804129 -0.00805186 0.00804128 0.00805186 19.6819 19.7927)"><foreignObject x="-2105.64" y="-2105.64" width="4211.29" height="4211.29"><div xmlns="http://www.w3.org/1999/xhtml" class="g-conic"></div></foreignObject></g></g><path d="M7.25922 19.7927C7.25922 12.6759 13.0209 6.90668 20.1283 6.90668C27.2357 6.90668 32.9973 12.6759 32.9973 19.7927C32.9973 26.9094 27.2357 32.6786 20.1283 32.6786C13.0209 32.6786 7.25921 26.9094 7.25922 19.7927Z"/></g>'
    + '<g filter="url(#filter1_f_1298_12516)"><ellipse cx="20.0496" cy="20.2413" rx="5.39634" ry="2.83537" transform="rotate(24.4473 20.0496 20.2413)" fill="#3186FF"/></g>'
    + '<g filter="url(#filter2_f_1298_12516)"><ellipse cx="33.3538" cy="18.2155" rx="7.43918" ry="3.09357" fill="#3186FF"/></g>'
    + '<g filter="url(#filter3_f_1298_12516)"><ellipse cx="25.2744" cy="16.2195" rx="7.40854" ry="2.37805" fill="#FF4641"/></g>'
    + '<g filter="url(#filter4_f_1298_12516)"><ellipse cx="29.5427" cy="12.9268" rx="7.40854" ry="2.37805" fill="#FF5B8B"/></g>'
    + '<g filter="url(#filter5_f_1298_12516)"><ellipse cx="24.4817" cy="19.878" rx="8.5061" ry="3.10976" fill="#3186FF"/></g>'
    + '<g filter="url(#filter6_f_1298_12516)"><ellipse cx="25.1842" cy="14.0197" rx="4.53882" ry="2.37805" transform="rotate(-28.6599 25.1842 14.0197)" fill="#FF4641"/></g></g>'
    + '<defs>'
    + '<filter id="filter0_f_1298_12516" x="5.25922" y="4.90668" width="29.7381" height="29.772" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<clipPath id="paint0_angular_1298_12516_clip_path"><path d="M7.25922 19.7927C7.25922 12.6759 13.0209 6.90668 20.1283 6.90668C27.2357 6.90668 32.9973 12.6759 32.9973 19.7927C32.9973 26.9094 27.2357 32.6786 20.1283 32.6786C13.0209 32.6786 7.25921 26.9094 7.25922 19.7927Z"/></clipPath>'
    + '<filter id="filter1_f_1298_12516" x="12.9977" y="14.828" width="14.1038" height="10.8265" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<filter id="filter2_f_1298_12516" x="23.9146" y="13.1219" width="18.8784" height="10.1871" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<filter id="filter3_f_1298_12516" x="15.8659" y="11.8415" width="18.8171" height="8.7561" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<filter id="filter4_f_1298_12516" x="20.1341" y="8.54878" width="18.8171" height="8.7561" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<filter id="filter5_f_1298_12516" x="13.9756" y="14.7683" width="21.0122" height="10.2195" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter>'
    + '<filter id="filter6_f_1298_12516" x="19.0404" y="9.00419" width="12.2878" height="10.0309" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur stdDeviation="1" result="effect1_foregroundBlur_1298_12516"/></filter></defs>'
    + '</svg>';

// Discord's logo (the "Clyde" mark) for Continue with Discord: the path from Simple Icons
// (simple-icons 16.40.0, icons/discord.svg, CC0-1.0), drawn in currentColor, i.e. white on Discord's
// blurple (.btn.dbtn in app.css).
export const DISCORD_LOGO = '<svg class="d" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">'
    + '<path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"/></svg>';

// The Continue with … buttons for every way that is on, Google first: each a POST /<way>/start with
// the purpose continue and `fields` (an invite page's `invite`). Google's in Google's own look (its
// branding guidelines: the "G", white or dark, its grey stroke; .btn.gbtn in app.css), Discord's
// in Discord's (its logo in white on blurple; .btn.dbtn). '' when none is on.
export function wayButtons(ctx, fields = {}) {
    const look = {google: ['gbtn', GOOGLE_G], discord: ['dbtn', DISCORD_LOGO]};
    return waysOn(ctx).map(P => `
    <form method="post" action="/${P.name}/start">${hidden({purpose: 'continue', ...fields})}<button class="btn ${look[P.name][0]} block" type="submit">${look[P.name][1]}<span>${esc(t(`continue-${P.name}`))}</span></button></form>`).join('');
}


// Create account, for someone back from a way that no account holds yet (GET and POST /signin/new):
// someone new, or someone adding the way to their account. The question, New account (?as=new) and
// I have an account (?as=have).
export const WAY_ACCOUNT = '/signin/new';


// The state cookie of a flow (and the key of a waiting registration): 10 minutes, as the flow.
function setWayCookie(res, value) {
    putCookie(res, DC_COOKIE, `${DC_COOKIE}=${value}; ${COOKIE_ATTRS}; Max-Age=${FLOW_MS / 1000}`);
}

export function clearWayCookie(res) {
    putCookie(res, DC_COOKIE, `${DC_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`);
}


// This browser's live registration (its token in the state cookie): {token, provider, key, email,
// name, next}, or null (none, expired, or its way is off now).
export function liveRegistration(req, ctx) {
    const token = parseCookies(req.headers.cookie).get(DC_COOKIE);
    const reg = typeof token === 'string' ? ctx.web.discordFlows.getRegistration(token, ctx.now) : null;
    return reg === null || PROVIDERS[reg.provider]?.client(ctx) == null ? null : {token, ...reg};
}


// ---- the start ----

// The purposes of before, from pages left open at the deploy (register-simple Ruling 7): Sign in,
// Register with … and the invite page's Create account with … are a continue now.
const OLD_PURPOSES = new Set(['signin', 'register', 'create']);


// POST /<way>/start (purpose): a new flow to that way, its state in the cookie, and 303 to the
// provider. Every start counts for the client (the way's own limiter); over it "Too many tries" and
// no flow, on the invite page when the start came from a live invite (its hidden `invite`), else on
// the Sign in page. The purposes of before (OLD_PURPOSES) are read as continue; any other purpose
// that is none of PURPOSES gets the Sign in page with the expired line, 400. A link (Your account's
// Add Discord / Add Google) is for the person this browser itself is signed in as (meOf: an operator
// cookie beside it changes nothing); the operator cookie alone gets 403, a browser without a sign-in
// is signed out (noLonger); the flow keeps the person and comes back to /account. A continue from
// an invite page (its hidden `invite`) keeps the invite page as where it goes back to (inviteNext).
async function wayStart(req, res, ctx, P) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const asked = String(form.get('purpose') ?? '');
    const purpose = OLD_PURPOSES.has(asked) ? 'continue' : asked;
    if (!ctx.web[P.starts].allow(clientIp(req, ctx.cfg.trustedProxyHops), ctx.now)) {
        const line = sevLine('err', 'alert', t(`${P.name}-too-many`));
        const invite = purpose === 'continue' ? form.get('invite') : null;
        if (inviteByToken(ctx.store, invite, ctx.now) !== null) {
            answerInvite(req, res, ctx, 429, invite, {line});
        } else {
            signInAnswer(res, ctx, 429, line);
        }
        return;
    }
    if (!PURPOSES.has(purpose)) {
        signInAnswer(res, ctx, 400, sevLine('err', 'alert', t(`${P.name}-dead`)));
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
    const next = purpose === 'continue' ? inviteNext(form.get('invite')) : null;
    const state = ctx.web.discordFlows.start({provider: P.name, purpose, pid, back, next, now: ctx.now});
    setWayCookie(res, state);
    redirect(res, P.client(ctx).authorizeUrl(state));
}


// ---- the returns, by purpose: each gets the way `P`, the provider's answer `who` ({key: the
// account's id there, email, verified, name}) and the flow ----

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


// Continue: the person with that account linked signs in on this browser (signInPerson), whatever
// the way reports now, and when this browser is a new device of it, its address gets the notice
// (wayNotice); then /manage, or the invite page the flow started on (its `next`). Anyone else gets
// the Create account page: the registration (10 minutes, in memory) keeps the way's account, the
// address it verified (mailAddress; null when it gave none, an unverified one, or one that is no
// address: isAddress) and the name it reported (suggestedName), its token in the state cookie, and
// the browser goes to /signin/new. Nothing is stored, and the address the way gives is never
// compared with anything here.
function wayContinue(req, res, ctx, P, who, flow) {
    const person = P.byKey(ctx.store, who.key);
    if (person !== null) {
        const done = signInPerson(req, res, ctx, {pid: person.id, ...P.signIn(who.key), via: P.name});
        // a device this browser had already (signed in again) is no new device: no notice for it
        if (done.ok && done.fresh) {
            wayNotice(ctx, ctx.store.person(person.id), deviceLabel(req.headers['user-agent']), P.label);
        }
        answerSignIn(res, done, () => signInAnswer(res, ctx, 400, sevLine('err', 'alert', t(`${P.name}-dead`))), flow.next ?? null);
        return;
    }
    const address = who.email === null ? '' : mailAddress(who.email);
    const token = ctx.web.discordFlows.putRegistration({
        provider: P.name, key: who.key, email: who.verified && isAddress(address) ? address : null,
        name: suggestedName(who.name), next: flow.next ?? null, now: ctx.now,
    });
    setWayCookie(res, token);
    redirect(res, WAY_ACCOUNT);
}


// Link (Your account's Add …): this browser must still be signed in as the flow's person (meOf: its
// own sign-in, whatever operator cookie it also holds), else 403 with the Sign in page and nothing
// linked (the operator cookie alone: "Not in the operator view."). The person is signed in, so
// whatever account comes back is linked to it (addWay), its address verified or not, and it replaces
// the one linked before. No device signs in. 303 to the flow's page (/account) with addWay's flash,
// kept for the person.
function wayLink(req, res, ctx, P, {key}, flow) {
    const me = meOf(req, ctx);
    if (me === null || me.pid !== flow.pid) {
        const op = me === null && principal(req, ctx)?.scope === 'operator';
        signInAnswer(res, ctx, 403, sevLine('err', 'alert', t(op ? 'op-not-here' : `${P.name}-link-gone`)));
        return;
    }
    flashBack(res, ctx, me.pid, flow.back, addWay(ctx, me.pid, P, key));
}


// Adds the way `P` (its account `key`) to the stored person `pid`: Link above, and a sign-in mail's
// link or code from Create account used in the browser that went to the way (web.mjs signInRequest,
// which checks both proofs first). An account another person holds is never moved: nothing written or
// mailed, flash "This <way> account belongs to another Paceline account." (also when the store finds
// it in the write). Else one write (people.mjs linkWay, logged by `pid`; it replaces a link of that
// way already there, which only Link's page from before can reach), then the "<way> was added to
// your account" mail (best effort). Another store refusal: its text. Any other throw passes through.
// The flash: {kind: 'ok' | 'err', text}.
export function addWay(ctx, pid, P, key) {
    const other = P.byKey(ctx.store, key);
    const taken = {kind: 'err', text: t('way-other-account', {way: P.label})};
    if (other !== null && other.id !== pid) {
        return taken;
    }
    try {
        ctx.store.changePerson(pid, p => {
            linkWay(p, P.field, {[P.key]: key}, ctx.now, {by: pid});
        });
        wayMail(ctx, ctx.store.person(pid), 'way-added', P.label);
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        return e.code === `${P.name}-taken` ? taken : {kind: 'err', text: clubErrorText(e)};
    }
    return {kind: 'ok', text: t(`${P.name}-link-done`)};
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
// (the invite page of its `next`, else Sign in), or for a link Your account with a flash. Nothing is
// asked or stored; the flow is used up all the same.
function wayCancelled(req, res, ctx, P, flow) {
    const line = sevLine('neutral', 'info', t(`${P.name}-cancelled`));
    const invite = typeof flow.next === 'string' && flow.next.startsWith('/i/') ? flow.next.slice('/i/'.length) : null;
    if (flow.purpose === 'link') {
        flashBack(res, ctx, meOf(req, ctx)?.pid ?? null, flow.back, {kind: 'err', text: t(`${P.name}-link-cancelled`)});
    } else if (invite !== null) {
        answerInvite(req, res, ctx, 200, invite, {line});
    } else {
        signInAnswer(res, ctx, 200, line);
    }
}


// What the return of each purpose does with the provider's answer.
const RETURNS = {continue: wayContinue, link: wayLink};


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
    done(req, res, ctx, P, {key: who[P.key], email: who.email, verified: who.verified, name: who.name ?? null}, flow);
}


// ---- Create account: /signin/new ----

// A card with `heading` as the page's h1, then `inner` (HTML).
const card = (heading, inner) => `<section class="card">
    <h1>${esc(heading)}</h1>
    ${inner}
  </section>`;


// The question first (GET /signin/new without ?as=new or ?as=have): "Continue with <way>", the line
// that this way's account is not added to an account yet, then the two choices as equal buttons, new
// first (?as=new, ?as=have), and the hint that an account made by mail counts. Nothing the way
// reported, no form: the plain CSP.
function wayChoicePage(reg) {
    const P = PROVIDERS[reg.provider];
    const way = P.label;
    return publicPage(card(t(`continue-${P.name}`), `${sevLine('neutral', 'info', t('way-choice-intro', {way}))}
    <a class="btn primary block" href="${WAY_ACCOUNT}?as=new">${ic('plus')}${esc(t('way-choice-new'))}</a>
    <a class="btn primary block" href="${WAY_ACCOUNT}?as=have">${ic('link')}${esc(t('way-choice-have', {way}))}</a>
    <p class="hint">${esc(t('way-choice-hint', {way}))}</p>`));
}

// The way back from either choice to the question.
const backToChoice = () => `<a class="uplink" href="${WAY_ACCOUNT}">${ic('left')}${esc(t('way-choice-back'))}</a>`;


// The Create account page of the registration `reg` (I am new to Paceline, ?as=new): what the way
// suggested ("Keep them or change them"), or when it gave no verified address the line that the
// address gets a code; "Your name" and "E-mail address" prefilled (`name` and `email`: the
// registration's, or as typed before a refusal, `error` above them), the privacy link, Create
// account; the way back to the question. No way button: the plain CSP.
function createAccountPage(reg, {name = reg.name, email = reg.email ?? '', error = null} = {}) {
    const way = PROVIDERS[reg.provider].label;
    const top = error ? `${flashBlock({kind: 'err', text: error})}
    ` : '';
    const intro = reg.email === null ? sevLine('neutral', 'info', t('create-way-unverified', {way})) : `<p>${esc(t('create-way-intro', {way}))}</p>`;
    return publicPage(card(t('create-heading'), `${top}${intro}
    <form class="stack" method="post" action="${WAY_ACCOUNT}">
      <label class="field">${esc(t('register-person-label'))} <span class="hint">${esc(t('register-person-hint'))}</span><input type="text" name="name" value="${esc(name)}" maxlength="${PERSON_NAME_MAX}" required autocomplete="name"></label>
      <label class="field">${esc(t('register-email-label'))} <span class="hint">${esc(t('create-email-hint', {way}))}</span><input type="email" name="email" value="${esc(email)}" maxlength="254" required autocomplete="email"></label>
      <a class="uplink" href="/privacy">${ic('info')}${esc(t('register-privacy'))}</a>
      <button class="btn primary block" type="submit">${ic('plus')}${esc(t('create-button'))}</button>
    </form>
    ${backToChoice()}`));
}


// The address form of I have an account (?as=have): "Add <way> to your account", what the mail does,
// the one field (`email`: empty, or as typed before a refusal, `error` above it; never the address
// the way reported), Continue; the way back to the question. No way button: the plain CSP.
function haveAccountPage(reg, {email = '', error = null} = {}) {
    const way = PROVIDERS[reg.provider].label;
    const top = error ? `${flashBlock({kind: 'err', text: error})}
    ` : '';
    return publicPage(card(t('way-have-heading', {way}), `${top}<p>${esc(t('way-have-intro', {way}))}</p>
    <form class="stack" method="post" action="${WAY_ACCOUNT}">${hidden({as: 'have'})}
      <label class="field">${esc(t('signin-label'))}<input type="email" name="email" value="${esc(email)}" maxlength="254" required autocomplete="email"></label>
      <button class="btn primary block" type="submit">${ic('mail')}${esc(t('signin-button'))}</button>
    </form>
    ${backToChoice()}`));
}


// POST /signin/new: Create account of this browser's registration. Same origin; the registration
// must be live (liveRegistration: 10 minutes from the return, used once), else 400 "This page has
// expired. Start again." on the Sign in page and the state cookie goes (sent twice, the back button,
// too late). With `as` have (I have an account) the fields read are `as` and `email` only: an
// address, else the address form again (400) with the reason and what was typed, the registration
// kept; then, whatever the address, the registration is used up and askMail answers (within the
// client's web.lost limit), its request carrying `create` {way, key}, the way and key the
// registration's. Nothing is looked up by the address before that answer, also when it is the one
// the way verified: the answer is the same for every address (mailSignIn picks the mail's text after
// it). Any other `as`, or none (a form from before), is New account (name, email): "Your name" 1 to
// 60 characters and an address, else the New account page again (400) with the reason and what was
// typed. Then:
// - the verified address kept as it is (register-simple Ruling 4: mailAddress, case ignored) when it
//   has no account (takeoverOf): the account is made confirmed with the way added (makeAccount, as
//   typed; that way's account linked to someone meanwhile, 409 "This <way> account belongs to another
//   Paceline account."), the registration is used up and this browser signs in with the way (no
//   notice: no device of the person existed), then `next` or /manage;
// - any other address (changed, none was verified, or the kept one when it has an account): the
//   registration is used up and the address gets the one sign-in mail (askMail, within the client's
//   web.lost limit), its request carrying `create` {name, way, key}. The answer is the same for every
//   address, the kept one with an account included (no 409 tells it): the same lines give it. The code
//   or link makes the account, or signs in the account the address has and adds the way to it, the
//   way only in this browser (web.mjs signInRequest).
// A store refusal logs the person id and its code only, ends the registration and answers the
// expired page; a failed write (an internal error) leaves the registration, so the page still works.
async function createAccount(req, res, ctx) {
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const {store, web, cfg, now} = ctx;
    const dead = () => {
        clearWayCookie(res);
        signInAnswer(res, ctx, 400, sevLine('err', 'alert', t('create-dead')));
    };
    const reg = liveRegistration(req, ctx);
    if (reg === null) {
        dead();
        return;
    }
    const P = PROVIDERS[reg.provider];
    const typedEmail = String(form.get('email') ?? '');
    // the code by mail: the one answer for every address that does not make the account here
    const byMail = (email, create) => {
        const allowed = web.lost.allow(clientIp(req, cfg.trustedProxyHops), now);
        web.discordFlows.dropRegistration(reg.token);
        clearWayCookie(res);
        askMail(req, res, ctx, allowed ? email : null, {next: reg.next, create});
    };
    if (form.get('as') === 'have') {
        const email = mailAddress(typedEmail);
        if (!isAddress(email)) {
            html(res, 400, haveAccountPage(reg, {email: typedEmail, error: t('register-email-bad')}));
            return;
        }
        byMail(email, {way: P.name, key: reg.key});
        return;
    }
    const typedName = String(form.get('name') ?? '');
    const again = (status, error) => html(res, status, createAccountPage(reg, {name: typedName, email: typedEmail, error}));
    const name = cleanName(typedName, 1, PERSON_NAME_MAX);
    if (name === null) {
        again(400, t('register-person-bad', {max: PERSON_NAME_MAX}));
        return;
    }
    const email = mailAddress(typedEmail);
    if (!isAddress(email)) {
        again(400, t('register-email-bad'));
        return;
    }
    const newAccount = () => byMail(email, {name, way: P.name, key: reg.key});
    const kept = reg.email !== null && email.toLowerCase() === reg.email.toLowerCase();
    if (!kept || takeoverOf(store, email).taken) {
        newAccount();
        return;
    }
    let made;
    try {
        made = makeAccount(store, {name, email, way: P.name, key: reg.key, now});
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        if (e.code === `${P.name}-taken`) {
            again(409, t('way-other-account', {way: P.label}));
            return;
        }
        // the store refused it (too big, an address taken meanwhile): the registration ends with its
        // cookie, so the page sent again gets the expired page as well
        console.warn(`paceline-server: account for ${e.pid} not stored: ${e.code}`);
        web.discordFlows.dropRegistration(reg.token);
        dead();
        return;
    }
    // a guard only: takeoverOf above sent an address that has an account to the mail, and nothing runs
    // in between (makeAccount checks it again and answers made: false)
    if (!made.made) {
        newAccount();
        return;
    }
    web.discordFlows.dropRegistration(reg.token);
    clearWayCookie(res);
    const done = signInPerson(req, res, ctx, {pid: made.pid, ...P.signIn(reg.key), via: P.name});
    answerSignIn(res, done, dead, reg.next);
}


// ---- the routes ----

// POST /<way>/start and GET /<way>/back for each way that is on, and /signin/new (Create account:
// POST createAccount; GET, for this browser's live registration, one of three pages by the query's
// `as`: new, the New account form (createAccountPage); have, the address form of I have an account
// (haveAccountPage); anything else or none, the question between the two (wayChoicePage); without a
// live registration 303 /signin. A GET shows only: it neither uses the registration up nor stores
// anything); false for any other path, or a way that is off (the server answers 404). `method` has
// HEAD as GET. ctx: as handleWeb's, with `discord` and `google` (null: off).
export async function handleWays(req, res, ctx, p, method) {
    if (p === WAY_ACCOUNT) {
        if (method === 'POST') {
            await createAccount(req, res, ctx);
        } else if (method === 'GET') {
            const reg = liveRegistration(req, ctx);
            const as = new URL(req.url, 'http://localhost').searchParams.get('as');
            if (reg === null) {
                redirect(res, '/signin');
            } else if (as === 'new') {
                html(res, 200, createAccountPage(reg));
            } else if (as === 'have') {
                html(res, 200, haveAccountPage(reg));
            } else {
                html(res, 200, wayChoicePage(reg));
            }
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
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
