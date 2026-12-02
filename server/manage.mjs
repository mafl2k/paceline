// The club's own routes, /manage* (spec §5.2, §5.4): the team picker, the upload page and the intake
// (upload-page.mjs; the inbox routes with Store and Discard are manage-inbox.mjs), the club's delete
// (confirmed by mail to the person who pressed it; /t/ in web.mjs), log out (it ends this browser's
// device on the server; the person's own address, devices and ways are on Your account, /account:
// account.mjs), and the forms
// of the team pages (manage-teams.mjs) and of the club settings (manage-club.mjs; its People card's:
// manage-people.mjs), the team page (the
// team cockpit, manage-cockpit.mjs) with its settings and the new-team page (team-page.mjs), the old
// URLs of a plan's page and of the Store a plan page (each a 303 to the team page, team cockpit spec
// §8), and the club settings (settings-page.mjs), and Leave of the operator view (support.mjs). Every
// request but Leave and Log out passes clubGate (web.mjs) first: a GET
// without a working sign-in goes to the start page, a POST must come from this site and carry
// one. Only GET /manage, a team page and its settings, the new-team page, the club settings, the
// upload page and the old URLs are GETs; nothing a GET answers changes the club. Handlers re-read the
// club from the store after any await: store.change replaces the club object. Every route checks the
// person's role in the club (captain accounts: Club, or Team in its teams; FORM_ROLES for the forms,
// members.mjs allowed): a request the role does not allow answers 403 with the hub and changes
// nothing.
import {readBody, BODY_MS, HttpError, html, parseForm, parseMultipart, sameOrigin} from './http.mjs';
import {t, T, maskAddress} from './pages.mjs';
import {
    clubGate, principal, noLonger, redirect, methodNotAllowed, confirmByMail,
    FORM_BYTES, refuseCrossSite, endOperator, renewSignIn, logOut, clearDeadOperator,
} from './web.mjs';
import {uploadPage} from './upload-page.mjs';
import {ClubError, checkPlan, addEntry, addLog, MAX_RIDERS} from './club.mjs';
import {isSlug, randomId} from './ids.mjs';
import {readSource, importSources, PlanError} from '../pages/src/engine/plan.mjs';
import {renderTeams, settingsAnswer, frameOf, clubErrorText, field, done, refuse, attempt, planOf, postedClub, actingAs} from './manage-page.mjs';
import {allowed} from './members.mjs';
import {takeFlash} from './flash.mjs';
import {teamGonePage, teamSettingsPage, newTeamPage, manageNotFoundPage, cockpitPath} from './team-page.mjs';
import {TEAM_FORMS} from './manage-teams.mjs';
import {CLUB_FORMS} from './manage-club.mjs';
import {PEOPLE_FORMS} from './manage-people.mjs';
import {handleInbox} from './manage-inbox.mjs';
import {cockpitGet} from './manage-cockpit.mjs';

export {clubErrorText};

// An upload: the planner JSON (a file or pasted) as one multipart body, with the team, the plan the
// page was opened for (`forPlan`) and its race (`forDate`). The old upload form's fields (label,
// date, as, live, base, event) are still read and ignored (Ruling 9), and so is a text export (the
// text upload went, races Task 7): a page left open from before lands on the team page instead of
// a 400. The raw planner files carry more than the stored sheet keeps (at most 64 KB), so the body
// may be larger than that: 256 KB (final review I1; spec: 1 MB, as IMPORT_BODY_MAX). A raw export
// with 40 riders and all of them in the roster again is about 90 KB. Read with the 30 s form deadline.
export const UPLOAD_BYTES = 256 * 1024;
const UPLOAD_PARTS = {files: ['json', 'text'], fields: ['club', 'team', 'forPlan', 'forDate', 'paste', 'label', 'date', 'as', 'live', 'base', 'event']};
// The shape of each file, counted before any parse (final review I1: 1 MB of `{},{},…` parsed to
// ~350000 objects and cost ~57 MB of RSS): nesting levels, objects and arrays, and commas as the
// rough count of elements. The planner export of 40 riders with all of them in the roster again
// has 5 levels, ~330 objects and ~2300 commas (tests/fixtures/rollers.json, 6 riders: 5, 30, 200).
export const UPLOAD_SHAPE = {depth: 16, containers: 4000, elements: 20000};
// Uploads in flight (final review I1): one per club and 8 on the server (limits.mjs, slots in
// ctx.web.sheetUploads); the next one gets 503 with Retry-After. Over the club's parse budget
// (ctx.web.sheetParses, 10 minutes, shared with the Store form's previews) 429, to try again when
// the window has passed.
const UPLOAD_RETRY_S = 5;
const PARSE_RETRY_S = 600;


