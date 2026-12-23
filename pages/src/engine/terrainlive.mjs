// Live terrain (spec docs/superpowers/specs/2026-11-27-paceline-live-terrain-design.md, "The design" and
// "Details settled after the builder check"). The turn clocks need to know when the team is on a climb or
// a descent: the countdown pauses there (rotation.mjs hillMode). Until now that came from the route
// profile (terrain.mjs) or from my own live grade alone (rotation.mjs climbState). This module decides
// from what the road does to the group: my grade, the group's speed relative to its own flat speed, and
// the group's draft (a climbing group rides apart and in no draft, a descending one tucks in with a
// lot of draft). Pure functions, so they can be tested with node --test and replayed.
// User decision (27 Nov 2026: "live signals primary"): grade, relative speed and draft decide, the route
// profile is only foresight ("ob wir überhaupt noch das Streckenprofil brauchen ..."): a hill of the
// same kind within PRE_M ahead makes the evidence needed for the start half as big.
// The thresholds below were the starting values; after the replay the user kept them all and picked SCORE_IN 12.
// Evidence, not a rule: per kind of hill (climb, descent) a score moves by one per 1 Hz sample, +1 when
// at least 2 of its 3 indicators are on, -1 when none is, unchanged otherwise. A hill starts when the
// score reaches SCORE_IN and ends when it falls to 0, so a few samples of counter-grade (a bump on a
// descent) do not end it. Missing input = indicator off.
import {ROT_MAX_AGE_MS} from './rotation.mjs';
import {MAX_AGE_MS} from './recording.mjs';

