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
    expect(seen[0].url.toString(), 'https://x/api/client/training?read=1');
    expect(jsonDecode(seen[1].body), {'assignmentId': 'a1'});
    expect(jsonDecode(seen[2].body), {'text': 'hi'});
  });

  test('mediaUrl', () {
    final api = Api('https://x');
    final h = 'a' * 64;
    expect(api.mediaUrl(h), 'https://x/api/media/$h');
    expect(api.mediaUrl('/media/img/1.gif'), 'https://x/media/img/1.gif');
    expect(api.mediaUrl('https://cdn/y.gif'), 'https://cdn/y.gif');
  });
}
