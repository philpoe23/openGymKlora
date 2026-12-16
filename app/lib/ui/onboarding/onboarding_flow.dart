// Onboarding: the trainer's onboarding forms (by default the consultation, the pre-exercise
// screening and the participation agreement), one after the other, before the app opens
// (OnboardingGate). A welcome says what is coming; each form is a step (screens/form.dart), sent
// to the trainer as it is finished; the last screen says it is all sent, and passes on the
// screening's read-out (see a doctor first; how active they are) when the server gives one.

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../screens/form.dart';
import '../widgets/common.dart';
import '../widgets/form_fields.dart';

class OnboardingFlow extends StatefulWidget {
  const OnboardingFlow({super.key, required this.forms, required this.onDone});

  /// The onboarding forms to fill in, in order (entries of GET /api/client/forms).
  final List<JMap> forms;

  /// After the last form is sent and the client has read the done screen.
  final VoidCallback onDone;

  @override
  State<OnboardingFlow> createState() => _OnboardingFlowState();
}

class _OnboardingFlowState extends State<OnboardingFlow> {
  /// 0: the welcome; 1..n: the forms; past them: done.
  int _step = 0;
  bool _seekGuidance = false;
  int? _minutes;

  /// The forms still in the flow: one the trainer took down meanwhile drops out (sending it found
  /// it gone, and the list was read again). Each is the store's latest copy, its answer included.
  List<JMap> _steps(List<JMap>? live) => [
    for (final f in widget.forms)
      if (live == null) f else ?live.where((x) => x['id'] == f['id']).firstOrNull,
  ];

  void _go(int to) => setState(() => _step = to);

  void _sent(FormSent sent) {
    final sc = sent.screening;
    if (sc != null) {
      if (sc['seekGuidance'] == true) _seekGuidance = true;
      if (sc['minutes'] is num) _minutes = (sc['minutes'] as num).round();
    }
    _go(_step + 1);
  }

  Future<void> _signOut() async {
    await context.read<AppStore>().signOut(force: false);
  }

  @override
  Widget build(BuildContext context) {
    final steps = _steps(context.select<AppStore, List<JMap>?>((s) => s.forms));
    final n = steps.length;
    final Widget page;
    if (_step == 0 && n > 0) {
      page = _Welcome(key: const ValueKey('onboarding-welcome'), forms: steps, onStart: () => _go(1), onSignOut: _signOut);
    } else if (_step >= 1 && _step <= n) {
      final form = steps[_step - 1];
      page = FormScreen(
        key: ValueKey('onboarding-form-${form['id']}'),
        form: form,
        step: (_step, n),
        sendLabel: _step < n ? 'Send and continue' : 'Send',
        onBack: () => _go(_step - 1),
        onSent: _sent,
      );
    } else {
      page = _Done(key: const ValueKey('onboarding-done'), seekGuidance: _seekGuidance, minutes: _minutes, onDone: widget.onDone);
    }
    return AnimatedSwitcher(duration: const Duration(milliseconds: 240), child: page);
  }
}

/// What a form is about, by the built-in it started as.
IconData _iconOf(JMap form) => switch (form['builtin']) {
  'consultation' => LucideIcons.heart,
  'screening' => LucideIcons.heartPulse,
  'agreement' => LucideIcons.signature,
  _ => LucideIcons.clipboardList,
};

