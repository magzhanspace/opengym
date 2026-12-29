# openGym MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) bridge that lets an external LLM
application (Claude Desktop, Cursor, Cline, Continue, etc.) read your openGym profile —
routines, workouts, body weight and measurements, estimated 1RMs, and muscle balance — directly from your
self-hosted `./data` directory, and log or change what you tell it.

It runs locally as a stdio process spawned by the LLM client and adds no new container (an
optional container serves the same tools over HTTPS: [docs/MCP_REMOTE.md](../docs/MCP_REMOTE.md)). The
read tools need no authentication: they read the same `state-<uid>.json` files the openGym api
already writes, and the LLM never sees passkeys, VAPID keys, or session secrets. The tools that
write need your server and a sign-in (see [Pairing](#pairing)).

The numbers it answers with are computed by the **same pure functions the React UI uses**
(`frontend/src/lib/*.js`) — `estimate1RM`, `loadOfWorkouts`, `effectiveRoutine`, etc. — so a
"what's my bench 1RM?" answer matches the Stats screen exactly.

## Quick start

### 1. Install

```bash
cd mcp
npm install
```

### 2. Point it at your data

The MCP server reads the same `./data` directory `docker compose up` creates. Pick the profile
to answer for — its user id is in `./data/db.json` under `users[].id`:

```bash
# single-user instance (the common self-hosted case) — auto-detected:
node src/index.js

# multi-user instance, or just to be explicit:
OPENGYM_UID=<your-uid> OPENGYM_DATA=/path/to/openGym/data node src/index.js
```

### 3. Register with your LLM client

Add the server to your LLM client's MCP config. For Claude Desktop, edit
`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```jsonc
{
  "mcpServers": {
    "opengym": {
      "command": "node",
      "args": ["/absolute/path/to/openGym/mcp/src/index.js"],
      "env": {
        "OPENGYM_DATA": "/absolute/path/to/openGym/data",
        "OPENGYM_UID": "<your-uid>"   // optional — auto-detected if you have one profile
      }
    }
  }
}
```

For Cursor and other MCP-compatible clients, see the client's MCP docs — the same `command` +
`args` + `env` shape is what every stdio MCP server expects.

Restart the client; you should see the openGym tools appear with "serving profile \<name\>" on
the server's stderr.

## Tools

Every tool is always listed. One your token does not cover answers `ESCOPE` with what is missing and
where to allow it, so the assistant can tell you instead of saying openGym cannot do it.

| Tool | What it answers |
|---|---|
| `list_routines` | What routines are saved in my profile? (names + exercise counts). What is in the archive is only counted, and listed with `include_archived`. |
| `get_routine` | What does the Push Day routine prescribe? Everything set on each exercise, under the names `update_routine` takes: sets, reps, weight, rest, warm-ups, a target per set, per side, superset or circuit, tempo, target RIR or RPE, the progression rule, and `load_type`: what its weight counts. |
| `preview_session` | What will the app actually put on screen when I start this routine — after the progression policy and my history have overridden the plan? A day with several routines comes back as one session, each exercise with its `routine_id`. After two weeks or more without an exercise it opens lighter, and `after_break` says how long it was, the weight before and the one suggested. |
| `get_week_plan` | What's planned when: the next seven days with their routines and how each was decided (coach week, a pinned or skipped session, an override, the weekday plan), the current coach week when one is running, and the weekday table. |
| `list_workouts` | Recent sessions — newest first, with dates, sets done/planned, volume, duration, PRs. |
| `get_workout` | Full set-by-set breakdown of one session, by `workout_id` or by date, with an `eid` per exercise and a `sid` per set: what a correction names them by. On a day with two sessions the date alone returns both ids to pick from rather than guessing at one. `form_videos` says how many sets were filmed; the videos themselves never leave the app. A set with a note of its own (set menu → Note) carries it as `sets[].note`. |
| `get_bodyweight` | Weigh-ins, one value per day (the profile's "Daily weigh-in value": morning, average or last), each day's readings with their times, the latest weight, the goal line, and deltas vs goal. Times are on your clock; `revision` is what a correction can be held to. |
| `get_measurements` | How did my waist change? Body measurements, body fat, blood pressure, pulse and your own fields: the latest of each with its change, and the check-ins day by day. |
| `estimate_1rm` | All-time best 1RM for an exercise + the trend, or a PR table across all exercises. |
| `muscle_balance` | Which muscles I've trained this week/month/all-time, ranked + which I've neglected. |
| `get_programme` | My programmes (routines as a block of weeks with %1RM / RPE targets), and which week of the running one I'm in. |
| `search_exercises` | Which exercise ids match "romanian deadlift" or "rear delt, dumbbell"? The library (built in plus your own) with body part, target and equipment, so a routine the assistant writes uses the exact exercise. Russian names work too, and when nothing matches the nearest are offered. |
| `get_exercise` | What is this exercise? Names, how it is done, muscles, equipment, when you last did it, your note, the routines that hold it, and links to its picture and clip on your own server ([where the links come from](#links-to-pictures)). |
| `get_exercise_history` | How has this exercise gone? Its sets, workout by workout, with the estimated 1RM and the records of each day. |
| `log_workout` | *Writes.* "I did dumbbell curls, 12 kg, 12/12/10" → a logged session in your history, on every device. Cardio too: "20 min treadmill at 3.5 mph, incline 7", and a sled or a carry in metres: "40 m at 80 kg". Needs pairing or a token: [Logging workouts](#logging-workouts). |
| `create_routine` | *Writes.* "Squat 5 × 5 at 100 kg, plank 3 × 60 s, Tuesdays and Fridays" → a routine in your plan. Everything the app's exercise settings hold goes in with it: [What a routine can hold](#what-a-routine-can-hold). |
| `update_routine` | *Writes.* Change one setting of one exercise (`edit_exercises`), rename, replace or append exercises, move to other weekdays; every slot keeps the settings you did not mention. `expected_revision` makes it all-or-nothing against what you saw. |
| `delete_routine` | *Writes.* Only with `confirm: true` and the `expected_revision` from `get_routine`. |
| `duplicate_routine` | *Writes.* "Copy Push and make it a light one": the copy sits below the original, on no weekday. |
| `archive_routine` | *Writes.* "Hide the old Push, but keep it": out of the list and off every weekday and date from today on, with its workouts and records kept. `archived: false` brings it back. |
| `reorder_routines` | *Writes.* The order of the list of routines. |
| `update_workout` | *Writes.* Corrects a logged workout: date, start, length, name, note, body weight, gym, and any set or exercise. Records, volume and the next weights follow. |
| `replace_exercise` | *Writes.* "That was the incline press, not the flat one": swaps the exercise in one workout, its sets stay as logged. |
| `delete_workout` | *Writes.* Only with `confirm: true`. Comes back with `restore_workout` for 90 days. Refused, with nothing deleted, where the server keeps no copy. |
| `restore_workout` | *Writes.* Brings a deleted workout back, sets, notes and records. |
| `get_active_session` | What is on the phone right now: exercises, sets, what is done, the rest that is running (`workout.timer`: whose it is, running or paused, `ends_at`, `remaining_sec`; null when none runs), and whether that is fresh (`active`, `none`, `stale`, `unknown`). |
| `update_active_session` | *Writes.* "Make the third set 50", "swap the next one", "two minutes rest": on the phone's screen without a restart. `save_to_routine: true` changes the template too. |
| `start_session` | *Writes.* Starts today's plan or the routines named, on the phone. Never replaces a workout going on. |
| `finish_session`, `discard_session` | *Writes.* The Finish and Discard buttons. Only with `confirm: true`. |
| `set_day_plan` | *Writes.* One date: one or several routines, a rest day, or back to the weekly plan. |
| `pin_session`, `skip_session` | *Writes.* A coach week's session on a date, or let go this week. |
| `move_day_plan` | *Writes.* What is planned on one date, on another. |
| `update_week_plan` | *Writes.* The days that repeat every week. |
| `log_bodyweight` | *Writes.* "81.4 this morning". Said again for the same day it corrects that day's weigh-in; with another `time` it is one more. A scale's reading is never written over. |
| `delete_bodyweight` | *Writes.* One weigh-in, or with `all` every one of a day. Only with `confirm: true`. |
| `log_measurements` | *Writes.* "Waist 84, chest 102": one check-in per day. Only the fields named change, null clears one. |
| `delete_measurements` | *Writes.* The whole check-in of a day. Only with `confirm: true`. |
| `create_exercise` | *Writes.* An exercise of your own, for one the library does not have. A name that is taken comes back with candidates. |
| `update_exercise` | *Writes.* Name, muscles, equipment, mode, description and links of an exercise of your own. The library's cannot be changed. |
| `list_gyms` | Where do I train and what is there: equipment, the heaviest dumbbell, bars, plates and stacks of each gym, and which one is active. |
| `find_substitutes` | The bench is taken, or I am at home: what instead, and is my usual weight there? Beside the weight of last time it says a break of two weeks or more (`after_break`). |
| `create_gym`, `update_gym` | *Writes.* "At home I have dumbbells up to 15 kg and a bench". Each list you name replaces the old one, the rest stays. |
| `set_active_gym` | *Writes.* "I train at home today": the app suggests and rounds weights by that gym. |
| `list_wellbeing_notes` | What hurts, and how did I say I feel? The open notes also come with `preview_session`, `start_session` and `get_active_session`. |
| `log_wellbeing_note`, `update_wellbeing_note` | *Writes.* "My left shoulder aches, 4 of 10", later "it is fine again". Your words, no advice; nothing in the plan changes by it. |
| `batch` | *Writes.* Up to 25 changes by the tools above as one: [Several changes at once](#several-changes-at-once). |
| `list_changes` | What was changed, when and by whom (the app or an assistant), and what was deleted and can come back. |
| `set_exercise_settings` | *Writes.* What the weight of an exercise counts (total, per side, per hand…) and what the empty bar or machine weighs, its other names, favourite. Has a right of its own, Exercise settings & gyms. |
| `undo_last_change` | *Writes.* Takes back the assistant's last change, or the one named. Only with `confirm: true`. |

### What a routine can hold

`create_routine` and `update_routine` take the same settings per exercise. Left out: as it was, or the
app's default on a new one. `null` takes a setting off.

| Setting | Example |
|---|---|
| Warm-ups with exact weights | `warmup_sets: [{ weight: 40, reps: 10 }, { percent: 70, reps: 3 }]`, a number of ramp sets, `0` for none, `"auto"` |
| A target per set | `set_targets: [{ weight: 30, reps: 10 }, { weight: 50, reps: 10 }, { weight: 70, reps: "max" }]`. Does not progress on its own |
| Per side | `side: true`; reps and seconds are then those of each side |
| Rep range | `reps_min: 8, reps: 12` |
| Superset or circuit | `group: { id: "a", type: "circuit", rounds: 3, rest_sec: 60, gap_sec: 15 }`, the same `id` on every member |
| Effort to aim for | `target_rir: 2` or `target_rpe: 8` |
| Tempo | `tempo: "3-1-1-0"` |
| How it progresses | `policy: "off"`, `"linear"`, `"double"`…, and `increment` for the step. Yoga, stretching and mobility stay as planned unless you give a rule |
| Cardio | `minutes`, `speed`, `incline`, `level` |

An openGym app from before these settings keeps them when it saves the routine, and starts it with the
warm-ups as close to the exact weights as it can.

### Links to pictures

`get_exercise` gives `image_url` and `clip_url` at the address you open openGym at: `ORIGIN` with
`BASE_PATH` for the container (docker-compose.yml passes both from `.env`), `OPENGYM_URL` for a stdio
server. Without either they are `null`. They are links only: the pictures are licensed and are not sent
to the assistant.

### How the writing tools answer

All of them take the same four fields and answer the same way:

- `dry_run: true`: what would change, nothing sent.
- `expected_revision`: the `revision` you decided on. If the profile moved since, nothing is saved
  and the answer is `{ conflict: true, code: "CONFLICT", revision, current }`. For the workout in
  progress it is `session_revision` from `get_active_session`.
- `idempotency_key`: the same call twice is one change. The same key for something else is refused.
- `verbose: true`: the whole object as well.

A save answers `{ saved: true, revision, change_id, summary, changed: [{ what, before, after }] }`.
A call that leaves the profile as it was, also by steps that cancel each other out, saves nothing and
answers `{ saved: false, unchanged: true, changed: [] }`.
Problems come all at once in `problems`, with candidates, and then nothing is saved. Everything
saved is in the journal: `list_changes` shows it and `undo_last_change` takes it back, unless you
changed the same thing yourself since.

### Several changes at once

`batch { operations: [{ tool, params }] }` makes up to 25 changes as one save: all of them or none, one
revision, one entry in the journal, one undo, one of the hour's saves.

- Each operation is a call of another writing tool with that tool's own params, made in the order given,
  each on top of the one before. `dry_run`, `expected_revision`, `idempotency_key` and `verbose` go on
  the batch.
- A problem in one of them saves nothing, and `problems` says which `operation` it is, counted from 1.
- A deletion in it still needs its own `confirm: true`, and the token needs the rights of every tool in it.
- An id one operation makes is not known to the next. An exercise of your own and a gym can be named by
  their name: `create_exercise`, then a routine with it, or `create_gym`, then `set_active_gym`, works in
  one batch.
- Not in a batch: the tools that only read, the workout in progress, `restore_workout`,
  `undo_last_change` and another batch.

### The workout in progress

It lives on the phone, not in the synced profile. A change is queued on the server and the phone
applies it when openGym is open and connected, by the rules of `frontend/src/lib/session-ops.js`:

- A set you ticked off stays, unless you asked for exactly that (`allow_done`). Taking out or
  swapping a set or an exercise with photos or a video needs `allow_done` too (`has_media`): they
  go with it, and an undo does not bring them back.
- A set you changed or are typing in keeps your value; the rest of the request still applies. An
  exercise with such a set is neither swapped nor removed.
- Ticking a set off this way does not start the rest timer; that is an operation of its own.
- Swapping, adding, removing or moving exercises can wait (`delivered`) while a sheet is open on the
  phone or a circuit is running.
- `finish_session` cannot be undone. The saved workout can be corrected with `update_workout`.
- `applied_on_phone: true` is only ever the phone's own answer. Until then it is `queued`, and
  `get_active_session { operation_id }` tells what became of it.

It needs a server and an app that both know this. With an older app the state is `unknown`: a
workout may be going on, it just cannot be seen, and the assistant is told to say so.

`get_routine` and `preview_session` answer two different questions, and confusing them is the
easiest way for a coach to give wrong advice. `get_routine` reports what the routine *stores*.
`preview_session` reports what the athlete will actually *see*: a routine holding "squat 3×8 @
60 kg" opens at 75 kg if the policy progressed or deloaded from that routine's last logged
session. The routine's own weight is the last fallback the session builder consults, not the
first; its reps hold unless a policy that moves reps moved them, or the profile starts planned
sessions from the last session (`starts_from`). Ask `preview_session` before naming a weight.

An exercise merged into another in the app (an exercise's details → Merge into…) reads as the one
it went into everywhere, also in a workout another device logged against it before it synced.

"Today" and every clock time are the user's, by the time zone the app keeps in the profile. A profile that holds none is
read by the server's clock, and then the answer carries `date_warning` with the date it took.

Each tool returns JSON the LLM can format as it likes; structured fields (sets, dates, levels)
are pre-formatted into human-readable labels in `src/labels.js` so the LLM doesn't need to
re-interpret them.

## Logging workouts

`log_workout` lets you tell your LLM what you did instead of tapping it in:

> "Log today: dumbbell curls, 12 kg, three sets of 12 except the last was 10. Then planks, 3 × 60 s."

The LLM turns that into exercises and sets; the tool matches the exercises against your library,
builds the workout the way the app's Finish button does (PR badges, the next suggested weight,
warm-ups kept out of volume) and saves it through your openGym server, so every signed-in
device shows it within half a minute. Asking for the same thing twice logs it once.

Exercise names are matched the way a CSV import matches them. A common name resolves to the
library's default variant ("shoulder press" is the barbell one, "leg press" the 45° sled), and the
reply shows what it was matched to so the LLM can check with you. What it will not do is pick
between two entries: "lever chest press" is two in the library, and a name like that, or one that
matches nothing, comes back as a question with candidates. It only creates one of your own
exercises when you confirm the library has none.

The write tools save at most 60 times an hour (an evening of corrections is fine, a client stuck
in a loop is not; changes to the workout in progress are counted apart, 240 an hour), and each save leaves one line on the MCP server's stderr with the workout's id, day and
the server revision it landed at. Workouts it logged have ids starting with `mw`.

### Pairing

Writes go through the api rather than straight into `./data`, because the api is what keeps a
phone's sync and this write from overwriting each other. So the MCP server needs your server's
address and a sign-in:

1. In the app, signed in as the profile to log into: **Settings → Account → Pair the mobile app**.
   It shows a one-time code (valid five minutes).
2. Turn the code into a token:

   ```bash
   node mcp/scripts/pair.mjs https://gym.example.com ABCD-1234
   ```

3. Add both to the MCP server's `env` in your client config:

   ```jsonc
   "env": {
     "OPENGYM_DATA": "/absolute/path/to/openGym/data",
     "OPENGYM_URL": "https://gym.example.com",
     "OPENGYM_TOKEN": "<the token pair.mjs printed>"
   }
   ```

Things to know about that token:

- It is a **full sign-in to your profile**, the same kind the paired phone app holds, not a
  workout-only key. Your client's config file holds it in plain text; treat it like a password.
- `OPENGYM_URL` has to be `https://` (plain `http://` only to `localhost`), so it never crosses a
  network in the clear.
- It lasts `SESSION_DAYS` (90 days by default). **Sign out everywhere** in Settings ends it at
  once. Either way `log_workout` then says the token was not accepted: pair again.
- Pairing again gets you a new token but does **not** end the old one. To retire a token you
  think has leaked, use Sign out everywhere (which also disconnects paired phones).
- If the MCP server also reads a `./data` directory, the token has to belong to the same profile
  (`OPENGYM_UID`); a token for another one is refused. The server can be remote: without
  `OPENGYM_DATA` the read tools have nothing to read, but `log_workout` still works.

### What `log_workout` does not do (yet)

- Supersets and per-side sets. Log those in the app.
- Complete a routine's session. A logged workout is freestyle: it counts in history, stats,
  1RM, PRs and the muscle map, and like any freestyle session it can inform a routine that has
  no history of its own, but it does not tick off a planned day or a coach week's session.

## Without the data folder: through your server (#880)

With `OPENGYM_URL` and `OPENGYM_TOKEN` set and no `OPENGYM_DATA`, every tool reads through the api
the way a device does (the document once, then only the revision before each tool call), so the
MCP server needs no access to `./data`, which holds every profile on the instance, and can run on
another machine. `OPENGYM_SOURCE=api` or `=data` forces one or the other.

The best token for that is a **scoped token** (`ogt_…`, Settings → Integrations → API tokens,
[docs/API_TOKENS.md](../docs/API_TOKENS.md)): it sees only the categories you tick, a tool it
does not cover says what to allow, and it is revoked on its own without signing anything else out. A paired
session (`pair.mjs`) still works and reads everything.

## Over HTTPS

The same tools at `https://<your host>/mcp`, for assistants that cannot start a local process, run
as an optional container: [docs/MCP_REMOTE.md](../docs/MCP_REMOTE.md).

## How it reuses the training logic

The MCP server imports the training helpers under `frontend/src/lib/` directly as Node ESM
and calls the same functions the React UI does (`history.js`, `onerm.js`, `muscles.js`,
`exercises.js`). The numbers it returns match what the Stats screen shows, because they are
the same code.

The one lib file that wasn't Node-safe was `i18n.js` (Vite's `import.meta.glob` at module
top level) — split into `i18n-core.js` (pure, Node-safe) + `i18n.js` (Vite/React bits,
re-exports from core). `exercises.js` got a one-line `import.meta.env || {}` guard. No new
dependencies landed in `frontend/`, no public exports changed.

## Design constraints honoured

- **One runtime dependency beyond the MCP SDK:** none. No database driver, no HTTP framework.
- **No new container.** stdio transport is spawned by the LLM client; nothing to add to
  `docker-compose.yml`.
- **No new auth.** The read tools' boundary is the filesystem — same as `docker compose`
  running on the user's box. No passkey material, VAPID keys, or session secrets ever cross it.
  `log_workout` uses the paired-session token the phone app already uses; no new kind of
  credential, no new api route.
- **No telemetry.** The read tools make no network call. `log_workout` talks to your own
  openGym server and nothing else. The process exits when the LLM client disconnects.

## Tests

```bash
cd mcp && npm test
```

`tools.test.js` seeds state from `frontend/src/lib/demoSeed.js` (the same deterministic fixture
the public demo runs on) and pins the JSON shape and the user-facing edge cases: rest-day override,
missing routine, zero-workout history, no synced state, superset links, three 1RM formulas.
"Today" is pinned via `vi.useFakeTimers({ now: ..., toFake: ['Date'] })` so date-dependent
tools see consistent values regardless of when the suite runs. The pure lib functions have
their own 92 tests in `frontend/src/lib/*.test.js`.

What every write tool shares is `write-core.test.js`. `history.e2e`, `session.e2e`, `plan.e2e`,
`body.e2e`, `gym-tools.e2e`, `wellbeing.e2e`, `batch.e2e`, `batch-body.e2e`, `batch-gyms.e2e`,
`templates.e2e` and `batch-templates.e2e` run the tools through an official MCP client, the HTTP
handler and the real `api/server.js` with scoped tokens; in `session.e2e` a phone applies what it is
sent with the app's own code. They need `npm ci` in `api/` too. A lighter start after a break is in
`comeback.test.js`: a test with logged workouts pins today, or the break shows in its numbers.

`log_workout` has two more files: `write-tools.test.js` against a stand-in api (conflicts,
retries, a rejected token, dry runs, duplicates), and `log-workout.e2e.test.js` against the real
`api/server.js` on a temp data directory, which needs `npm ci` in `api/` (it skips without it on
a laptop and fails under `CI`). The workout it builds is tested in
`frontend/src/lib/log-workout.test.js`.

## Roadmap

- **Done (Phase 1):** read-only stdio, 8 tools, direct `./data` access.
- **Done (Phase 1.5):** `preview_session` — the policy's next prescription, the opening set
  rows it produces, and which of plan / confirmed weight / history each number came from.
- **Phase 2:** read+write over stdio, in pieces (#116). Writes go through the api's own
  `PUT /api/data` with the revision they read, as a paired device does, rather than into
  `state-<uid>.json` directly: the api is the one writer of that file, and its sync stamps are
  what keep a write from being undone by the next phone that merges.
  - **Done:** `log_workout` and corrections of the history, routines with their copies, archive and order, the plan of a day and
    the week, the workout in progress, the journal with undo, body weight and measurements, your own
    exercises, gyms and substitutes, notes on how you feel, several changes as one.
- **Phase 3:** Streamable HTTP transport, opt-in 4th container in `docker-compose.yml`. Same
  tool implementations, second transport — the MCP SDK supports both behind one tool registration.

## License

AGPL-3.0-or-later, same as openGym.
