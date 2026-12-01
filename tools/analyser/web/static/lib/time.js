// The analyser pages' time helpers: zoom windows, axis ticks, h:mm:ss, the page state in the URL and the A/B marker
// row. Pure (no DOM, no browser globals), so node's tests import it as the pages do.

// The zoom steps in seconds: 2, 5, 10, 20 min and the whole race (null).
export const ZOOMS = [120, 300, 600, 1200, null];


// The window of spanS seconds (both ends included) around centerS, inside [0, N-1]: shifted at either end so it
// keeps its span when the race is long enough; the whole race when spanS is null or the race is shorter.
export function zoomWindow({N, centerS, spanS}) {
    if (spanS === null || spanS === undefined || spanS >= N) {
        return {fromS: 0, toS: N - 1};
    }
    let fromS = Math.round(centerS - spanS / 2);
    fromS = Math.max(0, Math.min(fromS, N - spanS));
    return {fromS, toS: fromS + spanS - 1};
}


// The axis tick step for a window of spanS seconds: the first of the round steps that gives at most 8 ticks.
const TICKS = [10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600];
export function tickStep(spanS) {
    return TICKS.find(s => spanS / s <= 8) ?? 3600;
}


// Seconds as h:mm:ss (whole seconds, rounded down).
export function hms(s) {
    const t = Math.max(0, Math.floor(s));
    const two = n => String(n).padStart(2, '0');
    return `${Math.floor(t / 3600)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
}


// The page state in the URL: race, view, run specs a and b (null: the server's defaults), the window from/to in
// seconds (null: the whole race), the pull (pull page), side 'A' or 'B' (the run drawn), filter 'all' or 'false' (the
// pull page's list: all pulls or the false ones).
const TEXT_KEYS = ['race', 'view', 'a', 'b'];
const INT_KEYS = ['from', 'to', 'pull'];

// The state a search string (with or without its ?) names; absent, empty and bad values read as the defaults.
export function readState(search) {
    const q = new URLSearchParams(search ?? '');
    const out = {};
    for (const k of TEXT_KEYS) {
        out[k] = q.get(k) || null;
    }
    for (const k of INT_KEYS) {
        const v = q.get(k);
        out[k] = v !== null && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null;
    }
    out.side = q.get('side') === 'B' ? 'B' : 'A';
    out.filter = q.get('filter') === 'false' ? 'false' : 'all';
    return out;
}

// The search string of a state ('?...', or '' when everything is the default); readState reads it back.
export function writeState(state) {
    const q = new URLSearchParams();
    for (const k of [...TEXT_KEYS, ...INT_KEYS]) {
        const v = state?.[k];
        if (v !== null && v !== undefined && v !== '') {
            q.set(k, String(v));
        }
    }
    if (state?.side === 'B') {
        q.set('side', 'B');
    }
    if (state?.filter === 'false') {
        q.set('filter', 'false');
    }
    const s = q.toString();
    return s ? `?${s}` : '';
}


// The marker row's runs: the differ stretches ({fromS, toS} with toS included) inside the window [fromS, toS], drawn
// over width pixels, in time order, as [{x, w, fromS}]. A stretch outside the window is dropped, one across its edge
// clipped (its fromS stays the stretch's own, the place a click jumps to). Stretches less than a pixel apart merge
// into one run (fromS the first one's); each run is drawn at least one pixel wide.
export function markerRuns(differ, {fromS, toS, width}) {
    const px = width / (toS - fromS + 1);
    const runs = [];
    let cur = null;
    for (const d of [...differ].sort((x, y) => x.fromS - y.fromS)) {
        if (d.toS < fromS || d.fromS > toS) {
            continue;
        }
        const x = (Math.max(d.fromS, fromS) - fromS) * px;
        const end = (Math.min(d.toS, toS) + 1 - fromS) * px;
        if (cur && x - cur.end < 1) {
            cur.end = Math.max(cur.end, end);
        } else {
            cur = {x, end, fromS: d.fromS};
            runs.push(cur);
        }
    }
    return runs.map(r => ({x: r.x, w: Math.max(1, r.end - r.x), fromS: r.fromS}));
}
