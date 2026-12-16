// Test doubles for the UI tests: an in-memory state cache and a MockClient standing in for the
// routes the UI calls (sign-in, the sync basics, the client coaching routes).

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klora_app/data/api.dart';
import 'package:klora_app/data/cache.dart';
import 'package:klora_app/data/session.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/theme/theme.dart';
import 'package:provider/provider.dart';

import '../data/fake_server.dart' show screeningOf;

/// A [StateCache] that keeps nothing (no file IO inside the widget tests' fake async zone).
class MemCache extends StateCache {
  CachedState? last;

  @override
  Future<CachedState?> load() async => last;

  @override
  Future<void> save(CachedState c) async => last = c;

  @override
  Future<void> clear() async => last = null;

  @override
  Future<void> settled() async {}
}

class UiServer {
  JMap training = {'trainer': null, 'assignments': <dynamic>[], 'messages': <dynamic>[], 'unread': 0};
  final List<http.Request> requests = [];
  final List<String> sent = [];

  bool admin = false;

  /// A server code POST /api/register/password is refused with.
  String? registerRefusal;

  /// The account has no e-mail: sign-in and GET /api/me say `needsEmail: true` until
  /// POST /api/account/email succeeds (its bodies go into [emailPosts]; [emailRefusal] is a server
  /// code to refuse the next one with, once).
  bool needsEmail = false;
  final List<JMap> emailPosts = [];
  String? emailRefusal;

  /// The next N GET /api/me fail with a 500.
  int meFailures = 0;

  /// GET /api/exercise-videos (null: a server without the route, 404).
  Map<String, dynamic>? videos;

  /// The `howto` of GET /api/exercise-videos (null: a server from before the trainer's steps).
  Map<String, dynamic>? howto;

  /// True: GET /api/realtime is open, and [emit] sends events down it. False: a 404.
  bool realtime = false;
  final StreamController<String> _live = StreamController<String>.broadcast();

  /// Sends a realtime event to every open GET /api/realtime.
  void emit(String event, Object? data) => _live.add('event: $event\ndata: ${jsonEncode(data)}\n\n');

  /// What the account has of the profile sign-up asks for (sent with the user by sign-in and
  /// GET /api/me); empty or partial, the app asks for it ("Finish your profile"). Every POST
  /// /api/me/profile goes into [profilePosts] and becomes the profile.
  JMap profile = {'firstName': 'Ana', 'lastName': 'Silva', 'dob': '1990-05-06', 'phone': '+61 400 000 000'};
  final List<JMap> profilePosts = [];

  /// What GET /api/config says about Google sign-in.
  bool googleLogin = true;

  /// The answer to POST /api/login/google: a server error code to refuse with, or null to sign in.
  String? googleRefusal;

  /// The booking slots (api/bookings.js, client view): open ones, and this person's own (`by`
  /// 'client' | 'trainer'). Booking moves a slot from [openSlots] to [mySlots]; cancelling moves
  /// it back. [bookRefusal] answers the next book with that server code (once); a `taken` also
  /// takes the slot away, as if someone else had just booked it.
  List<JMap> openSlots = [];
  List<JMap> mySlots = [];
  int bookingLimit = 6;

  /// False: a server from before bookings (GET /api/client/bookings is a 404).
  bool bookingsRoute = true;
  String? bookRefusal;
  final List<String> booked = [];
  final List<String> cancelled = [];

  /// Every POST /api/client/assignment/accept, by assignment id. An accept marks the assignment
  /// in [training] as the server does, unless [acceptFails] (then it is a 500).
  final List<String> accepts = [];
  bool acceptFails = false;

  /// Every goal POSTed to /api/client/goal. Goals live in `training['goals']` (a list there turns
  /// them on, as a server with goals); one `by: 'trainer'` is refused with a 403, as the server
  /// does. [goalRefusal] answers the next save with a 400 and that message (once).
  final List<JMap> goalPosts = [];
  String? goalRefusal;
  int _goalSeq = 0;

  /// The trainer's published forms (GET /api/client/forms; null: a server from before the forms,
  /// 404). Every POST /api/client/form/submit body goes into [formPosts]; it checks the required
  /// fields (a 400 naming the first left empty), 404s a form not listed, and keeps the answer as the
  /// form's `last`. [formRefusal] answers the next submit with a 400 and that message (once).
  /// Both answer `onboarded` ([onboardedNow]); a submit also answers `screening` ([screeningOf]).
  List<JMap>? forms;
  final List<JMap> formPosts = [];
  String? formRefusal;

  /// Set: the client counts as onboarded whatever the forms say (onboarded before a form was made
  /// an onboarding one). It also sticks once every onboarding form has been sent.
  bool onboarded = false;

  /// GET /api/client/forms fails before an answer (no network).
  bool formsOffline = false;

  bool get onboardedNow => onboarded = onboarded || (forms ?? const []).where((f) => f['onboarding'] == true).every((f) => f['last'] is Map);

