// The app's one store: the state document `S` and its sync with the server. A port of the parts of
// frontend/src/store/useStore.js that a signed-in client needs: `update` + `persist`, `pushState`
// (`doPush`), `pullState`, `checkRev`, `mergeInto`, `adopt`, sign-in and sign-out.
//
// Sync model (as the web's):
// - `rev`/`wid` are the server revision and write id this copy descends from; `baseTs` is the
//   copy's own `_ts` at that moment. A copy whose `_ts` is newer (`localChanged`), or one whose
//   push failed (`dirty`), owes the server a change.
// - Every push is conditional (`baseRev`/`baseWid`). A 409 carries the server's document: it is
//   merged with this copy (`merge`, the port of lib/sync-merge.js mergeStates, injected) and the
//   push goes again against the new revision — three attempts in all.
// - A pull adopts the server's copy when nothing is owed here, merges and pushes when both sides
//   changed (or the server's document does not descend from this copy's), and only pushes when
//   the server did not move.
// - `checkRev` (on resume, and every 30 s while polling) asks for the revision alone and pulls only
//   when it moved.
// - The running workout (`active`) belongs to this device: it is carried through every adopt/merge.

import 'dart:async';

import 'package:flutter/foundation.dart';

import '../engine/js.dart';
import 'api.dart';
import 'cache.dart';
import 'defaults.dart';
import 'session.dart';

enum SyncStatus { idle, syncing, offline, error }

typedef MergeFn = JMap Function(JMap mine, JMap theirs);

/// `stampChange(prev, next, now)` of lib/sync-merge.js: stamps what the change touched inside
/// `next` and returns the copy's new `_ts`.
typedef StampFn = int Function(JMap prev, JMap next, int now);
typedef ApiFactory = Api Function(String baseUrl, String? token);

/// Placeholder until lib/engine/sync_merge.dart's `mergeStates` is wired in: the server's copy
/// wins key by key, keys only this copy has are kept. It loses local edits to keys both sides
/// hold — pass the real merge in production.
JMap theirsWinsMerge(JMap mine, JMap theirs) {
  final out = clone(mine) as JMap;
  for (final e in theirs.entries) {
    out[e.key] = clone(e.value);
  }
  return out;
}

int _ts(dynamic s) {
  final v = s is Map ? s['_ts'] : null;
  return v is num && v.isFinite ? v.toInt() : 0;
}

bool _nonEmpty(dynamic v) => v is List && v.isNotEmpty;

/// `hasData` of useStore: the copy holds something of its own worth keeping over another.
bool hasData(JMap s) =>
    _nonEmpty(s['workouts']) || _nonEmpty(s['routines']) || _nonEmpty(s['bodyweight']) || _nonEmpty(s['customEx']) || _nonEmpty(s['measurements']);

class AppStore extends ChangeNotifier {
  AppStore({
    ApiFactory? api,
    SessionStore? session,
    StateCache? cache,
    MergeFn? merge,
    StampFn? stamp,
    DateTime Function()? clock,
    this.debounce = const Duration(milliseconds: 1500),
    this.pollInterval = const Duration(seconds: 30),
    this.backoff = const [Duration(seconds: 2), Duration(seconds: 5), Duration(seconds: 15), Duration(seconds: 60)],
  })  : _apiFactory = api ?? ((b, t) => Api(b, token: t)),
        _session = session ?? SessionStore(),
        _cache = cache ?? StateCache(),
        merge = merge ?? theirsWinsMerge,
        _stamp = stamp,
        _clock = clock ?? DateTime.now;

  final ApiFactory _apiFactory;
  final SessionStore _session;
  final StateCache _cache;

  /// The state merge used on a conflict (lib/sync-merge.js mergeStates).
  MergeFn merge;

