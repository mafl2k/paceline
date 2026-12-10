// FROZEN REFERENCE (do not edit): a copy of tools/race-ref/engines.mjs `powerFeed` (and its KEEP_MS) at commit
// 73d58d9 (next, 28 Nov 2026), kept for the equality tests of the signal architecture (tests/sensors.test.mjs and
// later tasks): the new sensor store's own view must reproduce what this code held. The live adapter may change;
// this copy must not. Only change: `export` on both. `R` is an engine module (pages/src/engine/rotation.mjs: its
// pushPower and DRAFT_N).
// Note: KEEP_MS here is 10 s, the mod's paceline.mjs samplePower resets after display.mjs POWER_KEEP_MS (5 s).

export const KEEP_MS = 10000;


// My power samples (one per new world time, as samplePower does) and my last draft values; both
// start over after KEEP_MS without a sample. feed(self, now) returns the sample time or null.
export function powerFeed(R) {
    const draftN = R.DRAFT_N ?? 5;
    const f = {hist: [], drafts: [], lastWt: null, feed(self, now) {
        if (!self || self.state.worldTime === f.lastWt) {
            return null;
        }
        f.lastWt = self.state.worldTime;
        const last = f.hist.at(-1);
        if (last && now - last.t > KEEP_MS) {
            f.hist = [];
            f.drafts = [];
        }
        f.hist = R.pushPower(f.hist, {t: now, w: self.state.power});
        if (Number.isFinite(self.state.draft)) {
            f.drafts = [...f.drafts, self.state.draft].slice(-draftN);
        }
        return now;
    }};
    return f;
}
