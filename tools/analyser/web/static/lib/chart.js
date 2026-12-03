// The analyser pages' drawing: lanes of one element over a time window in an SVG, the time axis, drag to zoom and
// double-click for the whole race, and the thin marker row of the seconds where A and B differ. No fetching and no URL
// here (page.js owns those); the DOM is touched only inside the functions, so node can import this module. Colours are
// classes (style.css), never style attributes: the pages are served with Content-Security-Policy default-src 'self'.
import {hms, markerRuns, tickStep} from './time.js';

/**
 * One lane: a row of the chart over the window [fromS, toS] the page asked for.
 *
 * @typedef {object} Lane
 * @property {'who'|'value'|'band'|'flag'|'stair'|'missing'} kind
 *   who: a position per second, drawn in its position colour with its #k label (0 or null: empty);
 *   value: a line of numbers per second on the scale y (null: a gap);
 *   band: sections, each in its kind's colour with its label;
 *   flag: seconds that are on (truthy) or off;
 *   stair: plan positions as steps on one scale, #1 on top (the plan ladder as a staircase, with the reference front
 *   and the engine's puller over it: a blip is a spike off the stairs);
 *   missing: the words `not in this run` (a field the run did not store).
 * @property {string} label the lane's name, drawn in the left gutter
 * @property {Array<number|null>} [values] who, value, flag: one per second of the window, values[i] is second fromS + i
 * @property {Array<{kind: string, fromS: number, toS: number, label?: string, muted?: boolean}>} [sections]
 *   band: in race seconds, toS exclusive (as the races' sections are); label defaults to kind; muted draws it greyed
 *   (the sections a race's flags imply)
 * @property {{min: number, max: number}} [y] value: the scale; page.js computes it over both sides so that flipping
 *   A and B never rescales (without one: the lane's own values)
 * @property {string} [unit] value: the unit after the scale's numbers
 * @property {number} [dashed] value: a dashed level drawn at this value (e.g. the plan watts)
 * @property {number} [pos] value: draw the line in position pos's colour (default: ink)
 * @property {Array<{name: string, values: Array<number|null>, cls: string}>} [series] stair: the step lines, drawn in
 *   order (the first underneath); values are plan positions per second (0, null or -1: a gap); cls the line's class
 * @property {number} [n] stair: the lowest position on the scale (default: the highest in the series)
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
// The plot's place in the SVG: the lane labels left of it, the axis above it.
export const GUTTER = 132;
const RIGHT = 12;
const AXIS_H = 22;
const GAP = 6;
const HEIGHTS = {who: 20, value: 96, band: 18, flag: 12, stair: 120, missing: 20};
// The smallest drag that zooms, in pixels and seconds.
const DRAG_PX = 4;
const DRAG_MIN_S = 10;

// The colour class of position k: p1..p8, the eight position colours over and over.
export const posClass = k => `p${((k - 1) % 8) + 1}`;

function el(name, attrs = {}, parent = null, text = null) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) {
            node.setAttribute(k, String(v));
        }
    }
    if (text !== null) {
        node.textContent = text;
    }
    parent?.appendChild(node);
    return node;
}
const titled = (node, text) => {
    el('title', {}, node, text);
    return node;
};

// Calls fn(start, end, value) for each maximal run of equal values in values (end exclusive, indexes).
function eachRun(values, fn) {
    let s = 0;
    for (let i = 1; i <= values.length; i++) {
        if (i === values.length || values[i] !== values[s]) {
            fn(s, i, values[s]);
            s = i;
        }
    }
}

// The path of one stair series: per run of one position a horizontal step over its seconds, joined by a vertical
// line to the next run when they touch; positions that are not whole numbers above 0 are gaps. X(t) and Y(k) map a
// race second and a position to pixels.
export function stairPath(values, {fromS, X, Y}) {
    let d = '';
    let last = null;
    eachRun(values ?? [], (a, b, k) => {
        if (!Number.isInteger(k) || k <= 0) {
            last = null;
            return;
        }
        const x0 = X(fromS + a).toFixed(1);
        const x1 = X(fromS + b).toFixed(1);
        const y = Y(k).toFixed(1);
        d += `${last === null ? `M${x0} ${y}` : `L${x0} ${y}`} L${x1} ${y} `;
        last = k;
    });
    return d.trim();
}


// The window's x scale: second t to x, and x back to a second.
function scale({fromS, toS, width}) {
    const pw = Math.max(1, width - GUTTER - RIGHT);
    const span = toS + 1 - fromS;
    return {pw, X: t => GUTTER + (t - fromS) / span * pw, T: x => fromS + (x - GUTTER) / pw * span};
}

// The {min, max} of the finite numbers in lists of values (and of extra single numbers), or null when there is none.
export function extent(lists, extra = []) {
    let min = Infinity;
    let max = -Infinity;
    const take = v => {
        if (typeof v === 'number' && Number.isFinite(v)) {
            min = Math.min(min, v);
            max = Math.max(max, v);
        }
    };
    for (const list of lists) {
        for (const v of list ?? []) {
            take(v);
        }
    }
    extra.forEach(take);
    return min <= max ? {min, max} : null;
}

const fmt = v => (Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v)) : String(Math.round(v * 10) / 10));


// The time axis of the window [fromS, toS] over width: tick labels (h:mm:ss) at y, grid lines from top to bottom.
export function drawAxis(svg, {fromS, toS, width, y = 14, top = AXIS_H, bottom}) {
    const {X} = scale({fromS, toS, width});
    const step = tickStep(toS + 1 - fromS);
    const g = el('g', {class: 'axis'}, svg);
    for (let t = Math.ceil(fromS / step) * step; t <= toS + 1; t += step) {
        const x = X(t);
        el('line', {x1: x, x2: x, y1: top, y2: bottom, class: 'grid'}, g);
        el('text', {x, y, 'text-anchor': 'middle'}, g, hms(t));
    }
    return g;
}


// Each lane kind's drawing into g (clipped to the plot), with the lane's box {y, h} and the window's scale.
const DRAW = {
    who(g, lane, box, sc, fromS) {
        eachRun(lane.values ?? [], (a, b, k) => {
            if (!k) {
                return;
            }
            const x0 = sc.X(fromS + a);
            const w = Math.max(1, sc.X(fromS + b) - x0);
            titled(el('rect', {x: x0, y: box.y + 2, width: w, height: box.h - 4, class: `who ${posClass(k)}`}, g),
                   `#${k} ${hms(fromS + a)}–${hms(fromS + b)}`);
            if (w >= 22) {
                el('text', {x: x0 + 3, y: box.y + box.h / 2 + 4, class: `poslab on-${posClass(k)}`}, g, `#${k}`);
            }
        });
    },
    flag(g, lane, box, sc, fromS) {
        eachRun(lane.values ?? [], (a, b, on) => {
            if (on) {
                const x0 = sc.X(fromS + a);
                titled(el('rect', {x: x0, y: box.y + 2, width: Math.max(1, sc.X(fromS + b) - x0), height: box.h - 4,
                                   class: 'flag'}, g), `${lane.label} ${hms(fromS + a)}–${hms(fromS + b)}`);
            }
        });
    },
    band(g, lane, box, sc, fromS, toS) {
        for (const s of lane.sections ?? []) {
            const a = Math.max(s.fromS, fromS);
            const b = Math.min(s.toS, toS + 1);
            if (b <= a) {
                continue;
            }
            const x0 = sc.X(a);
            const w = Math.max(1, sc.X(b) - x0);
            const text = s.label ?? s.kind;
            titled(el('rect', {x: x0, y: box.y + 1, width: w, height: box.h - 2,
                               class: `band k-${String(s.kind).replace(/[^A-Za-z0-9-]/g, '')}${s.muted ? ' muted' : ''}`}, g),
                   `${text} ${hms(s.fromS)}–${hms(s.toS)}${s.muted ? ' (from the race\'s flags)' : ''}`);
            if (w >= 8 * text.length + 6) {
                el('text', {x: x0 + 3, y: box.y + box.h / 2 + 4, class: `bandlab${s.muted ? ' muted' : ''}`}, g, text);
            }
        }
    },
    value(g, lane, box, sc, fromS, toS, svg) {
        const values = lane.values ?? [];
        let {min, max} = lane.y ?? extent([values]) ?? {min: NaN, max: NaN};
        if (!Number.isFinite(min) || !Number.isFinite(max)) {
            min = 0;
            max = 1;
        } else if (max <= min) {
            min -= 1;
            max += 1;
        }
        const Y = v => box.y + box.h - 4 - (v - min) / (max - min) * (box.h - 8);
        const unit = lane.unit ? ` ${lane.unit}` : '';
        el('line', {x1: GUTTER, x2: sc.X(toS + 1), y1: box.y + box.h, y2: box.y + box.h, class: 'base'}, svg);
        el('text', {x: GUTTER - 6, y: Y(max) + 8, 'text-anchor': 'end', class: 'scale'}, svg, fmt(max) + unit);
        el('text', {x: GUTTER - 6, y: Y(min), 'text-anchor': 'end', class: 'scale'}, svg, fmt(min) + unit);
        if (typeof lane.dashed === 'number' && Number.isFinite(lane.dashed)) {
            const y = Y(Math.max(min, Math.min(max, lane.dashed)));
            titled(el('line', {x1: GUTTER, x2: sc.X(toS + 1), y1: y, y2: y, class: 'level'}, g), `${fmt(lane.dashed)}${unit}`);
        }
        let d = '';
        let open = false;
        values.forEach((v, i) => {
            if (typeof v !== 'number' || !Number.isFinite(v)) {
                open = false;
                return;
            }
            d += `${open ? 'L' : 'M'}${sc.X(fromS + i + 0.5).toFixed(1)} ${Y(v).toFixed(1)} `;
            open = true;
        });
        if (d) {
            el('path', {d, class: `line${lane.pos ? ` s${posClass(lane.pos)}` : ''}`}, g);
        }
    },
    stair(g, lane, box, sc, fromS, toS, svg) {
        const series = lane.series ?? [];
        const n = Math.max(2, lane.n ?? extent(series.map(x => x.values))?.max ?? 2);
        const Y = k => box.y + 6 + (k - 1) / (n - 1) * (box.h - 12);
        el('line', {x1: GUTTER, x2: sc.X(toS + 1), y1: box.y + box.h, y2: box.y + box.h, class: 'base'}, svg);
        el('text', {x: GUTTER - 6, y: Y(1) + 4, 'text-anchor': 'end', class: 'scale'}, svg, '#1');
        el('text', {x: GUTTER - 6, y: Y(n) + 4, 'text-anchor': 'end', class: 'scale'}, svg, `#${n}`);
        for (let k = 1; k <= n; k++) {
            el('line', {x1: GUTTER, x2: sc.X(toS + 1), y1: Y(k), y2: Y(k), class: 'stairgrid'}, g);
        }
        for (const s of series) {
            const d = stairPath(s.values, {fromS, X: sc.X, Y});
            if (d) {
                titled(el('path', {d, class: `stair ${s.cls}`}, g), s.name);
            }
        }
    },
    missing(g, lane, box, sc, fromS, toS) {
        el('rect', {x: GUTTER, y: box.y + 1, width: sc.X(toS + 1) - GUTTER, height: box.h - 2, class: 'missing'}, g);
        el('text', {x: GUTTER + 6, y: box.y + box.h / 2 + 4, class: 'missinglab'}, g, 'not in this run');
    },
};


// A lane's value at race second s of the window that starts at fromS: who, value and flag their value there (null
// outside the window), band the sections over s (toS exclusive), missing null.
export function valueAt(lane, s, fromS) {
    if (lane.kind === 'stair') {
        const i = s - fromS;
        return (lane.series ?? []).map(x => ({name: x.name, k: i >= 0 && i < (x.values?.length ?? 0) ? x.values[i] ?? null : null}));
    }
    if (lane.kind === 'band') {
        return (lane.sections ?? []).filter(x => x.fromS <= s && s < x.toS);
    }
    if (lane.kind === 'missing') {
        return null;
    }
    const i = s - fromS;
    return i >= 0 && i < (lane.values?.length ?? 0) ? lane.values[i] ?? null : null;
}

// The hover readout of a lane at second s: who '#k' ('–' empty), value the number and unit ('–' none), flag 'on' or
// 'off', band the sections' labels (kind and note; ' (flags)' for a greyed one; '–' none), missing 'not in this run'.
export function laneText(lane, s, fromS) {
    const v = valueAt(lane, s, fromS);
    switch (lane.kind) {
    case 'who':
        return v ? `#${v}` : '–';
    case 'value':
        return typeof v === 'number' && Number.isFinite(v) ? `${fmt(v)}${lane.unit ? ` ${lane.unit}` : ''}` : '–';
    case 'flag':
        return v ? 'on' : 'off';
    case 'band':
        return v.length ? v.map(x => `${x.label ?? x.kind}${x.muted ? ' (flags)' : ''}`).join(', ') : '–';
    case 'stair':
        return v.map(x => `${x.name} ${Number.isInteger(x.k) && x.k > 0 ? `#${x.k}` : '–'}`).join(' · ');
    default:
        return 'not in this run';
    }
}


// Draws lanes over the window [fromS, toS] (both included) into svg, width pixels wide, replacing what it held: the
// axis on top, then each lane with its label left. The pointer listeners sit on the svg itself (wired once per svg),
// so the shapes' <title>s still show on hover: moving over the plot shows a cursor line and each lane's value at
// that second (laneText); a drag across the plot calls onZoom(fromS, toS) with the dragged seconds (at least 10 s,
// inside the window); a double-click calls onWhole(); a click (no drag) calls onPick(s, i) with the second and the
// index of the lane under the pointer (-1 between lanes); with the svg focused, the arrow keys move the cursor (shift:
// 10 s) and Escape hides it. Returns {height}.
export function drawLanes(svg, {fromS, toS, lanes, width, onZoom = null, onWhole = null, onPick = null}) {
    svg.replaceChildren();
    const sc = scale({fromS, toS, width});
    const boxes = [];
    let y = AXIS_H;
    for (const lane of lanes) {
        const h = HEIGHTS[lane.kind] ?? HEIGHTS.missing;
        boxes.push({y, h});
        y += h + GAP;
    }
    const height = y + 4;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('tabindex', '0');
    drawAxis(svg, {fromS, toS, width, top: AXIS_H, bottom: height - 4});
    // The plot's background catches the pointer where no shape is; it lies beneath the lanes, never over them.
    el('rect', {x: GUTTER, y: 0, width: sc.pw, height, class: 'hit'}, svg);

    const clipId = `clip-${Math.random().toString(36).slice(2)}`;
    const clip = el('clipPath', {id: clipId}, el('defs', {}, svg));
    el('rect', {x: GUTTER, y: 0, width: sc.pw, height}, clip);
    const g = el('g', {'clip-path': `url(#${clipId})`}, svg);
    lanes.forEach((lane, i) => {
        const box = boxes[i];
        el('text', {x: GUTTER - 6, y: box.y + box.h / 2 + 4, 'text-anchor': 'end',
                    class: `lanelab${lane.kind === 'missing' ? ' muted' : ''}`}, svg, lane.label ?? '');
        (DRAW[lane.kind] ?? DRAW.missing)(g, lane, box, sc, fromS, toS, svg);
    });
    const brush = el('rect', {x: 0, y: AXIS_H, width: 0, height: height - AXIS_H - 4, class: 'brush', visibility: 'hidden'}, svg);
    const cursor = el('g', {class: 'cursor', visibility: 'hidden'}, svg);
    const ctx = {sc, fromS, toS, width, height, lanes, boxes, onZoom, onWhole, onPick, brush, cursor, at: null};
    (WIRED.get(svg) ?? wire(svg)).ctx = ctx;
    return {height};
}


// The svgs wired so far: svg -> {ctx}, ctx the drawing now on screen.
const WIRED = new WeakMap();


// Empties an svg drawLanes or drawMarkerRow drew (a request failed: no old drawing stays under new controls); its
// pointer and key listeners then do nothing until the next drawing.
export function clearChart(svg) {
    svg.replaceChildren();
    const state = WIRED.get(svg);
    if (state) {
        state.ctx = null;
    }
}

// The cursor at second s: a line and each lane's readout beside it (left of it near the right edge), the time on top.
function showCursor(ctx, s) {
    const {sc, fromS, toS, width, height, lanes, boxes, cursor} = ctx;
    ctx.at = Math.max(fromS, Math.min(toS, s));
    const x = sc.X(ctx.at + 0.5);
    const left = x > width - 180;
    const tx = left ? x - 6 : x + 6;
    const anchor = left ? 'end' : 'start';
    cursor.replaceChildren();
    el('line', {x1: x, x2: x, y1: AXIS_H, y2: height - 4, class: 'cursorline'}, cursor);
    el('text', {x: tx, y: 14, 'text-anchor': anchor, class: 'readout time'}, cursor, hms(ctx.at));
    lanes.forEach((lane, i) => {
        el('text', {x: tx, y: boxes[i].y + Math.min(boxes[i].h, 20) / 2 + 4, 'text-anchor': anchor, class: 'readout'}, cursor,
           laneText(lane, ctx.at, fromS));
    });
    cursor.setAttribute('visibility', 'visible');
}
function hideCursor(ctx) {
    ctx.at = null;
    ctx.cursor.setAttribute('visibility', 'hidden');
}

// The pointer and key listeners of an svg, once: they act on the drawing now on screen (state.ctx).
function wire(svg) {
    const state = {ctx: null};
    WIRED.set(svg, state);
    const xOf = e => {
        const r = svg.getBoundingClientRect();
        return (e.clientX - r.left) * state.ctx.width / (r.width || state.ctx.width);
    };
    const yOf = e => {
        const r = svg.getBoundingClientRect();
        return (e.clientY - r.top) * state.ctx.height / (r.height || state.ctx.height);
    };
    const inPlot = x => x >= GUTTER && x <= state.ctx.sc.X(state.ctx.toS + 1);
    let drag = null;
    svg.addEventListener('pointerdown', e => {
        if (!state.ctx || e.button !== 0 || !inPlot(xOf(e))) {
            return;
        }
        drag = {t: state.ctx.sc.T(xOf(e)), x: e.clientX, id: e.pointerId};
    });
    svg.addEventListener('pointermove', e => {
        const ctx = state.ctx;
        if (!ctx) {
            return;
        }
        // A drag whose button was let go outside the svg (no pointerup here): over.
        if (drag && e.buttons === 0) {
            drag = null;
            ctx.brush.setAttribute('visibility', 'hidden');
        }
        const x = xOf(e);
        const t = ctx.sc.T(x);
        if (drag && Math.abs(e.clientX - drag.x) > DRAG_PX) {
            if (!svg.hasPointerCapture?.(drag.id)) {
                svg.setPointerCapture?.(drag.id);
            }
            const lo = ctx.sc.X(Math.max(ctx.fromS, Math.min(drag.t, t)));
            const hi = ctx.sc.X(Math.min(ctx.toS + 1, Math.max(drag.t, t)));
            ctx.brush.setAttribute('x', String(lo));
            ctx.brush.setAttribute('width', String(Math.max(0, hi - lo)));
            ctx.brush.setAttribute('visibility', 'visible');
        }
        if (drag || inPlot(x)) {
            showCursor(ctx, Math.floor(t));
        } else {
            hideCursor(ctx);
        }
    });
    const end = e => {
        const d = drag;
        const ctx = state.ctx;
        drag = null;
        if (!ctx) {
            return;
        }
        ctx.brush.setAttribute('visibility', 'hidden');
        if (!d || !e) {
            return;
        }
        if (Math.abs(e.clientX - d.x) <= DRAG_PX) {
            if (ctx.onPick) {
                const y = yOf(e);
                const s = Math.max(ctx.fromS, Math.min(ctx.toS, Math.floor(ctx.sc.T(xOf(e)))));
                ctx.onPick(s, ctx.boxes.findIndex(b => y >= b.y && y <= b.y + b.h));
            }
            return;
        }
        const t = ctx.sc.T(xOf(e));
        const lo = Math.max(ctx.fromS, Math.floor(Math.min(d.t, t)));
        const hi = Math.min(ctx.toS, Math.ceil(Math.max(d.t, t)) - 1);
        if (hi - lo + 1 >= DRAG_MIN_S && ctx.onZoom) {
            ctx.onZoom(lo, hi);
        }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', () => end(null));
    svg.addEventListener('pointerleave', () => {
        if (!drag && state.ctx) {
            hideCursor(state.ctx);
        }
    });
    svg.addEventListener('dblclick', e => {
        if (state.ctx && inPlot(xOf(e))) {
            state.ctx.onWhole?.();
        }
    });
    svg.addEventListener('keydown', e => {
        const ctx = state.ctx;
        if (!ctx) {
            return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowRight' ? 1 : -1);
            showCursor(ctx, (ctx.at ?? ctx.fromS) + step);
        } else if (e.key === 'Escape') {
            hideCursor(ctx);
        }
    });
    svg.addEventListener('blur', () => state.ctx && hideCursor(state.ctx));
    return state;
}


// The marker row over the whole view [0, N-1]: the stretches where A and B differ (differ, toS included), the window
// on screen as a frame, and a click on a stretch calls onJump(stretch's fromS). Without stretches it says why (text).
export function drawMarkerRow(svg, {N, differ, window: win, width, onJump = null, empty = 'A and B do not differ in this element'}) {
    svg.replaceChildren();
    const height = 22;
    const sc = scale({fromS: 0, toS: N - 1, width});
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    el('text', {x: GUTTER - 6, y: 15, 'text-anchor': 'end', class: 'lanelab'}, svg, 'A ≠ B');
    el('rect', {x: GUTTER, y: 3, width: sc.pw, height: 16, class: 'markbg'}, svg);
    if (win) {
        const x0 = sc.X(win.fromS);
        el('rect', {x: x0, y: 1, width: Math.max(2, sc.X(win.toS + 1) - x0), height: 20, class: 'win'}, svg);
    }
    const runs = markerRuns(differ ?? [], {fromS: 0, toS: N - 1, width: sc.pw});
    if (!runs.length) {
        el('text', {x: GUTTER + 6, y: 15, class: 'missinglab'}, svg, empty);
        return {height};
    }
    const byFrom = new Map((differ ?? []).map(d => [d.fromS, d]));
    for (const r of runs) {
        const d = byFrom.get(r.fromS);
        // A wider hit area than the mark itself, so a one-pixel stretch can be clicked.
        const g = el('g', {class: 'mark'}, svg);
        el('rect', {x: GUTTER + r.x - 2, y: 0, width: r.w + 4, height, class: 'markhit'}, g);
        el('rect', {x: GUTTER + r.x, y: 4, width: r.w, height: 14, class: 'markbar'}, g);
        titled(g, `${hms(r.fromS)}${d ? `, ${d.lengthS} s differ` : ''}: click to jump there`);
        g.addEventListener('click', () => onJump?.(r.fromS));
    }
    return {height};
}
