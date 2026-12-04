// The Pull page (static/pulls.html, served at /e/pulls): the reference's pulls of a race and view with the false pulls
// of run A and B (/api/pulls, web/pulls.mjs pullList), and for the pull picked a window from 20 s before its start to
// 10 s after its end (/api/pull, pullWindow): power against the plan watts, draft, road gap and gap to the wheel of
// every rider involved, beside the reference front, the engine's puller and its change signals. startPage serves
// element pages only (R14), so this page builds its own controls with the same look: race, view, run A, run B, the A|B
// toggle (key t), the filter (all pulls / false pulls), the list and the window chart. The URL keeps race, view, a,
// b, side, filter and pull (the turn's index i in the reference; shown as i + 1).
//
// The pure helpers (listRows, windowLanes, sideError, riderRoles, pullsQuery, pullQuery, navLinks) are tested in
// node; the DOM is touched only inside pullPage, which runs only in a browser (the last line guards it), so importing
// this module does nothing.
//
// What A|B flips: the engine's lanes of the window (puller, signals) and which false pulls of the list are marked as
// the shown run's. The reference's lanes, the riders' lanes and the list's rows are the same on both sides. A side
// whose run cannot be had is never passed through lane building: its engine lanes are left out and its error is shown
// in words (R12); the list then shows no `A only` / `B only` (every row is the other side's, pullList says so).
import {drawLanes, extent, posClass} from '../lib/chart.js';
import {terrainLanes, valueLane} from '../lib/lanes.js';
import {api, fillSelect, h, runName, runOptions, sectionsLane, viewLabel} from '../lib/page.js';
import {hms, readState, writeState} from '../lib/time.js';
import {lanes as signalLanes} from './signals.js';

const IN_TEXT = {A: 'A only', B: 'B only', both: 'both'};
const SIDES = ['A', 'B'];
const has = (answer, side) => Boolean(answer?.[side]?.run);


// The list of an /api/pulls answer for the side on screen: {both, errors, rows, empty}. both: A and B resolved (only
// then a false pull says A only, B only or both); errors: `Run X: <error>` per side that cannot be had; rows: one per
// reference turn (filter 'false': the turns holding a false pull of A or B, as the server filters) with {i, who,
// start, end, startText, lengthS, planS, planW, counts ('A n · B m', the resolved sides only), stall, mine,
// falsePulls}. falsePulls: the answer's matched rows inside the turn, each drawn from the shown side's own pull
// (row[side], pulls.mjs matchFalse) with {of, in, what, when, length, change, stall, inText, mine}, in the time order
// of the pulls drawn. A row without a pull of the shown side draws the other side's: of that side, mine false, its
// text led by `B: ` (or `A: `), so one side's pull is never shown as the other's. inText is `in` as the server says
// it. A turn's mine: it holds a pull of the shown side; its stall: one of those is a stall. empty: why there is no row
// (null when there are rows).
export function listRows(pulls, {filter = 'all', side = 'A'} = {}) {
    const ok = {A: has(pulls, 'A'), B: has(pulls, 'B')};
    const both = ok.A && ok.B;
    const other = side === 'A' ? 'B' : 'A';
    const errors = SIDES.filter(s => !ok[s]).map(s => `Run ${s}: ${pulls?.[s]?.error ?? 'missing'}`);
    let turns = pulls?.turns ?? [];
    if (filter === 'false') {
        turns = turns.filter(t => t.falseA || t.falseB);
    }
    const item = row => {
        const mine = Boolean(row[side]);
        const of = mine ? side : other;
        const f = row[of];
        if (!f) {
            return null;
        }
        return {of, in: row.in, fromS: f.fromS, toS: f.toS,
                what: `${mine ? '' : `${of}: `}#${f.shown} instead of #${f.due}`,
                when: hms(f.fromS),
                length: `${f.lengthS} s`,
                change: f.startedS > 0 ? `engine change at ${hms(f.startedS)}` : 'shown since the race\'s start',
                stall: Boolean(f.stall),
                inText: both ? IN_TEXT[row.in] ?? null : null,
                mine};
    };
    const rows = turns.map(t => {
        const own = (pulls?.falsePulls ?? []).filter(r => r.fromS >= t.start && r.toS <= t.end).map(item).filter(Boolean)
            .sort((x, y) => x.fromS - y.fromS || Number(y.mine) - Number(x.mine));
        return {i: t.i, who: t.who, start: t.start, end: t.end, startText: hms(t.start), lengthS: t.s, planS: t.planS,
                planW: t.planW, counts: SIDES.filter(s => ok[s]).map(s => `${s} ${t[`false${s}`] ?? 0}`).join(' · '),
                stall: own.some(f => f.mine && f.stall), mine: own.some(f => f.mine), falsePulls: own};
    });
    let empty = null;
    if (!rows.length) {
        empty = filter === 'false' ? 'No false pull of run A or B in this view.' : 'The reference has no pulls in this race.';
    }
    return {both, errors, rows, empty};
}


