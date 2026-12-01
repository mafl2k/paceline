// Your account, /account (captain accounts spec "Your account"): the signed-in person's own page,
// the same from every club. Its name (Save name), its masked address with Change e-mail (first the
// current address confirms, then the new one: web.mjs confirmByMail and /t/), the ways in (mail,
// always; while Google or Discord is on, "Google: added on <day>" with Remove, or Add Google, and
// the same for Discord: /<way>/start with purpose link, which comes back here, ways-web.mjs), its devices (End, End all other devices, Log out
// everywhere), its clubs with its role there and Leave, the account's activity (its own log, the
// newest 6, the rest folded) and Delete account (confirmed by mail; /t/ in web.mjs).
// Only this browser's own sign-in counts (web.mjs meOf), never the operator cookie: a GET without one
// goes to /signin, a POST gets 403 with the signed-out page. Every POST is same origin and answers
// 303 /account with a flash kept for the person (flash.mjs, keyed by its pid), or a refusal on the
// page. A club always keeps a Club person: Leave and Delete account of the last one are refused
// ("Give the Club role to someone first, or delete the club"), checked in the same change that would
// remove it. A public page: no script (publicPage), every value through esc(). Nothing here logs an
// address or a token.
// New club, /new-club (spec "Creating an account"): a signed-in person starts another club with
// name, time zone and the riders box, no address and no mail. Register's checks (web.mjs
// newClubRefusal: the registration switch, the fields, 3 new clubs a day per client, the server's
// room) and the person's own (at most MAX_STARTED clubs it started still active or pending, at most
// MAX_CLUBS_PER_PERSON clubs); the club starts at once, active, the person its Club person and
// starter, and this browser works in it. Linked from the start page's picker and no-club page and
// from Your clubs here.
import {readBody, BODY_MS, html, parseForm, parseCookies, sameOrigin} from './http.mjs';
import {esc, t, maskAddress} from './pages.mjs';
import {publicPage, flashBlock, postForm, backBar, th, moreFold, signedOutPage} from './ui.mjs';
import {ic} from './icons.mjs';
import {
    meOf, clubChoice, clearSignIn, clearAtCookie, confirmByMail, mailAddress, redirect, refuseCrossSite,
    methodNotAllowed, renewSignIn, FORM_BYTES, AT_COOKIE, newClubRefusal, newClubLink, registrationOpen,
    registerClosedPage, noRoomPage, checkClubName, zoneSelect, setAtCookie,
} from './web.mjs';
import {redirectWithFlash, takeFlash} from './flash.mjs';
import {PROVIDERS, wayMail, waysHtml, waysOn} from './ways-web.mjs';
import {devicesOf, endAllDevices, endDevice, endOtherDevices} from './devices.mjs';
import {renamePerson, unlinkWay, PERSON_NAME_MAX} from './people.mjs';
import {isLastClub, removeMember, roleLabel, dropDeleteLinks, dropInvitesBy, addMember, MAX_STARTED, MAX_CLUBS_PER_PERSON} from './members.mjs';
import {ClubError, addLog, newClub} from './club.mjs';
import {randomId} from './ids.mjs';
import {clientIp} from './limits.mjs';
import {isAddress} from './mail.mjs';
import {atLabel} from './team-view.mjs';
import {localDay} from './time.mjs';
import {clubErrorText} from './manage-frame.mjs';

const PATH = '/account';
const NEW_CLUB = '/new-club';
// The activity shows this many entries, newest first; the rest are folded.
const LOG_SHOWN = 6;
// The person's log entries with words of their own (T['log-' + what]); any other shows its raw `what`.
const LOG_WORDS = new Set([
    'name', 'address-changed', 'operator-address', 'device-signin', 'device-signin-discord', 'device-signin-google', 'device-end',
    'device-end-others', 'device-expired', 'device-over', 'discord-added', 'discord-removed', 'google-added', 'google-removed', 'logout-all',
]);

const iso = ms => new Date(ms).toISOString();


// ---- the page ----