export const G_UP = 3;                      // grade (%) of a climb; a descent is at most -3
export const V_UP = 0.8;                    // climb: group speed at most 0.8 of its flat speed
export const V_DOWN = 1.2;                  // descent: at least 1.2 of it
export const D_UP = 20;                     // climb: group draft (W) at most 20
export const D_DOWN = 250;                  // descent: at least 250
// SCORE_IN 12: user, 27 Nov 2026, after the replay: "Beides 12" (live terrain and the hill end on, SCORE_IN 12;
// replay without foresight: silent seconds on hills 8070 -> 5655, puller right unchanged 93.1 %).
export const SCORE_IN = 12;                 // a hill starts at this score ...
export const SCORE_MAX = SCORE_IN + 10;     // ... and the score never goes higher, so a hill ends within 22 samples
export const PRE_M = 200;                   // the profile's hill of the same kind this close ahead halves SCORE_IN
export const ROLLER_S = 45;                 // a climb is a roller ('flag') until it has lasted 45 samples (ROLLER_LIVE_MS) ...
export const ROLLER_GAIN_M = 15;            // ... or gained / lost 15 m of altitude from its start
// A descent's own ROLLER_S (11 Dec 2026: most descents last 15-30 s, the descent became real only after them). 15: user, 11 Dec
// 2026, after the analyser simulation, "Ja, B15 als Standard" (run #72 base, #74 B15: held-back races wrong changes
// 13 -> 8, countdown jumps 83 -> 76; the cost: lost seconds 188 -> 219). 0 = a descent is real from its first sample. A run that sets only ROLLER_S leaves
// descents at this.
export const ROLLER_DOWN_S = 15;
// The descent sprint trigger (user, 11 Dec 2026: "Abfahrt und Sprint != Puller"), on by default since 16 Dec 2026 (below).
// Race F10 (10 Dec 2026): a rider who was not the plan's next sprinted to the front on a live descent roller, rode
// there about 14 s, and the change signals made him owner; on descents riders drop back and sprint forward. A
// sprinter (sprinters()): a rider of my chain, not the puller, at least SPRINT_F times the median power of the other
// riders of my chain and at least SPRINT_MIN_W. A sprint: the same rider a sprinter in SPRINT_S samples in a row.
// SPRINT_ON 1: a descent roller is real (pause) while a sprint is on. 2: as 1, and with no hill on a sprint starts a
// descent, real at once, when the descent score is above the climb score. 0: no trigger. The end is today's (score 0).
// SPRINT_MIN_W: without a floor a coasting group (median near 0 W) makes every pedalling rider a sprinter, which is
// ROLLER_DOWN_S 0 again; the offline scan behind the decision used 250 W. 0 gives the rule exactly as worded.
// The shipped setting (user, 16 Dec 2026, after the analyser sweeps: "W/kg + Halten 0.7"): SPRINT_ON 1, SPRINT_F 1.75,
// SPRINT_WKG 1, HOLD_LO 0.7, run #104 (#103: the trigger alone, both on engine f2a282859727). Against the base (#102)
// the hold takes a wrong return and a clock restart away in F10 (13:14, 13:16). In F26 (37:25 to 40:24) it keeps the
// rider who took the front at 37:25 and rode his power to 40:24 while another sprinted past and dropped back (37:30 to
// 37:45): the user's leapfrog. The hold is right there and the reference, which starts that pull at 37:50, is not
// (user, 17 Dec 2026). The median test saw no sprint in F26 (4 of 5 samples); the hold alone acted. Since 17 Dec 2026
// the shipped sprint is the own-baseline test (SPRINT_OWN, below): SPRINT_F and SPRINT_WKG are read with SPRINT_OWN 0.
export const SPRINT_ON = 1;                 // was 0 (off); user, 16 Dec 2026, runs #103/#104
export const SPRINT_F = 1.75;               // was 2.0; user, 16 Dec 2026, runs #103/#104
export const SPRINT_S = 5;
export const SPRINT_MIN_W = 250;
// The sprint in W/kg and the coasting puller (user, 14 Dec 2026; W/kg on by default since 16 Dec 2026). On a descent "front
// rider under 1 W/kg, a rider behind over 5 W/kg" is no handover: everyone rolls or riders leapfrog, "ein klarer Indikator
// für Chaos/Countdown blocker"; "beachte die relativen Watt. 250W sind für mich 4.5W/kg"; "unabhängig könnte man
// beobachten ob der Puller weiterhin seine Leistung tritt oder rausnimmt". SPRINT_WKG 1: sprinters() compares W/kg, power
// over the rider's plan weight, me included (the plan is the source the riders' mods share; my live Zwift weight would
// make them disagree. A replay shares it only when its plan file holds the weights: uploads drop them, logupload.mjs
// UPLOAD_DROP_PLAN_FIELDS, and the plan code does not cover them, plan.mjs planSig, so two files with one code can
// differ in weights; a server plan reaches every mod with its weights whatever the code), floor SPRINT_MIN_WKG
// (SPRINT_MIN_W unread), the factor SPRINT_F on the others' median W/kg. A rider without a usable plan weight (a number
// above 0) has no value: neither a sprinter nor one of the others, so a plan without weights never fires. The hold
// reads the puller's plan watts only and runs for him without a weight (user, 17 Dec 2026: "Nur für ihn", "ohne gewicht
// einfach die watt nehmen"), so with this test a plan without weights holds without a trigger; SPRINT_OWN judges such a
// rider in watts. SPRINT_COAST_WKG above 0 (with SPRINT_ON 1 or
// 2): a sprint is on only if the puller (the turn owner, not the front rider, who on a descent is often the sprinter)
// rode under SPRINT_COAST_WKG in at least one of the last SPRINT_S samples, the sprint's own; missing data = no coasting
// known = no sprint. One raw sample, no mean: in F10 the owner rode 3.9, 3.6, 3.3, 0.6, 0 W/kg against the sprinter's
// 9.7-11.3; "under 1.0 in all five" kept 4 of the 6 triggers of the offline scan, a 5- or 3-sample mean (2.3, 1.3) lost
// that case, "one of the five" kept 5 of 6 and dropped the one it is for (the puller steady at 4.0 W/kg).
export const SPRINT_WKG = 1;                // was 0 (watts); user, 16 Dec 2026, runs #103/#104
export const SPRINT_MIN_WKG = 4.5;
export const SPRINT_COAST_WKG = 0;
// The descent hold, on by default since 16 Dec 2026 (user, 14 Dec 2026: "Sekunden mit Strich statt Countdown sind hier kein
// Verlust. es gibt sowieso wenig zu managen. Man kann den Puller countdown aber weiterlaufen lassen wenn der weithin im
// Bereich seiner Leistung tritt. (Bei sprinteinlagen wird das nicht der fall sein)"). HOLD_LO above 0: on a real descent
// while the puller (the turn owner) rides in his range, out.hill is {mode: 'pause', descent: true, hold: true} and his
// countdown runs on. The range: the mean of his last HOLD_N (5) power samples over his plan watts, HOLD_LO <= mean <=
// HOLD_HI. Plan watts, not his own pull power of this race: over all races the true puller (reference front, 8 s or more
// in front) rides a median 0.99 of his plan watts on the flat and 0.97 on descents of -2 to -4 % (10th percentile 0.81
// and 0.73); against his own mean front power of the race the figures are the same (1.02, 0.98), and that reference needs
// new state and does not exist in his first pull; the power filter uses plan watts too (turns.mjs FILTER_OWNER_FRAC). 5
// samples: the engine's own "a rider's power" (turns.mjs POWER_N); one sample at 0 W ends the hold when his mean was
// under 1.25 times HOLD_LO (four samples at 0.83 and one at 0 give 0.66), and a sample without his power starts the
// series over (no hold for 5 samples); in both cases the owner rules run as without the hold. An ease-off ends it
// within one or two samples. HOLD_HI 1.3: the puller is never a sprinter, so only this ends the hold when he sprints
// himself; a true puller's 5-sample mean is above 1.3 in 0 % of the flat and at most 2 % of the descent seconds. The hold
// only takes away: no climb display starts (climbdisplay.mjs, both triggers) and no owner rule runs (turns.mjs step 8: no
// change, no return); it adds no way to change. A display already on is not ended by it. The sprint latch: once a sprint
// is on during a descent (SPRINT_ON's "a sprint is on", with SPRINT_COAST_WKG's condition if set) the hill state gets
// sprint: true and that descent holds no more until it ends. The owner rules stay off until the puller has eased off (his
// mean under HOLD_LO): on a real descent with his mean at HOLD_LO or above but no hold, because a sprint is latched or
// his mean is above HOLD_HI (his own surge), out.hill is the stay, {mode: 'pause', descent: true, stay: true}: no owner
// rule runs (turns.mjs step 8), but a climb display starts and ends by today's rules. So a sprint only gives the display
// its start back. Why (review of Task 5, 14 Dec 2026): a 5 s sprint of any rider ended the hold and in the same step made
// the plan's next the owner although the puller rode his power; decision 1: a sprint is a blocker, never a change signal.
// det.terrain shows hold and stay (terrainDet spreads out.hill, turntable.mjs), also during a display.
// A pull through a held descent is learned as the rider's own pull (ownpull.mjs; B4, open by the user's decision of 17
// Dec 2026). Not learning it (Task 10) was reverted: 0 in F26, worse in T22b (+21459) and F03b (+5606), cdref #104/#108. The
// hold's own cost stays, which Task 10 never removed: F26 41:54 to 43:03, +7257 (#102, no hold, against #104).
export const HOLD_LO = 0.7;                 // was 0 (off); user, 16 Dec 2026, run #104 (#103 without it)
export const HOLD_HI = 1.3;
// The own-baseline sprint mode, on by default since 17 Dec 2026 (below). The user, 17 Dec 2026: "ist der median
// vergleich sinnvoll oder muss man mit dem fahrer selber vergleichen? ... der sprinter selber rollt hinten und hat dann
// seinen wattsprung"; on the proposal of a switch next to the median mode: "Ja, mit simulieren". SPRINT_OWN 1 (with
// SPRINT_ON 1 or 2) replaces the median test:
// a rider is compared with himself, he rolls, then he jumps. A jumper (sprinters()): a rider of my chain, not the puller,
// at least SPRINT_OWN_HI times his plan watts and over the floor: SPRINT_MIN_WKG on his plan weight, or, without a
// usable weight, SPRINT_MIN_W watts (user, 17 Dec 2026: "ohne gewicht einfach die watt nehmen ... die wkg brauchen wir ja
// im teamvergleich"); without usable plan watts never. A low baseline: his last SPRINT_OWN_BASE_S fractions of his plan
// watts before the jump, a full series, with a mean of at most SPRINT_OWN_LO. A sprint: a jumper in SPRINT_OWN_S samples
// in a row, the first of them on a low baseline. SPRINT_F, SPRINT_WKG and SPRINT_S are not read in this mode (SPRINT_MIN_W
// only for a rider without a weight); SPRINT_COAST_WKG's window is SPRINT_OWN_S; what a sprint does is SPRINT_ON's.
// Both series count the rider's own samples, not seconds, and a pause keeps them (turns.mjs keeps the state), so a
// baseline can be older than SPRINT_OWN_BASE_S seconds. A jump whose baseline lies before the crest makes the descent
// real and latched from its first samples (F10a 28:45 sits on that edge: four jumper samples at the hill's third).
// 0.6, 1.5, 10 and 4 are first guesses from an offline count over the races (grade at most -2 %, no engine logic): with 4
// samples the own rule found the leapfrogs F10a 13:10 #5 and 28:45 #5, F10b 28:47 and F26 37:33 #4, of which the median
// rule misses F26; it dropped the median rule's hits in F03 (7 -> 0), Z17 (3 -> 0) and F19 (2 -> 0) and cut F22 from 20
// to 6; a takeover at plan power (1.0-1.2 times plan) never counted. The count's baseline was a sliding window, the
// engine's is the samples before the first jump sample: near, not equal. The simulation sweeps all four.
// The default (user, 17 Dec 2026, after the simulation: "Ja, als Standard"): runs #108 (the median test with the hold,
// the setting of 16 Dec) and #109 (SPRINT_OWN 1 with the hold), both on engine cf756317999f, which still carried Task 10
// (reverted before the release), give the same countdown against the reference and the same figures but one (369
// against 368). The shipped engine is run #123 (ff44baa), equal to #104 (the setting of 16 Dec, no Task 10) by cdref and
// the figures. What a rider sees differs from the median test in F10a at 28:45, by 1 s, and in F22 at 71:23 to 71:48,
// the Info window's road groups for 26 s (there the median test made a roller real on one rider's steady power, no
// leapfrog). The own test alone finds the leapfrogs F10 13:10 and F26 37:33; the median test alone changed the terrain
// in F03a, F19, T22a and F22, none of them a leapfrog (it also latched descents in F03b 3:08, F10a 29:03, F10b 17:08,
// 17:42 and 29:05, and T22 58:14 to 58:29). In the sweep of the four values only SPRINT_OWN_S 3 and SPRINT_OWN_HI 1.3
// moved anything, both for the worse; they stay. A rider without a plan weight is judged in watts here, so a sprint
// in a plan without weights is seen (the median test sees none there: such a plan holds with no trigger).
export const SPRINT_OWN = 1;                // was 0 (off); user, 17 Dec 2026, runs #108/#109
export const SPRINT_OWN_LO = 0.6;
export const SPRINT_OWN_HI = 1.5;
export const SPRINT_OWN_BASE_S = 10;
export const SPRINT_OWN_S = 4;
export const V_REF_N = 300;                 // the speed reference: the median of the last 300 flat samples (a count)
export const V_REF_MIN = 60;                // fewer than 60 of them: the speed indicator is off
export const V_REF_MIN_KMH = 10;            // the reference learns riding speeds only: a pen at 3 km/h would make a normal pack look fast

