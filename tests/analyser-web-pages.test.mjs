// Run with: node --test tests/analyser-web-pages.test.mjs
// The analyser's element page modules (tools/analyser/web/static/pages/<element>.js) and their shared lane helpers
// (static/lib/lanes.js): each page's pure lanes(data, side) on real /api/element answers of the made-up data folder
// (two runs of this checkout as the engine, run #2 with other gap thresholds so that A and B differ), and on answers
// changed by hand for what the fixture does not hold (a field a run did not store, a reference front the views
// disagree on, a rider back in the group). The Pull page's pure helpers (static/pages/pulls.js) on real /api/pulls and
// /api/pull answers (pulls.mjs pullList, pullWindow) and copies of them. The Ladder page's pure helpers
// (static/pages/ladder.js) on a real /api/ladder answer (ladder.mjs ladderData) with hand-made proposals, sections and
// flags. node:sqlite prints an ExperimentalWarning once; that is expected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withStores, elementData} from '../tools/analyser/web/data.mjs';
import {importAll} from '../tools/analyser/inputs.mjs';
import {runIdentity} from '../tools/analyser/runs.mjs';
import {makeDataDir, NAMES} from './fixtures/analyser/data.mjs';
import * as countdown from '../tools/analyser/web/static/pages/countdown.js';
import * as line from '../tools/analyser/web/static/pages/line.js';
import * as gap from '../tools/analyser/web/static/pages/gap.js';
import * as groups from '../tools/analyser/web/static/pages/groups.js';
import * as signals from '../tools/analyser/web/static/pages/signals.js';
import * as terrain from '../tools/analyser/web/static/pages/terrain.js';
import * as finish from '../tools/analyser/web/static/pages/finish.js';
import * as rider from '../tools/analyser/web/static/pages/rider.js';
import {listPositions, terrainLanes} from '../tools/analyser/web/static/lib/lanes.js';
import {gapAhead} from '../tools/analyser/web/static/lib/gapahead.js';
import {elementQuery, withSharedY} from '../tools/analyser/web/static/lib/page.js';
import {extent} from '../tools/analyser/web/static/lib/chart.js';
import {matchFalse, pullList, pullWindow} from '../tools/analyser/web/pulls.mjs';
import * as pulls from '../tools/analyser/web/static/pages/pulls.js';
import {ladderData} from '../tools/analyser/web/ladder.mjs';
import * as ladder from '../tools/analyser/web/static/pages/ladder.js';
import {DEFAULTS as CHANGE_DEFAULTS} from '../pages/src/engine/changescore.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PAGES = {countdown, line, gap, groups, signals, terrain, finish};
// The signals page's lanes of the change score's account (x.sig sc, th, tm), in their order.
const ACCOUNT_LANES = ['change score', 'weak power', 'draft at front', 'abreast'];


test('terrainLanes: the hills band and the altitude, under the sections on every page but the terrain page', () => {
    const t = {alt: [100, null, 102], hills: [{start: 0, end: 2, climbEnd: 1, gain: 30}]};
    const lanes = terrainLanes(t, 3);
    assert.deepEqual(lanes.map(l => [l.kind, l.label]), [['band', 'hills (reference)'], ['value', 'altitude m']]);
    assert.deepEqual(lanes[0].sections, terrain.hillSections(t.hills));
    assert.deepEqual(lanes[1].values, [100, null, 102]);
    assert.equal(lanes[1].unit, 'm');
    assert.deepEqual(terrainLanes(undefined, 2)[1].values, [null, null], 'an answer without terrain: empty, not missing');
    assert.deepEqual(terrainLanes(undefined, 2)[0].sections, []);
    // Every page draws them but the terrain page, which has the hills and my altitude among its own lanes.
    for (const [name, mod] of Object.entries({...PAGES, rider})) {
        assert.equal(mod.sharedTerrain ?? true, name !== 'terrain', name);
    }
});

const data = makeDataDir();
test.after(() => data.cleanup());

// The answers of each element over the whole race and over a window, both runs on view X1a.
const WHOLE = {};
const WINDOW = {};
const WIN = {fromS: 100, toS: 219};
test.before(async () => {
    importAll({dataDir: data.dir});
    const opts = {dataDir: data.dir, engineDirOf: () => ROOT, views: ['X1a']};
    // Both runs on today's rule (change.CHG_ON=0; the account is the engine's default since 3 Dec 2026): the pages'
    // expected lanes are those of runs without the account.
    assert.equal((await runIdentity('v9.9.9|change.CHG_ON=0', opts)).id, 1);
    assert.equal((await runIdentity('v9.9.9|change.CHG_ON=0|gaps.GAP_ON_M=2', opts)).id, 2);
    withStores(data.dir, s => {
        for (const element of Object.keys(PAGES)) {
            const q = {element, race: 'X1', view: 'X1a', a: '#1', b: '#2', dataDir: data.dir, repo: ROOT};
            WHOLE[element] = elementData(s, q);
            WINDOW[element] = elementData(s, {...q, ...WIN});
        }
        // The rider page asks for no run: its answers have A and B null.
        const r = {element: 'rider', race: 'X1', view: 'X1a', dataDir: data.dir, repo: ROOT};
        WHOLE.rider = elementData(s, r);
        WINDOW.rider = elementData(s, {...r, ...WIN});
    });
});

const copy = v => structuredClone(v);
const shape = lanes => lanes.map(l => [l.kind, l.label]);
const byLabel = (lanes, label) => {
    const l = lanes.find(x => x.label === label);
    assert.ok(l, `no lane ${label} in ${lanes.map(x => x.label).join(', ')}`);
    return l;
};
const indexOf = (lanes, label) => lanes.findIndex(x => x.label === label);


test('page modules: each exports a pure lanes() and imports in node without a DOM', () => {
    for (const [name, mod] of Object.entries(PAGES)) {
        assert.equal(typeof mod.lanes, 'function', name);
        assert.equal(mod.runs, undefined, `${name} is a page with runs`);
    }
});


test('every page: A and B give the same lanes (kinds and labels) in the same order, values one per second', () => {
    for (const [name, mod] of Object.entries(PAGES)) {
        for (const d of [WHOLE[name], WINDOW[name]]) {
            assert.ok(d.A.run && d.B.run, `${name}: both runs`);
            const a = mod.lanes(d, 'A');
            const b = mod.lanes(d, 'B');
            assert.ok(a.length > 0, name);
            assert.deepEqual(shape(a), shape(b), name);
            const len = d.toS - d.fromS + 1;
            for (const l of [...a, ...b]) {
                assert.ok(['who', 'value', 'flag', 'band', 'stair', 'missing'].includes(l.kind), `${name} ${l.label}`);
                if (l.kind === 'stair') {
                    assert.ok(l.series.every(x => x.values.length === len), `${name} ${l.label}: one per second`);
                }
                assert.ok(typeof l.label === 'string' && l.label.length > 0 && l.label.length <= 22,
                          `${name}: label ${JSON.stringify(l.label)} fits the gutter`);
                if (['who', 'value', 'flag'].includes(l.kind)) {
                    assert.equal(l.values.length, len, `${name} ${l.label}`);
                }
                if (l.kind === 'value') {
                    assert.ok(l.unit === undefined || typeof l.unit === 'string', `${name} ${l.label}`);
                }
                if (l.kind === 'who') {
                    assert.ok(l.values.every(v => v === null || (Number.isInteger(v) && v >= 0)), `${name} ${l.label}: positions`);
                }
                assert.notEqual(l.label, 'sections', `${name}: the sections lane is page.js's`);
            }
            // Nothing a rider could be told by: no name anywhere in the lanes.
            const text = JSON.stringify(a) + JSON.stringify(b);
            for (const n of NAMES) {
                assert.ok(!text.includes(n), `${name}: ${n}`);
            }
            // No lane is missing on the fixture: this checkout stores every field. Except the signals page's four
            // account lanes: the fixture's runs do not set change.CHG_ON, so no second carries a score (an old run's
            // shape: `missing`, not a lane of zeros; the signals tests pin them).
            assert.deepEqual(a.filter(l => l.kind === 'missing').map(l => l.label), name === 'signals' ? ACCOUNT_LANES : [], name);
        }
    }
});


test('every page: a field a run did not store gives a missing lane in its place, A and B keep the same labels', () => {
    const cases = {countdown: ['pul', 'prov', 'mine', 'toMy', 'el', 'chaos'], line: ['line', 'below', 'hang', 'x.cut'],
                   gap: ['gap', 'gv'], groups: ['grp', 'refN', 'timeP', 'outside', 'groups'],
                   signals: ['pul', 'x.sig'], terrain: ['disp', 'x.terr'], finish: ['fin', 'x.fin', 'left']};
    for (const [name, fields] of Object.entries(cases)) {
        const mod = PAGES[name];
        const full = mod.lanes(WHOLE[name], 'A');
        for (const f of fields) {
            const d = copy(WHOLE[name]);
            d.A.out[f] = null;
            const a = mod.lanes(d, 'A');
            const b = mod.lanes(d, 'B');
            assert.deepEqual(a.map(l => l.label), b.map(l => l.label), `${name} ${f}`);
            assert.deepEqual(a.map(l => l.label), full.map(l => l.label), `${name} ${f}`);
            const gone = a.filter((l, i) => l.kind === 'missing' && full[i].kind !== 'missing');
            assert.ok(gone.length >= 1, `${name}: ${f} null gives a missing lane`);
            assert.ok(b.every(l => l.kind !== 'missing' || (name === 'signals' && ACCOUNT_LANES.includes(l.label))),
                      `${name}: B still has ${f}`);
            // Only that field's lanes changed.
            a.forEach((l, i) => {
                // The stair draws the puller too: without pul it loses that line (and only that line).
                if (l.kind === 'stair' && f === 'pul') {
                    assert.deepEqual(l.series.map(x => x.name), ['ladder', 'front'], `${name}: the stair without the puller`);
                } else if (l.kind !== 'missing') {
                    assert.deepEqual(l, full[i], `${name} ${f}: ${l.label}`);
                }
            });
        }
    }
});


test('countdown: the reference front, the engine puller, provisional, countdown, my pull, its elapsed time and chaos', () => {
    const d = WHOLE.countdown;
    const a = countdown.lanes(d, 'A');
    assert.deepEqual(shape(a), [['who', 'ladder (due)'], ['who', 'front (reference)'], ['who', 'puller (engine)'], ['stair', 'ladder stair'], ['flag', 'provisional (engine)'],
                                ['value', 'countdown s'], ['value', 'countdown (ref) s'], ['value', 'countdown error s'],
                                ['flag', 'my pull (engine)'], ['value', 'my pull elapsed s'], ['flag', 'chaos (engine)']]);
    // The reference countdown is the same on both sides; the error is the side's countdown minus it, only where both
    // are numbers and the windows do not show my pull.
    assert.deepEqual(byLabel(a, 'countdown (ref) s').values, d.ref.myCountdown);
    assert.equal(byLabel(a, 'countdown (ref) s').unit, 's');
    const err = byLabel(a, 'countdown error s');
    assert.equal(err.unit, 's');
    d.A.out.toMy.forEach((t, s) => {
        const r = d.ref.myCountdown[s];
        const want = typeof t === 'number' && typeof r === 'number' && !d.A.out.mine[s] ? t - r : null;
        assert.equal(err.values[s], want, `error at ${s}`);
    });
    assert.ok(err.values.some(v => v !== null), 'the fixture has error seconds');
    const e = copy(d);
    const s0 = e.A.out.toMy.findIndex((t, s) => typeof t === 'number' && typeof e.ref.myCountdown[s] === 'number' && !e.A.out.mine[s]);
    e.A.out.mine[s0] = 1;
    assert.equal(byLabel(countdown.lanes(e, 'A'), 'countdown error s').values[s0], null, 'none while my pull shows');
    // Without the reference countdown: both reference lanes missing, the engine's countdown still drawn.
    const nr = copy(d);
    nr.ref.myCountdown = null;
    const lr = countdown.lanes(nr, 'A');
    assert.equal(byLabel(lr, 'countdown (ref) s').kind, 'missing');
    assert.equal(byLabel(lr, 'countdown error s').kind, 'missing');
    assert.equal(byLabel(lr, 'countdown s').kind, 'value');
    // A side without toMy: its error lane is missing too.
    const nt = copy(d);
    nt.B.out.toMy = null;
    assert.equal(byLabel(countdown.lanes(nt, 'B'), 'countdown error s').kind, 'missing');
    assert.deepEqual(byLabel(a, 'front (reference)').values, d.ref.front);
    assert.deepEqual(byLabel(a, 'puller (engine)').values, d.A.out.pul);
    assert.deepEqual(byLabel(a, 'provisional (engine)').values, d.A.out.prov);
    assert.deepEqual(byLabel(a, 'countdown s').values, d.A.out.toMy);
    assert.equal(byLabel(a, 'countdown s').unit, 's');
    assert.deepEqual(byLabel(a, 'my pull (engine)').values, d.A.out.mine);
    assert.deepEqual(byLabel(a, 'my pull elapsed s').values, d.A.out.el);
    assert.equal(byLabel(a, 'my pull elapsed s').unit, 's');
    assert.deepEqual(byLabel(a, 'chaos (engine)').values, d.A.out.chaos);
    // B's engine lanes are B's; the reference is the same on both sides.
    const b = countdown.lanes(d, 'B');
    assert.deepEqual(byLabel(b, 'puller (engine)').values, d.B.out.pul);
    assert.deepEqual(byLabel(b, 'front (reference)'), byLabel(a, 'front (reference)'));
    // A front the views disagree on (-1) is no position: drawn empty.
    const h = copy(d);
    h.ref.front[5] = -1;
    assert.equal(byLabel(countdown.lanes(h, 'A'), 'front (reference)').values[5], 0);
    // Without the reference front (null): a missing lane in its place on both sides.
    const n = copy(d);
    n.ref.front = null;
    assert.equal(byLabel(countdown.lanes(n, 'A'), 'front (reference)').kind, 'missing');
    assert.equal(byLabel(countdown.lanes(n, 'B'), 'front (reference)').kind, 'missing');
    // The plan ladder on top, the same on both sides; without it (null) a missing lane in its place.
    assert.deepEqual(countdown.lanes(d, 'A')[0], {kind: 'who', label: 'ladder (due)', values: d.ref.ladderDue});
    assert.deepEqual(countdown.lanes(d, 'B')[0], countdown.lanes(d, 'A')[0]);
    const nl = copy(d);
    nl.ref.ladderDue = null;
    assert.equal(countdown.lanes(nl, 'A')[0].kind, 'missing');
});


