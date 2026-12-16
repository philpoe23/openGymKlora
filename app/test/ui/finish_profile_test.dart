import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/ui/onboarding/finish_profile.dart';
import 'package:klora_app/ui/onboarding/onboarding_flow.dart';
import 'package:klora_app/ui/onboarding/onboarding_gate.dart';

import 'ui_harness.dart';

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

  Future<void> tapKey(WidgetTester tester, String key) async {
    await tester.ensureVisible(find.byKey(ValueKey(key)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(ValueKey(key)));
    await tester.pumpAndSettle();
  }

  final onboardingForm = {
    'id': 'consult', 'title': 'Client consultation', 'onboarding': true, 'repeat': false, 'last': null,
    'fields': [{'id': 'goal', 'type': 'short', 'label': 'Goal', 'required': true}],
  };

  testWidgets('a Google account without phone and date of birth finishes its profile, then onboarding', (tester) async {
    final server = UiServer()
      ..profile = {'firstName': 'Ana', 'lastName': 'Silva'}
      ..forms = [onboardingForm];
    final store = await pumpGate(tester, server);
    expect(find.byType(FinishProfile), findsOneWidget);
    expect(find.text('Ana'), findsOneWidget, reason: 'the name Google gave is filled in');
    expect(find.textContaining('null'), findsNothing);

    await tapKey(tester, 'profile-submit');
    expect(find.textContaining('your date of birth'), findsOneWidget);
    expect(server.profilePosts, isEmpty);

    await tapKey(tester, 'profile-dob');
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('profile-phone')), '+61 400 111 222');
    await tapKey(tester, 'profile-submit');
    await settle(tester);

    expect(server.profilePosts.single, containsPair('phone', '+61 400 111 222'));
    expect(server.profilePosts.single['dob'], matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));
    expect(store.needsProfile, isFalse);
    expect(find.byType(FinishProfile), findsNothing);
    expect(find.byType(OnboardingFlow), findsOneWidget);
  });

  testWidgets('a complete profile goes straight on', (tester) async {
    await pumpGate(tester, UiServer()..forms = []);
    expect(find.byType(FinishProfile), findsNothing);
    expect(find.text('THE APP'), findsOneWidget);
  });

  testWidgets('"Not now" lets them in without saving', (tester) async {
    final server = UiServer()
      ..profile = {}
      ..forms = [];
    await pumpGate(tester, server);
    expect(find.byType(FinishProfile), findsOneWidget);
    await tapKey(tester, 'profile-later');
    await settle(tester);
    expect(find.text('THE APP'), findsOneWidget);
    expect(server.profilePosts, isEmpty);
  });

  testWidgets('the trainer is never asked', (tester) async {
    await pumpGate(tester, UiServer()
      ..admin = true
      ..profile = {}
      ..forms = []);
    expect(find.byType(FinishProfile), findsNothing);
  });
}
