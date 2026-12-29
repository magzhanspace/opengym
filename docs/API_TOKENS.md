# Scoped API tokens

A token is a key you make for **one program**: an AI assistant over [MCP](MCP_REMOTE.md), a
planner that writes your next week, a script that reads your weigh-ins. It sees, and if you allow
it changes, only the categories you tick, never more than your own profile can, and never another
profile.

Make them in **Settings → Integrations → API tokens**. A token is shown once; the server keeps
only its SHA-256.

## What a token can hold

Each category is **Off**, **See** or **Change directly**:

| Category | Covers in your profile | Most it can get |
|---|---|---|
| Workouts | the workout history, confirmed weights, your own exercises | Change directly |
| Plans & routines | routines, the weekly plan, the floating week (`queue`), rotations, programmes, date targets, your own exercises | Change directly |
| Body weight | weigh-ins, goal weight, weekly rate | Change directly |
| Body measurements | check-ins and your own fields | Change directly |
| Notes | day notes, standing exercise notes, notes per gym, notes on how you feel and what hurts | Change directly |
| Workout in progress | the workout on the phone right now, not the document (see below) | Change directly |
| Exercise settings & gyms | how a weight is counted, the empty bar or machine, other names, the shown name and favourites of an exercise; your gyms, plates, dumbbells, bars and stacks | Allowed (or Off) |
| Delete entries | taking a workout, routine, own exercise, weigh-in or check-in out of the profile | Allowed (or Off) |

**Delete entries** adds to Change directly, it grants nothing alone. Without it a write that leaves
such an entry out is `403` and nothing is saved. Removing a set, an exercise of a routine or a day
from the plan is a change, not a deletion.

**Exercise settings & gyms** (`setup`) is only about changing them: a token that sees anything reads
them already, because the weights mean nothing without them. It grants nothing to see alone, and
Plans & routines at Change directly does not include it. The names of an exercise you made yourself
are part of that exercise, so they also need Workouts or Plans & routines at Change directly.

**Notes on a workout go with the workout.** What you typed about a workout, an exercise in it or a
set, also one pinned for next time, is part of it: a token that sees Workouts reads it in a finished
workout, and one that sees Workout in progress in the current one, without Notes. The standing note
of an exercise, the notes kept per gym and day notes are apart and need Notes. The same holds for the
journal, for removed workouts it lists and for an undo.

Other settings, such as units, the week start and progression defaults ride along with any token that
sees anything (they are needed to read the rest the way the app does) and are never writable. The
time zone of your device (`tz`) goes to every token but one that only sees Notes and may not change them.
Never in any token's read: progress photos, the profile picture, the Coach's conversation,
linked services and the server's sync bookkeeping. Workouts may name a photo
or video by its hash; the file itself needs a signed-in session.

## Changing the rights later

**Settings → Integrations → API tokens**, tap the token, pick, Save. The token keeps its value and
the new rights count from its next request, wider or narrower. Only you, signed in, can do this
(`POST /api/tokens/scopes { id, scopes }`): a token cannot change its own rights or another's.

