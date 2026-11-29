// The onboarding forms: Klora's Client Consultation Form and the Adult Pre-Exercise Screening
// System (APSS V2, 2019). The answers are one JSON document, in the shape api/intake.js keeps
// (`sanitize` there is the authority; this side only fills it in and reads the APSS rules off it
// for the client as they go).

import 'js.dart';

const kIntakeDays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const kIntakeDayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const kIntakeLengths = ['<30', '30-45', '45-60', '>60'];

/// The six APSS stage 1 questions, in the form's order (api/intake.js STAGE1).
const kStage1 = [
  'Has a doctor ever told you that you have a heart condition, or have you ever had a stroke?',
  'Do you ever get unexplained pain or discomfort in your chest, at rest or during exercise?',
  'Do you ever feel faint, dizzy or lose your balance during exercise?',
  'Have you had an asthma attack that needed immediate medical attention in the last 12 months?',
  'If you have diabetes (type 1 or 2), have you had trouble controlling your blood sugar in the last 3 months?',
  'Do you have any other condition that may need special consideration for you to exercise?',
];

/// The Klora Fitness participation agreement, as on page 3 of the consultation form.
const kAgreement = [
  'The ‘Trainer’ means the Australian Registered Business individual fitness professional.',
  'The ‘Activity’ means the participation in personal/group strength, fitness and conditioning training, and general advice.',
  'I acknowledge that it is a condition of participating in this activity that I do so at my own risk. I accept all risks and '
      'thereby indemnify and release the Trainer, their agents, affiliates, employees, members, sponsors, promoters, and any person '
      'or body directly and indirectly associated with the Trainer, against all liability (including liability for their negligence '
      'and the negligence of others), claims, demands, and proceedings arising out of or connected with my participation, binding my '
      'successors, executors, personal representatives and assigns. I acknowledge that participating in this activity may involve a '
      'risk of serious injury or even death from various causes including over-exertion, dehydration, equipment failure, and '
      'accidents with equipment and surroundings. I recognise the difficulties associated with the Activity and attest I am '
      'physically fit to participate safely in the Activity and that a qualified medical practitioner has not advised me otherwise.',
  'I understand the demanding physical nature of this Activity. I am not aware of any medical condition, injury, or impairment '
      'that will be detrimental to my health if I participate in this Activity.',
  'In the event that I become aware of any medical condition, injury, or impairment that may be detrimental to my health if I '
      'participate in this Activity, my Trainer will be immediately informed.',
  'By continuing to participate in this activity, I accept the risks despite these conditions and am still, and will always be, '
      'under the terms of this agreement.',
];

/// [v] with every map a `Map<String, dynamic>` and every list a `List<dynamic>`, so any answer can
/// be written into it (a literal's inferred `Map<String, Null>` takes nothing but null).
dynamic _loose(dynamic v) => v is Map
    ? <String, dynamic>{for (final e in v.entries) '${e.key}': _loose(e.value)}
    : v is List
        ? <dynamic>[for (final x in v) _loose(x)]
        : v;

/// An empty form, with what the account already knows filled in.
JMap freshIntake({String? name}) => _loose(_fresh(name)) as JMap;

Map<String, Object?> _fresh(String? name) => {
  'v': 1,
  'about': {'name': name ?? '', 'dob': '', 'sex': null, 'email': '', 'phone': ''},
  'emergency': {'name': '', 'phone': '', 'relationship': ''},
  'stage1': List<dynamic>.filled(6, null),
  'stage1Details': '',
  'activity': {
    'light': {'sessions': null, 'minutes': null},
    'moderate': {'sessions': null, 'minutes': null},
    'vigorous': {'sessions': null, 'minutes': null},
  },
  'health': {
    'family': <dynamic>[],
    'smoking': {'yes': null, 'details': ''},
    'weightKg': null,
    'heightCm': null,
    'waistCm': null,
    'bp': {'yes': null, 'details': '', 'systolic': null, 'diastolic': null, 'meds': {'yes': null, 'details': ''}},
    'cholesterol': {
      'yes': null, 'details': '', 'total': null, 'hdl': null, 'ldl': null, 'triglycerides': null,
      'meds': {'yes': null, 'details': ''},
    },
    'glucose': {'yes': null, 'details': '', 'fasting': null, 'meds': {'yes': null, 'details': ''}},
    'medication': {'yes': null, 'details': ''},
    'hospital': {'yes': null, 'details': ''},
    'pregnancy': {'yes': null, 'details': ''},
    'musculoskeletal': {'yes': null, 'details': ''},
  },
  'goals': {
    'improve': '', 'where': '', 'why': '', 'when': '',
    'feelNow': '', 'feelWant': '', 'feelMissed': '',
    'habits': '', 'change': '', 'help': '',
  },
  'training': {
    'daysPerWeek': null, 'days': <dynamic>[], 'times': '', 'length': null,
    'favourite': '', 'leastFavourite': '', 'thinking': '', 'pastCoach': '', 'ideal': '', 'other': '',
  },
  'consent': {'agreed': false, 'adult': false, 'accurate': false, 'signature': ''},
};

