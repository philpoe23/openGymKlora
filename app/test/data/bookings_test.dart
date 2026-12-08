import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klora_app/data/api.dart';
import 'package:klora_app/data/bookings.dart';

http.Response json(int status, Object body) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

void main() {
  final t0 = DateTime(2026, 12, 8, 9).millisecondsSinceEpoch;

  group('parsing', () {
    test('a full answer: open and mine in time order, kinds, notes, who booked, the limit', () {
      final d = ClientBookings.fromJson({
        'open': [
          {'id': 'b2', 'start': t0 + 3600000, 'minutes': 30, 'kind': 'consult', 'note': ' Zoom '},
          {'id': 'b1', 'start': t0, 'minutes': 60, 'kind': 'session', 'note': ''},
        ],
        'mine': [
          {'id': 'b9', 'start': t0, 'minutes': 45, 'kind': 'session', 'note': 'Legs', 'by': 'trainer'},
        ],
        'limit': 4,
      });
      expect(d.open.map((s) => s.id), ['b1', 'b2']);
      expect(d.open[1].kind, BookingKind.consult);
      expect(d.open[1].note, 'Zoom');
      expect(d.open[1].minutes, 30);
      expect(d.open[0].start, DateTime(2026, 12, 8, 9));
      expect(d.open[0].end, DateTime(2026, 12, 8, 10));
      expect(d.open[0].by, isNull);
      expect(d.mine.single.byTrainer, isTrue);
      expect(d.limit, 4);
      expect(d.atLimit, isFalse);
    });

    test('defensive: junk entries dropped, odd fields defaulted', () {
      final d = ClientBookings.fromJson({
        'open': [
          null,
          'x',
          {'start': t0}, // no id
          {'id': 'b0', 'start': 'soon'}, // no time
          {'id': 'b1', 'start': '$t0', 'minutes': 'abc', 'kind': 'yoga', 'note': 7, 'by': 'someone'},
        ],
        'mine': 'nope',
        'limit': -1,
      });
      final s = d.open.single;
      expect(s.id, 'b1');
      expect(s.start.millisecondsSinceEpoch, t0);
      expect(s.minutes, 60);
      expect(s.kind, BookingKind.session);
      expect(s.note, '');
      expect(s.by, isNull);
      expect(d.mine, isEmpty);
      expect(d.limit, 6);
      expect(ClientBookings.fromJson({}).open, isEmpty);
    });

    test('atLimit once mine reaches the limit', () {
      final d = ClientBookings.fromJson({
        'mine': [
          {'id': 'a', 'start': t0, 'minutes': 60, 'kind': 'session', 'by': 'client'},
        ],
        'limit': 1,
      });
      expect(d.atLimit, isTrue);
    });
  });

  group('helpers', () {
    BookingSlot slot(String id, DateTime start, [BookingKind kind = BookingKind.session]) =>
        BookingSlot(id: id, start: start, minutes: 60, kind: kind);

    test('slotsByDay groups by local day, in time order, filtered by kind', () {
      final slots = [
        slot('c', DateTime(2026, 12, 9, 7)),
        slot('a', DateTime(2026, 12, 8, 18), BookingKind.consult),
        slot('b', DateTime(2026, 12, 8, 6)),
      ];
      final all = slotsByDay(slots);
      expect(all.map((g) => g.day), [DateTime(2026, 12, 8), DateTime(2026, 12, 9)]);
      expect(all[0].slots.map((s) => s.id), ['b', 'a']);
      expect(slotsByDay(slots, kind: BookingKind.consult).single.slots.single.id, 'a');
      expect(slotsByDay(slots, kind: BookingKind.session).expand((g) => g.slots).map((s) => s.id), ['b', 'c']);
    });

    test('day labels, time range, length', () {
      final now = DateTime(2026, 12, 7, 20);
      expect(bookingDayLabel(DateTime(2026, 12, 7, 23), now: now), 'Today');
      expect(bookingDayLabel(DateTime(2026, 12, 8, 6), now: now), 'Tomorrow');
      expect(bookingDayLabel(DateTime(2026, 12, 10), now: now), 'Thu 10 Dec');
      expect(bookingDayLabel(DateTime(2027, 1, 4), now: now), 'Mon 4 Jan 2027');
      expect(bookingDayLabel(DateTime(2027, 1, 1), now: DateTime(2026, 12, 31, 9)), 'Tomorrow');
      expect(bookingTimeRange(BookingSlot(id: 'x', start: DateTime(2026, 12, 8, 9, 5), minutes: 90, kind: BookingKind.session)), '09:05 – 10:35');
      expect(bookingLength(45), '45 min');
      expect(bookingLength(60), '1 h');
      expect(bookingLength(90), '1 h 30 min');
    });

    test('error text per server code', () {
      expect(bookingErrorText(const ApiError(409, 'taken', 'x')), contains('Someone just booked'));
      expect(bookingErrorText(const ApiError(409, 'limit', 'x'), limit: 3), contains('3 bookings'));
      expect(bookingErrorText(const ApiError(409, 'limit', 'x'), limit: 1), contains('hold 1 booking,'));
      expect(bookingErrorText(const ApiError(400, 'past', 'x')), contains('already started'));
      expect(bookingErrorText(const ApiError(400, 'past', 'x'), cancel: true), contains('can’t be cancelled'));
      expect(bookingErrorText(const ApiError(404, 'missing', 'x')), 'That time isn’t available any more.');
      expect(bookingErrorText(const ApiError(404, 'not-yours', 'x'), cancel: true), 'That booking isn’t there any more.');
      expect(bookingErrorText(const ApiError(404, 'http', 'x')), 'Booking isn’t available on this server yet.');
      expect(bookingErrorText(const ApiError(403, 'staff', 'x')), contains('Staff'));
      expect(bookingErrorText(const ApiError(0, 'network', 'x')), contains('Couldn’t reach'));
      expect(bookingErrorText(const ApiError(500, 'http', 'boom')), 'boom');
      expect(bookingErrorText(StateError('?')), 'Something went wrong. Try again.');
    });
  });

  group('api', () {
    test('clientBookings / book / cancelBooking: routes, bodies, Bearer', () async {
      final seen = <http.Request>[];
      final api = Api('https://x', token: 't', client: MockClient((req) async {
        seen.add(req);
        if (req.url.path == '/api/client/bookings') {
          return json(200, {
            'open': [
              {'id': 'b1', 'start': t0, 'minutes': 60, 'kind': 'session', 'note': ''},
            ],
            'mine': <dynamic>[],
            'limit': 6,
          });
        }
        if (req.url.path == '/api/client/bookings/book') {
          return json(200, {
            'slot': {'id': 'b1', 'start': t0, 'minutes': 60, 'kind': 'session', 'note': '', 'by': 'client'},
          });
        }
        return json(200, {'ok': true});
      }));
      final d = await api.clientBookings();
      expect(d.open.single.id, 'b1');
      final s = await api.book('b1');
      expect(s?.by, 'client');
      await api.cancelBooking('b1');
      expect(seen.map((r) => '${r.method} ${r.url.path}'), [
        'GET /api/client/bookings',
        'POST /api/client/bookings/book',
        'POST /api/client/bookings/cancel',
      ]);
      expect(seen.every((r) => r.headers['Authorization'] == 'Bearer t'), isTrue);
      expect(jsonDecode(seen[1].body), {'id': 'b1'});
      expect(jsonDecode(seen[2].body), {'id': 'b1'});
    });

    test('refusals carry the server codes', () async {
      for (final (status, code) in [(409, 'taken'), (409, 'limit'), (400, 'past'), (404, 'missing')]) {
        final api = Api('https://x', token: 't', client: MockClient((req) async => json(status, {'error': 'no', 'code': code})));
        await expectLater(
          api.book('b1'),
          throwsA(isA<ApiError>().having((e) => e.status, 'status', status).having((e) => e.code, 'code', code)),
        );
      }
    });

    test('a book answer without a slot is null, not an error', () async {
      final api = Api('https://x', token: 't', client: MockClient((req) async => json(200, {'ok': true})));
      expect(await api.book('b1'), isNull);
    });
  });
}
