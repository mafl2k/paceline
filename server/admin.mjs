// The operator page /admin (spec §5.3, device sign-in spec "Operator", captain accounts spec
// "Operator"): HTTP Basic auth with the ADMIN_* login (else UPLOAD_*), a throttle on failed logins,
// the help requests with Open club (support.mjs), the clubs with name, status, their Club people
// (names and addresses in full: the page is no-store and behind its login), created and size, Invite
// as Club (active), Resend confirmation (pending), restore and purge, the people with their clubs and
// Change address, the registration switch, the database with its last dump, and the last mail
// results, and an active club's recordings to download (admin-recordings.mjs). Without a login
// configured every /admin* path answers 404, like any unknown path.
// Plain forms, no scripts. GETs only look; every change is a POST from this site. No link or token
// is ever shown here: a link no longer signs anyone in, and what the operator starts goes by mail
// to a person's (or the new, or the invited) address. The server log names club and person ids
// only. What the operator writes into a club or person log carries `by: null`.
import crypto from 'node:crypto';
import {ClubError, addLog, clubBytes} from './club.mjs';
import {newToken} from './ids.mjs';
import {clientIp, makeLimiter} from './limits.mjs';
import {readBody, BODY_MS, send, html, sameOrigin, parseForm} from './http.mjs';
import {esc, t, page, maskAddress} from './pages.mjs';
import {addLink, addEmailToken, endAllLinks} from './tokens.mjs';
import {isAddress} from './mail.mjs';
import {mailContent} from './mail-content.mjs';
import {leftoverFolders, LEFTOVER_DAYS} from './dump.mjs';
import {parseEntry} from './erasures.mjs';
import {FORM_BYTES, refuseCrossSite, methodNotAllowed, redirect, setOperatorCookie, storeThenMail, mailAddress} from './web.mjs';
import {clubPeople, addInvite, openInvites, roleLabel, MAX_INVITES} from './members.mjs';
import {supportOf, makeOperatorSessions} from './support.mjs';
import {RECORDING_PATHS, handleRecordings} from './admin-recordings.mjs';

// Failed logins per client address (spec §8): 10 in 15 min, then 429 until the window has passed.
export const ADMIN_FAILS_MAX = 10;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const REALM = 'Basic realm="Paceline admin", charset="UTF-8"';
const MAIL_RESULTS = 20;
const ACTIONS = new Set(['/admin/person/address', '/admin/invite', '/admin/resend', '/admin/open', '/admin/restore', '/admin/purge', '/admin/registration',
    '/admin/erasures']);

const iso = ms => new Date(ms).toISOString();
// '2026-11-16 09:30' (UTC); '' for a time that does not parse
const minute = s => {
    const ms = typeof s === 'number' ? s : Date.parse(s);
    return Number.isFinite(ms) ? iso(ms).slice(0, 16).replace('T', ' ') : '';
};
const second = ms => (Number.isFinite(ms) ? iso(ms).slice(0, 19).replace('T', ' ') : '');


// The failed logins per client address and the operator sessions of Open club (support.mjs), in
// memory only; sweep(now) drops expired counters and ended sessions.
export function makeAdminState() {
    const fails = makeLimiter([{ms: FAIL_WINDOW_MS, max: ADMIN_FAILS_MAX}]);
    const operators = makeOperatorSessions();
    return {fails, operators, sweep: now => fails.sweep(now) + operators.sweep(now)};
}


const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest();

// Whether the request carries the operator login. Equal-length digests, both compared always (no
// short circuit), so the answer time tells nothing about either part.
function authorized(req, login) {
    const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.authorization || '');
    if (!m) {
        return false;
    }
    const given = Buffer.from(m[1], 'base64').toString('utf8');
    const i = given.indexOf(':');
    const okU = crypto.timingSafeEqual(sha(i < 0 ? given : given.slice(0, i)), sha(login.user));
    const okP = crypto.timingSafeEqual(sha(i < 0 ? '' : given.slice(i + 1)), sha(login.pass));
    return okU && okP && i >= 0;
}


