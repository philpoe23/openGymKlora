// Which superset each exercise of a list belongs to, for telling supersets apart at a glance: the
// exercises of a routine (or a running session) that share an `sg` id form one superset. Groups
// are numbered by first appearance — the first superset in the list is group 0 ("Superset A"),
// the next group 1 ("B") — and the UI picks group n's colour as n % 6 of the pastel rack
// (lib/theme/tokens.dart K.rack), so neighbouring supersets never share a colour.

import 'js.dart';

/// The superset group of each item of [items] (0-based, in order of first appearance), or null
/// for an item in no superset: no `sg`, or an `sg` no other item shares.
List<int?> supersetGroups(dynamic items) {
  final list = asList(items);
  final members = <dynamic, int>{};
  for (final e in list) {
    final sg = at(e, 'sg');
    if (truthy(sg)) members[sg] = (members[sg] ?? 0) + 1;
  }
  final number = <dynamic, int>{};
  return [
    for (final e in list)
      if (truthy(at(e, 'sg')) && members[at(e, 'sg')]! > 1) number.putIfAbsent(at(e, 'sg'), () => number.length) else null,
  ];
}

/// The letter of group [n]: A … Z, then A2 … Z2, and so on.
String supersetLetter(int n) {
  final i = n < 0 ? 0 : n;
  final round = i ~/ 26;
  return String.fromCharCode(65 + i % 26) + (round == 0 ? '' : '${round + 1}');
}

/// "Superset A" for group [n].
String supersetLabel(int n) => 'Superset ${supersetLetter(n)}';

/// Whether item [i] is the first of its group in [groups] (where the label goes).
bool firstOfGroup(List<int?> groups, int i) {
  final g = groups[i];
  return g != null && groups.indexOf(g) == i;
}
