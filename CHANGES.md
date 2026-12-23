# Changes

What changed in Paceline, for the release notes of GitHub, GitLab and the Sauce mod store.

**Adding a line:** put one plain line under `## Unreleased` for every change a rider or a team
captain can notice, under `### Mod` (the Sauce mod) or `### Server` (the plan server). Write it
as the effect, not the commit ("Windows are invisible outside a TTT"), with made-up names only:
this file is public and the promote job refuses notes with names that must stay private. Skip
what nobody sees (tests, refactors, CI).

**Releasing:** the manual `promote` job on `next` renames `## Unreleased` to
`## <version> (<date>)` (the mod's version when the mod changed, else the server's) and starts a
new, empty one. A mod release without `### Mod` lines is refused. A hotfix on `main` adds its own
`## <version> (<date>)` section by hand. The notes of a version are its `### Mod` lines for the mod
store and both parts for the GitHub and GitLab releases (`node scripts/changes.mjs notes <version>`).

## Unreleased

### Mod

- The windows show rider names without team tags, emojis and the junk Zwift leaves on cut-off names (`Tom Baker [XYZ]` shows as `Tom Baker`, very long names end in `…`), so the Info window's text gets larger.
- In a wide Info window the letters get wider when there is room, at the same text size.
- A descent counts as a real descent after about 15 s instead of 45 s, or at once when a rider sprints forward. A sprint is a rider's jump from rolling to well over his own usual power, and riders without a weight in the plan count too. Riders who sprint past and drop back again on a descent no longer take the countdown over: while the puller rides at his usual power his countdown keeps running, and the windows show `▼` only while the order is broken.

### Server

- Continue with Google or Discord when you already have an account: if the address you keep on Create account has a Paceline account, it now gets a mail with a link and a 6-digit code instead of a refusal. Used in the browser that went to Google or Discord, they sign you in and add Google or Discord to your account, and the mail says so; opened anywhere else they only sign you in.
- After Continue with Google or Discord, a Google or Discord account that is not added anywhere yet is asked first: "I am new to Paceline: create my account" or "I have an account: add Google to it". With an account you type only its address, say captain@example.org; the mail's link or code then signs you in and adds Google. An address without an account gets a mail that says so, and nothing is made.
- "You are in no club yet." also says what to do when you have an account under another address: log out and sign in with that address, and, when Google or Discord signs in to the new account, how to get it to the other one.

## 0.3.8 (2026-12-10)

### Mod

