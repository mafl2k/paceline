// The gap page (/e/gap): the gap warning the windows show, the rider it names with his gap, power and draft, the
// reference's drops and each rider's gap. Lanes, top to bottom:
// - gap warning (spare)   flag: a warning with riders to spare is shown (out.gap 1; the highest of the second's ticks)
// - gap warning critical  flag: a critical warning is shown (out.gap 2). Three stages (0 none, 1, 2): one flag lane
//                         per stage that is a warning, not a who lane, whose colours and #k would read as positions.
// - rider behind gap      who: the rider the warning names, the one behind the gap (out.gv[s].p; 0 when he is not in
//                         the plan). out.gv is the last tick's warning {lv, c, p, m} or null.
// - warning early         flag: that warning is at its early stage (gv.lv 'early')
// - warning full          flag: that warning is at its full stage (gv.lv 'full')
// - gap size m            value, m: the gap's metres (gv.m)
// - warned rider power    value, W: the power of the rider behind the gap, from the inputs (power of position gv.p)
// - warned rider draft    value, W: his draft, the same way (draft of position gv.p)
// - #k gone (reference)   band, one per rider the reference drops: from his drop to his return (or the race's end)
// - #k gap m              value, m, one per position in plan order (inputs gap_m: Sauce's gap distance from the
//                         recorder; negative is ahead of him)
// Not drawn: out.left (my metres to the line) and out.drops (the known drops, the same for every run).
// The warned rider's power and draft follow the side's warning; the reference and the gaps are the same on both sides.
import {field, flagLane, inputLanes, valueLane, whoLane} from '../lib/lanes.js';

// The reference drops as one band lane per rider, in plan order: each gone span from its drop to the rider's next
// return (toS exclusive, race seconds), or to the race's end N.
export function dropLanes(data) {
    const drops = data.ref?.drops;
    if (!Array.isArray(drops)) {
        return [];
    }
    const byWho = new Map();
    for (const d of [...drops].sort((a, b) => a.at - b.at)) {
        if (Number.isInteger(d.who) && d.who > 0) {
            byWho.set(d.who, [...(byWho.get(d.who) ?? []), d]);
        }
    }
    return [...byWho.keys()].sort((a, b) => a - b).map(k => {
        const sections = [];
        let open = null;
        for (const d of byWho.get(k)) {
            if (d.state === 'gone' && open === null) {
                open = d.at;
            } else if (d.state === 'back' && open !== null) {
                sections.push({kind: 'gone', fromS: open, toS: d.at, label: `#${k} gone`});
                open = null;
            }
        }
        if (open !== null) {
            sections.push({kind: 'gone', fromS: open, toS: data.N, label: `#${k} gone`});
        }
        return {kind: 'band', label: `#${k} gone (reference)`, sections};
    });
}

export function lanes(data, side) {
    const gap = field(data, side, 'gap');
    const gv = field(data, side, 'gv');
    // An input column of the rider the warning names at the window's i-th second (null without one).
    const warned = col => gv?.map((g, i) => (g && g.p > 0 ? data.inputs?.[String(g.p)]?.[col]?.[i] ?? null : null)) ?? null;
    return [
        flagLane('gap warning (spare)', gap, v => v === 1),
        flagLane('gap warning critical', gap, v => v === 2),
        whoLane('rider behind gap', gv, g => g?.p ?? 0),
        flagLane('warning early', gv, g => g?.lv === 'early'),
        flagLane('warning full', gv, g => g?.lv === 'full'),
        valueLane('gap size m', gv, {unit: 'm', map: g => g?.m ?? null}),
        valueLane('warned rider power', warned('power'), {unit: 'W'}),
        valueLane('warned rider draft', warned('draft'), {unit: 'W'}),
        ...dropLanes(data),
        ...inputLanes(data, 'gap_m', 'gap m', 'm'),
    ];
}
