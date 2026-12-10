// The club settings /manage/settings (spec §5.2 "Club section", §5.4): the club's name and zone
// (races spec §4c: every weekly team has its own race day) and the unit of the pull targets (team
// cockpit spec §7), who gets the plans (open, or private with the rider code; only when it can
// change) and "Get help from the operator" (support.mjs; the signed-in person's own address, ways and
// devices are on Your account, /account: account.mjs); then the "Records"
// band: the recordings per rider file with the quota, grouped by team and the session's local day,
// the activity (the newest entries, the rest folded), Remove a rider; and Delete club (user, 23 Nov
// 2026: that order; every hint one line, the rest in a closed "More" fold). The People card (captain
// accounts) comes after the club's card: every member with name and role (and, for the Club role,
// address), the Club role's forms (Invite, change role, Remove, Withdraw; manage-people.mjs). The page never reloads itself. A new rider code, Make private, Remove a rider and (with a race within 7 days)
// another zone ask first in their place (UI panel wave 2), and the server asks without the script.
// Also the rider code page, the answer of /manage/code that shows the code once, and the invite link
// page, the answer of an invite without an address that shows its link once. Pure: it
// reads the club and the recordings it is given, and the clock is passed in. Every value goes
// through esc().
import {esc, t, maskAddress, retentionText} from './pages.mjs';
import {captainPage, th, flashBlock, hidden, postForm, armForm, sevLine, placeNav, footer, moreFold} from './ui.mjs';
import {roleLabel, isLastClub} from './members.mjs';
import {ic} from './icons.mjs';
import {atLabel, nameOf, raceWithin} from './team-view.mjs';
import {isPrivate} from './club.mjs';
import {formatRiderCode} from './ids.mjs';
import {localDay, localHHMM} from './time.mjs';
import {zoneSelect} from './web.mjs';
import {decodeEntities} from '../pages/src/engine/plan.mjs';
import {supportOf, SUPPORT_NOTE_MAX} from './support.mjs';

const MB = 1024 * 1024;
// The activity shows this many entries, newest first; the rest are folded.
const LOG_SHOWN = 6;
// The log entries with words of their own (T['log-' + what]); any other shows its raw `what`.
const LOG_WORDS = new Set([
    'upload', 'live', 'delete', 'unpin', 'undo', 'back', 'discard', 'team-add', 'team-rename', 'team-start', 'race-start', 'race-link', 'race-link-dropped',
    'race-link-newer-dropped', 'race-move', 'plan-rename', 'team-kind', 'team-delete',
    'push-link',
    'club-rename', 'club-tz', 'club-weekday', 'unit',
    'rider-remove', 'code-on', 'code-new', 'code-off', 'link-opened', 'admin-link', 'address-changed', 'club-restored', 'club-deleted',
    'support-on', 'support-off', 'operator-opened', 'operator-address', 'operator-invite',
    'device-signin', 'device-signin-discord', 'device-end', 'device-end-others', 'device-expired', 'device-over', 'discord-linked', 'discord-unlinked',
    'discord-moved', 'discord-replaced',
    'left', 'invite', 'invite-withdrawn', 'joined', 'role', 'removed',
]);
const SETTINGS_PATH = '/manage/settings';


// "Targets in" W/kg or watts (team cockpit spec §7): the unit of the captain pages' rider tables.
function unitFields(club) {
    const unit = club.targetUnit === 'watts' ? 'watts' : 'wkg';
    const choice = value => `<label class="choice"><input type="radio" name="unit" value="${value}"${unit === value ? ' checked' : ''}>`
        + `<span><strong>${esc(t(`set-unit-${value}`))}</strong></span></label>`;
    return `<fieldset class="choices"><legend>${esc(t('set-unit'))}</legend>
        ${choice('wkg')}
        ${choice('watts')}
      </fieldset>`;
}


