import 'dart:async';

import 'package:klora_app/ui/widgets/glass.dart';

/// Runs before every test file: the sign-in screen's living backdrop loops forever, which
/// pumpAndSettle would wait on, so tests see the still wash.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  KBackdrop.motion = false;
  await testMain();
}
