// Port of the read-only half of frontend/src/lib/blocks.js — Klora: a block is a training plan of
// several different days ("Strength block": Day 1 Push, Day 2 Pull, Day 3 Legs). Each day is a
// routine as the rest of the app knows it. A block is not a list of its own: its days carry
//   blockId: '<id>', blockName: 'Strength block'
// and are its days in the order they stand in S.routines. A routine without them is a day in no
// block. Clients do not edit blocks (their trainer does, on the web), so only the helpers that
// read them are ported: blocksOf, blockOfRoutine, dayLabel, plus asOneBlock for a program bundle.
// ignore_for_file: constant_identifier_names

import 'format.dart' show uid;
import 'js.dart';

const int BLOCK_NAME_MAX = 60;

String _cleanName(dynamic v, String fallback) {
  final s = v is String ? v.replaceAll(RegExp(r'\s+'), ' ').trim() : '';
  final cut = s.length > BLOCK_NAME_MAX ? s.substring(0, BLOCK_NAME_MAX) : s;
  return cut.isEmpty ? fallback : cut;
}

/// One block: its id, its name and its days (routines) in order.
class Block {
  Block(this.id, this.name) : days = <dynamic>[];
  final String id;
  final String name;
  final List<dynamic> days;
}

/// The blocks, each with its days in order, in the order their first day stands; and the days
/// in no block.
({List<Block> blocks, List<dynamic> loose}) blocksOf(dynamic routines) {
  final byId = <String, Block>{};
  final loose = <dynamic>[];
  for (final r in asList(routines)) {
    if (r == null) continue;
    final bid = at(r, 'blockId');
    if (!truthy(bid)) {
      loose.add(r);
      continue;
    }
    final key = jsString(bid);
    final b = byId.putIfAbsent(key, () {
      final n = at(r, 'blockName');
      return Block(key, truthy(n) ? jsString(n) : 'Block');
    });
    b.days.add(r);
  }
  return (blocks: byId.values.toList(), loose: loose);
}

/// The block a routine is in and its place there (0-based), or null.
({Block block, int index})? blockOfRoutine(dynamic routines, dynamic routineId) {
  final r = jsFind(asList(routines), (x) => at(x, 'id') == routineId);
  if (!truthy(at(r, 'blockId'))) return null;
  final key = jsString(at(r, 'blockId'));
  for (final b in blocksOf(routines).blocks) {
    if (b.id == key) return (block: b, index: b.days.indexWhere((d) => at(d, 'id') == routineId));
  }
  return null;
}

/// Several routines (a plan file, a program) made one block, in place on the routine maps.
List<dynamic> asOneBlock(List<dynamic> routines, dynamic name) {
  if (routines.isEmpty) return routines;
  final id = 'b${uid()}';
  final blockName = _cleanName(name, 'Block');
  for (final r in routines) {
    if (r is Map) {
      r['blockId'] = id;
      r['blockName'] = blockName;
    }
  }
  return routines;
}

/// "Day 2", the way a day is numbered in its block.
String dayLabel(int index) => 'Day ${index + 1}';

// App-side labels (not in the JS): how the client app names a day where its block is shown.

String _nameOf(dynamic routine, String fallback) {
  final n = at(routine, 'name');
  final s = truthy(n) ? jsString(n).trim() : '';
  return s.isEmpty ? fallback : s;
}

/// A day as it reads under its block's name: "Day 2 · Pull" ("Day 2" alone when that is already
/// its name); a routine in no block keeps its own name ([fallback] when it has none).
String dayTitle(dynamic routines, dynamic routine, {String fallback = 'Routine'}) {
  final where = blockOfRoutine(routines, at(routine, 'id'));
  if (where == null || where.index < 0) return _nameOf(routine, fallback);
  final label = dayLabel(where.index);
  final name = _nameOf(routine, '');
  return name.isEmpty || name.toLowerCase() == label.toLowerCase() ? label : '$label · $name';
}

/// A day as it reads on its own, in a flat list: "Strength · Day 2 · Pull"; a routine in no block
/// keeps its own name ([fallback] when it has none).
String blockDayTitle(dynamic routines, dynamic routine, {String fallback = 'Routine'}) {
  final where = blockOfRoutine(routines, at(routine, 'id'));
  if (where == null || where.index < 0) return _nameOf(routine, fallback);
  return '${where.block.name} · ${dayTitle(routines, routine, fallback: fallback)}';
}
