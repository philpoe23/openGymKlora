// The device's copy of the state document, on disk: `state.json` in the app documents directory,
// holding `{state, rev, wid, ts, dirty, owner}` — the copy, the server revision (and write id) it
// descends from, its own `_ts` at that moment (`ts`, the web's base.ts), whether it owes the server
// a change, and whose copy it is. Written atomically (temp file + rename), so a crash mid-write
// leaves the previous copy, never half of one.

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

import '../engine/js.dart';

class CachedState {
  final JMap state;
  final int? rev;
  final String? wid;

  /// The copy's `_ts` when it last matched revision [rev] (the web's `base.ts`).
  final int ts;
  final bool dirty;

  /// The user id the copy belongs to.
  final String? owner;

  const CachedState({required this.state, this.rev, this.wid, this.ts = 0, this.dirty = false, this.owner});

  JMap toJson() => {
        'state': state,
        'rev': rev,
        'wid': wid,
        'ts': ts,
        'dirty': dirty,
        'owner': owner,
      };

  static CachedState? fromJson(dynamic j) {
    if (j is! Map || j['state'] is! Map) return null;
    final rev = j['rev'], wid = j['wid'], ts = j['ts'], owner = j['owner'];
    return CachedState(
      state: asMap(j['state']),
      rev: rev is num ? rev.toInt() : null,
      wid: wid is String ? wid : null,
      ts: ts is num ? ts.toInt() : 0,
      dirty: j['dirty'] == true,
      owner: owner is String ? owner : null,
    );
  }
}

class StateCache {
  StateCache([this._dir]);
  Directory? _dir;
  static const fileName = 'state.json';

  // Writes are chained, so two saves never race on the temp file and the last one called wins.
  Future<void> _chain = Future.value();

  Future<File> _file() async {
    _dir ??= await getApplicationDocumentsDirectory();
    return File('${_dir!.path}${Platform.pathSeparator}$fileName');
  }

  Future<CachedState?> load() async {
    try {
      final f = await _file();
      if (!await f.exists()) return null;
      return CachedState.fromJson(jsonDecode(await f.readAsString()));
    } catch (_) {
      return null; // unreadable: as if there were none
    }
  }

  /// Saves [c]. The returned future fails when the write did; later writes go ahead regardless.
  Future<void> save(CachedState c) {
    final text = jsonEncode(c.toJson());
    return _enqueue(() => _write(text));
  }

  Future<void> clear() => _enqueue(() async {
        final f = await _file();
        if (await f.exists()) await f.delete();
      });

  Future<void> _enqueue(Future<void> Function() op) {
    final run = _chain.then((_) => op());
    _chain = run.catchError((_) {});
    return run;
  }

  /// Resolves once every save/clear called so far is on disk.
  Future<void> settled() => _chain;

  Future<void> _write(String text) async {
    final f = await _file();
    final tmp = File('${f.path}.tmp');
    await tmp.writeAsString(text, flush: true);
    await tmp.rename(f.path);
  }
}
