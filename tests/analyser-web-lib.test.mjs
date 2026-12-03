// Run with: node --test tests/analyser-web-lib.test.mjs
// The analyser pages' shared browser library (tools/analyser/web/static/lib/): the pure time module (zoom windows,
// ticks, h:mm:ss, the page state in the URL, the A/B marker row), the pure helpers of page.js (the shared y scales and
// the element query), that chart.js and page.js import in node (they touch the DOM only inside functions), and that
// the static HTML holds no inline script, style or handler (the pages are served with default-src 'self').
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ZOOMS, hms, markerRuns, readState, tickStep, writeState, zoomWindow} from '../tools/analyser/web/static/lib/time.js';
import {stairPath, laneText as stairText} from '../tools/analyser/web/static/lib/chart.js';
import {stairLane} from '../tools/analyser/web/static/lib/lanes.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATIC = path.join(ROOT, 'tools', 'analyser', 'web', 'static');


test('time: the zoom steps are 2, 5, 10, 20 min and the whole race', () => {
    assert.deepEqual(ZOOMS, [120, 300, 600, 1200, null]);
});

test('time: zoomWindow keeps the span around the centre and clamps at both ends', () => {
    // In the middle: the span around the centre, span seconds long (both ends included).
    assert.deepEqual(zoomWindow({N: 3600, centerS: 1800, spanS: 120}), {fromS: 1740, toS: 1859});
    // At the start: shifted to 0, the span kept.
    assert.deepEqual(zoomWindow({N: 3600, centerS: 10, spanS: 120}), {fromS: 0, toS: 119});
    assert.deepEqual(zoomWindow({N: 3600, centerS: -50, spanS: 300}), {fromS: 0, toS: 299});
    // At the end: shifted to end at N-1, the span kept.
    assert.deepEqual(zoomWindow({N: 3600, centerS: 3590, spanS: 120}), {fromS: 3480, toS: 3599});
    assert.deepEqual(zoomWindow({N: 3600, centerS: 9999, spanS: 600}), {fromS: 3000, toS: 3599});
    // A span the race does not fit, and null: the whole race.
    assert.deepEqual(zoomWindow({N: 100, centerS: 50, spanS: 120}), {fromS: 0, toS: 99});
    assert.deepEqual(zoomWindow({N: 3600, centerS: 1800, spanS: null}), {fromS: 0, toS: 3599});
    // Every window of every step stays in [0, N-1] and keeps its span when it fits.
    for (const spanS of ZOOMS) {
        for (const centerS of [-10, 0, 1, 59, 60, 1234, 3539, 3599, 3600, 5000]) {
            const w = zoomWindow({N: 3600, centerS, spanS});
            assert.ok(w.fromS >= 0 && w.toS <= 3599 && w.fromS <= w.toS, `${spanS} ${centerS}`);
            assert.equal(w.toS - w.fromS + 1, spanS ?? 3600, `${spanS} ${centerS}`);
            assert.ok(Number.isInteger(w.fromS) && Number.isInteger(w.toS));
        }
    }
});

test('time: tickStep gives at most about eight ticks, never under 10 s', () => {
    assert.equal(tickStep(60), 10);
    assert.equal(tickStep(120), 15);
    assert.equal(tickStep(600), 120);
    assert.equal(tickStep(3600), 600);
    assert.equal(tickStep(5 * 3600), 3600);
    assert.equal(tickStep(30 * 3600), 3600);
    for (const span of [10, 120, 300, 600, 1200, 3600, 7200]) {
        const step = tickStep(span);
        assert.ok(step >= 10 && (span / step <= 8 || step === 3600), `${span}: ${step}`);
    }
});

test('time: hms is h:mm:ss', () => {
    assert.equal(hms(3725), '1:02:05');
    assert.equal(hms(0), '0:00:00');
    assert.equal(hms(65), '0:01:05');
    assert.equal(hms(59.9), '0:00:59');
    assert.equal(hms(36000), '10:00:00');
});

test('time: writeState and readState round-trip; absent and bad values read as the defaults', () => {
    const full = {race: 'X1', view: 'X1b#2', a: 'v0.2.13', b: '#7', from: 120, to: 719, pull: 3, side: 'B', filter: 'false'};
    const search = writeState(full);
    assert.equal(search[0], '?');
    assert.deepEqual(readState(search), full);
    assert.deepEqual(readState(search.slice(1)), full, 'without the ?');
    // A run spec with | and = (an identity) survives.
    const odd = {...full, b: 'v0.2.13|gaps.GAP_ON_M=2', from: 0, to: 0, pull: 0};
    assert.deepEqual(readState(writeState(odd)), odd);
    const empty = {race: null, view: null, a: null, b: null, from: null, to: null, pull: null, side: 'A', filter: 'all'};
    assert.deepEqual(readState(''), empty);
    assert.equal(writeState(empty), '');
    assert.deepEqual(readState(writeState(empty)), empty);
    // Side A and filter all are the defaults and are left out of the URL.
    assert.equal(writeState({...empty, race: 'X1'}), '?race=X1');
    assert.equal(writeState({...empty, filter: 'false'}), '?filter=false');
    assert.deepEqual(readState('?filter=false'), {...empty, filter: 'false'});
    // Numbers that are not whole seconds from 0, a side other than A or B and a filter other than all or false read
    // as absent.
    assert.deepEqual(readState('?from=-1&to=1.5&pull=x&side=C&filter=true'), empty);
    assert.deepEqual(readState('?race=&view='), empty, 'an empty value is absent');
});