// Correct credentials always pass. Otherwise a request that carries an Authorization header is a
// failed login for its client address: 429 once that address has 10 in 15 min (not counted again),
// else counted and 401. Without the header: 401, not counted (the browser's first request).
function gate(req, res, {cfg, now, admin}) {
    if (authorized(req, cfg.admin)) {
        return true;
    }
    if (req.headers.authorization !== undefined) {
        const ip = clientIp(req, cfg.trustedProxyHops) ?? '';
        if (admin.fails.count(ip, now, FAIL_WINDOW_MS) >= ADMIN_FAILS_MAX) {
            send(res, 429, 'text/plain; charset=utf-8', 'too many failed logins, try again later', {'Retry-After': String(FAIL_WINDOW_MS / 1000)});
            return false;
        }
        admin.fails.add(ip, now);
    }
    send(res, 401, 'text/plain; charset=utf-8', 'login required', {'WWW-Authenticate': REALM});
    return false;
}


const notFound = res => send(res, 404, 'text/plain; charset=utf-8', 'not found');

const para = (s, cls = null) => `<p${cls ? ` class="${cls}"` : ''}>${esc(s)}</p>`;

const back = () => `<p><a href="/admin">${esc(t('admin-back'))}</a></p>`;

const button = (action, fields, label) => `<form method="post" action="${action}">${
    Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')
}<button type="submit">${esc(label)}</button></form>`;


// ---- the page ----

function registrationSection({store, cfg, mailer}) {
    const switched = store.serverSettings().registration;
    const state = switched ?? cfg.registration;
    const notes = [];
    if (mailer === null || !cfg.publicUrl) {
        notes.push(para(t('admin-reg-no-mail'), 'warn'));
    }
    if (store.activeCount() >= cfg.maxCircles) {
        notes.push(para(t('admin-reg-full', {n: store.activeCount()}), 'warn'));
    }
    const next = state === 'open' ? 'closed' : 'open';
    return `<h2>${esc(t('admin-reg-heading'))}</h2>
${para(t('admin-reg-state', {state: t(`admin-reg-${state}`), source: t(switched ? 'admin-reg-switch' : 'admin-reg-env')}))}
${notes.join('\n')}${notes.length ? '\n' : ''}${button('/admin/registration', {state: next}, t(next === 'open' ? 'admin-reg-do-open' : 'admin-reg-do-close'))}`;
}


// A form with one address field and its button: Change address of a person (POST
// /admin/person/address, pid, email), Invite as Club (POST /admin/invite, cid, email), the address a
// restore asks for (POST /admin/restore, cid, email).
const addressForm = (action, fields, label, button) => `<form method="post" action="${action}">${
    Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')
}<input type="email" name="email" maxlength="254" required aria-label="${esc(label)}" placeholder="${esc(label)}">`
    + `<button type="submit">${esc(button)}</button></form>`;

// The Club people of a stored club that still exist, 'Lena <captain@example.org>' one per line; a
// trashed club's entry (store.trashed()) has no members to show.
function clubPeopleCell(store, c) {
    if (!Array.isArray(c.members)) {
        return '';
    }
    return clubPeople(c).map(pid => store.person(pid)).filter(Boolean)
        .map(p => `${esc(p.name)} &lt;${esc(p.email)}&gt;`).join('<br>');
}

