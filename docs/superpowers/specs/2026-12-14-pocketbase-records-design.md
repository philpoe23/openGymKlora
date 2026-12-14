# Server records as typed tables (sub-project #2 of 4)

Date: 2026-12-14. Status: implemented on branch klora/pocketbase-records (2026-12-14), including the end-to-end run against the real PocketBase binary (section 7). Branch: klora/pocketbase-records.

The four sub-projects that make Klora's database PocketBase-native:

1. Sign-in on PocketBase (done, `2026-12-14-pocketbase-auth-design.md`).
2. **Server records as typed tables (this spec).**
3. Workouts as typed tables behind the existing sync.
4. Optional direct access from the apps, with PocketBase API rules.

## Decisions already made

- **The Node API stays the only front door.** Every `/api/...` route keeps its path, its
  permissions and the JSON it answers, for the web staff app and the Flutter app alike. This is a
  change of storage only: `server.js` and the stores in `bookings.js`, `forms.js` and
  `training.js` are not changed.
- **`STORAGE=json` is untouched.** The files under `DATA_DIR` keep their shape. Everything here is
  inside `createPocketBaseStorage` and a new pure module, `api/records.js`.
- **Production converts itself at start-up**, the way `users` did in #1: re-runnable, copied,
  read back and compared, and only then is the old row or collection deleted.
- No new dependencies. Nobody edits `data/`, `media/`, `pb_data/` or `.env` by hand for this.

## 0. Where every server record lives today

`storage.js` (PocketBase mode) keeps each record kind like this:

