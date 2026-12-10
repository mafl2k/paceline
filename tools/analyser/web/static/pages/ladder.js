// The Ladder page (static/ladder.html, served at /e/ladder): where the user confirms a race's sections, the race
// reference's only part a person decides (the aligner never confirms anything itself). It draws /api/ladder
// (web/ladder.mjs ladderData) over the whole race or a zoom window: the aligner's proposals, the confirmed sections
// (with the edits not saved yet), the sections the race's flags imply (greyed, not editable), the plan's ladder warped
// onto the real puller changes (`due`) as steps over the reference front, the stretch factor of every pull and the
// grade. Dragging over the plot starts a new section (kind picker, optional note); a proposal is accepted (copied as
// source 'proposed') or dismissed (on this page only: proposals are never saved here); a confirmed section is moved
// (from and to typed as seconds or h:mm:ss), relabelled or deleted. Save sends the whole confirmed list in one POST
// /api/sections (the page's only write; the server writes races.json and re-scores the stored runs), with the list the
// page loaded as base: when another tab saved other sections since, the save is refused. A refused save is shown in
// the alert box and the edits stay on the page; a save whose re-score failed is a save, and says so.
//
// startPage serves element pages only (R14), so this page builds its own controls with the same look: race, zoom, the
// chart, the editor of the picked item and the lists of proposals and sections (keyboard-usable: every action is a
// button there too). A drag means "new section" here, not zoom: the zoom buttons (and a double-click for the whole
// race) zoom instead. The URL keeps race, from and to (view and runs are passed on to the other pages' links).
//
// The pure helpers (addSection, acceptProposal, moveSection, editSection, deleteSection, sectionAt, parseTime,
// changes, isSaved, saveBody, savedText, ladderLanes, proposalRows, ladderQuery, navLinks) are tested in node; the DOM is
// touched only inside ladderPage, which runs only in a browser (the last line guards it), so importing this module
// does nothing.
import {drawLanes} from '../lib/chart.js';
import {gradePct, terrainLanes, valueLane, whoLane} from '../lib/lanes.js';
import {api, fillSelect, groupField, h} from '../lib/page.js';
import {ZOOMS, hms, readState, writeState, zoomWindow} from '../lib/time.js';

// The kinds a confirmed section can have (flags.mjs SECTION_KINDS).
export const KINDS = ['chaos', 'hill', 'downhill', 'wrongPuller'];

const isSecond = v => Number.isInteger(v) && v >= 0;
const noteOf = v => (typeof v === 'string' && v !== '' ? v : null);
const span = s => `${s.kind} ${s.fromS}-${s.toS}`;
const bySecond = (a, b) => a.fromS - b.fromS || a.toS - b.toS;
// A section as races.json holds it: its five keys, note null when none.
const clean = s => ({kind: s.kind, fromS: s.fromS, toS: s.toS, note: noteOf(s.note), source: s.source === 'proposed' ? 'proposed' : 'hand'});
const same = (a, b) => a.kind === b.kind && a.fromS === b.fromS && a.toS === b.toS && noteOf(a.note) === noteOf(b.note)
    && (a.source ?? 'hand') === (b.source ?? 'hand');


// The list with section s added, in time order: {list, i} (i: s's place in it), or {error} when s is no section the
// server would take: kind one of KINDS, from and to whole seconds, from < to <= N (a section holds fromS <= s < toS),
// no overlap with a section of list. The list given is not changed. s's note '' is none; source defaults to 'hand'.
export function addSection(list, s, N = Infinity) {
    if (!KINDS.includes(s?.kind)) {
        return {error: `kind must be one of ${KINDS.join(', ')}`};
    }
    if (!isSecond(s.fromS) || !isSecond(s.toS)) {
        return {error: 'from and to must be whole seconds, 0 or more'};
    }
    if (s.fromS >= s.toS) {
        return {error: `${span(s)}: from must be below to`};
    }
    if (s.toS > N) {
        return {error: `${span(s)} ends after the race's end at ${N} s`};
    }
    const clash = [...list].sort(bySecond).find(o => o.fromS < s.toS && s.fromS < o.toS);
    if (clash) {
        return {error: `${span(s)} overlaps ${span(clash)}`};
    }
    const add = clean(s);
    const out = [...list.map(clean), add].sort(bySecond);
    return {list: out, i: out.indexOf(add)};
}


// A proposal accepted: its kind and seconds copied as a section of source 'proposed' (no note; why and pulls are the
// aligner's), as addSection adds it.
export function acceptProposal(list, p, N = Infinity) {
    return addSection(list, {kind: p.kind, fromS: p.fromS, toS: p.toS, note: null, source: 'proposed'}, N);
}


