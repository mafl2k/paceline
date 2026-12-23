// The engine's owner changes of a run counted by distinct situation, and the local page of the wrong ones.
// Many views (the recorders' own and the made-up ones of the other riders) replay one recording, so one race situation
// is seen many times; here a situation is counted once: the same race, recording, 5 s bucket of the change second,
// from-rider and to-rider (the way of 3 Dec 2026). Positions only: no answer and no page holds a Zwift id or a name.
//
// changeSituations(stores, runId, {races}) reads each view's stored x.chg (the change path: {k, v, f, t}), x.sig (the
// account: {p, on, sc?, th?, tm?}; tm in changescore.mjs TERMS order, index 8 = abreast), the race's reference and the
// positions store, and judges each change of the kinds next, skip and back as score.mjs changeFigures does: the
// reference turn's rider at the change second + 5 (else + 10) must be the new owner; climbs (ref.ctx 'climb') and the
// race start are not judged.
import fs from 'node:fs';
import path from 'node:path';
import {alignLadder} from '../race-ref/ladder.mjs';
import {CHANGE_CHECK_S, CHANGE_CHECK_LATE_S} from '../race-ref/score.mjs';
import {planAt, planValueAt} from '../race-ref/reference.mjs';
import {referenceOf} from './web/data.mjs';
import {listViews} from './inputs.mjs';
import {readOutput} from './runs.mjs';
import {viewState} from './query.mjs';

export const SCOPE_KINDS = ['next', 'skip', 'back'];
export const DISTANCES = ['next', 'next+1', 'next+2', 'far', 'back'];
export const CLASSES = ['right', 'wrong', 'unjudged'];
export const WAYS = ['signals', 'fallback', 'nodata', 'rule', 'score'];
export const BUCKET_S = 5;                // one situation: the change seconds of the same bucket (rounded seconds / 5)
export const ABREAST_TERM = 8;            // changescore.mjs TERMS: front0 s1 s2 s3 s4 power weak draftFront abreast8 ...
export const ABREAST_ENDED_S = 2;         // an abreast stretch ended by a change: one at its last second + 1 or + 2
export const POWER_BEFORE_S = 3;          // power, draft and gaps of the new owner over the 3 s up to the change
export const HELD_BLIP_S = 30;            // back to the old owner within this many seconds: a blip
export const DRAFT_TRAFFIC_W = 30;        // the new owner's mean draft above this: drafting behind riders outside the team
export const EARLY_S = 25;                // the new owner's real turn begins at most this many seconds after the change
export const LINK_BASE = 'http://localhost:8799';   // the user's own analyser server, where the signals page of a situation opens
export const LINK_BEFORE_S = 30;
export const LINK_AFTER_S = 30;

const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const whole = v => (v === null ? null : Math.round(v));


// How far the new owner t is from the old one f in the line of the riders present (plan order, f and t themselves
// always in it): 'next' (the next present rider), 'next+1', 'next+2', 'back' (the one before the old owner: the line
// went round) and 'far' (anything else). present[k][s] is the reference's presence of plan position k = 1..n. order:
// the plan's ladder order at s (planAt; a race on live plans), default 1..n; f or t outside it go after it.
export function lineDistance(present, n, s, f, t, order = null) {
    const line = [];
    const seq = order ?? Array.from({length: n}, (_, i) => i + 1);
    for (const k of [...seq, ...[f, t].filter((k, i, a) => k > 0 && !seq.includes(k) && a.indexOf(k) === i).sort((a, b) => a - b)]) {
        if (k === f || k === t || (seq.includes(k) && present?.[k]?.[s])) {
            line.push(k);
        }
    }
    const m = line.length;
    if (!line.includes(f) || !line.includes(t) || f === t) {
        return 'far';
    }
    const d = (line.indexOf(t) - line.indexOf(f) + m) % m;
    return d === m - 1 && m > 2 ? 'back' : d === 1 ? 'next' : d === 2 ? 'next+1' : d === 3 ? 'next+2' : 'far';
}