// Whether the text holds more than UPLOAD_SHAPE allows, counted outside JSON strings. Linear and
// without allocation. Up to the first point where a text is no JSON, this counts exactly what
// JSON.parse would build, so no text that passes builds more than the caps allow.
function tooComplex(text) {
    let depth = 0, containers = 0, elements = 0, inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (inString) {
            if (c === 0x5c) {           // \ : the next character is escaped
                i++;
            } else if (c === 0x22) {    // "
                inString = false;
            }
        } else if (c === 0x22) {
            inString = true;
        } else if (c === 0x7b || c === 0x5b) {  // { [
            if (++depth > UPLOAD_SHAPE.depth || ++containers > UPLOAD_SHAPE.containers) {
                return true;
            }
        } else if (c === 0x7d || c === 0x5d) {  // } ]
            depth--;
        } else if (c === 0x2c && ++elements > UPLOAD_SHAPE.elements) {  // ,
            return true;
        }
    }
    return false;
}


// The upload's size before the plan engine sees it: riders plus bench of each JSON, for the sources
// as readSource gives them (each a JSON object: checkTexts refuses anything else first). A refusal
// {code, error}, or null. Linear, so a large body of names cannot hold the server up (the cap-riders
// check in uploadSheet comes only after the import).
function oversized(sources) {
    for (const {json: v} of sources) {
        const keys = o => (o && typeof o === 'object' ? Object.keys(o) : []);
        const riders = new Set(keys(v.riders));
        const count = riders.size + keys(v.roster).filter(id => !riders.has(id)).length;
        if (count > MAX_RIDERS) {
            return {code: 'cap-riders', error: clubErrorText(new ClubError('cap-riders', {max: MAX_RIDERS, count}))};
        }
    }
    return null;
}


// The checks of the arriving files' texts before they become an entry, shared by the upload and the
// ZwiftGopher push (push.mjs), in this order: the shape of each text before any parse (too-complex),
// one parse each, each a JSON object (bad-json: a text export, an array or no JSON at all; the text
// upload went, races Task 7), their size (cap-riders) and the import (its PlanError code:
// not-a-plan, else unreadable). {ok: true, sources, imported}, or {ok: false, code, error} with the
// text the upload page shows.
export function checkTexts(texts) {
    if (texts.some(tooComplex)) {
        return {ok: false, code: 'too-complex', error: t('upload-shape')};
    }
    // the one parse of each file: the checks, the import and the entry share its object
    const sources = texts.map(readSource);
    if (sources.some(x => x.json === null)) {
        return {ok: false, code: 'bad-json', error: t('push-bad-json')};
    }
    const tooBig = oversized(sources);
    if (tooBig !== null) {
        return {ok: false, ...tooBig};
    }
    try {
        return {ok: true, sources, imported: importSources(sources)};
    } catch (e) {
        if (e instanceof PlanError) {
            const known = Object.hasOwn(T, `import-${e.code}`);
            return {ok: false, code: known ? e.code : 'unreadable', error: t(known ? `import-${e.code}` : 'import-unreadable')};
        }
        throw e;
    }
}


