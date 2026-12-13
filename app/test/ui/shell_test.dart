import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:glass_liquid_navbar/glass_liquid_navbar.dart';
import 'package:klora_app/ui/screens/home.dart';
import 'package:klora_app/ui/screens/settings.dart';
import 'package:klora_app/ui/screens/workout.dart';
import 'package:klora_app/ui/shell.dart';
import 'package:klora_app/ui/widgets/common.dart';
import 'package:klora_app/ui/widgets/start_action.dart';

import 'ui_harness.dart';

void main() {
  testWidgets('the navbar switches tabs', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    await tester.pumpWidget(wrap(store, const Shell()));
    await tester.pump();

    expect(find.byType(LiquidGlassNavbar), findsOneWidget);
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.widgetWithText(KHeader, 'Plan'), findsNothing);

    await tester.tap(find.descendant(of: find.byType(LiquidGlassNavbar), matching: find.text('Plan')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(KHeader, 'Plan'), findsOneWidget);
    expect(find.widgetWithText(KHeader, 'Home'), findsNothing);

    await tester.tap(find.descendant(of: find.byType(LiquidGlassNavbar), matching: find.text('Stats')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(KHeader, 'Stats'), findsOneWidget);

    await tester.tap(find.descendant(of: find.byType(LiquidGlassNavbar), matching: find.text('Coach')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(KHeader, 'Coach'), findsOneWidget);
  });

  testWidgets('every tab tap ticks the haptics, and the bar is no wider than it needs', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    final haptics = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'HapticFeedback.vibrate') haptics.add('${call.arguments}');
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await tester.pumpWidget(wrap(store, const Shell()));
    await tester.pump();

    expect(find.byKey(const ValueKey('start-pill')), findsNothing);
    final bar = tester.getRect(find.descendant(of: find.byType(LiquidGlassNavbar), matching: find.byType(ClipRRect)).first);
    expect(bar.width, lessThanOrEqualTo(300.5));

    for (final tab in ['Plan', 'Stats', 'Coach', 'Home']) {
      await tester.tap(find.descendant(of: find.byType(LiquidGlassNavbar), matching: find.text(tab)));
      await tester.pumpAndSettle();
    }
    expect(haptics, hasLength(4));
  });

  testWidgets('a start from a tab opens the workout screen', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    store.update((s) => s['active'] = {'start': DateTime.now().millisecondsSinceEpoch, 'entries': <dynamic>[]});
    await tester.pumpWidget(wrap(store, const Shell()));
    await tester.pump();

    unawaited(startWorkout(tester.element(find.byType(HomeScreen))));
    await tester.pumpAndSettle();
    expect(find.byType(WorkoutScreen), findsOneWidget);
  });

  testWidgets('Home opens Settings', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    await tester.pumpWidget(wrap(store, const Shell()));
    await tester.pump();

    await tester.tap(find.byTooltip('Settings'));
    await tester.pumpAndSettle();
    expect(find.byType(SettingsScreen), findsOneWidget);
    expect(find.text('Rest timer'), findsOneWidget);
    expect(find.text('1:30'), findsOneWidget);

    await tester.tap(find.bySemanticsLabel('More rest'));
    await tester.pump();
    expect(store.S['restSec'], 105);

    store.update((s) => s['exWeights'] = {'squat': 100});
    await tester.pump();
    await tester.tap(find.text('Pounds'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Convert the numbers'));
    await tester.pumpAndSettle();
    expect(store.S['unit'], 'lb');
    expect(store.S['exWeights'], {'squat': 220.5});
    expect((store.S['unitSet'] as Map)['convert'], true);

    await tester.tap(find.text('Kilograms'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Keep the numbers, change the label'));
    await tester.pumpAndSettle();
    expect(store.S['unit'], 'kg');
    expect(store.S['exWeights'], {'squat': 220.5});
  });

  testWidgets('dark mode renders the shell', (tester) async {
    phone(tester);
    final store = await makeStore(UiServer());
    addTearDown(store.dispose);
    await tester.pumpWidget(wrap(store, const Shell(), mode: ThemeMode.dark));
    await tester.pump();
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.byKey(const ValueKey('day-line')), findsOneWidget);
  });
}
