// Bookings: the client's side of api/bookings.js. The trainer opens time slots — a gym session or
// a consult — and the client books one from the app. GET /api/client/bookings →
// `{open: [{id, start (epoch ms), minutes, kind, note}], mine: [{…, by: 'client'|'trainer'}],
// limit}`: `open` the free slots ahead, `mine` this person's upcoming bookings, `limit` how many
// they may hold at once. Parsed defensively: a slot without an id or a time is dropped.
//
// Every change to any slot is a `bookings` event on the realtime stream (data/realtime.dart);
// the screen re-reads then.

import '../engine/js.dart';
import 'api.dart';

enum BookingKind { session, consult }

/// "Gym session" / "Consult".
String bookingKindLabel(BookingKind k) => k == BookingKind.consult ? 'Consult' : 'Gym session';

class BookingSlot {
  const BookingSlot({required this.id, required this.start, required this.minutes, required this.kind, this.note = '', this.by});

  final String id;
  final DateTime start;
  final int minutes;
  final BookingKind kind;
  final String note;

  /// Who booked it ('client' | 'trainer'); null for an open slot.
  final String? by;

  DateTime get end => start.add(Duration(minutes: minutes));

  /// Booked in by the trainer rather than by the person.
  bool get byTrainer => by == 'trainer';

  /// A slot from the server's JSON, or null when it has no id or no time.
  static BookingSlot? fromJson(dynamic v) {
    if (v is! Map) return null;
    final id = v['id'];
    final start = v['start'];
    if (id is! String || id.isEmpty) return null;
    final ms = start is num ? start : (start is String ? num.tryParse(start) : null);
    if (ms == null || !ms.isFinite) return null;
    final m = v['minutes'];
    final minutes = m is num && m.isFinite ? m.round() : (m is String ? int.tryParse(m) : null);
    final note = v['note'];
    final by = v['by'];
    return BookingSlot(
      id: id,
      start: DateTime.fromMillisecondsSinceEpoch(ms.toInt()),
      minutes: minutes == null || minutes <= 0 ? 60 : minutes,
      kind: v['kind'] == 'consult' ? BookingKind.consult : BookingKind.session,
      note: note is String ? note.trim() : '',
      by: by == 'trainer' || by == 'client' ? by as String : null,
    );
  }
}

/// The answer to GET /api/client/bookings, each list in time order.
class ClientBookings {
  const ClientBookings({this.open = const [], this.mine = const [], this.limit = 6});

  final List<BookingSlot> open;
  final List<BookingSlot> mine;
  final int limit;

  bool get atLimit => mine.length >= limit;

  static ClientBookings fromJson(JMap j) {
    List<BookingSlot> list(dynamic v) {
      final out = v is List ? v.map(BookingSlot.fromJson).whereType<BookingSlot>().toList() : <BookingSlot>[];
      out.sort((a, b) => a.start.compareTo(b.start));
      return out;
    }

    final l = j['limit'];
    return ClientBookings(
      open: list(j['open']),
      mine: list(j['mine']),
      limit: l is num && l >= 1 ? l.toInt() : 6,
    );
  }
}

/// A day of open slots: its local date (midnight) and the slots on it, in time order.
typedef BookingDay = ({DateTime day, List<BookingSlot> slots});

/// [slots] of [kind] (all kinds when null), grouped by local day, earliest first.
List<BookingDay> slotsByDay(List<BookingSlot> slots, {BookingKind? kind}) {
  final sorted = [for (final s in slots) if (kind == null || s.kind == kind) s]..sort((a, b) => a.start.compareTo(b.start));
  final out = <BookingDay>[];
  for (final s in sorted) {
    final day = DateTime(s.start.year, s.start.month, s.start.day);
    if (out.isNotEmpty && out.last.day == day) {
      out.last.slots.add(s);
    } else {
      out.add((day: day, slots: [s]));
    }
  }
  return out;
}

const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// "Today", "Tomorrow", or "Mon 8 Dec" (with the year outside the current one).
String bookingDayLabel(DateTime d, {DateTime? now}) {
  final n = now ?? DateTime.now();
  final today = DateTime(n.year, n.month, n.day);
  final day = DateTime(d.year, d.month, d.day);
  if (day == today) return 'Today';
  if (day == DateTime(today.year, today.month, today.day + 1)) return 'Tomorrow';
  final base = '${_days[d.weekday - 1]} ${d.day} ${_months[d.month - 1]}';
  return d.year == n.year ? base : '$base ${d.year}';
}

String _clock(DateTime d) => '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';

/// "09:00 – 10:00".
String bookingTimeRange(BookingSlot s) => '${_clock(s.start)} – ${_clock(s.end)}';

/// "45 min", "1 h", "1 h 30 min".
String bookingLength(int minutes) {
  final h = minutes ~/ 60, m = minutes % 60;
  if (h == 0) return '$m min';
  return m == 0 ? '$h h' : '$h h $m min';
}

/// "1 booking", "3 bookings".
String bookingCount(int n) => '$n ${n == 1 ? 'booking' : 'bookings'}';

/// What to tell the person when booking ([cancel] false) or cancelling failed, by the server's
/// code. [limit] is how many bookings they may hold.
String bookingErrorText(Object e, {bool cancel = false, int limit = 6}) {
  if (e is! ApiError) return 'Something went wrong. Try again.';
  if (e.isNetwork) return 'Couldn’t reach Klora. Check your connection and try again.';
  if (e.isAuth) return 'You’re signed out. Sign in again to book.';
  switch (e.code) {
    case 'taken':
      return 'Someone just booked that time. Pick another one.';
    case 'limit':
      return 'You already hold ${bookingCount(limit)}, the most at once. Cancel one to book another.';
    case 'past':
      return cancel ? 'That booking has already started, so it can’t be cancelled here.' : 'That time has already started. Pick a later one.';
    case 'missing':
    case 'not-yours':
      return cancel ? 'That booking isn’t there any more.' : 'That time isn’t available any more.';
    case 'staff':
      return 'Staff accounts book clients in from the web.';
  }
  if (e.status == 404) return cancel ? 'That booking isn’t there any more.' : 'Booking isn’t available on this server yet.';
  return e.message;
}
