# Hosting Klora on Coolify

Klora runs as three containers from this repo's `docker-compose.yml`: `api` (accounts, workouts),
`pocketbase` (the database the API keeps every record in) and `web` (the web app, which also
forwards `/api` to `api`). Coolify builds all three from the GitHub repo and puts HTTPS in front
of `web`. The phone app talks to the same address.

The address the app is built for is **`https://klora.emeraldapps.com.au`**
(`app/lib/config.dart`). If you use a different one, see "Using another address" below.

## 1. DNS

At your DNS provider, add an **A record** on `emeraldapps.com.au`: name `klora` → the IP address of the Coolify server.
(If the domain is on Cloudflare, set it to "DNS only", the grey cloud, at least until the first
certificate is issued.)

## 2. Create the resource

1. Coolify → your project → **+ New** → **Resource** → **Private Repository (with GitHub App)**,
   or **Public Repository** if the repo is public.
2. Repository: `philpoe23/openGymKlora`, branch `main`.
3. **Build Pack: Docker Compose**. Base directory `/`, compose file `/docker-compose.yml`.
4. Continue. Coolify reads the file and lists three services, `api`, `pocketbase` and `web`.

## 3. Give `web` the domain

On the **web** service, set **Domains** to:

```
https://klora.emeraldapps.com.au
```

Leave **api** and **pocketbase** without a domain; `api` is only reached through `web`, and
`pocketbase` only by `api`. (To open the database dashboard you may later give `pocketbase` a
domain of its own, see "Viewing the database" below.)

## 4. Environment variables

In the resource's **Environment Variables**, add:

| Name | Value |
|---|---|
| `ORIGIN` | `https://klora.emeraldapps.com.au` |
| `PASSWORD_LOGIN` | optional: `1` is already the default in `docker-compose.yml`. `0` turns password sign-in off |
| `FIRST_USER_ADMIN` | `1` (the first account created becomes the admin: make yours right after the first deploy) |
| `STAFF_ONLY_WEB` | `1`, already the default in `docker-compose.yml`: the website shows only a staff username and password sign-in, and clients use the phone app. Set `0` to turn it off |
| `WEB_PORT` | a free port on the server, e.g. `8087` (see below) |
| `PB_ADMIN_EMAIL` | any address, e.g. `admin@klora.local` (it receives no mail): the PocketBase superuser |
| `PB_ADMIN_PASSWORD` | a **strong, unique** password, e.g. the output of `openssl rand -base64 32`. Used nowhere else |
| `STORAGE` | optional: `pocketbase` is already the default in `docker-compose.yml`. `json` keeps the records as files in `data/` instead (see "Going back to files") |

Leave `PASSWORD_LOGIN` on: the phone app signs in with an e-mail (or name) and password, and with
it off the server has no password sign-in at all. `RP_ID` and `RP_NAME` from earlier releases are
no longer used (passkeys were removed); leaving them set does no harm.

`WEB_PORT` matters on a server that already runs other apps. The compose file publishes `web` on a
host port (8080 unless told otherwise), and if anything else holds that port the deploy stops with
`Bind for 0.0.0.0:8080 failed: port is already allocated`. Pick any free port; Coolify's proxy
reaches `web` over its own network, so nobody ever types this port. To find a free one, run
`docker ps --format '{{.Ports}}'` on the server and choose a number not listed.

`PB_ADMIN_EMAIL` and `PB_ADMIN_PASSWORD` are required: without them the deploy stops with
`set PB_ADMIN_EMAIL in .env`. The API signs in to PocketBase with them, and they are your login
for the database dashboard. The `pocketbase` container applies them every time it starts, so to
change the password, change it here and redeploy (or restart the resource).

## 5. Deploy

Press **Deploy**. The first build takes a few minutes (it builds the web app). When it finishes:

- `https://klora.emeraldapps.com.au` opens the web app.
- `https://klora.emeraldapps.com.au/api/health` answers `{"ok":true,...}`.
- The `pocketbase` service shows **healthy** (the `api` service only starts once it is).
- `https://klora.emeraldapps.com.au/exercise-media/still/0025.webp` shows a bench press. The
  phone app streams its exercise demos (the clip and still of every exercise) from here, so
  they only work when the app's server is the `web` domain.

