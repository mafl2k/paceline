// The analyser's start page (static/start.html, served at /): the races with their flags, the runs (what they change,
// their note), the figures of run A beside run B per view with the tuned and the held-back races apart and the totals
// per section kind, and the made-up view check. The pure helpers (figureRows, checkRows, raceRows, runRows,
// pageLinks) are tested in node; the DOM is touched only inside startPage, which runs only in a browser (the last line
// guards it), so importing this module does nothing.
import {api, runOptions} from '../lib/page.js';
import {hms, readState, writeState} from '../lib/time.js';

// The figures of figuresTable, in its order, with the column heading each gets.
export const FIGURE_COLUMNS = [
    {key: 'pullerFlat', label: 'puller right flat %'},
    {key: 'pullerRest', label: 'on climbs %'},
    {key: 'stalls', label: 'stalls'},
    {key: 'changes.wrong', label: 'wrong changes'},
    {key: 'changes.ways.fallback.wrong', label: 'wrong by fallback'},
    {key: 'lostS', label: 'lost s'},
    {key: 'cdJumps', label: 'countdown jumps'},
    {key: 'cdVsRef', label: 'countdown vs ref'},
    {key: 'dispHill', label: 'silent s on climbs'},
    {key: 'finishStartS', label: 'finish start'},
    {key: 'gapAll.full', label: 'gap warning s'},
    {key: 'dropLag.med', label: 'drop warning s (median)'},
];
// The figures a totals row has (the others are a median or a second, which has no total) and those a kind row has.
const TOTAL_KEYS = ['pullerFlat', 'pullerRest', 'stalls', 'changes.wrong', 'changes.ways.fallback.wrong', 'lostS', 'cdJumps', 'dispHill',
                    'gapAll.full'];
const KIND_KEYS = ['pullerFlat', 'pullerRest', 'stalls', 'cdJumps'];
const KINDS = ['plain', 'chaos', 'hill', 'downhill', 'wrongPuller'];
const GROUPS = [['tuned', 'tuned races'], ['held', 'held-back races']];
const STATE_TEXT = {
    stale: 'figures made on other inputs than the input store has today',
    gone: 'no longer a view of its race in the input store',
};
const DASH = '–';


const text = v => (typeof v === 'number' ? String(+v.toFixed(2)) : String(v));

// One side's cell: '' when that run is missing (or the figure is not one the row has), a dash when the run has no value.
function cellText(missing, has, v) {
    if (missing || !has) {
        return '';
    }
    return v === null || v === undefined ? DASH : text(v);
}

function cellsOf(start, {keys, a, b}) {
    const missing = {A: Boolean(start.A?.error) || !a, B: Boolean(start.B?.error) || !b};
    return FIGURE_COLUMNS.map(({key}) => {
        const has = keys.includes(key);
        const cell = {key, A: cellText(missing.A, has, a?.[key]), B: cellText(missing.B, has, b?.[key])};
        cell.differs = cell.A !== '' && cell.B !== '' && cell.A !== DASH && cell.B !== DASH && cell.A !== cell.B;
        return cell;
    });
}


// The figures table of an /api/start answer as rows: [{group 'tuned'|'held', type 'view'|'total'|'kind', view, race,
// views, cells, ...}] in the order they are shown: per group its views (a gone one last, muted), then its totals row
// ('all views') and one row per section kind. cells: [{key, A, B, differs}] in FIGURE_COLUMNS order, the A and B
// texts '' where that run is missing, a dash where it has no value. A view row has markA and markB ('' | 'stale' |
// 'gone'), gone, muted (a gone view), chaosOnly, inTotals and a title naming the marks; a run's figures made on other
// inputs are marked, never hidden. Without figures (neither run resolved): [].
export function figureRows(start) {
    const f = start?.figures;
    if (!f) {
        return [];
    }
    const out = [];
    for (const [group] of GROUPS) {
        const rows = f.rows.filter(r => (r.tuned ? 'tuned' : 'held') === group);
        for (const r of [...rows.filter(x => !x.gone), ...rows.filter(x => x.gone)]) {
            const markA = r.state?.A === 'stale' || r.state?.A === 'gone' ? r.state.A : '';
            const markB = r.state?.B === 'stale' || r.state?.B === 'gone' ? r.state.B : '';
            const title = [markA && `A: ${STATE_TEXT[markA]}`, markB && `B: ${STATE_TEXT[markB]}`].filter(Boolean).join('; ');
            out.push({group, type: 'view', view: r.view, race: r.race, views: null, gone: Boolean(r.gone), muted: Boolean(r.gone),
                      chaosOnly: Boolean(r.chaosOnly), inTotals: Boolean(r.inTotals), markA, markB, title,
                      cells: cellsOf(start, {keys: FIGURE_COLUMNS.map(c => c.key), a: r.A, b: r.B})});
        }
        const t = f.totals?.[group];
        if (!t) {
            continue;
        }
        const total = {gone: false, muted: false, chaosOnly: false, inTotals: true, markA: '', markB: '', title: ''};
        out.push({...total, group, type: 'total', view: 'all views', race: null, views: t.views,
                  cells: cellsOf(start, {keys: TOTAL_KEYS, a: t.A, b: t.B})});
        for (const kind of KINDS) {
            const k = t.kinds?.[kind];
            if (k) {
                out.push({...total, group, type: 'kind', view: kind, race: null, views: k.views,
                          cells: cellsOf(start, {keys: KIND_KEYS, a: k.A, b: k.B})});
            }
        }
    }
    return out;
}


