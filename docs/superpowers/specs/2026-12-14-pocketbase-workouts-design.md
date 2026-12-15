# Workouts as typed tables behind the existing sync (sub-project #3 of 4)

Date: 2026-12-14. Status: implemented on branch klora/pocketbase-workouts (2026-12-15), including the end-to-end run against the real PocketBase binary (section 8).

The four sub-projects that make Klora's database PocketBase-native:

1. Sign-in on PocketBase (done, `2026-12-14-pocketbase-auth-design.md`).
2. Server records as typed tables (done, `2026-12-14-pocketbase-records-design.md`).
3. **Workouts as typed tables behind the existing sync (this spec).**
4. Optional direct access from the apps, with PocketBase API rules.

## Decisions already made

- **The Node API stays the only front door.** `GET /api/data`, `GET /api/data/rev` and
  `PUT /api/data` keep their paths and their JSON, byte for byte, for the web app and the Flutter
  app. `server.js`, `sync-stamps.js`, the web app, the Flutter app and the MCP server are not
  changed. This is a change of storage only, inside `createPocketBaseStorage` and `records.js`.
- **`STORAGE=json` is untouched.** `state-<uid>.json` files keep their shape.
- **#2's machinery is reused, not copied:** the column codec (`encodeItem`/`decodeItem`, `extra`,
  `~absent`, `~whole`), `splitDoc`/`joinDoc`, `positions`, the write queue with its user-relation
  ordering and relation retry, `convertColl`'s rename/copy/read back/compare/delete, and the
  pre-conversion backup.
- **Production converts itself at start-up**, as #1 and #2 did: re-runnable, a backup first,
  copied, read back and compared, and only then is the old collection deleted.
- No new dependencies. Nobody edits `data/`, `media/`, `pb_data/` or `.env` by hand for this.

## 0. Where the workout state lives today

