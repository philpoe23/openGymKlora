import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/cache.dart';

void main() {
  late Directory dir;
  setUp(() => dir = Directory.systemTemp.createTempSync('klora_cache'));
  tearDown(() => dir.deleteSync(recursive: true));

  test('round-trips state, rev, wid, ts, dirty and owner', () async {
    final cache = StateCache(dir);
    expect(await cache.load(), isNull);
    final state = {
      'unit': 'kg',
      'zzUnknown': {'nested': [1, 2.5, null, 'x']},
      'workouts': [
        {'id': 'w1', 'extra': true}
      ],
    };
    await cache.save(CachedState(state: state, rev: 7, wid: 'abc', ts: 123, dirty: true, owner: 'u1'));
    final back = await StateCache(dir).load();
    expect(back, isNotNull);
    expect(back!.state, state);
    expect(back.rev, 7);
    expect(back.wid, 'abc');
    expect(back.ts, 123);
    expect(back.dirty, isTrue);
    expect(back.owner, 'u1');
  });

  test('the last save wins and no temp file is left', () async {
    final cache = StateCache(dir);
    cache.save(const CachedState(state: {'n': 1}));
    cache.save(const CachedState(state: {'n': 2}));
    await cache.save(const CachedState(state: {'n': 3}));
    expect((await cache.load())!.state['n'], 3);
    expect(dir.listSync().map((e) => e.uri.pathSegments.last), [StateCache.fileName]);
  });

  test('clear removes the copy; a broken file reads as none', () async {
    final cache = StateCache(dir);
    await cache.save(const CachedState(state: {'n': 1}));
    await cache.clear();
    expect(await cache.load(), isNull);
    File('${dir.path}/${StateCache.fileName}').writeAsStringSync('{not json');
    expect(await cache.load(), isNull);
  });
}