// The type of a wrong change from the reference's front, the ladder's due rider and what the engine did next (the
// grouping of the page of 3 Dec 2026). Returns {type, turnStart}.
export function wrongType(r, ref) {
    const firstFrom = (arr, k, from, to) => {
        for (let s = Math.max(0, from); s <= to && s < arr.length; s++) {
            if (arr[s] === k) {
                return s;
            }
        }
        return null;
    };
    const refT = firstFrom(ref.front ?? [], r.t, r.s - 10, r.s + 60);                  // the new owner in front by the reference
    const turn = ref.turns.find(u => u.who === r.t && u.start >= r.s - 10 && u.start <= r.s + 60) ?? null;   // a real turn of his
    const brief = refT !== null && (!turn || refT < turn.start - 3);                   // in front briefly before (or without) a turn
    const turnStart = turn?.start ?? null;
    let type;
    if (r.traffic || (r.draftW ?? 0) > DRAFT_TRAFFIC_W) {
        type = 'traffic / drafting';
    } else if (turn && turn.start > r.s && turn.start - r.s <= EARLY_S) {
        type = 'early';
    } else if (brief && r.backToOld) {
        type = 'interjection followed';
    } else if (brief) {
        type = 'interjection followed, then held';
    } else if (r.backToOld && r.heldS <= HELD_BLIP_S) {
        type = 'blip without a reference front';
    } else if (turn) {
        type = 'early';
    } else {
        type = 'other';
    }
    return {type, turnStart};
}


// The in-scope changes of one view, judged: [{s, f, t, kind, way, dist, cls, ref, lad, heldS, backToOld, powerPct,
// aheadM, lagS, traffic, draftW}]. chg is the view's stored x.chg.
function judgeChanges(chg, {race, rec, ref, lad, pos}) {
    const at = s => ref.turns.find(u => s >= u.start && s <= u.end) ?? null;
    const all = chg.map((c, s) => (c && typeof c === 'object' ? s : -1)).filter(s => s >= 0);
    const q = pos.prepare(`SELECT s, pos, power, draft, gap_m FROM rider_s
                           WHERE race = ? AND recording = ? AND pos IN (?, ?) AND s BETWEEN ? AND ?`);
    const out = [];
    all.forEach((s, j) => {
        const c = chg[s];
        if (!SCOPE_KINDS.includes(c.k)) {
            return;
        }
        const turn = ref.ctx?.[s] === 'climb' ? null : at(s + CHANGE_CHECK_S) ?? at(s + CHANGE_CHECK_LATE_S);
        const due = turn?.who ?? null;
        const cls = due === null ? 'unjudged' : due === c.t ? 'right' : 'wrong';
        const next = all[j + 1];
        const rows = q.all(race, rec, c.t, c.f || -1, s - POWER_BEFORE_S, s);
        const of = (k, col) => rows.filter(r => r.pos === k && r[col] !== null);
        const planW = ref.planW ? planValueAt(ref, s, c.t, 'planW') : null;
        const power = mean(of(c.t, 'power').map(r => r.power));
        const gapF = of(c.f, 'gap_m');
        const ahead = of(c.t, 'gap_m').map(r => {
            const f = gapF.find(x => x.s === r.s);
            return f ? f.gap_m - r.gap_m : null;
        }).filter(x => x !== null);
        out.push({
            s, f: c.f, t: c.t, kind: c.k, way: c.v ?? null,
            dist: lineDistance(ref.present, ref.n, s, c.f, c.t, planAt(ref, s).order),
            cls, ref: due, lad: lad.due[Math.min(ref.N - 1, s + CHANGE_CHECK_S)] || null,
            heldS: (next ?? ref.N) - s, backToOld: next !== undefined && chg[next].t === c.f,
            powerPct: planW && power !== null ? Math.round(100 * power / planW) : null,
            aheadM: whole(mean(ahead)),
            lagS: cls === 'right' ? s - turn.start : null,
            traffic: Boolean(ref.traffic?.[s]?.ahead),
            draftW: whole(mean(of(c.t, 'draft').map(r => r.draft))),
        });
    });
    return out;
}


