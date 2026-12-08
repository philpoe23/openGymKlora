// Port of frontend/src/lib/warmup.js — Klora: a routine's warm-up is exercises like any other, at
// the top of its exercise list and flagged `wu: true` on the routine's exercise config. In a
// session they come first, and every set they build is a warm-up set (phase 'warmup',
// workout_model.dart), so they are logged and ticked like the rest but never count toward volume,
// records or progression: everything that reads a workout back already leaves warm-up rows out.
// Keep this in step with the JS source.

import 'js.dart';

/// Whether a routine exercise config (or a session entry) is part of the warm-up.
bool isWarmupExercise(dynamic cfg) => at(cfg, 'wu') == true;

/// The warm-up exercises first, then the rest, each group in its own order, in place. A superset
/// cannot straddle the two: a link between a warm-up exercise and a working one is cut. Returns
/// the list.
dynamic warmupFirst(dynamic ex) {
  if (ex is! List) return ex;
  final warm = ex.where(isWarmupExercise).toList();
  final work = ex.where((e) => !isWarmupExercise(e)).toList();
  final mixed = <dynamic>{
    for (final e in warm)
      if (truthy(at(e, 'sg')) && work.any((w) => at(w, 'sg') == at(e, 'sg'))) at(e, 'sg'),
  };
  ex.setAll(0, [...warm, ...work]);
  if (mixed.isNotEmpty) {
    for (final e in ex) {
      if (e is Map && mixed.contains(e['sg'])) {
        e.remove('sg');
        e.remove('sgName');
        e.remove('sgRest');
      }
    }
  }
  return ex;
}

/// The index a new warm-up exercise goes in at: right after the last one there is.
int warmupInsertAt(dynamic ex) => asList(ex).where(isWarmupExercise).length;

/// A config made a warm-up exercise: flagged, and without a warm-up ramp of its own (every set
/// of it is warm-up already).
JMap asWarmupConfig(dynamic cfg) => <String, dynamic>{
      for (final kv in asMap(cfg).entries)
        if (kv.key != 'warmupSets' && kv.key != 'warmupRestSec') kv.key: kv.value,
      'wu': true,
    };

/// A config taken back out of the warm-up.
JMap asWorkConfig(dynamic cfg) => <String, dynamic>{
      for (final kv in asMap(cfg).entries)
        if (kv.key != 'wu') kv.key: kv.value,
    };

/// Every set of a built warm-up entry marked as a warm-up set; anything else left as it is.
List<dynamic> warmupSetsOf(dynamic sets) =>
    <dynamic>[for (final s in asList(sets)) <String, dynamic>{...asMap(s), 'phase': 'warmup'}];

/// How many of a session's entries are warm-up, so the screen can label the block.
int warmupCount(dynamic entries) => asList(entries).where(isWarmupExercise).length;