export const DEFAULTS = Object.freeze({G_UP, V_UP, V_DOWN, D_UP, D_DOWN, SCORE_IN, PRE_M, ROLLER_S, ROLLER_GAIN_M, V_REF_N,
                                      V_REF_MIN, V_REF_MIN_KMH, ROLLER_DOWN_S,
                                      SPRINT_ON, SPRINT_F, SPRINT_S, SPRINT_MIN_W, SPRINT_WKG, SPRINT_MIN_WKG,
                                      SPRINT_COAST_WKG, HOLD_LO, HOLD_HI,
                                      SPRINT_OWN, SPRINT_OWN_LO, SPRINT_OWN_HI, SPRINT_OWN_BASE_S, SPRINT_OWN_S});
const NO_HILL = {mode: null, descent: false};
const CLIMB = 0;
const DESCENT = 1;
const SPRINT_OTHERS_MIN = 2;                // a sprinter's median needs the powers of at least 2 other riders
const HOLD_N = 5;                           // the hold: the puller's power = the mean of his last 5 samples (turns.mjs POWER_N)


export function initialLiveTerrain() {
    return {
        t: null,                            // the last sampleT
        score: [0, 0],                      // evidence of a climb, of a descent
        hill: null,                         // {kind, n, alt, real} while a hill is on: kind 0|1, samples since its start, altitude there
        ref: [],                            // speeds (km/h) of the last samples taken without a hill, oldest first
        out: {hill: NO_HILL, det: {score: [0, 0], ind: [[false, false, false], [false, false, false]]}},
    };
}