## 6. First accounts

1. Open the web app straight after the first deploy and create your account (the trainer). With
   `FIRST_USER_ADMIN=1` it is the admin. (Otherwise: Settings → Account → Account ID, tap to copy,
   put it in a `ADMIN_UIDS` variable in Coolify and redeploy.)
2. To stop strangers signing up, add `INVITE_ONLY=1` and redeploy; you then hand out invite codes
   with the **+** (Invite a client) button on the Clients screen.
3. Create your clients from the trainer screens, or let them sign up. Each client sets a password
   in the web app's Settings (or you issue them a reset code from Admin), then signs in on the
   phone app with their name and that password.

### Moving the accounts from your PC instead

Your local `data/` folder holds the accounts you already made. To carry them over, stop the local
stack, copy `data/` into the Coolify app's `data/` folder on the server (Coolify keeps relative
bind mounts under `/data/coolify/applications/<id>/`; the resource's **Storages** tab shows the
exact path), then restart the resource. Passwords carry over.

Do this **before the first deploy that runs PocketBase**, or while `pb_data/` is still empty: the
files are copied into PocketBase only once, into an empty database (see "The database" below).
Once it holds records, files dropped into `data/` are not read again. If your local stack already
runs on PocketBase, copy both `data/` and `pb_data/` instead, with both stacks stopped.

### Onboarding forms

The first time a client signs in on the phone app, it takes them through the Client Consultation
Form and the Adult Pre-Exercise Screening (APSS) before anything else, ending with the signed
agreement. Their answers appear on the web app under Clients → the client → **Forms**, with the
screening read-out at the top (a "yes" on any stage 1 question is flagged as needing medical
clearance first). Clients can update their answers later from Settings → Health & goals.

## 7. The database

Klora keeps everything in PocketBase, in the `pb_data/` folder next to `data/`: profiles and
their passwords, workouts, programs, videos, bookings, forms, the activity log, clients' progress
photos, custom exercise media, the AI coach's settings, and the instance's keys (the secret that
signs every session, and the push notification keys).

What is still in `data/`: a working copy of custom exercise media under `uploads/` (uploads are
checked and streamed from disk; each one is saved to PocketBase before the app is told it worked,
and anything missing is fetched back from PocketBase at start-up, so it can be lost safely), and
the pre-move snapshot described below. The coach's provider sign-ins (`coach-auth/`, only when
the AI coach is on) stay files, because the programs the coach runs read them from disk.

The keys being in the database means a copy of the database (or of one of its backups) is enough
to sign in as anyone: guard `pb_data/` and its backups like a password.

### Release notes: sign-in on PocketBase

**Take a PocketBase backup first** (dashboard → **Settings → Backups → New backup**), then deploy.
On its first start the release turns `users` into a PocketBase auth collection, copying every
account across (checked before the old one is deleted), and deletes the passkey collections
(`credentials`, `device_links`). The `api` log says `pocketbase: users is now an auth collection
(N accounts moved)`. If PocketBase refuses an account's row, the start stops with
`pocketbase: user <id> could not be copied into the auth users collection (…)`: nothing is deleted
(`users_pre_auth` keeps every account), so fix that row in the dashboard and restart, rather than
going back to the previous release. Everyone stays signed in: sessions, user IDs and the session secret are
unchanged. **Going back to the previous release is not supported**: passkeys and the old `users`
collection are gone, and the previous release cannot read the new one. To undo, restore the backup
you took.

### Release notes: records as typed tables

On its first start this release turns the server's records into proper tables, one row per
record with real columns: push subscriptions, invites, bookings, the program and form libraries,
exercise videos and how-to steps, and each client's coaching record (notes, assigned programs,
messages, goals, form answers). Nothing changes in the apps, and everyone stays signed in.

What happens, all by itself:

0. Before you deploy, take a manual PocketBase backup from the dashboard (**Settings → Backups**).
   The API makes its own `pre_records_*` backup too, but it can fail to (see step 1), and a
   backup you took yourself is the one you know exists.
