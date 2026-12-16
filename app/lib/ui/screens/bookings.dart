// "Book a session", pushed from the Coach tab: the person's upcoming bookings (each cancellable),
// then the open slots the trainer has put up, grouped by day and filtered by kind (All / Gym
// sessions / Consults). Tap a slot → confirm → book. Data and wording: data/bookings.dart.
//
// Live: every change to any slot is a `bookings` event on the realtime stream, and a (re)connect
// re-reads too, so a slot someone else just took disappears from the list as it happens.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/bookings.dart';
import '../../data/realtime.dart';
import '../../data/store.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../widgets/common.dart';

/// Opens the booking screen.
Future<void> openBookings(BuildContext context) => Navigator.of(context).push(
  MaterialPageRoute<void>(settings: const RouteSettings(name: 'bookings'), builder: (_) => const BookingScreen()),
);

class BookingScreen extends StatefulWidget {
  const BookingScreen({super.key, this.events});

  /// The realtime events to refresh on; defaults to the store's api's stream. Tests hand in
  /// their own.
  final Stream<SseEvent>? events;

  @override
  State<BookingScreen> createState() => _BookingScreenState();
}

class _BookingScreenState extends State<BookingScreen> {
  ClientBookings? _d;
  String? _error;
  BookingKind? _filter;

  /// The slot being booked or cancelled.
  String? _busy;
  int _seq = 0;
  StreamSubscription<SseEvent>? _live;

  AppStore get _store => context.read<AppStore>();

  @override
  void initState() {
    super.initState();
    _load();
    final events = widget.events ?? (_store.api == null ? null : realtimeEvents(() => _store.api!));
    _live = events?.listen((e) {
      if (!mounted) return;
      if (e.event == 'connect' || e.event == 'bookings') _load();
    });
  }

  @override
  void dispose() {
    _live?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final api = _store.api;
    final seq = ++_seq;
    if (api == null) {
      setState(() => _error = 'You’re not signed in.');
      return;
    }
    try {
      final d = await api.clientBookings();
      if (!mounted || seq != _seq) return;
      setState(() {
        _d = d;
        _error = null;
      });
    } catch (e) {
      if (!mounted || seq != _seq) return;
      final text = e is ApiError && e.isNetwork
          ? 'Couldn’t reach Klora. Check your connection and try again.'
          : e is ApiError && e.status == 404
          ? 'Booking isn’t available on this server yet.'
          : e is ApiError
          ? e.message
          : '$e';
      if (_d != null) {
        showKToast(context, text);
      } else {
        setState(() => _error = text);
      }
    }
  }

  String _when(BookingSlot s) => '${bookingDayLabel(s.start)} · ${bookingTimeRange(s)} (${bookingLength(s.minutes)})';

  Future<void> _book(BookingSlot s) async {
    final api = _store.api;
    if (api == null || _busy != null) return;
    final d = _d;
    if (d != null && d.atLimit) {
      showKToast(context, bookingErrorText(const ApiError(409, 'limit', ''), limit: d.limit));
      return;
    }
    final kind = bookingKindLabel(s.kind).toLowerCase();
    final ok = await showKConfirm(
      context,
      title: 'Book this $kind?',
      message: [_when(s), if (s.note.isNotEmpty) s.note].join('\n'),
      confirmText: 'Book it',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = s.id);
    try {
      await api.book(s.id);
      if (mounted) showKToast(context, 'Booked: ${bookingDayLabel(s.start)} at ${bookingTimeRange(s).split(' ').first}');
    } catch (e) {
      if (mounted) showKToast(context, bookingErrorText(e, limit: _d?.limit ?? 6));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
    await _load();
  }

  Future<void> _cancel(BookingSlot s) async {
    final api = _store.api;
    if (api == null || _busy != null) return;
    final ok = await showKConfirm(
      context,
      title: 'Cancel this booking?',
      message: '${bookingKindLabel(s.kind)}, ${_when(s)}',
      confirmText: 'Cancel booking',
      cancelText: 'Keep it',
      danger: true,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = s.id);
    try {
      await api.cancelBooking(s.id);
      if (mounted) showKToast(context, 'Booking cancelled');
    } catch (e) {
      if (mounted) showKToast(context, bookingErrorText(e, cancel: true));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
    await _load();
  }

  Widget _header(BuildContext context, String? subtitle) => KHeader(
    'Book a session',
    subtitle: subtitle,
    padding: const EdgeInsets.fromLTRB(kGutter, 12, kGutter, 4),
    leading: KIconButton(icon: LucideIcons.arrowLeft, tooltip: 'Back', onPressed: () => Navigator.of(context).maybePop()),
  );

  @override
  Widget build(BuildContext context) {
    final bottom = ShellInsets.bottomOf(context);
    final d = _d;
    final Widget body;
    if (d == null) {
      body = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _header(context, _error == null ? 'Loading…' : null),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: bottom),
              child: Center(
                child: _error == null
                    ? CircularProgressIndicator(color: surfacesOf(context).accent, strokeWidth: 2.6)
                    : KEmpty(
                        icon: LucideIcons.cloudOff,
                        title: 'Couldn’t load bookings',
                        body: _error,
                        rackIndex: 4,
                        action: KTintedButton(
                          label: 'Try again',
                          icon: LucideIcons.refreshCw,
                          onPressed: () {
                            setState(() => _error = null);
                            _load();
                          },
                        ),
                      ),
              ),
            ),
          ),
        ],
      );
    } else {
      final days = slotsByDay(d.open, kind: _filter);
      final subtitle = d.mine.isEmpty
          ? 'Gym sessions and consults with Klora'
          : '${d.mine.length} of ${d.limit} booked';
      body = RefreshIndicator(
        color: surfacesOf(context).accent,
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.only(bottom: bottom),
          children: [
            _header(context, subtitle),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: kGutter),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (d.mine.isNotEmpty) ...[
                    const KSectionLabel('Your bookings'),
                    for (final s in d.mine) ...[
                      _MineCard(s: s, busy: _busy == s.id, onCancel: () => _cancel(s)),
                      const SizedBox(height: 10),
                    ],
                  ],
                  const KSectionLabel('Open times'),
                  if (d.open.isNotEmpty) ...[
                    KSegmented<BookingKind?>(
                      key: const ValueKey('booking-filter'),
                      options: const [
                        (null, 'All', null),
                        (BookingKind.session, 'Gym sessions', null),
                        (BookingKind.consult, 'Consults', null),
                      ],
                      value: _filter,
                      onChanged: (v) => setState(() => _filter = v),
                    ),
                    if (d.atLimit)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 12, 4, 0),
                        child: Text(
                          'You hold ${bookingCount(d.limit)}, the most at once. Cancel one to book another.',
                          style: TextStyle(fontFamily: K.font, fontSize: 13.5, color: surfacesOf(context).inkSoft),
                        ),
                      ),
                  ],
                  if (d.open.isEmpty)
                    const KEmpty(
                      icon: LucideIcons.calendarX,
                      title: 'No times open right now — Klora will add more.',
                      rackIndex: 3,
                    )
                  else if (days.isEmpty)
                    KEmpty(
                      icon: LucideIcons.calendarX,
                      title: _filter == BookingKind.consult ? 'No consults open right now.' : 'No gym sessions open right now.',
                      body: 'Try the other kind, or check back soon.',
                      rackIndex: 3,
                    )
                  else
                    for (final g in days) ...[
                      KSectionLabel(bookingDayLabel(g.day), padding: const EdgeInsets.fromLTRB(4, 18, 4, 8)),
                      for (final s in g.slots) ...[
                        _OpenSlot(s: s, busy: _busy == s.id, onTap: _busy == null ? () => _book(s) : null),
                        const SizedBox(height: 8),
                      ],
                    ],
                ],
              ),
            ),
          ],
        ),
      );
    }
    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(bottom: false, child: body),
      ),
    );
  }
}