// The zone the page's days and times are in: the open club's, else the server's (PACELINE_TZ).
const zoneOf = (ctx, mine) => (mine !== null ? ctx.store.get(mine.cid)?.tz : null) ?? ctx.cfg.tz;


function nameCard(person, typed) {
    return `<section class="card" aria-labelledby="name-h">
    <h2 id="name-h">${esc(t('account-name-heading'))}</h2>
    <form class="inline-form" method="post" action="${PATH}/name">
      <label class="field">${esc(t('account-name-heading'))} <span class="hint">${esc(t('account-name-hint'))}</span><input type="text" name="name" value="${esc(typed ?? person.name)}" maxlength="${PERSON_NAME_MAX}" required autocomplete="name"></label>
      <button class="btn primary" type="submit">${esc(t('account-name-save'))}</button>
    </form>
  </section>`;
}


// The masked address with Change e-mail: the current address confirms first (spec "Your account").
function emailCard(person) {
    const masked = `<strong>${esc(maskAddress(person.email))}</strong>`;
    return `<section class="card" aria-labelledby="email-h">
    <h2 id="email-h">${esc(t('account-email-heading'))}</h2>
    <p class="value">${ic('mail')}<span>${th('cs-email', {masked})}</span></p>
    <form class="inline-form" method="post" action="${PATH}/email">
      <label class="field">${esc(t('manage-email-label'))}<input type="email" name="email" maxlength="254" required autocomplete="email" placeholder="name@example.org"></label>
      <button class="btn primary" type="submit">${esc(t('manage-email-button'))}</button>
    </form>
    <p class="hint">${esc(t('cs-email-hint'))}</p>${moreFold(t('cs-email-more'), t('ui-more-about', {topic: t('manage-email-label')}))}
  </section>`;
}


// The ways in: mail always; for each way that is on (ctx.google, ctx.discord; Google first), the
// person's account there, added since when (in `tz`), with Remove, or Add Google / Add Discord (to
// the provider and back: whatever account comes back is added to this person, ways-web.mjs wayLink).
function waysCard(ctx, person, tz) {
    const lines = waysOn(ctx).map(P => {
        const linked = person[P.field];
        if (linked) {
            const at = Date.parse(linked.at);
            const added = Number.isFinite(at) ? t(`account-${P.name}-added`, {day: localDay(at, tz)}) : t(`account-${P.name}-added-undated`);
            return `
    <p class="value">${ic('link')}<span>${esc(added)}</span></p>
    <div class="btnrow">${postForm(`${PATH}/${P.name}/remove`, {}, t(`account-${P.name}-remove`), {cls: 'btn secondary', icon: 'unlink'})}</div>`;
        }
        return `
    ${postForm(`/${P.name}/start`, {purpose: 'link'}, t(`account-${P.name}-add`), {cls: 'btn secondary block', icon: 'link'})}
    <p class="hint">${esc(t(`account-${P.name}-hint`))}</p>`;
    });
    return `<section class="card" aria-labelledby="ways-h">
    <h2 id="ways-h">${esc(t('account-ways'))}</h2>
    <p class="value">${ic('mail')}<span>${esc(t('account-way-mail'))}</span></p>${lines.join('')}
  </section>`;
}


// A device's row: its label, when it signed in and was last used (in `tz`; "today" for today, and
// always on this browser's own: it is in use now), "Signed in with Discord" or "… with Google" when
// it did; "This
// device" on the one with `hash`, End on every other (posting its id, never its hash).
function deviceRow(d, hash, now, tz) {
    const day = at => localDay(Date.parse(at), tz);
    const used = d.hash === hash || day(d.usedAt) === localDay(now, tz) ? t('cs-device-today') : day(d.usedAt);
    const via = Object.hasOwn(PROVIDERS, d.via) ? [t(`cs-device-${d.via}`)] : [];
    const meta = [t('cs-device-meta', {created: day(d.createdAt), used}), ...via].join(' · ');
    const end = d.hash === hash ? `<span class="meta">${esc(t('cs-device-this'))}</span>`
        : `<span class="rowbtns">${postForm(`${PATH}/device/end`, {device: d.id}, t('cs-device-end'), {cls: 'btn secondary small danger-text', sr: d.label})}</span>`;
    return `<li><div><p class="nm">${esc(d.label)}</p><p class="meta">${esc(meta)}</p></div>${end}</li>`;
}