1. If there is anything to convert, the API first makes a PocketBase backup named
   `pre_records_<date>_<time>.zip` (UTC), and logs
   `pocketbase: made backup pre_records_… before converting the records`. It is made once, never
   again on later starts. The nightly rotation does not remove it: once you are happy with the
   release, delete it in the dashboard (**Settings → Backups**). If the backup cannot be made, the
   log says `pocketbase: could not make a backup before converting the records (…)` and the
   conversion goes on (nothing is deleted before it is checked); take one by hand from the
   dashboard if you want one.
2. `push_subscriptions`, `invites` and `training` are renamed to `<name>_pre_records`, copied into
   the new tables (for `training`, also `training_notes`, `training_assignments`,
   `training_messages`, `training_goals` and `form_responses`), read back and compared, and only
   then deleted. The log says `pocketbase: <name> is now typed (N records)`.
3. The `bookings.json`, `programs.json`, `forms.json` and `videos.json` rows of `documents` are
   copied into `bookings`, `programs`, `forms`, `exercise_videos` and `exercise_howtos`, checked,
   and then deleted. The log says `pocketbase: <file> moved into <tables> (N records)`.

Later starts find nothing to convert and say nothing about it.

If the start stops, nothing that has not been copied and checked has been deleted, and the log line says what to do. A line starting `pocketbase: converting the records to typed tables stopped` means the conversion was interrupted (PocketBase was unreachable or answered with an error): restart `api` and it resumes. Run only one `api` instance during this first start; two converting at once can collide.

The lines you may see:

- `… did not copy over (…); nothing deleted, restart to try again`, or PocketBase could not be
  reached: restart `api`. The conversion picks up where it stopped.
- `pocketbase: <table>/<key> could not be copied from <source> (…)`: PocketBase refused one
  record. Fix that row in the dashboard (with `api` stopped) and restart.
- `… is not valid JSON and cannot be moved into typed rows`: that source row was edited by hand.
  Fix or restore it, then restart.
- `a collection named <name>_pre_records exists and is not the old <name> collection`, or
  `a collection named <name> already exists and is not one of ours`: a collection with that name
  was made by hand. Rename or remove it in the dashboard, then restart.

**Going back to the previous release** needs the `pre_records_*.zip` backup: restore it
(**Settings → Backups → Restore**), then deploy the previous release. The previous release does
not start on the converted database (it stops with `push_subscriptions … is not one of ours`)
rather than write into it, and anything saved since the conversion is lost with the restore.

### Release notes: workouts as typed tables

On its first start this release turns each profile's workout data, until now one big row per
profile in `workout_state`, into proper tables: one row per workout, routine, custom exercise,
weigh-in and measurement, one row per other setting, and one `workout_state` row per profile that
keeps its sync bookkeeping. Nothing changes in the apps, everyone stays signed in, and devices do
not re-sync: what they read back is exactly what they read before, byte for byte.

What happens, all by itself:

0. Before you deploy, take a manual PocketBase backup from the dashboard (**Settings → Backups**).
   The API makes its own `pre_workouts_*` backup too, but it can fail to (see step 1), and a
   backup you took yourself is the one you know exists.
1. The API first makes a PocketBase backup named `pre_workouts_<date>_<time>.zip` (UTC), and logs
   `pocketbase: made backup pre_workouts_… before converting the workouts`. It is made once, never
   again on later starts. The nightly rotation does not remove it: once you are happy with the
   release, delete it in the dashboard (**Settings → Backups**). If the backup cannot be made, the
   log says `pocketbase: could not make a backup before converting the workouts (…)` and the
   conversion goes on (nothing is deleted before it is checked); take one by hand from the
   dashboard if you want one.
2. `workout_state` is renamed to `workout_state_pre_workouts`
   (`pocketbase: workout_state renamed to workout_state_pre_workouts for the move to typed rows`),
   and every profile is copied into `workouts`, `routines`, `custom_exercises`, `bodyweight`,
   `measurements`, `workout_settings` and a new `workout_state`. On a large instance this logs
   progress every 1,000 rows (`pocketbase: workout_state: N of M rows copied`).
