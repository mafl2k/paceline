// The gap to the wheel: how far a rider is behind the rider next ahead of him on the road, from the recorded gap_m of
// every rider (Sauce's gap distance from the recorder; smaller is further ahead). One pure function shared by the
// server (web/pulls.mjs, the Pull page's gapAhead) and the browser (pages/line.js, my gap to the wheel): a plain ES
// module without imports, so both can load it.

// Rider k's gap to the rider next ahead of him at index j: his gap_m minus the largest gap_m smaller than his (any
// other rider), to 1 decimal; null when k has no gap_m there or no one is ahead. gaps: a Map of position -> gap_m
// values (null where there is no row).
export function gapAhead(gaps, k, j) {
    const own = gaps.get(k)?.[j];
    if (own === null || own === undefined) {
        return null;
    }
    let next = null;
    for (const [q, values] of gaps) {
        const g = values[j];
        if (q !== k && g !== null && g < own && (next === null || g > next)) {
            next = g;
        }
    }
    return next === null ? null : Math.round((own - next) * 10) / 10;
}
