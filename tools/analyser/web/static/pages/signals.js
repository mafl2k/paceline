// The signals page (/e/signals): the change signals the turn clocks wait on before a new front rider becomes the
// puller (signals.mjs changeSignals, turns.mjs st.wait), beside who really led and who the engine shows. Lanes, top to
// bottom:
// - ladder (due)          who: the plan's ladder warped onto the real changes (ref.ladderDue, as on the ladder page)
// - front (reference)     who: the reference's fused front rider (ref.front; -1 where the views disagree, drawn empty)
// - puller (engine)       who: the puller the windows show (out.pul; 0 none)
// - ladder stair          stair: the three lanes above as steps on one scale (lib/lanes.js stairLane): the ladder grey,
//                         the reference front dashed, the engine's puller red
// - change way (engine)  band: each owner change of the window (out['x.chg']) from its second to the next one: how it
//                         was decided (turns.mjs st.go: signals agreed, the fallback, no data so today's rule, the change account's `score`, signals
//                         off or a real hill so today's rule) or, for the other kinds (first owner, return, my own
//                         start, the climb display), the kind; labelled `#from→#to way` (user, 2 Dec 2026: "puller
//                         detection is important"). Missing when the run did not store x.chg.
// - change waits (engine) flag: a change waits for its signals (out['x.sig'][s] is {p, on}, not null). Its own lane,
//                         because the waiting rider can be outside the plan (p 0), whose who lane is then empty.
// - new front (waiting)   who: the front rider the change waits on (x.sig.p, his plan position; 0 not in the plan)
// - s1 new front in wind  flag: signal 1, the new front rider rides in the wind (his mean draft is low)
// - s2 old was in wind    flag: signal 2, the old puller was in the wind on his pull
// - s3 old now in draft   flag: signal 3, the old puller is in the draft now
// - s4 new ahead of old   flag: signal 4, the new front rider is ahead of the old puller by some metres
//                         (x.sig.on, changeSignals' [s1, s2, s3, s4]: true, false or null for not known; a flag is
//                         on for true only, so off is false or not known.) The change is ok when s1 and s4 and s2
//                         or s3 are on (the rule since 27 Nov 2026), or after the fallback time.
// - change score         value: the change account's points (x.sig.sc, one decimal) while a change waits, null else; its
//                         threshold dashed (x.sig.th of a waiting second, else the identity's change.THRESHOLD, else
//                         the default 10). The account is changescore.mjs (run setting change.CHG_ON 1)
// - weak power            flag: the account's term `weak`: the waiting rider's power is under WEAK_PCT of his plan watts
// - draft at front        flag: the term `draftFront`: he drafts at the front, behind a rider outside the team
// - abreast               flag: the term `abreast`: he and the old owner ride side by side, both in the wind
//                         (x.sig.tm, changescore.mjs TERMS as 0/1). The four are lanes when the side's run has the
//                         account (the answer's `account`: a score or a change by it anywhere in the stored run; or
//                         change.CHG_ON=1 in its identity), also in a window where nothing waits (null and off);
//                         missing for a run without it (CHG_ON 0 or an old engine), which did not store it.
// x.sig is null in every second where nothing waits: a window of nulls is all off, not missing; only x.sig null as a
// whole (a run that did not store it) gives missing lanes. The reference is the same on both sides; ref.turns is sent
// but not drawn (the front lane shows the turns).
import {field, flagLane, missing, stairLane, valueLane, whoLane} from '../lib/lanes.js';

// The account's terms the page draws, by their index in x.sig.tm (changescore.mjs TERMS): weak 6, draftFront 7, abreast 8.
const ACCOUNT_FLAGS = [['weak power', 6], ['draft at front', 7], ['abreast', 8]];
const ACCOUNT_LABELS = ['change score', ...ACCOUNT_FLAGS.map(([label]) => label)];
// changescore.mjs DEFAULTS.THRESHOLD (the page runs in the browser and does not import the engine; a test pins it).
export const DEFAULT_THRESHOLD = 10;

