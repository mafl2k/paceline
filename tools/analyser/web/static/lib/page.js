// The analyser's element pages: the controls (race, view, run A, run B, the A|B toggle, zoom), fetching, the page
// state in the URL, the error box, the marker row of the seconds where A and B differ and the thin lane of the race's
// sections, around one page module's pure lanes(data, side). The DOM is touched only inside startPage, so node can
// import this module for its pure helpers.
//
// A page module (static/pages/<element>.js, loaded by lib/element.js) exports:
//   lanes(data, side, extra) -> Lane[]   pure; data the /api/element answer, side 'A' or 'B' (null on a page without
//                                        runs), extra what its extraControls' get() returns (undefined without)
//   extraControls(box, redraw) -> {get(), update?(data)}   optional: adds its own controls to box, calls redraw() when
//                                        one changes; update(data) is called with every answer
//   runs = false                         optional: a page of inputs only (no run asked for, no toggle, no marker row)
//   sharedTerrain = false                optional: leave out the terrain lanes every other page draws under the
//                                        sections lane (lanes.js terrainLanes; the terrain page has its own)
import {clearChart, drawLanes, drawMarkerRow, extent} from './chart.js';
import {terrainLanes} from './lanes.js';
import {ZOOMS, hms, readState, writeState, zoomWindow} from './time.js';

// The span a marker click shows when the whole race is on screen.
const JUMP_SPAN_S = ZOOMS[0];
const MIN_WIDTH = 480;


// The value lanes of both sides with one y scale each, so that flipping A and B never rescales: a value lane without
// its own y gets the extent of its values (and its dashed level) on both sides. A and B are lane lists or null; their
// lanes are matched by place (a page gives both sides the same lanes in the same order). Returns {A, B} as copies.
export function withSharedY({A = null, B = null}) {
    const n = Math.max(A?.length ?? 0, B?.length ?? 0);
    const ys = [];
    for (let i = 0; i < n; i++) {
        const both = [A?.[i], B?.[i]].filter(l => l && l.kind === 'value');
        ys.push(extent(both.map(l => l.values), both.map(l => l.dashed)));
    }
    const fill = list => list?.map((l, i) => (l.kind === 'value' && !l.y && ys[i] ? {...l, y: ys[i]} : l)) ?? null;
    return {A: fill(A), B: fill(B)};
}


// The /api/element request of a state: the element, race, view, runs (left out when null: the server's defaults; never
// on a page without runs) and the window (left out for the whole race).
export function elementQuery(element, state, {runs = true} = {}) {
    const q = new URLSearchParams({element});
    const keys = runs ? ['race', 'view', 'a', 'b', 'from', 'to'] : ['race', 'view', 'from', 'to'];
    for (const k of keys) {
        const v = state[k];
        if (v !== null && v !== undefined && v !== '') {
            q.set(k, String(v));
        }
    }
    return `/api/element?${q}`;
}


// The thin lane of the race's sections: the confirmed ones, and those its flags imply greyed (drawn first, below).
export function sectionsLane(sections) {
    const flags = (sections?.flags ?? []).map(s => ({kind: s.kind, fromS: s.fromS, toS: s.toS, label: s.kind, muted: true}));
    const confirmed = (sections?.confirmed ?? []).map(s => ({kind: s.kind, fromS: s.fromS, toS: s.toS,
                                                             label: s.note ? `${s.kind}: ${s.note}` : s.kind}));
    return {kind: 'band', label: 'sections', sections: [...flags, ...confirmed]};
}


// The choices of a run select: the defaults by name, then every run as #id, then the current spec when it is
// another name (a named reference or an identity typed into the URL).
export function runOptions(meta, current) {
    const out = [];
    const add = (value, label) => {
        if (!out.some(o => o.value === value)) {
            out.push({value, label});
        }
    };
    add(meta.defaults.a, `${meta.defaults.a} (its latest run)`);
    add(meta.defaults.b, `${meta.defaults.b} (the run of next's head)`);
    for (const r of meta.runs) {
        add(`#${r.id}`, `${r.label}${r.stale ? ' · old runner' : ''}`);
    }
    if (current) {
        add(current, current);
    }
    return out;
}


