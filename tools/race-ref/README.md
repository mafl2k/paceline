# Paceline race reference

What really happened in a race, worked out from the recordings of several riders, so that an
engine's output can be judged against it. It is the reference the turn clocks are scored against: a
per-second picture of who rode at the front, who was in the group, how the changes went and what
the countdown to each rider's turn should have been. Not part of the mod (only `manifest.json`,
`README.md` and `pages/` are deployed). Plain Node 22, no dependencies. It builds on the ride
report (`tools/ride-report/`), which reads the recordings.

The rules in short (all of them, with the reasons, are in the design for the turn clocks, §1):

- **Front per second:** the ride report's ground-truth pulls of every recording, fused. Where two
  recordings disagree, that second is unknown; the agreement is reported.
- **In the group:** the largest cluster of plan riders with gaps up to 30 m and data up to 10 s
  old, from any recording. Dropped after 30 s outside it, back after 30 s inside.
- **Turns:** runs of at least 8 s of one front rider, holes up to 4 s bridged, the same rider
  within 60 s merged. A turn under 20 s that does not fit the line is an interjection (Störer): it
  is dropped and listed, with the median power of the interjector and of the rider whose turn runs on (W and % of plan).
- **Changes** against the line of the riders in the group: next, skip (the riders passed over sit
  out until they pull) and same are in order, back (the rider just before) is out of order.
- **Context per second:** start (first 120 s), end (last 20 min), climb (windows found from the
  altitude and distance of the recording whose recorder stayed in the group longest), else flat. After a climb is a flag, not a context.
- **Traffic:** riders outside the team in front of the team's front rider or inside the line, as
  the recording logged it; older recordings use the front team rider's draft as a stand-in. A
  recording counts only for the seconds its recorder is in the group. Every
  out-of-order change, interjection and disorder episode is marked team or traffic.
- **Per rider:** turns, median length against plan, power against plan, share of time in the
  group, when he was gone for good, times sat out, interjections, real gaps.
- **Reference countdown:** the plan-based time to each rider's next turn, from what had really
  happened up to then, in the line of the riders in the group without those who sit out after a skip
  until they pull.

Riders are plan positions `#k` (the order of the last known plan; with `--live-plans` the riders of the other plans
after them, see below), never names or ids. `--names`
adds the plan's names to `reference.md` only; `reference.json` never has them.

## Build a reference

```
node tools/race-ref/race-ref.mjs <race folder | recording.jsonl[.gz] ...> [--plan <SIG>=<plan.json> ...]
                                 [--out <dir>] [--names] [--live-plans]
```

