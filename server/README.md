# Paceline plan server (0.5, the team page)

Captains: how to use the plan server is in [the guide](../docs/guide.md#for-captains). This file is
for running and developing the server.

A small web server for the Paceline mod. A **club** (circle) keeps its teams' TTT plans: a team
captain's planner export is stored as a **plan** in one of the club's teams, and each rider's
Paceline mod asks the server which plan it should ride. The server also takes the mod's session
recordings, per club.

Node 22, `node:http` only, no npm dependencies. It validates and strips plans with the mod's own
`pages/src/engine/plan.mjs`, so plan codes are the same as in the mod.

Captains work in a browser: each has an account of their own, made on the one Sign in page
(`/signin`) with their address or with Google or Discord, and signs in each device with a mail to
that address (a link or a code), with Google or with Discord; signed in, they register a club at
`/new-club`, and plan
on ZwiftGopher or upload the
planner's JSON export there. A team races in
**races**: a race is one date of the team with its start time, its event link and one **live
version** (what riders get), and a team may have several races ahead (its weekly race and an extra
one on a Sunday, say). A race may have a few plans ("Rollers", "Rollers · slow"); every Store of a
plan is a new **version** (v1, v2, …), the versions are kept (up to 20 per plan), and any version of
any plan of the race can be made live. Everything about a team's races is on one page, the **team
page**: the races with their plans and versions on the left, the rider table of what is picked on the
right, marked against the race's live version. The operator has a page of their own (`/admin`).
Every page is server-rendered HTML with forms; the captain pages need one first-party script, and
Make live and the team page's rows work without it (see Pages). `/privacy` is the binding text on
what the server keeps; this README only describes it.

## What it does

- Keeps each team's **races**. A race has its date, its start time (pinned when the race is made:
  the time given, else the team's start time then; user, 23 Nov 2026), an event link if the captain set one, and **one live version**:
  two races of a team each have their own, and riders get each race's live version for that race. A
  race is **over** 2 hours after its start; riders still get its plan for 2 more hours, and its
  plans are kept for 7 days after its date, then deleted.
- Keeps the **versions** of each plan (up to 20; at 20 the oldest one that is not live goes) and
  makes any of them live; there is nothing to restore and no Undo (a wrong switch is taken back by
  Make live of the version that was live). The team page shows every version's riders marked
  against the race's live version.
- Answers the **plan check** `GET /api/v3/rider/<zwiftId>`: which clubs list this rider, which plan
  he rides, and, from 30 minutes before the start, the plan itself.
- Keeps **private clubs** hidden from everyone who does not hold the club's rider code.
- Takes plans **pushed from ZwiftGopher** (`POST /api/v3/push`, proof of concept): the team page
  links to the planner with a short-lived token, the planner posts the plan back, and it waits
  in the team's inbox until the captain stores it (see "ZwiftGopher push").
- Tells old 0.2.x mods to update (**notice**): there is no compat mode (hard cut, 17 Nov 2026).
- Accepts **recordings** per club, refuses heart rate and cadence, drops riders outside the team's
  plans (a tick's anonymous `traffic` rows, the other riders near the team without name or Zwift
  ID, are stored as they come), and enforces quotas and a retention time.
- Keeps its state in one SQLite file and writes a **database dump** every night.

## Data flow

The mod sends the rider's Zwift ID, the club ids the rider joined, the mod version and, from inside
a Zwift event, the event's start and id. The server answers from memory. For the Zwift IDs a club lists in its plans the server keeps a
small record of the last check (time, plan code, mod version, in event or not, event id) for 14
days, so the club can see who has the right plan. A plan's content (rider names, Zwift IDs, weight,
order, pull times and pull watts, colours) goes only to a rider who is listed in it, only from inside
his race and only from 30 minutes before the start; for a private club only with its code.
Height, FTP and the planner's other fields are never stored in a plan, and never go to a rider. The
one exception is a plan's ZwiftGopher link (below): it encodes the whole plan as the planner has it,
FTP and height included, and is kept beside the plan for the captains' own pages only. The privacy
page (`/privacy`) is the binding text.

The mod says the same in its settings: "When you are in a Zwift event, and when you open these
settings, Paceline sends the plan server your Zwift ID, the clubs you ticked, the codes of private
clubs you added, your event's start time and id, your plan code and the Paceline version. A club you
ticked sees when you last checked."

**The lookup by Zwift ID.** Line-ups are public on ZwiftPower, and the check takes a Zwift ID in the
path, so anyone who knows an ID can ask which open clubs list it and sees the label, team and start
time of the plans that list it. A plan's content (names, Zwift IDs, weight, order, pulls) goes only
to a check in its race from 30 minutes before the start. A private club shows nothing without its
code. Weight is in the plans for W/kg.

## Pages

