// The onboarding gate: a client who has not sent the forms yet sees them before the app. It never
// locks anyone out of training: the trainer (an admin) is not asked, and when the server cannot
// say (offline, or a server from before the forms) the app opens and asks again next start.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../widgets/common.dart';
import 'intake_screen.dart';

enum _Gate { checking, needed, done }

class IntakeGate extends StatefulWidget {
  const IntakeGate({super.key, required this.child});
  final Widget child;

  @override
  State<IntakeGate> createState() => _IntakeGateState();
}

class _IntakeGateState extends State<IntakeGate> {
  _Gate _gate = _Gate.checking;
  JMap? _draft;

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
    final local = await store.loadIntake();
    if (local.done) return _to(_Gate.done);
    _draft = local.draft;
    final api = store.api;
    if (api == null) return _to(_Gate.done);
    try {
      final r = await api.getIntake();
      if (r['intake'] is Map) {
        await store.markIntakeDone();
        return _to(_Gate.done);
      }
      _to(_Gate.needed);
    } catch (_) {
      _to(_Gate.done);
    }
  }

  @override
  Widget build(BuildContext context) {
    final Widget child = switch (_gate) {
      _Gate.checking => const _Checking(key: ValueKey('intake-checking')),
      _Gate.needed => IntakeScreen(key: const ValueKey('intake'), initial: _draft, onDone: () => _to(_Gate.done)),
      _Gate.done => KeyedSubtree(key: const ValueKey('intake-app'), child: widget.child),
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

/// Settings → "Health & goals": the answers the trainer holds, open to update.
Future<void> openIntakeEditor(BuildContext context) async {
  final store = context.read<AppStore>();
  final api = store.api;
  if (api == null) return;
  JMap? answers;
  try {
    final r = await api.getIntake();
    final i = r['intake'];
    if (i is Map && i['answers'] is Map) answers = asMap(i['answers']);
  } catch (_) {
    if (context.mounted) showKToast(context, 'Couldn’t load your answers. Check your connection and try again.');
    return;
  }
  answers ??= (await store.loadIntake()).draft;
  if (!context.mounted) return;
  final nav = Navigator.of(context);
  await nav.push(MaterialPageRoute<void>(
    builder: (_) => IntakeScreen(initial: answers, editing: true, onDone: () => nav.pop()),
  ));
}