// The club's name, zone and target unit. Another zone while a race of the club is within 7 days asks first in
// its place (S11; the server asks too). Old 'club-weekday' log entries keep their words (LOG_WORDS).
function clubCard(club, cfg, typed, now) {
    const fields = `
      <label class="field">${esc(t('name-label'))}<input name="name" value="${esc(typed?.name ?? club.name)}" maxlength="60" required autocomplete="off"></label>
      <label class="field">${esc(t('register-tz-label'))} <span class="hint">${esc(t('cs-tz-hint'))}</span>
        ${zoneSelect(cfg, club.tz, club.tz)}</label>
      ${unitFields(club)}
      `;
    const form = raceWithin(club, null, now)
        ? armForm('/manage/club', {}, {key: 'tz', body: fields, button: t('manage-club-save'), cls: 'btn primary', formCls: 'stack',
            when: {when: 'changed', field: 'tz'}, words: t('cs-tz-confirm', {club: club.name}), yes: t('cs-tz-yes')})
        : `<form class="stack" method="post" action="/manage/club">${fields}<button class="btn primary" type="submit">${esc(t('manage-club-save'))}</button>
    </form>`;
    return `<section class="card" aria-labelledby="club-h">
    <h2 id="club-h">${esc(t('manage-club-heading'))}</h2>
    ${form}
  </section>`;
}


// Open or private, and what the captain can do about it. Without CODE_SECRET no code can be made,
// but a club still private can be made open (F11); an open club then has nothing to change, so the
// card goes (user, 23 Nov 2026: it would only say that private clubs are off).
function whoCard(club, cfg, now, operator) {
    const priv = isPrivate(club);
    if (!cfg.codeSecret && !priv) {
        return '';
    }
    if (operator) {
        return notOperator('who-h', t('cs-who'));
    }
    const off = postForm('/manage/code', {action: 'off'}, t('private-off'), {cls: 'btn secondary', icon: 'users'});
    const out = [priv ? sevLine('neutral', 'lock', t('private-private')) : sevLine('neutral', 'users', t('private-open'))];
    if (!cfg.codeSecret) {
        out.push(`<p class="hint">${esc(t('private-disabled'))}</p>`);
        if (priv) {
            out.push(`<div class="btnrow">${off}</div>`);
        }
    } else if (priv) {
        const at = Date.parse(club.riderCode.setAt);
        if (Number.isFinite(at)) {
            out.push(`<p class="hint">${esc(t('cs-code-made', {at: atLabel(at, now, club.tz)}))}</p>${moreFold(t('cs-code-more'), t('ui-more-about', {topic: t('cs-who')}))}`);
        }
        out.push(`<div class="btnrow">
      ${armForm('/manage/code', {action: 'new', setAt: club.riderCode.setAt}, {key: 'code-new', button: t('cs-new-code'), cls: 'btn secondary danger-text',
        words: t('code-confirm'), yes: t('private-new'), yesCls: 'btn danger'})}
      ${off}
    </div>`);
    } else {
        // S2: as New rider code, it asks first, with the race-day warning
        out.push(armForm('/manage/code', {action: 'on'}, {key: 'code-on', button: t('private-on'), cls: 'btn secondary danger-text', icon: 'lock',
            words: t('private-on-confirm', {club: club.name}), yes: t('private-on-yes'), yesCls: 'btn danger'}));
    }
    return `<section class="card" aria-labelledby="who-h">
    <h2 id="who-h">${esc(t('cs-who'))}</h2>
    ${out.join('\n    ')}
  </section>`;
}


// A card of the captain's own in the operator view (support.mjs): its heading and why there is no
// form.
function notOperator(id, heading) {
    return `<section class="card" aria-labelledby="${id}">
    <h2 id="${id}">${esc(heading)}</h2>
    <p class="hint">${esc(t('op-not-here'))}</p>
  </section>`;
}


