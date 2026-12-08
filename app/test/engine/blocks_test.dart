// Port of the read-only cases of frontend/src/lib/blocks.test.js (blocksOf, blockOfRoutine,
// asOneBlock, dayLabel, and a block through a plan file), plus the app's own day labels.
// Skipped: addBlock, addDay, renameBlock, moveDay, deleteBlock, moveIntoBlock, takeOutOfBlock —
// clients don't edit blocks, so those are not ported. trainer.js programBundle is not ported
// either (the app never builds a program); its case is covered by asOneBlock + plan-share below.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/blocks.dart';
import 'package:klora_app/engine/js.dart';
import 'package:klora_app/engine/plan_share.dart';

import '_exdb.dart';

List<dynamic> routines() => <dynamic>[
      <String, dynamic>{'id': 'p', 'name': 'Push', 'ex': <dynamic>[], 'blockId': 'b1', 'blockName': 'Strength'},
      <String, dynamic>{'id': 'old', 'name': 'Old routine', 'ex': <dynamic>[]},
      <String, dynamic>{'id': 'q', 'name': 'Pull', 'ex': <dynamic>[], 'blockId': 'b1', 'blockName': 'Strength'},
      <String, dynamic>{'id': 'c', 'name': 'Conditioning', 'ex': <dynamic>[], 'blockId': 'b2', 'blockName': 'Engine'},
    ];