  http.Response _json(int status, Object body) => http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  late final MockClient client = MockClient((req) async {
    requests.add(req);
    final key = '${req.method} ${req.url.path}';
    switch (key) {
      case 'POST /api/login/password':
        final b = asMap(jsonDecode(req.body));
        if (b['password'] != 'pw') return _json(401, {'error': 'wrong name or password', 'code': 'bad-credentials'});
        return _json(200, {
          'user': {'id': 'u1', 'name': b['name'], ...profile, if (admin) 'admin': true, if (needsEmail) 'needsEmail': true},
          'token': 'tok-1',
        });
      case 'POST /api/register/password':
        final b = asMap(jsonDecode(req.body));
        if (registerRefusal != null) return _json(registerRefusal == 'invite' ? 403 : 409, {'error': registerRefusal, 'code': registerRefusal});
        return _json(200, {'user': {'id': 'u2', 'name': b['name']}, 'token': 'tok-new'});
      case 'POST /api/account/email':
        final b = asMap(jsonDecode(req.body));
        emailPosts.add(b);
        final refusal = emailRefusal;
        if (refusal != null) {
          emailRefusal = null;
          final status = switch (refusal) { 'email-taken' => 409, 'current-wrong' => 403, _ => 400 };
          return _json(status, {'error': refusal, 'code': refusal});
        }
        needsEmail = false;
        return _json(200, {'ok': true, 'email': b['email']});
      case 'POST /api/logout':
        return _json(200, {'ok': true});
      case 'POST /api/login/google':
        final refusal = googleRefusal;
        if (refusal != null) {
          final status = switch (refusal) { 'google-off' => 404, 'google-invalid' => 401, 'busy' => 503, _ => 403 };
          return _json(status, {'error': refusal, 'code': refusal});
        }
        return _json(200, {
          'user': {'id': 'u1', 'name': 'Ana', ...profile, 'admin': admin},
          'token': 'tok-google',
          'created': false,
        });
      case 'GET /api/exercise-videos':
        if (videos == null) return _json(404, {'error': 'not found'});
        return _json(200, {'videos': videos, if (howto != null) 'howto': howto});
      case 'GET /api/config':
        return _json(200, {if (googleLogin) 'google_login': true});
      case 'GET /api/me':
        if (meFailures > 0) {
          meFailures--;
          return _json(500, {'error': 'server error'});
        }
        return _json(200, {
          'user': {'id': 'u1', 'name': 'Ana', ...profile, 'admin': admin, if (needsEmail) 'needsEmail': true},
        });
      case 'POST /api/me/profile':
        final b = asMap(jsonDecode(req.body));
        profilePosts.add(b);
        profile = {...b};
        return _json(200, {'user': {'id': 'u1', 'name': '${b['firstName']} ${b['lastName']}', ...profile, 'admin': admin}});
      case 'GET /api/data':
        return _json(200, {'state': null, 'rev': 0});
      case 'GET /api/data/rev':
        return _json(200, {'rev': 0});
      case 'PUT /api/data':
        return _json(200, {'ok': true, 'rev': 1, 'wid': 'w1'});
      case 'GET /api/client/training':
        return _json(200, training);
      case 'POST /api/client/message':
        final text = asMap(jsonDecode(req.body))['text'] as String;
        sent.add(text);
        final m = {'id': 'm${sent.length + 100}', 'from': 'client', 'text': text, 'at': DateTime.now().millisecondsSinceEpoch};
        (training['messages'] as List).add(m);
        return _json(200, {'message': m});
      case 'GET /api/client/bookings':
        if (!bookingsRoute) return _json(404, {'error': 'not found'});
        return _json(200, {'open': openSlots, 'mine': mySlots, 'limit': bookingLimit});
      case 'POST /api/client/bookings/book':
        final id = asMap(jsonDecode(req.body))['id'];
        final refusal = bookRefusal;
        if (refusal != null) {
          bookRefusal = null;
          if (refusal == 'taken') openSlots.removeWhere((s) => s['id'] == id);
          final status = switch (refusal) { 'missing' => 404, 'past' => 400, 'staff' => 403, _ => 409 };
          return _json(status, {'error': refusal, 'code': refusal});
        }
        final i = openSlots.indexWhere((s) => s['id'] == id);
        if (i < 0) return _json(404, {'error': 'that slot is gone', 'code': 'missing'});
        if (mySlots.length >= bookingLimit) return _json(409, {'error': 'limit', 'code': 'limit'});
        final slot = {...openSlots.removeAt(i), 'by': 'client'};
        mySlots.add(slot);
        booked.add(id as String);
        return _json(200, {'slot': slot});
      case 'POST /api/client/bookings/cancel':
        final id = asMap(jsonDecode(req.body))['id'];
        final i = mySlots.indexWhere((s) => s['id'] == id);
        if (i < 0) return _json(404, {'error': 'no such booking', 'code': 'missing'});
        openSlots.add({...mySlots.removeAt(i)}..remove('by'));
        cancelled.add(id as String);
        return _json(200, {'ok': true});
      case 'POST /api/client/goal':
        final g = asMap(asMap(jsonDecode(req.body))['goal']);
        goalPosts.add(g);
        final refusal = goalRefusal;
        if (refusal != null) {
          goalRefusal = null;
          return _json(400, {'error': refusal});
        }
        final goals = training['goals'] = <dynamic>[...asList(training['goals'])];
        final i = goals.indexWhere((x) => x is Map && x['id'] == g['id']);
        if (i >= 0 && goals[i]['by'] == 'trainer') return _json(403, {'error': 'your trainer set this goal'});
        final saved = {...g, 'id': i >= 0 ? g['id'] : 'g${++_goalSeq}', 'by': 'client', 'at': 1};
        if (i >= 0) {
          goals[i] = saved;
        } else {
          goals.add(saved);
        }
        return _json(200, {'goal': saved});
      case 'POST /api/client/goal/delete':
        final id = asMap(jsonDecode(req.body))['goalId'];
        final goals = training['goals'] = <dynamic>[...asList(training['goals'])];
        final i = goals.indexWhere((x) => x is Map && x['id'] == id);
        if (i < 0) return _json(404, {'error': 'no such goal'});
        if (goals[i]['by'] == 'trainer') return _json(403, {'error': 'your trainer set this goal'});
        goals.removeAt(i);
        return _json(200, {'ok': true});
      case 'GET /api/client/forms':
        if (formsOffline) throw http.ClientException('offline');
        if (forms == null) return _json(404, {'error': 'not found'});
        return _json(200, {'forms': forms, 'onboarded': onboardedNow});
      case 'POST /api/client/form/submit':
        final b = asMap(jsonDecode(req.body));
        formPosts.add(b);
        final refusal = formRefusal;
        if (refusal != null) {
          formRefusal = null;
          return _json(400, {'error': refusal});
        }
        final form = forms?.where((f) => f['id'] == b['formId']).firstOrNull;
        if (form == null) return _json(404, {'error': 'that form is not open'});
        final answers = asMap(b['answers']);
        for (final f in asList(form['fields'])) {
          final v = answers[f['id']];
          if (f['required'] == true && (v == null || v == '' || (v is List && v.isEmpty))) {
            return _json(400, {'error': '“${f['label']}” needs an answer'});
          }
        }
        final response = {'id': 'fr${formPosts.length}', 'formId': form['id'], 'title': form['title'], 'answers': answers, 'at': 1000 + formPosts.length};
        form['last'] = {'id': response['id'], 'at': response['at'], 'answers': answers};
        return _json(200, {'response': response, 'onboarded': onboardedNow, 'screening': screeningOf(form, answers)});
      case 'POST /api/client/assignment/accept':
        final id = asMap(jsonDecode(req.body))['assignmentId'];
        accepts.add('$id');
        if (acceptFails) return _json(500, {'error': 'server error'});
        final a = asList(training['assignments']).whereType<Map>().where((x) => x['id'] == id).firstOrNull;
        if (a == null) return _json(404, {'error': 'no such assignment'});
        a['accepted'] ??= DateTime.now().millisecondsSinceEpoch;
        return _json(200, {'assignment': a});
    }
    return _json(404, {'error': 'not found'});
  });