// GET /manage/upload?team=<slug>[&plan=<id>][&date=<date>]: the team's upload page, for a new
// version of `plan` when that is a race plan of the team, for the race of `date` (a `from` is
// ignored); 404 with the team-gone page for a team that does not exist, 403 for a team whose plans
// the person's role may not touch.
function uploadFormPage(req, res, ctx, cid) {
    const club = ctx.store.get(cid);
    const params = new URL(req.url, 'http://localhost').searchParams;
    const slug = params.get('team') ?? '';
    if (!isSlug(slug) || !Object.hasOwn(club.teams, slug)) {
        html(res, 404, teamGonePage(club, frameOf(ctx, cid)));
        return;
    }
    if (!allowed(ctx.who, 'plan', slug)) {
        notAllowed(res, ctx, cid);
        return;
    }
    html(res, 200, uploadPage(club, slug, {...frameOf(ctx, cid), plan: params.get('plan'), date: params.get('date')}));
}


// The path segment `raw` as sent, decoded ('' when it does not decode).
function decoded(raw) {
    try {
        return decodeURIComponent(raw);
    } catch {
        return '';
    }
}


// GET /manage/team/<slug>/settings (`raw`, the path segment as sent): the team's settings with its
// flash, or 404 with the team-gone page for a team that does not exist (or a segment that is no
// slug), 403 for a team not the person's (the Team role).
function teamSettingsOf(req, res, ctx, cid, raw) {
    const club = ctx.store.get(cid);
    const slug = decoded(raw);
    if (!isSlug(slug) || !Object.hasOwn(club.teams, slug)) {
        html(res, 404, teamGonePage(club, frameOf(ctx, cid)));
        return;
    }
    if (!allowed(ctx.who, 'team', slug)) {
        notAllowed(res, ctx, cid);
        return;
    }
    const flash = takeFlash(req, res, ctx, cid, `/manage/team/${slug}/settings`);
    html(res, 200, teamSettingsPage(club, slug, {...frameOf(ctx, cid), flash, push: ctx.push?.on === true}));
}


// An upload takes the club's slot in ctx.web.sheetUploads (one in flight per club, 8 on this server)
// and counts against its parse budget ctx.web.sheetParses (60 per 10 minutes, counted when the slot
// is taken; the Store form's previews count there too, manage-cockpit.mjs). `refused(status, text)`
// answers when either says no (503 with Retry-After 5, 429 with Retry-After 600), before the body is
// read; else `fn` runs with the slot and gives it back however it ends. One club's slow body holds no
// other club up. A body cut off at its deadline (408) is logged with the club id (never a Zwift ID);
// the server's handler answers an HttpError (from the body or the form).
async function withParse(res, ctx, cid, refused, fn) {
    const slots = ctx.web.sheetUploads;
    const got = slots.take(cid);
    if (got !== 'ok') {
        res.setHeader('Retry-After', String(UPLOAD_RETRY_S));
        refused(503, t(got === 'busy' ? 'upload-busy' : 'upload-busy-server'));
        return;
    }
    try {
        if (!ctx.web.sheetParses.allow(cid, ctx.now)) {
            res.setHeader('Retry-After', String(PARSE_RETRY_S));
            refused(429, t('upload-budget'));
            return;
        }
        await fn();
    } catch (e) {
        if (e instanceof HttpError && e.status === 408) {
            console.warn(`paceline-server: sheet upload of club ${cid} cut off, the body took over ${ctx.web.sheetBodyMs / 1000} s`);
        }
        throw e;
    } finally {
        slots.release(cid);
    }
}


