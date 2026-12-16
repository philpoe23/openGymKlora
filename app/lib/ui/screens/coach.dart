// The client's side of coaching — a port of frontend/src/views/Coaching.jsx: the program the
// trainer set, the check-in thread with her (Trainer.jsx Thread), and booking. Data: GET
// /api/client/training → `{trainer: {name}|null, assignments: [{id, at, name, note, routines,
// exercises, bundle, schedule?, accepted}] (newest first), messages: [{id, from: 'client'|'trainer',
// text, at}], unread}`.
//
// A program is set by the trainer, not offered: every load puts the assignments not accepted yet
// into the plan by itself (AppStore.applyAssignments, oldest first, idempotent) and says so. An
// assignment's `schedule` sets the training week as it goes in (engine/training_week.dart): a
// pinned week replaces the person's; a "N days a week" one leaves a card asking which weekdays
// (here and on Home), which sets the week once picked.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/realtime.dart';
import '../../data/store.dart';
import '../../engine/blocks.dart';
import '../../engine/js.dart';
import '../../engine/superset_groups.dart';
import '../../engine/training_week.dart';
import '../../engine/warmup.dart' show isWarmupExercise;
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../shell.dart';
import '../widgets/common.dart';
import '../widgets/exercise_db.dart';
import '../widgets/superset_band.dart';
import '../workout/sheets.dart';
import 'bookings.dart';

const quickReplies = ['Finished today’s session', 'Feeling sore today', 'Can we adjust my plan?'];

String _plural(num n, String one, String many) => '${n.toInt()} ${n == 1 ? one : many}';

/// The trainer's name from GET /api/client/training, or null.
String? coachNameOf(dynamic training) {
  final t = at(training, 'trainer');
  final n = t is Map ? t['name'] : null;
  return n is String && n.trim().isNotEmpty ? n.trim() : null;
}

class CoachScreen extends StatefulWidget {
  const CoachScreen({super.key, this.active = true, this.addPlan});

  /// Whether the tab is on screen. Only then is the thread marked as read (`?read=1`); the shell
  /// builds every tab up front, and a tab in the background must not read messages for the person.
  final bool active;

  /// Puts an assignment's plan bundle into the plan. Without one, programs are shown and not
  /// applied.
  final AddPlan? addPlan;

  @override
  State<CoachScreen> createState() => _CoachScreenState();
}

