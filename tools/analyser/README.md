# Paceline analyser (data)

Replays real races through any engine version or setting, stores each run once and answers questions about the
runs: figures of two runs side by side, where they differ, second by second. Not part of the mod. Plain Node 22
(`node:sqlite`), no dependencies.

## Local only

Race data never leaves this machine: nothing from the data folder goes into the repository, a page, a chat or any
service. The data folder (default `race-data` next to the checkout, `--data <dir>` everywhere) holds:

- `races.json`: the races, their recordings, plans, reference, flags and sections (written by hand).
- `race-inputs.sqlite`: the recordings (names stripped), plans, references, routes and views, with the riders' Zwift
  ids, and per view a fingerprint of its inputs (below). Built by `import`; `import` rebuilds it from `races.json` and
  the files at any time (a temp file of an import stopped half way is removed by the next import after an hour).
- `race-positions.sqlite`: the same rider data by plan position only (no ids), for `sql`. Built by `import`.
- `race-runs.sqlite`: the runs, their per-second output and figures, by plan position only. It may be deleted as a
  whole; the runs are then made again. A file of an older run store (figures without `input_sha`) is refused: delete it.
- `engines/<engine>/`: the extracted engines (`git archive` of a tag or commit).

No output of `ask.mjs` holds a rider name or a Zwift id: riders are plan positions `#k`, seconds are race time
`+h:mm:ss`. `sql` reads `race-runs.sqlite` and `race-positions.sqlite` only, read-only.

## Files

- `flags.mjs`: reads `races.json` (races, recordings, flags, sections, named `references`), view ids, which view
  counts for what (`countsIn`), the sections a race's flags imply (`effectiveSections`).