3. Every profile is read back and compared, as text, with its old row; only when all of them match
   is `workout_state_pre_workouts` deleted. The log says
   `pocketbase: workout_state is now typed (N profiles, M rows)`.

The first start can take a few minutes on a large instance (the API does not answer until it is
done): rows are copied one at a time, roughly 4,000 a minute, and a profile with 2,000 workouts
is about 2,400 rows. Later starts load the tables in seconds. If it is stopped part-way (a redeploy, a crash), just start it again: the conversion
resumes and does not send again what is already there. Later starts find nothing to convert and
say nothing about it.

**Run only one `api` instance during this first start**; two converting at once can collide.

If the start stops, nothing that has not been copied and checked has been deleted, and the log
line says what to do:

- `pocketbase: converting the workouts to typed tables stopped (…)`: the conversion was
  interrupted (PocketBase was unreachable or answered with an error). Restart `api`; it resumes.
- `pocketbase: workout_state did not copy over (<profile>, first difference at <table>/<key>)`:
  that row did not read back the same. Restart `api` to try again; if it says the same again,
  look at that row in the dashboard (with `api` stopped) and keep the `pre_workouts_*` backup.
- `pocketbase: workout_state_pre_workouts/<profile> is not valid JSON …`: that old row was edited
  by hand. Fix it or restore the backup, then restart.
- `pocketbase: <table>/<key> could not be copied from workout_state_pre_workouts (…); nothing was
  deleted`: PocketBase refused that new row (the reason is in the brackets). Fix that record in
  `workout_state_pre_workouts` (with `api` stopped) or restore the backup, then restart.
- `pocketbase: workout_state (the old kind) and workout_state_pre_workouts both exist`: a
  conversion stopped part-way and an old-style `workout_state` was made again since (for
  example the previous release was started after the new `workout_state` was removed by hand).
  Nothing was changed. Look at both in the dashboard, keep the one with the profiles you want,
  rename or remove the other, then restart; or restore the `pre_workouts_*.zip` backup.
- `a collection named workout_state_pre_workouts exists and is not the old workout_state
  collection`, or `a collection named <name> already exists and is not one of ours`: a collection
  with that name was made by hand. Rename or remove it in the dashboard, then restart.

If you want to export to files (see "Going back to files"), wait until the log shows
`workout_state is now typed` and the API answers before running `storage-copy.mjs`.

**Going back to the previous release** needs the `pre_workouts_*.zip` backup: restore it
(**Settings → Backups → Restore**), then deploy the previous release. The previous release does
not start on the converted database (it stops with `a collection named workout_state already
exists and is not one of ours`) rather than write into it, and anything saved since the
conversion is lost with the restore. Don't delete or rename the new tables to make the previous
release start: it would then start with every profile empty.

After such a rollback, the restored database still has the old `pre_workouts_*.zip` in its
backups, so when you deploy this release again later the API makes **no new** `pre_workouts_*`
backup (it makes one only once): the one it finds is from before the rollback and misses
everything saved since. Take a manual backup (**Settings → Backups**) before deploying again, and
delete the old `pre_workouts_*.zip` once you no longer need it.

### Accounts and passwords

- `users` is PocketBase's **auth** collection: one record per account, and the record's id is the
  account's ID in Klora. Only a superuser (the API, and you in the dashboard) can read or change
  it; nobody signs in to PocketBase directly.
- Passwords move over to PocketBase **as people sign in**. Until then an account's old hash waits
  in the hidden `legacyPw` field; after its first sign-in on this release PocketBase holds the
  password and `legacyPw` is empty. To see how far the move has got, look for accounts whose
  `legacyPw` is still filled in. An account without an e-mail keeps its old hash until it has one
  (the phone app asks for one before Home).
- **Don't edit `users` by hand.** Every column is a copy of `raw`, which is what the API reads, so
  a change there does nothing or is overwritten; making someone staff or disabling an account is
  done from **Admin** in the app. Changing `email`, `password`, `legacyPw` or `secrets` in the
  dashboard can lock the person out.
- The dashboard's **Send password reset** is not used: Klora sends its own reset e-mail
  ("Forgot your password?" on the sign-in screen), over the `SMTP_*` settings of the `api`.