test('line: out of line, below and hanging per rider who is ever in them, the cut, in-line traffic, gap_m per position', () => {
    const d = WHOLE.line;
    const a = line.lanes(d, 'A');
    // The fixture: only #4 is ever out of the line, below it or hanging; positions 1 to 4 have rows.
    assert.deepEqual(shape(a), [['who', '#4 out of line'], ['who', '#4 below the line'], ['who', '#4 hanging'],
                                ['who', 'cut off by a gap'], ['flag', 'in-line traffic (ref)'], ['value', 'my gap to the wheel'],
                                ['value', '#1 gap m'], ['value', '#2 gap m'], ['value', '#3 gap m'], ['value', '#4 gap m']]);
    const s = d.A.out.line.findIndex(x => x?.includes(4));
    assert.ok(s >= 0);
    const out4 = byLabel(a, '#4 out of line').values;
    assert.equal(out4[s], 4);
    assert.deepEqual(out4, d.A.out.line.map(x => (x?.includes(4) ? 4 : 0)));
    assert.deepEqual(byLabel(a, '#4 below the line').values, d.A.out.below.map(x => (x?.includes(4) ? 4 : 0)));
    assert.deepEqual(byLabel(a, '#4 hanging').values, d.A.out.hang.map(x => (x?.includes(4) ? 4 : 0)));
    assert.deepEqual(byLabel(a, 'cut off by a gap').values, d.A.out['x.cut']);
    assert.deepEqual(byLabel(a, 'in-line traffic (ref)').values, d.ref.traffic.map(t => (t?.inLine === true ? 1 : 0)));
    for (const k of [1, 2, 3, 4]) {
        const l = byLabel(a, `#${k} gap m`);
        assert.equal(l.pos, k);
        assert.equal(l.unit, 'm');
        assert.deepEqual(l.values, d.inputs[String(k)].gap_m);
    }
    // My gap to the wheel: from the view's own position's gap_m to the rider next ahead, as the Pull page's gapAhead.
    const gaps = new Map([1, 2, 3, 4].map(k => [k, d.inputs[String(k)].gap_m]));
    const wheel = byLabel(a, 'my gap to the wheel');
    assert.equal(wheel.unit, 'm');
    assert.equal(wheel.pos, undefined);
    assert.deepEqual(wheel.values, d.inputs[String(d.self)].gap_m.map((_, j) => gapAhead(gaps, d.self, j)));
    assert.ok(wheel.values.some(v => typeof v === 'number' && v > 0), 'the fixture has a wheel ahead of me');
    // The inputs and the reference are the same on both sides.
    const b = line.lanes(d, 'B');
    for (const label of ['in-line traffic (ref)', 'my gap to the wheel', '#1 gap m', '#4 gap m']) {
        assert.deepEqual(byLabel(b, label), byLabel(a, label));
    }
});

test('line: the riders of a list lane are those either run ever names in the window, in plan order', () => {
    const d = copy(WHOLE.line);
    d.A.out.below = d.A.out.below.map((x, i) => (i === 10 ? [3, 1] : x));
    d.B.out.below = d.B.out.below.map((x, i) => (i === 20 ? [2] : x));
    assert.deepEqual(listPositions(d, 'below'), [1, 2, 3, 4]);
    for (const side of ['A', 'B']) {
        const labels = line.lanes(d, side).map(l => l.label).filter(x => x.endsWith('below the line'));
        assert.deepEqual(labels, ['#1 below the line', '#2 below the line', '#3 below the line', '#4 below the line']);
    }
    assert.equal(byLabel(line.lanes(d, 'A'), '#3 below the line').values[10], 3);
    assert.equal(byLabel(line.lanes(d, 'A'), '#2 below the line').values[20], 0);
    assert.equal(byLabel(line.lanes(d, 'B'), '#2 below the line').values[20], 2);
    // A list one side did not store: the riders are the other side's, one missing lane per rider in the same places.
    d.A.out.below = null;
    assert.deepEqual(listPositions(d, 'below'), [2, 4]);
    const a = line.lanes(d, 'A');
    assert.deepEqual(a.filter(l => l.label.endsWith('below the line')).map(l => [l.kind, l.label]),
                     [['missing', '#2 below the line'], ['missing', '#4 below the line']]);
    assert.deepEqual(a.map(l => l.label), line.lanes(d, 'B').map(l => l.label));
    // No rider in the list on either side: one empty lane for the list (and missing where the run did not store it).
    const e = copy(WHOLE.line);
    e.A.out.hang = e.A.out.hang.map(() => []);
    e.B.out.hang = null;
    assert.deepEqual(listPositions(e, 'hang'), []);
    assert.deepEqual(byLabel(line.lanes(e, 'A'), 'hanging').values, new Array(e.N).fill(0));
    assert.equal(byLabel(line.lanes(e, 'B'), 'hanging').kind, 'missing');
});

test('gapAhead: a rider\'s gap to the one next ahead of him on the road, to 1 decimal; null without his gap or anyone ahead', () => {
    // At index 0: #1 at -6, #2 at 0 (the recorder), #3 at 2.25, #4 at 2.31; index 1: #2 has no row; index 2: #4 alone.
    const gaps = new Map([[1, [-6, -6, null]], [2, [0, null, null]], [3, [2.25, 1, null]], [4, [2.31, 5, 7]]]);
    assert.equal(gapAhead(gaps, 2, 0), 6);
    assert.equal(gapAhead(gaps, 4, 0), 0.1);            // 2.31 - 2.25, rounded
    assert.equal(gapAhead(gaps, 3, 0), 2.3);            // the nearest ahead (#2 at 0), not the front (#1)
    assert.equal(gapAhead(gaps, 1, 0), null);           // in front: no one ahead
    assert.equal(gapAhead(gaps, 2, 1), null);           // no gap of his own there
    assert.equal(gapAhead(gaps, 3, 1), 7);              // #2's missing row is skipped
    assert.equal(gapAhead(gaps, 4, 2), null);           // alone on the road
    assert.equal(gapAhead(gaps, 9, 0), null);           // a position without rows
    // A tie on the road: the one level with him is not ahead.
    assert.equal(gapAhead(new Map([[1, [3]], [2, [3]]]), 2, 0), null);
});

test('line: my gap to the wheel is empty without the view\'s own position, its rows or anyone ahead of it', () => {
    const d = copy(WHOLE.line);
    // A view gone from the input store: no self, no inputs; the lane stays, empty, on both sides.
    const gone = {...copy(d), self: null, inputs: {}};
    for (const side of ['A', 'B']) {
        const w = byLabel(line.lanes(gone, side), 'my gap to the wheel');
        assert.equal(w.kind, 'value');
        assert.deepEqual(w.values, new Array(d.N).fill(null));
    }
    // My row missing at second 5: null there. In front of everyone at second 6: null there.
    const h = copy(d);
    const me = String(h.self);
    h.inputs[me].gap_m[5] = null;
    for (const k of Object.keys(h.inputs)) {
        if (k !== me) {
            h.inputs[k].gap_m[6] = h.inputs[me].gap_m[6] + 3;
        }
    }
    const w = byLabel(line.lanes(h, 'A'), 'my gap to the wheel').values;
    assert.equal(w[5], null);
    assert.equal(w[6], null);
    assert.equal(w[7], byLabel(line.lanes(d, 'A'), 'my gap to the wheel').values[7]);
    // A self the inputs have no rows of: empty.
    assert.deepEqual(byLabel(line.lanes({...copy(d), self: 9}, 'A'), 'my gap to the wheel').values, new Array(d.N).fill(null));
});

test('line: x.cut null throughout (a checkout without turnDet) is missing, as when the run did not store it', () => {
    const d = copy(WHOLE.line);
    d.A.out['x.cut'] = d.A.out['x.cut'].map(() => null);
    const a = line.lanes(d, 'A');
    assert.equal(byLabel(a, 'cut off by a gap').kind, 'missing');
    assert.equal(byLabel(line.lanes(d, 'B'), 'cut off by a gap').kind, 'who');
    assert.equal(indexOf(a, 'cut off by a gap'), indexOf(line.lanes(d, 'B'), 'cut off by a gap'));
});


test('gap: warning stages, the warned rider with his gap, power and draft, the reference drops, gap_m per position', () => {
    const d = WHOLE.gap;
    const a = gap.lanes(d, 'A');
    assert.deepEqual(shape(a), [['flag', 'gap warning (spare)'], ['flag', 'gap warning critical'], ['who', 'rider behind gap'],
                                ['flag', 'warning early'], ['flag', 'warning full'], ['value', 'gap size m'],
                                ['value', 'warned rider power'], ['value', 'warned rider draft'],
                                ['band', '#1 gone (reference)'], ['band', '#2 gone (reference)'],
                                ['band', '#3 gone (reference)'], ['band', '#4 gone (reference)'],
                                ['value', '#1 gap m'], ['value', '#2 gap m'], ['value', '#3 gap m'], ['value', '#4 gap m']]);
    const gv = d.A.out.gv;
    assert.deepEqual(byLabel(a, 'gap warning (spare)').values, d.A.out.gap.map(v => (v === 1 ? 1 : 0)));
    assert.deepEqual(byLabel(a, 'gap warning critical').values, d.A.out.gap.map(v => (v === 2 ? 1 : 0)));
    assert.ok(d.A.out.gap.includes(2), 'the fixture has a critical warning');
    assert.deepEqual(byLabel(a, 'rider behind gap').values, gv.map(g => g?.p ?? 0));
    assert.deepEqual(byLabel(a, 'warning early').values, gv.map(g => (g?.lv === 'early' ? 1 : 0)));
    assert.deepEqual(byLabel(a, 'warning full').values, gv.map(g => (g?.lv === 'full' ? 1 : 0)));
    assert.deepEqual(byLabel(a, 'gap size m').values, gv.map(g => g?.m ?? null));
    assert.equal(byLabel(a, 'gap size m').unit, 'm');
    // His power and draft are the inputs of the rider the warning names, second by second.
    const s = gv.findIndex(g => g && g.p > 0);
    assert.ok(s >= 0);
    const p = String(gv[s].p);
    assert.equal(byLabel(a, 'warned rider power').values[s], d.inputs[p].power[s]);
    assert.equal(byLabel(a, 'warned rider draft').values[s], d.inputs[p].draft[s]);
    assert.equal(byLabel(a, 'warned rider power').unit, 'W');
    assert.equal(byLabel(a, 'warned rider draft').unit, 'W');
    assert.deepEqual(byLabel(a, 'warned rider power').values, gv.map((g, i) => (g && g.p > 0 ? d.inputs[String(g.p)].power[i] : null)));
    // The reference drops: from the drop to the race's end (no one comes back in the fixture), in race seconds.
    for (const {who, at} of d.ref.drops) {
        assert.deepEqual(byLabel(a, `#${who} gone (reference)`).sections, [{kind: 'gone', fromS: at, toS: d.N, label: `#${who} gone`}]);
    }
    for (const k of [1, 4]) {
        assert.deepEqual(byLabel(a, `#${k} gap m`).values, d.inputs[String(k)].gap_m);
        assert.equal(byLabel(a, `#${k} gap m`).pos, k);
    }
    // The reference and the inputs are the same on both sides; B's warning is B's.
    const b = gap.lanes(d, 'B');
    for (const label of ['#2 gone (reference)', '#3 gap m']) {
        assert.deepEqual(byLabel(b, label), byLabel(a, label));
    }
    assert.deepEqual(byLabel(b, 'gap warning critical').values, d.B.out.gap.map(v => (v === 2 ? 1 : 0)));
});

test('gap: a rider back in the group ends his gone span; a warned rider outside the plan has no power', () => {
    const d = copy(WHOLE.gap);
    d.ref.drops = [{who: 2, at: 100, state: 'gone'}, {who: 2, at: 150, state: 'back'}, {who: 2, at: 300, state: 'gone'}];
    const a = gap.lanes(d, 'A');
    assert.deepEqual(a.filter(l => l.kind === 'band').map(l => l.label), ['#2 gone (reference)']);
    assert.deepEqual(byLabel(a, '#2 gone (reference)').sections,
                     [{kind: 'gone', fromS: 100, toS: 150, label: '#2 gone'}, {kind: 'gone', fromS: 300, toS: d.N, label: '#2 gone'}]);
    // A rider behind the gap who is not in the plan (p 0): no rider, no power or draft, the gap still shown.
    const w = copy(WHOLE.gap);
    const s = w.A.out.gv.findIndex(g => g);
    w.A.out.gv[s] = {...w.A.out.gv[s], p: 0};
    const wa = gap.lanes(w, 'A');
    assert.equal(byLabel(wa, 'rider behind gap').values[s], 0);
    assert.equal(byLabel(wa, 'warned rider power').values[s], null);
    assert.equal(byLabel(wa, 'gap size m').values[s], w.A.out.gv[s].m);
});


