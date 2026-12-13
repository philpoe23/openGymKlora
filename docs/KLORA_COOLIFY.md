# Hosting Klora on Coolify

Klora runs as two containers from this repo's `docker-compose.yml`: `api` (accounts, workouts)
and `web` (the web app, which also forwards `/api` to `api`). Coolify builds both from the GitHub
repo and puts HTTPS in front of `web`. The phone app talks to the same address.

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
4. Continue. Coolify reads the file and lists two services, `api` and `web`.

## 3. Give `web` the domain

On the **web** service, set **Domains** to:

```
https://klora.emeraldapps.com.au
```

Leave **api** without a domain; it is only reached through `web`.

## 4. Environment variables

In the resource's **Environment Variables**, add:

| Name | Value |
|---|---|
| `RP_ID` | `klora.emeraldapps.com.au` |
| `ORIGIN` | `https://klora.emeraldapps.com.au` |
| `RP_NAME` | `Klora Fitness` |
| `PASSWORD_LOGIN` | `1` |
| `FIRST_USER_ADMIN` | `1` (the first account created becomes the admin: make yours right after the first deploy) |
| `STAFF_ONLY_WEB` | `1`, already the default in `docker-compose.yml`: the website shows only a staff username and password sign-in, and clients use the phone app. Set `0` to turn it off |
| `WEB_PORT` | a free port on the server, e.g. `8087` (see below) |

`PASSWORD_LOGIN=1` matters: the phone app signs in with a name and password, and without it the
server has no password sign-in at all.

`WEB_PORT` matters on a server that already runs other apps. The compose file publishes `web` on a
host port (8080 unless told otherwise), and if anything else holds that port the deploy stops with
`Bind for 0.0.0.0:8080 failed: port is already allocated`. Pick any free port; Coolify's proxy
reaches `web` over its own network, so nobody ever types this port. To find a free one, run
`docker ps --format '{{.Ports}}'` on the server and choose a number not listed.

## 5. Deploy

Press **Deploy**. The first build takes a few minutes (it builds the web app). When it finishes:

- `https://klora.emeraldapps.com.au` opens the web app.
- `https://klora.emeraldapps.com.au/api/health` answers `{"ok":true,...}`.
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
exact path), then restart the resource. Passkeys made on `localhost` will not work on the new
domain, but passwords do.

### Onboarding forms

The first time a client signs in on the phone app, it takes them through the Client Consultation
Form and the Adult Pre-Exercise Screening (APSS) before anything else, ending with the signed
agreement. Their answers appear on the web app under Clients → the client → **Forms**, with the
screening read-out at the top (a "yes" on any stage 1 question is flagged as needing medical
clearance first). Clients can update their answers later from Settings → Health & goals.

## 7. Backups

Everything is in that `data/` folder: the JSON files, `secret`, `uploads/` (custom exercise
media) and `photos/` (clients' progress photos, one folder per client). Back it up, for
example with a Coolify scheduled task or a nightly `tar czf klora-data-$(date +%F).tgz data/` on
the server.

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
  should answer `wrong name or password`. `not found` means `PASSWORD_LOGIN=1` is missing.
- Don't put a CORS or auth middleware in front of `/api/` (see `docs/SELF_HOSTING.md`, "Phone app
  and CORS").
