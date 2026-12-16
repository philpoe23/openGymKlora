import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/ui/screens/form.dart';
import 'package:klora_app/ui/screens/home.dart';
import 'package:klora_app/ui/shell.dart';
import 'package:klora_app/ui/widgets/forms.dart';

import '../engine/_exdb.dart';
import 'ui_harness.dart';

/// A day this year, so the date reads without a year ("4 Mar").
final _sentAt = DateTime(DateTime.now().year, 3, 4, 9).millisecondsSinceEpoch;

JMap everyKind({JMap? last, bool repeat = false, String id = 'f1'}) => {
  'id': id,
  'title': 'Consultation',
  'description': 'A few questions before we start.',
  'repeat': repeat,
  'updated': 1,
  'last': last,
  'fields': [
    {'id': 'h1', 'type': 'heading', 'label': 'About you', 'help': 'The basics first.'},
    {'id': 'name', 'type': 'short', 'label': 'Preferred name', 'required': true},
    {'id': 'story', 'type': 'long', 'label': 'Your training story', 'help': 'As much or as little as you like.'},
    {'id': 'weight', 'type': 'number', 'label': 'Body weight (kg)', 'min': 30, 'max': 300},
    {'id': 'start', 'type': 'date', 'label': 'When can you start?'},
    {'id': 'focus', 'type': 'choice', 'label': 'Main focus', 'options': ['Strength', 'Fat loss', 'Fitness'], 'required': true},
    {'id': 'days', 'type': 'multi', 'label': 'Days that suit', 'options': ['Mon', 'Wed', 'Fri']},
    {'id': 'injury', 'type': 'yesno', 'label': 'Any injuries?', 'required': true},
    {'id': 'energy', 'type': 'scale', 'label': 'Energy lately', 'min': 1, 'max': 5},
  ],
};

UiServer formServer(List<JMap>? forms) => UiServer()
  ..training = {
    'trainer': {'name': 'Chloe'},
    'assignments': <dynamic>[],
    'messages': <dynamic>[],
    'unread': 0,
  }
  ..forms = forms;