- Every Paceline build, betas too, gets its plans from the usual plan server; another server (such as the beta server) only when you type it under Advanced, and that stays across updates.
- With another plan server than the usual one, the Info window says "Custom server: …" in its bottom line until the recording starts, and the settings say it too.
- A plan from the plan server ends when its race is over (at the latest 12 hours after its start), so the windows never start a later race with last week's plan.
- The early gap hint is grey now (the power bar's edge and the `▼ 9 m` label during your pull, the line under the clock while you rest) and never turns amber or green, and amber means the rider has really lost the wheel; your own grey hint no longer hides a gap the team needs closed.
- The countdown learns from the race: a rider who pulls about the same length each turn is counted with his own last turn instead of his planned pull, so the clock is closer further out when riders pull longer or shorter than planned.
- After a climb the countdown comes back as soon as one rider clearly leads, before the order is confirmed; the Info window shows it dim until then, unless someone else takes over and it goes quiet again.
- Gap warnings come sooner when the rider behind has lost the draft: the full warning about 1 s after the gap reaches 10 m instead of 6 s, and the early stage a few seconds before it (from 7 m), except for a rider who leaves room for the puller who has just pulled off, and for the puller himself while the rider right behind him rolls past. Short drops that close again within 5 s are now warned too.
- The countdown now switches to a new puller when he is really in the wind and the old one has dropped back: riders side by side no longer cause jumps of a few seconds, and off-plan changes show within seconds instead of after 20 s.
- Climbs and descents are recognised from how the team rides (grade, speed and draft); the route profile only helps to see them coming. On a long climb the countdown comes back as soon as the team rides its order again, not only after the top.
- The finish no longer turns the rotation off 500 m before the line: while the team rides its order, the countdown and the wheel cue run to the line, and only when the order breaks up in the last kilometre does the finish start early. In the last 2 km a gap warns only when fewer riders are left in front than the team needs for its time, and in the final sprint no gap warns.
- The Rest window keeps counting down through the last 10 seconds, so you still see where the puller stands; READY replaces the seconds after 1 s and stays until your pull begins, also with an Action window open, and only then does the window disappear.
- The info table now shows the team in its real groups on the road, each with its distance and time to the group that sets the team's time. A rider who drops out of that group sees only that gap, no more countdown or pulls, until they are back.
- The small number under the waiting clock (how long the rider in front is over his time) shows whole seconds again, not `+4.9999999999999999`.
- The puller switches more reliably: a rider who only briefly rides in front at low power, sits in someone else's draft, or rides beside the puller no longer takes over the display at once.
- In captain mode you can tick **and the puller's last 10 s against his plan** in the Info window's settings: the rider pulling then shows how far his power of the last 10 seconds is off his plan in front of his time left, `−0.5@60s` (W/kg, or watts with W picked).
- Losing the wheel no longer makes your window say you are pulling: no draft only counts as your pull when no teammate is more than 6 m ahead of you.

### Server
- Each captain now has a Paceline account of their own, with their name, and signs in each browser with a mail: "Sign in or register" on the start page asks for your address, and the mail's link or its 6-digit code (each good for 15 minutes, once; the code works on the page that asked, so you can read the mail on your phone) signs this browser in to your account and every club you are in for 30 days, renewed with every visit. In several clubs you pick one on the start page ("Your clubs", with Club or Team beside each) and switch in the footer, which offers the other clubs, Privacy and one Log out; one browser is signed in as one person. Club links no longer sign anyone in: an old link, or a browser signed in with one, shows the club with "Send a sign-in mail to c…@example.org", its captain's address (in a browser already signed in to the club, the old link just opens it); "Lost link" and "Mail me a new club link" are gone. Your account lists your browsers signed in, say "Chrome on Mac" and "Safari on iPhone", with when each signed in and was last used and "This device" on your own; End signs one out at once, End all other devices all but yours. Changing your address there changes it for every club you are in; the confirmation to delete a club goes to whoever pressed Delete. Log out now ends this browser's sign-in on the server too.
- When the server is set up for it, Discord is a way in beside the mail, which stays the backup. "Continue with Discord" on the Sign in page signs in the account it was added to, in every club of that account; a new browser signed in this way mails your address ("Chrome on Mac signed in to your Paceline account with Discord") so you can end it in your account. A Discord account added to no account signs in nobody, also when Discord gives an address that has an account. Your account shows "Discord: added on Sun 29 Nov" with Remove, or "Add Discord", which goes to Discord and back and adds the account that comes back to yours (one that belongs to another Paceline account is refused) and mails your address "Discord was added to your account"; after Remove that Discord account signs in to nothing until you add it again, and your address hears of that too. The operator view has none of it.
- When a captain can no longer get in, the operator changes that person's address (every browser of theirs is signed out, Discord and Google removed, the old address hears of it), or invites someone to the club as Club; a restored club comes back with its people, and its Club people hear of it. The operator page shows no club links any more.
- Club settings has "Get help from the operator": Allow the operator in, with an optional note on the problem, lets the operator open your club for 7 days; Stop ends it at once, and the activity notes when help was allowed, each time the operator opened the club and when it stopped.
- The operator page lists the clubs that asked for help; Open club opens one for an hour and signs nobody out, with a band "Operator view of Kettenfett RC · until 14:30" and Leave on top of every page.
- Existing clubs move over by themselves: each club's address, say captain@example.org, becomes a captain account named Captain (rename it in your account) with the Club role in every club of that address, and the club's Discord link goes with it; you sign in once, by mail or with that Discord account, and are in all of them.
- Two roles per club: Club does everything; Team works only in its teams (plans, team settings, their received plans and their lines of the activity) and sees only those teams. The activity names who did what ('Lena: Make live …').
- Club settings has People: invite a second captain as Club or as Team for chosen teams by mail or with a link (once, 7 days), change roles, remove people; a club always keeps a Club person. An invite ends when the captain who made it leaves the club or loses the Club role, so Lena cannot come back in with a link she made before.
- Your account: change your name and address, add or remove Discord or Google, end devices, log out everywhere, leave a club or delete the account. "Your account" is at the foot of every captain page and on the start page; the last Club person of a club can neither leave it nor delete the account ("Give the Club role to someone first, or delete the club"), and deleting the account is confirmed by a mail to your address.
- Register a club in your account and on the start page (your clubs, or "You are in no club yet."): a signed-in captain starts a club, say Spokesmen CC, at once with its name, the time zone (your browser's, changeable) and the riders box, no mail needed; you can have started at most 3 active clubs, and be in at most 20.
- When the server is set up for it, Google is a way in like Discord: Continue with Google, and Add Google in your account.
- Your account looks like the other captain pages when a club is open: the club's teams in the sidebar, "All teams" or "Kettenfett RC › Your account" to go back, the cards side by side on a wide screen. It shows your own address in full, "This device" by your browser, and each club's name opens that club; Leave asks first.
- "Invite someone" is now at the top of the People card in Club settings and on the club hub beside Club settings, for Club people: it opens the Invite form over the page, and a refused invite opens it again with the reason and what you typed.
- One way in: Sign in asks only for your e-mail address and Continue. Every address gets the same answer and a mail with a link and a 6-digit code (15 minutes, once); for an address without an account the page then asks "Your name", and Create account makes the account, say for mia@example.org, with this browser signed in. Someone invited does the same on the invite page and then answers "Join Kettenfett RC as Team for Rollers?".
- Google and Discord are ways in on the same page: "Continue with Google" and "Continue with Discord" sign in the account they were added to, and for anyone else open Create account with the name and address Google or Discord gave, both to keep or change. Kept as given, the account is made at once with that way added; a changed or unverified address first gets a code by mail. Nothing from Google or Discord is kept unless you keep it there, and Google's picture is never read.
- There is no separate Register page and no confirmation mail for a new club any more: Register leads to Sign in, and a club still waiting for its confirmation when this version arrives goes within 24 hours, and its link says "This link is no longer valid." at once; sign in and use Register a club.
- The start page says what Paceline and this plan server are for, why captains have an account and what Google and Discord are used for, with one button, Sign in or register. The privacy page has a section each for Google and Discord: what is read, what for, with whom it is shared, how it is protected, how long it is kept and what is never done. "Continue with Google" has Google's own look.
- Every page has an Impressum in its footer, with the operator's name, postal address and contact, and the start page says in two short lines what Paceline and this server are, with links to Sauce for Zwift and the ZwiftGopher TTT planner.
- "Continue with Discord" has Discord's logo and colour, like "Continue with Google" has Google's.

## 0.3.7 (2026-11-25)

### Mod
- The power bar shows a soft band with the range of your last 10 seconds and a shadow at your power now; 5 seconds into your pull its marker appears at your average (of up to the last 10 seconds of your pull), so it keeps still on target. In READY the bar shows the band and its shadow only, no marker. The middle line is gone: the green field is your target.
- The red ends of the power bar reach out to 30 % off your target, so a surge or the draft in READY shows how far out you are.
- New option "Numbers on the power bar" (Action window, off by default): each amber and red field shows where it begins, in your Pull target unit.

### Server

## 0.3.6 (2026-11-24)

### Mod
- Your power number in the Action window is your power as Zwift sends it (or 5 s smoothed with "5 s smoothed power"), like other live-data windows; only the bar's marker stays filtered.
- The resting fields have one Power choice in your Pull target unit instead of Power now, Power W and Power W/kg; a field set to one of those shows Power.

### Server

## 0.3.5 (2026-11-24)

### Mod
- The Info window's lines start at its top edge instead of in the middle, so a taller window grows downwards.
- With "Fields while resting" on and no Rest window, the Action window shows two of your fields and the countdown as the third, your place under it, instead of only the big countdown; the Right setting says so.
- Recordings also note other riders near the team (anonymous: no name or Zwift ID), so the analysis can tell when other teams disturbed the line.
- The settings window has its own Recordings section right below Clubs: the upload box comes first, with one line on why and "What is sent" for the full text, then your rides; while the plan server is off it says uploads are paused (and can't be ticked). Advanced keeps only the server address and recording without a plan.
- Clubs is a compact table: one row per club with the teams you ride for there (for example "Cogs, Rollers") and the day you ticked it.
- The gap warning counts every rider behind the gap ("4 riders −12 m"), not only those up to the next gap; riders already let go are not counted.
- Climbs are known from the route profile before the start, on every lap of longer races too (a climb on the second lap is no longer missed). Their places follow Zwift's lead-in and lap length; a segment that runs over a climb (a KOM, for example) belongs to the climb, and flat parts of up to 1 km inside a climb, or before its descent, do not end it.
- Your pull clock keeps running when someone rolls by for a moment; if the last puller takes the front back, his turn simply goes on.
- With only two riders left, every change is a normal change: the clock starts when the rider comes to the front.
- A rider who sat out and comes back in his planned place takes over after 3 seconds, on a climb too: the countdown no longer stalls and then jumps.
- A rider out of turn at the front counts only after 20 seconds (the plan's next after 3); there is no more 'Order ≠ plan', the countdown goes on from the new puller.
- The rotation table keeps the plan order: a rider cut off behind a gap stays dim in his place (the first one with the gap in metres), and only riders gone from the group for 30 seconds move below the line.
- On a climb the rotation runs on until the order breaks (a rider out of turn in front, a gap of 15 m); then ▲ while the climb (and its descent) lasts, and after it the windows go quiet until the order is back: a rider pulling clearly and, before the last 20 minutes, the planned change after him.
- When the countdown comes back after a climb, the puller's clock counts from his current time at the front, not from a pull before the climb or before he dropped back.
- After a climb the planned change that brings the countdown back leaves out riders sitting out, as the rotation does.
- The countdown counts 10 seconds per rider again (5 for a pull over 40 seconds) instead of learning it during the race.
- On a climb ▲ starts for a gap only when it splits the group; a rider who has not joined since the start (behind the group or far ahead of it), or one already cut off, does not start it.
- On a climb ▲ also starts for a gap right behind a rider sitting out, when riders of the line are cut off behind him.
- A rider who takes the front while the start is still settling gets his pull clock from when he came to the front, not from the end of the start; he takes over only after his usual 3 or 20 seconds once the start has settled.
- Without route data a rise counts as a real climb only after 45 seconds; a shorter rise keeps the rotation going.
- When you start your pull ahead of riders who were due before you, they sit out until they pull and your countdown leaves them out; if the last puller takes the front back, they are back in the line.
- The demo also shows a rider pulling well over his plan (your countdown waits with ≥), a rider dropping whose drop is acceptable (the amber gap band) and the 4th rider dropping (the red one, now long enough to see) and a real climb where a rider jumps the queue (▲ until the top), so you can see them before a race. Its sample plan is called "Rollers · fast demo", like a plan from the plan server.

### Server
- The privacy page says that recordings also hold anonymous rows of other riders near the team (no name or Zwift ID).
- The plan check names the teams whose current plan has the rider among its riders, so Paceline's Clubs table can show them.
- Removing a rider also removes him from the recorded changes at the front, so no recording names him there afterwards.
- Adding a team asks "When does the team race?": every week, or on single dates (you choose the date and time when you store a plan). The team settings use the same words.
- Team page: opening a plan no longer draws a blue frame around the top of its card (Safari).
- The start page shows the hand-drawn Paceline banner as wide as the box below it, instead of the small square logo.
- Team page: says the team's name and the race time once. No breadcrumb and no rhythm line above the race; plans show their type alone ("fast", "Riders on 'fast' v3", "Same as v4"); the race line says "opens 19:07" without repeating the day. Version rows show only their number and status ("v3 · 3/6 have it", the LIVE tag at the end of the live one); an opened version's card says when it was stored, with the day, and "Live since …" or "Was live …" under its table; the card's line says only what the table is held against ("Against live v3"), the table marks the changes. Plans from ZwiftGopher read "Received 19:12". The list never moves: no button beside any row (Make live is in the card), and a plan not stored yet opens its Store form in the card under the rider table; there is no Undo any more (to go back, open the version that was live and make it live). A plan not stored yet has no Make live box: its card has Make live (stores and makes it live, and asks first only during the race window while another plan is live) and Store (stores only), for plans from ZwiftGopher and uploads alike. A version not live has Make live as its card's blue main button.
- Storing a plan as a new version keeps that plan's race as it is: the race date, start time and event link are asked only for a new plan, "Store as" lists the plans of every race ahead with their day, and the buttons read "Make live", "Store", "Discard" and "Upload a file" (the club page keeps Review and store and Discard on one line on a phone).
- On a computer the team page's head is one line: the team's name with "Updated 19:16" small beside it, then "Plan on ZwiftGopher", a bordered "Upload a file" and Team settings at the right, so the races start higher; the club page keeps "Review and store" and "Discard" together at the end of each new plan's row.
- Team page: a plan's card no longer has a "What happens" block. It ends with its rider table (and the Store form), then the buttons; only what needs attention shows as a line right above them: riders a switch moves from another team, a team left with a gap, a race that would have no live plan, no start time, a new event link, "Pick a plan.". Make live's question in the race window still says when riders get the plan.
- Team page: the ⋯ of a plan no longer has "New version", and the ⋯ of a race no longer has "Upload a file for this race": a new version comes from ZwiftGopher or "Upload a file", and a new plan's race is chosen when you store it. Links to the upload page you already have keep working.
- Add a team: the start time's hint ("In Europe/Berlin. You can set it later …") stands under the time field, as in the team settings.
- A race's start time is fixed when the race is made: the time you give, else the team's start time at that moment. Changing the team's start time later moves no race already planned ("Races already planned keep their time; change one in its ⋯."). The race's ⋯ and the Store form show the race's time, filled in and required; the hint "Empty: the team's start time" is gone. Races stored before keep following the team's time.
- Team page on a computer: one row under the team's name holds "Plan on ZwiftGopher" and "Upload a file" at the left and the plan's buttons at the right, above the card: Discard · Store · Make live for a plan not stored yet, Make live alone for a version, Make live always on the right. On narrower screens the buttons stay at the card's bottom in the same order, and on a phone "Plan on ZwiftGopher" and "Upload a file" sit side by side when they fit.
- Team page: once a race's riders are getting its plan, the live version's row says so with a second tag next to LIVE: "Sending" (blue) until the start, then "Started" (amber) until the race is over; the race line no longer repeats "open since 19:00" or "started". In "Over" the LIVE tag is grey.
- Team page: a plan without a type is called "Plan" (its heading in the list, its card "Riders on 'Plan' v4", "Against live 'Plan' v3", "Store as"); riders still see the team's name. A new plan's Type is filled in from the plan's own name: "Rollers slow" for the team Rollers gives "slow" (you can change or clear it before storing).
- Club settings and Team settings on a computer use the whole width like the team page: their boxes stand side by side in columns instead of one long column, at the same text and button size as the team page.
- Settings pages tidied: Team settings shows the team's name as its title; hints are one line, with "More" for the details; the ZwiftGopher link sits next to Delete team; Club settings lists the common time zones first, shows "Who gets your plans" only when private clubs are possible, and puts Remove a rider after the records.
- Team page: the list is in boxes, "Not stored yet" (headed like a race's line, above the race it belongs to) and each race ahead in a box of its own, and from 1180 px the first box starts on the card's top line; the live version's card shows its LIVE tag (or "Not sent") in its title instead of a "LIVE · riders get this" bar at its end.
- Team page on a computer: the question of Make live and of Discard opens under its button over the plan, so the plan and the list do not move and the button stays under the mouse.
- Team page on a computer: the message after Make live or Store floats over the plan with a close button (a clean one goes by itself after a few seconds), so the plan does not move.
- Team page on a phone: the message after Make live or Store sits under the plan's title (the sheet's title and its close button stay on top) with a close button of its own; it no longer goes by itself there.
- Team page on a computer: the buttons on the row under the team's name (Plan on ZwiftGopher, Upload a file, Discard, Store, Make live) all have one size.
- Team page: a later race no longer has a "Live plan and riders" fold; its warnings stand in its box, and its live row opens the riders in the card.

## 0.3.4 (2026-11-22)

### Mod
- Chaos counter: when the order in the line breaks (riders drop, swap or sit out), the countdown goes quiet, the Info window says "Order ≠ plan", and the Rest window shows a dim `≠` instead of a countdown.
- The countdown counts how much longer your team's turns take than planned. Paceline learns it during the race (from 2 minutes after the roll-off); until then it counts 10 seconds per rider, 5 seconds for a pull over 40 seconds.
- A hand-over detector: it sees the puller ease off and the next rider come out of the draft, so the line follows the real order.
- Big narrow numbers in the Action and Rest windows (Sauce's own font); they use the whole height of the window, and the Rest clock fills it.
- New Action window option "Smaller middle field", on by default.
- New Action window option "Fields while resting": three fields (power, draft, speed, cadence, heart rate, grade) while a Rest window is open.
- Recovery fields say "power" and "draft" instead of "now" and "W".
- The gap band under your power shows in chaos too, and follows the Rest window's urgency colours.
- Action, Rest and Info are invisible outside a TTT event, background included. Click where one sits to open its settings, or press Start demo to see them all.
- A pull ends against your own target (the median of 3 riders), with an Undo and no back-hold against you.
- The plan server is asked less often after failed checks (10, 20, 40, then 60 seconds).
- A failed event lookup never ends a race that runs, and a second race in one session starts fresh.
- Closing a window releases what it held, so the other windows take over at once.
- An ended plan from a file is no plan while the plan server is on.
- The overlay reloads the plan for the plan-server setting it was loaded with.
- The settings list shows an overlay's upload at once.
- The Paceline logo and a banner for the Sauce mod store and the README.

### Server
- Races: every weekly team has its own race day, and a team can have several races ahead, each with its own live plan, date, time and event link.
- The team page is the team cockpit: the list of races and plans, one panel per pick, Make live and Undo, and Store a plan right in the row (on phones the panel is a sheet).
- A rider table with each rider's state and the plan version they hold, marked against the race's live version.
- Every version of a plan has its plan's type (weekly or special); the server writes a backup before it converts an older database.
- A plan stored as a version keeps its plan's type.
- The start page shows the Paceline logo; every page has a favicon and a touch icon.
- Plan and version are named in every Make live text, and a race that is over takes no new plan.
- Start times: the Store form's start time is prefilled, a team's weekly time never ends a race that has its own time, and a past date says the race is over.
- Dropped riders are listed at the end of the rider table, in their old order.
- Team settings: race day and start time in one card with one Save.
- Store form: the race date, start time and event link sit in a fold at the bottom, closed; its line names the race the plan joins, and it opens by itself for a special-date team or when the date needs a look.
