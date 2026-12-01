// Made-up rider views. A recording is made by one rider (the recorder); a view re-centres it on
// another rider of the team, so the engine can be replayed as if that rider had recorded it. Names
// never reach anything stored: stripNames takes them out of the recording and every view is name-free
// by itself. Pure functions, no file access; a view is the same shape as a parsed recording, and
// toText writes it back as a recording file.
import {FRESH_MS} from '../ride-report/ride.mjs';

export const VIEW_VERSION = 1;
export const NAME_KEYS = ['name', 'selfName', 'displayName', 'firstName', 'lastName', 'fullName'];


// A deep copy of plain objects and arrays without the NAME_KEYS keys, at any depth; other values
// are kept as they are. Never changes its input. fromEntries makes ordinary own keys, so a key
// called __proto__ in a parsed file stays data.
export function stripNames(value) {
    if (Array.isArray(value)) {
        return value.map(stripNames);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value)
            .filter(([k]) => !NAME_KEYS.includes(k))
            .map(([k, v]) => [k, stripNames(v)]));
    }
    return value;
}


// The rider's id in the type the original field had (a number stays a number).
function sameType(original, id) {
    if (typeof original === 'number') {
        const n = Number(id);
        return Number.isFinite(n) ? n : id;
    }
    return String(id);
}


// The recording as the rider would have made it. Rules:
// - head.selfId and every tick's selfId and watchingId become the rider's id;
// - a tick without the rider's row is left out (a data hole for the engine);
// - self and watching are true for the rider's row only;
// - gap and gapDistance become row - rider when both are finite (the rider's own: 0);
// - det shrinks to {planSig} (or goes): the recorder's own engine state, finish included, must not
//   reach the view, the runner then takes the remaining distance from the rider's own eventDistance;
// - traffic rows (anonymous riders not in the plan, gap in whole metres relative to the recorder) are
//   re-based the same way: gap minus the rider's gapDistance, rounded like the recorder rounds, nearest
//   first again; rows without a finite number stay as they were;
// - shown goes; event, climbs, ts, wt and the other row fields stay. The recorder writes event and
//   climbs only when they change (the first tick, once per session), so a tick that is left out hands
//   them to the next kept tick that has none of its own (the latest wins): the view keeps its finish
//   line and climb index.
// coverage: the distinct seconds (counted from the first tick of the input) in which the rider's data
// was fresh, and the ts of the first and last kept tick where it was. Never changes its input.
export function rebase({head, ticks}, riderId) {
    const rid = String(riderId);
    const outHead = stripNames({...head, selfId: sameType(head.selfId, rid)});
    const t0 = ticks.length ? ticks[0].ts : 0;
    const secs = new Set();
    let firstTs = null;
    let lastTs = null;
    const out = [];
    const carry = {};
    for (const tick of ticks) {
        const me = tick.riders.find(r => String(r.id) === rid);
        if (!me) {
            for (const k of ['event', 'climbs']) {
                if (tick[k] !== undefined) {
                    carry[k] = tick[k];
                }
            }
            continue;
        }
        const {det, shown, ...rest} = tick;
        for (const k of Object.keys(carry)) {
            if (rest[k] === undefined) {
                rest[k] = carry[k];
            }
            delete carry[k];
        }
        const t = stripNames({
            ...rest,
            selfId: sameType(tick.selfId, rid),
            watchingId: sameType(tick.watchingId ?? tick.selfId, rid),
            riders: tick.riders.map(r => {
                const mine = r === me;
                const row = {...r, self: mine, watching: mine};
                for (const k of ['gap', 'gapDistance']) {
                    if (mine) {
                        row[k] = 0;
                    } else if (Number.isFinite(r[k]) && Number.isFinite(me[k])) {
                        row[k] = r[k] - me[k];
                    }
                }
                return row;
            }),
        });
        if (Array.isArray(t.traffic) && Number.isFinite(me.gapDistance)) {
            t.traffic = t.traffic
                .map(x => x && Number.isFinite(x.gap) ? {...x, gap: Math.round(x.gap - me.gapDistance) || 0} : x)
                .sort((a, b) => Math.abs(a?.gap ?? Infinity) - Math.abs(b?.gap ?? Infinity));
        }
        if (det && typeof det === 'object' && det.planSig !== undefined) {
            t.det = {planSig: det.planSig};
        }
        out.push(t);
        if (me.age <= FRESH_MS) {
            secs.add(Math.floor((tick.ts - t0) / 1000));
            firstTs ??= tick.ts;
            lastTs = tick.ts;
        }
    }
    return {head: outHead, ticks: out, coverage: {seconds: secs.size, firstTs, lastTs}};
}


// A recording file: the head line, then one line per tick, each ended by a newline.
export function toText({head, ticks}) {
    return [head, ...ticks].map(o => JSON.stringify(o) + '\n').join('');
}
