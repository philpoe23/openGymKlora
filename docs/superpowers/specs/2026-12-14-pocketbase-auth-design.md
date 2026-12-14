# Sign-in on PocketBase (sub-project #1 of 4)

Date: 2026-12-14. Status: implemented on branch klora/pocketbase-auth (2026-12-14), including the end-to-end run against the real PocketBase binary (section 7).

The four sub-projects that make Klora's database PocketBase-native:

1. **Sign-in on PocketBase (this spec).** `users` becomes a real PocketBase auth collection,
   passwords live in PocketBase, passkeys go.
2. Server records (invites, push subscriptions, bookings, forms, programs, videos) as typed tables.
3. Workouts as typed tables behind the existing sync.
4. Optional direct access from the apps, with PocketBase API rules.

## Decisions already made

- **The Node API stays the only front door.** The web app and the Flutter app keep calling
  `/api/...`. Only the API talks to PocketBase. Sessions stay the API's own signed cookie and
  Bearer token (`makeSession`, `sv` versioning), so nobody is signed out by the switch.
- **E-mail is the sign-in identity and is required for new accounts.** Google sign-in stays.
  Existing accounts without an e-mail must add one right after their next sign-in.
- **No e-mail confirmation** at sign-up.
- **Passkeys and passkey device links are removed completely.**
- User IDs do not change: each account's current ID (16 characters of `A-Za-z0-9_-`) becomes
  its PocketBase record ID.

**Revision from the chat design:** password-reset e-mails stay with the API's own mailer
(`mail.js`, the `SMTP_*` variables) and its existing reset link (`#/reset?e=…&c=…`). They do not
move to PocketBase's reset templates. Both apps and the reset page already speak this flow.
Using PocketBase's flow would mean a second SMTP setup and a new reset page, for no gain while
the API is the front door. PocketBase's mail settings stay unused in #1.

## 1. The `users` collection

`users` is a PocketBase **auth** collection, managed by `api/storage.js` like the others.

| Field | Type | Notes |
|---|---|---|
| `id` | system text | pattern `^[A-Za-z0-9_-]+$`, min 15, max 32. The API sets it (the user ID). |
| `email` | system email | Not required: accounts made before #1 may have none. PocketBase keeps it unique when it is set. `emailVisibility` stays false. |
| `password` | system password | PocketBase's own hash. An account with no password gets a random 48-byte one that nobody knows, because PocketBase requires one. |
| `verified` | system bool | Unused, left false. |
| `name` | text, max 40 | |
| `admin` | bool | Staff. |
| `disabled` | bool | |
| `googleId` | text | Google `sub`, unique when set. |
| `legacyPw` | text, **hidden** | The old scrypt hash, until it has been moved (section 2). Empty after that. |
| `secrets` | json, **hidden** | The `pwReset` and `pwMail` code hashes. |
| `key`, `pos`, `raw`, `data` | as every storage collection | `key` = user ID. `raw` and `data` hold the rest of the user object (reminder times, time zone, `sv`, invite info and so on), **with every secret removed**. |
| `created`, `updated` | autodate | |

Collection settings:
- password auth is on, with `identityFields: ["email"]` and a minimum length of 8, matching `MIN_LENGTH`;
- OAuth2, OTP and MFA are off;
- every API rule is `null`, so only superusers can read or write; direct access is #4;
- the auth token duration is left at the default, since tokens from PocketBase are never handed to clients.

### Mapping in `storage.js`

In memory, `db.users` keeps its current shape, so most of `server.js` is untouched:

- **Writing** a user row: the hash `user.pw.h` goes to `legacyPw`, `pwReset`/`pwMail` go to
  `secrets`, `email`/`name`/`admin`/`disabled`/`google` go to their columns, and the rest goes to
  `raw`/`data`. `raw` never contains a hash.
- **Reading** at boot puts the same object back together.
- A password held by PocketBase shows in memory as `user.pw = { pb: true, set }`, with no hash.
  `hasPassword(u)` is true for `u.pw.h` **or** `u.pw.pb`.
- **Creating** a row sends the random password with the record. The record's `id` is the user ID,
  so the record and `key` agree.

### Converting a database that already has a base `users` collection

Production has one. PocketBase cannot change a collection's type, so at start-up, when `users` is
a base collection whose fields are ours:

1. Rename it to `users_pre_auth`.
2. Create the auth `users` collection described above.
3. Copy every row: record ID = user ID, secrets split out as above.
4. Read the copy back from a fresh connection and compare with the source.
5. Only after that matches, delete `users_pre_auth`.

A failure at any step stops the start with a clear log line. The rename leaves the source in
place, so a restart picks up at step 2 or 3 and nothing is lost. The steps are idempotent: a
restart after any of them resumes.

