// The change score: a weighted point account that decides when the rider holding the front of the group becomes the
// new owner (puller). Why: today's rule (signals.mjs changeSignals, turns.mjs takes) is an AND of signals with an 8 s
// fallback and a 20 s hold; run #29 (63 rider views, 3 Dec 2026) shows it follows jumps that are not real (interjections,
// riders drafting behind a rider outside the team, blips), while the plan's next is right 97 % of the time. Puller
// detection is the engine's top priority, and the user prefers additive score models to chains of if-then rules.
// The account starts at a prior by the new rider's distance in line order from the old owner, and per sample decays and
// adds the weighted evidence; the change is made at THRESHOLD (design 2026-12-03-paceline-change-score-design.md).
//
// The user's calls (3 Dec 2026): scope A (the change from the owner to the front rider: kinds next, skip, back; not my own
// start, the return rule or the race start); a followed interjection is wrong ("effektiv ist es ja ein Sprung"); riders
// side by side end in a change later than today's 8 s (a), and that case is watched; the final weights are the user's
// pick from the simulation.
// The pick (user, 3 Dec 2026, run #59, "Combination"): the account is the engine's default (CHG_ON 1) with the
// search's three best changes together, W_WEAK -4, P_BACK 1 and W_COMPRESS -1 (search-20261203-2044.md, then the
// shortlist on all views). Why: on the training races the wrong changes fell from 41 to 26 distinct situations and
// the right ones rose from 339 to 345; on the recorder views the stalls fell from 58 to 54 and the countdown jumps
// from 121 to 106. On the held-back races F22 and F26: wrong 7 -> 7, right 98 -> 93, stalls 10 -> 7.
// `change.CHG_ON=0` gives today's rule back.
//
// Input-driven (user, 25 Nov 2026): the account moves only per sample, and no term grows with elapsed time by itself;
// every evidence term is 0 or 1, missing data counts 0, nothing here is NaN.
// Pure logic (no DOM, no Sauce imports). It does not import params.mjs: the main chain (turns.mjs and what it imports)
// never does. The settings module `change` of params.mjs is this module's DEFAULTS.
import {SIG_RECENT_MS, SIG_TO_OUT} from './signals.mjs';
import {classifyChange} from './order.mjs';

export const CHG_ON = 1;              // 1: the account decides the change; 0: today's rule
export const DECAY = 0.9;             // per sample, the score before it counts this much
export const THRESHOLD = 10;          // the change is made at this score
// The prior: where the account starts, by the new rider's distance in line order from the old owner.
export const P_NEXT = 6;              // the next present rider after the owner
export const P_NEXT1 = 3;             // the one after (one rider skipped)
export const P_NEXT2 = 2;             // and the one after that (two skipped)
export const P_FAR = 0;               // further, or a kind not listed
export const P_BACK = 1;              // the rider before the owner
// The weights of the evidence terms.
export const W_FRONT = 1.2;           // he still holds the front this sample (the soft fallback)
export const W_S1 = 1;                // signals.mjs signal 1: he rides in the wind
export const W_S2 = 1;                // signal 2: the old owner was in the wind on his pull
export const W_S3 = 1;                // signal 3: the old owner is in the draft now
export const W_S4 = 1;                // signal 4: he is ahead of the old owner
export const W_POWER = 1;             // his power is at least POWER_PCT of his plan watts
export const W_WEAK = -4;             // his power is under WEAK_PCT of his plan watts
export const W_DRAFTFRONT = -3;       // he drafts at the front: behind a rider outside the team
export const W_ABREAST = -3;          // he and the old owner side by side, both in the wind
export const W_COMPRESS = -1;         // the group has compressed over the last LOOKBACK_MS
export const W_FROMBACK = -0.5;       // he was far back in the group LOOKBACK_MS ago
export const W_OLDGONE = 2;           // the old owner has no sample any more
export const POWER_PCT = 85;          // % of the plan watts, mean over the last 3 s
export const WEAK_PCT = 70;
export const DRAFT_FRONT_W = 30;      // his mean draft over the last 3 s above this is "drafting at the front"
export const ABREAST_M = 3;           // metres apart (mean over the last 3 s) under this is side by side
export const LOOKBACK_MS = 20000;     // how far back compress and fromBack look
export const COMPRESS_FRAC = 0.7;     // the group's length now at most this share of its length then
export const BACK_RANK = 2;           // road rank (0 = in front) at least this far back then

