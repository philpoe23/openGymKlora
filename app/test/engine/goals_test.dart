// Port of frontend/src/lib/goals.test.js.
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/goals.dart';

import '_exdb.dart';
import '_helpers.dart';

Map<String, dynamic> set(num w, num r, [Map<String, dynamic> extra = const {}]) => {'w': w, 'r': r, 'done': true, ...extra};
Map<String, dynamic> wk(String d, String id, List<dynamic> sets, [Map<String, dynamic>? target]) => {
  'd': d,
  'entries': [
    {'id': id, 'sets': sets, 'target': ?target},
  ],
};

void main() {
  setUpAll(loadTestExerciseDb);

  group('a lift goal', () {
    const goal = {'kind': 'lift', 'ex': 'bench', 'w': 100, 'r': 3, 'unit': 'kg'};
    test('counts the heaviest set of at least its reps, and when it was first done', () {
      final ws = [
        wk('2026-11-01', 'bench', [set(90, 3), set(95, 2)]),
        wk('2026-11-08', 'bench', [set(100, 3)]),
        wk('2026-11-15', 'bench', [set(102.5, 3)]),
      ];
      final p = goalProgress(goal, ws, 'kg');
      expect(p.toJson(), matchObj({'best': 102.5, 'pct': 1, 'done': true, 'doneOn': '2026-11-08', 'sessions': 3}));
    });
    test('leaves out warm-up sets, sets not finished and other exercises', () {
      final ws = [
        wk('2026-11-01', 'bench', [
          set(120, 5, {'phase': 'warmup'}),
          {'w': 120, 'r': 5},
          set(80, 5),
        ]),
        wk('2026-11-02', 'squat', [set(140, 5)]),
      ];
      expect(goalProgress(goal, ws, 'kg').toJson(), matchObj({'best': 80, 'done': false, 'pct': 0.8}));
    });
    test('with no set of enough reps yet, shows the heaviest weight moved, under 90%', () {
      final p = goalProgress(goal, [
        wk('2026-11-01', 'bench', [set(99, 1)]),
      ], 'kg');
      expect(p.best, isNull);
      expect(p.pct, 0.9);
    });
    test('reads a goal set in kg against a profile in lb', () {
      expect(goalTarget({'kind': 'lift', 'w': 100, 'unit': 'kg'}, 'lb'), 220.5);
      expect(goalTargetText({'kind': 'lift', 'w': 100, 'r': 1, 'unit': 'kg'}, 'lb'), '220.5 lb');
    });
    test('counts each side of a per-side set it finished', () {
      final s = {
        'sides': {
          'L': {'w': 30, 'r': 3, 'done': true},
          'R': {'w': 32, 'r': 3, 'done': false},
        },
        'w': 30,
        'r': 3,
        'done': true,
      };
      expect(
        goalProgress({'kind': 'lift', 'ex': 'row', 'w': 30, 'r': 3, 'unit': 'kg'}, [
          wk('2026-11-01', 'row', [s]),
        ], 'kg').best,
        30,
      );
    });
    test('has nothing to show before any session', () {
      expect(goalProgress(goal, [], 'kg').toJson(), jeq({'best': null, 'pct': 0, 'done': false, 'doneOn': null, 'sessions': 0}));
      expect(goalBestText(goal, goalProgress(goal, [], 'kg'), 'kg'), isNull);
    });
  });

  group('reps and hold goals', () {
    test('most reps in one set', () {
      final p = goalProgress({'kind': 'reps', 'ex': 'pullup', 'r': 15}, [
        wk('2026-11-01', 'pullup', [
          {'r': 9, 'done': true},
          {'r': 12, 'done': true},
        ]),
      ]);
      expect(p.toJson(), matchObj({'best': 12, 'pct': 0.8, 'done': false}));
      expect(goalBestText({'kind': 'reps', 'r': 15}, p), 'Best 12 reps');
    });
    test('longest timed set', () {
      const g = {'kind': 'hold', 'ex': 'plank', 'sec': 180};
      final p = goalProgress(g, [
        wk('2026-11-01', 'plank', [
          {'sec': 90, 'done': true},
          {'sec': 185, 'done': true},
        ], {'mode': 'time'}),
      ]);
      expect(p.toJson(), matchObj({'best': 185, 'done': true, 'doneOn': '2026-11-01'}));
      expect(goalTargetText(g), '3:00');
      expect(goalBestText(g, p), 'Best 3:05');
    });
  });

  group('a cardio goal', () {
    Map<String, dynamic> run(String d, num min, num speed) => wk(d, 'run', [
      {'min': min, 'speed': speed, 'done': true},
    ], {'mode': 'cardio'});
    test('distance only: the longest run', () {
      const g = {'kind': 'cardio', 'ex': 'run', 'km': 5};
      expect(goalProgress(g, [run('2026-11-01', 20, 9)]).toJson(), matchObj({'pct': 0.6, 'done': false, 'longest': 3}));
      expect(
        goalProgress(g, [run('2026-11-01', 20, 9), run('2026-11-05', 30, 10)]).toJson(),
        matchObj({'pct': 1, 'done': true, 'doneOn': '2026-11-05'}),
      );
    });
    test('distance in a time: the best pace over the full distance', () {
      const g = {'kind': 'cardio', 'ex': 'run', 'km': 5, 'min': 25}; // 12 km/h
      final short = goalProgress(g, [run('2026-11-01', 15, 10)]); // 2.5 km
      expect(short.toJson(), matchObj({'best': null, 'pct': 0.25, 'done': false}));
      expect(goalBestText(g, short), 'Longest 2.5 km so far');
      final slow = goalProgress(g, [run('2026-11-01', 30, 10)]); // 5 km at 10 km/h: 30:00
      expect(slow.pct, closeTo(10 / 12, 1e-9));
      expect(goalBestText(g, slow), 'Best 5 km in 30:00');
      expect(
        goalProgress(g, [run('2026-11-01', 30, 10), run('2026-11-09', 25, 12)]).toJson(),
        matchObj({'done': true, 'doneOn': '2026-11-09'}),
      );
      expect(goalTargetText(g), '5 km in 25:00');
    });
  });

  group('listing goals', () {
    test('open ones first by due date then closest to done, then the ones reached, newest first', () {
      final ws = [
        wk('2026-11-01', 'a', [
          {'r': 10, 'done': true},
        ]),
        wk('2026-11-03', 'b', [
          {'r': 10, 'done': true},
        ]),
      ];
      final goals = [
        {'id': 'far', 'kind': 'reps', 'ex': 'a', 'r': 40},
        {'id': 'near', 'kind': 'reps', 'ex': 'a', 'r': 20},
        {'id': 'due', 'kind': 'reps', 'ex': 'a', 'r': 100, 'due': '2027-01-01'},
        {'id': 'old', 'kind': 'reps', 'ex': 'a', 'r': 5},
        {'id': 'new', 'kind': 'reps', 'ex': 'b', 'r': 5},
      ];
      expect(sortedGoals(goals, ws).map((x) => x.goal['id']).toList(), ['due', 'near', 'far', 'new', 'old']);
    });
  });

  group('typing a time', () {
    test('reads minutes:seconds or plain numbers', () {
      expect(parseHold('1:30'), 90);
      expect(parseHold('45'), 45);
      expect(parseHold('1:75'), isNull);
      expect(parseMinutes('25:30'), 25.5);
      expect(parseMinutes('22.5'), 22.5);
      expect(parseMinutes('0'), isNull);
    });
  });

  group('app-side helpers', () {
    test('names the exercise from the library, else the saved name', () {
      expect(goalExName({'ex': 'no-such-exercise', 'exName': 'Sled push'}), 'Sled push');
      expect(goalExName({'ex': 'no-such-exercise'}), 'Custom exercise');
    });
  });
}
