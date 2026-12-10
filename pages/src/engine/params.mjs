// The engine settings tree: every decision constant of eight engine modules, settable per run.
//   {line: {LINE_ON_M: 8}, gaps: {GAP_ON_M: 12}}
// Modules: line (inline.mjs), signals (signals.mjs), gaps (gaps.mjs), groups (groups.mjs), terrain (terrainlive.mjs,
// plus the derived SCORE_MAX), finish (finishscore.mjs), own (ownpull.mjs) and change (changescore.mjs). Inside each,
// the constants' own names. A misspelt module or key, or a value that is not a finite number, is an error: a run never quietly falls back to the defaults.
// Imported by pipeline.mjs and tools only, never by the main chain (turns.mjs and what it imports; tests walk that).
// Pure logic (no DOM, no Sauce imports).
import {DEFAULTS as LINE} from './inline.mjs';
import {DEFAULTS as SIGNALS} from './signals.mjs';
import {DEFAULTS as GAPS} from './gaps.mjs';
import {DEFAULTS as GROUPS} from './groups.mjs';
import {DEFAULTS as TERRAIN} from './terrainlive.mjs';
import {DEFAULTS as FINISH} from './finishscore.mjs';
import {DEFAULTS as OWN, OWN_KEEP} from './ownpull.mjs';
import {DEFAULTS as CHANGE} from './changescore.mjs';
import {SENSOR_KEEP_N, SENSOR_KEEP_MS} from './sensors.mjs';

export const PARAM_DEFAULTS = Object.freeze({
    line: LINE, signals: SIGNALS, gaps: GAPS, groups: GROUPS, terrain: TERRAIN, finish: FINISH, own: OWN, change: CHANGE,
});

const MODULES = Object.keys(PARAM_DEFAULTS);
// Settable but without a default: derived from another key when not given (terrainlive: SCORE_IN + 10).
const EXTRA_KEYS = {terrain: ['SCORE_MAX']};
// Upper bounds: the per-step series (the gap warning's, and the in-line score's draft) come from the sensor store, which
// keeps a rider's entries for SENSOR_KEEP_MS or his last SENSOR_KEEP_N values, whichever reaches further
// (sensors.mjs). Above SENSOR_KEEP_N the series is only guaranteed while that time window covers it, so the bound keeps
// every run exact.
const MAX = {gaps: {GAP_POWER_N: SENSOR_KEEP_N, GAP_DV_N: SENSOR_KEEP_N, GAP_DRAFT_N: SENSOR_KEEP_N,
                    GAP_POWER_MIN: SENSOR_KEEP_N},
             line: {LINE_DRAFT_N: SENSOR_KEEP_N}};

// A value for an error message: strings quoted with their type, numbers like NaN as they are.
const show = v => typeof v === 'string' ? `${JSON.stringify(v)} (string)`
    : typeof v === 'number' ? String(v) : `${v === null ? 'null' : JSON.stringify(v)} (${v === null ? 'null' : typeof v})`;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// The tree itself when it is valid ({} for none), else an Error naming the module and the key.
export function checkParams(tree) {
    if (tree === null || tree === undefined) return {};
    if (!isObject(tree)) throw new Error('params: must be an object of modules');
    for (const [name, part] of Object.entries(tree)) {
        if (!MODULES.includes(name)) {
            throw new Error(`params: unknown module ${name} (known: ${MODULES.join(', ')})`);
        }
        if (!isObject(part)) throw new Error(`params: ${name} must be an object of settings`);
        const known = [...Object.keys(PARAM_DEFAULTS[name]), ...(EXTRA_KEYS[name] || [])];
        for (const [key, value] of Object.entries(part)) {
            if (!known.includes(key)) throw new Error(`params: unknown setting ${name}.${key}`);
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new Error(`params: ${name}.${key} must be a finite number, not ${show(value)}`);
            }
            const max = MAX[name]?.[key];
            if (max !== undefined && value > max) {
                throw new Error(`params: ${name}.${key} must be at most ${max} (above it the sensor store guarantees ` +
                                `the series only while its ${SENSOR_KEEP_MS / 1000} s window covers it), not ${value}`);
            }
        }
    }
    // The watch needs GAP_POWER_MIN samples of a series of at most GAP_POWER_N: with more wanted than kept it would never
    // have a mean and the easing-off watch would be off without a word.
    if (tree.gaps) {
        const g = {...PARAM_DEFAULTS.gaps, ...tree.gaps};
        if (g.GAP_POWER_MIN > g.GAP_POWER_N) {
            throw new Error(`params: gaps.GAP_POWER_MIN (${g.GAP_POWER_MIN}) must not exceed gaps.GAP_POWER_N ` +
                            `(${g.GAP_POWER_N}): the easing-off watch would never have enough samples`);
        }
    }
    // The own pull time compares a rider's last OWN_N pulls, of the OWN_KEEP it keeps: a whole number from 2 to
    // OWN_KEEP, never quietly another.
    const n = tree.own?.OWN_N;
    if (n !== undefined && !(Number.isInteger(n) && n >= 2 && n <= OWN_KEEP)) {
        throw new Error(`params: own.OWN_N must be a whole number from 2 to ${OWN_KEEP}, not ${n}`);
    }
    // The switch is a switch: 1 (the account decides the change) or 0 (today's rule), never a weight in between.
    const on = tree.change?.CHG_ON;
    if (on !== undefined && on !== 0 && on !== 1) {
        throw new Error(`params: change.CHG_ON must be 0 or 1, not ${on}`);
    }
    return tree;
}

// Trees are treated as immutable once resolved: a tree mutated afterwards is not checked again.
const resolved = new WeakMap();
const EMPTY = Object.freeze(Object.fromEntries(MODULES.map(m => [m, Object.freeze({})])));

// {line, signals, gaps, groups, terrain, finish, own, change}: each a frozen object of only the given keys (empty when none).
// Memoised by the tree object, so a runner can pass the same tree every step.
export function resolveParams(tree) {
    if (tree === null || tree === undefined) return EMPTY;
    const key = isObject(tree) ? tree : null;
    if (key && resolved.has(key)) return resolved.get(key);
    const checked = checkParams(tree);
    const out = Object.freeze(Object.fromEntries(MODULES.map(m => [m, Object.freeze({...checked[m]})])));
    if (key) resolved.set(key, out);
    return out;
}