// The body of an upload, read and checked (spec §5.2): the principal again (the link may have been
// replaced while the body came in), the form, the team, the planner JSON (the file, else the paste;
// none is upload-no-file; a text export part is ignored, races Task 7), its shape, one parse, a JSON
// object (bad-json), its size and the import, in this order (checkTexts). {ok: true, slug, forPlan,
// forDate, via, sources, imported, who}; or {ok: false, status, error, slug, forPlan, who}: 403 when the principal is gone, 409 for a page of
// another club (its club field, as postedClub in manage-page.mjs), 400 for a team that does
// not exist (slug null) or a refusal (the text the upload page shows), 403 with `role` true for a
// team whose plans the person's role may not touch (`who` the principal after the body). File content reaches a page
// only as names, escaped there. A body too large or too slow (readBody) or no form (parseMultipart)
// throws an HttpError.
async function readUpload(req, ctx, cid) {
    const body = await readBody(req, UPLOAD_BYTES, ctx.web.sheetBodyMs);
    const who = principal(req, ctx);
    if (!who || who.circle !== cid) {
        return {ok: false, status: 403, error: t('manage-no-longer'), slug: null, forPlan: null};
    }
    const parts = parseMultipart(body, req.headers['content-type'], UPLOAD_PARTS);
    // a leading BOM goes, as the mod's Blob.text() drops it
    const utf8 = buf => buf.toString('utf8').replace(/^\uFEFF/, '');
    const field = k => (parts[k] === null ? '' : utf8(parts[k]));
    // a file input left empty comes as a part without bytes (F30)
    const file = k => (parts[k] !== null && parts[k].length > 0 ? utf8(parts[k]) : null);
    if (field('club') !== cid) {
        return {ok: false, status: 409, error: t(field('club') ? 'manage-other-club' : 'out-of-date'), slug: null, forPlan: null, who};
    }
    const club = ctx.store.get(cid);
    const slug = field('team');
    if (!isSlug(slug) || !Object.hasOwn(club.teams, slug)) {
        return {ok: false, status: 400, error: t('tp-gone'), slug: null, forPlan: null, who};
    }
    if (!allowed(who, 'plan', slug)) {
        return {ok: false, status: 403, error: t('role-not-allowed'), slug, forPlan: null, who, role: true};
    }
    const forPlan = field('forPlan') || null;
    const forDate = field('forDate') || null;
    const refused = error => ({ok: false, status: 400, error, slug, forPlan, who});
    const paste = field('paste').trim() ? field('paste') : null;
    const jsonText = file('json') ?? paste;
    if (jsonText === null) {
        return refused(t('upload-no-file'));
    }
    const via = file('json') === null ? 'paste' : 'file';
    const read = checkTexts([jsonText]);
    if (!read.ok) {
        return refused(read.error);
    }
    return {ok: true, slug, forPlan, forDate, via, sources: read.sources, imported: read.imported, who};
}


// The team named by the upload's ?team= (the form's action), when it exists, else null.
function queryTeam(req, club) {
    const slug = new URL(req.url, 'http://localhost').searchParams.get('team') ?? '';
    return isSlug(slug) && Object.hasOwn(club.teams, slug) ? slug : null;
}


// The upload page of `slug` (for a new version of `plan`, for the race of `date`) with a refusal at
// its top, or the team-gone page without the team.
function refusedPage(res, ctx, cid, slug, status, text, {plan = null, date = null} = {}) {
    const club = ctx.store.get(cid);
    const flash = {kind: 'err', text};
    html(res, status, slug !== null && Object.hasOwn(club.teams, slug) ? uploadPage(club, slug, {...frameOf(ctx, cid), plan, date, flash})
        : teamGonePage(club, {...frameOf(ctx, cid), flash}));
}