test('time: markerRuns maps the differ stretches onto the row, in time order, clipped to the window', () => {
    // 1 px per second; differ comes sorted by length, toS inclusive.
    const differ = [{fromS: 500, toS: 599, km: 1, lengthS: 100}, {fromS: 100, toS: 109, km: 0.5, lengthS: 10},
                    {fromS: 300, toS: 300, km: 0.7, lengthS: 1}];
    assert.deepEqual(markerRuns(differ, {fromS: 0, toS: 999, width: 1000}),
                     [{x: 100, w: 10, fromS: 100}, {x: 300, w: 1, fromS: 300}, {x: 500, w: 100, fromS: 500}]);
    // Outside the window: dropped; across its edge: clipped, fromS kept as the stretch's own.
    assert.deepEqual(markerRuns(differ, {fromS: 200, toS: 549, width: 350}),
                     [{x: 100, w: 1, fromS: 300}, {x: 300, w: 50, fromS: 500}]);
    assert.deepEqual(markerRuns(differ, {fromS: 0, toS: 99, width: 100}), []);
    assert.deepEqual(markerRuns([], {fromS: 0, toS: 999, width: 1000}), []);
});

test('time: markerRuns merges stretches closer than one pixel and draws each at least one pixel wide', () => {
    // 0.1 px per second: stretches 5 s apart (0.5 px) merge, 20 s apart (2 px) do not.
    const differ = [{fromS: 1000, toS: 1000}, {fromS: 1006, toS: 1006}, {fromS: 1030, toS: 1039}, {fromS: 3000, toS: 3001}];
    const runs = markerRuns(differ, {fromS: 0, toS: 9999, width: 1000});
    assert.equal(runs.length, 3);
    assert.deepEqual(runs.map(r => r.fromS), [1000, 1030, 3000]);
    assert.ok(Math.abs(runs[0].x - 100) < 1e-9);
    assert.ok(Math.abs(runs[0].w - 1) < 1e-9, 'the merged pair is at least 1 px and covers both');
    assert.ok(Math.abs(runs[1].x - 103) < 1e-9 && Math.abs(runs[1].w - 1) < 1e-9);
    for (const r of runs) {
        assert.ok(r.w >= 1);
    }
    // A long merge: three stretches each under a pixel apart become one run from the first to the last.
    const chain = markerRuns([{fromS: 20, toS: 29}, {fromS: 0, toS: 9}, {fromS: 10, toS: 19}], {fromS: 0, toS: 99, width: 10});
    assert.equal(chain.length, 1);
    assert.equal(chain[0].fromS, 0);
    assert.ok(Math.abs(chain[0].x) < 1e-9 && Math.abs(chain[0].w - 3) < 1e-9);
});


// page.js and chart.js: importable in node (the DOM only inside their functions), with page.js's pure helpers.
const page = await import('../tools/analyser/web/static/lib/page.js');
const chart = await import('../tools/analyser/web/static/lib/chart.js');

test('lib: chart.js and page.js import in node and export what the pages use', () => {
    for (const name of ['drawLanes', 'drawAxis', 'drawMarkerRow', 'extent', 'posClass', 'valueAt', 'laneText']) {
        assert.equal(typeof chart[name], 'function', name);
    }
    for (const name of ['startPage', 'api', 'withSharedY', 'elementQuery', 'sectionsLane', 'runOptions', 'viewLabel', 'runName']) {
        assert.equal(typeof page[name], 'function', name);
    }
    // Position colours p1..p8 over and over.
    assert.deepEqual([1, 2, 8, 9, 16, 17].map(chart.posClass), ['p1', 'p2', 'p8', 'p1', 'p8', 'p1']);
});

test('lib: extent over lists and extra numbers, skipping null and non-finite values', () => {
    assert.deepEqual(chart.extent([[3, null, 1], [7, NaN]]), {min: 1, max: 7});
    assert.deepEqual(chart.extent([[5]], [9, undefined]), {min: 5, max: 9});
    assert.equal(chart.extent([[null], []]), null);
    assert.equal(chart.extent([null]), null);
});

test('lib: valueAt and laneText give each lane kind\'s readout at a race second', () => {
    const fromS = 100;
    const who = {kind: 'who', label: 'front', values: [3, 3, 0, null, 12]};
    assert.equal(chart.valueAt(who, 100, fromS), 3);
    assert.equal(chart.laneText(who, 101, fromS), '#3');
    assert.equal(chart.laneText(who, 104, fromS), '#12');
    assert.equal(chart.laneText(who, 102, fromS), '–', '0 is empty');
    assert.equal(chart.laneText(who, 103, fromS), '–', 'null is empty');
    assert.equal(chart.valueAt(who, 99, fromS), null, 'before the window');
    assert.equal(chart.laneText(who, 105, fromS), '–', 'after the window');
    const value = {kind: 'value', label: 'power', values: [250, 251.26, null, 0, 1234.6], unit: 'W'};
    assert.equal(chart.laneText(value, 100, fromS), '250 W');
    assert.equal(chart.laneText(value, 101, fromS), '251 W', 'over 100: whole');
    assert.equal(chart.laneText(value, 102, fromS), '–');
    assert.equal(chart.laneText(value, 103, fromS), '0 W', '0 is a value');
    assert.equal(chart.laneText(value, 104, fromS), '1235 W');
    assert.equal(chart.laneText({kind: 'value', label: 'g', values: [1.26, -0.04]}, 100, fromS), '1.3');
    assert.equal(chart.laneText({kind: 'value', label: 'g', values: [1.26, -0.04]}, 101, fromS), '0', 'rounded to 1 decimal');
    const flag = {kind: 'flag', label: 'chaos', values: [0, 1, true, null]};
    assert.deepEqual([100, 101, 102, 103, 104].map(s => chart.laneText(flag, s, fromS)), ['off', 'on', 'on', 'off', 'off']);
    const band = {kind: 'band', label: 'sections', sections: [{kind: 'chaos', fromS: 0, toS: 60, label: 'chaos', muted: true},
                                                              {kind: 'hill', fromS: 50, toS: 120, label: 'hill: the wall'},
                                                              {kind: 'downhill', fromS: 120, toS: 130}]};
    assert.equal(chart.laneText(band, 10, fromS), 'chaos (flags)', 'a band reads the same at any second of the race');
    assert.equal(chart.laneText(band, 55, fromS), 'chaos (flags), hill: the wall');
    assert.equal(chart.laneText(band, 60, fromS), 'hill: the wall', 'toS is exclusive');
    assert.equal(chart.laneText(band, 120, fromS), 'downhill', 'the kind without a label');
    assert.equal(chart.laneText(band, 130, fromS), '–');
    assert.deepEqual(chart.valueAt(band, 55, fromS).map(x => x.kind), ['chaos', 'hill']);
    assert.equal(chart.laneText({kind: 'missing', label: 'x.sig'}, 100, fromS), 'not in this run');
    assert.equal(chart.valueAt({kind: 'missing', label: 'x.sig'}, 100, fromS), null);
});

