import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/greetings.dart';

void main() {
  test('250 lines, none twice: 25 for each weekday and 75 for any day', () {
    expect(DAY_LINES.keys.toList()..sort(), [0, 1, 2, 3, 4, 5, 6]);
    for (final d in DAY_LINES.values) {
      expect(d, hasLength(25));
    }
    expect(ANY_LINES, hasLength(75));
    final all = [...DAY_LINES.values.expand((l) => l), ...ANY_LINES];
    expect(all, hasLength(250));
    expect(all.toSet(), hasLength(250));
    expect(all.every((l) => l.trim().isNotEmpty), isTrue);
  });

  test('a weekday line only shows on its own day', () {
    final anyDay = ANY_LINES.toSet();
    // A full year of days for a handful of people.
    for (final seed in ['', 'u1', 'abc', 'someone-else']) {
      for (var i = 0; i < 366; i++) {
        final date = DateTime(2026, 1, 1 + i, 9);
        final line = lineOfTheDay(date, seed);
        if (anyDay.contains(line)) continue;
        final jsDay = date.weekday % 7;
        expect(DAY_LINES[jsDay], contains(line), reason: '$seed on $date');
      }
    }
  });

  test('the same line all day, whatever the hour', () {
    final morning = lineOfTheDay(DateTime(2026, 12, 7, 0, 0, 1), 'u1');
    expect(lineOfTheDay(DateTime(2026, 12, 7, 12), 'u1'), morning);
    expect(lineOfTheDay(DateTime(2026, 12, 7, 23, 59, 59), 'u1'), morning);
  });

  test('picks the very line the web app does (golden values from frontend/src/lib/greetings.js)', () {
    // node: greetingFor(new Date(y, m - 1, d, 15), seed)
    expect(lineOfTheDay(DateTime(2026, 12, 7), 'u1'), 'Happy Monday. Chest day is calling.');
    expect(lineOfTheDay(DateTime(2026, 12, 13), 'u1'), 'A Sunday walk is still a step in the right direction.');
    expect(lineOfTheDay(DateTime(2026, 12, 8), 'u1'), 'Hydrate like it’s your job.');
    expect(lineOfTheDay(DateTime(2026, 12, 10), 'u1'), 'Show up. The rest follows.');
    expect(lineOfTheDay(DateTime(2026, 1, 1), 'abc'), 'Thursday: shoulders, arms and good intentions.');
    expect(lineOfTheDay(DateTime(2027, 6, 15)), 'Make Tuesday the day you add a little weight.');
    // Code points past the BMP hash as one, like JS `for…of`.
    expect(lineOfTheDay(DateTime(2026, 2, 28), 'héllo😀'), 'Saturday is for trying something new in the gym.');
  });

  test('the hash is unsigned 32-bit FNV-1a', () {
    expect(greetingHash(''), 2166136261);
    expect(greetingHash('a'), 0xe40c292c);
    expect(greetingHash('foobar'), 0xbf9cf968);
  });
}