// A side's error in words (`Run X: <error>`), or null when the side has its run.
export function sideError(answer, side) {
    return has(answer, side) ? null : `Run ${side}: ${answer?.[side]?.error ?? 'missing'}`;
}


// The riders' columns of the window: [field, label text, unit]. power gets the rider's plan watts as a dashed level.
const COLS = [['power', 'power W', 'W'], ['draft', 'draft W', 'W'], ['gap_m', 'gap m', 'm'], ['gapAhead', 'to wheel m', 'm']];

// The lanes of an /api/pull answer on side ('A' or 'B'), top to bottom:
// - sections               band: the race's confirmed sections over those its flags imply (greyed), as on the element
//                          pages (lib/page.js sectionsLane)
// - hills (reference), altitude m: the terrain every page draws (lib/lanes.js terrainLanes)
// - pull (reference)       band: the turn's seconds, `#k pull`
// - front (reference)      who: the reference's fused front rider (-1, the views disagree: empty)
// - ladder (due)          who: the plan ladder over the window (lanes.due, as on the signals page)
// - puller (engine), change way (engine), change waits (engine), new front (waiting), s1..s4: the signals page's lanes
//                          (pages/signals.js)
//                          over the window's pul and x.sig of the side; missing where its run did not store the field;
//                          left out for a side that cannot be had (sideError says why)
// - #k power W             value per rider involved (the answer's road order), his plan watts dashed; then
// - #k draft W, #k gap m (road position: Sauce's gap distance from the recorder, smaller is ahead), #k to wheel m
//                          (gap to the rider next ahead on the road). Each column has one y over its riders (power
//                          with the plan watts), the same on both sides, so riders compare by height (R19).
export function windowLanes(win, side) {
    const len = win.toS - win.fromS + 1;
    const t = win.turn;
    const pull = {kind: 'band', label: 'pull (reference)', sections: [{kind: 'pull', fromS: t.start, toS: t.end + 1, label: `#${t.who} pull`}]};
    const data = {ref: {ladderDue: win.lanes?.due ?? null, front: win.lanes?.front ?? null},
                  fromS: win.fromS, toS: win.toS,
                  [side]: {run: win[side]?.run ?? null, account: win[side]?.account,
                           out: {pul: win.lanes?.[`pul${side}`] ?? null, 'x.sig': win.lanes?.[`sig${side}`] ?? null,
                                 'x.chg': win.lanes?.[`chg${side}`] ?? null}}};
    const engine = signalLanes(data, side);
    // A side that cannot be had: the reference's lanes only (the ladder, the front and the stair without a puller), no
    // engine lanes (the change account's four lanes are the engine's too).
    const top = has(win, side) ? engine
        : engine.filter(l => !/engine|waiting|^s\d|^(change score|weak power|draft at front|abreast)$/.test(l.label));
    const riders = win.riders ?? [];
    const column = ([col, text, unit]) => {
        const list = riders.map(r => {
            const lane = valueLane(`#${r.pos} ${text}`, r[col] ?? new Array(len).fill(null), {unit, pos: r.pos});
            if (col === 'power' && typeof r.planW === 'number' && Number.isFinite(r.planW)) {
                lane.dashed = r.planW;
            }
            return lane;
        });
        const y = extent(list.map(l => l.values), col === 'power' ? riders.map(r => r.planW) : []);
        return y ? list.map(l => ({...l, y})) : list;
    };
    return [sectionsLane(win.sections), ...terrainLanes(win.terrain, len), pull, ...top, ...COLS.flatMap(column)];
}


