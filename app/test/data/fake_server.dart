// An in-memory stand-in for the API's sync routes, behind package:http's MockClient.

import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klora_app/data/api.dart';
import 'package:klora_app/engine/js.dart';

/// The `screening` read-out a submit answers with, as api/forms.js gives it: null when [form] has
/// no screening questions (a yes/no flagged 'clearance', or the activity minutes by `role`);
/// else `seekGuidance` (a clearance question answered yes) and the APSS weighted `minutes` (light +
/// moderate + 2 × vigorous; null when none was answered).
JMap? screeningOf(JMap form, JMap answers) {
  const weights = {'minLight': 1, 'minModerate': 1, 'minVigorous': 2};
  var screening = false, seek = false, any = false;
  num minutes = 0;
  for (final f in asList(form['fields'])) {
    if (f is! Map) continue;
    final v = answers[f['id']];
    if (f['flag'] == 'clearance') {
      screening = true;
      if (v == true) seek = true;
    }
    final w = weights[f['role']];
    if (w != null) {
      screening = true;
      if (v is num) {
        any = true;
        minutes += w * v;
      }
    }
  }
  return screening ? {'seekGuidance': seek, 'minutes': any ? minutes : null} : null;
}

class FakeServer {
  JMap? state;
  int rev = 0;
  String? wid;
  int widSeq = 0;

  /// Set to make every request fail before an answer (no network).
  bool offline = false;

  /// Set to answer every authenticated request with a 401.
  bool revoked = false;

  /// Answers the next N PUTs with a 409, as if another device wrote first (bumps rev each time).
  int conflicts = 0;
  JMap Function()? conflictState;

  /// Sign-ins answer with an admin (staff) user.
  bool staff = false;

  /// GET /api/exercise-videos (null: a server from before the route, 404).
  Map<String, dynamic>? videos;

  /// The `howto` of GET /api/exercise-videos (null: a server from before the trainer's steps).
  Map<String, dynamic>? howto;

  /// POST /api/client/assignment/accept: the ids asked for, and whether it fails (a 500).
  final List<String> accepts = [];
  bool acceptFails = false;

  /// The client's PB goals: GET /api/client/training lists them, POST /api/client/goal adds or
  /// replaces one of the client's own, POST /api/client/goal/delete removes one (a trainer's goal
  /// is a 403 either way, as in api/training.js).
  List<JMap> goals = [];
  int goalSeq = 0;

  /// The trainer's published forms (GET /api/client/forms; null: a server from before the forms,
  /// 404). POST /api/client/form/submit checks the required fields (a 400 naming the first one
  /// left empty), 404s a form not listed, and keeps the answer as the form's `last`.
  List<JMap>? forms;
  final List<JMap> formPosts = [];

  /// The `onboarded` both answer: set, the client counts as onboarded whatever the forms say; it
  /// also sticks once every onboarding form has been sent.
  bool onboarded = false;

  bool get onboardedNow => onboarded = onboarded || (forms ?? const []).where((f) => f['onboarding'] == true).every((f) => f['last'] is Map);

  /// When set, GET /api/data answers only once it completes (a slow first pull).
  Future<void>? dataGate;

  final List<http.Request> requests = [];
  List<http.Request> get puts => requests.where((r) => r.method == 'PUT').toList();
  List<JMap> get putBodies => puts.map((r) => asMap(jsonDecode(r.body))).toList();

