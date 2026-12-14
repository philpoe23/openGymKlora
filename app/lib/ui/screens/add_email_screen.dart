import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/store.dart';

/// Klora: e-mail is how everyone signs in now. An account made before that is asked for one
/// right after sign-in, before Home. "Sign out" is the way out for someone who has no e-mail and
/// has forgotten the password.
class AddEmailScreen extends StatefulWidget {
  const AddEmailScreen({super.key});
  @override
  State<AddEmailScreen> createState() => _AddEmailScreenState();
}

class _AddEmailScreenState extends State<AddEmailScreen> {
  final _email = TextEditingController();
  final _pw = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _pw.dispose();
    super.dispose();
  }

  String _say(ApiError e) => switch (e.code) {
        'email-taken' => 'Another account already uses this e-mail address.',
        'email-required' => 'Please enter your e-mail address.',
        'email-invalid' => 'That is not an e-mail address.',
        'current-wrong' || 'current-required' => 'Your password is not right.',
        _ => e.message,
      };

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<AppStore>().addEmail(_email.text, _pw.text);
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = _say(e));
    } catch (_) {
      if (mounted) setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // The escape hatch: force, so owed changes never trap someone who has no e-mail and forgot
  // the password at this gate.
  Future<void> _signOut() => context.read<AppStore>().signOut(force: true);

  @override
  Widget build(BuildContext context) {
    final name = context.select<AppStore, String>((s) => (s.user?['name'] as String?) ?? '');
    return Scaffold(
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(24), children: [
          Text('Add your e-mail', style: Theme.of(context).textTheme.headlineSmall),
          const SizedBox(height: 8),
          Text('${name.isEmpty ? 'Hi' : 'Hi $name'}. Klora now uses your e-mail address to sign you in. Add it once and you are done.'),
          const SizedBox(height: 24),
          TextField(
            key: const ValueKey('add-email-address'),
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email],
            decoration: const InputDecoration(labelText: 'E-mail address'),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const ValueKey('add-email-password'),
            controller: _pw,
            obscureText: true,
            autofillHints: const [AutofillHints.password],
            decoration: const InputDecoration(labelText: 'Your password (leave blank if you have none)'),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
          const SizedBox(height: 24),
          FilledButton(onPressed: _busy ? null : _save, child: const Text('Save')),
          const SizedBox(height: 8),
          TextButton(key: const ValueKey('add-email-signout'), onPressed: _busy ? null : _signOut, child: const Text('Sign out')),
        ]),
      ),
    );
  }
}