// A view's name in the view select: its id, position and marks.
export function viewLabel(v) {
    const marks = [v.counted ? null : 'not counted', v.made ? 'made-up' : null, v.chaosOnly ? 'chaos only' : null,
                   v.excluded ? 'excluded' : null].filter(Boolean);
    return [`${v.id} · #${v.pos}`, ...marks].join(' · ');
}


// The run a side drew, as its toggle names it.
export function runName(meta, side) {
    if (!side?.run) {
        return 'missing';
    }
    return meta?.runs.find(r => r.id === side.run.id)?.label ?? `#${side.run.id} ${side.run.identity}`;
}


// Every request of the pages: JSON, the page's token in X-Analyser-Token (the server needs it on a POST), an {error}
// answer thrown as an Error with that message.
const token = () => document.querySelector('meta[name="analyser-token"]')?.content ?? '';
export async function api(path, {method = 'GET', body = undefined} = {}) {
    const headers = {'X-Analyser-Token': token()};
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
    let json = null;
    try {
        json = await res.json();
    } catch {
        // not JSON: said below
    }
    if (!res.ok || json === null) {
        throw new Error(json?.error ?? `${method} ${path.split('?')[0]}: ${res.status} ${res.statusText}`);
    }
    return json;
}


// An element of the pages: attrs set as attributes (class as className, text as textContent, false, null and undefined
// left out), kids appended. Exported for the Pull and Ladder pages, which build their own controls (R14).
export function h(tag, attrs = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) {
            continue;
        }
        if (k === 'class') {
            node.className = v;
        } else if (k === 'text') {
            node.textContent = v;
        } else {
            node.setAttribute(k, v === true ? '' : String(v));
        }
    }
    node.append(...kids.filter(k => k !== null && k !== undefined));
    return node;
}
// A control with its label as a <div>, for a control that is a group of buttons (a <label> would pass a click on its
// text on to the first button). Exported for the Ladder page.
export function groupField(label, control) {
    return h('div', {class: 'field'}, h('span', {class: 'flabel', text: label}), control);
}
const svgNode = cls => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', cls);
    return s;
};
// A select's options ([{value, label}]) with value chosen (the first option when value is not among them).
export function fillSelect(select, options, value) {
    select.replaceChildren(...options.map(o => h('option', {value: o.value, text: o.label})));
    select.value = options.some(o => o.value === value) ? value : options[0]?.value ?? '';
}


