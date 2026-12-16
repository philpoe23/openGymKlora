// Klora: PB goals on Home (a port of frontend/src/components/Goals.jsx and Home.jsx MyGoals, the
// client's side). One card lists the goals with how far along each is, read from the workouts
// logged here (engine/goals.dart); the goals themselves live on the server (AppStore.goals). The
// client adds goals and edits or deletes their own; the trainer's are shown, not edited.

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart' show ApiError;
import '../../data/store.dart';
import '../../engine/format.dart' show exerciseNameText, fmtDate, fmtNum, isoOf;
import '../../engine/goals.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import 'common.dart';
import 'exercise_picker.dart';

const _kinds = <(String, String, IconData?)>[
  ('lift', 'Lift', null),
  ('reps', 'Reps', null),
  ('hold', 'Hold', null),
  ('cardio', 'Cardio', null),
];

(Color, Color, IconData) _look(String? kind, bool done) {
  if (done) return (K.rackMint, K.rackMintInk, LucideIcons.trophy);
  return switch (kind) {
    'reps' => (K.rackLilac, K.rackLilacInk, LucideIcons.repeat),
    'hold' => (K.rackButter, K.rackButterInk, LucideIcons.timer),
    'cardio' => (K.rackSky, K.rackSkyInk, LucideIcons.personStanding),
    _ => (K.rackRose, K.rackRoseInk, LucideIcons.dumbbell),
  };
}

String _friendly(Object e) {
  if (e is ApiError) {
    if (e.isNetwork) return 'Couldn’t reach the server. Check your connection and try again.';
    return e.message;
  }
  return '$e';
}

/// "My goals" on Home (nothing signed out).
class MyGoalsCard extends StatelessWidget {
  const MyGoalsCard({super.key, this.padding = EdgeInsets.zero});
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final store = context.watch<AppStore>();
    // Shown as soon as there is a session, so there is always somewhere to set a goal; the list
    // fills in once the server's goals are read.
    if (!store.signedIn) return const SizedBox.shrink();
    final goals = store.goals ?? const <JMap>[];
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final unit = store.S['unit'] == 'lb' ? 'lb' : 'kg';
    final rows = sortedGoals(goals, store.S['workouts'], unit);
    final trainer = store.goalsTrainer;

    return Padding(
      padding: padding,
      child: KCard(
        key: const ValueKey('goals-card'),
        radius: 24,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text('My goals', style: t.titleMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w600))),
                KTintedButton(
                  key: const ValueKey('add-goal'),
                  label: 'Add goal',
                  icon: LucideIcons.plus,
                  small: true,
                  onPressed: () => showGoalSheet(context),
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (rows.isEmpty)
              Text('No goals yet. Pick a lift, a rep or hold PB, or a run to aim for.', style: t.bodyMedium?.copyWith(color: s.inkSoft))
            else
              for (final (i, row) in rows.indexed) ...[
                if (i > 0) const SizedBox(height: 14),
                _GoalRow(
                  goal: row.goal,
                  p: row.p,
                  unit: unit,
                  by: row.goal['by'] == 'trainer' ? 'Set by ${trainer ?? 'your trainer'}' : 'Set by you',
                  onTap: row.goal['by'] == 'client' ? () => showGoalSheet(context, goal: row.goal) : null,
                ),
              ],
          ],
        ),
      ),
    );
  }
}