// The group: the riders of my chain without its front rider (me included unless I am the front rider),
// with the fresh rows of alignedPositions (me MAX_AGE_MS, others ROT_MAX_AGE_MS). `chain` is
// turns.mjs's st.chain, front first. Mean speed (km/h) and mean draft (W), each over the rows that
// have a finite value. No fresh row of a chain rider other than me behind the front: the group is only
// me. Then my own row stands in for the speed (none at all: null), but my own draft is no group draft:
// draft is null (27 Nov 2026 review: alone my draft ~0 kept a climb's draft indicator on, a climb held
// while I was dropped).
export function groupValues(nearby, {chain, selfId}) {
    const ids = new Set((chain || []).slice(1).map(c => String(c.id)));
    const rows = (nearby || []).filter(e => ids.has(String(e.athleteId)) && fresh(e, selfId));
    if (!rows.some(e => !isMe(e, selfId))) {
        const mine = (nearby || []).filter(e => isMe(e, selfId) && fresh(e, selfId));
        return {speed: meanOf(mine.map(e => e.state?.speed)), draft: null};
    }
    return {speed: meanOf(rows.map(e => e.state?.speed)), draft: meanOf(rows.map(e => e.state?.draft))};
}

// The sprinters of this sample (SPRINT_ON 1 or 2; else none): the ids (strings) of my chain's riders, front first,
// with a fresh row (as groupValues), who are not the puller (the turn owner), whose power is at least SPRINT_MIN_W
// and at least SPRINT_F times the median power of the other rows (puller and me included; fewer than 2: no
// sprinter). No puller, or none with a fresh row in my chain: nobody (missing data = no sprint). A rider given twice
// counts with his last row. SPRINT_WKG 1: the same on power over plan weight (`plan`, read only then and with SPRINT_OWN), floor
// SPRINT_MIN_WKG; a row without a finite power or a usable weight has no value. SPRINT_OWN 1: the jumpers instead, the
// riders (front first, fresh row, not the puller) at least SPRINT_OWN_HI times their plan watts and over the floor,
// SPRINT_MIN_WKG on a usable plan weight, else SPRINT_MIN_W watts; no plan watts: none. No minimum of other riders.
export function sprinters(nearby, {chain, selfId, puller, opts, plan}) {
    const o = {...DEFAULTS, ...opts};
    if (!sprintLevel(o) || puller === null || puller === undefined) {
        return [];
    }
    const {ids, powers} = chainPowers(nearby, {chain, selfId});
    const pullerId = String(puller);
    if (!powers.has(pullerId)) {
        return [];
    }
    if (o.SPRINT_OWN === 1) {
        return ids.filter(id => {
            const p = powers.get(id);
            const r = planRider(plan, id);
            const f = perKg(p, r?.watts);
            if (id === pullerId || f === null || f < o.SPRINT_OWN_HI) {
                return false;
            }
            const kg = perKg(p, r?.weight);
            return kg === null ? p >= o.SPRINT_MIN_W : kg >= o.SPRINT_MIN_WKG;
        });
    }
    const wkg = o.SPRINT_WKG === 1;
    const values = wkg ? new Map([...powers].map(([id, p]) => [id, perKg(p, planRider(plan, id)?.weight)])) : powers;
    const floor = wkg ? o.SPRINT_MIN_WKG : o.SPRINT_MIN_W;
    return ids.filter(id => {
        const w = values.get(id);
        if (id === pullerId || !Number.isFinite(w)) {
            return false;
        }
        const others = [...values].filter(([x]) => x !== id).map(([, p]) => p).filter(Number.isFinite);
        return others.length >= SPRINT_OTHERS_MIN && w >= floor && w >= o.SPRINT_F * median(others);
    });
}

