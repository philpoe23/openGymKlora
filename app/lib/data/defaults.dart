// The state document's defaults: a port of `DEF` (and `freshState`) in
// frontend/src/store/useStore.js. A loaded copy is always DEF overlaid with what was saved
// (`Object.assign(clone(DEF), saved)`), so a key the profile never wrote reads as its default and
// every key it did write — known to this app or not — is kept as it came.
//
// Keep in step with DEF: a key added there should be added here.

import '../engine/js.dart';

/// `WC_DEFAULT` of frontend/src/lib/workout-controls.js.
const Map<String, dynamic> wcDefault = {
  'steppers': true,
  'setShortcuts': false,
  'pairButtons': false,
  'exerciseButtons': false,
  'exerciseChips': true,
  'swipeSets': true,
};

/// `DEFAULT_TEMPLATE_ID` of frontend/src/lib/structuralBalanceTemplates.js.
const String defaultTemplateId = 'poliquin';

/// A fresh copy of `DEF` (every call returns new, mutable maps and lists).
JMap defaultState() => <String, dynamic>{
      'unit': 'kg', 'restSec': 90, 'restPauseSec': 15, 'sound': true, 'soundOnSilent': false,
      'vibrateOnSilent': false, 'timerFlash': false, 'timedSetOvertime': false, 'keepAwake': true,
      'lang': 'en',
      'theme': 'light', 'accent': 'pink', 'body': 'male', 'targetW': null,
      'bodyweight': <dynamic>[], 'routines': <dynamic>[], 'week': <String, dynamic>{}, 'dayPlan': <String, dynamic>{},
      'dayNotes': <String, dynamic>{},
      'measurements': <dynamic>[], 'measurementEnabled': null, 'customMeasurements': <dynamic>[],
      'queue': null,
      'rotation': null,
      'scheduleMode': null,
      'exWeights': <String, dynamic>{}, 'workouts': <dynamic>[], 'active': null, 'customEx': <dynamic>[], 'gifSize': 'full',
      'heatmapMetric': 'time',
      'workoutView': 'cards',
      'collapseCompleted': false,
      'exerciseView': 'list',
      'wc': Map<String, dynamic>.of(wcDefault),
      'hints': <String, dynamic>{},
      'reminder': <String, dynamic>{'on': false, 'time': '08:00', 'tz': null, 'nudge': false, 'tone': 'friendly'},
      'effort': null, 'autoBackup': false,
      'equipProfiles': <dynamic>[], 'activeEquipId': null, 'equipFilterOn': false,
      'exNotes': <String, dynamic>{},
      'favEx': <dynamic>[],
      'weekStart': 1,
      'wdec': 1,
      'speedUnit': null,
      'barWeights': <String, dynamic>{},
      'plates': <String, dynamic>{},
      'loadKind': <String, dynamic>{},
      'dbLoad': <String, dynamic>{},
      'dumbbells': <String, dynamic>{},
      'gymCards': <dynamic>[],
      'lastGymCardId': null,
      'checkIn': true,
      'showWeightCard': true,
      'weighIn': true,
      'connStatus': true,
      'shareMap': true,
      'connLocal': true,
      'startFrom': 'plan',
      'enParens': <String, dynamic>{},
      'enOnly': <String, dynamic>{},
      'logRef': 'last',
      'balanceTemplate': defaultTemplateId, 'balanceOverrides': <String, dynamic>{},
    };

/// `freshState()`: a copy started from nothing on this device — weigh-in off, small exercise
/// animations, and the language marked as never picked (`langAuto`). The web detects an RTL
/// browser language here; the app's UI is English for v1, so `lang` stays 'en'.
JMap freshState() {
  final s = defaultState();
  s['lang'] = 'en';
  s['langAuto'] = true;
  s['weighIn'] = false;
  s['gifSize'] = 'mini';
  return s;
}

/// `Object.assign(clone(DEF), saved)`: DEF's keys first, then every key of [saved] over them.
JMap overlayDefaults(JMap saved) {
  final s = defaultState();
  for (final e in saved.entries) {
    s[e.key] = clone(e.value);
  }
  return s;
}
