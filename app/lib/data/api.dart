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
import 'bookings.dart';
import 'photos.dart';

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

  /// POST /api/register/password `{firstName, lastName, dob, phone, name, email, password, token: true}`
  /// → `{user, token}`: a new client profile, signed in. `name` ("First Last") is for a server
  /// from before the split name.
  Future<JMap> registerPassword(String firstName, String lastName, String dob, String phone, String email, String password) async {
    final r = await _send('POST', '/api/register/password',
        body: {
          'firstName': firstName,
          'lastName': lastName,
          'dob': dob,
          'phone': phone,
          'name': '$firstName $lastName'.trim(),
          'email': email,
          'password': password,
          'token': true,
        },
        auth: false);
    if (r['token'] is! String || r['user'] is! Map) {
      throw ApiError(200, 'bad-response', 'This server does not support creating an account in the app yet.', r);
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

  /// POST /api/login/google `{idToken, code?}` → `{user, token, created}`. [idToken] is the ID
  /// token Google issued on this phone; [code] an invite code, which only an invite-only server
  /// asks for (403 `invite`) and only for a new account. Other refusals: 404 `google-off` (the
  /// server has no Google client ids), 401 `google-invalid`, 403 `staff-account` / `disabled`,
  /// 503 `busy` (the server could not reach Google).
  Future<JMap> loginGoogle(String idToken, {String? code}) async {
    final c = code?.trim();
    final r = await _send('POST', '/api/login/google',
        body: {'idToken': idToken, if (c != null && c.isNotEmpty) 'code': c}, auth: false);
    if (r['token'] is! String || r['user'] is! Map) {
      throw ApiError(200, 'bad-response', 'This server does not support Google sign-in yet.', r);
    }
    return r;
  }

  /// GET /api/config — the server's public switches (`google_login: true` when Google sign-in is
  /// set up there). No session needed.
  Future<JMap> config() => _send('GET', '/api/config', auth: false);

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

  /// POST /api/account/email `{email, current}` → `{ok, email}`. An account made before e-mail
  /// became the sign-in (needsEmail) adds one here; [current] is its password. Refusals:
  /// 400 `email-invalid`, 409 `email-taken`, 403 `current-wrong`.
  Future<JMap> addEmail(String email, String current) =>
      _send('POST', '/api/account/email', body: {'email': email.trim(), 'current': current});

  /// POST /api/me/profile `{firstName, lastName, dob, phone}` → `{user}`: "Finish your profile".
  /// Refusals: 400 `missing`, `dob-invalid`, `phone-invalid`.
  Future<JMap> saveProfile(String firstName, String lastName, String dob, String phone) =>
      _send('POST', '/api/me/profile', body: {'firstName': firstName, 'lastName': lastName, 'dob': dob, 'phone': phone});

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

  /// POST /api/client/goal `{goal}` → `{goal}`: adds a PB goal, or replaces one of the client's
  /// own by `goal.id` (engine/goals.dart). Refusals: 403 for a goal the trainer set, 400 for bad
  /// input; the server's `error` is the [ApiError.message].
  Future<JMap> setGoal(JMap goal) => _send('POST', '/api/client/goal', body: {'goal': goal});

  /// POST /api/client/goal/delete `{goalId}` → `{ok: true}`. Refusals: 403 for a goal the trainer
  /// set, 404 when it is gone.
  Future<JMap> deleteGoal(String id) => _send('POST', '/api/client/goal/delete', body: {'goalId': id});

  /// GET /api/client/forms → the trainer's published forms (api/forms.js `clientForms`): `{id,
  /// title, description, fields, repeat, updated, onboarding, builtin, last: null | {id, at,
  /// answers}}`, the onboarding ones first in the order they are filled in, then the rest; and
  /// `onboarded`, whether the client has sent every onboarding form once (false when the server
  /// does not say). Entries that are not a form with an id are dropped. A server from before the
  /// forms answers 404.
  Future<({List<JMap> forms, bool onboarded})> forms() async {
    final r = await _send('GET', '/api/client/forms');
    final list = r['forms'];
    return (
      forms: list is! List
          ? const <JMap>[]
          : [
              for (final f in list)
                if (f is Map && f['id'] is String) asMap(f),
            ],
      onboarded: r['onboarded'] == true,
    );
  }

  /// POST /api/client/form/submit `{formId, answers}` → `{response, onboarded, screening}`:
  /// `screening` is `{seekGuidance, minutes}` when the answers include screening questions, else
  /// null. Refusals: 400 naming a required field left empty or a number out of range (the server's
  /// `error` is the [ApiError.message]), 404 when the form was unpublished or deleted.
  Future<JMap> submitForm(String formId, JMap answers) =>
      _send('POST', '/api/client/form/submit', body: {'formId': formId, 'answers': answers});

  /// GET /api/realtime — the server-sent-events stream (api/realtime.js), held open. The response
  /// headers are waited for with [timeout]; the body is not, it is meant never to end. A 401
  /// (signed out) or 404 (a server from before realtime) is an [ApiError]. See realtime.dart.
  Future<http.StreamedResponse> openRealtime() async {
    final req = http.Request('GET', Uri.parse('$baseUrl/api/realtime'));
    req.headers['Accept'] = 'text/event-stream';
    if (token != null) req.headers['Authorization'] = 'Bearer $token';
    final http.StreamedResponse res;
    try {
      res = await _client.send(req).timeout(timeout);
    } on TimeoutException {
      throw const ApiError(0, 'timeout', 'The server did not answer in time.');
    } catch (e) {
      throw ApiError(0, 'network', 'Could not reach the server: $e');
    }
    if (res.statusCode != 200) {
      unawaited(res.stream.drain<void>().catchError((_) {}));
      throw ApiError(res.statusCode, res.statusCode == 401 ? 'auth' : 'http', 'HTTP ${res.statusCode}');
    }
    return res;
  }

  /* ------------------------------------------------------------------ bookings (bookings.dart) */

  /// GET /api/client/bookings → the open slots ahead, this person's upcoming bookings and how many
  /// they may hold at once.
  Future<ClientBookings> clientBookings() async => ClientBookings.fromJson(await _send('GET', '/api/client/bookings'));

  /// POST /api/client/bookings/book `{id}` → `{slot}`, the slot as booked (null when the answer
  /// carries none). Refusals: 404 `missing`, 400 `past`, 409 `taken` (someone just booked it) or
  /// `limit` (already holding the most bookings at once), 403 `staff`.
  Future<BookingSlot?> book(String id) async {
    final r = await _send('POST', '/api/client/bookings/book', body: {'id': id});
    return BookingSlot.fromJson(r['slot']);
  }

  /// POST /api/client/bookings/cancel `{id}`. Refusals: 400 `past`, 404 (no such booking of theirs).
  Future<void> cancelBooking(String id) async {
    await _send('POST', '/api/client/bookings/cancel', body: {'id': id});
  }

  /* ------------------------------------------------------------------ progress photos */

  /// GET /api/client/photos → the person's progress photos, newest first.
  Future<List<ProgressPhoto>> photos() async {
    final r = await _send('GET', '/api/client/photos');
    final list = r['photos'];
    return list is List ? list.map(ProgressPhoto.fromJson).whereType<ProgressPhoto>().toList() : <ProgressPhoto>[];
  }

  /// POST /api/client/photos?d=&note= with the image itself as the body → the photo as stored.
  /// Refusals: 413 (too large), 409 `full`, 400 (not a JPEG, PNG or WebP).
  Future<ProgressPhoto> addPhoto(List<int> bytes, {required String day, String note = '', String mime = 'image/jpeg'}) async {
    final q = Uri(queryParameters: {'d': day, if (note.trim().isNotEmpty) 'note': note.trim()}).query;
    final r = await _send('POST', '/api/client/photos?$q', raw: bytes, rawType: mime, sendTimeout: const Duration(seconds: 90));
    final p = ProgressPhoto.fromJson(r['photo']);
    if (p == null) throw ApiError(200, 'bad-response', 'The server did not keep the photo.', r);
    return p;
  }

  /// POST /api/client/photos/delete `{id}`.
  Future<void> deletePhoto(String id) async {
    await _send('POST', '/api/client/photos/delete', body: {'id': id});
  }

  /// The address of one photo's bytes (GET /api/client/photo?id=), to load with [authHeaders].
  String photoUrl(String id) => '$baseUrl/api/client/photo?id=${Uri.encodeQueryComponent(id)}';

  /* ------------------------------------------------------------------ the trainer's videos */

  /// GET /api/exercise-videos → exercise id → the trainer's own video link, shown in place of the
  /// built-in demo. Entries that are not an http(s) link are dropped.
  Future<Map<String, String>> exerciseVideos() async => (await exerciseExtras()).videos;

  /// GET /api/exercise-videos, all of it: `videos` (exercise id → the trainer's video link, see
  /// [exerciseVideos]) and `howto` (exercise id → her own "How to" steps, shown in place of the
  /// built-in ones). A server from before the steps sends no `howto`: none.
  Future<({Map<String, String> videos, Map<String, List<String>> howto})> exerciseExtras() async {
    final r = await _send('GET', '/api/exercise-videos');
    final v = r['videos'];
    final videos = <String, String>{};
    if (v is Map) {
      for (final e in v.entries) {
        final url = e.value;
        if (url is String && isWebLink(url)) videos['${e.key}'] = url;
      }
    }
    final h = r['howto'];
    final howto = <String, List<String>>{};
    if (h is Map) {
      for (final e in h.entries) {
        final steps = howtoSteps(e.value);
        if (steps != null) howto['${e.key}'] = steps;
      }
    }
    return (videos: videos, howto: howto);
  }

  /// A list of "How to" steps as the server sends it: the non-blank strings, trimmed; null when
  /// there are none (no steps is the built-in ones).
  static List<String>? howtoSteps(dynamic raw) {
    if (raw is! List) return null;
    final out = [
      for (final s in raw)
        if (s is String && s.trim().isNotEmpty) s.trim(),
    ];
    return out.isEmpty ? null : List.unmodifiable(out);
  }

  /// An absolute http(s) address.
  static bool isWebLink(String url) {
    final u = Uri.tryParse(url.trim());
    return u != null && (u.scheme == 'https' || u.scheme == 'http') && u.host.isNotEmpty;
  }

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

  Future<JMap> _send(
    String method,
    String path, {
    Object? body,
    bool auth = true,
    List<int>? raw,
    String? rawType,
    Duration? sendTimeout,
  }) async {
    final req = http.Request(method, Uri.parse('$baseUrl$path'));
    req.headers['Accept'] = 'application/json';
    final timeout = sendTimeout ?? this.timeout;
    if (raw != null) {
      req.headers['Content-Type'] = rawType ?? 'application/octet-stream';
      req.bodyBytes = raw;
    } else if (body != null) {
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