The stock auth `users` that a fresh PocketBase ships with is replaced only while it is empty,
as today. A **non-empty** auth `users` that is not ours still stops the start.

The `credentials` and `device_links` collections are deleted at start-up once #1 runs. They hold
only passkey public keys and link hashes.

## 2. Passwords

A small module, `api/passwords.js`, gives `server.js` one interface with two backends.

```
verify(user, rec, pw) -> Promise<boolean>  // rec = user.pw when the check started; throws BusyError
afterSet(user, rec, pw) -> void            // after a new rec was installed, or an old hash checked out
scramble(user) -> void                     // after user.pw was deleted (admin reset, removal)
```

- **`local`** is used in `STORAGE=json` mode and is today's behaviour: scrypt via `password.js`,
  with the hash kept in `user.pw.h`. The existing test suite keeps running on it unchanged.
- **`pocketbase`** is used in `STORAGE=pocketbase` mode:
  - `verify`:
    - if the account still has `user.pw.h` (old hash), check it with scrypt. On success, when the
      account has an e-mail, move the password: `afterSet(user, rec, pw)` while it is at hand.
    - if it has `user.pw.pb`, call `POST /api/collections/users/auth-with-password` with the
      account's e-mail. It is right only if the answer is 200 **and** the record ID is the
      user's ID.
    - A 400 from PocketBase counts as a wrong password. A network error, 5xx or 429 throws
      `BusyError`, which the routes already answer with 503 `busy`.
  - `set`: the routes keep hashing with scrypt and installing a **new** `user.pw = { h, set }`
    synchronously, exactly as today (their `still()` checks compare `user.pw` by identity).
    `afterSet(user, rec, pw)` then moves it in the background:
    - wait for queued row writes (`STORE.idle()`), then PATCH `password`/`passwordConfirm` as
      superuser;
    - if `user.pw` is still `rec`, edit it **in place**: delete `rec.h`, set `rec.pb = true`, and
      save. `legacyPw` empties with that save. In-place is what a rehash already does, so a
      check running alongside is not voided;
    - moves for one account run one after another, so an older password can never land after a
      newer one;
    - an account **without an e-mail** cannot be checked by PocketBase, so it keeps its scrypt
      hash until it adds one.
  - `scramble`: PATCH a fresh random password (queued behind any move), so a password that no
    longer counts cannot open the PocketBase record either.

`setPassword(user, …)` in `server.js` keeps its side effects:
- it bumps `sv`, which signs out other sessions;
- it clears `pwReset`/`pwMail`;
- it drops pairings.

The routes keep their rate limits, lockouts and audit events. Rehashing (`needsRehash`) applies
only to the local backend.

Who signs in with what:
- `POST /api/login/password` takes an e-mail or a profile name. A name is looked up first
  (`loginTarget`, as today), then the account's password is checked through `verify`.
- `POST /api/register/password` now **requires** `email`. A missing one is answered with 400
  `{ code: 'email-required' }`. The new account's password goes straight to PocketBase.
- `POST /api/login/password-reset` (staff reset code or e-mailed code) and
  `POST /api/account/password` (change) end in `setPassword` then `afterSet`.
- `POST /api/admin/user/password-reset` deletes `user.pw` then calls `scramble`.
- `DELETE /api/account/password` is refused with 409 `last-way-in` (there are no passkeys left
  to fall back on) unless the account is linked to Google; then it deletes `user.pw` and calls
  `scramble`.
- `POST /api/login/google` is unchanged apart from storing `google` in the `googleId` column.

## 3. Accounts with no e-mail

- The user object the API hands out (`publicUser`: `GET /api/me` and every sign-in answer) adds
  `needsEmail: true` when the account has no e-mail.
- **Web:** after sign-in, a sheet that can't be dismissed asks for the e-mail. It uses the existing
  `POST /api/account/email`. While the account has no e-mail yet, the proof is a password field,
  or **no proof** when the account has no password at all (for example a Google profile whose
  address belonged to someone else).
- **Flutter app:** the same screen after sign-in, before Home, calling the same route.
- `DELETE /api/account/email` now answers 400 `{ code: 'email-required' }`: an address can be changed, never removed.
- Once the e-mail is saved and the account still holds an old hash, the password is moved to
  PocketBase immediately (the route has just checked it).

## 4. What is removed

API:
- the passkey routes: `POST /api/register/options|verify`, `POST /api/login/options|verify`,
  `/api/account/passkeys*`;
- the device-link routes: `POST /api/account/device-link`, `POST /api/device-link/options|verify`;
- their rate-limit and CSRF table entries, and their `openapi.yaml` entries;
- `passkeys-store.js` and `device-link.js`;
- the `@simplewebauthn/server` dependency;
- `db.creds`, `db.deviceLinks`, `passkeyStepUp` and `passkeyCount`.

