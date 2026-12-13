import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/api.dart';
import 'package:klora_app/data/photos.dart';

void main() {
  test('a photo is read defensively', () {
    final p = ProgressPhoto.fromJson({'id': 'a1', 'd': '2026-11-20', 't': 1764000000000, 'note': ' front '})!;
    expect(p.day, DateTime(2026, 11, 20));
    expect(p.note, 'front');
    expect(ProgressPhoto.fromJson({'d': '2026-11-20'}), isNull);
    expect(ProgressPhoto.fromJson('x'), isNull);
    final noDay = ProgressPhoto.fromJson({'id': 'b', 't': DateTime(2026, 3, 4, 15).millisecondsSinceEpoch})!;
    expect(noDay.day, DateTime(2026, 3, 4));
  });

  test('photos group by month, newest first', () {
    ProgressPhoto p(String id, String d, int t) => ProgressPhoto.fromJson({'id': id, 'd': d, 't': t})!;
    final months = photosByMonth([p('a', '2026-10-02', 1), p('b', '2026-11-20', 2), p('c', '2026-11-20', 3), p('d', '2026-11-01', 4)]);
    expect(months.map((m) => m.month), [DateTime(2026, 11), DateTime(2026, 10)]);
    expect(months.first.photos.map((x) => x.id), ['c', 'b', 'd']);
  });

  test('refusals read as plain words', () {
    expect(photoErrorText(const ApiError(413, 'http', '')), contains('too large'));
    expect(photoErrorText(const ApiError(404, 'http', '')), contains('server'));
    expect(photoErrorText(const ApiError(0, 'network', '')), contains('connection'));
  });
}
