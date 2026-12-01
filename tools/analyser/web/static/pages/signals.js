// The signals page (/e/signals): the change signals the turn clocks wait on before a new front rider becomes the
// puller (signals.mjs changeSignals, turns.mjs st.wait), beside who really led and who the engine shows. Lanes, top to
// bottom:
// - front (reference)     who: the reference's fused front rider (ref.front; -1 where the views disagree, drawn empty)
// - puller (engine)       who: the puller the windows show (out.pul; 0 none)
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
// x.sig is null in every second where nothing waits: a window of nulls is all off, not missing; only x.sig null as a
// whole (a run that did not store it) gives missing lanes. The reference is the same on both sides; ref.turns is sent
// but not drawn (the front lane shows the turns).
import {field, flagLane, whoLane} from '../lib/lanes.js';

const SIGNALS = ['s1 new front in wind', 's2 old was in wind', 's3 old now in draft', 's4 new ahead of old'];

export function lanes(data, side) {
    const sig = field(data, side, 'x.sig');
    return [
        whoLane('front (reference)', data.ref?.front ?? null),
        whoLane('puller (engine)', field(data, side, 'pul')),
        flagLane('change waits (engine)', sig, w => w !== null && typeof w === 'object'),
        whoLane('new front (waiting)', sig, w => w?.p ?? 0),
        ...SIGNALS.map((label, i) => flagLane(label, sig, w => Array.isArray(w?.on) && w.on[i] === true)),
    ];
}