export const DEFAULTS = Object.freeze({
    CHG_ON, DECAY, THRESHOLD, P_NEXT, P_NEXT1, P_NEXT2, P_FAR, P_BACK, W_FRONT, W_S1, W_S2, W_S3, W_S4, W_POWER, W_WEAK,
    W_DRAFTFRONT, W_ABREAST, W_COMPRESS, W_FROMBACK, W_OLDGONE, POWER_PCT, WEAK_PCT, DRAFT_FRONT_W, ABREAST_M,
    LOOKBACK_MS, COMPRESS_FRAC, BACK_RANK,
});

export const TERMS = ['front', 's1', 's2', 's3', 's4', 'power', 'weak', 'draftFront', 'abreast', 'compress', 'fromBack',
                      'oldGone'];
// The weight of each term, by the constant's name.
const WEIGHT = {front: 'W_FRONT', s1: 'W_S1', s2: 'W_S2', s3: 'W_S3', s4: 'W_S4', power: 'W_POWER', weak: 'W_WEAK',
                draftFront: 'W_DRAFTFRONT', abreast: 'W_ABREAST', compress: 'W_COMPRESS', fromBack: 'W_FROMBACK',
                oldGone: 'W_OLDGONE'};

// A window's means need at least this many samples (signals.mjs: signals 1 and 4 need two as well).
const MIN_SAMPLES = 2;
const IN_WIND_W = SIG_TO_OUT;         // "in the wind" is signal 1's: a mean draft of at most 5 W

const valuesOf = params => (params && Object.keys(params).length ? {...DEFAULTS, ...params} : DEFAULTS);
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
const num = v => typeof v === 'number' && Number.isFinite(v);


// The prior of a change by its line distance: {kind, skipped} is order.mjs classifyChange's result.
export function priorOf({kind, skipped}, params = null) {
    const v = valuesOf(params);
    if (kind === 'next') return v.P_NEXT;
    if (kind === 'skip') {
        const n = skipped?.length ?? 0;
        return n === 1 ? v.P_NEXT1 : n === 2 ? v.P_NEXT2 : v.P_FAR;
    }
    if (kind === 'back') return v.P_BACK;
    return v.P_FAR;
}


// The rows of one rider in the last SIG_RECENT_MS (signals.mjs's window), oldest first as the history holds them.
const recentOf = (hist, id, now) => (hist?.[id] || []).filter(s => s.t > now - SIG_RECENT_MS && s.t <= now);
const valuesIn = (rows, key) => rows.filter(s => num(s[key])).map(s => s[key]);

// A rider's latest sample with t <= `at` and a road position, or null.
function xAt(hist, id, at) {
    let best = null;
    for (const s of hist?.[id] || []) {
        if (s.t <= at && num(s.x) && (best === null || s.t > best.t)) best = s;
    }
    return best ? best.x : null;
}
// The road positions of the riders that have one at `at` (the sample is the latest at or before it).
const positionsAt = (hist, ids, at) => (ids || []).map(id => xAt(hist, id, at)).filter(x => x !== null);


