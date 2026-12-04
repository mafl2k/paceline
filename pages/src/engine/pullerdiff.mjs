// The puller against his plan for captain mode (wish of a captain, 3 Dec 2026: "pulling rider in the table gets the
// diff to plan watts, 10 s average @ remaining time; an option in the settings", written like "−0.5@60s"): his mean
// power over the last PULLER_DIFF_MS against his plan watts, in the rider's target unit (W/kg by default, else W).
// Pure logic (no DOM, no Sauce imports).

export const PULLER_DIFF_MS = 10000;   // the average's window (the 10 s the captain asked for)
export const PULLER_DIFF_MIN_N = 5;    // at least this many power samples in it, else no figure

// His mean power (W) over the last PULLER_DIFF_MS from sensor rows [{t, w}] (sensors.mjs freshHistory; t in ms, a
// missing power null), only rows from `since` on (ms, his pull's start: the seconds in the draft before it would pull
// the figure down), or null with fewer than PULLER_DIFF_MIN_N samples (so the first seconds of a pull show none).
export function pullerAvgW(rows, {now, since = -Infinity}) {
    const from = Math.max(now - PULLER_DIFF_MS, since - 1);
    const ws = (rows ?? []).filter(r => r.t > from && r.t <= now && Number.isFinite(r.w)).map(r => r.w);
    return ws.length >= PULLER_DIFF_MIN_N ? ws.reduce((a, b) => a + b, 0) / ws.length : null;
}

// The difference as shown: W/kg with one decimal ('+0.3', '−0.5', '0.0') or whole watts ('+12', '−35'), the minus
// a real minus sign; null without his mean, his plan watts or (for W/kg) his weight.
export function pullerDiffText({avgW, planW, weightKg, unit}) {
    if (!Number.isFinite(avgW) || !Number.isFinite(planW) || planW <= 0) {
        return null;
    }
    const wkg = unit !== 'W';
    if (wkg && !(Number.isFinite(weightKg) && weightKg > 0)) {
        return null;
    }
    const d = wkg ? Math.round((avgW - planW) / weightKg * 10) / 10 : Math.round(avgW - planW);
    const text = wkg ? Math.abs(d).toFixed(1) : String(Math.abs(d));
    return d > 0 ? `+${text}` : d < 0 ? `−${text}` : text;
}
