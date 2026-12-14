import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/store.dart';
import '../widgets/common.dart';

/// Klora: e-mail is how everyone signs in now. An account made before that is asked for one
/// right after sign-in, before Home. "Sign out" (asked first) is the way out for someone who has
/// no e-mail and has forgotten the password.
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

  // The way out, asked first as in Settings: a plain sign-out, and only when changes the server
  // has not seen are still owed, a second question before they are dropped. Nobody is trapped
  // at this gate, and nobody loses changes without being told.
  Future<void> _signOut() async {
    final store = context.read<AppStore>();
    final ok = await showKConfirm(
      context,
      title: 'Sign out?',
      message: 'Your plan and workouts stay on your trainer’s server. Sign in again any time.',
      confirmText: 'Sign out',
      danger: true,
    );
    if (!ok || !mounted) return;
    if (await store.signOut()) return;
    if (!mounted) return;
    final force = await showKConfirm(
      context,
      title: 'Some changes haven’t synced',
      message: 'This phone couldn’t reach the server, so your latest changes aren’t saved there yet. '
          'Signing out now loses them.',
      confirmText: 'Sign out anyway',
      cancelText: 'Stay signed in',
      danger: true,
    );
    if (!force || !mounted) return;
    await store.signOut(force: true);
  }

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