class _Welcome extends StatelessWidget {
  const _Welcome({super.key, required this.forms, required this.onStart, required this.onSignOut});
  final List<JMap> forms;
  final VoidCallback onStart;
  final VoidCallback onSignOut;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: Column(
                children: [
                  Expanded(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(kGutter, 20, kGutter, 24),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Center(child: Image.asset('assets/klora-logo.png', height: 64, semanticLabel: 'Klora')),
                          const SizedBox(height: 22),
                          Text(
                            'Before your first session',
                            textAlign: TextAlign.center,
                            style: t.headlineMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w700),
                          ),
                          const SizedBox(height: 10),
                          Text(
                            'A few questions about you, your health and what you want from training, so your program fits you from day one.',
                            textAlign: TextAlign.center,
                            style: TextStyle(fontFamily: K.font, fontSize: 15, height: 1.5, color: s.inkSoft),
                          ),
                          const SizedBox(height: 22),
                          KCard(
                            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                            child: Column(
                              children: [
                                for (final (i, f) in forms.indexed) ...[
                                  if (i > 0) const SizedBox(height: 12),
                                  _Bullet(
                                    key: ValueKey('onboarding-bullet-${f['id']}'),
                                    icon: _iconOf(f),
                                    rack: i % 4 + 1,
                                    title: formText(f['title']).trim(),
                                    body: formText(f['description']).trim(),
                                  ),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(height: 14),
                          Text(
                            'Only your trainer sees your answers.',
                            textAlign: TextAlign.center,
                            style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
                          ),
                          const SizedBox(height: 8),
                          Center(
                            child: TextButton(
                              key: const ValueKey('onboarding-sign-out'),
                              onPressed: onSignOut,
                              child: const Text(
                                'Not you? Sign out',
                                style: TextStyle(fontFamily: K.font, fontSize: 13.5, fontWeight: FontWeight.w600),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(kGutter, 6, kGutter, 14),
                    child: KPrimaryButton(key: const ValueKey('onboarding-start'), label: 'Let’s start', icon: LucideIcons.arrowRight, onPressed: onStart),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Bullet extends StatelessWidget {
  const _Bullet({super.key, required this.icon, required this.rack, required this.title, required this.body});
  final IconData icon;
  final int rack;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final (fill, ink) = rackOf(rack);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(color: fill, shape: BoxShape.circle),
          child: Icon(icon, size: 19, color: ink),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Padding(
            padding: EdgeInsets.only(top: body.isEmpty ? 9 : 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(fontFamily: K.font, fontSize: 15.5, fontWeight: FontWeight.w600, color: s.ink),
                ),
                if (body.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    body,
                    style: TextStyle(fontFamily: K.font, fontSize: 13.5, height: 1.4, color: s.inkSoft),
                  ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// All sent: what the screening says, by the APSS rules (the server's read-out), then the app.
class _Done extends StatelessWidget {
  const _Done({super.key, required this.seekGuidance, required this.minutes, required this.onDone});
  final bool seekGuidance;
  final int? minutes;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final minutes = this.minutes;
    final build = minutes != null && minutes < 150;
    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(kGutter, 32, kGutter, 24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 72,
                        height: 72,
                        decoration: const BoxDecoration(color: K.rackMint, shape: BoxShape.circle),
                        child: const Icon(LucideIcons.check, size: 38, color: K.rackMintInk),
                      ),
                    ),
                    const SizedBox(height: 18),
                    Text(
                      'All sent to your trainer',
                      textAlign: TextAlign.center,
                      style: t.headlineMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'You can look over or update your answers any time in Settings.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: s.inkSoft),
                    ),
                    const SizedBox(height: 22),
                    if (seekGuidance) ...[
                      const Notice(
                        key: ValueKey('onboarding-guidance'),
                        icon: LucideIcons.hospital,
                        rack: 4,
                        text:
                            'Before you start: please get the OK from your doctor or an allied health professional, because of your '
                            'health check answers. Your trainer has been told and will talk it through with you.',
                      ),
                      const SizedBox(height: 12),
                    ],
                    if (minutes != null) ...[
                      Notice(
                        key: const ValueKey('onboarding-minutes'),
                        icon: LucideIcons.footprints,
                        rack: build ? 2 : 1,
                        text: build
                            ? 'You do about $minutes weighted minutes a week. Light to moderate exercise is the place to start, building up slowly.'
                            : 'You do about $minutes weighted minutes a week. Keep that up; your trainer will build from there.',
                      ),
                      const SizedBox(height: 12),
                    ],
                    if (seekGuidance || minutes != null)
                      Text(
                        'Talk any change in volume, intensity or type of training through with your trainer.',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
                      ),
                    const SizedBox(height: 28),
                    KPrimaryButton(
                      key: const ValueKey('onboarding-done-button'),
                      label: 'Start training',
                      icon: LucideIcons.arrowRight,
                      onPressed: onDone,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
