// FROZEN REFERENCE (do not edit): pages/src/paceline.mjs `samplePower` at commit 73d58d9 (next, 28 Nov 2026), the
// lines that keep my power and draft samples, kept for the equality tests of the signal architecture
// (tests/sensors.test.mjs and later tasks): the new sensor store's own view must reproduce what this code held.
// The live mod may change; this copy must not. Changes from the original: the mod's globals (powerWt, hist,
// drafts, sampleT) are a state object passed in and returned (new object on a sample, the same one otherwise);
// the band, grade and distance lines are left out (they keep nothing of this state). The mod sets sampleT back to
// null after each engine step (rotate()): `stepped` does that.
import {selfEntry} from '../../../pages/src/engine/recording.mjs';
import {pushPower as pushHist, DRAFT_N} from '../../../pages/src/engine/rotation.mjs';
import {POWER_KEEP_MS} from '../../../pages/src/engine/display.mjs';


export function initialSamplePower() {
    return {powerWt: null, hist: [], drafts: [], sampleT: null};
}


// One sample per new self state (several nearby updates can carry the same one).
export function samplePower(st, list, now) {
    let {powerWt, hist, drafts, sampleT} = st;
    const me = selfEntry(list);
    if (!me || !me.state) {
        return st;
    }
    const wt = me.state.worldTime;
    if (wt !== undefined && wt !== null && wt === powerWt) {
        return st;
    }
    powerWt = wt;
    // After a gap in my data the old samples are no rest power to compare a jump with.
    const last = hist[hist.length - 1];
    if (last && now - last.t > POWER_KEEP_MS) {
        hist = [];
        drafts = [];
    }
    hist = pushHist(hist, {t: now, w: me.state.power});
    if (Number.isFinite(me.state.draft)) {
        drafts = [...drafts, me.state.draft].slice(-DRAFT_N);
    }
    sampleT = now;
    return {powerWt, hist, drafts, sampleT};
}


// rotate(): `sampleT = null` once the step has used it.
export function stepped(st) {
    return {...st, sampleT: null};
}