// Active, pending, then trashed clubs. Size: the club's JSON plus its recordings and archived
// versions (a trashed club: its JSON and archived versions as they were when it was trashed). An
// active club links to its recordings (admin-recordings.mjs).
function clubRows({store, logs}) {
    const recLink = c => `<a href="/admin/recordings?cid=${esc(c.id)}">${esc(t('admin-rec-link', {n: logs.recordingCount(c.id)}))}</a>`;
    const rows = [
        ...store.active().map(c => ({c, status: t('admin-status-active'), bytes: clubBytes(c) + logs.circleBytes(c.id), actions: ['invite', 'purge'], rec: recLink(c)})),
        ...store.pending().map(c => ({c, status: t('admin-status-pending'), bytes: clubBytes(c), actions: ['resend', 'purge']})),
        ...store.trashed().map(c => ({c, status: t('admin-status-trashed', {at: minute(c.deletedAt)}), bytes: c.bytes, actions: ['restore', 'purge']})),
    ];
    const label = {resend: 'admin-resend-button', restore: 'admin-restore-button', purge: 'admin-purge-button'};
    const action = (a, cid) => (a === 'invite' ? addressForm('/admin/invite', {cid}, t('admin-invite-label'), t('admin-invite-button'))
        : button(`/admin/${a}`, {cid}, t(label[a])));
    return rows.map(({c, status, bytes, actions, rec = null}) => `<tr id="club-${esc(c.id)}"><td>${esc(c.name)}</td><td>${esc(status)}</td>`
        + `<td>${clubPeopleCell(store, c)}</td>`
        + `<td>${esc(minute(c.createdAt))}</td><td class="n">${esc(t('admin-size', {kb: Math.ceil(bytes / 1024)}))}</td>`
        + `<td>${rec === null ? '' : `<p>${rec}</p>`}${actions.map(a => action(a, c.id)).join(' ')}</td></tr>`);
}


// The active clubs whose help request runs (support.mjs), the one that ends first on top: name, the
// captain's note, until (UTC) and Open club.
function helpSection({store, now}) {
    const head = `<h2>${esc(t('admin-help-heading'))}</h2>`;
    const open = store.active().map(c => ({c, s: supportOf(c, now)})).filter(x => x.s !== null).sort((a, b) => a.s.until - b.s.until);
    if (!open.length) {
        return `${head}\n${para(t('admin-help-none'))}`;
    }
    const th = ['name', 'note', 'until', 'actions'].map(k => `<th>${esc(t(`admin-col-${k}`))}</th>`).join('');
    const rows = open.map(({c, s}) => `<tr id="help-${esc(c.id)}"><td>${esc(c.name)}</td><td>${esc(s.note)}</td><td>${esc(minute(s.until))}</td>`
        + `<td>${button('/admin/open', {cid: c.id}, t('admin-open-button'))}</td></tr>`);
    return `${head}\n<table><tr>${th}</tr>\n${rows.join('\n')}\n</table>`;
}


function clubsSection(ctx) {
    const rows = clubRows(ctx);
    const head = `<h2>${esc(t('admin-clubs-heading'))}</h2>`;
    if (!rows.length) {
        return `${head}\n${para(t('admin-clubs-none'))}`;
    }
    const th = ['name', 'status', 'club-people', 'created', 'size', 'actions']
        .map(k => `<th${k === 'size' ? ' class="n"' : ''}>${esc(t(`admin-col-${k}`))}</th>`).join('');
    return `${head}\n<table><tr>${th}</tr>\n${rows.join('\n')}\n</table>`;
}


// Every person, oldest first: name, address in full, its active clubs with the role ('Kettenfett
// RC (Club), Spokesmen CC (Team (Rollers))'), created, last used (UTC) and Change address.
function peopleSection({store}) {
    const head = `<h2>${esc(t('admin-people-heading'))}</h2>`;
    const people = store.people();
    if (!people.length) {
        return `${head}\n${para(t('admin-people-none'))}`;
    }
    const clubsOf = pid => store.clubsOf(pid).map(({cid, role, teams}) => {
        const c = store.get(cid);
        return `${c.name} (${roleLabel(c, {role, teams})})`;
    }).join(', ');
    const th = ['name', 'address', 'clubs', 'created', 'used', 'actions'].map(k => `<th>${esc(t(`admin-col-${k}`))}</th>`).join('');
    const rows = people.map(p => `<tr id="person-${esc(p.id)}"><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${esc(clubsOf(p.id))}</td>`
        + `<td>${esc(minute(p.createdAt))}</td><td>${esc(minute(p.usedAt))}</td>`
        + `<td>${addressForm('/admin/person/address', {pid: p.id}, t('admin-address-label'), t('admin-address-button'))}</td></tr>`);
    return `${head}\n<table><tr>${th}</tr>\n${rows.join('\n')}\n</table>`;
}