// "Get help from the operator" (support.mjs): Allow the operator in, with an optional one-line note;
// while on, until when (the club's zone, its day) with the note and Stop, and the form again (it
// renews to 7 days from now and replaces the note). The captain's own: not in the operator view.
function helpCard(club, now, operator) {
    if (operator) {
        return notOperator('help-h', t('help-heading'));
    }
    const on = supportOf(club, now);
    const state = on === null ? '' : `${sevLine('neutral', 'info', t('help-on', {day: localDay(on.until, club.tz)}))}
    ${on.note ? `<p class="value">${esc(t('help-note-shown', {note: on.note}))}</p>
    ` : ''}<div class="btnrow">${postForm('/manage/support/stop', {}, t('help-stop'), {cls: 'btn secondary'})}</div>
    `;
    return `<section class="card" aria-labelledby="help-h">
    <h2 id="help-h">${esc(t('help-heading'))}</h2>
    ${state}<form class="inline-form" method="post" action="/manage/support">
      <label class="field">${esc(t('help-note-label'))}<input type="text" name="note" maxlength="${SUPPORT_NOTE_MAX}" autocomplete="off" placeholder="${esc(t('help-note-placeholder'))}"${on?.note ? ` value="${esc(on.note)}"` : ''}></label>
      <button class="btn secondary" type="submit">${esc(t('help-allow'))}</button>
    </form>
    <p class="hint">${esc(t(on === null ? 'help-hint' : 'help-renew-hint'))}</p>${moreFold(t('help-more'), t('ui-more-about', {topic: t('help-heading')}))}
  </section>`;
}


// The role choice of the Invite form and of a member's role form: Club or Team (`grant`'s role
// checked; Team by default) and the club's teams as boxes (`grant`'s ticked), for the Team role.
function roleFields(club, grant = {role: 'team', teams: []}) {
    const radio = r => `<label class="choice"><input type="radio" name="role" value="${r}"${grant.role === r ? ' checked' : ''}>`
        + `<span><strong>${esc(t(`people-role-${r}`))}</strong> <span>${esc(t(`people-role-${r}-hint`))}</span></span></label>`;
    const box = slug => `<label class="choice"><input type="checkbox" name="teams" value="${esc(slug)}"${grant.teams.includes(slug) ? ' checked' : ''}>`
        + `<span>${esc(club.teams[slug].name)}</span></label>`;
    const slugs = Object.keys(club.teams);
    return `<fieldset class="choices"><legend>${esc(t('people-role'))}</legend>${radio('club')}${radio('team')}</fieldset>${slugs.length ? `
      <fieldset class="choices"><legend>${esc(t('people-teams'))}</legend>${slugs.map(box).join('')}</fieldset>` : ''}`;
}


// A member's row: name ("(you)" on the signed-in person's own), for the Club role its address, and
// its role ('Team (Rollers)'). With `forms` (the Club role, not the operator view, and not on the
// row of the last Club person) Change role in a fold and Remove, which asks first in its place.
function personRow(club, m, {me, addresses, forms}) {
    const name = m.name ?? t('people-someone');
    const you = m.pid === me ? ` <span class="hint">${esc(t('people-you'))}</span>` : '';
    const label = roleLabel(club, m);
    const meta = addresses && m.email ? `${m.email} · ${label}` : label;
    const head = `<div><p class="nm">${esc(name)}${you}</p><p class="meta">${esc(meta)}</p></div>`;
    if (!forms) {
        return `<li>${head}</li>`;
    }
    const remove = armForm('/manage/people/remove', {person: m.pid}, {key: `rm-${m.pid}`, button: t('people-remove'), sr: name,
        cls: 'btn secondary danger-text small', words: t('people-remove-confirm', {name, club: club.name}), yes: t('people-remove-yes', {name}),
        yesCls: 'btn danger small'});
    return `<li>${head}<span class="rowbtns">${remove}</span>
        <details class="fold"><summary class="btn quiet small">${esc(t('people-change'))}<span class="sr"> ${esc(t('people-change-sr', {name}))}</span></summary>
        <form class="stack" method="post" action="/manage/people/role">${hidden({person: m.pid})}
          ${roleFields(club, m)}
          <button class="btn secondary" type="submit">${esc(t('people-save'))}</button>
        </form></details></li>`;
}