// POST /manage/upload?team=<slug>[&plan=<id>][&date=<date>] (plan versions spec §5.2, §5.3): the
// intake. Busy or over the budget, the team's upload page with the refusal (for the plan and the
// race of the query: the body is not read). Every refusal of the body (too large for a plan,
// an import error, a content check, a ClubError) answers 400 with the team's upload page and the text
// at its top (for a team that does not exist, the team-gone page), and makes no entry. Otherwise the
// plan, as checkPlan strips it, becomes an inbox entry with the import warnings, and the answer is
// 303 to the team page with the entry picked (?e=<id>#panel; a `from` in the query is ignored).
// None of these pages reloads itself.
async function upload(req, res, ctx, cid) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const date = query.get('date');
    // (a team of the query the role may not touch shows no upload page: 403 with the hub)
    const busy = (status, text) => {
        const slug = queryTeam(req, ctx.store.get(cid));
        if (slug !== null && !allowed(ctx.who, 'plan', slug)) {
            notAllowed(res, ctx, cid);
            return;
        }
        refusedPage(res, ctx, cid, slug, status, text, {plan: query.get('plan'), date});
    };
    await withParse(res, ctx, cid, busy, async () => {
        const read = await readUpload(req, ctx, cid);
        if (!read.ok && read.role) {
            notAllowed(res, {...ctx, who: read.who}, cid);
            return;
        }
        if (!read.ok && read.status === 403) {
            noLonger(req, res, ctx);
            return;
        }
        if (!read.ok && read.status === 409) {
            refuse(res, ctx, cid, read.error, {status: 409});
            return;
        }
        if (!read.ok) {
            if (read.slug === null) {
                html(res, read.status, teamGonePage(ctx.store.get(cid), frameOf(ctx, cid)));
            } else {
                refusedPage(res, ctx, cid, read.slug, read.status, read.error, {plan: read.forPlan, date});
            }
            return;
        }
        const {slug, forPlan, forDate, via, imported} = read;
        const {store, now} = ctx;
        let id;
        try {
            const checked = checkPlan(imported.json, imported.text);
            id = store.change(cid, c => addEntry(c, {
                source: 'upload', team: slug, forPlan, forDate, via, json: checked.json, text: checked.text, warnings: imported.warnings, zgShare: checked.zgShare,
            }, {now, newId: () => randomId(6)}));
        } catch (e) {
            if (e instanceof ClubError) {
                refusedPage(res, ctx, cid, slug, 400, clubErrorText(e), {plan: forPlan, date});
                return;
            }
            throw e;
        }
        redirect(res, `${cockpitPath(slug)}?e=${id}#panel`);
    });
}


// GET /manage/team/<slug>/plan/<id> (`rawSlug`, `rawId`: the path segments as sent), a plan's page
// before the team cockpit (team cockpit spec §8): 303 to the team page with the plan's live version
// picked, else its newest (?v=<id>#panel), for the plan that `id` names (its plan id or any version
// id); a plan that is gone (or a segment that is no id): 303 to the team page; a team that does not
// exist: 404 with the team-gone page; a team not the person's: 403.
function oldPlanPage(req, res, ctx, cid, rawSlug, rawId) {
    const club = ctx.store.get(cid);
    const slug = decoded(rawSlug);
    if (!isSlug(slug) || !Object.hasOwn(club.teams, slug)) {
        html(res, 404, teamGonePage(club, frameOf(ctx, cid)));
        return;
    }
    if (!allowed(ctx.who, 'team', slug)) {
        notAllowed(res, ctx, cid);
        return;
    }
    const p = planOf(club, slug, decoded(rawId));
    redirect(res, p === null ? cockpitPath(slug) : `${cockpitPath(slug)}?v=${p.live ?? p.newest[0]}#panel`);
}


// The club settings are where these forms go back to; a mail that could not be sent is an error
// flash there, not a refusal.
const SETTINGS = {page: 'settings'};


// POST /manage/delete: nothing changes yet. A confirm link goes to the signed-in person's current
// address (spec §5.1): whoever pressed Delete confirms it, and only while they keep the Club role,
// so a signed-in device alone (a laptop left open) cannot delete the club.
function deleteClub(req, res, ctx, cid) {
    const person = ctx.store.person(ctx.pid);
    const sent = person !== null && confirmByMail(ctx, {cid, to: person.email}, {action: 'delete', by: ctx.pid});
    if (sent) {
        done(res, ctx, cid, SETTINGS, t('confirm-sent', {masked: maskAddress(person.email)}));
    } else {
        done(res, ctx, cid, SETTINGS, t('confirm-failed'), 'err');
    }
}


