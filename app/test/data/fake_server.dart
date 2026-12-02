// An in-memory stand-in for the API's sync routes, behind package:http's MockClient.

import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klora_app/data/api.dart';
import 'package:klora_app/engine/js.dart';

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
      return _json(200, {'user': {'id': 'u1', 'name': b['name']}, if (b['token'] == true) 'token': 'tok-1'});
    }
    if (key == 'POST /api/pair/redeem') {
      final b = asMap(jsonDecode(req.body));
      if (b['code'] != 'ABCD') return _json(400, {'error': 'invalid or expired code', 'code': 'pair-invalid'});
      return _json(200, {'token': 'tok-pair', 'user': {'id': 'u1', 'name': 'Ana', 'admin': false}});
    }
    if (revoked) return _json(401, {'error': 'not signed in'});
    switch (key) {
      case 'GET /api/me':
        return _json(200, {'user': {'id': 'u1', 'name': 'Ana', 'admin': false}});
      case 'POST /api/logout':
        return _json(200, {'ok': true});
      case 'GET /api/data':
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