class _CoachScreenState extends State<CoachScreen> with WidgetsBindingObserver {
  JMap? _d;
  String? _error;
  int _seq = 0;
  int _unread = 0;
  StreamSubscription<SseEvent>? _live;
  late final AppStore _store = context.read<AppStore>();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _store.addListener(_syncBadge);
    _load(read: widget.active);
    _listen();
  }

  // Check-ins in realtime (data/realtime.dart): a reply from the trainer shows up in the thread
  // as she sends it. A (re)connect re-reads too, since nothing sent while offline is replayed —
  // and every read applies a program set in the meantime.
  // A program the trainer sets arrives live too (`assignment` `{client, id}`): the re-read puts it
  // into the plan straight away, whichever tab is on screen.
  // A PB goal the trainer (or this client, on another device) changes is a `goal` `{client, id}`:
  // the store reads the goals again for Home's card.
  // The trainer's forms: `forms` (she published, changed or took one down) and `form` `{client,
  // formId, id}` (an answer was sent, here or on another device) read the list again; so does
  // every load of this tab, as for the goals.
  // The stream also carries the trainer's exercise videos (`videos` `{id, url}`) and her own
  // "How to" steps (`howto` `{id, steps}`), which the store holds for the whole app: this tab is
  // always built (the shell's IndexedStack), so its one stream serves them all.
  void _listen() {
    if (_store.api == null) return;
    _live = realtimeEvents(() => _store.api!).listen((e) {
      if (!mounted || _store.api == null) return;
      if (e.event == 'connect' || e.event == 'checkin') _load(read: widget.active);
      if (e.event == 'assignment' && _isMine(e.data)) _load(read: widget.active);
      if (e.event == 'goal' && _isMine(e.data)) _store.refreshGoals();
      if (e.event == 'forms' || (e.event == 'form' && _isMine(e.data))) _store.refreshForms();
      if (e.event == 'connect') _store.refreshVideos();
      if (e.event == 'videos') _store.applyVideo(e.data);
      if (e.event == 'howto') _store.applyHowto(e.data);
    });
  }

  // An `assignment` (or `goal`) event is published to the client it is for (and to staff); one naming
  // someone else is not for this account.
  bool _isMine(dynamic data) {
    final client = at(data, 'client');
    final me = _store.user?['id'];
    return client == null || me == null || '$client' == '$me';
  }

  // Back in the foreground: read again, so a program set while the app was away goes in.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted && _d != null) _load(read: widget.active);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _store.removeListener(_syncBadge);
    _live?.cancel();
    super.dispose();
  }

  @override
  void didUpdateWidget(CoachScreen old) {
    super.didUpdateWidget(old);
    if (widget.active && !old.active) _load(read: true);
  }

  static String _friendly(Object e) {
    if (e is ApiError) {
      if (e.isNetwork) return 'Couldn’t reach your coach’s server. Check your connection and try again.';
      return e.message;
    }
    return '$e';
  }

  // The tab's badge: unread check-ins, and a training week still to pick.
  void _syncBadge() {
    if (!mounted) return;
    final badge = CoachBadge.maybeOf(context);
    final n = _unread + (_store.pendingWeekPick != null ? 1 : 0);
    if (badge != null && badge.value != n) badge.value = n;
  }

  Future<void> _load({bool read = false}) async {
    final api = _store.api;
    final seq = ++_seq;
    if (api == null) {
      setState(() => _error = 'You’re not signed in.');
      return;
    }
    final JMap d;
    try {
      d = await api.clientTraining(read: read);
    } catch (e) {
      if (!mounted || seq != _seq) return;
      if (_d != null) {
        showKToast(context, _friendly(e));
      } else {
        setState(() => _error = _friendly(e));
      }
      return;
    }
    if (!mounted || seq != _seq) return;
    setState(() {
      _d = d;
      _error = null;
    });
    _store.applyTraining(d);
    unawaited(_store.refreshForms());
    _unread = read ? 0 : (d['unread'] is num ? (d['unread'] as num).toInt() : 0);
    _syncBadge();
    await _apply(d);
  }

  // The programs set since the last read go into the plan (AppStore.applyAssignments).
  Future<void> _apply(JMap d) async {
    final add = widget.addPlan;
    if (add == null) return;
    final r = await _store.applyAssignments(d, add);
    if (!mounted) return;
    final who = coachNameOf(d) ?? 'Your coach';
    if (r.applied.isNotEmpty) {
      final pick = _store.pendingWeekPick;
      final picking = pick != null && r.applied.any((a) => a['id'] == pick['id']);
      showKToast(
        context,
        r.applied.length == 1
            ? '$who set a new program for you${picking ? ' — pick your training days' : ''}'
            : '$who set ${r.applied.length} new programs for you',
      );
    } else if (r.errors.isNotEmpty) {
      showKToast(context, 'Couldn’t set up your new program: ${_friendly(r.errors.first)}');
    }
  }

  Future<void> _send(String text) async {
    final api = _store.api;
    if (api == null) return;
    try {
      await api.sendMessage(text);
      await _load(read: true);
    } catch (e) {
      if (mounted) showKToast(context, _friendly(e));
      rethrow;
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    final bottom = ShellInsets.bottomOf(context);
    if (d == null) {
      return SafeArea(
        bottom: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            KHeader('Coach', subtitle: _error == null ? 'Loading…' : null),
            Expanded(
              child: Padding(
                padding: EdgeInsets.only(bottom: bottom),
                child: Center(
                  child: _error == null
                      ? CircularProgressIndicator(color: surfacesOf(context).accent, strokeWidth: 2.6)
                      : KEmpty(
                          icon: LucideIcons.cloudOff,
                          title: 'Couldn’t load your coaching',
                          body: _error,
                          rackIndex: 4,
                          action: KTintedButton(
                            label: 'Try again',
                            icon: LucideIcons.refreshCw,
                            onPressed: () {
                              setState(() => _error = null);
                              _load(read: widget.active);
                            },
                          ),
                        ),
                ),
              ),
            ),
          ],
        ),
      );
    }

    // Newest first: the first is the program in force, the rest came before it.
    final all = _list(d['assignments'])..sort((a, b) => numOr(b['at'], 0).compareTo(numOr(a['at'], 0)));
    final coach = coachNameOf(d);

    return SafeArea(
      bottom: false,
      child: RefreshIndicator(
        color: surfacesOf(context).accent,
        onRefresh: () => _load(read: widget.active),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.only(bottom: bottom),
          children: [
            KHeader('Coach', subtitle: all.isEmpty ? 'Programs and check-ins' : 'Your program and check-ins'),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: kGutter),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _TrainerCard(coach: coach),
                  const WeekPickCard(padding: EdgeInsets.only(top: 12)),
                  if (all.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    _CurrentProgram(a: all.first, coach: coach),
                  ],
                  const SizedBox(height: 12),
                  const _BookCard(),
                  if (coach != null) ...[
                    const KSectionLabel('Check-ins'),
                    KCard(
                      child: Thread(
                        messages: _list(d['messages']),
                        mine: 'client',
                        placeholder: 'Message $coach',
                        quick: quickReplies,
                        onSend: _send,
                      ),
                    ),
                  ],
                  if (all.length > 1) ...[const SizedBox(height: 12), _EarlierPrograms(list: all.sublist(1))],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  static List<JMap> _list(dynamic v) => v is List ? v.whereType<Map>().map(asMap).toList() : <JMap>[];
}

/* ------------------------------------------------------------------ pieces */

class _TrainerCard extends StatelessWidget {
  const _TrainerCard({required this.coach});
  final String? coach;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    const ink = K.rackRoseInk;
    return KGlass(
      radius: 28,
      tint: K.rackRose,
      padding: const EdgeInsets.all(18),
      child: Row(
        children: [
          KAvatar(
            id: coach ?? '',
            name: coach,
            large: true,
            fill: s.slab,
            ink: s.accent,
            icon: coach == null ? LucideIcons.user : null,
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  coach ?? 'No coach yet',
                  style: const TextStyle(
                    fontFamily: K.font,
                    fontSize: 22,
                    fontWeight: FontWeight.w600,
                    letterSpacing: -0.44,
                    height: 1.1,
                    color: ink,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  coach != null
                      ? 'Your personal trainer. Check in after a session, ask anything.'
                      : 'When your trainer sets your program, it shows up here.',
                  style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.4, color: ink.withValues(alpha: 0.85)),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The way into booking: "Book a session" → the booking screen (bookings.dart).
class _BookCard extends StatelessWidget {
  const _BookCard();

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final (fill, ink) = rackOf(1);
    return KCard(
      key: const ValueKey('coach-book'),
      radius: 24,
      padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
      onTap: () => openBookings(context),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(14)),
            child: Icon(LucideIcons.calendarCheck, size: 22, color: ink),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Book a session',
                  style: TextStyle(fontFamily: K.font, fontSize: 17, fontWeight: FontWeight.w500, letterSpacing: -0.17, color: s.ink),
                ),
                const SizedBox(height: 2),
                Text(
                  'Gym sessions and consults with Klora',
                  style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft),
                ),
              ],
            ),
          ),
          Icon(LucideIcons.chevronRight, color: s.inkSoft),
        ],
      ),
    );
  }
}

