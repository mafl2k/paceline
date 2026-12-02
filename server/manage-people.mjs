// The People card's forms in the club settings (captain accounts spec "Invites"): Invite (a role, for
// the Team role its teams, and an optional address), Withdraw an open invite, change a member's role,
// Remove a member. All four are the Club role's (manage.mjs FORM_ROLES: 'people') and barred in the
// operator view (OPERATOR_BARRED). Each handler gets (req, res, ctx, cid, form) behind the club gate
// with the principal's club id and answers 303 to the club settings with a flash (done), a refusal
// on the club settings, or a page of its own (the invite link, shown once; Remove's question).
// Every club log line here names who did it (`by`, the signed-in person) and, for a role change or a
// removal, whom (`whom`, a person id; the activity shows its name now). A club always keeps a Club
// person: a role change or a removal of the last one is refused in the write itself (members.mjs
// setGrant, removeMember: "Give the Club role to someone first, or delete the club"). An invite's
// link token is never stored (only its hash), logged or put in a later page; an address only in the
// invite (`to`, for its 7 days) and the mail.
import {html} from './http.mjs';
import {t, maskAddress} from './pages.mjs';
import {mailAddress, storeThenMail, INVITES_MAILED_PER_DAY} from './web.mjs';
import {isAddress} from './mail.mjs';
import {mailContent} from './mail-content.mjs';
import {ClubError, addLog} from './club.mjs';
import {newToken} from './ids.mjs';
import {
    checkGrant, addInvite, openInvites, withdrawInvite, memberOf, setGrant, removeMember, isLastClub, roleLabel, dropDeleteLinks, dropInvitesBy, MAX_INVITES,
} from './members.mjs';
import {field, done, refuse, attempt, frameOf, clubErrorText, placePath} from './manage-page.mjs';
import {invitePage} from './settings-page.mjs';
import {confirmPage} from './ui.mjs';

const iso = ms => new Date(ms).toISOString();
const DAY_MS = 24 * 3600 * 1000;

// where every form here goes back to, and where its refusals are drawn
const SETTINGS = {page: 'settings'};


// The name of person `pid` now, or "Someone" for one that no longer exists.
const nameOf = (ctx, pid) => ctx.store.person(pid)?.name ?? t('people-someone');


// A ClubError of a role change or a removal on the club settings: the last Club person and a person
// no longer in the club (a page left open) are 409, the rest 400. Other errors go up. `typed`: as
// for refuse (a refused invite's {invite: …}).
function refused(res, ctx, cid, e, typed = null) {
    if (!(e instanceof ClubError)) {
        throw e;
    }
    refuse(res, ctx, cid, clubErrorText(e), {status: ['last-club', 'not-member'].includes(e.code) ? 409 : 400, place: SETTINGS, typed});
}