class _GoalRow extends StatelessWidget {
  const _GoalRow({required this.goal, required this.p, required this.unit, required this.by, this.onTap});
  final JMap goal;
  final GoalProgress p;
  final String unit;
  final String by;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final (fill, ink, icon) = _look(jsString(goal['kind']), p.done);
    final best = goalBestText(goal, p, unit);
    final due = goal['due'];
    final status = [
      p.done ? 'Reached ${fmtDate(p.doneOn, true)}' : best ?? 'Nothing logged yet',
      if (!p.done && due is String && due.isNotEmpty) 'by ${fmtDate(due, true)}',
    ].join(' · ');
    final note = goal['note'];
    final pct = p.pct.clamp(0, 1).toDouble();
    final small = TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft, height: 1.3);

    final body = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 44,
          height: 44,
          decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(15), shadow: true),
          child: Icon(icon, color: ink, size: 22),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.baseline,
                textBaseline: TextBaseline.alphabetic,
                children: [
                  Expanded(
                    child: Text(
                      goalExName(goal),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontFamily: K.font, fontSize: 15, fontWeight: FontWeight.w500, color: s.ink),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    goalTargetText(goal, unit),
                    style: TextStyle(fontFamily: K.font, fontSize: 15, fontWeight: FontWeight.w700, color: s.ink),
                  ),
                ],
              ),
              const SizedBox(height: 7),
              Semantics(
                label: '${(pct * 100).round()}% of the way',
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(K.radiusPill),
                  child: Container(
                    height: 6,
                    color: s.slab3.withValues(alpha: 0.7),
                    alignment: Alignment.centerLeft,
                    child: FractionallySizedBox(
                      widthFactor: pct > 0 ? math.max(pct, 0.04) : 0,
                      heightFactor: 1,
                      child: Container(color: p.done ? K.rackMintInk : s.accent),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 6),
              Text(status, style: small),
              Text(by, style: small),
              if (note is String && note.trim().isNotEmpty) ...[
                const SizedBox(height: 3),
                Text(note, style: small.copyWith(color: s.ink, fontStyle: FontStyle.italic)),
              ],
            ],
          ),
        ),
        if (onTap != null) ...[
          const SizedBox(width: 4),
          Padding(padding: const EdgeInsets.only(top: 10), child: Icon(LucideIcons.chevronRight, color: s.inkSoft)),
        ],
      ],
    );
    if (onTap == null) return KeyedSubtree(key: ValueKey('goal-${goal['id']}'), child: body);
    return InkWell(
      key: ValueKey('goal-${goal['id']}'),
      borderRadius: BorderRadius.circular(16),
      onTap: onTap,
      child: body,
    );
  }
}

/* ------------------------------------------------------------------ the editor */

/// The goal editor: a new goal, or [goal] (one of the client's own) to change or delete.
Future<void> showGoalSheet(BuildContext context, {JMap? goal}) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  backgroundColor: Colors.transparent,
  builder: (ctx) => _GoalSheet(goal: goal),
);

String _plain(num? n) => n == null ? '' : fmtNum(n).replaceAll(',', '');

String _clock(num sec) {
  final s = sec.round();
  return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
}

class _GoalSheet extends StatefulWidget {
  const _GoalSheet({this.goal});
  final JMap? goal;

  @override
  State<_GoalSheet> createState() => _GoalSheetState();
}

class _GoalSheetState extends State<_GoalSheet> {
  late final AppStore _store = context.read<AppStore>();
  late final String _unit = _store.S['unit'] == 'lb' ? 'lb' : 'kg';
  late String _kind;
  String? _ex;
  String? _exName;
  String? _due;
  String? _error;
  bool _busy = false;

  late final TextEditingController _weight, _liftReps, _reps, _hold, _km, _time, _note;

  @override
  void initState() {
    super.initState();
    final g = widget.goal;
    _kind = GOAL_KINDS.contains(g?['kind']) ? g!['kind'] as String : 'lift';
    _ex = g?['ex'] is String ? g!['ex'] as String : null;
    _exName = g?['exName'] is String ? g!['exName'] as String : null;
    _due = g?['due'] is String && (g!['due'] as String).isNotEmpty ? g['due'] as String : null;
    final r = g?['r'];
    // A goal set in the other unit is shown, and saved again, in this one.
    _weight = TextEditingController(text: _kind == 'lift' && toNum(g?['w']) > 0 ? _plain(goalTarget(g, _unit)) : '');
    _liftReps = TextEditingController(text: _kind == 'lift' && r is num ? _plain(r) : '1');
    _reps = TextEditingController(text: _kind == 'reps' && r is num ? _plain(r) : '');
    _hold = TextEditingController(text: _kind == 'hold' && toNum(g?['sec']) > 0 ? _clock(toNum(g?['sec'])) : '');
    _km = TextEditingController(text: _kind == 'cardio' && toNum(g?['km']) > 0 ? _plain(toNum(g?['km'])) : '');
    _time = TextEditingController(text: _kind == 'cardio' && toNum(g?['min']) > 0 ? _clock(toNum(g?['min']) * 60) : '');
    _note = TextEditingController(text: g?['note'] is String ? g!['note'] as String : '');
  }

  @override
  void dispose() {
    for (final c in [_weight, _liftReps, _reps, _hold, _km, _time, _note]) {
      c.dispose();
    }
    super.dispose();
  }