/// The program in force: "Your program from" the trainer, what it is, when it was set, its week,
/// its exercises and the trainer's note, and the way to the plan it is in.
class _CurrentProgram extends StatelessWidget {
  const _CurrentProgram({required this.a, required this.coach});
  final JMap a;
  final String? coach;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final note = a['note'] is String ? (a['note'] as String).trim() : '';
    final ex = a['exercises'] is num ? a['exercises'] as num : 0;
    final at = a['at'] is num ? DateTime.fromMillisecondsSinceEpoch((a['at'] as num).toInt()) : null;
    // A program is one block of days (engine/blocks.dart): how many, then its exercises.
    final days = asList(asMap(a['bundle'])['routines']).length;
    final meta = [
      if (days > 1) _plural(days, 'day', 'days'),
      _plural(ex, 'exercise', 'exercises'),
      if (at != null) 'Set ${fmtShortDate(at)}',
    ].join(' · ');
    final week = scheduleSummary(assignmentSchedule(a));
    return KCard(
      key: const ValueKey('coach-program'),
      radius: 24,
      padding: const EdgeInsets.all(16),
      border: BorderSide(color: s.accent, width: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Your program from ${coach ?? 'your coach'}',
            style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w600, letterSpacing: 0.2, color: s.accent),
          ),
          const SizedBox(height: 6),
          Text(
            '${a['name'] ?? 'Program'}',
            style: TextStyle(fontFamily: K.font, fontSize: 19, fontWeight: FontWeight.w500, letterSpacing: -0.2, color: s.ink),
          ),
          const SizedBox(height: 2),
          Text(
            meta,
            style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft),
          ),
          if (week != null) ...[const SizedBox(height: 6), _WeekLine(week)],
          _BundlePreview(bundle: a['bundle']),
          if (note.isNotEmpty)
            Container(
              margin: const EdgeInsets.fromLTRB(0, 12, 0, 14),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: glassBox(context, tint: s.slab2, opacity: 0.7, radius: BorderRadius.circular(14)),
              child: Text(
                note,
                style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.45, color: s.ink),
              ),
            )
          else
            const SizedBox(height: 14),
          KTintedButton(
            label: 'See my plan',
            trailingIcon: LucideIcons.chevronRight,
            onPressed: () => ShellNav.maybeOf(context)?.goTo(1),
          ),
        ],
      ),
    );
  }
}

