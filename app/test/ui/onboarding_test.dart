import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/ui/onboarding/onboarding_flow.dart';
import 'package:klora_app/ui/onboarding/onboarding_gate.dart';
import 'package:klora_app/ui/screens/form.dart';
import 'package:klora_app/ui/screens/health_forms.dart';
import 'package:klora_app/ui/screens/settings.dart';

import 'ui_harness.dart';

/// A day this year, so the date reads without a year ("4 Mar").
final _sentAt = DateTime(DateTime.now().year, 3, 4, 9).millisecondsSinceEpoch;

const _agreementText =
    'This agreement is for participating in personal strength, fitness and conditioning training with your trainer.\n\n'
    'I understand that exercise carries some risk of injury, and I will tell my trainer about any pain, illness or change in my health.\n\n'
    'I take part of my own free will.';

/// The three built-in onboarding forms, as the server seeds them (cut down), then a check-in.
List<JMap> builtins({bool consultationSent = false}) => [
  {
    'id': 'consult',
    'title': 'Client consultation',
    'description': 'Your goals, how you want to feel, and how you like to train.',
    'onboarding': true,
    'builtin': 'consultation',
    'repeat': false,
    'last': consultationSent ? {'id': 'r0', 'at': _sentAt, 'answers': {'name': 'Ana Silva'}} : null,
    'fields': [
      {'id': 'name', 'type': 'short', 'label': 'Full name', 'required': true},
    ],
  },
  {
    'id': 'screen',
    'title': 'Pre-exercise screening',
    'description': 'The standard Australian health check (APSS).',
    'onboarding': true,
    'builtin': 'screening',
    'repeat': false,
    'last': null,
    'fields': [
      {'id': 'heart', 'type': 'yesno', 'label': 'Has your doctor told you that you have a heart condition?', 'required': true, 'flag': 'clearance', 'flagText': 'heart'},
      {'id': 'light', 'type': 'number', 'label': 'Light minutes a week', 'role': 'minLight'},
      {'id': 'vig', 'type': 'number', 'label': 'Vigorous minutes a week', 'role': 'minVigorous'},
    ],
  },
  {
    'id': 'agree',
    'title': 'Participation agreement',
    'description': 'Read and sign.',
    'onboarding': true,
    'builtin': 'agreement',
    'repeat': false,
    'last': null,
    'fields': [
      {'id': 'text', 'type': 'heading', 'label': 'Agreement', 'help': _agreementText},
      {'id': 'adult', 'type': 'agree', 'label': 'I am 18 years or older.', 'required': true},
      {'id': 'sig', 'type': 'short', 'label': 'Signature: type your full name', 'required': true},
    ],
  },
  {'id': 'weekly', 'title': 'Weekly check-in', 'repeat': true, 'last': null, 'fields': <dynamic>[]},
];