| Record kind | API key (`STORE.read/write`) | Written by | PocketBase today |
|---|---|---|---|
| Accounts | `db.json` → `users` | server.js | `users`, auth collection (#1) |
| Push subscriptions | `db.json` → `subs` | server.js `/api/push/*`, `sendPush` | `push_subscriptions`: one row per item, `raw`/`data` + `user` text |
| Invites | `db.json` → `invites` | server.js `/api/admin/invites*`, sign-up | `invites`: one row per item, `raw`/`data` + `note` text |
| Other db.json keys (old `creds`, `deviceLinks`, …) | `db.json` | — | `documents` row `db.extra` |
| Bookings (time slots) | `bookings.json` `{slots}` | bookings.js | **one** `documents` row |
| Program library | `programs.json` `{programs}` | training.js | **one** `documents` row |
| Form library | `forms.json` `{forms, seeded}` | forms.js | **one** `documents` row |
| Exercise video links **and how-to steps** | `videos.json` `{videos, howto}` | training.js | **one** `documents` row |
| Coaching record per client: notes, assignments, check-in messages, goals, form answers, onboarding intake, read marks | `training-<uid>.json` | training.js, forms.js, intake.js | `training`: one row per client, the whole record in `raw` |
| Progress photo album | `photos/<uid>/index.json` | photos.js | `photo_albums`, one row per client (+ `files`) |
| Workout state | `state-<uid>.json` | sync | `workout_state` (sub-project #3) |
| Activity log | `audit.log` | server.js | `audit_log`, one row per event, already typed |
| AI coach settings, its per-profile sign-ins, its job records | `coach.json`, `coach-auth-<uid>.json`, `coach/<uid>.json` | coach/ | `documents` |
| Instance keys, media GC marks, move marker | `_keys/*`, `uploads/<uid>/gc.json`, `_klora/migrated.json` | server.js | `documents` |
| Photos and exercise media | blobs | photos.js, media.js | `files` |

The scope line of #1 missed two kinds: the **how-to steps** (they ride in `videos.json`) and the
**coaching record** (`training-<uid>.json`), which holds the most per-client server data of all.
Both are in scope here.

**Out of scope, on purpose:**
- `workout_state` is #3.
- `photo_albums` stays a document. Its entries point at blobs in `files`, and moving them means
  moving the blobs too; it can go with #3, the client's own data.
- `audit_log` is already typed. Its `user` stays text, because an event must outlive the account
  it names.
- The AI coach's files, the instance keys, the GC marks and the move marker stay documents. They
  are configuration, secrets or machine state, not records anyone browses.

## 1. The typed collections

Thirteen collections hold the server records as real columns. A row is one record (one slot,
one program, one message, …), not one document.

### Columns every one of them has

| Field | Type | Notes |
|---|---|---|
| `key` | text, required, max 4000 | The row's name, unique (index `idx_<coll>_rec_key`). Section 2 says how it is made. |
| `ref` | text | The API's own `id` of the record (what the apps see as `id`), where the record has one. |
| `pos` | number | Order inside its list. Floats (section 3). |
| `extra` | json | Anything the columns cannot hold exactly (section 2). Normally `null`. |
| `created`, `updated` | autodate | PocketBase's own. The records' own times are `createdAt`/`updatedAt`. |

Every API rule stays `null`: only a superuser (the API, and a person in the dashboard) reads or
writes. #4 adds rules; the `user` relations below are what those rules will test.

Index names are new (`idx_<coll>_rec_key`, `idx_<coll>_rec_user`): SQLite index names are
global, and a renamed old collection keeps its own (`idx_push_subscriptions_key`) until it is
deleted (#1 hit the same thing).

### Relations to `users`

A relation is used only where the record **belongs** to an account and the API already deletes or
frees it when the account is deleted. A reference that must outlive its account stays text.

| Column | Relation | On user delete (checked on the binary) |
|---|---|---|
| `push_subscriptions.user` | yes, `cascadeDelete: true` | row deleted (the API deletes it first anyway) |
| `bookings.client` | yes, `cascadeDelete: false`, optional | PocketBase empties it (the API frees the slot first anyway) |
| `user` on `training` and the five `training_*`/`form_responses` collections | yes, `cascadeDelete: true` | rows deleted (the API removes the record first anyway) |
| `invites.createdBy`, `invites.usedBy` | **text** | must stay: an emptied `usedBy` would make a used code valid again |
| `programs.owner`, `programs.forClient` | **text** | a program outlives its trainer; a deleted client's draft must not turn into a library program |
| `training_assignments.programId`, `form_responses.formId` | **text** | the program or form may be deleted; the old assignment or answer keeps pointing at it |

All relations are optional (not `required`): PocketBase refuses to delete a user referenced by a
required non-cascading relation, and an optional one lets a record whose account is gone be
stored at all (section 2, "unknown users"). Relation fields need the `users` collection's id, read
at start-up after `users` is ensured.

No relations between the other collections: every cross-record reference above must outlive its
target.

### The collections and their columns

Types: `text`, `number`, `bool`, `json`, `select` (values listed), `date`, `relation`. "ms" means
the record holds epoch milliseconds and the column is a `date`; "iso" means the record holds an
ISO string and the column is a `date`. "→ null/0/absent" says what an empty column reads back as.

**`push_subscriptions`** (db.json `subs`), key = `endpoint`
- `user` relation ← `userId`; `endpoint` text max 4000; `keys` json (`{p256dh, auth}`);
  `deviceId` text max 200 → absent; `createdAt` date iso ← `created` → absent.

**`invites`** (db.json `invites`), key = `code`
- `code` text max 200; `note` text max 1000 → `''` (server.js always writes one, `''` without); `createdBy` text max 100 → absent;
  `createdAt` date iso ← `created` → absent; `usedBy` text max 100 → absent; `usedAt` date iso → absent.
  (`revoked`, found in older data, rides in `extra`.)

**`bookings`** (`bookings.json`, `slots`), key = `ref`
- `ref` ← `id`; `start` date ms; `minutes` number; `kind` select `session|consult`;
  `note` text max 1000; `client` relation → null; `by` select `client|trainer` → null;
  `bookedAt` date ms → null; `createdAt` date ms ← `created` → 0.
- Indexes: `start`, `client`.

**`programs`** (`programs.json`, `programs`), key = `ref`
- `ref` ← `id`; `owner` text max 100; `name` text max 500; `note` text max 5000;
  `forClient` text max 100 → absent; `bundle` json (16 MB cap); `createdAt` date ms ← `created`;
  `updatedAt` date ms ← `updated`.

**`forms`** (`forms.json`, `forms`), key = `ref`
- `ref` ← `id`; `title` text max 500; `description` text max 5000; `fields` json;
  `published`, `repeat`, `onboarding` bool; `builtin` text max 100 → absent;
  `createdAt`, `updatedAt` date ms.

**`exercise_videos`** (`videos.json`, `videos` map), key = exercise id
- `exercise` text max 200 (the map key); `url` text max 2000; `at` date ms → 0.

**`exercise_howtos`** (`videos.json`, `howto` map), key = exercise id
- `exercise` text max 200; `steps` json; `at` date ms → 0.

**`training`** (`training-<uid>.json`, the record's own fields), key = `<uid>`
- `user` relation; `seen` json (`{trainer, client}`); `intake` json → null;
  `onboarded` date ms → 0.

**`training_notes`** (`notes`), key = `<uid>/<ref>`
- `user` relation; `ref` ← `id`; `text` text max 5000; `at` date ms.

**`training_messages`** (`messages`), key = `<uid>/<ref>`
- `user` relation; `ref`; `from` select `client|trainer`; `text` text max 5000; `at` date ms.

**`training_assignments`** (`assignments`), key = `<uid>/<ref>`
- `user` relation; `ref`; `at` date ms; `name` text max 500; `note` text max 5000;
  `routines`, `exercises` number; `programId` text max 100 → absent; `schedule` json → absent;
  `bundle` json; `accepted` date ms → null.

**`training_goals`** (`goals`), key = `<uid>/<ref>`
- `user` relation; `ref`; `by` select `trainer|client`; `kind` select `lift|reps|hold|cardio`;
  `ex` text max 200; `exName` text max 500 → absent; `w`, `r`, `sec`, `km`, `min` number → absent;
  `unit` select `kg|lb` → absent; `due` text max 20 → absent; `note` text max 1000 → absent;
  `at` date ms.

**`form_responses`** (`forms` inside the coaching record), key = `<uid>/<ref>`
- `user` relation; `ref`; `formId` text max 100; `title` text max 500; `fields` json;
  `answers` json; `at` date ms.

The `user`-related collections get a second index on `user`.

Column caps are well above what the API accepts (a note is cut at 2000 characters, a message at
1000), so normal records always fit. PocketBase's default text cap is 5000 when `max` is 0
(checked), so every text column sets its own.

## 2. One codec, and why it cannot lose anything

`api/records.js` is pure (no I/O) and holds, per collection, the column list above as data. It
turns a record into columns and back:

```
encodeItem(coll, item, { userKnown }) -> { columns, extra }
decodeItem(coll, row) -> item
```

**Lossless by construction.** For every column, `encodeItem` checks that decoding the encoded value
gives back exactly the record's value (or its absence). When it does not, the column is left empty
and the property goes to `extra` as it is. So:

- a time that is not a whole millisecond count, or an ISO string that is not exactly
  `toISOString()`'s form, stays in `extra` (PocketBase silently stores an unparseable date as
  empty, checked: the round-trip check is what keeps that from losing data);
- a text longer than its cap, a value not in a select's list, a 0 where the column reads "empty →
  absent", a `null` where it reads "empty → absent": all go to `extra`;
- a string where the column is `json`: PocketBase parses a string given to a json field as JSON
  text (`"true"` comes back as `true`), so a string always goes to `extra` (an object, which keeps it);
- a property the column list doesn't know (an old field, a new field from a later release) goes to
  `extra`.

`decodeItem` puts the columns back in the column-list order (which is the order the API's own
normalizers write), then the `extra` properties over them. Two reserved keys in `extra`:
- `"~absent": [names]` for properties the record did not have although their empty column would
  read back as a value (a `bool` reads `false`);
- `"~whole": value` for a record that is not a plain object, or that has a property named like a
  reserved key: the record is kept whole and the columns stay empty.

The invariant every test leans on: `decodeItem(encodeItem(x))` deep-equals `x` for any JSON value
`x`, keys order aside.

**Unknown users.** A relation column is filled only when `userKnown(id)` is true (the account is in
`db.users`). An id of an account that is gone goes to `extra` instead, and the column stays empty.
If PocketBase still refuses a relation (`validation_missing_rel_records`, the account's own row
did not land), the row is sent once more with that user treated as unknown, and logged. Nothing is
dropped because of a relation.

### Documents are split into rows

`records.js` also knows, per document, which lists become which rows:

```
shapeOf(docKey) -> { shape, owner } | null        // 'bookings.json' -> bookings; 'training-<uid>.json' -> training, owner uid
splitDoc(shape, doc, owner) -> { meta, rows: [{ coll, key, item }] }
joinDoc(shape, meta, rows, owner) -> doc
```

- `bookings.json`: `slots` → `bookings`. `programs.json`: `programs` → `programs`.
  `forms.json`: `forms` → `forms`. `videos.json`: `videos` → `exercise_videos`, `howto` →
  `exercise_howtos` (the map key becomes `exercise` and the row key).
- `training-<uid>.json`: `notes`, `messages`, `assignments`, `goals`, `forms` → the five
  collections; what is left (`seen`, `intake`, `onboarded`, anything else) is the `training` row.
- **meta**: whatever the document holds besides its lists. For the four instance documents it is a
  `documents` row with key `meta:<docKey>` (`meta:forms.json` holds `{seeded: true}`). The `:`
  cannot appear in an API key (`KEY_RE`), so it never clashes with a document. For a coaching
  record it is the `training` row. The meta row is **always** written, even when empty: it is how
  "the document exists" survives a restart (`read` returns `null` only for a document never
  written or removed).
- A list that is not an array of plain objects (or a map whose values are not), and a document
  that is not an object at all, are not split: they stay in the meta row as they are.
- **Row keys:** `ref` for the instance lists, `<uid>/<ref>` for the coaching lists, the exercise id
  for the maps. A record without an id gets `h-<sha256 of its JSON, 32 hex>` (as `db.json` rows do
  today). A key already used earlier in the same list gets `~2`, `~3`, … appended. The `ref`
  column keeps the real id, so duplicates read back as they were.

`joinDoc(splitDoc(d))` deep-equals `d` for any document `d`, keys order aside.

## 3. In `storage.js`

The in-memory cache keeps its shape: `docs` maps every document key to its text, and `read`,
`version`, `keys` and `folders` answer from it exactly as today. Only what happens below a write
changes.

- **Load (start-up):** list every typed collection; decode each row; group the rows by document
  (instance documents: the whole collection; coaching records: the `<uid>/` prefix of the key,
  and the `training` row's key); `joinDoc` each group with its meta; put the text in `docs`.
  `subs` and `invites` rows decode into `dbRows` for `db.json`, as today. `ids`, `sigs` and a new
  `posOf` map are filled per row.
- **Write of a split document** (`write(key, text)` where `shapeOf(key)` matches): parse,
  `splitDoc`, give every row its `pos` (below), `upsertRow` each (unchanged rows send nothing: the
  signature compare already does that), delete the rows that were in the document and are not any
  more, upsert the meta row, store the text in `docs`. `remove(key)` deletes every row and the meta
  row.
- **`db.json`:** `push_subscriptions` and `invites` rows go through `encodeItem`/`decodeItem`
  instead of `raw`/`data`. `users` and `db.extra` are unchanged.
- **Positions:** `pos` is a float. `positions(prevPos, keys)` keeps the old `pos` of every row
  that stays in order (the longest increasing run), and gives new or moved rows values between
  their neighbours (an append is last + 1, a prepend first − 1). So a new message, a new booking
  in the middle of 3000, or a program put at the top writes **one** row, not every row after it.
  When two neighbours are too close (gap under 1e-6) the list is renumbered 0…n−1 once.
- **Queue order:** a row with a `user`/`client` relation is moved to the back of the write queue
  each time it is queued. A user row keeps the place of its first write. So a row always reaches
  PocketBase after the account it points to, also after an outage.
- **Atomicity:** a document write becomes several row writes. They still land in order and are
  retried until they do; the API still holds its answer until `idle()`. A process killed half-way
  can leave a document half-written; each row is a valid record, and the next write of that
  document converges. PocketBase's batch API would make it atomic, but it is off by default
  (`403 Batch requests are not allowed`, checked) and needs a settings change; not in #2.
- **`ours`:** a typed collection is ours when it is `base` and has `key` and `extra`. The old
  blob shape (`key`, `raw`, `data`, no `extra`) is what the conversion looks for.

`COLLECTIONS` (exported) lists: `users`, the thirteen typed collections, `workout_state`,
`photo_albums`, `documents`, `audit_log`, `files`. The old `training` collection name is reused by
the typed one.

## 4. Converting production at start-up

Production's PocketBase holds the old blobs. On the first start of this release, after `users`
is ensured and **before** the cache is loaded, `convertRecords()` runs. It does nothing when there
is nothing to convert, so every later start costs a few `GET`s.

**What counts as "to convert":**
- `push_subscriptions`, `invites` or `training` that is blob-shaped, or a collection named
  `<that>_pre_records`;
- a `documents` row with key `bookings.json`, `programs.json`, `forms.json` or `videos.json`.

**0. Backup, once.** If anything is to convert and PocketBase has no backup named
`pre_records_*.zip`, the API makes one: `POST /api/backups {name: "pre_records_<yyyymmdd_hhmmss>.zip"}`
(synchronous, checked). A failed backup is logged as a warning and the conversion goes on: the
steps below never delete before they have verified. The nightly rotation does not remove it; the
release notes say to delete it once happy.

**A. The three collections whose name stays** (`push_subscriptions`, `invites`, `training`):
1. Rename the blob-shaped collection to `<name>_pre_records` (`PATCH {name}`, as #1).
2. Create the typed collection(s) (for `training`, also the five list collections).
3. Copy: each source row (`raw`, or `data` for a row without `raw`) is encoded as in section 2 and
   upserted by `key`. For `training`, each source row is one coaching record, split into rows;
   rows of that client that are not in the split are deleted (a restart after a partial copy).
4. Read back from PocketBase, decode, join, and compare with the source, with keys sorted
   (`sortKeys`, as `migrateFiles` does). Every item, every list order.
5. Only when all match, delete `<name>_pre_records`.

**B. The four documents** (`bookings.json`, `programs.json`, `forms.json`, `videos.json`):
1. Create the typed collections.
2. Split the `documents` row's record, upsert the rows and the `meta:` row, delete rows in those
   collections that are not in the split.
3. Read back, join, compare with the source as in A4.
4. Only then delete the `documents` row.

Every step can be re-run: the source is never changed until it is deleted, and a restart after any
step resumes (a rename already done is skipped, a copy is upserted again, a match deletes the
source). Users are known to the codec from the `users` rows PocketBase holds.

**Stops** (the start fails with a clear `pocketbase:` log line, nothing deleted):
- a transient error (PocketBase unreachable, 5xx, 429): restart to resume;
- PocketBase refuses a row (400): names the collection and key;
- the read-back does not match: names the collection and key;
- a source document is not valid JSON: names it (the API never writes one; a person must look);
- `<name>_pre_records` exists but is not the old blob shape, or a typed collection's name is taken
  by a collection that is not ours: as today, rename or remove it in the dashboard.

The previous release started on a converted database refuses to start (`push_subscriptions …
is not one of ours`) instead of writing into it: going back fails safe.

`migrateFiles` (the first move from `DATA_DIR` into an empty PocketBase) needs no change: it
writes through `store.write`, which now splits, and its check reads back through `store.read`,
which joins.

## 5. Errors and edge cases

- **A typed write PocketBase refuses** at run time (400): dropped and counted, as today, except the
  relation case of section 2, which is retried once without the relation. The codec makes the
  other 400s (too long, bad select, bad date) unreachable for data the API writes.
- **PocketBase down:** writes queue and land in order when it is back, as today.
- **Account deleted:** the server frees the bookings and removes the coaching record before it
  saves `db.json`, so the queue writes those rows before the user row is deleted. The
  subscriptions go in the same `db.json` write as the user, after it (`DB_PARTS` order): PocketBase's
  cascade deletes them with the user, and the API's own delete then gets a 404, which already
  counts as done (`nullOn404`). Cascade and clearing do the same if a user is deleted in the
  dashboard.
- **Hand edits:** for the typed collections the columns are now the truth. Editing a column in the
  dashboard with the API stopped takes effect at the next start. A value the codec cannot read back
  exactly is fine: it just won't be in the column next time it is saved (`extra` wins on read).
- **`storage-copy.mjs`** keeps working: it reads through `store.read`. Run against a not yet
  converted database it converts it first (it opens the storage), like the API would.

## 6. Deployment

1. Optional (the API makes `pre_records_*.zip` itself): a PocketBase backup from the dashboard.
2. Deploy.
3. On first start the log says, per source, `pocketbase: <name> is now typed (N records)` and
   `pocketbase: <doc> moved into <collections> (N records)`.
4. Sessions, IDs and every API answer are unchanged.
5. Rollback: restore `pre_records_*.zip` (Settings → Backups → Restore) and deploy the previous
   release. The previous release on the converted database refuses to start (section 4).

## 7. Testing

- **`api/test/records.test.js`** (pure):
  - every column type, including the `extra` fall-backs, `~absent` and `~whole`;
  - `decodeItem(encodeItem(x))` for records made by the real helpers (`addSlots`, `book`,
    `saveProgram`, `saveForm`/`seedBuiltins`, `setVideo`, `setHowto`, `addNote`, `addMessage`,
    `addAssignment`, `acceptAssignment`, `setGoal` for every kind, `addResponse`) and for odd ones
    (nulls, zeros, missing fields, extra fields, long text, non-objects);
  - `joinDoc(splitDoc(d))` for each document kind, including duplicate ids, ids missing,
    non-array lists, non-object documents;
  - `positions`: append, prepend, insert, move, delete, renumber.
- **`api/test/fake-pocketbase.test.js`:** the fake learns relation (missing id refused, cascade,
  clearing, required refused), `date` (stored with a space, unparseable → empty), `select`,
  the 5000 default text cap, non-unique indexes, and `POST/GET /api/backups`.
- **`api/test/storage.test.js`:**
  - the typed collections and their indexes are created;
  - each document kind round-trips through PocketBase and a restart, with typed columns filled;
  - a new booking among many, a new message, a program at the top: one row written;
  - an unchanged rewrite after a restart sends nothing;
  - unknown users, the relation retry, queue order after an outage;
  - conversion A and B: happy path, a restart after each step, a mismatch leaves the source, a
    refused row names it, the backup is made once (and a failed one does not stop it);
  - existing tests that wrote arbitrary shapes to `bookings.json`, `forms.json`, `training-*.json`
    keep passing (non-object documents and unknown fields are lossless).
- **`api/test/server-pocketbase-records.test.js`:** `server.js` on the fake and on `STORAGE=json`
  with the same seed answers the same JSON for every route that reads these records; writes through
  the routes survive a restart.
- **End to end against the real PocketBase binary (v0.40.6):**
  1. the previous release's `storage.js` (from `git archive` of the commit before #2) moves a
     production-shaped `DATA_DIR` into a fresh PocketBase: the old blob layout;
  2. this release starts on it: conversion, backup, sources gone;
  3. its answers equal `STORAGE=json` on the same files;
  4. book, message, save a program; restart; still there, rows typed.

## Appendix: PocketBase facts (checked on v0.40.6, 2026-12-14)

Checked with a throwaway script against the binary in the scratchpad (`records-facts.mjs`,
`backup-facts.mjs`, on port 18297: 8097 is taken by Docker on this machine).

- Relation to an auth collection, `maxSelect: 1`: the value is returned as a plain id string.
- Deleting a referenced user: an optional non-cascading relation is emptied (`""`); a cascading
  one deletes the row (then 404); a **required** non-cascading one makes the user delete fail with
  400 "Make sure that the record is not part of a required relation reference."
- Relation to a missing id: 400 `{"user":{"code":"validation_missing_rel_records"}}`.
- `date` field: `2026-12-14T10:00:00.123Z` and `2026-12-14 10:00:00.123Z` are both stored and
  returned as `2026-12-14 10:00:00.123Z`; without milliseconds as `.000Z`; `""` stays `""`;
  **`"yesterday"` is accepted (200) and stored as `""`**; epoch 0 is stored as
  `1970-01-01 00:00:00.000Z`.
- `number` field: 1.5, -3, 1765706400123, 0.30000000000000004 and 1e21 come back exactly. Sorting
  by a float `pos` works (-1, 1.25, 1.5, 2).
- `json` field: object keys come back sorted at every depth; array order kept; an integer above
  2^53 loses precision (as in JavaScript); `null` is kept.
- `text` field with no `max`: capped at 5000 (`validation_max_text_constraint`).
- `select` field: a value not in the list is 400 `validation_invalid_value`; `""` is accepted.
- `POST /api/batch` with default settings: 403 "Batch requests are not allowed."
  (`settings.batch.enabled` false, `maxRequests` 50).
- `POST /api/backups {name}`: 204 after the zip is written (listed right after); the same name
  again 400 `validation_backup_name_exists`; a name with spaces or capitals 400
  `validation_match_invalid` (names are `[a-z0-9_-]+.zip`).
- A filter on a relation column (`user='…'`) works; a collection with a relation field can be
  renamed (200).