// paceline.db's size and the last nightly dump (dump.mjs), or its failure; a warning for each
// folder an import or a restore by hand left in the data dir.
function databaseSection({dumps, cfg}) {
    const {dbBytes, last, error} = dumps.status();
    const kb = bytes => Math.ceil(bytes / 1024);
    return [
        `<h2>${esc(t('admin-db-heading'))}</h2>`,
        para(t('admin-db-size', {kb: kb(dbBytes)})),
        para(last ? t('admin-dump-last', {date: last.date, kb: kb(last.bytes)}) : t('admin-dump-none')),
        error ? para(t('admin-dump-failed', {at: minute(error.at), error: error.message}), 'warn') : '',
        ...leftoverFolders(cfg.dataDir).map(({name, date}) => para(t('admin-leftover', {name, date, days: LEFTOVER_DAYS}), 'warn')),
    ].filter(Boolean).join('\n');
}


function mailSection({mailer}) {
    const head = `<h2>${esc(t('admin-mail-heading'))}</h2>`;
    if (mailer === null) {
        return `${head}\n${para(t('admin-mail-off'))}`;
    }
    const results = mailer.results().slice(0, MAIL_RESULTS);
    if (!results.length) {
        return `${head}\n${para(t('admin-mail-none'))}`;
    }
    const rows = results.map(r => `<tr><td>${esc(second(r.at))}</td><td>${esc(r.kind)}</td><td>${esc(r.code)}</td></tr>`);
    return `${head}\n${para(t('admin-mail-intro', {n: MAIL_RESULTS}))}
<table><tr><th>${esc(t('admin-col-time'))}</th><th>${esc(t('admin-col-kind'))}</th><th>${esc(t('admin-col-code'))}</th></tr>
${rows.join('\n')}
</table>`;
}


// After a full restore of the data folder: the lines of the operator mails of every removal since
// the backup (erasures.mjs). The form takes FORM_BYTES (64 KB, about 500 lines) at a time.
function erasuresSection() {
    return `<h2>${esc(t('admin-erasures-heading'))}</h2>
${para(t('admin-erasures-intro'))}
<form method="post" action="/admin/erasures"><label>${esc(t('admin-erasures-label'))}<br><textarea name="lines" rows="6" cols="80" spellcheck="false"></textarea></label>
<button type="submit">${esc(t('admin-erasures-button'))}</button></form>`;
}


// The operator page; `flash` = {text, cls} on top after an action.
function adminPage(req, res, ctx, {status = 200, flash = null} = {}) {
    const ip = clientIp(req, ctx.cfg.trustedProxyHops) ?? '';
    html(res, status, page(t('admin-heading'), [
        flash ? para(flash.text, flash.cls) : '',
        para(t('admin-ip', {ip})),
        registrationSection(ctx),
        helpSection(ctx),
        clubsSection(ctx),
        peopleSection(ctx),
        databaseSection(ctx),
        erasuresSection(),
        mailSection(ctx),
    ].filter(Boolean).join('\n')));
}


// ---- actions ----

// Change address (POST /admin/person/address, pid, email): a person who lost access (a captain who
// can no longer get in). The new address gets the /t/ email token of a person's change, on that
// person, marked byOperator: when it confirms itself, the person's address changes, every device of
// the person ends, Discord and Google are removed and its delete confirmations in every club go, in
// one write (web.mjs confirmAction), and the old address gets a notice. Nothing changes before that.
// Another Change address replaces the earlier one's token. The token is stored first and taken back
// when the mail is refused (storeThenMail: the earlier token then stays as it was).
function changeAddress(req, res, ctx, pid, typed) {
    const {store, cfg, mailer, now} = ctx;
    const person = store.person(pid);
    if (!person) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-person-not-found'), cls: 'err'}});
        return;
    }
    const email = mailAddress(typed);
    if (!isAddress(email)) {
        adminPage(req, res, ctx, {status: 400, flash: {text: t('register-email-bad'), cls: 'err'}});
        return;
    }
    const tk = newToken();
    // a second Change address (a typo put right) ends the earlier one's confirmation in the same
    // write; a captain's own change waiting for its new address stays
    const sent = storeThenMail(ctx, {pid: person.id}, 'operator address', p => {
        p.tokens = p.tokens.filter(x => !(x?.kind === 'email' && x.byOperator === true));
        addEmailToken(p, email, now, tk, {byOperator: true});
    }, () => mailer.send({
        kind: 'new-address', to: email, budget: 'other',
        ...mailContent('new-address', {link: `${cfg.publicUrl}/t/${tk.token}`}, cfg),
    }));
    if (!sent) {
        adminPage(req, res, ctx, {status: 503, flash: {text: t('admin-not-sent'), cls: 'err'}});
        return;
    }
    console.log(`paceline-server: admin: address of person ${person.id}`);
    // the address in full: the operator's own input, in a no-store answer (never in a log line), so a
    // typo shows and can be put right with another Change address
    adminPage(req, res, ctx, {flash: {text: t('admin-address-sent', {email, name: person.name}), cls: 'ok'}});
}


