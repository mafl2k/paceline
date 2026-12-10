// The rider data page (/e/rider): the recording's own rows, no run (page.js asks for none and hides the A|B toggle,
// the run selects and the marker row). A position picker shows every rider or one. Lanes, top to bottom:
// - #k power W            value, W, per position in plan order (inputs power)
// - #k draft W            value, W (inputs draft)
// - #k speed km/h         value, km/h (inputs speed: Sauce's state.speed, km/h)
// - #k gap m              value, m (inputs gap_m: Sauce's gap distance from the recorder; negative is ahead of him)
// - #k distance m         value, m (inputs event_m: Sauce's eventDistance, the metres from the event's start)
//                         (all riders: each column for every position, then the next column, R13; one rider picked:
//                         his five lanes). The lanes of one column share one y over the positions shown (fixed on
//                         each lane, so page.js keeps it), so riders compare by height.
// - my grade %            value, %: the view's own grade (Sauce's fraction as percent), once: the riders of a team
//                         ride the same road, so a grade per rider would repeat it
// lanes(data, side, pick): side is null (no runs); pick what the picker's get() gives, null (or undefined) for all
// riders, else a position.
import {gradePct, inputPositions, selfInput, valueLane} from '../lib/lanes.js';

export const runs = false;

const COLS = [['power', 'power W', 'W'], ['draft', 'draft W', 'W'], ['speed', 'speed km/h', 'km/h'], ['gap_m', 'gap m', 'm'],
              ['event_m', 'distance m', 'm']];

// The {min, max} of the finite numbers of lanes' values, or null when there is none.
function extentOf(lanes) {
    let min = Infinity;
    let max = -Infinity;
    for (const l of lanes) {
        for (const v of l.values ?? []) {
            if (typeof v === 'number' && Number.isFinite(v)) {
                min = Math.min(min, v);
                max = Math.max(max, v);
            }
        }
    }
    return min <= max ? {min, max} : null;
}

export function lanes(data, side, pick = null) {
    const all = inputPositions(data);
    const ks = Number.isInteger(pick) ? all.filter(k => k === pick) : all;
    const column = ([col, text, unit]) => {
        const list = ks.map(k => valueLane(`#${k} ${text}`, data.inputs[String(k)]?.[col] ?? null, {unit, pos: k}));
        const y = extentOf(list.filter(l => l.kind === 'value'));
        return y ? list.map(l => (l.kind === 'value' ? {...l, y} : l)) : list;
    };
    return [
        ...COLS.flatMap(column),
        valueLane('my grade %', selfInput(data, 'grade'), {unit: '%', map: gradePct}),
    ];
}

// The picker: a select of all riders and each position the answer has rows of (the view's own marked). It keeps its
// choice while the next answer still has that position, else goes back to all riders.
export function extraControls(box, redraw) {
    const doc = box.ownerDocument;
    const make = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
    const select = make('select', {id: 'rider-pos'});
    const option = (value, text) => make('option', {value, textContent: text});
    let pick = null;
    const fill = (positions, self) => {
        select.replaceChildren(option('all', 'all riders'),
                               ...positions.map(k => option(String(k), k === self ? `#${k} (me)` : `#${k}`)));
        select.value = pick === null ? 'all' : String(pick);
    };
    fill([], null);
    select.addEventListener('change', () => {
        const k = Number(select.value);
        pick = select.value !== 'all' && Number.isInteger(k) && k > 0 ? k : null;
        redraw();
    });
    // The same field as page.js's controls: a label with its small caption and the select.
    const field = make('label', {className: 'field'});
    field.append(make('span', {className: 'flabel', textContent: 'Rider'}), select);
    box.append(field);
    return {
        get: () => pick,
        update(data) {
            const positions = inputPositions(data);
            if (pick !== null && !positions.includes(pick)) {
                pick = null;
            }
            fill(positions, Number.isInteger(data?.self) ? data.self : null);
        },
    };
}
