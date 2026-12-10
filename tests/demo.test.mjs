// Run with: node --test tests/demo.test.mjs
// The demo (pages/src/demo.mjs) run through the turn clocks as paceline.mjs does, with the engine's
// defaults (live terrain, the climb display's end on the hill) but the 500 m finish, as paceline.mjs passes it
// for the demo: case C's climb must still play as a
// roller, then a real climb where the order breaks (▲), then the countdown back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {startDemo} from '../pages/src/demo.mjs';
import {samplePlan} from '../pages/src/engine/demoplan.mjs';
import * as T from '../pages/src/engine/turns.mjs';
import {gapStep, initialGaps, GAP_FINISHERS} from '../pages/src/engine/gaps.mjs';
import {initialSensors, sensorsStep, stampPull} from '../pages/src/engine/sensors.mjs';
import {alignedPositions, selfLive} from '../pages/src/engine/rotation.mjs';
import {selfEntry} from '../pages/src/engine/recording.mjs';


// `dur` seconds of the demo with a seeded Math.random, a fake clock and a fake interval. Each nearby
// update goes through the steps paceline.mjs runs per update (samplePower, rotate, rotationStatus): the sensors from
// the update's list before turnsStep (my power fed once a step: one update a step), its puller stamped after it.
// gapStep gets a store of its own, from the rows it got before the sensors (speed, power and age of every rider, no
// draft, no puller), as the turns tests' harness does.
// Rows: {s, owner, hill, disp, reason, view, groups (the number of road groups, turns.mjs st.groups), road (the
// groups by first name, ' | ' between them), ref (the reference group's index), out (I am outside it)}.
function runDemo(t, {dur, seed}) {
    const T0 = 1_700_000_000_000;
    let clock = T0, tick = null, r = seed;
    t.mock.method(Math, 'random', () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648);
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(globalThis, 'setInterval', fn => {
        tick = fn;
        return 1;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    globalThis.location = {search: ''};
    const plan = samplePlan();
    const lists = [];
    try {
        startDemo(plan, list => lists.push([clock, list]));
        for (let k = 1; k < dur; k++) {
            clock = T0 + k * 1000;
            tick();
        }
    } finally {
        delete globalThis.location;
    }
    const riderIds = new Set(plan.riders.map(x => x.id));
    const name = Object.fromEntries(plan.riders.map(x => [x.id, x.name.split(' ')[0]]));
    let rot = T.initialTurns(), gaps = initialGaps(), sensors = initialSensors(), gapSensors = initialSensors();
    return lists.map(([now, list]) => {
        const me = selfEntry(list);
        const selfId = String(me.athleteId);
        sensors = sensorsStep(sensors, {now, nearby: list, positions: alignedPositions(list, riderIds), riderIds, selfId});
        rot = T.turnsStep(rot, {now, plan, riderIds, selfId, nearby: list, grade: me.state.grade * 100,
                                terrain: undefined, sensors,
                                // As paceline.mjs runs the demo: the 500 m finish, since its pulls are faked faster
                                // than its plan, a false chaos signal for the score.
                                finishRule: 'fixed'}).state;
        sensors = stampPull(sensors, rot.front.puller ?? null, now);
        const live = selfLive(list, selfId);
        gapSensors = sensorsStep(gapSensors, {now, selfId, riderIds: new Set(list.map(x => String(x.athleteId))),
                                              positions: alignedPositions(list, riderIds), feedOwn: false,
                                              nearby: list.map(x => ({athleteId: x.athleteId, age: x.age ?? 0,
                                                                      state: {speed: x.state?.speed, power: x.state?.power}}))});
        gaps = gapStep(gaps, {now, selfId, positions: alignedPositions(list, riderIds).filter(p => riderIds.has(p.id)),
                              active: live && !rot.locked && !rot.finish && !rot.still?.still,
                              quiet: !!rot.endGaps?.sprint, onlyCritical: !!rot.endGaps?.onlyCritical,
                              hill: rot.hill?.mode === 'pause', needed: GAP_FINISHERS, sensors: gapSensors});
        const {view, reason} = T.turnsStatus(rot, {now, plan, selfId, live, quietStart: true});
        return {s: (now - T0) / 1000, owner: name[rot.front.puller] ?? null, hill: rot.hill.mode,
                disp: rot.disp?.why ?? null, reason, view: !!view, groups: rot.groups.groups.length,
                road: rot.groups.groups.map(g => g.ids.map(id => name[id]).join(' ')).join(' | '), ref: rot.groups.ref,
                out: rot.groups.outside};
    });
}

const first = (rows, ok, from = 0) => rows.find(x => x.s >= from && ok(x));

test('demo case C: a live roller, a real climb with ▲ in the break, then the countdown back, before the finish', t => {
    for (const seed of [1, 7, 42, 1234, 99999]) {
        const rows = runDemo(t, {dur: 520, seed});
        const roller = first(rows, x => x.hill === 'flag');
        assert.ok(roller, `seed ${seed}: a roller`);
        const real = first(rows, x => x.hill === 'pause');
        const climb = first(rows, x => x.reason === 'climb');
        assert.ok(real && climb, `seed ${seed}: a real climb and ▲`);
        // The roller: the rotation goes on (the climber keeps his pull, no ▲) until the hill is real.
        const onRoller = rows.filter(x => x.s >= roller.s && x.s < real.s);
        assert.ok(onRoller.length >= 40, `seed ${seed}: ${onRoller.length} s of roller`);
        assert.ok(onRoller.every(x => x.owner === 'Cleo' && x.disp === null && x.reason === null && x.view),
                  `seed ${seed}: the roller changes nothing`);
        // ▲ only on the real climb, from the break rider (not the climber nor his plan's next).
        assert.ok(climb.s > real.s, `seed ${seed}`);
        assert.equal(climb.hill, 'pause');
        assert.equal(climb.disp, 'front');
        assert.equal(climb.owner, 'Ben');
        const tri = rows.filter(x => x.s >= climb.s && x.reason === 'climb');
        assert.ok(tri.length >= 20, `seed ${seed}: ${tri.length} s of ▲`);
        // Then the countdown is back (no display, a view), before the final sprint.
        const back = first(rows, x => x.disp === null && x.reason === null && x.view, climb.s);
        const finish = first(rows, x => x.reason === 'finish', climb.s);
        assert.ok(back && finish && back.s < finish.s, `seed ${seed}: back ${back?.s}, finish ${finish?.s}`);
        assert.ok(rows.filter(x => x.s >= back.s && x.s < finish.s).every(x => x.reason === null && x.view),
                  `seed ${seed}: the countdown stays until the finish`);
        t.diagnostic(`seed ${seed}: roller ${roller.s}, real ${real.s}, ▲ ${climb.s}, back ${back.s} (${back.owner}), finish ${finish.s}`);
    }
});

test('demo case C: the dropped pair is its own road group behind the reference group, and I stay in it', t => {
    // Case C drops riders n-2 and n-1 (Eli and Finn) 100 m back at about s 264; the group line holds 30 s later
    // (groups.mjs; before the hold was keyed by the boundary's front set, the pair swapping places restarted it
    // and the demo never split). They are back with the group from s 444; in seeds 7 and 42 one of them is still
    // 87 / 92 m back at s 444 (the demo's random sample age gives him a sample from before the rejoin), and the line
    // stays one more second for him alone (final review I1: the gap keeps its hold whatever rider crosses it; keyed
    // by the riders ahead, the other one moving up restarted it and the line went at 443).
    const last = {1: [443], 7: [444, 'Finn'], 42: [444, 'Eli'], 1234: [443], 99999: [443]};
    for (const seed of [1, 7, 42, 1234, 99999]) {
        const rows = runDemo(t, {dur: 520, seed});
        const split = rows.filter(x => x.groups !== 1);
        const from = split[0]?.s;
        const [end, alone] = last[seed];
        assert.ok(from === 294 || from === 295, `seed ${seed}: split from ${from}`);
        assert.equal(split.at(-1).s, end, `seed ${seed}`);
        assert.equal(split.length, end - from + 1, `seed ${seed}: one stretch`);
        for (const x of split) {
            assert.equal(x.groups, 2, `seed ${seed}, s ${x.s}`);
            assert.equal(x.ref, 0, `seed ${seed}, s ${x.s}`);
            assert.deepEqual(x.road.split(' | ')[1].split(' ').sort(), x.s === 444 ? [alone] : ['Eli', 'Finn'],
                             `seed ${seed}, s ${x.s}`);
        }
        assert.ok(rows.every(x => !x.out && x.reason !== 'outside'), `seed ${seed}: never outside`);
    }
});