// The operator's invite to the active `club`: role Club, by nobody (`by: null`), to `email`, with
// the club log line "Operator invite: Club"; the mail 'invite' from "The Paceline operator", under
// the budget 'other' and not on the club's 10 mailed invites a day (web.invitesMailed). Stored
// first, both taken back when the mail is refused (storeThenMail). true when the mail went out.
function mailInvite(ctx, club, email) {
    const {cfg, mailer, now} = ctx;
    const tk = newToken();
    const at = iso(now);
    const role = roleLabel(club, {role: 'club'});
    return storeThenMail(ctx, {cid: club.id}, 'operator invite', c => {
        addInvite(c, {role: 'club', teams: [], by: null, to: email}, now, tk);
        addLog(c, {at, what: 'operator-invite', label: role, by: null});
    }, () => mailer.send({
        kind: 'invite', to: email, budget: 'other',
        ...mailContent('invite', {link: `${cfg.publicUrl}/i/${tk.token}`, club: club.name, inviter: t('invite-by-operator'), role}, cfg),
    }));
}


// Invite to a club (POST /admin/invite, cid, email): an active club whose captains are all gone (or
// cannot get in) gets a Club person again. Checked first, nothing kept on a refusal: the club, the
// address, the club's open invites (at most MAX_INVITES). Whoever opens the link and joins gets the
// Club role (invite.mjs). The page names the address in full (the operator's own input).
function invite(req, res, ctx, cid, typed) {
    const {store, now} = ctx;
    const club = store.get(cid);
    if (!club) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
        return;
    }
    const email = mailAddress(typed);
    if (!isAddress(email)) {
        adminPage(req, res, ctx, {status: 400, flash: {text: t('register-email-bad'), cls: 'err'}});
        return;
    }
    if (openInvites(club, now).length >= MAX_INVITES) {
        adminPage(req, res, ctx, {status: 409, flash: {text: t('admin-invite-cap', {club: club.name, max: MAX_INVITES}), cls: 'err'}});
        return;
    }
    if (!mailInvite(ctx, club, email)) {
        adminPage(req, res, ctx, {status: 503, flash: {text: t('admin-not-sent'), cls: 'err'}});
        return;
    }
    console.log(`paceline-server: admin: invite to ${cid}`);
    adminPage(req, res, ctx, {flash: {text: t('admin-invite-sent', {club: club.name, email}), cls: 'ok'}});
}


// Resend confirmation (POST /admin/resend, cid): a pending club whose confirmation mail never
// arrived gets a new registration link (a pending link, at most 3) by mail to the address of the
// person who started it, under the registration mails' budget. Stored first, taken back when the
// mail is refused (storeThenMail).
function resend(req, res, ctx, cid) {
    const {store, cfg, mailer, now} = ctx;
    const club = store.getAny(cid);
    const starter = club?.status === 'pending' && typeof club.startedBy === 'string' ? store.person(club.startedBy) : null;
    if (!starter) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
        return;
    }
    const tk = newToken();
    const sent = storeThenMail(ctx, {cid}, 'confirmation resend', c => {
        addLink(c, now, tk);
    }, () => mailer.send({
        kind: 'confirm-club', to: starter.email, budget: 'new',
        ...mailContent('confirm-club', {club: club.name, link: `${cfg.publicUrl}/m/${tk.token}`}, cfg),
    }));
    if (!sent) {
        adminPage(req, res, ctx, {status: 503, flash: {text: t('admin-not-sent'), cls: 'err'}});
        return;
    }
    console.log(`paceline-server: admin: confirmation resent for ${cid}`);
    adminPage(req, res, ctx, {flash: {text: t('admin-resent', {club: club.name, masked: maskAddress(starter.email)}), cls: 'ok'}});
}