// POST /manage/upload/preview, from an upload page drawn before the Store form took the preview's
// place (Ruling 9): nothing changes; 303 to the teams with the out-of-date flash.
function previewGone(req, res, ctx, cid) {
    done(res, ctx, cid, {page: 'teams'}, t('out-of-date'), 'err');
}


// The urlencoded forms: path -> handler(req, res, ctx, cid, form).
export const FORMS = {
    '/manage/delete': deleteClub, '/manage/upload/preview': previewGone,
    ...TEAM_FORMS, ...CLUB_FORMS, ...PEOPLE_FORMS,
};


// The role table (captain accounts, spec "Roles on every route"): for every form of FORMS, what it
// asks of the person's role, as path -> (form) => [action, team] for members.mjs allowed(who,
// action, team), or null for a form that needs no role (it changes nothing of the club, or only the
// person's own). handleManage checks it after the body, with the principal as it is then, before the
// handler runs; a form whose rule says no answers 403 with the hub and "Not allowed in your role"
// and changes nothing. The Team role may do 'team', 'plan' and 'inbox' in its own teams; everything
// else here ('teams': add and delete a team, 'club', 'code', 'rider', 'records': the recordings,
// 'support', 'people': invites, roles and Remove, 'delete') is the Club role's. roles.test.mjs checks that no form is without a rule.
const teamRule = action => form => [action, field(form, 'team')];
const clubRule = action => () => [action];
const noRule = () => null;
export const FORM_ROLES = {
    '/manage/live': teamRule('plan'),
    '/manage/plan/rename': teamRule('plan'),
    '/manage/race': teamRule('plan'),
    '/manage/sheet/delete': teamRule('plan'),
    '/manage/sheet/unpin': teamRule('plan'),
    // add and delete a team are the club's; the team's own settings (rename, rhythm, start, kind,
    // New ZwiftGopher link) are its team's
    '/manage/team': form => (['add', 'delete'].includes(field(form, 'action')) ? ['teams', null] : ['team', field(form, 'team')]),
    '/manage/club': clubRule('club'),
    '/manage/code': clubRule('code'),
    '/manage/rider/remove': clubRule('rider'),
    '/manage/logs/delete': clubRule('records'),
    '/manage/support': clubRule('support'),
    '/manage/support/stop': clubRule('support'),
    '/manage/delete': clubRule('delete'),
    '/manage/people/invite': clubRule('people'),
    '/manage/people/withdraw': clubRule('people'),
    '/manage/people/role': clubRule('people'),
    '/manage/people/remove': clubRule('people'),
    // pages from before: they change nothing
    '/manage/live/undo': noRule,
    '/manage/plan/back': noRule,
    '/manage/undo': noRule,
    '/manage/upload/preview': noRule,
};


// A request the person's role does not allow: 403 with the hub (as the role sees it) and why;
// nothing changes.
function notAllowed(res, ctx, cid) {
    refuse(res, ctx, cid, t('role-not-allowed'), {status: 403});
}


// Whether the team `slug` of club `cid` exists, and the principal `who` may do `action` there
// (members.mjs allowed): 'ok'; 'gone' for a team that does not exist (the caller keeps its own
// answer, a 404); 'no' when the role does not allow it.
function teamAccess(ctx, cid, who, action, slug) {
    const club = ctx.store.get(cid);
    if (!isSlug(slug) || !Object.hasOwn(club.teams, slug)) {
        return 'gone';
    }
    return allowed(who, action, slug) ? 'ok' : 'no';
}