- A **race folder** is what the plan server's **Download race** tar gives (`/admin`, a club's
  **Recordings**): the recordings (`*.jsonl`, `*.jsonl.gz`) and `plans/<SIG>.json`, which are read
  as `--plan <SIG>=<file>`. Other files and folders in it (`README.txt`, a ride report's folder) are
  ignored.
- Or give **recording files** and the plans they name with `--plan <SIG>=<file>` (planner JSON, the
  plan server's stored form or an engine plan, as for the ride report). A `--plan` on the command
  line adds to those of a folder.
- `--out`: where `reference.json` and `reference.md` go (default: `<folder>-reference` next to the
  folder, or `<recording name>-reference` next to the first recording).
- `--live-plans`: for a race whose plan the captain replaced mid-race (a rider dropped, a new plan
  uploaded). Without it the whole race is judged on the one plan of `planSig`, so a rider who is only
  in the earlier plan has no position and his turns go missing (front seconds of nobody). With it the
  reference follows the plans the recordings ran (their plan code per tick): a new plan starts at the
  first second any recording shows it (the mods pick an upload up some seconds apart: the earliest
  counts); a later recording reaching the same plan, a way back to an earlier plan and ticks without a
  plan start none, and ticks before the roll-off count at second 0. The positions are race positions:
  the riders of the plan the reference is built on (`planSig`: the first recording's last plan, as
  without the option) `#1..#n`, then the riders of the other plans in the order they first come up. The line order, the change classes, the interjections, each turn's plan
  pull and watts, the reference countdown (only for the riders of the plan live at that second) and
  the ladder's due rider then use the plan live at each second. `reference.json` gains `plans`, the
  stretches `[{fromS, sig, order, planS, planW}]` (`order`: the race positions in that plan's ladder
  order; `planS` / `planW` by race position, 0 for a rider not in that plan), and `reference.md` a
  line naming them. Without the option `reference.json` is exactly as before. Use it only for a real
  switch: a recording that ran a wrong plan for a while (another team's) is no plan the team rode.
  The recordings' plan changes count in the order of their tick times. A recording going back to an
  earlier plan starts a stretch only when it ran the live plan itself since that stretch began (a
  mistaken upload corrected); a recording that only catches up starts none, so its replay may run an
  older plan for a few seconds where the reference is on the new one. A plan code that ran without a
  plan file is named in a note (`Hinweis`): its seconds stay on the plan before, so give every plan.
  The option is not kept anywhere but in `reference.json` (`plans`): a rebuild by hand needs it again.
- `reference.md` (German) has the overview with coverage and agreement, the changes by order and
  context, the interjections, the riders who dropped, the team and traffic marks and a table with
  the figures of every rider. `reference.json` is the same per second, with `t0` and `tEnd` of the
  common clock (ms), `planSig` (the code of the plan the positions `#k` come from) and the rider `figures`.

## Score an engine against it

```
node tools/race-ref/score.mjs <engine dir> <reference.json> <recording.jsonl[.gz]> [--plan <SIG>=<plan.json> ...]
```

Replays the recording through the engine in `<engine dir>` (a checkout of the mod, with
`pages/src/engine/`) and prints the score as JSON: puller shown right, stalls, my clock, the
countdown against the reference countdown, the display, the table. Run it once per recording of
the race, with the recorder's own file; any engine version can be compared on the same reference.
The riders are numbered by the plan the reference was built on (`planSig` in `reference.json`): the
recording or a `--plan` file must hold it, else the run stops and names the code. Give the race
folder's `plans/<SIG>.json` files as `--plan` whenever the recording does not carry its last plan.

To get an engine directory for an old version, from the repository:

```
git -C <repo> worktree add <dir> v0.2.13
# or, without a worktree:
mkdir <dir> && git -C <repo> archive v0.2.13 | tar -x -C <dir>
```

The current engine is the repository itself (`.`).

## Score the turn clocks

The same `score.mjs` scores the new core (`pages/src/engine/turns.mjs`, the turn clocks) and old
versions, so one reference judges them all:

```
node tools/race-ref/score.mjs . <reference.json> <recording.jsonl[.gz]> [--plan <SIG>=<plan.json> ...]
        [--core rotation|turns] [--filter] [--route <getRoute.json>] [--segments <getSegments.json>]
        [--provisional | --no-provisional] [--signals[=<json>] | --no-signals]
        [--terrain=live|profile] [--hill-end | --no-hill-end] [--finish=score|fixed]
        [--finish-opts=<json>] [--set <module>.<KEY>=<number> ...] [--params=<json>]
        [--hand] [--out-json <file>]
```

- `--core`: which adapter runs. Without it the checkout decides: one that has
  `pages/src/engine/turns.mjs` is scored with the new core, an old one (v0.2.13, v0.3.4, ...) with
  the old adapter, which is unchanged, so the 22 Nov numbers for those versions stand. `rotation`
  forces the old adapter, which scores the shadow `rotation.mjs` of a new checkout; `turns` forces
  the new one.
- `--filter`: turns the power filter on (off in the mod; only the new core has it). It needs
  `--no-signals`: the change signals (on by default since 27 Nov 2026) replace the power filter.
- `--provisional` / `--no-provisional`: only the new core has the view. After a climb, while the
  display waits for the order (the windows' quiet `regroup`), the new core shows a provisional
  countdown as soon as it has a clear puller, as if he were the owner (on in the mod since 26 Nov
  2026). The usual figures then count that view as shown (puller, countdown, my turn). Without a
  flag a checkout runs its own default (this repository's: on; older checkouts have no such view or
  had it off); `--provisional` forces it on, `--no-provisional` off, which gives today's quiet
  display for comparison. The old adapter ignores both flags.
- `--signals` / `--no-signals` / `--signals=<json>`: only the new core has the change signals, which
  gate an owner change on the draft and position signals (option `signals` of `turnsStep`). Without
  a flag a checkout runs its own default (this repository's: on since 27 Nov 2026, the rule s1 and
  s4 and (s2 or s3) with an 8 s fallback; older checkouts have none or had them off); `--signals`
  forces them on with the default thresholds, `--no-signals` off (today's 3 s / 20 s rule, for
  comparison), `--signals='{"posM":2}'` on with the thresholds in the JSON object (`toOut`,
  `fromWind`, `fromWindShare`, `fromIn`, `posM`, `fallbackMs`; one that is left out keeps its
  default). A value that is not a JSON object is an error. The old adapter ignores the flags.
- `--terrain=live|profile` and `--hill-end` / `--no-hill-end`: only the new core has them (options
  `terrainMode` and `hillEnd` of `turnsStep`, both on in this repository since 27 Nov 2026: live
  terrain and the end on the hill; older checkouts have none or had them off). `--terrain=live`
  has the hills come from my own grade, the group's relative speed and the group's draft, with the profile's next hill (200 m or
  less ahead) only as foresight; `--terrain=profile` is the profile's own terrain (the old rule, for
  comparison). `--hill-end` lets the climb display end on the hill as soon as the order is back,
  `--no-hill-end` keeps it to the hill's end (the old rule). The flags are passed on only when given:
  without one a checkout runs its own default; any other `--terrain` value is an error. The
  adapter hands the engine the profile's next real hill (`ahead: {kind, inM}`, from the recorded
  or built climbs with the checkout's own `hillAhead`; an older checkout has none) as the mod does.
  The old adapter ignores the flags.
- `--finish=score|fixed`: only the new core has it (option `finishRule` of `turnsStep`, 27 Nov
  2026). `score` starts the finish by an evidence score of chaos signals (change rate, off-plan
  changes, riders leaving the group) against the remaining distance, or at the line; in the last
  2 km only critical gaps warn, and none in the sprint. `fixed` is the last 500 m (the old rule,
  for comparison). The flag is passed on only when given: without it a checkout runs its own
  default (this repository's: `score` since 27 Nov 2026, with `FIN_FAR_M` 1000, the user's pick
  after the value grid; older checkouts have `fixed` or no such option); any other value is an
  error. When the checkout's turn state has the end gaps (`endGaps`), the adapter passes gapStep
  `onlyCritical` and `quiet` from them as the mod does; an older checkout's gapStep gets neither.
  The old adapter ignores the flag.
- `--finish-opts=<json>`: the finish score's constants for this run (option `finishOpts` of
  `turnsStep`), for example `--finish=score --finish-opts='{"FIN_FAR_M":1500}'`. The keys are
  those of `pages/src/engine/finishscore.mjs` (`FIN_SCORE`, `FIN_MAX`, `FIN_REF_M`, `FIN_FAR_M`
  (how far out chaos counts), `GAP_END_M` (the 2 km of the gap warnings and the sprint sign),
  `FIN_LINE_M`, `W_RATE`, `W_OFF`, `W_DROP`, `RATE_MAX`, `SPRINT_FRAC`, `SPRINT_HOLD_S`); one that
  is left out keeps its default (this repository's: `FIN_FAR_M` 1000, `GAP_END_M` 2000). An unknown
  key, a value that is not a number, or `--finish=fixed` with it is an error. Passed on only when
  given. When the engine runs no finish score anyway (no `--finish=score` on a checkout whose
  default is `fixed`, a checkout without the score, or the old adapter), one line on stderr says
  the options were not used and why.
- `--set <module>.<KEY>=<number>` (repeatable) and `--params=<json>`: the engine settings, one
  tree of every decision constant of eight engine modules (`pages/src/engine/params.mjs`): `line`
  (`inline.mjs`, the main chain's own line), `signals` (`signals.mjs`), `gaps` (`gaps.mjs`, the
  gap warning), `groups` (`groups.mjs`), `terrain` (`terrainlive.mjs`, plus `SCORE_MAX`),
  `finish` (`finishscore.mjs`), `own` (`ownpull.mjs`, the own pull time; `own.OWN_ON=0` gives the
  plan's countdown, `own.OWN_N` is a whole number from 2 to 5) and `change` (`changescore.mjs`, the
  change account; it decides owner changes by default since 3 Dec 2026, `change.CHG_ON=0` gives the
  rule before it back),
  each keyed by the constants' own names, for example
  `--set gaps.GAP_ON_M=12 --set line.LINE_ON_M=8` or
  `--params='{"gaps":{"GAP_ON_M":12},"line":{"LINE_ON_M":8}}'`. A key left out keeps its default;
  derived values follow (`FIN_MAX` from `FIN_SCORE`, `SCORE_MAX` from `SCORE_IN`). A `--set` value
  is read as a number and must be finite (`abc`, an empty value, `NaN`, `Infinity` are errors);
  `--set` wins over the same key in `--params`. The checkout's own `checkParams` checks the tree
  before the reference and the recording are read (the `--plan` and `--route` files are read
  while the options are parsed): an unknown module or key, a value that is no finite number,
  `GAP_POWER_MIN` above `GAP_POWER_N` (the easing-off watch would never have a mean), or a series
  longer than 30 (`GAP_POWER_N`, `GAP_DV_N`, `GAP_DRAFT_N`, `GAP_POWER_MIN`, `LINE_DRAFT_N`) is an
  error naming it, never a quiet run on the defaults. The 30 is the sensor store's
  `SENSOR_KEEP_N`: above it a series is only guaranteed while the store's 120 s time window
  covers it, so the bound keeps every run exact. Only a checkout that has
  `pages/src/engine/params.mjs` (engine settings, 28 Nov 2026, and later) and whose
  `pipeline.mjs` exports `PIPELINE_PARAMS` takes them, through its engine pipeline: an older
  checkout (v0.2.13, v0.3.x, anything before), a commit that has `params.mjs` but does not read it
  yet, `--hand` and `--core rotation` refuse them, and so does a part the run switches off
  (`signals.*` and `change.*` with `--no-signals`, `finish.*` with `--finish=fixed`, `terrain.*` with
  `--terrain=profile`). The run works on a copy of the tree, so one object changed between two
  runs gives each run its own values.
  Things to know when choosing settings: `line.LINE_FINISHERS` is also the road groups' time-rider
  count (the time rider is the `needed`-th of the team); `line.LINE_FINISHERS` and
  `gaps.GAP_FINISHERS` count only when the plan gives no minimum finishers (the plan's number wins);
  `GAP_CLOSE_STEPS` of 4 or more at 1 Hz exceeds `GAP_CLOSE_SPAN_MS` (3200), so set both; and
  constants outside the eight modules do not follow their twins: `TURN_CHAIN_M` and
  `TURN_PRESENT_MS` (turns.mjs, the twins of `GROUP_LINK_M` and `GROUP_HOLD_MS`), `CLIMB_GAP_M`
  (climbdisplay.mjs, the twin of `LINE_HILL_ON_M`) and climbdisplay's own `RATE_MAX` (the twin of
  `finish.RATE_MAX`).
  `--signals=<json>` or `--finish-opts` together with a setting of the same module is an error (one
  way per setting). The shown gap warning (`gv`, `gap`) reads the same `gaps` values as the step.
  Without either flag nothing changes: every checkout runs as before.
- `--route`: the climb index for the new core, as the live mod builds it (the route's own segments
  over climbs count). The file is the JSON of Sauce's `Common.getRoute(id)` for the race's route,
  fetched read-only once and kept outside the repository (route data is not part of it). Without
  it the engine goes by the live grade where the recording has no index. Recordings from this
  version carry their index themselves (`climbs` on a tick: the last one seen so far is used), so
  they need no route file; a recorded index wins over `--route`.
- The new adapter steps `turns.mjs` and `gaps.mjs` per tick, as the mod does, with the distance to
  the event's end for the end phase. It never shows chaos (`chaosInOrder` is 0), and the
  output has `hang`, the positions shown as hanging, and `fin`, `left` and `gap` (the finish mode,
  my metres to the line by the recording, the gap warning shown: 1 with riders to spare, 2 critical).
  It passes the flags of gapStep from the checkout's own `gapGate` (`pages/src/engine/gaps.mjs`),
  the one the mod uses (inactive in the start lock, the finish mode, standing and while I am outside
  the reference group; quiet in the sprint and once the team's time is set); a checkout without
  `gapGate` gets today's inline flags. It also hands the engine Sauce's per-rider time gap (the
  recorded row's `gap`) as `gap` on each nearby entry, which the road groups read.
  A checkout with the sensors (`pages/src/engine/sensors.mjs`, signal architecture 28 Nov 2026)
  gets them stepped once a tick from the tick's nearby entries, which hold the recorded rows one
  to one, so the gap warning reads the rows, series and pullers it kept itself before. With
  `stampPull` (the split step) as the mod does: before `turnsStep`, which reads this tick's rows
  for the change signals and my own power from them (fed once a tick with the adapter's 10 s keep
  time, as the adapter's own feed did; exact for recordings with world times, which all have), and
  `turnsStep`'s puller stamped after it, before `gapStep`. A checkout with the first sensors (no
  `stampPull`) gets them after `turnsStep` with its puller, and its `turnsStep` the sensors of the
  tick before and my power from the adapter's own feed, as a checkout without sensors. The rows and
  the puller are still passed as `riders` and `puller`, for a checkout whose gapStep reads them.
- Which stepper the new adapter uses (engine pipeline, 28 Nov 2026): a checkout that has
  `pages/src/engine/pipeline.mjs` is stepped once a tick through its own `pipelineStep`, the one
  step the mod calls too (sensors, the turn clocks, the gap warning; no shadow core, no wheel
  cue), so the runner cannot drift from the mod in its step order. Its inputs differ by design: my
  own power is fed once a tick inside the step with the runner's 10 s keep time (`KEEP_MS`), where
  the mod feeds it on every nearby update with its 5 s (`POWER_KEEP_MS`); the runner is never
  muted (the mod is outside a TTT event with the TTT-only option on) and never swaps the plan
  mid-ride (one plan a run). A gap warning that throws ends the run with its error (the mod keeps
  the last warning and goes on), so a replay never scores a frozen warning. An older checkout gets
  the steps wired by hand as described above. `--hand` forces the
  hand-wired steps on a checkout with the pipeline; it exists only to compare the two (they give
  the same output on every race), not to score with. `--out-json <file>` also writes the
  adapter's per-second output as JSON, besides printing the score, for such comparisons.
- The new adapter also outputs `gv` (per second the gap warning of the last tick: `{lv: 'early' |
  'full', c: critical, p: the warned rider's plan position, m: metres}` or null; null as a whole for a
  checkout without `gapView`), `line` (per second the plan positions out of the main chain's own
  line, `turnDet(st).line.out`; null as a whole for a checkout whose turn state has no `inline`) and
  `drops` (the known drops, see `dropLag`). The old adapter has none of the three keys.
- With road groups in the checkout's turn state (`groups`, 27 Nov 2026) the output has five more
  arrays: `grp` (the number of groups), `outside` (1 while I am outside the reference group), `refN`
  (the riders in the reference group), `timeP` (the plan position of the time rider, 0 none) and
  `groups` (the recorder's `det.groups` with the riders as plan positions: `g` the groups front
  first, `ref` the reference group's index, `time` the time rider as a list, `out`, `ahead`,
  `done`; a rider who is not in the plan is left out). They are null for a checkout without road
  groups. `below` now lists the plan riders (not me) who are not in the reference group.
- Where Sauce dropped my event, the new adapter does too (27 Nov 2026): at the finish Sauce ends my
  event subgroup and gives no event `remaining` any more (on the 12 Nov races 5-11 m before the line,
  so the line never reached 0 m there; other races keep it well past the line). The adapter finds
  the tick from which Sauce gives no event remaining (my subgroup has ended; my recorded
  `eventDistance` goes on, and `left` uses it): the first tick with my row after
  the last one whose row carries an `eventSubgroupId` (in a recording without subgroups: where the
  recorded `det.finish` went off while I rode). From that tick on my entry has no `remaining`, as
  the mod saw it. The tick is read from the recording, not from the event's length.

Three figures are new, for the turn clocks:

- `hillDisp`: per reference hill window `{start, end, dispS}`, the seconds of it with a climb display on.
- `dispOffHill`: how many display episodes (as `displayEnds`) start more than 60 s outside every
  hill window (`DISP_NEAR_HILL_S`).
- `belowLong`: how many runs, per rider, of more than 30 s (`BELOW_LONG_S`) of being shown below the
  line while in the reference group, with me in it. Seconds up to 2 s apart are one run (as `flick`).

And three for the provisional countdown (0 / null where the view is off, e.g. with `--no-provisional`; null for the old adapter):

- `provS`: the seconds with a provisional view.
- `provRight`: the percent of those seconds, from 5 s into a reference turn, in which the
  provisional puller is that turn's rider.
- `provJump`: `{med, n}`, my countdown steps of 10 s or more at the second the provisional view
  ends (the order confirmed or replaced): their median and how many.

And three for the finish (null for the old adapter):

- `finishStartS`: the reference second at which the finish mode first went on (null: never).
- `finishStartM`: my metres to the line at that second, by the recording (0.1 m; negative past it).
- `gapEnd`: `{critical, other}`, the seconds in the last 2 km (`GAP_END_M`, fixed here so every
  `--finish-opts` run is measured over the same stretch; the grid's seconds past the line too) in
  which the windows showed a gap warning (early or full, as `gapView` gives it), critical or with
  riders to spare.

One for the owner changes (2 Dec 2026, "puller detection is important"; null without the analyser's extras,
`out.x.chg`):

- `changes`: `{n, wrong, unjudged, ways}`, the engine's owner changes; `ways` = `{signals, fallback, nodata, rule,
  score, other: {n, wrong}}` by how each was decided (turns.mjs `st.go`; `score`: the change account of
  `changescore.mjs`, a run with `change.CHG_ON` 1; other: first owner, start, return, my own start, the climb
  display), null for an engine from before 2 Dec 2026 that does not say. A change is wrong when the
  reference turn holding its second + 5 s (else + 10 s) has another rider; on reference climbs and where no turn
  holds those seconds it is unjudged, and so is the race start (`start`, plan #1 at the roll-off: a fixed rule,
  right at the first real change).

And two for the gap warnings over the whole race (null for the old adapter and for a checkout without `gapView`):

- `gapAll`: `{early, full, crit}`, the seconds in which the windows showed a warning, by level (early or
  full) and the critical ones among them. Unlike `gapEnd` it covers the whole race.
- `dropLag`: `{n, med, p90, missed}`, per known drop the seconds from its start to the first warning
  on that rider (early or full); `missed` when there is none within 30 s (`DROP_FOUND_S`). `n` counts
  all known drops, `med` and `p90` the ones found (null when none). A known drop is the user's ruling
  of 27 Nov 2026: a plan rider 10 m or more behind the plan rider directly ahead of him with a draft
  of 60 W or less, for 2 s in a row; the drop starts at the first of those seconds and is that rider's
  only one until his gap is under 6 m again. The adapter finds them in the recorded rows alone
  (`out.drops`, `[{s, p}]`), so every checkout is measured against the same drops as long as its
  `alignedPositions` (rotation.mjs, which the gaps are taken from) is unchanged. Null without
  `out.drops` too.

The line of the main chain (signal architecture) is no figure: it takes two runs. The adapter gives it per second as
`out.line` (the plan positions out of the chain's own line, null for a checkout without
`inline.mjs`), beside `out.hang` (what the turn state showed as hanging); the comparison of the two runs
is made from those arrays, not by `score`.

And three for the road groups (null for the old adapter and for a checkout without road groups):

- `groupsMulti`: the seconds with more than one group, except within 60 s (`DISP_NEAR_HILL_S`) of a
  reference hill window (groups form on climbs for real). On an orderly ride the aim is none beyond real drops.
- `refSwitches`: how often the reference group changed: the time rider is another than the second
  before and the one before is no longer in the reference group (he is in another group, or gone). The
  time rider himself rotates with the pulls inside one group, so a plain count of `timeP` changes would
  count every change of the front; that is no switch.
- `outsideS`: my seconds outside the reference group (the gap warnings and the turn clocks of my own
  group are off then).

## Real data stays out of the repository

Recordings, plans, references and reports hold real riders. Unpack the race folder outside this
repository; the default output goes next to the input, never into the repository. Tests and
fixtures use made-up riders only.