// Section i moved to [fromS, toS), the ends clamped to [0, N]; its kind and note kept. An accepted proposal moved to
// other seconds becomes the user's ('hand'): 'proposed' means the aligner's seconds and kind as it proposed them.
// {list, i} or {error} as addSection says it.
export function moveSection(list, i, fromS, toS, N) {
    if (!Number.isInteger(i) || i < 0 || i >= list.length) {
        return {error: `no section ${i}`};
    }
    if (!Number.isInteger(fromS) || !Number.isInteger(toS)) {
        return {error: 'from and to must be whole seconds, 0 or more'};
    }
    const clamp = v => Math.max(0, Math.min(N, v));
    const s = list[i];
    const moved = {...s, fromS: clamp(fromS), toS: clamp(toS)};
    return addSection(list.filter((_, j) => j !== i), byHandIf(moved, moved.fromS !== s.fromS || moved.toS !== s.toS), N);
}


// Section i with another kind and note (seconds kept; an accepted proposal given another kind becomes 'hand', a new
// note alone keeps it 'proposed'): {list, i} or {error}.
export function editSection(list, i, {kind, note}) {
    if (!Number.isInteger(i) || i < 0 || i >= list.length) {
        return {error: `no section ${i}`};
    }
    return addSection(list.filter((_, j) => j !== i), byHandIf({...list[i], kind, note}, kind !== list[i].kind));
}

// s as the user's section ('hand') when changed, else as it was.
const byHandIf = (s, changed) => (changed ? {...s, source: 'hand'} : s);


// The list without section i: {list} or {error}.
export function deleteSection(list, i) {
    if (!Number.isInteger(i) || i < 0 || i >= list.length) {
        return {error: `no section ${i}`};
    }
    return {list: list.filter((_, j) => j !== i).map(clean)};
}


// The index of the section of list that second s falls in (fromS <= s < toS), -1 for none.
export function sectionAt(list, s) {
    return list.findIndex(x => x.fromS <= s && s < x.toS);
}


// A time typed into a from or to box: whole seconds (`90`) or h:mm:ss / m:ss (`1:30`, `0:01:30`); null otherwise.
export function parseTime(text) {
    const t = String(text ?? '').trim();
    if (/^\d+$/.test(t)) {
        return Number(t);
    }
    const parts = t.split(':');
    if (parts.length < 2 || parts.length > 3 || !parts.every(p => /^\d+$/.test(p))) {
        return null;
    }
    const [ss, mm, hh = '0'] = [...parts].reverse();
    if (ss.length !== 2 || Number(ss) > 59 || (parts.length === 3 && (mm.length !== 2 || Number(mm) > 59))) {
        return null;
    }
    return Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
}


// Whether section s is one of the saved list as it is (kind, seconds, note and source).
export function isSaved(saved, s) {
    return (saved ?? []).some(x => same(x, s));
}

// What the edits change against the saved list: {added, removed} (a moved or relabelled section is one of each).
export function changes(saved, edits) {
    return {added: edits.filter(s => !isSaved(saved, s)).length,
            removed: (saved ?? []).filter(s => !edits.some(e => same(e, s))).length};
}


// The body of POST /api/sections: the race, every section with its five keys, and the ladder version as aligner when
// one of them is proposed (null otherwise; the server drops sectionsAligner then). base: the confirmed list the page
// loaded, sent with its five keys when given (the server refuses the save when the race's sections are no longer it).
export function saveBody(race, list, version, base = undefined) {
    const sections = list.map(clean);
    const body = {race, sections, aligner: sections.some(s => s.source === 'proposed') ? version : null};
    if (base !== undefined) {
        body.base = (base ?? []).map(clean);
    }
    return body;
}


// The line shown after a save: the sections saved and what the re-score did; a save whose re-score failed
// (res.rescoreError) is a save all the same, with the reason and the command that re-scores.
export function savedText(race, res) {
    const saved = `Saved ${plural(res.sections.length, 'section')} of race ${race} to races.json`;
    if (typeof res.rescoreError === 'string') {
        return `${saved}; the section figures could not be re-scored: ${res.rescoreError} — run ask.mjs rescore.`;
    }
    const r = res.rescored;
    const scored = r ? `; section figures re-scored for ${plural(r.rescored, 'stored run view')}`
        + (r.staleViews || r.goneViews ? ` (left alone: ${r.staleViews ?? 0} stale, ${r.goneViews ?? 0} gone)` : '')
        : '; no run store, nothing re-scored';
    return `${saved}${scored}.`;
}