// Starts an element page in root (default <main>): reads the state from the URL, loads /api/meta, builds the
// controls and draws the element's lanes (lanes(data, side, extra)) under the sections lane and, unless the page opts
// out (sharedTerrain false), the terrain lanes.
// notice: a line shown under the heading (lib/element.js: the page module could not be loaded).
export async function startPage({element, lanes, extraControls = null, runs = true, notice = null, sharedTerrain = true,
                                 root = document.querySelector('main')}) {
    const state = readState(location.search);
    // A window needs both ends, in order; anything else is the whole race.
    if (state.from === null || state.to === null || state.from > state.to) {
        state.from = null;
        state.to = null;
    }
    let meta = null;
    let data = null;
    let asked = 0;
    let extra = null;

    // The page's frame.
    const errorBox = h('div', {class: 'error', role: 'alert', hidden: true});
    const nav = h('nav', {class: 'elements', 'aria-label': 'Pages'});
    const raceSel = h('select', {id: 'race'});
    const viewSel = h('select', {id: 'view'});
    const aSel = h('select', {id: 'run-a'});
    const bSel = h('select', {id: 'run-b'});
    const toggle = h('button', {type: 'button', class: 'toggle', title: 'Flip between run A and run B (key t)',
                                'aria-keyshortcuts': 't'});
    const stateBadge = h('span', {class: 'badge', hidden: true});
    const zoomSeg = h('div', {class: 'seg', role: 'group', 'aria-label': 'Zoom'});
    const zoomLabel = h('span', {class: 'flabel zoomlab'});
    const extraBox = h('div', {class: 'extra'});
    const field = (label, control) => h('label', {class: 'field'}, h('span', {class: 'flabel', text: label}), control);
    const runFields = runs ? [field('Run A', aSel), field('Run B', bSel), toggle, stateBadge] : [];
    const controls = h('div', {class: 'filters'}, field('Race', raceSel), field('View', viewSel), ...runFields,
                       groupField('Zoom', zoomSeg), zoomLabel, extraBox);
    const markerSvg = svgNode('markers');
    const markerBox = h('div', {class: 'chart', hidden: !runs}, markerSvg);
    const chartSvg = svgNode('lanes');
    chartSvg.setAttribute('role', 'img');
    const chartBox = h('div', {class: 'chart'}, chartSvg);
    const sideError = h('p', {class: 'side-error', hidden: true});
    const heading = h('h1', {text: element});
    root.replaceChildren(...[h('header', {class: 'top'}, heading, nav), notice ? h('p', {class: 'notice', text: notice}) : null,
                             controls, errorBox, h('div', {class: 'card'}, markerBox, chartBox, sideError)].filter(Boolean));
    document.title = `Analyser ${element}`;

    const showError = msg => {
        errorBox.textContent = msg;
        errorBox.hidden = !msg;
    };
    const raceOf = () => meta?.races.find(r => r.key === state.race) ?? null;
    const writeUrl = () => history.replaceState(null, '', `${location.pathname}${writeState(state)}`);
    const linkState = () => writeState({...state, pull: null});

    function drawNav() {
        // start, every element page, then the Pull and Ladder pages.
        const link = (name, href, current) => h('a', {href, 'aria-current': current ? 'page' : null, text: name});
        nav.replaceChildren(link('start', `/${linkState()}`, false),
                            ...[...(meta?.elements ?? []), 'pulls', 'ladder']
                                .map(e => link(e, `/e/${encodeURIComponent(e)}${linkState()}`, e === element)));
    }

    function drawZoom() {
        if (!meta) {
            return;
        }
        const N = raceOf()?.N ?? 0;
        const whole = state.from === null && state.to === null;
        const span = whole ? null : state.to - state.from + 1;
        zoomSeg.replaceChildren(...ZOOMS.map(z => {
            const b = h('button', {type: 'button', 'aria-pressed': String(z === null ? whole : !whole && span === z),
                                   text: z === null ? 'whole race' : `${z / 60} min`});
            b.addEventListener('click', () => setZoom(z));
            return b;
        }));
        zoomLabel.textContent = whole ? `whole race ${hms(N)}` : `${hms(state.from)} to ${hms(state.to + 1)}`;
    }

    // The window on screen: the zoom step z (null: whole race) around the current centre.
    function setZoom(z) {
        const N = raceOf()?.N;
        if (!N) {
            return;
        }
        const centerS = state.from === null ? N / 2 : (state.from + state.to + 1) / 2;
        setWindow(zoomWindow({N, centerS, spanS: z}));
    }
    function setWindow({fromS, toS}) {
        const N = raceOf()?.N ?? 0;
        const whole = fromS <= 0 && toS >= N - 1;
        state.from = whole ? null : fromS;
        state.to = whole ? null : toS;
        load();
    }
    function jumpTo(fromS) {
        const N = raceOf()?.N;
        if (!N) {
            return;
        }
        const span = state.from === null ? JUMP_SPAN_S : state.to - state.from + 1;
        setWindow(zoomWindow({N, centerS: fromS, spanS: span}));
    }

    function flip() {
        if (!runs) {
            return;
        }
        state.side = state.side === 'A' ? 'B' : 'A';
        writeUrl();
        drawNav();
        draw();
    }

    function fillControls() {
        fillSelect(raceSel, meta.races.map(r => ({value: r.key, label: r.train ? `${r.key} · train` : r.key})), state.race);
        state.race = raceSel.value || null;
        const views = raceOf()?.views ?? [];
        const viewOpts = views.map(v => ({value: v.id, label: viewLabel(v)}));
        if (state.view && !views.some(v => v.id === state.view)) {
            viewOpts.push({value: state.view, label: `${state.view} · gone from the input store`});
        }
        fillSelect(viewSel, viewOpts, state.view ?? views.find(v => v.counted)?.id ?? views[0]?.id);
        if (runs) {
            fillSelect(aSel, runOptions(meta, state.a), state.a ?? meta.defaults.a);
            fillSelect(bSel, runOptions(meta, state.b), state.b ?? meta.defaults.b);
        }
    }

    // The answer of the window on screen, with the side drawn.
    function draw() {
        const width = Math.max(MIN_WIDTH, chartBox.clientWidth || 900);
        drawZoom();
        if (!data) {
            return;
        }
        const N = data.N;
        const side = runs ? state.side : null;
        const shown = runs ? data[side] : null;
        let own = [];
        sideError.hidden = true;
        if (runs) {
            toggle.textContent = `${side}: ${runName(meta, shown)}`;
            const st = shown?.run ? shown.state : null;
            stateBadge.hidden = !shown?.run || st === 'current';
            stateBadge.textContent = st ? `figures ${st}` : 'no figures';
            drawMarkerRow(markerSvg, {N, differ: data.differ, window: {fromS: data.fromS, toS: data.toS}, width, onJump: jumpTo,
                                      empty: data.A?.run && data.B?.run ? 'A and B do not differ in this element'
                                                                        : 'no comparison: a run is missing'});
        }
        try {
            if (runs) {
                const has = s => Boolean(data[s]?.run);
                const both = withSharedY({A: has('A') ? lanes(data, 'A', extra?.get()) : null,
                                          B: has('B') ? lanes(data, 'B', extra?.get()) : null});
                if (shown?.run) {
                    own = both[side];
                } else {
                    sideError.textContent = `Run ${side}: ${shown?.error ?? 'missing'}`;
                    sideError.hidden = false;
                }
            } else {
                own = withSharedY({A: lanes(data, null, extra?.get())}).A;
            }
        } catch (e) {
            showError(`This page could not draw its lanes: ${e?.message ?? e}`);
            own = [];
        }
        chartSvg.setAttribute('aria-label', `${element}, ${runs ? `run ${side}, ` : ''}${hms(data.fromS)} to ${hms(data.toS + 1)}`);
        drawLanes(chartSvg, {fromS: data.fromS, toS: data.toS, lanes: [sectionsLane(data.sections),
                             ...(sharedTerrain ? terrainLanes(data.terrain, data.toS - data.fromS + 1) : []), ...own], width,
                             onZoom: (fromS, toS) => setWindow({fromS, toS}), onWhole: () => setWindow({fromS: 0, toS: N - 1})});
    }

    async function load() {
        writeUrl();
        drawNav();
        drawZoom();
        if (!state.race) {
            showError('No race in the input store yet: import the race data first.');
            return;
        }
        const mine = ++asked;
        try {
            const answer = await api(elementQuery(element, state, {runs}));
            if (mine !== asked) {
                return;
            }
            showError('');
            data = answer;
            if (!state.view && data.view) {
                state.view = data.view;
                viewSel.value = data.view;
                writeUrl();
                drawNav();
            }
            extra?.update?.(data);
            draw();
        } catch (e) {
            if (mine === asked) {
                // The old answer's chart is not this state's: cleared, the error in its place.
                data = null;
                clearChart(markerSvg);
                clearChart(chartSvg);
                chartSvg.removeAttribute('aria-label');
                sideError.hidden = true;
                showError(String(e?.message ?? e));
            }
        }
    }

    raceSel.addEventListener('change', () => {
        state.race = raceSel.value;
        state.view = null;
        state.from = null;
        state.to = null;
        data = null;
        fillControls();
        load();
    });
    viewSel.addEventListener('change', () => {
        state.view = viewSel.value;
        load();
    });
    for (const [sel, key] of [[aSel, 'a'], [bSel, 'b']]) {
        sel.addEventListener('change', () => {
            state[key] = sel.value === meta.defaults[key] ? null : sel.value;
            load();
        });
    }
    toggle.addEventListener('click', flip);
    document.addEventListener('keydown', e => {
        if (e.key !== 't' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) {
            return;
        }
        if (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable]')) {
            return;
        }
        e.preventDefault();
        flip();
    });
    let pending = 0;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(pending);
        pending = requestAnimationFrame(draw);
    });

    if (extraControls) {
        extra = extraControls(extraBox, draw) ?? null;
    }
    try {
        meta = await api('/api/meta');
    } catch (e) {
        showError(String(e?.message ?? e));
        return;
    }
    if (!meta.elements.includes(element)) {
        showError(`No element page ${element}.`);
    }
    fillControls();
    await load();
}
