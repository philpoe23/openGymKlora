import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:klora_app/data/api.dart';
import 'package:klora_app/data/realtime.dart';

void main() {
  test('SseParser reads connect and checkin, across chunks, skipping pings', () {
    final got = <SseEvent>[];
    final retries = <int>[];
    final p = SseParser(got.add, onRetry: retries.add);
    p.add('retry: 3000\nevent: connect\ndata: {"clientId":"rt1"}\n\n: ping\n\n');
    p.add('event: chec');
    p.add('kin\ndata: {"client":"u1","message":{"text":"Hi"}}\r\n');
    expect(got.length, 1);
    p.add('\r\n');
    expect(retries, [3000]);
    expect(got.map((e) => e.event), ['connect', 'checkin']);
    expect(got[1].data['message']['text'], 'Hi');
  });

  test('realtimeBackoff doubles up to 30 s', () {
    expect([0, 1, 2, 3, 4, 7].map((n) => realtimeBackoff(n).inMilliseconds), [3000, 6000, 12000, 24000, 30000, 30000]);
  });

  test('realtimeEvents streams events, reconnects after a drop, and stops on 401', () async {
    var opens = 0;
    final client = _StreamClient((req) {
      opens++;
      expect(req.headers['Authorization'], 'Bearer tok');
      if (opens == 3) return http.StreamedResponse(const Stream.empty(), 401);
      final body = 'event: connect\ndata: {"clientId":"c$opens"}\n\nevent: checkin\ndata: {"n":$opens}\n\n';
      return http.StreamedResponse(Stream.value(utf8.encode(body)), 200);
    });
    final api = Api('https://gym.example.com', token: 'tok', client: client);
    final got = <String>[];
    final done = Completer<void>();
    final sub = realtimeEvents(() => api, wait: (_, _) => Duration.zero).listen((e) {
      got.add('${e.event}:${e.data is Map ? (e.data['clientId'] ?? e.data['n']) : ''}');
    });
    // Two streams' worth of events, then the 401 ends it: no fourth open.
    Timer(const Duration(milliseconds: 200), done.complete);
    await done.future;
    await sub.cancel();
    expect(got, ['connect:c1', 'checkin:1', 'connect:c2', 'checkin:2']);
    expect(opens, 3);
  });
}

class _StreamClient extends http.BaseClient {
  _StreamClient(this.handler);
  final http.StreamedResponse Function(http.BaseRequest) handler;
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async => handler(request);
}