All pages are server-rendered HTML with plain forms and two functional cookies, `__Host-pl_me` (this
browser's sign-in) and `__Host-pl_at` (the club it works in; Several clubs, below), plus the
short-lived flash cookie, below, the two short sign-in cookies under Sign-in and devices and
Discord and Google, and in the operator's browser only the operator cookie of Open club, under Operator page.
The club cookie of before, `__Host-pl_club`, is only read (its devices become the sign-in once, Sign-in
and devices; old club links) and cleared.
The captain pages need one first-party script, `/static/app.js`: it swaps the
team page's panel in place, redraws the Store form when a choice changes, opens the confirm strips
in place and does the guarded reload. Every row of the team page is a plain link to the page with
that row picked, which the server draws in full; Make live and every
action that asks first work without it, as a plain POST answered by the server's confirm page; the
captain pages say in a note that they need the script (the team page's note says what works without
it: whole pages per row, and a changed Store form's first Store showing what happens). The public
pages and `/admin` have no script, with one exception: Register a club (`/new-club`, signed in)
loads `/static/app.js`, which sets the time zone select to the browser's zone. The public pages
(start page, sign in, the name page, Create account, the `/m/`, `/s/`, `/t/` and `/i/` pages, privacy,
Register a club) look like the captain pages: cards, buttons
and fields from the same stylesheet, light and dark; `/admin` keeps its plain look. Every state change is a POST from the same site; no GET changes anything,
so link previews and mail scanners do no harm. Pages carry `noindex`, `Referrer-Policy:
no-referrer` and a neutral title.

<p>
<img src="../docs/images/public-home-390-light.png" width="260" alt="The start page at phone width, signed out: the hand-drawn Paceline banner, then a card headed Paceline with two lines: Paceline is a Sauce for Zwift mod, a team time trial (TTT) coach that shows each rider their pulls and turns in the race; this server holds the team plans made with the ZwiftGopher TTT planner and sends them to the mod. Under them one blue button, Sign in or register, and Privacy and Impressum in the footer">
<img src="../docs/images/public-signin-390-light.png" width="260" alt="The Sign in page at phone width on a server with Google and Discord on: the heading Sign in, the line Enter your e-mail address. We mail it a link and a code: they sign you in, or make your account if you have none yet., the field E-mail address, the blue button Continue, then Continue with Google in Google's own look, white with a grey border and the colour G logo, and under it Continue with Discord in Discord's look, blurple with white text and the white Discord logo; Paceline, Privacy and Impressum in the footer">
</p>

| Path | What |
| --- | --- |
| `/` | signed out: the start page Google's brand check reads: the banner, the heading "Paceline", what Paceline is (a TTT coach for Zwift, a mod for Sauce for Zwift), what this server does (the team plans; riders need no account), why captains have an account and what Google and Discord are used for (they only say which account it is, and suggest a name and address for a new account), one button "Sign in or register" (to `/signin`) and the footer's Privacy; no way button and no script. A browser signed in goes straight to `/manage` (303) when it has a club to work in (the one `__Host-pl_at` names, or the person's only club); in several clubs with none chosen it shows "Your clubs", each club by name with the person's role there and Open (a POST to `/switch`), Register a club, Your account and Log out; in no club "You are in no club yet." with Register a club (the primary button), Your account and Log out (Several clubs, below). An `__Host-pl_at` naming no club of the person is cleared. A browser whose club cookie holds only old club links gets "Sign in again": each of their clubs by name with "Send a sign-in mail to c…@example.org" (its first Club person), and the cookie is cleared |
| `/register` | the Register page of before (a bookmark, a form left open at the deploy): any method answers 303 `/signin`; nothing is stored, mailed or counted |
| `/m/<token>` | the club links of before (they sign in nobody: Sign-in and devices, below). A GET shows a page with one button and changes nothing. An old link of an active club names the club and offers "Send a sign-in mail to c…@example.org", its first Club person (a POST under Sign in's per-client limit, with Sign in's neutral answer); a club without one offers Sign in instead; in a browser signed in as a person of that club, its GET and POST make it the club worked in and go to `/manage`, and nothing is mailed. Every other link (unknown, expired, or a pending club's registration link of before, which starts nothing) gets the Sign in page with "This link is no longer valid." (404) |
| `/switch` | POST only, from the club picker and the captain pages' footer: `club=<id>` of a club of the signed-in person becomes the club worked in (`__Host-pl_at`), then `/manage`; any other id changes nothing and goes back to `/` |
| `/logout-all` | POST only: Log out, for the picker and pages left open (as `POST /manage/logout`): ends this browser's device on the server and clears both sign-in cookies, then `/` |
| `/signin` | Sign in, the one way in: "E-mail address" and Continue. The POST answers "A mail is on its way to that address. Open its link, or type its code below." with a field for the code, the same for every address and before any lookup; then every address gets the one sign-in mail, "Your Paceline sign-in": an address with an account (any case; also one not yet confirmed) at its stored spelling, under the budget `signin`, a new address as typed, under the budget `new`, its request carrying `create` (Sign-in and devices, below). Under the form "Continue with Google" (Google's own button: its standard colour "G" from Google's download bundle, white with a grey stroke, `#131314` in dark mode) and then "Continue with Discord", each while it is on |
| `POST /signin/code` | the 6-digit code from the mail, typed on the page that asked (its `__Host-pl_ask` cookie): signs in this browser and goes to `/manage` (or back to the invite page the sign-in was asked from: People and invites, below); for a new address it answers the name page instead (below). A wrong one: "That code is wrong or has expired." (400); after 5 wrong ones the request is dead: "Too many wrong codes. Ask for a new mail." |
| `POST /signin/name` | the name page of a new address (the answer to its used link or code: "Create account", the address as text, "Your name", its proof hidden; there is no GET of it): "Your name" (1 to 60 characters, else the page again with the reason, 400) and Create account make the account, its address confirmed as typed, sign in this browser and go to `/manage` (the no-club page) or the invite page. The proof works once, for 15 minutes from the link or code (in memory, at most 200); sent twice, with the back button or too late: "This page has expired. Start again." on the Sign in page (400), nothing made |
| `GET`/`POST /signin/new` | Create account back from Google or Discord (Discord and Google, below), three pages, each a GET that changes nothing: the question ("Continue with Google", "I am new to Paceline: create my account" and "I have an account: add Google to it" as two equal buttons), `?as=new` (New account: "Your name" and "E-mail address" prefilled with what the way suggested, both changeable) and `?as=have` (I have an account: "Add Google to your account", one empty address field); a GET without a live registration goes to `/signin`. The POST with `as=have` reads the address only; any other `as` or none is New account. Without a live registration (10 minutes, once; sent twice, back button, too late) the POST answers "This page has expired. Start again." on the Sign in page (400) |
| `/s/<token>` | the sign-in mail's link: a GET shows one button, "Sign in this device", and changes nothing; its POST signs in the browser that opened the link and goes to `/manage` (a new address: the name page). A link that has expired or was used: the Sign in page with the reason (404) |
| `/lost` | the Lost link of before: GET and POST answer 303 to `/` (old forms and bookmarks) |
| `POST /discord/start`, `GET /discord/back` | Discord (Discord and Google, below): the start (`purpose` `continue` or `link`; the purposes of before, `signin`, `register` and `create`, from pages left open at the deploy, are read as `continue`) goes on to Discord with the flow's state in the cookie `__Host-pl_dc`; the return does what the start was for. 404 while Discord is off |
| `POST /google/start`, `GET /google/back` | Google, the same (Discord and Google, below). 404 while Google is off |
| `/t/<token>` | confirmations: a person's address change (first by the current address, then the new address confirms itself; a new address another account has meanwhile is refused, 409), a person's Delete account (refused, 409, while it is the last Club person of an active club: "Give the Club role to someone first, or delete the club"; else it leaves every club, a pending club it alone is in goes, and its row goes with its devices; "Your Paceline account is deleted.") or a club's deletion (by the address of whoever pressed Delete, and only while that person still has the Club role there, else 409; a Remove, a Leave or a role other than Club drops that person's delete links of the club in the same write, so the link is dead (404) and stays dead when the Club role comes back) |
| `/i/<token>` | an invite (People and invites, below): a GET asks "Join Kettenfett RC as Team for Rollers?" and changes nothing; signed in, with Join (its POST, same origin: the person joins with the invite's role, `__Host-pl_at` is that club, then `/manage`), or "You are already in Kettenfett RC." (a Team member of the club opening a Club invite is asked "Join Kettenfett RC as Club?" and its Join makes them Club); not signed in, with the Sign in page's address field and Continue (a POST to `/signin` carrying the invite) and, while each is on, Continue with Google and Continue with Discord, which all come back here, a new address through the name page or Create account first. A link that is used, withdrawn or past its 7 days: "This invite is no longer valid. Ask the club for a new one." (404) |
| `/i/<token>/account` | the invite page's Create account form of before: any method answers 303 `/i/<token>`, nothing stored or mailed |
| `/new-club` | Register a club for a signed-in person (account.mjs; without a sign-in a GET goes to `/signin`, a POST gets 403): club name, time zone (the server's zone selected; the page's script, `/static/app.js`, moves a freshly drawn select to the browser's zone when the list offers it) and the riders box, no address. Closed ("Registration is closed.", no form) unless the registration switch is open, mail is on and the server has room for another active club. The POST (same origin) checks the fields, 3 new clubs a day per client address, the server's room, and the person's own limits: at most 3 clubs it started that are still active ("You have started 3 clubs; that is the most.", 409; a club it joined by invite does not count) and at most 20 clubs (409). Then the club starts at once, active, with the person as its Club person and starter, `__Host-pl_at` is it, then `/manage`; no mail. A refusal draws the form again with what was typed. Linked from the start page's club picker and no-club page and from Your clubs in Your account |
| `/account` | Your account (account.mjs), the signed-in person's own page, the same from every club; it needs no script: the name (Save name), the person's own address in full with Change e-mail, the ways in (mail; while each is on, "Google: added on <day>" with Remove or Add Google, and the same for Discord), the devices ("This device" on this browser's; End, End all other devices, Log out everywhere), the person's clubs with its role, each club's name a POST to `/switch` (the open one "open now") and Leave (it asks first), its activity (the newest 6, the rest folded) and Delete account; Register a club under its clubs. With a club open (the one `__Host-pl_at` names, or the person's only club) it is a captain page of that club, drawn as the club settings: the sidebar with the club's teams (a Team person's only), "All teams" on phones and "Kettenfett RC › Your account" from 1024 px, the cards in columns from 1180 px, the footer with Your account marked; with none open it is a public page. Only this browser's own sign-in (`__Host-pl_me`) opens it, never the operator cookie: without one a GET goes to `/signin`, a POST gets 403. A real GET renews the device as a captain page does. Linked from the captain pages' footer and the start page's signed-in states |
| `POST /account/name`, `/account/email` | the name (1 to 60 characters); Change e-mail (`email`): a confirmation to the current address first (`/t/`, above). Each answers 303 `/account` with a flash kept for the person |
| `POST /account/device/end`, `/account/device/end-others`, `/account/logout-all` | End (`device=<id>`, the device's id, never its token) signs that device out at once (this browser's own: both sign-in cookies go, then `/`); End all other devices all but this browser's; Log out everywhere every device of the person, this one too, then `/`. Each logs on the person and sets its `idleFrom` |
| `POST /account/discord/remove`, `POST /account/google/remove` | Remove (Discord and Google, below): the link goes and the address gets "Discord was removed from your account" (or Google; best effort) |
| `POST /account/leave` | Leave (`club=<id>`, `confirm`): without `confirm=1` it asks first ("Leave Kettenfett RC?", in the open club's frame or as a public page) and nothing changes; with it the membership goes, the club logs "Left the club" by the person, `__Host-pl_at` is cleared when it named that club; the last Club person is refused (409, "Give the Club role to someone first, or delete the club"), checked in the same write |
| `POST /account/delete` | Delete account: refused (409) for the last Club person of an active club; else a confirmation to the person's address (`/t/`, above) |
| `/manage` | the club hub: what to fix, plans waiting, the races (Captain pages, below) |
| `/manage/team/<slug>` | the team page (Team page, below; `?r=<race date>`: that race's live version, whichever it is): the list (every race still to race, nearest first, each with its race line and its ⋯; the plans not stored yet under "Not stored yet"; the race's plans, each with its ⋯ and its versions; the races that are over in the "Over" fold; "How races work") and the panel, one card (with nothing picked the nearest race's live version, its riders). `?v=<version id>` picks a version: the card shows its rider table against the race's live version and Make live; `?e=<entry id>` picks a plan not stored yet: its Store form and its table. Every row links to the page with its selection and the fragment `#panel`; a version or entry that is gone draws "This version no longer exists." or "This plan is stored or no longer here." in the panel. With `panel=1&tv=<team version>` the server answers the panel alone (the script's swap; 409 when the team changed since `tv`). With `PUBLIC_URL` "Plan on ZwiftGopher" with the quiet "Upload a file" under it, else "Upload a plan" |
| `/manage/team/<slug>/plan/<id>` | redirects to (303) the team page with the plan's live version, else its newest, picked (`?v=<id>#panel`; any version id of the plan works); a plan that is gone to the team page; a team that is gone answers 404. The plan page went with 0.5 |
| `/manage/team/<slug>/settings` | rename, race day and time (rhythm and start time, one Save), New ZwiftGopher link, delete the team (the Club role's); never reloads |
| `/manage/new-team` | add a team (the Club role's) |
| `/manage/upload?team=<slug>[&plan=<id>][&date=<date>]` | the upload page: the planner's JSON file, its field labelled "ZwiftGopher JSON export" (or pasted, folded), no text export; Continue goes on to the team page with the plan picked (`?e=<id>#panel`), its Store form open; never reloads. `plan` ("Upload for Sprockets" when its race has one plan) preselects that plan, `date` ("Upload for Sprockets") that race; the plan ⋯'s New version and the race ⋯'s "Upload a file for this race" went (user, 23 Nov 2026), and their links already handed out still work |
| `/manage/inbox/<id>` | redirects to (303) the team page of the entry's team with the entry picked (`?e=<id>#panel`); an entry that is gone, or one of no team, answers 404 (403 for a role that may not work on it: Roles, below). `POST /manage/inbox/<id>` is Store (Upload and Store, below): it answers 303 |
| `POST /manage/live` | Make live of a version (the action bar of its card); it lands on the team page at the race's live pointer, `?r=<race date>#panel` (the version now live, and whichever is live at a later reload; a refusal keeps its version picked, `?v=`; Make live, below). `POST /manage/live/undo`, the Undo of a page drawn before Undo went (23 Nov 2026), answers like `/manage/undo`: the page was out of date, nothing changes |
| `POST /manage/race` | the race ⋯: `action=when` moves the race to another date or start time with all its plans (asks first), `event` sets its event link, `unlink` removes it; a race that is over takes none |
| `POST /manage/plan/rename` | the plan ⋯'s Rename: a new type for every version of the plan (the label stays the team's name plus the type) |
| `/manage/settings` | club settings: name and zone, People (People and invites, below; `?invite=1`, the hub's Invite someone, draws its Invite overlay open), private club, get help from the operator, remove a rider, recordings, activity, delete the club; for a Team person People with names and roles only and its teams' activity (Roles, below). The person's own address, Discord and devices are on `/account` |
| `POST /manage/people/invite`, `/manage/people/withdraw`, `/manage/people/role`, `/manage/people/remove` | the People card (People and invites, below): Invite (`role`, `teams`, `email` optional), Withdraw (`invite`, its id), a member's role (`person`, `role`, `teams`), Remove (`person`; asks first without `confirm=1`). The Club role's; 403 in the operator view |
| `POST /manage/support`, `POST /manage/support/stop` | the club settings' "Get help from the operator": Allow the operator in (`note`, optional, one line of at most 200 characters) for 7 days, or renew it; Stop ends it (Operator page, below). The captain's only: 403 in the operator view |
| `POST /manage/logout` | Log out (the footer): ends this browser's device on the server and clears both sign-in cookies, then `/`; honoured with or without a club open. 403 in the operator view |
| `POST /manage/operator/leave` | Leave in the operator view's band: the operator cookie goes and its session ends, then `/admin` (same site only) |
| `/static/app.css`, `/static/app.js` | the captain pages' stylesheet and script; each has an ETag of its content, and a link with the matching `?v=` is cached for a year |
| `/static/banner.png`, `/static/favicon.svg`, `/static/apple-touch-icon.png` | the Paceline banner (start page only, as wide as its card; `docs/images/banner.png` at 832 px) and the icons every page links; from `server/assets/`, cached the same way |
| `/admin` | the operator page (below) |
| `POST /admin/person/address`, `POST /admin/invite` | Change address (`pid`, `email`) of a person, Invite as Club (`cid`, `email`) to an active club (Operator page, below) |
| `POST /admin/restore`, `POST /admin/purge` | Restore (`cid`, and `email` when no Club person is left) of a deleted club, Purge (`cid`, `confirm`) (Operator page, below) |
| `POST /admin/open` | Open club (`cid`) of a club whose help request runs: the operator view of `/manage` for an hour, no sign-in made (below) |
| `/admin/recordings?cid=<cid>`, `/admin/recordings/file`, `/admin/recordings/race` | an active club's recordings for the operator to download (below, Recordings for analysis) |
| `/privacy` | what is kept, who sees it, for how long and where it is processed; signed in a back bar to `/manage` |
| `/imprint` | the Impressum: the lines of `IMPRINT` and `PRIVACY_CONTACT`; linked from every footer |

**Several clubs, one person.** A captain has one account (a person: name, address, devices) and may
be in several clubs, each with a role (Club, or Team with its teams). One browser is signed in as one
person: `__Host-pl_me` holds one device token of that person, `__Host-pl_at` the id of the club it
works in (not secret: every request checks that the person is still in that club). The captain pages
act on that club; without one chosen, the person's only club; with several and none chosen, `/`
shows the club picker and `/manage` goes there (a POST then answers 403 "You are not in this club any
more. Pick a club on the start page." and changes nothing; so does a page left open after the person
left the club `__Host-pl_at` names, when it has several clubs left; with one left, that one opens).
The captain pages' footer (at the bottom of the sidebar from 1024 px, at the end of the hub and the
club settings on a phone) lists each other club of the person, by name, as a button that posts its
club id (never a token) to `/switch`, then Your account (`/account`), Privacy and one Log out (the
operator view has only Privacy). Every captain page names its club
(the hub's heading, the right side of the top bar, the kicker, or from 1024 px the breadcrumb), and
every form that posts to `/manage` carries the club it was drawn for (a hidden `club=<id>`). The
server acts only when that is still the club worked in: a page left open from another club (the
captain switched in another tab) gets 409 with the open club's teams and "This page was for another
club", and nothing changes; a form without the field, as out of date. Log out ends this browser's
device on the server and clears both cookies. Signing in as another person ends this browser's
device of the person before on the server. A deleted club leaves its people signed in to their other
clubs. A Cookie header that names a cookie twice counts as none.

**Roles: Club and Team** (captain accounts, 1 Dec 2026). Each member of a club has one role there.
**Club** does everything, in every team. **Team** works only in its teams (`members[].teams`): their
team pages and settings (name, race day and time, New ZwiftGopher link), their plans (upload, Store,
Make live, delete, rename, the race ⋯, unpin), the plans received for them (Store, Discard) and their
lines of the activity; it sees only those teams (the hub, its to-dos, received plans and race tables,
the sidebar, the Store form's team choices) and has no "Add a team" and no Delete team. The club's
name, zone and unit, the rider code, adding and deleting teams, Remove a rider, the recordings,
support access, the full activity, Delete club and the plans received with no team are the Club
role's; in Club settings a Team person sees its teams' activity only (its own address and devices
are on `/account`, as everyone's). A
Team person with no team left (its last one was deleted: Delete team takes the team out of every
grant and invite in the same change) sees "No team is shared with you yet". The operator view acts as
the Club role (what is barred there stays barred). The check is one place, `allowed(who, action,
team)` (`members.mjs`) with the principal as it is when the request arrives (for a form: after its
body), and every captain route goes through it: a form by the role table `FORM_ROLES`
(`manage.mjs`; `roles.test.mjs` fails for a form without a rule), the GETs of a team's pages
(`team`), the upload page and its POST (`plan`), the new-team page (`teams`), the inbox routes
(`inbox` in the entry's team; a Store also `plan` in the team it stores into). A refused request
answers 403 with the hub as the role sees it and "Not allowed in your role", and changes nothing; so
does a page left open after the person lost that team.

| Form | Rule (action, team) | Team role |
| --- | --- | --- |
| `POST /manage/live`, `/manage/plan/rename`, `/manage/race`, `/manage/sheet/delete`, `/manage/sheet/unpin` | `plan`, the form's `team` | in its teams |
| `POST /manage/team` with `action` `add` or `delete` | `teams` | no |
| `POST /manage/team`, any other `action` (rename, rhythm, start, kind, push-link) | `team`, the form's `team` | in its teams |
| `POST /manage/club` | `club` | no |
| `POST /manage/code` | `code` | no |
| `POST /manage/rider/remove` | `rider` | no |
| `POST /manage/logs/delete` | `records` | no |
| `POST /manage/support`, `/manage/support/stop` | `support` | no |
| `POST /manage/delete` | `delete` | no |
| `POST /manage/people/invite`, `/manage/people/withdraw`, `/manage/people/role`, `/manage/people/remove` | `people` | no |
| `POST /manage/live/undo`, `/manage/plan/back`, `/manage/undo`, `/manage/upload/preview` | none: they change nothing | yes |
| `POST /manage/upload?team=<slug>` | `plan`, the form's `team` | in its teams |
| `POST /manage/inbox/<id>`, `/manage/inbox/<id>/discard` | `inbox`, the entry's team; Store also `plan`, the form's `team` | in its teams; an entry of no team: no |

The activity names who did each line: a log line written by a person's request carries `by: <pid>`
(`store.change(cid, fn, {by})` stamps every line `fn` added; `manage-page.mjs actingAs` gives the
captain routes a store that passes it), and the page shows "Lena: Make live 'Rollers v2'" with the
person's name now; a line of a person who no longer exists, and every older line, reads without a
name. A line that names another person (`whom`: a role change, a removal) names it by its name now,
or "someone" once that person is gone.

**People and invites** (captain accounts, 1 Dec 2026). The club settings' People card lists every
member with its name, its role ("Club", "Team (Rollers, Sprockets)") and "(you)" on the signed-in
person's row; the Club role also sees each address, and has the forms (`manage-people.mjs`): Change
role and Remove on every row but the last Club person's, "Invite someone" in the card's head, and
"Open invites" (role, address masked or "link", the day it ends) with Withdraw. A Team person sees
names and roles only, no address and no form; the operator view sees the Club role's card read only
(its POSTs answer 403), and neither has an Invite button, here or on the hub. Invite someone opens
the Invite form in a native popover (no script needed to open or close it; Esc and Close close
it); the hub's Invite someone (the Club role's) goes to `/manage/settings?invite=1`, and a refused
invite draws the settings with the typed values, both with the popover marked `data-open`, which the
script shows on load (without it the page's flash says why and the button opens the form). Invite
takes a role, for Team at least one team, and an optional address. The link `/i/<token>` (22
characters) works once, for 7 days; the club keeps only its hash, `{hash, id, role, teams, by,
createdAt, expiresAt, to}` in `invites`, and a Delete team takes the team out of every invite (one
left with none goes). Without an address the answer is a page with the link, shown this once (no
later page, log or URL holds it). With one the server mails it ("Paceline: join Kettenfett RC",
"Lena invites you to Kettenfett RC on Paceline as Team (Rollers).", the link, "The link works once,
for 7 days."; budget `other`), stored first and taken back with its log line when the mail is
refused (the settings answer 503 with the Invite overlay open again, the reason and the typed
values), and the flash says "Invite mailed to m…@example.org". Who opens the link is never checked
against that address: a captain may forward it, and the activity names who joined. Join is one write
of the club: the invite goes, the member comes in with the invite's role ("Mia: Joined as Team
(Rollers)"); a refusal (the club has 20 people, the person is in 20 clubs, a failed write) changes
nothing and the invite stays usable. A Team member of the club who opens a Club invite (a captain's,
or the operator's after a restore) is asked "Join Kettenfett RC as Club?" and Join makes them Club in
the same one write ("Mia: Role changed: Mia is now Club"); any other member gets "You are already in
Kettenfett RC." and the invite stays unused. The invite page's address field (Continue), Continue
with Google and Continue with Discord carry it along (the hidden `invite`: the sign-in request or the
flow keeps `/i/<token>`, and nothing else is ever a place to go back to) and land back on its
question, also for someone without an account: a new address goes through the name page, a new
Google or Discord account through Create account (below), and then back to the invite. Making the account
uses no invite: the invite is taken only by Join, so an account that never joins uses up nothing. The log lines are
"Invite: Team (Rollers)", "Invite withdrawn: Club", "Joined as …", "Role changed: Mia is now Club" and
"Removed: Mia", each with who did it. A role change or a removal counts from the person's next
request (a page left open gets 403); Remove also sets the removed person's `usedAt`, and its
`idleFrom` when it is then in no club, in the same write. Remove and a role change away from Club
drop the club's delete confirmations that person asked for, in the same write
(`members.mjs dropDeleteLinks`): a Delete club link mailed while they were Club never works again,
also after they get the Club role back. The same four doors (Remove, a role change away from Club,
Leave, Delete account) end the invites that person made (`by`), in the same write and each logged
"Invite withdrawn: Club" with who did it (`members.mjs dropInvitesBy`): nobody joins by a link made
while they were Club, they themselves included. The operator's invites (`by: null`) and the other
captains' stay. A club always keeps a Club person: a role
change or a removal of the last one is refused in the write itself, "Give the Club role to someone
first, or delete the club" (409).

**Sign-in and devices** (device sign-in, 28 Nov 2026; captain accounts, 1 Dec 2026). A person's
address is the second factor: every browser (a "device") signs in on its own with a mail to it, and
only a device signs a person in. Sign in (`/signin`) is the one way in, for an address with an
account and a new one alike (register-simple, 8 Dec 2026): it takes the address and answers at once,
with the same neutral text for every address and a field for the code; the lookup and the mail run
after the answer. Every address gets a request in memory (the address, the person or none, and the
hashes of a link and a 6-digit code; 15 minutes; at most 3 per address, a fourth replaces the oldest,
and 200 in all; a restart drops them) and the one mail "Your Paceline sign-in": "Someone asked to
sign in to Paceline with this address", the link `/s/<token>` and the code, both good for 15 minutes
and once, "If this address has no Paceline account yet, the link or code makes it" and "If you did
not ask for this, ignore it: nothing changes." An address with an account (case ignored; a person
not yet confirmed too: the mailbox proves it) gets it at its stored spelling under the sign-in
mails' budget (`signin`); a new address as typed under the budget `new`, so made-up addresses cannot
use up the sign-in mails, its request carrying `create`. For a new address the used link or code
answers the name page instead of signing in: "Your name" and Create account (`POST /signin/name`,
above) make the person, its address confirmed as typed, and sign in this browser; a person never
confirmed that only pending clubs of before list is that person again (`web.mjs takeoverOf`), its
pending clubs dropped in the same write. The link signs in the browser
that opens it and presses its button; the code only the page that asked (the session cookie
`__Host-pl_ask`, a random value), so a captain can ask on the laptop and read the mail on the phone.
Using the link or the code ends the request; 5 wrong codes kill it, counted on the request and on the
asking page alike (either reaching 5 is enough), and asking for another address on that page ends it
at once. Either signs in the person when it still exists and still has that address; the first mail
sign-in also confirms its address.

A sign-in is a token of kind `device` in the person's `tokens`: `{hash, kind: 'device', id, label,
via, createdAt, usedAt, expiresAt}`. Only the token's hash is stored; `id` is a random id the forms
post (never the hash), `label` the browser and system read from the User-Agent ("Chrome on Mac",
"Safari on iPhone", else "Browser"), `via` `mail`, `discord` or `google`. Signing in again on a browser replaces
its device of that person. A device lasts 30 days after its last use: a captain page answered to a
`GET` (not a `HEAD`, not a POST; `/account` too) sets both cookies again (`Max-Age` 2592000) and, at most once a day
per device, writes the device's `usedAt` and `expiresAt` and the person's `usedAt` (one write). A
person keeps at most 10 devices: an 11th sign-in ends the one used longest ago, and the store's sweep
ends those past their 30 days. Your account (`/account`) lists the signed-in person's devices (the
label, "signed in Tue 24 Nov · last used today", "Signed in with Discord" or "Signed in with Google", "This device" on the
browser asking) with End on every other row, "End all other devices" under the list and "Log out
everywhere"; Log out ends this browser's device on the server. The person's log notes "Signed in: Safari on iPhone", "Signed in with Discord: Chrome
on Mac", "Signed in with Google: Chrome on Mac", "Device ended: Chrome on Windows", "All other devices ended", "Device ended: not used for 30
days (…)", "Device ended: more than 10 (…)" and "Logged out everywhere", never an address; Your
account shows it as the account's activity. A sign-in that a full person cannot
store (its size limit) gets "This account is full" (409).

A person's address change (Change e-mail on `/account`) first confirms from the current address,
then the new address confirms itself; an address another account has by then is refused there ("This
address belongs to another Paceline account.", 409). The change keeps the person's devices,
Discord and Google, drops the delete confirmations the person holds in every club, and the old address hears of
it; the operator's (Operator page, below) ends every device and removes Discord and Google too. A
club's Delete mails its confirmation to whoever pressed it; the link works only while that person
still has the Club role in the club. Delete account (`/account`) mails its confirmation to the
person's address; the last Club person of an active club is refused there and again at the link
(409, "Give the Club role to someone first, or delete the club"). Confirmed, one write takes the
person out of every active club (the club logs "Left the club"; its delete confirmations there go)
and every pending club that lists others too, drops a pending club only it is in, and deletes the
person's row with its devices; a trashed club keeps listing it (a restore brings back only people
whose accounts exist). Leave on `/account` is refused for the last Club person the same way, in
the same write that would remove it.

The club links of before sign in nobody (the hard cut): they stay in `tokens` only to name their
club. An old link (`/m/<token>`) and a club cookie that holds only old links show their clubs with
"Send a sign-in mail to c…@example.org" (the club's first Club person), and an old link of a club
the signed-in person is in just opens it. A pending club's registration link of before starts
nothing ("This link is no longer valid.", 404); the store's sweep takes such a club within 24 hours.

**The old club cookie after the deploy.** A browser signed in before captain accounts holds its
sign-ins in `__Host-pl_club` (up to 5 tokens, the club it was working in first); schema 6 moved those
devices to their persons. On the first page request (anything but `/api/…` and `/static/…`) with
that cookie the server rewrites it once, before any page sees the request:

- signed in already (a live `__Host-pl_me`): `__Host-pl_club` is cleared, nothing else;
- no live device token of a person in it (old club links only, or dead tokens): nothing; the start
  page names the links' clubs as above and clears it;
- else the first live device in the cookie's order wins: `__Host-pl_me` gets its token,
  `__Host-pl_at` the club it signed in to (while that club still lists the person), and
  `__Host-pl_club` is cleared. Every other live device token of the cookie ends on the server, also
  one of the same person (one browser, one person): a captain of another address in that cookie
  signs in again once by mail. The request then goes on as signed in, so a bookmarked `/manage`
  opens the club at once.

**Discord and Google** (Discord 28 Nov 2026; captain accounts with Google, 1 Dec 2026; register-simple,
8 Dec 2026: Continue and Create account). Two more ways
in beside the mail, which stays the backup; both run the same routes (`ways-web.mjs`) with the same
rules, and each is off unless configured: Discord needs `DISCORD_CLIENT_ID` and
`DISCORD_CLIENT_SECRET`, Google `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (each pair both or
neither), and both need the server's `PUBLIC_URL`. A way that is off shows no button anywhere, and its
`/discord/…` or `/google/…` answers 404. The start line says `discord: on`, `discord: off` or
`discord: off (PUBLIC_URL unset)`, and the same for `google:`. Make one Discord application per
server (Discord Developer Portal, OAuth2) with the redirect `<PUBLIC_URL>/discord/back` (the server
asks for the scopes `identify email`), and one Google OAuth client per server (Google Cloud, steps
in DEPLOY-SWARM.md) with the redirect `<PUBLIC_URL>/google/back` (the scopes `openid email profile`
and `prompt=select_account`, so a captain with several Google accounts picks one). Where both are on,
the Google button comes first, in Google's own look as its branding guidelines ask: the standard
colour "G" from Google's download bundle inline (`ways-web.mjs GOOGLE_G`; its two styles are rules
in `app.css`, the CSP allows no style attribute), "Continue with Google", white with the stroke
`#747775` and the text `#1F1F1F`, in dark mode `#131314`, `#8E918F` and `#E3E3E3`, as high and wide as
the other buttons (`.btn.gbtn`); Discord's in Discord's (`.btn.dbtn`: blurple #5865F2, white text and logo, the same in dark). Every button posts to `POST /<way>/start`, which keeps a flow in memory
(10 minutes, once, at most 200 for both ways together; a restart ends them; the flow keeps the way it
went to), puts its state in the cookie `__Host-pl_dc` (10 minutes, one cookie for both) and sends the
browser to the provider; a page with such a button allows that provider's host
(`https://discord.com`, `https://accounts.google.com`) in its CSP `form-action`, exactly the hosts
of the buttons on it. At `GET /<way>/back` only a return whose `state` is this browser's cookie and a
flow to that way does anything (a link preview, a forged return or another way's flow gets the Sign
in page with 400, nothing asked and nothing stored). The server swaps the code for a token, reads
the account's id (Discord's user ID, Google's `sub` from its userinfo endpoint), its address and
whether the provider has verified it (Google: `email_verified` true) and its name (Discord's display
name, else its username; Google's `name`; never Google's picture), and drops the token: no token is
kept, and the name and address only as the person leaves them on Create account. No Discord or
Google account ever signs in or is added to an account because of a matching address: it is added
to an account that exists only on both proofs, the mail's link or code for that account's address
used in the browser that went to Discord or Google (Create account, below), or by Your account's
Add. The provider's rate limit or an error there: "Discord did not answer, sign
in by mail instead." or "Google did not answer, sign in by mail instead." (502); Cancel on its screen
(`error=access_denied`) goes back to the page it came from with "… sign-in was cancelled.", nothing
asked. Each way counts its starts and its returns per client address apart (20 an hour each).
The copy below says Discord; Google's is the same with "Google".

- **Continue with Discord** (the Sign in page, and the invite page with nobody signed in; purpose
  `continue`): a user ID added to a person signs this browser in as that person, whatever Discord
  reports now (also an address that belongs to someone else). Such a sign-in is a device "Signed in
  with Discord", and for a browser that was not signed in as that person yet its address gets a
  notice ("Chrome on Mac signed in to your Paceline account with Discord. Not you? End that device
  and remove Discord in your account.", the start page its only link; under the notices' own budget,
  apart from the sign-in mails, and skipped beyond it); then `/manage` or the invite page.
- **Create account** (`/signin/new`): a user ID added to nobody gets a registration in memory (10
  minutes, once, its token in `__Host-pl_dc`: the user ID, the address only when Discord has verified
  it and it is an address, and the reported name cut to 60 characters and cleaned, else empty,
  `people.mjs suggestedName`) and first the question "Continue with Discord": "This Discord account
  is not added to a Paceline account yet. Are you new to Paceline, or do you have an account
  already?", two equal buttons, "I am new to Paceline: create my account" (`?as=new`) and "I have an
  account: add Discord to it" (`?as=have`), and the hint "An account you made by mail counts: Discord
  then signs in to it too." The question shows nothing Discord reported and has no form; each answer
  page has "Back to the choice". Showing a page uses nothing up.
  - **New account** (`?as=new`): "Discord suggested this name and address. Keep them or change them:
    what you leave here becomes your account's.", or without a verified address "Discord gave no
    verified address. Type yours: we mail it a code." and an empty field. "Your name" (1 to 60
    characters) and the address, then Create account (same origin; a form without `as`, left open at
    a deploy, is this one too):
    - the verified address kept as it is (case and spaces around it ignored; stored as typed) when it
      has no account: the person is made, its address confirmed, Discord added, in one write, and this
      browser signs in with Discord, then `/manage` or the invite page; a user ID added to someone
      meanwhile: "This Discord account belongs to another Paceline account." (409). A person never
      confirmed that only pending clubs of before list has no account: that person again, as on the
      name page;
    - any other address (changed, unverified, or the kept one when it has an account: no 409 tells
      it): the registration is used up and the address gets the one sign-in mail (within Sign in's
      per-client limit, the same answer as Sign in, for every address), its request carrying the
      name and the Discord user ID. For an address without an account its code, typed in this
      browser (the one that went to Discord: its `__Host-pl_ask`), makes the account with Discord
      added; its link opened in another browser makes it without Discord and says so on Your account
      ("Your account is made. Discord was not added: …").
  - **I have an account** (`?as=have`): "Add Discord to your account", what the mail does, one
    address field (empty, also when Discord verified an address) and Continue; only `as` and `email`
    are read. Whatever the address, the registration is used up and the answer is Sign in's (within
    its per-client limit), nothing looked up before it. An address with an account gets the sign-in
    mail, its request carrying the Discord user ID without a name; an address without one gets "No
    account with this address" (no link or code that signs in, the Sign in page as its link) and
    **no request** is opened, so this path never makes an account (an account deleted while its
    request runs: the code leads to the name page of a new address, without Discord).
  - The sign-in mail to an address with an account from either path says that it also adds Discord
    (Mails, below). Its link or code signs that account in by mail first, and only once that
    succeeded: used in the browser that went to Discord (the request's requester is this browser's
    `__Host-pl_ask`; no cookie is no match), Discord is added as Add Discord adds it ("Discord was
    added to your account" mail, logged `discord-added` by that person, "Discord is added: …" on Your
    account, or the invite page when the sign-in came from one); opened in another browser, signed in
    and not added ("You are signed in. Discord was not added: the mail's link was opened in another
    browser …"); a Discord account another person holds by now is never moved ("This Discord account
    belongs to another Paceline account."); an account that already has another Discord account
    keeps it ("You are signed in. Discord was not added: your account already has another Discord
    account. Remove that one here first, then add this one."); the same one already there: nothing to
    do, nothing said.
  Sent twice, with the back button or after the 10 minutes: "This page has expired. Start again." on
  the Sign in page (400).
- **Your account** (`/account`, with Discord on; never the operator view): the signed-in person's
  "Discord: added on Tue 24 Nov" with Remove, or Add Discord, which goes to Discord and back
  (purpose `link`, back to `/account` with a flash kept for the person) and adds whatever account
  comes back to the person who started it (still signed in on this browser by its own sign-in: an
  operator cookie in the same browser changes nothing, the operator cookie alone gets 403); one that
  belongs to another account: "This Discord account belongs to another Paceline account." The person
  stores `discord: {id, at} | null` (and `google: {sub, at} | null`); Remove (`POST
  /account/discord/remove`, `/account/google/remove`) sets it to null, and that account signs in to
  nothing. Adding and removing each mail the address ("Discord was added to your account", "Discord
  was removed from your account"; the account page the only link, budget `other`, skipped beyond
  it). The operator's address change removes both.

**Captain pages.** After signing in a captain lands on the club hub (`/manage`), then works on
one team per page. On a phone every page has the team switcher or a way back. From 1024 px wide every
captain page has the same frame: a sidebar with the club name (the way to the hub), the
teams and, at its bottom, the person's other clubs, Privacy and Log out, the current place marked
(the club on the hub, the team on its page and every page below it). Club settings is no
entry of the sidebar or the phone's team switcher: the button beside the hub's title leads
there. Beside the sidebar is the
page, left-aligned, its head the same everywhere (the title and the page's action, such as Team
settings, right beside it). **Breadcrumb:** from 1024 px every page below the hub starts with one
breadcrumb line where a phone has its back bar and the kicker: "Kettenfett RC › Rollers › Upload",
"Kettenfett RC › Club settings"; the team page has none, and no kicker either: the sidebar names the
club and the team there (user, 23 Nov 2026);
every crumb but the last is a link (`<nav aria-label="Breadcrumb">`, the last crumb
`aria-current="page"`). The phone's back bar and the breadcrumb are drawn from the same crumbs, so
the bar always goes where the crumb before the page goes, under one label for the way to the hub:
"All teams" (the club's name is its crumb). A question without the script ends in "Confirm" after
the page its way back leads to; its Cancel sits beside the confirm button from 1024 px, under it on
a phone. The sidebar marks the hub or the team page as the current page, and on a page below it the
place as the current location (`aria-current="location"`). Forms are one column; the team page has
two from 1180 px (the list and the panel).

<p>
<img src="../docs/images/captain-teams-390-light.png" width="260" alt="The club hub of Kettenfett RC at phone width: Next race · Thu 19 Nov with Club settings beside the name, Updated 19:12, the green line Nothing to do · next race Thu 19 Nov 19:30; then Racing Thu 19 Nov, a table of Rollers ('Rollers · fast' v1, 4 of 6, with an amber status icon) and Sprockets ('Sprockets' v1, 1 of 3, with a riders icon) at 19:30; then the team tiles Rollers and Sprockets, 19:30 · in 18 min, with their live plan and how many riders have it, and Cogs with No start time set">
<img src="../docs/images/captain-team-390-light.png" width="260" alt="The Rollers team page at phone width: Team settings at the top right beside the club name, the full-width primary button Plan on ZwiftGopher with the bordered button Upload a file under it, Updated 19:12; the race ahead in a box of its own: its line Thu 19 Nov · 19:30 · in 18 min with its ⋯; the plan fast with its ⋯ and its version v1 · 4/6 have it ending in the tags LIVE and SENDING; the plan slow with its v1 · 3 pull times · 6 targets; then the card of the live version, its title Riders on 'fast' v1 followed by the tag LIVE (no status bar at its end), its Plan code RDXZ23 (the plan of the mod's demo) and 4 of 6 have the plan, its rider table starting below with Alma Keller and Ben Richter at 120 s @ 4.0 and 60 s @ 3.8, each with Has the plan · in the event">
<img src="../docs/images/captain-team-390-dark.png" width="260" alt="The same team page in the dark theme">
<img src="../docs/images/captain-team-races-390-light.png" width="260" alt="The Rollers team page with two races, the whole page at phone width: the race of Thu 19 Nov 19:30 in a box with the plans fast (v2 · 5 targets, v1), spare (v1 · 5 targets) and easy (v1 · 0/5 have it, tagged LIVE and SENDING), each with its ⋯ and its version rows; then the card of the live version, its title Riders on 'easy' v1 followed by the tag LIVE, Plan code with its code and 0 of 5 have the plan, the rider table (every pull 60 s at its target, 60 s @ 3.3 to 60 s @ 3.6) with each rider's state on a line under the row: Ben Richter, Cleo Maier and Dana Lorenz in the event with the plan coming at the next check, Eli Sommer with an older plan (code ABC123), Gina Hoff riding Sprockets now; under it Live since Thu 19 Nov 19:12 and What do these mean?; then the race Sun 22 Nov · 18:00 · in 3 days · opens 17:30 · Event 5123456 in a box of its own, with its ⋯, the plans sunday (live) and sunday B (no fold under it: its live row opens its riders in the card); at the end the help fold How races work">
<img src="../docs/images/captain-race-menu-390-light.png" width="260" alt="The ⋯ of the race on Sun 22 Nov open at phone width, in the page flow under the race line Sun 22 Nov · 18:00 · in 3 days · opens 17:30 · Event 5123456: Date and time with the race date 22.11.2026, the start time 18:00 and Save date and time…; then Event link: Event link 5123456 (yours): the plans go only to riders in that event, an empty link field, Save event link and Remove event link">
<img src="../docs/images/captain-plan-menu-390-light.png" width="260" alt="The ⋯ of the plan 'Rollers · sunday B' open at phone width, under its label sunday B in the Sunday race: Type with the hint The plan reads as the team's name plus this type, in every version, the field holding sunday B and Rename; Delete plan… in red (no Make live); below it the plan's version row v1 · Other details only, the plan sunday with v1 tagged LIVE, and the help fold How races work">
<img src="../docs/images/captain-cockpit-version-390-light.png" width="260" alt="A version picked on a phone, the sheet: the title 'easy' v2 · stored Thu 19 Nov 19:12 with the close link ✕ at its right, the version's Plan code and the caption Against live v1 under it; the rider table #, Rider, Pull @ W/kg with Alma Keller marked NEW at 60 s @ 3.4, Ben Richter at 60 s @ 3.6, Cleo Maier at 60 s @ 3.3, Dana Lorenz at 60 s @ 3.5 and Eli Sommer at 60 s @ 3.6, and Gina Hoff 5 crossed out as dropped; the warning lines Alma Keller moves from Sprockets to Rollers. and Still to do: Sprockets.; under a line the primary button Make live">
<img src="../docs/images/captain-cockpit-store-390-light.png" width="260" alt="A plan not stored yet picked on a phone, the Store sheet: the title Received 19:12 · 'Rollers' · 3 riders with ✕ and the caption Against live 'easy' v1; the rider table, every pull 60 s at its target (60 s @ 3.3 to 60 s @ 3.6), with Alma Keller marked NEW, Ben Richter and Cleo Maier, and Dana Lorenz, Eli Sommer and Gina Hoff crossed out; under it the form: the fold Other team; Store as with New version of 'Rollers · easy' (live · v1 · 2 of 3 riders the same), of 'Rollers · fast' and of 'Rollers · spare', and New plan, none chosen yet; the red line Pick a plan.; then the action bar with Discard, Store and Make live in that order at its right end; last the line Not updating while the Store form is open · Refresh">
</p>
<p>
<img src="../docs/images/captain-cockpit-version-1280-light.png" width="780" alt="The Rollers team page at 1280 px with a version picked: the sidebar with Rollers (1 new plan, 0 of 5 riders have the plan), Sprockets and Cogs; the title line Rollers with Updated 19:12 raised beside it and Team settings at its right end; under it Plan on ZwiftGopher and Upload a file at the left and, above the card at the right, Make live; in the left column two boxes, the first starting on the card's top line: Not stored yet (headed like a race's line, with Received 19:12 · 'Rollers' · 3 riders), then the race's box with its line Thu 19 Nov · 19:30 · in 18 min, the plans fast (v2 · 5 targets, v1 · Alma Keller and Finn Weber in, Gina Hoff out · 1 pull time · 4 targets), spare (v1 · 5 targets), and easy with the picked row v2 · not live and v1 · 0/5 have it tagged LIVE and SENDING; under them How races work; in the right column one framed card: 'easy' v2 · stored Thu 19 Nov 19:12, its Plan code and Against live v1, the rider table (every pull 60 s at its target, 60 s @ 3.3 to 60 s @ 3.6) with Alma Keller NEW and Gina Hoff crossed out, the warning lines Alma Keller moves from Sprockets to Rollers. and Still to do: Sprockets., and no button bar in the card (its Make live is in the row above)">
</p>

- **Club hub** (`/manage`): the club, its next race ("Next race · Thu 19 Nov") with Club settings
  beside the name, "Updated 19:12", then each block only when it has something. **To do before the
  race**: every fix item across teams on one line each, the team, its start time, the problem in
  the team page's words (riders in another event, "Ben now rides Sprockets", no start time, plans
  stored but none live, at any distance from the race) and the team page's own button for it
  (Remove event link, Upload without Ben, Set the start time, "Make a plan live": the team page with
  the newest version picked when the race has one plan, else the race's block), by start time, then
  the worst first. A team's regular race day without a plan
  is no race: it has no item here and no row in the race tables. **New plans from ZwiftGopher**: every plan waiting, with its
  team, "Received 19:12", the planner's team name, the riders, Review and store (the team page with that
  plan picked, its Store form open) and Discard (back to the hub). The hub's buttons name their team for screen readers and voice control ("Review and store
  (Rollers)"), and its Remove event link comes back to the hub. From 1180 px each of these is one
  line, its words at least 12rem wide; narrower, the buttons go under the words. A plan waiting
  (user, 23 Nov 2026): from 1024 px Review and store and Discard side by side, the small gap between
  them, at the row's end (an armed Discard's strip goes under them and moves nothing); on a phone on
  one line across the row, Discard at its other end, also at 375 px. Then one table per
  race day, the next first, up to 7 days ahead (a next race further away: that one alone): each team racing that day
  (a race with plans; a link), its start, the live plan and version, "4 of 6 have it" once the plan is open or "opens
  19:00" before, and the worst state as an icon. With nothing to do and nothing waiting one line
  says so: "Nothing to do · next race Thu 19 Nov 19:30" (or "no race planned"). From 1024 px that
  is all (the sidebar lists the teams); on a phone the team tiles follow under "Teams", one per team
  in start time order (never by status; a special team by the start of its next race, and one
  without a race after the weekly teams). A special team with nothing in the next 14 days folds into
  "Other teams (n)" below the rest; weekly teams never fold. "Add a team" at the end. A club without
  teams gets three steps and the add-team form instead; that page never reloads.
- **Team kinds.** A team is **weekly** (it races every week on its own day, at the team's start
  time) or **special** (a ZRL team, a yearly event: no fixed times at all, so every race has its own
  date and start time). There is no club race day: "Add a team" asks for the name and "When does
  the team race?": "Every week" with the race day (Thursday is prefilled) and the start time under
  it (its hint, "In Europe/Berlin. You can set it later, …", under the time's box: no hint stands
  between a date or time field's label and its box, user, 23 Nov 2026), or "On single dates" ("Choose the date and time when you store a plan."; user, 23 Nov 2026:
  the captain's words, not "rhythm" and "special"); a special team gets no start time of its own (a posted one is
  ignored). The team settings change both in one card, "Race day and time", built like Add a team:
  weekly with the race day and the start time under it (its hint: "In Europe/Berlin. New races start
  at this time.", user 23 Nov 2026: a race's own time is pinned), or special, and one Save
  (user, 22 Nov 2026). A special team's card has special checked; the script hides the weekly
  fields then (without the script they show), and its Save ignores the start time: the team's
  stored start stays for when it is made weekly again. The flash names what changed, the team once
  ("Sprockets: Every week on Tuesday at 20:05." when both did), then, for a team with plans, what it
  does to them: made special "Its plans keep their race times; new plans bring their own.", made
  weekly or a new start time "Races already planned keep their time; change one in its ⋯." (the
  team's time is only the default for new races, user 23 Nov 2026). An extra
  race on another day needs no second team: a plan stored for another date (its date in the Store
  form) makes a race there. **A race's start time** is pinned when the race is made (user, 23 Nov
  2026; it replaces the rule that stored none for "the team's time" so the race followed the
  rhythm): the Store form's start time, else the team's start time at that moment, also when it is
  the team's; "Save date and time…" in the race's ⋯ changes it. Changing the team's start time, or
  its kind, moves no race already made. A race stored before (a weekly team's race without a time
  of its own; a special team's stored before 0.3.1 without one) keeps following the team's start
  time on read, as it did: no migration. Only a weekly team without any start time has nothing to
  pin: its new race has no time until one is set.
  "No start time" (red) is for a race that has plans but no time at all, live or not: a weekly
  team's race without its own time while the team has none, a special team's race stored without
  one. A weekly team without a start time and without a plan only shows the neutral "No start time
  set" (no rider is affected yet, no "To do"). The red callout leads to the team settings (weekly)
  or to the upload of that race's plan, whose Store sets the time (special). A special team with no plan stored has "No race planned" (neutral, no time
  line); with a plan stored but none live, "No live plan", as a weekly team. A line never shows a
  missing time: without one, the day alone. A new plan's default race is the team's nearest race
  still to race: an existing one or, for a weekly team, its next race day (a special team: its
  earliest race ahead, or none, and the date is then asked for). A race is still to race until 2 h
  after its start; from then on it is **over**.
- **Team page** (`/manage/team/<slug>`): one page for everything about a team's races (team cockpit
  spec). Its head has the title with Team settings (a quiet link at the top right on a phone, as
  Club settings is on the hub), then (no rhythm line: each race's line says its day and time, Team
  settings the rhythm; user, 23 Nov 2026) the ways to a plan (with `PUBLIC_URL` "Plan on
  ZwiftGopher" (a new tab), the primary button, with the secondary (bordered) "Upload a file" beside
  it on a phone when they fit, else under it (user, 23 Nov 2026); without it "Upload a plan") and
  "Updated 19:12". From 1024 px
  (user, 23 Nov 2026) the title line holds the title, "Updated 19:12" small and raised beside it
  (its green dot grey when the page could not be refreshed), and Team settings at its end; the ways
  to a plan stand side by side at the right, on a row of their own under it. From 1180 px (user, 23
  Nov 2026: one action row) the row under the title line holds the ways to a plan at its left, above
  the list (a copy at the list's top; the head's give way), and at its right end, above the card's
  column with its right edge on the card's, the card's actions: for a plan not stored yet Discard ·
  Store · Make live, for a version not live Make live alone, Make live always the rightmost; none for
  the live version, a race that is over or nothing to act on (a race that is over keeps "Read only" at
  the card's end; the live version's LIVE tag is in its card's title, user, 24 Nov 2026). The row keeps its height with or without actions; The question
  of Make live and of Discard opens as a panel floating under its button over the card's top (its right
  edge on the card's, the buttons stay where they are; user, 24 Nov 2026): the card, the list and the
  row do not move. Esc and Cancel close it; a click outside does not.
  The card then ends with its body (its warnings last). The stale line ("Not updated since …", with
  Try again), when shown, is a line of its own under the head. From 1180 px the page has two columns, **the list** on the left and **the panel**
  on the right; narrower, the list is the page and the panel opens as a sheet (Phone, below).
  **The list:** every race of the team still to race, nearest first (a weekly team without a race
  ahead: the neutral line "Next regular race Thu 26 Nov 19:30" and its empty card with the ways to a
  plan instead). Each race starts with its line and the race's ⋯ in its corner ("Sun 22 Nov · 18:00 ·
  in 2 days · opens Sun 22 Nov 17:30 · Event 5123456"; the nearest before its gate "Thu 19 Nov ·
  19:30 · in 3 h · opens 19:00"; once its live version's row says the race's phase, the line leaves
  it out: "Thu 19 Nov · 19:30 · in 18 min" while sending, "Thu 19 Nov · 19:30" once started, and
  without a live version that is sent it keeps "open since 19:00" and "started"); the nearest race then has what needs fixing and its callouts. Each race ahead is
  a box of its own (user, 24 Nov 2026), and the plans not stored yet are one more box **above their
  race's box**, headed like a race's line, starting on the card's top line from 1180 px. Under **"Not
  stored yet"** come the plans received from ZwiftGopher and the uploads not stored yet, newest
  first, one row each ("Received 19:12 · 'Rollers slow' · 4 riders", "Uploaded 19:05 · 6 riders"): a
  pushed plan sits with the nearest race, an upload with the race it was made for. Then the race's
  plans in a fixed order (only the LIVE mark moves), each with its label and its ⋯, and under it its
  versions, newest first: the two newest, the live one and the picked one shown, the rest in the fold
  "N older" (links only, so it keeps the reload). A version's row says its number ("v3"), no
  time and no history (the opened version's card says them: "'fast' v2 · stored Thu 19 Nov 18:55" on
  top, "Live since …" or "Was live …" under its table; user, 23 Nov 2026), and in one line what it changes against the race's live version ("Hanna in, Ben out ·
  2 targets"). The live version's row ends in the LIVE tag ("Not sent" without a start time; the plan's head has
  no tag), then the race's phase as a second tag (user, 23 Nov 2026): "Sending" in the accent's
  colours from the gate until the start ("Riders get this plan now" for screen readers and as its
  tooltip), "Started" in amber from the start until the race is over ("The race has started"); none
  before the gate or with "Not sent". Under Over the LIVE tag of a race's live version is grey ("Was
  live for this race"), so it is never taken for a current live plan and the picked row is marked as picked (`aria-current`). Every row is its link alone, with
  no button or form beside it, and a picked row (a version or a plan not stored yet) only changes its
  mark, so the list never moves when something is picked (user, 23 Nov 2026).
  The live plan's newest version, when it is newer than the live one, was stored after the live one
  went live and was never live itself, reads "v4 · not live" (its Make live is in its card's action
  bar, like every version's); another plan of the race gets no such notice (a variant kept as a backup must not ask to
  be made live), and a version the captain stepped back from says nothing in the list (its card:
  "Was live 18:57"). A later
  race has its notes and its no-start callout under its line when it has a live plan, as the nearest
  race does (no fold: its live row opens its riders in the card, user 24 Nov 2026), else its status
  line. The races that are over sit in the fold "Over (1)"
  at the end: each race's day with its plans and versions, without a race ⋯; their versions open read
  only ("This race is over: nothing can be changed."), and their plans' ⋯ has Delete only. Last comes
  the help fold "How races work".
  **The panel** is one card in every state (from 1180 px the right column): its head (the title,
  then one line with the plan code and the table's caption or the riders' count), the rider table, a
  slot of its warnings, and its status ("Read only"; the live version has none, its LIVE tag is in its title) or below 1180 px its
  **action bar** at its bottom (from 1180 px the actions stand in the row under the title, above),
  in the same place, frame, paddings and column widths whatever is picked, so the page does not jump
  between them. The actions are a slot of their own (`#panel-acts`, after `#panel-body`), swapped
  with the card; below 1180 px it is the card's framed bottom, from 1180 px it gives its bar to the
  action row and its hold note to the place under the card. **Nothing picked** opens
  the nearest race's live version, its row marked as picked (`aria-current`): "Riders on 'fast' v3"
  (the team page names the team already: a plan's head, its card and "Same as …" say its type alone,
  "fast", and a plan without a type "Plan", "Riders on 'Plan' v3": its head in the list, its card,
  the captions "Against live 'Plan' v3", "Same as 'Plan' v3" and "Store as" ("New version of
  'Rollers · Plan'") say so; display only, its label stays "Rollers"; user, 23 Nov 2026), the plan code and "6 riders" (before the gate, with the hint "In ride order. Who has the
  plan shows from 19:00, when riders get it.") or "4 of 6 have the plan" (after it, with "What do these
  mean?"), the plan as riders get it in the rider table, never the planner's roster (the club's rider
  pool). After the gate the table has a fourth column, **Plan**: each rider's state with a sign, so it
  is never colour alone (✓ "Has the plan", "Has the plan · in the event"; ⚠ "Has an older plan (code
  …)", "Has v2, not the live v3", "Has 'Rollers · slow' v1, not the live one", "Rides Sprockets now",
  "In event … · gets nothing"; – "Not seen yet", "Checked 19:05 · not in the event yet", "In the event
  · plan comes at the next check"), with the time of the rider's last check; the rows stay in ride
  order. In the right column from 1180 px (too narrow for four columns) and on a phone the state is a
  line under the rider's row, so pull @ target keeps its column. The live card's title ends in the LIVE
  tag ("Not sent" without a start time), as its row in the list, and the card has no status bar. A race with plans and nothing live shows "Nothing live for Thu 19 Nov yet" and "Pick a
  version to see it and make it live."; a race without plans has no card (its empty card in the list
  says it). **A version picked** (`?v=`) takes the card's place, also after the gate (the live
  version's row then says "4/6 have it", the same count, so it stays in sight): "'fast' v2
  · stored 18:55", its plan code (once: after Store and make live the flash names it) and "Against
  live v3 · Hanna in, Ben out", the rider table against the race's live version, then only what warns, as plain lines with
  their icons right above the action bar (user, 23 Nov 2026: no "What happens", no line saying what
  Make live does): the riders it moves from other teams, the teams it leaves with a hole ("Still to
  do: Sprockets"), outdated marks ("'Rollers · fast' v2 still lists Ben, who now rides another
  team."), no start time; with nothing to warn about the card ends with its table, then the bar; and in the bar "Make live" (every Make live button reads just that; screen readers
  hear the version, "v2 of 'Rollers · fast'"; user, 23 Nov 2026), the primary button (the card's one
  action; in the race window it asks first in its place). The live version's row links to its race's live pointer,
  `?r=<race date>`, not to the version: the same card as nothing picked, and a reload after another
  captain's switch draws the new live version (a race with nothing live: "Nothing live for … yet"; a
  date that is no race any more, moved or deleted: the nearest race's, as the bare page; a special
  team with no race ahead has none to fall back to: "This version no longer exists.", so a phone's
  sheet always holds a card with its ✕);
  back to live on a desktop is a click on that row (there is no "‹ Riders"; a phone's sheet has its ✕).
  The card's line under the title is a block of two lines (the plan code, then the caption or the
  count; a third is cut, its words in the caption's tooltip), so the table starts at the same height
  in every state.
  The live version is always the plan as riders get it, no old lines, also right after a switch.
  There is **no Undo** (user, 23 Nov 2026): the flash of a switch ("'Rollers · fast' v3 is live for
  Rollers.") is its text alone, the live card has no status line (its title holds the LIVE tag), and no row
  offers one; a wrong switch is taken back by opening the version that was live (its card says "Was
  live …") and pressing its Make live, which asks first once the gate is open, as any Make live. A
  version of a race that is over: "This race is over: nothing can be changed." and "Read only" in the
  bar. **A plan not stored yet picked** (`?e=`): its row's line as the title, the caption of its
  table, the rider table against the live version of the race the form has chosen, then the Store
  form's fields under the table (the other team fold, "Store as", the type of a new plan, the race fold),
  its warning lines (when any), then the actions Discard · Store · Make live (Upload and Store, below). The
  form is in the card, never in the row (user, 23 Nov 2026): its row stays a plain picked row. A weekly team without a start time whose race has a plan also gets "Set
  the start time" in its red callout (without a plan only the neutral "No start time set"; a special
  team's race without one: "Upload it with its start time").
- **The rider table** (the card's, and a later race's riders card's; one component): the columns #,
  Rider and "Pull @ W/kg" (or "Pull @ W", the club's "Targets in"), pull and target in one cell ("60 s
  @ 4.2"), and on the live version after the gate Plan, each rider's state.
  It is marked against the race's live version, always, also when that belongs to another plan of
  the race, and never against another race; its caption names that base only ("Against live
  v3", "Against live 'fast' v3" for another plan of the team; the table marks what changed, user 23
  Nov 2026; the live version has none: it is the plan as riders get it). A rider whose order among the riders of both, shown seconds or
  shown target changed is followed by a dimmed copy of his row in the base (old number, name, old
  pull @ target; screen readers hear "before:"), the changed value in the change colour; a dropped
  rider appears only as his old line, crossed out, at the end of the table (all dropped riders together,
  in their old order, each with his old number), with "→ Sprockets" when he rides
  for another team now ("dropped:"); a new one has "NEW". The numbered rows without old lines are the
  order riders ride. Captions without marks: "LIVE · riders get this", "Same riders, order, pulls and
  targets as live v3", "Nothing live for Sun 23 Nov yet: nothing to compare", "Live v3 can't be read:
  nothing to compare". Targets in W/kg are `pull_wkg`, else the pull watts over the weight; in watts
  `pull_power`, else W/kg × weight; a rider whose target cannot be converted (no weight) shows what
  the plan has, with its unit. The marks compare the shown values, so a W/kg export followed by one in
  watts is no change.
- **Phone: the sheet** (below 1180 px): the list is the page, the card of the live version (its
  riders) follows the nearest race (before the later races, "Over" and "How races work"), its row
  marked live, not picked, and a flash under the card's head. A picked row
  opens the panel as a sheet over the page, the same sheet for a version and for a plan not stored
  yet (the list gone in both): the close link ✕ at the right of its title, then for a version the
  table and Make live, for a plan not stored yet the table, the Store form, its warnings (when any), Store and
  Discard. With the script ✕ and Back bring the list back at its scroll place, without a
  page load; without it the row is the same URL drawn by the server with the sheet open, and ✕ a link
  to the page without a selection. The stale line shows in the sheet too; the sheet's head stays at the
  top while it scrolls, except a head holding a Store result, which scrolls with it. Tell
  captains: after Make live on a phone the page stays on the version's sheet (its flash there); ✕
  shows the list with the live card.
- **The race's ⋯** (every race still to race that has plans): "Date and time" with the date and the
  start time, prefilled with the race's time and required (no "Empty: the team's start time" hint:
  user, 23 Nov 2026; a weekly team without any time: empty, not required), and "Save date and time…".
  With the script it always asks first in its place ("Moves the race and its plans to Sun 29 Nov
  18:30."); the server asks (without the script) only when the date or the time changes, and an
  unchanged one answers "Saved." Confirmed, it moves the race with all its plans, its live plan and its event link to the new date or
  time (refused when the team already races on that date or the new time is over; an event learned
  from riders' checks is forgotten); the page then lands on the race (`#race-<date>`). Then the
  event link: its line ("Event link 5123456 (yours): the plans go only to riders in that event.",
  "Event 4567001, learned from a rider's check." or "No event link: the plans find the event by the
  start time."), a field with "Save event link", and Remove event link. No upload link (user, 23 Nov 2026):
  a new plan's race is chosen in the Store form's race fold. The link is the race's: every plan of the race goes only to riders in that event.
- **The plan's ⋯** (every plan in the list): Rename (the type, on every version of the plan; the
  label stays the team's name plus the type), "Edit on
  ZwiftGopher" (with `PUBLIC_URL`, when the plan's live version, else its newest, has a ZwiftGopher
  link) and Delete plan, which asks first and deletes every version of the plan. It has no Make live:
  every version's panel has it; and no New version (user, 23 Nov 2026): a new version comes as a plan
  from ZwiftGopher or a file, stored from its Store form. A plan of a race that is over has Delete only. Each button names
  its plan for screen readers. One ⋯ is open at a time; Esc (the focus back on its button) and a
  click outside close it, and so does a click on another ⋯. Its panel opens in the page flow, so it
  never covers the next row. An open ⋯ holds the page's reload; closing it ends a strip armed or a
  field typed in it, so nothing hidden keeps holding the reload.
- **Make live** (the version card's "Make live") makes
  that version its race's live version: any version of any plan of the race, as it is (nothing is
  copied or restored); the team's other races keep their own. It asks first only when it matters: while the gate
  of its race is open (from 30 minutes before the start until the race is used up, for the plan
  replaced or the one becoming live) or when its words warn (outdated marks, a rider it moves, a
  team it leaves with a hole, no start time). Then the button turns, in its place, into a strip with
  what riders get and when ("Riders in the event get … within a minute"; before the gate "From
  19:00, riders get …"), "Make live" and Cancel; without the script the server's confirm page asks.
  Otherwise it acts at once. Either way the page comes back at the race's live pointer
  (`?r=<race date>#panel`, the version made live; a later reload follows live, so another captain's
  switch shows there, never a pinned version with Make live; a refusal keeps the version picked,
  `?v=`): the panel's head says so ("'Rollers · fast' v3 is live for Rollers."). There is no Undo
  (user, 23 Nov 2026): the way back is Make live of the version that was live, under the same rule.
  The Store form's Make live (a plan not stored yet) asks only in the race window while another
  version is live in that race (user, 23 Nov 2026; Upload and Store, below). The server decides it
  again on the POST, so a page drawn before the gate opened still asks. Make live, Rename,
  the race's changes and Delete plan carry the
  team's version: a page drawn before someone else changed the team is refused ("Rollers changed
  since you opened the page. Nothing was changed.") and drawn anew. A race that is over takes no Make
  live, Rename, new version or change of its date, time or link. Restore went with 0.5, Undo on 23
  Nov 2026: a page drawn before them that posts Restore (`POST /manage/plan/back`) or Undo (`POST
  /manage/live/undo`) gets "This page was out of date. Nothing was changed."
- **Asking first, in place.** No destructive action happens on one press. The confirm strip
  replaces the button where it was (full width on a phone): what happens, the confirm button and
  Cancel; Esc and Cancel close it, one is open at a time, it has no timeout, a press of the confirm
  button within 450 ms of opening it is ignored (a double-click never confirms), and an open strip
  holds the guarded reload. Without the script the button posts and the server answers with a page
  that asks. Delete plan, Delete team, Discard (set apart from Review and store and from Store), New
  ZwiftGopher link, New rider code, Make private, Remove a rider (naming the Zwift ID, also as edited
  after the strip opened), deleting a recording, and clearing a weekly team's start time (in race day
  and time; not when switching to special) or changing the zone while a race starts within 7 days all
  ask; a form posts once until the page answers (a double click
  never sends it twice); their confirm button has
  the one danger style (red), the button that asks for it red text on a plain button. Moving a race
  ("Save date and time…" in its ⋯) asks too, its confirm "Move the race" a primary button.
- **One button system.** Primary (filled blue): a block's main action, at most one, first (Store,
  Review and store, Plan on ZwiftGopher in the team page's head and empty card, each settings card's
  Save, the strip's Make live, Add the team, the panel's Make live while its race has nothing live).
  Secondary (outline): further actions (Upload a plan without `PUBLIC_URL`, Upload a file beside Plan
  on ZwiftGopher, the Store form's Store beside its Make live, Rename, Save event link, the ways to a team still to do after a
  Store, and the Cancel beside a confirm). Quiet (a text link): navigation and side things (Team
  settings, Club settings, the ⋯ buttons, the panel's close link, What do these
  mean?, How races work). Outline with red text: the button that asks first (Delete…, Discard,
  Remove…); red filled only as its confirm. One word per action: Save name, Save race day and
  time, Save club; Discard; Remove event link; Make live (user, 23 Nov 2026: no version number and
  no "…" on Make live or Discard; Delete plan… and Delete team… keep theirs).
- **Plans have no name.** A plan is its team plus an optional **type** ("Rollers · fast"; "Rollers"
  without one), within one race. Types are unique within a race, and at most one plan of a race has
  none. Every version of a plan has the plan's type: the type field is in the Store form only for a
  new plan (it suggests the team's earlier types), a new version keeps its plan's type (a posted type
  is ignored), and Rename in the plan's ⋯ changes it on every version. On the team page a plan
  without a type reads "Plan" (display only: the stored label and what the mod shows stay "Rollers").
  The planner's team name in the JSON prefills a new plan's type (user, 23 Nov 2026: below) and helps
  to preselect the plan on the next upload; it is shown only as the hint of a plan not
  stored yet (below), cleaned of control and bidi characters and cut at 60 characters.
- **Plans not stored yet.** A plan pushed from ZwiftGopher (below) waits in the inbox for its team,
  and so does an upload until it is stored. The team page lists both under "Not stored yet", newest
  first (the time it came, "Received 19:12" or "Uploaded 19:05", the planner's team name as a hint, the
  rider count); a row opens its Store form in the panel. The hub lists the pushed ones under "New
  plans from ZwiftGopher"; the team's row in the sidebar, the switcher and the hub's tile say "1 new
  plan" / "2 new plans" (neutral blue, not a problem). An upload is the captain's own: it is on the
  team page only, counts nowhere else and never makes the page reload. A pushed plan and an upload
  get the same Make live and Store (user, 23 Nov 2026). A received plan goes after 7 days, an upload after 24 hours; deleting a team deletes
  the plans waiting for it. A new plan comes in by itself: a team page with received plans waiting
  reloads every 60 seconds (every 30 around a race, as always). The upload page never reloads (a
  chosen file would go); it says "2 plans from ZwiftGopher are waiting." with the way to the team
  page.
- **Team status** has one line per team, and its colour shows the worst state: red when riders get
  nothing (plans stored but none live, no start time, riders in another event than the event
  link), amber for "check" (a hole, riders on an older plan code), grey before the gate ("Opens
  19:00 ..."), green when all riders have the plan. Before the gate (30 minutes before the start)
  no rider state is shown, because none is recorded. A race with plans but none live is red at
  once, however far off it is ("No live plan: riders get nothing"): on the team page, in the team
  rows, on the hub with "Make a plan live", and on the answer to a Store that is not live, also of
  the same file again ("Not live: riders get nothing" with Make live under it; for a race without
  any start time "… until it has one and a plan is live"; the Store form's warning lines say
  it before Store), for a pushed plan as for an uploaded one. A
  weekly team's regular race day (its weekday and start time) only preselects the date of an upload
  and of a new race; it is no race of its own. A weekly team with a start time and no race ahead
  shows the neutral "Next regular race Thu 26 Nov 19:30" on its team page and in its row, with the
  ways to a plan (a weekly team without a start time: "No start time set"; a special team: "No race
  planned"), and gets no warning when it uploads nothing; a race moved to another day leaves nothing behind on the
  regular day. A race that is over is never red: it sits under "Over".
- **Your account** (`/account`, captain accounts Task 6): the person's name, its own address in full
  with Change e-mail, ways in (mail; Google; Discord), signed-in devices (End, End all other devices,
  Log out everywhere), its clubs with role, each club's name the way into it, and Leave (it asks
  first), its activity and Delete account. With a club open it is a captain page of that club (the
  sidebar, the breadcrumb, the cards in columns, the footer with Your account marked), with none a
  public page; it needs no script either way (the routes table, above). The Sign-in card of the club
  settings went there.
- **Club settings** (`/manage/settings`), in this order (user, 23 Nov 2026): Club (name, zone and
  "Targets in" W/kg or watts, the unit of the rider tables, `club.targetUnit`; W/kg when never set),
  "Who gets your plans" (the private-club switch, a rider code shown once; only while private clubs
  are on on this server, or for a club still private from before, which can be made open), "Get
  help from the operator" (Allow the
  operator in with an optional one-line note; while on "The operator may open this club until Thu
  26 Nov" with the note and Stop; Operator page, below); then the band "Records": the recordings
  (team, date, rider, a Delete button each that asks first) and their quota, the activity, and
  Remove a rider by Zwift ID; last Delete club, and Log out on a phone. Captains cannot download a
  recording. The zone select lists the common zones first (a group "Common": London, Dublin, Paris,
  Berlin, Amsterdam, Madrid, Helsinki, New York, Chicago, Denver, Los Angeles, Sydney, Tokyo, UTC),
  then "All zones"; the club's zone is selected where it first stands, and the runtime's own zone
  names stay (it knows `Asia/Calcutta`, not `Asia/Kolkata`), so a stored zone always works. Add a
  club's registration page has the same select.
- **Team settings** (`/manage/team/<slug>/settings`): the team's name as the title, "Team settings"
  above it (kept from 1024 px, where the breadcrumb hides the club's kickers); the name (its field
  named for screen readers only: the card's heading says it), the race day and time; at the end the
  ZwiftGopher link card ("New ZwiftGopher link", rare and drastic) beside Delete team.
- **Hints are one line** on both settings pages (user, 23 Nov 2026); what more there is to say stands
  in a closed "More" fold under the hint ("More about Remove a rider" for screen readers), safety
  included: how an address change is confirmed; Remove a rider's full GDPR explanation; why the
  operator keeps recordings; what a new ZwiftGopher link ends.
- **The settings pages on a computer** (club settings and a team's settings; user, 23 Nov 2026):
  from 1180 px they use the team page's frame (its width and left edge, the breadcrumb and title as
  they are) and their cards flow into as many columns as fit (CSS columns of 24rem or more: two in
  that frame), in the page's order down each column, a card never split, the band "Records" kept with
  its card, the danger zone last at the whole width. From 1024 px they are at the wide pages' scale:
  buttons as the hub's and the team page's (15 px, 44 px high), labels and card text 15 px, inputs
  15 px and as high as the buttons beside them. Phones and 1024–1180 px keep one column; phones keep
  their sizes (inputs 17 px, so iOS does not zoom).
- **After a POST** the server answers 303 to the page the form came from, which shows what was done
  once (the flash). It is kept in memory for 5 minutes, bound to the club and the path, and only
  its id travels in the `__Host-pl_flash` cookie, so a restart loses at most a message. On the team
  page the flash stands under the card's head (the title with the sheet's ✕, the plan code line; user, 24 Nov 2026), in the
  flow, with a close × of its own and no auto-close; from 1180 px it floats over the card's top instead (user, 24 Nov 2026: a box of its own, `.cp-note`, right under the
  action row, on the card's width, below an open question), so the card and the list never move, with a
  close × (a 44 px link to the page's own URL, which the script turns into removing the box and
  focusing the card; a clean message goes by itself after 6 s, a red one or one that holds the reload
  stays until closed; an action opening its question closes it); Store's carries what the Store did (Upload and Store,
  below). The rider-code page, the confirm pages (the no-script path of every action that asks
  first) and refusals are direct answers.
- **Reload.** The hub and the team pages reload themselves every 30 seconds from 90 minutes
  before to 60 minutes after a live plan's start; outside that window a team page with plans from
  ZwiftGopher waiting reloads every 60 seconds. Pages with forms to type into never do (the upload
  page among them). The team page reloads its own URL, so what is picked stays picked; while it shows
  a Store form, or a Store's result with something to keep (a red line, a warning, a team still to
  do), it does not reload (without the script it then has no meta refresh) and says so under the
  card: "Not updating while the Store form is open · Refresh" ("… while this result is shown …"),
  Refresh a plain link to the page as it is. Once the card shows a version again it reloads again; a
  clean result ("is live", "Stored as v4 …") holds nothing and goes with the next reload, so the live
  card keeps counting. With the script the
  reload is guarded: not while the tab is hidden, a field has focus, a menu is open, a confirm strip
  is open or a form was changed, and only after a HEAD request of the page answered; otherwise the
  page says "Not updated since ..." with a Try again link. Without the script a `<noscript>` meta
  refresh does the reload.
- **The script** (`/static/app.js`, `server/client.mjs`) is the captain pages' interface. On the
  team page a click on a row (or a phone sheet's close link) fetches the panel alone
  (`?v=<id>&panel=1&tv=<team version>`), drawn by the same server function as the whole page, and
  swaps it in without a page load; it puts the row's URL in the address bar (`pushState`), and Back
  and Forward swap again. Only the answer to the last click counts. Any answer but a 200 (409: the
  team changed since the page was drawn; 404, 429) loads the whole URL instead. The Store form
  redraws itself the same way (the panel fetched with the form's fields) when the team, the race or
  the plan change, a date is picked in the calendar (a click anywhere in the date field
  opens it), and when the race date, the start time or the event link is left (a typed date or time
  also a second after its last digit, never midway), keeping the scroll position, the focus and the
  type the captain typed; Enter in a field of the form presses Store, never Make live. Then the confirm strips; the guarded reload; copy buttons. It draws
  no preview of its own (the warning lines and the rider table are the server's). It writes text through
  `textContent` only, and everything it shows comes from the server's page or fragment, parsed with
  `DOMParser`. The Content-Security-Policy is `default-src 'none'; script-src 'self';
  connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none';
  base-uri 'none'`.

**Upload and Store.** A plan arrives in two steps: the upload (or a push from ZwiftGopher), then
Store in the Store form on the team page.

**Upload** (`POST /manage/upload`, multipart, from the upload page):

| Field | Meaning |
| --- | --- |
| `team` | fixed by the page |
| `json` or `paste` | the planner's JSON as a file, or pasted; the pull watts come from its `pull_power` (export it from ZwiftGopher with pull power) |
| `forPlan` | the plan the page was opened for ("Upload for Sprockets", a link of the plan ⋯'s former "New version"), else empty; it only preselects |
| `forDate` | the race the page was opened for (`date=`: "Upload for Sprockets", a link of the race ⋯'s former "Upload a file for this race"), else empty; it only preselects, and only a race of the team still to race |

It checks the content (Zwift IDs, names, at most 40 riders with the planner's roster, at most 64 KB stripped),
strips it, makes an **inbox entry** and answers 303 to the team page with the entry picked
(`/manage/team/<slug>?e=<id>#panel`), its Store form open. A refused upload answers 400 with the
upload page and the reason on top, and makes no entry (no file and nothing pasted: "Choose the
planner's JSON export, or paste it."; anything but a planner JSON: "This is not a planner JSON
export."). The captain picks the file and presses Continue: nothing goes on by itself. Only "Paste
the JSON instead" is a fold. The upload is the second way in: the team page leads with "Plan on
ZwiftGopher" and has "Upload a file" beside it (under it on a phone). There is no text export any more (a `text`
part is read and ignored); the text rows of plans stored before stay, and riders still get them.

**The Store form** (the panel of `/manage/team/<slug>?e=<id>`) changes nothing. It is in the card
(user, 23 Nov 2026), from 1180 px in the right column, on a phone in the sheet: the rider table, the
form's fields under it, its warning lines (when any), then Store and Discard; the plan's row in the list stays a plain
picked row, so the list does not move. The form holds only what the card and the
list do not say: no card repeats the riders' names (the row says when the plan came and how many
ride), no line names the page's own team, and the race only in the race fold's summary. A new
version takes its plan's race as it is (user, 23 Nov 2026): the race date, the start time and the
event link are in the form for "New plan" only, and the server ignores any of them posted with a
version; the race's ⋯ (and the plan's) change them.
It draws what Store would do, as a dry run on a copy of the club:
- the **team**, preselected: the upload's own team (or the club's only team), with the others in an
  "Other team" fold (a Store for another team lands on that team's page; a team chosen there names
  itself above the fold);
- **Store as**: one row per plan of every race ahead, nearest race first (controller ruling 23 Nov
  2026), "New version of 'Rollers · fast'" with "live · v2 · 16:05 · 7 of 8 riders the same"
  (starting with its race's day, "Thu 26 Nov · v2 · …", when the plans are of more than one race),
  then "New plan"; a plan of a race that is over is no choice. A version's race is its plan's: the
  table and the warnings follow it. Preselected is the plan the upload page was opened for, else the one
  plan of this race whose earlier uploads carried the same planner name, else "New plan" when the
  race has no plan yet; otherwise nothing, and the captain picks (Store without a plan answers "Pick
  a plan."). Riders in common are shown but never preselect: a fast and a slow plan share most
  riders;
- the **type**, only for "New plan", after "Store as", the last field before the race fold (optional, at most 30 characters, suggested from the team's
  earlier types; a new version keeps its plan's type). It is prefilled from the name the plan came
  with (user, 23 Nov 2026): "Rollers slow" for the team Rollers gives "slow" (the team's name at the
  start dropped in any case, with the separators after it: space, "·", "-", "–", "—", ":"; trimmed,
  at most 30 characters); a name that is only the team's, or none, leaves it empty (the page then
  shows "Plan"), and so does a type the race has already or one the type rules refuse. The captain
  can change or clear it before Store; a redraw keeps what was typed. Within a race every plan's type is its own,
  and at most one plan has none: a second plan needs a type;
- last, for "New plan" only, the **race fold** (a fold at the form's bottom, below "Store as" and
  the type, so opening it or a choice there moves nothing above): first the **race** radios when the
  team has two or more races ahead, one per race ("Sun 22 Nov · 18:00", "2 plans"), the form's race
  checked (the race the upload page was opened for, else the team's nearest race still to race; a
  pushed plan carries no date, so it is never filed under a race silently; choosing another race
  redraws the form for it), then the **race date** and the **start time** side by side, each hint
  under its box, then the event link. Its summary says which race the plan joins, as the date decides it: "Race: Thu 26 Nov ·
  19:30 · Change" (an emptied time: the race's, which Store keeps), with "· Event 5123456" when the
  race has an event (the link typed, else its own, else the one it learned, unless the time typed
  moves the race, which clears that one), "Race: no date yet" without one. It is closed for a weekly team whose next
  race is prefilled, and open when the captain has to look: a special team, no race
  ahead to prefill, a race other than the team's next one (another race radio, a typed date, or the
  date the upload named), a dry run that says something about the date, the
  time or the link ("Choose the race date.", "Enter the start time as HH:MM.", a link that does not
  parse), and a refused Store about them (a date that is no date, a race that is over, a time that
  is no time, a link that does not parse, the form drawn for another race, the race's start time
  changed meanwhile, or a team or plan changed without a redraw while a date was typed: the form is
  drawn for its default race, and the fold shows the typed date went). Closed, its fields are posted
  all the same, so a Store without the script stores the prefilled date and time. With the script,
  opening it sets the hidden `raceOpen` the redraws send, so a redraw keeps it open, and one closed
  while a redraw runs stays closed; a required field left empty in it opens it. The race date is one date field,
  prefilled with the form's race (the team's next race by its rhythm); a click anywhere in it opens
  the calendar where the browser can (`showPicker`), and without the script it is a plain date field;
  its hint says "Another date makes a new race" (an extra race needs no second team). The **start time** is prefilled for every kind of team, with no
  hint: the race's own time, else the weekly team's (19:30), and required whenever it is prefilled
  (user, 23 Nov 2026; a weekly team without any start time draws it empty and not required, and
  the race fold open). The time posted is the race's own, the team's included. The prefill
  follows the date; a time the captain typed for the drawn date stays. Then the **event link**
  (Zwift or ZwiftPower; only its id is read, nothing is fetched; under it the link the chosen race
  has now: "This race's event link now: 5123456"). A special team's start time is required for a
  new plan: it is prefilled with the race's start time for that date, else the team's old start
  time, else empty, and (as a weekly team's) never carries over from another date. Time and link
  belong to the race: a time given here sets the race's start and a link its event link, for every
  plan of that race, so a mistyped time is fixed in the race's ⋯ (a special team's race without any
  start time too: its callout and the hub point there); the
  warnings and the Store flash say so ("Race on Sun 29 Nov now starts at 21:15 (was 20:15); 'Cogs ·
  slow' moves with it.", "Race on Sun 22 Nov now has event link 5123456. … Riders in another event
  then get nothing from 'Rollers', the race's live plan."). An empty time or link leaves the race's
  as they are. A time that is over already is refused ("The race on … is over"). A
  Store for another race than the form was drawn for (a date typed, or another race radio, without a
  redraw) stores nothing: the form is drawn for that race ("Check the choices: the preview was for
  another race."). So does a Store after someone else changed the race's start time since the form
  was drawn (another captain, or the race's ⋯ in another tab; also the team's time, for a race stored
  before times were pinned, which follows it): the form is drawn again with the race's time as it is now ("Check the choices:
  the race's start time was changed meanwhile."), so a time the form only showed never puts the race
  back;
- **the warnings**, only what applies, as plain lines with their icons right above the card's
  action bar (user, 23 Nov 2026: no "What happens" heading, no line saying what Make live or Store
  does: the buttons say it, and Make live's question in the race window says when riders get it).
  From a dry run of each button: the riders Make live moves and the teams it leaves with a hole
  ("Ben moves from Sprockets to Rollers.", "Still to do: Sprockets": only Make live changes who
  rides where); when Store alone would leave the race with nothing live, "Store: new plan 'Gears',
  not live. Riders get no plan for this race yet." (for a version "Store: v3 of …", the same file as
  the newest version "Store: same as v2, not live. …"); what a cap drops; the team hint ("This plan
  says Sprockets", "It looks like Sprockets (7 of 8 riders)"), a change made by someone else since
  the form was drawn (`base`), no start time, a race that is over, a special race's start time this
  Store changes, what the event link does to the race ("Race on Sun 22 Nov now has event link
  5123456."), no pull watts, the import warnings, and "Pick a plan." and the other refusals. While
  the date (or a special team's start time) is still empty it says "Choose the race date and start
  time." in a neutral line: an error shows only for a value that is there but wrong, or on Store.
  What changed is not a line here: the rider table shows it. With nothing to warn about the card
  ends with the table and the form's fields, then the bar;
- the **rider table** of the plan, against the live version of the race the form has chosen (no
  team or date chosen: nothing to compare), never the planner's roster; then the card's actions
  (user, 23 Nov 2026; there is no Make live box; from 1180 px in the row under the title, below that
  the card's bottom), in this order: **Discard**, 24 px or more from Store, **Store** (a secondary,
  bordered button in both themes: it stores only, as for a spare or variant plan) and **Make live**
  (the primary button, always the rightmost: it stores and makes live; "Store and make live" for
  screen readers). Store and Make live sit outside the form and post it by `form="store-<id>"`; Enter
  in a field presses Store. Make live asks first,
  in its place (the strip over the action bar: "Riders in the event get 'Rollers · fast' v3 instead
  of 'Rollers · slow' v1 within a minute. Make it live anyway?"), only in the race window (the gate
  open) while another version is live in that race; before the gate, or with nothing live there, it
  acts at once. The same for a plan from ZwiftGopher and an upload. Without the script Make live
  posts and, when it must ask, the server answers with that question on a page of its own whose
  "Make live anyway" posts the form again with `confirm=1`.

With the script, a change of team, race or plan, a date picked in the calendar (at once,
on its change), and leaving the race date, the start time or the event link (a typed date or time
also a second after its last digit, once complete, never midway), redraw the
form in place (the panel fetched with the form's fields: `team`, `race`, `as`, `type`, `date`,
`start`, `startFor` (the race the form was drawn for), `startWas` (that race's start time as drawn),
`event`, `drawn`, `touched`, `raceOpen`). A redraw for the same team and plan keeps what was chosen; after a team
or plan change the type goes back to its default, unless the captain typed it (`touched`).
While a Store form is open the page does not reload itself, and says so (Reload, above). Without the
script nothing redraws: a
plan chosen by hand, or another team or race, makes the first Store answer "Check the choices: the
preview was for another team or plan." with the form drawn for that choice, and the second Store
stores. Tell captains: without the script a received plan with no plan preselected needs two
presses of Store.

**Store** (`POST /manage/inbox/<id>`: `team`, `race`, `as`, `live`, `confirm`, `type`, `date`, `start`, `startFor`,
`startWas`, `event`, `base`, `drawn`, `touched`, `raceOpen`, the last two only carried for the page;
`live=on` is Make live, `confirm=1` its confirmed question) stores the version and removes the entry, in one step, and
answers 303 to the team page with the new version picked: `?r=<race date>#panel` when it is live now
(the race's live pointer, so a reload follows live), else `?v=<id>#panel` (a Store for another team:
that team's page) and the Store flash in the panel's head: "'Rollers · fast' v3 is live for Thu 19
Nov 19:30. Plan code RE5CFQ." or "Stored as v2 of 'Rollers · slow', not live. Riders keep 'Rollers
· fast' v4.", then when riders get it (and the plan live before that stays as another plan), the
race's event link, what this changes (what a cap dropped, the moves, the teams still to do, each
with its way to the upload page "Upload for Sprockets") and the warnings (no Undo). A version stored not live has Make live as the card's primary
button (it asks first in the race window while another plan is live); into a
race with nothing live the flash says in red "Stored as v1 of 'Rollers · sunday'. Not live: riders
get nothing until you press Make live." and Make live is the primary button. There is no "Wrong file?" and no Undo: a wrong file made live is undone with Make
live of the version live before (its card says "Was live …"). While the flash's result has something
to keep (a red line, a warning, a team still to do) the page does not reload itself and says so (closing
the message releases it); a
clean result goes with the next reload (from 1180 px after 6 s). A plan whose content and event link equal its newest version
(a new version's type is its plan's) stores nothing ("Same as 'Rollers · fast' v2: nothing new
stored."); Make live still makes that version live. A refusal (a race already over, a special team's plan without a date or start time, an
empty or taken type, a cap) answers 400 with the team page, the entry picked and its form as
posted, the reason on top, and the entry stays. Store pressed for a team or plan the form was not
drawn for stores nothing and draws the form again ("Check the choices"). A second Store of the same
entry answers 400 with the team page, whose panel says "This plan is stored or no longer here."
**Discard** (`POST /manage/inbox/<id>/discard`) removes the entry and goes back to the team page (or
the hub, where its Discard was) with "Discarded the plan with 8 riders (Ben, Cleo …)."

The body may be 256 KB (the planner's raw files are larger than the stored plan, which is at most
64 KB; a raw export of 40 riders is about 90 KB). Before any file is parsed, a file with more than
16 levels, 4000 objects and arrays or 20000 commas is refused: a planner export has far fewer. An
upload takes the club's slot: one body per club at a time, 8 on the server in all (more get 503
with `Retry-After: 5`). Uploads and draws of the Store form share a budget of 60 per club per 10
minutes (429 with `Retry-After: 600`): every draw of the form (the whole page with a plan not stored
yet picked, or the panel's redraw) runs the dry run and counts, so one upload costs 2 (the POST and
the first draw); a refused Store does not count. Pages from before plan versions (`POST
/manage/undo`, `POST /manage/upload/preview`), Restore from before 0.5 (`POST /manage/plan/back`) and
the Undo of a Make live from before 23 Nov 2026 (`POST /manage/live/undo`) change nothing and answer 303 with "This page was out of date. Nothing was changed." Deleting a
team retires its slug for good and counts against the
daily limit below.

**Operator page** (`/admin`). HTTP Basic login with `ADMIN_USER` / `ADMIN_PASS` (else the
`UPLOAD_*` pair, and the start line says `admin: on (UPLOAD_* fallback — set ADMIN_*)`); without a login set, every `/admin` path answers 404. It shows your own client
address as the server sees it, the registration switch (stored in `paceline.db`, wins over
`REGISTRATION`), the clubs with status, their Club people (name and address in full, for an active
or pending club), creation time and size, the people, the database (below) and the last 20 mail
results (time, kind and SMTP reply code, never an address or text). The page answers `no-store`
behind its login, so the addresses may show there; no link or token is ever shown: a link signs in
nobody, and what the operator starts goes by mail. Per club: **Invite as Club** (an active club
whose captains are all gone or cannot get in: an address, then the invite mail as a captain's
invite sends it, from "The Paceline operator", with the Club role, `by` nobody, under the mail
budget `other` and not on the club's 10 mailed invites a day; the club's 10 open invites hold; the
activity says "Operator invite: Club", the server log `admin: invite to <cid>`; whoever opens the
link and joins is Club; a refused mail keeps neither the invite nor the line), Restore (within 7 days of a deletion; its links, confirmations and open invites end, its members
come back where their accounts still exist, no device ends, and every Club person gets a mail that the club is back, with the start page to sign
in; when no Club person is left, the restore answers 400 with a field for an address and restores
nothing, and with an address it restores the club and sends that address the operator's invite as
Club (a Team member of the club who joins with it becomes Club); a refused invite mail leaves the club restored without it, and the page says so) and Purge
(deletes at once and frees the name; its people keep their accounts); an active club also links to
its recordings (below). **People** lists every account, oldest first: name, address, its active
clubs with the role ("Kettenfett RC (Club), Spokesmen CC (Team (Rollers))"), created and last used
(UTC), and **Change address** (a person who lost access: the new address gets the confirmation
mail a person's change sends to a new address, and only when it confirms itself does that person's
address change, every device of the person end, Discord and Google get removed, its delete
confirmations in every club end (the same write) and the old address get a notice; the person's log
says "Operator changed the address", the server log `admin: address of person <pid>`; the page
names the address the confirmation went to in full, and another Change address replaces the earlier
one, whose link then no longer works). What the operator writes into a club or person log carries
no person (`by: null`).

**Help requests and Open club** (support access, user 25 Nov 2026). A captain who wants the
operator to look into the club presses "Allow the operator in" in Club settings, with an optional
note on the problem (one line, at most 200 characters, cleaned like a name). The request runs for 7
days from then (`club.support = {until, note, at}` in the club's JSON, ISO times; a club stored
before has none, read as off; `at` is the start of the run); allowing again while on renews it to
7 days from now and replaces the note in the same run; Stop ends it at once. An ended request (by
time or by Stop) leaves nothing behind: Stop clears it, and the store's sweep (every 10 minutes)
clears one that ran out, so its note is not kept; a restore from the trash clears it too and ends
the club's operator sessions. The club's activity notes "Operator help allowed until <day>", each
"Operator opened the club" and "Operator help stopped" (the end by time needs no line: the first
names it). `/admin` lists the running requests in **Help requests**, above Clubs (name, note,
until in UTC; "No club has asked for help." when none), each with **Open club** (`POST
/admin/open`, behind the same login and same-site check as the other actions; a club without a
running request gets the admin page with 409, an unknown one 404, and nothing is set). Open club
makes no sign-in and changes none of the club's tokens and not the browser's sign-in cookies, so the
captains stay signed in: it sets the operator cookie `__Host-pl_op` (`HttpOnly; Secure;
SameSite=Lax; Path=/`, a session cookie without `Max-Age`) with a random token the server keeps in
memory for 1 hour together with the run it was opened under (a restart ends it), notes the opening in the club log, logs
`admin: opened <cid>` (the id only) and goes to `/manage`. While the cookie works (a known token
within its hour, an operator login configured, the club still active and the same run of its
request still running: Stop or the 7 days end it with the next request, and a new allow after an
end starts a new run that an old cookie never opens), it wins over the sign-in cookies: the
**operator view** of that club, with a band on top of every captain page, "Operator view of
Kettenfett RC · until 14:30 · Leave" (the earlier of the hour's end and the request's, in the
club's zone). The operator can do what a captain can (teams, plans, Make live, settings, Remove a
rider), except what changes who owns the club or who gets in: Delete club, Log out, the rider code (Make private, New rider code, Make open; the card
"Who gets your plans"), People (invites, roles, Remove: the card is read only, with the addresses), a team's New ZwiftGopher link and the help card itself show "Not in the operator view." instead of their forms, and their POSTs
answer 403; the footer has no club switch, no Your account and no Log out. The captain's address,
devices, Discord and Google are on `/account`, which never takes the operator cookie (without the
captain's own sign-in it goes to `/signin`, and its POSTs answer 403), and Add Discord's and Add
Google's start and return refuse the operator cookie alone (a browser that also holds the captain's
own sign-in adds the way to the captain). Leave (`POST /manage/operator/leave`)
clears the cookie and goes back to `/admin`. A cookie that no longer works is cleared with the
next `/manage` request and the sign-in cookies decide; it is a session cookie, so it goes when the
browser closes in any case. Change address of a person and Invite as Club stay the way in when no
captain can get in any more: the first ends every device of that person and removes its Discord and
Google once the new address has confirmed itself, the second gives the club a new Club person.

The throttle on wrong logins is described under Limits: **choose `ADMIN_PASS` long and random**
(`openssl rand -base64 24`), because correct credentials always pass and the throttle cannot stop
guessing by design.

**Recordings for analysis.** "Recordings (n)" in an active club's row opens
`/admin/recordings?cid=<cid>`: the club's recordings by team and race day in the club's time zone
(as captains see them on `/manage/settings`), each with the rider's name as the club's plans give
it (else the Zwift ID), the start time and size, and a Download link
(`/admin/recordings/file?cid=&slug=&file=`: the stored `.jsonl.gz` as it is, named
`<team>-<day>-<HHMM>-<rider>.jsonl.gz`). **Download race** per group
(`/admin/recordings/race?cid=&slug=&day=YYYY-MM-DD`) gives one uncompressed tar,
`<team>-<day>/`: the recordings (`<rider>-<session>.jsonl.gz`), `plans/<SIG>.json` for every plan
code they name (the team's versions, then its archived ones, in the server's stored form that
`--plan` reads), `MISSING-PLANS.txt` for codes no version holds any more, and `README.txt` with the
`node "$PACELINE/tools/ride-report/report.mjs" … --plan SIG=plans/SIG.json` line of each recording
and a reminder to delete the folder after the analysis (retention and Remove a rider do not reach
downloaded copies) (the ride report reads `.jsonl.gz` as it is; see `tools/ride-report/README.md`). Unpack it outside
the repository. Only indexed recordings are served, by paths built from checked parts, streamed from
disk; a file that changes while it is sent ends the answer. Held back (no link, not in the tar, 404)
are the recordings the reconcile holds until a check of them against the erasure list succeeds (a
failed or unreadable one stays held), and every
recording that began before a removal not applied in full yet (a Remove a rider still running, or one
that failed and runs again at the next start); while `erasures.jsonl` cannot be read nothing is served
(503). GET only, `no-store`; each download logs one line without names or Zwift IDs:
`admin: download <cid> <slug> file (1 files, <bytes> bytes)` or
`admin: download <cid> <slug> <day> (<n> files, <bytes> bytes)` (n: the recordings in the tar).
The links carry the file name (`<session>-<Zwift ID>`) in the query string: keep the proxy's access
log off for `/admin`, or treat it as holding Zwift IDs.

The **Database** section of `/admin` shows the size of `paceline.db` and the last nightly dump
("Last dump: <date>, <size> KB.", or "No dump yet; the first is written after 03:00."). When the
last attempt failed, a warning below says when (UTC) and why; it goes with the next good dump. See
Database dumps.

## Mail

Mail is **on only when `SMTP_HOST`, `MAIL_FROM` and `PUBLIC_URL` are all set** (`PUBLIC_URL` defaults
to `https://<PACELINE_HOST>`). `SMTP_HOST` alone does not turn it on: registration then stays closed
and the start line says why, for example `mail: off (MAIL_FROM unset)`. With mail on the start line
reads like `mail: on (smtp.example.org:465 tls); admin: on; registration: open`.

| Mode | Variables |
| --- | --- |
| implicit TLS | `SMTP_SECURE=tls`, port 465 (the default for `tls`) |
| STARTTLS (required) | `SMTP_SECURE=starttls`, port 587 (the default) |

The certificate is checked against `SMTP_HOST`; a server without TLS is refused. `SMTP_USER` and
`SMTP_PASS` (both or neither) log in with AUTH PLAIN, or LOGIN if only that is offered. Links in
the mails are built from `PUBLIC_URL`, never from the request's `Host` header. The mails: the one
sign-in mail (its three texts below), confirm an address change (to the current address), confirm
the new address, "your address was changed" (to the old one), confirm a deletion (a club's or an
account's), the club is back (after the operator's Restore), an invite to a club (People and
invites), and with Discord or Google the notice of such a sign-in and "… was added to / removed from
your account". There is no confirmation mail for a new club. The sign-in mail has three texts, picked
when it is sent: "Your Paceline sign-in" (a link and a code; for every address, with an account or
new), "Paceline: sign in and add Google" (an address with an account asked from Create account: its
link or code also adds the way, in the browser that went there only) and "Paceline: no account with
this address" (I have an account with an address that has none: no link or code that signs in, the
Sign in page as its link). They share one mailer kind, `sign-in`, and its budgets (`signin` for an
address with an account, at its stored spelling; `new` for any other, as typed), so the mail limits
never tell whether an address has an account. They are in English, plain text
with an HTML version (multipart/alternative); the HTML loads nothing from elsewhere and links only
to `PUBLIC_URL`.

Mail leaves from a queue in memory: it is lost on a restart and never makes an answer wait. A
failed mail is tried again after 1 and after 5 minutes, then dropped. Failures show on `/admin` as a
kind and a reply code only. Without mail nobody can sign in by mail, Register a club is closed, and
Change address on `/admin` sends nothing; Continue with Discord or Google still signs in the accounts
they were added to, without its notice, and Create account still makes an account only for the
verified address Google or Discord gave, kept as it is, when it has no account. A changed or
unverified address, an address that has an account and I have an account need the mail: they get
the answer every sign-in request gets there, and nothing is sent or opened.

## Limits

All counters are in memory only (a restart clears them). Where a limit is reached, the neutral
forms (Sign in, Create account with an address that gets the mail, I have an account, an old link's Send a sign-in mail) answer as usual and send nothing; the others refuse. The caps on stored
data (plans, the inbox, plan codes) are constants too.

| What | Limit |
| --- | --- |
| sign-in requests (Sign in, also from an invite page; Create account with an address that gets the mail; I have an account; an old link's Send a sign-in mail), per client address | 5 per hour, 20 per day |
| clubs started per client address | 3 per day (Register a club) |
| clubs a person started | at most 3 still active (Register a club; a club joined by invite does not count) |
| active clubs | `MAX_CIRCLES` (50); Register a club is closed beyond it |
| pending sign-in requests | 3 per e-mail address (a fourth replaces the oldest), 200 in all (the oldest goes); 15 minutes each; the name pages of new addresses: 200 in all, 15 minutes each |
| wrong sign-in codes | 5 per request, and 5 per asking page, counted the same whether or not the address has a club and not started anew by asking again (the 5th of either ends the page's request: "Ask for a new mail"); 20 per hour per client address, then no code is tried for that client |
| devices | 10 per person (an 11th ends the one used longest ago); each 30 days after its last use |
| Discord, Google | each way: 20 starts and 20 returns per hour per client address (each counted apart; then "Too many tries, wait a bit", 429); 200 flows and 200 Create account registrations in memory for both together, 10 minutes each |
| mails per e-mail address | 3 per hour, 10 per day; the sign-in mails apart (every one, with or without an account): 5 per hour, 20 per day; the notices of Discord and Google sign-ins apart from both: 5 per hour, 20 per day |
| sign-in mails to addresses without an account (budget `new`) | 50 per day in all, apart from the rest |
| all other mail | `MAIL_MAX_PER_DAY` (200); the sign-in mails and the Discord and Google notices each have a count of their own of the same size |
| the operator's notices of removals | 50 per day, apart from the rest, no per-address limit |
| team deletes per club | 20 per day (429 beyond) |
| people | 20 members and 10 open invites per club; a person in at most 20 clubs; an invite works once, for 7 days |
| invites mailed per club | 10 per day, counted when the mail is queued (429 beyond; an invite with a link counts nothing) |
| Remove a rider per club | 20 per day (429 beyond; a repeat that finds nothing new is free) |
| wrong logins on `/admin`, per client address | 10 per 15 minutes, then 429. Correct credentials always pass |
| wrong rider codes, per public client address | 20 per hour, then 429 for checks that carry codes |
| recordings | 4 new files per day per rider and team; one body at a time |
| plan uploads and Store form draws | one upload body per club at a time, 8 on the server in all (503, `Retry-After: 5`); uploads and draws together 60 per club per 10 minutes (429, `Retry-After: 600`) |
| plans | 8 per team (a full team drops its oldest raced plan, else the upload is refused), 5 per race, 20 versions per plan: the oldest version that is not live goes, and the Store form says so first |
| inbox | 20 entries and 640 KB per club, one entry at most 320 KB; an upload drops the oldest, a push is refused (409); an upload goes after 24 hours, a received plan after 7 days |
| ZwiftGopher push | 30 per team per hour (429, `Retry-After: 3600`); 60 failed tries (unknown or expired tokens) per public client address per hour, valid pushes not counted; one body per club and 2 on the server at a time, apart from the uploads (503, `Retry-After: 5`); the body at most 256 KB (413) within 10 seconds (408) |
| plan codes per recording | 10; the rest are ignored |
| recordings | 5 000 per club |
| archived plan versions | 1 000 per team (the oldest no recording uses goes first, then the oldest) |

**Client addresses.** Every per-address limit depends on the server seeing real client addresses.
Behind a proxy it takes the `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` from the end (default 1).
Check it once: open `/admin` from your home network and from a phone on mobile data; the page shows
"Your address as the server sees it". You should see two different public addresses. If both show
the same internal address (`10.`, `172.16` to `172.31`, `192.168.`), try `TRUSTED_PROXY_HOPS=2`.
If real addresses still do not arrive, every per-address limit acts as one global limit for all
clients, and so does a reverse proxy's own rate limit.

**Time limits behind a proxy.** The server gives a recording upload 120 seconds. A shared Traefik
with a 60 second `readTimeout` cuts a slow upload sooner, so an upload from a slow connection can
fail there with a 408 or a dropped connection even though the server would wait. The mod tries again
later. Raise the proxy's `readTimeout` on the entrypoint if large recordings must get through.

## Health check

`GET /healthz` answers `ok` (the image's Docker health check uses it). The port opens only once
`paceline.db` is open and loaded, so the first start can take up to 12 minutes: the wait for the
database lock after a host crash (up to 10 minutes) and the one-time import of the old files. The
image's health check gives the start 12 minutes (`--start-period=12m`).

## Data layout

Everything but the recordings lives in one SQLite file, `DATA_DIR/paceline.db` (`/data` in the
container), opened with Node's built-in `node:sqlite`; the recordings are files beside it. One
writer: the server holds an exclusive lock on `paceline.db` for as long as it runs. A second server
on the same data folder waits for that lock (a line every 30 s, giving up after 10 minutes with exit
code 1) and never opens its port. Run one instance only.

```
DATA_DIR/
  erasures.jsonl            every Remove a rider (club, Zwift ID, time), applied again after a
                            restore; never restored from a backup (see Recordings)
  paceline.db               all state but the recordings: the clubs (teams, plan versions, the
                            inbox); the trash (deleted clubs, 7 days, operator restore only); ids of
                            deleted clubs (30 days) and retired team slugs (forever); last checks of
                            listed riders (14 days, at most 300 IDs per club); the operator's
                            registration switch; the recording index with the plan codes found in
                            each recording; the archived plan versions recordings used
  paceline.db-wal           SQLite's write-ahead log, while the server runs (no -shm: exclusive locking);
                            emptied to 0 bytes after each nightly dump
  logs/<cid>/<slug>/<session>-<athlete>.jsonl.gz   recordings (also of clubs in the trash)
  logs/.incoming/           uploads being written; what a crash leaves goes after a day
  logs/<slug>/              v1 recordings, left as they are, never read
  dumps/paceline-<date>.db  nightly dumps of paceline.db, the newest 7 (see Database dumps)
  dumps/paceline-pre-races-<date>.db   the copy taken before schema 3 (0.4, races) changed the
                            data; not one of the 7, deleted (while 0.4 or later runs) with the
                            first nightly dump 7 days after its date
  dumps/paceline-pre-plan-types-<date>.db   the copy taken before schema 4 (0.5, one type per
                            plan) changed the data; kept and deleted the same way (while 0.5 or
                            later runs)
  dumps/paceline-pre-accounts-<date>.db   the copy taken before schemas 5 and 6 (captain
                            accounts) changed the data; kept and deleted the same way (while
                            captain accounts runs)
  imported-<date>/          the 0.3 files after the one-time import (circles/, trash/, backups/,
                            tombstones.json, seen.json, server.json, every sigs.json, versions.json
                            and .bad file): never read, delete by hand within 7 days (see
                            Upgrading from 0.3)
  plans/                    v1 plans, left untouched, never read
```

`<cid>` is the club's public id, 10 random characters (Crockford base32). Limits per club: 10 teams,
8 plans per team, 5 per race, 20 versions per plan, 40 riders (the planner's roster included) and 64 KB per
version, 20 inbox entries and 640 KB (320 KB per entry), 2 MB for the club's JSON (versions plus inbox). At start the
server reads every club from `paceline.db`, checks it (a club that fails the checks stops the start,
naming it) and keeps all of them in memory; registration limits active clubs to `MAX_CIRCLES`. Each
change of a club, and each operation that touches more than one table (trash, restore, purge,
Remove a rider, team delete, a recording's index row with its plan codes), is one transaction:
it is written whole or not at all.

A plan leaves the club with all its versions 7 days after its race (its date); no "last two"
plans are kept. A captain's Delete plan or Delete team removes them at once. Before versions leave,
those whose plan code a recording of the team holds move to that team's archive (see Recordings).

The first start of a server with `paceline.db` on a data folder of 0.3 (one with `circles/`) imports
that folder once: everything goes into `paceline.db` in one transaction, then the old files move to
`imported-<date>/`. A file it cannot read stops the start, naming the file, with nothing written or
moved. "Upgrading from 0.3" below has the details and what to do.

Club files from before plan versions lose their stored plans when they are loaded: the teams stay,
the start logs `club <cid>: <n> plans in the old format dropped (no plan versions); its teams stay`,
and captains upload again. From the production switch on, every change to stored data comes with a
migration (a schema step, `PRAGMA user_version`), or loads old data unchanged.

**Races (schema 3, 0.4).** A team keeps its races by date:

```
team = {name, start: 'HH:MM' | null, kind: 'weekly' | 'special', weekday: 1..7 | null,
        version, changedAt, races: {'YYYY-MM-DD': race}, …}
race = {start: 'HH:MM' | null, pinnedEventId: number | null, eventId: number | null,
        boundAt: ISO time | null, live: version id | null}
```

`race.start` null means the team's start time. A team stored before 23 Nov 2026 may still carry
`liveBefore` (what the Undo of the last switch needed): nothing reads or writes it any more, and it
loads and works unchanged (no migration). `pinnedEventId` is the captain's event link,
`eventId` and `boundAt` the event learned from a rider's check. Plans and their versions stay in
`club.sheets`; a version's race is the race of its team and date. A team has a race for exactly
every date that has a version of it (the race comes with its first plan and goes with its last),
and `live` is a version of that team and date or null. The first start of 0.4 converts every club,
in `clubs` and in the trash, from the 0.3 shape (the team's one live pointer and `raceStarts`, the
event link and learned event on each version, the club's race day) in one transaction, after a
backup (Database dumps): each team gets a race for every date with plans, its start from
`raceStarts` (special) or none (weekly), the team's live plan as its race's live plan, the event
link and learned event of the live version, else of that date's newest version (a different link
another plan of that date carried goes to the club's log), and a weekly team without a day of its
own gets the club's race day (Thursday without one), so no race moves.

**Versions (schema 4, 0.5).** A version is a row of `club.sheets`:

```
sheet = {team, date, plan, n, type, label, json, text, sig, at, via, liveAt?, zgShare?, …}
```

`plan` is the id of its plan (the versions of a plan share it, `n` counts them), `date` its race.
`race.live` may point at any version of the race, of any of its plans; Make live, Store with the live
box set `liveAt` (ISO time) on the version that became live, and it stays when another
version goes live (that version's card then says "Was live 18:57"). A version stored before 0.5 has no `liveAt`: its card says
nothing of it. **One type per plan:** every version of a plan has the plan's type and label. A Store as a
version takes the plan's type whatever the form posts, and Rename changes every version. The first
start of 0.5 gives every version, in `clubs` and in the trash, the type of its plan's highest
version and rebuilds its label, in one transaction after a backup (Database dumps), writing only the
rows that change; a club loaded from elsewhere (an import, a trash restore) gets the same on load.
No `copyOf` is written any more (Restore went); an old copy is an ordinary version.

**Accounts (schemas 5 and 6, captain accounts).** Schema 5 adds the table `people` (one JSON row
per person, `people.mjs`); schema 6 converts every club, in `clubs` and in the trash, in one
transaction after a backup (Database dumps; `migrate-accounts.mjs`):

- one person per address (case ignored, the oldest club's spelling), named "Captain" (renamable),
  created when its oldest club was, confirmed when one of its clubs is active or in the trash (a
  pending club's person is not, as a new registration's);
- each club gets `members` (that person, Club role), `invites: []` and `startedBy`, and loses
  `email`, `discord`, `discordOff`, its address-change tokens and its delete confirmations (they
  name nobody who asked, so they could never work; Delete club mails a new one); its club links
  stay;
- a club's Discord link goes to its person; one Discord account on clubs of two addresses goes to
  the person of the newest link, and the other club's activity says "Discord link moved to
  Captain's account" (and one whose person kept the Discord link of another of its clubs "Discord
  link replaced: the account keeps the Discord link of another of its clubs");
- a club's devices move to its person with the club's id as `cid` (at most the 10 last used per
  person); a trashed club's devices are dropped.

The first start of the 0.3 file layout (an import) converts the imported clubs the same way, in the
import's transaction.

## Plan check

```
GET /api/v3/rider/<zwiftId>?mod=<x.y.z>&joined=<cid,cid>&start=<ms>&event=<id>&sig=<code>
X-Paceline-Codes: <code,code>
```

| Parameter | Meaning |
| --- | --- |
| `zwiftId` | 1 to 12 digits, in the path |
| `mod` | the mod version, `x.y.z` or `x.y.z-beta.n`; required |
| `joined` | up to 10 club ids the rider joined; unknown ids are ignored |
| `start`, `event` | only from inside a Zwift event, and only together: the subgroup start (ms) and the event id. `start` must be within a day of the server's clock |
| `sig` | the 6-character plan code the mod holds; anything else is ignored |
| `X-Paceline-Codes` | header, up to 10 rider codes of private clubs, comma-separated |

A bad `zwiftId`, `mod`, `start` or `event` gives `400 {"error":"bad request"}`. The answer is JSON,
`Cache-Control: no-store`, CORS open (`Access-Control-Allow-Origin: *`; the preflight allows the
`X-Paceline-Codes` header).

```json
{
  "circles": [{"id": "k7f3q9x2m4", "name": "Kettenfett RC", "lists": true, "teams": ["Kettenfett Rollers"]},
              {"id": "p2m8c4t1v9", "name": "Spokesmen CC", "lists": true, "teams": [], "private": true, "code": "7Q4MZ2KX9B"},
              {"id": "h6r3w8n5d2", "code": "needed"},
              {"id": "x9v2c7m4q1", "gone": true}],
  "plans": [{
    "circle": {"id": "k7f3q9x2m4", "name": "Kettenfett RC"},
    "team": "Kettenfett Rollers", "slug": "kettenfett-rollers", "sheet": "h3k9q2",
    "label": "Kettenfett Rollers · fast", "role": "rider", "date": "2026-11-19",
    "startAt": "2026-11-19T18:30:00.000Z", "opensAt": "2026-11-19T18:00:00.000Z",
    "eventId": 4567890, "uploadedAt": "2026-11-18T20:11:03.000Z",
    "sig": "RE5CFQ", "etag": "\"RE5CFQ-1a2b3c4d\"", "body": true, "json": {}, "text": []
  }],
  "hint": [],
  "notice": null
}
```

- `circles`: open clubs that list the rider (up to 10 he has not joined, oldest first), every joined
  club that exists, every private club found by a code (`private: true`, with the code as the server
  read it), `{id, code: "needed"}` for a joined private club the caller holds no working code for,
  and `{id, gone: true}` for a joined club deleted within 30 days. Unknown ids are left out.
  `lists`: a live sheet of the club that is not used up has the rider as rider or on the bench.
  `teams` (new in 0.5.1): the names of the teams whose live, unused sheet has the rider among its
  riders (the bench, the planner's roster, doesn't count), sorted; the mod's Clubs table shows them.
- `plans`: at most one plan per joined visible club. `role` is `rider` or `bench`; a rider listing
  beats a bench listing, then the newest upload wins.
- `hint`: from inside an event only: clubs the rider has not joined that have a plan for this event,
  as `{id, name, riders, uploadedAt, body}`. `riders` lists the Zwift IDs only once the gate is open.
- `notice`: `MOD_NOTICE` when `mod` is older than `MOD_MIN_VERSION`, else `null`.
- `etag`: `"<plan code>-<8 hex>"` over the club, team, sheet, label and content (not `uploadedAt`).

### The 30-minute gate

A plan's content (`json`, `text`, `etag`, `eventId`, and a hint's `riders`) is sent only to a check
from inside an event whose matching sheet's planned start `S` satisfies `now >= S - 30 min` on the
**server's clock** (`startAt` and `opensAt` in the record; the caller's `start` never moves it). It
stays open until the sheet is used up, 4 hours after `S`. Before that, and for every check outside an
event, a record carries only `circle, team, slug, sheet, label, role, date, startAt, opensAt,
uploadedAt, sig` and `"body": false`. The 30 minutes are the constant `PLAN_OPEN_MS` in `select.mjs`.

The server learns a race's Zwift event id only from a check that gets the content (a race with an
event link set by its captain needs none). A rider's "in
event" mark is recorded once his own sheet in that club has opened, which can happen without content
(for example when an event pin does not match).

### Private clubs

A club is open or private. A private club has a **rider code**: 10 characters (Crockford base32,
shown as `7Q4MZ-2KX9B`; case, spaces and hyphens are ignored, O reads as 0 and I and L as 1). The
server stores only the code's hash: an HMAC-SHA256 keyed with `CODE_SECRET`, so a leaked data
folder or backup does not let anyone crack the 50-bit codes offline. A caller without the code sees nothing of the club: it is never
listed for a Zwift ID, never hinted, serves no plan and gets no `seen` entry. A rider who joined a
club while it was open gets `{id, code: "needed"}` once it turned private; the club id he already
holds is the only thing it tells him. The mod sends its codes in the `X-Paceline-Codes` header, never
in the URL, so they stay out of access logs. The server never logs or stores them.

Private clubs need `CODE_SECRET`. Without it they are off: codes in `X-Paceline-Codes` are ignored
(no lookup, not counted as wrong) and private clubs stay hidden, as for a caller without a code.
Changing or removing `CODE_SECRET` ends every club's code at once (the stored hashes no longer
match); each club then needs a new code from its captain.

A code that matches no private club counts as a failure for the client's address. After 20 failures
within an hour, checks from that address that carry codes get `429 {"error":"busy"}` with
`Retry-After: 3600`; checks without codes go on. Private and loopback addresses are never counted
(see `TRUSTED_PROXY_HOPS`).

## ZwiftGopher push

Proof of concept (19 Nov 2026). With `PUBLIC_URL` (or `PACELINE_HOST`) set, the team page of every
team has **"Plan on ZwiftGopher"** as the main button of its head, with the bordered "Upload a file"
beside it (under it on a phone; races spec §4; the same pair in the empty card): a link to
`https://zwiftgopher.com/TTT/?paceline=<token>&plhost=<host>[#t=<share value>]` in a new tab. The captain makes the plan there, ZwiftGopher posts it to this server, and it waits in
the team's inbox (`source: "receive"`, `via: "zwiftgopher"`) until the captain stores it with the
Store form on the team page ("Not stored yet"), as an upload. It is never live before that Store,
and Make live starts off.

**Token.** Stateless: nothing is stored per token. 40 lower-case hex characters: 8 of the expiry
(unix seconds, the link's draw plus 7 days) and 32 of HMAC-SHA256(secret,
`push:<cid>:<slug>:<gen>:<expiry>`) cut to 128 bit. Every draw of the team page mints a fresh one.
The secret is made at the first start and kept in `paceline.db` (meta `push_secret`): tokens survive
restarts, and a dump or backup restores it. It is shown nowhere. `<gen>` is the team's `pushGen`
(absent in clubs stored by 0.3.1: 0). A push finds the team by checking the MAC against every team
of the active clubs (memory only), then the expiry: a forged or unknown token answers 404, an expired
one 410. **New ZwiftGopher link** in the team settings bumps `pushGen` and so ends every link of the
team handed out so far (logged as "New ZwiftGopher link"). Deleting the team or the club ends its
links too; a rename keeps them (the slug stays). A token names one team only: it never reaches
another.

**Route.** `POST /api/v3/push?paceline=<token>` (or header `X-Paceline-Token`; the query wins), body
the planner's JSON export as `application/json` or `text/plain`, checked like an upload (the same
shape, size and content checks). The answers are in the contract below.

**CORS.** `OPTIONS /api/v3/push` allows `https://zwiftgopher.com` and `https://www.zwiftgopher.com`
only: `POST, OPTIONS`, headers `Content-Type, X-Paceline-Token`, no credentials, `Vary: Origin`.
Another origin gets no allow headers, and the answers carry `Access-Control-Allow-Origin` only for
those two origins. Posting needs no origin: the token is the permission.

**Limits.** 30 pushes per team per hour; 60 failed tries (unknown or expired tokens) per public client
address per hour, checked before the token, valid pushes not counted; one body per club and 2 on the server at a time, in slots of their own (a push
never takes a captain's upload slot); 256 KB per body, within 10 seconds; the inbox caps (20
entries, 640 KB; a full inbox refuses the push instead of dropping a waiting plan). A token whose
expiry lies more than 7 days and 5 minutes ahead was never handed out by this server and counts as
unknown (404). A team deleted while a push's body comes in: 404, nothing stored. Every answer of the
route, a 500 too, carries the CORS headers for an allowed origin.

**ZwiftGopher link.** Every planner export carries `plan.share_link`
(`https://zwiftgopher.com/TTT/#t=…`), and its `#t=` value is the whole plan encoded (base64url,
about 3 KB for a team: riders with FTP, height and power profiles). It is captain-only data (user,
19 Nov 2026):
- An upload or a push keeps it only when `plan.share_link` starts with exactly
  `https://zwiftgopher.com/TTT/#t=`, the rest is `^[A-Za-z0-9_-]+$` and the link is at most 16384
  characters; anything else is dropped without a word. Only the `#t=` value is kept, as `zgShare` on
  the inbox entry and then on the stored version (a copy made by Restore before 0.5 kept it), never
  inside the plan's JSON or text.
- It counts toward the entry's bytes (320 KB per entry: a plan at its 64 KB cap plus a 16 KB link
  fits) and the club's 2 MB, like everything else.
- It is never in a rider's answer (`/api/v3/rider` sends the plan's JSON and text only), never in the
  archive beside recordings (the archived fields are a fixed list without it), never in a log line
  and never on `/admin`. The nightly dumps hold it inside the club's row, as they hold the club.
- Remove a rider deletes it from every version and inbox entry that lists the rider (the encoded
  plan cannot be edited), also when the erasure list applies a removal again.
- The team page's "Plan on ZwiftGopher" appends `#t=<value>` of the live version (one not raced yet),
  else of the newest version of the next race's plans, else nothing; the planner then opens with
  that plan loaded. A plan's ⋯ on the team page has **"Edit on ZwiftGopher"** with its own
  version's value (the live one, else the newest) and a fresh token for the team, only when that
  version has one.

**CORS headers on the answers** also carry `Access-Control-Expose-Headers: Retry-After`, so the
planner's page can read it.

**`plhost`** is the host of `PUBLIC_URL` (with its port, if any). ZwiftGopher posts to
`https://<plhost>/api/v3/push`, so the server must be reached over https at the root of that host:
a `PUBLIC_URL` with `http:` or a path prefix sends the planner to the wrong place.

### For ZwiftGopher

The contract, to forward as it is:

> **Paceline → ZwiftGopher.** A captain on Paceline clicks "Plan on ZwiftGopher" on the team page
> (or "Edit on ZwiftGopher" in a plan's ⋯ menu there) and lands on
> `https://zwiftgopher.com/TTT/?paceline=<token>&plhost=<host>`, followed by `#t=<value>` when that
> team already has a plan whose export carried `plan.share_link`: the `#t=` part of that link, so
> the calculator opens with that plan loaded.
> - `paceline`: the team's token, 40 lower-case hex characters. It works for 7 days from that click;
>   the captain can end it earlier. Treat it like a password: it lets anyone who holds it send a plan
>   into that team's inbox. Do not log it or put it in links you share.
> - `plhost`: the host name of the Paceline server (with a port if it has one), e.g.
>   `paceline.example.org`. Post to `https://<plhost>/api/v3/push`: always https, never a path
>   prefix (Paceline answers at the root of that host).
>
> **ZwiftGopher → Paceline.** `POST https://<plhost>/api/v3/push` with the token in the header
> `X-Paceline-Token: <token>` (recommended: it keeps the token out of access logs), or as
> `?paceline=<token>` in the query (the query wins if both are sent).
> Body: the planner's JSON export, exactly as the "Export JSON" file, with `Content-Type:
> application/json` (`text/plain` is accepted too, so a browser can send it without a preflight).
> At most 256 KB. CORS allows `https://zwiftgopher.com` and `https://www.zwiftgopher.com`, methods
> `POST, OPTIONS`, headers `Content-Type, X-Paceline-Token`, no credentials.
>
> Answers (JSON):
> - `201 {"ok": true, "club": "<club name>", "team": "<team name>", "review": "<URL of the team's page on Paceline>"}`
>   — the plan waits there for the captain to review and store it; it is not live yet. Show the
>   `review` link.
> - `400 {"error": "<code>", "message": "<text to show>"}` — the plan was refused: `bad-json` (no
>   JSON object), `too-complex`, `not-a-plan` (no riders), `bad-plan`, `long-name`, `cap-riders`
>   (over 40 riders, roster included), `cap-bytes` (over 64 KB as stored), `too-big` (the club is
>   full).
> - `404 {"error": "unknown-token"}` — no such link (mistyped, or ended by the captain).
> - `410 {"error": "expired"}` — the link is older than 7 days: the captain clicks "Plan on
>   ZwiftGopher" again.
> - `409 {"error": "inbox-full", "message": "…"}` — 20 plans already wait; the captain stores or
>   discards some first.
> - `413 {"error": "too-large"}`, `408 {"error": "too-slow"}`, `415 {"error": "content-type"}`,
>   `405` for any method but POST.
> - `429 {"error": "rate-limit"}` (`Retry-After` in seconds): 30 plans per team per hour. Per network
>   address only failed tries count (unknown or expired tokens): after 60 of them in an hour that
>   address waits. Valid pushes never count, so ZwiftGopher's own server can post for every club.
>   `503 {"error": "busy"}`: try again after `Retry-After`, 5 seconds.
> - The body must arrive within 10 seconds. Every answer carries the CORS headers for the two
>   origins above, errors (and a `500 {"error": "internal"}`) included, with
>   `Access-Control-Expose-Headers: Retry-After` so your page can read `Retry-After`.
>
> **Share link.** Paceline stores a plan's `plan.share_link` (at most 16 KB, exactly
> `https://zwiftgopher.com/TTT/#t=<base64url>`; anything else is dropped silently) for the captain's
> "Plan on ZwiftGopher" and "Edit on ZwiftGopher" links only: it is never sent to riders.
>
> Nothing about riders goes from Paceline to ZwiftGopher beyond what your own share link holds: the
> link carries the token, the host and, when the plan has one, the `#t=` part of your share link.

## Old endpoints (0.2.x mods)

Hard cut (17 Nov 2026): 0.2.x gets no plans and no recordings any more. Every
`GET /api/plan/<anything>` (`<team>`, `by-athlete/<zwiftId>` or anything else) answers 200 with one
fixed record in the v1 shape, with v1 `ETag` / `304` behaviour: team "Update Paceline" with a single
rider `"0"` named "Update Paceline from <host>", a constant ETag, and `"notice": true`. A 0.2.x mod
shows that text, and it never matches the rider, so the recorder stays off. A 0.3 mod never
activates a record with `notice: true`. Nothing is recorded for these requests. An `OLD_API` or
`OLD_API_CIRCLE` left in the environment is ignored.

## Recordings

`POST /api/log/<slug>?circle=<cid>&session=<ms>&athlete=<zwiftId>&mod=<x.y.z>` with the gzip file
(`<session>-<athlete>.jsonl.gz`, one per rider and session) as the body. CORS is open. Without `mod`
(a 0.2.x mod) the upload gets 404 `{"error":"update Paceline"}`.

| Case | Answer |
| --- | --- |
| bad names, `mod` or `circle`, or not gzip | 400 `{"error":"bad request"}` |
| `session` older than 8 days or in the future | 400 `{"error":"session out of range"}` |
| no such team | 404 `{"error":"no such team"}` |
| the team is not in that club, or the athlete is in no stored plan version of the team | 403 `{"error":"not in this team"}` |
| more than 4 new files today (UTC) for this athlete and team | 429 `{"error":"too many"}` |
| another body is being read (one at a time) | 503 `{"error":"busy"}`, `Retry-After: 60`; the mod tries again later |
| the body is not complete 120 s after its headers | 408 `{"error":"too slow"}`, connection closed, logged as `recording upload cut off` |
| over `LOG_MAX_FILE_MB`, or unpacked over 10 times that, or a line over 256 KiB, each also as the server writes it out again (see below) | 413 `{"error":"too large"}` |
| has a `heartrate` or `cadence` key anywhere in a line (values do not count), a line that is no JSON object or nests deeper than 16 levels, or a rider row that is no JSON object | 422 `{"error":"refused"}` |
| same file, the same content as stored (a retry) | 201 |
| same file, other content | 409 `{"error":"exists"}` |
| over `LOG_MAX_CIRCLE_MB` for the club or `LOG_MAX_TOTAL_MB` in all, or 5 000 recordings for the club | 507 `{"error":"log storage full"}` |
| stored | 201 `{"ok":true,"file":"..."}` |

**Rider rows.** A tick's rider row stays when it is the athlete's own (`self` and his Zwift ID), its
rider is in the head line's plan (riders and bench), or in the plan whose code the tick names
(`det.planSig`): a version of this team, in the club or its archive, that has or
had that code (its sig, recSig or a sig before a rider was removed), with its riders and bench as
they are now. The mod's `inPlan` flag is not trusted. Other rows (a rider of a plan the server does
not know, a watched outsider) are dropped, not refused (17 Nov 2026: a plan changed mid-race): the
server stores the recording without them, with `watchingId` null where its row went, and logs once
per stored file how many rows went (club and team, no IDs). A tick's `traffic` (anonymous rows of
other riders, no Zwift ID) is not checked against the plan and not counted as dropped. The plan of
the head line comes from the
upload and is not checked against the stored plans, so a team-mate's mod that still has a plan with a
removed rider in it would vouch for his rows: riders removed from the club after the ride began
(Remove a rider, below) are therefore taken out of every upload by their Zwift ID, as Remove a rider
takes them out of a stored recording. A removal that lands while a body is checked is applied to the
checked file before it is stored.

**What is stored is what was checked.** Every line that is not empty is written as `JSON.stringify`
of what the check parsed (a key given twice keeps only the last, the one the check saw), one per
line, gzip'd again, and the written file is held to `LOG_MAX_FILE_MB` as well (413). The body is read
into memory once (at most `LOG_MAX_FILE_MB`) and unpacked as a stream; the new file is streamed to
`DATA_DIR/logs/.incoming/` while it is checked (never held in memory), synced, then renamed into
place, and then its index row and plan codes are written in one transaction. Measured with a 19.6 MB body (195 MB unpacked): the server grows by about 60 MB with or
without dropped rows (before 18 Nov: about 50 MB, and about 100 MB with one dropped row), and the
check takes about twice as long as before. A crash leaves the file in `.incoming`; the sweep deletes
it after a day. A retry compares the new file with the stored one: the same body gives the same
bytes, so it gets 201; if the team's versions changed in between it can get 409.

Files are
`DATA_DIR/logs/<cid>/<slug>/<session>-<athlete>.jsonl.gz` (`gunzip` gives JSON lines);
`paceline.db` holds their index (club, team, file name, session, athlete, size). Recordings
older than `LOG_RETENTION_DAYS`, by the session time in the file name, are deleted at start and every
6 hours; `0` keeps all. The v1 folders `logs/<slug>/` are not touched.

**Quotas** come from the index, never from walking the folders: each recording counts its size
rounded up to 4 KiB, and the club's archived plan versions count with their bytes. A club in the
trash keeps its files in `logs/<cid>/`, out of the total and out of retention until it is restored
or purged. The only walk over the folders is the **reconcile** at start and in every 6-hourly sweep:
a file without an index row gets one (without plan codes), a row whose file is gone is dropped, and
the folder of a purged club (one with a tombstone) is removed. After a restore from a dump this
brings the index in line with the files (see Database dumps).

**Plan versions kept with recordings.** While a recording is checked, the server collects the plan
codes in it (the head's `planSig` and each tick's, at most 10) and stores them with the recording's
index row. A version is used by a recording while that recording lists its code: the code it had
when it was stored, its current one, or one it had before a rider was removed. Whenever versions
leave the club (the 7-day sweep, a cap, a captain's Delete plan or Delete team) the used ones are
first copied into the team's archive in `paceline.db`, in the same transaction as the club change,
and stay there as long as a recording uses them: the retention sweep and a captain's recording
delete drop the deleted files' rows with their codes and then every archived version no recording
lists. A team keeps at most 1 000 archived versions: beyond that the oldest one no recording uses
goes first, then the oldest of all, with one warning line. Archived versions count against the
club's recording quota. "Remove a rider" takes the rider out of the archived versions too, in the
same transaction (see Remove a rider below). If the archive cannot be written, the sweep leaves those versions in the club,
logs once and tries again on its next run; a captain's Delete that the database refuses changes
nothing. Only the operator reads the archive; captains never see archived versions.

**Who sees recordings.** Only the operator opens the files, to analyse the teams' rides: on `/admin`
(Recordings for analysis, above) or straight from `DATA_DIR/logs/`. The club's captains see the list on `/manage/settings` and can delete a recording
(`POST /manage/logs/delete`, also how a rider's withdrawn consent reaches files already uploaded);
captains have no download route, and `GET /manage/logs/...` answers 404. `/privacy` says so, with the
legal bases (6(1)(a) for the uploading rider's own data, 6(1)(f) for the other plan riders' rows).

**Remove a rider** (`POST /manage/rider/remove`, the club settings; for data-protection requests)
takes a Zwift ID out of the club: in one transaction out of every plan version and inbox entry, the
archived versions (deleted teams' too) and the rider status lists; then out of the club's
recordings, one file at a time. His own uploads (`<session>-<his id>.jsonl.gz`, in any team folder
of the club, deleted teams' too) are deleted as a captain's Delete does (file, index row, plan codes,
archived versions only they used). Every other recording is rewritten without him, matching his ID
only as an exact value: every line loses his tick rows, his entries in the head's plan (riders and
bench), every key that is his ID and every list element that is his ID; the ID fields whose whole
value is his ID, as a number or a string (`id`, `athleteId`, `selfId`, `watchingId`, the `det` ids
`puller`, `frontId`, `wheel`, `wheelObs`, `wheelCue`, `gap.id`, and `shown.wheel.planned`/`.live`,
`shown.next.id`), become null, and so does `selfName` next to his `selfId`. Nothing else is touched:
no text is searched for his ID inside it (a team "Rollers 2" stays when rider 2 goes), and a number
under any other key and plan codes stay. No field the mod writes holds his ID or his plan name in any
other way, so no line of a mod's recording holds them afterwards. The other riders' rows stay as
they were. The new file is streamed (gunzip, filter, gzip) to
`logs/.incoming/`, synced and renamed over the old one; the index row's size follows, its stored
time (retention) and its plan codes stay; its mtime is kept in the row too. A recording without him
is not written at all. A file that cannot be rewritten stays as it was and is logged (club and team,
no ID); the flash says how many, and running Remove a rider again finishes the rest (it is
idempotent). A recording whose index row is there but whose file is not (its team folder unavailable,
a mount gone) counts as such a failure: the removal is not done until the folder is back. A file that cannot be
read at all (no gzip, no recording) is counted apart: the flash says to delete it under Recordings,
since no run can check it. The flash names what he was removed from (plans, archived versions,
recordings), his own recordings deleted and what failed, only the parts that are not zero. The
activity log entry names no one.

A club removes at most 20 riders a day (429 beyond; each costs a pass over its recordings). A repeat
for a rider whose newest entry on the erasure list (below) is still there, when nothing of his was
stored since (no version, inbox entry, archived version or check lists him, no recording of the club
began since), writes no new line and sends no mail: an entry applied in full means nothing to do at
all ("removed already"); one that left failures runs again. The removed rider's own upload of a
ride from before his removal is refused (403, as for a rider in no plan, which the mod does not send
again by itself), also when the removal lands while its body comes in.

**The erasure list.** Every Remove a rider is first appended to `DATA_DIR/erasures.jsonl` (synced
before anything is removed), one line `{"cid":"…","aid":"<Zwift ID>","at":"<ISO time>"}` per removal.
It is deliberately not in `paceline.db`: restoring an older database must not roll it back. Backups
are encrypted and cannot be changed, so removed data stays in them until they expire, unused; the
list is how a restore loses it again. `paceline.db` keeps which entries it has applied (meta
`erasures_applied`, hashes of the lines, no Zwift ID). At start, before the port opens, the server
applies every entry it has not: the plan versions and inbox entries, rider status and archived
versions stored before the entry's `at`; then, in the background, the recordings of rides that began
before it (his own deleted, the others rewritten). What was stored later stays (a rider removed and
listed again rides on). An entry is marked once nothing of it failed; a failed part is logged (club,
no ID) and tried again at the next start; an entry for a club in the trash waits until it is
restored or purged (an operator restore from the trash applies them at once). Several entries of one
club run as one pass over its recordings. The uploads leave out every rider removed after the ride
began, by this list, and refuse his own. The reconcile (at start and in every 6-hourly sweep) checks
each recording file it finds against the list before it counts: a file without an index row that a
removal concerns (a ride that began before it) gets its row only once it is checked, and a file whose
size or mtime is not its row's (a restore of `logs/` brings an older copy back with its old time) is
checked before its row follows: his own deleted, the others rewritten without every rider removed
after their ride began. A held file that cannot be read is logged once while the server runs and
goes with retention by its session age like any other (captains cannot see it: it has no row).

While the list cannot be read (its owner or mode) the server still starts but fails closed: it
applies nothing, refuses Remove a rider ("The removal could not be recorded; nothing was changed")
and /admin pastes, answers recording uploads 503 (`Retry-After: 300`; the mod tries again later),
and the reconcile holds every file it would index or correct. One log line names the file and what to
do, at start and at every sweep while it lasts. Every sweep reads the file again; once it can, the
removals this database has not applied are applied and the held files checked. A removal refused
because its line could not be written does not count toward the 20 a day.

**Schema 2.** The recordings index has a column `mtime` (the file's mtime when its row was written)
since this version; a database of schema 1 gets it at start, and the next reconcile fills it in for
the rows from before. An image of schema 1 (0.3.0 up to this change) refuses a schema-2 database
("paceline.db has schema 2; this server knows up to 1"): to go back to such an image, restore the
last dump taken before the upgrade (see Database dumps).
Entries older than `BACKUP_RETENTION_MONTHS` + 1 months are dropped at the 6-hourly sweep (the file
rewritten atomically): by then no backup holds the data. A line that cannot be read is logged by its
number and skipped.

A full restore of the data folder rolls the list back too. So every Remove a rider also mails the
operator, as soon as its line is written (before the removal itself): club name and id, the Zwift
ID, the time and the entry's line, to keep. The address is `OPERATOR_EMAIL`, else the first e-mail
address in `PRIVACY_CONTACT`; without either, or without mail set up, no mail is sent, and /privacy
then says that after a full restore the operator applies the removals again from their own records.
These mails have their own budget (50 a day) and no per-address limit; one that is refused is logged
without the ID and never blocks the removal.
After a full restore the operator pastes the lines of every such mail since the backup's date into
`/admin` → **Removals to re-apply** (`POST /admin/erasures`): each new line goes onto the list and
is applied as at start; the answer counts new, known and unreadable lines (a time more than 5
minutes ahead counts as unreadable) and the new ones of clubs this server does not have (kept, for a
later restore of those clubs). The form takes 64 KB (about 500 lines) at a time. Paste at once:
until then the restored data holds those riders. See
`server/DEPLOY-SWARM.md`, "Removals after a restore".

## Database dumps

Every night from 03:00 (the time zone `PACELINE_TZ`) the server writes a copy of the database with
`VACUUM INTO` to `DATA_DIR/dumps/.paceline-<date>.db.tmp` and renames it to
`dumps/paceline-<date>.db` when it is complete; it keeps the newest 7. A dump is a plain SQLite file
(`sqlite3` opens it). `VACUUM INTO` runs between requests and blocks the server while it runs
(seconds for a database of tens of MB); uploads are not refused for it.
The log says `dump written: dumps/paceline-<date>.db (<n> bytes)`; a failed dump is logged, shown on
`/admin` and tried again an hour later, and from 06:00 on a missing dump of the day is logged once as
`dump overdue`. A temp file a crash left is deleted after a day. After each dump the server
checkpoints `paceline.db-wal` into `paceline.db` and empties it to 0 bytes (a failure there is only
logged).

**The backup before schema 3.** The first start of 0.4 (server 0.4.0-beta.1 and later) on a
database of 0.3 converts every club to races (Data layout). Before it changes anything it writes
`dumps/paceline-pre-races-<date>.db` (`<date>` in UTC), a full copy of the database made like a
nightly dump, and logs
`paceline-server: paceline.db: backup before schema 3: dumps/paceline-pre-races-<date>.db (<n> bytes)`,
then, only when a club was converted,
`paceline-server: paceline.db: schema 3 (races): <n> clubs and <m> trashed clubs converted`.
If the backup cannot be written the server does not start and the database is unchanged: fix
`dumps/` (owner uid 1000, free space) and start again. A new, empty database needs no backup. The
file is not one of the 7 nightly dumps: while 0.4 or later runs, it goes with the first nightly
dump written from 00:00 UTC seven days after its date on, not exactly 7 × 24 h after the upgrade
(the privacy page says "Database dumps: 7 days"). To go back to 0.3, restore it as a dump (below,
steps 1 to 4) and start the older image, never 0.4 again: 0.4 would convert the restored database
once more. An older image refuses the converted database (`paceline.db has schema 3; this server
knows up to 2`), and it never deletes the backup (it prunes only `paceline-<date>.db`): after the
restore, move `dumps/paceline-pre-races-<date>.db` out of `dumps/` and delete it within 7 days of its
date. Everything stored since the upgrade is lost.

**The backup before schema 4.** The first start of 0.5 (server 0.5.0-beta.1 and later) on a database
of 0.4 gives every version of a plan its plan's type (Data layout, "Versions"). Before it changes
anything it writes `dumps/paceline-pre-plan-types-<date>.db` (`<date>` in UTC), a full copy made like
a nightly dump, and logs
`paceline-server: paceline.db: backup before schema 4: dumps/paceline-pre-plan-types-<date>.db (<n> bytes)`,
then, only when a club changed,
`paceline-server: paceline.db: schema 4 (plan types): <n> clubs and <m> trashed clubs changed`.
A database still at schema 2 (0.3) takes steps 3 and 4 in the same start behind the `pre-races`
backup alone; there is then no `pre-plan-types` file. If the backup cannot be written the server
does not start and the database is unchanged: fix `dumps/` and start again. A new, empty database
needs no backup. The file is not one of the 7 nightly dumps: while 0.5 or later runs, it goes with
the first nightly dump written from 00:00 UTC seven days after its date on. To go back to 0.4,
restore it as a dump (below, steps 1 to 4) and start the 0.4 image, never 0.5 again: 0.5 would
change the restored database once more. The 0.4 image refuses the changed database (`paceline.db
has schema 4; this server knows up to 3`), and it never deletes the backup (it prunes backup names
of one word only, such as `pre-races`): after the restore, move
`dumps/paceline-pre-plan-types-<date>.db` out of `dumps/` and delete it within 7 days of its date.
Everything stored since the upgrade is lost. `server/DEPLOY-SWARM.md` has the steps for the swarm.

**The backup before schema 6.** The first start with captain accounts on a database of 0.5 (schema 4)
adds the people table (schema 5) and converts every club to accounts (schema 6, Data layout,
"Accounts"), in one transaction. Before it changes anything it writes
`dumps/paceline-pre-accounts-<date>.db` (`<date>` in UTC), a full copy made like a nightly dump, and
logs
`paceline-server: paceline.db: backup before schema 6: dumps/paceline-pre-accounts-<date>.db (<n> bytes)`
(schema 5 changes no data, so the line names the first step that does), then, only when a club was
converted,
`paceline-server: paceline.db: schema 6 (accounts): <n> people for <m> clubs and <k> trashed clubs`.
A database still at schema 2 or 3 takes every step in the same start behind its first backup
(`pre-races` or `pre-plan-types`) alone; there is then no `pre-accounts` file. If the backup cannot be
written the server does not start and the database is unchanged (still schema 4): fix `dumps/` and
start again. A new, empty database needs no backup. The file is not one of the 7 nightly dumps: it goes
with the first nightly dump written from 00:00 UTC seven days after its date on. To go back, restore it
as a dump (below, steps 1 to 4) and start the older image, never this one again: it would convert the
restored database once more. The 0.5 image refuses the converted database (`paceline.db has schema
6; this server knows up to 4`); on the restored one it prunes the backup as this version does (it knows
backup names of several words), 7 days after its date. Everything stored since the upgrade is lost,
the accounts with it.

**Deleted data does not linger in the file.** `paceline.db` is opened with SQLite's `secure_delete`
on: a deleted or changed row's old bytes are overwritten with zeros, and the nightly checkpoint
empties the `-wal`, which can hold older copies of changed pages until then. So what a purge, Remove
a rider or retention deletes is gone from `paceline.db` and its `-wal` after the next nightly dump at
the latest, and backups of the data folder taken after that no longer hold it (the dumps and older
backups do, for as long as they are kept).

**The recordings are not in the dumps.** They are files in `logs/` and come back from the
operator's own backups of the whole server (`BACKUP_RETENTION_MONTHS`, 6 months by default, is how
long those keep data; only the privacy page says it). Deleted data (retention, deleted clubs)
stays in the dumps for up to 7 days and in the operator's backups for as long as they are kept.

**Restoring a dump** (stop the service first; never copy over a running server's database):

1. Stop the service.
2. Copy a dump over the database: `cp DATA_DIR/dumps/paceline-<date>.db DATA_DIR/paceline.db`.
3. Delete `DATA_DIR/paceline.db-wal` if it is there (it belongs to the old database).
4. Make the file belong to uid 1000 again (`chown 1000:1000 DATA_DIR/paceline.db`).
5. Start the service. At start the reconcile drops the index rows of recordings whose files are
   gone and indexes recordings the dump does not know (those have no plan codes). It keeps the rows
   of recordings whose team or club folder is gone as well (normal when a captain deleted a team's
   last recording, retention emptied a team, or a club was purged since the dump) and says so:
   `reconcile: <n> index rows kept, their folders are missing or unreadable: logs/<cid>/<slug>/, …`.
   While those rows stay, the recordings are listed to the captains and count against the quota.
   Create each folder the line names (`mkdir -p DATA_DIR/logs/<cid>/<slug>`, owned by uid 1000) and
   restart, or wait for the 6-hourly sweep: the next reconcile drops the rows. A club folder
   `logs/<cid>/` in the line is followed by its team folders in the next one; create those too,
   until the line is gone.

Everything written to the database since that dump is lost: clubs, plans, links and settings
changed since, last checks, and the plan codes of recordings uploaded since. The recordings
themselves stay. **Clubs deleted since the dump come back**, active (a purged club without its
recordings): an owner's request still stands, so delete those clubs again (note the trash before
step 1). Riders removed since are taken out again by the server at start, from `erasures.jsonl`
(keep the current one; never restore it from a backup; see Recordings, "The erasure list"). A club that was in the trash at the dump and
restored since goes back into the trash, and the first sweep after its original 7 days there (at the
start itself, if they are over) purges it with its recordings.

For a database older than the 7 kept dumps, take a dump from the `dumps/` folder in a backup of the
data folder, never that backup's `paceline.db` and `-wal`: copied while the server ran, the two need
not fit together.

## Upgrading from 0.3

The first start of this version on a data folder of 0.3.0-beta.3 or older (one with `circles/`)
imports that folder once: everything is read and checked first, then written into `paceline.db` in
one transaction, then the old files move to `imported-<date>/`. The port opens only after that,
which can take a few minutes. A v1 data folder (no `circles/`) has nothing to import. The commands
below are run in the data folder (`DATA_DIR`) on the host, with the server stopped where it says so.

### Before the first start

1. Take a backup or snapshot of the data folder.
2. Look for what stops the import (each line found must be fixed first):
   ```sh
   cd DATA_DIR
   find logs trash -name sigs.json.bad
   for d in trash/*/logs; do c=${d#trash/}; c=${c%/logs}; [ -d "$d" ] && [ -e "logs/$c" ] && echo "both: logs/$c and $d"; done
   ls trash
   ```
   - A `sigs.json.bad` in a team folder stops the import: 0.3 set aside a `sigs.json` that did not
     parse, and the plan codes in it would be lost. **Merge it into `sigs.json` or delete it**:
     0.3 started a new `sigs.json` beside the `.bad` one, so repair the `.bad` file's JSON and add
     its entries to the current `sigs.json` (both map a recording's file name to its list of
     codes); never rename the repaired file over `sigs.json`, which would lose the newer codes.
     Deleted, the archived versions only it kept go at the team's next sweep. A `versions.json.bad`
     does not stop it: it is carried over unchanged into `imported-<date>/`.
   - A club with both `logs/<cid>` and `trash/<cid>/logs`: move what one holds into the other by
     hand, then remove the empty one.
   - Every folder in `trash/` must be named like a club id (10 characters, Crockford base32).

### What the log says

A good import logs one line, before the start line:

    paceline-server: imported the file layout: <n> clubs, <n> trashed clubs, <n> archived versions, <n> recordings; the old files are in imported-<date>/ and can be deleted by hand

and may warn before it: a club in both `circles/` and `trash/` (`… skipped: the club is also in
circles/, the active one is kept`), a `versions.json.bad` carried over, a team over 1 000 archived
versions (the oldest go at its next archive), a damaged `seen.json` or `server.json` (`… starting
empty`: only last checks or the registration switch are lost).

`imported-<date>/` (with `-2`, `-3` … if that name is taken) holds what the import read: `circles/`,
`trash/` (the club files; the recordings of trashed clubs moved to `logs/<cid>/`), `tombstones.json`,
`seen.json`, `server.json`, `backups/` (the old tar archives) and, under `logs/<cid>/<slug>/`, every
`sigs.json`, `versions.json` and `.bad` file. The server never reads it again.

**Check it:** the counts in the log line against `ls imported-<date>/circles | wc -l` and
`ls imported-<date>/trash | wc -l`; `/admin` (the clubs, the trash, Database); one rider check
(`https://<host>/api/v3/rider/<a Zwift ID of a plan>?mod=0.3.0&joined=<cid>` lists the club); a
captain's settings page lists the club's recordings. `/admin` can list fewer clubs than the log line
counts: the sweep right after the import purges, without a log line, trashed clubs deleted more than
7 days ago and pending clubs older than 24 hours. The counts differ by exactly those.

**Delete `imported-<date>/` by hand within 7 days.** It holds club data (club files, trashed clubs,
last checks, the old tar backups) beyond every period `/privacy` names. Until it is gone, every start
logs `paceline-server: imported-<date>/ is still in the data dir; delete it by hand within 7 days of
<date> (see server/README.md)` and `/admin` shows the same warning under Database. Going back to a
file-based image (below) needs that folder, so it is possible only within those 7 days; going back
later is not supported. The same goes for a `before-restore-<date>-<time>/` folder that keeping the
old database aside before restoring a dump left.

### A stop at the first start

Each stop names the file and exits 1; a restart policy then starts the server again with the same
line, or a deploy may roll back to the previous image. There are two kinds:

**Nothing imported: `import stopped, nothing imported: <file>: <reason>`.** The first import
failed: nothing was written or moved (`paceline.db` holds only its empty tables; meta `imported_at`
is not set). What stops it: a `circles/<cid>.json` that does not parse or fails the checks
(`damaged circle file circles/<cid>.json: …`), a damaged `trash/<cid>/circle.json`, a folder in
`trash/` not named like a club id, a damaged `tombstones.json`, a team's `sigs.json` or
`versions.json` that does not parse (`logs/<cid>/<slug>/sigs.json does not parse: …`), a
`sigs.json.bad` (`… merge it into sigs.json or delete it`) and a club with both `logs/<cid>` and
`trash/<cid>/logs`. Fix the named file (or move it out of the data folder if its data may go), then
start again; the import runs from the beginning. A rollback to the previous image is harmless here:
it runs on the untouched old files.

**Imported, but not finished: `circles/ is there beside a paceline.db that already holds data: …`.**
`paceline.db` holds an import (or data written since), and `circles/` is back or still there. Decide
by what happened, not by the database (its meta rows look the same in every case):

- **Taken back by hand:** you yourself took this data folder back with the steps in "Going back to
  a file-based image" (step 2 copied `imported-<date>/` back) and missed step 4. Only then stop the
  server first, move `paceline.db` and `paceline.db-wal` out of the data folder, together, and
  start again: the import runs on the current files. What the database held is then only in the
  moved files.
- **An old image ran on a finished import:** a rollback to a file-based image after the moves were
  done, or a deploy of the wrong image. It found no clubs and made a new, empty `circles/`, while
  `imported-<date>/` is complete (it has its own `circles/`). Stop the server and check that
  `circles/` in the data folder is empty (`ls -A circles`). If it is, `rmdir circles` and start
  this version again: it runs on the imported database. If it is not, clubs were registered on the
  old image meanwhile; this version does not take them over. Move `circles/` out of the data folder
  (keep it) and start again. Don't finish the moves here: `mv circles "$D/"` fails, because
  `imported-<date>/circles` is already there.
- **Everything else:** the moves after an import's commit were cut off. That is a crash during the
  first start, an earlier start that logged `import: paceline.db holds the import, but moving the
  old files into imported-<date>/ failed: …`, and also a rollback to the file-based image after that
  (the old image then ran on half-moved files). **Finish the moves by hand and keep
  `paceline.db`**: it holds the import, while `sigs.json`, `versions.json` and maybe
  `tombstones.json` or `trash/` already sit in `imported-<date>/`. A new import would drop those
  archived versions, plan codes, retired slugs and trashed clubs without a word.

A mechanical tell: if the folder `imported-<date>/` exists and has no `circles/` in it, the moves
were cut off (`circles/` moves last, and step 2 of "Going back" brings a copy with `circles/`), so it
is never "taken back by hand". When in doubt, finish the moves: that loses at most what an old image
changed in the files meanwhile; a new import on half-moved files loses imported data.

To finish the moves, stop the server and read the folder's name (meta `imported_to`) with `node`
(with Docker: `docker run --rm -u 1000:1000 -v DATA_DIR:/data --entrypoint node <the image>` in
place of `node`, and `/data/paceline.db` as the path). This creates no `-shm`; never use the
`sqlite3` tool on `paceline.db`, it does:

```sh
node --disable-warning=ExperimentalWarning -e "const db = new (require('node:sqlite').DatabaseSync)('DATA_DIR/paceline.db'); db.exec('PRAGMA locking_mode=EXCLUSIVE'); console.log(JSON.stringify(db.prepare(\"SELECT name, value FROM meta WHERE name IN ('imported_at', 'imported_to')\").all()))"
```

Then run this block with `DATA_DIR` and `<date>` filled in. It runs in a subshell with `set -e`:
it stops at the first command that fails (and leaves your SSH session open), and `: "${D:?}"`
stops it before anything moves when `D` is empty.

```sh
( set -e
cd DATA_DIR
D=imported-<date>
: "${D:?}"
mkdir -p "$D" logs
# the recordings of trashed clubs that are still in the trash
for d in trash/*/logs; do [ -d "$d" ] || continue; c=${d#trash/}; c=${c%/logs}
  if [ -e "logs/$c" ]; then echo "both $d and logs/$c: merge by hand"; else mv "$d" "logs/$c"; fi; done
# the side files beside the recordings
find logs -mindepth 3 -maxdepth 3 -type f -path 'logs/??????????/*' \( -name sigs.json -o -name versions.json \
  -o -name '*.json.bad' -o -name '.sigs.json.*.tmp' -o -name '.versions.json.*.tmp' \) |
  while read -r f; do mkdir -p "$D/${f%/*}" && mv "$f" "$D/$f"; done
# the rest, circles/ last
for f in tombstones.json seen.json server.json .tombstones.json.*.tmp .seen.json.*.tmp .server.json.*.tmp backups trash; do
  [ -e "$f" ] && mv "$f" "$D/"; done
mv circles "$D/"
chown -R 1000:1000 "$D" logs
)
```

If it stops, what ran before the failing command is done: fix the cause and run the rest of the
block by hand (with `cd DATA_DIR` and `D=...` first). Then start the server: it starts on the
imported database. Whatever an old image changed in the files after a rollback is lost this way;
that is the price of keeping the import.

### Going back to a file-based image (0.3.0-beta.3 or older)

An older image does not read `paceline.db`: started on an imported data folder it finds no
`circles/` and runs with no clubs. To go back, within 7 days of the import (while
`imported-<date>/` is there):

1. Stop the server.
2. Put the old files back: `cd DATA_DIR && cp -a imported-<date>/. .` (check the result, then
   remove `imported-<date>/`).
3. Give the trashed clubs their recordings back (0.3 kept them in `trash/<cid>/logs`), skipping a
   club that is also in `circles/` (0.3 kept that one's recordings in `logs/<cid>`):
   ```sh
   cd DATA_DIR
   for d in trash/*/; do c=${d#trash/}; c=${c%/}; [ -e "circles/$c.json" ] && continue
     [ -d "logs/$c" ] || continue
     if [ -e "trash/$c/logs" ]; then echo "both logs/$c and trash/$c/logs: merge by hand"; else mv "logs/$c" "trash/$c/logs"; fi; done
   ```
4. Move `paceline.db` and `paceline.db-wal` out of the data folder, together (keep them until you
   are sure). Don't skip this: with `paceline.db` left beside `circles/`, the next start of a
   database image stops (see "A stop at the first start"). Coming forward again later imports the
   old files anew.
5. Start the old image, one instance.

The files are those of the import day, so the clubs are as they were then:

- **Clubs deleted since the import come back active**: a club that was active at the import and
  was trashed or purged since is again in `circles/`, with the links it had at the import (links
  ended since work again). A purged club's recordings stay gone.
- **Clubs restored from the trash since go back into the trash**, and the old image purges them with
  their recordings at its first sweep after their original 7 days in the trash (at its start, if
  they are over).
- **Clubs created since the import are gone** (their recording files stay in `logs/<cid>/`, unread).

Everything else changed since the import is lost too: plans, links, last checks, the registration
switch, the plan codes of newer recordings. **On the old image, trash again every club that was
deleted since the import**: an owner's request to delete it still stands. Note which clubs those
are before step 1 (`/admin` lists the trash of the last 7 days; clubs purged since you have to know).

## Configuration

Environment variables; an empty value counts as unset. A wrong value stops the start with a message
naming the variable. The start log prints the modes (mail, admin, registration, Discord, Google), never a
password.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | `/data` | data folder |
| `PORT` | 8080 | listening port |
| `PUBLIC_URL` | `https://<PACELINE_HOST>` | base of mailed links and of the Discord and Google redirects `<PUBLIC_URL>/discord/back`, `<PUBLIC_URL>/google/back`, the host in the notice record, and the host (`plhost`) of "Plan on ZwiftGopher"; unset: no such link, and Discord and Google are off |
| `PACELINE_HOST` | – | host name; only the default for `PUBLIC_URL` (the Traefik router uses it too) |
| `SMTP_HOST` | – | the mail server. Mail is on only with `SMTP_HOST`, `MAIL_FROM` and `PUBLIC_URL` all set; otherwise no mail, no registration |
| `SMTP_PORT` | 587; 465 with `tls` | |
| `SMTP_SECURE` | `starttls` | `tls` (implicit TLS) or `starttls` (required) |
| `SMTP_USER`, `SMTP_PASS` | – | set together; never logged |
| `MAIL_FROM` | – | the sender, e.g. `Paceline <paceline@example.org>`; needed for mail |
| `MAIL_MAX_PER_DAY` | 200 | mail cap |
| `REGISTRATION` | `open` | `closed` closes the registration of new clubs |
| `PACELINE_TZ` | `Europe/Berlin` | default time zone for new clubs; also the clock of the nightly dump |
| `PRIVACY_CONTACT` | – | operator name and address for the privacy page, e.g. `Example Operator <privacy@example.org>`; also named in the mail to an old address after a change |
| `OPERATOR_EMAIL` | the first address in `PRIVACY_CONTACT` | where the notice of every Remove a rider goes (an address); without both, no notice is sent |
| `IMPRINT` | – | the imprint (Impressum) on `/imprint`, linked from every footer: the operator's name, postal address and contact, its lines split with `\|` (an env value has no line breaks), at most 1000 characters, no control characters; shown as written (escaped), `PRIVACY_CONTACT` under it unless it is one of the lines. Unset: the page says the details are not given yet |
| `PRIVACY_WHERE` | – | where the data is processed: one line of plain text for the privacy page, at most 500 characters, no control characters; shown as written (escaped). Unset: the page says to ask the contact |
| `ADMIN_USER`, `ADMIN_PASS` | the `UPLOAD_USER` / `UPLOAD_PASS` pair | operator login, set together; a password starting with `change-me` stops the start. Make the password long and random: the login throttle lets correct credentials through, so it cannot stop guessing |
| `TRUSTED_PROXY_HOPS` | 1 | proxies in front of the server: the client address is the `X-Forwarded-For` entry this far from the end. If real client addresses do not arrive, per-address limits act globally (see Limits); the wrong-code limit never counts private addresses, so behind a proxy that hides the client it is off |
| `CODE_SECRET` | – | key of the rider-code hashes, at least 32 characters (`openssl rand -base64 48`); unset: private clubs are off. Keep it out of `DATA_DIR` and backups. Changing it ends every club's code. Never logged |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | – | Continue with Discord (Discord and Google, under Pages): the Discord application's client id and secret, set together (one alone stops the start); its redirect is `<PUBLIC_URL>/discord/back`. Unset: Discord is off. Never logged |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | – | Continue with Google (Discord and Google, under Pages): the Google OAuth client's id and secret (DEPLOY-SWARM.md has the Google Cloud setup), set together (one alone stops the start); its redirect is `<PUBLIC_URL>/google/back`. Unset: Google is off. Never logged |
| `MAX_CIRCLES` | 50 | most active clubs; Register a club is closed beyond it |
| `LOG_MAX_FILE_MB` | 20 | largest recording upload |
| `LOG_MAX_TOTAL_MB` | 2000 | all recordings together |
| `LOG_MAX_CIRCLE_MB` | 300 | recordings per club |
| `LOG_RETENTION_DAYS` | 90 | delete recordings after this many days; 0 keeps all |
| `BACKUP_RETENTION_MONTHS` | 6 | how long the operator's own backups of the whole server keep data; only the privacy page says it |
| `MOD_MIN_VERSION` | – | oldest mod version without a notice (older ones still work), e.g. `0.3.0`; unset: none |
| `MOD_NOTICE` | `Please update Paceline to {min} or newer.` | the notice text |

`UPLOAD_USER` and `UPLOAD_PASS` (the v1 captain login) are not needed any more; they only serve as
the operator login when `ADMIN_*` is unset. The 30-minute gate and the limits above are constants,
not variables. The start line also says whether private clubs are on and whether a privacy contact
is set.

## Deploy (single host, Docker Compose)

From this folder (`server/`):

```sh
cp .env.example .env
$EDITOR .env                 # set what you need; every variable is optional
mkdir -p data && chown 1000:1000 data    # the container runs as uid 1000 (user "node")
docker compose up -d --build
docker compose logs -f
```

Docker Compose interpolates `$` in `.env` values: write a literal `$` as `$$` (or quote the value, or
avoid `$`). The image is built with the repo root as build context so it can copy
`pages/src/engine/plan.mjs` and `colors.mjs` to `/app/pages/src/engine/`; run compose from `server/`
as above. Run exactly one instance: a second one on the same data folder waits for the lock on
`paceline.db` and never opens its port.

### DNS and Traefik

The compose file has no published ports; Traefik reaches the container over a shared Docker network.
Point a DNS record for your host (for example `ttt.example.org`) at the Traefik machine. Names that
depend on your Traefik setup are variables in `.env`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PACELINE_HOST` | `ttt.example.org` in `docker-compose.yml` | host name in the router rule `Host(...)`; **set your own** |
| `TRAEFIK_ENTRYPOINT` | `websecure` | HTTPS entrypoint |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | certificate resolver name from Traefik's static config |
| `TRAEFIK_NETWORK` | `traefik` | existing (external) Docker network Traefik is attached to |

The service port is 8080. Only expose it over HTTPS (Traefik terminates TLS). Check the merged
config with `docker compose config`.

**Access logs.** Traefik's logs can contain links. Keep the access log off for this router, or drop
its request path and query fields (Zwift IDs sit in both; club links, sign-in links and
confirmation tokens sit in the paths `/m/<token>`, `/s/<token>` and `/t/<token>`, invite links in `/i/<token>`, and the code
and state of Discord and Google in the query of `/discord/back` and `/google/back`) and keep request headers out of it: private club
codes travel in the `X-Paceline-Codes` header and the club cookie in `Cookie`. The server itself
never logs tokens, addresses or codes.

### Without Docker

```sh
DATA_DIR=./data PORT=8080 node server/server.mjs
```

A checkout reads the engine from `../pages/src/engine/`, as the image layout does.

### Rollback and Remove a rider

**Going back from 0.5 to 0.4** needs the backup taken before schema 4: stop the server, restore
`dumps/paceline-pre-plan-types-<date>.db` as "Restoring a dump" says, then start the 0.4 image (not
0.5: it would change the restored database again), and take the backup out of `dumps/` (the 0.4
image never deletes it; delete it within 7 days of its date, wherever it sits). Without the restore,
the 0.4 image refuses the database and does not start. It works only while the backup is there (at
most 7 days); after that only an operator's backup goes back before it. Pages left open across the
upgrade are harmless: a Restore button answers "This page was out of date. Nothing was changed.",
and the old plan and Store a plan URLs lead to the team page. To go back from 0.5 to 0.3, restore
the `pre-races` backup instead (below), while it is there.

**Going back from 0.4 to 0.3** needs the backup taken before schema 3: stop the server, restore
`dumps/paceline-pre-races-<date>.db` as "Restoring a dump" says, then start the 0.3 image (not 0.4:
it would convert the restored database again), and take the backup out of `dumps/` (the 0.3 image
never deletes it; delete it within 7 days of its date, wherever it sits). Without the restore, the
0.3 image refuses the database and does not start. It works only while the backup is there (at most
7 days; it can be up to a day earlier); after that only an operator's backup goes back before it.

**Going back to an image from before the database** (0.3.0-beta.3 or older) needs the steps in
"Going back to a file-based image" under "Upgrading from 0.3": the old image does not read
`paceline.db`, and without them it starts with no clubs. Everything changed since the import is
lost, and it works only within 7 days of the import.

Going back further, to an image from before plan versions, works after those steps, but it is
untidy: do it only outside a race day, and come forward again soon.

- The old image reads the new files and ignores the new fields. It shows each version as a plan of
  its own, counts versions against its 8 plans per team (an upload may be refused with "cap-sheets")
  and sweeps old versions as plans, without archiving them.
- It knows nothing of the inbox or the archive. Recordings it takes list no plan codes, so the
  versions they used are not archived later.
- Plans uploaded on the old image have no `plan` field. Back on the new image the load rule drops
  them (and clears a live pointer to one, so that team has no live plan): upload them again.
- **Remove a rider on the old image reaches only the plans in the club file**, not the archived
  versions nor the inbox. Once the new image runs again, do Remove a rider again for every rider
  removed meanwhile; it is safe to repeat and then reaches the archive and the inbox.

## Tests

From the repo root: `npm run test:server` (all server tests) or one file, for example
`node --test server/tests/api.test.mjs`. The api, logs, http, web, admin, db, import and dump tests
start servers (in-process on a random port, and the db test also in a second process) with a
temporary data folder; the others test their module directly. `npm test` runs
the mod's tests, which include `tests/planserver.test.mjs`.

### Smoke test of the captain pages (required before every push)

The captain pages run on one script (`/static/app.js`, `server/client.mjs`); the team page's rows,
Make live and Store also work without it. `server/tests/smoke-captain.mjs` checks the pages and the script in headless Chrome over
CDP (Node 22's `WebSocket`, no puppeteer); it also checks that the public pages load without a
script, fit 390 px and have 44 px targets, that `/` signed in opens `/manage`, and with the captain
in two clubs that the footer switches between them and Log out signs out. Check group 13 signs Chrome
in by mail, once by the mail's link and once by its code (each read from the mail the server sent):
the pages on the way fit 390 and 1280 px with 44 px targets, each lands on the club hub; then End in
Club settings removes the second device's row, and that device's cookie opens nothing any more. Check group 11 covers the
races: a team page with two races (the later race without a fold), the race's ⋯ and a plan's ⋯ at 390 px,
Esc and a click outside, the guarded reload held while a ⋯ is open, "Save date and time…" asking in
its place and moving the race (with the script, and without it through the server's question page),
Rename in a plan's ⋯ and Make live from the panel (no Undo of it anywhere, no form on any row), a race that is over under "Over" with Delete
only in its plan's ⋯ and a read-only panel, and the race radios in the race fold of a pushed plan stored as a new plan.
Check group 12 covers the team page as the team cockpit at 390 and 1280 px: two columns from 1180
(one card: the live version's with nothing picked, a picked version's in its place before and after
the gate, the live row's "4/6 have it" after it; the card in the same place and width for the live
version, a version and a plan not stored yet, its table header the same distance from its top; the
action row under the title: the ways to a plan at its left above the list, the card's actions at its
right on the card's right edge (Make live alone, Discard · Store · Make live, none for the live
version), the question of Make live and Discard floating under its button over the card's top without moving anything, at 1100 px the actions
at the card's bottom in the same order, at 390 the head's pair side by side when it fits; the race
head one line, the list's height and rows the same whatever is picked; the live row's `?r=`), a row swapping the panel in place (one request with `panel=1`, no page load, the last of two quick clicks
winning), Back and Forward, a stale page loading in full, the guarded reload keeping `?v=` and
holding while a Store form or a Store result with a warning is open (the page saying so, with
Refresh), the live card after the nearest race on a phone and its riders' states (a line under each
row at 390 px, a long one wrapping, the fourth column at 900), the focus back on the row after the
phone sheet's ✕, the phone's sheet with and without the script (its close link,
its scroll place, 44 px targets, nothing wider than the screen), Make live from the panel asking in
place and through the server's page without the script, Store from the panel (the form in the card
under the rider table, a redraw in place, the result as a flash with Make live the primary button) and Store without the
script (refused once, then stored). It is not part of `npm run test:server`, but every push needs it
to pass: every line `ok`, exit 0. Run it from the repo root:

    node server/tests/smoke-captain.mjs [--data <dir>] [--shots <dir>]

- It starts its own server on 127.0.0.1 on a fixed clock, with made-up clubs and riders, and never
  talks to a real server.
- `--data <dir>` puts the server's data folder and the upload fixtures in a new folder inside
  `<dir>` (default: the system's temp folder). Chrome's profile always goes to the system's temp
  folder: Chrome cannot start with a long `TMPDIR`.
- `--shots <dir>` also saves screenshots of the hub (with things to fix and plans waiting, and
  with nothing to do), the team page, the team settings, the team page with its switcher open, the
  hub of a browser with two clubs (the footer's club switch), the start page (without the club
  cookie) and the Sign in page with Google and Discord on (`public-signin-*`, light and dark); of the races: the team page with two races
  (`captain-team-races-{390,1280}-light.png`), the open race ⋯ and plan ⋯
  (`captain-race-menu-390-light.png`, `captain-plan-menu-390-light.png`); and of the team cockpit,
  `captain-cockpit-<what>-<width>-<scheme>.png`: the page (`{390,1280}-light`, `390-dark`), a
  version picked (`version-{390,1280}-light`), a plan not stored yet picked with its Store form
  (`store-{390,1280}-light`), the panel's Make live strip open (`live-armed-390-light`) and a Store's
  result (`result-1280-light`). The README's screenshots in `docs/images` come from such a run; only
  the ones it shows are kept there.
- Chrome is expected at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Set
  `CHROME=<path to the Chrome or Chromium binary>` to use another one. Without Chrome the run prints
  `FAIL Chrome not found` and exits 1, so it cannot pass, and the push waits.
- It takes about 8 minutes (470 s on 21 Nov 2026; longer with `--shots`): the guarded reload and the
  stale line need several 35 s waits, the team cockpit's group 12 among them.
