// Klora: PB goals, a port of frontend/src/lib/goals.js. A goal is one target on one exercise, set
// by the trainer or the client and kept in their coaching record on the server (api/training.js);
// how far along it is comes from the workouts they logged, read here, so the trainer's page and
// the client's own see the same.
//   lift   { w, r, unit }  heaviest set of at least r reps        "Bench press 100 kg × 1"
//   reps   { r }           most reps in one set                   "Pull-up 15 reps"
//   hold   { sec }         longest timed set                      "Plank 3:00"
//   cardio { km, min? }    one go of at least km; with min, at a pace that covers km in min
// Warm-up sets never count (metricRowsForEntry leaves them out), and a per-side set counts each
// side it finished. Pure: no store, no clock.
// ignore_for_file: constant_identifier_names

import 'dart:math' as math;

import 'exercises.dart';
import 'format.dart';
import 'history.dart';
import 'js.dart';
import 'units.dart';
import 'workout_model.dart';

const List<String> GOAL_KINDS = ['lift', 'reps', 'hold', 'cardio'];
const Map<String, String> _MODE = {'lift': 'reps', 'reps': 'reps', 'hold': 'time', 'cardio': 'cardio'};

num _num(dynamic v) {
  final n = v is num ? v : (v is String ? num.tryParse(v.trim()) : null);
  return n != null && n.isFinite ? n : 0;
}

// The completed rows of one set: a per-side set gives each side it finished.
List<dynamic> _doneParts(dynamic s) =>
    isSideSet(s) ? [s['sides']['L'], s['sides']['R']].where((x) => at(x, 'done') == true).toList() : [s];

num _km(dynamic s) => _num(at(s, 'min')) * _num(at(s, 'speed')) / 60;

class _Sample {
  _Sample(this.d, this.v, [this.any = 0]);
  final String d;
  final num? v;
  final num any;
}

/// A stable sort (JS's Array.prototype.sort is stable; Dart's List.sort is not).
List<T> _stableSorted<T>(List<T> list, int Function(T a, T b) cmp) {
  final idx = [for (var i = 0; i < list.length; i++) (i, list[i])];
  idx.sort((a, b) {
    final c = cmp(a.$2, b.$2);
    return c != 0 ? c : a.$1 - b.$1;
  });
  return [for (final x in idx) x.$2];
}

/// Each logged set on the goal's exercise: the number the goal measures, or null when the set
/// does not qualify (a lift short of its reps, a run short of the distance).
List<_Sample> _samples(dynamic goal, dynamic workouts) {
  final kind = at(goal, 'kind');
  final out = <_Sample>[];
  for (final w in workouts is List ? workouts : const []) {
    final d = jsString(at(w, 'd'));
    for (final entry in asList(at(w, 'entries'))) {
      if (at(entry, 'id') != at(goal, 'ex')) continue;
      for (final s in metricRowsForEntry(entry, _MODE[kind] ?? 'cardio')) {
        for (final p in _doneParts(s)) {
          if (kind == 'lift') {
            final minR = truthy(at(goal, 'r')) ? _num(at(goal, 'r')) : 1;
            out.add(_Sample(d, _num(at(p, 'r')) >= minR ? _num(at(p, 'w')) : null, _num(at(p, 'w'))));
          } else if (kind == 'reps') {
            out.add(_Sample(d, _num(at(p, 'r'))));
          } else if (kind == 'hold') {
            out.add(_Sample(d, _num(at(p, 'sec'))));
          } else {
            final goalKm = at(goal, 'km');
            final ok = goalKm is num && _km(p) >= goalKm - 0.005;
            out.add(_Sample(d, ok ? _num(at(p, 'speed')) : null, _km(p)));
          }
        }
      }
    }
  }
  return _stableSorted(out, (a, b) => a.d.compareTo(b.d));
}