// The made-up view checks of an /api/start answer, one row per pair of recorders: {race, made, own, error, mark,
// cells}. error: why there is no check (words, from the server), then cells is null; else error is null, cells
// [{key, label, text}] and mark 'stale' when the run's output of either view is not current ('' otherwise).
export function checkRows(start) {
    const out = [];
    for (const {race, checks} of start?.viewChecks ?? []) {
        for (const c of checks) {
            if (c.error) {
                out.push({race, made: c.made, own: c.own, error: String(c.error), mark: '', cells: null});
                continue;
            }
            const d = c.toMyDiff ?? {};
            const num = v => (v === null || v === undefined ? DASH : text(v));
            const cells = [{key: 'seconds', label: 'seconds seen in both', text: num(c.seconds)},
                           ...['pul', 'toMy', 'line', 'gap', 'grp'].map(k => ({key: k, label: `${k} equal`, text: `${num(c.equal?.[k])} %`})),
                           {key: 'toMyMedAbs', label: 'countdown difference, median', text: num(c.toMyMedAbs)},
                           {key: 'toMyDiff', label: 'when the countdowns differ',
                            text: d.n ? `${d.n} s differ: median ${num(d.med)}, 90th percentile ${num(d.p90)}` : 'never differ'}];
            const stale = ['made', 'own'].some(k => c.state?.[k] && c.state[k] !== 'current');
            out.push({race, made: c.made, own: c.own, error: null, mark: stale ? 'stale' : '', cells});
        }
    }
    return out;
}


const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The races list: {key, train, length, flags: [text], views: 'n counted of m'}; the flags are train, the count of
// confirmed sections (none: left out), chaos until,
// each unjudged stretch, wrong plan until (the race's flags of /api/start) and the chaos-only and excluded recordings
// (of the views of /api/meta).
export function raceRows(meta, start) {
    const flagsOf = new Map((start?.races ?? []).map(r => [r.key, r]));
    return meta.races.map(r => {
        const fl = flagsOf.get(r.key)?.flags ?? {};
        const own = r.views.filter(v => !v.made);
        const chaos = own.filter(v => v.chaosOnly).length;
        const excluded = own.filter(v => v.excluded).length;
        const flags = [r.train ? 'train' : null,
                       r.sections > 0 ? plural(r.sections, 'section') : null,
                       fl.chaosUntilS > 0 ? `chaos until ${hms(fl.chaosUntilS)}` : null,
                       ...(fl.unjudgedS ?? []).map(([a, b]) => `unjudged ${hms(a)} to ${hms(b)}`),
                       fl.wrongPlanUntilS > 0 ? `wrong plan until ${hms(fl.wrongPlanUntilS)}` : null,
                       chaos ? `${plural(chaos, 'chaos-only view')}` : null,
                       excluded ? `${plural(excluded, 'excluded view')}` : null].filter(Boolean);
        return {key: r.key, train: r.train, length: hms(r.N), flags,
                views: `${r.views.filter(v => v.counted).length} counted of ${r.views.length}`};
    });
}


// The runs list: {id, label, changes (text), note, stale, side}; side 'A' or 'B' for the run a side of the start answer
// drew (else '').
export function runRows(meta, start) {
    return meta.runs.map(r => ({
        id: r.id, label: r.label,
        changes: r.changes.length ? r.changes.join(', ') : 'no change from the engine defaults',
        note: r.note ?? '', stale: Boolean(r.stale),
        side: start?.A?.id === r.id ? 'A' : start?.B?.id === r.id ? 'B' : '',
    }));
}