// The Invite form in an overlay (user, 2 Dec 2026: nobody found it in the card): a native popover,
// so no script is needed to open or close it (its button in the People card's head, Close, Esc, a
// click outside). Its heading, the role (Club or Team), the teams for the Team role, the optional
// address, Invite and the More fold. `typed` ({role, teams, email}, as posted) fills it again after a
// refused invite, whose message (`flash`) it shows on top. `open` draws it with data-open, which
// client.mjs shows on load (a refused invite, ?invite=1 from the hub); without the script the page's
// flash says what went wrong and the button opens the form. client.mjs puts the focus on the dialog
// at every open (a screen reader announces it); closing gives it back to the button that opened it.
// (No `autofocus` attribute: Chrome then logs "Autofocus processing was blocked" on every page load
// where something already has the focus.)
function inviteSheet(club, {typed, open, flash}) {
    const grant = typed === null ? undefined : {role: typed.role, teams: typed.teams};
    const msg = typed !== null && flash?.kind === 'err' ? `
      <div class="flash err">${ic('alert')}<p>${esc(flash.text)}</p></div>` : '';
    return `<section class="sheet" id="invite-sheet" popover role="dialog" aria-labelledby="invite-h" tabindex="-1"${open ? ' data-open' : ''}>
      <header class="sheet-head"><h2 id="invite-h">${esc(t('people-invite-heading'))}</h2>`
        + `<button class="btn quiet small" type="button" popovertarget="invite-sheet" popovertargetaction="hide">${ic('x')}${esc(t('people-invite-close'))}</button></header>${msg}
      <form class="stack" method="post" action="/manage/people/invite">
      ${roleFields(club, grant)}
      <label class="field">${esc(t('people-invite-email'))} <span class="hint">${esc(t('people-invite-email-hint'))}</span><input type="email" name="email" maxlength="254" autocomplete="off"${typed?.email ? ` value="${esc(typed.email)}"` : ''}></label>
      <button class="btn primary" type="submit">${esc(t('people-invite-button'))}</button>
      </form>${moreFold(t('people-invite-more'), t('ui-more-about', {topic: t('people-heading')}))}
    </section>`;
}


// People (captain accounts spec "Invites"): every member (`people`: [{pid, role, teams, name, email}]
// in the club's order; a person gone since has no name) with its role. The Club role sees the
// addresses, "Invite someone" in the card's head (the form in its overlay, inviteSheet: `invite`
// {typed, open, flash}), Change role and Remove on every row but the last Club person's (the server
// refuses those anyway), and the open invites (`invites`: openInvites, newest first) with the role,
// the address masked (or "link"), the day it ends and Withdraw. A Team person sees names and roles
// only: no address, no form, no invites. The operator view sees the Club role's card read only, with
// the addresses, and no Invite.
function peopleCard(club, {people, invites, me, isClub, operator, invite = {typed: null, open: false, flash: null}}) {
    const forms = isClub && !operator;
    const rows = people.map(m => personRow(club, m, {me: operator ? null : me, addresses: isClub, forms: forms && !isLastClub(club, m.pid)}));
    const list = `<ul class="rows people">
      ${rows.join('\n      ')}
    </ul>`;
    const head = `<h2 id="people-h">${esc(t('people-heading'))}</h2>`;
    if (!isClub) {
        return `<section class="card" aria-labelledby="people-h">
    ${head}
    ${list}
    <p class="hint">${esc(t('people-team-hint'))}</p>
  </section>`;
    }
    const open = invites.map(inv => {
        const label = roleLabel(club, inv);
        const to = inv.to ? maskAddress(inv.to) : t('people-open-link');
        const line = `${label} · ${to} · ${t('people-open-until', {day: localDay(Date.parse(inv.expiresAt), club.tz)})}`;
        const btn = forms ? `<span class="rowbtns">${postForm('/manage/people/withdraw', {invite: inv.id}, t('people-withdraw'),
            {cls: 'btn secondary small', sr: t('people-withdraw-sr', {label})})}</span>` : '';
        return `<li><p>${esc(line)}</p>${btn}</li>`;
    });
    const openList = open.length ? `<ul class="rows">
      ${open.join('\n      ')}
    </ul>` : `<p class="hint">${esc(t('people-open-none'))}</p>`;
    if (!forms) {
        return `<section class="card" aria-labelledby="people-h">
    ${head}
    ${list}
    <p class="hint">${esc(t('op-not-here'))}</p>
    <h3>${esc(t('people-open'))}</h3>
    ${openList}
  </section>`;
    }
    const button = `<button class="btn secondary small" type="button" popovertarget="invite-sheet" aria-haspopup="dialog">${ic('plus')}${esc(t('people-invite-open'))}</button>`;
    return `<section class="card" aria-labelledby="people-h">
    <div class="card-head">${head}${button}</div>
    ${inviteSheet(club, invite)}
    ${list}
    <h3>${esc(t('people-open'))}</h3>
    ${openList}
  </section>`;
}


