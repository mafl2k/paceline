// The analyser's run identity: the one string a stored engine run is keyed by. It is the engine
// (a release tag or a 12-hex checkout hash), then every setting that differs from the engine's own
// defaults as `module.KEY=value`, then the mode switches as `mode.name=value`, joined by `|` and
// sorted, e.g. `a19e52f1c0de|gaps.GAP_ON_M=12|line.LINE_ON_M=8|mode.signals=off`. Parsing it gives
// the run's settings back. This module checks syntax only: whether a KEY exists is the engine's own
// checkParams at run time, so the analyser does not have to follow the engine's constants.

export const MODES = {
    core: ['rotation', 'turns'],
    filter: ['on'],
    provisional: ['on', 'off'],
    signals: ['on', 'off'],
    terrain: ['live', 'profile'],
    hillEnd: ['on', 'off'],
    finish: ['score', 'fixed'],
};

const ENGINE_RE = /^(v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?|[0-9a-f]{12})$/;
const MODULE_RE = /^[a-z][A-Za-z]*$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Plain decimal numbers only: Number() alone would also take '', ' 5' and '0x10'.
const NUMBER_RE = /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
// 'mode' is the module name of the mode switches, so no params module may be called that.
const MODE_MODULE = 'mode';


export function isEngineName(s) {
    return typeof s === 'string' && ENGINE_RE.test(s);
}


function checkEngine(engine) {
    if (!isEngineName(engine)) {
        throw new Error(`identity: engine must be a release tag (v1.2.3) or 12 hex digits, got ${JSON.stringify(engine)}`);
    }
}


function checkModule(mod) {
    if (!MODULE_RE.test(mod)) {
        throw new Error(`identity: bad module name ${JSON.stringify(mod)}`);
    }
    if (mod === MODE_MODULE) {
        throw new Error(`identity: "${MODE_MODULE}" is reserved for the mode switches, not a params module`);
    }
}


function checkKey(mod, key) {
    if (!KEY_RE.test(key)) {
        throw new Error(`identity: bad key ${JSON.stringify(key)} in ${mod}`);
    }
}


function checkMode(name, value) {
    if (!Object.hasOwn(MODES, name)) {
        throw new Error(`identity: unknown mode ${JSON.stringify(name)}`);
    }
    if (!MODES[name].includes(value)) {
        throw new Error(`identity: mode ${name} must be one of ${MODES[name].join(', ')}, got ${JSON.stringify(value)}`);
    }
}


// Plain string compare, so the order is the same on every machine (no locale).
function byName(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}


function isPlainObject(o) {
    return o !== null && typeof o === 'object' && !Array.isArray(o);
}


export function formatIdentity({engine, params = {}, modes = {}}) {
    checkEngine(engine);
    // [module, key, text] entries, sorted by module then key. Modes sort in as the module "mode".
    const rows = [];
    if (!isPlainObject(params) || !isPlainObject(modes)) {
        throw new Error('identity: params and modes must be objects');
    }
    for (const [mod, keys] of Object.entries(params)) {
        checkModule(mod);
        if (!isPlainObject(keys)) {
            throw new Error(`identity: params.${mod} must be an object`);
        }
        for (const [key, v] of Object.entries(keys)) {
            checkKey(mod, key);
            if (typeof v !== 'number' || !Number.isFinite(v)) {
                throw new Error(`identity: ${mod}.${key} must be a finite number, got ${JSON.stringify(String(v))}`);
            }
            rows.push([mod, key, String(Object.is(v, -0) ? 0 : v)]);
        }
    }
    for (const [name, v] of Object.entries(modes)) {
        checkMode(name, v);
        rows.push([MODE_MODULE, name, v]);
    }
    rows.sort((a, b) => byName(a[0], b[0]) || byName(a[1], b[1]));
    return [engine, ...rows.map(([m, k, v]) => `${m}.${k}=${v}`)].join('|');
}


export function parseIdentity(s) {
    if (typeof s !== 'string') {
        throw new Error('identity: must be a string');
    }
    const [engine, ...entries] = s.split('|');
    checkEngine(engine);
    const params = {};
    const modes = {};
    for (const entry of entries) {
        const eq = entry.indexOf('=');
        const dot = entry.indexOf('.');
        if (eq < 0 || dot < 1 || dot > eq) {
            throw new Error(`identity: bad entry ${JSON.stringify(entry)}, expected module.KEY=value`);
        }
        const mod = entry.slice(0, dot);
        const key = entry.slice(dot + 1, eq);
        const text = entry.slice(eq + 1);
        if (mod === MODE_MODULE) {
            checkKey(mod, key);
            if (Object.hasOwn(modes, key)) {
                throw new Error(`identity: duplicate ${mod}.${key}`);
            }
            checkMode(key, text);
            modes[key] = text;
            continue;
        }
        checkModule(mod);
        checkKey(mod, key);
        if (!NUMBER_RE.test(text) || !Number.isFinite(Number(text))) {
            throw new Error(`identity: bad value ${JSON.stringify(text)} for ${mod}.${key}, expected a finite number`);
        }
        if (Object.hasOwn(params, mod) && Object.hasOwn(params[mod], key)) {
            throw new Error(`identity: duplicate ${mod}.${key}`);
        }
        const v = Number(text);
        if (!Object.hasOwn(params, mod)) {
            params[mod] = {};
        }
        // defineProperty, not assignment: a key like __proto__ must stay an ordinary entry.
        Object.defineProperty(params[mod], key, {value: Object.is(v, -0) ? 0 : v, enumerable: true, writable: true, configurable: true});
    }
    return {engine, params, modes};
}


// The same run written one way, whatever way it was typed.
export function canonicalIdentity(s) {
    return formatIdentity(parseIdentity(s));
}


// The mode switches as the options runEngine takes.
const OPT_NAME = {terrain: 'terrainMode', finish: 'finishRule'};
const BOOLEAN_MODES = ['filter', 'provisional', 'signals', 'hillEnd'];

export function modesToOpts(modes) {
    const opts = {};
    for (const [name, v] of Object.entries(modes)) {
        opts[OPT_NAME[name] ?? name] = BOOLEAN_MODES.includes(name) ? v === 'on' : v;
    }
    return opts;
}
