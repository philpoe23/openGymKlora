# Setting up "Continue with Google" for the Klora app

The Klora client app (`app/`) lets clients sign in with their Google account. This guide sets that
up from scratch. You do it once; it takes about 30 minutes. You need:

- a Google account to own the setup (use the business one, not a personal one),
- the Klora server running (see `KLORA_COOLIFY.md`) and access to its environment variables,
- for Android: a computer with the app's code and Android Studio / the Flutter SDK installed,
- for iPhone: a Mac with Xcode (only to check the bundle id and build).

Until this is done the app simply shows the password sign-in, so nothing breaks in the meantime.

You will create **three "client ids"** in Google Cloud. Each looks like
`1234567890-abc123def456.apps.googleusercontent.com`. Keep a note open and paste each one there as
you go:

| Client id | What it is for | Where it goes |
|---|---|---|
| **Web** | The Klora server checks sign-ins against it; Android asks Google for sign-ins "for" it | server `GOOGLE_CLIENT_IDS`, and `kGoogleWebClientId` in `app/lib/config.dart` |
| **Android** | Lets Google recognise the Android app | nowhere — Google matches the app by package name + SHA-1 |
| **iOS** | Lets Google recognise the iPhone app | server `GOOGLE_CLIENT_IDS`, `kGoogleIosClientId` in `app/lib/config.dart`, and `app/ios/Runner/Info.plist` (twice) |

---

## 1. Create the Google Cloud project

1. Go to <https://console.cloud.google.com/> and sign in.
2. At the top, click the project picker → **New project**. Name it `Klora Fitness` → **Create**.
3. Make sure the new project is selected in the picker before going on.

## 2. Set up the OAuth consent screen

