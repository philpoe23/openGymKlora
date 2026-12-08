// The exercise demos: the still and clip URLs on the Klora server, the fallback when the clip
// cannot play, the "how to" sheet with its steps, and the size setting the workout card follows.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:klora_app/data/store.dart';
import 'package:klora_app/engine/exercises.dart' show exById;
import 'package:klora_app/ui/widgets/exercise_db.dart';
import 'package:klora_app/ui/widgets/exercise_media.dart';

import '../engine/_exdb.dart';
import 'ui_harness.dart';

void main() {
  setUpAll(loadTestExerciseDb);

  final clips = <Uri>[];
  setUp(() {
    clips.clear();
    // No video player in the test host: record what would stream, then fail like a platform
    // without one does.
    ExerciseDemo.clipFactory = (url) {
      clips.add(url);
      throw UnsupportedError('no player');
    };
    debugExerciseSteps = {
      '0025': ['Lie flat on the bench.', 'Lower the bar to your chest.', 'Press it back up.'],
    };
  });
  tearDown(() => debugExerciseSteps = null);

  Future<AppStore> pump(WidgetTester tester, Widget Function(BuildContext) child, {bool signedIn = true, UiServer? server}) async {
    phone(tester);
    final store = await makeStore(server ?? UiServer(), signedIn: signedIn);
    addTearDown(store.dispose);
    if (signedIn) await tester.runAsync(store.boot);
    await tester.pumpWidget(wrap(store, Scaffold(body: Builder(builder: child))));
    await tester.pump();
    return store;
  }

  String? stillUrl(WidgetTester tester) {
    final img = tester.widgetList<Image>(find.byType(Image)).map((i) => i.image).whereType<NetworkImage>();
    return img.isEmpty ? null : img.first.url;
  }

  testWidgets('a built-in exercise streams its clip from the server, the still standing in', (tester) async {
    await pump(tester, (_) => ExerciseDemo(ex: exById('0025')));
    expect(clips.single.toString(), 'https://gym.test/exercise-media/clip/0025.mp4');
    expect(stillUrl(tester), 'https://gym.test/exercise-media/still/0025.webp');
    expect(find.byKey(const ValueKey('demo-0025')), findsOneWidget);
  });

  testWidgets('a thumbnail is the still only', (tester) async {
    await pump(tester, (_) => ExerciseDemo(ex: exById('0025'), height: 56, playable: false));
    expect(clips, isEmpty);
    expect(stillUrl(tester), endsWith('/exercise-media/still/0025.webp'));
  });

  testWidgets('no server, or a custom exercise: no demo', (tester) async {
    await pump(tester, (_) => ExerciseDemo(ex: exById('0025')), signedIn: false);
    expect(find.byKey(const ValueKey('demo-0025')), findsNothing);
    expect(hasExerciseDemo({'id': 'c_1', 'n': 'my move', 'custom': true, 'gif': 'x.mp4'}), isFalse);
  });

  testWidgets('the how-to sheet shows the demo, the muscles and the numbered steps', (tester) async {
    await pump(
      tester,
      (ctx) => TextButton(onPressed: () => showExerciseDetail(ctx, exById('0025')), child: const Text('open')),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('exercise-detail')), findsOneWidget);
    expect(find.byKey(const ValueKey('demo-0025')), findsOneWidget);
    expect(find.text('How to'.toUpperCase()), findsWidgets);
    expect(find.text('Lie flat on the bench.'), findsOneWidget);
    expect(find.text('Press it back up.'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    expect(find.textContaining('Also works: Triceps'), findsOneWidget);
  });

  group('the trainer’s own video', () {
    final opened = <Uri>[];
    setUp(() {
      opened.clear();
      openExternalLink = (u) async {
        opened.add(u);
        return true;
      };
    });

    UiServer withVideo() => UiServer()..videos = {'0025': 'https://www.youtube.com/watch?v=klora'};

    testWidgets('takes the demo’s place, and a tap opens the link outside the app', (tester) async {
      await pump(tester, (_) => ExerciseDemo(ex: exById('0025')), server: withVideo());
      expect(find.text('Watch Klora’s video'), findsOneWidget);
      expect(find.text('youtube.com'), findsOneWidget);
      expect(find.byKey(const ValueKey('demo-0025')), findsNothing);
      expect(clips, isEmpty, reason: 'no clip streams under the trainer’s video');
      await tester.tap(find.text('Watch Klora’s video'));
      await tester.pump();
      expect(opened.single.toString(), 'https://www.youtube.com/watch?v=klora');
    });

    testWidgets('on the workout card, the "How to" pill still opens the steps', (tester) async {
      var howTo = 0;
      await pump(tester, (_) => ExerciseDemo(ex: exById('0025'), height: 300, onTap: () => howTo++), server: withVideo());
      await tester.tap(find.byKey(const ValueKey('trainer-video-howto-0025')));
      await tester.pump();
      expect(howTo, 1);
      expect(opened, isEmpty);
    });

    testWidgets('a thumbnail is a play tile; the how-to sheet shows the card', (tester) async {
      await pump(
        tester,
        (ctx) => Column(
          children: [
            SizedBox(width: 56, child: ExerciseDemo(ex: exById('0025'), height: 56, playable: false)),
            TextButton(onPressed: () => showExerciseDetail(ctx, exById('0025')), child: const Text('open')),
          ],
        ),
        server: withVideo(),
      );
      expect(find.byKey(const ValueKey('trainer-video-0025')), findsOneWidget);
      expect(find.text('Watch Klora’s video'), findsNothing);
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.text('Watch Klora’s video'), findsOneWidget);
      expect(find.text('Lie flat on the bench.'), findsOneWidget);
    });

    testWidgets('a link the phone cannot open says so', (tester) async {
      openExternalLink = (u) async => false;
      await pump(tester, (_) => ExerciseDemo(ex: exById('0025')), server: withVideo());
      await tester.tap(find.text('Watch Klora’s video'));
      await tester.pump();
      expect(find.textContaining('Couldn’t open the video'), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 5));
    });

    testWidgets('an exercise without a link keeps its built-in demo', (tester) async {
      await pump(tester, (_) => ExerciseDemo(ex: exById('0031')), server: withVideo());
      expect(find.text('Watch Klora’s video'), findsNothing);
      expect(find.byKey(const ValueKey('demo-0031')), findsOneWidget);
    });
  });

  group('the trainer’s own steps', () {
    UiServer withSteps() => UiServer()
      ..videos = {}
      ..howto = {
        '0025': ['Plant your feet.', 'Squeeze the shoulder blades.'],
      };

    Widget opener(BuildContext ctx) =>
        TextButton(onPressed: () => showExerciseDetail(ctx, exById('0025')), child: const Text('open'));

    testWidgets('take the built-in steps’ place in the how-to sheet, labelled as hers', (tester) async {
      await pump(tester, opener, server: withSteps());
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.text('Plant your feet.'), findsOneWidget);
      expect(find.text('Squeeze the shoulder blades.'), findsOneWidget);
      expect(find.byKey(const ValueKey('howto-mine')), findsOneWidget);
      expect(find.text('Lie flat on the bench.'), findsNothing);
      expect(find.byKey(const ValueKey('step-2')), findsNothing);
    });

    testWidgets('change live in an open sheet, and cleared go back to the built-in ones', (tester) async {
      final store = await pump(tester, opener, server: UiServer()..videos = {});
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.text('Lie flat on the bench.'), findsOneWidget);
      expect(find.byKey(const ValueKey('howto-mine')), findsNothing);

      store.applyHowto({
        'id': '0025',
        'steps': ['Her first step.'],
      });
      await tester.pumpAndSettle();
      expect(find.text('Her first step.'), findsOneWidget);
      expect(find.text('Lie flat on the bench.'), findsNothing);
      expect(find.byKey(const ValueKey('howto-mine')), findsOneWidget);

      store.applyHowto({'id': '0025', 'steps': null});
      await tester.pumpAndSettle();
      expect(find.text('Her first step.'), findsNothing);
      expect(find.text('Lie flat on the bench.'), findsOneWidget);
      expect(find.byKey(const ValueKey('howto-mine')), findsNothing);
    });

    testWidgets('an exercise with no written steps shows hers', (tester) async {
      await pump(
        tester,
        (ctx) => TextButton(onPressed: () => showExerciseDetail(ctx, exById('0031')), child: const Text('open')),
        server: UiServer()
          ..videos = {}
          ..howto = {
            '0031': ['Only hers.'],
          },
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.text('Only hers.'), findsOneWidget);
      expect(find.textContaining('No written steps'), findsNothing);
    });
  });

  test('the demo size follows S.gifSize, shared with the web app', () {
    expect(demoSizeOf({}), 'full');
    expect(demoSizeOf({'gifSize': 'mini'}), 'mini');
    expect(demoSizeOf({'gifSize': 'off'}), 'off');
    expect(demoSizeOf({'gifSize': 'huge'}), 'full');
  });

  test('every exercise in the library has its steps in the bundled asset', () {
    final steps = jsonDecode(File('assets/exercise-instructions.json').readAsStringSync()) as Map<String, dynamic>;
    final db = jsonDecode(File('assets/exercises.json').readAsStringSync()) as List<dynamic>;
    final missing = [for (final e in db) if ((steps[e['id']] as List?)?.isNotEmpty != true) e['id']];
    expect(missing, isEmpty);
  });
}