### The first deploy with PocketBase

On its first start against an empty PocketBase, the API copies everything in `data/` across
(`db.json`, every `state-*.json` and `training-*.json`, `programs.json`, `videos.json`,
`bookings.json`, `forms.json`, `audit.log`, `photos/`, `uploads/`, `secret`, `vapid.json` and the
coach's files), checks the copy, and writes a marker so
it never does it again. Nothing to do but watch: open the resource's **Logs**, pick `api`, and
look for

```
pocketbase: moved N documents
```

The files in `data/` are left exactly as they were, as a snapshot of the moment of the move. They
are not updated after that, so don't restore from them later without knowing they are old. A
brand-new install with an empty `data/` simply starts with an empty database.

If the API logs that it cannot reach PocketBase, it gave up after `POCKETBASE_WAIT_MS` (60 s by
default): check the `pocketbase` service's logs (a missing `PB_ADMIN_*` variable is said there in
plain words).

### Backups

PocketBase makes its own backup every night at 03:00 UTC and keeps the last 7, as zip files in
`pb_data/backups/` (the API turns this on when no schedule is set; change the time with
`PB_BACKUP_CRON`, or in the dashboard under **Settings → Backups**, which can also send them to
S3). A backup the API made itself before converting the database (`pre_records_*.zip` and
`pre_workouts_*.zip`, see the release notes above) is not part of the rotation: it stays until you delete it. They sit on the
same disk as the database, so copy them off the server too. They hold
everything, keys included, so keep the copies somewhere private. For example a Coolify scheduled task or a nightly cron on the server, run
from the app's folder (the **Storages** tab shows it), some time after 03:00 UTC:

```bash
tar czf klora-$(date +%F).tgz data/ pb_data/backups/
```

(`pb_data/backups/` holds consistent snapshots; tarring the live `pb_data/*.db` files while the
database is writing can catch them half-written.) To restore, use **Settings → Backups → Restore**
in the dashboard, or with `pocketbase` stopped, unzip a backup into an empty `pb_data/`.

### Viewing the database

PocketBase has a dashboard at `/_/`; sign in with `PB_ADMIN_EMAIL` and `PB_ADMIN_PASSWORD`. Each
kind of record is a collection (users, workout_state, bookings, …), one row per record.

