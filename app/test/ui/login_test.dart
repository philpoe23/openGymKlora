import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/google_auth.dart';
import 'package:klora_app/ui/screens/login.dart';

import 'ui_harness.dart';

/// Google's account picker, stood in for: hands back [token] (null: the picker was closed).
class FakeGoogle implements GoogleAuth {
  FakeGoogle({this.token = 'g-ok', this.on = true});
  String? token;
  final bool on;
  int picks = 0, signOuts = 0;

  @override
  bool get available => on;

  @override
  Future<String?> idToken() async {
    picks++;
    return token;
  }

  @override
  Future<void> signOut() async => signOuts++;
}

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

  group('with Google sign-in', () {
    Future<(UiServer, dynamic)> pump(WidgetTester tester, FakeGoogle google, {UiServer? server}) async {
      phone(tester);
      server ??= UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, LoginScreen(defaultServer: 'https://gym.test', google: google)));
      await tester.pumpAndSettle();
      return (server, store);
    }

    testWidgets('"Continue with Google" comes first; the password sign-in waits behind a link', (tester) async {
      final google = FakeGoogle();
      final (server, store) = await pump(tester, google);
      expect(find.text('Continue with Google'), findsOneWidget);
      expect(find.byKey(const ValueKey('login-name')), findsNothing);
      expect(find.text('Sign in with a password'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(google.picks, 1);
      expect(store.signedIn, isTrue);
      final login = server.requests.firstWhere((r) => r.url.path == '/api/login/google');
      expect(login.body, contains('"idToken":"g-ok"'));
    });

    testWidgets('"Sign in with a password" opens the password sign-in, which still works', (tester) async {
      final (_, store) = await pump(tester, FakeGoogle());
      await tester.tap(find.text('Sign in with a password'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-name')), findsOneWidget);
      await fill(tester, password: 'pw', server: false);
      expect(store.signedIn, isTrue);
    });

    testWidgets('closing Google’s picker does nothing', (tester) async {
      final (server, store) = await pump(tester, FakeGoogle(token: null));
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(store.signedIn, isFalse);
      expect(server.requests.where((r) => r.url.path == '/api/login/google'), isEmpty);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('a staff account is sent to the website', (tester) async {
      final google = FakeGoogle();
      final (_, store) = await pump(tester, google, server: UiServer()..googleRefusal = 'staff-account');
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(find.text(staffAccountMessage), findsOneWidget);
      expect(store.signedIn, isFalse);
      expect(google.signOuts, 1, reason: 'another Google account can be picked next time');
    });

    testWidgets('an invite-only server asks for the code, and the retry sends it', (tester) async {
      final server = UiServer()..googleRefusal = 'invite';
      final google = FakeGoogle();
      final (_, store) = await pump(tester, google, server: server);
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-invite')), findsOneWidget);
      expect(find.textContaining('invite code'), findsOneWidget);

      server.googleRefusal = null;
      await tester.enterText(find.byKey(const ValueKey('login-invite')), 'inv1');
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(google.picks, 1, reason: 'the token Google gave is reused');
      expect(server.requests.lastWhere((r) => r.url.path == '/api/login/google').body, contains('"code":"inv1"'));
      expect(store.signedIn, isTrue);
    });

    testWidgets('a server without Google sign-in shows the password sign-in instead', (tester) async {
      await pump(tester, FakeGoogle(), server: UiServer()..googleLogin = false);
      expect(find.text('Continue with Google'), findsNothing);
      expect(find.byKey(const ValueKey('login-name')), findsOneWidget);
    });

    testWidgets('without a client id (or on desktop) there is no Google button', (tester) async {
      final (server, _) = await pump(tester, FakeGoogle(on: false));
      expect(find.text('Continue with Google'), findsNothing);
      expect(find.byKey(const ValueKey('login-name')), findsOneWidget);
      expect(server.requests, isEmpty, reason: 'nothing to ask the server');
    });
  });

  testWidgets('a password sign-in to a staff account is turned away', (tester) async {
    phone(tester);
    final server = UiServer()..admin = true;
    final store = await makeStore(server);
    addTearDown(store.dispose);
    await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));
    await fill(tester, password: 'pw', server: false);
    expect(find.text(staffAccountMessage), findsOneWidget);
    expect(store.signedIn, isFalse);
  });
}
