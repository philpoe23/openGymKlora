// Where the engine meets the app store. The store (lib/data/store.dart) takes the state merge and
// the change stamp as functions so it stays testable without the engine; production passes the
// ports of lib/sync-merge.js here.

import 'data/cache.dart';
import 'data/session.dart';
import 'data/store.dart';
import 'engine/js.dart';
import 'engine/plan_share.dart';
import 'engine/sync_merge.dart';
import 'ui/shell.dart';

/// lib/sync-merge.js mergeStates: this phone's copy and the server's, combined.
JMap engineMerge(JMap mine, JMap theirs) => asMap(mergeStates(mine, theirs));

/// lib/sync-merge.js stampChange: stamps what a change touched and returns the copy's new `_ts`.
int engineStamp(JMap prev, JMap next, int now) =>
    stampChange(prev, next, now).toInt();

/// The production store, with the engine plugged in.
AppStore buildAppStore() => AppStore(
  session: SessionStore(SecureKeyValue()),
  cache: StateCache(),
  merge: engineMerge,
  stamp: engineStamp,
);

/// Kept for callers that build their own store (tests): plugs the merge in after the fact.
void wireEngine(AppStore s) => s.merge = engineMerge;

/// How a program the trainer set goes into the plan (Coaching.jsx `add`; applied by
/// AppStore.applyAssignments): the trainer's bundle is read in the
/// profile's unit (lib/plan-share.js parsePlan) and merged as new routines (mergePlan, which edits
/// the state in place). With a `week` (the assignment's training week), that week replaces the
/// person's (mergePlan schedule: true, which points it at the new routines). A file that is not a
/// plan throws a [FormatException] whose text is the reason, before anything changes. Returns how
/// many routines were added.
AddPlan addPlanFor(AppStore store) => (JMap raw, {Map<String, List<String>>? week}) async {
  final bundle = parsePlan(week == null ? raw : {...raw, 'week': week}, or(store.S['unit'], 'kg'));
  store.update((s) => mergePlan(s, bundle, schedule: week != null));
  return bundle['routineCount'] as int;
};