// The riders of the window with their roles in words, in the answer's road order: [{pos, text}].
const ROLE_TEXT = {due: 'the turn\'s rider', pulA: 'puller A', pulB: 'puller B', ahead: 'ahead on the road',
                   behind: 'behind on the road'};
export function riderRoles(win) {
    return (win?.riders ?? []).map(r => ({pos: r.pos,
                                          text: String(r.role ?? '').split(' ').filter(Boolean).map(x => ROLE_TEXT[x] ?? x).join(', ')}));
}


// The requests of a state: the list (/api/pulls, filter always named) and the window of the pull picked (/api/pull;
// null without one). Runs left out when null: the server's defaults.
function query(path, state, extra) {
    const q = new URLSearchParams();
    for (const k of ['race', 'view', 'a', 'b']) {
        const v = state[k];
        if (v !== null && v !== undefined && v !== '') {
            q.set(k, String(v));
        }
    }
    for (const [k, v] of Object.entries(extra)) {
        q.set(k, String(v));
    }
    return `${path}?${q}`;
}
export function pullsQuery(state) {
    return query('/api/pulls', state, {filter: state.filter === 'false' ? 'false' : 'all'});
}
export function pullQuery(state) {
    return Number.isInteger(state.pull) ? query('/api/pull', state, {i: state.pull}) : null;
}


// The links of the page's head: start, every element page, this page and the Ladder page, with the race, view and runs
// (no pull, filter or side: those are this page's own).
export function navLinks(meta, state) {
    const search = writeState({race: state.race ?? null, view: state.view ?? null, a: state.a ?? null, b: state.b ?? null});
    return [{name: 'start', href: `/${search}`, current: false},
            ...[...(meta?.elements ?? []), 'pulls', 'ladder'].map(e => ({name: e, href: `/e/${encodeURIComponent(e)}${search}`,
                                                                         current: e === 'pulls'}))];
}


// ---- The page (browser only).

const MIN_WIDTH = 480;
const FILTERS = [['all', 'all pulls'], ['false', 'false pulls']];

const svgNode = cls => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', cls);
    return s;
};
const chip = k => h('span', {class: 'pos'}, h('span', {class: `chip ${posClass(k)}`, 'aria-hidden': 'true'}), `#${k}`);