/// The programs set before the current one, folded away under "Earlier programs".
class _EarlierPrograms extends StatefulWidget {
  const _EarlierPrograms({required this.list});
  final List<JMap> list;

  @override
  State<_EarlierPrograms> createState() => _EarlierProgramsState();
}

class _EarlierProgramsState extends State<_EarlierPrograms> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return KCard(
      radius: 20,
      padding: const EdgeInsets.fromLTRB(14, 4, 8, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            key: const ValueKey('coach-earlier'),
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 10),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Earlier programs (${widget.list.length})',
                      style: TextStyle(fontFamily: K.font, fontSize: 15, fontWeight: FontWeight.w500, color: s.ink),
                    ),
                  ),
                  Icon(_open ? LucideIcons.chevronUp : LucideIcons.chevronDown, color: s.inkSoft),
                ],
              ),
            ),
          ),
          if (_open)
            for (final a in widget.list) _EarlierRow(a: a),
        ],
      ),
    );
  }
}

class _EarlierRow extends StatelessWidget {
  const _EarlierRow({required this.a});
  final JMap a;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final at = a['at'] is num ? DateTime.fromMillisecondsSinceEpoch((a['at'] as num).toInt()) : null;
    final week = scheduleSummary(assignmentSchedule(a));
    return Padding(
      padding: const EdgeInsets.only(bottom: 10, right: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '${a['name'] ?? 'Program'}',
            style: TextStyle(fontFamily: K.font, fontSize: 15, color: s.ink),
          ),
          if (at != null)
            Text(
              'Set ${fmtShortDate(at)}',
              style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft),
            ),
          if (week != null) ...[const SizedBox(height: 2), _WeekLine(week)],
        ],
      ),
    );
  }
}