void main() {
  setUpAll(loadTestExerciseDb);

  Future<void> settle(WidgetTester tester) async {
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pumpAndSettle();
  }

  Future<AppStore> pumpHome(WidgetTester tester, UiServer server) async {
    phone(tester);
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    await tester.pumpWidget(wrap(store, ShellNav(index: 0, goTo: (_) {}, child: const Scaffold(body: HomeScreen()))));
    await settle(tester);
    return store;
  }

  /// Home, then the form [id] opened from its card.
  Future<AppStore> openForm(WidgetTester tester, UiServer server, String id) async {
    final store = await pumpHome(tester, server);
    await tester.ensureVisible(find.byKey(ValueKey('form-$id')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(ValueKey('form-$id')));
    await tester.pumpAndSettle();
    expect(find.byType(FormScreen), findsOneWidget);
    return store;
  }

  Finder inField(String id, Finder f) => find.descendant(of: find.byKey(ValueKey('form-field-$id')), matching: f);

  Future<void> tapIn(WidgetTester tester, Finder f) async {
    await tester.ensureVisible(f);
    await tester.pumpAndSettle();
    await tester.tap(f);
    await tester.pumpAndSettle();
  }

  group('Home card', () {
    testWidgets('lists the forms, never-answered first, with when each was sent', (tester) async {
      await pumpHome(
        tester,
        formServer([
          {...everyKind(id: 'once', last: {'id': 'r1', 'at': _sentAt, 'answers': <String, dynamic>{}}), 'title': 'Consultation'},
          {...everyKind(id: 'weekly', repeat: true, last: {'id': 'r2', 'at': _sentAt, 'answers': <String, dynamic>{}}), 'title': 'Weekly check-in'},
          {...everyKind(id: 'new'), 'title': 'Nutrition habits'},
        ]),
      );
      final card = find.byKey(const ValueKey('forms-card'));
      await tester.ensureVisible(card);
      await tester.pumpAndSettle();
      Finder inCard(String text) => find.descendant(of: card, matching: find.text(text));
      expect(inCard('Forms'), findsOneWidget);
      expect(inCard('1 to fill in'), findsOneWidget);
      expect(inCard('To fill in'), findsOneWidget);
      expect(inCard('Sent 4 Mar'), findsOneWidget);
      expect(inCard('Last sent 4 Mar'), findsOneWidget);
      final ys = [for (final t in ['Nutrition habits', 'Consultation', 'Weekly check-in']) tester.getTopLeft(inCard(t)).dy];
      expect(ys[0] < ys[1] && ys[1] < ys[2], isTrue, reason: 'the one to fill in first, then the trainer’s order');
    });

    testWidgets('no card with no forms, on a server without them, or signed out', (tester) async {
      await pumpHome(tester, formServer([]));
      expect(find.byKey(const ValueKey('forms-card')), findsNothing);
    });

    testWidgets('no card on a server from before the forms (404)', (tester) async {
      final store = await pumpHome(tester, formServer(null));
      expect(store.forms, isEmpty);
      expect(find.byKey(const ValueKey('forms-card')), findsNothing);
    });

    test('status lines', () {
      final now = DateTime(2026, 12, 8);
      final at = DateTime(2026, 11, 12).millisecondsSinceEpoch;
      expect(formStatusText({'last': null}, now: now), 'To fill in');
      expect(formStatusText({'repeat': true, 'last': null}, now: now), 'To fill in');
      expect(formStatusText({'last': {'at': at}}, now: now), 'Sent 12 Nov');
      expect(formStatusText({'repeat': true, 'last': {'at': at}}, now: now), 'Last sent 12 Nov');
      expect(formStatusText({'last': {'at': DateTime(2025, 1, 2).millisecondsSinceEpoch}}, now: now), 'Sent 2 Jan 2025');
    });
  });

  group('the form', () {
    testWidgets('shows every kind of field, required ones marked', (tester) async {
      await openForm(tester, formServer([everyKind()]), 'f1');
      expect(find.text('Consultation'), findsOneWidget);
      expect(find.text('A few questions before we start.'), findsOneWidget);
      expect(find.text('About you'), findsOneWidget);
      expect(find.text('The basics first.'), findsOneWidget);
      expect(find.text('Preferred name *'), findsOneWidget);
      expect(find.text('Your training story'), findsOneWidget);
      expect(find.text('As much or as little as you like.'), findsOneWidget);
      expect(find.text('Main focus *'), findsOneWidget);
      expect(find.text('Any injuries? *'), findsOneWidget);
      expect(find.text('Energy lately'), findsOneWidget);
      for (final id in ['name', 'story', 'weight', 'start', 'focus', 'days', 'injury', 'energy']) {
        expect(find.byKey(ValueKey('form-input-$id')), findsOneWidget, reason: id);
      }
      expect(find.byType(TextField), findsNWidgets(3));
      expect(inField('weight', find.text('30 – 300')), findsOneWidget);
      expect(inField('start', find.text('Pick a date')), findsOneWidget);
      for (final o in ['Strength', 'Fat loss', 'Fitness']) {
        expect(inField('focus', find.text(o)), findsOneWidget);
      }
      for (final o in ['Mon', 'Wed', 'Fri']) {
        expect(inField('days', find.text(o)), findsOneWidget);
      }
      expect(inField('injury', find.text('Yes')), findsOneWidget);
      expect(inField('injury', find.text('No')), findsOneWidget);
      for (var i = 1; i <= 5; i++) {
        expect(inField('energy', find.text('$i')), findsOneWidget);
      }
      expect(find.text('Send'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-sent-line')), findsNothing);
    });

    testWidgets('required questions are checked before sending: marked, and the first one scrolled to', (tester) async {
      final server = formServer([everyKind()]);
      await openForm(tester, server, 'f1');
      await tester.enterText(find.byKey(const ValueKey('form-input-name')), 'Ana');
      await tapIn(tester, inField('focus', find.text('Fat loss')));
      await tester.enterText(find.byKey(const ValueKey('form-input-weight')), '20');
      final scroll = tester.state<ScrollableState>(
        find.descendant(of: find.byKey(const ValueKey('form-scroll')), matching: find.byType(Scrollable)).first,
      );
      scroll.position.jumpTo(0);
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('form-send')));
      await tester.pumpAndSettle();
      expect(server.formPosts, isEmpty);
      expect(find.text('2 questions need a look before this can go.'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-problem-weight')), findsOneWidget);
      expect(find.text('Between 30 and 300'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-problem-injury')), findsOneWidget);
      expect(find.text('This one needs an answer'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-problem-name')), findsNothing);
      expect(scroll.position.pixels, greaterThan(0), reason: 'scrolled to the first one');
      final top = tester.getTopLeft(find.byKey(const ValueKey('form-field-weight'))).dy;
      expect(top, inInclusiveRange(0, 400));

      // Answering one takes its mark away.
      await tester.enterText(find.byKey(const ValueKey('form-input-weight')), '72');
      await tester.pump();
      expect(find.byKey(const ValueKey('form-problem-weight')), findsNothing);
      expect(find.byKey(const ValueKey('form-problem-injury')), findsOneWidget);
    });

    testWidgets('sends every kind of answer, then goes back saying who it went to', (tester) async {
      final server = formServer([everyKind()]);
      final store = await openForm(tester, server, 'f1');
      await tester.enterText(find.byKey(const ValueKey('form-input-name')), '  Ana ');
      await tester.enterText(find.byKey(const ValueKey('form-input-story')), 'Ran at school.');
      await tester.enterText(find.byKey(const ValueKey('form-input-weight')), '72,5');
      await tapIn(tester, find.byKey(const ValueKey('form-input-start')));
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();
      await tapIn(tester, inField('focus', find.text('Strength')));
      await tapIn(tester, inField('days', find.text('Fri')));
      await tapIn(tester, inField('days', find.text('Mon')));
      await tapIn(tester, inField('injury', find.text('No')));
      await tapIn(tester, inField('energy', find.text('4')));

      await tester.tap(find.byKey(const ValueKey('form-send')));
      await settle(tester);
      final now = DateTime.now();
      final today = '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}';
      expect(server.formPosts.single, {
        'formId': 'f1',
        'answers': {
          'name': 'Ana',
          'story': 'Ran at school.',
          'weight': 72.5,
          'start': today,
          'focus': 'Strength',
          'days': ['Mon', 'Fri'],
          'injury': false,
          'energy': 4,
        },
      });
      expect(find.byType(FormScreen), findsNothing);
      expect(find.text('Sent to Chloe'), findsOneWidget);
      expect(store.forms!.single['last'], isNotNull);
      expect(find.descendant(of: find.byKey(const ValueKey('forms-card')), matching: find.textContaining('Sent ')), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('the server’s refusal is shown, and the form stays open', (tester) async {
      final server = formServer([everyKind()])..formRefusal = '“Preferred name” needs an answer';
      await openForm(tester, server, 'f1');
      await tester.enterText(find.byKey(const ValueKey('form-input-name')), 'Ana');
      await tapIn(tester, inField('focus', find.text('Strength')));
      await tapIn(tester, inField('injury', find.text('Yes')));
      await tester.tap(find.byKey(const ValueKey('form-send')));
      await settle(tester);
      expect(server.formPosts, hasLength(1));
      expect(find.text('“Preferred name” needs an answer'), findsOneWidget);
      expect(find.byType(FormScreen), findsOneWidget);
    });

    testWidgets('a one-off form already answered opens with that answer, to update', (tester) async {
      final server = formServer([
        everyKind(last: {
          'id': 'r1',
          'at': _sentAt,
          'answers': {'name': 'Ana', 'weight': 70, 'start': '2026-12-01', 'focus': 'Fitness', 'days': ['Wed'], 'injury': true, 'energy': 2},
        }),
      ]);
      await openForm(tester, server, 'f1');
      expect(find.text('Update answers'), findsOneWidget);
      expect(find.text('You sent this on 4 Mar. Sending it again replaces your answers.'), findsOneWidget);
      expect(inField('name', find.text('Ana')), findsOneWidget);
      expect(inField('weight', find.text('70')), findsOneWidget);
      expect(inField('start', find.text('1 Dec 2026')), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('form-send')));
      await settle(tester);
      expect(server.formPosts.single['answers'], {
        'name': 'Ana',
        'weight': 70,
        'start': '2026-12-01',
        'focus': 'Fitness',
        'days': ['Wed'],
        'injury': true,
        'energy': 2,
      });
      expect(find.text('Sent to Chloe'), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('a repeating check-in starts empty every time', (tester) async {
      final server = formServer([
        everyKind(repeat: true, last: {
          'id': 'r1',
          'at': _sentAt,
          'answers': {'name': 'Ana', 'focus': 'Fitness', 'injury': true},
        }),
      ]);
      await openForm(tester, server, 'f1');
      expect(find.text('Send'), findsOneWidget);
      expect(find.text('Last sent 4 Mar.'), findsOneWidget);
      expect(inField('name', find.text('Ana')), findsNothing);
      await tester.tap(find.byKey(const ValueKey('form-send')));
      await tester.pumpAndSettle();
      expect(find.text('3 questions need a look before this can go.'), findsOneWidget);
      expect(server.formPosts, isEmpty);
    });
  });

  group('agree and long headings', () {
    final text = [
      'This agreement is for taking part in personal strength, fitness and conditioning training sessions.',
      'I understand that exercise carries some risk, and I will tell my trainer about any pain or change in my health.',
      'I take part of my own free will.',
    ].join('\n\n');
    JMap agreement() => {
      'id': 'ag',
      'title': 'Participation agreement',
      'description': '',
      'repeat': false,
      'last': null,
      'fields': [
        {'id': 'h', 'type': 'heading', 'label': 'The agreement', 'help': text},
        {'id': 'short', 'type': 'heading', 'label': 'Short', 'help': 'A small hint.'},
        {'id': 'adult', 'type': 'agree', 'label': 'I am 18 years or older.', 'required': true},
        {'id': 'photos', 'type': 'agree', 'label': 'Progress photos may be taken.'},
      ],
    };

    testWidgets('a long heading help reads as paragraphs of body text', (tester) async {
      await openForm(tester, formServer([agreement()]), 'ag');
      final s = find.byKey(const ValueKey('form-h-para-0'));
      expect(s, findsOneWidget);
      expect(find.byKey(const ValueKey('form-h-para-1')), findsOneWidget);
      expect(find.byKey(const ValueKey('form-h-para-2')), findsOneWidget);
      expect(find.text('I take part of my own free will.'), findsOneWidget);
      final body = tester.widget<Text>(s).style!;
      final hint = tester.widget<Text>(find.text('A small hint.')).style!;
      expect(body.fontSize, greaterThan(hint.fontSize!));
      expect(body.color, isNot(hint.color), reason: 'ink, not the grey of a hint');
      expect(find.byKey(const ValueKey('form-short-para-0')), findsNothing, reason: 'a short help stays a hint');
    });

    testWidgets('a required tick must be ticked; ticked is true, unticked is left out', (tester) async {
      final server = formServer([agreement()]);
      await openForm(tester, server, 'ag');
      expect(find.text('I am 18 years or older. *'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('form-send')));
      await tester.pumpAndSettle();
      expect(server.formPosts, isEmpty);
      expect(find.byKey(const ValueKey('form-problem-adult')), findsOneWidget);
      expect(find.text('This needs a tick to go on'), findsOneWidget);
      expect(find.byKey(const ValueKey('form-problem-photos')), findsNothing);

      await tapIn(tester, find.byKey(const ValueKey('form-input-adult')));
      expect(find.byKey(const ValueKey('form-problem-adult')), findsNothing);
      await tester.tap(find.byKey(const ValueKey('form-send')));
      await settle(tester);
      expect(server.formPosts.single['answers'], {'adult': true});
      await tester.pumpAndSettle(const Duration(seconds: 4));
    });

    testWidgets('a field without a help shows no "null"; name and birth date come from the account', (tester) async {
      final server = formServer([
        {
          'id': 'c',
          'title': 'Client consultation',
          'repeat': false,
          'updated': 1,
          'last': null,
          'fields': [
            {'id': 'firstName', 'type': 'short', 'label': 'First name', 'required': true},
            {'id': 'lastName', 'type': 'short', 'label': 'Last name', 'required': true},
            {'id': 'dob', 'type': 'date', 'label': 'Date of birth', 'required': true, 'role': 'dob'},
            {'id': 'phone', 'type': 'short', 'label': 'Phone'},
          ],
        },
      ]);
      final store = await pumpHome(tester, server);
      store.user = {...?store.user, 'firstName': 'Ana', 'lastName': 'Silva', 'dob': '1990-05-06', 'phone': '+351 912 345 678'};
      await tester.ensureVisible(find.byKey(const ValueKey('form-c')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('form-c')));
      await tester.pumpAndSettle();
      expect(find.textContaining('null'), findsNothing);
      expect(inField('firstName', find.text('Ana')), findsOneWidget);
      expect(inField('lastName', find.text('Silva')), findsOneWidget);
      expect(inField('dob', find.text('6 May 1990')), findsOneWidget);
      expect(inField('phone', find.byType(TextField)), findsOneWidget);
      expect(tester.widget<TextField>(inField('phone', find.byType(TextField))).controller!.text, '+351 912 345 678');
    });

    test('formText and accountPrefill', () {
      expect(formText(null), '');
      expect(formText('Hi'), 'Hi');
      final me = {'firstName': ' Ana ', 'lastName': 'Silva', 'dob': '1990-05-06', 'name': 'Ana Silva'};
      expect(accountPrefill({'id': 'firstName', 'type': 'short'}, me), 'Ana');
      expect(accountPrefill({'id': 'lastName', 'type': 'short'}, me), 'Silva');
      expect(accountPrefill({'id': 'born', 'type': 'date', 'role': 'dob'}, me), '1990-05-06');
      expect(accountPrefill({'id': 'phone', 'type': 'short'}, {'phone': '+44 20 7946 0958'}), '+44 20 7946 0958');
      expect(accountPrefill({'id': 'name', 'type': 'short'}, me), isNull, reason: 'only the fields it knows');
      expect(accountPrefill({'id': 'firstName', 'type': 'long'}, me), isNull);
      expect(accountPrefill({'id': 'dob', 'type': 'date'}, {'dob': 'yesterday'}), isNull);
      expect(accountPrefill({'id': 'firstName', 'type': 'short'}, null), isNull);
      expect(accountPrefill({'id': 'firstName', 'type': 'short'}, {'firstName': null}), isNull);
    });

    test('paragraphsOf', () {
      expect(paragraphsOf('One.\n\nTwo.\r\n\r\nThree.\n  \nFour.\nstill four.'), ['One.', 'Two.', 'Three.', 'Four.\nstill four.']);
      expect(paragraphsOf('\n\n'), isEmpty);
    });
  });

  test('formFieldProblem', () {
    expect(formFieldProblem({'type': 'agree', 'required': true}, null), 'This needs a tick to go on');
    expect(formFieldProblem({'type': 'agree', 'required': true}, true), isNull);
    expect(formFieldProblem({'type': 'agree'}, null), isNull);
    expect(formFieldProblem({'type': 'short', 'required': true}, null), 'This one needs an answer');
    expect(formFieldProblem({'type': 'short', 'required': true}, '  '), 'This one needs an answer');
    expect(formFieldProblem({'type': 'multi', 'required': true}, <String>[]), 'This one needs an answer');
    expect(formFieldProblem({'type': 'short'}, null), isNull);
    expect(formFieldProblem({'type': 'yesno', 'required': true}, false), isNull);
    expect(formFieldProblem({'type': 'heading', 'required': true}, null), isNull);
    expect(formFieldProblem({'type': 'number'}, 'abc'), 'Give a number');
    expect(formFieldProblem({'type': 'number', 'min': 1}, 0), 'At least 1');
    expect(formFieldProblem({'type': 'number', 'max': 2.5}, 3), 'At most 2.5');
    expect(formFieldProblem({'type': 'number', 'min': 1, 'max': 5}, 5), isNull);
    expect(scaleBounds({'type': 'scale'}), (1, 10));
    expect(scaleBounds({'type': 'scale', 'min': 0, 'max': 4}), (0, 4));
  });
}