// What the live terrain needs of this sample for the sprint and the hold: {sprinters} (sprinters()), and with SPRINT_ON 1
// or 2 and SPRINT_COAST_WKG above 0, or with HOLD_LO above 0, also the puller's load, puller {id, wkg, frac}: his power
// (his row as sprinters() finds it) over his plan weight and over his plan watts, each null without a row, a finite power
// or a usable plan value. With SPRINT_ON 1 or 2 and SPRINT_OWN 1 also fracs {id: power / plan watts} of every rider of my
// chain with a fresh row, a finite power and usable plan watts, the puller and me included (the weight is not read for it).
export function sprintInputs(nearby, {chain, selfId, puller, plan, opts}) {
    const out = {sprinters: sprinters(nearby, {chain, selfId, puller, opts, plan})};
    const o = {...DEFAULTS, ...opts};
    if (ownMode(o)) {
        const {powers} = chainPowers(nearby, {chain, selfId});
        out.fracs = Object.fromEntries([...powers].map(([id, p]) => [id, perKg(p, planRider(plan, id)?.watts)])
            .filter(([, f]) => f !== null));
    }
    if (!(sprintLevel(o) && o.SPRINT_COAST_WKG > 0) && !(o.HOLD_LO > 0)) {
        return out;
    }
    const id = puller === null || puller === undefined ? null : String(puller);
    const power = id === null ? undefined : chainPowers(nearby, {chain, selfId}).powers.get(id);
    const r = id === null ? undefined : planRider(plan, id);
    return {...out, puller: {id, wkg: perKg(power, r?.weight), frac: perKg(power, r?.watts)}};
}