// Open club (POST /admin/open, cid): an active club whose help request runs (support.mjs). It makes
// no link and changes none of the club's tokens and not this browser's club cookie: an operator
// session of OPERATOR_MS (ctx.admin.operators) in a cookie of its own, then /manage in the operator
// view (web.mjs principal). The club log notes each Open club; the server log names the club id
// only. A club without a running request: the admin page with the reason, nothing set.
function openClub(req, res, ctx, cid) {
    const {store, now} = ctx;
    const club = store.get(cid);
    if (!club) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
        return;
    }
    const support = supportOf(club, now);
    if (support === null) {
        adminPage(req, res, ctx, {status: 409, flash: {text: t('admin-help-gone'), cls: 'err'}});
        return;
    }
    try {
        store.change(cid, c => addLog(c, {at: iso(now), what: 'operator-opened', by: null}));
    } catch (e) {
        if (!(e instanceof ClubError) || e.code !== 'too-big') {
            throw e;
        }
        adminPage(req, res, ctx, {status: 409, flash: {text: t('club-too-big'), cls: 'err'}});
        return;
    }
    // the session belongs to this run of the request (support.at)
    setOperatorCookie(res, ctx.admin.operators.open(cid, support.at, now));
    console.log(`paceline-server: admin: opened ${cid}`);
    redirect(res, '/manage');
}


// Thrown inside a restore's write when no Club person would be left and no invite can go out: nothing
// is restored, the page asks for an address.
class NoClubPerson extends Error {}

// The page a restore answers when no Club person of the club is left: an address to invite as Club
// (POST /admin/restore again, cid, email); `flash` on top when the address given was refused.
function askAddressPage(res, name, cid, {status, flash = null}) {
    html(res, status, page(t('admin-restore-ask-heading', {club: name}), [
        flash ? para(flash, 'err') : '',
        para(t('admin-restore-ask', {club: name})),
        addressForm('/admin/restore', {cid}, t('admin-invite-label'), t('admin-restore-ask-button')),
        back(),
    ].filter(Boolean).join('\n')));
}