test('lib: withSharedY gives each value lane one scale over both sides, so a flip never rescales', () => {
    const A = [{kind: 'who', label: 'front', values: [1, 2]},
               {kind: 'value', label: 'toMy', values: [1, 4, null]},
               {kind: 'value', label: 'power', values: [200, 300], dashed: 350},
               {kind: 'value', label: 'fixed', values: [5], y: {min: 0, max: 10}},
               {kind: 'value', label: 'only B', values: [null]}];
    const B = [{kind: 'who', label: 'front', values: [1, 1]},
               {kind: 'value', label: 'toMy', values: [0, 2, 3]},
               {kind: 'value', label: 'power', values: [100, 250]},
               {kind: 'value', label: 'fixed', values: [50]},
               {kind: 'missing', label: 'only B'}];
    const out = page.withSharedY({A, B});
    assert.deepEqual(out.A[1].y, {min: 0, max: 4});
    assert.deepEqual(out.B[1].y, {min: 0, max: 4}, 'the same scale on both sides');
    assert.deepEqual(out.A[2].y, {min: 100, max: 350}, 'the dashed level is on the scale');
    assert.deepEqual(out.B[2].y, {min: 100, max: 350});
    assert.deepEqual(out.A[3].y, {min: 0, max: 10}, 'a lane\'s own y is kept');
    assert.equal(out.A[4].y, undefined, 'no numbers on either side: no scale');
    assert.equal(out.B[4].kind, 'missing');
    assert.equal(out.A[0], A[0], 'other lanes as they are');
    assert.equal(A[1].y, undefined, 'the inputs are not changed');
    // One side missing (its run has an error): the other side's own extent.
    const one = page.withSharedY({A, B: null});
    assert.equal(one.B, null);
    assert.deepEqual(one.A[1].y, {min: 1, max: 4});
});

test('lib: elementQuery names the element, state and window; no runs on a page without runs', () => {
    const state = {race: 'X1', view: 'X1b', a: null, b: '#2', from: 60, to: 179, pull: 4, side: 'B'};
    const url = new URL(page.elementQuery('countdown', state), 'http://127.0.0.1');
    assert.equal(url.pathname, '/api/element');
    assert.deepEqual(Object.fromEntries(url.searchParams),
                     {element: 'countdown', race: 'X1', view: 'X1b', b: '#2', from: '60', to: '179'});
    const whole = new URL(page.elementQuery('gap', {...state, from: null, to: null, view: null}), 'http://127.0.0.1');
    assert.deepEqual(Object.fromEntries(whole.searchParams), {element: 'gap', race: 'X1', b: '#2'});
    const rider = new URL(page.elementQuery('rider', {...state, a: 'v0.2.13'}, {runs: false}), 'http://127.0.0.1');
    assert.deepEqual(Object.fromEntries(rider.searchParams), {element: 'rider', race: 'X1', view: 'X1b', from: '60', to: '179'});
    // An identity with | and = is sent intact.
    const odd = new URL(page.elementQuery('line', {...state, a: 'v0.2.13|gaps.GAP_ON_M=2'}), 'http://127.0.0.1');
    assert.equal(odd.searchParams.get('a'), 'v0.2.13|gaps.GAP_ON_M=2');
});

test('lib: the sections lane is a band of the confirmed sections over the flags\' sections, these greyed', () => {
    const lane = page.sectionsLane({confirmed: [{kind: 'hill', fromS: 200, toS: 260, source: 'hand', note: 'the wall'},
                                                {kind: 'chaos', fromS: 400, toS: 420, source: 'proposed'}],
                                    flags: [{kind: 'chaos', fromS: 0, toS: 60, note: 'chaosUntilS', source: 'flag'}]});
    assert.equal(lane.kind, 'band');
    assert.equal(lane.label, 'sections');
    assert.deepEqual(lane.sections, [{kind: 'chaos', fromS: 0, toS: 60, label: 'chaos', muted: true},
                                     {kind: 'hill', fromS: 200, toS: 260, label: 'hill: the wall'},
                                     {kind: 'chaos', fromS: 400, toS: 420, label: 'chaos'}]);
    assert.deepEqual(page.sectionsLane({confirmed: [], flags: []}).sections, []);
});