// Remove a rider (GDPR): asks first in its place, naming the Zwift ID typed (the script fills it in;
// S13), and the server's confirm page names the rider it found.
function riderCard(club) {
    const field = `
      <label class="field">${esc(t('rider-label'))}<input type="text" name="zwiftId" inputmode="numeric" pattern="[0-9]{1,12}" maxlength="12" required autocomplete="off"></label>
      `;
    const who = th('rider-who-id', {id: '<span data-arm-fill="zwiftId"></span>'});
    return `<section class="card" aria-labelledby="rm-h">
    <h2 id="rm-h">${esc(t('rider-heading'))}</h2>
    ${armForm('/manage/rider/remove', {}, {key: 'rider', body: field, button: t('rider-button'), cls: 'btn secondary danger-text', formCls: 'inline-form',
        wordsHtml: th('rider-confirm', {who, club: esc(club.name)}), yes: t('rider-yes'), yesCls: 'btn danger'})}
    <p class="hint">${esc(t('rider-hint'))}</p>${moreFold(t('rider-more'), t('ui-more-about', {topic: t('rider-heading')}))}
  </section>`;
}


// Zwift ID -> display name, from any of the club's plans (the operator's recordings page too).
export function riderNames(club) {
    const names = new Map();
    for (const sheet of Object.values(club.sheets)) {
        for (const list of [sheet.json?.riders, sheet.json?.roster]) {
            for (const [aid, r] of Object.entries(list && typeof list === 'object' ? list : {})) {
                const name = decodeEntities(r?.name).trim();
                if (name && !names.has(aid)) {
                    names.set(aid, name);
                }
            }
        }
    }
    return names;
}


