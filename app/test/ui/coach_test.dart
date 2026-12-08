import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/app_wiring.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/blocks.dart' show asOneBlock;
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/engine/plan_share.dart';
import 'package:klora_app/ui/screens/coach.dart';
import 'package:klora_app/ui/shell.dart';
import 'package:klora_app/ui/widgets/common.dart';

import '../engine/_exdb.dart';
import 'ui_harness.dart';

void main() {
  final now = DateTime.now().millisecondsSinceEpoch;

  UiServer serverWithTraining() => UiServer()
    ..training = {
      'trainer': {'name': 'Klora Coach'},
      'assignments': [
        {
          'id': 'a1',
          'at': now,
          'name': 'Leg day',
          'note': 'Go easy in week one.',
          'routines': 1,
          'exercises': 5,
          'bundle': {
            'opengym_plan': 1,
            'routines': [
              {'name': 'Leg day', 'ex': []},
            ],
          },
          'accepted': null,
        },
        {'id': 'a0', 'at': now - 86400000 * 3, 'name': 'Push A', 'note': '', 'exercises': 4, 'bundle': {}, 'accepted': now - 86400000},
      ],
      'messages': [
        {'id': 'm1', 'from': 'trainer', 'text': 'How did the squats feel?', 'at': now - 60000},
        {'id': 'm2', 'from': 'client', 'text': 'Heavy but good!', 'at': now - 30000},
      ],
      'unread': 1,
    };

  Future<AppStore> pumpCoach(WidgetTester tester, UiServer server, ValueNotifier<int> badge,
      {AddPlan? addPlan, AddPlan Function(AppStore store)? wire, void Function(JMap s)? seed}) async {
    phone(tester);
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    if (seed != null) store.update(seed);
    addPlan ??= wire?.call(store);
    await tester.pumpWidget(
      wrap(
        store,
        CoachBadge(
          notifier: badge,
          child: Scaffold(body: CoachScreen(addPlan: addPlan)),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return store;
  }

  // A fresh Coach screen over the same store: a second load (as on a restart, a realtime
  // `connect`, or the tab built again).
  Future<void> reload(WidgetTester tester, AppStore store, AddPlan? addPlan, [int n = 2]) async {
    await tester.pumpWidget(
      wrap(
        store,
        CoachBadge(
          notifier: ValueNotifier<int>(0),
          child: Scaffold(body: CoachScreen(key: ValueKey('coach-$n'), addPlan: addPlan)),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  List routinesOf(AppStore store) => store.S['routines'] as List? ?? const [];

  JMap programBundle() => buildPlanBundle({
    'unit': 'kg',
    'customEx': <dynamic>[],
    'week': <String, dynamic>{},
    'routines': <dynamic>[
      {'id': 'd1', 'name': 'Day A', 'ex': [{'id': '0025', 'sets': 3, 'reps': 5, 'weight': 60}]},
      {'id': 'd2', 'name': 'Day B', 'ex': [{'id': '0031', 'sets': 3, 'reps': 8}]},
    ],
  }, 'Program');

  // The plan's week: weekday → the names of the routines on it.
  Map<String, List<String>> weekNames(AppStore store) {
    final names = {for (final r in routinesOf(store)) r['id']: r['name'] as String};
    return {
      for (final e in (store.S['week'] as Map).entries) '${e.key}': [for (final id in e.value as List) names[id] ?? '${e.value}'],
    };
  }

  testWidgets('shows the program the trainer set, the thread, and earlier programs folded away', (tester) async {
    final server = serverWithTraining();
    final badge = ValueNotifier<int>(0);
    await pumpCoach(tester, server, badge);

    expect(find.widgetWithText(KHeader, 'Coach'), findsOneWidget);
    expect(find.text('Your program and check-ins'), findsOneWidget);
    expect(find.text('Klora Coach'), findsOneWidget);
    expect(find.text('Your program from Klora Coach'), findsOneWidget);
    expect(find.text('Leg day'), findsOneWidget);
    expect(find.text('Go easy in week one.'), findsOneWidget);
    expect(find.text('See my plan'), findsOneWidget);
    // Nothing to accept: no "add to plan" framing anywhere.
    expect(find.text('Add to my plan'), findsNothing);
    expect(find.text('New'), findsNothing);
    expect(find.text('How did the squats feel?'), findsOneWidget);
    expect(find.text('Heavy but good!'), findsOneWidget);
    expect(find.text('Finished today’s session'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const ValueKey('coach-earlier')));
    await tester.pumpAndSettle();
    expect(find.text('Earlier programs (1)'), findsOneWidget);
    expect(find.text('Push A'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('coach-earlier')));
    await tester.pumpAndSettle();
    expect(find.text('Push A'), findsOneWidget);

    // On screen, the thread is marked read, and no week is waiting to be picked: no badge.
    final training = server.requests.where((r) => r.url.path == '/api/client/training').first;
    expect(training.url.query, 'read=1');
    expect(badge.value, 0);
  });

  testWidgets('"your coach" when the trainer has no name', (tester) async {
    final server = serverWithTraining();
    server.training['trainer'] = null;
    await pumpCoach(tester, server, ValueNotifier<int>(0));
    expect(find.text('Your program from your coach'), findsOneWidget);
  });

  testWidgets('without the engine nothing is applied or accepted', (tester) async {
    final server = serverWithTraining();
    await pumpCoach(tester, server, ValueNotifier<int>(0));
    expect(server.accepts, isEmpty);
  });

  testWidgets('a new program is applied on load and accepted, with a note saying so', (tester) async {
    final server = serverWithTraining();
    final got = <JMap>[];
    final store = await pumpCoach(
      tester,
      server,
      ValueNotifier<int>(0),
      addPlan: (b, {week}) async {
        got.add(b);
        return 1;
      },
    );
    expect(got.single['opengym_plan'], 1);
    expect(server.accepts, ['a1']);
    expect(store.appliedAssignments, ['a1']);
    expect(find.text('Klora Coach set a new program for you'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('with the engine the trainer’s routines go into the plan by themselves', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    ((server.training['assignments'] as List)[0] as Map)['bundle'] = programBundle();
    final store = await pumpCoach(tester, server, ValueNotifier<int>(0), wire: addPlanFor);

    final added = routinesOf(store);
    expect(added.map((r) => r['name']).toList(), ['Day A', 'Day B']);
    expect(added.first['id'], isNot('d1')); // new routines, fresh ids
    expect(added.first['ex'][0], containsPair('weight', 60));
    expect(server.accepts, ['a1']);
    expect(store.pendingWeekPick, isNull);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('a program is never applied twice: loads again, and loads that race', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    ((server.training['assignments'] as List)[0] as Map)['bundle'] = programBundle();
    // The server never records the accept: every load still lists the program as new.
    server.acceptFails = true;
    late AddPlan add;
    final store = await pumpCoach(tester, server, ValueNotifier<int>(0), wire: (s) => add = addPlanFor(s));
    expect(routinesOf(store), hasLength(2));

    await reload(tester, store, add);
    expect(routinesOf(store), hasLength(2));

    // Two refreshes at once (say a realtime `connect` and the tab coming on screen).
    final training = server.training;
    await tester.runAsync(() => Future.wait([store.applyAssignments(training, add), store.applyAssignments(training, add)]));
    expect(routinesOf(store), hasLength(2));
    expect(store.appliedAssignments, ['a1']);
    // The accept was tried on every load, though.
    expect(server.accepts.length, greaterThanOrEqualTo(4));
    expect(server.accepts.toSet(), {'a1'});
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('an accept that failed is retried on the next load, without applying again', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    final a1 = (server.training['assignments'] as List)[0] as Map;
    a1['bundle'] = programBundle();
    server.acceptFails = true;
    late AddPlan add;
    final store = await pumpCoach(tester, server, ValueNotifier<int>(0), wire: (s) => add = addPlanFor(s));
    expect(server.accepts, ['a1']);
    expect(a1['accepted'], isNull);
    await tester.pumpAndSettle(const Duration(seconds: 4)); // the first note goes

    server.acceptFails = false;
    await reload(tester, store, add);
    expect(server.accepts, ['a1', 'a1']);
    expect(a1['accepted'], isNotNull);
    expect(routinesOf(store), hasLength(2));
    // No "new program" note for one already in the plan.
    expect(find.text('Klora Coach set a new program for you'), findsNothing);

    // Accepted now: the next load leaves it alone.
    await reload(tester, store, add, 3);
    expect(server.accepts, ['a1', 'a1']);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('several new programs go in oldest first', (tester) async {
    final server = serverWithTraining();
    final list = server.training['assignments'] as List;
    list.insert(0, {
      'id': 'a2',
      'at': now + 1000,
      'name': 'Newer',
      'bundle': {'opengym_plan': 1, 'routines': <dynamic>[]},
      'accepted': null,
    });
    final order = <int>[];
    await pumpCoach(tester, server, ValueNotifier<int>(0), addPlan: (b, {week}) async {
      order.add(asList(b['routines']).length);
      return 0;
    });
    expect(order, [1, 0]); // a1's one routine, then a2's none
    expect(server.accepts, ['a1', 'a2']);
    expect(find.text('Klora Coach set 2 new programs for you'), findsOneWidget);
    expect(find.text('Your program from Klora Coach'), findsOneWidget);
    expect(find.text('Newer'), findsOneWidget); // the newest is the program in force
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('a bundle that is not a plan says why, adds nothing, and is not accepted', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    ((server.training['assignments'] as List)[0] as Map)['bundle'] = {'routines': []};
    late AddPlan add;
    final store = await pumpCoach(tester, server, ValueNotifier<int>(0), wire: (s) => add = addPlanFor(s));

    expect(find.text('Couldn’t set up your new program: this isn’t an openGym plan file'), findsOneWidget);
    expect(routinesOf(store), isEmpty);
    expect(server.accepts, isEmpty);
    expect(store.appliedAssignments, isEmpty);
    await tester.pumpAndSettle(const Duration(seconds: 4));

    // Not tried again on every refresh.
    await reload(tester, store, add);
    expect(find.textContaining('Couldn’t set up'), findsNothing);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('a pinned training week replaces the client’s week', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    final a = (server.training['assignments'] as List)[0] as Map;
    a['bundle'] = {...programBundle(), 'week': {'1': ['d1'], '4': ['d2']}};
    a['schedule'] = {'mode': 'days', 'week': {'1': ['d1'], '4': ['d2']}};
    final store = await pumpCoach(
      tester,
      server,
      ValueNotifier<int>(0),
      wire: addPlanFor,
      seed: (s) => s['week'] = {'2': ['old'], '6': ['old']},
    );
    expect(find.text('Mon · Thu'), findsOneWidget);
    expect(weekNames(store), {'1': ['Day A'], '4': ['Day B']});
    expect(store.pendingWeekPick, isNull);
    expect(find.byKey(const ValueKey('coach-pick-days')), findsNothing);
    expect(server.accepts, ['a1']);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('"N days a week": applied at once, then a card asks for the weekdays and sets the week', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    final a = (server.training['assignments'] as List)[0] as Map;
    a['bundle'] = programBundle();
    a['schedule'] = {'mode': 'perWeek', 'days': 3};
    final badge = ValueNotifier<int>(0);
    final store = await pumpCoach(
      tester,
      server,
      badge,
      wire: addPlanFor,
      seed: (s) => s['week'] = {'2': ['old']},
    );
    expect(find.text('3 days a week'), findsOneWidget);
    // The routines are in, and accepted; the week is not touched until the days are picked.
    expect(routinesOf(store).map((r) => r['name']).toList(), ['Day A', 'Day B']);
    expect(server.accepts, ['a1']);
    expect(store.S['week'], {'2': ['old']});
    expect(find.text('Klora Coach set a new program for you — pick your training days'), findsOneWidget);
    expect(find.text('Klora Coach set your program: pick your 3 training days'), findsOneWidget);
    expect(badge.value, 1);

    // Closing the picker changes nothing, and the card stays.
    await tester.tap(find.byKey(const ValueKey('coach-pick-days-button')));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(20, 20)); // the scrim
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('weekday-picker')), findsNothing);
    expect(store.pendingWeekPick, isNotNull);

    await tester.tap(find.byKey(const ValueKey('coach-pick-days-button')));
    await tester.pumpAndSettle();
    expect(find.text('Pick your 3 training days'), findsOneWidget);
    for (final d in [5, 1, 3]) {
      await tester.tap(find.byKey(ValueKey('weekday-$d')));
      await tester.pump();
    }
    // A fourth day is not taken while three are picked.
    await tester.tap(find.byKey(const ValueKey('weekday-6')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('weekday-confirm')));
    await tester.pumpAndSettle();

    expect(weekNames(store), {'1': ['Day A'], '3': ['Day B'], '5': ['Day A']});
    expect(store.pendingWeekPick, isNull);
    expect(find.byKey(const ValueKey('coach-pick-days')), findsNothing);
    expect(badge.value, 0);
    expect(routinesOf(store), hasLength(2));
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('the assignment previews its exercises, supersets in their colours', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    final a = (server.training['assignments'] as List)[0] as Map;
    a['bundle'] = buildPlanBundle({
      'unit': 'kg',
      'customEx': <dynamic>[],
      'week': <String, dynamic>{},
      'routines': <dynamic>[
        {
          'id': 'd1',
          'name': 'Leg day',
          'ex': [
            {'id': '0025', 'sets': 3, 'reps': 5, 'sg': 's1'},
            {'id': '0031', 'sets': 3, 'reps': 8, 'sg': 's1'},
            {'id': '0043', 'sets': 3, 'reps': 5},
          ],
        },
      ],
    }, 'Leg day');
    await pumpCoach(tester, server, ValueNotifier<int>(0));
    expect(find.text('Superset A'), findsOneWidget);
    expect(find.byKey(const ValueKey('superset-bar-0')), findsNWidgets(2));
  });

  testWidgets('a program is one block: its days numbered, a day’s warm-up first, the days listed to pick', (tester) async {
    loadTestExerciseDb();
    final server = serverWithTraining();
    final a = (server.training['assignments'] as List)[0] as Map;
    a['bundle'] = buildPlanBundle({
      'unit': 'kg',
      'customEx': <dynamic>[],
      'week': <String, dynamic>{},
      'routines': asOneBlock(<dynamic>[
        <String, dynamic>{
          'id': 'd1',
          'name': 'Push',
          'ex': [
            {'id': '0025', 'sets': 2, 'reps': 10, 'wu': true},
            {'id': '0025', 'sets': 3, 'reps': 5, 'weight': 60},
          ],
        },
        <String, dynamic>{'id': 'd2', 'name': 'Pull', 'ex': [{'id': '0031', 'sets': 3, 'reps': 8}]},
      ], 'Summer cut'),
    }, 'Summer cut');
    a['schedule'] = {'mode': 'perWeek', 'days': 2};
    final store = await pumpCoach(tester, server, ValueNotifier<int>(0), wire: addPlanFor);
    // The preview: the days in their block, the warm-up under its pill and the rest under Workout.
    expect(find.text('DAY 1 · PUSH'), findsOneWidget);
    expect(find.text('DAY 2 · PULL'), findsOneWidget);
    expect(find.byType(KWarmupTag), findsOneWidget);
    expect(find.text('Workout'), findsOneWidget);
    expect(find.textContaining('2 days · '), findsOneWidget);
    // In the plan as one block named after the program.
    expect({for (final r in routinesOf(store)) r['blockName']}, {'Summer cut'});
    expect({for (final r in routinesOf(store)) r['blockId']}, hasLength(1));
    // The card asking for the weekdays lists the days in the order they go on them.
    final card = find.byKey(const ValueKey('coach-pick-days'));
    expect(find.descendant(of: card, matching: find.text('Day 1 · Push')), findsOneWidget);
    expect(find.descendant(of: card, matching: find.text('Day 2 · Pull')), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('a quick reply is sent to the coach', (tester) async {
    final server = serverWithTraining();
    final badge = ValueNotifier<int>(0);
    await pumpCoach(tester, server, badge);
    await tester.drag(find.byType(ListView), const Offset(0, -400));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Feeling sore today'));
    await tester.pumpAndSettle();
    expect(server.sent, ['Feeling sore today']);
    expect(find.text('Feeling sore today'), findsNWidgets(2)); // the chip and the new bubble
  });

  testWidgets('a failed load offers Try again', (tester) async {
    final server = UiServer();
    final badge = ValueNotifier<int>(0);
    final store = await makeStore(server); // signed out: no api
    addTearDown(store.dispose);
    await tester.pumpWidget(
      wrap(
        store,
        CoachBadge(
          notifier: badge,
          child: const Scaffold(body: CoachScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Couldn’t load your coaching'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
  });

  group('live over the realtime stream', () {
    // The Coach tab in the background (the shell keeps it built in its IndexedStack while
    // another tab is on screen), wired to the plan, with the realtime stream open.
    Future<AppStore> pumpBackground(WidgetTester tester, UiServer server) async {
      loadTestExerciseDb();
      server.realtime = true;
      phone(tester);
      final store = await makeStore(server, signedIn: true);
      addTearDown(store.dispose);
      await tester.runAsync(store.boot);
      await tester.pumpWidget(
        wrap(
          store,
          CoachBadge(
            notifier: ValueNotifier<int>(0),
            child: Scaffold(body: CoachScreen(active: false, addPlan: addPlanFor(store))),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return store;
    }

    UiServer nothingNew() => UiServer()
      ..training = {
        'trainer': {'name': 'Klora Coach'},
        'assignments': <dynamic>[],
        'messages': <dynamic>[],
        'unread': 0,
      };

    void setProgram(UiServer server, String id) => (server.training['assignments'] as List).insert(0, {
      'id': id,
      'at': now,
      'name': 'Program',
      'note': '',
      'routines': 2,
      'exercises': 2,
      'bundle': programBundle(),
      'accepted': null,
    });

    int trainingReads(UiServer server) => server.requests.where((r) => r.url.path == '/api/client/training').length;

    testWidgets('a program the trainer sets goes into the plan as it arrives, tab on screen or not', (tester) async {
      final server = nothingNew();
      final store = await pumpBackground(tester, server);
      expect(routinesOf(store), isEmpty);
      final reads = trainingReads(server);

      setProgram(server, 'a9');
      server.emit('assignment', {'client': 'u1', 'id': 'a9'});
      await tester.pumpAndSettle();

      expect(trainingReads(server), reads + 1);
      expect(routinesOf(store).map((r) => r['name']).toList(), ['Day A', 'Day B']);
      expect(server.accepts, ['a9']);
      expect(store.appliedAssignments, ['a9']);
      expect(find.text('Klora Coach set a new program for you'), findsOneWidget);
      // In the background the thread is not marked read.
      expect(server.requests.where((r) => r.url.path == '/api/client/training').every((r) => r.url.query != 'read=1'), isTrue);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('an assignment for someone else is not read for', (tester) async {
      final server = nothingNew();
      final store = await pumpBackground(tester, server);
      final reads = trainingReads(server);
      server.emit('assignment', {'client': 'someone-else', 'id': 'a9'});
      await tester.pumpAndSettle();
      expect(trainingReads(server), reads);
      expect(routinesOf(store), isEmpty);
    });

    testWidgets('a goal the trainer sets is read again into the store; one for someone else is not', (tester) async {
      final server = nothingNew()..training['goals'] = <dynamic>[];
      final store = await pumpBackground(tester, server);
      expect(store.goals, isEmpty);
      (server.training['goals'] as List).add({'id': 't1', 'by': 'trainer', 'kind': 'reps', 'ex': 'pullup', 'r': 15, 'at': 1});
      final reads = trainingReads(server);
      server.emit('goal', {'client': 'someone-else', 'id': 't1'});
      await tester.pumpAndSettle();
      expect(trainingReads(server), reads);
      server.emit('goal', {'client': 'u1', 'id': 't1'});
      await tester.pumpAndSettle();
      expect(store.goals!.map((g) => g['id']), ['t1']);
      expect(store.goalsTrainer, 'Klora Coach');
    });

    testWidgets('the trainer’s steps and videos change in the store as she edits them', (tester) async {
      final server = nothingNew()..videos = {};
      final store = await pumpBackground(tester, server);
      server.emit('howto', {
        'id': '0025',
        'steps': ['Her step.'],
      });
      server.emit('videos', {'id': '0025', 'url': 'https://youtu.be/x'});
      await tester.pumpAndSettle();
      expect(store.howtoFor('0025'), ['Her step.']);
      expect(store.videoFor('0025'), 'https://youtu.be/x');
      server.emit('howto', {'id': '0025', 'steps': null});
      await tester.pumpAndSettle();
      expect(store.howtoFor('0025'), isNull);
    });

    testWidgets('the trainer’s forms are read with the tab, and again on `forms` and on a `form` of theirs', (tester) async {
      final server = nothingNew()..forms = [];
      final store = await pumpBackground(tester, server);
      expect(store.forms, isEmpty);
      int formReads() => server.requests.where((r) => r.url.path == '/api/client/forms').length;

      server.forms!.add({'id': 'f1', 'title': 'Weekly check-in', 'description': '', 'fields': <dynamic>[], 'repeat': true, 'last': null});
      server.emit('forms', {});
      await tester.pumpAndSettle();
      expect(store.forms!.map((f) => f['title']), ['Weekly check-in']);

      final reads = formReads();
      server.emit('form', {'client': 'someone-else', 'formId': 'f1', 'id': 'r1'});
      await tester.pumpAndSettle();
      expect(formReads(), reads);
      server.forms!.first['last'] = {'id': 'r1', 'at': 1, 'answers': <String, dynamic>{}};
      server.emit('form', {'client': 'u1', 'formId': 'f1', 'id': 'r1'});
      await tester.pumpAndSettle();
      expect(formReads(), reads + 1);
      expect(store.forms!.single['last'], isNotNull);
    });
  });
}
