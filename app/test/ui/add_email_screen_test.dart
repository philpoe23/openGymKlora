import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/main.dart';
import 'package:klora_app/ui/screens/add_email_screen.dart';

import 'ui_harness.dart';

void main() {
  testWidgets('add-email screen sends the address and the password', (tester) async {
    phone(tester);
    final server = UiServer()..needsEmail = true;
    final store = await makeStore(server);
    addTearDown(store.dispose);
    await tester.runAsync(() => store.signInPassword('https://gym.test', 'Ana', 'pw'));
    expect(store.needsEmail, isTrue);

    await tester.pumpWidget(wrap(store, const AddEmailScreen()));
    await tester.enterText(find.byKey(const ValueKey('add-email-address')), ' bob@x.test ');
    await tester.enterText(find.byKey(const ValueKey('add-email-password')), 'bob password 1');
    await tester.tap(find.text('Save'));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();

    expect(server.emailPosts.single, {'email': 'bob@x.test', 'current': 'bob password 1'});
    expect(store.needsEmail, isFalse);
  });

  testWidgets('a refusal is said in words and the gate stays', (tester) async {
    phone(tester);
    final server = UiServer()
      ..needsEmail = true
      ..emailRefusal = 'email-taken';
    final store = await makeStore(server);
    addTearDown(store.dispose);
    await tester.runAsync(() => store.signInPassword('https://gym.test', 'Ana', 'pw'));

    await tester.pumpWidget(wrap(store, const AddEmailScreen()));
    await tester.enterText(find.byKey(const ValueKey('add-email-address')), 'bob@x.test');
    await tester.tap(find.text('Save'));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();

    expect(find.text('Another account already uses this e-mail address.'), findsOneWidget);
    expect(store.needsEmail, isTrue);
  });

  testWidgets('"Sign out" is a way out of the gate, asked first', (tester) async {
    phone(tester);
    final server = UiServer()..needsEmail = true;
    final store = await makeStore(server);
    addTearDown(store.dispose);
    await tester.runAsync(() => store.signInPassword('https://gym.test', 'Ana', 'pw'));
    expect(store.signedIn, isTrue);

    await tester.pumpWidget(wrap(store, const AddEmailScreen()));
    // Cancelled: still signed in, nothing sent.
    await tester.tap(find.byKey(const ValueKey('add-email-signout')));
    await tester.pumpAndSettle();
    expect(find.text('Sign out?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(store.signedIn, isTrue);
    expect(server.requests.any((r) => r.url.path == '/api/logout'), isFalse);

    // Confirmed: signed out.
    await tester.tap(find.byKey(const ValueKey('add-email-signout')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign out').last);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();

    expect(store.signedIn, isFalse);
    expect(server.requests.any((r) => r.url.path == '/api/logout'), isTrue);
  });

  testWidgets('a failed re-read after a saved e-mail still lets the gate go', (tester) async {
    phone(tester);
    final server = UiServer()..needsEmail = true;
    final store = await makeStore(server);
    addTearDown(store.dispose);
    await tester.runAsync(() => store.signInPassword('https://gym.test', 'Ana', 'pw'));
    server.meFailures = 1;

    await tester.pumpWidget(wrap(store, const AddEmailScreen()));
    await tester.enterText(find.byKey(const ValueKey('add-email-address')), 'bob@x.test');
    await tester.tap(find.text('Save'));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();

    expect(server.emailPosts, hasLength(1));
    expect(store.needsEmail, isFalse);
    expect(find.textContaining('Could not reach'), findsNothing);
    expect(find.textContaining('HTTP'), findsNothing);
  });

  testWidgets('the app gates on needsEmail, then shows the shell', (tester) async {
    phone(tester);
    final server = UiServer()..needsEmail = true;
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.pumpWidget(KloraApp(store: store, shell: const Text('the shell')));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
    expect(find.byType(AddEmailScreen), findsOneWidget);
    expect(find.text('the shell'), findsNothing);

    await tester.enterText(find.byKey(const ValueKey('add-email-address')), 'bob@x.test');
    await tester.tap(find.text('Save'));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
    expect(find.byType(AddEmailScreen), findsNothing);
    expect(find.text('the shell'), findsOneWidget);
    store.stopPolling();
  });
}
