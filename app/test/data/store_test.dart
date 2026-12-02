import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/cache.dart';
import 'package:klora_app/data/session.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/js.dart';

import 'fake_server.dart';

const zzTop = {
  'a': [
    1,
    2.5,
    {'b': null, 'c': 'x'}
  ],
  'deep': {
    'deeper': {'n': -3}
  }
};

JMap serverDoc() => {
      'unit': 'kg',
      'restSec': 90,
      'zzTop': zzTop,
      'routines': [
        {
          'id': 'r1',
          'name': 'A',
          'zzField': 'keep',
          'ex': [
            {'id': 'squat', 'zzCfg': {'k': 1}}
          ]
        }
      ],
      '_ts': 100,
      '_rev': 3,
      '_wid': 'w0',
    };

void main() {
  late Directory dir;
  late FakeServer server;
  late MemoryKeyValue kv;
  late StateCache cache;
  final stores = <AppStore>[];

  setUp(() async {
    dir = Directory.systemTemp.createTempSync('klora_store');
    server = FakeServer()
      ..state = serverDoc()
      ..rev = 3
      ..wid = 'w0';
    kv = MemoryKeyValue();
    await SessionStore(kv).save(server: 'https://gym.test', token: 'tok', user: {'id': 'u1', 'name': 'Ana'});
    cache = StateCache(dir);
  });
  tearDown(() async {
    for (final s in stores) {
      s.dispose();
    }
    stores.clear();
    await cache.settled();
    dir.deleteSync(recursive: true);
  });

  AppStore make({MergeFn? merge, List<Duration> backoff = const []}) {
    final s = AppStore(
      api: server.api,
      session: SessionStore(kv),
      cache: cache,
      merge: merge,
      debounce: Duration.zero,
      backoff: backoff,
    );
    stores.add(s);
    return s;
  }

  int count(String method, String path) => server.requests.where((r) => r.method == method && r.url.path == path).length;

  test('unknown top-level and nested keys survive boot → update → push unchanged', () async {
    final store = make();
    await store.boot();
    expect(store.signedIn, isTrue);
    expect(store.S['zzTop'], zzTop);
    expect(store.S['wdec'], 1, reason: 'DEF fills what the profile never wrote');

    store.update((s) => s['restSec'] = 120);
    await store.flush();

    expect(server.puts, hasLength(1));
    final body = server.putBodies.single;
    expect(body['baseRev'], 3);
    expect(body['baseWid'], 'w0');
    final sent = asMap(body['state']);
    expect(jsonEncode(sent['zzTop']), jsonEncode(zzTop));
    expect(jsonEncode(sent['routines']), jsonEncode(serverDoc()['routines']));
    expect(sent['restSec'], 120);
    expect(sent.containsKey('_unstamped'), isFalse);
    expect(store.rev, 4);
    expect(store.pending, isFalse);
    expect(store.status, SyncStatus.idle);
    expect(store.lastSync, isNotNull);

    // and the cache holds them too
    final back = await StateCache(dir).load();
    expect(jsonEncode(back!.state['zzTop']), jsonEncode(zzTop));
    expect(back.rev, 4);
    expect(back.dirty, isFalse);
  });

  test('a cached copy boots with its unknown keys and pushes them', () async {
    await cache.save(CachedState(state: {...serverDoc(), 'zzLocal': [1, 2]}, rev: 3, wid: 'w0', ts: 100, owner: 'u1'));
    final store = make();
    await store.boot();
    expect(server.puts, isEmpty, reason: 'nothing owed, server did not move');
    store.update((s) => s['unit'] = 'lb');
    await store.flush();
    final sent = asMap(server.putBodies.single['state']);
    expect(sent['zzLocal'], [1, 2]);
    expect(jsonEncode(sent['zzTop']), jsonEncode(zzTop));
  });

  test('409 → merge(local, server) and a second PUT against the new revision', () async {
    final calls = <(JMap, JMap)>[];
    final store = make(merge: (mine, theirs) {
      calls.add((mine, theirs));
      return {...theirs, ...mine, 'fromOther': theirs['fromOther']};
    });
    await store.boot();
    server.conflicts = 1;
    server.conflictState = () => {...serverDoc(), 'fromOther': true};

    store.update((s) => s['restSec'] = 150);
    await store.flush();

    expect(calls, hasLength(1));
    expect(calls.single.$1['restSec'], 150);
    expect(calls.single.$2['fromOther'], isTrue);
    expect(server.puts, hasLength(2));
    expect(server.putBodies[0]['baseRev'], 3);
    expect(server.putBodies[1]['baseRev'], 4);
    expect(server.putBodies[1]['baseWid'], server.state!['_wids'].last);
    final landed = server.state!;
    expect(landed['restSec'], 150);
    expect(landed['fromOther'], isTrue);
    expect(store.rev, 5);
    expect(store.pending, isFalse);
  });

  test('three conflicts in a row leave the copy owed', () async {
    final store = make();
    await store.boot();
    server.conflicts = 3;
    server.conflictState = serverDoc;
    store.update((s) => s['restSec'] = 150);
    await store.flush();
    expect(server.puts, hasLength(3));
    expect(store.pending, isTrue);
    expect(store.status, SyncStatus.error);
  });

  test('offline: the change stays dirty and status is offline; it goes once back', () async {
    final store = make();
    await store.boot();
    server.offline = true;
    store.update((s) => s['restSec'] = 60);
    await store.flush();
    expect(store.status, SyncStatus.offline);
    expect(store.pending, isTrue);
    expect((await StateCache(dir).load())!.dirty, isTrue);

    server.offline = false;
    await store.checkRev();
    expect(server.puts, hasLength(1));
    expect(server.state!['restSec'], 60);
    expect(store.pending, isFalse);
    expect(store.status, SyncStatus.idle);
  });

  test('a failed push is retried on the backoff', () async {
    final store = make(backoff: const [Duration(milliseconds: 10)]);
    await store.boot();
    server.offline = true;
    store.update((s) => s['restSec'] = 75);
    await store.flush();
    expect(store.status, SyncStatus.offline);
    server.offline = false;
    for (var i = 0; i < 50 && store.pending; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    await store.flush();
    expect(server.state!['restSec'], 75);
    expect(store.status, SyncStatus.idle);
  });

  test('401 → signed out, local copy kept, token dropped', () async {
    final store = make();
    await store.boot();
    server.revoked = true;
    store.update((s) => s['restSec'] = 45);
    await store.flush();
    expect(store.signedIn, isFalse);
    expect(store.authExpired, isTrue);
    expect(store.S['restSec'], 45);
    final back = await StateCache(dir).load();
    expect(back!.state['restSec'], 45);
    expect(back.dirty, isTrue);
    final sess = await SessionStore(kv).load();
    expect(sess.token, isNull);
    expect(sess.server, 'https://gym.test');
  });

  test('checkRev pulls only when the revision moved', () async {
    final store = make();
    await store.boot();
    expect(count('GET', '/api/data'), 1);

    await store.checkRev();
    expect(count('GET', '/api/data/rev'), 1);
    expect(count('GET', '/api/data'), 1, reason: 'unchanged: no pull');

    // another device writes
    server.rev = 4;
    server.wid = 'w9';
    server.state = {...serverDoc(), 'restSec': 200, '_rev': 4, '_wid': 'w9', '_wids': ['w0']};
    await store.checkRev();
    expect(count('GET', '/api/data'), 2);
    expect(store.S['restSec'], 200);
    expect(store.rev, 4);
    expect(server.puts, isEmpty, reason: 'nothing owed here: adopted, not pushed');
  });

  test('a running workout is carried through an adopted pull', () async {
    final store = make();
    await store.boot();
    store.update((s) => s['active'] = {'id': 'run'});
    await store.flush();
    server.rev++;
    server.wid = 'wX';
    server.state = {...serverDoc(), 'unit': 'lb', '_wid': 'wX', '_wids': [...?server.state!['_wids'], 'w1']};
    await store.checkRev();
    expect(store.S['unit'], 'lb');
    expect(store.S['active'], {'id': 'run'});
  });

  test('password sign-in, then sign-out wipes the copy and keeps the address', () async {
    await SessionStore(kv).clear();
    final store = make();
    await store.boot();
    expect(store.signedIn, isFalse);
    await store.signInPassword('gym.test', 'Ana', 'pw');
    expect(store.signedIn, isTrue);
    expect(store.server, 'https://gym.test');
    expect(jsonDecode(server.requests.first.body)['token'], isTrue);
    expect(store.S['zzTop'], zzTop);
    expect((await SessionStore(kv).load()).token, 'tok-1');

    expect(await store.signOut(), isTrue);
    expect(store.signedIn, isFalse);
    expect(store.S['zzTop'], isNull);
    expect(store.S['langAuto'], isTrue);
    expect(await cache.load(), isNull);
    final sess = await SessionStore(kv).load();
    expect((sess.token, sess.server), (null, 'https://gym.test'));
  });

  test('sign-out refuses while a change is owed, unless forced', () async {
    final store = make();
    await store.boot();
    server.offline = true;
    store.update((s) => s['restSec'] = 33);
    await store.flush();
    expect(await store.signOut(), isFalse);
    expect(store.signedIn, isTrue);
    expect(await store.signOut(force: true), isTrue);
    expect(store.signedIn, isFalse);
  });

  test('pairing sign-in', () async {
    await SessionStore(kv).clear();
    final store = make();
    await store.boot();
    await store.signInPair('https://gym.test', 'ABCD');
    expect(store.signedIn, isTrue);
    expect(store.user!['name'], 'Ana');
    expect((await SessionStore(kv).load()).token, 'tok-pair');
  });
}