  /// Stamps a change (lib/sync-merge.js stampChange). Without one the copy's `_ts` alone is moved
  /// on, and pushes say `stamped: false`, so the server stamps the change (api/sync-stamps.js)
  /// the way it does for a client that does not stamp its own.
  final StampFn? _stamp;
  final DateTime Function() _clock;
  final Duration debounce;
  final Duration pollInterval;
  final List<Duration> backoff;

  JMap _s = freshState();
  JMap? user;
  SyncStatus status = SyncStatus.idle;
  DateTime? lastSync;

  /// The last failure behind [SyncStatus.offline] / [SyncStatus.error] / a lost session.
  ApiError? lastError;

  /// The server refused the token (401): sign in again; the local copy is kept.
  bool authExpired = false;

  String? _server;
  Api? _api;
  bool _signedIn = false;
  String? _owner;

  int? _rev;
  String? _wid;
  int _baseTs = 0;
  bool _dirty = false;

  Timer? _pushTimer;
  Timer? _retryTimer;
  Timer? _pollTimer;
  int _failures = 0;
  Future<void>? _pushing;
  bool _pushAgain = false;
  Future<void>? _pulling;
  bool _disposed = false;

  /// The state document. Read it; change it only through [update].
  JMap get S => _s;
  bool get signedIn => _signedIn;
  String? get server => _server;
  Api? get api => _api;
  int? get rev => _rev;
  String? get wid => _wid;

  /// A change made here that the server has not confirmed yet.
  bool get pending => _owes;

  int get _now => _clock().millisecondsSinceEpoch;
  bool get _localChanged => _rev != null && _ts(_s) > _baseTs;
  bool get _owes => _dirty || _pushTimer != null || _pushing != null || _localChanged;

  /* ------------------------------------------------------------------ boot / auth */

  /// Loads the session and the cached copy; a signed-in device then checks its account (GET
  /// /api/me, which also renews a token past half its life) and pulls.
  Future<void> boot() async {
    final sess = await _session.load();
    final cached = await _cache.load();
    if (cached != null) {
      _s = overlayDefaults(cached.state);
      _rev = cached.rev;
      _wid = cached.wid;
      _baseTs = cached.ts;
      _dirty = cached.dirty;
      _owner = cached.owner;
    } else {
      _s = freshState();
    }
    if (sess.signedIn) {
      _server = sess.server;
      user = sess.user;
      _api = _makeApi(sess.server!, sess.token);
      _signedIn = true;
      final uid = user?['id'];
      if (_owner != null && uid is String && uid != _owner) _resetCopy(uid);
      _notify();
      try {
        final me = await _api!.me();
        final u = me['user'];
        if (u is Map) {
          user = asMap(u);
          await _session.saveUser(user);
        }
      } on ApiError catch (e) {
        _failed(e);
        if (!_signedIn || e.isNetwork) return;
      }
      _owner ??= user?['id'] is String ? user!['id'] as String : null;
      await pull();
    } else {
      _server = sess.server;
      user = sess.user;
      _notify();
    }
  }

  Future<void> signInPassword(String server, String name, String pw) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.loginPassword(name, pw);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  Future<void> signInPair(String server, String code) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.pairRedeem(code);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  String _base(String server) {
    final b = Api.normalizeBase(server);
    if (b == null) throw const ApiError(0, 'bad-url', 'That is not a server address.');
    return b;
  }

  Future<void> _completeSignIn(String base, Api api, String token, JMap u) async {
    api.token = token;
    await _session.save(server: base, token: token, user: u);
    _api = api;
    _server = base;
    user = u;
    _signedIn = true;
    authExpired = false;
    lastError = null;
    final uid = u['id'] is String ? u['id'] as String : null;
    // Another account's copy is never carried into this one (the web keeps it aside; the app has
    // no stash, and a client app is not a shared device's guest mode).
    // A signed-out device holds a fresh copy: it is not merged into the account either.
    if (_owner != uid && (_owner != null || !hasData(_s))) _resetCopy(uid);
    _owner = uid;
    _save();
    _notify();
    await pull();
  }

