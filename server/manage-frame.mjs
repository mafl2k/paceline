// What the captain frame (ui.mjs captainPage) of club `cid` draws its sidebar with, for every
// captain page, and the text of a ClubError: a leaf of the /manage modules (manage-page.mjs
// re-exports both), so the team cockpit's routes (manage-cockpit.mjs), which manage-page.mjs draws
// refusals with, need no import of it.
import {t, T} from './pages.mjs';


// The clock, the riders seen (the team rows' states) and `others`: the other clubs this browser's
// cookie opens ({id, name}, in its order; ctx.others from handleManage holds their ids), each a switch
// in the footer, which then also has "Log out of <club>" and "Log out of all clubs". A club gone since
// the gate looked is left out. `operator` ({until (ms)}, ctx.operator from handleManage) in the
// operator view (support.mjs), else null: the band on top, and the footer without the club switch
// and Log out. `teams` and `role` are the asking person's (ctx.who, the principal handleManage put
// there): the slugs of a Team person's teams, which are all the team rows and lists its pages show,
// or null (the Club role and the operator view: every team); its role, 'club' without a principal.
export function frameOf(ctx, cid) {
    const others = (ctx.others ?? []).map(id => ctx.store.get(id)).filter(Boolean).map(c => ({id: c.id, name: c.name}));
    return {now: ctx.now, seen: ctx.store.seenOf(cid), others, operator: ctx.operator ?? null, teams: ctx.who?.teams ?? null, role: ctx.who?.role ?? 'club'};
}


// The page text of a ClubError (T['club-' + code] with its vars).
export function clubErrorText(e) {
    const key = `club-${e.code}`;
    return Object.hasOwn(T, key) ? t(key, e.vars) : String(e.code);
}