// A section's label in the lanes and lists: kind, and its note after a colon.
const sectionText = s => (noteOf(s.note) ? `${s.kind}: ${s.note}` : s.kind);
const PICK = '▸ ';
const accepted = (p, edits) => edits.some(e => e.source === 'proposed' && e.kind === p.kind && e.fromS === p.fromS && e.toS === p.toS);

// A pull's stretch label: `×0.85` (its length over its plan length), `no plan` without a plan length, the misfit
// (short, back, interjection) after it.
const stretchText = p => [p.stretch === null || p.stretch === undefined ? 'no plan' : `×${p.stretch.toFixed(2)}`, p.misfit]
    .filter(Boolean).join(p.stretch === null || p.stretch === undefined ? ', ' : ' ');


// The lanes of an /api/ladder answer over the window [fromS, toS] (default the whole race), top to bottom:
// - proposals            band: the aligner's proposals not dismissed (`✓` once accepted as they are)
// - confirmed            band: edits, the confirmed sections as on the page (`(unsaved)` when not saved like this)
// - flags                band, greyed: the sections the race's flags imply (not editable)
// - ladder (due)         who: the plan's ladder warped onto the real puller changes (alignLadder due), as steps
// - front (reference)    who: the reference's front rider, right below the ladder to compare
// - stretch              band: one per pull over its seconds, its stretch factor as the label (kind misfit when the
//                        aligner calls it one): a factor is one number per pull, so a labelled band shows it on the
//                        pull itself where a value lane would show only a step line with the number on hover
// - grade %              value: the first counted view's grade (empty when the race has none)
// picked: {type: 'proposal' | 'section', i} marks that item `▸ `; dismissed: a Set of proposal indexes left out.
export function ladderLanes(data, edits, {fromS = 0, toS = data.N - 1, picked = null, dismissed = new Set()} = {}) {
    const cut = values => values.slice(fromS, toS + 1);
    const mark = (type, i, text) => (picked?.type === type && picked.i === i ? PICK + text : text);
    const proposals = (data.proposals ?? []).map((p, i) => ({p, i})).filter(({i}) => !dismissed.has(i))
        .map(({p, i}) => ({kind: p.kind, fromS: p.fromS, toS: p.toS, label: mark('proposal', i, accepted(p, edits) ? `${p.kind} ✓` : p.kind)}));
    const confirmed = edits.map((s, i) => ({kind: s.kind, fromS: s.fromS, toS: s.toS,
                                            label: mark('section', i, isSaved(data.confirmed, s) ? sectionText(s) : `${sectionText(s)} (unsaved)`)}));
    const flags = (data.flags ?? []).map(s => ({kind: s.kind, fromS: s.fromS, toS: s.toS, label: s.kind, muted: true}));
    const stretch = (data.pulls ?? []).map(p => ({kind: p.misfit ? 'misfit' : 'stretch', fromS: p.start, toS: p.end + 1,
                                                  label: stretchText(p)}));
    const grade = valueLane('grade %', cut(data.grade ?? new Array(data.N).fill(null)), {unit: '%', map: gradePct});
    return [{kind: 'band', label: 'proposals', sections: proposals},
            {kind: 'band', label: 'confirmed', sections: confirmed},
            {kind: 'band', label: 'flags', sections: flags},
            ...terrainLanes({...data.terrain, alt: cut(data.terrain?.alt ?? new Array(data.N).fill(null))}),
            whoLane('ladder (due)', cut(data.due)),
            whoLane('front (reference)', cut(data.front)),
            {kind: 'band', label: 'stretch', sections: stretch},
            grade];
}


// The list of proposals: [{i, kind, fromS, toS, why, state}], state 'accepted' (a proposed section with its kind and
// seconds is on the page), 'dismissed' (on this page), 'overlaps' (a section of the page overlaps it: accepting it
// would be refused) or 'open'.
export function proposalRows(data, edits, dismissed = new Set()) {
    return (data.proposals ?? []).map((p, i) => {
        let state = 'open';
        if (accepted(p, edits)) {
            state = 'accepted';
        } else if (dismissed.has(i)) {
            state = 'dismissed';
        } else if (edits.some(e => e.fromS < p.toS && p.fromS < e.toS)) {
            state = 'overlaps';
        }
        return {i, kind: p.kind, fromS: p.fromS, toS: p.toS, why: p.why, state};
    });
}


// The page's request.
export function ladderQuery(state) {
    return `/api/ladder?${new URLSearchParams({race: state.race})}`;
}


