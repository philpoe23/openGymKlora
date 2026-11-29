import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/engine/intake.dart';

void main() {
  group('the form document', () {
    test('a fresh form has every field, with the account name in', () {
      final a = freshIntake(name: 'Ana');
      expect(intakeGet(a, 'about.name'), 'Ana');
      expect((a['stage1'] as List).length, 6);
      expect(intakeGet(a, 'health.bp.meds.yes'), isNull);
    });

    test('a saved copy is laid over a fresh form, keeping fields it lacks', () {
      final a = intakeFrom({
        'about': {'name': 'Sam', 'dob': '1990-01-02'},
        'stage1': [false, false, true, false, false, false],
      });
      expect(intakeGet(a, 'about.name'), 'Sam');
      expect(intakeGet(a, 'emergency.phone'), '');
      expect(stage1Yes(a), [3]);
      expect(intakeFrom('junk', name: 'X')['about'], containsPair('name', 'X'));
    });

    test('get and set by dotted path, list indexes included', () {
      final a = freshIntake();
      intakeSet(a, 'health.bp.systolic', 120);
      intakeSet(a, 'stage1.2', true);
      expect(intakeGet(a, 'health.bp.systolic'), 120);
      expect(intakeGet(a, 'stage1.2'), true);
      expect(intakeGet(a, 'stage1.9'), isNull);
      expect(intakeGet(a, 'nope.deeper'), isNull);
    });
  });

  group('the APSS read-out', () {
    test('weighted minutes count vigorous twice', () {
      final a = freshIntake();
      intakeSet(a, 'activity.light.minutes', 60);
      intakeSet(a, 'activity.moderate.minutes', 30);
      intakeSet(a, 'activity.vigorous.minutes', 20);
      expect(weightedMinutes(a), 130);
    });

    test('BMI to one decimal; nothing without both numbers', () {
      expect(bmiOf(72, 170), 24.9);
      expect(bmiOf(72, null), isNull);
      expect(bmiOf(0, 170), isNull);
    });

    test('age counts whole years, birthday included', () {
      final now = DateTime(2026, 11, 29);
      expect(ageOn('1990-11-29', now), 36);
      expect(ageOn('1990-11-30', now), 35);
      expect(ageOn('', now), isNull);
    });
  });

  group('what each step needs', () {
    test('name, birth date, emergency contact, every stage 1 answer and a signature', () {
      final a = freshIntake();
      expect(firstUnfinished(a), IntakeStep.about);
      intakeSet(a, 'about.name', 'Sam');
      intakeSet(a, 'about.dob', '1990-01-01');
      expect(firstUnfinished(a), IntakeStep.emergency);
      intakeSet(a, 'emergency.name', 'Jo');
      intakeSet(a, 'emergency.phone', '0400');
      expect(firstUnfinished(a), IntakeStep.screening);
      for (var i = 0; i < 6; i++) {
        intakeSet(a, 'stage1.$i', i == 5);
      }
      expect(firstUnfinished(a), IntakeStep.agreement, reason: 'goals, training and stage 2 are optional');
      for (final k in ['agreed', 'adult', 'accurate']) {
        intakeSet(a, 'consent.$k', true);
      }
      expect(intakeProblem(a, IntakeStep.agreement), contains('Sign'));
      intakeSet(a, 'consent.signature', 'Sam');
      expect(firstUnfinished(a), isNull);
    });
  });
}