// POST /manage/people/invite (role, teams (any number), email (optional)). Checked first, nothing
// kept on a refusal: the address (empty for a link), the grant (members.mjs checkGrant: a role, and
// for Team at least one team of the club), the club's open invites (at most MAX_INVITES). Without
// an address: the invite is stored with its log line "Invite: <role>" and the answer is the link
// page (settings-page.mjs invitePage), the one place the link is ever shown. With one: the club's
// mailed invites today (INVITES_MAILED_PER_DAY, web.invitesMailed by club id; over it 429), then the
// invite and its log line are stored and the mail 'invite' goes to the address (budget 'other');
// when the mail is refused (over a budget, mail off) both are taken back (web.mjs storeThenMail) and
// the settings say so (503, the overlay open again with the typed values); a mail queued counts for the day. Who opens the link is never checked against
// the address: a captain may forward it. Every refusal draws the club settings with the Invite
// overlay open again, its fields as posted (`typed` {invite: …}, settings-page.mjs inviteSheet).
function invite(req, res, ctx, cid, form) {
    const {store, cfg, mailer, now} = ctx;
    const club = store.get(cid);
    const address = field(form, 'email').trim();
    const typed = {invite: {role: field(form, 'role'), teams: form.getAll('teams').map(String), email: address}};
    const email = address === '' ? null : mailAddress(address);
    if (email !== null && !isAddress(email)) {
        refuse(res, ctx, cid, t('people-invite-bad-address'), {place: SETTINGS, typed});
        return;
    }
    let grant;
    try {
        grant = checkGrant(club, {role: field(form, 'role'), teams: form.getAll('teams')});
    } catch (e) {
        refused(res, ctx, cid, e, typed);
        return;
    }
    if (openInvites(club, now).length >= MAX_INVITES) {
        refused(res, ctx, cid, new ClubError('cap-invites', {max: MAX_INVITES}), typed);
        return;
    }
    const at = iso(now);
    const by = ctx.pid;
    const label = roleLabel(club, grant);
    const tk = newToken();
    const link = `${cfg.publicUrl ?? ''}/i/${tk.token}`;
    const add = c => {
        addInvite(c, {...grant, by, to: email}, now, tk);
        addLog(c, {at, what: 'invite', label: roleLabel(c, grant), by});
    };
    if (email === null) {
        if (attempt(res, ctx, cid, add, {place: SETTINGS, typed})) {
            html(res, 200, invitePage(store.get(cid), {link, label}, frameOf(ctx, cid)));
        }
        return;
    }
    if (ctx.web.invitesMailed.count(cid, now, DAY_MS) >= INVITES_MAILED_PER_DAY) {
        refuse(res, ctx, cid, t('people-invite-day', {club: club.name, max: INVITES_MAILED_PER_DAY}), {status: 429, place: SETTINGS, typed});
        return;
    }
    const inviter = store.person(by)?.name ?? '';
    const sent = storeThenMail(ctx, {cid}, 'invite', add, () => mailer.send({
        kind: 'invite', to: email, budget: 'other', ...mailContent('invite', {link, club: club.name, inviter, role: label}, cfg),
    }));
    if (!sent) {
        // as every refusal here: the settings with the Invite overlay open, the message and the typed
        // values (503: the mail could not go out, nothing was kept)
        refuse(res, ctx, cid, t('people-invite-failed'), {status: 503, place: SETTINGS, typed});
        return;
    }
    ctx.web.invitesMailed.add(cid, now);
    done(res, ctx, cid, SETTINGS, t('people-invite-mailed', {masked: maskAddress(email)}));
}


// POST /manage/people/withdraw (invite = its id): the open invite goes, its link works no more, and
// the club logs "Invite withdrawn: <role>". One that is gone (used, expired, withdrawn: a page left
// open) answers 409 and nothing changes.
function withdraw(req, res, ctx, cid, form) {
    const id = field(form, 'invite');
    if (!openInvites(ctx.store.get(cid), ctx.now).some(inv => inv.id === id)) {
        refuse(res, ctx, cid, t('club-invite-gone'), {status: 409, place: SETTINGS});
        return;
    }
    const at = iso(ctx.now);
    let label = '';
    const ok = attempt(res, ctx, cid, c => {
        const inv = withdrawInvite(c, id);
        if (inv === null) {
            throw new ClubError('invite-gone');
        }
        label = roleLabel(c, inv);
        addLog(c, {at, what: 'invite-withdrawn', label, by: ctx.pid});
    }, {place: SETTINGS});
    if (ok) {
        done(res, ctx, cid, SETTINGS, t('people-withdrawn', {label}));
    }
}


