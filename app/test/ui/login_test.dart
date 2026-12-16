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

    testWidgets('there is no other server to pick, and no pairing code', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer());
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      expect(find.text('Use a different server'), findsNothing);
      expect(find.text('Pairing code'), findsNothing);
      expect(find.text('Sign up'), findsOneWidget);
    });

    // The create-account card is taller than the phone: scroll to a button before tapping it.
    Future<void> tapKey(WidgetTester tester, String key) async {
      await tester.scrollUntilVisible(find.byKey(ValueKey(key)), 120, scrollable: find.byType(Scrollable).first);
      await tester.ensureVisible(find.byKey(ValueKey(key)));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(ValueKey(key)));
      await tester.pumpAndSettle();
    }

    Future<void> register(WidgetTester tester) async {
      await tapKey(tester, 'login-register-toggle');
      await tester.enterText(find.byKey(const ValueKey('login-first-name')), 'Mia');
      await tester.enterText(find.byKey(const ValueKey('login-last-name')), 'Wong');
      await tapKey(tester, 'login-dob');
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const ValueKey('login-phone')), '+47 912 34 567');
      await tester.enterText(find.byKey(const ValueKey('login-email')), 'mia@example.com');
      await tester.enterText(find.byKey(const ValueKey('login-password')), 'a-long-password-9');
      await tapKey(tester, 'login-submit');
    }

    testWidgets('"Create an account" registers a client and signs in', (tester) async {
      phone(tester);
      final server = UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      await tapKey(tester, 'login-register-toggle');
      expect(find.textContaining('consultation'), findsOneWidget);
      await tapKey(tester, 'login-submit');
      expect(find.text('Enter your first and last name, your date of birth, your phone, your e-mail and a password.'), findsOneWidget);
      expect(server.requests, isEmpty);

      await tapKey(tester, 'login-register-toggle');
      expect(find.text('Sign up'), findsOneWidget);
      expect(find.byKey(const ValueKey('login-email')), findsNothing);

      await register(tester);
      expect(store.signedIn, isTrue);
      final sent = server.requests.firstWhere((r) => r.url.path == '/api/register/password');
      expect(sent.body, contains('"email":"mia@example.com"'));
      expect(sent.body, contains('"token":true'));
      expect(sent.body, contains('"firstName":"Mia"'));
      expect(sent.body, contains('"lastName":"Wong"'));
      expect(sent.body, contains('"name":"Mia Wong"'));
      expect(sent.body, contains('"phone":"+47 912 34 567"'));
      expect(sent.body, matches(RegExp(r'"dob":"\d{4}-\d{2}-\d{2}"')));
      expect(find.textContaining('null'), findsNothing);
    });

    testWidgets('an e-mail that already has an account says so', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer()..registerRefusal = 'email-taken');
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      await register(tester);
      expect(find.text('That e-mail already has an account. Sign in instead.'), findsOneWidget);
      expect(store.signedIn, isFalse);
    });

    testWidgets('creating an account never asks for an invite code', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer()..registerRefusal = 'invite');
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: 'https://gym.test')));

      await register(tester);
      expect(find.text('Invite code'), findsNothing);
      expect(find.textContaining('isn’t taking new accounts'), findsOneWidget);
      expect(store.signedIn, isFalse);
    });
  });

  group('without one', () {
    testWidgets('a wrong password shows the error inline', (tester) async {
      phone(tester);
      final server = UiServer();
      final store = await makeStore(server);
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: '')));

      expect(find.textContaining('Hello', findRichText: true), findsOneWidget);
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

    testWidgets('nothing is sent without a server address', (tester) async {
      phone(tester);
      final store = await makeStore(UiServer());
      addTearDown(store.dispose);
      await tester.pumpWidget(wrap(store, const LoginScreen(defaultServer: '')));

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

    testWidgets('Google sits under the password sign-in, behind "or continue with"', (tester) async {
      final google = FakeGoogle();
      final (server, store) = await pump(tester, google);
      expect(find.byTooltip('Continue with Google'), findsOneWidget);
      expect(find.text('or continue with'), findsOneWidget);
      expect(find.byKey(const ValueKey('login-name')), findsOneWidget);

      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(google.picks, 1);
      expect(store.signedIn, isTrue);
      final login = server.requests.firstWhere((r) => r.url.path == '/api/login/google');
      expect(login.body, contains('"idToken":"g-ok"'));
    });

    testWidgets('"Sign up" offers Google too, under the e-mail sign-up', (tester) async {
      final google = FakeGoogle();
      final (server, store) = await pump(tester, google);
      await tester.ensureVisible(find.byKey(const ValueKey('login-register-toggle')));
      await tester.tap(find.byKey(const ValueKey('login-register-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-first-name')), findsOneWidget);
      await tester.scrollUntilVisible(find.byKey(const ValueKey('login-google')), 120, scrollable: find.byType(Scrollable).first);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(google.picks, 1);
      expect(store.signedIn, isTrue);
      expect(server.requests.any((r) => r.url.path == '/api/login/google'), isTrue);
    });

    testWidgets('the password sign-in still works with Google on', (tester) async {
      final (_, store) = await pump(tester, FakeGoogle());
      await fill(tester, password: 'pw', server: false);
      expect(store.signedIn, isTrue);
    });

    testWidgets('closing Google’s picker does nothing', (tester) async {
      final (server, store) = await pump(tester, FakeGoogle(token: null));
      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(store.signedIn, isFalse);
      expect(server.requests.where((r) => r.url.path == '/api/login/google'), isEmpty);
      expect(find.byType(SnackBar), findsNothing);
    });

    testWidgets('a staff account is sent to the website', (tester) async {
      final google = FakeGoogle();
      final (_, store) = await pump(tester, google, server: UiServer()..googleRefusal = 'staff-account');
      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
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
      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('login-invite')), findsOneWidget);
      expect(find.textContaining('invite code'), findsOneWidget);

      server.googleRefusal = null;
      await tester.enterText(find.byKey(const ValueKey('login-invite')), 'inv1');
      await tester.ensureVisible(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('login-google')));
      await tester.pumpAndSettle();
      expect(google.picks, 1, reason: 'the token Google gave is reused');
      expect(server.requests.lastWhere((r) => r.url.path == '/api/login/google').body, contains('"code":"inv1"'));
      expect(store.signedIn, isTrue);
    });

    testWidgets('a server without Google sign-in shows the password sign-in instead', (tester) async {
      await pump(tester, FakeGoogle(), server: UiServer()..googleLogin = false);
      expect(find.byTooltip('Continue with Google'), findsNothing);
      expect(find.byKey(const ValueKey('login-name')), findsOneWidget);
    });

    testWidgets('without a client id (or on desktop) there is no Google button', (tester) async {
      final (server, _) = await pump(tester, FakeGoogle(on: false));
      expect(find.byTooltip('Continue with Google'), findsNothing);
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