// The stretches of a view's account where the abreast term is on (tm[8] 1 in consecutive seconds): [{a, b, end}] with
// end the index in `changes` of the change at b + 1 or b + 2, else null. null when no second carries tm (the run has no
// account).
function abreastStretches(sig, changes) {
    if (!Array.isArray(sig) || !sig.some(e => Array.isArray(e?.tm))) {
        return null;
    }
    const on = s => sig[s]?.tm?.[ABREAST_TERM] === 1;
    const out = [];
    for (let s = 0; s < sig.length; s++) {
        if (!on(s)) {
            continue;
        }
        const a = s;
        while (on(s + 1)) {
            s++;
        }
        const end = changes.findIndex(c => c.s > s && c.s <= s + ABREAST_ENDED_S);
        out.push({a, b: s, end: end < 0 ? null : end});
    }
    return out;
}


// The views of a run that can be counted, in the input store's order (a recording's own view first, then its made-up
// ones): [{race, view, rec}] and the ones left out with the reason [{view, why}]. A view of a recording that is
// excluded or only for the chaos check, and a view whose figures are stale or gone (its outputs may be on another
// reference's seconds), is left out. cdref.mjs measures the same views.
export function viewsOf({runs, inputs, ctx}, runId, races) {
    const has = new Set(runs.prepare('SELECT DISTINCT view FROM outputs WHERE run = ?').all(runId).map(r => r.view));
    const used = [];
    const skipped = [];
    for (const key of races ?? ctx.races.keys()) {
        const race = ctx.races.get(key);
        if (!race) {
            throw new Error(`no race ${key} in the input store`);
        }
        for (const v of listViews(inputs, {race: key})) {
            if (!has.has(v.id)) {
                continue;
            }
            const rec = race.recordings.find(r => r.view === v.recording);
            const why = rec?.exclude ? 'excluded' : rec?.chaosOnly ? 'chaos only' : null;
            const state = viewState(runs, runId, v.id, ctx);
            if (why || state === 'stale' || state === 'gone') {
                skipped.push({view: v.id, why: why ?? state});
            } else {
                used.push({race: key, view: v.id, rec: v.recording});
            }
        }
    }
    return {used, skipped};
}