// The links of the page's head: start, every element page, the Pull page and this page, with the race, view and runs
// (no window: that is each page's own).
export function navLinks(meta, state) {
    const search = writeState({race: state.race ?? null, view: state.view ?? null, a: state.a ?? null, b: state.b ?? null});
    return [{name: 'start', href: `/${search}`, current: false},
            ...[...(meta?.elements ?? []), 'pulls', 'ladder'].map(e => ({name: e, href: `/e/${encodeURIComponent(e)}${search}`,
                                                                         current: e === 'ladder'}))];
}




// ---- The page (browser only).

const MIN_WIDTH = 480;
const NEW_SPAN_S = 60;
// The words of a proposal's state in its list.
const STATE_TEXT = {accepted: 'accepted', dismissed: 'dismissed', overlaps: 'overlaps a section', open: 'open'};

const svgNode = cls => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', cls);
    return s;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function ladderPage({root = document.querySelector('main')} = {}) {
    const state = readState(location.search);
    if (state.from === null || state.to === null || state.from > state.to) {
        state.from = null;
        state.to = null;
    }
    let meta = null;
    let data = null;        // the /api/ladder answer on screen
    let edits = [];         // the confirmed sections as on the page (saved and not)
    let picked = null;      // {type: 'new', fromS, toS} | {type: 'proposal' | 'section' | 'flag', i} | null
    let dismissed = new Set();
    let asked = 0;
    let saving = false;

    // The page's frame.
    const errorBox = h('div', {class: 'error', role: 'alert', hidden: true});
    const savedBox = h('p', {class: 'notice saved', role: 'status', hidden: true});
    const nav = h('nav', {class: 'elements', 'aria-label': 'Pages'});
    const raceSel = h('select', {id: 'race'});
    const zoomSeg = h('div', {class: 'seg', role: 'group', 'aria-label': 'Zoom'});
    const zoomLabel = h('span', {class: 'flabel zoomlab'});
    const newBtn = h('button', {type: 'button', class: 'act', text: 'New section',
                                title: 'Add a section by typing its ends (or drag over the plot)'});
    const saveBtn = h('button', {type: 'button', class: 'act primary', text: 'Save sections'});
    const dirtyLabel = h('span', {class: 'flabel'});
    const field = (label, control) => h('label', {class: 'field'}, h('span', {class: 'flabel', text: label}), control);
    const controls = h('div', {class: 'filters'}, field('Race', raceSel), groupField('Zoom', zoomSeg), zoomLabel, newBtn, saveBtn,
                       dirtyLabel);
    const chartSvg = svgNode('lanes');
    chartSvg.setAttribute('role', 'img');
    const chartBox = h('div', {class: 'chart'}, chartSvg);
    const notes = h('div', {});
    const hint = h('p', {class: 'notice', text: 'Drag over the plot to mark a new section, click a proposal or a section to pick it, '
        + 'double-click for the whole race. Nothing is written before Save.'});
    const chartCard = h('section', {class: 'card'}, chartBox, notes, hint);

    // The editor of the item picked.
    const edTitle = h('h2', {text: 'Pick a proposal or a section'});
    const edWhy = h('p', {class: 'notice', hidden: true});
    const kindSel = h('select', {id: 'ed-kind'});
    fillSelect(kindSel, KINDS.map(k => ({value: k, label: k})), KINDS[0]);
    const fromIn = h('input', {type: 'text', id: 'ed-from', inputmode: 'numeric', size: 9, autocomplete: 'off',
                               title: 'seconds or h:mm:ss'});
    const toIn = h('input', {type: 'text', id: 'ed-to', inputmode: 'numeric', size: 9, autocomplete: 'off',
                             title: 'seconds or h:mm:ss; the section ends before this second'});
    const noteIn = h('input', {type: 'text', id: 'ed-note', size: 28, maxlength: 200, autocomplete: 'off', placeholder: 'optional'});
    const edFields = h('div', {class: 'editor-fields'}, field('Kind', kindSel), field('From', fromIn), field('To', toIn),
                       field('Note', noteIn));
    const edError = h('p', {class: 'side-error', role: 'alert', hidden: true});
    const edButtons = h('div', {class: 'editor-buttons'});
    const editor = h('form', {class: 'card editor', 'aria-label': 'Picked item'}, edTitle, edWhy, edFields, edButtons, edError);

    // The lists.
    const propBody = h('div', {class: 'scroll'});
    const secBody = h('div', {class: 'scroll'});
    const lists = h('section', {class: 'card'}, h('h2', {text: 'Proposals'}), propBody, h('h2', {text: 'Sections'}), secBody);

    root.replaceChildren(h('header', {class: 'top'}, h('h1', {text: 'ladder'}), nav), controls, errorBox, savedBox, chartCard,
                         editor, lists);
    document.title = 'Analyser ladder';

    const showError = msg => {
        errorBox.textContent = msg;
        errorBox.hidden = !msg;
    };
    const showEdError = msg => {
        edError.textContent = msg ?? '';
        edError.hidden = !msg;
    };
    const N = () => data?.N ?? meta?.races.find(r => r.key === state.race)?.N ?? 0;
    const dirty = () => {
        if (!data) {
            return false;
        }
        const c = changes(data.confirmed, edits);
        return c.added + c.removed > 0;
    };
    const writeUrl = () => history.replaceState(null, '', `${location.pathname}${writeState({...state, pull: null})}`);
    const drawNav = () => nav.replaceChildren(...navLinks(meta, state).map(l => h('a', {href: l.href, 'aria-current': l.current ? 'page' : null,
                                                                                          text: l.name})));

    // ---- Zoom: the buttons and a double-click; a drag is a new section on this page.
    function drawZoom() {
        const whole = state.from === null;
        const spanS = whole ? null : state.to - state.from + 1;
        zoomSeg.replaceChildren(...ZOOMS.map(z => {
            const b = h('button', {type: 'button', 'aria-pressed': String(z === null ? whole : !whole && spanS === z),
                                   text: z === null ? 'whole race' : `${z / 60} min`});
            b.addEventListener('click', () => setZoom(z));
            return b;
        }));
        zoomLabel.textContent = whole ? `whole race ${hms(N())}` : `${hms(state.from)} to ${hms(state.to + 1)}`;
    }
    function setWindow({fromS, toS}) {
        const whole = fromS <= 0 && toS >= N() - 1;
        state.from = whole ? null : fromS;
        state.to = whole ? null : toS;
        writeUrl();
        draw();
    }
    function setZoom(z) {
        if (!N()) {
            return;
        }
        const centerS = state.from === null ? N() / 2 : (state.from + state.to + 1) / 2;
        setWindow(zoomWindow({N: N(), centerS, spanS: z}));
    }
    // A zoomed window follows the item picked (its span kept); the whole race stays whole.
    function follow(fromS, toS) {
        if (state.from === null || (fromS >= state.from && toS <= state.to + 1)) {
            return;
        }
        setWindow(zoomWindow({N: N(), centerS: (fromS + toS) / 2, spanS: state.to - state.from + 1}));
    }

    // ---- Drawing.
    function draw() {
        drawZoom();
        const d = dirty();
        saveBtn.disabled = !data || saving || !d;
        const c = data ? changes(data.confirmed, edits) : {added: 0, removed: 0};
        dirtyLabel.textContent = !data ? '' : d ? `unsaved: ${c.added} new or changed, ${c.removed} removed or replaced` : 'all saved';
        if (!data) {
            chartSvg.replaceChildren();
            return;
        }
        const fromS = state.from ?? 0;
        const toS = state.to ?? data.N - 1;
        let lanes = [];
        try {
            lanes = ladderLanes(data, edits, {fromS, toS, picked: picked?.type === 'new' ? null : picked, dismissed});
        } catch (e) {
            showError(`This page could not draw its lanes: ${e?.message ?? e}`);
        }
        if (picked?.type === 'new') {
            lanes[1] = {...lanes[1], sections: [...lanes[1].sections,
                                                {kind: 'new', fromS: picked.fromS, toS: picked.toS, label: `${PICK}new`}]};
        }
        const width = Math.max(MIN_WIDTH, chartBox.clientWidth || 900);
        chartSvg.setAttribute('aria-label', `ladder of race ${state.race}, ${hms(fromS)} to ${hms(toS + 1)}`);
        drawLanes(chartSvg, {fromS, toS, lanes, width,
                             onZoom: (lo, hi) => pickNew(lo, hi + 1),
                             onWhole: () => setWindow({fromS: 0, toS: data.N - 1}),
                             onPick: (s, i) => pickAt(lanes[i]?.label, s)});
        drawNotes();
        drawLists();
        drawEditor();
    }

    function drawNotes() {
        const lines = [];
        if (!data.proposalsStored) {
            lines.push('The proposals are computed for this page by today\'s aligner (version '
                       + `${data.version}); none are stored. Accepting one copies it into the sections; only Save writes.`);
        }
        if (data.grade === null) {
            lines.push('No grade: the race has no counted view.');
        }
        notes.replaceChildren(...lines.map(t => h('p', {class: 'notice', text: t})));
    }

    const pickBtn = (text, current, onClick) => {
        const b = h('button', {type: 'button', class: 'linkish', 'aria-pressed': String(current), text});
        b.addEventListener('click', e => {
            e.stopPropagation();
            onClick();
        });
        return b;
    };

    function drawLists() {
        const rows = proposalRows(data, edits, dismissed);
        if (!rows.length) {
            propBody.replaceChildren(h('p', {class: 'notice', text: 'The aligner proposes no section in this race.'}));
        } else {
            const head = h('thead', {}, h('tr', {}, ...['', 'kind', 'from', 'to', 'length', 'why', 'state'].map(t => h('th', {text: t}))));
            propBody.replaceChildren(h('table', {class: 'grid sections'}, head, h('tbody', {}, ...rows.map(r => {
                const cur = picked?.type === 'proposal' && picked.i === r.i;
                const tr = h('tr', {class: ['pick', cur ? 'is-picked' : null, r.state === 'dismissed' ? 'muted' : null].filter(Boolean).join(' ')},
                             h('td', {}, pickBtn(`proposal ${r.i + 1}`, cur, () => pick({type: 'proposal', i: r.i}))),
                             h('td', {text: r.kind}),
                             h('td', {class: 'num', text: hms(r.fromS)}),
                             h('td', {class: 'num', text: hms(r.toS)}),
                             h('td', {class: 'num', text: `${r.toS - r.fromS} s`}),
                             h('td', {text: r.why ?? ''}),
                             h('td', {}, h('span', {class: `badge st-${r.state}`, text: STATE_TEXT[r.state]})));
                tr.addEventListener('click', () => pick({type: 'proposal', i: r.i}));
                return tr;
            }))));
        }
        const head = h('thead', {}, h('tr', {}, ...['', 'kind', 'from', 'to', 'length', 'note', 'source', ''].map(t => h('th', {text: t}))));
        const secRows = edits.map((s, i) => {
            const cur = picked?.type === 'section' && picked.i === i;
            const tr = h('tr', {class: ['pick', cur ? 'is-picked' : null].filter(Boolean).join(' ')},
                         h('td', {}, pickBtn(`section ${i + 1}`, cur, () => pick({type: 'section', i}))),
                         h('td', {text: s.kind}),
                         h('td', {class: 'num', text: hms(s.fromS)}),
                         h('td', {class: 'num', text: hms(s.toS)}),
                         h('td', {class: 'num', text: `${s.toS - s.fromS} s`}),
                         h('td', {text: s.note ?? ''}),
                         h('td', {text: s.source === 'proposed' ? 'accepted proposal' : 'by hand'}),
                         h('td', {}, isSaved(data.confirmed, s) ? null : h('span', {class: 'badge st-unsaved', text: 'unsaved'})));
            tr.addEventListener('click', () => pick({type: 'section', i}));
            return tr;
        });
        const flagRows = (data.flags ?? []).map((s, i) => {
            const tr = h('tr', {class: ['pick', 'muted', picked?.type === 'flag' && picked.i === i ? 'is-picked' : null].filter(Boolean).join(' ')},
                         h('td', {}, pickBtn(`flag ${i + 1}`, picked?.type === 'flag' && picked.i === i, () => pick({type: 'flag', i}))),
                         h('td', {text: s.kind}),
                         h('td', {class: 'num', text: hms(s.fromS)}),
                         h('td', {class: 'num', text: hms(s.toS)}),
                         h('td', {class: 'num', text: `${s.toS - s.fromS} s`}),
                         h('td', {text: s.note ?? ''}),
                         h('td', {text: 'the race\'s flags'}),
                         h('td', {}, h('span', {class: 'badge', text: 'not editable'})));
            tr.addEventListener('click', () => pick({type: 'flag', i}));
            return tr;
        });
        const c = changes(data.confirmed, edits);
        const removedNote = c.removed ? h('p', {class: 'notice', text: `${plural(c.removed, 'saved section')} removed or changed on this page, not saved yet.`}) : null;
        secBody.replaceChildren(...[
            secRows.length || flagRows.length ? h('table', {class: 'grid sections'}, head, h('tbody', {}, ...secRows, ...flagRows))
                : h('p', {class: 'notice', text: 'No confirmed section yet: accept a proposal or drag over the plot.'}),
            removedNote].filter(Boolean));
    }

    const button = (text, onClick, {primary = false, submit = false} = {}) => {
        const b = h('button', {type: submit ? 'submit' : 'button', class: `act${primary ? ' primary' : ''}`, text});
        if (!submit) {
            b.addEventListener('click', onClick);
        }
        return b;
    };
    let submitAction = null;
    // The pick the editor's fields were filled for: a redraw (zoom, resize) keeps what is typed, a new pick refills.
    let filled = null;

    function setFields({kind, fromS, toS, note}, disabled) {
        kindSel.value = kind && KINDS.includes(kind) ? kind : KINDS[0];
        fromIn.value = Number.isInteger(fromS) ? hms(fromS) : '';
        toIn.value = Number.isInteger(toS) ? hms(toS) : '';
        noteIn.value = note ?? '';
        for (const c of [kindSel, fromIn, toIn, noteIn]) {
            c.disabled = disabled;
        }
    }
    // The fields read back: {kind, fromS, toS, note} or {error}.
    function readFields() {
        const fromS = parseTime(fromIn.value);
        const toS = parseTime(toIn.value);
        if (fromS === null || toS === null) {
            return {error: `${fromS === null ? 'From' : 'To'}: type whole seconds or h:mm:ss`};
        }
        return {kind: kindSel.value, fromS, toS, note: noteIn.value.trim() || null};
    }

    function drawEditor() {
        const fill = filled !== picked;
        filled = picked;
        submitAction = null;
        edWhy.hidden = true;
        if (!picked) {
            edTitle.textContent = 'Pick a proposal or a section';
            edFields.hidden = true;
            edButtons.replaceChildren();
            return;
        }
        edFields.hidden = false;
        if (picked.type === 'new') {
            edTitle.textContent = 'New section';
            if (fill) {
                setFields({kind: KINDS[0], fromS: picked.fromS, toS: picked.toS, note: null}, false);
            }
            submitAction = addNew;
            edButtons.replaceChildren(button('Add', null, {primary: true, submit: true}), button('Cancel', () => pick(null)));
        } else if (picked.type === 'proposal') {
            const p = data.proposals[picked.i];
            const row = proposalRows(data, edits, dismissed)[picked.i];
            edTitle.textContent = `Proposal ${picked.i + 1}: ${p.kind}, ${hms(p.fromS)} to ${hms(p.toS)} (${STATE_TEXT[row.state]})`;
            edWhy.textContent = `Why: ${p.why || '–'}. Accept copies it into the sections as it is; move or relabel it there.`;
            edWhy.hidden = false;
            if (fill) {
                setFields(p, true);
            }
            submitAction = row.state === 'accepted' ? null : acceptPicked;
            edButtons.replaceChildren(...[
                row.state === 'accepted' ? null : button('Accept', null, {primary: true, submit: true}),
                row.state === 'dismissed' ? button('Show it again', () => undismiss(picked.i))
                    : row.state === 'accepted' ? null : button('Dismiss', () => dismiss(picked.i)),
                button('Zoom to it', () => zoomTo(p))].filter(Boolean));
        } else if (picked.type === 'section') {
            const s = edits[picked.i];
            edTitle.textContent = `Section ${picked.i + 1}: ${sectionText(s)}${isSaved(data.confirmed, s) ? '' : ' (unsaved)'}`;
            if (fill) {
                setFields(s, false);
            }
            submitAction = applyPicked;
            edButtons.replaceChildren(button('Apply', null, {primary: true, submit: true}), button('Delete', deletePicked),
                                      button('Zoom to it', () => zoomTo(s)));
        } else {
            const s = data.flags[picked.i];
            edTitle.textContent = `From the race's flags: ${s.kind}, ${hms(s.fromS)} to ${hms(s.toS)} (${s.note ?? 'flag'})`;
            edWhy.textContent = 'Implied by a flag in races.json; not editable here.';
            edWhy.hidden = false;
            if (fill) {
                setFields(s, true);
            }
            edButtons.replaceChildren(button('Zoom to it', () => zoomTo(s)));
        }
    }

    // ---- Picking and editing.
    function pick(p) {
        picked = p;
        showEdError('');
        if (p && p.type !== 'new') {
            const item = p.type === 'proposal' ? data.proposals[p.i] : p.type === 'section' ? edits[p.i] : data.flags[p.i];
            if (!item) {
                picked = null;
            } else {
                follow(item.fromS, item.toS);
            }
        }
        draw();
    }
    function pickNew(fromS, toS) {
        picked = {type: 'new', fromS, toS};
        showEdError('');
        draw();
        kindSel.focus();
    }
    function pickAt(label, s) {
        if (!data) {
            return;
        }
        if (label === 'proposals') {
            const i = (data.proposals ?? []).findIndex((p, j) => !dismissed.has(j) && p.fromS <= s && s < p.toS);
            if (i >= 0) {
                pick({type: 'proposal', i});
            }
        } else if (label === 'confirmed') {
            const i = sectionAt(edits, s);
            if (i >= 0) {
                pick({type: 'section', i});
            }
        } else if (label === 'flags') {
            const i = sectionAt(data.flags ?? [], s);
            if (i >= 0) {
                pick({type: 'flag', i});
            }
        }
    }
    function zoomTo(s) {
        const len = s.toS - s.fromS;
        const z = ZOOMS.find(x => x !== null && x >= len + 60) ?? null;
        setWindow(zoomWindow({N: N(), centerS: (s.fromS + s.toS) / 2, spanS: z}));
    }
    // An edit's answer: the new list and the section to pick, or the error beside the editor (nothing changed).
    function took(r) {
        if (r.error) {
            showEdError(r.error);
            return false;
        }
        edits = r.list;
        savedBox.hidden = true;
        pick(Number.isInteger(r.i) ? {type: 'section', i: r.i} : null);
        return true;
    }
    function addNew() {
        const f = readFields();
        if (f.error) {
            showEdError(f.error);
            return;
        }
        took(addSection(edits, {...f, source: 'hand'}, data.N));
    }
    function acceptPicked() {
        took(acceptProposal(edits, data.proposals[picked.i], data.N));
    }
    function applyPicked() {
        const f = readFields();
        if (f.error) {
            showEdError(f.error);
            return;
        }
        const moved = moveSection(edits, picked.i, f.fromS, f.toS, data.N);
        took(moved.error ? moved : editSection(moved.list, moved.i, {kind: f.kind, note: f.note}));
    }
    function deletePicked() {
        took(deleteSection(edits, picked.i));
    }
    function dismiss(i) {
        dismissed = new Set([...dismissed, i]);
        draw();
    }
    function undismiss(i) {
        dismissed = new Set([...dismissed].filter(j => j !== i));
        draw();
    }
    editor.addEventListener('submit', e => {
        e.preventDefault();
        submitAction?.();
    });
    editor.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            pick(null);
        }
    });

    // ---- Save: the whole list in one POST; a refusal keeps the edits.
    async function save() {
        if (!data || saving) {
            return;
        }
        saving = true;
        draw();
        const race = state.race;
        try {
            const res = await api('/api/sections', {method: 'POST', body: saveBody(race, edits, data.version, data.confirmed)});
            if (race === state.race && data) {
                data = {...data, confirmed: res.sections};
                edits = res.sections.map(s => ({...s}));
                picked = null;
                showError('');
                savedBox.textContent = savedText(race, res);
                savedBox.hidden = false;
            }
        } catch (e) {
            savedBox.hidden = true;
            showError(`Not saved (your edits are still on the page): ${e?.message ?? e}`);
        } finally {
            saving = false;
            draw();
        }
    }
    saveBtn.addEventListener('click', save);
    newBtn.addEventListener('click', () => {
        if (!data) {
            return;
        }
        const fromS = state.from ?? 0;
        pickNew(fromS, Math.min(data.N, fromS + NEW_SPAN_S));
    });
    window.addEventListener('beforeunload', e => {
        if (dirty()) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    // ---- Loading.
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
            const answer = await api(ladderQuery(state));
            if (mine !== asked) {
                return;
            }
            showError('');
            data = answer;
            edits = (data.confirmed ?? []).map(s => ({...s}));
            picked = null;
            dismissed = new Set();
            draw();
        } catch (e) {
            if (mine === asked) {
                data = null;
                showError(String(e?.message ?? e));
                draw();
            }
        }
    }

    raceSel.addEventListener('change', () => {
        if (dirty() && !confirm('This race has unsaved section edits. Leave them?')) {
            raceSel.value = state.race;
            return;
        }
        state.race = raceSel.value;
        state.view = null;
        state.from = null;
        state.to = null;
        data = null;
        savedBox.hidden = true;
        load();
    });
    let pending = 0;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(pending);
        pending = requestAnimationFrame(draw);
    });

    try {
        meta = await api('/api/meta');
    } catch (e) {
        showError(String(e?.message ?? e));
        return;
    }
    fillSelect(raceSel, meta.races.map(r => ({value: r.key, label: r.train ? `${r.key} · train` : r.key})), state.race);
    state.race = raceSel.value || null;
    await load();
}

if (typeof document !== 'undefined') {
    await ladderPage();
}