void main() {
  Future<void> settle(WidgetTester tester) async {
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
  }

  Future<AppStore> pumpGate(WidgetTester tester, UiServer server) async {
    phone(tester);
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    await tester.pumpWidget(wrap(store, const OnboardingGate(child: Text('THE APP'))));
    await settle(tester);
    return store;
  }

  Finder inField(String id, Finder f) => find.descendant(of: find.byKey(ValueKey('form-field-$id')), matching: f);

  Future<void> tapIn(WidgetTester tester, Finder f) async {
    await tester.ensureVisible(f);
    await tester.pumpAndSettle();
    await tester.tap(f);
    await tester.pumpAndSettle();
  }

  Future<void> send(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('form-send')));
    await settle(tester);
  }

  test('onboardingToFill: the unsent onboarding forms, in order; none once onboarded', () {
    final forms = builtins(consultationSent: true);
    expect(onboardingToFill(forms, onboarded: false).map((f) => f['id']), ['screen', 'agree']);
    expect(onboardingToFill(forms, onboarded: true), isEmpty);
  });

  group('the gate', () {
    testWidgets('a client with onboarding forms to fill in sees the welcome first', (tester) async {
      await pumpGate(tester, UiServer()..forms = builtins());
      expect(find.byType(OnboardingFlow), findsOneWidget);
      expect(find.text('Before your first session'), findsOneWidget);
      for (final t in ['Client consultation', 'Pre-exercise screening', 'Participation agreement']) {
        expect(find.text(t), findsOneWidget, reason: t);
      }
      expect(find.text('The standard Australian health check (APSS).'), findsOneWidget);
      expect(find.text('Weekly check-in'), findsNothing, reason: 'not an onboarding form');
      expect(find.text('Only your trainer sees your answers.'), findsOneWidget);
      expect(find.text('Not you? Sign out'), findsOneWidget);
      expect(find.text('THE APP'), findsNothing);
    });

    testWidgets('only the forms not sent yet are asked for', (tester) async {
      await pumpGate(tester, UiServer()..forms = builtins(consultationSent: true));
      expect(find.byKey(const ValueKey('onboarding-bullet-consult')), findsNothing);
      expect(find.byKey(const ValueKey('onboarding-bullet-screen')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('onboarding-start')));
      await tester.pumpAndSettle();
      expect(find.text('Step 1 of 2'), findsOneWidget);
      expect(find.text('Pre-exercise screening'), findsOneWidget);
    });

    testWidgets('no onboarding forms: straight into the app', (tester) async {
      await pumpGate(tester, UiServer()..forms = [builtins().last]);
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('every onboarding form sent: straight into the app', (tester) async {
      final forms = [
        for (final f in builtins()) {...f, 'last': {'id': 'r', 'at': _sentAt, 'answers': <String, dynamic>{}}},
      ];
      await pumpGate(tester, UiServer()..forms = forms);
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('a form made "onboarding" after the client was onboarded does not gate them', (tester) async {
      final server = UiServer()
        ..onboarded = true
        ..forms = builtins();
      await pumpGate(tester, server);
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('the trainer is never asked', (tester) async {
      await pumpGate(tester, UiServer()
        ..admin = true
        ..forms = builtins());
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('a server from before the forms (404) does not lock the client out', (tester) async {
      await pumpGate(tester, UiServer());
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('offline: the app opens', (tester) async {
      await pumpGate(tester, UiServer()
        ..forms = builtins()
        ..formsOffline = true);
      expect(find.text('THE APP'), findsOneWidget);
    });
  });

  group('the flow', () {
    testWidgets('welcome → each form in order → done (see a doctor first, the minutes) → the app', (tester) async {
      final server = UiServer()..forms = builtins();
      final store = await pumpGate(tester, server);
      await tester.tap(find.byKey(const ValueKey('onboarding-start')));
      await tester.pumpAndSettle();

      // 1: the consultation.
      expect(find.text('Step 1 of 3'), findsOneWidget);
      expect(find.text('Client consultation'), findsOneWidget);
      expect(find.text('Send and continue'), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('form-input-name')), 'Ana Silva');
      await send(tester);

      // 2: the screening; a yes to a clearance question.
      expect(find.text('Step 2 of 3'), findsOneWidget);
      expect(find.text('Pre-exercise screening'), findsOneWidget);
      await tapIn(tester, inField('heart', find.text('Yes')));
      await tester.enterText(find.byKey(const ValueKey('form-input-light')), '30');
      await tester.enterText(find.byKey(const ValueKey('form-input-vig')), '20');
      await send(tester);

      // 3: the agreement: read, ticked and signed.
      expect(find.text('Step 3 of 3'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-text-para-2')), findsOneWidget);
      expect(find.text('Send'), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('form-input-sig')), 'Ana Silva');
      await send(tester);
      expect(find.byKey(const ValueKey('form-problem-adult')), findsOneWidget, reason: 'the tick is required');
      expect(server.formPosts, hasLength(2));
      await tapIn(tester, find.byKey(const ValueKey('form-input-adult')));
      await send(tester);

      expect(server.formPosts.map((p) => p['formId']), ['consult', 'screen', 'agree']);
      expect(server.formPosts[1]['answers'], {'heart': true, 'light': 30, 'vig': 20});
      expect(server.formPosts[2]['answers'], {'adult': true, 'sig': 'Ana Silva'});
      expect(store.onboarded, isTrue);

      expect(find.text('All sent to your trainer'), findsOneWidget);
      expect(find.text('You can look over or update your answers any time in Settings.'), findsOneWidget);
      expect(find.byKey(const ValueKey('onboarding-guidance')), findsOneWidget);
      expect(find.textContaining('get the OK from your doctor or an allied health professional'), findsOneWidget);
      expect(find.textContaining('about 70 weighted minutes a week'), findsOneWidget);
      expect(find.textContaining('Light to moderate exercise is the place to start'), findsOneWidget);

      await tapIn(tester, find.byKey(const ValueKey('onboarding-done-button')));
      expect(find.text('THE APP'), findsOneWidget);
    });

    testWidgets('no yes on the screening: no doctor note on the done screen', (tester) async {
      final server = UiServer()
        ..forms = [
          for (final f in builtins())
            if (f['id'] == 'screen') f,
        ];
      await pumpGate(tester, server);
      await tester.tap(find.byKey(const ValueKey('onboarding-start')));
      await tester.pumpAndSettle();
      expect(find.text('Step 1 of 1'), findsOneWidget);
      await tapIn(tester, inField('heart', find.text('No')));
      await tester.enterText(find.byKey(const ValueKey('form-input-light')), '200');
      await send(tester);
      expect(find.text('All sent to your trainer'), findsOneWidget);
      expect(find.byKey(const ValueKey('onboarding-guidance')), findsNothing);
      expect(find.textContaining('about 200 weighted minutes a week. Keep that up'), findsOneWidget);
    });

    testWidgets('back from the first form goes to the welcome', (tester) async {
      await pumpGate(tester, UiServer()..forms = builtins());
      await tester.tap(find.byKey(const ValueKey('onboarding-start')));
      await tester.pumpAndSettle();
      expect(find.byType(FormScreen), findsOneWidget);
      await tester.tap(find.byTooltip('Back'));
      await tester.pumpAndSettle();
      expect(find.text('Before your first session'), findsOneWidget);
    });
  });

  group('Settings → Health & goals', () {
    Future<AppStore> pumpList(WidgetTester tester, UiServer server) async {
      phone(tester);
      final store = await makeStore(server, signedIn: true);
      addTearDown(store.dispose);
      await tester.runAsync(store.boot);
      await tester.pumpWidget(wrap(store, const HealthFormsScreen()));
      await settle(tester);
      return store;
    }

    testWidgets('opened from Settings', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer()..forms = builtins(), signedIn: true);
      addTearDown(store.dispose);
      await tester.runAsync(store.boot);
      await tester.pumpWidget(wrap(store, const SettingsScreen()));
      await tester.pumpAndSettle();
      await tapIn(tester, find.byKey(const ValueKey('settings-intake')));
      await settle(tester);
      expect(find.byType(HealthFormsScreen), findsOneWidget);
    });

    testWidgets('lists the onboarding forms with when each was sent; one opens with its answers', (tester) async {
      final server = UiServer()..forms = builtins(consultationSent: true);
      await pumpList(tester, server);
      final list = find.byKey(const ValueKey('health-forms'));
      Finder inList(String text) => find.descendant(of: list, matching: find.text(text));
      expect(inList('Client consultation'), findsOneWidget);
      expect(inList('Sent 4 Mar'), findsOneWidget);
      expect(inList('To fill in'), findsNWidgets(2));
      expect(inList('Weekly check-in'), findsNothing);

      await tester.tap(find.byKey(const ValueKey('form-consult')));
      await tester.pumpAndSettle();
      expect(find.byType(FormScreen), findsOneWidget);
      expect(find.text('Update answers'), findsOneWidget);
      expect(inField('name', find.text('Ana Silva')), findsOneWidget);
      await tester.enterText(find.byKey(const ValueKey('form-input-name')), 'Ana M. Silva');
      await send(tester);
      expect(server.formPosts.single, {
        'formId': 'consult',
        'answers': {'name': 'Ana M. Silva'},
      });
      expect(find.byType(FormScreen), findsNothing);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('none: says so plainly', (tester) async {
      await pumpList(tester, UiServer()..forms = [builtins().last]);
      expect(find.byKey(const ValueKey('health-forms-none')), findsOneWidget);
      expect(find.byKey(const ValueKey('health-forms')), findsNothing);
    });
  });
}