test('lib: the run choices are the defaults, every run, then a spec of another name; views and run names', () => {
    const meta = {defaults: {a: 'v0.2.13', b: 'next'},
                  runs: [{id: 1, identity: 'v0.2.13', label: '#1 v0.2.13', stale: false},
                         {id: 2, identity: 'v0.2.13|gaps.GAP_ON_M=2', label: '#2 v0.2.13|gaps.GAP_ON_M=2', stale: true}]};
    assert.deepEqual(page.runOptions(meta, null).map(o => o.value), ['v0.2.13', 'next', '#1', '#2']);
    assert.equal(page.runOptions(meta, null)[3].label, '#2 v0.2.13|gaps.GAP_ON_M=2 · old runner');
    assert.deepEqual(page.runOptions(meta, 'tuned-1').map(o => o.value), ['v0.2.13', 'next', '#1', '#2', 'tuned-1']);
    assert.deepEqual(page.runOptions(meta, '#2').map(o => o.value), ['v0.2.13', 'next', '#1', '#2'], 'no double');
    assert.equal(page.viewLabel({id: 'X1', pos: 2, made: false, counted: true, chaosOnly: false, excluded: false}), 'X1 · #2');
    assert.equal(page.viewLabel({id: 'X1b#3', pos: 3, made: true, counted: false, chaosOnly: true, excluded: true}),
                 'X1b#3 · #3 · not counted · made-up · chaos only · excluded');
    assert.equal(page.runName(meta, {run: {id: 2, identity: 'x'}}), '#2 v0.2.13|gaps.GAP_ON_M=2');
    assert.equal(page.runName(meta, {run: {id: 9, identity: 'v9'}}), '#9 v9');
    assert.equal(page.runName(meta, {run: null, error: 'no run'}), 'missing');
});

test('lib: the static HTML holds no inline script, style or handler, and element.html loads its entry module', () => {
    const files = fs.readdirSync(STATIC).filter(f => f.endsWith('.html'));
    assert.ok(files.includes('element.html'));
    for (const f of files) {
        const text = fs.readFileSync(path.join(STATIC, f), 'utf8');
        for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
            assert.match(m[1], /\bsrc="\/static\/[^"]+\.js"/, `${f}: a script without src`);
            assert.equal(m[2].trim(), '', `${f}: an inline script`);
        }
        assert.ok(!/<style\b/i.test(text), `${f}: a <style>`);
        assert.ok(!/\sstyle\s*=/i.test(text), `${f}: a style attribute`);
        assert.ok(!/\son[a-z]+\s*=/i.test(text), `${f}: an inline handler`);
        assert.ok(!/(?:src|href)="(?:https?:)?\/\//i.test(text), `${f}: a request to another origin`);
    }
    const element = fs.readFileSync(path.join(STATIC, 'element.html'), 'utf8');
    assert.match(element, /<script type="module" src="\/static\/lib\/element\.js"><\/script>/);
    assert.match(element, /<link rel="stylesheet" href="\/static\/style\.css">/);
    assert.match(element, /<main><\/main>/);
});

test('lib: the browser modules set no style attribute and load nothing from another origin', () => {
    const dir = path.join(STATIC, 'lib');
    for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
        const text = fs.readFileSync(path.join(dir, f), 'utf8');
        assert.ok(!/setAttribute\(\s*'style'/.test(text) && !/\.innerHTML\b/.test(text), `${f}: style attribute or innerHTML`);
        assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(text), `${f}: an outside URL`);
    }
});


// ---- The start page (static/pages/start.js): its pure helpers.
const START = await import('../tools/analyser/web/static/pages/start.js').catch(e => ({failed: e}));
const startMod = () => {
    assert.ok(!START.failed, `pages/start.js: ${START.failed?.message}`);
    return START;
};

const figs = o => ({pullerFlat: null, pullerRest: null, stalls: null, lostS: null, cdJumps: null, cdVsRef: null, dispHill: null,
                    finishStartS: null, 'gapAll.full': null, 'dropLag.med': null, ...o});
const kindSide = o => ({pullerFlat: null, pullerRest: null, turns: 0, stalls: 0, cdJumps: 0, okFlat: 0, nFlat: 0, okRest: 0, nRest: 0, ...o});
const totalsOf = (views, a, b) => ({views, A: a && figs(a), B: b && figs(b), kinds: Object.fromEntries(
    ['plain', 'chaos', 'hill', 'downhill', 'wrongPuller'].map(k => [k, {views: k === 'plain' ? views : 0,
        A: a && kindSide(k === 'plain' ? {pullerFlat: a.pullerFlat, stalls: a.stalls} : {}),
        B: b && kindSide(k === 'plain' ? {pullerFlat: b.pullerFlat, stalls: b.stalls} : {})}]))});
const row = (view, race, tuned, a, b, state, extra = {}) => ({view, race, tuned, chaosOnly: false, gone: false, inTotals: true,
                                                           A: figs(a), B: figs(b), state, ...extra});
// A start answer shaped as /api/start sends it (made-up race and view names).
const startAnswer = () => ({
    A: {id: 1, identity: 'v1'}, B: {id: 2, identity: 'v1|gaps.X=2'},
    figures: {
        rows: [row('R1a', 'R1', true, {pullerFlat: 80, stalls: 3, lostS: 12.5}, {pullerFlat: 85.5, stalls: 2, lostS: 9}, {A: 'current', B: 'current'}),
               row('R2a', 'R2', false, {pullerFlat: 70, stalls: 5}, {pullerFlat: 70, stalls: 5}, {A: 'current', B: 'stale'}),
               row('R2b', 'R2', false, {stalls: 1}, {stalls: null}, {A: 'gone', B: null}, {gone: true, inTotals: false})],
        totals: {tuned: totalsOf(1, {pullerFlat: 80, stalls: 3}, {pullerFlat: 85.5, stalls: 2}),
                 held: totalsOf(0, {pullerFlat: null, stalls: 0}, {pullerFlat: null, stalls: 0})},
    },
    viewChecks: [{race: 'R1', checks: [
        {made: 'R1a#2', own: 'R1b', state: {made: 'current', own: 'current'}, seconds: 600,
         equal: {pul: 99.5, toMy: 98, line: 100, gap: 97.25, grp: 100}, toMyMedAbs: 0, toMyDiff: {n: 12, med: 2, p90: 5}},
        {made: 'R1b#1', own: 'R1a', error: 'run #2 has no output for R1b#1: run it with --views all'}]}],
    races: [{key: 'R1', train: true, flags: {unjudgedS: [[100, 220]], chaosUntilS: 90, wrongPlanUntilS: null}},
            {key: 'R2', train: false, flags: {unjudgedS: [], chaosUntilS: null, wrongPlanUntilS: null}}],
});
const cellOf = (r, key) => r.cells.find(c => c.key === key);