  static num? _numOf(TextEditingController c) {
    final v = num.tryParse(c.text.trim().replaceAll(',', '.'));
    return v != null && v.isFinite ? v : null;
  }

  void _clear() {
    if (_error != null) setState(() => _error = null);
  }

  Future<void> _pick() async {
    final ex = await showExercisePicker(context, title: 'Goal exercise', current: _ex, custom: asList(_store.S['customEx']));
    if (ex == null || !mounted) return;
    setState(() {
      _error = null;
      if (_ex == null) _kind = goalKindFor(ex);
      _ex = jsString(ex['id']);
      _exName = exerciseNameText(ex);
    });
  }

  Future<void> _pickDue() async {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final cur = DateTime.tryParse(_due ?? '');
    final picked = await showDatePicker(
      context: context,
      initialDate: cur != null && !cur.isBefore(today) ? cur : today,
      firstDate: today,
      lastDate: DateTime(now.year + 5, 12, 31),
      initialEntryMode: DatePickerEntryMode.calendarOnly,
      helpText: 'Goal date',
    );
    if (picked != null && mounted) setState(() => _due = isoOf(picked));
  }

  /// The goal to send, or null (with [_error] set) when something is missing.
  JMap? _build() {
    JMap? fail(String m) {
      setState(() => _error = m);
      return null;
    }

    if (_ex == null) return fail('Pick an exercise first');
    final note = _note.text.trim();
    final out = <String, dynamic>{
      'id': ?widget.goal?['id'],
      'kind': _kind,
      'ex': _ex,
      'exName': ?_exName,
      'due': ?_due,
      if (note.isNotEmpty) 'note': note,
    };
    switch (_kind) {
      case 'lift':
        final w = _numOf(_weight);
        if (w == null || w <= 0) return fail('Give the weight to lift');
        final r = _numOf(_liftReps);
        out.addAll({'w': w, 'r': r != null && r > 0 ? r.round() : 1, 'unit': _unit});
      case 'reps':
        final r = _numOf(_reps);
        if (r == null || r <= 0) return fail('Give the number of reps');
        out['r'] = r.round();
      case 'hold':
        final sec = parseHold(_hold.text);
        if (sec == null || sec <= 0) return fail('Give the time as m:ss');
        out['sec'] = sec;
      case 'cardio':
        final km = _numOf(_km);
        if (km == null || km <= 0) return fail('Give the distance');
        out['km'] = km;
        if (_time.text.trim().isNotEmpty) {
          final min = parseMinutes(_time.text);
          if (min == null) return fail('Give the time as mm:ss');
          out['min'] = min;
        }
    }
    return out;
  }