// A trashed club comes back (POST /admin/restore, cid, email only when asked). Every link, confirm
// and email token and every open invite ends, and so does a help request (support.mjs) with the club's operator sessions.
// Its members come back where their accounts still exist; no device ends (devices are the people's,
// not the club's). No new link: every Club person left gets a notice (club-back) to sign in at the
// start page, best effort. When no Club person is left, an address is needed: without one (or with
// one that is no address, or with mail off) the page asks for it and nothing is restored; with one,
// the club is restored and the operator's invite as Club (mailInvite) goes to it (a Team member of
// the club who opens it becomes Club, invite.mjs); a refused invite
// mail leaves the club restored without the invite, and the page says so. When the store refuses (a
// damaged row, a database error), the page says why.
function restore(req, res, ctx, cid, typed) {
    const {store, cfg, mailer, now} = ctx;
    const meta = store.trashed().find(x => x.id === cid);
    if (!meta) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
        return;
    }
    const email = typed.trim() === '' ? null : mailAddress(typed);
    const canInvite = email !== null && isAddress(email) && mailer !== null && Boolean(cfg.publicUrl);
    let inviting = false;
    // The reset is part of the restore's one write: a club never comes back with its old links.
    try {
        store.restore(cid, c => {
            endAllLinks(c);
            c.tokens = c.tokens.filter(x => x?.kind !== 'confirm' && x?.kind !== 'email');
            // an invite from before the trash never comes back alive either
            c.invites = [];
            c.members = (c.members ?? []).filter(m => store.person(m.pid) !== null);
            if (clubPeople(c).length === 0) {
                if (!canInvite) {
                    throw new NoClubPerson();
                }
                inviting = true;
            }
            c.support = null;
            addLog(c, {at: iso(now), what: 'club-restored', by: null});
        });
    } catch (e) {
        if (e instanceof NoClubPerson) {
            const why = email === null ? null : isAddress(email) ? 'admin-not-sent' : 'register-email-bad';
            askAddressPage(res, meta.name, cid, {status: why === 'admin-not-sent' ? 503 : 400, flash: why && t(why)});
            return;
        }
        if (e instanceof ClubError && e.code === 'too-big') {
            adminPage(req, res, ctx, {status: 409, flash: {text: t('club-too-big'), cls: 'err'}});
            return;
        }
        if (e instanceof ClubError) {
            adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
            return;
        }
        console.error(`paceline-server: admin: restore of ${cid} failed: ${e.message}`);
        adminPage(req, res, ctx, {status: 409, flash: {text: t('admin-restore-failed', {club: meta.name, error: e.message}), cls: 'err'}});
        return;
    }
    ctx.admin.operators.endClub(cid);
    const club = store.get(cid);
    // removals that waited for this club in the trash (erasures.mjs): its data now, its recordings next
    ctx.erasures.applyPending({cid}).catch(e => {
        console.error(`paceline-server: admin: removals of ${cid} not applied: ${e?.code ?? e?.name ?? 'error'}`);
    });
    let mailed = false;
    for (const pid of clubPeople(club)) {
        const person = store.person(pid);
        try {
            const sent = person !== null && mailer !== null && Boolean(cfg.publicUrl) && mailer.send({
                kind: 'club-back', to: person.email, budget: 'other',
                ...mailContent('club-back', {club: club.name, link: `${cfg.publicUrl}/`}, cfg),
            });
            mailed ||= sent;
        } catch (e) {
            console.error(`paceline-server: admin: restore mail for ${cid}: ${e?.code ?? e?.name ?? 'error'}`);
        }
    }
    console.log(`paceline-server: admin: ${cid} restored`);
    if (inviting) {
        if (mailInvite(ctx, club, email)) {
            console.log(`paceline-server: admin: invite to ${cid}`);
            adminPage(req, res, ctx, {flash: {text: t('admin-restored-invited', {club: club.name, email}), cls: 'ok'}});
        } else {
            adminPage(req, res, ctx, {flash: {text: t('admin-restored-not-invited', {club: club.name, email}), cls: 'warn'}});
        }
        return;
    }
    adminPage(req, res, ctx, {flash: mailed
        ? {text: t('admin-restored-mailed', {club: club.name}), cls: 'ok'}
        : {text: t('admin-restored-not-mailed', {club: club.name}), cls: 'warn'}});
}


// An active, pending or trashed club goes for good, after a page that asks (confirm=1). An active
// one leaves a tombstone (riders get gone: true); a trashed one has it already; a pending one was
// never shown to riders (purging it frees a squatted name or pending place at once).
function purge(req, res, ctx, cid, confirmed) {
    const {store} = ctx;
    const club = store.getAny(cid);
    const name = club?.name ?? store.trashed().find(x => x.id === cid)?.name;
    if (name === undefined) {
        adminPage(req, res, ctx, {status: 404, flash: {text: t('admin-not-found'), cls: 'err'}});
        return;
    }
    if (!confirmed) {
        html(res, 200, page(t('admin-purge-heading', {club: name}), `${para(t('admin-purge-intro'))}
${button('/admin/purge', {cid, confirm: '1'}, t('admin-purge-confirm'))}
${back()}`));
        return;
    }
    if (club?.status === 'pending') {
        store.removePending(cid);
    } else {
        store.purge(cid);
    }
    console.log(`paceline-server: admin: ${cid} purged`);
    adminPage(req, res, ctx, {flash: {text: t('admin-purged', {club: name}), cls: 'ok'}});
}