test('start page: the figure columns have readable English headings, one per figure of the figures table', () => {
    const {FIGURE_COLUMNS} = startMod();
    assert.deepEqual(FIGURE_COLUMNS.map(c => c.key), ['pullerFlat', 'pullerRest', 'stalls', 'changes.wrong', 'changes.ways.fallback.wrong',
                                                      'lostS', 'cdJumps', 'cdVsRef', 'dispHill', 'finishStartS', 'gapAll.full', 'dropLag.med']);
    assert.deepEqual(FIGURE_COLUMNS.map(c => c.label), ['puller right flat %', 'on climbs %', 'stalls', 'wrong changes', 'wrong by fallback',
        'lost s', 'countdown jumps', 'countdown vs ref', 'silent s on climbs', 'finish start', 'gap warning s', 'drop warning s (median)']);
});

test('start page: figureRows lays the tuned races, their total and kinds, then the held-back ones, A beside B', () => {
    const {figureRows} = startMod();
    const rows = figureRows(startAnswer());
    assert.deepEqual(rows.map(r => [r.group, r.type, r.view]), [
        ['tuned', 'view', 'R1a'], ['tuned', 'total', 'all views'],
        ['tuned', 'kind', 'plain'], ['tuned', 'kind', 'chaos'], ['tuned', 'kind', 'hill'], ['tuned', 'kind', 'downhill'], ['tuned', 'kind', 'wrongPuller'],
        ['held', 'view', 'R2a'], ['held', 'view', 'R2b'], ['held', 'total', 'all views'],
        ['held', 'kind', 'plain'], ['held', 'kind', 'chaos'], ['held', 'kind', 'hill'], ['held', 'kind', 'downhill'], ['held', 'kind', 'wrongPuller']]);
    const r1 = rows[0];
    assert.equal(r1.race, 'R1');
    assert.equal(r1.cells.length, 12);
    assert.deepEqual([cellOf(r1, 'pullerFlat').A, cellOf(r1, 'pullerFlat').B], ['80', '85.5']);
    assert.deepEqual([cellOf(r1, 'lostS').A, cellOf(r1, 'lostS').B], ['12.5', '9']);
    assert.equal(cellOf(r1, 'pullerFlat').differs, true);
    assert.equal(cellOf(rows[7], 'pullerFlat').differs, false);
    // A figure a run does not have is a dash, not a blank.
    assert.equal(cellOf(r1, 'cdVsRef').A, '–');
});

test('start page: a stale side is marked on its cells and a gone row is flagged and greyed', () => {
    const {figureRows} = startMod();
    const rows = figureRows(startAnswer());
    const current = rows.find(r => r.view === 'R1a');
    assert.deepEqual([current.markA, current.markB, current.muted], ['', '', false]);
    const stale = rows.find(r => r.view === 'R2a');
    assert.equal(stale.markA, '');
    assert.equal(stale.markB, 'stale');
    assert.equal(stale.muted, false);
    assert.match(stale.title, /B: figures made on other inputs/);
    const gone = rows.find(r => r.view === 'R2b');
    assert.equal(gone.markA, 'gone');
    assert.equal(gone.gone, true);
    assert.equal(gone.muted, true);
    assert.match(gone.title, /no longer a view of its race/);
});

test('start page: the totals rows of tuned and held are there, with the pooled figures and the views counted', () => {
    const {figureRows} = startMod();
    const rows = figureRows(startAnswer());
    const tuned = rows.find(r => r.group === 'tuned' && r.type === 'total');
    assert.equal(tuned.race, null);
    assert.equal(tuned.views, 1);
    assert.deepEqual([cellOf(tuned, 'pullerFlat').A, cellOf(tuned, 'pullerFlat').B, cellOf(tuned, 'stalls').A, cellOf(tuned, 'stalls').B],
                     ['80', '85.5', '3', '2']);
    const held = rows.find(r => r.group === 'held' && r.type === 'total');
    assert.equal(held.views, 0);
    assert.equal(cellOf(held, 'stalls').A, '0');
    // A kind row has its own pooled figures; those a kind does not have are blank.
    const plain = rows.find(r => r.group === 'tuned' && r.view === 'plain');
    assert.equal(plain.views, 1);
    assert.equal(cellOf(plain, 'pullerFlat').B, '85.5');
    assert.equal(cellOf(plain, 'lostS').A, '');
    assert.equal(cellOf(plain, 'gapAll.full').B, '');
});

test('start page: a missing run leaves its cells and totals empty, and no figures at all gives no rows', () => {
    const {figureRows} = startMod();
    const s = startAnswer();
    s.B = {error: 'run: no run #99'};
    for (const r of s.figures.rows) {
        r.B = figs({});
        r.state.B = null;
    }
    s.figures.totals.tuned.B = null;
    s.figures.totals.held.B = null;
    for (const t of Object.values(s.figures.totals)) {
        for (const k of Object.values(t.kinds)) {
            k.B = null;
        }
    }
    const rows = figureRows(s);
    assert.ok(rows.length > 0);
    for (const r of rows) {
        assert.ok(r.cells.every(c => c.B === ''), `${r.group} ${r.view}: B cells`);
        assert.equal(r.markB, '');
    }
    assert.equal(cellOf(rows[0], 'pullerFlat').A, '80');
    assert.equal(cellOf(rows[0], 'pullerFlat').differs, false);
    const none = startAnswer();
    none.figures = null;
    none.A = {error: 'no run #1'};
    none.B = {error: 'no run #2'};
    assert.deepEqual(figureRows(none), []);
});