// The links to every element page and the Pull and Ladder pages with the chosen race, view and runs (the page state of
// lib/time.js: what is null is left out, so the page picks its own default).
export function pageLinks(meta, state) {
    const search = writeState({race: state.race ?? null, view: state.view ?? null, a: state.a ?? null, b: state.b ?? null});
    return [...meta.elements, 'pulls', 'ladder'].map(name => ({name, href: `/e/${encodeURIComponent(name)}${search}`}));
}


// ---- The page (browser only).

function h(tag, attrs = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false || v === '') {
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
const td = (cls, txt, attrs = {}) => h('td', {class: cls, text: txt, ...attrs});
const section = (title, ...kids) => h('section', {class: 'card'}, h('h2', {text: title}), ...kids);

function runsTable(rows) {
    if (!rows.length) {
        return h('p', {class: 'notice', text: 'No runs yet: ask.mjs run makes one.'});
    }
    return h('table', {class: 'grid'}, h('thead', {}, h('tr', {}, ...['run', 'changes', 'note', ''].map(t => h('th', {text: t})))),
             h('tbody', {}, ...rows.map(r => h('tr', {class: r.side ? 'is-picked' : null},
                 td('', r.label), td('', r.changes), td('', r.note),
                 td('', [r.side && `drawn as ${r.side}`, r.stale && 'old runner'].filter(Boolean).join(', ')),
             ))));
}

function racesTable(rows) {
    if (!rows.length) {
        return h('p', {class: 'notice', text: 'No race in the input store yet: import the race data first.'});
    }
    return h('table', {class: 'grid'}, h('thead', {}, h('tr', {}, ...['race', 'length', 'views', 'flags'].map(t => h('th', {text: t})))),
             h('tbody', {}, ...rows.map(r => h('tr', {}, td('', r.key), td('num', r.length), td('', r.views),
                                                       td('', r.flags.join(' · '))))));
}

function figuresTable(rows) {
    const head = h('thead', {},
        h('tr', {}, h('th', {rowspan: 2, text: 'view'}), h('th', {rowspan: 2, text: 'views'}),
          ...FIGURE_COLUMNS.map(c => h('th', {colspan: 2, class: 'fig', text: c.label}))),
        h('tr', {}, ...FIGURE_COLUMNS.flatMap(() => [h('th', {class: 'ab', text: 'A'}), h('th', {class: 'ab', text: 'B'})])));
    const body = [];
    for (const [group, title] of GROUPS) {
        const mine = rows.filter(r => r.group === group);
        if (!mine.length) {
            continue;
        }
        body.push(h('tr', {class: 'group'}, h('th', {colspan: 2 + 2 * FIGURE_COLUMNS.length, scope: 'colgroup', text: title})));
        for (const r of mine) {
            const label = r.type === 'view' ? `${r.view} (${r.race})` : r.view;
            const marks = [r.chaosOnly && 'chaos only', r.markA && `A ${r.markA}`, r.markB && `B ${r.markB}`].filter(Boolean);
            const name = h('td', {class: 'name', title: r.title}, label,
                           ...marks.map(m => h('span', {class: `badge mark-${/gone/.test(m) ? 'gone' : /stale/.test(m) ? 'stale' : 'plain'}`, text: m})));
            const cls = [r.type, r.muted ? 'muted' : null].filter(Boolean).join(' ');
            body.push(h('tr', {class: cls},
                        name, td('num', r.type === 'view' ? '' : String(r.views)),
                        ...r.cells.flatMap(c => [td(['num', r.markA ? 'stale' : '', c.differs ? 'differs' : ''].filter(Boolean).join(' '), c.A),
                                                 td(['num', r.markB ? 'stale' : '', c.differs ? 'differs' : ''].filter(Boolean).join(' '), c.B)])));
        }
    }
    return h('div', {class: 'scroll'}, h('table', {class: 'grid figures'}, head, h('tbody', {}, ...body)));
}

function checksTable(rows) {
    if (!rows.length) {
        return h('p', {class: 'notice', text: 'No race has a pair of recorders: no made-up view to check.'});
    }
    const labels = rows.find(r => r.cells)?.cells.map(c => c.label) ?? [];
    return h('div', {class: 'scroll'}, h('table', {class: 'grid'},
        h('thead', {}, h('tr', {}, h('th', {text: 'race'}), h('th', {text: 'made-up view against its own'}),
                         ...labels.map(l => h('th', {text: l})))),
        h('tbody', {}, ...rows.map(r => h('tr', {},
            td('', r.race),
            h('td', {class: 'name', title: r.mark ? 'the run\'s output of a view was made on other inputs than the input store has today' : null},
              `${r.made} against ${r.own}`, r.mark ? h('span', {class: 'badge mark-stale', text: r.mark}) : null),
            ...(r.cells ? r.cells.map(c => td('num', c.text)) :
                [h('td', {class: 'side-error', colspan: Math.max(1, labels.length), text: r.error})]))))));
}


export async function startPage({root = document.querySelector('main')} = {}) {
    const state = readState(location.search);
    let meta = null;
    let start = null;
    let asked = 0;
    const errorBox = h('div', {class: 'error', role: 'alert', hidden: true});
    const raceSel = h('select', {id: 'race'});
    const viewSel = h('select', {id: 'view'});
    const aSel = h('select', {id: 'run-a'});
    const bSel = h('select', {id: 'run-b'});
    const nav = h('nav', {class: 'elements', 'aria-label': 'Pages'});
    const body = h('div', {});
    const field = (label, control) => h('label', {class: 'field'}, h('span', {class: 'flabel', text: label}), control);
    const controls = h('div', {class: 'filters'}, field('Race', raceSel), field('View', viewSel), field('Run A', aSel), field('Run B', bSel));
    root.replaceChildren(h('header', {class: 'top'}, h('h1', {text: 'Analyser'}), nav), controls, errorBox, body);
    document.title = 'Analyser';

    const showError = msg => {
        errorBox.textContent = msg;
        errorBox.hidden = !msg;
    };
    const fill = (select, options, value) => {
        select.replaceChildren(...options.map(o => h('option', {value: o.value, text: o.label})));
        select.value = options.some(o => o.value === value) ? value : options[0]?.value ?? '';
    };
    const raceOf = () => meta.races.find(r => r.key === state.race) ?? null;
    const writeUrl = () => history.replaceState(null, '', `${location.pathname}${writeState(state)}`);

    function fillControls() {
        fill(raceSel, meta.races.map(r => ({value: r.key, label: r.train ? `${r.key} · train` : r.key})), state.race);
        state.race = raceSel.value || null;
        const views = raceOf()?.views ?? [];
        fill(viewSel, views.map(v => ({value: v.id, label: `${v.id} · #${v.pos}${v.counted ? '' : ' · not counted'}${v.made ? ' · made-up' : ''}`})),
             state.view ?? views.find(v => v.counted)?.id);
        state.view = viewSel.value || null;
        fill(aSel, runOptions(meta, state.a), state.a ?? meta.defaults.a);
        fill(bSel, runOptions(meta, state.b), state.b ?? meta.defaults.b);
    }

    function draw() {
        nav.replaceChildren(...pageLinks(meta, state).map(l => h('a', {href: l.href, text: l.name})));
        const parts = [section('Races', racesTable(raceRows(meta, start))), section('Runs', runsTable(runRows(meta, start)))];
        if (start) {
            const sides = ['A', 'B'].filter(s => start[s]?.error).map(s => h('p', {class: 'side-error', text: `Run ${s}: ${start[s].error}`}));
            parts.push(section('Figures, run A beside run B', ...sides,
                               start.figures ? figuresTable(figureRows(start)) : h('p', {class: 'notice', text: 'No figures: neither run could be read.'})));
            parts.push(section('Made-up view check (run B)', checksTable(checkRows(start))));
        }
        body.replaceChildren(...parts);
    }

    async function load() {
        writeUrl();
        const q = new URLSearchParams();
        for (const k of ['a', 'b']) {
            if (state[k]) {
                q.set(k, state[k]);
            }
        }
        const mine = ++asked;
        try {
            const answer = await api(`/api/start${q.toString() ? `?${q}` : ''}`);
            if (mine !== asked) {
                return;
            }
            showError('');
            start = answer;
        } catch (e) {
            if (mine === asked) {
                showError(String(e?.message ?? e));
                start = null;
            }
        }
        if (mine === asked) {
            draw();
        }
    }

    raceSel.addEventListener('change', () => {
        state.race = raceSel.value;
        state.view = null;
        fillControls();
        writeUrl();
        draw();
    });
    viewSel.addEventListener('change', () => {
        state.view = viewSel.value;
        writeUrl();
        draw();
    });
    for (const [sel, key] of [[aSel, 'a'], [bSel, 'b']]) {
        sel.addEventListener('change', () => {
            state[key] = sel.value === meta.defaults[key] ? null : sel.value;
            load();
        });
    }
    try {
        meta = await api('/api/meta');
    } catch (e) {
        showError(String(e?.message ?? e));
        return;
    }
    fillControls();
    await load();
}

if (typeof document !== 'undefined') {
    await startPage();
}
