// "Continue with Google": the phone's side. The google_sign_in plugin (v7) shows Google's account
// picker and hands back an ID token, which the Klora server checks (POST /api/login/google) and
// answers with its own session token. Nothing of Google's is kept on the phone beyond that.
//
// The client ids live in lib/config.dart; setting them up: docs/GOOGLE_SIGN_IN.md.

import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';

import '../config.dart';

/// What the sign-in screen needs from Google. Tests hand in their own.
abstract class GoogleAuth {
  /// Whether the "Continue with Google" button shows: a supported platform with its client id set.
  bool get available;

  /// Google's account picker; the ID token of the account chosen, or null when the person
  /// closed the picker. Anything else that goes wrong throws a [GoogleAuthError].
  Future<String?> idToken();

  /// Forgets the chosen account, so the next sign-in offers the picker again.
  Future<void> signOut();
}

/// A Google sign-in that did not produce an ID token, in words for the person.
class GoogleAuthError implements Exception {
  const GoogleAuthError(this.message);
  final String message;

  @override
  String toString() => message;
}

/// The production [GoogleAuth], backed by `GoogleSignIn.instance`.
class PluginGoogleAuth implements GoogleAuth {
  PluginGoogleAuth({String webClientId = kGoogleWebClientId, String iosClientId = kGoogleIosClientId})
      : _web = webClientId.trim(),
        _ios = iosClientId.trim();

  final String _web, _ios;
  Future<void>? _init;

  static bool get _android => !kIsWeb && Platform.isAndroid;
  static bool get _iOS => !kIsWeb && Platform.isIOS;

  @override
  bool get available => (_android && _web.isNotEmpty) || (_iOS && _ios.isNotEmpty);

  // initialize may run once per app start.
  Future<void> _ready() => _init ??= GoogleSignIn.instance
      .initialize(
        clientId: _iOS ? _ios : null,
        serverClientId: _web.isEmpty ? null : _web,
      )
      .catchError((Object e) {
        _init = null;
        throw e;
      });

  @override
  Future<String?> idToken() async {
    if (!available) throw const GoogleAuthError('Google sign-in isn’t set up in this version of the app.');
    try {
      await _ready();
      final g = GoogleSignIn.instance;
      if (!g.supportsAuthenticate()) throw const GoogleAuthError('Google sign-in doesn’t work on this device.');
      final account = await g.authenticate();
      final token = account.authentication.idToken;
      if (token == null || token.isEmpty) throw const GoogleAuthError('Google didn’t confirm the account. Try again.');
      return token;
    } on GoogleSignInException catch (e) {
      switch (e.code) {
        case GoogleSignInExceptionCode.canceled:
          return null;
        case GoogleSignInExceptionCode.interrupted:
          throw const GoogleAuthError('Google sign-in was interrupted. Try again.');
        case GoogleSignInExceptionCode.clientConfigurationError:
        case GoogleSignInExceptionCode.providerConfigurationError:
          throw const GoogleAuthError('Google sign-in isn’t set up correctly in this app yet. Use your password for now.');
        default:
          throw GoogleAuthError('Google sign-in didn’t work${e.description == null ? '' : ' (${e.description})'}. Try again.');
      }
    }
  }

  @override
  Future<void> signOut() async {
    if (_init == null) return;
    try {
      await GoogleSignIn.instance.signOut();
    } catch (_) {/* nothing to forget */}
  }
}
