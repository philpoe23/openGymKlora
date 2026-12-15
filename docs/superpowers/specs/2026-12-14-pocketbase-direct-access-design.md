# Optional direct access from the apps, with PocketBase API rules (sub-project #4 of 4)

Date: 2026-12-14. Status: implemented on branch `klora/pocketbase-direct-access` (2026-12-15),
including the end-to-end run against the real PocketBase binary (section 10). Branch: made from
`klora/pocketbase-workouts` once #3 is merged (it needs #3's seven workout collections).

The four sub-projects that make Klora's database PocketBase-native:

1. Sign-in on PocketBase (done, `2026-12-14-pocketbase-auth-design.md`).
2. Server records as typed tables (done, `2026-12-14-pocketbase-records-design.md`).
3. Workouts as typed tables behind the existing sync (`2026-12-14-pocketbase-workouts-design.md`).
4. **Optional direct access from the apps, with PocketBase API rules (this spec).**

## Decisions already made

- **The Node API stays the front door.** Every `/api/...` route keeps its path, its permissions and
  its JSON. The web app and the Flutter app keep working unchanged and are not changed here.
- **Direct access is opt-in.** One environment variable, `PB_DIRECT_URL` (the address the apps use
  to reach PocketBase), turns it on. Unset, which is the default, the database and every answer
  are exactly what they are today: every API rule `null`, no new route, no extra request at
  start-up.