/// "Chloe set your program: pick your N training days" — the card a "N days a week" program
/// leaves until the weekdays are picked (AppStore.pendingWeekPick). Here and on Home; nothing
/// when no pick is waiting.
class WeekPickCard extends StatelessWidget {
  const WeekPickCard({super.key, this.padding = EdgeInsets.zero});
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final pick = context.select<AppStore, JMap?>((st) => st.pendingWeekPick);
    // The program's days in the order they go onto the weekdays ("Day 1 · Push"), one a line.
    final days = context.select<AppStore, String>((st) {
      final routines = asList(st.S['routines']);
      final ids = asList(at(st.pendingWeekPick, 'routines'));
      return [
        for (final id in ids)
          if (jsFind(routines, (r) => at(r, 'id') == id) case final r?) dayTitle(routines, r),
      ].join('\n');
    });
    if (pick == null) return const SizedBox.shrink();
    const ink = K.rackPeachInk;
    final n = (pick['days'] as num).toInt();
    final coach = pick['coach'] is String ? pick['coach'] as String : 'Your coach';
    return Padding(
      padding: padding,
      child: KCard(
        key: const ValueKey('coach-pick-days'),
        color: K.rackPeach,
        border: BorderSide.none,
        radius: 24,
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(LucideIcons.calendarDays, color: ink),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    '$coach set your program: pick your $n training ${n == 1 ? 'day' : 'days'}',
                    style: const TextStyle(fontFamily: K.font, fontSize: 17, fontWeight: FontWeight.w600, letterSpacing: -0.2, color: ink),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              '${pick['name'] ?? 'Your program'} is in your plan. Choose the weekdays that suit you and its days go on them in order.',
              style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.4, color: ink.withValues(alpha: 0.85)),
            ),
            if (days.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final line in days.split('\n'))
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Row(
                    children: [
                      const Icon(LucideIcons.circle, size: 6, color: ink),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          line,
                          style: const TextStyle(fontFamily: K.font, fontSize: 14, fontWeight: FontWeight.w600, color: ink),
                        ),
                      ),
                    ],
                  ),
                ),
            ],
            const SizedBox(height: 12),
            KPrimaryButton(
              key: const ValueKey('coach-pick-days-button'),
              label: 'Pick my days',
              icon: LucideIcons.calendar,
              onPressed: () => pickWeekDays(context),
            ),
          ],
        ),
      ),
    );
  }
}

/// Opens the weekday picker for the program waiting on one and sets the week from it.
Future<void> pickWeekDays(BuildContext context) async {
  final store = context.read<AppStore>();
  final pick = store.pendingWeekPick;
  if (pick == null) return;
  final picked = await showWeekdayPicker(context, (pick['days'] as num).toInt());
  if (picked == null || !context.mounted) return;
  store.setPickedWeek(picked);
  showKToast(context, 'Your training week is set');
}

/// The assignment's training week, "3 days a week" or "Mon · Thu", with a calendar icon.
class _WeekLine extends StatelessWidget {
  const _WeekLine(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return Row(
      children: [
        Icon(LucideIcons.calendar, size: 14, color: s.accent),
        const SizedBox(width: 6),
        Flexible(
          child: Text(
            text,
            style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w600, color: s.ink),
          ),
        ),
      ],
    );
  }
}

/// What is in an assignment: its exercises, day by day ("DAY 1 · PUSH" for a day of the
/// program's block, engine/blocks.dart; the name only when there are several), a day's warm-up
/// (engine/warmup.dart) first under "Warm-up" and the rest under "Workout", supersets in their
/// colours. At most [max] exercises, then "+N more".
class _BundlePreview extends StatelessWidget {
  const _BundlePreview({required this.bundle});
  final dynamic bundle;
  static const max = 6;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final all = asList(at(bundle, 'routines'));
    final routines = [
      for (final r in all)
        if (asList(at(r, 'ex')).isNotEmpty) r,
    ];
    if (routines.isEmpty) return const SizedBox.shrink();
    final total = routines.fold<int>(0, (n, r) => n + asList(at(r, 'ex')).length);
    final rows = <Widget>[];
    var shown = 0;
    for (final r in routines) {
      if (shown >= max) break;
      final listed = asList(at(r, 'ex'));
      final ex = [...listed.where(isWarmupExercise), ...listed.where((e) => !isWarmupExercise(e))];
      final hasWarmup = ex.any(isWarmupExercise);
      final groups = supersetGroups(ex);
      if (routines.length > 1) {
        rows.add(Padding(
          padding: EdgeInsets.only(top: rows.isEmpty ? 0 : 8, bottom: 4),
          child: Text(
            dayTitle(all, r).toUpperCase(),
            style: TextStyle(fontFamily: K.font, fontSize: 11.5, fontWeight: FontWeight.w600, letterSpacing: 0.6, color: s.inkSoft),
          ),
        ));
      }
      for (var i = 0; i < ex.length && shown < max; i++, shown++) {
        final g = groups[i];
        if (hasWarmup && (i == 0 || isWarmupExercise(ex[i - 1]) != isWarmupExercise(ex[i]))) {
          rows.add(Padding(
            padding: EdgeInsets.only(top: i == 0 ? 2 : 6, bottom: 2),
            child: isWarmupExercise(ex[i])
                ? const Align(alignment: Alignment.centerLeft, child: KWarmupTag())
                : Text('Workout', style: TextStyle(fontFamily: K.font, fontSize: 12, fontWeight: FontWeight.w600, color: s.inkSoft)),
          ));
        }
        rows.add(SupersetBar(
          group: g,
          width: 4,
          child: Padding(
            padding: EdgeInsets.fromLTRB(g == null ? 0 : 8, 3, 0, 3),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (g != null && firstOfGroup(groups, i)) ...[
                  SupersetTag(g, label: jsString(or(at(ex[i], 'sgName'), ''))),
                  const SizedBox(height: 4),
                ],
                Text(
                  exName(ex[i]),
                  style: TextStyle(fontFamily: K.font, fontSize: 14.5, color: s.ink),
                ),
              ],
            ),
          ),
        ));
      }
    }
    if (total > shown) {
      rows.add(Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Text('+${total - shown} more', style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft)),
      ));
    }
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows),
    );
  }
}

