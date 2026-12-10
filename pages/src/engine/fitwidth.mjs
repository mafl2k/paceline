// The Info window's letter width (user, 10 Dec 2026): the text size is fitted with Saira at its narrowest
// width (FIT_WDTH_MIN, the CSS "wdth"); then the letters get as wide as still fits at that same size, so a
// wide, flat window (where the height limits the size) gets more legible letters and a square one stays
// nearly as it was. Pure logic (no DOM, no Sauce imports).

export const FIT_WDTH_MIN = 70;
export const FIT_WDTH_MAX = 100;
export const FIT_WDTH_STEP = 5;


// The widest "wdth" that fits: tries min + step, min + 2·step, … up to max and returns the last one for
// which fits(w) is true, stopping at the first that is not (the text widens with wdth). min when min + step
// already fails; fits(min) is never called (the size was fitted at min).
export function widestFit(fits, {min = FIT_WDTH_MIN, max = FIT_WDTH_MAX, step = FIT_WDTH_STEP} = {}) {
    let best = min;
    for (let w = min + step; w <= max; w += step) {
        if (!fits(w)) {
            break;
        }
        best = w;
    }
    return best;
}