  /// Signs out, like the web: never with changes the server has not seen unless [force]; then the
  /// account's copy is wiped from the device (cache included) and a fresh one takes its place.
  /// Returns false when it refused because changes are still owed.
  Future<bool> signOut({bool force = false}) async {
    if (_signedIn && _owes) await push();
    if (_signedIn && _owes && !force) return false;
    _cancelTimers();
    stopPolling();
    final api = _api;
    if (api != null && _signedIn) {
      try {
        await api.logout();
      } catch (_) {/* the device is signed out either way */}
    }
    await _session.clear();
    await _cache.clear();
    _api = null;
    user = null;
    _signedIn = false;
    authExpired = false;
    _owner = null;
    _s = freshState();
    _rev = null;
    _wid = null;
    _baseTs = 0;
    _dirty = false;
    status = SyncStatus.idle;
    lastSync = null;
    lastError = null;
    _notify();
    return true;
  }

  /* ------------------------------------------------------------------ onboarding forms */

  String? get _uid => user?['id'] is String ? user!['id'] as String : null;

  /// Whether this device has seen the forms sent, and the unsent draft, for the signed-in user.
  Future<({bool done, JMap? draft})> loadIntake() async {
    final uid = _uid;
    if (uid == null) return (done: false, draft: null);
    return _session.loadIntake(uid);
  }

  Future<void> saveIntakeDraft(JMap draft) async {
    final uid = _uid;
    if (uid != null) await _session.saveIntake(uid, done: false, draft: draft);
  }

  /// The forms are on the server: the draft goes, and this device stops asking.
  Future<void> markIntakeDone() async {
    final uid = _uid;
    if (uid != null) await _session.saveIntake(uid, done: true);
  }

  Api _makeApi(String base, String? token) {
    final a = _apiFactory(base, token);
    a.onToken = (t) {
      _session.saveToken(t).catchError((_) {});
    };
    return a;
  }

  void _resetCopy(String? owner) {
    _s = freshState();
    _rev = null;
    _wid = null;
    _baseTs = 0;
    _dirty = false;
    _owner = owner;
    _save();
  }

  /* ------------------------------------------------------------------ changes */

  /// Changes the state: [fn] edits a deep copy, which is stamped, saved and pushed after
  /// [debounce].
  void update(void Function(JMap s) fn) {
    final prev = _s;
    final next = clone(prev) as JMap;
    fn(next);
    final now = _now;
    final stamp = _stamp;
    next['_ts'] = stamp != null ? stamp(prev, next, now) : (now > _ts(prev) + 1 ? now : _ts(prev) + 1);
    // Owed until a push lands. Before the first pull (no base yet) this is what makes that pull
    // merge the change instead of taking the server's copy over it.
    _dirty = true;
    _persist(next);
    if (_signedIn) {
      _pushTimer?.cancel();
      _pushTimer = Timer(debounce, () {
        _pushTimer = null;
        push();
      });
    }
  }

  // useStore persist: the copy is stamped past the revision it builds on, saved, and shown.
  void _persist(JMap next, {bool stamp = true}) {
    if (stamp) {
      final t = [_now, _baseTs + 1, _ts(next)].reduce((a, b) => a > b ? a : b);
      next['_ts'] = t;
    }
    _s = next;
    _save();
    _notify();
  }

  void _save() {
    _cache
        .save(CachedState(state: _s, rev: _rev, wid: _wid, ts: _baseTs, dirty: _dirty || _localChanged, owner: _owner))
        .catchError((_) {});
  }

  /// Sends a change waiting in the debounce now, and resolves once every push and cache write
  /// started so far is done.
  Future<void> flush() async {
    if (_pushTimer != null) await push();
    while (_pushing != null) {
      await _pushing;
    }
    if (_pulling != null) await _pulling;
    await _cache.settled();
  }

  /* ------------------------------------------------------------------ push */