- **Typed tables:** `push_subscriptions`, `invites`, `bookings`, `programs`, `forms`,
  `exercise_videos`, `exercise_howtos`, `training`, `training_notes`, `training_assignments`,
  `training_messages`, `training_goals` and `form_responses`. Their columns are the record, which
  is what the API reads. `user` (and a booking's `client`) links to the account in `users`. A
  value a column cannot hold exactly is kept in the row's `extra` field instead, and `extra` wins
  over the column; it is usually empty. `pos` keeps the order of a list. The
  `meta:bookings.json`-style rows in `documents` hold what is left of each library file (for
  example whether the starting forms were added).
- **Workout tables:** `workouts`, `routines`, `custom_exercises`, `bodyweight`, `measurements`,
  `workout_settings` and `workout_state`, each row linked to its profile through `user`. One row
  per workout, routine, custom exercise, weigh-in and measurement (`pos` keeps the list's order),
  one `workout_settings` row per other setting (`name`, `value`), and one `workout_state` row per
  profile with its sync bookkeeping (revision, write ids). The columns are what you read and edit
  (with `api` stopped). Each row also has `raw`, the API's exact copy of the record (the apps'
  sync compares text, key order included): leave it alone. When the columns and `raw` disagree,
  the columns win, and on its next start the API logs
  `pocketbase: <table>/<key> was changed outside the API; its columns are used`. Editing a json
  column (`entries`, `value`, …) by hand brings that record back with its keys in PocketBase's
  sorted order rather than the app's; harmless, but the apps see that entry as changed once. A row
  whose text holds a character PocketBase cannot store in a column (a lone surrogate, rare) keeps
  everything in `raw` and shows its columns blank: that is expected, not data loss. Some
  `workout_settings` rows are the sync's own notes (`_prior`, `_unstamped`, `deleted`, `edited`):
  leave those alone too.
- **Whole-record rows:** `users`, `photo_albums` and `documents` still keep the
  whole record in the row's `raw` field (and, for browsing, `data`), which is what the API reads;
  their other columns are copies to make the table readable. For `users`, see "Accounts and
  passwords" above.

> **Look, don't edit, while the API runs.** The API reads the whole database once, when it starts,
> and keeps it in memory. A change made in the dashboard while `api` is running is not seen by it,
> and its next save of that record overwrites your change. To edit: stop `api`, make the change,
> start `api` again. On the server: `docker ps --format '{{.Names}}' | grep api` gives the
> container's name, then `docker stop <name>` … `docker start <name>`.

The `pocketbase` container is not published on any port of the server, so there are two ways in.

**Option A: an SSH tunnel (nothing exposed).** On the server, find the container's address on its
Docker network:

```bash
docker ps --format '{{.Names}}' | grep pocketbase
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' <that name>
```

Then from your PC:

```bash
ssh -N -L 8090:<that address>:8090 you@your-server
```

and open `http://localhost:8090/_/` while it runs. The address can change when the container is
recreated (every redeploy), so look it up again each time. Nothing about the deploy changes, and
the dashboard is never on the internet; this is the safer choice.

**Option B: its own domain.** Add a DNS record for, say, `db.klora.emeraldapps.com.au` like the one
in step 1, and on the **pocketbase** service set **Domains** to
`https://db.klora.emeraldapps.com.au:8090` (the `:8090` tells Coolify's proxy which port inside the
container to send traffic to; visitors still use plain `https://`). Redeploy, and the dashboard is
at `https://db.klora.emeraldapps.com.au/_/`. Its login page is then public, so:

- `PB_ADMIN_PASSWORD` must be long and random, never reused;
- if you will **not** turn on direct access (below), you may turn on MFA for superusers: dashboard
  → **Collections → _superusers → ⚙ Options → Multi-factor authentication** (it needs a second
  method, e.g. one-time codes by e-mail, which needs **Settings → Mail** set up). The API signs in
  with a password alone, so MFA must not apply to its account: create a separate superuser for
  yourself and give the MFA option the rule `email != "<your PB_ADMIN_EMAIL>"`, then use your own
  account for the dashboard. Check the API still starts after enabling it. **With direct access on,
  do not do this:** it needs Settings → Mail, which must stay empty (see the direct-access security
  list);
- remove the domain again when you no longer need it.

### Direct access from the apps (optional)

Off unless you set `PB_DIRECT_URL`; while it is unset nothing here applies and every API rule in
PocketBase stays empty (only a superuser can read anything), exactly as before.

**What it is.** With it on, a signed-in app can **read** its own rows (and staff their clients'
rows) straight from PocketBase, and subscribe to them in realtime, instead of going through the
API for every read. It is read-only: every create, update and delete stays closed in PocketBase,
and all writes still go through the API. The apps get a PocketBase token from the API (below);
nobody signs in to PocketBase with a password.

**To turn it on:**

1. Give the `pocketbase` service its own domain, as in option B of "Viewing the database" above
   (and follow its three security points).
2. On the `api` service set `PB_DIRECT_URL=https://<that domain>` (no path), and redeploy.
3. The `api` log says `pocketbase: direct access is on: API rules set on 19 collections`. Later
   starts say nothing (the rules are already right).

**To turn it off:** remove `PB_DIRECT_URL` (or leave it empty) and redeploy. The log says
`pocketbase: direct access is off: API rules cleared on 19 collections`, and tokens already handed
out open nothing from then on. Remove the `pocketbase` domain too if you no longer need it.

**Who sees what** (staff = an `admin` profile or one listed in `ADMIN_UIDS`; everybody else is a
client of every staff member, as in the API):

| Collection | A client reads | Staff read |
|---|---|---|
| `users` | own account (`raw`/`data`/`googleId` hidden while on; `email` only on one's own) | every account |
| `workout_state`, `workouts`, `routines`, `custom_exercises`, `bodyweight`, `measurements` | own | every client's |
| `workout_settings` | own, except the sync's notes `_prior`/`_unstamped` | every client's, same exception |
| `training`, `training_assignments`, `training_messages`, `training_goals`, `form_responses` | own | every client's |
| `training_notes` | nothing | all |
| `bookings` | open slots and own bookings, never another client's | all |
| `forms` | published ones | all |
| `programs` | nothing | all |
| `exercise_videos`, `exercise_howtos` | all | all |
| `push_subscriptions`, `invites`, `photo_albums`, `documents`, `audit_log`, `files` | nothing | nothing (through the API only) |

A disabled account reads nothing. Staff read workout rows exactly as stored, a workout's `media`
references included (the API's admin view leaves those out; they open nothing, since `files` and
`photo_albums` stay closed). An `ADMIN_UIDS` entry that is not shaped like an account ID is left
out of the rules (the `api` log names it): that person is staff in the API but reads only their
own rows directly.

**Security:**

- The PocketBase dashboard login is public too. Do **not** use e-mail-code MFA for superusers
  here (it needs Settings → Mail, next point). Protect it instead with a long random
  `PB_ADMIN_PASSWORD`, never reused; PocketBase rate limits (below); and optionally a block in your
  reverse proxy on `/_/` and `/api/collections/_superusers/` so the dashboard login is not
  reachable from the internet (use it through `localhost`/a tunnel instead). Remove the domain when
  you no longer need it (option B above).
- **Leave Settings → Mail in the PocketBase dashboard empty.** Klora sends its own e-mail through
  the `api`'s `SMTP_*`. With PocketBase's mail set up, PocketBase's own password reset and e-mail
  change would work for users, outside the API.
- **Rate limits.** Turn on PocketBase's rate limiting (dashboard → **Settings → Application →
  Rate limiting**) and add rules for the `@guest` audience (e.g. a few hundred requests a minute
  for `*:list` and `*:view`, much fewer for `*:auth`). Do **not** add a rule for all audiences
  ("all"): the API calls PocketBase from one address as a superuser and would be throttled with
  everybody else, slowing or breaking the app.
- **Don't edit API rules in the dashboard.** The API sets them at every start (on or off), so a
  rule changed by hand is put back at the next restart.
- A token lasts one hour. "Sign out everywhere", a new password and an admin password reset end
  every token of that account at once, and so does disabling it; making a staff member a client
  again takes effect at once (removing someone from `ADMIN_UIDS`, at the next start). An
  **already open realtime stream** is the exception: it keeps delivering after its token expires
  (see below); only those events end it.
- `PB_DIRECT_URL` should be `https://`; the `api` logs a warning when it is plain `http://` to a
  host other than localhost.

**For app developers:**

- `POST /api/pocketbase/token` with the API session (the Bearer token or cookie) answers
  `{ url, token, expires }`: a PocketBase token for the caller's own account, valid one hour
  (`expires` is epoch ms). `404` means direct access is off; `401` not signed in; `429` more
  than 60 in an hour; `503` PocketBase is busy or down, try again shortly. Send the token as the
  `Authorization` header to `url` (`GET <url>/api/collections/workouts/records?perPage=500` …).
- Renew a minute before `expires`; a token cannot be refreshed at PocketBase. An expired or
  revoked token reads as a guest: lists come back **empty** (200) and single records `404`, so an
  app cannot tell "no rows" from "token no longer valid". Track `expires`, and on an unexpected
  empty answer renew once and retry. Realtime subscriptions are made again with each new token.
  An open realtime stream is **not** closed when its token expires: it keeps delivering the events
  the account could read at subscription time until the connection drops. Only "sign out
  everywhere" (and a new password / admin reset), disabling the account, or making a staff member
  a client again ends it. Close and re-open the stream yourself when the token is renewed.
- Reading a workout state from rows: read `workout_state.rev` first (the same number as
  `GET /api/data/rev`), then the rows; the rows are then at least that new. Each row of the seven
  workout tables has `raw`, the item's exact JSON: parse it, unless it disagrees with the row's
  columns (edited in the dashboard), in which case the columns and `extra` are the item. `pos`
  is the order within each list; the `workout_state` row's `keys` give the document's key order.
  `keys` can name settings that have no readable row (the sync's notes `_prior`/`_unstamped`, and
  the rare setting stored only in `raw`): skip them. Such a setting is still served by
  `GET /api/data`.

### Going back to files

To return to the JSON files (`STORAGE=json`), run the export script that ships in the `api`
image (`/app/scripts/storage-copy.mjs`; source in `api/scripts/storage-copy.mjs`). It copies
everything in PocketBase back into files. If you have just deployed the records release, wait
until the first start has finished converting (the log shows `is now typed` / `moved into` lines;
for the workouts release, `workout_state is now typed`) and the API answers before running it: an export taken mid-conversion can miss records. From the app's folder on the server (or Coolify → the
resource → **Terminal**, pick `api`, and run just the `node …` part):

