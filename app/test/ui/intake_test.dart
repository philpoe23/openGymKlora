import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/ui/onboarding/intake_gate.dart';
import 'package:klora_app/ui/onboarding/intake_screen.dart';

import 'ui_harness.dart';

void main() {
  Future<AppStore> pumpGate(WidgetTester tester, UiServer server) async {
    phone(tester);
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    await tester.pumpWidget(wrap(store, const IntakeGate(child: Text('THE APP'))));
    await tester.pumpAndSettle();
    return store;
  }

  /// The step's own list (each TextField has a Scrollable of its own).
  Finder stepList() => find
      .descendant(
        of: find.byWidgetPredicate((w) => w is ListView && '${w.key}'.contains('intake-step-')),
        matching: find.byType(Scrollable),
      )
      .first;

  Future<void> reveal(WidgetTester tester, Finder f) async {
    await tester.scrollUntilVisible(f, 250, scrollable: stepList());
    await tester.pumpAndSettle();
  }

  Future<void> next(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('intake-next')));
    await tester.pumpAndSettle();
  }

  Future<void> type(WidgetTester tester, String path, String text) async {
    final f = find.byKey(ValueKey('intake-$path'));
    await reveal(tester, f);
    await tester.enterText(f, text);
    await tester.pump();
  }

  Future<void> answer(WidgetTester tester, String path, String yesNo) async {
    final f = find.descendant(of: find.byKey(ValueKey('intake-$path')), matching: find.text(yesNo));
    await reveal(tester, f);
    await tester.tap(f);
    await tester.pumpAndSettle();
  }

  Future<void> tick(WidgetTester tester, String path) async {
    final f = find.byKey(ValueKey('intake-$path'));
    await reveal(tester, f);
    await tester.tap(f);
    await tester.pumpAndSettle();
  }

  /// Welcome → about → emergency → the health check, all filled in; ends on the health check.
  Future<void> throughScreening(WidgetTester tester, {bool anyYes = false}) async {
    await next(tester); // welcome
    await tester.tap(find.byKey(const ValueKey('intake-about.dob')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await next(tester);
    await type(tester, 'emergency.name', 'Jo');
    await type(tester, 'emergency.phone', '0400 111 111');
    await next(tester);
    for (var i = 0; i < 6; i++) {
      await answer(tester, 'stage1.$i', anyYes && i == 2 ? 'Yes' : 'No');
    }
  }

  group('the gate', () {
    testWidgets('a client who has not sent the forms sees them first', (tester) async {
      await pumpGate(tester, UiServer());
      expect(find.byType(IntakeScreen), findsOneWidget);
      expect(find.text('Before your first session'), findsOneWidget);
      expect(find.text('THE APP'), findsNothing);
    });

    testWidgets('forms already on the server: straight into the app, and not asked again', (tester) async {
      final server = UiServer()..intake = {'answers': {}, 'at': 1};
      final store = await pumpGate(tester, server);
      expect(find.text('THE APP'), findsOneWidget);
      expect((await store.loadIntake()).done, isTrue);
    });

    testWidgets('the trainer is never asked', (tester) async {
      await pumpGate(tester, UiServer()..admin = true);
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('a server from before the forms does not lock the client out', (tester) async {
      await pumpGate(tester, UiServer()..intakeStatus = 404);
      expect(find.text('THE APP'), findsOneWidget);
    });
  });

  group('the flow', () {
    testWidgets('a step says what it still needs before moving on', (tester) async {
      await pumpGate(tester, UiServer());
      await next(tester); // welcome
      expect(find.text('Step 1 of 8'), findsOneWidget);
      await next(tester);
      expect(find.text('Add your date of birth.'), findsOneWidget, reason: 'the name comes from the account');
      expect(find.text('Step 1 of 8'), findsOneWidget);
    });

    testWidgets('a yes on the health check asks for medical guidance first', (tester) async {
      await pumpGate(tester, UiServer());
      await throughScreening(tester, anyYes: true);
      await reveal(tester, find.byKey(const ValueKey('intake-guidance')));
      expect(find.byKey(const ValueKey('intake-guidance')), findsOneWidget);
    });

    testWidgets('the weighted total counts vigorous minutes twice, as you type', (tester) async {
      await pumpGate(tester, UiServer());
      await throughScreening(tester);
      await next(tester);
      await type(tester, 'activity.light.minutes', '60');
      await type(tester, 'activity.vigorous.minutes', '50');
      await reveal(tester, find.byKey(const ValueKey('intake-activity-total')));
      expect(find.textContaining('160  min / week', findRichText: true), findsOneWidget);
      expect(find.textContaining('Keep going'), findsOneWidget);
    });

    testWidgets('filled in, signed and sent: the trainer has it and the app opens', (tester) async {
      final server = UiServer();
      final store = await pumpGate(tester, server);
      await throughScreening(tester);
      await next(tester); // → activity
      await next(tester); // → health (optional)
      await answer(tester, 'health.smoking', 'No');
      await next(tester); // → goals
      await type(tester, 'goals.improve', 'Get stronger');
      await next(tester); // → training
      await tester.tap(find.byKey(const ValueKey('intake-day-mon')));
      await tester.tap(find.byKey(const ValueKey('intake-day-thu')));
      await tester.pump();
      await next(tester); // → agreement

      await next(tester);
      expect(find.textContaining('accept the agreement'), findsOneWidget);
      expect(server.intakeSent, isEmpty);

      await tick(tester, 'consent.agreed');
      await tick(tester, 'consent.adult');
      await tick(tester, 'consent.accurate');
      await type(tester, 'consent.signature', 'Ana Silva');
      await next(tester);

      expect(server.intakeSent, hasLength(1));
      final sent = server.intakeSent.single;
      expect(sent['about'], containsPair('name', 'Ana'));
      expect(sent['emergency'], containsPair('phone', '0400 111 111'));
      expect(sent['stage1'], List.filled(6, false));
      expect((sent['training'] as Map)['days'], ['mon', 'thu']);
      expect((sent['goals'] as Map)['improve'], 'Get stronger');
      expect((sent['consent'] as Map)['signature'], 'Ana Silva');

      expect(find.text('All sent to your trainer'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('intake-done')));
      await tester.pumpAndSettle();
      expect(find.text('THE APP'), findsOneWidget);
      expect((await store.loadIntake()).done, isTrue);
    });

    testWidgets('answers are kept on the phone as a draft until sent', (tester) async {
      final store = await pumpGate(tester, UiServer());
      await next(tester);
      await type(tester, 'about.phone', '0400 222 333');
      await tester.pump(const Duration(seconds: 1));
      final draft = (await store.loadIntake()).draft;
      expect(draft?['about'], containsPair('phone', '0400 222 333'));
    });
  });
}
