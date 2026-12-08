import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klora_app/data/api.dart';

http.Response json(int status, Object body) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

void main() {
  test('sends the Bearer token and JSON body', () async {
    late http.Request seen;
    final api = Api('https://gym.example.com/', token: 'tok', client: MockClient((req) async {
      seen = req;
      return json(200, {'ok': true, 'rev': 4, 'wid': 'abc'});
    }));
    final r = await api.putData({'unit': 'kg'}, baseRev: 3, baseWid: 'xyz');
    expect(seen.headers['Authorization'], 'Bearer tok');
    expect(seen.url.toString(), 'https://gym.example.com/api/data');
    expect(seen.method, 'PUT');
    expect(jsonDecode(seen.body), {'state': {'unit': 'kg'}, 'stamped': true, 'baseRev': 3, 'baseWid': 'xyz'});
    expect(r, isA<PutOk>().having((p) => p.rev, 'rev', 4).having((p) => p.wid, 'wid', 'abc'));
  });

  test('no Authorization header without a token', () async {
    late http.Request seen;
    final api = Api('gym.example.com', client: MockClient((req) async {
      seen = req;
      return json(200, {'token': 't', 'user': {'id': 'u1'}});
    }));
    expect(api.baseUrl, 'https://gym.example.com');
    await api.pairRedeem(' abcd ');
    expect(seen.headers.containsKey('Authorization'), isFalse);
    expect(jsonDecode(seen.body), {'code': 'abcd'});
  });

  test('a bare address is https, except a local/LAN one, which is http', () {
    expect(Api.normalizeBase('gym.example.com/app'), 'https://gym.example.com');
    expect(Api.normalizeBase('192.168.1.76:8080'), 'http://192.168.1.76:8080');
    expect(Api.normalizeBase('10.0.2.2:8080'), 'http://10.0.2.2:8080');
    expect(Api.normalizeBase('172.20.0.5'), 'http://172.20.0.5');
    expect(Api.normalizeBase('localhost:8080'), 'http://localhost:8080');
    expect(Api.normalizeBase('klora.local'), 'http://klora.local');
    expect(Api.normalizeBase('172.32.0.5'), 'https://172.32.0.5');
    expect(Api.normalizeBase('8.8.8.8'), 'https://8.8.8.8');
    expect(Api.normalizeBase('https://192.168.1.76'), 'https://192.168.1.76');
    expect(Api.normalizeBase('http://gym.example.com'), 'http://gym.example.com');
    expect(Api.normalizeBase('  '), isNull);
  });

  test('a 409 becomes PutConflict with the server document', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      return json(409, {'error': 'conflict', 'rev': 9, 'state': {'unit': 'lb', '_rev': 9}});
    }));
    final r = await api.putData({'unit': 'kg'}, baseRev: 3);
    expect(r, isA<PutConflict>());
    final c = r as PutConflict;
    expect(c.rev, 9);
    expect(c.state['unit'], 'lb');
  });

  test('a 401 is ApiError(401)', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => json(401, {'error': 'not signed in'})));
    await expectLater(api.getData(), throwsA(isA<ApiError>().having((e) => e.status, 'status', 401).having((e) => e.isAuth, 'isAuth', true)));
  });

  test('server code and body ride on the error', () async {
    final api = Api('https://x', client: MockClient((req) async => json(401, {'error': 'wrong name or password', 'code': 'bad-credentials'})));
    await expectLater(
        api.loginPassword('ana', 'nope'),
        throwsA(isA<ApiError>()
            .having((e) => e.code, 'code', 'bad-credentials')
            .having((e) => e.message, 'message', 'wrong name or password')));
  });

  test('loginPassword asks for a token and returns it', () async {
    late http.Request seen;
    final api = Api('https://x', client: MockClient((req) async {
      seen = req;
      return json(200, {'user': {'id': 'u1', 'name': 'ana'}, 'token': 'tok'});
    }));
    final r = await api.loginPassword('ana', 'pw');
    expect(jsonDecode(seen.body), {'name': 'ana', 'password': 'pw', 'token': true});
    expect(r['token'], 'tok');
  });

  test('a server without app sign-in (no token) is a bad-response', () async {
    final api = Api('https://x', client: MockClient((req) async => json(200, {'user': {'id': 'u1'}})));
    await expectLater(api.loginPassword('a', 'b'), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'bad-response')));
  });

  test('a 2xx that is not JSON is an error, not an empty success', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => http.Response('<html>login</html>', 200)));
    await expectLater(api.getRev(), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'bad-response')));
  });

  test('no answer at all is a network error (status 0)', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => throw http.ClientException('down')));
    await expectLater(api.getRev(), throwsA(isA<ApiError>().having((e) => e.isNetwork, 'isNetwork', true)));
  });

  test('a request that hangs times out as a network error', () async {
    final api = Api('https://x',
        token: 't',
        timeout: const Duration(milliseconds: 20),
        client: MockClient((req) => Future.delayed(const Duration(seconds: 2), () => json(200, {}))));
    await expectLater(api.getRev(), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'timeout')));
  });

  test('GET /api/me hands a renewed token to onToken', () async {
    String? renewed;
    final api = Api('https://x', token: 'old', client: MockClient((req) async {
      return json(200, {'user': {'id': 'u1'}, 'token': 'new'});
    }));
    api.onToken = (t) => renewed = t;
    await api.me();
    expect(renewed, 'new');
    expect(api.token, 'new');
  });

  test('getData / getRev parse state, rev and wid', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      if (req.url.path == '/api/data/rev') return json(200, {'rev': 5, 'wid': 'w5'});
      return json(200, {'state': {'unit': 'kg', '_wid': 'w5'}, 'rev': 5});
    }));
    final d = await api.getData();
    expect(d.rev, 5);
    expect(d.wid, 'w5');
    expect(d.state!['unit'], 'kg');
    final r = await api.getRev();
    expect((r.rev, r.wid), (5, 'w5'));
  });

  test('client routes', () async {
    final seen = <http.Request>[];
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      seen.add(req);
      return json(200, {'ok': true});
    }));
    await api.clientTraining(read: true);
    await api.acceptAssignment('a1');
    await api.sendMessage('hi');
    await api.setGoal({'kind': 'reps', 'ex': 'pullup', 'r': 15});
    await api.deleteGoal('g1');
    expect(seen[0].url.toString(), 'https://x/api/client/training?read=1');
    expect(jsonDecode(seen[1].body), {'assignmentId': 'a1'});
    expect(jsonDecode(seen[2].body), {'text': 'hi'});
    expect('${seen[3].method} ${seen[3].url.path}', 'POST /api/client/goal');
    expect(jsonDecode(seen[3].body), {
      'goal': {'kind': 'reps', 'ex': 'pullup', 'r': 15},
    });
    expect('${seen[4].method} ${seen[4].url.path}', 'POST /api/client/goal/delete');
    expect(jsonDecode(seen[4].body), {'goalId': 'g1'});
  });

  test('a refused goal carries the server’s message', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => json(403, {'error': 'your trainer set this goal'})));
    await expectLater(
      api.setGoal({'id': 'g1', 'kind': 'reps', 'ex': 'pullup', 'r': 15}),
      throwsA(isA<ApiError>().having((e) => e.status, 'status', 403).having((e) => e.message, 'message', 'your trainer set this goal')),
    );
  });

  test('the trainer’s forms: listed, and answered', () async {
    final seen = <http.Request>[];
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      seen.add(req);
      if (req.method == 'GET') {
        return json(200, {
          'forms': [
            {'id': 'f1', 'title': 'Weekly check-in', 'description': '', 'fields': <dynamic>[], 'repeat': true, 'updated': 1, 'last': null},
            'junk',
            {'title': 'no id'},
          ],
          'onboarded': true,
        });
      }
      return json(200, {
        'response': {'id': 'r1', 'formId': 'f1', 'at': 5, 'answers': {'q1': 7}},
        'onboarded': true,
        'screening': {'seekGuidance': false, 'minutes': 90},
      });
    }));
    final got = await api.forms();
    expect(got.forms.map((f) => f['id']), ['f1']);
    expect(got.onboarded, isTrue);
    expect('${seen[0].method} ${seen[0].url.path}', 'GET /api/client/forms');
    expect(seen[0].headers['Authorization'], 'Bearer t');

    final r = await api.submitForm('f1', {'q1': 7, 'q2': ['a', 'b'], 'q3': true});
    expect(r['response']['id'], 'r1');
    expect(r['screening'], {'seekGuidance': false, 'minutes': 90});
    expect('${seen[1].method} ${seen[1].url.path}', 'POST /api/client/form/submit');
    expect(jsonDecode(seen[1].body), {
      'formId': 'f1',
      'answers': {'q1': 7, 'q2': ['a', 'b'], 'q3': true},
    });
  });

  test('forms: an answer without a list is none; refusals carry the status and the server’s message', () async {
    var status = 200;
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      if (status == 200) return json(200, {'ok': true});
      return json(status, {'error': status == 400 ? '“How did you sleep?” needs an answer' : 'not found'});
    }));
    final none = await api.forms();
    expect(none.forms, isEmpty);
    expect(none.onboarded, isFalse, reason: 'a server that does not say');
    status = 404;
    await expectLater(api.forms(), throwsA(isA<ApiError>().having((e) => e.status, 'status', 404)));
    status = 400;
    await expectLater(
      api.submitForm('f1', {}),
      throwsA(isA<ApiError>().having((e) => e.status, 'status', 400).having((e) => e.message, 'message', '“How did you sleep?” needs an answer')),
    );
  });

  test('mediaUrl', () {
    final api = Api('https://x');
    final h = 'a' * 64;
    expect(api.mediaUrl(h), 'https://x/api/media/$h');
    expect(api.mediaUrl('/media/img/1.gif'), 'https://x/media/img/1.gif');
    expect(api.mediaUrl('https://cdn/y.gif'), 'https://cdn/y.gif');
  });

  test('loginGoogle posts the ID token (and an invite code only when given), no Bearer', () async {
    final seen = <http.Request>[];
    final api = Api('https://x', token: 'stale', client: MockClient((req) async {
      seen.add(req);
      return json(200, {'user': {'id': 'u1', 'name': 'Ana', 'admin': false}, 'token': 'tok', 'created': true});
    }));
    final r = await api.loginGoogle('id-token');
    await api.loginGoogle('id-token', code: ' inv1 ');
    await api.loginGoogle('id-token', code: '  ');
    expect(seen[0].url.toString(), 'https://x/api/login/google');
    expect(seen[0].method, 'POST');
    expect(seen[0].headers.containsKey('Authorization'), isFalse);
    expect(jsonDecode(seen[0].body), {'idToken': 'id-token'});
    expect(jsonDecode(seen[1].body), {'idToken': 'id-token', 'code': 'inv1'});
    expect(jsonDecode(seen[2].body), {'idToken': 'id-token'});
    expect(r['token'], 'tok');
    expect(r['created'], isTrue);
  });

  test('loginGoogle refusals carry the server codes', () async {
    for (final (status, code) in [(404, 'google-off'), (401, 'google-invalid'), (403, 'staff-account'), (403, 'invite'), (503, 'busy')]) {
      final api = Api('https://x', client: MockClient((req) async => json(status, {'error': 'no', 'code': code})));
      await expectLater(
          api.loginGoogle('t'), throwsA(isA<ApiError>().having((e) => e.status, 'status', status).having((e) => e.code, 'code', code)));
    }
  });

  test('loginGoogle without a token in the answer is a bad-response', () async {
    final api = Api('https://x', client: MockClient((req) async => json(200, {'user': {'id': 'u1'}})));
    await expectLater(api.loginGoogle('t'), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'bad-response')));
  });

  test('config is read without a session', () async {
    late http.Request seen;
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      seen = req;
      return json(200, {'google_login': true});
    }));
    expect((await api.config())['google_login'], isTrue);
    expect(seen.url.path, '/api/config');
    expect(seen.headers.containsKey('Authorization'), isFalse);
  });

  test('exerciseVideos keeps only http(s) links, keyed by exercise id', () async {
    late http.Request seen;
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      seen = req;
      return json(200, {
        'videos': {'0025': 'https://youtu.be/abc', '0031': 'javascript:alert(1)', '0040': 42, '0050': 'http://vimeo.com/1'},
      });
    }));
    final v = await api.exerciseVideos();
    expect(seen.url.path, '/api/exercise-videos');
    expect(seen.headers['Authorization'], 'Bearer t');
    expect(v, {'0025': 'https://youtu.be/abc', '0050': 'http://vimeo.com/1'});
  });

  test('exerciseVideos: no map is no videos', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => json(200, {'videos': null})));
    expect(await api.exerciseVideos(), isEmpty);
  });

  test('exerciseExtras carries the trainer’s own steps: non-blank strings, trimmed; nothing is none', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async {
      return json(200, {
        'videos': {'0025': 'https://youtu.be/abc'},
        'howto': {
          '0025': ['  Feet flat. ', 'Brace.', '', 7, null, 'Press.'],
          '0031': <String>[],
          '0040': ['   '],
          '0050': 'not a list',
          'c_1': ['Her own move.'],
        },
      });
    }));
    final r = await api.exerciseExtras();
    expect(r.videos, {'0025': 'https://youtu.be/abc'});
    expect(r.howto, {
      '0025': ['Feet flat.', 'Brace.', 'Press.'],
      'c_1': ['Her own move.'],
    });
  });

  test('exerciseExtras: a server from before the steps sends no howto', () async {
    final api = Api('https://x', token: 't', client: MockClient((req) async => json(200, {'videos': {}})));
    final r = await api.exerciseExtras();
    expect(r.videos, isEmpty);
    expect(r.howto, isEmpty);
  });

  test('howtoSteps: a list of steps, or null for none', () {
    expect(Api.howtoSteps(['a', ' b ']), ['a', 'b']);
    expect(Api.howtoSteps([]), isNull);
    expect(Api.howtoSteps(null), isNull);
    expect(Api.howtoSteps(['', 3]), isNull);
  });
}
