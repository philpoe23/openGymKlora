import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/app_wiring.dart' show addPlanFor;
import 'package:klora_app/data/api.dart';
import 'package:klora_app/data/cache.dart';
import 'package:klora_app/data/session.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/js.dart';

import '../engine/_exdb.dart';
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

  test('Google sign-in: the ID token goes to the server and its session token is kept', () async {
    await SessionStore(kv).clear();
    final store = make();
    await store.boot();
    await store.signInGoogle('gym.test', 'g-ok');
    expect(store.signedIn, isTrue);
    expect(store.server, 'https://gym.test');
    expect(store.user!['name'], 'Ana');
    final login = server.requests.firstWhere((r) => r.url.path == '/api/login/google');
    expect(jsonDecode(login.body), {'idToken': 'g-ok'});
    expect((await SessionStore(kv).load()).token, 'tok-google');
    expect(store.S['zzTop'], zzTop, reason: 'pulled after sign-in');
  });

  test('Google sign-in on an invite-only server: refused without the code, in with it', () async {
    await SessionStore(kv).clear();
    final store = make();
    await store.boot();
    await expectLater(store.signInGoogle('gym.test', 'new-person'), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'invite')));
    expect(store.signedIn, isFalse);
    await store.signInGoogle('gym.test', 'new-person', code: 'INV1');
    expect(store.signedIn, isTrue);
  });

  test('a rejected Google token leaves the phone signed out', () async {
    await SessionStore(kv).clear();
    final store = make();
    await store.boot();
    await expectLater(store.signInGoogle('gym.test', 'forged'), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'google-invalid')));
    expect(store.signedIn, isFalse);
    expect((await SessionStore(kv).load()).token, isNull);
  });

  group('a staff (admin) account is turned away', () {
    for (final (how, signIn) in <(String, Future<void> Function(AppStore))>[
      ('password', (s) => s.signInPassword('gym.test', 'Coach', 'pw')),
      ('pairing code', (s) => s.signInPair('gym.test', 'ABCD')),
      ('Google', (s) => s.signInGoogle('gym.test', 'g-ok')),
    ]) {
      test(how, () async {
        await SessionStore(kv).clear();
        server.staff = true;
        final store = make();
        await store.boot();
        await expectLater(signIn(store), throwsA(isA<ApiError>().having((e) => e.code, 'code', 'staff-account')));
        expect(store.signedIn, isFalse);
        expect(store.user, isNull);
        final sess = await SessionStore(kv).load();
        expect(sess.token, isNull);
        expect(sess.user, isNull);
        expect(count('POST', '/api/logout'), 1, reason: 'the session just made is closed again');
        expect(count('GET', '/api/data'), 0, reason: 'nothing of the account is pulled');
      });
    }
  });

  test('the trainer’s videos: read after sign-in, kept for the next start, changed live, gone on sign-out', () async {
    await SessionStore(kv).clear();
    server.videos = {'0025': 'https://youtu.be/squat'};
    final store = make();
    await store.boot();
    expect(store.videos, isEmpty);
    await store.signInPassword('gym.test', 'Ana', 'pw');
    expect(store.videoFor('0025'), 'https://youtu.be/squat');
    expect(store.videoFor('0031'), isNull);

    // A realtime `videos` event adds, changes and removes one.
    store.applyVideo({'id': '0031', 'url': 'https://youtu.be/bench'});
    store.applyVideo({'id': '0025', 'url': null});
    expect(store.videos, {'0031': 'https://youtu.be/bench'});
    store.applyVideo({'id': '0040', 'url': 'not a link'});
    expect(store.videos.containsKey('0040'), isFalse);
    await Future<void>.delayed(Duration.zero);

    // The next start shows them before (and without) the server.
    server.offline = true;
    final again = make();
    await again.boot();
    expect(again.videos, {'0031': 'https://youtu.be/bench'});

    server.offline = false;
    expect(await again.signOut(force: true), isTrue);
    expect(again.videos, isEmpty);
    expect(await SessionStore(kv).loadVideos(), isEmpty);
  });

  group('PB goals', () {
    test('read with the coaching record, added, changed and deleted, gone on sign-out', () async {
      server.goals = [
        {'id': 't1', 'by': 'trainer', 'kind': 'lift', 'ex': '0025', 'w': 100, 'r': 1, 'unit': 'kg', 'at': 1},
      ];
      final store = make();
      await store.boot();
      expect(store.goals, isNull, reason: 'not read yet');
      await store.refreshGoals();
      expect(store.goals!.map((g) => g['id']), ['t1']);
      expect(store.goalsTrainer, 'Chloe');

      await store.saveGoal({'kind': 'reps', 'ex': 'pullup', 'r': 15});
      expect(store.goals!.map((g) => g['id']), ['t1', 'g1']);
      expect(store.goals!.last['by'], 'client');

      await store.saveGoal({'id': 'g1', 'kind': 'reps', 'ex': 'pullup', 'r': 20});
      expect(store.goals!.last['r'], 20);
      expect(server.goals, hasLength(2));

      await store.deleteGoal('g1');
      expect(store.goals!.map((g) => g['id']), ['t1']);

      expect(await store.signOut(force: true), isTrue);
      expect(store.goals, isNull);
    });

    test('a trainer’s goal is refused with the server’s message, and nothing changes', () async {
      server.goals = [
        {'id': 't1', 'by': 'trainer', 'kind': 'reps', 'ex': 'pullup', 'r': 10, 'at': 1},
      ];
      final store = make();
      await store.boot();
      await store.refreshGoals();
      await expectLater(
        store.saveGoal({'id': 't1', 'kind': 'reps', 'ex': 'pullup', 'r': 12}),
        throwsA(isA<ApiError>().having((e) => e.message, 'message', 'your trainer set this goal')),
      );
      await expectLater(store.deleteGoal('t1'), throwsA(isA<ApiError>().having((e) => e.status, 'status', 403)));
      expect(store.goals!.single['r'], 10);
    });

    test('a coaching record without goals (an older server) changes nothing; offline keeps what is held', () async {
      final store = make();
      await store.boot();
      store.applyTraining({'trainer': null, 'assignments': <dynamic>[]});
      expect(store.goals, isNull);
      store.applyTraining({
        'trainer': {'name': ' '},
        'goals': [
          {'id': 'a', 'kind': 'hold', 'ex': 'plank', 'sec': 60, 'by': 'client'},
          'junk',
        ],
      });
      expect(store.goals!.map((g) => g['id']), ['a']);
      expect(store.goalsTrainer, isNull);
      server.offline = true;
      await store.refreshGoals();
      expect(store.goals!.map((g) => g['id']), ['a']);
    });
  });

  group('trainer forms', () {
    List<JMap> forms() => [
          {
            'id': 'f1',
            'title': 'Consultation',
            'description': '',
            'repeat': false,
            'updated': 1,
            'last': null,
            'fields': [
              {'id': 'goal', 'type': 'short', 'label': 'Your goal', 'required': true},
              {'id': 'sleep', 'type': 'scale', 'label': 'Sleep', 'min': 1, 'max': 10},
            ],
          },
          {'id': 'f2', 'title': 'Check-in', 'description': '', 'repeat': true, 'updated': 1, 'last': null, 'fields': <dynamic>[]},
        ];

    test('read, answered (the answer kept as `last`), gone on sign-out', () async {
      server.forms = forms();
      final store = make();
      await store.boot();
      expect(store.forms, isNull, reason: 'not read yet');
      await store.refreshForms();
      expect(store.forms!.map((f) => f['id']), ['f1', 'f2']);

      final r = await store.submitForm('f1', {'goal': 'Run 5k', 'sleep': 7});
      expect(r.response['id'], 'fr1');
      expect(r.screening, isNull, reason: 'no screening questions');
      expect(server.formPosts.single, {
        'formId': 'f1',
        'answers': {'goal': 'Run 5k', 'sleep': 7},
      });
      final f1 = store.forms!.first;
      expect(f1['last']['answers'], {'goal': 'Run 5k', 'sleep': 7});
      expect(f1['last']['at'], 1001);
      expect(store.forms![1]['last'], isNull);

      expect(await store.signOut(force: true), isTrue);
      expect(store.forms, isNull);
      expect(store.onboarded, isNull);
    });

    test('onboarded: read with the list, kept from a submit; the screening read-out comes back', () async {
      server.forms = [
        {
          'id': 'scr',
          'title': 'Pre-exercise screening',
          'onboarding': true,
          'builtin': 'screening',
          'last': null,
          'fields': [
            {'id': 'q1', 'type': 'yesno', 'label': 'Heart condition?', 'required': true, 'flag': 'clearance'},
            {'id': 'light', 'type': 'number', 'label': 'Light minutes', 'role': 'minLight'},
            {'id': 'vig', 'type': 'number', 'label': 'Vigorous minutes', 'role': 'minVigorous'},
          ],
        },
        ...forms(),
      ];
      final store = make();
      await store.boot();
      expect(store.onboarded, isNull, reason: 'not read yet');
      expect(await store.refreshForms(), isTrue);
      expect(store.onboarded, isFalse);

      final r = await store.submitForm('scr', {'q1': true, 'light': 30, 'vig': 20});
      expect(r.onboarded, isTrue);
      expect(r.screening, {'seekGuidance': true, 'minutes': 70});
      expect(store.onboarded, isTrue);

      server.offline = true;
      expect(await store.refreshForms(), isFalse, reason: 'not read');
      expect(store.onboarded, isTrue, reason: 'kept');
    });

    test('refusals: a 400 is thrown with the server’s message; a form taken down drops off the list', () async {
      server.forms = forms();
      final store = make();
      await store.boot();
      await store.refreshForms();
      await expectLater(
        store.submitForm('f1', {'sleep': 7}),
        throwsA(isA<ApiError>().having((e) => e.status, 'status', 400).having((e) => e.message, 'message', '“Your goal” needs an answer')),
      );
      expect(store.forms!.first['last'], isNull);

      server.forms!.removeWhere((f) => f['id'] == 'f2');
      await expectLater(store.submitForm('f2', {}), throwsA(isA<ApiError>().having((e) => e.status, 'status', 404)));
      await Future<void>.delayed(Duration.zero);
      expect(store.forms!.map((f) => f['id']), ['f1']);
    });

    test('a server from before the forms (404) is no forms; offline keeps what is held', () async {
      final store = make();
      await store.boot();
      await store.refreshForms();
      expect(store.forms, isEmpty);

      server.forms = forms();
      await store.refreshForms();
      expect(store.forms, hasLength(2));
      server.offline = true;
      await store.refreshForms();
      expect(store.forms, hasLength(2));
    });

    test('the trainer’s name comes with the coaching record, goals or not', () async {
      final store = make();
      await store.boot();
      expect(store.trainerName, isNull);
      store.applyTraining({
        'trainer': {'name': ' Chloe '},
        'assignments': <dynamic>[],
      });
      expect(store.trainerName, 'Chloe');
      expect(store.goals, isNull);
      store.applyTraining({'trainer': null});
      expect(store.trainerName, isNull);
    });
  });

  test('a server without the videos route keeps the links already held', () async {
    final store = make();
    await store.boot();
    expect(store.videos, isEmpty);
    expect(count('GET', '/api/exercise-videos'), 1);
    store.applyVideo({'id': '0025', 'url': 'https://youtu.be/squat'});
    await store.refreshVideos();
    expect(store.videoFor('0025'), 'https://youtu.be/squat');
  });

  test('the trainer’s own steps: read after sign-in, kept for the next start, changed live, gone on sign-out', () async {
    await SessionStore(kv).clear();
    server.videos = {};
    server.howto = {
      '0025': ['Feet flat.', 'Press.'],
    };
    final store = make();
    await store.boot();
    expect(store.howto, isEmpty);
    await store.signInPassword('gym.test', 'Ana', 'pw');
    expect(store.howtoFor('0025'), ['Feet flat.', 'Press.']);
    expect(store.howtoFor('0031'), isNull);
    expect(store.howtoFor(null), isNull);

    // A realtime `howto` event sets, changes and clears one (null or no steps: the built-in ones).
    var notified = 0;
    store.addListener(() => notified++);
    store.applyHowto({
      'id': '0031',
      'steps': ['Grip.', 'Pull.'],
    });
    store.applyHowto({'id': '0025', 'steps': null});
    expect(store.howto, {
      '0031': ['Grip.', 'Pull.'],
    });
    store.applyHowto({'id': '0031', 'steps': <String>[]});
    expect(store.howto, isEmpty);
    store.applyHowto({
      'id': '0040',
      'steps': ['One.'],
    });
    final before = notified;
    store.applyHowto({
      'id': '0040',
      'steps': ['One.'],
    });
    expect(notified, before, reason: 'the same steps again change nothing');
    store.applyHowto('junk');
    store.applyHowto({'steps': ['no id']});
    expect(store.howto, {
      '0040': ['One.'],
    });
    await Future<void>.delayed(Duration.zero);

    // The next start shows them before (and without) the server.
    server.offline = true;
    final again = make();
    await again.boot();
    expect(again.howtoFor('0040'), ['One.']);

    // Back online, a refresh takes the server's whole map.
    server.offline = false;
    await again.refreshVideos();
    expect(again.howto, {
      '0025': ['Feet flat.', 'Press.'],
    });

    expect(await again.signOut(force: true), isTrue);
    expect(again.howto, isEmpty);
    expect(await SessionStore(kv).loadHowto(), isEmpty);
  });

  test('a broken steps cache is no steps', () async {
    await kv.write(SessionStore.kHowto, 'not json');
    expect(await SessionStore(kv).loadHowto(), isEmpty);
    await kv.write(SessionStore.kHowto, '{"0025": ["A", 3, " "], "0031": "x", "0040": []}');
    expect(await SessionStore(kv).loadHowto(), {
      '0025': ['A'],
    });
  });

  group('the coach’s programs', () {
    // A stand-in for app_wiring addPlanFor: adds the bundle's routines with fresh ids (and puts
    // a pinned week on them), as plan-share mergePlan does.
    var seq = 0;
    final adds = <String>[];
    PlanAdder adderFor(AppStore store) => (JMap bundle, {Map<String, List<String>>? week}) async {
      final routines = asList(bundle['routines']).where((r) => at(r, 'ex') is List).toList();
      if (bundle['opengym_plan'] != 1) throw const FormatException('not a plan');
      adds.add('${bundle['name']}');
      await Future<void>.delayed(Duration.zero); // a real await between check and change
      store.update((s) {
        final ids = <String, String>{};
        s['routines'] = [
          ...asList(s['routines']),
          for (final r in routines) {...asMap(r), 'id': ids[at(r, 'id') as String] = 'n${++seq}'},
        ];
        if (week != null) s['week'] = {for (final e in week.entries) e.key: [for (final id in e.value) ids[id]]};
      });
      return routines.length;
    };

    JMap assignment(String id, int atMs, {JMap? schedule, String? name}) => {
      'id': id,
      'at': atMs,
      'name': name ?? id,
      'bundle': {
        'opengym_plan': 1,
        'name': name ?? id,
        'routines': [
          {'id': 'd1', 'name': '$id A', 'ex': <dynamic>[]},
          {'id': 'd2', 'name': '$id B', 'ex': <dynamic>[]},
        ],
      },
      'schedule': ?schedule,
      'accepted': null,
    };

    setUp(() {
      seq = 0;
      adds.clear();
    });

    List<String> routineNames(AppStore s) => [for (final r in asList(s.S['routines'])) '${at(r, 'name')}'];

    test('applies the open ones oldest first, accepts them, and never twice', () async {
      final store = make();
      await store.boot();
      final training = {
        'trainer': {'name': 'Chloe'},
        // Newest first, as the server lists them.
        'assignments': [assignment('a3', 30), assignment('a2', 20), {...assignment('a1', 10), 'accepted': 11}],
      };
      final r = await store.applyAssignments(training, adderFor(store));
      expect(r.applied.map((a) => a['id']).toList(), ['a2', 'a3']);
      expect(r.errors, isEmpty);
      expect(adds, ['a2', 'a3']);
      expect(server.accepts, ['a2', 'a3']);
      expect(store.appliedAssignments, ['a2', 'a3']);
      expect(routineNames(store), ['A', 'a2 A', 'a2 B', 'a3 A', 'a3 B']);

      // The server still lists them as open (say the accepts were lost): accepted again only.
      final again = await store.applyAssignments(training, adderFor(store));
      expect(again.applied, isEmpty);
      expect(adds, ['a2', 'a3']);
      expect(server.accepts, ['a2', 'a3', 'a2', 'a3']);

      // The mark is in the state document: synced, and cached for the next start.
      await store.flush();
      expect(asMap(server.putBodies.last['state'])[AppStore.kApplied], ['a2', 'a3']);
      final next = make();
      await next.boot();
      await next.applyAssignments(training, adderFor(next));
      expect(adds, ['a2', 'a3']);
    });

    test('two refreshes racing apply each program once', () async {
      final store = make();
      await store.boot();
      final training = {'assignments': [assignment('a2', 20), assignment('a1', 10)]};
      final rs = await Future.wait([
        store.applyAssignments(training, adderFor(store)),
        store.applyAssignments(training, adderFor(store)),
      ]);
      expect(adds, ['a1', 'a2']);
      expect(rs[0].applied.map((a) => a['id']).toList(), ['a1', 'a2']);
      expect(rs[1].applied, isEmpty);
      expect(store.appliedAssignments, ['a1', 'a2']);
      expect(routineNames(store).where((n) => n.startsWith('a')), hasLength(4));
    });

    test('a failed accept keeps it applied and is retried on the next refresh', () async {
      final store = make();
      await store.boot();
      final training = {'assignments': [assignment('a1', 10)]};
      server.acceptFails = true;
      final r = await store.applyAssignments(training, adderFor(store));
      expect(r.applied, hasLength(1));
      expect(r.errors, isEmpty, reason: 'a failed accept is not a failed apply');
      expect(server.accepts, ['a1']);
      server.acceptFails = false;
      await store.applyAssignments(training, adderFor(store));
      expect(server.accepts, ['a1', 'a1']);
      expect(adds, ['a1']);
    });

    test('waits for the first pull: one already in the account’s state is not applied again', () async {
      server.state = {...serverDoc(), AppStore.kApplied: ['a1']};
      final store = make();
      // Signed in (the shell is up), the first pull not answered yet: the copy has never met the
      // server.
      final gate = Completer<void>();
      server.dataGate = gate.future;
      final booting = store.boot();
      while (!store.signedIn) {
        await Future<void>.delayed(Duration.zero);
      }
      expect(store.rev, isNull);
      final applying = store.applyAssignments({'assignments': [assignment('a1', 10)]}, adderFor(store));
      await Future<void>.delayed(Duration.zero);
      gate.complete();
      final r = await applying;
      await booting;
      expect(r.applied, isEmpty);
      expect(adds, isEmpty);
      expect(server.accepts, ['a1']);
    });

    test('a bundle that cannot be applied is reported once, not marked, not accepted', () async {
      final store = make();
      await store.boot();
      final bad = {...assignment('a1', 10), 'bundle': {'routines': <dynamic>[]}};
      final training = {'assignments': [bad, assignment('a0', 5)]};
      final r = await store.applyAssignments(training, adderFor(store));
      expect(r.applied.map((a) => a['id']).toList(), ['a0']);
      expect(r.errors, hasLength(1));
      expect(store.appliedAssignments, ['a0']);
      expect(server.accepts, ['a0']);
      final again = await store.applyAssignments(training, adderFor(store));
      expect(again.errors, isEmpty);
    });

    test('a program comes into the plan as one block of its days, warm-up exercises kept', () async {
      loadTestExerciseDb(); // the plan file keeps only exercises the library knows
      final store = make();
      await store.boot();
      // A day of the client's own already in a block of the same id: the program never joins it.
      store.update((s) => s['routines'] = [
        ...asList(s['routines']),
        {'id': 'mine', 'name': 'Mine', 'ex': <dynamic>[], 'blockId': 'b1', 'blockName': 'Mine'},
      ]);
      final base = assignment('w', 10);
      final bundle = asMap(base['bundle']);
      final days = asList(bundle['routines']);
      final a = {
        ...base,
        'bundle': {
          ...bundle,
          'routines': [
            {
              ...asMap(days[0]),
              'blockId': 'b1',
              'blockName': 'Summer cut',
              'ex': [
                {'id': '0025', 'sets': 2, 'reps': 10, 'wu': true},
                {'id': '0025', 'sets': 3, 'reps': 5},
              ],
            },
            {...asMap(days[1]), 'blockId': 'b1', 'blockName': 'Summer cut'},
          ],
        },
      };
      final r = await store.applyAssignments({'assignments': [a]}, addPlanFor(store));
      expect(r.errors, isEmpty);
      final added = asList(store.S['routines']).where((x) => '${at(x, 'name')}'.startsWith('w ')).toList();
      expect(added.map((x) => at(x, 'name')), ['w A', 'w B']);
      expect([for (final e in asList(at(added[0], 'ex'))) at(e, 'wu') == true], [true, false]);
      expect(added.map((x) => at(x, 'blockName')), ['Summer cut', 'Summer cut']);
      expect(at(added[0], 'blockId'), at(added[1], 'blockId'));
      expect(at(added[0], 'blockId'), isNot('b1'));
    });

    test('a pinned week replaces the week; "N days a week" waits for the pick', () async {
      final store = make();
      await store.boot();
      store.update((s) => s['week'] = {'2': ['r1'], 'mode': 'keep'});
      await store.applyAssignments({
        'trainer': {'name': 'Chloe'},
        'assignments': [
          assignment('p', 20, name: 'Block 2', schedule: {'mode': 'perWeek', 'days': 3}),
        ],
      }, adderFor(store));
      expect(store.S['week'], {'2': ['r1'], 'mode': 'keep'}, reason: 'not before the days are picked');
      final pick = store.pendingWeekPick!;
      expect(pick['id'], 'p');
      expect(pick['days'], 3);
      expect(pick['coach'], 'Chloe');
      expect(pick['name'], 'Block 2');
      expect(pick['routines'], ['n1', 'n2']);

      store.setPickedWeek([5, 1, 3]);
      expect(store.S['week'], {'mode': 'keep', '1': ['n1'], '3': ['n2'], '5': ['n1']});
      expect(store.pendingWeekPick, isNull);

      // A later pinned program sets its own week, and leaves no pick behind.
      await store.applyAssignments({
        'assignments': [
          assignment('q', 30, schedule: {'mode': 'perWeek', 'days': 2}),
          assignment('r', 40, schedule: {
            'mode': 'days',
            'week': {'4': ['d2']},
          }),
        ],
      }, adderFor(store));
      expect(store.pendingWeekPick, isNull);
      expect(store.S['week'], {'4': ['n6']});
    });
  });
}