test('start page: checkRows gives the made-up view check per pair, an error in words, a stale state marked', () => {
    const {checkRows} = startMod();
    const rows = checkRows(startAnswer());
    assert.equal(rows.length, 2);
    const ok = rows[0];
    assert.deepEqual([ok.race, ok.made, ok.own, ok.error, ok.mark], ['R1', 'R1a#2', 'R1b', null, '']);
    assert.deepEqual(ok.cells.map(c => [c.key, c.text]), [['seconds', '600'], ['pul', '99.5 %'], ['toMy', '98 %'], ['line', '100 %'],
        ['gap', '97.25 %'], ['grp', '100 %'], ['toMyMedAbs', '0'], ['toMyDiff', '12 s differ: median 2, 90th percentile 5']]);
    const bad = rows[1];
    assert.deepEqual([bad.race, bad.made, bad.own], ['R1', 'R1b#1', 'R1a']);
    assert.equal(bad.error, 'run #2 has no output for R1b#1: run it with --views all');
    assert.equal(bad.cells, null);
    // A check on a stale output says so.
    const s = startAnswer();
    s.viewChecks[0].checks[0].state.own = 'stale';
    assert.equal(checkRows(s)[0].mark, 'stale');
    // No checks, or no start answer: nothing.
    assert.deepEqual(checkRows({viewChecks: []}), []);
    assert.deepEqual(checkRows(null), []);
});

test('start page: raceRows, runRows and the links keep the chosen runs and race in the URL', () => {
    const {raceRows, runRows, pageLinks} = startMod();
    const meta = {races: [{key: 'R1', N: 3725, train: true, sections: 3, views: [
                              {id: 'R1a', pos: 1, made: false, counted: true, chaosOnly: false, excluded: false, covS: 3725},
                              {id: 'R1b', pos: 2, made: false, counted: true, chaosOnly: true, excluded: false, covS: 3000},
                              {id: 'R1a#2', pos: 2, made: true, counted: false, chaosOnly: false, excluded: false, covS: 3000},
                              {id: 'R1c', pos: 3, made: false, counted: false, chaosOnly: false, excluded: true, covS: 100}]},
                          {key: 'R2', N: 1000, train: false, sections: 0, views: []}],
                  runs: [{id: 1, identity: 'v1', label: '#1 v1', note: 'baseline', stale: false, changes: []},
                         {id: 2, identity: 'v1|gaps.X=2|mode.signals=off', label: '#2 v1|gaps.X=2|mode.signals=off', note: null, stale: true,
                          changes: ['gaps.X=2', 'mode.signals=off']}],
                  defaults: {a: 'v1', b: 'next'}, elements: ['countdown', 'puller']};
    const races = raceRows(meta, startAnswer());
    assert.deepEqual(races.map(r => r.key), ['R1', 'R2']);
    assert.equal(races[0].train, true);
    assert.equal(races[0].length, '1:02:05');
    assert.deepEqual(races[0].flags, ['train', '3 sections', 'chaos until 0:01:30', 'unjudged 0:01:40 to 0:03:40', '1 chaos-only view', '1 excluded view']);
    assert.equal(races[0].views, '2 counted of 4');
    assert.deepEqual(races[1].flags, []);
    // One section is singular; a meta without the count (an older server) adds no flag.
    assert.deepEqual(raceRows({races: [{...meta.races[0], sections: 1, train: false}]}, null)[0].flags.slice(0, 1), ['1 section']);
    assert.ok(!raceRows({races: [{key: 'R3', N: 10, train: false, views: []}]}, null)[0].flags.some(f => /section/.test(f)));
    const runs = runRows(meta, startAnswer());
    assert.deepEqual(runs.map(r => [r.id, r.changes, r.note, r.stale, r.side]), [
        [1, 'no change from the engine defaults', 'baseline', false, 'A'], [2, 'gaps.X=2, mode.signals=off', '', true, 'B']]);
    assert.deepEqual(pageLinks(meta, {race: 'R1', view: 'R1a', a: '#1', b: '#2'}).map(l => [l.name, l.href]), [
        ['countdown', '/e/countdown?race=R1&view=R1a&a=%231&b=%232'], ['puller', '/e/puller?race=R1&view=R1a&a=%231&b=%232'],
        ['pulls', '/e/pulls?race=R1&view=R1a&a=%231&b=%232'], ['ladder', '/e/ladder?race=R1&view=R1a&a=%231&b=%232']]);
    assert.deepEqual(pageLinks(meta, {}).map(l => l.href), ['/e/countdown', '/e/puller', '/e/pulls', '/e/ladder']);
});