// The signed-in devices (the one used last first), End all other devices when another than this
// browser's is signed in, and Log out everywhere.
function devicesCard(person, hash, now, tz) {
    const devices = devicesOf(person, now);
    const others = devices.some(d => d.hash !== hash)
        ? `
    ${postForm(`${PATH}/device/end-others`, {}, t('cs-device-end-others'), {cls: 'btn secondary block danger-text', icon: 'logout'})}` : '';
    return `<section class="card" aria-labelledby="dev-h">
    <h2 id="dev-h">${esc(t('cs-devices'))}</h2>
    <ul class="rows devices" aria-labelledby="dev-h">
      ${devices.map(d => deviceRow(d, hash, now, tz)).join('\n      ')}
    </ul>${others}
    ${postForm(`${PATH}/logout-all`, {}, t('account-logout-all'), {cls: 'btn secondary block', icon: 'logout'})}
    <p class="hint">${esc(t('account-logout-all-hint'))}</p>
  </section>`;
}


// The person's clubs (store.clubsOf: the active ones), each with its role there and Leave (the
// server refuses the last Club person's); New club under them.
function clubsCard(store, clubs) {
    const rows = clubs.map(({cid, role, teams}) => {
        const club = store.get(cid);
        return `<li><div><p class="nm">${esc(club.name)}</p><p class="meta">${esc(roleLabel(club, {role, teams}))}</p></div>`
            + `<span class="rowbtns">${postForm(`${PATH}/leave`, {club: cid}, t('account-leave'), {cls: 'btn secondary small', sr: club.name})}</span></li>`;
    });
    const body = rows.length ? `<ul class="rows">
      ${rows.join('\n      ')}
    </ul>` : `<p class="hint">${esc(t('home-no-club'))}</p>`;
    return `<section class="card" aria-labelledby="clubs-h">
    <h2 id="clubs-h">${esc(t('account-clubs'))}</h2>
    ${body}
    ${newClubLink()}
  </section>`;
}


// One line of the account's activity: its time (in `tz`) and its words.
function logItem(e, now, tz) {
    const at = Date.parse(e?.at);
    const words = LOG_WORDS.has(e?.what) ? t(`log-${e.what}`, {label: e.label ?? ''}) : String(e?.what ?? '');
    return `<li><time>${esc(Number.isFinite(at) ? atLabel(at, now, tz) : '')}</time><span>${esc(words)}</span></li>`;
}


// The newest LOG_SHOWN entries of the person's log, then the rest in a <details>.
function activityCard(person, now, tz) {
    const head = `<h2 id="act-h">${esc(t('log-heading'))}</h2>`;
    if (!person.log.length) {
        return `<section class="card" aria-labelledby="act-h">
    ${head}
    <p class="hint">${esc(t('log-none'))}</p>
  </section>`;
    }
    const items = [...person.log].reverse().map(e => logItem(e, now, tz));
    const rest = items.slice(LOG_SHOWN);
    const fold = rest.length === 0 ? '' : `
    <details class="all-log">
      <summary class="btn quiet">${esc(t('log-all'))}</summary>
      <ul class="log">
      ${rest.join('\n      ')}
      </ul>
    </details>`;
    return `<section class="card" aria-labelledby="act-h">
    ${head}
    <ul class="log">
      ${items.slice(0, LOG_SHOWN).join('\n      ')}
    </ul>${fold}
  </section>`;
}


function deleteZone(person) {
    return `<section class="danger-zone" aria-labelledby="dz">
    <h2 id="dz">${ic('trash')}${esc(t('account-delete'))}</h2>
    <p>${esc(t('account-delete-body', {masked: maskAddress(person.email)}))}</p>
    ${postForm(`${PATH}/delete`, {}, t('account-delete-open'), {cls: 'btn secondary danger-text', icon: 'trash'})}
  </section>`;
}


