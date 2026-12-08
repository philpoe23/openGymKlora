import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/main.dart';
import 'package:klora_app/ui/onboarding/onboarding_flow.dart';
import 'package:klora_app/ui/screens/login.dart';
import 'package:klora_app/ui/shell.dart';

import 'ui_harness.dart';

void main() {
  test('S.theme maps to a ThemeMode', () {
    expect(themeModeOf('dark'), ThemeMode.dark);
    expect(themeModeOf('system'), ThemeMode.system);
    expect(themeModeOf('light'), ThemeMode.light);
    expect(themeModeOf(null), ThemeMode.light);
  });

  testWidgets('signed out, the app opens on sign-in', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    await tester.pumpWidget(KloraApp(store: store));
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);
  });

  testWidgets('signed in, the app opens on the shell; signing out goes back', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer(), signedIn: true);
    addTearDown(store.dispose);
    await tester.pumpWidget(KloraApp(store: store));
    await tester.pumpAndSettle();
    expect(find.byType(Shell), findsOneWidget);

    await tester.runAsync(() => store.signOut(force: true));
    await tester.pumpAndSettle();
    expect(find.byType(LoginScreen), findsOneWidget);
    store.stopPolling();
  });

  testWidgets('signed in without the onboarding forms sent, the app opens on them', (tester) async {
    phone(tester);
    final server = UiServer()
      ..forms = [
        {'id': 'c', 'title': 'Client consultation', 'onboarding': true, 'builtin': 'consultation', 'fields': <dynamic>[], 'last': null},
      ];
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.pumpWidget(KloraApp(store: store));
    await tester.pumpAndSettle();
    expect(find.byType(OnboardingFlow), findsOneWidget);
    expect(find.byType(Shell), findsNothing);
    store.stopPolling();
  });
}
