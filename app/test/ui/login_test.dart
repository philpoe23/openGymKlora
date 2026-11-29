import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/ui/screens/login.dart';

import 'ui_harness.dart';

void main() {
  Future<void> fill(WidgetTester tester, {required String password, bool server = true}) async {
    if (server) await tester.enterText(find.byKey(const ValueKey('login-server')), 'gym.test');
    await tester.enterText(find.byKey(const ValueKey('login-name')), 'Ana');
    await tester.enterText(find.byKey(const ValueKey('login-password')), password);
    await tester.tap(find.byKey(const ValueKey('login-submit')));
    await tester.pumpAndSettle();
  }

  group('with a built-in server', () {
    testWidgets('there is no address to type: name and password sign in to it', (tester) async {
      phone(tester);
      final server = UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      expect(find.byKey(const ValueKey('login-server')), findsNothing);
      await fill(tester, password: 'pw', server: false);
      expect(store.signedIn, isTrue);
      expect(server.requests.first.url.toString(), 'https://gym.test/api/login/password');
    });

    testWidgets('"Use a different server" brings the field back, and back again', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer());
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      await tester.tap(find.text('Use a different server'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-server')), findsOneWidget);

      await tester.tap(find.text('Use Klora’s server'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-server')), findsNothing);
    });
  });

  group('without one', () {
    testWidgets('a wrong password shows the error inline', (tester) async {
      phone(tester);
      final server = UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: '')));

      expect(find.text('Klora Fitness'), findsOneWidget);
      expect(find.text('Use a different server'), findsNothing);
      await fill(tester, password: 'nope');

      expect(find.text('Wrong name or password. Check both and try again.'), findsOneWidget);
      expect(store.signedIn, isFalse);
      expect(server.requests.single.url.toString(), 'https://gym.test/api/login/password');
    });

    testWidgets('the right password signs in', (tester) async {
      phone(tester);
      final server = UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: '')));

      await fill(tester, password: 'pw');
      expect(store.signedIn, isTrue);
      expect(find.textContaining('Wrong'), findsNothing);
    });

    testWidgets('pairing mode explains where the code comes from', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer());
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: '')));

      await tester.tap(find.text('Pairing code'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-code')), findsOneWidget);
      expect(find.textContaining('Pair the mobile app'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('login-submit')));
      await tester.pumpAndSettle();
      expect(find.text('Enter your trainer’s server address.'), findsOneWidget);
    });
  });
}
