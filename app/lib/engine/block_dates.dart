// Port of frontend/src/lib/block-dates.js — Klora: when a block (blocks.dart) is on. Like its
// name, a block's run is kept on each of its days, so it syncs and travels with them:
//   blockDraft: true          still being built: none of its days is on the schedule yet
//   blockWeeks: 8             how long it lasts once it starts (1..BLOCK_WEEKS_MAX)
//   blockStart: 'YYYY-MM-DD'  the day it starts; it ends after blockWeeks weeks
// A block with none of them (one made before blocks had a length) is simply on, for good.
// Kept apart from blocks.dart so the schedule (history.dart effectiveRoutineIds) can read it.
// Pure: dates are passed in.
// ignore_for_file: constant_identifier_names

import 'js.dart';

const int BLOCK_WEEKS_MAX = 52;

final _day = RegExp(r'^\d{4}-\d{2}-\d{2}$');

String _pad2(int n) => n.toString().padLeft(2, '0');

DateTime _noon(String iso) {
  final p = iso.split('-').map(int.parse).toList();
  return DateTime(p[0], p[1], p[2], 12);
}

String _addDays(String iso, int n) {
  final d = _noon(iso);
  final r = DateTime(d.year, d.month, d.day + n, 12);
  return '${r.year}-${_pad2(r.month)}-${_pad2(r.day)}';
}

int _daysBetween(String a, String b) {
  final x = _noon(a), y = _noon(b);
  return DateTime.utc(y.year, y.month, y.day).difference(DateTime.utc(x.year, x.month, x.day)).inDays;
}

/// A length in weeks as kept: a whole number 1..52, or null for none.
int? cleanWeeks(dynamic v) {
  final n = mathRound(toNum(v));
  if (!n.isFinite || n < 1) return null;
  return n > BLOCK_WEEKS_MAX ? BLOCK_WEEKS_MAX : n.toInt();
}

/// A block's run, read off any one of its days.
typedef BlockRun = ({bool draft, int? weeks, String? start});

/// A block's run, read off any one of its days.
BlockRun blockRun(dynamic day) {
  final s = at(day, 'blockStart');
  return (
    draft: at(day, 'blockDraft') == true,
    weeks: cleanWeeks(at(day, 'blockWeeks')),
    start: s is String && _day.hasMatch(s) ? s : null,
  );
}

/// The last day of a run (inclusive), or null when it has no end.
String? blockLastDay(BlockRun run) =>
    run.start != null && run.weeks != null ? _addDays(run.start!, run.weeks! * 7 - 1) : null;

/// Where a block stands on a date: `state` is 'draft' | 'upcoming' | 'live' | 'finished';
/// `week` is the week of the block the date falls in (1-based) while it runs, else null.
class BlockState {
  const BlockState(this.state, {this.week, this.weeks, this.start, this.last});
  final String state;
  final int? week;
  final int? weeks;
  final String? start;
  final String? last;
}

/// Where a block (any one of its days) stands on [iso].
BlockState blockState(dynamic day, String iso) {
  final run = blockRun(day);
  final last = blockLastDay(run);
  BlockState make(String state, [int? week]) =>
      BlockState(state, week: week, weeks: run.weeks, start: run.start, last: last);
  if (run.draft) return make('draft');
  if (run.start != null && iso.compareTo(run.start!) < 0) return make('upcoming');
  if (last != null && iso.compareTo(last) > 0) return make('finished');
  final week = run.start != null && _day.hasMatch(iso) ? (_daysBetween(run.start!, iso) / 7).floor() + 1 : null;
  return make('live', week);
}

/// Whether a routine counts on the schedule on [iso]: always, for a day in no block; for a
/// block's day, only while the block runs (not a draft, started, not over).
bool routineOnSchedule(dynamic routine, String iso) {
  if (!truthy(at(routine, 'blockId'))) return true;
  return blockState(routine, iso).state == 'live';
}

/// A day's run fields, checked, to copy onto another routine (a plan file, a merge).
Map<String, dynamic> runFields(dynamic day) {
  final run = blockRun(day);
  return <String, dynamic>{
    if (run.draft) 'blockDraft': true,
    if (run.weeks != null) 'blockWeeks': run.weeks,
    if (run.start != null) 'blockStart': run.start,
  };
}