test('groups: the number of groups, the reference group, the time rider, outside, and each rider\'s group', () => {
    const d = WHOLE.groups;
    const a = groups.lanes(d, 'A');
    assert.deepEqual(shape(a), [['value', 'groups'], ['value', 'reference group size'], ['value', 'reference group no.'],
                                ['who', 'time rider'], ['flag', 'outside ref. group'],
                                ['value', '#1 group (1 = front)'], ['value', '#2 group (1 = front)'],
                                ['value', '#3 group (1 = front)'], ['value', '#4 group (1 = front)'],
                                ['value', '#1 gap m'], ['value', '#2 gap m'], ['value', '#3 gap m'], ['value', '#4 gap m']]);
    assert.deepEqual(byLabel(a, 'groups').values, d.A.out.grp);
    assert.equal(byLabel(a, 'groups').unit, 'groups');
    assert.deepEqual(byLabel(a, 'reference group size').values, d.A.out.refN);
    assert.equal(byLabel(a, 'reference group size').unit, 'riders');
    assert.deepEqual(byLabel(a, 'reference group no.').values, d.A.out.groups.map(g => (g && g.ref !== null ? g.ref + 1 : null)));
    assert.deepEqual(byLabel(a, 'time rider').values, d.A.out.timeP);
    assert.deepEqual(byLabel(a, 'outside ref. group').values, d.A.out.outside);
    for (const k of [1, 2, 3, 4]) {
        const l = byLabel(a, `#${k} group (1 = front)`);
        assert.equal(l.pos, k);
        assert.deepEqual(l.values, d.A.out.groups.map(g => {
            const i = g ? g.g.findIndex(m => m.includes(k)) : -1;
            return i >= 0 ? i + 1 : null;
        }));
    }
    // The fixture: one group of all four at the start, #4 in no group once it is dropped, no group at the end.
    const g4 = byLabel(a, '#4 group (1 = front)').values;
    assert.equal(g4[0], 1);
    assert.ok(g4.includes(null));
    // A second group: its riders are in group 2, the reference group's number follows ref.
    const h = copy(d);
    h.A.out.groups[7] = {g: [[1, 2], [3, 4]], ref: 1, time: [3], out: false, ahead: true, done: false};
    const ha = groups.lanes(h, 'A');
    assert.equal(byLabel(ha, '#1 group (1 = front)').values[7], 1);
    assert.equal(byLabel(ha, '#3 group (1 = front)').values[7], 2);
    assert.equal(byLabel(ha, 'reference group no.').values[7], 2);
    // The inputs are the same on both sides.
    const b = groups.lanes(d, 'B');
    // The group lanes share one fixed scale, 1 (the front group) to the most groups of either side (at least 2).
    for (const l of a.filter(x => x.label.includes('group (1 = front)') || x.label === 'reference group no.')) {
        assert.deepEqual(l.y, {min: 1, max: 2}, l.label);
    }
    assert.deepEqual(byLabel(b, '#2 gap m'), byLabel(a, '#2 gap m'));
});


test('groups: every rider\'s group lane and the reference group no. have one y over riders and sides', () => {
    // Hand-made: #1 and #2 always in group 1; #3 and #4 in group 2 for a while on side A, in group 3 once on side B.
    const d = copy(WHOLE.groups);
    for (const s of [10, 11, 12]) {
        d.A.out.groups[s] = {g: [[1, 2], [3, 4]], ref: 0, time: [1], out: false, ahead: false, done: false};
        d.A.out.grp[s] = 2;
    }
    d.B.out.groups[20] = {g: [[1, 2], [3], [4]], ref: 1, time: [3], out: true, ahead: true, done: false};
    d.B.out.grp[20] = 3;
    const pick = lanes => lanes.filter(l => l.label.includes('group (1 = front)') || l.label === 'reference group no.');
    const {A, B} = withSharedY({A: groups.lanes(d, 'A'), B: groups.lanes(d, 'B')});
    const ys = [...pick(A), ...pick(B)].map(l => l.y);
    assert.equal(ys.length, 10);
    for (const y of ys) {
        assert.deepEqual(y, {min: 1, max: 3});
    }
    // The riders in group 1 the whole time and those that were in group 2 sit on one level wherever they ride together.
    assert.equal(byLabel(A, '#1 group (1 = front)').values[10], 1);
    assert.equal(byLabel(A, '#3 group (1 = front)').values[10], 2);
    assert.equal(byLabel(B, '#4 group (1 = front)').values[20], 3);
    // Without any group in the window on either side: still one scale, 1 to 2.
    const none = copy(WHOLE.groups);
    for (const side of ['A', 'B']) {
        none[side].out.groups = none[side].out.groups.map(() => null);
        none[side].out.grp = none[side].out.grp.map(() => 0);
    }
    for (const l of pick(groups.lanes(none, 'A'))) {
        assert.deepEqual(l.y, {min: 1, max: 2}, l.label);
    }
});


