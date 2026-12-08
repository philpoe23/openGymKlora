import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/bookings.dart';
import 'package:klora_app/data/realtime.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/ui/screens/bookings.dart';
import 'package:klora_app/ui/screens/coach.dart';
import 'package:klora_app/ui/shell.dart';

import 'ui_harness.dart';

void main() {
  final now = DateTime.now();
  int at(int addDays, int hour, [int minute = 0]) => DateTime(now.year, now.month, now.day + addDays, hour, minute).millisecondsSinceEpoch;
  final later = DateTime(now.year, now.month, now.day + 3, 14);

  JMap slot(String id, int start, {int minutes = 60, String kind = 'session', String note = '', String? by}) =>
      {'id': id, 'start': start, 'minutes': minutes, 'kind': kind, 'note': note, 'by': ?by};

  UiServer serverWithSlots() => UiServer()
    ..openSlots = [
      slot('o1', at(1, 9)),
      slot('o2', at(1, 10, 30), minutes: 30, kind: 'consult', note: 'Video call'),
      slot('o3', later.millisecondsSinceEpoch, minutes: 45),
    ]
    ..mySlots = [slot('m1', at(2, 7), kind: 'session', note: 'Bring your belt', by: 'trainer')];

  Future<StreamController<SseEvent>> pumpBookings(WidgetTester tester, UiServer server) async {
    phone(tester);
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    final events = StreamController<SseEvent>();
    addTearDown(events.close);
    await tester.pumpWidget(wrap(store, BookingScreen(events: events.stream)));
    await tester.pumpAndSettle();
    return events;
  }

  testWidgets('shows my bookings, then the open times by day, and filters by kind', (tester) async {
    await pumpBookings(tester, serverWithSlots());

    expect(find.text('Book a session'), findsOneWidget);
    expect(find.text('1 of 6 booked'), findsOneWidget);
    expect(find.text('YOUR BOOKINGS'), findsOneWidget);
    expect(find.text('Booked by Klora'), findsOneWidget);
    expect(find.text('Bring your belt'), findsOneWidget);
    expect(find.text('07:00 – 08:00 · 1 h'), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-cancel-m1')), findsOneWidget);

    expect(find.text('TOMORROW'), findsOneWidget);
    expect(find.text('09:00 – 10:00'), findsOneWidget);
    expect(find.text('Consult · 30 min'), findsOneWidget);
    expect(find.text('Video call'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('booking-open-o3')));
    expect(find.text(bookingDayLabel(later).toUpperCase()), findsOneWidget);
    expect(find.text('Gym session · 45 min'), findsOneWidget);

    await tester.tap(find.text('Consults'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('booking-open-o2')), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-open-o1')), findsNothing);
    expect(find.byKey(const ValueKey('booking-open-o3')), findsNothing);

    await tester.tap(find.text('Gym sessions'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('booking-open-o2')), findsNothing);
    expect(find.byKey(const ValueKey('booking-open-o1')), findsOneWidget);
  });

  testWidgets('tap an open time, confirm, and it is booked', (tester) async {
    final server = serverWithSlots();
    await pumpBookings(tester, server);

    await tester.tap(find.byKey(const ValueKey('booking-open-o1')));
    await tester.pumpAndSettle();
    expect(find.text('Book this gym session?'), findsOneWidget);
    await tester.tap(find.text('Book it'));
    await tester.pumpAndSettle();

    expect(server.booked, ['o1']);
    expect(find.text('Booked: Tomorrow at 09:00'), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-open-o1')), findsNothing);
    expect(find.byKey(const ValueKey('booking-mine-o1')), findsOneWidget);
    expect(find.text('2 of 6 booked'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('backing out of the confirm books nothing', (tester) async {
    final server = serverWithSlots();
    await pumpBookings(tester, server);
    await tester.tap(find.byKey(const ValueKey('booking-open-o1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel').last); // the sheet's, not the booking card's
    await tester.pumpAndSettle();
    expect(find.text('Book this gym session?'), findsNothing);
    expect(find.text('Cancel this booking?'), findsNothing);
    expect(server.booked, isEmpty);
    expect(server.requests.where((r) => r.url.path == '/api/client/bookings/book'), isEmpty);
  });

  testWidgets('a time someone just took (409 taken) says so and drops off the list', (tester) async {
    final server = serverWithSlots()..bookRefusal = 'taken';
    await pumpBookings(tester, server);

    await tester.tap(find.byKey(const ValueKey('booking-open-o1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Book it'));
    await tester.pumpAndSettle();

    expect(find.text('Someone just booked that time. Pick another one.'), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-open-o1')), findsNothing);
    expect(server.booked, isEmpty);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('at the limit, a tap says so without asking the server', (tester) async {
    final server = serverWithSlots()..bookingLimit = 1;
    await pumpBookings(tester, server);
    expect(find.text('You hold 1 booking, the most at once. Cancel one to book another.'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('booking-open-o1')));
    await tester.pump();
    expect(find.text('You already hold 1 booking, the most at once. Cancel one to book another.'), findsOneWidget);
    expect(server.requests.where((r) => r.url.path == '/api/client/bookings/book'), isEmpty);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('cancel a booking after confirming', (tester) async {
    final server = serverWithSlots();
    await pumpBookings(tester, server);

    await tester.tap(find.byKey(const ValueKey('booking-cancel-m1')));
    await tester.pumpAndSettle();
    expect(find.text('Cancel this booking?'), findsOneWidget);
    await tester.tap(find.text('Cancel booking'));
    await tester.pumpAndSettle();

    expect(server.cancelled, ['m1']);
    expect(find.text('Booking cancelled'), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-mine-m1')), findsNothing);
    expect(find.text('YOUR BOOKINGS'), findsNothing);
    await tester.pumpAndSettle(const Duration(seconds: 4));
  });

  testWidgets('"Keep it" cancels nothing', (tester) async {
    final server = serverWithSlots();
    await pumpBookings(tester, server);
    await tester.tap(find.byKey(const ValueKey('booking-cancel-m1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Keep it'));
    await tester.pumpAndSettle();
    expect(server.cancelled, isEmpty);
    expect(find.byKey(const ValueKey('booking-mine-m1')), findsOneWidget);
  });

  testWidgets('no open times: the empty state', (tester) async {
    await pumpBookings(tester, UiServer());
    expect(find.text('No times open right now — Klora will add more.'), findsOneWidget);
    expect(find.byKey(const ValueKey('booking-filter')), findsNothing);
    expect(find.text('YOUR BOOKINGS'), findsNothing);
  });

  testWidgets('a bookings event on the realtime stream re-reads the list', (tester) async {
    final server = UiServer();
    final events = await pumpBookings(tester, server);
    expect(find.text('No times open right now — Klora will add more.'), findsOneWidget);

    server.openSlots = [slot('o9', at(1, 18))];
    events.add(const SseEvent('bookings', <String, dynamic>{}));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('booking-open-o9')), findsOneWidget);

    server.openSlots = [];
    events.add(const SseEvent('connect', <String, dynamic>{}));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('booking-open-o9')), findsNothing);
  });

  testWidgets('pull to refresh re-reads the list', (tester) async {
    final server = UiServer();
    await pumpBookings(tester, server);
    server.openSlots = [slot('o9', at(1, 18))];
    await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('booking-open-o9')), findsOneWidget);
  });

  testWidgets('a server without bookings says so; Try again reads again', (tester) async {
    final server = UiServer()..bookingsRoute = false;
    await pumpBookings(tester, server);
    expect(find.text('Couldn’t load bookings'), findsOneWidget);
    expect(find.text('Booking isn’t available on this server yet.'), findsOneWidget);

    server.bookingsRoute = true;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.text('No times open right now — Klora will add more.'), findsOneWidget);
  });

  testWidgets('signed out: says so rather than spinning', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    await tester.pumpWidget(wrap(store, const BookingScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Couldn’t load bookings'), findsOneWidget);
    expect(find.text('You’re not signed in.'), findsOneWidget);
  });

  testWidgets('the Coach tab’s "Book a session" card opens the booking screen', (tester) async {
    phone(tester);
    final server = serverWithSlots();
    final store = await makeStore(server, signedIn: true);
    addTearDown(store.dispose);
    await tester.runAsync(store.boot);
    await tester.pumpWidget(
      wrap(store, CoachBadge(notifier: ValueNotifier<int>(0), child: const Scaffold(body: CoachScreen()))),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('coach-book')));
    await tester.pumpAndSettle();
    expect(find.byType(BookingScreen), findsOneWidget);
    expect(find.text('Booked by Klora'), findsOneWidget);
  });
}