void main() {
  setUpAll(loadTestExerciseDb);

  group('blocksOf', () {
    test('groups the days by block in the order they stand, and keeps the loose days apart', () {
      final (:blocks, :loose) = blocksOf(routines());
      expect([for (final b in blocks) [b.id, b.name, [for (final d in b.days) d['id']]]], [
        ['b1', 'Strength', ['p', 'q']],
        ['b2', 'Engine', ['c']],
      ]);
      expect([for (final r in loose) r['id']], ['old']);
    });

    test('names a block without a name', () {
      final (:blocks, loose: _) = blocksOf([
        {'id': 'a', 'blockId': 'x'},
      ]);
      expect(blocks.single.name, 'Block');
    });

    test('finds a day’s block and place', () {
      final q = blockOfRoutine(routines(), 'q');
      expect(q?.index, 1);
      expect(q?.block.id, 'b1');
      expect(blockOfRoutine(routines(), 'old'), isNull);
      expect(blockOfRoutine(routines(), 'nope'), isNull);
    });
  });

  group('asOneBlock', () {
    test('makes a plan file’s routines one block', () {
      final rs = asOneBlock(<dynamic>[<String, dynamic>{'id': 'a'}, <String, dynamic>{'id': 'b'}], 'From Chloe');
      expect({for (final r in rs) r['blockId']}, hasLength(1));
      expect(rs.every((r) => r['blockName'] == 'From Chloe'), isTrue);
    });

    test('tidies the name, and names a blank one', () {
      expect(asOneBlock(<dynamic>[<String, dynamic>{'id': 'a'}], '  Summer   cut ')[0]['blockName'], 'Summer cut');
      expect(asOneBlock(<dynamic>[<String, dynamic>{'id': 'a'}], '   ')[0]['blockName'], 'Block');
      expect(asOneBlock(<dynamic>[<String, dynamic>{'id': 'a'}], 'x' * 80)[0]['blockName'], 'x' * BLOCK_NAME_MAX);
    });
  });

  group('labels', () {
    test('numbers the days from one', () {
      expect(dayLabel(0), 'Day 1');
    });

    test('a day reads "Day N · name" under its block, and with its block on its own', () {
      final rs = routines();
      expect(dayTitle(rs, rs[2]), 'Day 2 · Pull');
      expect(blockDayTitle(rs, rs[2]), 'Strength · Day 2 · Pull');
      expect(dayTitle(rs, rs[1]), 'Old routine');
      expect(blockDayTitle(rs, rs[1]), 'Old routine');
    });

    test('a day named for its number is not named twice', () {
      final rs = <dynamic>[
        {'id': 'a', 'name': 'Day 1', 'blockId': 'b', 'blockName': 'Cut'},
        {'id': 'b', 'name': '', 'blockId': 'b', 'blockName': 'Cut'},
        {'id': 'c'},
      ];
      expect(dayTitle(rs, rs[0]), 'Day 1');
      expect(dayTitle(rs, rs[1]), 'Day 2');
      expect(blockDayTitle(rs, rs[1]), 'Cut · Day 2');
      expect(dayTitle(rs, rs[2]), 'Routine');
      expect(dayTitle(rs, rs[2], fallback: ''), '');
    });
  });

  group('a block in a plan file or a program', () {
    test('arrives as one block of its own, under a fresh id', () {
      final S = <String, dynamic>{
        'unit': 'kg',
        'week': <String, dynamic>{},
        'customEx': <dynamic>[],
        'routines': <dynamic>[
          {'id': 'p', 'name': 'Push', 'ex': [{'id': '0025', 'sets': 3, 'reps': 5}], 'blockId': 'b1', 'blockName': 'Strength'},
          {'id': 'q', 'name': 'Pull', 'ex': [{'id': '0025', 'sets': 3, 'reps': 5}], 'blockId': 'b1', 'blockName': 'Strength'},
        ],
      };
      final s = <String, dynamic>{
        'unit': 'kg',
        'week': <String, dynamic>{},
        'customEx': <dynamic>[],
        'routines': <dynamic>[
          {'id': 'mine', 'name': 'Mine', 'ex': <dynamic>[], 'blockId': 'b1', 'blockName': 'Mine'},
        ],
      };
      mergePlan(s, parsePlan(jsonEncode(buildPlanBundle(S, 'Plan'))));
      final (:blocks, loose: _) = blocksOf(s['routines']);
      expect([for (final b in blocks) [b.name, b.days.length]], [
        ['Mine', 1],
        ['Strength', 2],
      ]);
    });

    test('the bundle writes the block on a day, and nothing on a day in none', () {
      final b = buildPlanBundle({
        'unit': 'kg',
        'routines': [
          {'id': 'p', 'name': 'Push', 'ex': [], 'blockId': 'b1', 'blockName': 'Strength'},
          {'id': 'q', 'name': 'Pull', 'ex': []},
        ],
      }, 'Plan');
      expect(b['routines'][0]['blockId'], 'b1');
      expect(b['routines'][0]['blockName'], 'Strength');
      expect((b['routines'][1] as Map).containsKey('blockId'), isFalse);
      expect((b['routines'][1] as Map).containsKey('blockName'), isFalse);
    });

    test('a merged block keeps its name to 60 characters, and names a blank one', () {
      final s = <String, dynamic>{'unit': 'kg', 'routines': <dynamic>[], 'week': <String, dynamic>{}, 'customEx': <dynamic>[]};
      mergePlan(s, parsePlan({
        'opengym_plan': 1,
        'routines': [
          {'id': 'a', 'name': 'A', 'ex': [], 'blockId': 'x', 'blockName': 'n' * 70},
          {'id': 'b', 'name': 'B', 'ex': [], 'blockId': 'y', 'blockName': ''},
        ],
      }));
      expect(s['routines'][0]['blockName'], 'n' * 60);
      expect(s['routines'][1]['blockName'], 'Block');
      expect(s['routines'][0]['blockId'], isNot(s['routines'][1]['blockId']));
    });

    test('a program’s days are one block named after it, through a plan file', () {
      final days = asOneBlock(<dynamic>[
        <String, dynamic>{'id': 'd1', 'name': 'Day 1', 'ex': <dynamic>[]},
        <String, dynamic>{'id': 'd2', 'name': 'Day 2', 'ex': <dynamic>[]},
      ], 'Summer cut');
      final b = buildPlanBundle({'unit': 'kg', 'customEx': [], 'routines': days, 'week': {}}, 'Summer cut');
      expect({for (final r in b['routines'] as List) r['blockId']}, hasLength(1));
      expect((b['routines'] as List).every((r) => r['blockName'] == 'Summer cut'), isTrue);
      final s = <String, dynamic>{'unit': 'kg', 'routines': <dynamic>[], 'week': <String, dynamic>{}, 'customEx': <dynamic>[]};
      mergePlan(s, parsePlan(jsonEncode(b)));
      final (:blocks, :loose) = blocksOf(s['routines']);
      expect(loose, isEmpty);
      expect([for (final bl in blocks) [bl.name, [for (final d in bl.days) at(d, 'name')]]], [
        ['Summer cut', ['Day 1', 'Day 2']],
      ]);
    });
  });
}
