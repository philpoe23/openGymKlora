// Port of frontend/src/lib/warmup.test.js.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/engine/plan_share.dart';
import 'package:klora_app/engine/session_start.dart';
import 'package:klora_app/engine/warmup.dart';

import '_exdb.dart';
import '_helpers.dart';

List<dynamic> ids(dynamic ex) => [for (final e in asList(ex)) at(e, 'id')];

void main() {
  setUpAll(loadTestExerciseDb);

  group('warmupFirst', () {
    test('puts the warm-up exercises on top, each group keeping its order', () {
      final ex = <dynamic>[
        {'id': 'bench'},
        {'id': 'bike', 'wu': true},
        {'id': 'row'},
        {'id': 'bands', 'wu': true},
      ];
      expect(ids(warmupFirst(ex)), ['bike', 'bands', 'bench', 'row']);
    });

    test('works in place and returns the same list', () {
      final ex = <dynamic>[
        {'id': 'a'},
        {'id': 'b', 'wu': true},
      ];
      expect(identical(warmupFirst(ex), ex), isTrue);
      expect(ids(ex), ['b', 'a']);
    });

    test('cuts a superset that would straddle the warm-up and the workout', () {
      final ex = <dynamic>[
        <String, dynamic>{'id': 'bands', 'wu': true, 'sg': 'g1', 'sgName': 'Pair'},
        <String, dynamic>{'id': 'bench', 'sg': 'g1'},
        <String, dynamic>{'id': 'curl', 'sg': 'g2'},
        <String, dynamic>{'id': 'pushdown', 'sg': 'g2'},
      ];
      final out = warmupFirst(ex) as List;
      expect(out[0], jeq({'id': 'bands', 'wu': true}));
      expect(out[1], jeq({'id': 'bench'}));
      expect(out[2]['sg'], 'g2');
      expect(out[3]['sg'], 'g2');
    });

    test('keeps a superset inside the warm-up', () {
      final ex = <dynamic>[
        <String, dynamic>{'id': 'bench'},
        <String, dynamic>{'id': 'a', 'wu': true, 'sg': 'w'},
        <String, dynamic>{'id': 'b', 'wu': true, 'sg': 'w'},
      ];
      expect([for (final e in warmupFirst(ex) as List) [e['id'], e['sg']]], [
        ['a', 'w'],
        ['b', 'w'],
        ['bench', null],
      ]);
    });

    test('leaves a routine without a warm-up alone', () {
      final ex = <dynamic>[
        {'id': 'a'},
        {'id': 'b'},
      ];
      expect(warmupFirst(ex), jeq([
        {'id': 'a'},
        {'id': 'b'},
      ]));
    });

    test('leaves anything but a list as it is', () {
      expect(warmupFirst(null), isNull);
      expect(warmupFirst('x'), 'x');
    });
  });

  group('the warm-up flag on a config', () {
    test('is set, and drops the ramp a warm-up exercise has no use for', () {
      expect(
        asWarmupConfig({'id': 'bike', 'sets': 1, 'min': 5, 'warmupSets': 2, 'warmupRestSec': 60}),
        jeq({'id': 'bike', 'sets': 1, 'min': 5, 'wu': true}),
      );
    });

    test('comes off again', () {
      expect(asWorkConfig({'id': 'bike', 'sets': 1, 'wu': true}), jeq({'id': 'bike', 'sets': 1}));
    });

    test('reads only a real true', () {
      expect(isWarmupExercise({'wu': true}), isTrue);
      expect(isWarmupExercise({'wu': 'yes'}), isFalse);
      expect(isWarmupExercise(null), isFalse);
    });

    test('places a new warm-up exercise after the last one', () {
      expect(warmupInsertAt([
        {'wu': true},
        {'wu': true},
        {},
      ]), 2);
      expect(warmupInsertAt([]), 0);
    });
  });

  group('warm-up sets in a session', () {
    test('marks every set a warm-up set', () {
      expect(
        warmupSetsOf([
          {'w': 20, 'r': 10},
          {'w': 20, 'r': 10, 'phase': 'work'},
        ]),
        jeq([
          {'w': 20, 'r': 10, 'phase': 'warmup'},
          {'w': 20, 'r': 10, 'phase': 'warmup'},
        ]),
      );
    });

    test('counts the warm-up entries', () {
      expect(warmupCount([
        {'wu': true},
        {},
        {'wu': true},
      ]), 2);
    });
  });

  group('a warm-up exercise in a session (session-start)', () {
    test('builds warm-up sets only, with no prescription, and stays out of progression', () {
      final st = {'unit': 'kg', 'workouts': [], 'routines': [], 'customEx': []};
      final r = {
        'id': 'r1',
        'ex': [
          {'id': '0025', 'sets': 2, 'reps': 10, 'weight': 20, 'wu': true, 'warmupSets': 2},
          {'id': '0025', 'sets': 3, 'reps': 5, 'weight': 60},
        ],
      };
      final entries = buildSessionEntries(st, r);
      final warm = entries[0], work = entries[1];
      expect(warm['wu'], isTrue);
      expect(warm['noProg'], isTrue);
      expect(warm['plan']['kind'], 'off');
      expect(warm['sets'], hasLength(2));
      expect((warm['sets'] as List).every((s) => s['phase'] == 'warmup'), isTrue);
      expect((work as Map).containsKey('wu'), isFalse);
      expect((work['sets'] as List).any((s) => s['phase'] != 'warmup'), isTrue);
    });

    test('a warm-up exercise added to a running session builds the same way', () {
      final st = {'unit': 'kg', 'workouts': [], 'routines': [], 'customEx': []};
      final built = buildPlannedEntry(st, {'id': '0025', 'sets': 1, 'reps': 10, 'weight': 20, 'wu': true}, {'id': 'r1'});
      expect(built['wu'], isTrue);
      expect(built['target'], matchObj({'wu': true}));
      expect((built['target'] as Map).containsKey('warmupSets'), isFalse);
      expect((built['sets'] as List).every((s) => s['phase'] == 'warmup'), isTrue);
    });
  });

  group('a warm-up exercise in a shared plan or a program (plan-share)', () {
    test('stays a warm-up exercise out and back in', () {
      final S = <String, dynamic>{
        'unit': 'kg',
        'week': <String, dynamic>{},
        'customEx': <dynamic>[],
        'routines': <dynamic>[
          {
            'id': 'r1',
            'name': 'Upper',
            'ex': <dynamic>[
              {'id': '0025', 'sets': 2, 'reps': 10, 'wu': true},
              {'id': '0025', 'sets': 3, 'reps': 5},
            ],
          },
        ],
      };
      final bundle = buildPlanBundle(S, 'Plan');
      expect([for (final e in bundle['routines'][0]['ex'] as List) e['wu'] == true], [true, false]);
      final s = <String, dynamic>{'unit': 'kg', 'routines': <dynamic>[], 'week': <String, dynamic>{}, 'customEx': <dynamic>[]};
      mergePlan(s, parsePlan(jsonEncode(bundle)));
      expect([for (final e in s['routines'][0]['ex'] as List) e['wu'] == true], [true, false]);
    });
  });
}
