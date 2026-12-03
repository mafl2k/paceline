// The countdown page (/e/countdown): who really led and who the engine shows as the puller, and the countdown to my
// pull the windows show. Lanes, top to bottom:
// - ladder (due)          who: the plan's ladder warped onto the real changes (ref.ladderDue, as on the ladder page):
//                         who the plan had due, to see whether a puller blip is out of order
// - front (reference)     who: the reference's fused front rider (ref.front; -1 where the views disagree, drawn empty)
// - puller (engine)       who: the puller the windows show (out.pul; 0 none)
// - ladder stair          stair: ladder, front and puller as steps on one scale (lib/lanes.js stairLane)
// - provisional (engine)  flag: the view shown is provisional (out.prov 0/1; puller and countdown are then that view's)
// - countdown s           value, s: seconds to my turn (out.toMy; null none)
// - countdown (ref) s     value, s: the reference countdown of my position (ref.myCountdown), what the score
//                         judges the countdown against
// - countdown error s     value, s: countdown minus the reference countdown, where both are numbers and the windows do
//                         not show my pull (score.mjs's countdown error, every second instead of 60/30/10 s before)
// - my pull (engine)      flag: the windows show my pull (out.mine 0/1)
// - my pull elapsed s     value, s: how long my pull has run (out.el, a number while mine; null else). A number of
//                         seconds, so a value lane, not a flag: mine already says when I pull.
// - chaos (engine)        flag: the engine's own chaos state (out.chaos 0/1; always off for the turn clocks)
// The reference is the same on both sides; the other lanes are the side's run. The race's turns (ref.turns) are sent
// too but not drawn: the front lane shows them.
import {field, flagLane, stairLane, valueLane, whoLane} from '../lib/lanes.js';

export function lanes(data, side) {
    const out = name => field(data, side, name);
    return [
        whoLane('ladder (due)', data.ref?.ladderDue ?? null),
        whoLane('front (reference)', data.ref?.front ?? null),
        whoLane('puller (engine)', out('pul')),
        stairLane(data, side),
        flagLane('provisional (engine)', out('prov')),
        valueLane('countdown s', out('toMy'), {unit: 's'}),
        valueLane('countdown (ref) s', data.ref?.myCountdown ?? null, {unit: 's'}),
        valueLane('countdown error s', errorOf(out('toMy'), out('mine'), data.ref?.myCountdown ?? null), {unit: 's'}),
        flagLane('my pull (engine)', out('mine')),
        valueLane('my pull elapsed s', out('el'), {unit: 's'}),
        flagLane('chaos (engine)', out('chaos')),
    ];
}


// The countdown minus the reference countdown per second: null where either is not a number or my pull shows; null
// as a whole (a missing lane) without either array.
function errorOf(toMy, mine, refCd) {
    if (!toMy || !refCd) {
        return null;
    }
    return toMy.map((t, s) => (typeof t === 'number' && typeof refCd[s] === 'number' && !mine?.[s] ? t - refCd[s] : null));
}