```bash
docker compose exec api node scripts/storage-copy.mjs --out /data/export
```

That writes the files to `data/export/` and leaves the old snapshot in `data/` alone. Check them,
stop `api`, move the old snapshot files aside and the exported ones up into `data/`, then add
`STORAGE=json` to the environment variables and redeploy. Leave `PB_ADMIN_*` set (the compose file
still starts `pocketbase`), and keep `pb_data/` until you are sure. Run the export last thing
before the switch: anything saved after it stays only in PocketBase.

**Passwords do not come back with it.** An account whose password already moved into PocketBase
(it signed in, or set a password, since sign-in moved there) is exported with `pw: { pb: true }`
and no hash: the files have nothing to check its password against, so it cannot sign in with it.
It has to use **Forgot your password?**, which needs the `SMTP_*` settings, or (a client or other
non-admin) a reset code from an admin who can still sign in. An admin cannot be reset from the
dashboard by another admin, so admins need the e-mail: set up SMTP before you switch, or sign in
with Google where an account has it. Accounts that never signed in since keep
their scrypt hash and work as before.

## 8. Backups (summary)

Back up `pb_data/` (its `backups/` folder is enough): see "Backups" above. It has everything,
the keys, progress photos and exercise media included. `data/` only holds a working copy of the
media and the old JSON snapshot from before the move.