// What changes who owns the club or who gets in stays the captain's (support.mjs): Delete club, Log
// out, the rider code (make, new, open), the help card itself, the People card's forms (invites,
// roles, Remove: the operator view shows the card read only), and New ZwiftGopher link (POST
// /manage/team with action=push-link, OPERATOR_BARRED_ACTIONS). The person's own address, devices
// and ways are on Your account (account.mjs), which never takes the operator cookie; Add Discord is
// /discord/start's (web.mjs), which refuses the operator view too. In the operator view these answer
// 403 with the club settings and why; their pages show "Not in the operator view." instead of the
// forms.
const OPERATOR_BARRED = new Set([
    '/manage/delete', '/manage/logout', '/manage/support', '/manage/support/stop', '/manage/code',
    '/manage/people/invite', '/manage/people/withdraw', '/manage/people/role', '/manage/people/remove',
]);
const OPERATOR_BARRED_ACTIONS = {'/manage/team': new Set(['push-link'])};


// POST /manage/operator/leave (same site): the operator cookie goes and its session ends, working
// or not, then /admin. No club gate: leaving needs no club.
async function operatorLeave(req, res, ctx, method) {
    if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return;
    }
    if (!sameOrigin(req)) {
        refuseCrossSite(res);
        return;
    }
    await readBody(req, FORM_BYTES, BODY_MS);
    endOperator(req, res, ctx);
    redirect(res, '/admin');
}