// The evidence of one sample: {front, s1, ..., oldGone}, each 0 or 1. `sig` is changeSignals's result for the same
// change, `planWatts` the new rider's plan watts (null off the plan), `groupIds` the present riders of the group.
export function evidenceOf(hist, {now, from, to, sig, planWatts, groupIds, params = null}) {
    const v = valuesOf(params);
    const e = Object.fromEntries(TERMS.map(t => [t, 0]));
    e.front = 1;
    for (let i = 0; i < 4; i++) e[`s${i + 1}`] = sig?.on?.[i] === true ? 1 : 0;
    e.oldGone = sig?.gone === true ? 1 : 0;

    const toRows = recentOf(hist, to, now);
    const fromRows = recentOf(hist, from, now);

    // power: his mean power against his plan watts (a mean needs MIN_SAMPLES; no plan watts: no verdict)
    const ws = valuesIn(toRows, 'w');
    if (ws.length >= MIN_SAMPLES && num(planWatts) && planWatts > 0) {
        const m = mean(ws);
        e.power = m * 100 >= v.POWER_PCT * planWatts ? 1 : 0;
        e.weak = m * 100 < v.WEAK_PCT * planWatts ? 1 : 0;
    }

    // draftFront: he drafts at the front
    const toD = valuesIn(toRows, 'd');
    if (toD.length >= MIN_SAMPLES && mean(toD) > v.DRAFT_FRONT_W) e.draftFront = 1;

    // abreast: next to the old owner (the times both have a position), both in the wind
    const fromX = new Map(fromRows.filter(s => num(s.x)).map(s => [s.t, s.x]));
    const apart = toRows.filter(s => num(s.x) && fromX.has(s.t)).map(s => Math.abs(s.x - fromX.get(s.t)));
    const fromD = valuesIn(fromRows, 'd');
    if (apart.length >= MIN_SAMPLES && toD.length >= MIN_SAMPLES && fromD.length >= MIN_SAMPLES
        && mean(apart) < v.ABREAST_M && mean(toD) <= IN_WIND_W && mean(fromD) <= IN_WIND_W) {
        e.abreast = 1;
    }

    // compress and fromBack look LOOKBACK_MS back: each rider's latest sample at or before then
    const ago = now - v.LOOKBACK_MS;
    const lengthOf = xs => (xs.length >= 2 ? Math.max(...xs) - Math.min(...xs) : null);
    const lenNow = lengthOf(positionsAt(hist, groupIds, now));
    const lenAgo = lengthOf(positionsAt(hist, groupIds, ago));
    if (lenNow !== null && lenAgo !== null && lenAgo > 0 && lenNow <= v.COMPRESS_FRAC * lenAgo) e.compress = 1;

    const toAgo = xAt(hist, to, ago);
    if (toAgo !== null) {
        const ahead = (groupIds || []).filter(id => id !== to).map(id => xAt(hist, id, ago))
            .filter(x => x !== null && x > toAgo).length;
        if (ahead >= v.BACK_RANK) e.fromBack = 1;
    }
    return e;
}


// One sample of the account. `acc` is the last account {key, score} or null; a different `key` (a new front stint or a
// new owner) or none starts over from `prior`. The score decays by DECAY and adds the weights of the evidence terms that
// are 1. Result: the new account, `go` (the score is at THRESHOLD), the score and the terms that were 1.
export function accountStep(acc, {key, prior, evidence, params = null}) {
    const v = valuesOf(params);
    const start = acc && acc.key === key && num(acc.score) ? acc.score : prior;
    const terms = TERMS.filter(t => evidence?.[t] === 1);
    const score = start * v.DECAY + terms.reduce((sum, t) => sum + v[WEIGHT[t]], 0);
    return {acc: {key, score}, go: score >= v.THRESHOLD, score, terms};
}


// One sample of the account for turns.mjs takes(), the change from `from` (the owner) to `to` (the front rider since
// `since`: his front stint) with `sig` (changeSignals's result) and `planWatts` (his). The prior comes from order.mjs
// classifyChange on the plan's line of `presentIds` (the present riders, also the group of compress and fromBack) and
// `out`. The account is keyed to the stint and the owner, so a new front rider, a new stint or a new owner starts over
// from the prior. Result: `go`, the new account `chg` ({key, score}) and `wait`, what the waiting rider shows
// (turntable.mjs turnDet keeps it): `sc` the score to 0.1, `th` the THRESHOLD, `tm` the terms in TERMS order as 0/1.
export function scoreTakes(acc, {hist, now, plan, from, to, since, sig, planWatts, presentIds, out, params = null}) {
    const evidence = evidenceOf(hist, {now, from, to, sig, planWatts, groupIds: presentIds, params});
    const prior = priorOf(classifyChange(plan, {fromId: from, toId: to, presentIds, out}), params);
    const r = accountStep(acc, {key: `${to}|${since}|${from}`, prior, evidence, params});
    return {go: r.go, chg: r.acc,
            wait: {sc: Math.round(r.score * 10) / 10 + 0, th: valuesOf(params).THRESHOLD, tm: TERMS.map(t => evidence[t])}};
}