/// [saved] (a draft, or answers the server holds) laid over a fresh form, so every field exists
/// even when the saved copy is from an older shape.
JMap intakeFrom(dynamic saved, {String? name}) {
  final base = freshIntake(name: name);
  if (saved is Map) _overlay(base, asMap(saved));
  return base;
}

void _overlay(JMap into, JMap from) {
  for (final e in from.entries) {
    final cur = into[e.key];
    if (cur is Map && e.value is Map) {
      _overlay(asMap(cur), asMap(e.value));
    } else if (e.value != null || !into.containsKey(e.key)) {
      into[e.key] = _loose(e.value);
    }
  }
}

/// The value at a dotted [path] (`health.bp.systolic`; a list index is a number segment).
dynamic intakeGet(JMap a, String path) {
  dynamic cur = a;
  for (final k in path.split('.')) {
    if (cur is Map) {
      cur = cur[k];
    } else if (cur is List) {
      final i = int.tryParse(k);
      cur = i != null && i >= 0 && i < cur.length ? cur[i] : null;
    } else {
      return null;
    }
  }
  return cur;
}

/// Sets the value at a dotted [path], making the maps on the way.
void intakeSet(JMap a, String path, dynamic v) {
  final keys = path.split('.');
  dynamic cur = a;
  for (var n = 0; n < keys.length - 1; n++) {
    final k = keys[n];
    if (cur is List) {
      cur = cur[int.parse(k)];
      continue;
    }
    final m = cur as Map;
    if (m[k] is! Map && m[k] is! List) m[k] = <String, dynamic>{};
    cur = m[k];
  }
  final last = keys.last;
  if (cur is List) {
    cur[int.parse(last)] = v;
  } else {
    (cur as Map)[last] = v;
  }
}

num? _n(dynamic v) => v is num ? v : null;

/// APSS question 7: (light + moderate) + 2 × vigorous minutes a week.
num weightedMinutes(JMap a) =>
    (_n(intakeGet(a, 'activity.light.minutes')) ?? 0) +
    (_n(intakeGet(a, 'activity.moderate.minutes')) ?? 0) +
    2 * (_n(intakeGet(a, 'activity.vigorous.minutes')) ?? 0);

/// Body mass index to one decimal, or null without both numbers.
double? bmiOf(num? kg, num? cm) {
  if (kg == null || cm == null || kg <= 0 || cm <= 0) return null;
  final b = kg / ((cm / 100) * (cm / 100));
  return (b * 10).round() / 10;
}

/// Whole years from a YYYY-MM-DD birth date to [now].
int? ageOn(String? dob, DateTime now) {
  final d = dob == null ? null : DateTime.tryParse(dob);
  if (d == null) return null;
  var age = now.year - d.year;
  if (now.month < d.month || (now.month == d.month && now.day < d.day)) age--;
  return age >= 0 && age < 130 ? age : null;
}

/// Stage 1 numbers (1–6) answered "yes".
List<int> stage1Yes(JMap a) {
  final s = a['stage1'];
  if (s is! List) return const [];
  return [for (var i = 0; i < s.length; i++) if (s[i] == true) i + 1];
}

String _t(JMap a, String p) => (intakeGet(a, p) as String? ?? '').trim();

/// The steps of the flow, in order; [intakeProblem] names what a step still needs.
enum IntakeStep { welcome, about, emergency, screening, activity, health, goals, training, agreement }

/// What keeps [step] from being finished, or null when it can be left.
String? intakeProblem(JMap a, IntakeStep step) {
  switch (step) {
    case IntakeStep.about:
      if (_t(a, 'about.name').isEmpty) return 'Add your full name.';
      if (_t(a, 'about.dob').isEmpty) return 'Add your date of birth.';
      return null;
    case IntakeStep.emergency:
      if (_t(a, 'emergency.name').isEmpty || _t(a, 'emergency.phone').isEmpty) {
        return 'Add someone we can call in an emergency, with their phone number.';
      }
      return null;
    case IntakeStep.screening:
      final s = a['stage1'];
      if (s is! List || s.length < 6 || s.any((x) => x is! bool)) return 'Answer yes or no to each question.';
      return null;
    case IntakeStep.agreement:
      if (intakeGet(a, 'consent.agreed') != true) return 'Tick that you’ve read and accept the agreement.';
      if (intakeGet(a, 'consent.adult') != true) return 'Tick that you’re 18 or older.';
      if (intakeGet(a, 'consent.accurate') != true) return 'Tick that your answers are correct.';
      if (_t(a, 'consent.signature').isEmpty) return 'Sign by typing your full name.';
      return null;
    default:
      return null;
  }
}

/// The first step that is not finished, or null when the form can be sent.
IntakeStep? firstUnfinished(JMap a) {
  for (final s in IntakeStep.values) {
    if (intakeProblem(a, s) != null) return s;
  }
  return null;
}