// The recordings (logs.list: newest session first) grouped by team and the session's local day,
// each group where its newest file is.
function recordingsCard(club, cfg, {files, bytes}) {
    const quota = t('rec-quota', {used: (bytes / MB).toFixed(1), quota: Math.round(cfg.logMaxCircle / MB)});
    const head = `<div class="card-head"><h3 id="rec-h">${esc(t('rec-heading'))}</h3><p class="count">${esc(quota)}</p></div>`;
    if (!files.length) {
        return `<section class="card" aria-labelledby="rec-h">
    ${head}
    <p class="hint">${esc(t('rec-none'))}</p>
  </section>`;
    }
    const names = riderNames(club);
    const groups = new Map();
    for (const f of files) {
        const day = localDay(f.session, club.tz);
        const key = `${f.slug}/${day}`;
        if (!groups.has(key)) {
            groups.set(key, {title: t('rec-group', {team: nameOf(club, f.slug), day}), day, files: []});
        }
        groups.get(key).files.push(f);
    }
    // Delete asks first in its place (review I1, UI panel wave 2: no destructive action on one press)
    const row = (f, day) => {
        const rider = names.get(f.athlete) ?? f.athlete;
        const time = localHHMM(f.session, club.tz);
        const meta = t('rec-meta', {time, kb: Math.ceil(f.size / 1024)});
        return `<li><div><p>${esc(rider)}</p><p class="meta">${esc(meta)}</p></div>
          <span class="rowbtns">${armForm('/manage/logs/delete', {slug: f.slug, file: f.file}, {key: `rec-${f.file.replace(/[^0-9a-z]/gi, '')}`,
            button: '', icon: 'trash', sr: t('rec-delete', {rider, day}), cls: 'btn secondary danger-text small',
            words: t('rec-delete-confirm', {rider, day, time}), yes: t('rec-delete-yes'), yesCls: 'btn danger small'})}</span></li>`;
    };
    const items = [...groups.values()].map(g => `<li class="recgroup"><p class="nm">${esc(g.title)}</p>
        <ul class="rows">${g.files.map(f => row(f, g.day)).join('\n        ')}</ul></li>`);
    return `<section class="card" aria-labelledby="rec-h">
    ${head}
    <ul class="recs">
      ${items.join('\n      ')}
    </ul>
    <p class="hint">${esc(retentionText('rec-hint', cfg.logRetentionDays))}</p>${moreFold(t('rec-more'), t('ui-more-about', {topic: t('rec-heading')}))}
  </section>`;
}


// One line of the activity: its time, its team, "Lena: " when a person who still exists did it (its
// name now, from `names`: pid -> name; a line by a person gone since reads without one), and the
// words of its `what` ({whom}: the person it names, by name, or "someone" once that person is gone).
// Old lines (no `by`) keep their words.
function logItem(club, e, now, names) {
    const at = Date.parse(e.at);
    const label = e.label ?? '';
    // setStart logs an empty label when the start time was cleared
    const cleared = e.what === 'team-start' && label === '';
    // the unit's entry names it as the settings do ('W/kg', 'Watts')
    const unit = e.what === 'unit' ? t(label === 'watts' ? 'set-unit-watts' : 'set-unit-wkg') : null;
    // the help allowed names its end as the card does, in the club's zone now ('Thu 26 Nov')
    const until = e.what === 'support-on' ? Date.parse(label) : NaN;
    const whom = typeof e.whom === 'string' ? names.get(e.whom) ?? t('log-someone') : null;
    const words = cleared ? t('log-team-start-cleared') : LOG_WORDS.has(e.what)
        ? t(`log-${e.what}`, {label: Number.isFinite(until) ? localDay(until, club.tz) : label, unit, ...(whom === null ? {} : {whom})}) : String(e.what);
    const team = e.team ? th('log-team', {team: `<span class="team">${esc(nameOf(club, e.team))}</span>`}) : '';
    const name = typeof e.by === 'string' ? names.get(e.by) : undefined;
    const by = name === undefined ? '' : esc(t('log-by', {name}));
    return `<li><time>${esc(Number.isFinite(at) ? atLabel(at, now, club.tz) : '')}</time><span>${team}${by}${esc(words)}</span></li>`;
}


// The names of the people the log's lines name (their `by` and `whom`), as they are now: pid ->
// name; a person who no longer exists is not in it. `person(pid)` is store.person.
export function logNames(club, person) {
    const names = new Map();
    for (const e of club.log) {
        for (const pid of [e?.by, e?.whom]) {
            if (typeof pid === 'string' && !names.has(pid)) {
                const p = person(pid);
                if (p) {
                    names.set(pid, p.name);
                }
            }
        }
    }
    return names;
}


