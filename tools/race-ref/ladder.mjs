// The ladder aligner: lays the plan's pull ladder (position 1, 2, ... n, then 1 again) over the real
// turns of a race reference and proposes sections where the race left the ladder: chaos, a hill, a
// downhill, a wrong puller. Pure (reference in, proposals out), no files. Hindsight is allowed; the
// user confirms or rejects every proposal later and nothing here counts until then.
import {planAt} from './reference.mjs';

export const LADDER_VERSION = 2;  // changes when the aligner's rules change (a stored proposal names the version);
                                  // 2: a proposal's toS is exclusive (1 had the last pull's inclusive end)
export const SHORT_STRETCH = 0.35; // a pull of at most this share of its plan length is a misfit (too short)
export const JOIN_S = 60;         // misfit pulls with at most this many seconds between them are one stretch
export const MIN_MISFITS = 2;     // a stretch of at least this many misfit pulls is chaos
export const WRONG_MIN_S = 30;    // one misfit pull of at least this many seconds by the wrong rider is a wrong puller
export const HILL_SHARE = 0.5;    // a stretch with at least this share inside a hill's climb (descent) part is hill (downhill)


// alignLadder(ref) -> {version, pulls, due, proposals}.
// ref: a reference as reference.json holds it: {n, N, planS[k], present[k][s]?, turns[], interjections[],
// hills[]}. pulls[i] describes ref.turns[i]: {i, who, due, start, end, s, planS, stretch, inOrder, misfit}:
// due = who the plan has next (the first position after the previous puller, in plan order and wrapping,
// that was in the group at the pull's start; the puller itself for the first pull or when nobody was; with live plans
// the order of the plan live at the pull's start, from its first rider when the previous puller is not in it),
// stretch = s / planS (null without a plan length), misfit = 'back' (out of order), 'interjection' (one
// lies inside the pull), 'short' (stretch <= SHORT_STRETCH) or null. due[s]: the due rider at second s,
// 0 before the first pull. proposals: [{kind: 'chaos' | 'hill' | 'downhill' | 'wrongPuller', fromS, toS,
// why, pulls}] by fromS; pulls lists the indices of the misfit pulls only. A proposal holds the seconds
// fromS <= s < toS (toS exclusive, as a section's: the first misfit pull's start to the second after the last one's
// end; a turn's and a hill's end are inclusive).
export function alignLadder(ref) {
    const {N} = ref;
    const turns = ref.turns ?? [];
    const interjections = ref.interjections ?? [];
    const pulls = [];
    for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        const s = t.s ?? (t.end - t.start + 1);
        const planS = t.planS ?? ref.planS?.[t.who] ?? 0;
        const stretch = planS > 0 ? Math.round(100 * s / planS) / 100 : null;
        const inOrder = t.kind !== 'back';
        pulls.push({
            i, who: t.who, due: dueOf(ref, pulls.at(-1), t), start: t.start, end: t.end, s, planS,
            stretch, inOrder,
            misfit: !inOrder ? 'back'
                : interjections.some(x => x.at >= t.start && x.at <= t.end) ? 'interjection'
                : stretch !== null && stretch <= SHORT_STRETCH ? 'short'
                : null,
        });
    }
    const due = new Array(N).fill(0);
    for (let k = 0; k < pulls.length; k++) {
        const p = pulls[k];
        const upTo = k + 1 < pulls.length ? Math.min(N, pulls[k + 1].start) : N;
        // The pull's own seconds and, up to the next pull, the gap after it.
        for (let s = Math.max(0, p.start); s < upTo; s++) {
            due[s] = p.due;
        }
    }
    return {version: LADDER_VERSION, pulls, due, proposals: proposalsOf(pulls, ref.hills ?? [])};
}


function dueOf(ref, prev, turn) {
    if (!prev) {
        return turn.who;
    }
    const order = planAt(ref, turn.start).order;
    const m = order.length;
    const from = order.indexOf(prev.who);
    for (let j = 1; j <= m; j++) {
        const k = order[(from + j) % m];
        const here = ref.present?.[k]?.[turn.start];
        if (here === undefined || here) {          // no information on this rider: counts as in the group
            return k;
        }
    }
    return turn.who;
}


// Consecutive misfit pulls close in time form a stretch; each stretch becomes at most one proposal. The stretch
// [fromS, toS) and a hill's parts are compared as end-exclusive spans: the climb [start, climbEnd + 1), the descent
// [climbEnd + 1, end + 1) (a hill's ends are inclusive, reference.mjs hillWindows); a descent-only hill has no climb
// part, its descent is the whole [start, end + 1).
function proposalsOf(pulls, hills) {
    const mis = pulls.filter(p => p.misfit);
    const stretches = [];
    for (const p of mis) {
        const last = stretches.at(-1);
        if (last && p.start - last.at(-1).end <= JOIN_S) {
            last.push(p);
        } else {
            stretches.push([p]);
        }
    }
    const out = [];
    for (const list of stretches) {
        const fromS = list[0].start;
        const toS = list.at(-1).end + 1;
        const len = Math.max(1, toS - fromS);
        const share = part => hills.reduce((m, h) => Math.max(m, overlap(fromS, toS, ...part(h)) / len), 0);
        let kind = null;
        let why = countsText(list);
        if (share(climbOf) >= HILL_SHARE) {
            kind = 'hill';
        } else if (share(descentOf) >= HILL_SHARE) {
            kind = 'downhill';
        } else if (list.length === 1 && list[0].s >= WRONG_MIN_S && list[0].who !== list[0].due) {
            kind = 'wrongPuller';
            why = `#${list[0].who} in front, #${list[0].due} due`;
        } else if (list.length >= MIN_MISFITS) {
            kind = 'chaos';
        }
        if (kind) {
            out.push({kind, fromS, toS, why, pulls: list.map(p => p.i)});
        }
    }
    return out.sort((a, b) => a.fromS - b.fromS);
}


// The seconds two end-exclusive spans [a0, a1) and [b0, b1) share.
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
// A hill's climb and descent parts as end-exclusive spans [from, to).
const climbOf = h => (h.descentOnly ? [h.start, h.start] : [h.start, h.climbEnd + 1]);
const descentOf = h => (h.descentOnly ? [h.start, h.end + 1] : [h.climbEnd + 1, h.end + 1]);


// '2 out of order, 1 short': the non-zero misfit counts in this order.
function countsText(list) {
    const count = type => list.filter(p => p.misfit === type).length;
    const parts = [];
    const back = count('back');
    const short = count('short');
    const inter = count('interjection');
    if (back) {
        parts.push(`${back} out of order`);
    }
    if (short) {
        parts.push(`${short} short`);
    }
    if (inter) {
        parts.push(`${inter} interjection${inter > 1 ? 's' : ''}`);
    }
    return parts.join(', ');
}