## Updating

Push to `main` and press **Redeploy** in Coolify, or turn on **Auto Deploy** for the resource
(resource → **Configuration** → **General** → *Auto Deploy*, which needs the GitHub App source).

The phone app and the server ship together: a new app build that talks to an old server shows
"Couldn't load bookings / Booking isn't available on this server yet", an empty goals list that
cannot save, and "Progress photos aren't available on this server yet". Redeploy the server
whenever you install a new app build. To check the server is current, these should all answer
**401** (the route exists, you just aren't signed in), never **404**:

```bash
for p in /api/client/bookings /api/client/forms /api/client/photos; do
  curl -s -o /dev/null -w "$p %{http_code}\n" https://klora.emeraldapps.com.au$p
done
```

A 404 means Coolify is still running an older build: open the resource's **Deployments** tab,
check the last deployment's commit is the one you pushed, and press **Redeploy** (tick
*Force rebuild without cache* if it keeps serving the old one).

Progress photos go through the same 5 MB per-request limit nginx sets on `/api/`; the app shrinks
every photo to about half a megabyte before it uploads, so nothing needs raising.

## Using another address

Build the phone app for it, nothing else changes:

```bash
cd app
flutter build apk --release --dart-define=KLORA_SERVER=https://your.domain
```

(or change the default in `app/lib/config.dart`). For a server on your PC during development:
`flutter run --dart-define=KLORA_SERVER=http://10.0.2.2:8080` (Android emulator) or
`http://<your PC's IP>:8080` (a phone on the same Wi-Fi).

## If the app can't sign in

- `https://<domain>/api/health` should answer JSON. An HTML page or a Coolify error means the
  domain is not pointed at the `web` service.
- `curl -X POST https://<domain>/api/login/password -H 'Content-Type: application/json' -d '{"name":"x","password":"y","token":true}'`
  should answer `wrong name or password`. `not found` means password sign-in is off (`PASSWORD_LOGIN=0`).
- Don't put a CORS or auth middleware in front of `/api/` (see `docs/SELF_HOSTING.md`, "Phone app
  and CORS").