// The newest LOG_SHOWN entries of `log` (the club's, or a Team person's lines of its teams), then
// the rest in a <details>.
function activityCard(club, log, now, names) {
    const head = `<h3 id="act-h">${esc(t('log-heading'))}</h3>`;
    if (!log.length) {
        return `<section class="card" aria-labelledby="act-h">
    ${head}
    <p class="hint">${esc(t('log-none'))}</p>
  </section>`;
    }
    const items = [...log].reverse().map(e => logItem(club, e, now, names));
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


function dangerZone(club, recordings, operator, person) {
    const del = t('cs-delete', {club: club.name});
    if (operator) {
        return `<section class="danger-zone" aria-labelledby="dz">
    <h2 id="dz">${ic('trash')}${esc(del)}</h2>
    <p>${esc(t('op-not-here'))}</p>
  </section>`;
    }
    const teams = Object.keys(club.teams).length;
    const plans = new Set(Object.values(club.sheets).map(s => s.plan)).size;
    const files = recordings.files.length;
    const body = t('cs-delete-body', {
        teams: teams === 1 ? t('cs-delete-teams-one') : t('cs-delete-teams', {n: teams}),
        plans: plans === 1 ? t('cs-delete-plans-one') : t('cs-delete-plans', {n: plans}),
        recordings: files === 1 ? t('cs-delete-recordings-one') : t('cs-delete-recordings', {n: files}),
        masked: maskAddress(person?.email ?? ''),
    });
    return `<section class="danger-zone" aria-labelledby="dz">
    <h2 id="dz">${ic('trash')}${esc(del)}</h2>
    <p>${esc(body)}</p>
    ${postForm('/manage/delete', {}, t('cs-delete-open'), {cls: 'btn secondary danger-text', icon: 'trash'})}
  </section>`;
}


// The club settings. For a Team person (`role` 'team', `teams` its slugs: frameOf's) only the
// activity of its teams (the lines whose team is one of them); the club's cards (name and zone, who
// gets the plans, the help card, the recordings, Remove a rider) and the danger zone are the Club
// role's; People (peopleCard) is everyone's, read only with names and roles for Team. `people`
// (the members with their names and addresses now) and `invites` (openInvites) draw it. `names`
// (logNames: pid -> name now) names who did each line. `person` is the signed-in
// person (null in the operator view: Delete club names its masked address). `recordings` is
// {files: logs.list(cid), bytes: logs.circleBytes(cid)}; `typed`
// ({name}, as posted) fills the club form again after a refused rename. `seen` and `others`:
// captainPage's; the footer at the end of the page shows on phones only (the sidebar has it from
// 1024 px); from 1024 px the breadcrumb names the club above the title (the back bar does on
// phones). From 1180 px (user, 23 Nov 2026) the page has the team page's width and its cards flow
// into as many columns as fit (.setcols, CSS columns, in the page's order down each column; a card
// never splits; below 1180 px the box gives its cards to the page), the danger zone last at the
// whole width. The Invite overlay (inviteSheet) is drawn open after a refused invite (`typed`
// {invite: {role, teams, email}}, as posted, with the refusal's `flash`) and with `inviteOpen` (GET
// ?invite=1, the hub's Invite someone).
export function settingsPage(club, {now, seen, others = [], operator = null, teams = null, role = 'club', person = null, cfg, recordings, flash = null, typed = null,
    names = new Map(), people = [], invites = [], inviteOpen = false}) {
    const nav = placeNav(club, [{label: t('tp-club-settings')}]);
    const isClub = role === 'club';
    const invTyped = typed?.invite ?? null;
    const invite = {typed: invTyped, open: inviteOpen || invTyped !== null, flash};
    const team = peopleCard(club, {people, invites, me: person?.id ?? null, isClub, operator, invite});
    const cards = isClub ? [clubCard(club, cfg, typed, now), team, whoCard(club, cfg, now, operator), helpCard(club, now, operator)] : [team];
    const log = isClub ? club.log : club.log.filter(e => typeof e?.team === 'string' && (teams ?? []).includes(e.team));
    const main = `<main class="page settings" id="main">
  ${nav.crumbs}
  <header class="pagehead"><h1>${esc(t('tp-club-settings'))}</h1></header>
  ${flashBlock(flash)}
  <div class="setcols">
  ${cards.filter(Boolean).join('\n  ')}
  <h2 class="band">${esc(t('cs-records'))}</h2>
  ${isClub ? `${recordingsCard(club, cfg, recordings)}
  ` : ''}${activityCard(club, log, now, names)}
  ${isClub ? riderCard(club) : ''}
  </div>
  ${isClub ? dangerZone(club, recordings, operator, person) : ''}
  ${footer({club: club.name, others, operator})}
</main>`;
    return captainPage(club, {now, seen, others, operator, teams, here: SETTINGS_PATH, bar: nav.bar, main, cls: 'formpage clubpage'});
}


function backToSettings() {
    return `<a class="btn quiet" href="${SETTINGS_PATH}">${ic('left')}${esc(t('cs-back'))}</a>`;
}


// The new rider code, shown this once (spec §5.2). Only this answer holds it: it never goes into a
// URL, a log, a cookie or a later page. The copy button needs the script, so it ships hidden. The
// page never reloads itself. `now`, `seen`, `others`: captainPage's.
export function codePage(club, code, {now, seen, others, operator = null, teams = null}) {
    const formatted = formatRiderCode(code);
    const shown = th('code-shown', {club: esc(club.name), code: `<code>${esc(formatted)}</code>`});
    const {crumbs} = placeNav(club, [{href: SETTINGS_PATH, label: t('tp-club-settings')}, {label: t('cs-code-heading')}], {back: false});
    const main = `<main class="page" id="main">
  ${crumbs}
  <header class="pagehead"><p class="kicker">${esc(club.name)}</p><h1>${esc(t('cs-code-heading'))}</h1></header>
  <div class="flash ok" role="status">${ic('checkCircle')}<p>${shown}</p></div>
  <section class="card stack">
    <button type="button" class="btn primary" data-js data-copy="${esc(formatted)}" data-copied="${esc(t('cs-copied'))}" hidden>${esc(t('cs-copy'))}</button>
    ${backToSettings()}
  </section>
</main>`;
    return captainPage(club, {now, seen, others, operator, teams, here: SETTINGS_PATH, main, cls: 'formpage', needsScript: false});
}


// The invite link (`link`, <PUBLIC_URL>/i/<token>) of an invite without an address, for the role
// `label` ('Team (Rollers)'), shown this once: only this answer holds it (no-store, as every page),
// never a URL, a log, a cookie or a later page. The copy button needs the script, so it ships
// hidden. The page never reloads itself. `now`, `seen`, `others`: captainPage's.
export function invitePage(club, {link, label}, {now, seen, others, operator = null, teams = null}) {
    const shown = th('invite-link-shown', {club: esc(club.name), label: esc(label), link: `<code>${esc(link)}</code>`});
    const {crumbs} = placeNav(club, [{href: SETTINGS_PATH, label: t('tp-club-settings')}, {label: t('invite-link-heading')}], {back: false});
    const main = `<main class="page" id="main">
  ${crumbs}
  <header class="pagehead"><p class="kicker">${esc(club.name)}</p><h1>${esc(t('invite-link-heading'))}</h1></header>
  <div class="flash ok" role="status">${ic('checkCircle')}<p>${shown}</p></div>
  <section class="card stack">
    <p class="hint">${esc(t('invite-link-hint'))}</p>
    <button type="button" class="btn primary" data-js data-copy="${esc(link)}" data-copied="${esc(t('cs-copied'))}" hidden>${esc(t('invite-link-copy'))}</button>
    ${backToSettings()}
  </section>
</main>`;
    return captainPage(club, {now, seen, others, operator, teams, here: SETTINGS_PATH, main, cls: 'formpage', needsScript: false});
}