/* ------------------------------------------------------------------ weekday picker */

/// "Pick your N training days": the seven weekdays, Monday first; resolves to the getDay()
/// numbers picked (exactly [days] of them), or null when closed.
Future<List<int>?> showWeekdayPicker(BuildContext context, int days) =>
    showKSheet<List<int>>(context, (ctx) => _WeekdayPicker(days: days));

class _WeekdayPicker extends StatefulWidget {
  const _WeekdayPicker({required this.days});
  final int days;

  @override
  State<_WeekdayPicker> createState() => _WeekdayPickerState();
}

class _WeekdayPickerState extends State<_WeekdayPicker> {
  final _picked = <int>{};

  void _toggle(int d) => setState(() {
    if (!_picked.remove(d) && _picked.length < widget.days) _picked.add(d);
  });

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final n = widget.days;
    final left = n - _picked.length;
    return KSheet(
      key: const ValueKey('weekday-picker'),
      title: 'Pick your $n training ${n == 1 ? 'day' : 'days'}',
      subtitle: 'Your coach planned ${n == 1 ? '1 day' : '$n days'} a week. Choose the days that suit you — '
          'the program’s days go on them in order.',
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          alignment: WrapAlignment.center,
          children: [
            for (final d in mondayFirst)
              _DayToggle(
                key: ValueKey('weekday-$d'),
                label: weekdayShort[d],
                on: _picked.contains(d),
                onTap: () => _toggle(d),
              ),
          ],
        ),
        const SizedBox(height: 14),
        Text(
          left > 0 ? 'Pick ${left == 1 ? '1 more day' : '$left more days'}.' : 'All set.',
          textAlign: TextAlign.center,
          style: TextStyle(fontFamily: K.font, fontSize: 13.5, color: s.inkSoft),
        ),
        const SizedBox(height: 14),
        KPrimaryButton(
          key: const ValueKey('weekday-confirm'),
          label: 'Set my week',
          icon: LucideIcons.check,
          onPressed: left == 0 ? () => Navigator.pop(context, _picked.toList()) : null,
        ),
      ],
    );
  }
}