  Future<void> push() {
    _pushTimer?.cancel();
    _pushTimer = null;
    if (!_signedIn || _api == null) return Future.value();
    final running = _pushing;
    if (running != null) {
      _pushAgain = true;
      return running.then((_) => _pushing ?? Future.value());
    }
    late final Future<void> p;
    p = _doPush().whenComplete(() {
      if (identical(_pushing, p)) _pushing = null;
      if (_pushAgain) {
        _pushAgain = false;
        push();
      }
    });
    _pushing = p;
    return p;
  }

  // What goes to the server: the copy as it is, minus the server's own notes, which forClient
  // never hands out and a client never sends.
  JMap _outgoing(JMap s) {
    final out = Map<String, dynamic>.of(s);
    out.remove('_unstamped');
    out.remove('_prior');
    return out;
  }

  Future<void> _doPush() async {
    for (var attempt = 0; attempt < 3; attempt++) {
      final sent = _s;
      _setStatus(SyncStatus.syncing);
      final PutResult r;
      try {
        r = await _api!.putData(_outgoing(sent), baseRev: _rev, baseWid: _wid, stamped: _stamp != null);
      } on ApiError catch (e) {
        _dirty = true;
        _save();
        _failed(e);
        return;
      }
      if (!_signedIn) return;
      switch (r) {
        case PutOk(:final rev, :final wid):
          _rev = rev;
          _wid = rev == null ? null : wid;
          _baseTs = _ts(sent);
          // A change made while the PUT was out is still owed (its `_ts` is past baseTs).
          _dirty = false;
          _confirmed();
          return;
        case PutConflict(:final rev, :final state):
          if (attempt == 2) {
            // A third refusal in a row: the copy stays owed and the next check takes it from there.
            _dirty = true;
            _save();
            _failed(ApiError(409, 'conflict', 'conflict', {'rev': rev}));
            return;
          }
          _mergeInto(_s, state, rev);
      }
    }
  }

  /* ------------------------------------------------------------------ pull */

  /// Asks the server for its copy and settles the difference (useStore pullState).
  Future<void> pull() {
    if (!_signedIn || _api == null) return Future.value();
    final running = _pulling;
    if (running != null) return running;
    late final Future<void> p;
    p = _doPull().whenComplete(() {
      if (identical(_pulling, p)) _pulling = null;
    });
    _pulling = p;
    return p;
  }

  Future<void> _doPull() async {
    // A push waiting in the debounce goes first: the server's answer then already includes it.
    if (_pushTimer != null) {
      await push();
    } else if (_pushing != null) {
      await _pushing;
    }
    if (!_signedIn) return;
    _setStatus(SyncStatus.syncing);
    final ({JMap? state, int rev, String? wid}) res;
    try {
      res = await _api!.getData();
    } on ApiError catch (e) {
      _failed(e);
      return;
    }
    if (!_signedIn) return;
    final state = res.state;
    final rev = res.rev;
    final local = _s;
    final dirty = _dirty;
    // No base yet: this device's first pull for this account.
    if (_rev == null) {
      if (dirty && state != null) {
        _mergeInto(local, state, rev);
        await push();
        return;
      }
      final restored = _restoredFor(local, state);
      if (restored != null) {
        _adopt(restored, rev);
        _confirmed();
      } else if (hasData(local)) {
        _rev = rev;
        _baseTs = 0;
        _wid = res.wid;
        await push();
      } else {
        _rev = rev;
        _baseTs = _ts(state);
        _wid = res.wid;
        _confirmed();
      }
      return;
    }
    // Whether the server moved, and whether its document descends from the one this copy last
    // synced (one that does not — the server's data went back in time — is merged, never taken).
    final wid = res.wid;
    final serverMoved = rev != _rev || (_wid != null && wid != null && wid != _wid);
    final wids = state?['_wids'];
    final descends = _wid == null || wid == null || wid == _wid || (wids is List && wids.contains(_wid));
    final changed = dirty || _localChanged;
    if (!serverMoved) {
      if (changed) {
        await push();
      } else {
        _confirmed();
      }
      return;
    }
    if (state == null) {
      _rev = rev;
      _wid = null;
      _baseTs = 0;
      if (hasData(local)) {
        await push();
      } else {
        _confirmed();
      }
      return;
    }
    if (!descends || changed) {
      _mergeInto(local, state, rev);
      await push();
      return;
    }
    final next = overlayDefaults(state);
    next['active'] = local['active'];
    _adopt(next, rev);
    _confirmed();
  }

