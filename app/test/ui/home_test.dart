import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/format.dart' show DAYN, isoOf, jsDay, todayISO;
import 'package:klora_app/engine/greetings.dart' show lineOfTheDay;
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/ui/screens/home.dart';
import 'package:klora_app/ui/shell.dart';
import 'package:klora_app/ui/widgets/common.dart';
import 'package:klora_app/ui/widgets/start_action.dart';
import 'package:klora_app/ui/widgets/workout_tile.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../engine/_exdb.dart';
import 'ui_harness.dart';

JMap _push() => {
  'id': 'r1',
  'name': 'Push A',
  'ex': [
    {'id': '0025', 'sets': 3, 'reps': 5, 'weight': 60},
    {'id': '0289', 'sets': 3, 'reps': 10, 'weight': 24},
  ],
};

void main() {
  setUpAll(loadTestExerciseDb);

  Future<AppStore> seeded(WidgetTester tester, void Function(JMap s) fn) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    store.update(fn);
    return store;
  }

  Future<List<List<String>?>> pumpHome(WidgetTester tester, AppStore store) async {
    final starts = <List<String>?>[];
    await tester.pumpWidget(
      wrap(
        store,
        StartAction(
          start: (context, {routineIds}) async => starts.add(routineIds),
          child: const Scaffold(body: HomeScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return starts;
  }

  testWidgets('a planned day shows the routine, its exercises as chips, and Start', (tester) async {
    final dow = jsDay(DateTime.now());
    final store = await seeded(tester, (s) {
      s['routines'] = [_push()];
      s['week'] = {'$dow': 'r1'};
    });
    store.user = {'id': 'u1', 'name': 'Ana Silva'};
    final starts = await pumpHome(tester, store);

    expect(find.text('${greetingFor(DateTime.now())}, Ana'), findsOneWidget);
    expect(find.text('Push A'), findsOneWidget);
    expect(find.widgetWithText(KChip, 'Barbell Bench Press'), findsOneWidget);
    expect(find.widgetWithText(KChip, 'Dumbbell Bench Press'), findsOneWidget);
    expect(find.text('2 exercises · 6 sets'), findsOneWidget);

    await tester.tap(find.text('Start workout'));
    await tester.pump();
    expect(starts, [
      ['r1'],
    ]);
  });

  testWidgets('a rest day says what is next and when', (tester) async {
    final tomorrow = DateTime.now().add(const Duration(days: 1));
    final store = await seeded(tester, (s) {
      s['routines'] = [_push()];
      s['week'] = {'${jsDay(tomorrow)}': 'r1'};
    });
    await pumpHome(tester, store);

    expect(find.text('Rest day'), findsOneWidget);
    expect(find.text('Next up: Push A on ${DAYN[jsDay(tomorrow)]}'), findsOneWidget);
    expect(find.text('Start workout'), findsNothing);
    expect(find.text('Train anyway'), findsOneWidget);
  });

  testWidgets('a day of a block reads "Day N · name", its block in the line beneath', (tester) async {
    final dow = jsDay(DateTime.now());
    final tomorrow = DateTime.now().add(const Duration(days: 1));
    final store = await seeded(tester, (s) {
      s['routines'] = [
        {..._push(), 'blockId': 'b1', 'blockName': 'Summer cut'},
        {'id': 'r2', 'name': 'Legs', 'ex': <dynamic>[], 'blockId': 'b1', 'blockName': 'Summer cut'},
      ];
      s['week'] = {'$dow': 'r1', '${jsDay(tomorrow)}': 'r2'};
    });
    await pumpHome(tester, store);
    expect(find.text('Day 1 · Push A'), findsOneWidget);
    expect(find.text('Summer cut · 2 exercises · 6 sets'), findsOneWidget);
  });

  testWidgets('a rest day names the next day with its block', (tester) async {
    final tomorrow = DateTime.now().add(const Duration(days: 1));
    final store = await seeded(tester, (s) {
      s['routines'] = [
        {..._push(), 'blockId': 'b1', 'blockName': 'Summer cut'},
      ];
      s['week'] = {'${jsDay(tomorrow)}': 'r1'};
    });
    await pumpHome(tester, store);
    expect(find.text('Next up: Summer cut · Day 1 · Push A on ${DAYN[jsDay(tomorrow)]}'), findsOneWidget);
  });

  testWidgets('no routines at all: the coach has not sent a plan', (tester) async {
    final store = await seeded(tester, (s) {});
    await pumpHome(tester, store);
    expect(find.text('No plan yet'), findsOneWidget);
    expect(find.text('Open Coach'), findsOneWidget);
  });

  testWidgets('a quick weigh-in writes today’s entry into S.bodyweight', (tester) async {
    final yesterday = isoOf(DateTime.now().subtract(const Duration(days: 1)));
    final store = await seeded(tester, (s) {
      s['bodyweight'] = [
        {'d': yesterday, 'w': 73, 't': 1},
      ];
    });
    await pumpHome(tester, store);
    expect(find.text('73 kg'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('log-weight')));
    await tester.pumpAndSettle();
    expect(find.text('Log body weight'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('weight-input')), '72.4');
    await tester.tap(find.byKey(const ValueKey('save-weight')));
    await tester.pumpAndSettle();

    final bw = store.S['bodyweight'] as List;
    expect(bw, hasLength(2));
    expect(bw.first, {'d': yesterday, 'w': 73, 't': 1});
    expect(bw.last['d'], todayISO());
    expect(bw.last['w'], 72.4);
    expect(bw.last['t'], isA<int>());
    expect(find.text('72.4 kg'), findsOneWidget);

    // A second weigh-in the same day replaces it.
    await tester.tap(find.byKey(const ValueKey('log-weight')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('weight-input')), '72');
    await tester.tap(find.byKey(const ValueKey('save-weight')));
    await tester.pumpAndSettle();
    expect(store.S['bodyweight'], hasLength(2));
    expect((store.S['bodyweight'] as List).last['w'], 72);
  });

  testWidgets('the coach card names the coach and what is waiting, and opens the Coach tab', (tester) async {
    phone(tester);
    final server = UiServer()
      ..training = {
        'trainer': {'name': 'Klora Coach'},
        'assignments': [
          {'id': 'a1', 'name': 'Leg day', 'accepted': null},
        ],
        'messages': <dynamic>[],
        'unread': 2,
      };
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    final tabs = <int>[];
    await tester.pumpWidget(
      wrap(
        store,
        ShellNav(index: 0, goTo: tabs.add, child: const Scaffold(body: HomeScreen())),
        mode: ThemeMode.dark,
      ),
    );
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();

    expect(find.text('2 new messages'), findsOneWidget);
    expect(find.textContaining('routine'), findsNothing); // a program is set, not offered
    expect(find.text('From Klora Coach'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('coach-nudge')));
    expect(tabs, [3]);
  });

  testWidgets('a program waiting on its weekdays asks for them on Home, and the pick sets the week', (tester) async {
    final store = await seeded(tester, (s) {
      s['routines'] = [
        {..._push(), 'id': 'p1', 'name': 'Day A'},
        {..._push(), 'id': 'p2', 'name': 'Day B'},
      ];
      s['week'] = {'0': ['old']};
      s[AppStore.kPick] = {'id': 'a1', 'days': 2, 'routines': ['p1', 'p2'], 'name': 'Strength block', 'coach': 'Chloe'};
    });
    await pumpHome(tester, store);
    expect(find.text('Chloe set your program: pick your 2 training days'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('coach-pick-days-button')));
    await tester.pumpAndSettle();
    expect(find.text('Pick your 2 training days'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('weekday-4')));
    await tester.tap(find.byKey(const ValueKey('weekday-2')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('weekday-confirm')));
    await tester.pumpAndSettle();

    expect(store.S['week'], {'2': ['p1'], '4': ['p2']});
    expect(store.pendingWeekPick, isNull);
    expect(find.byKey(const ValueKey('coach-pick-days')), findsNothing);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  group('PB goals', () {
    UiServer goalServer() => UiServer()
      ..training = {
        'trainer': {'name': 'Chloe'},
        'assignments': <dynamic>[],
        'messages': <dynamic>[],
        'unread': 0,
        'goals': [
          {'id': 't1', 'by': 'trainer', 'kind': 'lift', 'ex': '0025', 'w': 100, 'r': 1, 'unit': 'kg', 'at': 1, 'note': 'By the meet'},
          {'id': 'c1', 'by': 'client', 'kind': 'reps', 'ex': 'my-pullup', 'exName': 'Strict pull-up', 'r': 15, 'at': 2},
        ],
      };

    Future<AppStore> pumpGoals(WidgetTester tester, UiServer server) async {
      phone(tester);
      final store = await makeStore(server, signedIn: true);
      addTearDown(store.dispose);
      await tester.runAsync(store.boot);
      store.update((s) {
        s['workouts'] = [
          {
            'id': 'w1',
            'name': 'Bench day',
            'd': '2026-11-01',
            'entries': [
              {
                'id': '0025',
                'sets': [
                  {'w': 80, 'r': 3, 'done': true},
                ],
              },
              {
                'id': 'my-pullup',
                'sets': [
                  {'w': 0, 'r': 12, 'done': true},
                ],
              },
            ],
          },
        ];
      });
      await tester.pumpWidget(
        wrap(
          store,
          ShellNav(index: 0, goTo: (_) {}, child: const Scaffold(body: HomeScreen())),
        ),
      );
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const ValueKey('goals-card')));
      await tester.pumpAndSettle();
      return store;
    }

    Future<void> settle(WidgetTester tester) async {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
    }

    testWidgets('lists the trainer’s and the client’s own goals with how far along each is', (tester) async {
      await pumpGoals(tester, goalServer());
      final card = find.byKey(const ValueKey('goals-card'));
      Finder inCard(String text) => find.descendant(of: card, matching: find.text(text));
      expect(inCard('My goals'), findsOneWidget);
      expect(inCard('Barbell Bench Press'), findsOneWidget);
      expect(inCard('100 kg'), findsOneWidget);
      expect(inCard('Best 80 kg'), findsOneWidget);
      expect(inCard('Set by Chloe'), findsOneWidget);
      expect(inCard('By the meet'), findsOneWidget);
      expect(inCard('Strict pull-up'), findsOneWidget);
      expect(inCard('15 reps'), findsOneWidget);
      expect(inCard('Best 12 reps'), findsOneWidget);
      expect(inCard('Set by you'), findsOneWidget);

      // The trainer's goal is read-only.
      await tester.tap(inCard('Barbell Bench Press'));
      await tester.pumpAndSettle();
      expect(find.text('Edit goal'), findsNothing);
    });

    testWidgets('a goal of their own is edited and deleted', (tester) async {
      final server = goalServer();
      final store = await pumpGoals(tester, server);
      await tester.tap(find.byKey(const ValueKey('goal-c1')));
      await tester.pumpAndSettle();
      expect(find.text('Edit goal'), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('goal-reps')), '20');
      await tester.tap(find.byKey(const ValueKey('save-goal')));
      await settle(tester);
      expect(server.goalPosts.last, {'id': 'c1', 'kind': 'reps', 'ex': 'my-pullup', 'exName': 'Strict pull-up', 'r': 20});
      expect(find.text('Edit goal'), findsNothing);
      expect(find.text('20 reps'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('goal-c1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('delete-goal')));
      await tester.pumpAndSettle();
      expect(find.text('Delete this goal?'), findsOneWidget);
      await tester.tap(find.text('Delete'));
      await settle(tester);
      expect(store.goals!.map((g) => g['id']), ['t1']);
      expect(find.text('Strict pull-up'), findsNothing);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('a new goal: an exercise first, then its target; a refusal shows the server’s message', (tester) async {
      final server = goalServer();
      await pumpGoals(tester, server);
      await tester.tap(find.byKey(const ValueKey('add-goal')));
      await tester.pumpAndSettle();
      expect(find.text('New goal'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('save-goal')));
      await tester.pump();
      expect(find.text('Pick an exercise first'), findsOneWidget);
      expect(server.goalPosts, isEmpty);

      await tester.tap(find.byKey(const ValueKey('goal-exercise')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const ValueKey('exercise-search')), 'smith bench press');
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('pick-0748')));
      await tester.pumpAndSettle();
      expect(find.text('Smith Bench Press'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('save-goal')));
      await tester.pump();
      expect(find.text('Give the weight to lift'), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('goal-weight')), '90');

      server.goalRefusal = 'that exercise is not in the library';
      await tester.tap(find.byKey(const ValueKey('save-goal')));
      await settle(tester);
      expect(find.text('that exercise is not in the library'), findsOneWidget);
      expect(find.text('New goal'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('save-goal')));
      await settle(tester);
      expect(server.goalPosts.last, {'kind': 'lift', 'ex': '0748', 'exName': 'Smith Bench Press', 'w': 90, 'r': 1, 'unit': 'kg'});
      expect(find.text('New goal'), findsNothing);
      expect(find.descendant(of: find.byKey(const ValueKey('goals-card')), matching: find.text('Smith Bench Press')), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('no card signed out', (tester) async {
      final store = await seeded(tester, (s) {});
      await pumpHome(tester, store);
      expect(find.byKey(const ValueKey('goals-card')), findsNothing);
    });
  });

  test('logBodyWeight keeps the list in day order', () {
    final s = <String, dynamic>{
      'bodyweight': [
        {'d': '2026-11-10', 'w': 70, 't': 1},
      ],
    };
    logBodyWeight(s, 69.96, today: '2026-11-01', now: 5);
    expect(s['bodyweight'], [
      {'d': '2026-11-01', 'w': 70, 't': 5},
      {'d': '2026-11-10', 'w': 70, 't': 1},
    ]);
  });

  testWidgets('recent workouts show and lead to History', (tester) async {
    final today = todayISO();
    final store = await seeded(tester, (s) {
      s['workouts'] = [
        for (var i = 0; i < 4; i++)
          {
            'id': 'w$i',
            'name': 'Session $i',
            'd': today,
            'start': 1000,
            'end': 1000 + 45 * 60000,
            'entries': <dynamic>[],
          },
      ];
    });
    await pumpHome(tester, store);
    await tester.scrollUntilVisible(find.text('See all'), 200);
    expect(find.widgetWithText(WorkoutTile, 'Session 3'), findsOneWidget);
    expect(find.text('Session 0'), findsNothing);
    await tester.tap(find.text('See all'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(KHeader, 'History'), findsOneWidget);
  });

  testWidgets('the line for the day sits under the greeting, picked for this person and today', (tester) async {
    final store = await seeded(tester, (s) {});
    store.user = {'id': 'u1', 'name': 'Ana Silva'};
    await pumpHome(tester, store);

    final line = lineOfTheDay(DateTime.now(), 'u1');
    expect(find.descendant(of: find.byKey(const ValueKey('day-line')), matching: find.text(line)), findsOneWidget);
    expect(find.byIcon(LucideIcons.sparkles), findsOneWidget);
    final header = tester.getRect(find.byType(KHeader));
    expect(tester.getRect(find.byKey(const ValueKey('day-line'))).top, greaterThanOrEqualTo(header.bottom));
  });
}