- **Read-only.** A signed-in app may *read* its own rows (and staff their clients' rows) straight
  from PocketBase, and subscribe to them in realtime. Every create, update and delete rule stays
  `null`: all writes still go through the API (section 5 says why).
- **Apps never sign in to PocketBase themselves.** They hold the API's session token, as today,
  and trade it for a short-lived PocketBase token at a new route (section 3). PocketBase's own
  password sign-in stays closed (`authRule: null`, #1).
- **Rules are applied by `storage.js` at start-up**, idempotently, like the rest of the schema
  work: computed from the flag and `ADMIN_UIDS`, compared with what PocketBase holds, and PATCHed
  only when they differ.
- No new dependencies. Nobody edits `data/`, `media/`, `pb_data/` or `.env` by hand for this.
- **Out of scope:** switching the Flutter app (or the web app) to direct reads, direct writes, the
  MCP server reading PocketBase, and a proxy route for PocketBase in `web/nginx.conf.template`.
  Each is small once this lands, and none is needed to make it useful or safe (section 10).

## 0. Who may see what today

There is one trainer business per instance. **Staff** are the profiles `isAdmin` accepts in
`server.js`: `user.admin === true` (the `admin` column of `users`) **or** an id listed in the
server's `ADMIN_UIDS` environment variable (which is *not* stored in the column). **Every other
profile is a client of every staff member** (`GET /api/trainer/clients` lists `db.users.filter(u =>
!isAdmin(u))`): there is no coach-to-client link table, so the rules have nothing to join on and do
not need to.

What the API lets each side read (the rules below mirror it, row by row):

| Data | A client reads | Staff read |
|---|---|---|
| Own account (`GET /api/me`) | own | every account (admin dashboard) |
| Workout state (`GET /api/data`) | own document, **without `_prior`/`_unstamped`** (`forClient`) | any client's (trainer view, admin export) |
| Coaching record (`GET /api/client/training`, `/client/forms`, `/client/intake`) | own assignments, messages, goals, form answers, intake, read marks | all of it, plus the trainer's private **notes** |
| Bookings (`GET /api/client/bookings`) | open slots (no client) and own bookings | every slot with its client |
| Forms library | published forms | all forms |
| Program library | never (assignments carry the bundle) | all |
| Exercise videos and how-tos (`GET /api/exercise-videos`) | all | all |
| Push subscriptions, invites, photo albums, files, audit log, instance documents | never directly | through specific admin routes only |

A disabled account is refused everywhere (`sessionOf`).

## 1. What is delivered

1. **API rules on every collection** of `COLLECTIONS` (section 2), applied at start-up when
   `PB_DIRECT_URL` is set, and reset to `null` when it is not.
2. **`POST /api/pocketbase/token`** (section 3): a signed-in caller gets `{ url, token, expires }`,
   a PocketBase auth token for its own `users` record, valid one hour. Registered only when direct
   access is on; otherwise the route does not exist (the generic 404, as `MEDIA_UPLOADS=0` does for
   the media routes).
3. **Revocation that follows the API's sessions** (section 4): "sign out everywhere", a new password
   and an admin password reset end the PocketBase tokens too; a disabled account or a staff member
   made a client again loses access at once.
4. Docs: `PB_DIRECT_URL` in `.env.example`, `docker-compose.yml` and `docs/KLORA_COOLIFY.md`, with
   how an app reads a workout state from rows.

The pure rule table lives in a new module, `api/pb-rules.js` (no I/O, no imports), so it is unit
tested without PocketBase.

## 2. The rules

Notation: `ME`, `STAFF`, `OWNER` are fragments every rule is built from.

```
ME    = @request.auth.id != "" && @request.auth.collectionName = "users" && @request.auth.disabled = false
STAFF = (@request.auth.admin = true || @request.auth.id = "<ADMIN_UIDS id>" || …)    ids sorted, deduplicated
OWNER = user != "" && (user = @request.auth.id || STAFF)
```

- `@request.auth.*` is read from the auth record **at each request** (checked on the binary), so
  setting `disabled` or clearing `admin` takes effect on tokens already handed out.
- `collectionName = "users"` keeps any other auth collection (none today) out. Superusers bypass
  rules anyway (that is the API).
- `ADMIN_UIDS` ids are written into the rule as literals, because PocketBase cannot read the
  server's environment. Only ids matching `^[A-Za-z0-9_-]{1,32}$` (the shape of a user id) are
  used; any other entry is logged and left out, so nothing can be injected into a rule. The ids
  are sorted, so reordering `ADMIN_UIDS` does not rewrite the rules; changing the list does, at
  the next start.
- `user != ""`: a row whose account the codec did not know (#2, "unknown users": the relation is
  blank and the id rides in `extra`) is shown to nobody but a superuser.

`listRule` and `viewRule` are equal on every collection. `createRule`, `updateRule` and
`deleteRule` are `null` on every collection. On `users`, `authRule` and `manageRule` stay `null`
(#1) and are not touched.

| Collection | list / view rule | Why |
|---|---|---|
| `users` | `ME && (id = @request.auth.id \|\| STAFF)` | own account; staff see every account (the dashboard does). Fields `raw` and `data` are made **hidden** while direct access is on (they hold `sv`, `pw.set`, reminder settings, invite info); `legacyPw`, `secrets`, `password`, `tokenKey` are hidden already. `email` shows only on one's own record (`emailVisibility` false). |
| `workout_state`, `workouts`, `routines`, `custom_exercises`, `bodyweight`, `measurements` | `ME && OWNER` | own workout data; staff see their clients' |
| `workout_settings` | `ME && OWNER && name != "" && name != "_prior" && name != "_unstamped"` | the server's own notes never leave it, as `forClient` (#3 section 1). Also hidden from staff: no route shows them. `name != ""`: a setting whose value holds a lone surrogate is stored raw-only (columns blank, `extra` `~raw`), so only its `raw` would say it is `_prior`; such rows stay closed whatever they are (the API still serves them). |
| `training`, `training_assignments`, `training_messages`, `training_goals`, `form_responses` | `ME && OWNER` | the client's side of the coaching record |
| `training_notes` | `ME && user != "" && STAFF` | the trainer's private notes about a client |
| `bookings` | `ME && ((client = "" && by = "" && bookedAt = "" && extra = null) \|\| client = @request.auth.id \|\| STAFF)` | open slots and one's own; another client's booking is never shown. An open slot is blank in every booked marker and has an empty `extra`: a booking whose client PocketBase does not know has `client` blank and the id in `extra`, and must not read as open (security review A, I-1, checked on the binary). An open slot with something unusual in `extra` is hidden too (fails closed). |
| `forms` | `ME && (published = true \|\| STAFF)` | clients see published forms |
| `programs` | `ME && STAFF` | the trainer's library |
| `exercise_videos`, `exercise_howtos` | `ME` | everyone signed in |
| `push_subscriptions`, `invites`, `photo_albums`, `documents`, `audit_log`, `files` | `null` | secrets, staff tooling, blobs and machine state: through the API only |

Every collection of `COLLECTIONS` is named in the table on purpose: a collection added later and
not named gets `null` rules (fail closed), and a unit test fails until someone decides.

What a reader sees in a row is the row as stored: its typed columns, `extra`, `pos`, `key`, and for
the seven workout collections `raw` (the item's exact JSON, #3 section 2). An app turns a row back
into the API's item the way `decodeExact` does: `raw` parsed, unless it disagrees with the columns
(a hand edit), in which case the columns and `extra` win. The `workout_state` row's `rev` is the
same number `GET /api/data/rev` answers, and its `keys`/`lists` give the document's key order.

**Known differences from the API's views, accepted:**
- A client sees *all* open slots, past ones and those further ahead than the API's
  `BOOKING_LIMITS.aheadDays` included (an open slot carries no one's data); booking stays an API
  call, which keeps its limits.
- A client sees *every* form response row of their own, not only the last per form.
- Staff read workout and coaching rows exactly as stored: a workout's `media` references (the
  admin view strips them) and an assignment's `bundle` (the trainer client view drops it). The
  references open nothing (`files` and `photo_albums` stay closed) (security review A, M-1).
- The `workout_state` row's `keys` still names `_prior`/`_unstamped` (names only, no values) and
  any raw-only setting; an app skips a key with no readable row.
- An `ADMIN_UIDS` entry that `staffIdsOf` refuses is staff in the API but not in the rules (fails
  closed, logged) (security review A, M-2).
- A row being written is visible as soon as it lands: a document write is several row writes
  (#3 section 4, meta row last), so a reader can see some new rows under the previous `rev`. Read
  `workout_state.rev` first, then the rows: the rows are then at least as new as that `rev`.

## 3. Getting a PocketBase token: `POST /api/pocketbase/token`

- Registered only when direct access is on (`STORE.direct` is set: `STORAGE=pocketbase` and
  `PB_DIRECT_URL` given). Off, the route is absent and answers the generic `404 {error: 'not found'}`.
- Needs a session (cookie or Bearer, `readSession`), so a disabled account, an old `sv` and a client
  browser cookie under `STAFF_ONLY_WEB` are refused exactly as on every other route: `401`.
- Rate limit: 60 per account per hour (`createWindow`), then `429` with `Retry-After` (`tooMany`).
  An app asks once an hour per device.
- Answer `200 { url, token, expires }`:
  - `url`: `PB_DIRECT_URL`, without a trailing `/`;
  - `token`: from `POST /api/collections/users/impersonate/<uid>` with `{ duration: 3600 }`, as
    superuser. Impersonate tokens are not refreshable (`auth-refresh` is 403 with `authRule: null`),
    so the only way to a new one is this route, which checks the API session again each time;
  - `expires`: epoch ms, now + 3600 s. An app renews a minute before.
- PocketBase unreachable, 5xx or 429: `503 { code: 'busy' }` (the existing `BusyError` answer). The
  user's own row not in PocketBase yet (a sign-up whose row is still queued): the storage waits for
  the queue (`idle()`) before asking; a 404 after that is `503 busy` too.
- Not audited: it is a read, asked hourly by every open app, and the audit log keeps the newest
  `AUDIT_MAX` rows only.

**An app must track `expires`.** An expired or revoked token is treated by PocketBase as a guest:
a list answers `200` with no items and a view `404` (checked). An app cannot tell "no rows" from
"token no longer valid" by the answer, so it renews on time and, on an unexpected empty answer,
renews once and retries.

## 4. Revocation follows the API's sessions

| Event in the API | Effect on PocketBase tokens |
|---|---|
| account disabled (`disabled` column) | rule `ME` fails at the next request |
| staff made a client again (`admin` column) / removed from `ADMIN_UIDS` (restart) | `STAFF` fails at the next request / the next start |
| account deleted | the record is gone; its tokens fail |
| `sv` bumped: "sign out everywhere", a new password (`setPassword`), an admin password reset | the user's **`tokenKey`** is rotated, which ends every PocketBase token of the account (checked) |
| a token simply ages | expires after one hour for requests; **an already open realtime stream keeps delivering past that** (found in review) and ends only with the first four rows above (sign-out-everywhere, disable, demotion, deletion), or when the connection drops |

**`tokenKey` rotation.** When direct access is on and a `users` row is written with a session
version (`sv` in the user object) different from the one last written for that account, the PATCH
carries `tokenKey: <25 random bytes, hex>` (50 characters: PocketBase's `tokenKey` field holds 30 to
60 and refuses the whole row otherwise, found in the end-to-end run). It is not part of the row's signature (it is
never read back: PocketBase hides it, also from superusers' record answers), so an unchanged row
still sends nothing. It rides in the same queued write as the `sv` change, so it lands in order and
survives an outage. Off, no `tokenKey` is ever sent. A password moved into PocketBase (#1) rotates
the key by itself as well (checked).

## 5. Consistency: read-only, so the API's cache cannot go stale

The API reads PocketBase once at start-up and keeps everything in memory (`docs`, `dbRows`,
signatures). If apps could write rows directly:
- the cache would be stale until a restart, and the API's next write of that document would
  overwrite the app's change (the sig compare would even skip rows it thinks unchanged);
- a workout write would bypass `stampPut` in `sync-stamps.js`: no `_rev` bump, no stamps, no
  `_prior`, no conflict check. Other devices would never pull it, and the next PUT from any device
  would silently undo it.

Fixing that means the API subscribing to PocketBase realtime as superuser, re-reading each changed
document, running the sync's merge on rows it did not write, and write rules with field validation
(`@request.body.*`) on every collection. That is a sub-project of its own, and nothing asks for it:
the apps' writes are already one API call each.

**Decision: read-only direct access.** *Cost if wrong:* an app that wants to write directly keeps
calling the API for writes (as both do today); the realtime-invalidation work above is needed
before any write rule is opened, and nothing here has to be undone for it.

## 6. In `storage.js`

- `createPocketBaseStorage({ …, direct })`: `direct` is `null` (off, the default) or
  `{ url, staffIds }`. `openStorage` builds it from the environment: `PB_DIRECT_URL` (trimmed, no
  trailing `/`, must start with `http://` or `https://`, else the start stops with a clear line) and
  `ADMIN_UIDS` (split on `,`, trimmed, filtered by `staffIdsOf`). With `STORAGE=json`, a set
  `PB_DIRECT_URL` is logged as ignored.
- **Rules step** (`applyRules`), after the collections loop (every collection exists, every
  conversion has run) and before anything is loaded: for each name in `COLLECTIONS`, the wanted
  rules are `rulesFor(name, direct)` when on and all-`null` when off; for `users`, also the `hidden`
  flag of `raw` and `data` (true when on, false when off). The collection is PATCHed only when one
  of the five rules or one of those flags differs, with exactly the five rules (and, for `users`,
  the full field list with the flags changed). One log line at the end when anything changed:
  `pocketbase: direct access is on: API rules set on N collections` or
  `pocketbase: direct access is off: API rules cleared on N collections`.
- With direct access off on a database whose rules are all `null` (every database today), the step
  sends **no request** beyond the collection GETs the loop already made: it reuses the collection
  bodies the loop fetched. That is the "byte for byte today's behaviour" requirement, and a test.
- `store.direct`: `{ url }` when on, else absent. `store.directToken(uid)`:
  `await idle()`, then the impersonate call; returns `{ token, expires }`; a transient error throws
  the `PbError` (`transient: true`), a 404 throws a transient `PbError` too.
- The `users` write path rotates `tokenKey` on an `sv` change (section 4). The `sv` last written per
  account is taken from the loaded rows at start-up and updated when a write is queued.

The file storage (`STORAGE=json`) has no `direct` and no `directToken`.

## 7. In `server.js`

```
...(STORE.direct ? { 'POST /api/pocketbase/token': async (req, res) => { … } } : {})
```

next to the media routes' conditional block, plus `DIRECT_TOKENS = createWindow({ max: 60,
windowMs: 3600000 })` swept with the other windows. A transient storage error becomes `BusyError`
(the dispatcher already answers it `503 busy`). `openapi.yaml` documents the route (the
`openapi-routes` test requires every registered key, conditional ones included).

`GET /api/config` is unchanged: an app finds out by calling the route (404 = off).

## 8. Errors and edge cases

- **A hand-set rule in the dashboard** is put back to the wanted value (on) or to `null` (off) at
  the next start. That is a change from today, where the API never touched rules: it makes "off"
  mean off. *Cost if wrong:* an operator who opened a collection by hand loses that at restart,
  and must use `PB_DIRECT_URL` instead.
- **A rule PocketBase refuses** (400 `validation_invalid_rule`, a column renamed in a later
  release): the start stops with `pocketbase: PocketBase refused the API rules of <coll> (…)`. A
  unit test builds every rule against the schema's own column names, and the end-to-end run
  applies them on the binary.
- **`ADMIN_UIDS` names an id that is not a user:** harmless in the rule.
- **PocketBase's other auth routes are public once PocketBase is.** With `authRule: null`, guest
  password sign-in and `auth-refresh` stay 403, OTP is off, batch is off, and the collection,
  backup and log routes need a superuser (all checked). `request-password-reset` and
  `request-verification` answer 204 to anyone; they send mail only if PocketBase's own mail
  settings are configured, which Klora leaves empty (#1). `request-email-change` with a user token
  failed (400) with mail unset. The docs say: **keep PocketBase's Settings → Mail empty**; with mail
  set up, PocketBase's own password reset and e-mail change would work, outside the API. Exposing
  PocketBase also exposes its dashboard login. E-mail-code MFA needs Mail, so it is **not** advised
  while direct access is on (it contradicts the line above); the docs say instead: a long random
  `PB_ADMIN_PASSWORD`, PocketBase rate limits for the `@guest` audience (never a rule for "all",
  which would throttle the API's own traffic), and optionally a reverse-proxy block on `/_/` and
  `/api/collections/_superusers/`.
- **Protected files** (`files.file`): a user may get a file token (`POST /api/files/token`), but
  the `files` collection's rules are `null`, so it opens nothing.
- **Realtime:** `POST /api/realtime` with a user token delivers only the events its list/view rules
  allow, `_prior`/`_unstamped` included (checked). An open realtime stream keeps delivering
  after its token expires (found in review); only sign-out-everywhere, disabling and demotion end
  it, so apps close and re-subscribe with each new token.

## 9. Deployment

1. Deploy as usual: nothing changes while `PB_DIRECT_URL` is unset.
2. To turn it on: give the `pocketbase` service a public domain (`docs/KLORA_COOLIFY.md`, "Viewing
   the database", option B), set `PB_DIRECT_URL=https://<that domain>` on the `api` service,
   redeploy. The log says `pocketbase: direct access is on: API rules set on 19 collections`.
3. To turn it off: unset it, redeploy (`… rules cleared on 19 collections`). Tokens already handed
   out open nothing from then on.

## 10. Testing

- **`api/test/pb-rules.test.js`** (pure): every name of `COLLECTIONS` is in the table and nothing
  else is; write rules `null` everywhere; the six closed collections all-`null`; owner collections
  contain `ME`, `user != ""` and `user = @request.auth.id`; `workout_settings` excludes both notes,
  and those are the names `forClient` strips (read from `server.js`); `staffIdsOf` drops bad ids,
  sorts and dedupes; the exact `workouts` rule string (the form checked on the binary); every
  column a rule names exists in that collection's schema (`schemaOf` / `usersSchema`); an unknown
  collection gets all-`null`.
- **`api/test/fake-pocketbase.test.js`:** the fake learns `POST /api/collections/<c>/impersonate/<id>`
  (superuser only, 404 for a missing record, records the duration) and keeps a PATCHed `tokenKey`
  (`pb.tokenKeyOf`).
- **`api/test/storage-direct.test.js`** (against the fake): off = all-`null` rules and no
  collection PATCH on a second start; on = the table's rules and hidden `raw`/`data`, no PATCH on
  a second start, one per changed collection when `staffIds` change; a hand-set rule reset (on and
  off); off after on clears and unhides; `tokenKey` sent on an `sv` change only, never when off;
  `directToken` (duration 3600, waits for the user's row, busy when PocketBase is down);
  `openStorage` env parsing.
- **`api/test/server-pocketbase-direct.test.js`:** `server.js` on the fake: route absent when off;
  401 without a session; a client and a staff member get `{ url, token, expires }`; 429 after 60;
  503 busy when PocketBase is down; "sign out everywhere" rotates `tokenKey`.
- **End to end against the real PocketBase v0.40.6:** this release on a fresh PocketBase with a
  staff member, an `ADMIN_UIDS` staff member, two clients (one disabled later), workouts pushed
  through `PUT /api/data` (with `_prior` produced by a non-stamping push), a booking, a message, a
  note: each token sees exactly the rows of section 2's table, writes are 403, realtime delivers
  only own events, "sign out everywhere" and disabling end the token, a restart sends no rule
  PATCH, and a restart with `PB_DIRECT_URL` unset leaves every rule `null` and `/api/data` answers
  unchanged.

## 11. Decisions and their cost if wrong

| # | Decision | Why | Cost if wrong |
|---|---|---|---|
| 1 | Read-only direct access; all write rules `null` | direct writes would bypass the sync's stamps and leave the API's cache stale (section 5) | apps keep writing through the API, as today; opening writes later needs realtime cache invalidation first |
| 2 | Opt-in by `PB_DIRECT_URL` alone; off = all-`null`, no route | one switch that also tells apps where to go; off must equal today | a second variable later if the URL and the switch must differ |
| 3 | Apps trade their API session for an impersonate token (1 h, not refreshable) | PocketBase sign-in stays closed; the API keeps every sign-in rule (rate limits, staff-only web, `needsEmail`, Google) | one extra call an hour per app; up to 1 h of access after an event section 4 does not cover |
| 4 | `sv` change rotates `tokenKey` | "sign out everywhere" must mean PocketBase too | a missed rotation leaves a token alive ≤ 1 h |
| 5 | Staff = `admin` column or `ADMIN_UIDS` literals in the rule | PocketBase cannot read the env; `ADMIN_UIDS` staff have `admin` false | a changed `ADMIN_UIDS` takes effect at the next start, as in the API |
| 6 | Every non-staff profile is every staff member's client | that is the API's model; no link table exists | if per-coach client lists come, the rules need a relation to join on |
| 7 | `_prior`/`_unstamped` hidden from everyone but superusers | `forClient`; no staff route shows them | none known |
| 8 | Trainer notes staff-only; programs staff-only; open slots to all clients | mirrors the API's views | a client sees past/far-ahead open slots (no personal data) |
| 9 | `users.raw`/`data`/`googleId` hidden while on | they carry session and invite bookkeeping | apps read name/admin/email from the columns only |
| 10 | Rules reset at every start, also off | "off" must be provably off | a hand-set rule is lost at restart |
| 11 | Rules built from one pure table naming every collection | a new collection forces a decision (test) | none |
| 12 | No nginx proxy for PocketBase; it gets its own domain | Coolify already does that (#2 docs, option B) | the PocketBase dashboard login is public while on: strong password, MFA |
| 13 | Flutter/web/MCP not switched | YAGNI; the capability is what was asked | each switch is its own small change later |

## Appendix: PocketBase facts (checked on v0.40.6, 2026-12-14)

Checked with throwaway scripts against the binary (`scratchpad/direct-facts.mjs`,
`direct-facts2.mjs`, port 18299; 8097 is taken on this machine), on a fresh `pb_data`, with
`--automigrate=false`.

- Rules as written in section 2 are accepted (200) on a base collection with a `user` relation and
  on the auth `users` collection; a rule naming a missing field is 400 `validation_invalid_rule`.
  Rules read back exactly as sent.
- `POST /api/collections/users/impersonate/<id>` as superuser with `authRule: null`: 200
  `{ record, token }`; the record omits hidden fields. Token claims
  `{ collectionId, exp, id, refreshable: false, type: "auth" }`, `exp` = now + `duration` (3600 →
  3600 s). Without `duration`: 432000 s. With a user token instead of a superuser's: 403.
- `auth-refresh` with an impersonate token: 403. Guest `auth-with-password`: 403. `request-otp`:
  403 (OTP off). `auth-methods`: 200 (public). `request-password-reset` and `request-verification`
  as guest: 204 (with SMTP off). `request-email-change` with a user token: 400, e-mail unchanged.
  With a user token, `GET /api/collections`, `/api/backups`, `/api/logs`: 403; `POST /api/batch`:
  403 (batch off). `POST /api/files/token` with a user token: 200.
- With `listRule = viewRule = ME && user != "" && (user = @request.auth.id || STAFF)` on
  `workouts`: client A lists only its own row; a staff member (`admin = true`) and an `ADMIN_UIDS`
  literal id list every row except the one with an empty `user`; a guest gets 200 with no items;
  A viewing B's row by id: 404. With `createRule`/`updateRule` `null`, A's create and update: 403.
- `workout_settings` with `… && name != "" && name != "_prior" && name != "_unstamped"`: neither A nor
  staff list those rows, nor a raw-only row (blank `name`).
- `bookings` with `client = "" || client = @request.auth.id || STAFF`: A gets the open slot and its
  own; staff get all three. But a booking of a client PocketBase does not know (`client` blank, id in
  `extra`) also showed to A as open: with `(client = "" && by = "" && bookedAt = "" && extra = null)`
  it does not, and a plain open slot still does (2026-12-15, `scratchpad/i1-probe.mjs`). `extra = ""`
  matches no row: an empty json column filters as `null`. `forms` with `published = true || STAFF`: A gets the published one only.
- `users` with `ME && (id = @request.auth.id || STAFF)` and `raw`/`data` PATCHed to `hidden: true`
  (200): A views itself without `raw`, `data`, `legacyPw`, with `email`; A viewing B: 404; A lists
  1 user, staff list 5; a superuser still gets `raw` and `legacyPw`.
- `@request.auth.*` is live: after a superuser sets `disabled = true`, the same token views nothing
  (its own user 404); after `admin = false`, the former staff token sees only its own rows.
- A superuser `PATCH {tokenKey: <50 chars>}` on a user: 200, and that user's earlier token is from
  then on treated as a guest (list 200, no items). `PATCH {password, passwordConfirm}`: the same. A
  `PATCH {name}` alone: the token keeps working.
- Realtime: `GET /api/realtime` then `POST /api/realtime {clientId, subscriptions: ["workouts",
  "workout_settings"]}` with A's token: 204; of four rows created by the superuser (A's workout,
  B's workout, A's `_prior` setting, A's `lang` setting), A received exactly A's workout and A's
  `lang`.
- A user token reading a collection's schema (`GET /api/collections/workouts`): 401. A `""` rule
  opens the collection to guests (why no rule here is ever `""`).
