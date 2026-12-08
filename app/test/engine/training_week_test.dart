import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/training_week.dart';

void main() {
  group('assignmentSchedule', () {
    test('perWeek: 1..7 days, rounded; anything else is none', () {
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek', 'days': 3}}), {'mode': 'perWeek', 'days': 3});
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek', 'days': 2.6}}), {'mode': 'perWeek', 'days': 3});
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek', 'days': '4'}}), {'mode': 'perWeek', 'days': 4});
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek', 'days': 0}}), isNull);
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek', 'days': 8}}), isNull);
      expect(assignmentSchedule({'schedule': {'mode': 'perWeek'}}), isNull);
    });

    test('days: the pinned week, weekday keys only, empty days dropped', () {
      expect(
        assignmentSchedule({
          'schedule': {
            'mode': 'days',
            'week': {'1': ['a'], '4': 'b', '3': [], '9': ['x'], '0': ['c', 'd']},
          },
        }),
        {
          'mode': 'days',
          'week': {'1': ['a'], '4': ['b'], '0': ['c', 'd']},
        },
      );
      expect(assignmentSchedule({'schedule': {'mode': 'days', 'week': {}}}), isNull);
    });

    test('no schedule, or an unknown mode, is none', () {
      expect(assignmentSchedule({}), isNull);
      expect(assignmentSchedule({'schedule': null}), isNull);
      expect(assignmentSchedule({'schedule': {'mode': 'monthly'}}), isNull);
      expect(assignmentSchedule(null), isNull);
    });
  });

  group('weekForDays', () {
    test('a 3-day program on Mon, Wed, Fri', () {
      expect(weekForDays(['A', 'B', 'C'], [1, 3, 5]), {
        '1': ['A'],
        '3': ['B'],
        '5': ['C'],
      });
    });

    test('the picks are read Monday first, whatever order they were tapped in; Sunday is last', () {
      expect(weekForDays(['A', 'B', 'C'], [0, 5, 2]), {
        '2': ['A'],
        '5': ['B'],
        '0': ['C'],
      });
    });

    test('a shorter program starts over (A B A B)', () {
      expect(weekForDays(['A', 'B'], [1, 2, 4, 5]), {
        '1': ['A'],
        '2': ['B'],
        '4': ['A'],
        '5': ['B'],
      });
    });

    test('a longer program: the days past the picks go unscheduled', () {
      expect(weekForDays(['A', 'B', 'C', 'D'], [2, 6]), {
        '2': ['A'],
        '6': ['B'],
      });
    });

    test('no days, no picks, out-of-range picks', () {
      expect(weekForDays([], [1, 2]), isEmpty);
      expect(weekForDays(['A'], []), isEmpty);
      expect(weekForDays(['A'], [7, -1, 3, 3]), {
        '3': ['A'],
      });
    });
  });

  test('withRoutineIds names the routines without an id, and leaves the bundle alone', () {
    final bundle = {
      'opengym_plan': 1,
      'routines': [
        {'name': 'Legs', 'ex': []},
        {'id': 'day2', 'name': 'Push', 'ex': []},
        {'name': 'Pull', 'ex': []},
      ],
    };
    final out = withRoutineIds(bundle);
    expect([for (final r in out['routines'] as List) r['id']], ['day1', 'day2', 'day3']);
    expect((bundle['routines'] as List)[0], isNot(contains('id')));
    expect(out['opengym_plan'], 1);
  });

  test('programDays: the routines with an exercise list, in order', () {
    expect(
      programDays({
        'routines': [
          {'id': 'a', 'ex': []},
          {'id': 'b'},
          {'id': 'c', 'ex': [{}]},
        ],
      }),
      ['a', 'c'],
    );
  });

  test('scheduleSummary', () {
    expect(scheduleSummary({'mode': 'perWeek', 'days': 3}), '3 days a week');
    expect(scheduleSummary({'mode': 'perWeek', 'days': 1}), '1 day a week');
    expect(
      scheduleSummary({
        'mode': 'days',
        'week': {'4': ['b'], '1': ['a'], '0': ['c']},
      }),
      'Mon · Thu · Sun',
    );
    expect(scheduleSummary(null), isNull);
  });
}