const SIGNALS = ['s1 new front in wind', 's2 old was in wind', 's3 old now in draft', 's4 new ahead of old'];

// The way names of turns.mjs st.go as the band shows them, and the band kinds (style.css .band.k-chg-*).
const WAYS = {signals: 'signals', fallback: 'fallback', nodata: 'no data', rule: 'rule', score: 'score'};

// The owner changes of the window as band sections (race seconds, toS exclusive): each from its second to the next
// change or the window's end; kind chg-<way> for a decided way, chg-other for the other kinds. null: not stored.
export function changeSections(data, side) {
    const chg = field(data, side, 'x.chg');
    if (!chg) {
        return null;
    }
    const at = [];
    chg.forEach((c, i) => {
        if (c && typeof c === 'object') {
            at.push({s: data.fromS + i, c});
        }
    });
    return at.map(({s, c}, j) => {
        const way = Object.hasOwn(WAYS, c.v) ? c.v : null;
        const who = `#${c.f || '?'}→#${c.t || '?'}`;
        return {kind: way ? `chg-${way}` : 'chg-other', fromS: s, toS: at[j + 1]?.s ?? data.toS + 1,
                label: `${who} ${way ? WAYS[way] : c.k}`};
    });
}

export function lanes(data, side) {
    const sig = field(data, side, 'x.sig');
    const ways = changeSections(data, side);
    return [
        whoLane('ladder (due)', data.ref?.ladderDue ?? null),
        whoLane('front (reference)', data.ref?.front ?? null),
        whoLane('puller (engine)', field(data, side, 'pul')),
        stairLane(data, side),
        ways ? {kind: 'band', label: 'change way (engine)', sections: ways} : missing('change way (engine)'),
        flagLane('change waits (engine)', sig, w => w !== null && typeof w === 'object'),
        whoLane('new front (waiting)', sig, w => w?.p ?? 0),
        ...SIGNALS.map((label, i) => flagLane(label, sig, w => Array.isArray(w?.on) && w.on[i] === true)),
        ...accountLanes(sig, {account: data?.[side]?.account, identity: data?.[side]?.run?.identity}),
    ];
}

// A setting of the run's identity (`<engine>|module.KEY=value|...`) as a number, null when it is not set.
function settingOf(identity, name) {
    const entry = typeof identity === 'string' ? identity.split('|').slice(1).find(e => e.startsWith(`${name}=`)) : null;
    const v = entry === undefined || entry === null ? NaN : Number(entry.slice(name.length + 1));
    return Number.isFinite(v) ? v : null;
}

// The four lanes of the change account: lanes when the run has the account, else missing; missing too when x.sig was
// not stored at all. Whether it has: the side's `account` (data.mjs accountOf over the whole stored run, so also a run
// of an engine with the account on by default, whose identity has no change.CHG_ON), change.CHG_ON=1 in its identity,
// or a second of the window with a score (all an answer without the flag, from an older server, has).
function accountLanes(sig, {account, identity} = {}) {
    const has = Array.isArray(sig) && (account === true || settingOf(identity, 'change.CHG_ON') === 1 ||
                                       sig.some(w => Number.isFinite(w?.sc)));
    if (!has) {
        return ACCOUNT_LABELS.map(missing);
    }
    const stored = sig.find(w => Number.isFinite(w?.sc) && Number.isFinite(w?.th))?.th;
    const score = valueLane('change score', sig, {map: w => (Number.isFinite(w?.sc) ? w.sc : null)});
    score.dashed = Number.isFinite(stored) ? stored : settingOf(identity, 'change.THRESHOLD') ?? DEFAULT_THRESHOLD;
    return [score, ...ACCOUNT_FLAGS.map(([label, i]) => flagLane(label, sig, w => Array.isArray(w?.tm) && w.tm[i] === 1))];
}
