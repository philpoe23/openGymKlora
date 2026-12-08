// Where the app keeps its connection: the server's address, the session token, and the signed-in
// user (so a start without network still knows who is signed in). The token lives in the
// platform's secure storage (Keychain / Android Keystore); tests use [MemoryKeyValue].

import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../engine/js.dart';

abstract class KeyValue {
  Future<String?> read(String k);

  /// Writes [v]; null deletes the key.
  Future<void> write(String k, String? v);
}

class SecureKeyValue implements KeyValue {
  SecureKeyValue([FlutterSecureStorage? storage]) : _s = storage ?? const FlutterSecureStorage();
  final FlutterSecureStorage _s;

  @override
  Future<String?> read(String k) => _s.read(key: k);

  @override
  Future<void> write(String k, String? v) => v == null ? _s.delete(key: k) : _s.write(key: k, value: v);
}

class MemoryKeyValue implements KeyValue {
  final Map<String, String> data = {};

  @override
  Future<String?> read(String k) async => data[k];

  @override
  Future<void> write(String k, String? v) async {
    if (v == null) {
      data.remove(k);
    } else {
      data[k] = v;
    }
  }
}

class Session {
  final String? server;
  final String? token;
  final JMap? user;
  const Session({this.server, this.token, this.user});

  bool get signedIn => server != null && token != null;
}

class SessionStore {
  SessionStore([KeyValue? kv]) : kv = kv ?? SecureKeyValue();
  final KeyValue kv;

  static const kServer = 'klora_server';
  static const kToken = 'klora_token';
  static const kUser = 'klora_user';

  Future<Session> load() async {
    final server = await kv.read(kServer);
    final token = await kv.read(kToken);
    final rawUser = await kv.read(kUser);
    JMap? user;
    if (rawUser != null) {
      try {
        final u = jsonDecode(rawUser);
        if (u is Map) user = asMap(u);
      } catch (_) {/* a broken entry is no user */}
    }
    return Session(server: server, token: token, user: user);
  }

  Future<void> save({required String server, required String token, JMap? user}) async {
    await kv.write(kServer, server);
    await kv.write(kToken, token);
    await kv.write(kUser, user == null ? null : jsonEncode(user));
  }

  Future<void> saveToken(String token) => kv.write(kToken, token);

  /// The server refused the token (401): it goes, the address and the user stay so the sign-in
  /// screen can offer the same account again.
  Future<void> clearToken() => kv.write(kToken, null);
  Future<void> saveUser(JMap? user) => kv.write(kUser, user == null ? null : jsonEncode(user));

  /// Signed out: the token and user go, the server address stays for the next sign-in. The
  /// onboarding draft goes too: health answers are not left on a phone nobody is signed in to.
  Future<void> clear() async {
    await kv.write(kToken, null);
    await kv.write(kUser, null);
    await kv.write(kIntake, null);
    await kv.write(kVideos, null);
    await kv.write(kHowto, null);
  }

  static const kVideos = 'klora_videos';

  /// The trainer's video links last read from the server (exercise id → url), so they show
  /// before the network answers and without one.
  Future<Map<String, String>> loadVideos() async {
    final raw = await kv.read(kVideos);
    if (raw == null) return {};
    try {
      final m = jsonDecode(raw);
      if (m is Map) return {for (final e in m.entries) if (e.value is String) '${e.key}': e.value as String};
    } catch (_) {/* a broken entry is none */}
    return {};
  }

  Future<void> saveVideos(Map<String, String> videos) => kv.write(kVideos, jsonEncode(videos));

  static const kHowto = 'klora_howto';

  /// The trainer's own "How to" steps last read from the server (exercise id → steps), kept like
  /// her video links.
  Future<Map<String, List<String>>> loadHowto() async {
    final raw = await kv.read(kHowto);
    if (raw == null) return {};
    try {
      final m = jsonDecode(raw);
      if (m is Map) {
        final out = <String, List<String>>{};
        for (final e in m.entries) {
          final v = e.value;
          if (v is! List) continue;
          final steps = [for (final s in v) if (s is String && s.trim().isNotEmpty) s];
          if (steps.isNotEmpty) out['${e.key}'] = List.unmodifiable(steps);
        }
        return out;
      }
    } catch (_) {/* a broken entry is none */}
    return {};
  }

  Future<void> saveHowto(Map<String, List<String>> howto) => kv.write(kHowto, jsonEncode(howto));

  static const kIntake = 'klora_intake';

  /// This device's onboarding record for [uid]: whether the forms were sent, and the unsent draft.
  Future<({bool done, JMap? draft})> loadIntake(String uid) async {
    final raw = await kv.read(kIntake);
    if (raw == null) return (done: false, draft: null);
    try {
      final m = jsonDecode(raw);
      if (m is Map && m['uid'] == uid) {
        final d = m['draft'];
        return (done: m['done'] == true, draft: d is Map ? asMap(d) : null);
      }
    } catch (_) {/* a broken entry is no record */}
    return (done: false, draft: null);
  }

  Future<void> saveIntake(String uid, {required bool done, JMap? draft}) =>
      kv.write(kIntake, jsonEncode({'uid': uid, 'done': done, 'draft': ?draft}));
}
