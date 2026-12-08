// Port of frontend/src/lib/block-dates.test.js: a block's run (state, last day), the schedule
// filtering in effectiveRoutineIds, and a run carried through a plan file. Skipped: the "changing a
// run" cases (addBlock, startBlock, setBlockWeeks, draftBlock, moveIntoBlock…) — clients don't
// edit blocks, so those are not ported; trainer.js programBundle / bundleStarting are not ported
// either, so the plan-file case builds the bundle a trainer would send by hand.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/block_dates.dart';
import 'package:klora_app/engine/history.dart';
import 'package:klora_app/engine/plan_share.dart';

import '_exdb.dart';

Map<String, dynamic> day([Map<String, dynamic> run = const {}]) =>
    <String, dynamic>{'id': 'd', 'blockId': 'b1', 'blockName': 'Strength', 'ex': <dynamic>[], ...run};

void main() {
  setUpAll(loadTestExerciseDb);

  group('a block’s run', () {
    test('reads and checks the fields', () {
      final r = blockRun(day({'blockDraft': true, 'blockWeeks': '8', 'blockStart': '2026-12-07'}));
      expect([r.draft, r.weeks, r.start], [true, 8, '2026-12-07']);
      final b = blockRun(day({'blockWeeks': 0, 'blockStart': 'soon'}));
      expect([b.draft, b.weeks, b.start], [false, null, null]);
      expect(cleanWeeks(80), 52);
      expect(cleanWeeks(null), isNull);
      expect(cleanWeeks('x'), isNull);
      expect(runFields(day({'blockWeeks': 4, 'junk': 1})), {'blockWeeks': 4});
    });

    test('ends on the last day of its last week', () {
      expect(blockLastDay((draft: false, start: '2026-12-07', weeks: 8)), '2027-01-31');
      expect(blockLastDay((draft: false, start: '2026-12-07', weeks: null)), isNull);
    });

    test('is a draft, upcoming, live in a given week, then finished', () {
      final run = {'blockWeeks': 8, 'blockStart': '2026-12-07'};
      expect(blockState(day({...run, 'blockDraft': true}), '2026-12-10').state, 'draft');
      expect(blockState(day(run), '2026-12-06').state, 'upcoming');
      final first = blockState(day(run), '2026-12-07');
      expect([first.state, first.week, first.weeks, first.last], ['live', 1, 8, '2027-01-31']);
      expect(blockState(day(run), '2026-12-21').week, 3);
      final lastDay = blockState(day(run), '2027-01-31');
      expect([lastDay.state, lastDay.week], ['live', 8]);
      expect(blockState(day(run), '2027-02-01').state, 'finished');
    });

    test('a started block with no length runs on, counting weeks', () {
      final st = blockState(day({'blockStart': '2026-12-07'}), '2027-03-01');
      expect([st.state, st.week, st.weeks, st.last], ['live', 13, null, null]);
    });

    test('leaves a block from before runs, and a day in no block, on for good', () {
      expect(routineOnSchedule(day(), '2030-01-01'), isTrue);
      expect(blockState(day(), '2030-01-01').week, isNull);
      expect(routineOnSchedule({'id': 'x', 'ex': <dynamic>[]}, '2030-01-01'), isTrue);
    });
  });

  group('the schedule', () {
    // 2026-12-07 is a Monday (getDay 1).
    Map<String, dynamic> S(Map<String, dynamic> run) => <String, dynamic>{
          'routines': <dynamic>[day(run), <String, dynamic>{'id': 'loose', 'ex': <dynamic>[]}],
          'week': <String, dynamic>{
            '1': ['d', 'loose'],
          },
          'dayPlan': <String, dynamic>{},
          'queue': null,
        };

    test('leaves a draft’s days off their weekdays', () {
      expect(effectiveRoutineIds(S({'blockDraft': true}), '2026-12-07', '2026-12-07'), ['loose']);
    });

    test('puts them on only from the start and until the last week is over', () {
      final run = {'blockWeeks': 2, 'blockStart': '2026-12-14'};
      expect(effectiveRoutineIds(S(run), '2026-12-07', '2026-12-07'), ['loose']);
      expect(effectiveRoutineIds(S(run), '2026-12-14', '2026-12-14'), ['d', 'loose']);
      expect(effectiveRoutineIds(S(run), '2026-12-21', '2026-12-21'), ['d', 'loose']);
      expect(effectiveRoutineIds(S(run), '2026-12-28', '2026-12-28'), ['loose']);
    });

    test('still lets a date set to a draft’s day by hand have it', () {
      final s = S({'blockDraft': true});
      (s['dayPlan'] as Map)['2026-12-08'] = 'd';
      expect(effectiveRoutineIds(s, '2026-12-08', '2026-12-08'), ['d']);
    });
  });

  group('a run in a plan file', () {
    test('travels with the block, and a sent program starts when the trainer said', () {
      // What trainer.js bundleStarting(programBundle(...), '2027-01-04') sends.
      final bundle = buildPlanBundle({
        'unit': 'kg',
        'customEx': <dynamic>[],
        'week': <String, dynamic>{},
        'routines': <dynamic>[
          {
            'id': 'd1',
            'name': 'Day 1',
            'blockId': 'bx',
            'blockName': 'Cut',
            'blockWeeks': 6,
            'blockStart': '2027-01-04',
            'junk': 1,
            'ex': [
              {'id': '0025', 'sets': 3, 'reps': 5},
            ],
          },
        ],
      }, 'Cut');
      final sent = (bundle['routines'] as List)[0] as Map;
      expect([sent['blockWeeks'], sent['blockStart'], sent.containsKey('blockDraft')], [6, '2027-01-04', false]);
      final s = <String, dynamic>{'unit': 'kg', 'week': <String, dynamic>{}, 'customEx': <dynamic>[], 'routines': <dynamic>[]};
      mergePlan(s, parsePlan(jsonEncode(bundle)));
      final got = (s['routines'] as List)[0] as Map;
      expect([got['blockWeeks'], got['blockStart']], [6, '2027-01-04']);
      final again = (buildPlanBundle(s, '')['routines'] as List)[0] as Map;
      expect([again['blockWeeks'], again['blockStart']], [6, '2027-01-04']);
    });

    test('a draft stays a draft through a plan file', () {
      final s = <String, dynamic>{'unit': 'kg', 'week': <String, dynamic>{}, 'customEx': <dynamic>[], 'routines': <dynamic>[]};
      mergePlan(s, parsePlan({
        'opengym_plan': 1,
        'routines': [
          {'id': 'a', 'name': 'A', 'ex': [], 'blockId': 'x', 'blockName': 'B', 'blockDraft': true, 'blockWeeks': 99, 'blockStart': 'nope'},
        ],
      }));
      final got = (s['routines'] as List)[0] as Map;
      expect([got['blockDraft'], got['blockWeeks'], got.containsKey('blockStart')], [true, 52, false]);
    });
  });
}
