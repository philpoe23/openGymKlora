// Build-time settings of the app.

/// The Klora server this build signs in to, so a client never types an address.
///
/// Set at build time, without touching code:
///   flutter build apk --dart-define=KLORA_SERVER=https://klora.example.com
///   flutter run --dart-define=KLORA_SERVER=http://10.0.2.2:8080   (a local server, emulator)
///
/// An empty value brings back the address field on the sign-in screen.
const String kDefaultServer = String.fromEnvironment('KLORA_SERVER', defaultValue: 'https://klora.emeraldapps.com.au');

/* ------------------------------------------------------------------ Google sign-in */
//
// "Continue with Google" on the sign-in screen. Step by step: docs/GOOGLE_SIGN_IN.md. Both are
// OAuth client ids from the Google Cloud console (APIs & Services → Credentials), of the form
// `1234567890-abc123.apps.googleusercontent.com`. Paste them between the quotes below, or pass
// them at build time instead of editing this file:
//   flutter build apk --dart-define=KLORA_GOOGLE_WEB_CLIENT_ID=1234-abc.apps.googleusercontent.com
//
// While the one a platform needs is empty, and on platforms Google sign-in does not run on (the
// Windows desktop build), the button stays hidden and the password sign-in shows instead.

/// The "Web application" OAuth client id — the SAME id the Klora server lists first in its
/// GOOGLE_CLIENT_IDS. Android needs it (the Google account's ID token is issued for it, so the
/// server accepts it); iOS sends it too.
const String kGoogleWebClientId = String.fromEnvironment('KLORA_GOOGLE_WEB_CLIENT_ID', defaultValue: '714049815918-almaeu6ce8ld94sovekeuaffb7ro3m66.apps.googleusercontent.com');

/// The "iOS" OAuth client id (bundle id klora.emeraldapps.com.au). Needed on iPhone only; it also goes
/// in ios/Runner/Info.plist (GIDClientID and the reversed id URL scheme) and in the server's
/// GOOGLE_CLIENT_IDS. The Android client id is never typed anywhere: Google recognises the app
/// by its package name and signing certificate.
const String kGoogleIosClientId = String.fromEnvironment('KLORA_GOOGLE_IOS_CLIENT_ID', defaultValue: '714049815918-t5pqi20lqmqu0mf8jdshkst3b7ldd1rs.apps.googleusercontent.com');
