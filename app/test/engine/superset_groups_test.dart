import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/superset_groups.dart';

void main() {
  test('exercises sharing an sg id are one group, numbered by first appearance', () {
    final ex = [
      {'id': 'a'},
      {'id': 'b', 'sg': 'x9'},
      {'id': 'c', 'sg': 'x9'},
      {'id': 'd', 'sg': 'k2'},
      {'id': 'e', 'sg': 'k2'},
      {'id': 'f', 'sg': 'k2'},
      {'id': 'g'},
    ];
    expect(supersetGroups(ex), [null, 0, 0, 1, 1, 1, null]);
  });

  test('members need not be next to each other', () {
    expect(
      supersetGroups([
        {'sg': 'p'},
        {'sg': 'q'},
        {'sg': 'p'},
        {'sg': 'q'},
      ]),
      [0, 1, 0, 1],
    );
  });

  test('an sg no other exercise shares is no superset; empty and missing sg are none', () {
    expect(
      supersetGroups([
        {'sg': 'lonely'},
        {'sg': ''},
        {'sg': null},
        {'sg': 'pair'},
        {'sg': 'pair'},
      ]),
      [null, null, null, 0, 0],
    );
  });

  test('numeric sg ids and odd input', () {
    expect(
      supersetGroups([
        {'sg': 3},
        {'sg': 3},
        null,
        'x',
      ]),
      [0, 0, null, null],
    );
    expect(supersetGroups(null), isEmpty);
    expect(supersetGroups(const []), isEmpty);
  });

  test('the 7th group wraps the six-colour rack (n % 6) but keeps its own letter', () {
    final ex = [
      for (var g = 0; g < 7; g++) ...[
        {'sg': 'g$g'},
        {'sg': 'g$g'},
      ],
    ];
    final groups = supersetGroups(ex);
    expect(groups.last, 6);
    expect(groups.last! % 6, 0);
    expect(supersetLetter(6), 'G');
  });

  test('letters and labels', () {
    expect(supersetLetter(0), 'A');
    expect(supersetLetter(1), 'B');
    expect(supersetLetter(25), 'Z');
    expect(supersetLetter(26), 'A2');
    expect(supersetLetter(-1), 'A');
    expect(supersetLabel(2), 'Superset C');
  });

  test('firstOfGroup marks where the label goes', () {
    final g = supersetGroups([
      {'sg': 'p'},
      {'sg': 'p'},
      {},
      {'sg': 'q'},
      {'sg': 'q'},
    ]);
    expect([for (var i = 0; i < g.length; i++) firstOfGroup(g, i)], [true, false, false, true, false]);
  });
}