test('start page: start.html is a shell with a module script, and start.js sets no style attribute or innerHTML', () => {
    const html = fs.readFileSync(path.join(STATIC, 'start.html'), 'utf8');
    assert.match(html, /<script type="module" src="\/static\/pages\/start\.js"><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\/static\/style\.css">/);
    assert.match(html, /<main><\/main>/);
    const js = fs.readFileSync(path.join(STATIC, 'pages', 'start.js'), 'utf8');
    assert.ok(!/setAttribute\(\s*'style'/.test(js) && !/\.innerHTML\b/.test(js) && !/\.outerHTML\b/.test(js));
    assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(js), 'an outside URL');
});


// ---- A small made-up DOM, so the drawing's pointer handling and startPage's failure path run in node. Set up and
// taken down inside each test (the page modules start themselves only where a document exists).
class FakeNode {
    constructor(tag) {
        this.tag = tag;
        this.attrs = {};
        this.children = [];
        this.listeners = {};
        this.textContent = '';
        this.hidden = false;
        this.value = '';
        this.className = '';
    }
    setAttribute(k, v) {
        this.attrs[k] = String(v);
    }
    getAttribute(k) {
        return this.attrs[k] ?? null;
    }
    removeAttribute(k) {
        delete this.attrs[k];
    }
    appendChild(n) {
        this.children.push(n);
        return n;
    }
    append(...ns) {
        this.children.push(...ns);
    }
    replaceChildren(...ns) {
        this.children = [];
        this.append(...ns);
    }
    addEventListener(type, fn) {
        (this.listeners[type] ??= []).push(fn);
    }
    dispatch(type, e = {}) {
        for (const fn of this.listeners[type] ?? []) {
            fn({preventDefault() {}, target: this, ...e});
        }
    }
    getBoundingClientRect() {
        return {left: 0, top: 0, width: Number(this.attrs.width) || 0, height: Number(this.attrs.height) || 0};
    }
    // Depth first: every node below this one (strings left out).
    *all() {
        for (const c of this.children) {
            if (c instanceof FakeNode) {
                yield c;
                yield* c.all();
            }
        }
    }
}
async function withFakeDom(fn, globals = {}) {
    const keys = ['document', 'location', 'history', 'window', 'fetch', 'requestAnimationFrame', 'cancelAnimationFrame', ...Object.keys(globals)];
    const was = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    const set = (k, v) => Object.defineProperty(globalThis, k, {value: v, configurable: true, writable: true});
    set('document', {createElementNS: (ns, tag) => new FakeNode(tag), createElement: tag => new FakeNode(tag),
                     querySelector: () => null, addEventListener() {}, title: ''});
    set('window', {addEventListener() {}});
    set('requestAnimationFrame', () => 0);
    set('cancelAnimationFrame', () => {});
    for (const [k, v] of Object.entries(globals)) {
        set(k, v);
    }
    try {
        return await fn();
    } finally {
        for (const k of keys) {
            if (was[k]) {
                Object.defineProperty(globalThis, k, was[k]);
            } else {
                delete globalThis[k];
            }
        }
    }
}


test('lib: a drag let go outside the chart is over: the next pointerup zooms nowhere; clearChart empties and disarms', async () => {
    await withFakeDom(() => {
        const svg = new FakeNode('svg');
        const zooms = [];
        const draw = () => chart.drawLanes(svg, {fromS: 0, toS: 599, lanes: [], width: 900, onZoom: (a, b) => zooms.push([a, b])});
        draw();
        const brush = () => [...svg.all()].find(n => n.attrs.class === 'brush');
        // A drag over the plot with the button held, let go on the svg: zooms.
        svg.dispatch('pointerdown', {button: 0, clientX: 200, pointerId: 1});
        svg.dispatch('pointermove', {clientX: 600, buttons: 1});
        assert.equal(brush().attrs.visibility, 'visible');
        svg.dispatch('pointerup', {clientX: 600});
        assert.equal(zooms.length, 1, 'a drag on the svg zooms');
        // The button let go outside: the next move has no button down, the drag is over, a later pointerup does nothing.
        svg.dispatch('pointerdown', {button: 0, clientX: 200, pointerId: 1});
        svg.dispatch('pointermove', {clientX: 600, buttons: 1});
        svg.dispatch('pointermove', {clientX: 650, buttons: 0});
        assert.equal(brush().attrs.visibility, 'hidden');
        svg.dispatch('pointerup', {clientX: 700});
        assert.equal(zooms.length, 1, 'no zoom after the drag ended outside');
        // clearChart: nothing left, the listeners do nothing until the next drawing.
        chart.clearChart(svg);
        assert.deepEqual(svg.children, []);
        svg.dispatch('pointerdown', {button: 0, clientX: 200, pointerId: 1});
        svg.dispatch('pointermove', {clientX: 600, buttons: 1});
        svg.dispatch('pointerup', {clientX: 600});
        assert.equal(zooms.length, 1);
        assert.deepEqual(svg.children, []);
        draw();
        assert.ok(svg.children.length > 0);
    });
});


test('lib: the Zoom buttons\' label is no <label> (a click on its text would press the first button)', async () => {
    await withFakeDom(() => {
        const seg = new FakeNode('div');
        const f = page.groupField('Zoom', seg);
        assert.equal(f.tag, 'div');
        assert.equal(f.className, 'field');
        assert.deepEqual(f.children.map(c => [c.tag, c.textContent]), [['span', 'Zoom'], ['div', '']]);
    });
    // Neither the element pages nor the Ladder page wrap the zoom group in a label any more.
    for (const file of [path.join(STATIC, 'lib', 'page.js'), path.join(STATIC, 'pages', 'ladder.js')]) {
        const src = fs.readFileSync(file, 'utf8');
        assert.ok(!/\bfield\('Zoom'/.test(src), `${path.basename(file)} labels the zoom group with a <label>`);
        assert.match(src, /groupField\('Zoom', zoomSeg\)/);
    }
});


test('lib: after a failed request the element page shows the error and no old chart', async () => {
    const element = {N: 600, fromS: 0, toS: 599, view: 'X1a', differ: [{fromS: 100, toS: 120, lengthS: 21}],
                     sections: {confirmed: [], flags: []},
                     A: {run: {id: 1, identity: 'v1'}, state: 'current', out: {}}, B: {run: {id: 2, identity: 'v2'}, state: 'current', out: {}}};
    const meta = {races: [{key: 'X1', N: 600, train: false, sections: 0, views: [{id: 'X1a', pos: 1, counted: true}, {id: 'X1b', pos: 2, counted: true}]}],
                  runs: [], defaults: {a: 'v0.2.13', b: 'next'}, elements: ['countdown']};
    let fail = false;
    const reply = (status, json) => ({ok: status === 200, status, statusText: '', json: async () => json});
    const fetch = async url => (url === '/api/meta' ? reply(200, meta)
        : fail ? reply(400, {error: 'race X1 has no view X1b'}) : reply(200, element));
    await withFakeDom(async () => {
        const root = new FakeNode('main');
        const lanes = () => [{kind: 'value', label: 'a lane', values: new Array(600).fill(1)}];
        await page.startPage({element: 'countdown', lanes, root});
        const find = cls => [...root.all()].find(n => n.attrs.class === cls);
        const error = [...root.all()].find(n => n.className === 'error');
        assert.ok(find('lanes').children.length > 0, 'the chart is drawn');
        assert.ok(find('markers').children.length > 0, 'the marker row is drawn');
        assert.equal(error.hidden, true);
        // The view changed and the request refused: the error, and neither the old chart nor the old marks.
        fail = true;
        const viewSel = [...root.all()].find(n => n.attrs.id === 'view');
        viewSel.value = 'X1b';
        viewSel.dispatch('change');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(error.hidden, false);
        assert.equal(error.textContent, 'race X1 has no view X1b');
        assert.deepEqual(find('lanes').children, []);
        assert.deepEqual(find('markers').children, []);
        // A flip draws nothing from the old answer either.
        [...root.all()].find(n => n.className === 'toggle').dispatch('click');
        assert.deepEqual(find('lanes').children, []);
    }, {fetch, location: {search: '?race=X1&view=X1a&a=%231&b=%232', pathname: '/e/countdown'}, history: {replaceState() {}}});
});


test('lib: an element page draws the terrain lanes under the sections, unless the page opts out (the terrain page)', async () => {
    const N = 600;
    const element = {N, fromS: 0, toS: N - 1, view: 'X1a', differ: [], sections: {confirmed: [], flags: []},
                     terrain: {alt: new Array(N).fill(0).map((_, s) => 100 + s / 10), hills: [{start: 100, end: 300, climbEnd: 250, gain: 30}]},
                     A: {run: {id: 1, identity: 'v1'}, state: 'current', out: {}}, B: {run: {id: 2, identity: 'v2'}, state: 'current', out: {}}};
    const meta = {races: [{key: 'X1', N, train: false, sections: 0, views: [{id: 'X1a', pos: 1, counted: true}]}],
                  runs: [], defaults: {a: 'v0.2.13', b: 'next'}, elements: ['countdown']};
    const reply = json => ({ok: true, status: 200, statusText: '', json: async () => json});
    const fetch = async url => reply(url === '/api/meta' ? meta : element);
    const labelsOf = async sharedTerrain => {
        let labels = null;
        await withFakeDom(async () => {
            const root = new FakeNode('main');
            const lanes = () => [{kind: 'value', label: 'a lane', values: new Array(N).fill(1)}];
            await page.startPage({element: 'countdown', lanes, root, ...(sharedTerrain === undefined ? {} : {sharedTerrain})});
            const svg = [...root.all()].find(n => n.attrs.class === 'lanes');
            const known = ['sections', 'hills (reference)', 'altitude m', 'a lane'];
            labels = [...svg.all()].map(n => n.textContent).filter(t => known.includes(t));
        }, {fetch, location: {search: '?race=X1&view=X1a&a=%231&b=%232', pathname: '/e/countdown'}, history: {replaceState() {}}});
        return [...new Set(labels)];
    };
    assert.deepEqual(await labelsOf(undefined), ['sections', 'hills (reference)', 'altitude m', 'a lane']);
    assert.deepEqual(await labelsOf(false), ['sections', 'a lane']);
    // element.js hands each page module's choice on (the terrain page says false).
    const entry = fs.readFileSync(path.join(STATIC, 'lib', 'element.js'), 'utf8');
    assert.match(entry, /sharedTerrain: mod\.sharedTerrain \?\? true/);
});


test('lib: the A|B toggle has one width whatever run it names; the start page asks /api/start without URLSearchParams.size', () => {
    const css = fs.readFileSync(path.join(STATIC, 'style.css'), 'utf8');
    const rule = css.match(/\.toggle\s*\{([^}]*)\}/)?.[1] ?? '';
    assert.match(rule, /(?:^|[;\s])width:\s*\d+(?:\.\d+)?em/, '.toggle has a fixed width');
    assert.match(rule, /text-overflow:\s*ellipsis/);
    assert.match(rule, /white-space:\s*nowrap/);
    const js = fs.readFileSync(path.join(STATIC, 'pages', 'start.js'), 'utf8');
    assert.ok(!/\bq\.size\b/.test(js), 'q.size (not in every browser the pages run in)');
});


test('stair: steps per run of a position, joined where they touch, gaps for 0 and -1; the lane and its readout', () => {
    const X = t => t * 10;
    const Y = k => k * 100;
    // 1 1 2 2 0 3 -1 -1 3
    assert.equal(stairPath([1, 1, 2, 2, 0, 3, -1, -1, 3], {fromS: 0, X, Y}),
                 'M0.0 100.0 L20.0 100.0 L20.0 200.0 L40.0 200.0 M50.0 300.0 L60.0 300.0 M80.0 300.0 L90.0 300.0');
    assert.equal(stairPath([], {fromS: 0, X, Y}), '');
    assert.equal(stairPath([null, 0], {fromS: 0, X, Y}), '');
    // The lane: ladder, front and the side's puller; n the highest of ladder and front (the same on both sides).
    const data = {fromS: 10, toS: 13, ref: {ladderDue: [1, 1, 2, 2], front: [1, -1, 2, 3]}, A: {out: {pul: [1, 4, 4, 2]}}, B: {out: {pul: null}}};
    const a = stairLane(data, 'A');
    assert.deepEqual(a, {kind: 'stair', label: 'ladder stair', n: 3, series: [
        {name: 'ladder', values: [1, 1, 2, 2], cls: 's-ladder'}, {name: 'front', values: [1, -1, 2, 3], cls: 's-ref'},
        {name: 'puller', values: [1, 4, 4, 2], cls: 's-engine'}]});
    assert.deepEqual(stairLane(data, 'B').series.map(x => x.name), ['ladder', 'front']);
    assert.equal(stairLane({ref: {}}, 'A').kind, 'missing');
    assert.equal(stairText(a, 11, 10), 'ladder #1 · front – · puller #4');
});
