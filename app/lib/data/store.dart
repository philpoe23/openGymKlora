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
import '../engine/training_week.dart';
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

/// Merges a coach's plan bundle into the state (plan-share parsePlan + mergePlan, through
/// [AppStore.update]); resolves to the number of routines added. A [week] (weekday '0'..'6' → the
/// bundle's routine ids) replaces the week; null leaves it alone. Production: app_wiring
/// addPlanFor. Throws (a FormatException) for a bundle that is not a plan, before any change.
typedef PlanAdder = Future<int> Function(JMap bundle, {Map<String, List<String>>? week});

/// What [AppStore.applyAssignments] did: the assignments it put into the plan just now (oldest
/// first), and the errors of those it could not.
typedef AppliedPrograms = ({List<JMap> applied, List<Object> errors});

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

/// A form sent ([AppStore.submitForm]): the stored response, the server's `onboarded` (null when it
/// does not say) and its `screening` read-out (`{seekGuidance, minutes}`, or null).
typedef FormSent = ({JMap response, bool? onboarded, JMap? screening});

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

  Map<String, String> _videos = const {};
  Map<String, List<String>> _howto = const {};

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

  /// The trainer's own video link per exercise id (GET /api/exercise-videos), shown in place of
  /// the built-in demo. Read-only; see [refreshVideos] and [applyVideo].
  Map<String, String> get videos => _videos;

  /// The trainer's video link for exercise [id], or null.
  String? videoFor(dynamic id) => id == null ? null : _videos['$id'];

  /// The trainer's own "How to" steps per exercise id (the `howto` of GET /api/exercise-videos),
  /// shown in place of the built-in ones. Read-only; see [refreshVideos] and [applyHowto].
  Map<String, List<String>> get howto => _howto;

  /// The trainer's steps for exercise [id], or null (the built-in steps then).
  List<String>? howtoFor(dynamic id) => id == null ? null : _howto['$id'];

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
      _videos = Map.unmodifiable(await _session.loadVideos());
      _howto = Map.unmodifiable(await _session.loadHowto());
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
      await refreshVideos();
    } else {
      _server = sess.server;
      user = sess.user;
      _notify();
    }
  }

  /// True while the signed-in account has no e-mail yet (the server's `needsEmail`).
  bool get needsEmail => user?['needsEmail'] == true;

  /// Adds the sign-in e-mail to an account that has none, then re-reads the account.
  Future<void> addEmail(String email, String password) async {
    final api = _api;
    if (!_signedIn || api == null) throw const ApiError(401, 'auth', 'You’re not signed in.');
    await api.addEmail(email, password);
    // The e-mail is saved now. If re-reading the account fails, say so locally rather than
    // reporting a failed save; the next boot's /api/me reconciles.
    JMap? fresh;
    try {
      final u = (await api.me())['user'];
      if (u is Map) fresh = asMap(u);
    } catch (_) {/* the save went through */}
    user = fresh ?? ({...?user}..remove('needsEmail'));
    await _session.saveUser(user);
    _notify();
  }

  /// Whether the account still lacks what sign-up asks for (a Google or older account): the app
  /// asks for it before the onboarding forms.
  bool get needsProfile =>
      user != null && user!['admin'] != true && [user!['firstName'], user!['lastName'], user!['dob'], user!['phone']].any((v) => v is! String || v.isEmpty);

  /// Saves first and last name, date of birth (YYYY-MM-DD) and phone (POST /api/me/profile).
  Future<void> saveProfile(String firstName, String lastName, String dob, String phone) async {
    final api = _api;
    if (!_signedIn || api == null) throw const ApiError(401, 'auth', 'You’re not signed in.');
    final u = (await api.saveProfile(firstName, lastName, dob, phone))['user'];
    user = u is Map ? asMap(u) : {...?user, 'firstName': firstName, 'lastName': lastName, 'dob': dob, 'phone': phone};
    await _session.saveUser(user);
    _notify();
  }

  Future<void> signInPassword(String server, String name, String pw) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.loginPassword(name, pw);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  /// Creates a client account (POST /api/register/password) and signs it in. [dob] is YYYY-MM-DD.
  Future<void> register(String server, String firstName, String lastName, String dob, String phone, String email, String pw) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.registerPassword(firstName, lastName, dob, phone, email, pw);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  Future<void> signInPair(String server, String code) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.pairRedeem(code);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  /// Signs in with the ID token Google issued on this phone (POST /api/login/google). [code] is an
  /// invite code, for an invite-only server's 403 `invite`.
  Future<void> signInGoogle(String server, String idToken, {String? code}) async {
    final base = _base(server);
    final api = _makeApi(base, null);
    final r = await api.loginGoogle(idToken, code: code);
    await _completeSignIn(base, api, r['token'] as String, asMap(r['user']));
  }

  /// [server]'s public config (GET /api/config), or null when it cannot be read.
  Future<JMap?> serverConfig(String server) async {
    final base = Api.normalizeBase(server);
    if (base == null) return null;
    try {
      return await _makeApi(base, null).config();
    } catch (_) {
      return null;
    }
  }

  String _base(String server) {
    final b = Api.normalizeBase(server);
    if (b == null) throw const ApiError(0, 'bad-url', 'That is not a server address.');
    return b;
  }

  Future<void> _completeSignIn(String base, Api api, String token, JMap u) async {
    api.token = token;
    // The app is for clients. A trainer's (admin) account signs in on the website: the session
    // just made is closed again and never saved, and nothing on this phone changes.
    if (u['admin'] == true) {
      try {
        await api.logout();
      } catch (_) {/* not saved either way */}
      throw const ApiError(403, 'staff-account', 'This is a staff account — please sign in on the Klora website.');
    }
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
    _goals = null;
    _goalsTrainer = null;
    _trainerName = null;
    _forms = null;
    _onboarded = null;
    _save();
    _notify();
    await pull();
    await refreshVideos();
  }

  /* ------------------------------------------------------------------ the trainer's videos */

  /// Reads the trainer's video links and "How to" steps again (after sign-in, on boot, on a
  /// realtime `connect`) and keeps them for the next start. Never throws: a failure keeps what is
  /// already held.
  Future<void> refreshVideos() async {
    final api = _api;
    if (!_signedIn || api == null) return;
    try {
      final r = await api.exerciseExtras();
      if (!_signedIn || !identical(api, _api)) return;
      _setVideos(r.videos);
      _setHowto(r.howto);
    } catch (_) {/* a server without the route, or offline: keep what is held */}
  }

  /// One exercise's steps changed (the realtime `howto` event, `{id, steps}`; null or no steps
  /// goes back to the built-in ones).
  void applyHowto(dynamic data) {
    if (data is! Map || data['id'] == null) return;
    final id = '${data['id']}';
    final steps = Api.howtoSteps(data['steps']);
    final next = Map<String, List<String>>.of(_howto);
    if (steps != null) {
      next[id] = steps;
    } else {
      next.remove(id);
    }
    _setHowto(next);
  }

  void _setHowto(Map<String, List<String>> h) {
    if (h.length == _howto.length && h.entries.every((e) => listEquals(e.value, _howto[e.key]))) return;
    _howto = Map.unmodifiable(h);
    _session.saveHowto(_howto).catchError((_) {});
    _notify();
  }

  /// One link changed (the realtime `videos` event, `{id, url}`; a null or empty url removes it).
  void applyVideo(dynamic data) {
    if (data is! Map || data['id'] == null) return;
    final id = '${data['id']}';
    final url = data['url'];
    final next = Map<String, String>.of(_videos);
    if (url is String && Api.isWebLink(url)) {
      next[id] = url;
    } else {
      next.remove(id);
    }
    _setVideos(next);
  }

  void _setVideos(Map<String, String> v) {
    if (mapEquals(v, _videos)) return;
    _videos = Map.unmodifiable(v);
    _session.saveVideos(_videos).catchError((_) {});
    _notify();
  }

  /* ------------------------------------------------------------------ PB goals */

  // Klora: PB goals (engine/goals.dart) live in the coaching record on the server, not in the
  // state document: the trainer sets some, the client their own. Every read of GET
  // /api/client/training hands its goals in through [applyTraining] (Home's coach card, the
  // Coach tab), and the realtime `goal` event re-reads them ([refreshGoals]).
  List<JMap>? _goals;
  String? _goalsTrainer;

  /// The client's goals as the server last listed them; null until read (or on a server from
  /// before goals).
  List<JMap>? get goals => _goals;

  /// The trainer's name from the same read, or null.
  String? get goalsTrainer => _goalsTrainer;

  /// Keeps the goals of a GET /api/client/training answer. One without `goals` (a server from
  /// before them) changes nothing.
  void applyTraining(dynamic training) {
    if (training is! Map) return;
    final trainer = training['trainer'];
    final name = trainer is Map && trainer['name'] is String && (trainer['name'] as String).trim().isNotEmpty ? trainer['name'] as String : null;
    if (training.containsKey('trainer') && name?.trim() != _trainerName) {
      _trainerName = name?.trim();
      if (training['goals'] is! List) _notify();
    }
    if (training['goals'] is! List) return;
    _goals = [for (final g in training['goals'] as List) if (g is Map) asMap(g)];
    _goalsTrainer = name;
    _notify();
  }

  /// Reads the goals again (GET /api/client/training). Never throws: a failure keeps what is held.
  Future<void> refreshGoals() async {
    final api = _api;
    if (!_signedIn || api == null) return;
    try {
      final d = await api.clientTraining();
      if (!_signedIn || !identical(api, _api)) return;
      applyTraining(d);
    } catch (_) {/* offline: keep what is held */}
  }

  /// Adds a goal, or replaces one of the client's own by its id (POST /api/client/goal). Throws
  /// the server's refusal as an [ApiError] (its message is the server's `error`).
  Future<void> saveGoal(JMap goal) async {
    final api = _api;
    if (!_signedIn || api == null) throw const ApiError(401, 'auth', 'You’re not signed in.');
    final r = await api.setGoal(goal);
    final saved = r['goal'] is Map ? asMap(r['goal']) : null;
    if (saved != null && identical(api, _api)) {
      final list = [...?_goals];
      final i = list.indexWhere((g) => g['id'] == saved['id']);
      if (i >= 0) {
        list[i] = saved;
      } else {
        list.add(saved);
      }
      _goals = list;
      _notify();
    }
    await refreshGoals();
  }

  /// Deletes one of the client's own goals (POST /api/client/goal/delete). Throws the server's
  /// refusal as an [ApiError].
  Future<void> deleteGoal(String id) async {
    final api = _api;
    if (!_signedIn || api == null) throw const ApiError(401, 'auth', 'You’re not signed in.');
    await api.deleteGoal(id);
    if (identical(api, _api) && _goals != null) {
      _goals = [for (final g in _goals!) if (g['id'] != id) g];
      _notify();
    }
    await refreshGoals();
  }

  /* ------------------------------------------------------------------ the trainer's forms */

  // Klora: the forms the trainer builds on the web (api/forms.js) and clients fill in here. The
  // list is read on the same occasions as the goals (Home's coach card, the Coach tab), and again
  // on the realtime `forms` (the list changed) and `form` (an answer was sent) events.
  List<JMap>? _forms;
  bool? _onboarded;
  String? _trainerName;

  /// The trainer's published forms, each with the client's last answer (`last`); null until read,
  /// empty on a server from before the forms (GET /api/client/forms is a 404 there). The
  /// onboarding ones (`onboarding: true`) come first, in the order they are filled in.
  List<JMap>? get forms => _forms;

  /// Whether the client has sent every onboarding form once (the server's `onboarded`); null until
  /// the forms are read. Once true, onboarding forms are just forms: a new one does not gate them.
  bool? get onboarded => _onboarded;

  /// The trainer's name from the last GET /api/client/training, or null (no trainer, or not read).
  String? get trainerName => _trainerName;

  /// Reads the forms again (GET /api/client/forms). Never throws: a 404 (an older server) is no
  /// forms; any other failure keeps what is held. True when the list was read (a 404 included).
  Future<bool> refreshForms() async {
    final api = _api;
    if (!_signedIn || api == null) return false;
    ({List<JMap> forms, bool onboarded}) got;
    try {
      got = await api.forms();
    } on ApiError catch (e) {
      if (e.status != 404) return false;
      got = (forms: const [], onboarded: false);
    } catch (_) {
      return false;
    }
    if (!_signedIn || !identical(api, _api)) return false;
    _forms = List.unmodifiable(got.forms);
    _onboarded = got.onboarded;
    _notify();
    return true;
  }

  /// Sends the answers to form [formId] (POST /api/client/form/submit) and returns the stored
  /// response, with the server's `onboarded` (kept, see [onboarded]) and `screening` read-out
  /// (`{seekGuidance, minutes}`, or null when the form has no screening questions). Throws the
  /// server's refusal as an [ApiError]: a 400 names the field at fault; a 404 (the form was
  /// unpublished or deleted) also reads the list again, so it drops off.
  Future<FormSent> submitForm(String formId, JMap answers) async {
    final api = _api;
    if (!_signedIn || api == null) throw const ApiError(401, 'auth', 'You’re not signed in.');
    final JMap r;
    try {
      r = await api.submitForm(formId, answers);
    } on ApiError catch (e) {
      if (e.status == 404) unawaited(refreshForms());
      rethrow;
    }
    final response = r['response'] is Map ? asMap(r['response']) : <String, dynamic>{};
    final onboarded = r['onboarded'] is bool ? r['onboarded'] as bool : null;
    final screening = r['screening'] is Map ? asMap(r['screening']) : null;
    if (onboarded != null && identical(api, _api)) _onboarded = onboarded;
    if (identical(api, _api) && _forms != null) {
      _forms = List.unmodifiable([
        for (final f in _forms!)
          if (f['id'] == formId)
            {...f, 'last': {'id': response['id'], 'at': response['at'] ?? _now, 'answers': response['answers'] ?? answers}}
          else
            f,
      ]);
      _notify();
    }
    await refreshForms();
    return (response: response, onboarded: onboarded, screening: screening);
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
    _videos = const {};
    _howto = const {};
    _goals = null;
    _goalsTrainer = null;
    _trainerName = null;
    _forms = null;
    _onboarded = null;
    _unapplicable.clear();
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

  /* ------------------------------------------------------------------ the coach's programs */

  // A program the trainer assigns is set, not offered: the app puts every assignment the server
  // still lists as not accepted into the plan by itself, oldest first, then tells the server
  // (POST /api/client/assignment/accept). Idempotent by the ids applied, kept in the state
  // document itself (`S.coachApplied`), so the mark is cached and synced with the routines it
  // stands for: an id held there is never merged again, only its accept is retried. Runs are
  // chained, so two refreshes that race apply one after the other, the second seeing the first's
  // ids. A "N days a week" program leaves `S.coachPick` behind — `{id, days, routines, name,
  // coach?}`, the new routines in program order — until the person picks the weekdays
  // ([setPickedWeek]).

  /// The state key holding the ids of the assignments already applied (newest last).
  static const kApplied = 'coachApplied';

  /// The state key holding the weekday pick a "N days a week" program is waiting for.
  static const kPick = 'coachPick';

  /// How many applied ids are kept (the server keeps at most 100 assignments).
  static const appliedCap = 200;

  Future<void> _applyChain = Future.value();

  // Assignments whose bundle failed to apply in this run of the app: not tried again until the
  // next start, so a broken bundle is not an error on every refresh.
  final Set<String> _unapplicable = {};

  /// The ids of the coach's assignments already in this plan.
  List<String> get appliedAssignments => [for (final id in asList(_s[kApplied])) if (id is String) id];

  /// The weekday pick a "N days a week" program waits for, or null: `{id, days, routines, name,
  /// coach?}`.
  JMap? get pendingWeekPick {
    final p = _s[kPick];
    if (p is! Map) return null;
    final days = p['days'];
    if (days is! num || days < 1 || days > 7) return null;
    return asMap(p);
  }

  /// Puts every assignment of [training] (GET /api/client/training) that is not accepted yet into
  /// the plan through [add], oldest first, and accepts it. One already applied is only accepted
  /// (again). Never throws: what could not be applied comes back in `errors`.
  Future<AppliedPrograms> applyAssignments(dynamic training, PlanAdder add) {
    final run = _applyChain.then((_) => _applyAll(training, add));
    _applyChain = run.then((_) {}, onError: (_) {});
    return run;
  }

  Future<AppliedPrograms> _applyAll(dynamic training, PlanAdder add) async {
    final applied = <JMap>[];
    final errors = <Object>[];
    final api = _api;
    if (!_signedIn || api == null) return (applied: applied, errors: errors);
    // Never on a copy that has not met the server yet: the program may already be in the
    // account's state (applied on another device, or before a reinstall).
    if (_rev == null) await pull();
    if (!_signedIn || !identical(api, _api) || _rev == null) return (applied: applied, errors: errors);
    final list = asList(at(training, 'assignments'));
    final open = <({JMap a, int i})>[
      for (var i = 0; i < list.length; i++)
        if (list[i] is Map && list[i]['id'] is String && !truthy(list[i]['accepted'])) (a: asMap(list[i]), i: i),
    ];
    // Oldest first: by `at`, and in reverse list order (the server lists newest first) on a tie.
    open.sort((x, y) {
      final c = numOr(x.a['at'], 0).compareTo(numOr(y.a['at'], 0));
      return c != 0 ? c : y.i.compareTo(x.i);
    });
    final trainer = at(training, 'trainer');
    final coach = trainer is Map && trainer['name'] is String && (trainer['name'] as String).trim().isNotEmpty
        ? (trainer['name'] as String).trim()
        : null;
    for (final (:a, i: _) in open) {
      final id = a['id'] as String;
      if (!appliedAssignments.contains(id)) {
        if (_unapplicable.contains(id)) continue;
        try {
          await _applyOne(a, add, coach);
        } catch (e) {
          _unapplicable.add(id);
          errors.add(e);
          continue;
        }
        applied.add(a);
      }
      if (!_signedIn || !identical(api, _api)) break;
      try {
        await api.acceptAssignment(id);
      } catch (_) {/* applied here either way; accepted on the next refresh */}
    }
    return (applied: applied, errors: errors);
  }

  Future<void> _applyOne(JMap a, PlanAdder add, String? coach) async {
    final id = a['id'] as String;
    final raw = a['bundle'];
    final bundle = withRoutineIds(raw is Map ? asMap(raw) : <String, dynamic>{});
    final sched = assignmentSchedule(a);
    final week = sched?['mode'] == 'days' ? cleanWeek(sched!['week']) : null;
    Set<dynamic> ids() => {for (final r in asList(_s['routines'])) at(r, 'id')};
    final before = ids();
    await add(bundle, week: week);
    // The routines just added, in program order (mergePlan appends them as the bundle lists them).
    final added = [
      for (final r in asList(_s['routines']))
        if (r is Map && r['id'] is String && !before.contains(r['id']) && r['ex'] is List) r['id'] as String,
    ];
    update((s) {
      final done = [for (final x in asList(s[kApplied])) if (x is String && x != id) x, id];
      s[kApplied] = done.length > appliedCap ? done.sublist(done.length - appliedCap) : done;
      if (sched?['mode'] == 'perWeek' && added.isNotEmpty) {
        s[kPick] = <String, dynamic>{
          'id': id,
          'days': sched!['days'],
          'routines': added,
          'name': a['name'] is String ? a['name'] : 'Program',
          'coach': ?coach,
        };
      } else if (week != null) {
        s.remove(kPick); // a pinned week replaces the one still to be picked
      }
    });
  }

  /// The weekdays picked for [pendingWeekPick] (getDay() numbers): the program's days go onto
  /// them in order, Monday first ([weekForDays]), replacing the week's weekdays, and the pick is
  /// done. Routines removed since are left out.
  void setPickedWeek(Iterable<int> weekdays) {
    final pick = pendingWeekPick;
    if (pick == null) return;
    final have = {for (final r in asList(_s['routines'])) at(r, 'id')};
    final days = [for (final id in asList(pick['routines'])) if (id is String && have.contains(id)) id];
    final week = weekForDays(days, weekdays);
    update((s) {
      s.remove(kPick);
      if (days.isEmpty) return;
      final w = <String, dynamic>{
        if (s['week'] is Map)
          for (final kv in (s['week'] as Map).entries) '${kv.key}': kv.value,
      };
      for (final d in mondayFirst) {
        w.remove('$d');
      }
      w.addAll(week);
      s['week'] = w;
    });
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
