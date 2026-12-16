// Settings → "Health & goals": the trainer's onboarding forms (the consultation, the pre-exercise
// screening, the agreement, or whatever she made them), each with when it was sent. A row opens
// the form with the answers sent last, to look over or update (screens/form.dart).

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// The onboarding forms of [forms], in the server's order.
List<JMap> onboardingForms(List<JMap> forms) => [for (final f in forms) if (f['onboarding'] == true) f];

class HealthFormsScreen extends StatefulWidget {
  const HealthFormsScreen({super.key});

  @override
  State<HealthFormsScreen> createState() => _HealthFormsScreenState();
}

class _HealthFormsScreenState extends State<HealthFormsScreen> {
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    await context.read<AppStore>().refreshForms();
    if (mounted) setState(() => _loading = false);
  }

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final all = context.watch<AppStore>().forms;
    final forms = all == null ? null : onboardingForms(all);
    final note = TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: s.inkSoft);
    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(
          bottom: false,
          child: ListView(
            padding: EdgeInsets.fromLTRB(kGutter, 0, kGutter, MediaQuery.paddingOf(context).bottom + 32),
            children: [
              KHeader(
                'Health & goals',
                padding: const EdgeInsets.fromLTRB(0, 12, 0, 6),
                leading: KIconButton(icon: LucideIcons.arrowLeft, tooltip: 'Back', onPressed: () => Navigator.of(context).maybePop()),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 4, 4, 16),
                child: Text('What you told your trainer when you joined. Open one to look over or update your answers.', style: note),
              ),
              if (forms == null && _loading)
                Padding(
                  padding: const EdgeInsets.only(top: 32),
                  child: Center(child: CircularProgressIndicator(color: s.accent)),
                )
              else if (forms == null)
                Padding(
                  key: const ValueKey('health-forms-error'),
                  padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                  child: Text('Couldn’t load your forms. Check your connection and try again.', style: note),
                )
              else if (forms.isEmpty)
                Padding(
                  key: const ValueKey('health-forms-none'),
                  padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                  child: Text('Your trainer hasn’t set up any sign-up forms, so there’s nothing here yet.', style: note),
                )
              else
                KCard(
                  key: const ValueKey('health-forms'),
                  radius: 24,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (final (i, f) in forms.indexed) ...[
                        if (i > 0) const SizedBox(height: 12),
                        FormRow(form: f),
                      ],
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
