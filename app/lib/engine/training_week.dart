// The training week a coach's assignment sets (api/training.js normalizeSchedule). An assignment
// may carry `schedule`:
//  - `{mode: 'days', week: {'0'..'6': [routineId]}}` — the trainer pinned the program's days to
//    weekdays (getDay() numbering, 0 = Sunday); the same week rides in `bundle.week`. Adding the
//    assignment replaces the client's week with it (plan-share mergePlan, schedule: true).
//  - `{mode: 'perWeek', days: N}` — a target: the client picks N weekdays, and the program's days
//    go onto them in order, Monday first, starting over when the program has fewer days than
//    were picked ([weekForDays]).
// No schedule leaves the client's week as it is.

import 'js.dart';

/// The weekdays (getDay() numbers) in the order a week is read: Monday first.
const List<int> mondayFirst = [1, 2, 3, 4, 5, 6, 0];

/// Short weekday names by getDay() number.
const List<String> weekdayShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/// The assignment's schedule, checked: `{mode: 'days', week}` with at least one day (keys '0'..'6',
/// non-empty lists of routine ids), `{mode: 'perWeek', days: 1..7}`, or null.
JMap? assignmentSchedule(dynamic assignment) {
  final s = at(assignment, 'schedule');
  if (s is! Map) return null;
  if (s['mode'] == 'perWeek') {
    final n = s['days'];
    final days = n is num && n.isFinite ? n.round() : int.tryParse('$n');
    if (days == null || days < 1 || days > 7) return null;
    return {'mode': 'perWeek', 'days': days};
  }
  if (s['mode'] == 'days') {
    final week = cleanWeek(s['week']);
    return week.isEmpty ? null : {'mode': 'days', 'week': week};
  }
  return null;
}

/// A week map with only weekday keys '0'..'6' holding non-empty lists of ids (a single id is
/// read as a list of one).
Map<String, List<String>> cleanWeek(dynamic week) {
  final out = <String, List<String>>{};
  if (week is! Map) return out;
  for (final d in mondayFirst) {
    final v = week.containsKey('$d') ? week['$d'] : week[d];
    final ids = [
      for (final id in v is List ? v : [v])
        if (truthy(id)) jsString(id),
    ];
    if (ids.isNotEmpty) out['$d'] = ids;
  }
  return out;
}

/// The bundle with an id on every routine (`day1`, `day2`, … where one was missing), so a week
/// can point at them. A copy; the bundle given is not changed.
JMap withRoutineIds(JMap bundle) {
  final out = Map<String, dynamic>.of(bundle);
  final routines = asList(bundle['routines']);
  final taken = <String>{for (final r in routines) if (truthy(at(r, 'id'))) jsString(at(r, 'id'))};
  var n = 0;
  out['routines'] = [
    for (final r in routines)
      if (r is Map && !truthy(r['id']))
        () {
          String id;
          do {
            id = 'day${++n}';
          } while (taken.contains(id));
          taken.add(id);
          return <String, dynamic>{...asMap(r), 'id': id};
        }()
      else
        r,
  ];
  return out;
}

/// The program's days, in order: the ids of the bundle's routines that hold an exercise list.
List<String> programDays(dynamic bundle) => [
  for (final r in asList(at(bundle, 'routines')))
    if (at(r, 'ex') is List && truthy(at(r, 'id'))) jsString(at(r, 'id')),
];

/// A `perWeek` week: [days] (routine ids, in program order) go onto [weekdays] (getDay()
/// numbers) in order, Monday first, starting over at the first day when the program is shorter
/// than the week. Days left over when fewer weekdays were picked go unscheduled.
Map<String, List<String>> weekForDays(List<String> days, Iterable<int> weekdays) {
  final picked = {for (final d in weekdays) if (d >= 0 && d <= 6) d};
  final out = <String, List<String>>{};
  if (days.isEmpty) return out;
  var i = 0;
  for (final d in mondayFirst) {
    if (!picked.contains(d)) continue;
    out['$d'] = [days[i % days.length]];
    i++;
  }
  return out;
}

/// What the assignment card says about the week: "3 days a week", or the pinned days, "Mon · Thu".
String? scheduleSummary(JMap? schedule) {
  if (schedule == null) return null;
  if (schedule['mode'] == 'perWeek') {
    final n = schedule['days'] as int;
    return '$n ${n == 1 ? 'day' : 'days'} a week';
  }
  final week = cleanWeek(schedule['week']);
  if (week.isEmpty) return null;
  return [for (final d in mondayFirst) if (week.containsKey('$d')) weekdayShort[d]].join(' · ');
}