// The ids of my chain (strings, front first, once each) and the power of each one's last fresh row there.
function chainPowers(nearby, {chain, selfId}) {
    const ids = [...new Set((chain || []).map(c => String(c.id)))];
    const powers = new Map();
    for (const e of nearby || []) {
        const id = String(e.athleteId);
        if (ids.includes(id) && fresh(e, selfId)) {
            powers.set(id, e.state?.power);
        }
    }
    return {ids, powers};
}

// The plan's rider of this id (the plan's ids compared as strings), or undefined.
function planRider(plan, id) {
    const riders = plan?.riders;
    return Array.isArray(riders) ? riders.find(r => String(r?.id) === id) : undefined;
}

// power / by, where `by` is usable (a number, finite, above 0: Number.isFinite refuses strings) and power finite; else null.
function perKg(power, by) {
    return Number.isFinite(power) && Number.isFinite(by) && by > 0 ? power / by : null;
}

// SPRINT_ON 1 or 2 as it is, anything else 0 (off).
function sprintLevel(o) {
    return o.SPRINT_ON === 1 || o.SPRINT_ON === 2 ? o.SPRINT_ON : 0;
}

// The own-baseline mode: SPRINT_OWN 1 with SPRINT_ON 1 or 2.
function ownMode(o) {
    return sprintLevel(o) > 0 && o.SPRINT_OWN === 1;
}

// A row young enough: mine MAX_AGE_MS, others ROT_MAX_AGE_MS.
function fresh(e, selfId) {
    return (e.age ?? 0) < (isMe(e, selfId) ? MAX_AGE_MS : ROT_MAX_AGE_MS);
}

function isMe(e, selfId) {
    return e.self === true || (selfId !== null && selfId !== undefined && String(e.athleteId) === String(selfId));
}