- `identity.mjs`: the run identity string `<engine>|<module>.<KEY>=<value>|mode.<name>=<value>`, canonical form, parse.
- `views.mjs`: name stripping and made-up rider views (a recording re-centred on another rider).
- `inputs.mjs`: `import` into `race-inputs.sqlite` and `race-positions.sqlite`; a view ready to replay.
- `engines.mjs`: an engine named by tag, commit, branch or clean checkout; its extracted folder.
- `runs.mjs`: the run store: replays the views of an identity, stores outputs and figures, re-scores sections. The
  runner hash covers the files a run executes: `runnerFiles` follows the static imports of `runs.mjs` through `tools/`
  (`race-ref`, `ride-report`, `analyser`) and lists the `pages/src` files they import (the ride is built with this
  checkout's `plan.mjs`, `planserver.mjs` and `rotation.mjs`) without following them. The query, command and page code
  (`query.mjs`, `ask.mjs`, `refs.mjs`, `web/`) is not in it, so editing that code keeps every stored run current.
- `refs.mjs`: the reference runs, the cleanup of trial runs, `add-race`.
- `racesfile.mjs`: the one writer of `races.json` (`add-race` and the Ladder page's save): its form, indent and
  trailing newline kept, a backup first, written through a temp file and a rename.
- `changes.mjs`: the engine's owner changes of a run by distinct situation, and the page of the wrong ones (below).
- `cdref.mjs`: the countdown of two runs against the reference countdown, on descents too (below).
- `search-change.mjs`: the change score's weight search (below).
- `query.mjs`: the query functions (`ask.mjs` and the pages share them).
- `ask.mjs`: the command tool below.
- `web/`: the local pages (below): `serve.mjs` the server, `data.mjs`, `pulls.mjs` and `ladder.mjs` what it answers,
  `static/` the pages.

## A plan replaced mid-race

A race whose captain replaced the plan mid-race (a rider dropped, a plan with the others uploaded) is judged on the
plan that was live at each second only when its reference is built on the live plans: `race-ref.mjs --live-plans`, or
`add-race --live-plans` (see `tools/race-ref/README.md`). Such a reference holds `plans`, its plan stretches; the
replay (`runs.mjs`) then feeds each tick of a view the plan its own recording ran then (the recording's plan code, as
the recorder's mod had it, so two recordings may switch a few seconds apart), and on a change the engine's own plan
swap as the mod's `loadPlan` does it (`carryRotation` for v0.2.13 to v0.3.4, `carryTurns` before the engine pipeline,
`pipelinePlan` since). Without `plans` a race is replayed on the reference's one plan as before.

Positions stay plan positions: the riders of the plan the reference is built on (`planSig`, the first recording's last
plan) are `#1..#n` as always; a rider who is only in another plan comes after them (`#n+1`, ...), on every page, in `ask.mjs`, in `race-positions.sqlite` and as a made-up view of his
own. His lanes show only while he rode; after the switch he is in no plan, has no reference countdown and is never
listed below the line. The change distance (`changes`), the plan watts of the Pull page and the ladder's due rider use
the plan live at that second; the Countdown page's staircase still draws the positions on a 1..n scale, so in a
stretch whose ladder order is not 1..n the grey ladder jumps. A recording that catches up late on a plan swap runs its
own (older) plan for those seconds in its replay while the reference is already on the new one. A rebuilt reference changes the race's views' fingerprints: their figures are stale and
`run` replays them. Use it only for a real switch: a recording that ran a wrong plan for a while (another team's, as
`wrongPlanUntilS` marks it) would be replayed on that wrong plan.

## Stale and gone figures

Each view's figures are stored with the view's fingerprint at import time: the sha256 over its recording's bytes, the
rider it is seen from, the view version, the race's plans and route as stored and the reference file. When any of them
changes (a recording re-downloaded, the recordings reordered in `races.json`, a plan file or the route edited, the
reference rebuilt), the figures are **stale**: `run` replays those views of a done run, `figures` leaves them out of
the totals and marks them, `diff`, `window` and `viewcheck` say so, `refs` counts the run as stale and `rescore` leaves
them alone. Figures of a view the race no longer has (a recording dropped or added renames the views: one recording is
`T22`, two are `T22a`, `T22b`) are **gone**: shown marked `gone`, never in a total, skipped by `rescore`, never run
again and never an error. The sections and flags are not in the fingerprint: `import` re-scores the stored runs with
them (`rescore`), without a replay.

## Commands

`node tools/analyser/ask.mjs <command> [--data <dir>] [--limit <n>] [--json]`: short text tables (20 rows unless
`--limit`), `--json` prints everything. A run (`<A>`, `<B>`) is `#<id>`, `next` (the run of next's head commit), a
name of the `references` in `races.json`, or an identity. Elements: `countdown`, `puller`, `line`, `gap`, `groups`,
`signals`, `terrain`, `finish`. Exit code 0 ok, 1 error, 2 usage.

| Command | Example |
| --- | --- |
| `import`: rebuild the input files, print the counts; then, when `race-runs.sqlite` exists, re-score every stored run's section figures on the new sections and flags (as `rescore`) | `ask.mjs import` |
| `rescore`: the section figures of every stored run again from its stored outputs, without a replay; prints `{rescored, staleViews, goneViews}` (stale and gone views are left alone) | `ask.mjs rescore` |
| `runs`: the stored runs (a run of another runner version is marked stale) | `ask.mjs runs` |
| `run`: run an identity over the counted views (`--views all` or ids for made-up ones, or `--races K,K` for the counted views of those races; not both); `--set` wins over `--params`; a done run replays only its missing and stale views | `ask.mjs run --engine next --set gaps.GAP_ON_M=12 --mode signals=off --note "gap 12"`, `ask.mjs run --engine v0.2.13 --races T22,F12` |
| `figures`: the figures per counted view of two runs, totals for tuned and held-back races (`--kinds`: per section kind as well); a run with `tunedOn` is tuned on exactly those races, a run without on the races with `train` | `ask.mjs figures v0.2.13 next --kinds` |
| `diff`: the stretches where two runs differ in one element, longest first | `ask.mjs diff next "a19e52f79def\|gaps.GAP_ON_M=12" --element gap --race F12`, `ask.mjs diff '#3' '#7' --element gap --race F12` |
| `window`: one element second by second (at most 300 s) | `ask.mjs window --element puller --race T22 --from 0:41:00 --to 0:42:30 --runs v0.2.13,next` |
| `propose`: the ladder aligner's section proposals for a race (stored, never confirmed) | `ask.mjs propose --race T22` |
| `sections`: a race's confirmed sections and those its flags imply | `ask.mjs sections --race T22` |
| `viewcheck`: for a race with two recordings, each recorder's made-up view built from the other recording against his own view: the share of equal seconds per field, the median countdown difference over all seconds, and `differ n / med / p90` over the seconds where the countdowns differ | `ask.mjs viewcheck --race T22 --run next` |
| `add-race`: a new race into `races.json` (a backup copy first) and the input store; builds its reference from the recordings and plans (`--live-plans`: on the plan live at each second, see above) | `ask.mjs add-race --key T30 --recordings a.jsonl b.jsonl.gz --plans P1ABC=plans/P1ABC.json [--route route.json] [--live-plans]` |
| `refs`: the runs kept for good (v0.2.13, next's head, the named `references`, e.g. the beta a race was ridden with; no other release) and their state: `present`, `stale` (another runner, or counted views missing or stale), `missing`; without `--dry` it runs the missing and stale ones | `ask.mjs refs --dry` |
| `cleanup`: the runs to delete: trials older than 14 days or whose branch was merged into next or deleted, a release run (bare tag) that is no reference, and every run of a reference but its newest; deleted only with `--yes`, with their outputs, the unused engine folders and old `.tmp-*` folders | `ask.mjs cleanup --yes` |
| `changes`: a run's owner changes (kinds next, skip, back) by distinct situation: the tally of right, wrong and unjudged against the new owner's distance in the line, kind and way, and the change account's abreast stretches (`--races K,K` to count those races only) | `ask.mjs changes next --races T22,F12` |
| `wrong-changes`: the page of the run's wrong changes, grouped by type, each with a link to the signals page around it; written to `--out`, a `.html` file inside the data folder (a relative path is taken from the data folder, not the working folder; its folder must exist; anything else is refused) | `ask.mjs wrong-changes next --out change-score/wrong-next.html` (after a search made `change-score`), `ask.mjs wrong-changes next --out wrong-changes.html` |
| `cdref`: the countdown of run B against run A, each against the reference countdown, per view and in total, for all judged seconds and for the descent seconds (below); `--view <id>` lists that view's stretches, `--races K,K` measures those races only | `ask.mjs cdref '#102' '#104'`, `ask.mjs cdref '#102' '#104' --view F10a` |
| `sql`: one read-only `SELECT` or `WITH` query; the positions file is attached as `pos` | `ask.mjs sql "SELECT identity, status FROM runs"` |

A run with settings is named by its identity: the engine (a release tag, or the 12 hex of a commit as `runs` lists it,
here `a19e52f79def`) and the settings, `"<12 hex>|gaps.GAP_ON_M=12"` (quoted: `|` is the shell's pipe), or by its id
from `runs` (`'#7'`, quoted as well: a word starting with `#` is a comment to the shell). `diff` and `window` look at
the race's first counted view unless `--view <id>` names another (`T22b#3`, or a gone view a run still has). Stale and
gone figures are left out of the totals (see above); a view of a chaos-only recording counts for the chaos totals only.

`add-race` names a recording only by race key and index in its messages (a file name holds the recorder's name), and
keeps `races.json` in its form (array or `{races, references}`), indent and trailing newline. If the import after the
write fails, the new entry stays in `races.json`: fix the files and run `import`.

**Changes by distinct situation** (`changes`, `wrong-changes`). Many views (a recorder's own and the made-up ones of the
other riders) replay one recording, so one situation of the race is seen many times. Here a situation is counted once:
the same race, recording, 5 s bucket of the change second (`round(s / 5)`), from-rider and to-rider; `views` says how many
views saw it, the first view in the input store's order (the recorder's own) gives its figures and its link. A view of a
recording that is excluded or only for the chaos check, and one whose figures are stale or gone, is left out (listed as
`left out`). Each change is judged as the figures' `changes.wrong` do (`score.mjs` `changeFigures`): right when the
reference turn's rider at the change second + 5 (else + 10) is the new owner, wrong when not, unjudged on a climb and at
the race start. `dist` is the new owner's place in the line of the riders present, in plan order, seen from the old owner:
`next`, `next+1`, `next+2`, `far`, or `back` (the rider before the old owner). Per situation also: the ladder's due rider,
the seconds the change was held and whether the next change went back to the old owner, the new owner's power in percent
of his plan watts and his metres ahead of the old owner over the 3 s up to the change, and, for a right change, how many
seconds after the start of the reference turn it came (`lagS`). `abreast` counts the stretches (consecutive seconds with
the account's abreast term on, `x.sig.tm[8]`; each once), their seconds, how many ended in a change within 2 s and how
many of those were right; `–` for a run without the account. The page groups the wrong ones by type: `traffic / drafting`
(traffic ahead by the reference, or the new owner's draft over 30 W), `early` (his real turn follows), `interjection
followed` (he was in front by the reference for a moment, the engine went back), `interjection followed, then held`,
`blip without a reference front` and `other`. Its links open the signals page on `http://localhost:8799` (your own
server: `serve.mjs --port 8799`) with run #id on both sides and side B. The page holds positions and view ids only; like
everything the tools write it stays inside the data folder.

**The countdown against the reference** (`cdref`). A query on the stored outputs (`toMy`, `mine`, `x.terr`), so every
stored run stays current. The views are those `changes` counts (no excluded or chaos-only recording, no stale or gone
view) that both runs have; a view left out is listed with the reason (also `no terrain stored`, a run without `x.terr`).
`me` is the view's plan position. A second is judged unless the reference has it as the race start (`ctx` `start`), it
lies in the climb part of a reference hill (`start` to `climbEnd`, both in, a hill without `descentOnly`), A's or B's
live terrain shows a climb (`x.terr` with a `mode` and no `descent`), or it lies in a range `[from, to)` of the race's
`unjudgedS`. A run shows a countdown when `toMy` is a number and `mine` is not set. Class 1, on judged seconds with a
reference countdown of `me`: the error `|toMy - ref.countdown[me]|`; over the seconds both runs show the count, each
run's mean error and `B-A`, the summed difference of B's error minus A's (minus: B nearer the reference); over the
seconds only one run shows the count and its mean error. Class 2 (`own A`, `own B`): the judged seconds inside a
reference turn of `me` in which a run shows a countdown (the reference has none there, so class 1 cannot see them).
Both again for the descent seconds alone (`x.terr` `descent` in A or B). The level says little (the reference countdown
is built from plan pulls); read the difference of two runs. `--view` lists the stretches to read by hand: consecutive
seconds both show with `B-A` of one sign and at least 3 s, and those only one run shows, with from and to (`m:ss`), the
length, the summed `B-A` (or the shown side's summed error) and the descent seconds among them.

**The change score's weight search** (`search-change.mjs`, not part of `ask.mjs`).
`node tools/analyser/search-change.mjs --engine <commit> [--races F12,T12,H12,F19,T22,Z17] [--data <dir>] [--out <dir>]`
runs the baseline (no settings: the engine's defaults; today's rule only for an engine whose `CHG_ON` default is 0,
those before 3 Dec 2026) and up to 27 candidate sets of the settings module `change` on the training
races (by default the six above), each as a full engine run named by its identity,
`<12 hex>|change.CHG_ON=1|change.W_WEAK=-4` (only the keys that differ from the engine's own defaults are listed), so the
runs stay in the run store and `figures`, `changes` and the pages can look at any of them. The sets are the defaults with
`CHG_ON 1`, then one key changed at a time: `P_NEXT1`, `P_NEXT2`, `P_BACK`, `W_FRONT` and `W_POWER` times 0.5 and
1.5, `P_FAR` -2 and 2, `W_WEAK` -1 and -4, `W_ABREAST` -2 and -5, `W_DRAFTFRONT` -1 and -5, `W_COMPRESS` and `W_FROMBACK` 0 and -1, `THRESHOLD` 8
and 12, `DECAY` 0.8 and 0.95 (`P_FAR` is 0 by default, where a factor would give the default again, so it takes
the two values). A value that is the engine's default already is left out (with the defaults since 3 Dec 2026 `W_WEAK` -4 and
`W_COMPRESS` -1, so 25 sets), and a set whose identity an earlier one has is not run twice: no two sets have the same
identity. A run that is done is not run again: a search that stopped
can be started again and only runs what is missing. Expect minutes per set.

Each run's changes are counted by distinct situation (above) over the chosen races: `wrong` (every wrong change),
`rightNext` (right changes of distance `next`), `rightJump` (right changes of any other distance), `stalls` (`score.mjs`
`stalls`, summed over the run's counted views), `pullerFlat` (pooled over the same views as the `figures` totals
pool it) and `lagJump` (the median `lagS` of the right changes that are not `next`). A set **fails** when it has more
wrong changes of distance `next` than the baseline, when the median `lagS` of its right `next` changes is more than 1 s
above the baseline's (a set with no right `next` change has no lag to compare), when it has fewer right `next` changes
than 98 % of the baseline's (rounded down: the plan's next not worse), when it has more `stalls` than the baseline, or
when the old owner holding the front alone levels its account at or below `THRESHOLD` (`W_FRONT / (1 − DECAY)`, from
the set over the engine's defaults: the display can stick; known before the run, the set is run all the same). `why`
names each reason. Passing sets are ranked by `wrong`
(fewest first), then `pullerFlat` (highest first), then `lagJump` (smallest first), the failing ones follow in the
order of the list. The search ranks; the user picks the final set.

It writes `search-<YYYYMMDD-HHMM>.json` (the raw figures, tallies and the ranking) and `.md` (the baseline first, then every
set with pass or fail and why, its figures, its identity and its abreast line) into `change-score/` of the data folder, or
`--out` (a folder inside the data folder, a relative path taken from the data folder: `--out change-score/try2`; the
folder is checked before the first run, so a wrong one costs nothing).
Positions only, like everything the tools write.

## Pages

The same runs as pages in the browser: figures and where two runs differ, one element at a time, second by second.

`node tools/analyser/web/serve.mjs [--data <dir>] [--port <n>]` prints `analyser: http://127.0.0.1:8797/`. The default
port is 8797 (`--port 0`: any free port), the data folder as for `ask.mjs`. No packages, nothing from another site:
a page asks only this server. The server listens on `127.0.0.1` only and answers only a `Host` of `127.0.0.1:<port>` or
`localhost:<port>` (anything else gets 403, so a site pointed at 127.0.0.1 by DNS reads nothing). Nothing is cached and
the stores are opened per request: an `import` or `run` while it runs shows on the next request or reload. Pages show
positions (`#k`) and view ids only, no rider names, ids or recording file names; the free-text `note` of a race or
recording is never sent (a section's note and a run's note are). No answer or error text names a path: the data
folder, the repository the engines are named in and this checkout are said in words, a file in them by its name.

| Route | What |
| --- | --- |
| `/` | start page: the races and their flags, the runs (what each changes, its note), the figures of A beside B per view with tuned and held-back races apart, totals per section kind, the made-up view check |
| `/e/<element>` | element page: `countdown`, `line`, `gap`, `groups`, `signals`, `terrain`, `finish`, `rider` |
| `/e/pulls`, `/e/ladder` | the Pull page and the Ladder page |
| `/api/{meta,start,element,pulls,pull,ladder}` | the JSON the pages ask for (GET) |
| `POST /api/sections` | the Ladder page's save, the one write |

HTML gets `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
(no inline script or style, no request to another origin, never inside another site's frame). The POST needs the
token the server makes at each start (sent in every HTML page, header `X-Analyser-Token`) and a JSON body, which a
form of another site cannot send. Query, command and page code (`query.mjs`, `ask.mjs`, `refs.mjs`, `racesfile.mjs`,
`web/`) do not make runs stale: the runner hash covers only what a run executes (`runs.mjs`, the runner's root, and
what it imports; above). From code, `startServer({dataDir, repo, port})` starts the same server; its `staticDir`
option (another folder for the pages) is for tests only and has no flag.

**Controls** of an element page: race, view (the first counted one unless picked), run A (default `v0.2.13`), run B
(default `next`), the A|B toggle (key `t`) and the zoom `2 / 5 / 10 / 20 min / whole race` (drag over the chart to
zoom, double-click for the whole race). The toggle flips the engine's lanes between the runs on one y scale per lane,
so nothing rescales. The reference's lanes (the recording's own truth) are the same on both sides. Above the chart a
marker row marks the seconds where A and B differ in any per-second field the page draws (more fields than
`ask.mjs diff` compares for the element; click a mark to jump there), and the chart's top lane shows the race's
sections. Under it every page (the element pages but `terrain`, which has them among its own, the pull page and the
ladder) shows the terrain: the reference's hills as a band and the altitude in metres (the view's own, the
recorder's where the view's rider has none), to read the other lanes against. Race, view, runs, side and window are
in the URL. A run that cannot be had (no run store, unknown name, no
run of `next` yet, the view not in it) is that side's error; the other side still draws.

| Page | Shows |
| --- | --- |
| `countdown` | the plan ladder (who the plan had due, as on the ladder page) above who really led (reference front) and the puller the windows show, the three also as one staircase (ladder grey, front dashed, puller red: a blip is a red spike off the stairs), provisional, countdown to my pull beside the reference countdown of my position and their difference (the score's countdown error, every second outside my pull), my pull and its elapsed time, chaos |
| `signals` | the change signals the turn clocks wait on before a new front rider becomes the puller, beside the plan ladder, the front and the puller (and their staircase), and how each owner change was decided (band: signals agreed, the fallback (8 s for the plan's next, 20 s for anyone else), no data so today's rule, signals off or a real hill, the change account's points (`score`, a run with `change.CHG_ON` 1), or another kind such as a first owner); for such a run four more lanes, also in a window where nothing waits (empty and off there): `change score` (the account's points while a change waits, its threshold dashed: the one the run stored, else the identity's `change.THRESHOLD`, else the default 10), `weak power`, `draft at front` and `abreast` (its terms on; missing for a run without the account: the server sends per side whether the stored run has a score or a change made by it anywhere in the view, so a run of an engine with the account on by default, whose identity has no `change.CHG_ON`, draws them too; `change.CHG_ON=1` in the identity counts as well); the start page counts the wrong changes and those of them made by the fallback (judged by the reference turn 5 s on, not on climbs; '–' for an engine from before 2 Dec 2026, which does not say how it decided) |
| `line` | who the engine takes out of the line, shows below it or hanging, who a gap cut off, the reference's traffic, my gap to the wheel, each rider's gap |
| `gap` | the gap warning (stage, the rider behind the gap, his gap, power and draft), the reference's drops, each rider's gap |
| `groups` | the road groups the engine sees, the reference group, the time rider, each rider's group |
| `terrain` | the reference's hills and context, my grade and altitude, the climb display and the live terrain behind it |
| `finish` | my distance from start and line, the race end, the finish mode and its score and cause |
| `rider` | the recording's own rows (power, draft, speed, gap, distance per position, my grade); no run, no toggle |
| `pulls` | the reference's pulls of a race and view with the **false pulls** of A and B, and for a pull picked a window (20 s before to 10 s after) with the race's sections, power against plan watts, draft, gaps, the front and the shown puller |
| `ladder` | the aligner's section proposals, your confirmed sections, the sections the flags imply (grey), the plan's pull ladder over the real changes; drag to add a section, accept or dismiss a proposal, move, relabel or delete one, then Save |

A **false pull** is a stretch inside a reference turn where the engine shows a puller who is neither none nor the
turn's rider, for at least 3 s (`FALSE_MIN_S`) in a row with one rider. The time around the turn's start is left out:
a second is not judged in `[turn start - 3 s, turn start + 10 s)` (`RUN_ON_S`, `CHANGE_ALLOWANCE_S`). From 11 s on
(`STALL_S`) it is also a stall. The list marks each as `A` (only A was wrong there), `B` (only B) or `both`
(overlapping false pulls of both are one row). This stall mark is not the figures' `stalls` count: `score.mjs` counts
a stall from the turn's first second, with no allowance, and over any wrong rider shown (one rider or several in a
row), so the two can differ.

**Ladder save** (`POST /api/sections`) replaces one race's whole `sections` list in `races.json`: kinds `chaos`,
`hill`, `downhill`, `wrongPuller`, `source` `proposed` or `hand`, an optional note. A section holds the seconds
`fromS <= s < toS`, so it may end at the race's end (`0 <= fromS < toS <= N`), no two overlap. An accepted proposal is
`proposed` while it keeps the aligner's seconds and kind; moved or given another kind it becomes `hand` (a note alone
keeps it `proposed`). A section taken from a
proposal stores the aligner version in `sectionsAligner` (a proposal holds `fromS <= s < toS` as a section does,
aligner version 2; stored proposals of version 1 are not used, the page computes them again). Before anything is
written it checks the sections, that `races.json` is the same as the input store holds it, its sections too (a hand
edit not imported yet, such as a section typed into `races.json`: refused with "run import, then save"), and that the
race's sections are still the list the page loaded (another tab saved since: refused, reload). Then a backup
`races.json.bak-<yyyymmdd-hhmmss>` is made, the file is written through a temp file and renamed (array or
`{races, references}` form, indent and trailing newline kept), the race's row in the input store is updated, and
every stored run's section figures are re-scored (as `rescore`, no replay). If only that re-score fails, the save
stands and the page says so: run `ask.mjs rescore`. A refused save leaves the files as they were and the edits stay
on the page. Nothing else in the pages writes `races.json`.