// The routes of this module; false when the path is not under /manage. `method` has HEAD as GET.
// ctx: {store, cfg, mailer, now (ms), web, logs, admin}.
export async function handleManage(req, res, ctx, p, method) {
    if (p !== '/manage' && !p.startsWith('/manage/')) {
        return false;
    }
    if (p === '/manage/operator/leave') {
        await operatorLeave(req, res, ctx, method);
        return true;
    }
    // Log out (the captain footer): always safe to honour, with or without a club open (a page left
    // open after leaving it), so no gate; logOut (web.mjs) checks the origin, ends this browser's
    // device and clears the sign-in. Not in the operator view.
    if (p === '/manage/logout' && method === 'POST') {
        clearDeadOperator(req, res, ctx);
        const op = principal(req, ctx);
        if (op?.scope === 'operator') {
            if (!sameOrigin(req)) {
                refuseCrossSite(res);
                return true;
            }
            refuse(res, {...ctx, others: [], operator: {until: op.until}, hash: null, pid: null}, op.circle, t('op-not-here'), {status: 403, place: SETTINGS});
            return true;
        }
        await logOut(req, res, ctx);
        return true;
    }
    const gate = clubGate(req, res, ctx, method);
    if (!gate) {
        return true;
    }
    // a captain page answered to a real GET renews this browser's device (once a day) and the
    // cookies; `method` has HEAD as GET, so the request's own method decides; POSTs never renew
    if (req.method === 'GET' && gate.scope === 'club') {
        renewSignIn(req, res, ctx);
    }
    // the person's other clubs (their ids): the footer offers a switch to each; in the operator
    // view none, and the band on top with the view's end
    // `hash`: this browser's device (null in the operator view); `pid` the signed-in person (null
    // there: Delete club mails it)
    // `who`: the principal, whose role and teams every route checks (FORM_ROLES, allowed) and the
    // pages are drawn for (frameOf); refreshed after a form's body (postedClub). A person's store
    // writes `by` on the club log lines its forms add (actingAs); the operator view's name nobody.
    ctx = {
        ...ctx, others: gate.others, operator: gate.scope === 'operator' ? {until: gate.until} : null, hash: gate.hash, pid: gate.pid, who: gate,
        store: gate.scope === 'club' ? actingAs(ctx.store, gate.pid) : ctx.store,
    };
    if (p === '/manage') {
        if (method === 'GET') {
            html(res, 200, renderTeams(ctx, gate.circle, {flash: takeFlash(req, res, ctx, gate.circle, '/manage')}));
        } else {
            methodNotAllowed(res, 'GET');
        }
        return true;
    }
    if (p === '/manage/upload') {
        if (method === 'POST') {
            await upload(req, res, ctx, gate.circle);
        } else if (method === 'GET') {
            uploadFormPage(req, res, ctx, gate.circle);
        } else {
            methodNotAllowed(res, 'GET, POST');
        }
        return true;
    }
    const inbox = /^\/manage\/inbox\/([^/]+)(\/discard)?$/.exec(p);
    if (inbox) {
        await handleInbox(req, res, ctx, gate.circle, inbox[1], inbox[2] !== undefined, method);
        return true;
    }
    const team = /^\/manage\/team\/([^/]*)(\/settings)?$/.exec(p);
    const plan = /^\/manage\/team\/([^/]*)\/plan\/([^/]*)$/.exec(p);
    if (team || plan || p === '/manage/new-team' || p === '/manage/settings') {
        if (method !== 'GET') {
            methodNotAllowed(res, 'GET');
        } else if (p === '/manage/new-team' && !allowed(gate, 'teams')) {
            notAllowed(res, ctx, gate.circle);
        } else if (team && team[2] === undefined && teamAccess(ctx, gate.circle, gate, 'team', decoded(team[1])) === 'no') {
            // a team page of a team not the person's (an unknown one keeps cockpitGet's 404)
            notAllowed(res, ctx, gate.circle);
        } else if (plan) {
            oldPlanPage(req, res, ctx, gate.circle, plan[1], plan[2]);
        } else if (team?.[2] !== undefined) {
            teamSettingsOf(req, res, ctx, gate.circle, team[1]);
        } else if (team) {
            cockpitGet(req, res, ctx, gate.circle, team[1]);
        } else if (p === '/manage/settings') {
            // ?invite=1 (the hub's Invite someone): the Invite overlay drawn open (the Club role's
            // only: a Team person and the operator view have none to open)
            const inviteOpen = new URL(req.url, 'http://localhost').searchParams.get('invite') === '1';
            settingsAnswer(res, ctx, gate.circle, 200, {flash: takeFlash(req, res, ctx, gate.circle, p), inviteOpen});
        } else {
            html(res, 200, newTeamPage(ctx.store.get(gate.circle), {...frameOf(ctx, gate.circle), flash: takeFlash(req, res, ctx, gate.circle, p)}));
        }
        return true;
    }
    const handler = Object.hasOwn(FORMS, p) ? FORMS[p] : null;
    // (Log out's POST is answered above; any other method of it gets 405 below)
    if (!handler && p !== '/manage/logout') {
        // a wrong or old link: a page with the way to the teams, not bare text
        html(res, 404, manageNotFoundPage(ctx.store.get(gate.circle), frameOf(ctx, gate.circle)));
        return true;
    }
    if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return true;
    }
    if (gate.scope === 'operator' && OPERATOR_BARRED.has(p)) {
        refuse(res, ctx, gate.circle, t('op-not-here'), {status: 403, place: SETTINGS});
        return true;
    }
    const form = parseForm(await readBody(req, FORM_BYTES, BODY_MS));
    if (gate.scope === 'operator' && OPERATOR_BARRED_ACTIONS[p]?.has(form.get('action'))) {
        refuse(res, ctx, gate.circle, t('op-not-here'), {status: 403, place: SETTINGS});
        return true;
    }
    // the device may have been ended while the body came in, and the page must be of the open club
    // (the old preview route changes nothing: any page may still get its answer)
    const posted = form.get('club') ?? '';
    const who = postedClub(req, res, ctx, gate.circle, handler === previewGone ? null : posted);
    if (!who) {
        return true;
    }
    const acting = {...ctx, hash: who.hash, pid: who.pid, who, store: who.scope === 'club' ? actingAs(ctx.store, who.pid) : ctx.store};
    // the role as it is now (a grant taken while the page was open counts): the form's rule
    const rule = FORM_ROLES[p](form);
    if (rule !== null && !allowed(who, ...rule)) {
        notAllowed(res, acting, who.circle);
        return true;
    }
    await handler(req, res, acting, who.circle, form);
    return true;
}