test('page modules: no DOM, no inline style or handler, no fetch: lanes only', () => {
    const dir = path.join(ROOT, 'tools', 'analyser', 'web', 'static');
    for (const file of [...Object.keys(PAGES).map(p => path.join(dir, 'pages', `${p}.js`)), path.join(dir, 'lib', 'lanes.js'),
                        path.join(dir, 'lib', 'gapahead.js')]) {
        const src = fs.readFileSync(file, 'utf8');
        for (const bad of [/\bdocument\./, /\bwindow\./, /\bfetch\(/, /innerHTML/, /\.style\b/, /setAttribute/,
                           /addEventListener/, /\bimport\(/]) {
            assert.ok(!bad.test(src), `${path.basename(file)} holds ${bad}`);
        }
    }
});


// ---------- signals, terrain, finish, rider (Task 9) ----------

// A second's stored value of a hand-made copy, on side A: x.* fields are objects or null per second.
const nulls = n => new Array(n).fill(null);

test('signals: the reference front, the engine puller, the change waiting, the rider it waits on and s1 to s4', () => {
    const d = WHOLE.signals;
    const a = signals.lanes(d, 'A');
    assert.deepEqual(shape(a), [['who', 'ladder (due)'], ['who', 'front (reference)'], ['who', 'puller (engine)'], ['stair', 'ladder stair'],
                                ['band', 'change way (engine)'],
                                ['flag', 'change waits (engine)'],
                                ['who', 'new front (waiting)'], ['flag', 's1 new front in wind'], ['flag', 's2 old was in wind'],
                                ['flag', 's3 old now in draft'], ['flag', 's4 new ahead of old'],
                                ['missing', 'change score'], ['missing', 'weak power'], ['missing', 'draft at front'],
                                ['missing', 'abreast']]);
    assert.deepEqual(byLabel(a, 'front (reference)').values, d.ref.front);
    assert.deepEqual(byLabel(a, 'puller (engine)').values, d.A.out.pul);
    // The fixture never waits on the signals: x.sig is null in every second. That is a value (nothing waits), not a
    // field the run did not store: the lanes are there, all off.
    assert.ok(d.A.out['x.sig'].every(v => v === null));
    for (const label of ['change waits (engine)', 'new front (waiting)', 's1 new front in wind', 's4 new ahead of old']) {
        assert.notEqual(byLabel(a, label).kind, 'missing', label);
        assert.deepEqual(byLabel(a, label).values, new Array(d.N).fill(0), label);
    }
    // Hand-made: at 10 #3 waits with s1 and s4 on, s2 off, s3 not known; at 11 a rider outside the plan (p 0) waits
    // with all four on; at 12 nothing waits.
    const h = copy(d);
    h.A.out['x.sig'][10] = {p: 3, on: [true, false, null, true]};
    h.A.out['x.sig'][11] = {p: 0, on: [true, true, true, true]};
    const ha = signals.lanes(h, 'A');
    const at = (label, s) => byLabel(ha, label).values[s];
    assert.deepEqual([10, 11, 12].map(s => at('change waits (engine)', s)), [1, 1, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('new front (waiting)', s)), [3, 0, 0]);
    assert.deepEqual(['s1 new front in wind', 's2 old was in wind', 's3 old now in draft', 's4 new ahead of old'].map(l => at(l, 10)),
                     [1, 0, 0, 1]);
    assert.deepEqual(['s1 new front in wind', 's2 old was in wind', 's3 old now in draft', 's4 new ahead of old'].map(l => at(l, 11)),
                     [1, 1, 1, 1]);
    // B's engine lanes are B's; the reference is the same on both sides.
    const hb = signals.lanes(h, 'B');
    assert.equal(byLabel(hb, 'new front (waiting)').values[10], 0);
    assert.deepEqual(byLabel(hb, 'front (reference)'), byLabel(ha, 'front (reference)'));
    // x.sig not stored at all (null as a whole): its six lanes are missing, in their places; x.chg likewise its band.
    const n = copy(d);
    n.A.out['x.sig'] = null;
    n.A.out['x.chg'] = null;
    const na = signals.lanes(n, 'A');
    assert.deepEqual(na.map(l => l.label), a.map(l => l.label));
    assert.deepEqual(na.map(l => l.kind), ['who', 'who', 'who', 'stair', 'missing', 'missing', 'missing', 'missing', 'missing',
                                           'missing', 'missing', 'missing', 'missing', 'missing', 'missing']);
});


test('signals: the change account: its score, the threshold dashed and the terms weak power, draft at front and abreast', () => {
    const d = copy(WHOLE.signals);
    // The fixture's runs set no change.CHG_ON: no second has a score, so the four lanes are missing (an old run), on both sides.
    for (const side of ['A', 'B']) {
        const lanes = signals.lanes(d, side);
        assert.deepEqual(lanes.slice(-4).map(l => [l.kind, l.label]), ACCOUNT_LANES.map(l => ['missing', l]), side);
    }
    // x.sig carries {p, on} only: still no account, whatever else it holds.
    const old = copy(d);
    old.A.out['x.sig'][10] = {p: 3, on: [true, false, null, true]};
    assert.deepEqual(signals.lanes(old, 'A').slice(-4).map(l => l.kind), ['missing', 'missing', 'missing', 'missing']);
    // Hand-made: 10 waits with score 7.5 of 10, only weak on; 11 with 12.3 (the second of the change), draftFront and
    // abreast on; 12 nothing waits. tm is changescore.mjs TERMS: front s1 s2 s3 s4 power weak draftFront abreast ...
    const tm = on => ['front', 's1', 's2', 's3', 's4', 'power', 'weak', 'draftFront', 'abreast', 'compress', 'fromBack', 'oldGone']
        .map(t => (on.includes(t) ? 1 : 0));
    const h = copy(d);
    h.A.out['x.sig'][10] = {p: 3, on: [true, false, null, true], sc: 7.5, th: 10, tm: tm(['front', 'weak'])};
    h.A.out['x.sig'][11] = {p: 0, on: [true, true, true, true], sc: 12.3, th: 10, tm: tm(['front', 'draftFront', 'abreast'])};
    const a = signals.lanes(h, 'A');
    assert.deepEqual(shape(a).slice(-4), [['value', 'change score'], ['flag', 'weak power'], ['flag', 'draft at front'], ['flag', 'abreast']]);
    const score = byLabel(a, 'change score');
    assert.deepEqual([10, 11, 12, 9].map(s => score.values[s]), [7.5, 12.3, null, null], 'null where nothing waits');
    assert.equal(score.values.length, d.N);
    assert.equal(score.dashed, 10, 'the threshold');
    const at = (label, s) => byLabel(a, label).values[s];
    assert.deepEqual([10, 11, 12].map(s => at('weak power', s)), [1, 0, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('draft at front', s)), [0, 1, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('abreast', s)), [0, 1, 0]);
    // The other side has no account: its four lanes are missing, in the same places (A and B give the same labels).
    const b = signals.lanes(h, 'B');
    assert.deepEqual(shape(b).map(x => x[1]), shape(a).map(x => x[1]));
    assert.deepEqual(b.slice(-4).map(l => l.kind), ['missing', 'missing', 'missing', 'missing']);
    // The lanes before them are the same as without the account.
    assert.deepEqual(a.slice(0, 3), signals.lanes(d, 'A').slice(0, 3));
    for (const l of a) {
        assert.ok(l.label.length <= 22, l.label);
    }
});


test('signals: a run with the account (change.CHG_ON=1 in its identity) gives the four lanes in a window without a wait', () => {
    const d = copy(WHOLE.signals);
    // Side A is a run with the account, but nothing waits in the window: no second has a score. A window of nulls is a
    // value (off, null), not a field the run did not store (ruling of 3 Dec 2026).
    d.A.run = {...d.A.run, identity: 'v9.9.9|change.CHG_ON=1'};
    assert.ok(d.A.out['x.sig'].every(v => v === null || !Number.isFinite(v?.sc)));
    const a = signals.lanes(d, 'A');
    assert.deepEqual(shape(a).slice(-4), [['value', 'change score'], ['flag', 'weak power'], ['flag', 'draft at front'], ['flag', 'abreast']]);
    assert.deepEqual(byLabel(a, 'change score').values, new Array(d.N).fill(null));
    for (const label of ['weak power', 'draft at front', 'abreast']) {
        assert.deepEqual(byLabel(a, label).values, new Array(d.N).fill(0), label);
    }
    // The threshold: none stored in the window, none in the identity: the engine's default.
    assert.equal(byLabel(a, 'change score').dashed, CHANGE_DEFAULTS.THRESHOLD);
    assert.equal(byLabel(a, 'change score').dashed, 10);
    assert.equal(signals.DEFAULT_THRESHOLD, CHANGE_DEFAULTS.THRESHOLD, 'the page\'s copy of the default');
    // The identity's change.THRESHOLD when no second stores one; a stored th wins over it.
    const t = copy(d);
    t.A.run.identity = 'v9.9.9|change.CHG_ON=1|change.DECAY=0.95|change.THRESHOLD=12';
    assert.equal(byLabel(signals.lanes(t, 'A'), 'change score').dashed, 12);
    t.A.out['x.sig'][10] = {p: 3, on: [true, false, null, true], sc: 7.5, th: 11, tm: new Array(12).fill(0)};
    assert.equal(byLabel(signals.lanes(t, 'A'), 'change score').dashed, 11);
    // Side B is an old run (no change.CHG_ON in its identity, nothing stored): still missing; A and B the same labels.
    const b = signals.lanes(d, 'B');
    assert.deepEqual(b.slice(-4).map(l => [l.kind, l.label]), [['missing', 'change score'], ['missing', 'weak power'],
                                                               ['missing', 'draft at front'], ['missing', 'abreast']]);
    assert.deepEqual(b.map(l => l.label), a.map(l => l.label));
    // CHG_ON=0 in the identity is no account; nor is a CHG_ON=10 or a module named otherwise.
    for (const identity of ['v9.9.9|change.CHG_ON=0', 'v9.9.9|change.CHG_ON=10', 'v9.9.9|xchange.CHG_ON=1']) {
        const o = copy(d);
        o.A.run.identity = identity;
        assert.deepEqual(signals.lanes(o, 'A').slice(-4).map(l => l.kind), ['missing', 'missing', 'missing', 'missing'], identity);
    }
    // A run with the account that did not store x.sig at all: missing all the same.
    const n = copy(d);
    n.A.out['x.sig'] = null;
    assert.deepEqual(signals.lanes(n, 'A').slice(-4).map(l => l.kind), ['missing', 'missing', 'missing', 'missing']);
});


test('signals: the change way band: each change from its second to the next, by how it was decided', () => {
    const d = copy(WHOLE.signals);
    // The fixture's engine stores x.chg: an array of the race's seconds, null where nothing changed.
    assert.ok(Array.isArray(d.A.out['x.chg']) && d.A.out['x.chg'].length === d.N);
    const c = d.A.out['x.chg'].fill(null);
    c[10] = {k: 'first', v: null, f: 0, t: 2};
    c[40] = {k: 'next', v: 'signals', f: 2, t: 3};
    c[70] = {k: 'next', v: 'fallback', f: 3, t: 4};
    c[90] = {k: 'skip', v: 'nodata', f: 4, t: 1};
    c[95] = {k: 'next', v: 'rule', f: 1, t: 2};
    c[110] = {k: 'next', v: 'score', f: 2, t: 3};
    const band = byLabel(signals.lanes(d, 'A'), 'change way (engine)');
    assert.equal(band.kind, 'band');
    assert.deepEqual(band.sections, [
        {kind: 'chg-other', fromS: 10, toS: 40, label: '#?→#2 first'},
        {kind: 'chg-signals', fromS: 40, toS: 70, label: '#2→#3 signals'},
        {kind: 'chg-fallback', fromS: 70, toS: 90, label: '#3→#4 fallback'},
        {kind: 'chg-nodata', fromS: 90, toS: 95, label: '#4→#1 no data'},
        {kind: 'chg-rule', fromS: 95, toS: 110, label: '#1→#2 rule'},
        {kind: 'chg-score', fromS: 110, toS: d.N, label: '#2→#3 score'}]);
    // Its band kind has its own colour, none of the other chg-* kinds' fill.
    const css = fs.readFileSync(path.join(ROOT, 'tools/analyser/web/static/style.css'), 'utf8');
    const fillOf = k => css.match(new RegExp(`svg \\.band\\.k-${k} \\{ fill: ([^;]+);`))?.[1];
    const kinds = ['signals', 'fallback', 'nodata', 'rule', 'other', 'score'].map(k => fillOf(`chg-${k}`));
    assert.ok(kinds.every(Boolean), kinds.join());
    assert.equal(new Set(kinds).size, kinds.length, 'a colour of its own');
    // A window: race seconds, the last change runs to the window's end.
    const w = {...d, fromS: 30, toS: 79, A: {...d.A, out: {...d.A.out, 'x.chg': c.slice(30, 80)}}};
    assert.deepEqual(signals.changeSections(w, 'A').map(s => [s.fromS, s.toS]), [[40, 70], [70, 80]]);
    // An engine from before the change path (v null): the kind is the label, the band kind chg-other.
    c.fill(null);
    c[40] = {k: 'skip', v: null, f: 2, t: 4};
    assert.deepEqual(signals.changeSections(d, 'A'), [{kind: 'chg-other', fromS: 40, toS: d.N, label: '#2→#4 skip'}]);
});


// A terrain second as terrainDet gives it: the live hill (mode, descent), the scores and the indicators.
const terr = ({mode = null, descent = false, score = [0, 0], ind = [[false, false, false], [false, false, false]]} = {}) =>
    ({mode, descent, score, ind});

test('terrain: the reference hills and contexts, my grade and altitude, the climb display and the live terrain\'s parts', () => {
    const d = WHOLE.terrain;
    const a = terrain.lanes(d, 'A');
    assert.deepEqual(shape(a), [['band', 'hills (reference)'], ['band', 'context (reference)'], ['value', 'my grade %'],
                                ['value', 'my altitude m'], ['flag', 'climb display (engine)'], ['flag', 'live hill (pause)'],
                                ['flag', 'live roller (flag)'], ['flag', 'live hill: descent'], ['value', 'climb score'],
                                ['value', 'descent score'], ['flag', 'climb: steep grade'], ['flag', 'climb: slow group'],
                                ['flag', 'climb: low draft'], ['flag', 'descent: steep grade'], ['flag', 'descent: fast group'],
                                ['flag', 'descent: high draft']]);
    assert.deepEqual(byLabel(a, 'climb display (engine)').values, d.A.out.disp);
    // My grade: the recording's fraction (Sauce: 0.03 = 3 %) as percent; my altitude in metres, from the view's own rows.
    const me = d.inputs[String(d.self)];
    assert.equal(byLabel(a, 'my grade %').unit, '%');
    assert.deepEqual(byLabel(a, 'my grade %').values, me.grade.map(g => (g === null ? null : g * 100)));
    assert.equal(byLabel(a, 'my altitude m').unit, 'm');
    assert.deepEqual(byLabel(a, 'my altitude m').values, me.altitude);
    // The fixture has no hill (an empty band) and only the start and end contexts, flat left out, in race seconds.
    assert.deepEqual(byLabel(a, 'hills (reference)').sections, []);
    const ctx = byLabel(a, 'context (reference)').sections;
    assert.deepEqual(ctx.map(c => c.kind), ['start', 'end']);
    assert.deepEqual(ctx[0], {kind: 'start', fromS: 0, toS: d.ref.ctx.lastIndexOf('start') + 1, label: 'start'});
    assert.equal(ctx[1].toS, d.N);
    assert.equal(ctx[1].fromS, d.ref.ctx.indexOf('end'));
    // The window's contexts are in race seconds too.
    const w = byLabel(terrain.lanes(WINDOW.terrain, 'A'), 'context (reference)').sections;
    for (const c of w) {
        assert.ok(c.fromS >= WIN.fromS && c.toS <= WIN.toS + 1, JSON.stringify(c));
    }
    // Hand-made terrain: a real climb at 10 with two climb signs, a roller descent at 11, nothing known at 12.
    const h = copy(d);
    h.A.out['x.terr'][10] = terr({mode: 'pause', score: [14, 0], ind: [[true, true, false], [false, false, false]]});
    h.A.out['x.terr'][11] = terr({mode: 'flag', descent: true, score: [0, 13], ind: [[false, false, false], [true, false, true]]});
    h.A.out['x.terr'][12] = null;
    h.inputs[String(h.self)].grade[10] = 0.034;
    const ha = terrain.lanes(h, 'A');
    const at = (label, s) => byLabel(ha, label).values[s];
    assert.deepEqual([10, 11, 12].map(s => at('live hill (pause)', s)), [1, 0, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('live roller (flag)', s)), [0, 1, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('live hill: descent', s)), [0, 1, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('climb score', s)), [14, 0, null]);
    assert.deepEqual([10, 11, 12].map(s => at('descent score', s)), [0, 13, null]);
    assert.deepEqual(['climb: steep grade', 'climb: slow group', 'climb: low draft'].map(l => at(l, 10)), [1, 1, 0]);
    assert.deepEqual(['descent: steep grade', 'descent: fast group', 'descent: high draft'].map(l => at(l, 11)), [1, 0, 1]);
    assert.ok(Math.abs(at('my grade %', 10) - 3.4) < 1e-9);
    // The two scores share one scale from 0 over both kinds and both sides, so a climb and a descent read alike.
    const {A, B} = withSharedY({A: ha, B: terrain.lanes(h, 'B')});
    for (const l of [...A, ...B].filter(x => x.label.endsWith(' score'))) {
        assert.deepEqual(l.y, {min: 0, max: 14}, l.label);
    }
    // x.terr null in every second of the window (the engine had no live terrain there) is no missing lane.
    const q = copy(d);
    q.A.out['x.terr'] = q.A.out['x.terr'].map(() => null);
    assert.ok(terrain.lanes(q, 'A').every(l => l.kind !== 'missing'));
    // The reference and my inputs are the same on both sides.
    const b = terrain.lanes(h, 'B');
    for (const label of ['hills (reference)', 'context (reference)', 'my grade %', 'my altitude m']) {
        assert.deepEqual(byLabel(b, label), byLabel(ha, label), label);
    }
});

test('terrain: a hill is a climb band to its top, then a neutral band to the window\'s end; a descent alone is a descent', () => {
    const d = copy(WHOLE.terrain);
    d.ref.hills = [{start: 50, end: 120, climbEnd: 90, gain: 45, fromKm: 1.2},
                   {start: 200, end: 230, climbEnd: 230, gain: 20, fromKm: 3.4},
                   {start: 300, end: 340, climbEnd: 300, gain: -30, fromKm: 4.1, descentOnly: true}];
    // The part after the top may be flat, a descent or a second climb merged into the window (reference.mjs keeps the
    // first climb's climbEnd and gain then): never labelled a descent, never in the descent's colour.
    assert.deepEqual(byLabel(terrain.lanes(d, 'A'), 'hills (reference)').sections, [
        {kind: 'hill', fromS: 50, toS: 91, label: 'climb +45 m'},
        {kind: 'aftertop', fromS: 91, toS: 121, label: 'after the top'},
        {kind: 'hill', fromS: 200, toS: 231, label: 'climb +20 m'},
        {kind: 'downhill', fromS: 300, toS: 341, label: 'descent -30 m'},
    ]);
    // The review's case: climb 1 at 1000-1200, climb 2 at 1400-1600 with a descent to 1700, merged into one window.
    const m = copy(WHOLE.terrain);
    m.ref.hills = [{start: 1000, end: 1700, climbEnd: 1200, gain: 40, fromKm: 10}];
    const ms = byLabel(terrain.lanes(m, 'A'), 'hills (reference)').sections;
    assert.deepEqual(ms, [{kind: 'hill', fromS: 1000, toS: 1201, label: 'climb +40 m'},
                          {kind: 'aftertop', fromS: 1201, toS: 1701, label: 'after the top'}]);
    assert.ok(ms.every(x => x.kind !== 'downhill' && !/descent/.test(x.label)));
    // Without the view's own rows (a view gone from the input store): my grade and altitude stay, empty.
    const gone = {...copy(WHOLE.terrain), self: null, inputs: {}};
    for (const label of ['my grade %', 'my altitude m']) {
        const l = byLabel(terrain.lanes(gone, 'A'), label);
        assert.equal(l.kind, 'value');
        assert.deepEqual(l.values, nulls(gone.N));
    }
});


test('finish: my distance, the time to the race\'s end, the finish mode, its cause, the score against the need and its parts', () => {
    const d = WHOLE.finish;
    const a = finish.lanes(d, 'A');
    assert.deepEqual(shape(a), [['value', 'my event distance'], ['value', 'to race end (ref.)'], ['value', 'to the line m'],
                                ['flag', 'finish mode (engine)'],
                                ['flag', 'finish cause: chaos'], ['flag', 'finish cause: line'], ['value', 'finish score'],
                                ['value', 'score needed'], ['flag', 'fast change rate'], ['value', 'off-plan changes'],
                                ['value', 'riders left group'], ['value', 'group power / plan']]);
    const me = d.inputs[String(d.self)];
    assert.deepEqual(byLabel(a, 'my event distance').values, me.event_m);
    assert.equal(byLabel(a, 'my event distance').unit, 'm');
    // The reference's end: raceS, the race's length in seconds (the latest finish), minus the second.
    assert.deepEqual(byLabel(a, 'to race end (ref.)').values, me.event_m.map((_, i) => d.ref.raceS - i));
    assert.equal(byLabel(a, 'to race end (ref.)').unit, 's');
    const wl = byLabel(finish.lanes(WINDOW.finish, 'A'), 'to race end (ref.)').values;
    assert.equal(wl[0], WINDOW.finish.ref.raceS - WIN.fromS);
    assert.equal(wl.length, WIN.toS - WIN.fromS + 1);
    // My metres to the line: the side's run's (out.left), so it flips with A|B.
    assert.deepEqual(byLabel(a, 'to the line m').values, d.A.out.left);
    assert.equal(byLabel(a, 'to the line m').unit, 'm');
    assert.ok(d.A.out.left.some(v => typeof v === 'number' && v > 0), 'the fixture has metres to the line');
    const hl = copy(d);
    hl.B.out.left = hl.B.out.left.map(v => (v === null ? null : v + 7));
    assert.deepEqual(byLabel(finish.lanes(hl, 'B'), 'to the line m').values, hl.B.out.left);
    assert.notDeepEqual(byLabel(finish.lanes(hl, 'B'), 'to the line m').values, byLabel(finish.lanes(hl, 'A'), 'to the line m').values);
    assert.deepEqual(byLabel(a, 'finish mode (engine)').values, d.A.out.fin);
    assert.ok(d.A.out.fin.includes(1), 'the fixture reaches the finish');
    const fin = d.A.out['x.fin'];
    assert.deepEqual(byLabel(a, 'finish score').values, fin.map(f => f?.score ?? null));
    assert.deepEqual(byLabel(a, 'score needed').values, fin.map(f => f?.need ?? null));
    assert.deepEqual(byLabel(a, 'group power / plan').values, fin.map(f => f?.obs ?? null));
    // Hand-made: at 10 a chaos finish with the fast rate, two off-plan changes and a drop; at 11 the line; 12 none.
    const h = copy(d);
    h.A.out['x.fin'][10] = {why: 'chaos', score: 9, need: 4.5, ind: [true, 2, 1], obs: 1.6};
    h.A.out['x.fin'][11] = {why: 'line', score: 0, need: 0, ind: [false, 0, 0], obs: null};
    h.A.out['x.fin'][12] = null;
    const ha = finish.lanes(h, 'A');
    const at = (label, s) => byLabel(ha, label).values[s];
    assert.deepEqual([10, 11, 12].map(s => at('finish cause: chaos', s)), [1, 0, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('finish cause: line', s)), [0, 1, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('fast change rate', s)), [1, 0, 0]);
    assert.deepEqual([10, 11, 12].map(s => at('off-plan changes', s)), [2, 0, null]);
    assert.deepEqual([10, 11, 12].map(s => at('riders left group', s)), [1, 0, null]);
    assert.deepEqual([10, 11, 12].map(s => at('finish score', s)), [9, 0, null]);
    assert.deepEqual([10, 11, 12].map(s => at('group power / plan', s)), [1.6, null, null]);
    // The score and the evidence it needs share one scale (from 0, at least to 1, over both sides), so where the score
    // reaches the
    // need, the score's own; past the line the need goes below 0 (the fixture: a few centimetres), and the scale with it.
    const both = ['A', 'B'].flatMap(s => h[s].out['x.fin'].flatMap(f => (f ? [f.score, f.need] : []))).filter(v => v !== null);
    const y = {min: Math.min(0, ...both), max: Math.max(...both)};
    assert.ok(y.min < 0 && y.max > 9, JSON.stringify(y));
    for (const side of ['A', 'B']) {
        const l = finish.lanes(h, side);
        assert.deepEqual(byLabel(l, 'finish score').y, y, side);
        assert.deepEqual(byLabel(l, 'score needed').y, y, side);
    }
    assert.deepEqual(finish.finishScale({A: {out: {'x.fin': [null, {score: 0, need: 0.2}]}}, B: null}), {min: 0, max: 1});
    // x.fin null throughout (the 'fixed' finish: no score) is no missing lane; my distance and the end are shared.
    const q = copy(d);
    q.A.out['x.fin'] = q.A.out['x.fin'].map(() => null);
    assert.ok(finish.lanes(q, 'A').every(l => l.kind !== 'missing'));
    const b = finish.lanes(h, 'B');
    for (const label of ['my event distance', 'to race end (ref.)']) {
        assert.deepEqual(byLabel(b, label), byLabel(ha, label), label);
    }
});


test('rider: a page of inputs only, no run asked for: its request has no a or b', () => {
    assert.equal(rider.runs, false);
    assert.equal(typeof rider.lanes, 'function');
    assert.equal(typeof rider.extraControls, 'function');
    const url = elementQuery('rider', {race: 'X1', view: 'X1a', a: '#1', b: '#2', from: 10, to: 99}, {runs: rider.runs});
    const q = new URLSearchParams(url.split('?')[1]);
    assert.deepEqual([...q.keys()].sort(), ['element', 'from', 'race', 'to', 'view']);
    assert.equal(q.get('element'), 'rider');
    // The answer of such a request has no sides.
    assert.equal(WHOLE.rider.A, null);
    assert.equal(WHOLE.rider.B, null);
});

test('rider: power, draft, speed, gap and distance per position in plan order, then my grade; one position when picked', () => {
    const units = {power: 'W', draft: 'W', speed: 'km/h', gap_m: 'm', event_m: 'm'};
    const text = {power: 'power W', draft: 'draft W', speed: 'speed km/h', gap_m: 'gap m', event_m: 'distance m'};
    for (const d of [WHOLE.rider, WINDOW.rider]) {
        const len = d.toS - d.fromS + 1;
        const all = rider.lanes(d, null, null);
        assert.deepEqual(shape(all), [...Object.keys(text).flatMap(c => [1, 2, 3, 4].map(k => ['value', `#${k} ${text[c]}`])),
                                      ['value', 'my grade %']]);
        assert.deepEqual(shape(rider.lanes(d, null)), shape(all), 'no picker yet: all riders');
        for (const l of all) {
            assert.ok(l.label.length <= 22, l.label);
            assert.equal(l.values.length, len, l.label);
        }
        for (const [c, unit] of Object.entries(units)) {
            for (const k of [1, 4]) {
                const l = byLabel(all, `#${k} ${text[c]}`);
                assert.equal(l.unit, unit);
                assert.equal(l.pos, k);
                assert.deepEqual(l.values, d.inputs[String(k)][c]);
            }
        }
        const grade = byLabel(all, 'my grade %');
        assert.equal(grade.unit, '%');
        assert.equal(grade.pos, undefined);
        assert.deepEqual(grade.values, d.inputs[String(d.self)].grade.map(g => (g === null ? null : g * 100)));
        // One rider picked: only his lanes, then my grade.
        assert.deepEqual(shape(rider.lanes(d, null, 3)), [...Object.values(text).map(t => ['value', `#3 ${t}`]), ['value', 'my grade %']]);
        assert.deepEqual(byLabel(rider.lanes(d, null, 3), '#3 power W').values, byLabel(all, '#3 power W').values);
        // A position the inputs have no rows of: none of his lanes, my grade stays.
        assert.deepEqual(shape(rider.lanes(d, null, 9)), [['value', 'my grade %']]);
        const text2 = JSON.stringify(all);
        for (const n of NAMES) {
            assert.ok(!text2.includes(n), n);
        }
    }
    // One y per column over the positions shown: two riders with different peaks get the same scale on their power
    // lanes (and page.js keeps a lane's own y); one rider picked: his own range.
    const p = copy(WHOLE.rider);
    p.inputs['1'].power[3] = 900;
    p.inputs['3'].power[4] = 40;
    const pl = rider.lanes(p, null, null);
    for (const k of [1, 2, 3, 4]) {
        assert.deepEqual(byLabel(pl, `#${k} power W`).y, {min: 40, max: 900}, `#${k}`);
    }
    assert.deepEqual(withSharedY({A: pl}).A.find(l => l.label === '#4 power W').y, {min: 40, max: 900});
    const draftY = byLabel(pl, '#1 draft W').y;
    assert.ok([1, 2, 3, 4].every(k => JSON.stringify(byLabel(pl, `#${k} draft W`).y) === JSON.stringify(draftY)));
    assert.notDeepEqual(draftY, {min: 40, max: 900}, 'each column its own scale');
    assert.deepEqual(byLabel(rider.lanes(p, null, 3), '#3 power W').y, {min: 40, max: Math.max(...p.inputs['3'].power)});
    // A grade as Sauce gives it (a fraction): percent on the lane.
    const h = copy(WHOLE.rider);
    h.inputs[String(h.self)].grade[7] = -0.052;
    assert.ok(Math.abs(byLabel(rider.lanes(h, null, null), 'my grade %').values[7] + 5.2) < 1e-9);
});


// A small stand-in for the DOM the picker builds (createElement, children, events): enough for extraControls.
function fakeBox() {
    const doc = {
        createElement: tag => ({
            tagName: tag.toUpperCase(), ownerDocument: doc, children: [], listeners: {}, value: '', className: '', textContent: '',
            id: '',
            append(...k) { this.children.push(...k); },
            replaceChildren(...k) { this.children = k; },
            addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
        }),
    };
    return doc.createElement('div');
}
const findTag = (node, tag) => (node.tagName === tag ? node : node.children?.map(c => findTag(c, tag)).find(Boolean) ?? null);

test('rider: the position picker offers all riders and each position, and its choice changes the lanes', () => {
    const box = fakeBox();
    let redraws = 0;
    const ctl = rider.extraControls(box, () => redraws++);
    assert.equal(ctl.get(), null, 'all riders before any answer');
    const sel = findTag(box, 'SELECT');
    assert.ok(sel, 'a select in the box');
    ctl.update(WHOLE.rider);
    assert.deepEqual(sel.children.map(o => [o.value, o.textContent]),
                     [['all', 'all riders'], ['1', '#1'], ['2', '#2 (me)'], ['3', '#3'], ['4', '#4']]);
    assert.equal(sel.value, 'all');
    sel.value = '3';
    sel.listeners.change.forEach(f => f());
    assert.equal(redraws, 1);
    assert.equal(ctl.get(), 3);
    assert.deepEqual(rider.lanes(WHOLE.rider, null, ctl.get()).map(l => l.label),
                     ['#3 power W', '#3 draft W', '#3 speed km/h', '#3 gap m', '#3 distance m', 'my grade %']);
    // Another answer that still has #3 keeps the choice; one without him goes back to all riders.
    ctl.update(WINDOW.rider);
    assert.equal(ctl.get(), 3);
    assert.equal(sel.value, '3');
    ctl.update({...copy(WHOLE.rider), inputs: {1: WHOLE.rider.inputs['1']}});
    assert.equal(ctl.get(), null);
    assert.equal(sel.value, 'all');
    sel.value = 'all';
    sel.listeners.change.forEach(f => f());
    assert.equal(ctl.get(), null);
});

test('rider page module: no global DOM, no inline style or handler attribute, no fetch', () => {
    const src = fs.readFileSync(path.join(ROOT, 'tools', 'analyser', 'web', 'static', 'pages', 'rider.js'), 'utf8');
    for (const bad of [/\bdocument\./, /\bwindow\./, /\bfetch\(/, /innerHTML/, /\.style\b/, /setAttribute\(['"]on/, /\bimport\(/]) {
        assert.ok(!bad.test(src), `rider.js holds ${bad}`);
    }
});


// ---------- the Pull page (Task 10a) ----------

// Real /api/pulls and /api/pull answers of the made-up data folder (runs #1 and #2 on X1a: both show #1 over #2's
// first turn, 40..56, a stall of both), and copies changed by hand for what the fixture does not hold. Made on first
// use, inside a test: node runs the root before hooks side by side, so a second hook could ask before the runs are done.
let made = null;
function answers() {
    if (!made) {
        made = withStores(data.dir, s => {
            const q = {race: 'X1', view: 'X1a', a: '#1', b: '#2', dataDir: data.dir, repo: ROOT};
            return {all: pullList(s, q), false: pullList(s, {...q, filter: 'false'}), noB: pullList(s, {...q, b: '#9'}),
                    win1: pullWindow(s, {...q, i: 1}), win5: pullWindow(s, {...q, i: 5}),
                    winNoB: pullWindow(s, {...q, b: '#9', i: 1})};
        });
    }
    return made;
}

// A data folder of its own: run #1 the engine's default (the account on since 3 Dec 2026: its identity has no
// change.CHG_ON), run #2 today's rule (change.CHG_ON=0, no account stored).
const own = makeDataDir();
test.after(() => own.cleanup());
let ownAccount = null;
async function accountRuns() {
    if (!ownAccount) {
        importAll({dataDir: own.dir});
        const opts = {dataDir: own.dir, engineDirOf: () => ROOT, views: ['X1a']};
        assert.equal((await runIdentity('v9.9.9', opts)).id, 1);
        assert.equal((await runIdentity('v9.9.9|change.CHG_ON=0', opts)).id, 2);
        ownAccount = own;
    }
    return ownAccount;
}
const fourKinds = lanes => lanes.slice(-4).map(l => l.kind);

test('signals: a default-on run (no change.CHG_ON in its identity) gives the four lanes in a window without a wait', async () => {
    await accountRuns();
    const q = {element: 'signals', race: 'X1', view: 'X1a', a: '#1', b: '#2', dataDir: own.dir, repo: ROOT};
    const whole = withStores(own.dir, s => elementData(s, q));
    assert.equal(whole.A.run.identity, 'v9.9.9');
    assert.ok(whole.A.out['x.sig'].some(w => Number.isFinite(w?.sc)), 'the default run stored the account');
    // A window of 10 s where nothing waits in run #1.
    const sig = whole.A.out['x.sig'];
    const fromS = sig.findIndex((w, i) => i >= 5 && sig.slice(i, i + 10).length === 10 && sig.slice(i, i + 10).every(x => x === null));
    assert.ok(fromS >= 0, 'the run has 10 s without a wait');
    const d = withStores(own.dir, s => elementData(s, {...q, fromS, toS: fromS + 9}));
    assert.ok(d.A.out['x.sig'].every(w => w === null));
    // The flag is the whole stored run's, sent per side; A and B the same shape.
    assert.equal(d.A.account, true);
    assert.equal(d.B.account, false);
    assert.deepEqual(Object.keys(d.A), Object.keys(d.B));
    const a = signals.lanes(d, 'A');
    const b = signals.lanes(d, 'B');
    assert.deepEqual(shape(a).slice(-4), [['value', 'change score'], ['flag', 'weak power'], ['flag', 'draft at front'], ['flag', 'abreast']]);
    assert.deepEqual(byLabel(a, 'change score').values, new Array(10).fill(null));
    assert.equal(byLabel(a, 'change score').dashed, CHANGE_DEFAULTS.THRESHOLD, 'no th stored in the window: the default');
    // Today's rule (an old run's answer alike): missing.
    assert.deepEqual(fourKinds(b), ['missing', 'missing', 'missing', 'missing']);
    assert.deepEqual(b.map(l => l.label), a.map(l => l.label));
    // An answer without the flag (an older server) keeps the identity and window checks: here missing for A.
    const old = copy(d);
    delete old.A.account;
    assert.deepEqual(fourKinds(signals.lanes(old, 'A')), ['missing', 'missing', 'missing', 'missing']);
});

test('pulls: the pull window sends the account flag per side; windowLanes gives the four lanes without a wait', async () => {
    await accountRuns();
    const q = {race: 'X1', view: 'X1a', a: '#1', b: '#2', dataDir: own.dir, repo: ROOT};
    const w = withStores(own.dir, s => pullWindow(s, {...q, i: 1}));
    assert.equal(w.A.account, true);
    assert.equal(w.B.account, false);
    assert.deepEqual(Object.keys(w.A), Object.keys(w.B));
    // Nothing waits in the window (its seconds blanked by hand): the flag still gives A its four lanes.
    const blank = copy(w);
    blank.lanes.sigA = blank.lanes.sigA.map(() => null);
    blank.lanes.chgA = blank.lanes.chgA.map(() => null);
    const a = pulls.windowLanes(blank, 'A');
    const b = pulls.windowLanes(blank, 'B');
    const acc = lanes => lanes.filter(l => ACCOUNT_LANES.includes(l.label)).map(l => [l.kind, l.label]);
    assert.deepEqual(acc(a), [['value', 'change score'], ['flag', 'weak power'], ['flag', 'draft at front'], ['flag', 'abreast']]);
    assert.deepEqual(acc(b).map(([k]) => k), ['missing', 'missing', 'missing', 'missing']);
    assert.deepEqual(b.map(l => l.label), a.map(l => l.label));
});

test('pulls listRows: one row per reference turn with its rider, length, plan and false pulls; filter false', () => {
    const PL = answers();
    const fp = PL.all.falsePulls;
    assert.deepEqual(fp.map(p => [p.fromS, p.toS, p.in, p.stall]), [[40, 56, 'both', true]], 'the fixture');
    const list = pulls.listRows(PL.all, {filter: 'all', side: 'A'});
    assert.equal(list.both, true);
    assert.deepEqual(list.errors, []);
    assert.deepEqual(list.rows.map(r => r.i), [0, 1, 2, 3, 4, 5, 6, 7]);
    const r = list.rows[1];
    assert.deepEqual({i: r.i, who: r.who, startText: r.startText, lengthS: r.lengthS, planS: r.planS, planW: r.planW,
                      counts: r.counts, stall: r.stall, mine: r.mine},
                     {i: 1, who: 2, startText: '0:00:30', lengthS: 30, planS: 30, planW: 300, counts: 'A 1 · B 1',
                      stall: true, mine: true});
    assert.deepEqual(r.falsePulls.map(p => [p.what, p.when, p.length, p.change, p.stall, p.inText, p.mine]),
                     [['#1 instead of #2', '0:00:40', '17 s', 'shown since the race\'s start', true, 'both', true]]);
    // The fixture's pair: the same pull on both sides, so side B reads the same, B's own.
    assert.deepEqual(pulls.listRows(PL.all, {side: 'B'}).rows[1].falsePulls.map(p => [p.of, p.what, p.when, p.length, p.mine]),
                     [['B', '#1 instead of #2', '0:00:40', '17 s', true]]);
    assert.deepEqual(list.rows[0].falsePulls, []);
    assert.equal(list.rows[0].counts, 'A 0 · B 0');
    assert.equal(list.rows[0].stall, false);
    assert.equal(list.rows[0].mine, false);
    // filter false: the turns holding a false pull of A or B, the same on the server's filtered answer.
    const only = pulls.listRows(PL.all, {filter: 'false', side: 'A'});
    assert.deepEqual(only.rows.map(x => x.i), [1]);
    assert.deepEqual(pulls.listRows(PL.false, {filter: 'false', side: 'A'}).rows, only.rows);
    assert.equal(pulls.listRows(PL.all, {filter: 'false'}).empty, null);
    // No turn left: the list says so.
    const none = structuredClone(PL.all);
    none.turns.forEach(t => Object.assign(t, {falseA: 0, falseB: 0}));
    none.falsePulls = [];
    assert.deepEqual(pulls.listRows(none, {filter: 'false'}).rows, []);
    assert.match(pulls.listRows(none, {filter: 'false'}).empty, /no false pull/i);
    const text = JSON.stringify(list);
    for (const n of NAMES) {
        assert.ok(!text.includes(n), n);
    }
});

// One side's false pull as falsePulls gives it (due #2 unless named), for hand-made lists through matchFalse.
const fpOf = (fromS, toS, shown, {due = 2, startedS = fromS} = {}) => ({fromS, toS, lengthS: toS - fromS + 1, shown, due,
                                                                        startedS, stall: toS - fromS + 1 >= 11});

test('pulls listRows: A only, B only and both per false pull; the A|B toggle flips which are the shown run\'s', () => {
    const PL = answers();
    const d = structuredClone(PL.all);
    // Turn 1 (30..59): A's 17 s stall by #1 and B's 6 s by #3 (engine change at 44), a pair; turn 3 (90..119): A only,
    // 10 s (no stall); turn 4 (120..149): B only, 11 s (a stall).
    const listA = [fpOf(40, 56, 1, {startedS: 0}), fpOf(100, 109, 3, {due: 4, startedS: 95})];
    const listB = [fpOf(45, 50, 3, {startedS: 44}), fpOf(130, 140, 2, {due: 1})];
    d.falsePulls = matchFalse(listA, listB);
    assert.deepEqual(d.falsePulls.map(r => [r.fromS, r.in]), [[40, 'both'], [100, 'A'], [130, 'B']]);
    Object.assign(d.turns[3], {falseA: 1, falseB: 0});
    Object.assign(d.turns[4], {falseA: 0, falseB: 1});
    const flat = list => list.rows.flatMap(r => r.falsePulls.map(f => [f.what, f.when, f.length, f.change, f.stall, f.inText, f.mine]));
    const a = pulls.listRows(d, {filter: 'false', side: 'A'});
    assert.deepEqual(a.rows.map(r => [r.i, r.counts, r.stall, r.mine]),
                     [[1, 'A 1 · B 1', true, true], [3, 'A 1 · B 0', false, true], [4, 'A 0 · B 1', false, false]]);
    assert.deepEqual(flat(a), [['#1 instead of #2', '0:00:40', '17 s', 'shown since the race\'s start', true, 'both', true],
                               ['#3 instead of #4', '0:01:40', '10 s', 'engine change at 0:01:35', false, 'A only', true],
                               ['B: #2 instead of #1', '0:02:10', '11 s', 'engine change at 0:02:10', true, 'B only', false]]);
    // Side B: the pair shows B's own pull (case 1 of the review: never A's stall as B's), A's pull is A's.
    const b = pulls.listRows(d, {filter: 'false', side: 'B'});
    assert.deepEqual(b.rows.map(r => [r.i, r.stall, r.mine]), [[1, false, true], [3, false, false], [4, true, true]]);
    assert.deepEqual(flat(b), [['#3 instead of #2', '0:00:45', '6 s', 'engine change at 0:00:44', false, 'both', true],
                               ['A: #3 instead of #4', '0:01:40', '10 s', 'engine change at 0:01:35', false, 'A only', false],
                               ['#2 instead of #1', '0:02:10', '11 s', 'engine change at 0:02:10', true, 'B only', true]]);
    assert.deepEqual(b.rows.flatMap(r => r.falsePulls.map(f => f.of)), ['B', 'A', 'B']);
    // The rows themselves stay: flipping changes only what each line draws and its mark.
    assert.deepEqual(b.rows.map(r => r.i), a.rows.map(r => r.i));
    // A row's false pulls are the ones inside its turn, in time order.
    d.falsePulls = matchFalse([fpOf(32, 38, 3), ...listA], listB);
    assert.deepEqual(pulls.listRows(d, {side: 'A'}).rows[1].falsePulls.map(f => f.when), ['0:00:32', '0:00:40']);
});

test('pulls listRows: a pull of the other side under one of mine is drawn as the other run\'s, never marked mine', () => {
    const PL = answers();
    const d = structuredClone(PL.all);
    // Case 2 of the review: A one pull at 40..56, B two at 42..45 and 50..55. A pairs with 50..55; 42..45 is its own
    // row, both, with B's pull only.
    d.falsePulls = matchFalse([fpOf(40, 56, 1)], [fpOf(42, 45, 3), fpOf(50, 55, 4)]);
    Object.assign(d.turns[1], {falseA: 1, falseB: 2});
    const a = pulls.listRows(d, {side: 'A'}).rows[1];
    assert.equal(a.counts, 'A 1 · B 2');
    assert.deepEqual(a.falsePulls.map(f => [f.of, f.what, f.when, f.length, f.inText, f.mine]),
                     [['A', '#1 instead of #2', '0:00:40', '17 s', 'both', true],
                      ['B', 'B: #3 instead of #2', '0:00:42', '4 s', 'both', false]]);
    assert.equal(a.falsePulls.filter(f => f.mine).length, 1, 'as many marked as A has');
    const b = pulls.listRows(d, {side: 'B'}).rows[1];
    assert.deepEqual(b.falsePulls.map(f => [f.of, f.what, f.when, f.length, f.inText, f.mine]),
                     [['B', '#3 instead of #2', '0:00:42', '4 s', 'both', true],
                      ['B', '#4 instead of #2', '0:00:50', '6 s', 'both', true]]);
    assert.equal(b.falsePulls.filter(f => f.mine).length, 2, 'as many marked as B has');
    // Case 1 the other way round: B's own seconds, rider, length, stall and change on side B.
    d.falsePulls = matchFalse([fpOf(40, 56, 1, {startedS: 0})], [fpOf(45, 50, 3, {startedS: 44})]);
    assert.deepEqual(pulls.listRows(d, {side: 'B'}).rows[1].falsePulls.map(f => [f.what, f.when, f.length, f.change, f.stall]),
                     [['#3 instead of #2', '0:00:45', '6 s', 'engine change at 0:00:44', false]]);
});

test('pulls listRows: one side missing: no A only / B only label, that side\'s error in words, its marks off', () => {
    const PL = answers();
    assert.equal(PL.noB.B.run, null);
    assert.deepEqual(PL.noB.falsePulls.map(p => p.in), ['A'], 'the server labels every row with the side it has');
    const a = pulls.listRows(PL.noB, {side: 'A'});
    assert.equal(a.both, false);
    assert.deepEqual(a.errors, ['Run B: run: no run #9']);
    assert.equal(a.rows[1].counts, 'A 1');
    assert.deepEqual(a.rows[1].falsePulls.map(f => [f.inText, f.mine]), [[null, true]]);
    const b = pulls.listRows(PL.noB, {side: 'B'});
    assert.deepEqual(b.rows[1].falsePulls.map(f => [f.of, f.what, f.inText, f.mine]), [['A', 'A: #1 instead of #2', null, false]]);
    assert.equal(b.rows[1].mine, false);
    // filter false still keeps the turns of the side there is.
    assert.deepEqual(pulls.listRows(PL.noB, {filter: 'false'}).rows.map(r => r.i), [1]);
    // Neither side: both errors, no counts.
    const none = structuredClone(PL.noB);
    none.A = {run: null, error: 'run: no run #8'};
    none.turns.forEach(t => Object.assign(t, {falseA: null, falseB: null}));
    none.falsePulls = [];
    const n = pulls.listRows(none, {});
    assert.deepEqual(n.errors, ['Run A: run: no run #8', 'Run B: run: no run #9']);
    assert.equal(n.rows[1].counts, '');
    assert.equal(n.rows.length, 8);
});

test('pulls windowLanes: the pull, the reference front, the engine\'s puller and signals, then each rider\'s columns', () => {
    const PL = answers();
    const w = PL.win1;
    const len = w.toS - w.fromS + 1;
    assert.deepEqual(w.riders.map(r => [r.pos, r.role]), [[2, 'due'], [3, 'behind'], [4, 'ahead'], [1, 'pulA pulB']], 'the fixture');
    const A = pulls.windowLanes(w, 'A');
    const ks = [2, 3, 4, 1];
    assert.deepEqual(shape(A), [
        ['band', 'sections'], ['band', 'hills (reference)'], ['value', 'altitude m'],
        ['band', 'pull (reference)'], ['who', 'ladder (due)'], ['who', 'front (reference)'], ['who', 'puller (engine)'], ['stair', 'ladder stair'],
        ['band', 'change way (engine)'],
        ['flag', 'change waits (engine)'],
        ['who', 'new front (waiting)'], ['flag', 's1 new front in wind'], ['flag', 's2 old was in wind'],
        ['flag', 's3 old now in draft'], ['flag', 's4 new ahead of old'],
        ['missing', 'change score'], ['missing', 'weak power'], ['missing', 'draft at front'], ['missing', 'abreast'],
        ...ks.map(k => ['value', `#${k} power W`]), ...ks.map(k => ['value', `#${k} draft W`]),
        ...ks.map(k => ['value', `#${k} gap m`]), ...ks.map(k => ['value', `#${k} to wheel m`])]);
    for (const l of A) {
        assert.ok(l.label.length <= 22, l.label);
        // The fixture's runs have no change account: its four lanes are missing (no values), the rest has one per second.
        if (l.kind === 'stair') {
            assert.deepEqual(l.series.map(x => [x.name, x.values.length]), [['ladder', len], ['front', len], ['puller', len]]);
        } else if (l.kind !== 'band' && l.kind !== 'missing') {
            assert.equal(l.values.length, len, l.label);
        }
    }
    // The pull: the turn's seconds (toS exclusive) with its rider.
    assert.deepEqual(byLabel(A, 'pull (reference)').sections, [{kind: 'pull', fromS: 30, toS: 60, label: '#2 pull'}]);
    // The race's sections on top, as on the element pages: the fixture has none; a confirmed one and a flag's (greyed).
    assert.deepEqual(A[0], {kind: 'band', label: 'sections', sections: []});
    const withSections = {...w, sections: {confirmed: [{kind: 'hill', fromS: 40, toS: 90, note: 'the wall', source: 'hand'}],
                                           flags: [{kind: 'chaos', fromS: 0, toS: 20, source: 'flag'}]}};
    assert.deepEqual(pulls.windowLanes(withSections, 'A')[0], {kind: 'band', label: 'sections', sections: [
        {kind: 'chaos', fromS: 0, toS: 20, label: 'chaos', muted: true},
        {kind: 'hill', fromS: 40, toS: 90, label: 'hill: the wall'}]});
    assert.deepEqual(byLabel(A, 'front (reference)').values, w.lanes.front.map(v => (v > 0 ? v : 0)));
    assert.deepEqual(byLabel(A, 'puller (engine)').values, w.lanes.pulA.map(v => v || 0));
    // Power against the plan watts: the rider's power, his plan watts dashed, his colour; the other columns too.
    for (const r of w.riders) {
        const pw = byLabel(A, `#${r.pos} power W`);
        assert.deepEqual([pw.values, pw.dashed, pw.pos, pw.unit], [r.power, r.planW, r.pos, 'W']);
        assert.deepEqual([byLabel(A, `#${r.pos} draft W`).values, byLabel(A, `#${r.pos} draft W`).pos], [r.draft, r.pos]);
        assert.deepEqual([byLabel(A, `#${r.pos} gap m`).values, byLabel(A, `#${r.pos} gap m`).unit], [r.gap_m, 'm']);
        assert.deepEqual(byLabel(A, `#${r.pos} to wheel m`).values, r.gapAhead);
    }
    // One y per column over the riders (power with the plan watts), the same on both sides.
    const B = pulls.windowLanes(w, 'B');
    for (const [col, extra] of [['power W', w.riders.map(r => r.planW)], ['draft W', []], ['gap m', []], ['to wheel m', []]]) {
        const lanes = ks.map(k => byLabel(A, `#${k} ${col}`));
        const want = extent(lanes.map(l => l.values), extra);
        for (const l of lanes) {
            assert.deepEqual(l.y, want, l.label);
            assert.deepEqual(byLabel(B, l.label), l, `${l.label} the same on B`);
        }
    }
    assert.deepEqual(byLabel(B, 'front (reference)'), byLabel(A, 'front (reference)'));
    assert.deepEqual(byLabel(B, 'pull (reference)'), byLabel(A, 'pull (reference)'));
    assert.deepEqual(shape(B), shape(A));
});

test('pulls windowLanes: the A|B toggle flips the engine lanes only; the plan watts set the power scale too', () => {
    const PL = answers();
    const w = structuredClone(PL.win1);
    w.lanes.pulB = w.lanes.pulB.map((v, j) => (j >= 30 && j < 35 ? 3 : v));
    const len = w.toS - w.fromS + 1;
    w.lanes.sigB = new Array(len).fill(null);
    w.lanes.sigB[25] = {p: 3, on: [true, false, true, null], sc: 4.5, th: 10, tm: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]};
    const A = pulls.windowLanes(w, 'A');
    const B = pulls.windowLanes(w, 'B');
    assert.deepEqual(byLabel(B, 'puller (engine)').values.slice(30, 35), [3, 3, 3, 3, 3]);
    assert.deepEqual(byLabel(A, 'puller (engine)').values.slice(30, 35), w.lanes.pulA.slice(30, 35));
    assert.equal(byLabel(B, 'change waits (engine)').values[25], 1);
    assert.equal(byLabel(B, 'new front (waiting)').values[25], 3);
    assert.deepEqual(['s1 new front in wind', 's2 old was in wind', 's3 old now in draft', 's4 new ahead of old']
        .map(l => byLabel(B, l).values[25]), [1, 0, 1, 0]);
    assert.equal(byLabel(A, 'change waits (engine)').values[25], 0);
    // The account rides along: B's score and flags where it waits, A (no account) missing.
    assert.deepEqual([byLabel(B, 'change score').values[25], byLabel(B, 'change score').dashed, byLabel(B, 'weak power').values[25]], [4.5, 10, 1]);
    assert.equal(byLabel(A, 'change score').kind, 'missing');
    for (const l of A.filter(x => x.kind === 'value' || x.label.includes('reference'))) {
        assert.deepEqual(byLabel(B, l.label), l, l.label);
    }
    // A plan of 900 W above every recorded power: the power lanes' scale reaches it, on every rider's lane.
    w.riders[1].planW = 900;
    const hi = pulls.windowLanes(w, 'A');
    for (const r of w.riders) {
        assert.equal(byLabel(hi, `#${r.pos} power W`).y.max, 900, `#${r.pos}`);
    }
    // A rider without plan watts has no dashed level.
    w.riders[0].planW = null;
    assert.equal(byLabel(pulls.windowLanes(w, 'A'), '#2 power W').dashed, undefined);
});

test('pulls windowLanes: a side that cannot be had draws no engine lanes and says why; an old engine\'s signals are missing', () => {
    const PL = answers();
    const w = PL.winNoB;
    assert.equal(w.B.run, null);
    assert.equal(w.lanes.pulB, null);
    assert.equal(pulls.sideError(w, 'B'), 'Run B: run: no run #9');
    assert.equal(pulls.sideError(w, 'A'), null);
    const A = pulls.windowLanes(w, 'A');
    const B = pulls.windowLanes(w, 'B');
    const engineLane = /engine|waiting|^s\d|^(change score|weak power|draft at front|abreast)$/;
    assert.ok(!B.some(l => engineLane.test(l.label)), shape(B).join(' '));
    // The stair keeps the ladder and the front; only A's has the puller line.
    const noPuller = l => (l.kind === 'stair' ? {...l, series: l.series.filter(x => x.name !== 'puller')} : l);
    assert.deepEqual(B, A.filter(l => !engineLane.test(l.label)).map(noPuller), 'the reference and the riders as on A');
    // A run that did not store x.sig: its signal lanes are missing, with their labels in place.
    const old = structuredClone(PL.win1);
    old.lanes.sigB = null;
    const ob = pulls.windowLanes(old, 'B');
    assert.deepEqual(shape(ob).map(x => x[1]), shape(pulls.windowLanes(old, 'A')).map(x => x[1]));
    assert.equal(byLabel(ob, 'change waits (engine)').kind, 'missing');
    assert.equal(byLabel(ob, 's1 new front in wind').kind, 'missing');
    assert.equal(byLabel(ob, 'change score').kind, 'missing');
    assert.equal(byLabel(ob, 'puller (engine)').kind, 'who');
    // A view gone from the input store: no rider lanes.
    const gone = {...structuredClone(PL.win1), riders: []};
    assert.deepEqual(pulls.windowLanes(gone, 'A').filter(l => l.kind === 'value' && l.label !== 'altitude m'), []);
});

test('pulls riderRoles: each rider of the window with his roles in words, in the window\'s road order', () => {
    const PL = answers();
    assert.deepEqual(pulls.riderRoles(PL.win1), [
        {pos: 2, text: 'the turn\'s rider'}, {pos: 3, text: 'behind on the road'}, {pos: 4, text: 'ahead on the road'},
        {pos: 1, text: 'puller A, puller B'}]);
    assert.deepEqual(pulls.riderRoles(PL.win5), [{pos: 2, text: 'the turn\'s rider, puller A, puller B'}, {pos: 3, text: 'behind on the road'}]);
    assert.deepEqual(pulls.riderRoles({riders: []}), []);
});

test('pulls: the requests and the page links of a state', () => {
    const st = {race: 'X1', view: 'X1a', a: null, b: 'v0.2.13|gaps.GAP_ON_M=2', from: null, to: null, pull: 3, side: 'B',
                filter: 'false'};
    const q1 = new URLSearchParams(pulls.pullsQuery(st).split('?')[1]);
    assert.equal(pulls.pullsQuery(st).split('?')[0], '/api/pulls');
    assert.deepEqual(Object.fromEntries(q1), {race: 'X1', view: 'X1a', b: 'v0.2.13|gaps.GAP_ON_M=2', filter: 'false'});
    assert.deepEqual(Object.fromEntries(new URLSearchParams(pulls.pullsQuery({...st, filter: 'all'}).split('?')[1])),
                     {race: 'X1', view: 'X1a', b: 'v0.2.13|gaps.GAP_ON_M=2', filter: 'all'});
    const q2 = new URLSearchParams(pulls.pullQuery(st).split('?')[1]);
    assert.equal(pulls.pullQuery(st).split('?')[0], '/api/pull');
    assert.deepEqual(Object.fromEntries(q2), {race: 'X1', view: 'X1a', b: 'v0.2.13|gaps.GAP_ON_M=2', i: '3'});
    assert.equal(pulls.pullQuery({...st, pull: null}), null);
    const meta = {elements: ['countdown', 'signals']};
    assert.deepEqual(pulls.navLinks(meta, st), [
        {name: 'start', href: '/?race=X1&view=X1a&b=v0.2.13%7Cgaps.GAP_ON_M%3D2', current: false},
        {name: 'countdown', href: '/e/countdown?race=X1&view=X1a&b=v0.2.13%7Cgaps.GAP_ON_M%3D2', current: false},
        {name: 'signals', href: '/e/signals?race=X1&view=X1a&b=v0.2.13%7Cgaps.GAP_ON_M%3D2', current: false},
        {name: 'pulls', href: '/e/pulls?race=X1&view=X1a&b=v0.2.13%7Cgaps.GAP_ON_M%3D2', current: true},
        {name: 'ladder', href: '/e/ladder?race=X1&view=X1a&b=v0.2.13%7Cgaps.GAP_ON_M%3D2', current: false}]);
});

test('pulls page: pulls.html loads its module and the style sheet, no inline script, style or handler', () => {
    const dir = path.join(ROOT, 'tools', 'analyser', 'web', 'static');
    const html = fs.readFileSync(path.join(dir, 'pulls.html'), 'utf8');
    assert.match(html, /<script type="module" src="\/static\/pages\/pulls\.js"><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\/static\/style\.css">/);
    assert.match(html, /<main><\/main>/);
    assert.equal(html.match(/<script/g).length, 1);
    for (const bad of [/<script>/, /<style/, /\son[a-z]+=/i, /style=/]) {
        assert.ok(!bad.test(html), `pulls.html holds ${bad}`);
    }
    const src = fs.readFileSync(path.join(dir, 'pages', 'pulls.js'), 'utf8');
    for (const bad of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /\.style\b/, /setAttribute\(['"]on/, /\bimport\(/, /\beval\(/]) {
        assert.ok(!bad.test(src), `pulls.js holds ${bad}`);
    }
    // Importing it in node starts nothing (the page runs only where there is a document).
    assert.equal(typeof pulls.listRows, 'function');
});


// ---------- the Ladder page (Task 10b) ----------

// A real /api/ladder answer of the made-up folder (eight pulls in order, no proposal, section or flag), made on first
// use inside a test (see answers()).
let ladderMade = null;
const ladderAnswer = () => (ladderMade ??= withStores(data.dir, s => ladderData(s, {race: 'X1'})));
const S = (kind, fromS, toS, extra = {}) => ({kind, fromS, toS, note: null, source: 'hand', ...extra});

test('ladder addSection: adds in time order, refuses an overlap, a bad range or kind; the list given stays as it was', () => {
    const list = [S('hill', 100, 160), S('chaos', 300, 360)];
    const before = copy(list);
    assert.deepEqual(ladder.addSection(list, S('downhill', 160, 200), 472),
                     {list: [S('hill', 100, 160), S('downhill', 160, 200), S('chaos', 300, 360)], i: 1});
    assert.deepEqual(list, before);
    // A section holds fromS <= s < toS: one that starts where another ends does not overlap, one second earlier does.
    assert.deepEqual(ladder.addSection(list, S('chaos', 159, 200), 472), {error: 'chaos 159-200 overlaps hill 100-160'});
    assert.deepEqual(ladder.addSection(list, S('chaos', 40, 100), 472).list.map(x => x.fromS), [40, 100, 300]);
    assert.deepEqual(ladder.addSection(list, S('chaos', 40, 101), 472), {error: 'chaos 40-101 overlaps hill 100-160'});
    assert.deepEqual(ladder.addSection(list, S('chaos', 0, 472), 472), {error: 'chaos 0-472 overlaps hill 100-160'});
    // Up to the race's end N is allowed, past it is not.
    assert.deepEqual(ladder.addSection([], S('hill', 400, 472), 472), {list: [S('hill', 400, 472)], i: 0});
    assert.deepEqual(ladder.addSection([], S('hill', 400, 473), 472), {error: 'hill 400-473 ends after the race\'s end at 472 s'});
    assert.deepEqual(ladder.addSection([], S('hill', 200, 200), 472), {error: 'hill 200-200: from must be below to'});
    assert.deepEqual(ladder.addSection([], S('hill', 210, 200), 472), {error: 'hill 210-200: from must be below to'});
    for (const [a, b] of [[-1, 20], [10.5, 20], [10, '20'], [null, 20]]) {
        assert.deepEqual(ladder.addSection([], S('hill', a, b), 472), {error: 'from and to must be whole seconds, 0 or more'}, `${a}-${b}`);
    }
    assert.deepEqual(ladder.addSection([], S('storm', 10, 20), 472), {error: 'kind must be one of chaos, hill, downhill, wrongPuller'});
    // A note left empty is none; a note is kept as typed otherwise; without note and source: none, by hand.
    assert.deepEqual(ladder.addSection([], S('hill', 10, 20, {note: ''}), 472).list, [S('hill', 10, 20)]);
    assert.deepEqual(ladder.addSection([], S('hill', 10, 20, {note: 'the wall'}), 472).list, [S('hill', 10, 20, {note: 'the wall'})]);
    assert.deepEqual(ladder.addSection([], {kind: 'wrongPuller', fromS: 10, toS: 20}, 472).list, [S('wrongPuller', 10, 20)]);
});

test('ladder acceptProposal: copies the proposal\'s kind and seconds as source proposed, refuses an overlap', () => {
    const p = {kind: 'chaos', fromS: 40, toS: 90, why: '2 out of order', pulls: [1, 2]};
    assert.deepEqual(ladder.acceptProposal([S('hill', 100, 160)], p, 472),
                     {list: [S('chaos', 40, 90, {source: 'proposed'}), S('hill', 100, 160)], i: 0});
    assert.deepEqual(ladder.acceptProposal([S('hill', 80, 160)], p, 472), {error: 'chaos 40-90 overlaps hill 80-160'});
    // A proposal accepted twice overlaps itself.
    const once = ladder.acceptProposal([], p, 472).list;
    assert.deepEqual(ladder.acceptProposal(once, p, 472), {error: 'chaos 40-90 overlaps chaos 40-90'});
});

test('ladder moveSection: new ends clamped to [0, N], kind and note kept, a moved proposal by hand, an overlap or to <= from refused', () => {
    const list = [S('hill', 100, 160, {note: 'the wall'}), S('chaos', 300, 360, {source: 'proposed'})];
    const before = copy(list);
    // Moving into its own old seconds is fine; the list stays in time order and the index follows the section.
    assert.deepEqual(ladder.moveSection(list, 0, 110, 170, 472),
                     {list: [S('hill', 110, 170, {note: 'the wall'}), S('chaos', 300, 360, {source: 'proposed'})], i: 0});
    assert.deepEqual(ladder.moveSection(list, 0, 400, 450, 472),
                     {list: [S('chaos', 300, 360, {source: 'proposed'}), S('hill', 400, 450, {note: 'the wall'})], i: 1});
    // An accepted proposal moved is the user's section ('hand'); put back on its own seconds it stays 'proposed'.
    assert.deepEqual(ladder.moveSection(list, 1, -30, 50, 472).list[0], S('chaos', 0, 50));
    assert.deepEqual(ladder.moveSection(list, 1, 400, 900, 472).list[1], S('chaos', 400, 472));
    assert.deepEqual(ladder.moveSection(list, 1, 300, 360, 472).list[1], S('chaos', 300, 360, {source: 'proposed'}));
    assert.deepEqual(ladder.moveSection(list, 0, 150, 310, 472), {error: 'hill 150-310 overlaps chaos 300-360'});
    assert.deepEqual(ladder.moveSection(list, 0, 160, 160, 472), {error: 'hill 160-160: from must be below to'});
    assert.deepEqual(ladder.moveSection(list, 0, 500, 600, 472), {error: 'hill 472-472: from must be below to'});
    assert.deepEqual(ladder.moveSection(list, 0, 10.5, 60, 472), {error: 'from and to must be whole seconds, 0 or more'});
    assert.deepEqual(ladder.moveSection(list, 5, 10, 60, 472), {error: 'no section 5'});
    assert.deepEqual(list, before);
});

test('ladder deleteSection, editSection and sectionAt', () => {
    const list = [S('hill', 100, 160), S('chaos', 300, 360, {source: 'proposed'})];
    assert.deepEqual(ladder.deleteSection(list, 0), {list: [S('chaos', 300, 360, {source: 'proposed'})]});
    assert.deepEqual(ladder.deleteSection(list, 2), {error: 'no section 2'});
    // Another kind makes an accepted proposal the user's ('hand'); a note alone keeps it 'proposed'.
    assert.deepEqual(ladder.editSection(list, 1, {kind: 'hill', note: 'steep'}),
                     {list: [S('hill', 100, 160), S('hill', 300, 360, {note: 'steep'})], i: 1});
    assert.deepEqual(ladder.editSection(list, 1, {kind: 'hill', note: ''}).list[1], S('hill', 300, 360));
    assert.deepEqual(ladder.editSection(list, 1, {kind: 'chaos', note: 'messy'}).list[1],
                     S('chaos', 300, 360, {note: 'messy', source: 'proposed'}));
    assert.deepEqual(ladder.editSection(list, 0, {kind: 'storm', note: null}), {error: 'kind must be one of chaos, hill, downhill, wrongPuller'});
    assert.equal(list.length, 2);
    assert.equal(list[1].kind, 'chaos');
    // The section a second falls in (end exclusive), -1 for none.
    assert.equal(ladder.sectionAt(list, 100), 0);
    assert.equal(ladder.sectionAt(list, 159), 0);
    assert.equal(ladder.sectionAt(list, 160), -1);
    assert.equal(ladder.sectionAt(list, 359), 1);
    assert.equal(ladder.sectionAt([], 5), -1);
});

test('ladder parseTime: whole seconds or h:mm:ss / m:ss, anything else null', () => {
    for (const [text, want] of [['90', 90], [' 12 ', 12], ['0', 0], ['1:30', 90], ['0:01:30', 90], ['1:02:03', 3723],
                                ['', null], ['  ', null], ['1:75', null], ['1:2:3', null], ['abc', null], ['-5', null],
                                ['1.5', null], ['1:', null], [null, null]]) {
        assert.equal(ladder.parseTime(text), want, JSON.stringify(text));
    }
});

test('ladder changes and saveBody: what differs from the saved list; the body Save sends', () => {
    const saved = [S('hill', 100, 160, {note: 'the wall'}), S('chaos', 300, 360, {source: 'proposed'})];
    assert.deepEqual(ladder.changes(saved, copy(saved)), {added: 0, removed: 0});
    assert.deepEqual(ladder.changes(saved, [saved[0]]), {added: 0, removed: 1});
    // A moved section is one removed and one added; a note changed is too.
    assert.deepEqual(ladder.changes(saved, [S('hill', 100, 170, {note: 'the wall'}), saved[1]]), {added: 1, removed: 1});
    assert.deepEqual(ladder.changes(saved, [S('hill', 100, 160), saved[1]]), {added: 1, removed: 1});
    // A note '' and a missing note are none, as the server reads them.
    assert.deepEqual(ladder.changes([S('hill', 1, 2)], [{kind: 'hill', fromS: 1, toS: 2, note: '', source: 'hand'}]), {added: 0, removed: 0});
    assert.equal(ladder.isSaved(saved, S('hill', 100, 160, {note: 'the wall'})), true);
    assert.equal(ladder.isSaved(saved, S('hill', 100, 160)), false);
    // The body: every section with its five keys only; aligner the ladder version when one is proposed, else null.
    assert.deepEqual(ladder.saveBody('X1', [{...saved[0], extra: 1}, saved[1]], 1),
                     {race: 'X1', aligner: 1, sections: [S('hill', 100, 160, {note: 'the wall'}), S('chaos', 300, 360, {source: 'proposed'})]});
    assert.deepEqual(ladder.saveBody('X1', [S('hill', 100, 160, {note: ''})], 1),
                     {race: 'X1', aligner: null, sections: [S('hill', 100, 160)]});
    assert.deepEqual(ladder.saveBody('X1', [], 1), {race: 'X1', aligner: null, sections: []});
    // With the list the page loaded as base (its five keys), so the server can refuse a list another tab saved since.
    assert.deepEqual(ladder.saveBody('X1', [], 1, [{...saved[0], extra: 1}]),
                     {race: 'X1', aligner: null, sections: [], base: [S('hill', 100, 160, {note: 'the wall'})]});
    assert.deepEqual(ladder.saveBody('X1', [], 1, null), {race: 'X1', aligner: null, sections: [], base: []});
});

test('ladder savedText: what a save did, and a save whose re-score failed is a save that says why', () => {
    const sections = [S('hill', 100, 160)];
    assert.equal(ladder.savedText('X1', {sections, rescored: {rescored: 4, staleViews: 0, goneViews: 0}}),
                 'Saved 1 section of race X1 to races.json; section figures re-scored for 4 stored run views.');
    assert.equal(ladder.savedText('X1', {sections: [], rescored: {rescored: 1, staleViews: 2, goneViews: 0}}),
                 'Saved 0 sections of race X1 to races.json; section figures re-scored for 1 stored run view (left alone: 2 stale, 0 gone).');
    assert.equal(ladder.savedText('X1', {sections, rescored: null}),
                 'Saved 1 section of race X1 to races.json; no run store, nothing re-scored.');
    assert.equal(ladder.savedText('X1', {sections, rescored: null, rescoreError: 'race-runs.sqlite was made by an older run store'}),
                 'Saved 1 section of race X1 to races.json; the section figures could not be re-scored: '
                 + 'race-runs.sqlite was made by an older run store — run ask.mjs rescore.');
});

test('ladder ladderLanes: proposals, confirmed, flags, the warped ladder over the reference front, stretch, grade', () => {
    const real = ladderAnswer();
    assert.equal(real.N, 472, 'the fixture');
    assert.equal(real.pulls.length, 8, 'the fixture');
    const lanes = ladder.ladderLanes(real, []);
    assert.deepEqual(shape(lanes), [['band', 'proposals'], ['band', 'confirmed'], ['band', 'flags'],
                                    ['band', 'hills (reference)'], ['value', 'altitude m'], ['who', 'ladder (due)'],
                                    ['who', 'front (reference)'], ['band', 'stretch'], ['value', 'grade %']]);
    for (const l of lanes.filter(x => x.values)) {
        assert.equal(l.values.length, 472, l.label);
    }
    assert.deepEqual(byLabel(lanes, 'ladder (due)').values, real.due);
    assert.deepEqual(byLabel(lanes, 'front (reference)').values, real.front.map(k => (Number.isInteger(k) && k > 0 ? k : 0)));
    // One stretch band per pull over its seconds (a pull's end is its last second; a band's toS is exclusive).
    assert.deepEqual(byLabel(lanes, 'stretch').sections,
                     real.pulls.map(p => ({kind: 'stretch', fromS: p.start, toS: p.end + 1, label: '×1.00'})));
    const grade = byLabel(lanes, 'grade %');
    assert.equal(grade.unit, '%');
    assert.deepEqual(grade.values, real.grade.map(g => (g === null ? null : g * 100)));
    assert.deepEqual(byLabel(lanes, 'proposals').sections, []);
    assert.deepEqual(byLabel(lanes, 'confirmed').sections, []);
    assert.deepEqual(byLabel(lanes, 'flags').sections, []);

    // A window: the per-second lanes over its seconds only, the bands in race seconds.
    const win = ladder.ladderLanes(real, [], {fromS: 100, toS: 219});
    assert.deepEqual(byLabel(win, 'ladder (due)').values, real.due.slice(100, 220));
    assert.deepEqual(byLabel(win, 'grade %').values.length, 120);
    assert.deepEqual(byLabel(win, 'stretch').sections, byLabel(lanes, 'stretch').sections);

    // Hand-made: proposals (one accepted, one dismissed), a saved and an unsaved section, a flag, misfit pulls, no grade.
    const pulls = copy(real.pulls);
    pulls[2] = {...pulls[2], stretch: 0.3, misfit: 'short'};
    pulls[3] = {...pulls[3], stretch: null, misfit: 'back'};
    const d = {...real, pulls, grade: null,
               proposals: [{kind: 'chaos', fromS: 60, toS: 119, why: '1 out of order, 1 short', pulls: [2, 3]},
                           {kind: 'hill', fromS: 200, toS: 239, why: '1 short', pulls: [7]},
                           {kind: 'wrongPuller', fromS: 300, toS: 340, why: '#2 in front, #3 due', pulls: [9]}],
               confirmed: [S('hill', 400, 450, {note: 'the wall'})],
               flags: [{kind: 'chaos', fromS: 0, toS: 30, note: 'chaosUntilS', source: 'flag'}]};
    const edits = [S('chaos', 60, 119, {source: 'proposed'}), S('hill', 400, 450, {note: 'the wall'})];
    const h = ladder.ladderLanes(d, edits, {picked: {type: 'section', i: 0}, dismissed: new Set([2])});
    assert.deepEqual(byLabel(h, 'proposals').sections, [{kind: 'chaos', fromS: 60, toS: 119, label: 'chaos ✓'},
                                                        {kind: 'hill', fromS: 200, toS: 239, label: 'hill'}]);
    assert.deepEqual(byLabel(h, 'confirmed').sections, [{kind: 'chaos', fromS: 60, toS: 119, label: '▸ chaos (unsaved)'},
                                                        {kind: 'hill', fromS: 400, toS: 450, label: 'hill: the wall'}]);
    assert.deepEqual(byLabel(h, 'flags').sections, [{kind: 'chaos', fromS: 0, toS: 30, label: 'chaos', muted: true}]);
    const st = byLabel(h, 'stretch').sections;
    assert.deepEqual(st[2], {kind: 'misfit', fromS: 60, toS: 90, label: '×0.30 short'});
    assert.deepEqual(st[3], {kind: 'misfit', fromS: 90, toS: 120, label: 'no plan, back'});
    assert.deepEqual(st[4], {kind: 'stretch', fromS: 120, toS: 150, label: '×1.00'});
    // No counted view: the grade lane is there, empty (it is no run's field, so never `not in this run`).
    assert.deepEqual(byLabel(h, 'grade %'), {kind: 'value', label: 'grade %', unit: '%', values: new Array(472).fill(null)});
    const hp = ladder.ladderLanes(d, edits, {picked: {type: 'proposal', i: 1}});
    assert.deepEqual(byLabel(hp, 'proposals').sections.map(s => s.label), ['chaos ✓', '▸ hill', 'wrongPuller']);
    assert.deepEqual(byLabel(hp, 'confirmed').sections.map(s => s.label), ['chaos (unsaved)', 'hill: the wall']);
});

test('ladder proposalRows: each proposal with its state: accepted, overlaps a section, dismissed or open', () => {
    const d = {...ladderAnswer(),
               proposals: [{kind: 'chaos', fromS: 60, toS: 119, why: 'w1', pulls: [2, 3]},
                           {kind: 'hill', fromS: 200, toS: 239, why: 'w2', pulls: [7]},
                           {kind: 'wrongPuller', fromS: 300, toS: 340, why: 'w3', pulls: [9]},
                           {kind: 'downhill', fromS: 400, toS: 420, why: 'w4', pulls: []}]};
    const edits = [S('chaos', 60, 119, {source: 'proposed'}), S('hill', 220, 260)];
    assert.deepEqual(ladder.proposalRows(d, edits, new Set([2])), [
        {i: 0, kind: 'chaos', fromS: 60, toS: 119, why: 'w1', state: 'accepted'},
        {i: 1, kind: 'hill', fromS: 200, toS: 239, why: 'w2', state: 'overlaps'},
        {i: 2, kind: 'wrongPuller', fromS: 300, toS: 340, why: 'w3', state: 'dismissed'},
        {i: 3, kind: 'downhill', fromS: 400, toS: 420, why: 'w4', state: 'open'}]);
    assert.deepEqual(ladder.proposalRows(ladderAnswer(), []), []);
    // A section by hand over the same seconds is not the proposal accepted.
    assert.equal(ladder.proposalRows(d, [S('chaos', 60, 119)])[0].state, 'overlaps');
    assert.deepEqual(ladder.ladderLanes(d, [S('chaos', 60, 119)]).find(l => l.label === 'proposals').sections[0].label, 'chaos');
});

test('ladder: its request and the page links of a state', () => {
    assert.equal(ladder.ladderQuery({race: 'X1'}), '/api/ladder?race=X1');
    assert.equal(ladder.ladderQuery({race: 'a b'}), '/api/ladder?race=a+b');
    const st = {race: 'X1', view: 'X1a', a: null, b: '#2', from: 10, to: 300, pull: 3, side: 'B', filter: 'false'};
    assert.deepEqual(ladder.navLinks({elements: ['countdown']}, st), [
        {name: 'start', href: '/?race=X1&view=X1a&b=%232', current: false},
        {name: 'countdown', href: '/e/countdown?race=X1&view=X1a&b=%232', current: false},
        {name: 'pulls', href: '/e/pulls?race=X1&view=X1a&b=%232', current: false},
        {name: 'ladder', href: '/e/ladder?race=X1&view=X1a&b=%232', current: true}]);
});

test('ladder page: ladder.html loads its module and the style sheet, no inline script, style or handler', () => {
    const dir = path.join(ROOT, 'tools', 'analyser', 'web', 'static');
    const html = fs.readFileSync(path.join(dir, 'ladder.html'), 'utf8');
    assert.match(html, /<script type="module" src="\/static\/pages\/ladder\.js"><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\/static\/style\.css">/);
    assert.match(html, /<main><\/main>/);
    assert.equal(html.match(/<script/g).length, 1);
    for (const bad of [/<script>/, /<style/, /\son[a-z]+=/i, /style=/]) {
        assert.ok(!bad.test(html), `ladder.html holds ${bad}`);
    }
    const src = fs.readFileSync(path.join(dir, 'pages', 'ladder.js'), 'utf8');
    for (const bad of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /\.style\b/, /setAttribute\(['"]on/, /\bimport\(/, /\beval\(/]) {
        assert.ok(!bad.test(src), `ladder.js holds ${bad}`);
    }
    assert.equal(typeof ladder.ladderLanes, 'function');
});