/// The goal's target in the measure the samples read: kg/lb in the profile's unit, reps,
/// seconds, or for a timed run the speed (km/h) that covers the distance in time; a
/// distance-only run has no speed to beat.
num goalTarget(dynamic goal, String unit) {
  final kind = at(goal, 'kind');
  if (kind == 'lift') return _num(convertWeight(at(goal, 'w'), or(at(goal, 'unit'), unit), unit));
  if (kind == 'reps') return _num(at(goal, 'r'));
  if (kind == 'hold') return _num(at(goal, 'sec'));
  return truthy(at(goal, 'min')) ? _num(at(goal, 'km')) / (_num(at(goal, 'min')) / 60) : 0;
}

/// How far along a goal is. [best] is in the target's measure (null with nothing that qualifies
/// yet). For a run it is the best speed over the full distance, and [longest] the longest run in
/// km, which is what a distance-only goal (or a timed one not yet run in full) is measured by.
class GoalProgress {
  const GoalProgress({required this.best, required this.pct, required this.done, required this.doneOn, required this.sessions, this.longest});
  final num? best;

  /// 0..1.
  final num pct;
  final bool done;

  /// 'YYYY-MM-DD', the day it was first reached.
  final String? doneOn;
  final int sessions;

  /// Cardio goals only.
  final num? longest;

  JMap toJson() => {
    'best': best,
    'pct': pct,
    'done': done,
    'doneOn': doneOn,
    'sessions': sessions,
    if (longest != null) 'longest': longest,
  };
}

GoalProgress goalProgress(dynamic goal, dynamic workouts, [String unit = 'kg']) {
  final all = _samples(goal, workouts);
  final target = goalTarget(goal, unit);
  final qualified = all.where((x) => x.v != null && x.v! > 0).toList();
  final num? best = qualified.isEmpty ? null : qualified.map((x) => x.v!).reduce(math.max);
  final sessions = all.map((x) => x.d).toSet().length;
  if (at(goal, 'kind') == 'cardio') {
    final num longest = all.isEmpty ? 0 : all.map((x) => x.any).reduce(math.max);
    final byDistance = math.min<num>(1, longest / _num(at(goal, 'km')));
    if (!truthy(at(goal, 'min'))) {
      final hit = all.where((x) => x.v != null).firstOrNull;
      return GoalProgress(best: null, longest: longest, pct: byDistance, done: hit != null, doneOn: hit?.d, sessions: sessions);
    }
    final hit = qualified.where((x) => x.v! >= target - 1e-9).firstOrNull;
    // Not yet run in full: half the bar is the distance, the rest waits on the pace.
    final pct = best == null ? byDistance / 2 : math.min<num>(1, best / target);
    return GoalProgress(best: best, longest: longest, pct: pct, done: hit != null, doneOn: hit?.d, sessions: sessions);
  }
  final hit = qualified.where((x) => x.v! >= target - 1e-9).firstOrNull;
  // A lift not yet done for the reps still shows the heaviest weight moved at all, at most 90%.
  num pct = best == null ? 0 : math.min<num>(1, best / target);
  if (at(goal, 'kind') == 'lift' && best == null && all.isNotEmpty) {
    pct = math.min<num>(0.9, all.map((x) => x.any).reduce(math.max) / target);
  }
  return GoalProgress(best: best, pct: pct, done: hit != null, doneOn: hit?.d, sessions: sessions);
}

String _mmss(num sec) {
  final s = mathRound(sec).toInt(), m = s ~/ 60, r = s % 60;
  return '$m:${r.toString().padLeft(2, '0')}';
}

String _minutes(num min) => _mmss(min * 60);

/// "100 kg × 3", "15 reps", "3:00", "5 km in 25:00" — the target, in the profile's unit.
String goalTargetText(dynamic goal, [String unit = 'kg']) {
  final kind = at(goal, 'kind');
  final r = at(goal, 'r');
  if (kind == 'lift') return '${fmtNum(goalTarget(goal, unit))} $unit${r is num && r > 1 ? ' × ${jsString(r)}' : ''}';
  if (kind == 'reps') return '${jsString(r)} reps';
  if (kind == 'hold') return _mmss(_num(at(goal, 'sec')));
  final min = at(goal, 'min');
  return '${fmtNum(at(goal, 'km'))} km${truthy(min) ? ' in ${_minutes(_num(min))}' : ''}';
}