// The changes of run `runId` by distinct situation. stores: withStores' {runs, inputs, pos, ctx}. races: the race keys
// to count (null: every race the run has views of). Returns:
// - situations: one per distinct (race, recording, round(s / 5), from, to) of kind next, skip or back, in race, view
//   and time order, from the first view that has it: {race, view, rec, s, f, t, kind, way, dist, cls, ref, lad, heldS,
//   backToOld, powerPct, aheadM, lagS, traffic, draftW, type, turnStart, views}. dist: 'next' | 'next+1' | 'next+2' |
//   'far' | 'back' (lineDistance); cls 'right' | 'wrong' | 'unjudged' (as score.mjs changeFigures judges: the reference
//   turn's rider at s + 5, else s + 10 is the new owner; climbs and the start are unjudged); ref the rider due by the
//   reference (null unjudged), lad the plan ladder's due rider at s + 5; heldS the seconds to the next change of any
//   kind, backToOld whether that one went back to the old owner; powerPct the new owner's mean power over the 3 s up
//   to the change in percent of his plan watts and aheadM his metres ahead of the old owner (null where the recording
//   has none); lagS (right changes) the change second minus the start of the reference turn; traffic and draftW the
//   reference's traffic ahead and the new owner's mean draft; type and turnStart (wrong changes only, else null) the
//   page's grouping and the start of the new owner's real turn; views how many views the situation was seen in.
// - tally: counts by class, kind, way ('none' for a change without one) and distance: tally[cls][kind][way][dist] = n.
// - abreast: {stretches, seconds, ended, endedRight} of the account's abreast term, each stretch once (same race,
//   recording and 5 s bucket of its first second): its seconds, whether a change followed within 2 s of its end and
//   whether that change was right; null when no view of the run has the account's terms (x.sig.tm).
// - views: the views counted, skipped: [{view, why}] the views left out ('excluded', 'chaos only', 'stale', 'gone',
//   'no changes stored' for a run of the old adapter).
export function changeSituations(stores, runId, {races = null} = {}) {
    const {runs, inputs, pos} = stores;
    const {used, skipped} = viewsOf(stores, runId, races);
    const refs = new Map();
    const refOf = key => {
        if (!refs.has(key)) {
            const ref = referenceOf(inputs, key);
            refs.set(key, {ref, lad: alignLadder(ref)});
        }
        return refs.get(key);
    };
    const seen = new Map();
    const stretchSeen = new Map();
    let hasTm = false;
    let counted = 0;
    for (const v of used) {
        const {ref, lad} = refOf(v.race);
        const out = readOutput(runs, runId, v.view, ['x.chg', 'x.sig']);
        if (!Array.isArray(out['x.chg'])) {
            skipped.push({view: v.view, why: 'no changes stored'});
            continue;
        }
        counted++;
        const changes = judgeChanges(out['x.chg'], {race: v.race, rec: v.rec, ref, lad, pos});
        for (const c of changes) {
            const key = `${v.race}:${v.rec}:${Math.round(c.s / BUCKET_S)}:${c.f}>${c.t}`;
            if (seen.has(key)) {
                seen.get(key).views++;
            } else {
                seen.set(key, {race: v.race, view: v.view, rec: v.rec, ...c, ...(c.cls === 'wrong' ? wrongType(c, ref) : {type: null, turnStart: null}), views: 1});
            }
        }
        const stretches = abreastStretches(out['x.sig'], changes);
        if (stretches) {
            hasTm = true;
            for (const st of stretches) {
                const key = `${v.race}:${v.rec}:${Math.round(st.a / BUCKET_S)}`;
                if (!stretchSeen.has(key)) {
                    stretchSeen.set(key, {seconds: st.b - st.a + 1, ended: st.end !== null, right: st.end !== null && changes[st.end].cls === 'right'});
                }
            }
        }
    }
    const situations = [...seen.values()];
    const tally = {};
    for (const x of situations) {
        const way = x.way ?? 'none';
        const byKind = (tally[x.cls] ??= {});
        const byWay = (byKind[x.kind] ??= {});
        const byDist = (byWay[way] ??= {});
        byDist[x.dist] = (byDist[x.dist] ?? 0) + 1;
    }
    const list = [...stretchSeen.values()];
    const abreast = hasTm ? {stretches: list.length, seconds: list.reduce((n, x) => n + x.seconds, 0),
                             ended: list.filter(x => x.ended).length, endedRight: list.filter(x => x.right).length} : null;
    return {situations, tally, abreast, views: counted, skipped};
}


// The tally summed over the axes not asked for: one axis ('cls', 'kind', 'way', 'dist') or two, as nested counts
// {a: {b: n}} (the one axis as {a: n}).
export function tallyBy(tally, axes) {
    const out = {};
    for (const [cls, kinds] of Object.entries(tally)) {
        for (const [kind, ways] of Object.entries(kinds)) {
            for (const [way, dists] of Object.entries(ways)) {
                for (const [dist, n] of Object.entries(dists)) {
                    const at = {cls, kind, way, dist};
                    let o = out;
                    axes.forEach((a, i) => {
                        const k = at[a];
                        if (i === axes.length - 1) {
                            o[k] = (o[k] ?? 0) + n;
                        } else {
                            o = o[k] ??= {};
                        }
                    });
                }
            }
        }
    }
    return out;
}


