// Progress photos: the client's side of api/photos.js. Pictures the person takes of themselves
// as they train, kept on the server (never in the synced state document) so a lost phone loses
// none of them and the trainer can look back over them too. GET /api/client/photos →
// `{photos: [{id, d (YYYY-MM-DD), t (epoch ms), note, mime, size}]}`, newest first.

import 'api.dart';

class ProgressPhoto {
  const ProgressPhoto({required this.id, required this.day, required this.at, this.note = ''});

  final String id;

  /// The day it is filed under (local midnight).
  final DateTime day;

  /// When it was uploaded.
  final DateTime at;
  final String note;

  /// A photo from the server's JSON, or null when it has no id.
  static ProgressPhoto? fromJson(dynamic v) {
    if (v is! Map) return null;
    final id = v['id'];
    if (id is! String || id.isEmpty) return null;
    final t = v['t'] is num ? (v['t'] as num).toInt() : 0;
    final at = DateTime.fromMillisecondsSinceEpoch(t);
    final d = v['d'] is String ? DateTime.tryParse(v['d'] as String) : null;
    final note = v['note'];
    return ProgressPhoto(
      id: id,
      day: d == null ? DateTime(at.year, at.month, at.day) : DateTime(d.year, d.month, d.day),
      at: at,
      note: note is String ? note.trim() : '',
    );
  }
}

/// A month of photos: its first day and the photos in it, newest first.
typedef PhotoMonth = ({DateTime month, List<ProgressPhoto> photos});

/// [photos] grouped by calendar month, newest month first, newest photo first within one.
List<PhotoMonth> photosByMonth(List<ProgressPhoto> photos) {
  final sorted = [...photos]..sort((a, b) {
      final c = b.day.compareTo(a.day);
      return c != 0 ? c : b.at.compareTo(a.at);
    });
  final out = <PhotoMonth>[];
  for (final p in sorted) {
    final m = DateTime(p.day.year, p.day.month);
    if (out.isNotEmpty && out.last.month == m) {
      out.last.photos.add(p);
    } else {
      out.add((month: m, photos: [p]));
    }
  }
  return out;
}

/// What to tell the person when adding or deleting a photo failed.
String photoErrorText(Object e) {
  if (e is! ApiError) return 'Something went wrong. Try again.';
  final status = e.status;
  if (e.isNetwork) return 'Couldn’t reach Klora. Check your connection and try again.';
  if (status == 401) return 'You’re signed out. Sign in again to add photos.';
  if (status == 413) return 'That photo is too large. Try another one.';
  if (status == 409) return 'You’ve kept as many photos as there’s room for. Delete some first.';
  if (status == 404) return 'Progress photos aren’t available on this server yet.';
  if (status == 400) return 'That file isn’t a photo Klora can keep (JPEG, PNG or WebP).';
  return 'Something went wrong. Try again.';
}