/// The best so far in words ("Best 72.5 kg × 3", "Longest 4.8 km so far"), or null with nothing
/// logged that counts.
String? goalBestText(dynamic goal, GoalProgress p, [String unit = 'kg']) {
  final kind = at(goal, 'kind');
  if (kind == 'cardio') {
    if (p.best != null) return 'Best ${fmtNum(at(goal, 'km'))} km in ${_minutes(_num(at(goal, 'km')) / p.best! * 60)}';
    final l = p.longest;
    return l != null && l > 0 ? 'Longest ${fmtNum(mathRound(l * 100) / 100)} km so far' : null;
  }
  final best = p.best;
  if (best == null) return null;
  final r = at(goal, 'r');
  if (kind == 'lift') return 'Best ${fmtNum(best)} $unit${r is num && r > 1 ? ' × ${jsString(r)}' : ''}';
  if (kind == 'reps') return 'Best ${fmtNum(best)} reps';
  return 'Best ${_mmss(best)}';
}

/// One goal with its progress, as [sortedGoals] lists them.
typedef GoalRow = ({JMap goal, GoalProgress p});

/// Open goals first (nearest due date, then closest to done), then the ones reached, newest
/// first. Each comes with its progress.
List<GoalRow> sortedGoals(dynamic goals, dynamic workouts, [String unit = 'kg']) {
  final rows = <GoalRow>[
    for (final g in goals is List ? goals : const [])
      if (g is Map) (goal: asMap(g), p: goalProgress(g, workouts, unit)),
  ];
  String due(GoalRow x) => truthy(x.goal['due']) ? jsString(x.goal['due']) : '9999';
  final open = _stableSorted(rows.where((x) => !x.p.done).toList(), (a, b) {
    final c = due(a).compareTo(due(b));
    return c != 0 ? c : (b.p.pct - a.p.pct).sign.toInt();
  });
  final done = _stableSorted(rows.where((x) => x.p.done).toList(), (a, b) => (b.p.doneOn ?? '').compareTo(a.p.doneOn ?? ''));
  return [...open, ...done];
}

final RegExp _clock = RegExp(r'^(\d+):([0-5]?\d)$');

/// "1:30" or "90" typed for a hold, as seconds; null when it is not a time.
int? parseHold(String? text) {
  final t = (text ?? '').trim();
  final m = _clock.firstMatch(t);
  if (m != null) return int.parse(m[1]!) * 60 + int.parse(m[2]!);
  return RegExp(r'^\d+$').hasMatch(t) ? int.parse(t) : null;
}

/// "25", "25:30" typed for a run's time, as minutes; null when it is not one.
num? parseMinutes(String? text) {
  final t = (text ?? '').trim();
  final m = _clock.firstMatch(t);
  if (m != null) return int.parse(m[1]!) + int.parse(m[2]!) / 60;
  if (!RegExp(r'^\d+(\.\d+)?$').hasMatch(t)) return null;
  final v = num.parse(t);
  return v > 0 ? v : null;
}

/// The goal's exercise name: the library's, else the name saved with it.
String goalExName(dynamic goal) {
  final ex = exById(at(goal, 'ex'));
  if (ex != null) return exerciseNameText(ex);
  final n = at(goal, 'exName');
  return n is String && n.trim().isNotEmpty ? n : 'Custom exercise';
}

/// What a freshly picked exercise is most likely measured by (Goals.jsx kindFor).
String goalKindFor(dynamic ex) {
  if (isCardio(ex)) return 'cardio';
  final id = at(ex, 'id');
  final mode = modeOf(defaultConfig(id));
  if (mode == 'cardio') return 'cardio';
  if (mode == 'time') return 'hold';
  return isBw({'id': id}) ? 'reps' : 'lift';
}