This is the screen clients see the first time ("Klora Fitness wants to access your Google
Account").

1. In the left menu: **APIs & Services → OAuth consent screen** (on newer consoles it is called
   **Google Auth Platform → Branding**). Click **Get started** if asked.
2. **App name**: `Klora Fitness`. **User support email**: your email.
3. **Audience**: choose **External** (your clients are not in your company's Google Workspace).
4. **Contact information**: your email. Agree to the policy → **Create**.
5. Under **Branding**, optionally upload the Klora logo and add your website and privacy policy
   links. Leave the scopes alone: the app only asks for the basics (name, email, profile).
6. Under **Audience**, click **Publish app** so that any Google account can sign in. (While it says
   "Testing", only the test users you list there can sign in — handy for trying it first.)

## 3. Create the Web client id (the server's)

1. **APIs & Services → Credentials** (or **Google Auth Platform → Clients**) → **Create
   credentials → OAuth client ID**.
2. **Application type**: **Web application**. **Name**: `Klora server`.
3. Leave "Authorised JavaScript origins" and "redirect URIs" empty → **Create**.
4. Copy the **Client ID** into your note as **Web**. (You do not need the client secret.)

## 4. Create the Android client id

Google recognises the Android app by two things: its **package name** and the **SHA-1
fingerprint** of the key it is signed with.

**Package name**: `klora.emeraldapps.com.au` — this is `applicationId` in
`app/android/app/build.gradle.kts`. (If you ever change it there, change it here too.)

**SHA-1 fingerprints.** Every key that signs the app needs its own Android client id: the
**debug** key (builds you run from your computer) and the **release** key (the build you publish).
If you publish on Google Play with "Play App Signing", Play re-signs the app with its own key, and
that key needs one too.

Get them like this:

- **Easiest (shows every key the project uses):** open a terminal in `app/android` and run
  ```
  gradlew signingReport          (Windows)
  ./gradlew signingReport        (Mac / Linux)
  ```
  Look for `Variant: debug` and `Variant: release`, and copy each `SHA1:` line
  (looks like `AB:CD:12:...`).
- **Debug key with keytool** (keytool comes with Java / Android Studio):
  ```
  keytool -list -v -alias androiddebugkey -storepass android -keypass android -keystore "%USERPROFILE%\.android\debug.keystore"     (Windows)
  keytool -list -v -alias androiddebugkey -storepass android -keypass android -keystore ~/.android/debug.keystore                 (Mac / Linux)
  ```
- **Release key with keytool**: the keystore file you (or your developer) made for publishing:
  ```
  keytool -list -v -keystore path/to/your-release-key.jks -alias your-key-alias
  ```
  Note: right now `build.gradle.kts` signs release builds with the debug key ("TODO: Add your own
  signing config"). When a real release key is added, register its SHA-1 as well.
- **Google Play App Signing**: Play Console → your app → **Test and release → App integrity → App
  signing** → copy "App signing key certificate → SHA-1 certificate fingerprint".

Then, for **each** SHA-1:

1. **Credentials → Create credentials → OAuth client ID**.
2. **Application type**: **Android**. **Name**: e.g. `Klora Android (debug)`.
3. **Package name**: `klora.emeraldapps.com.au`. **SHA-1 certificate fingerprint**: paste it.
4. **Create**. You do not need to copy this id anywhere.

## 5. Create the iOS client id

1. **Bundle id**: `klora.emeraldapps.com.au` — in Xcode, open `app/ios/Runner.xcworkspace`, select
   **Runner** → **Signing & Capabilities** → **Bundle Identifier** (it is also
   `PRODUCT_BUNDLE_IDENTIFIER` in `app/ios/Runner.xcodeproj/project.pbxproj`).
2. **Credentials → Create credentials → OAuth client ID**.
3. **Application type**: **iOS**. **Name**: `Klora iOS`. **Bundle ID**: `klora.emeraldapps.com.au`.
   (App Store ID and Team ID can stay empty for now.) → **Create**.
4. Copy the **Client ID** into your note as **iOS**. The client's page also shows an
   **iOS URL scheme** — the same id written backwards, starting `com.googleusercontent.apps.` —
   copy that too.

## 6. Put the ids in the app

1. Open `app/lib/config.dart` and fill in the two constants (keep the quotes):
   ```dart
   const String kGoogleWebClientId = String.fromEnvironment('KLORA_GOOGLE_WEB_CLIENT_ID',
       defaultValue: '1234567890-web123.apps.googleusercontent.com');   // ← Web id
   const String kGoogleIosClientId = String.fromEnvironment('KLORA_GOOGLE_IOS_CLIENT_ID',
       defaultValue: '1234567890-ios456.apps.googleusercontent.com');   // ← iOS id
   ```
   (Or leave the file alone and pass them when building:
   `flutter build apk --dart-define=KLORA_GOOGLE_WEB_CLIENT_ID=...` and, for iPhone,
   `flutter build ipa --dart-define=KLORA_GOOGLE_WEB_CLIENT_ID=... --dart-define=KLORA_GOOGLE_IOS_CLIENT_ID=...`.)
2. Open `app/ios/Runner/Info.plist` and replace the two placeholders:
   - `YOUR_IOS_CLIENT_ID.apps.googleusercontent.com` → the **iOS** client id,
   - `com.googleusercontent.apps.YOUR_IOS_CLIENT_ID` → the **iOS URL scheme**.
3. Android needs nothing else.

## 7. Tell the server

The server only accepts Google sign-ins for the client ids it is told about. Set this environment
variable on the Klora server (in Coolify: the resource → **Environment Variables**), Web id first,
then the iOS id, separated by a comma and no spaces:

```
GOOGLE_CLIENT_IDS=1234567890-web123.apps.googleusercontent.com,1234567890-ios456.apps.googleusercontent.com
```

Then **Redeploy**. To check: open `https://<your server>/api/config` in a browser — it should
include `"google_login":true`.

## 8. Try it

1. Build and run the app on a phone (`flutter run` from `app/`).
2. The sign-in screen now shows **Continue with Google** first, with "Sign in with a password"
   below it.
3. Sign in with a Google account. A new Google account becomes a new client (on an `INVITE_ONLY`
   server the app asks for an invite code first). If a client already has an account with the same
   email, the Google sign-in is linked to it.
4. Trainer / staff accounts are refused in the app on purpose — they use the Klora website.

## If something goes wrong

| What you see | What to check |
|---|---|
| No Google button at all | The id for that platform is empty in `config.dart`, or the server's `/api/config` has no `google_login` (step 7). The Windows desktop build never shows it. |
| "Google sign-in isn't switched on for this server yet" | `GOOGLE_CLIENT_IDS` is not set on the server, or the server was not redeployed. |
| "Google couldn't confirm your account" | The id in `config.dart` is not in the server's `GOOGLE_CLIENT_IDS` (check for typos and stray spaces). |
| Android: the account picker closes straight away, or "isn't set up correctly" | The SHA-1 of the key that signed *this* build is not registered (step 4) — debug and release keys differ — or the package name is wrong, or `kGoogleWebClientId` holds the Android id instead of the Web id. Changes in Google Cloud can take a few minutes to apply. |
| iPhone: crash or error when tapping the button | The `Info.plist` placeholders were not replaced, or the URL scheme does not match the iOS client id. |
| Only some people can sign in | The consent screen is still in "Testing" — publish it (step 2.6). |