class _DayToggle extends StatelessWidget {
  const _DayToggle({super.key, required this.label, required this.on, required this.onTap});
  final String label;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return Semantics(
      button: true,
      selected: on,
      child: Material(
        color: on ? s.accent : s.slab2,
        shape: const CircleBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: SizedBox(
            width: 52,
            height: 52,
            child: Center(
              child: Text(
                label,
                style: TextStyle(fontFamily: K.font, fontSize: 14, fontWeight: FontWeight.w600, color: on ? s.onAccent : s.ink),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/* ------------------------------------------------------------------ thread */

/// The check-in thread (Trainer.jsx Thread): bubbles — mine on the right in rose, theirs on the
/// left on a slab — each with its time; quick replies; a composer.
class Thread extends StatefulWidget {
  const Thread({super.key, required this.messages, required this.mine, required this.onSend, this.quick, this.placeholder});
  final List<JMap> messages;

  /// The sender id that is this side ('client').
  final String mine;
  final Future<void> Function(String text) onSend;
  final List<String>? quick;
  final String? placeholder;

  @override
  State<Thread> createState() => _ThreadState();
}

class _ThreadState extends State<Thread> {
  final _text = TextEditingController();
  bool _busy = false;
  bool _all = false;
  static const _recent = 40;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _send([String? v]) async {
    final body = (v ?? _text.text).trim();
    if (body.isEmpty || _busy) return;
    setState(() => _busy = true);
    try {
      await widget.onSend(body);
      if (v == null) _text.clear();
    } catch (_) {
      // onSend already said what went wrong; the draft stays.
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final msgs = widget.messages;
    final hidden = !_all && msgs.length > _recent ? msgs.length - _recent : 0;
    final shown = hidden > 0 ? msgs.sublist(hidden) : msgs;
    final canSend = _text.text.trim().isNotEmpty && !_busy;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (msgs.isEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(
              'No check-ins yet.',
              style: TextStyle(fontFamily: K.font, fontSize: 14, color: s.inkSoft),
            ),
          )
        else ...[
          if (hidden > 0)
            Center(
              child: TextButton(onPressed: () => setState(() => _all = true), child: Text('Show $hidden earlier')),
            ),
          for (final m in shown) _Bubble(m: m, mine: m['from'] == widget.mine),
          const SizedBox(height: 4),
        ],
        if (widget.quick != null) ...[
          const SizedBox(height: 6),
          Wrap(spacing: 6, runSpacing: 6, children: [for (final q in widget.quick!) KActionChip(q, onTap: _busy ? null : () => _send(q))]),
          const SizedBox(height: 12),
        ],
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Expanded(
              child: TextField(
                controller: _text,
                minLines: 1,
                maxLines: 5,
                maxLength: 1000,
                textCapitalization: TextCapitalization.sentences,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                style: TextStyle(fontFamily: K.font, fontSize: 15, color: s.ink),
                decoration: InputDecoration(
                  hintText: widget.placeholder,
                  counterText: '',
                  fillColor: s.slab2,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(24),
                    borderSide: BorderSide(color: s.accent, width: 2),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Semantics(
              button: true,
              label: 'Send',
              child: AnimatedOpacity(
                duration: const Duration(milliseconds: 150),
                opacity: canSend ? 1 : 0.4,
                child: Material(
                  color: s.accent,
                  shape: const CircleBorder(),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    key: const ValueKey('thread-send'),
                    onTap: canSend ? () => _send() : null,
                    child: SizedBox(
                      width: 48,
                      height: 48,
                      child: _busy
                          ? Padding(
                              padding: const EdgeInsets.all(14),
                              child: CircularProgressIndicator(strokeWidth: 2.2, color: s.onAccent),
                            )
                          : Icon(LucideIcons.arrowUp, color: s.onAccent),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _Bubble extends StatelessWidget {
  const _Bubble({required this.m, required this.mine});
  final JMap m;
  final bool mine;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final fill = mine ? K.rackRose : s.slab2;
    final ink = mine ? K.rackRoseInk : s.ink;
    final at = m['at'] is num ? DateTime.fromMillisecondsSinceEpoch((m['at'] as num).toInt()) : null;
    const r = Radius.circular(20), tail = Radius.circular(6);
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: FractionallySizedBox(
        widthFactor: 0.84,
        alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
        child: Align(
          alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
          child: Container(
            margin: const EdgeInsets.only(bottom: 8),
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 9),
            decoration: glassBox(
              context,
              tint: fill,
              radius: BorderRadius.only(topLeft: r, topRight: r, bottomLeft: mine ? r : tail, bottomRight: mine ? tail : r),
            ),
            child: Column(
              crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
              children: [
                Text(
                  '${m['text'] ?? ''}',
                  style: TextStyle(fontFamily: K.font, fontSize: 15, height: 1.4, color: ink),
                ),
                if (at != null) ...[
                  const SizedBox(height: 4),
                  Text(
                    fmtWhen(at),
                    style: TextStyle(fontFamily: K.font, fontSize: 11, color: ink.withValues(alpha: 0.7)),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
