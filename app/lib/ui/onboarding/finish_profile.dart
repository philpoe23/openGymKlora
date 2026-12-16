// "Finish your profile": an account without the first and last name, date of birth and phone that
// sign-up asks for (a Google sign-in, an account from before) gives them here, before the
// onboarding forms (onboarding_gate.dart). POST /api/me/profile.

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/store.dart';
import '../../theme/theme.dart';
import '../widgets/common.dart';
import '../widgets/form_fields.dart' show ErrorLine;
import '../widgets/profile_fields.dart';

class FinishProfile extends StatefulWidget {
  const FinishProfile({super.key, required this.onDone});

  /// Saved, or put off till the next start ("Not now").
  final VoidCallback onDone;

  @override
  State<FinishProfile> createState() => _FinishProfileState();
}

class _FinishProfileState extends State<FinishProfile> {
  final _first = TextEditingController();
  final _last = TextEditingController();
  final _phone = TextEditingController();
  String _dob = '';
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final u = context.read<AppStore>().user;
    String have(String k) => u?[k] is String ? (u![k] as String).trim() : '';
    _first.text = have('firstName');
    _last.text = have('lastName');
    _phone.text = have('phone');
    _dob = RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(have('dob')) ? have('dob') : '';
  }

  @override
  void dispose() {
    _first.dispose();
    _last.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    if (_first.text.trim().isEmpty || _last.text.trim().isEmpty || _dob.isEmpty || _phone.text.trim().isEmpty) {
      setState(() => _error = 'Enter your first and last name, your date of birth and your phone.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<AppStore>().saveProfile(_first.text.trim(), _last.text.trim(), _dob, _phone.text.trim());
      if (mounted) widget.onDone();
    } on ApiError catch (e) {
      if (mounted) {
        setState(() => _error = profileError(e.code) ??
            (e.isNetwork ? 'Couldn’t reach the server. Check your connection and try again.' : e.message));
      }
    } catch (_) {
      if (mounted) setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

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
              constraints: const BoxConstraints(maxWidth: 480),
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
                children: [
                  Text('Finish your profile', textAlign: TextAlign.center, style: t.headlineSmall?.copyWith(color: s.ink)),
                  const SizedBox(height: 8),
                  Text(
                    'Your trainer needs these before your first session.',
                    textAlign: TextAlign.center,
                    style: t.bodyLarge?.copyWith(color: s.inkSoft),
                  ),
                  const SizedBox(height: 24),
                  KCard(
                    radius: 24,
                    padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
                    child: AutofillGroup(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          ProfileFields(
                            keyPrefix: 'profile',
                            first: _first,
                            last: _last,
                            phone: _phone,
                            dob: _dob,
                            onDob: (v) => setState(() => _dob = v),
                          ),
                          if (_error != null) ...[const SizedBox(height: 14), ErrorLine(_error!)],
                          const SizedBox(height: 18),
                          KPrimaryButton(
                            key: const ValueKey('profile-submit'),
                            label: 'Continue',
                            icon: LucideIcons.arrowRight,
                            loading: _busy,
                            onPressed: _save,
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  // Offline, or in a hurry: training is never locked behind this; it asks again next start.
                  Center(
                    child: TextButton(
                      key: const ValueKey('profile-later'),
                      onPressed: _busy ? null : widget.onDone,
                      child: const Text('Not now'),
                    ),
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
