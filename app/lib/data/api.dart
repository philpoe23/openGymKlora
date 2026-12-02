// HTTP client for the openGym/Klora API — the Dart side of frontend/src/lib/api.js (+ the client
// calls of frontend/src/lib/trainer.js).
//
// Every route answers JSON. A non-2xx answer becomes an [ApiError] carrying the status, the
// server's stable `code` and the parsed body (a 409 from PUT /api/data carries the server's
// document there, which [Api.putData] turns into a [PutConflict]). No HTTP answer at all — no
// network, DNS, a timeout — is an [ApiError] with status 0 ([ApiError.isNetwork]), the way the
// web's errors carry no status. A 2xx whose body is not a JSON object is someone else's answer
// (a proxy's login page) and is an error too ('bad-response'), never read as an empty success.
//
// The app authenticates with `Authorization: Bearer <token>` (the same signed session payload the
// web's cookie carries). GET /api/me renews a token past half its life: the answer then carries
// `token`, which is handed to [Api.onToken] for the session store to save in place of the old one.

import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../engine/js.dart';

class ApiError implements Exception {
  /// HTTP status; 0 when no HTTP answer came back at all (network failure, timeout).
  final int status;

  /// The server's stable error code (`bad-credentials`, `pair-invalid`, `disabled`, …), or one of
  /// the client's own: `network`, `timeout`, `bad-response`.
  final String? code;
  final String message;

  /// The parsed JSON body of the refusal (`{}` when there was none).
  final dynamic body;

  const ApiError(this.status, this.code, this.message, [this.body]);

  bool get isNetwork => status == 0;
  bool get isAuth => status == 401;

  @override
  String toString() => 'ApiError($status, $code): $message';
}

/// The answer to a PUT /api/data.
sealed class PutResult {
  const PutResult();
}

/// The write landed as revision [rev]; [wid] is the stored document's write id (null on a server
/// from before write ids; [rev] is null on one from before revisions).
class PutOk extends PutResult {
  final int? rev;
  final String? wid;
  const PutOk(this.rev, this.wid);
}

/// Another device wrote since `baseRev`: the server's current document and revision.
class PutConflict extends PutResult {
  final int rev;
  final JMap state;
  const PutConflict(this.rev, this.state);
}

class Api {
  Api(String baseUrl, {this.token, http.Client? client, this.timeout = const Duration(seconds: 15), this.onToken})
      : baseUrl = normalizeBase(baseUrl) ?? baseUrl,
        _client = client ?? http.Client();

  /// The server's origin, e.g. `https://gym.example.com` (no trailing slash, no path).
  String baseUrl;
  String? token;
  final Duration timeout;

  /// Called with a renewed session token (GET /api/me past half the token's life). The caller
  /// saves it; [token] is already switched over when this runs.
  void Function(String token)? onToken;

  final http.Client _client;

  /// `normalizeServerUrl` of frontend/src/lib/remote.js: trims, adds a scheme when none was typed,
  /// and keeps only the origin. Null for something that is not an address. The added scheme is
  /// `https://`, except for a local or LAN address (localhost, 10.x, 172.16–31.x, 192.168.x, *.local)
  /// — a server on the home network is plain http, and https there would never connect.
  static String? normalizeBase(String raw) {
    final s = raw.trim();
    if (s.isEmpty) return null;
    final hasScheme = RegExp(r'^[a-z][a-z0-9+.-]*://', caseSensitive: false).hasMatch(s);
    var u = Uri.tryParse(hasScheme ? s : 'https://$s');
    if (u == null || u.host.isEmpty) return null;
    if (!hasScheme && isLocalHost(u.host)) u = u.replace(scheme: 'http');
    return u.origin;
  }

  /// A host on this machine or the local network.
  static bool isLocalHost(String host) {
    final h = host.toLowerCase();
    if (h == 'localhost' || h.endsWith('.local') || h == '::1') return true;
    final m = RegExp(r'^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$').firstMatch(h);
    if (m == null) return false;
    final a = int.parse(m.group(1)!), b = int.parse(m.group(2)!);
    return a == 10 || a == 127 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
  }

  /// Headers for a request the app makes outside this class (an `Image.network` of a media file).
  Map<String, String> get authHeaders => {if (token != null) 'Authorization': 'Bearer $token'};

  void close() => _client.close();

  /* ------------------------------------------------------------------ auth */

  /// POST /api/login/password `{name, password, token: true}` → `{user, token}`. `name` is
  /// whatever was typed in "Name or e-mail" (the server matches an "@" against the e-mail).
  Future<JMap> loginPassword(String name, String password) async {
    final r = await _send('POST', '/api/login/password', body: {'name': name, 'password': password, 'token': true});
    if (r['token'] is! String || r['user'] is! Map) {
      throw ApiError(200, 'bad-response', 'This server does not support app sign-in yet.', r);
    }
    return r;
  }

  /// POST /api/pair/redeem `{code}` → `{token, user: {id, name, admin}}`. The code is the
  /// credential; no session needed. A wrong/spent/expired code is a 400 `pair-invalid`.
  Future<JMap> pairRedeem(String code) async {
    final r = await _send('POST', '/api/pair/redeem', body: {'code': code.trim()}, auth: false);
    if (r['token'] is! String || r['user'] is! Map) {
      throw ApiError(200, 'bad-response', 'The server answered with something other than openGym data.', r);
    }
    return r;
  }

  /// GET /api/me → `{user}` (and `token` when the server renewed it, see [onToken]).
  Future<JMap> me() async {
    final r = await _send('GET', '/api/me');
    final t = r['token'];
    if (t is String && t.isNotEmpty) {
      token = t;
      onToken?.call(t);
    }
    return r;
  }