// POST /manage/people/role (person, role, teams): the member's new role (for Team its teams, at
// least one), logged "Role changed: <name> is now <role>" (whom: the person). The same grant again
// changes nothing. Refused (nothing changes): a person no longer in the club (409), the last Club
// person given the Team role (409, checked in the write), a grant checkGrant refuses (400). The
// change counts from the person's next request (manage.mjs checks the role on every one). A role
// other than Club drops the club's delete confirmations the person asked for and the invites it
// made, in the same write (members.mjs dropDeleteLinks, dropInvitesBy): its links never work again,
// also after the Club role comes back.
function role(req, res, ctx, cid, form) {
    const pid = field(form, 'person');
    const club = ctx.store.get(cid);
    const member = memberOf(club, pid);
    if (member === null) {
        refused(res, ctx, cid, new ClubError('not-member'));
        return;
    }
    const wanted = {role: field(form, 'role'), teams: form.getAll('teams')};
    const name = nameOf(ctx, pid);
    let grant;
    try {
        grant = checkGrant(club, wanted);
    } catch (e) {
        refused(res, ctx, cid, e);
        return;
    }
    if (grant.role === member.role && grant.teams.join('\n') === member.teams.join('\n')) {
        done(res, ctx, cid, SETTINGS, t('people-role-same', {name, label: roleLabel(club, grant)}));
        return;
    }
    const at = iso(ctx.now);
    let label = '';
    try {
        ctx.store.change(cid, c => {
            const m = setGrant(c, pid, wanted, ctx.now);
            if (m.role !== 'club') {
                dropDeleteLinks(c, pid);
                dropInvitesBy(c, pid, {now: ctx.now, by: ctx.pid});
            }
            label = roleLabel(c, m);
            addLog(c, {at, what: 'role', whom: pid, label, by: ctx.pid});
        });
    } catch (e) {
        refused(res, ctx, cid, e);
        return;
    }
    done(res, ctx, cid, SETTINGS, t('people-role-done', {name, label}));
}


// POST /manage/people/remove (person, confirm). Without confirm=1 it asks first (the no-script path
// of the card's in-place confirm), naming the person; nothing changes. Then, in one write of the club
// and the person (store.changeTogether): the membership goes with the club's delete confirmations the
// person asked for and the invites it made (dropDeleteLinks, dropInvitesBy), the club logs
// "Removed: <name>" (whom),
// the person's usedAt is now and, when that leaves it in no club (active, pending or trashed), its
// idleFrom too (the sweep of unused accounts counts from then). The person loses the club with its
// next request: an open page's POST gets 403. Refused (nothing changes, 409): a person no longer in
// the club, the last Club person (also in the write: two pages drawn while both were Club).
function remove(req, res, ctx, cid, form) {
    const {store, now} = ctx;
    const pid = field(form, 'person');
    const club = store.get(cid);
    if (memberOf(club, pid) === null) {
        refused(res, ctx, cid, new ClubError('not-member'));
        return;
    }
    if (isLastClub(club, pid)) {
        refused(res, ctx, cid, new ClubError('last-club'));
        return;
    }
    const name = nameOf(ctx, pid);
    if (field(form, 'confirm') !== '1') {
        html(res, 200, confirmPage(club, {...frameOf(ctx, cid), here: placePath(SETTINGS), kicker: club.name,
            trail: [{href: placePath(SETTINGS), label: t('tp-club-settings')}], heading: t('ask-people-remove', {name, club: club.name}),
            words: t('people-remove-confirm', {name, club: club.name}), action: '/manage/people/remove', fields: {person: pid},
            button: t('people-remove-yes', {name}), back: {href: placePath(SETTINGS), label: t('cs-back')}}));
        return;
    }
    const at = iso(now);
    const exists = store.person(pid) !== null;
    const alone = exists && !store.inOtherClub(pid, cid);
    try {
        store.changeTogether({pid: exists ? pid : null, cids: [cid]}, ({person, clubs}) => {
            const c = clubs.get(cid);
            removeMember(c, pid);
            dropDeleteLinks(c, pid);
            dropInvitesBy(c, pid, {now, by: ctx.pid});
            addLog(c, {at, what: 'removed', whom: pid, by: ctx.pid});
            if (person !== null) {
                person.usedAt = at;
                if (alone) {
                    person.idleFrom = at;
                }
            }
        });
    } catch (e) {
        refused(res, ctx, cid, e);
        return;
    }
    done(res, ctx, cid, SETTINGS, t('people-removed', {name, club: club.name}));
}


// The urlencoded forms of the People card: path -> handler(req, res, ctx, cid, form).
export const PEOPLE_FORMS = {
    '/manage/people/invite': invite,
    '/manage/people/withdraw': withdraw,
    '/manage/people/role': role,
    '/manage/people/remove': remove,
};