This is about tokens you copied into a program. An assistant that signed in (Claude, ChatGPT,
Gemini) is changed in the same place, but may remember its old rights:
[MCP_REMOTE.md](MCP_REMOTE.md#changing-what-it-may-do).

**Tokens from before these two rights** (openGym without the change journal) keep exactly what
they had: they delete as before, shown as "As before", and get no access to the workout in
progress. Once you pick a value for Delete entries, that value holds. A new token has both Off until
you tick them.

**Tokens from before Exercise settings & gyms** have it Off, whatever else they may change: a write
of those settings is `403` with `category: "setup"` until you allow it. The consent screen of an
assistant also starts with it Off, even when the assistant asked for it.

## The routes

All under `Authorization: Bearer ogt_…`. No other route accepts a token: not `/api/me`, not
`/api/data`, no admin, trainer or account route.

| Route | What it does |
|---|---|
| `GET /api/token/me` | whose profile, and the token's name, scopes and expiry |
| `GET /api/token/data` | the part of the profile the token may read, with `rev` and `wid` |
| `GET /api/token/data/rev` | just the revision, to read again only when it moved |
| `PUT /api/token/data` | `{ state, baseRev, baseWid?, change? }`: the keys it may change, over the exact revision read |
| `GET /api/token/changes` | what was changed lately, by whom; `deleted=1` adds removed workouts and routines |
| `POST /api/token/changes/undo` | takes one change back |
| `GET /api/token/live-session` | the workout in progress and whether the phone is there |
| `POST`, `GET /api/token/live-session/ops` | changes for the phone to apply, and what became of them |

A refusal for a missing right is `403 { code: "scope", category, level, error }`: which right it is
and how much of it is needed.

A write takes every key the token holds at Change directly. A key it may only see has to come back
unchanged (send back the document you were given) and is ignored; any other key is `403 scope`.
The rest of the profile stays as stored, and the change is stamped like any API client's
(`api/sync-stamps.js`), so every device merges it. `baseRev` is required: a write over a revision
that moved is a `409` with the current scoped document, never a blind overwrite.

A planner that writes your week (#566) holds Plans at Change directly, reads `/api/token/data`,
changes `queue` or `routines`, and PUTs it back with the revision it read.

### Saying what a change is, and repeating it safely

`change` is optional: `{ via: "mcp", tool, summary, idem: { key, hash }, result }`. The answer has a
`change_id`. Send the same `idem.key` and `hash` again, after a lost answer for example, and the
server writes nothing: it answers `200 { replayed: true, result, change_id }`, also when the
revision has moved since. The same key with another `hash` is `422 idempotency-mismatch`. Keys
belong to the token that used them and last as long as the change stays in the journal.

Two more fields are for changes that promise a way back. `require_journal: true` saves only when the
line and a copy of what is taken out are stored; otherwise it is `503 ENOJOURNAL` and the profile
stays as it was. `restores: { type: "workout" | "routine", id }` names the deleted entry a write puts
back: when it is not among the deleted ones any more (a reset, or it is back already), it is `410
EGONE` and nothing is saved.

### The journal and undo

The server notes each save of the profile, by the app or by a token: when, who, a line of what, and
the values before. It keeps the last 200 changes (at most 100 of them by the app), and removed
workouts and routines for 90 days. It is `changes-<uid>.json` in the data folder and goes with the
account; resetting the profile empties it. Photos, the Coach's conversation and linked services are
never in it. A token sees only the changes in its categories.

`POST …/undo {}` takes back the last change made over MCP that still stands, `{ id }` a certain one.
It needs the rights for what it changes. If an entry was changed again since, nothing is written and
the answer is `409 undo-conflict` with a list of those entries. An undo is a change of its own in the
journal. With an idempotency key, the repeat of an undo is about the same change, also when the phone
has answered since. An import, a reset, a switch between kg and lb and a change of more than 300
entries cannot be undone. Each change and each deleted entry remembers its unit: after a switch an
undo from before it is `409 EUNIT`. If the journal cannot be written the save still goes through,
only without its line and its `change_id`.

### The workout in progress

It is not in the profile's document. The phone shares it over its own channel, and a token with
**Workout in progress** reads it there or queues changes. `state` says what the server knows:

| `state` | Meaning |
|---|---|
| `active` | a workout is on, and the phone was there a moment ago |
| `none` | the phone itself said a moment ago that there is none |
| `stale` | the last thing the phone said, with its time; it is not there now, a workout may be on |
| `unknown` | no phone ever spoke on this channel (an older app, or offline); a workout may be on |

A queued change is `queued`, not done. Only the phone's own answer makes it `applied`, `partial` or
`rejected`; it expires after 12 hours, a start after 30 minutes, and at once when the profile is reset. A phone with an older app never
answers, so for it nothing is ever shown as delivered. A start never replaces a workout that is on.

## Limits and logs

- Per token: `TOKEN_READS_PER_MIN` (120), `TOKEN_WRITES_PER_HOUR` (60, undo included) and
  `TOKEN_LIVE_OPS_PER_HOUR` (240, changes for the workout in progress); past them, `429` with
  `Retry-After`. A refused token is not counted against an address (256 random bits are nothing
  to guess), only its audit lines are throttled.
- At most 10 tokens per profile. Each ends after 7, 30, 90 (default) or 365 days, or when revoked.
- Making and revoking one, changing its rights, every write and every refused change are in the admin activity log
  (never the token). Your sharing log (when trainers are on) shows each token's looks, once a day
  per category, and each change.

## When a token stops working

Revoked in Settings, expired, **Sign out everywhere**, a new password or an admin reset (the
session version moves), a disabled account, a deleted account. Each counts from the next request.

## Server settings

| Variable | Default | |
|---|---|---|
| `API_TOKENS` | on | `off` removes the routes and the Settings page (404) |
| `TOKEN_READS_PER_MIN` | 120 | reads per token per minute |
| `TOKEN_WRITES_PER_HOUR` | 60 | writes per token per hour |
| `TOKEN_LIVE_OPS_PER_HOUR` | 240 | changes for the workout in progress, per token per hour |
| `MCP` | off | `on` when the mcp container runs: Settings shows its address |