// The page of `me` (meOf) with an optional flash and the name form filled with `typed` after a
// refusal; a back bar to the open club's teams when a club is open (clubChoice).
function accountPage(req, ctx, me, {flash = null, typed = null} = {}) {
    const {store, now} = ctx;
    const person = store.person(me.pid);
    const {clubs, mine} = clubChoice(req, ctx, me);
    const tz = zoneOf(ctx, mine);
    const open = mine !== null ? store.get(mine.cid) : null;
    const bar = open ? backBar('/manage', t('tp-all-teams'), open.name) : '';
    const main = `<header class="pagehead"><h1>${esc(t('account-heading'))}</h1></header>
  ${flashBlock(flash)}
  ${nameCard(person, typed)}
  ${emailCard(person)}
  ${waysCard(ctx, person, tz)}
  ${devicesCard(person, me.hash, now, tz)}
  ${clubsCard(store, clubs)}
  ${activityCard(person, now, tz)}
  ${deleteZone(person)}`;
    return publicPage(main, {here: PATH, bar});
}


// The page as the answer (`status`), through waysHtml: with an Add button its form-action allows
// that way's host.
function answer(req, res, ctx, me, status, opts = {}) {
    waysHtml(res, ctx, status, accountPage(req, ctx, me, opts));
}


// ---- the forms ----

// What was done, as a one-shot flash on /account (kept for the person).
const done = (res, ctx, me, text, kind = 'ok') => redirectWithFlash(res, ctx, me.pid, PATH, {kind, text});

// A refusal: the page with the text as an error flash.
const refuse = (req, res, ctx, me, text, {status = 400, typed = null} = {}) => answer(req, res, ctx, me, status, {flash: {kind: 'err', text}, typed});


// A change of the person as {result}; a ClubError is refused on the page (400) and gives null.
function attempt(req, res, ctx, me, fn) {
    try {
        return {result: ctx.store.changePerson(me.pid, fn)};
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        refuse(req, res, ctx, me, clubErrorText(e));
        return null;
    }
}


// POST /account/name (name): 1 to 60 characters, cleaned (people.mjs renamePerson, its log 'name').
function rename(req, res, ctx, me, form) {
    const typed = String(form.get('name') ?? '');
    try {
        const name = ctx.store.changePerson(me.pid, p => renamePerson(p, typed, ctx.now));
        done(res, ctx, me, t('account-name-done', {name}));
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        const text = e.code === 'bad-person-name' ? t('register-person-bad', {max: PERSON_NAME_MAX}) : clubErrorText(e);
        refuse(req, res, ctx, me, text, {typed});
    }
}


// POST /account/email (email): nothing changes yet. A confirm link goes to the person's current
// address (spec "Your account"), so a device left signed in alone cannot take the address. The new
// address is checked for its syntax only, never against other people's (its own confirmation
// refuses one that has an account), and shows only masked, so the answer tells nothing about it.
function changeEmail(req, res, ctx, me, form) {
    const email = mailAddress(form.get('email'));
    if (!isAddress(email)) {
        refuse(req, res, ctx, me, t('register-email-bad'));
        return;
    }
    const person = ctx.store.person(me.pid);
    if (confirmByMail(ctx, {pid: me.pid, to: person.email}, {action: 'email', email})) {
        done(res, ctx, me, t('confirm-sent', {masked: maskAddress(person.email)}));
    } else {
        done(res, ctx, me, t('confirm-failed'), 'err');
    }
}


