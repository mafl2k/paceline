// The finish page (/e/finish): how far I am from the start and from the line, how long the race still runs, the
// finish mode the windows show and the finish score that starts it (finishscore.mjs, turntable.mjs finDet). Lanes, top
// to bottom:
// - my event distance     value, m: the view's own event distance (inputs event_m, Sauce's eventDistance, metres from
//                         the event's start)
// - to race end (ref.)    value, s: the reference's end in time, raceS (the race's length in seconds, its latest
//                         finish) minus the second
// - to the line m         value, m: my metres to the line as the side's run has them (out.left: the event's end minus
//                         my event distance, also where Sauce no longer gives it; empty where unknown); the side's, so
//                         it flips with A|B, and missing for a run that did not store it
// - finish mode (engine)  flag: the finish mode is on (out.fin 0/1)
// - finish cause: chaos   flag: it went on for chaos at the end (x.fin.why 'chaos'; kept while the latch holds)
// - finish cause: line    flag: it went on at the line (why 'line')
// - finish score          value: the evidence of a chaotic end (x.fin.score)
// - score needed          value: the evidence the distance left asks for (x.fin.need; none where the distance is
//                         unknown). Score and need share one scale from 0 over both sides, so where the score reaches
//                         the need (the rule) can be read off; far out the need is large, so zoom to the last
//                         kilometre to see the score.
// - fast change rate      flag: the change rate is above its limit (x.fin.ind[0], a boolean)
// - off-plan changes      value: off-plan changes counted at this sample (ind[1], a count: a value, not a flag)
// - riders left group     value: plan riders who left the reference group at this sample (ind[2], a count)
// - group power / plan    value: the group's mean power over its plan watts (x.fin.obs; observed, not scored)
// x.fin is null in a second where the engine has no finish score (the 'fixed' finish): its lanes are off and empty
// there, and a window of nulls is no missing lane; only x.fin null as a whole (not stored) is missing. My distance and
// the race's end are the same on both sides.
import {field, flagLane, selfInput, valueLane, windowLen} from '../lib/lanes.js';

// One scale for the score and the need: 0 to the highest of both on either side in the window (at least 1); the
// lowest need when it is below 0 (past the line).
export function finishScale(data) {
    let min = 0;
    let max = 1;
    for (const s of ['A', 'B']) {
        for (const f of field(data, s, 'x.fin') ?? []) {
            for (const v of [f?.score, f?.need]) {
                if (typeof v === 'number' && Number.isFinite(v)) {
                    min = Math.min(min, v);
                    max = Math.max(max, v);
                }
            }
        }
    }
    return {min, max};
}

// The seconds to the reference's end over the window (null without raceS).
export function toRaceEnd(data) {
    const end = data.ref?.raceS;
    return Array.from({length: windowLen(data)}, (_, i) => (Number.isFinite(end) ? end - (data.fromS + i) : null));
}

export function lanes(data, side) {
    const fin = field(data, side, 'x.fin');
    const y = finishScale(data);
    const scaled = lane => (lane.kind === 'value' ? {...lane, y} : lane);
    return [
        valueLane('my event distance', selfInput(data, 'event_m'), {unit: 'm'}),
        valueLane('to race end (ref.)', toRaceEnd(data), {unit: 's'}),
        valueLane('to the line m', field(data, side, 'left'), {unit: 'm'}),
        flagLane('finish mode (engine)', field(data, side, 'fin')),
        flagLane('finish cause: chaos', fin, f => f?.why === 'chaos'),
        flagLane('finish cause: line', fin, f => f?.why === 'line'),
        scaled(valueLane('finish score', fin, {map: f => f?.score ?? null})),
        scaled(valueLane('score needed', fin, {map: f => f?.need ?? null})),
        flagLane('fast change rate', fin, f => Array.isArray(f?.ind) && f.ind[0] === true),
        valueLane('off-plan changes', fin, {map: f => (Array.isArray(f?.ind) ? f.ind[1] : null)}),
        valueLane('riders left group', fin, {map: f => (Array.isArray(f?.ind) ? f.ind[2] : null)}),
        valueLane('group power / plan', fin, {map: f => f?.obs ?? null}),
    ];
}
