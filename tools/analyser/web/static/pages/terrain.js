// The terrain page (/e/terrain): the reference's hills, my grade and altitude, the climb display the windows show and
// the live terrain that decides it (terrainlive.mjs, turntable.mjs terrainDet). Lanes, top to bottom:
// - hills (reference)     band: each reference hill (ref.hills [{start, end, climbEnd, gain, fromKm, descentOnly?}],
//                         race seconds, end included) as a climb section from its start to its top (climbEnd,
//                         labelled with its gain) and, if the window runs on, a neutral section 'after the top' to
//                         its end: that part can be flat (up to DESCENT_AFTER_S before a descent), a descent, or
//                         another climb merged into the window (reference.mjs merges windows closer than HILL_MERGE_S
//                         and keeps the first climb's climbEnd and gain), and the reference does not say which. A
//                         descent without a climb (descentOnly) is one descent section with its (negative) gain.
// - context (reference)   band: the reference's context per second (ref.ctx: start, end, climb; flat left out). The
//                         figures judge the seconds by it (race-ref score.mjs counts flat and climb seconds apart), and
//                         a hill in the last part of the race is 'end' there, not 'climb', which the hills band alone
//                         does not say.
// - my grade %            value, %: the view's own grade (inputs grade, Sauce's fraction as percent)
// - my altitude m         value, m: the view's own altitude (inputs altitude)
// - climb display (engine) flag: a climb (or chaos) display is on (out.disp 0/1)
// - live hill (pause)     flag: the live terrain has a real hill on (x.terr.mode 'pause': the countdown pauses)
// - live roller (flag)    flag: it has a hill that is still a roller (mode 'flag': flagged, the countdown runs on)
// - live hill: descent    flag: that hill is a descent (x.terr.descent, while a hill is on)
// - climb score           value: the evidence of a climb (x.terr.score[0]; a hill starts at SCORE_IN, ends at 0)
// - descent score         value: the evidence of a descent (score[1]); both scores share one scale from 0 over both
//                         sides, so a climb and a descent read alike and flipping A and B never rescales
// - climb: steep grade / slow group / low draft      flag each: the climb's three indicators (x.terr.ind[0]: my
//                         grade, the group's speed against its flat speed, the group's draft)
// - descent: steep grade / fast group / high draft   flag each: the descent's three (ind[1])
//                         The indicators are booleans, so flags; the thresholds are the run's settings (params), so
//                         the labels name what is tested, not the numbers.
// x.terr is null in a second where the engine has no live terrain ('profile' terrain): its lanes are off and empty
// there, and a window of nulls is no missing lane; only x.terr null as a whole (not stored) is missing. The reference
// and my inputs are the same on both sides.
import {field, flagLane, gradePct, selfInput, valueLane} from '../lib/lanes.js';

const CLIMB_SIGNS = ['climb: steep grade', 'climb: slow group', 'climb: low draft'];
const DESCENT_SIGNS = ['descent: steep grade', 'descent: fast group', 'descent: high draft'];

const signed = m => `${m > 0 ? '+' : ''}${m} m`;

// The reference hills as band sections in race seconds (toS exclusive): the climb to its top, then the rest of the
// window after the top (neutral: flat, a descent or a merged climb), or a descent-only window as one descent.
export function hillSections(hills) {
    const out = [];
    for (const h of Array.isArray(hills) ? hills : []) {
        if (!Number.isInteger(h?.start) || !Number.isInteger(h?.end)) {
            continue;
        }
        if (h.descentOnly) {
            out.push({kind: 'downhill', fromS: h.start, toS: h.end + 1, label: `descent ${signed(h.gain)}`});
            continue;
        }
        const top = Number.isInteger(h.climbEnd) ? Math.min(h.climbEnd, h.end) : h.end;
        out.push({kind: 'hill', fromS: h.start, toS: top + 1, label: `climb ${signed(h.gain)}`});
        if (h.end > top) {
            out.push({kind: 'aftertop', fromS: top + 1, toS: h.end + 1, label: 'after the top'});
        }
    }
    return out;
}

// The reference contexts of the window as band sections in race seconds: one per run of start, end or climb.
export function contextSections(data) {
    const ctx = Array.isArray(data.ref?.ctx) ? data.ref.ctx : [];
    const out = [];
    for (let i = 0; i < ctx.length; i++) {
        const c = ctx[i];
        if (c === 'flat' || typeof c !== 'string') {
            continue;
        }
        const last = out.at(-1);
        if (last && last.kind === c && last.toS === data.fromS + i) {
            last.toS++;
        } else {
            out.push({kind: c, fromS: data.fromS + i, toS: data.fromS + i + 1, label: c});
        }
    }
    return out;
}

// One scale for both scores: 0 to the highest score of either kind on either side in the window (at least 1).
export function scoreScale(data) {
    let max = 1;
    for (const s of ['A', 'B']) {
        for (const t of field(data, s, 'x.terr') ?? []) {
            for (const v of Array.isArray(t?.score) ? t.score : []) {
                if (typeof v === 'number' && Number.isFinite(v)) {
                    max = Math.max(max, v);
                }
            }
        }
    }
    return {min: 0, max};
}

export function lanes(data, side) {
    const t = field(data, side, 'x.terr');
    const y = scoreScale(data);
    const ind = (kind, i) => v => Array.isArray(v?.ind?.[kind]) && v.ind[kind][i] === true;
    const score = (label, kind) => {
        const l = valueLane(label, t, {map: v => v?.score?.[kind] ?? null});
        return l.kind === 'value' ? {...l, y} : l;
    };
    return [
        {kind: 'band', label: 'hills (reference)', sections: hillSections(data.ref?.hills)},
        {kind: 'band', label: 'context (reference)', sections: contextSections(data)},
        valueLane('my grade %', selfInput(data, 'grade'), {unit: '%', map: gradePct}),
        valueLane('my altitude m', selfInput(data, 'altitude'), {unit: 'm'}),
        flagLane('climb display (engine)', field(data, side, 'disp')),
        flagLane('live hill (pause)', t, v => v?.mode === 'pause'),
        flagLane('live roller (flag)', t, v => v?.mode === 'flag'),
        flagLane('live hill: descent', t, v => Boolean(v?.mode) && v.descent === true),
        score('climb score', 0),
        score('descent score', 1),
        ...CLIMB_SIGNS.map((label, i) => flagLane(label, t, ind(0, i))),
        ...DESCENT_SIGNS.map((label, i) => flagLane(label, t, ind(1, i))),
    ];
}