// POST /account/device/end (device=<id>): that device of the person ends, its log names it, and
// idleFrom is now (it lost a device). An id of no device of the person (ended meanwhile, a page
// left open) answers 409 and nothing changes. This browser's own device (no End on its row, but a
// crafted form) signs this browser out: both sign-in cookies go, then /.
function deviceEnd(req, res, ctx, me, form) {
    const id = String(form.get('device') ?? '');
    const person = ctx.store.person(me.pid);
    if (!id || !person.tokens.some(tk => tk?.kind === 'device' && tk.id === id)) {
        refuse(req, res, ctx, me, t('device-gone'), {status: 409});
        return;
    }
    const at = iso(ctx.now);
    const ended = attempt(req, res, ctx, me, p => {
        const d = endDevice(p, id);
        addLog(p, {at, what: 'device-end', label: d.label, by: me.pid});
        p.idleFrom = at;
        return d;
    });
    if (!ended) {
        return;
    }
    if (ended.result.hash === me.hash) {
        clearSignIn(res);
        redirect(res, '/');
        return;
    }
    done(res, ctx, me, t('device-ended', {label: ended.result.label}));
}


// POST /account/device/end-others: every device of the person but this browser's ends, one log
// line for all, idleFrom now. None other signed in: the page says so and nothing changes.
function deviceEndOthers(req, res, ctx, me) {
    if (!devicesOf(ctx.store.person(me.pid), ctx.now).some(d => d.hash !== me.hash)) {
        done(res, ctx, me, t('device-no-others'));
        return;
    }
    const at = iso(ctx.now);
    const ended = attempt(req, res, ctx, me, p => {
        endOtherDevices(p, me.hash);
        addLog(p, {at, what: 'device-end-others', by: me.pid});
        p.idleFrom = at;
    });
    if (ended) {
        done(res, ctx, me, t('device-others-ended'));
    }
}


// POST /account/logout-all: every device of the person ends (this browser's too), one log line,
// idleFrom now; both sign-in cookies go, then /. A failed write leaves the devices and is logged by
// person id; this browser is signed out all the same.
function logoutAll(req, res, ctx, me) {
    const at = iso(ctx.now);
    try {
        ctx.store.changePerson(me.pid, p => {
            endAllDevices(p);
            addLog(p, {at, what: 'logout-all', by: me.pid});
            p.idleFrom = at;
        });
    } catch (e) {
        console.error(`paceline-server: logout everywhere ${me.pid}: ${e?.code ?? e?.name ?? 'error'}`);
    }
    clearSignIn(res);
    redirect(res, '/');
}


// POST /account/discord/remove, /account/google/remove: the person's link to that way goes
// (people.mjs unlinkWay, its log 'discord-removed' / 'google-removed'), so that account no longer
// signs in to it; the devices it signed in stay (End ends them), and the address gets "Discord was
// removed from your account" (or Google; best effort). None linked (a page left open): the page says
// so and nothing changes. It works with the way off as well: it only clears what is stored.
// (`name` 'discord' or 'google'; PROVIDERS is read at the call: ways-web.mjs sits in an import cycle)
const wayRemove = name => (req, res, ctx, me) => {
    const P = PROVIDERS[name];
    if (!ctx.store.person(me.pid)[P.field]) {
        done(res, ctx, me, t(`${P.name}-unlink-none`));
        return;
    }
    const removed = attempt(req, res, ctx, me, p => unlinkWay(p, P.field, ctx.now, {by: me.pid}));
    if (removed) {
        wayMail(ctx, ctx.store.person(me.pid), 'way-removed', P.label);
        done(res, ctx, me, t(`${P.name}-unlink-done`));
    }
};