// POST /admin/erasures (lines): each line that is a removal entry and not on the erasure list yet is
// appended there and applied to the data stored before its time (erasures.mjs); a line for a club
// this server does not have is kept (a later restore of that club needs it). The answer counts the
// new, the known and the lines that are none, the new ones for unknown clubs, and what failed (tried
// again at the next start). Nothing is logged but the counts: the lines hold Zwift IDs.
async function reapply(req, res, ctx, text) {
    const {store, erasures} = ctx;
    if (erasures.list.broken() !== null) {
        adminPage(req, res, ctx, {status: 503, flash: {text: t('admin-erasures-broken'), cls: 'err'}});
        return;
    }
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let invalid = 0, known = 0, unknown = 0, failed = 0;
    const fresh = [];
    // a little clock skew allowed; a time to come would erase him from all stored until then
    const notAfter = ctx.now + 5 * 60000;
    for (const line of lines) {
        const e = parseEntry(line, {notAfter});
        if (e === null) {
            invalid++;
        } else if (!erasures.list.append(e)) {
            known++;
        } else {
            fresh.push(e);
            if (!store.getAny(e.cid) && !store.trashed().some(x => x.id === e.cid)) {
                unknown++;
            }
        }
    }
    if (fresh.length) {
        const sum = await erasures.applyAll(fresh);
        failed = sum.failed + sum.unreadable + sum.waiting;
    }
    console.log(`paceline-server: admin: removals to re-apply: ${fresh.length} new, ${known} known, ${invalid} not readable`);
    const notes = [t('admin-erasures-done', {fresh: fresh.length, known, invalid})];
    if (unknown) {
        notes.push(t('admin-erasures-unknown', {n: unknown}));
    }
    if (failed) {
        notes.push(t('admin-erasures-failed', {n: failed}));
    }
    adminPage(req, res, ctx, {status: lines.length && invalid === lines.length ? 400 : 200,
                              flash: {text: notes.join(' '), cls: invalid || failed ? 'warn' : 'ok'}});
}


function registration(req, res, ctx, state) {
    if (state !== 'open' && state !== 'closed') {
        adminPage(req, res, ctx, {status: 400, flash: {text: t('admin-reg-bad'), cls: 'err'}});
        return;
    }
    ctx.store.setRegistration(state);
    console.log(`paceline-server: admin: registration ${state}`);
    adminPage(req, res, ctx, {flash: {text: t('admin-saved'), cls: 'ok'}});
}


// The routes of this module; false when the path is not one of them. `method` has HEAD as GET.
// ctx: {store, cfg, mailer, now (ms), logs, admin (makeAdminState(), one per server), dumps (the
// dump job, makeDumpJob()), erasures (makeEraser())}. The recordings' GET routes are in
// admin-recordings.mjs, behind the same gate.
export async function handleAdmin(req, res, ctx, p, method) {
    if (p !== '/admin' && !p.startsWith('/admin/')) {
        return false;
    }
    if (!ctx.cfg.admin) {
        notFound(res);
        return true;
    }
    if (!gate(req, res, ctx)) {
        return true;
    }
    if (p === '/admin') {
        if (method === 'GET') {
            adminPage(req, res, ctx);
        } else {
            methodNotAllowed(res, 'GET');
        }
        return true;
    }
    if (RECORDING_PATHS.has(p)) {
        if (method === 'GET') {
            await handleRecordings(req, res, ctx, p);
        } else {
            methodNotAllowed(res, 'GET');
        }
        return true;
    }
    if (!ACTIONS.has(p)) {
        notFound(res);
        return true;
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
    const cid = String(form.get('cid') ?? '');
    const email = String(form.get('email') ?? '');
    if (p === '/admin/person/address') {
        changeAddress(req, res, ctx, String(form.get('pid') ?? ''), email);
    } else if (p === '/admin/invite') {
        invite(req, res, ctx, cid, email);
    } else if (p === '/admin/resend') {
        resend(req, res, ctx, cid);
    } else if (p === '/admin/open') {
        openClub(req, res, ctx, cid);
    } else if (p === '/admin/restore') {
        restore(req, res, ctx, cid, email);
    } else if (p === '/admin/purge') {
        purge(req, res, ctx, cid, form.get('confirm') === '1');
    } else if (p === '/admin/erasures') {
        await reapply(req, res, ctx, String(form.get('lines') ?? ''));
    } else {
        registration(req, res, ctx, String(form.get('state') ?? ''));
    }
    return true;
}
