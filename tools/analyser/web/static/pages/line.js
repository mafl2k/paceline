// The line page (/e/line): who the engine takes out of the main chain's line, who it shows below the line or hanging,
// whose gap cut him off, the reference's traffic in the line, and each rider's gap. Lanes, top to bottom:
// - #k out of line        who, one per rider either run ever names in the window: k while k is out of the chain's
//                         own line (out.line, per second a list of positions; inline.mjs). Lists of positions, so one
//                         lane per rider in his colour rather than one lane that could hold one rider only.
// - #k below the line     who, the same for the riders shown below the line (out.below)
// - #k hanging            who, the same for the riders shown as hanging (out.hang)
//                         (a list that names no one in the window: one empty lane `out of line` etc.)
// - cut off by a gap      who: the rider whose gap cut him off the line (out['x.cut'], a position, 0 none; null
//                         throughout from a checkout without turnDet: missing)
// - in-line traffic (ref) flag: the reference saw riders outside the team in the line (ref.traffic[s].inLine true;
//                         false and not known are both off)
// - my gap to the wheel  value, m: the gap from the view's own position (data.self) to the rider next ahead of it on
//                         the road, from every rider's gap_m (lib/gapahead.js, the Pull page's gapAhead); empty where
//                         I have no row, no one is ahead of me, or the view has no own position (gone from the store)
// - #k gap m              value, m, one per position in plan order: the recorded gap of rider k (inputs gap_m, Sauce's
//                         gap distance from the recorder; negative is ahead of him)
// The riders of the list lanes come from both sides, so A and B have the same lanes; the reference and the inputs are
// the same on both sides.
import {gapAhead} from '../lib/gapahead.js';
import {field, flagLane, inputLanes, inputPositions, known, listLanes, valueLane, whoLane, windowLen} from '../lib/lanes.js';

// My gap to the wheel per second of the window (null where there is none).
export function wheelGap(data) {
    const gaps = new Map(inputPositions(data).map(k => [k, data.inputs[String(k)].gap_m ?? []]));
    const self = Number.isInteger(data.self) ? data.self : null;
    return Array.from({length: windowLen(data)}, (_, j) => (self === null ? null : gapAhead(gaps, self, j)));
}

export function lanes(data, side) {
    return [
        ...listLanes(data, side, 'line', 'out of line'),
        ...listLanes(data, side, 'below', 'below the line'),
        ...listLanes(data, side, 'hang', 'hanging'),
        whoLane('cut off by a gap', known(field(data, side, 'x.cut'))),
        flagLane('in-line traffic (ref)', data.ref?.traffic ?? null, t => t?.inLine === true),
        valueLane('my gap to the wheel', wheelGap(data), {unit: 'm'}),
        ...inputLanes(data, 'gap_m', 'gap m', 'm'),
    ];
}
