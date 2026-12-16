// The onboarding gate: first "Finish your profile" (finish_profile.dart) for an account without the
// name, date of birth and phone sign-up asks for (a Google sign-in, an older account); then a new client fills in the trainer's onboarding forms (GET /api/client/forms,
// the ones marked `onboarding`: by default the consultation, the pre-exercise screening and the
// participation agreement) before the app opens. It never locks anyone out of training: the
// trainer (an admin) is not asked, a client the server counts as onboarded is not asked again
// (a form made "onboarding" later is just a form to fill in on Home), and when the server cannot
// say (offline, an error, a server from before the forms) the app opens and asks again next start.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../widgets/common.dart';
import 'finish_profile.dart';
import 'onboarding_flow.dart';

/// The onboarding forms still to fill in, in the server's order: none once [onboarded].
List<JMap> onboardingToFill(List<JMap> forms, {required bool onboarded}) =>
    onboarded ? const [] : [for (final f in forms) if (f['onboarding'] == true && f['last'] is! Map) f];

enum _Gate { checking, profile, needed, done }

class OnboardingGate extends StatefulWidget {
  const OnboardingGate({super.key, required this.child});
  final Widget child;

  @override
  State<OnboardingGate> createState() => _OnboardingGateState();
}

class _OnboardingGateState extends State<OnboardingGate> {
  _Gate _gate = _Gate.checking;
  List<JMap> _toFill = const [];

  /// "Not now" on Finish your profile: not asked again until the next start.
  bool _profileLater = false;

  @override
  void initState() {
    super.initState();
    unawaited(_check());
  }

  void _to(_Gate g) {
    if (mounted) setState(() => _gate = g);
  }

  Future<void> _check() async {
    final store = context.read<AppStore>();
    if (store.user?['admin'] == true) return _to(_Gate.done);
    if (store.needsProfile && !_profileLater) return _to(_Gate.profile);
    final read = await store.refreshForms();
    final forms = store.forms;
    if (!read || forms == null) return _to(_Gate.done);
    _toFill = onboardingToFill(forms, onboarded: store.onboarded == true);
    _to(_toFill.isEmpty ? _Gate.done : _Gate.needed);
  }

  @override
  Widget build(BuildContext context) {
    final Widget child = switch (_gate) {
      _Gate.checking => const _Checking(key: ValueKey('onboarding-checking')),
      _Gate.profile => FinishProfile(
        key: const ValueKey('finish-profile'),
        onDone: () {
          _profileLater = true;
          _to(_Gate.checking);
          unawaited(_check());
        },
      ),
      _Gate.needed => OnboardingFlow(key: const ValueKey('onboarding'), forms: _toFill, onDone: () => _to(_Gate.done)),
      _Gate.done => KeyedSubtree(key: const ValueKey('onboarding-app'), child: widget.child),
    };
    return AnimatedSwitcher(duration: const Duration(milliseconds: 280), child: child);
  }
}

class _Checking extends StatelessWidget {
  const _Checking({super.key});

  @override
  Widget build(BuildContext context) => KBackdrop(
    child: Scaffold(
      backgroundColor: Colors.transparent,
      body: Center(child: CircularProgressIndicator(color: surfacesOf(context).accent)),
    ),
  );
}