// POST /account/leave (club=<id>): the person leaves that active club: its membership goes (and the
// club's delete confirmations it asked for, which could only answer 409 now, and the invites it
// made, members.mjs dropInvitesBy), the club logs 'left'
// by it, the person's usedAt is now (and idleFrom too when it is then in no club: active, pending or
// trashed), in one change of both rows. The last Club person of the club is
// refused (409, "Give the Club role to someone first, or delete the club"), checked in that change
// (members.mjs removeMember), so two Club people leaving from pages drawn while both were Club
// cannot both go. A club the person is not in (left meanwhile): 409, nothing changes.
// __Host-pl_at goes when it named that club.
function leave(req, res, ctx, me, form) {
    const {store, now} = ctx;
    const cid = String(form.get('club') ?? '');
    const club = store.clubsOf(me.pid).some(c => c.cid === cid) ? store.get(cid) : null;
    if (club === null) {
        refuse(req, res, ctx, me, t('account-leave-gone'), {status: 409});
        return;
    }
    if (isLastClub(club, me.pid)) {
        refuse(req, res, ctx, me, t('club-last-club'), {status: 409});
        return;
    }
    const at = iso(now);
    const alone = !store.inOtherClub(me.pid, cid);
    try {
        store.changeTogether({pid: me.pid, cids: [cid]}, ({person, clubs}) => {
            const c = clubs.get(cid);
            removeMember(c, me.pid);
            dropDeleteLinks(c, me.pid);
            dropInvitesBy(c, me.pid, {now, by: me.pid});
            addLog(c, {at, what: 'left', by: me.pid});
            person.usedAt = at;
            if (alone) {
                person.idleFrom = at;
            }
        });
    } catch (e) {
        if (!(e instanceof ClubError)) {
            throw e;
        }
        refuse(req, res, ctx, me, e.code === 'last-club' ? t('club-last-club') : clubErrorText(e), {status: 409});
        return;
    }
    if (parseCookies(req.headers.cookie).get(AT_COOKIE) === cid) {
        clearAtCookie(res);
    }
    done(res, ctx, me, t('account-left', {club: club.name}));
}


// POST /account/delete: refused while the person is the last Club person of an active club (409);
// else a confirm link goes to the person's address (confirmByMail, action 'delete-account'); the
// account goes only when it is confirmed (web.mjs deleteAccount). Pending clubs do not count here:
// a pending club it alone is in goes with the account.
function deleteAccount(req, res, ctx, me) {
    const {store} = ctx;
    if (store.clubsOf(me.pid).some(c => isLastClub(store.get(c.cid), me.pid))) {
        refuse(req, res, ctx, me, t('club-last-club'), {status: 409});
        return;
    }
    const person = store.person(me.pid);
    if (confirmByMail(ctx, {pid: me.pid, to: person.email}, {action: 'delete-account'})) {
        done(res, ctx, me, t('confirm-sent', {masked: maskAddress(person.email)}));
    } else {
        done(res, ctx, me, t('confirm-failed'), 'err');
    }
}


// path -> handler(req, res, ctx, me, form)
const FORMS = {
    [`${PATH}/name`]: rename,
    [`${PATH}/email`]: changeEmail,
    [`${PATH}/device/end`]: deviceEnd,
    [`${PATH}/device/end-others`]: deviceEndOthers,
    [`${PATH}/logout-all`]: logoutAll,
    [`${PATH}/discord/remove`]: wayRemove('discord'),
    [`${PATH}/google/remove`]: wayRemove('google'),
    [`${PATH}/leave`]: leave,
    [`${PATH}/delete`]: deleteAccount,
};


// ---- New club ----

// The New club form: the club's name, the time zone and the riders box as on the register form,
// filled with what was typed before a refusal (`error`, copy, on top); the way back to Your account.
function newClubPage(ctx, {name = '', tz = ctx.cfg.tz, riders = false, error = null} = {}) {
    const top = error ? `${flashBlock({kind: 'err', text: error})}
    ` : '';
    return publicPage(`<section class="card">
    <h1>${esc(t('new-club-heading'))}</h1>
    ${top}<p>${esc(t('new-club-intro'))}</p>
    <form class="stack" method="post" action="${NEW_CLUB}">
      <label class="field">${esc(t('name-label'))} <span class="hint">${esc(t('name-hint'))}</span><input type="text" name="name" value="${esc(name)}" maxlength="60" required autocomplete="organization"></label>
      <label class="field">${esc(t('register-tz-label'))} <span class="hint">${esc(t('register-tz-hint'))}</span>
        ${zoneSelect(ctx.cfg, tz)}</label>
      <label class="choice"><input type="checkbox" name="riders" required${riders ? ' checked' : ''}><span>${esc(t('register-riders'))}</span></label>
      <a class="uplink" href="/privacy">${ic('info')}${esc(t('register-privacy'))}</a>
      <button class="btn primary block" type="submit">${ic('plus')}${esc(t('new-club-button'))}</button>
    </form>
    <a class="uplink" href="${PATH}">${ic('users')}${esc(t('account-link'))}</a>
  </section>`);
}