`proveOwner` accepts only the current password, plus the no-e-mail exception in section 3. An
account without a password uses "Forgot password" to get one.

`RP_ID` is no longer read. It is still accepted in `.env` and ignored, so old deployments keep
starting. `ORIGIN` stays, for reset links.

Pairing a phone by code (`/api/pair/*`) **stays**: it has nothing to do with passkeys.

Web:
- `components/Passkeys.jsx`, `lib/device-link.js`, the passkey and device-link parts of
  `Login.jsx`, `App.jsx`, `useStore.js`, `api.js` and the Settings pages, the related locale
  strings, and their tests.
- The Settings "Passkeys" page goes.

Flutter app: nothing to remove. It never used passkeys.

## 5. Errors and edge cases

- **PocketBase unreachable during sign-in:** 503 `busy`, nothing counted as a wrong password.
  `/api/health` already reports it.
- **Moving a password fails** (PATCH error after a correct old-hash check): the sign-in still
  succeeds, the old hash stays, and the move is tried again at the next sign-in. It is logged
  once.
- **Races:** the existing `still()` re-checks stay. `set` always installs a new `user.pw` object.
- **E-mail changed in Settings** while the password is in PocketBase: the e-mail column is
  written through the normal row write. PocketBase's identity follows the record, so nothing else
  is needed.
- **Disabled accounts** stay refused by the API before any session is made, as today.

## 6. Deployment

1. Take a PocketBase backup from the dashboard (Settings → Backups → New backup).
2. Deploy.
3. On first start the API converts `users` (section 1) and deletes the passkey collections.
4. Existing sessions stay valid: same secret, same IDs, same `sv`.
5. Passwords move to PocketBase one by one as people sign in. A staff member can watch progress
   in the dashboard: `legacyPw` empties.

Going back to the previous release after this has run is not supported. `storage-copy.mjs`
exports a file snapshot as before.

## 7. Testing

- **`api/test/passwords.test.js`:** both backends. For PocketBase:
  - an old hash moves on the first correct sign-in;
  - a no-e-mail account keeps its scrypt hash;
  - a 400 from PocketBase means a wrong password, and 5xx/network errors mean busy;
  - a record ID that doesn't match is refused.
- **`api/test/storage.test.js`:**
  - the auth `users` collection is created with the settings above;
  - no secret ever appears in `raw`/`data`;
  - a base `users` is converted, including a restart after each step;
  - the stock empty auth collection is replaced;
  - the passkey collections are deleted.
- **`test/helpers/fake-pocketbase.js`** learns auth collections: password on create and PATCH,
  `auth-with-password`, the ID pattern, and the unique e-mail.
- **Server tests:**
  - sign-up without an e-mail gives 400;
  - `needsEmail` in `/api/me`;
  - the removed routes answer 404;
  - the staff-only web and staff route tests still pass;
  - the existing password suites still pass in json mode.
- **Frontend:** passkey tests removed, Login/Settings tests updated, a test for the add-e-mail
  sheet, `check-locales` OK.
- **Flutter:** a widget test for the add-e-mail screen.
- **End to end against the real PocketBase binary:**
  1. start from a copy shaped like production (a base `users` with a scrypt password);
  2. sign in;
  3. check that the password moved, `legacyPw` emptied, and a second sign-in goes through
     PocketBase;
  4. restart, then sign in again.

## Appendix: PocketBase facts (checked on v0.40.6, 2026-12-14)

- Custom auth `id` field: worked as sent (200). PocketBase returned the `id` field as `{"autogeneratePattern":"[a-z0-9]{15}","help":"","hidden":false,"id":"text3208210256","max":32,"min":15,"name":"id","pattern":"^[A-Za-z0-9_-]+$","presentable":false,"primaryKey":true,"required":true,"system":true,"type":"text"}` and the `email` field as `{"exceptDomains":[],"help":"","hidden":false,"id":"email3885137012","name":"email","onlyDomains":[],"presentable":false,"required":false,"system":true,"type":"email"}`. A record created with the id `Ab-_cdEFgh123456` kept that id.
- Empty e-mail on an auth record: accepted, also twice (200, 200).
- `auth-with-password` with `authRule: null` (the value the created collection kept): guest 403, superuser 200 -> AUTH_AS_GUEST = false. A wrong password as guest gives 400. With `authRule: ""` the guest call returns 200, so `""` is the fall-back if guest sign-in is ever wanted (then add the rate limit rule).
- Superuser PATCH of `password` without `oldPassword`: 200, and the new password signs in (200).
- Duplicate e-mail: 400 (`validation_not_unique`). Collection rename by PATCH `{name}`: 200. Hidden fields returned to a superuser: yes.

Decision for Task 3: `AUTH_AS_GUEST = false`, `EMAIL_OPTIONAL = true`, `authRule: null`.