  http.Response _json(int status, Object body) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  late final MockClient client = MockClient((req) async {
    if (offline) throw http.ClientException('offline');
    requests.add(req);
    final key = '${req.method} ${req.url.path}';
    if (key == 'POST /api/login/password') {
      final b = asMap(jsonDecode(req.body));
      if (b['password'] != 'pw') return _json(401, {'error': 'wrong name or password', 'code': 'bad-credentials'});
      return _json(200, {'user': {'id': 'u1', 'name': b['name'], if (staff) 'admin': true}, if (b['token'] == true) 'token': 'tok-1'});
    }
    if (key == 'POST /api/login/google') {
      final b = asMap(jsonDecode(req.body));
      if (b['idToken'] == 'new-person' && b['code'] != 'INV1') return _json(403, {'error': 'a valid invite code is required', 'code': 'invite'});
      if (b['idToken'] != 'g-ok' && b['idToken'] != 'new-person') return _json(401, {'error': 'Google sign-in failed', 'code': 'google-invalid'});
      return _json(200, {'user': {'id': 'u1', 'name': 'Ana', 'admin': staff}, 'token': 'tok-google', 'created': b['idToken'] == 'new-person'});
    }
    if (key == 'POST /api/pair/redeem') {
      final b = asMap(jsonDecode(req.body));
      if (b['code'] != 'ABCD') return _json(400, {'error': 'invalid or expired code', 'code': 'pair-invalid'});
      return _json(200, {'token': 'tok-pair', 'user': {'id': 'u1', 'name': 'Ana', 'admin': staff}});
    }
    if (revoked) return _json(401, {'error': 'not signed in'});
    switch (key) {
      case 'GET /api/me':
        return _json(200, {'user': {'id': 'u1', 'name': 'Ana', 'admin': false}});
      case 'POST /api/logout':
        return _json(200, {'ok': true});
      case 'GET /api/exercise-videos':
        if (videos == null) break;
        return _json(200, {'videos': videos, if (howto != null) 'howto': howto});
      case 'POST /api/client/assignment/accept':
        accepts.add('${asMap(jsonDecode(req.body))['assignmentId']}');
        if (acceptFails) return _json(500, {'error': 'server error'});
        return _json(200, {'assignment': {}});
      case 'GET /api/client/training':
        return _json(200, {'trainer': {'name': 'Chloe'}, 'assignments': <dynamic>[], 'messages': <dynamic>[], 'unread': 0, 'goals': goals});
      case 'POST /api/client/goal':
        final g = asMap(asMap(jsonDecode(req.body))['goal']);
        if (g['ex'] is! String || !['lift', 'reps', 'hold', 'cardio'].contains(g['kind'])) return _json(400, {'error': 'pick an exercise'});
        final i = goals.indexWhere((x) => x['id'] == g['id']);
        if (i >= 0 && goals[i]['by'] == 'trainer') return _json(403, {'error': 'your trainer set this goal'});
        final saved = {...g, 'id': i >= 0 ? g['id'] : 'g${++goalSeq}', 'by': 'client', 'at': 1};
        if (i >= 0) {
          goals[i] = saved;
        } else {
          goals.add(saved);
        }
        return _json(200, {'goal': saved});
      case 'POST /api/client/goal/delete':
        final id = asMap(jsonDecode(req.body))['goalId'];
        final i = goals.indexWhere((x) => x['id'] == id);
        if (i < 0) return _json(404, {'error': 'no such goal'});
        if (goals[i]['by'] == 'trainer') return _json(403, {'error': 'your trainer set this goal'});
        goals.removeAt(i);
        return _json(200, {'ok': true});
      case 'GET /api/client/forms':
        if (forms == null) break;
        return _json(200, {'forms': forms, 'onboarded': onboardedNow});
      case 'POST /api/client/form/submit':
        final b = asMap(jsonDecode(req.body));
        formPosts.add(b);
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
      case 'GET /api/data':
        await dataGate;
        return _json(200, {'state': state, 'rev': rev});
      case 'GET /api/data/rev':
        return _json(200, {'rev': rev, if (wid != null) 'wid': wid});
      case 'PUT /api/data':
        final b = asMap(jsonDecode(req.body));
        if (conflicts > 0) {
          conflicts--;
          rev++;
          wid = 'w${++widSeq}';
          state = {...?conflictState?.call(), '_rev': rev, '_wid': wid};
          return _json(409, {'error': 'conflict', 'rev': rev, 'state': state});
        }
        if (b['baseRev'] != null && b['baseRev'] != rev) return _json(409, {'error': 'conflict', 'rev': rev, 'state': state});
        final s = asMap(b['state']);
        s.remove('active');
        rev++;
        final prevWid = wid;
        wid = 'w${++widSeq}';
        s['_rev'] = rev;
        s['_wids'] = [?prevWid];
        s['_wid'] = wid;
        state = s;
        return _json(200, {'ok': true, 'rev': rev, 'wid': wid});
    }
    return _json(404, {'error': 'not found'});
  });

  Api api(String base, String? token) => Api(base, token: token, client: client);
}