  Api api(String base, String? token) => Api(base, token: token, client: _UiClient(this));
}

/// [UiServer.client], with GET /api/realtime as a stream of the events [UiServer.emit] sends.
class _UiClient extends http.BaseClient {
  _UiClient(this.server);
  final UiServer server;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    if (request.method == 'GET' && request.url.path == '/api/realtime') {
      server.requests.add(http.Request(request.method, request.url));
      if (!server.realtime) return http.StreamedResponse(const Stream.empty(), 404);
      return http.StreamedResponse(server._live.stream.map(utf8.encode), 200, headers: {'content-type': 'text/event-stream'});
    }
    return server.client.send(request);
  }
}

/// A store against [server]; signed in as Ana at https://gym.test when [signedIn] (call
/// `store.boot()` — inside `tester.runAsync` — to load the session).
Future<AppStore> makeStore(UiServer server, {bool signedIn = false}) async {
  final kv = MemoryKeyValue();
  final session = SessionStore(kv);
  if (signedIn) {
    await session.save(server: 'https://gym.test', token: 'tok', user: {'id': 'u1', 'name': 'Ana', ...server.profile});
  }
  return AppStore(api: server.api, session: session, cache: MemCache(), debounce: Duration.zero, backoff: const []);
}

/// [child] in a themed MaterialApp under the store's provider.
Widget wrap(AppStore store, Widget child, {ThemeMode mode = ThemeMode.light}) => ChangeNotifierProvider<AppStore>.value(
  value: store,
  child: MaterialApp(theme: kloraLight(), darkTheme: kloraDark(), themeMode: mode, home: child),
);

/// A phone-sized test view (390 × 844 logical px, 3x).
void phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1170, 2532);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
}