One document per user, `state-<uid>.json`. In PocketBase mode it is one row of `workout_state`
(`key` = uid, `raw` = the document's text, `data` = the same as json for browsing). Every reader
goes through `STORE.read(stateKey(uid))`: `GET /api/data`, `PUT /api/data`, the reminder and nudge
ticks, the admin routes and export, the trainer's client view, the AI coach, media GC
(`MEDIA.noteState`). The only writer is `PUT /api/data` (and the admin delete, which removes it).

The document (frontend `useStore.js` `DEF`, Flutter `app/lib/data/defaults.dart`) is about sixty
top-level properties:

- growing lists of records: `workouts` (each with its `entries`, each with its `sets`, and its
  `prs`), `routines`, `customEx`, `bodyweight`, `measurements`; small lists: `gymCards`,
  `equipProfiles`, `customMeasurements`, `favEx` (strings);
- settings (`unit`, `restSec`, `lang`, `reminder`, `wc`, …) and per-exercise or per-day maps
  (`exWeights`, `exNotes`, `barWeights`, `dayNotes`, `plates`, `loadKind`, `dbLoad`, `dumbbells`,
  `week`, `dayPlan`, …);
- the sync's own bookkeeping, written by `sync-stamps.js` and `server.js`: `_rev`, `_wid`,
  `_wids`, `_ts`, `deleted`, `edited`, `resetAt`, `resetIds`, `undone`, and the server-only notes
  `_prior` and `_unstamped` (never sent to a client, `forClient`). Per entry: `_ts`, `_f`, `_u`.

A 2–3 MB document is normal for a long-time user; `PUT /api/data` caps the request at 5 MB
(`MAX_BODY`). Today every PUT rewrites the whole row, even when one set was logged.

### What the sync needs from storage: the exact text

`sync-stamps.js` compares values with `JSON.stringify(x) === JSON.stringify(y)` (`same`,
`sameEntry`, `notePrior`'s `valueHash`, `fingerprint`, `content`). Key order is part of the
comparison. `cur` comes from storage, `next` from the client, and both clients echo the order
they read (the web app's objects and the Flutter app's `LinkedHashMap`s keep it). If storage
handed `cur` back with its keys in another order (PocketBase sorts the keys of a json field at
every depth, appendix of #2), every nested object would look changed:

- `notePrior` would record a "previous value" for fields nobody touched, and its hashes would no
  longer match what the client sends, so `wasBefore` answers wrong;
- for a writer that does not stamp (an older app, an API planner), `stampUnstamped` would stamp
  untouched settings and entry fields with the server's time and could put back values it
  should not.

So the hard requirement of this sub-project: **`read()` returns exactly the text that was
written, also after a restart.** #2's guarantee ("deep-equal, keys order aside") is not enough
here. Every test of this spec compares strings.

## 1. What becomes typed

Seven collections. All have #2's common columns (`key`, `pos`, `extra`, `created`, `updated`)
plus a `raw` text column (section 2), and a `user` relation to `users` (`cascadeDelete: true`,
optional, from the document's owner, as #2's coaching rows), indexed.

| Collection | One row per | Row key | From |
|---|---|---|---|
| `workout_state` | user (the document's meta, section 3) | `<uid>` | `_rev`, `_wid`, `_wids`, `_ts`, the order of the top-level keys |
| `workouts` | logged workout | `<uid>/<id>` | `workouts[]` |
| `routines` | routine | `<uid>/<id>` | `routines[]` |
| `custom_exercises` | user-defined exercise | `<uid>/<id>` | `customEx[]` |
| `bodyweight` | weigh-in | `<uid>/<d>` | `bodyweight[]` |
| `measurements` | body-measurement check-in | `<uid>/<d>` | `measurements[]` |
| `workout_settings` | other top-level property | `<uid>/<name>` | everything else |

### Columns

Types and notation as in #2 section 1. The columns are for people (the dashboard), for queries
and for #4's API rules; the codec keeps anything they cannot hold in `extra`, so the choice of
columns never loses data. All entry stamps not listed (`_f`, `_u`) ride in `extra`.

- **`workout_state`**: `user` relation (owner); `rev` number ← `_rev` → absent; `wid` text max 100
  ← `_wid` → absent; `wids` json ← `_wids` → absent; `ts` date ms ← `_ts` → absent; `keys` json ←
  `~keys`; `lists` json ← `~lists`.
- **`workouts`**: `user`; `ref` ← `id`; `d` text max 20; `start` date ms; `end` date ms → absent;
  `name` text max 500 → absent; `routineId` text max 100 → null; `routineIds` json → absent; `bw`
  number → null; `vol` number → absent; `entries` json (the exercises and their sets); `prs` json →
  absent; `note` text max 5000 → absent; `ts` date ms ← `_ts` → absent. Indexes: `user`, `start`.
- **`routines`**: `user`; `ref`; `name` text max 500; `emoji` text max 50 → absent; `ex` json;
  `note` text max 5000 → absent; `ts` date ms ← `_ts` → absent.
- **`custom_exercises`**: `user`; `ref`; `n` text max 500; `eq` text max 100 → absent; `tg` text
  max 200 → absent; `ts` date ms ← `_ts` → absent.
- **`bodyweight`**: `user`; `d` text max 20; `w` number; `t` date ms → absent.
- **`measurements`**: `user`; `d` text max 20; `t` date ms → absent; `other` json → absent. (The
  per-field values ride in `extra`; #4 can promote them to number columns with no conversion: a
  new column is filled at the next write of each row, and `extra` wins on read until then.)
- **`workout_settings`**: `user`; `name` text max 200; `value` json. A string value (`unit: "kg"`)
  goes to `extra`, as #2's codec does for any string given to a json column.

API rules stay `null` (superuser only). #4 adds rules; the `user` relations are what they test.
#4 must keep the server's notes `_prior` and `_unstamped` (`workout_settings` rows of those
names) away from apps, as `forClient` does today.

### Not typed, on purpose

- **Sets are not rows.** They stay inside their workout's `entries` json. A set has no id (the
  sync pairs them by position, `sync-stamps.js pairItems`), so a set row's key would be
  positional and every set removed from the middle would rewrite the rest; a user with 1,000
  workouts would hold ~25,000 set rows, each written one request at a time at conversion (the
  batch API is off). A workout row already holds its sets typed as json, which PocketBase can
  filter on.
- **PRs are not rows**: they are each workout's `prs` (a json column).
- `gymCards`, `equipProfiles`, `customMeasurements`, `favEx`, `exWeights`, `dayNotes` and the
  other maps are one `workout_settings` row each: small, or changed as a whole.
- `photo_albums` stays a document (its entries point at blobs; out of scope, as in #2).

## 2. Exactness: a `raw` column per row

Every row of the seven collections has a `raw` text column (max 16 MB) holding
`JSON.stringify(item)`: the record exactly as the API wrote it. The typed columns and `extra` are
filled from the same item by #2's codec, as for any typed collection.

On load, `decodeExact(coll, row)` decodes the columns (`decodeItem`) and parses `raw`:

- `raw` parses and deep-equals the decoded columns, keys order aside (`same`): the row is as the
  API wrote it; **the parsed `raw` is the item** (exact key order at every depth).
- otherwise (someone changed a column in the dashboard, or a later app wrote the row without
  `raw`, #4): **the columns win**. The item is the decoded columns, the row is logged
  (`pocketbase: <coll>/<key> was changed outside the API; its columns are used`),
  and no sig is kept for it, so the API's next write of that document rewrites the row (`raw`
  included). The log names the first 20 such rows, then gives the count.

So the columns stay the truth, as #2 promised for every typed collection, and `raw` only adds the
order.

The document's own top-level key order is in its `workout_state` row (`~keys`, section 3). With
both, `joinDoc` rebuilds an object whose `JSON.stringify` is the stored text, character for
character.

**Decision: `raw` per row, not a record of key order.** Alternatives were (a) #2's codec alone
(order lost; breaks the sync, section 0) and (b) a key-order skeleton in `extra`: json columns
come back sorted at every depth, so the skeleton would have to describe every nested object of
every workout; easy to get subtly wrong, and wrong means silent sync drift.
*Cost if wrong:* each row is stored twice (text and columns), which is what `workout_state`
already does today (`raw` and `data`), so no growth over today. If PocketBase ever alters a column
value the codec believes it keeps (a fact neither the fake nor the binary showed), that row
switches to its columns' key order: one round of spurious stamps for that one entry, no data lost.
The end-to-end run asserts that no row is reported "changed outside the API".

## 3. Splitting the document

`records.js` gets a third kind of shape, `state`, for `state-<uid>.json` (`shapeOf` returns
`{ shape: 'state', owner: uid }`). It is **exact**: `JSON.stringify(joinDoc(splitDoc(d)))` equals
`JSON.stringify(d)` for any JSON value `d`.

```
splitDoc('state', doc, uid) -> { meta, rows }
meta = { _rev?, _wid?, _wids?, _ts?, '~keys': [every top-level key, in order], '~lists': [list props split into rows] }
rows:
  workouts / routines / customEx      -> one row each in workouts / routines / custom_exercises
  bodyweight / measurements           -> one row each, keyed by the entry's `d`
  any other top-level property name   -> one workout_settings row, item { name, value }
```

- A list property is split only when it is an array of plain objects (as in #2). Otherwise (a
  `null` workouts from an old file, a bodyweight list holding numbers) it is a `workout_settings`
  row like any other property, and not named in `~lists`.
- `_rev`, `_wid`, `_wids`, `_ts` stay in the meta: they change on every PUT and the meta row is
  written on every PUT anyway.
- A document that is not a plain object is kept whole: `meta = { '~whole': doc }`, no rows.
- **Row keys:** `<uid>/` + the item's `id` (a string, or a finite number as its decimal string)
  for workouts, routines and custom exercises; `<uid>/` + `d` for bodyweight and measurements;
  without one, `h-<sha256>` of the item (as #2). A key already used in the same list gets `~2`,
  `~3`, …; `ref`/`d` keep the real value, so duplicates read back as they were. A settings row is
  `<uid>/<name>` (`h-<sha256 of name>` if over the key cap). #2's `rowKeys` gains an `{ idProp,
  numeric }` option; the coaching record's keys are unchanged.
- **`joinDoc('state', meta, rows)`:** for each name in `~keys`, in order: if named in `~lists`, the
  rows of that list's collection (pos order); else if it is one of the four meta fields and the
  meta has it, that; else the `workout_settings` row of that name; a name with none of these is
  skipped. Settings rows whose name is not in `~keys` follow, in key order. (The last two only
  happen after a write was cut off part-way, section 5.)
- Positions: per list, `positions` exactly as #2 (one new workout among 2,000 writes one row).
  Settings rows have `pos` 0: their order is `~keys`.

**Decision: every non-list property is its own row** (instead of one meta row holding them all).
`_prior` alone can reach hundreds of kB and `deleted`/`edited` grow to thousands of stamps; in one
row they would be rewritten on every PUT, and the web app pushes on nearly every tap.
*Cost if wrong:* about sixty small rows per user instead of one; a little more to list at start-up.

## 4. In `storage.js`

Interface and in-memory cache unchanged: `docs` holds every state document's text; `read`,
`version`, `keys`, `folders` answer from it. `workout_state` leaves `DOCS` (the blob list keeps
only `photo_albums`) and becomes one of `RECORD_COLLECTIONS`; `COLLECTIONS` lists it once.

- **Write** (`PUT /api/data` → `STORE.write('state-<uid>.json', text)`): #2's `writeShaped`,
  generalised: parse, `splitDoc`, per list `positions`, upsert each row, delete the document's rows
  that are gone, then **the meta row last**. `docs` keeps the text the server wrote.
- **Only what changed is written.** The signature compare of #2 already sends nothing for an
  unchanged row. New here, for CPU: a per-row cache of the item's text (`rawAt: rk → string`); an
  item whose `JSON.stringify` and `pos` equal the cached ones, with a sig on record and nothing
  queued, is skipped before it is encoded. A PUT that logs one workout on a 2,000-workout profile
  then encodes one workout, the changed settings rows and the meta row, and writes those:
  typically 3–5 rows instead of one 2–3 MB row.
- **Meta last.** All seven collections have a `user` relation, so #2's queue rule (a row pointing
  at a user goes to the back each time it is queued) puts each document's rows in the order they
  were queued: rows, deletions, then the meta row with the new `_rev`. A restart therefore never
  sees a revision whose rows have not landed.
- **Remove** (admin deletes the account): every row of the document, then the meta row. Then the
  server saves `db.json`, which deletes the user; the cascade catches anything left.
- **Load:** list the seven collections; `decodeExact` each row; group by the `<uid>` before the
  first `/` (the meta row's key is the uid); `joinDoc`; `docs.set('state-<uid>.json', JSON.stringify(doc))`.
  A user with rows but no meta row (a write cut off before its meta landed, the very first write)
  joins with an empty meta: its lists come back from the rows in pos order, its settings in key
  order. `ids`, `sigs`, `posOf`, `docRows`, `rawAt` are filled per row.
- **The 5 MB cap** stays where it is: on the request (`MAX_BODY`). No row comes near it now (the
  largest is a single settings value such as `_prior`, or one workout); the `raw` and json columns
  keep #2's 16 MB cap, so a document that grew past 5 MB through the server's own notes is still
  stored.

## 5. Errors and edge cases

- **A write cut off part-way** (the process killed before `idle()`): the client was not told
  "saved" and pushes again over the same `baseRev`, which the meta row still holds. The rows that
  did land are part of the document the server reads at restart; `stampPut` merges the client's
  copy over it, and the write converges. The same as #2's documents.
- **A refused row** (400) is dropped and counted as in #2. The codec makes that unreachable for
  data the API writes, with one case handled on purpose: a lone UTF-16 surrogate (a name cut
  mid-emoji by `.slice` or Dart's `substring`), which PocketBase refuses anywhere in a request.
  An id or setting name holding one is hashed for the row key; a row whose item holds one keeps its
  columns blank, `extra` is `{ "~raw": true }`, and `decodeExact` reads the item from `raw`
  (`JSON.stringify` writes the surrogate as `\udXXX`, which PocketBase accepts). Such a row is not
  browsable by column; it reads back exact. (Review A, I-1.) A relation to a user PocketBase lacks is retried without it (#2).
- **PocketBase down:** writes queue in order, as today.
- **A hand edit** in the dashboard with the API stopped: the columns win (section 2). A hand-made
  row with a key the API would not make (no `<uid>/` prefix) is logged and left out, as in #2.
- **"Reset everything"** or an account delete removes every row of a profile one request at a time
  (PocketBase has no delete-by-filter, and the batch API is off): a profile with 2,000 workouts
  takes some seconds. Rare; accepted.
- **The MCP server** reads `state-<uid>.json` from `DATA_DIR` and never read PocketBase (since #1
  moved state there). Unchanged: it keeps working for `STORAGE=json`. For a Klora instance,
  `api/scripts/storage-copy.mjs --out <folder>` writes the files it reads, and `OPENGYM_DATA` can
  point at that folder. #4's direct access is the lasting answer. *Cost if wrong:* an operator who
  wants live MCP on PocketBase waits for #4, as today.

## 6. Converting production at start-up

After `users` is ensured and #2's `convertRecords()` has run, and before anything is loaded,
`convertWorkouts()` runs. It does nothing when `workout_state` is already typed and no
`workout_state_pre_workouts` exists.

0. **Backup, once.** If there is anything to convert and no backup named `pre_workouts_*.zip`
   exists, `POST /api/backups {name: "pre_workouts_<yyyymmdd_hhmmss>.zip"}` (#2's `backupOnce`, with
   the prefix as a parameter). A failed backup is a warning; nothing is deleted before it is
   verified.
1. **Rename** the blob-shaped `workout_state` to `workout_state_pre_workouts` (`PATCH {name}`).
2. **Create** the seven typed collections.
3. **Copy:** each source row (`raw`, else `data`) is one user's document. Its text is first made
   canonical (`JSON.stringify(JSON.parse(raw))`: whitespace from a hand-edited file does not count,
   the server parses it anyway). Split; upsert each row by key, the user's meta row last; delete
   rows with that user's prefix that are not in the split. A row whose stored columns, `raw` and
   `pos` already equal what would be sent is skipped, so a restart after a partial copy sends only
   what is missing. Logs progress every 1,000 rows: `pocketbase: workout_state: N of M rows copied`.
4. **Read back** every row of the seven collections, `decodeExact`, group, `joinDoc`, and compare
   **`JSON.stringify(joined)` with the canonical source text, as strings**. Every user.
5. Only when every user matches, **delete** `workout_state_pre_workouts`. Log
   `pocketbase: workout_state is now typed (U profiles, N rows)`.

Every step can be re-run: the source is never changed, a rename already done is skipped, a copy is
resumed, a match deletes the source.

**Stops** (the start fails with a clear `pocketbase:` line, nothing deleted): a transient error
(restart to resume); a row PocketBase refuses (names `<coll>/<key>`); a read-back mismatch (names
the user and the first differing row); a source that is not valid JSON (names the user: the API
never writes one, a person must look); a `workout_state_pre_workouts` that is not blob-shaped, or
a typed name taken by a foreign collection (as #2).

*Decision: all-or-nothing, like #2,* rather than deleting each user's source row once verified.
*Cost if wrong:* a large instance's first start copies every row one request at a time (thousands
of requests per long-time user; minutes on a big instance), and a restart in the middle re-reads
but does not re-send. The progress lines show it is moving. A Coolify health check that restarts
the container during it only delays it.

`migrateFiles` (a first move from `DATA_DIR` into an empty PocketBase) needs no change: it writes
through `store.write`, which splits, and checks through `store.read`, which joins.

**Going back fails safe.** The typed `workout_state` has `extra` and no `data`, so #2's release
does not recognise it as its own and refuses to start (`a collection named workout_state already
exists and is not one of ours`) instead of serving every profile as empty.

## 7. Deployment

1. Deploy. On first start the log says `made backup pre_workouts_…`, the progress lines, then
   `workout_state is now typed (…)`.
2. Sessions, revisions and every answer of `/api/data` are unchanged; devices do not re-sync.
3. Rollback: restore `pre_workouts_*.zip` (Settings → Backups → Restore), deploy #2's release.
   Workouts saved since the conversion are lost with the restore unless a device pushes them
   again (it will, if it still holds them and its push is accepted).

## 8. Testing

- **`api/test/records.test.js`** (pure): the seven collection definitions and schemas; `raw` in
  the schema of exactly these seven; `decodeExact` (raw wins when it agrees, columns win when they
  do not, no raw); `rowKeys` with `idProp`/`numeric`; for the `state` shape,
  `JSON.stringify(joinDoc(splitDoc(d)))` === `JSON.stringify(d)` for `sampleState()`, a document
  after `stampPut` (with `_prior`, `_unstamped`, `deleted`, `edited`), an empty one, non-objects,
  lists that are not splittable, duplicate and missing ids, numeric ids, integer-like keys
  (`week`), `__proto__` keys, and a half-written set of rows (no meta; stray rows).
- **`api/test/storage-workouts.test.js`** (new, against the fake):
  - a state document round-trips through PocketBase and a restart, **as the same string**;
  - its rows are typed (`workouts.start` a date, `bodyweight.w` a number, `user` set);
  - one workout added among 300, one bodyweight edited, one setting changed: exactly those rows
    plus the meta row are written; an unchanged rewrite after a restart sends nothing;
  - the meta row is the last record write of each document write;
  - a column changed in the fake behind the API's back: columns win, logged, row rewritten next
    time;
  - remove deletes every row; a user deleted cascades;
  - conversion: happy path (byte-identical), restart after each step (fault on the final
    collection delete; fault part-way through the copy), mismatch (`tamper`) leaves the source,
    invalid JSON stops naming the user, the backup is made once and a failed one does not stop it,
    a foreign `workout_state_pre_workouts` stops the start.
  - The existing `storage.test.js` cases that look at `row(pb, 'workout_state', …).data` are
    updated to the typed rows; their string comparisons stay.
- **`api/test/server-pocketbase-workouts.test.js`** (new): `server.js` on `STORAGE=json` and on
  the fake, the same clock (`fake-clock.mjs`) on both, the same sync script on both: a stamped app
  push, two pushes from an app that does not stamp (the second over the revision the first was
  told: the `_unstamped`/`_prior` path), a stale push (409 with the document), a reset. The
  PocketBase server is restarted between steps. Every answer is compared as text (write ids
  mapped to placeholders: they are random), and at the end the stored texts are compared as
  strings.
- **End to end against the real PocketBase v0.40.6:** #2's release fills a fresh PocketBase from a
  production-shaped `DATA_DIR` (a long-time profile with 2,000 workouts, built with the real
  sync); this release starts on it (backup, conversion, timings printed); `/api/data` answers and
  the stored texts equal `STORAGE=json` on the same files, as strings; zero "changed outside the
  API" lines; a push of one workout writes a handful of rows; restart; #2's release refuses the
  converted database.

## 9. Decisions and their cost if wrong

| # | Decision | Why | Cost if wrong |
|---|---|---|---|
| 1 | Storage-only change; `/api/data` JSON, `server.js`, `sync-stamps.js`, both apps untouched | the sync rules are subtle and tested; nothing to re-verify on devices | none for clients; #4 adds the direct path later |
| 2 | Read-back is the same **text**, not merely deep-equal | `sync-stamps.js` compares `JSON.stringify` output (section 0) | if relaxed, silent sync drift: spurious stamps and `_prior` notes, older apps' edits put back |
| 3 | A `raw` text column per row; the columns win when they disagree | exact order at every depth with the least code; keeps #2's "columns are the truth" for hand edits and #4 | ~2× storage per row (equal to today's `raw`+`data`); a column PocketBase alters unexpectedly costs one round of spurious stamps for that entry (e2e asserts none) |
| 4 | Lists as rows: workouts, routines, custom exercises, weigh-ins, measurements | they grow without bound and change one entry at a time | a list left out stays one settings row, rewritten whole when it changes; adding it later is the same conversion again |
| 5 | Sets and PRs stay inside the workout (`entries`, `prs` json) | sets have no ids (positional keys, rewrites); ~25× the rows; one request each at conversion | a sets table later is another start-up conversion with this same machinery; until then set-level queries use json filters |
| 6 | Every other top-level property is its own `workout_settings` row; `_rev`/`_wid`/`_wids`/`_ts` in the meta row | a PUT writes the meta row plus what changed, not `_prior`/`deleted`/`edited` every time | ~60 small rows per user; slightly longer load |
| 7 | Meta row queued last | a restart never sees a revision whose rows have not landed | if the order broke, a cut-off write could show a new `_rev` over old rows: the client's retry would 409 and merge (no loss, one extra round trip) |
| 8 | Fast path: unchanged item text and pos are skipped before encoding | a 2,000-workout PUT must not re-encode 2,000 rows on the event loop | without it, CPU per PUT like today's whole-document signature; correctness unaffected |
| 9 | Row keys `<uid>/<id>`, `<uid>/<d>`, `<uid>/<name>`, `<uid>`; numeric ids as strings | stable keys, so an edit is one PATCH | an id that changes is a delete plus a create (two writes) |
| 10 | `user` relation on every row, cascading, optional; unknown users go to `extra` (#2) | #4's rules test it; a deleted account takes its rows | none known: the API removes the state before the user anyway |
| 11 | API rules stay `null`; `_prior`/`_unstamped` rows flagged for #4 | #4's job | #4 must hide those two rows from apps |
| 12 | Reuse the name `workout_state` (typed), old one renamed `workout_state_pre_workouts` | #2's release then refuses to start on a converted database | none; going back is a backup restore |
| 13 | Conversion all-or-nothing, skip-unchanged on resume, compare as strings, `pre_workouts_*.zip` first | same safety as #2, cheaper resume, the stronger check this data needs | a big instance's first start takes minutes (no batch API); one bad source row blocks the start until fixed |
| 14 | A source that is not JSON stops the start | the API never writes one; a person must look | one hand-broken profile blocks every user until fixed in the dashboard (the message names it) |
| 15 | MCP unchanged (files only); `storage-copy.mjs` export for PocketBase instances | MCP never read PocketBase; #4 is the real fix | Klora operators wanting live MCP wait for #4 |
| 16 | `photo_albums` stays a document | its entries point at blobs; separate move | another small conversion later |
| 17 | Reset and account delete remove rows one request each | PocketBase has no delete-by-filter; batch API off | a reset of a large profile takes seconds |
| 18 | 5 MB cap stays on the request; row caps stay 16 MB | no row approaches 5 MB once split | none |

## Appendix: facts this design leans on

From #2's appendix (checked on v0.40.6): json fields come back with keys sorted at every depth
(why `raw`); a string sent to a json field is parsed as JSON (why string values go to `extra`);
a text field without `max` is capped at 5000 (every text column sets its own); the batch API is
off by default (why rows are written one at a time); backups by name; renaming a collection with
relation fields works; an optional cascading relation deletes the row with its user.

Checked on v0.40.6 in the end-to-end task (2026-12-15, Windows, Node 24):
- a `text` field with `max: 16777216` takes a 5 MB value: a 5,242,907-character `raw` was
  created and read back identical. The largest value in the run was the long profile's old
  blob (2,291,031 bytes, stored by #2's release and read whole by the conversion); split, each
  of its rows is a small fraction of that.
- listing 50,000 rows at 500 a page with `sort=pos,key` does **not** stay within a few seconds:
  on 49,665 rows (21 profiles of 2,000 workouts, 118 MB of rows) the workouts table alone took
  60 s, because PocketBase sorts the whole table again for every page. Listing by `id` (the
  primary key) took 4 s, so `rowsOf` now lists by id and orders the rows itself (`pos`, then
  `key` as UTF-8 bytes). Start-up on those 49,665 rows: 74 s before, 17.6 s after, 10.5 s after
  `same` stopped building sorted copies of values that are plainly equal; peak RSS about 850 MB.
  The 2,371-row instance of the main run: conversion 36.8 s (peak RSS 285 MB), a restart 1.6 s
  (202 MB). Copying rows one at a time runs at about 16 ms a row (the 49,665-row first start from
  files took 816 s).