/* ------------------------------------------------------------------ pieces */

IconData _kindIcon(BookingKind k) => k == BookingKind.consult ? LucideIcons.messagesSquare : LucideIcons.dumbbell;

class _MineCard extends StatelessWidget {
  const _MineCard({required this.s, required this.busy, required this.onCancel});
  final BookingSlot s;
  final bool busy;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    final sf = surfacesOf(context);
    return KCard(
      key: ValueKey('booking-mine-${s.id}'),
      radius: 24,
      padding: const EdgeInsets.all(16),
      border: BorderSide(color: sf.accent, width: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      bookingDayLabel(s.start),
                      style: TextStyle(fontFamily: K.font, fontSize: 19, fontWeight: FontWeight.w500, letterSpacing: -0.2, color: sf.ink),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${bookingTimeRange(s)} · ${bookingLength(s.minutes)}',
                      style: TextStyle(fontFamily: K.font, fontSize: 14, color: sf.inkSoft),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              KChip(bookingKindLabel(s.kind), rackIndex: s.kind == BookingKind.consult ? 4 : 1, icon: _kindIcon(s.kind)),
            ],
          ),
          if (s.byTrainer) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Icon(LucideIcons.badgeCheck, size: 15, color: sf.accent),
                const SizedBox(width: 6),
                Text(
                  'Booked by Klora',
                  style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w600, color: sf.ink),
                ),
              ],
            ),
          ],
          if (s.note.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(s.note, style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.45, color: sf.ink)),
          ],
          const SizedBox(height: 12),
          Align(
            alignment: Alignment.centerLeft,
            child: busy
                ? Padding(
                    padding: const EdgeInsets.all(9),
                    child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: sf.accent)),
                  )
                : KTintedButton(
                    key: ValueKey('booking-cancel-${s.id}'),
                    label: 'Cancel',
                    icon: LucideIcons.x,
                    small: true,
                    danger: true,
                    onPressed: onCancel,
                  ),
          ),
        ],
      ),
    );
  }
}

class _OpenSlot extends StatelessWidget {
  const _OpenSlot({required this.s, required this.busy, required this.onTap});
  final BookingSlot s;
  final bool busy;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final sf = surfacesOf(context);
    final (fill, ink) = rackOf(s.kind == BookingKind.consult ? 4 : 1);
    return Semantics(
      button: true,
      label: '${bookingKindLabel(s.kind)}, ${bookingDayLabel(s.start)}, ${bookingTimeRange(s)}',
      child: KCard(
        key: ValueKey('booking-open-${s.id}'),
        radius: 20,
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
        onTap: onTap,
        child: Row(
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(14)),
              child: Icon(_kindIcon(s.kind), size: 22, color: ink),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    bookingTimeRange(s),
                    style: TextStyle(fontFamily: K.font, fontSize: 17, fontWeight: FontWeight.w500, letterSpacing: -0.17, color: sf.ink),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    '${bookingKindLabel(s.kind)} · ${bookingLength(s.minutes)}',
                    style: TextStyle(fontFamily: K.font, fontSize: 13, color: sf.inkSoft),
                  ),
                  if (s.note.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(s.note, style: TextStyle(fontFamily: K.font, fontSize: 13.5, height: 1.4, color: sf.ink)),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 8),
            busy
                ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: sf.accent))
                : Icon(LucideIcons.circlePlus, color: sf.accent),
          ],
        ),
      ),
    );
  }
}