// POST /new-club (name, tz, riders) of `me`: newClubRefusal (the closed page, the no-room page, or
// the form with the reason), the person's own rules among them; then one write of the new club
// (active, confirmed now, `me` its Club person and starter), counted for the client, __Host-pl_at
// is it and 303 /manage. No mail: the person signed in already.
function startClub(req, res, ctx, me, form) {
    const {store, cfg, now, web} = ctx;
    const typed = {name: String(form.get('name') ?? ''), tz: String(form.get('tz') ?? ''), riders: form.has('riders')};
    const name = checkClubName(store, typed.name);
    const ip = clientIp(req, cfg.trustedProxyHops);
    const own = () => {
        if (store.startedCount(me.pid) >= MAX_STARTED) {
            return {status: 409, key: 'new-club-started', vars: {max: MAX_STARTED}};
        }
        if (store.clubsOf(me.pid).length >= MAX_CLUBS_PER_PERSON) {
            return {status: 409, key: 'club-cap-clubs', vars: {max: MAX_CLUBS_PER_PERSON}};
        }
        return null;
    };
    const refused = newClubRefusal(ctx, typed, name, {ip, person: false, address: false, own});
    if (refused !== null) {
        const page = refused.page === 'closed' ? registerClosedPage()
            : refused.page === 'room' ? noRoomPage() : newClubPage(ctx, {...typed, error: refused.text});
        html(res, refused.status, page);
        return;
    }
    const club = newClub({id: randomId(10), name: name.name, tz: typed.tz, now, startedBy: me.pid});
    club.status = 'active';
    club.confirmedAt = iso(now);
    addMember(club, me.pid, {role: 'club'}, now);
    store.create(club);
    web.newClubs.add(ip, now);
    setAtCookie(res, club.id);
    redirect(res, '/manage');
}


// GET and POST /new-club: GET without this browser's own sign-in goes to /signin, with registration
// closed it is the closed page; a POST is same origin and signed in (else 403 signed out).
async function handleNewClub(req, res, ctx, method) {
    if (method === 'GET') {
        if (meOf(req, ctx) === null) {
            redirect(res, '/signin');
        } else {
            html(res, 200, registrationOpen(ctx) ? newClubPage(ctx) : registerClosedPage());
        }
        return;
    }
    if (method !== 'POST') {
        methodNotAllowed(res, 'GET, POST');
        return;
    }
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    const me = meOf(req, ctx);
    if (me === null) {
        html(res, 403, signedOutPage());
        return;
    }
    startClub(req, res, ctx, me, form);
}


// The routes of this module; false when the path is not one of them. `method` has HEAD as GET.
// ctx: {store, cfg, mailer, now (ms), web, discord, google}.
export async function handleAccount(req, res, ctx, p, method) {
    if (p === NEW_CLUB) {
        await handleNewClub(req, res, ctx, method);
        return true;
    }
    if (p === PATH) {
        if (method !== 'GET') {
            methodNotAllowed(res, 'GET');
            return true;
        }
        const me = meOf(req, ctx);
        if (me === null) {
            redirect(res, '/signin');
            return true;
        }
        // a real GET (not HEAD) renews this browser's device once a day, as a captain page does:
        // a person in no club has only this page to keep its sign-in alive
        if (req.method === 'GET') {
            renewSignIn(req, res, ctx);
        }
        answer(req, res, ctx, me, 200, {flash: takeFlash(req, res, ctx, me.pid, PATH)});
        return true;
    }
    const handler = Object.hasOwn(FORMS, p) ? FORMS[p] : null;
    if (handler === null) {
        return false;
    }
    if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return true;
    }
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return true;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    // who is asking, after the body: the device may have been ended while it came in
    const me = meOf(req, ctx);
    if (me === null) {
        html(res, 403, signedOutPage());
        return true;
    }
    await handler(req, res, ctx, me, form);
    return true;
}