  /// GET /api/data/rev, and a pull only when the server moved (or this copy owes a change).
  Future<void> checkRev() async {
    if (!_signedIn || _api == null) return;
    if (_pulling != null) return _pulling;
    if (_rev == null || _owes) return pull();
    final ({int rev, String? wid}) r;
    try {
      r = await _api!.getRev();
    } on ApiError catch (e) {
      if (e.isNetwork || e.isAuth) {
        _failed(e);
        return;
      }
      return pull(); // a server without the route: the full pull knows the old protocol
    }
    if (r.rev != _rev || (_wid != null && r.wid != null && r.wid != _wid)) return pull();
    _confirmed();
  }

  /// Polls [checkRev] every [pollInterval] while the app is in the foreground.
  void startPolling() {
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(pollInterval, (_) => checkRev());
  }

  void stopPolling() {
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  /* ------------------------------------------------------------------ settling */

  // restoredStateFor(local, remote, false): the server's copy replaces this one unless this one
  // holds data and is newer. The running workout is carried over.
  JMap? _restoredFor(JMap local, JMap? remote) {
    if (remote == null || (hasData(local) && _ts(remote) < _ts(local))) return null;
    final next = overlayDefaults(remote);
    if (truthy(local['active'])) next['active'] = local['active'];
    return next;
  }

  // The server's copy taken as this device's own, its stamp kept.
  void _adopt(JMap next, int rev) {
    final w = next['_wid'];
    _rev = rev;
    _wid = w is String ? w : null;
    _baseTs = _ts(next);
    _dirty = false;
    _persist(next, stamp: false);
  }

  // Both copies changed: merged, stamped as a change of this device's (so it reads as owed), and
  // held against the server's revision so the push that follows is conditional on exactly it.
  void _mergeInto(JMap local, JMap remote, int rev) {
    final merged = overlayDefaults(merge(clone(local) as JMap, clone(remote) as JMap));
    merged['active'] = local['active'];
    final w = remote['_wid'];
    _rev = rev;
    _wid = w is String ? w : null;
    _persist(merged);
  }

  void _confirmed() {
    _failures = 0;
    _retryTimer?.cancel();
    _retryTimer = null;
    lastError = null;
    lastSync = _clock();
    status = SyncStatus.idle;
    _save();
    _notify();
  }

  void _failed(ApiError e) {
    lastError = e;
    if (e.isAuth) {
      // The token is gone or revoked: back to sign-in, nothing local is lost.
      _signedIn = false;
      authExpired = true;
      _cancelTimers();
      stopPolling();
      status = SyncStatus.error;
      _session.clearToken().catchError((_) {});
      _save();
      _notify();
      return;
    }
    status = e.isNetwork ? SyncStatus.offline : SyncStatus.error;
    _scheduleRetry();
    _notify();
  }

  void _scheduleRetry() {
    if (backoff.isEmpty || !_signedIn) return;
    final d = backoff[_failures < backoff.length ? _failures : backoff.length - 1];
    _failures++;
    _retryTimer?.cancel();
    _retryTimer = Timer(d, () {
      _retryTimer = null;
      checkRev();
    });
  }

  void _setStatus(SyncStatus s) {
    if (status == s) return;
    status = s;
    _notify();
  }

  void _cancelTimers() {
    _pushTimer?.cancel();
    _pushTimer = null;
    _retryTimer?.cancel();
    _retryTimer = null;
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _cancelTimers();
    stopPolling();
    super.dispose();
  }
}
