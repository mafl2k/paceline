// The groups page (/e/groups): the road groups the engine sees, the reference group (the one the countdown and the
// gap warning are about), the time rider and each rider's group. Lanes, top to bottom:
// - groups                value, groups: how many road groups the engine sees (out.grp)
// - reference group size  value, riders: the riders in the reference group (out.refN; 0 without one)
// - reference group no.   value: the reference group's place in road order, 1 = the front group (out.groups[s].ref
//                         + 1; none without one)
// - time rider            who: the rider whose time counts for the team (out.timeP; 0 none)
// - outside ref. group    flag: I am outside the reference group (out.outside 0/1)
// - #k group (1 = front)  value, one per position in plan order: the group rider k is in, by road order, 1 = the
//                         front group (out.groups[s].g; none while he is in no group). A number of a small ordered
//                         set, so a value lane in his colour: riders on one level ride together. These lanes and the
//                         reference group no. share one fixed scale, 1 to the most groups either side sees in the
//                         window (at least 2), so a group is on the same level in every lane and on both sides.
// - #k gap m              value, m, one per position in plan order (inputs gap_m: Sauce's gap distance from the
//                         recorder; negative is ahead of him)
// A checkout without road groups stores all five fields as null: every engine lane is missing then. The positions
// of the group lanes are those the inputs have rows of, so both sides have the same lanes; the gaps are the same on
// both sides.
import {field, flagLane, inputLanes, inputPositions, valueLane, whoLane} from '../lib/lanes.js';

// The group numbers' scale: 1 (the front group) to the most groups of either side in the window, at least 2 (so that
// group 1 is the bottom line, not the middle of a widened one-value scale).
export function groupScale(data) {
    let most = 2;
    for (const s of ['A', 'B']) {
        for (const g of field(data, s, 'groups') ?? []) {
            if (Array.isArray(g?.g)) {
                most = Math.max(most, g.g.length);
            }
        }
    }
    return {min: 1, max: most};
}

export function lanes(data, side) {
    const out = name => field(data, side, name);
    const groups = out('groups');
    const y = groupScale(data);
    const scaled = lane => (lane.kind === 'value' ? {...lane, y} : lane);
    // Rider k's group number at each second (null in none).
    const groupOf = k => g => {
        const i = Array.isArray(g?.g) ? g.g.findIndex(m => Array.isArray(m) && m.includes(k)) : -1;
        return i >= 0 ? i + 1 : null;
    };
    return [
        valueLane('groups', out('grp'), {unit: 'groups'}),
        valueLane('reference group size', out('refN'), {unit: 'riders'}),
        scaled(valueLane('reference group no.', groups, {map: g => (Number.isInteger(g?.ref) ? g.ref + 1 : null)})),
        whoLane('time rider', out('timeP')),
        flagLane('outside ref. group', out('outside')),
        ...inputPositions(data).map(k => scaled(valueLane(`#${k} group (1 = front)`, groups, {pos: k, map: groupOf(k)}))),
        ...inputLanes(data, 'gap_m', 'gap m', 'm'),
    ];
}