  Future<void> _save() async {
    if (_busy) return;
    final goal = _build();
    if (goal == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _store.saveGoal(goal);
      if (!mounted) return;
      final messenger = ScaffoldMessenger.maybeOf(context);
      Navigator.pop(context);
      messenger?.showSnackBar(SnackBar(content: Text(widget.goal == null ? 'Goal added' : 'Goal saved'), duration: const Duration(seconds: 3)));
    } catch (e) {
      if (mounted) setState(() => _error = _friendly(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final goal = widget.goal!;
    final ok = await showKConfirm(
      context,
      title: 'Delete this goal?',
      message: '${goalExName(goal)} · ${goalTargetText(goal, _unit)}',
      confirmText: 'Delete',
      danger: true,
    );
    if (!ok || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _store.deleteGoal(jsString(goal['id']));
      if (!mounted) return;
      final messenger = ScaffoldMessenger.maybeOf(context);
      Navigator.pop(context);
      messenger?.showSnackBar(const SnackBar(content: Text('Goal deleted'), duration: Duration(seconds: 3)));
    } catch (e) {
      if (mounted) setState(() => _error = _friendly(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _field(String key, TextEditingController c, String label, {String? hint, bool decimal = true, bool clock = false}) => TextField(
    key: ValueKey(key),
    controller: c,
    keyboardType: clock ? TextInputType.datetime : TextInputType.numberWithOptions(decimal: decimal),
    inputFormatters: [FilteringTextInputFormatter.allow(RegExp(clock ? r'[0-9:.]' : decimal ? r'[0-9.,]' : r'[0-9]'))],
    textInputAction: TextInputAction.next,
    decoration: InputDecoration(labelText: label, hintText: hint),
    onChanged: (_) => _clear(),
  );

  Widget _x(String text) {
    final s = surfacesOf(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 10),
      child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 15, color: s.inkSoft)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final editing = widget.goal != null;
    final exLabel = _ex == null ? null : goalExName({'ex': _ex, 'exName': _exName});
    final hint = switch (_kind) {
      'reps' => 'Reached the first time one working set has this many reps.',
      'hold' => 'Reached the first time one timed set lasts this long.',
      'cardio' => 'Reached the first time one session covers the distance, inside the time if you give one.',
      _ => 'Reached the first time a working set hits this weight for at least these reps.',
    };
    final fields = switch (_kind) {
      'reps' => [Expanded(child: _field('goal-reps', _reps, 'Reps in one set', decimal: false))],
      'hold' => [Expanded(child: _field('goal-hold', _hold, 'Time (m:ss)', hint: '3:00', clock: true))],
      'cardio' => [
        Expanded(child: _field('goal-km', _km, 'Distance (km)')),
        _x('in'),
        Expanded(child: _field('goal-time', _time, 'Time (optional)', hint: '25:00', clock: true)),
      ],
      _ => [
        Expanded(child: _field('goal-weight', _weight, 'Weight ($_unit)')),
        _x('×'),
        Expanded(child: _field('goal-lift-reps', _liftReps, 'Reps', decimal: false)),
      ],
    };

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: KGlassSheet(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
        padding: const EdgeInsets.fromLTRB(22, 12, 22, 18),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const KSheetGrab(),
              const SizedBox(height: 18),
              Text(editing ? 'Edit goal' : 'New goal', style: t.titleLarge?.copyWith(fontSize: 21, color: s.ink)),
              const SizedBox(height: 16),
              KGlass(
                key: const ValueKey('goal-exercise'),
                radius: 16,
                shadow: false,
                onTap: _pick,
                padding: const EdgeInsets.fromLTRB(16, 14, 10, 14),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        exLabel ?? 'Pick an exercise',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontFamily: K.font, fontSize: 15.5, fontWeight: FontWeight.w500, color: exLabel == null ? s.inkSoft : s.ink),
                      ),
                    ),
                    Icon(LucideIcons.chevronRight, color: s.inkSoft),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              KSegmented<String>(
                key: const ValueKey('goal-kind'),
                options: _kinds,
                value: _kind,
                onChanged: (k) => setState(() {
                  _kind = k;
                  _error = null;
                }),
              ),
              const SizedBox(height: 14),
              Row(crossAxisAlignment: CrossAxisAlignment.center, children: fields),
              const SizedBox(height: 8),
              Text(hint, style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft, height: 1.35)),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(child: Text('Aim to reach it by', style: TextStyle(fontFamily: K.font, fontSize: 14.5, color: s.ink))),
                  if (_due == null)
                    KTintedButton(
                      key: const ValueKey('goal-add-date'),
                      label: 'Add a date',
                      icon: LucideIcons.calendar,
                      small: true,
                      onPressed: () => setState(() => _due = isoOf(DateTime.now().add(const Duration(days: 56)))),
                    )
                  else ...[
                    KActionChip(fmtDate(_due, true, true), onTap: _pickDue),
                    IconButton(
                      key: const ValueKey('goal-clear-date'),
                      tooltip: 'No date',
                      icon: Icon(LucideIcons.x, color: s.inkSoft, size: 20),
                      onPressed: () => setState(() => _due = null),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                key: const ValueKey('goal-note'),
                controller: _note,
                maxLength: 200,
                textCapitalization: TextCapitalization.sentences,
                decoration: const InputDecoration(hintText: 'Note (optional)', counterText: ''),
              ),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(
                  _error!,
                  key: const ValueKey('goal-error'),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Theme.of(context).colorScheme.error, fontFamily: K.font),
                ),
              ],
              const SizedBox(height: 18),
              KPrimaryButton(
                key: const ValueKey('save-goal'),
                label: editing ? 'Save goal' : 'Add goal',
                loading: _busy,
                onPressed: _busy ? null : _save,
              ),
              if (editing) ...[
                const SizedBox(height: 8),
                KTintedButton(
                  key: const ValueKey('delete-goal'),
                  label: 'Delete goal',
                  danger: true,
                  expand: true,
                  onPressed: _busy ? null : _delete,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