  /// POST /api/logout. With a Bearer token there is nothing for the server to clear (the token
  /// is not revocable on its own); the call only records the sign-out in the audit log.
  Future<void> logout() async {
    await _send('POST', '/api/logout', body: const <String, dynamic>{});
  }

  /* ------------------------------------------------------------------ state */

  /// GET /api/data → `{state, rev}`; `state` is null for a profile that has never been written.
  Future<({JMap? state, int rev, String? wid})> getData() async {
    final r = await _send('GET', '/api/data');
    final st = r['state'];
    final state = st is Map ? asMap(st) : null;
    final wid = state?['_wid'];
    return (state: state, rev: _int(r['rev']), wid: wid is String ? wid : null);
  }

  /// GET /api/data/rev → `{rev, wid?}`.
  Future<({int rev, String? wid})> getRev() async {
    final r = await _send('GET', '/api/data/rev');
    final wid = r['wid'];
    return (rev: _int(r['rev']), wid: wid is String ? wid : null);
  }

  /// PUT /api/data `{state, stamped, baseRev?, baseWid?}`. Without [baseRev] the write replaces
  /// whatever the server holds. `stamped`: this client stamps its own changes (sync-merge
  /// stampChange); false asks the server to stamp them (api/sync-stamps.js), as for an older app.
  Future<PutResult> putData(JMap state, {int? baseRev, String? baseWid, bool stamped = true}) async {
    final body = <String, dynamic>{
      'state': state,
      'stamped': stamped,
      'baseRev': ?baseRev,
      if (baseRev != null && baseWid != null) 'baseWid': baseWid,
    };
    try {
      final r = await _send('PUT', '/api/data', body: body);
      final wid = r['wid'];
      return PutOk(r['rev'] == null ? null : _int(r['rev']), wid is String ? wid : null);
    } on ApiError catch (e) {
      final b = e.body;
      if (e.status == 409 && b is Map) {
        final st = b['state'];
        return PutConflict(_int(b['rev']), st is Map ? asMap(st) : <String, dynamic>{});
      }
      rethrow;
    }
  }

  /* ------------------------------------------------------------------ coach (client side) */

  /// GET /api/client/training (`?read=1` marks the thread as read by the client) →
  /// `{trainer: {name}|null, ...clientView}`.
  Future<JMap> clientTraining({bool read = false}) => _send('GET', '/api/client/training${read ? '?read=1' : ''}');

  /// POST /api/client/assignment/accept `{assignmentId}` → `{assignment}`.
  Future<JMap> acceptAssignment(String id) => _send('POST', '/api/client/assignment/accept', body: {'assignmentId': id});

  /// POST /api/client/message `{text}` → `{message}`.
  Future<JMap> sendMessage(String text) => _send('POST', '/api/client/message', body: {'text': text});

  /* ------------------------------------------------------------------ onboarding forms */

  /// GET /api/client/intake → `{intake: {answers, at} | null}`. A server from before the forms
  /// answers 404.
  Future<JMap> getIntake() => _send('GET', '/api/client/intake');

  /// POST /api/client/intake `{answers}` → `{intake, assessment}`. Something essential missing is
  /// a 400 `intake-incomplete` whose message says what.
  Future<JMap> sendIntake(JMap answers) => _send('POST', '/api/client/intake', body: {'answers': answers});

  /* ------------------------------------------------------------------ media */

  /// Absolute URL of a media file. A bare sha-256 hash is an uploaded file (GET /api/media/{hash},
  /// Bearer-authenticated: pass [authHeaders]); an absolute URL is returned as is; any other path
  /// is resolved against the server (the built-in exercise media nginx serves under /media/).
  String mediaUrl(String path) {
    if (RegExp(r'^[0-9a-f]{64}$').hasMatch(path)) return '$baseUrl/api/media/$path';
    if (RegExp(r'^[a-z][a-z0-9+.-]*://', caseSensitive: false).hasMatch(path)) return path;
    return path.startsWith('/') ? '$baseUrl$path' : '$baseUrl/$path';
  }

  /* ------------------------------------------------------------------ transport */

  Future<JMap> _send(String method, String path, {Object? body, bool auth = true}) async {
    final req = http.Request(method, Uri.parse('$baseUrl$path'));
    req.headers['Accept'] = 'application/json';
    if (body != null) {
      req.headers['Content-Type'] = 'application/json';
      req.body = jsonEncode(body);
    }
    if (auth && token != null) req.headers['Authorization'] = 'Bearer $token';
    http.Response res;
    try {
      res = await http.Response.fromStream(await _client.send(req).timeout(timeout)).timeout(timeout);
    } on TimeoutException {
      throw const ApiError(0, 'timeout', 'The server did not answer in time.');
    } on ApiError {
      rethrow;
    } catch (e) {
      throw ApiError(0, 'network', 'Could not reach the server: $e');
    }
    dynamic data;
    var parsed = true;
    try {
      data = jsonDecode(utf8.decode(res.bodyBytes));
    } catch (_) {
      parsed = false;
    }
    final obj = parsed && data is Map ? asMap(data) : null;
    if (res.statusCode < 200 || res.statusCode >= 300) {
      final err = obj?['error'];
      final code = obj?['code'];
      throw ApiError(
        res.statusCode,
        code is String ? code : (res.statusCode == 401 ? 'auth' : 'http'),
        err is String ? err : 'HTTP ${res.statusCode}',
        obj ?? <String, dynamic>{},
      );
    }
    if (obj == null) {
      throw ApiError(res.statusCode, 'bad-response', 'The server answered with something other than openGym data.');
    }
    return obj;
  }

  static int _int(dynamic v) => v is num ? v.toInt() : (int.tryParse('$v') ?? 0);
}