const esc = text => String(text).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'}[c]));
const hms = s => `+${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const cellOf = v => (v === null || v === undefined ? '–' : esc(v));


// The link to the signals page around a situation (the run on both sides, B drawn).
export function signalsLink(x, runId) {
    const q = new URLSearchParams({race: x.race, view: x.view, a: `#${runId}`, b: `#${runId}`, side: 'B',
                                   from: String(Math.max(0, x.s - LINK_BEFORE_S)), to: String(x.s + LINK_AFTER_S)});
    return `${LINK_BASE}/e/signals?${q}`;
}


// The page of the wrong changes: one table per type, each row a situation with its figures and the link to the signals
// page around it. A static file with its own small style; positions and view ids only. identity: the run's identity
// string for the heading.
export function wrongChangesPage(situations, {runId, identity}) {
    const wrong = situations.filter(x => x.cls === 'wrong');
    const groups = new Map();
    for (const x of wrong) {
        if (!groups.has(x.type)) {
            groups.set(x.type, []);
        }
        groups.get(x.type).push(x);
    }
    const views = list => list.reduce((n, x) => n + x.views, 0);
    const head = ['race', 'time', 'kind', 'way', 'from', 'to', 'ref', 'ladder', 'dist', 'held', 'power %', 'ahead m', 'views', ''];
    const row = x => [
        x.race, hms(x.s), x.kind, x.way ?? '–', `#${x.f}`, `#${x.t}`, x.ref === null ? null : `#${x.ref}`, x.lad === null ? null : `#${x.lad}`,
        x.dist, `${x.heldS} s${x.backToOld ? ' ↩' : ''}`, x.powerPct, x.aheadM, x.views,
    ].map(cellOf).map(c => `<td>${c}</td>`).join('') + `<td><a href="${esc(signalsLink(x, runId))}">signals</a></td>`;
    const sections = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([type, list]) => {
        return `<h2>${esc(type)}: ${list.length} situations, ${views(list)} views</h2>\n<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>\n<tbody>\n${list.map(x => `<tr>${row(x)}</tr>`).join('\n')}\n</tbody></table>`;
    });
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wrong changes of run #${esc(runId)}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:1.5em;color:#222}table{border-collapse:collapse;margin:.5em 0 1.5em}
th,td{border:1px solid #ccc;padding:2px 8px;text-align:left;white-space:nowrap}th{background:#eee}h2{font-size:1.1em;margin-top:1.5em}</style>
</head><body>
<h1>Wrong changes of run #${esc(runId)} ${esc(identity)}</h1>
<p>${wrong.length} distinct wrong changes (of ${situations.length} situations), ${views(wrong)} views. Rider positions only. Links open the signals page on ${esc(LINK_BASE)}.</p>
${sections.join('\n') || '<p>No wrong change.</p>'}
</body></html>
`;
}


// Where the page may be written: inside the data folder (a real path: no symlink out of it), a .html file, the
// target no symlink. A relative `out` is taken from the data folder. Returns the absolute path; throws otherwise.
export function pageTarget(out, dataDir) {
    const dataReal = fs.realpathSync(dataDir);
    const target = path.resolve(dataDir, out);
    let dirReal;
    try {
        dirReal = fs.realpathSync(path.dirname(target));
    } catch {
        throw new Error('--out must be a file in an existing folder inside the data folder');
    }
    const inside = dirReal === dataReal || dirReal.startsWith(dataReal + path.sep);
    if (!inside) {
        throw new Error('--out must be inside the data folder: race data never leaves it');
    }
    if (path.extname(target) !== '.html') {
        throw new Error('--out must be a .html file');
    }
    // lstat, not existsSync: that follows a link, so a link to a file that is not there yet would pass.
    try {
        if (fs.lstatSync(target).isSymbolicLink()) {
            throw new Error('--out is a symbolic link: refused');
        }
    } catch (e) {
        if (e.code !== 'ENOENT') {
            throw e;
        }
    }
    return path.join(dirReal, path.basename(target));
}