export async function pullPage({root = document.querySelector('main')} = {}) {
    const state = readState(location.search);
    let meta = null;
    let list = null;
    let win = null;
    let askedList = 0;
    let askedWin = 0;

    const errorBox = h('div', {class: 'error', role: 'alert', hidden: true});
    const nav = h('nav', {class: 'elements', 'aria-label': 'Pages'});
    const raceSel = h('select', {id: 'race'});
    const viewSel = h('select', {id: 'view'});
    const aSel = h('select', {id: 'run-a'});
    const bSel = h('select', {id: 'run-b'});
    const toggle = h('button', {type: 'button', class: 'toggle', title: 'Flip between run A and run B (key t)',
                                'aria-keyshortcuts': 't'});
    const stateBadge = h('span', {class: 'badge', hidden: true});
    const filterSeg = h('div', {class: 'seg', role: 'group', 'aria-label': 'Filter'});
    const field = (label, control) => h('label', {class: 'field'}, h('span', {class: 'flabel', text: label}), control);
    const controls = h('div', {class: 'filters'}, field('Race', raceSel), field('View', viewSel), field('Run A', aSel),
                       field('Run B', bSel), toggle, stateBadge, h('span', {class: 'field'}, h('span', {class: 'flabel', text: 'Show'}), filterSeg));
    const listErrors = h('div', {});
    const listBody = h('div', {class: 'scroll'});
    const listCard = h('section', {class: 'card'}, h('h2', {text: 'Pulls'}), listErrors, listBody);
    const winTitle = h('h2', {text: 'Pick a pull in the list'});
    const winError = h('p', {class: 'side-error', hidden: true});
    const winNote = h('p', {class: 'notice', hidden: true});
    const roles = h('ul', {class: 'roles'});
    const chartSvg = svgNode('lanes');
    chartSvg.setAttribute('role', 'img');
    const chartBox = h('div', {class: 'chart'}, chartSvg);
    const winCard = h('section', {class: 'card'}, winTitle, roles, winError, winNote, chartBox);
    root.replaceChildren(h('header', {class: 'top'}, h('h1', {text: 'pulls'}), nav), controls, errorBox, listCard, winCard);
    document.title = 'Analyser pulls';

    const showError = msg => {
        errorBox.textContent = msg;
        errorBox.hidden = !msg;
    };
    const raceOf = () => meta?.races.find(r => r.key === state.race) ?? null;
    const writeUrl = () => history.replaceState(null, '', `${location.pathname}${writeState({...state, from: null, to: null})}`);
    const drawNav = () => nav.replaceChildren(...navLinks(meta, state).map(l => h('a', {href: l.href, 'aria-current': l.current ? 'page' : null,
                                                                                          text: l.name})));

    function drawFilter() {
        filterSeg.replaceChildren(...FILTERS.map(([value, label]) => {
            const b = h('button', {type: 'button', 'aria-pressed': String(state.filter === value), text: label});
            b.addEventListener('click', () => {
                if (state.filter !== value) {
                    state.filter = value;
                    loadList();
                }
            });
            return b;
        }));
    }

    function drawToggle() {
        const shown = (win ?? list)?.[state.side];
        toggle.textContent = `${state.side}: ${runName(meta, shown)}`;
        const st = shown?.run ? shown.state : null;
        stateBadge.hidden = !shown?.run || st === 'current';
        stateBadge.textContent = st ? `figures ${st}` : 'no figures';
    }

    function falsePullItem(f, both) {
        return h('li', {class: `fp${f.mine ? ' mine' : ' other'}`},
                 `${f.what} at ${f.when}, ${f.length} · ${f.change}`,
                 f.stall ? h('span', {class: 'badge mark-stall', text: 'stall'}) : null,
                 both && f.inText ? h('span', {class: 'badge mark-in', text: f.inText}) : null);
    }

    function drawList() {
        drawFilter();
        drawToggle();
        if (!list) {
            listErrors.replaceChildren();
            listBody.replaceChildren();
            return;
        }
        const {both, errors, rows, empty} = listRows(list, {filter: state.filter, side: state.side});
        listErrors.replaceChildren(...errors.map(e => h('p', {class: 'side-error', text: e})));
        if (!rows.length) {
            listBody.replaceChildren(h('p', {class: 'notice', text: empty}));
            return;
        }
        const head = h('thead', {}, h('tr', {}, ...['pull', 'rider', 'start', 'length', 'plan length', 'plan W', 'false pulls', '']
            .map(t => h('th', {text: t}))));
        const body = h('tbody', {}, ...rows.map(r => {
            const tr = h('tr', {class: ['pick', r.i === state.pull ? 'is-picked' : null, r.mine ? 'has-mine' : null].filter(Boolean).join(' ')},
                         h('td', {}, h('button', {type: 'button', class: 'linkish', 'aria-pressed': String(r.i === state.pull),
                                                  text: `pull ${r.i + 1}`})),
                         h('td', {}, chip(r.who)),
                         h('td', {class: 'num', text: r.startText}),
                         h('td', {class: 'num', text: `${r.lengthS} s`}),
                         h('td', {class: 'num', text: r.planS === null || r.planS === undefined ? '–' : `${r.planS} s`}),
                         h('td', {class: 'num', text: r.planW === null || r.planW === undefined ? '–' : String(r.planW)}),
                         h('td', {class: 'num', text: r.counts}),
                         h('td', {}, r.falsePulls.length ? h('ul', {class: 'fps'}, ...r.falsePulls.map(f => falsePullItem(f, both))) : null));
            tr.addEventListener('click', () => pick(r.i));
            return tr;
        }));
        listBody.replaceChildren(h('table', {class: 'grid pulls'}, head, body));
    }

    function drawWindow() {
        drawToggle();
        if (!win) {
            return;
        }
        const t = win.turn;
        winTitle.textContent = `Pull ${win.i + 1}: #${t.who}, ${hms(t.start)} to ${hms(t.end + 1)} (${t.s} s, plan ${t.planS ?? '–'} s at ${t.planW ?? '–'} W)`;
        roles.replaceChildren(...riderRoles(win).map(r => h('li', {}, chip(r.pos), ` ${r.text}`)));
        const err = sideError(win, state.side);
        winError.textContent = err ?? '';
        winError.hidden = !err;
        winNote.textContent = win.riders.length ? '' : 'No rider rows: the view is gone from the input store.';
        winNote.hidden = Boolean(win.riders.length);
        let lanes = [];
        try {
            lanes = windowLanes(win, state.side);
        } catch (e) {
            showError(`This page could not draw its lanes: ${e?.message ?? e}`);
        }
        const width = Math.max(MIN_WIDTH, chartBox.clientWidth || 900);
        chartSvg.setAttribute('aria-label', `pull ${win.i + 1}, run ${state.side}, ${hms(win.fromS)} to ${hms(win.toS + 1)}`);
        drawLanes(chartSvg, {fromS: win.fromS, toS: win.toS, lanes, width});
    }

    function clearWindow(text = 'Pick a pull in the list') {
        // An answer still on its way is for the window cleared here: it must not draw.
        ++askedWin;
        win = null;
        winTitle.textContent = text;
        roles.replaceChildren();
        winError.hidden = true;
        winNote.hidden = true;
        chartSvg.replaceChildren();
        chartSvg.removeAttribute('height');
    }

    function pick(i) {
        state.pull = i;
        writeUrl();
        drawList();
        loadWindow();
    }

    function flip() {
        state.side = state.side === 'A' ? 'B' : 'A';
        writeUrl();
        drawList();
        drawWindow();
    }

    async function loadList() {
        writeUrl();
        drawNav();
        drawFilter();
        if (!state.race) {
            showError('No race in the input store yet: import the race data first.');
            return;
        }
        const mine = ++askedList;
        try {
            const answer = await api(pullsQuery(state));
            if (mine !== askedList) {
                return;
            }
            showError('');
            list = answer;
            if (!state.view && list.view) {
                state.view = list.view;
                viewSel.value = list.view;
                writeUrl();
                drawNav();
            }
        } catch (e) {
            if (mine === askedList) {
                list = null;
                showError(String(e?.message ?? e));
            }
        }
        if (mine === askedList) {
            drawList();
        }
    }

    async function loadWindow() {
        const path = pullQuery(state);
        if (!path) {
            clearWindow();
            return;
        }
        const mine = ++askedWin;
        winTitle.textContent = `Pull ${state.pull + 1}: loading`;
        try {
            const answer = await api(path);
            if (mine !== askedWin) {
                return;
            }
            win = answer;
            drawWindow();
        } catch (e) {
            if (mine === askedWin) {
                clearWindow(`Pull ${state.pull + 1}: ${e?.message ?? e}`);
            }
        }
    }

    // The view is picked by the list's answer when the URL names none; the window waits for it, so both ask for one view.
    async function load() {
        await loadList();
        await loadWindow();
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
        fillSelect(aSel, runOptions(meta, state.a), state.a ?? meta.defaults.a);
        fillSelect(bSel, runOptions(meta, state.b), state.b ?? meta.defaults.b);
    }

    raceSel.addEventListener('change', () => {
        state.race = raceSel.value;
        state.view = null;
        state.pull = null;
        list = null;
        fillControls();
        clearWindow();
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
        pending = requestAnimationFrame(drawWindow);
    });

    drawFilter();
    try {
        meta = await api('/api/meta');
    } catch (e) {
        showError(String(e?.message ?? e));
        return;
    }
    drawNav();
    fillControls();
    await load();
}

if (typeof document !== 'undefined') {
    await pullPage();
}
