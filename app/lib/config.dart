// Build-time settings of the app.

/// The Klora server this build signs in to, so a client never types an address.
///
/// Set at build time, without touching code:
///   flutter build apk --dart-define=KLORA_SERVER=https://klora.example.com
///   flutter run --dart-define=KLORA_SERVER=http://10.0.2.2:8080   (a local server, emulator)
///
/// An empty value brings back the address field on the sign-in screen.
const String kDefaultServer = String.fromEnvironment('KLORA_SERVER', defaultValue: 'https://klora.emeraldapps.com.au');