function meanOf(values) {
    const v = values.filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function median(values) {
    const s = [...values].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}


// One 1 Hz sample. prev: the state of the last call. grade: fraction (state.grade; 0.05 = 5 %).
// speed, draft: groupValues (null = not known). altitude: my own (m), for the roller rule. ahead:
// {kind: 'climb' | 'descent', inM} of the profile's next hill, or null. opts override the constants
// above by name (SCORE_MAX follows SCORE_IN unless given). A sampleT equal to the previous one (or
// none) changes nothing and returns the previous result. Returns {state, hill, det}: hill as
// hillMode's ({mode: 'pause' | 'flag' | null, descent}), det {score: [climb, descent], ind: [[g, v, d],
// [g, v, d]]} (booleans) for the recording. sprinters: this sample's sprinters() (ids; null = none), used only with
// SPRINT_ON 1 or 2: the state then has spr {id: samples in a row as a sprinter} of exactly these ids. puller: sprintInputs'
// puller (missing = none), used only with SPRINT_ON 1 or 2 and SPRINT_COAST_WKG above 0: the state then has low, the
// samples since the puller last rode under SPRINT_COAST_WKG (0 = this one), at most SPRINT_S; a sprint needs it under SPRINT_S.
// fracs: sprintInputs' fracs, used only with SPRINT_ON 1 or 2 and SPRINT_OWN 1 (the own-baseline mode): the state then has
// base {id: his last SPRINT_OWN_BASE_S fractions, oldest first}, a count starts only on a low baseline (lowBase; spr has
// only the riders whose count started), a sprint is a count of SPRINT_OWN_S, and low counts to SPRINT_OWN_S instead of SPRINT_S.
// With HOLD_LO above 0 (the hold) the puller is read too: the state has pul {id, f}, his id (null: none) and his last
// HOLD_N fractions of his plan watts, oldest first (a new id starts over; no id or no finite fraction: []), the hill state
// sprint: true once a sprint is on during a descent (to its end), and a hold gives hill {mode: 'pause', descent: true,
// hold: true}.
export function liveTerrainStep(prev, {sampleT, grade, altitude, speed, draft, ahead, sprinters: now, puller, fracs, opts}) {
    if (!Number.isFinite(sampleT) || sampleT === prev.t) {
        return {state: prev, hill: prev.out.hill, det: prev.out.det};
    }
    const o = {...DEFAULTS, ...opts};
    const scoreMax = o.SCORE_MAX ?? o.SCORE_IN + 10;
    // The relative speed: the group's speed over the median of its flat samples so far.
    const ref = prev.ref;
    const rel = Number.isFinite(speed) && ref.length >= o.V_REF_MIN && ref.length ?
        speed / median(ref) : null;
    const g = Number.isFinite(grade) ? grade * 100 : null;
    const on = (x, test) => x !== null && Number.isFinite(x) && test(x);
    const ind = [
        [on(g, x => x >= o.G_UP), on(rel, x => x <= o.V_UP), on(draft, x => x <= o.D_UP)],
        [on(g, x => x <= -o.G_UP), on(rel, x => x >= o.V_DOWN), on(draft, x => x >= o.D_DOWN)],
    ];
    const score = prev.score.map((s, k) => {
        const n = ind[k].filter(Boolean).length;
        return Math.min(scoreMax, Math.max(0, s + (n >= 2 ? 1 : n === 0 ? -1 : 0)));
    });
    // The sprint count: per rider, samples in a row as a sprinter; a sample without him drops him (starts over). The
    // own-baseline mode (SPRINT_OWN): a count starts (0 -> 1) only on a low baseline, his full series of the state before.
    const level = sprintLevel(o);
    const own = ownMode(o);
    const spr = {};
    for (const id of level ? now || [] : []) {
        const k = String(id);
        const n = prev.spr && Object.hasOwn(prev.spr, k) ? prev.spr[k] : 0;
        if (!own || n > 0 || lowBase(prev.base && Object.hasOwn(prev.base, k) ? prev.base[k] : null, o)) {
            spr[k] = n + 1;
        }
    }
    const base = own ? ownSeries(prev.base, fracs, o.SPRINT_OWN_BASE_S) : undefined;
    const sprS = own ? o.SPRINT_OWN_S : o.SPRINT_S;
    // The coasting puller (SPRINT_COAST_WKG): low counts up from his last sample under it; a state without low = SPRINT_S
    // (SPRINT_OWN_S in the own-baseline mode).
    const coast = level > 0 && o.SPRINT_COAST_WKG > 0;
    const low = !coast ? undefined : Number.isFinite(puller?.wkg) && puller.wkg < o.SPRINT_COAST_WKG ? 0 :
        Math.min((Object.hasOwn(prev, 'low') ? prev.low : sprS) + 1, sprS);
    const sprint = Object.values(spr).some(n => n >= sprS) && (!coast || low < sprS);
    // The hold's series of the puller's fractions (HOLD_LO): appended while the puller stays the same, else started over.
    const holdOn = o.HOLD_LO > 0;
    const pul = !holdOn ? undefined : pullerSeries(prev.pul, puller);
    let hill = prev.hill && {...prev.hill, n: prev.hill.n + 1};
    if (hill) {
        // The other kind is held at 0 while this one is on; the hill ends at 0.
        score[1 - hill.kind] = 0;
        if (score[hill.kind] === 0) {
            hill = null;
        }
    } else {
        const need = k => aheadOf(ahead, k, o.PRE_M) ? Math.ceil(o.SCORE_IN / 2) : o.SCORE_IN;
        const reach = [score[CLIMB] >= need(CLIMB), score[DESCENT] >= need(DESCENT)];
        let kind = null;
        if (reach[CLIMB] && reach[DESCENT]) {
            kind = score[CLIMB] > score[DESCENT] ? CLIMB : score[DESCENT] > score[CLIMB] ? DESCENT : null;
        } else if (reach[CLIMB] || reach[DESCENT]) {
            kind = reach[CLIMB] ? CLIMB : DESCENT;
        }
        // SPRINT_ON 2: no hill started by the scores, a sprint on and more descent than climb evidence: a descent, real.
        const jump = kind === null && level === 2 && sprint && score[DESCENT] > score[CLIMB];
        if (jump) {
            kind = DESCENT;
        }
        if (kind !== null) {
            hill = {kind, n: 0, alt: Number.isFinite(altitude) ? altitude : null, real: jump};
            score[1 - kind] = 0;
        }
    }
    if (hill && !hill.real) {
        // Roller until it has lasted ROLLER_S samples (a descent ROLLER_DOWN_S) or its altitude change (up on a
        // climb, down on a descent) from the start sample reaches ROLLER_GAIN_M, or (SPRINT_ON 1 or 2) a descent while a
        // sprint is on; real from then on.
        const change = hill.alt !== null && Number.isFinite(altitude) ?
            (altitude - hill.alt) * (hill.kind === CLIMB ? 1 : -1) : 0;
        hill.real = hill.n >= (hill.kind === CLIMB ? o.ROLLER_S : o.ROLLER_DOWN_S) || change >= o.ROLLER_GAIN_M ||
            (level > 0 && sprint && hill.kind === DESCENT);
    }
    // The sprint latch (HOLD_LO): a sprint during a descent ends its hold until the descent ends.
    if (holdOn && hill && hill.kind === DESCENT && sprint) {
        hill.sprint = true;
    }
    // Not eased off: a real descent and the puller's mean at HOLD_LO or above. The hold: no sprint latched and the mean at
    // most HOLD_HI; else the stay (the owner rules stay off, a climb display may start).
    const mean = holdOn && !!hill && hill.kind === DESCENT && hill.real ? pullerMean(pul.f) : null;
    const notEased = mean !== null && mean >= o.HOLD_LO;
    const hold = notEased && !hill.sprint && mean <= o.HOLD_HI;
    const stay = notEased && !hold;
    // The reference only learns the flat: samples taken with no hill after this one, at a riding speed
    // (V_REF_MIN_KMH; 27 Nov 2026 review: the pen at 3 km/h made the normal pack after it a descent).
    const next = !hill && Number.isFinite(speed) && speed >= o.V_REF_MIN_KMH ?
        [...ref, speed].slice(-o.V_REF_N) : ref;
    const out = {
        hill: hold ? {mode: 'pause', descent: true, hold: true} : stay ? {mode: 'pause', descent: true, stay: true} :
            hill ? {mode: hill.real ? 'pause' : 'flag', descent: hill.kind === DESCENT} : NO_HILL,
        det: {score: [...score], ind},
    };
    return {state: {t: sampleT, score, hill, ref: next, out, ...(level ? {spr} : {}), ...(own ? {base} : {}),
                    ...(coast ? {low} : {}), ...(holdOn ? {pul} : {})}, hill: out.hill, det: out.det};
}

// The own-baseline series: {id: his last n fractions, oldest first}, this sample's appended to the previous series; a rider
// without a finite fraction in this sample is not in it (his series starts over).
function ownSeries(prev, fracs, n) {
    const out = {};
    for (const [id, f] of Object.entries(fracs || {})) {
        if (Number.isFinite(f)) {
            out[id] = [...(prev && Object.hasOwn(prev, id) ? prev[id] : []), f].slice(-n);
        }
    }
    return out;
}

// A low baseline: a full series (SPRINT_OWN_BASE_S fractions) whose mean, summed oldest first, is at most SPRINT_OWN_LO.
function lowBase(f, o) {
    return Array.isArray(f) && f.length === o.SPRINT_OWN_BASE_S && f.reduce((a, b) => a + b, 0) / f.length <= o.SPRINT_OWN_LO;
}

// The hold's series: {id, f}, id the puller's (a string; null: none), f his last HOLD_N fractions, oldest first: this
// sample's appended to the previous series of the same id, else alone; [] without an id or a finite fraction.
function pullerSeries(prev, puller) {
    const id = puller?.id ?? null;
    if (id === null || !Number.isFinite(puller.frac)) {
        return {id, f: []};
    }
    const before = prev && prev.id === id ? prev.f : [];
    return {id, f: [...before, puller.frac].slice(-HOLD_N)};
}

// The puller's power: the mean of his HOLD_N fractions (summed oldest first); null while the series is shorter.
function pullerMean(f) {
    return f.length === HOLD_N ? f.reduce((a, b) => a + b, 0) / f.length : null;
}

// The profile's next hill counts as foresight when it is of this kind and at most PRE_M ahead.
function aheadOf(ahead, kind, preM) {
    return !!ahead && ahead.kind === (kind === CLIMB ? 'climb' : 'descent') &&
        Number.isFinite(ahead.inM) && ahead.inM >= 0 && ahead.inM <= preM;
}
