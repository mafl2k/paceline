// The element pages' lane helpers: pure functions that turn pieces of one /api/element answer (data.mjs elementData)
// into the lane descriptors chart.js draws (its Lane typedef). Shared by the page modules (static/pages/<element>.js),
// so that every page draws a field that a run did not store, the inputs per position and the lists of positions the
// same way. No DOM here: node imports this module.
//
// The rules every page keeps:
// - A field of a run that is null (not stored by that run, e.g. an old engine without x.*) gives a `missing` lane with
//   the same label in its place, so that A and B always have the same lanes in the same order (page.js matches them
//   by place for the shared y scales).
// - What both sides share (the reference, the inputs) is built from data alone, never from the side, so it is the same
//   on both sides; only the engine's lanes change when A and B are flipped.
// - Positions are drawn as #k only, in plan order (k ascending).

// The window's length in seconds.
export const windowLen = data => data.toS - data.fromS + 1;

// A run's stored field on side ('A' or 'B'): its values, or null when the side has no run or the run did not store it.
export function field(data, side, name) {
    return data?.[side]?.out?.[name] ?? null;
}

export const missing = label => ({kind: 'missing', label});

// The lane kinds; each is the missing lane when its values are null. map, when given, turns each second's stored
// value into the lane's.
export function whoLane(label, values, map = v => v) {
    return values ? {kind: 'who', label, values: values.map(v => {
        const k = map(v);
        return Number.isInteger(k) && k > 0 ? k : 0;
    })} : missing(label);
}
export function flagLane(label, values, map = v => v) {
    return values ? {kind: 'flag', label, values: values.map(v => (map(v) ? 1 : 0))} : missing(label);
}
export function valueLane(label, values, {unit, pos, map = v => v} = {}) {
    if (!values) {
        return missing(label);
    }
    const lane = {kind: 'value', label, values: values.map(v => {
        const x = map(v);
        return typeof x === 'number' && Number.isFinite(x) ? x : null;
    })};
    if (unit) {
        lane.unit = unit;
    }
    if (pos) {
        lane.pos = pos;
    }
    return lane;
}

// x.cut null throughout: the checkout had no turnDet (engines.mjs fills x.cut with null then, else 0 for none), which
// says as little as a field the run did not store. For x.cut only: x.sig, x.terr and x.fin are null in a second
// where nothing waits or the engine has none, so a window of nulls is a value there, and only a field that is null
// as a whole (field() gives null) is missing.
export const known = values => (Array.isArray(values) && values.some(v => v !== null) ? values : null);

// An input column of the view's own position (data.self) over the window: its values, or nulls where the view has
// no rows (no self, a view gone from the input store). A lane of mine, never missing: the inputs are not a run's.
export function selfInput(data, col) {
    const own = Number.isInteger(data?.self) ? data.inputs?.[String(data.self)]?.[col] : null;
    return own ?? new Array(windowLen(data)).fill(null);
}

// A recorded grade in percent: Sauce gives it as a fraction (0.03 = 3 %; paceline.mjs), and rider_s keeps it so.
export const gradePct = g => (typeof g === 'number' && Number.isFinite(g) ? g * 100 : null);

// The positions the inputs have rows of in the window, in plan order.
export function inputPositions(data) {
    return Object.keys(data?.inputs ?? {}).map(Number).filter(k => Number.isInteger(k) && k > 0).sort((a, b) => a - b);
}

// One value lane per position of an input column (R13): `#k <text>`, in the position's colour, the same on both sides.
export function inputLanes(data, col, text, unit) {
    return inputPositions(data).map(k => valueLane(`#${k} ${text}`, data.inputs[String(k)]?.[col] ?? null, {unit, pos: k}));
}

// The positions a list field (per second a list of positions, e.g. below) names in the window on either side, in
// plan order: the same on both sides, so both get the same lanes.
export function listPositions(data, name) {
    const ks = new Set();
    for (const side of ['A', 'B']) {
        for (const list of field(data, side, name) ?? []) {
            for (const k of Array.isArray(list) ? list : []) {
                if (Number.isInteger(k) && k > 0) {
                    ks.add(k);
                }
            }
        }
    }
    return [...ks].sort((a, b) => a - b);
}

// A list field as who lanes: one per position it names on either side (`#k <text>`, k while k is in the list, else
// empty), or one empty lane `<text>` when it names no one; missing lanes in their places when this side did not store
// the field.
export function listLanes(data, side, name, text) {
    const values = field(data, side, name);
    const ks = listPositions(data, name);
    if (!ks.length) {
        return [whoLane(text, values, () => 0)];
    }
    return ks.map(k => whoLane(`#${k} ${text}`, values, list => (Array.isArray(list) && list.includes(k) ? k : 0)));
}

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

// The terrain lanes every page draws under its sections lane (data.mjs terrainOf; user, 2 Dec 2026: "a terrain graph is
// needed on every page to interpret it"): the reference's hills as a band and the altitude (m) over the window, the same
// on both sides. terrain: {alt (one value per second of the window), hills}; len: the window's length, for an answer
// without one.
export function terrainLanes(terrain, len) {
    return [{kind: 'band', label: 'hills (reference)', sections: hillSections(terrain?.hills)},
            valueLane('altitude m', terrain?.alt ?? new Array(len).fill(null), {unit: 'm'})];
}

// The staircase every rotation page draws (user, 3 Dec 2026: "Treppe als Grafik zusätzlich"): the plan ladder (who the
// plan had due, ref.ladderDue) as thick grey steps, the reference front dashed over it and the side's puller in red
// on top, all as plan positions on one scale (#1 on top). A blip is a red spike off the grey stairs. The ladder and
// the front are the same on both sides; the scale's lowest position is the highest of the ladder and the front, so it
// does not change when A and B are flipped. Missing when the reference has no ladder (an answer without ladderDue).
export function stairLane(data, side) {
    const ladder = data?.ref?.ladderDue ?? null;
    if (!ladder) {
        return missing('ladder stair');
    }
    const front = data.ref?.front ?? null;
    const pul = side ? field(data, side, 'pul') : null;
    const n = Math.max(2, ...ladder.filter(Number.isInteger), ...(front ?? []).filter(Number.isInteger));
    return {kind: 'stair', label: 'ladder stair', n, series: [
        {name: 'ladder', values: ladder, cls: 's-ladder'},
        ...(front ? [{name: 'front', values: front, cls: 's-ref'}] : []),
        ...(pul ? [{name: 'puller', values: pul, cls: 's-engine'}] : []),
    ]};
}
