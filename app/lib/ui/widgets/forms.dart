// Klora: the trainer's forms on Home. One card lists the forms she has published (AppStore.forms,
// GET /api/client/forms), the ones never answered first; a row opens the form
// (screens/form.dart). Nothing when there are none, or on a server from before the forms.

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';

import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../screens/form.dart';
import 'common.dart';

/// A form's line on Home: "To fill in" (never answered), "Sent 12 Nov" (a one-off, answered) or
/// "Last sent 12 Nov" (a repeating check-in).
String formStatusText(JMap form, {DateTime? now}) {
  final last = form['last'];
  if (last is! Map) return 'To fill in';
  final sent = form['repeat'] == true ? 'Last sent' : 'Sent';
  final at = last['at'];
  return at is num ? '$sent ${fmtShortDate(DateTime.fromMillisecondsSinceEpoch(at.toInt()), now: now)}' : sent;
}

/// The forms in the trainer's order, the ones never answered first.
List<JMap> sortedForms(List<JMap> forms) => [
  ...forms.where((f) => f['last'] is! Map),
  ...forms.where((f) => f['last'] is Map),
];

/// "Forms" on Home: nothing until the forms are read, signed out, or when there are none.
class MyFormsCard extends StatelessWidget {
  const MyFormsCard({super.key, this.padding = EdgeInsets.zero});
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final store = context.watch<AppStore>();
    final forms = store.forms;
    if (!store.signedIn || forms == null || forms.isEmpty) return const SizedBox.shrink();
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final rows = sortedForms(forms);
    final open = rows.where((f) => f['last'] is! Map).length;

    return Padding(
      padding: padding,
      child: KCard(
        key: const ValueKey('forms-card'),
        radius: 24,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text('Forms', style: t.titleMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w600))),
                if (open > 0) KChip('$open to fill in', hot: true),
              ],
            ),
            const SizedBox(height: 12),
            for (final (i, f) in rows.indexed) ...[
              if (i > 0) const SizedBox(height: 12),
              FormRow(form: f),
            ],
          ],
        ),
      ),
    );
  }
}

(Color, Color, IconData) _look(JMap form) {
  if (form['last'] is! Map) return (K.rackRose, K.rackRoseInk, LucideIcons.notebookPen);
  if (form['repeat'] == true) return (K.rackSky, K.rackSkyInk, LucideIcons.calendarSync);
  return (K.rackMint, K.rackMintInk, LucideIcons.circleCheck);
}

/// A form's row: its look, title and status line; a tap opens it.
class FormRow extends StatelessWidget {
  const FormRow({super.key, required this.form});
  final JMap form;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final (fill, ink, icon) = _look(form);
    return InkWell(
      key: ValueKey('form-${form['id']}'),
      borderRadius: BorderRadius.circular(16),
      onTap: () => Navigator.of(context).push(MaterialPageRoute<bool>(builder: (_) => FormScreen(form: form))),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(15), shadow: true),
            child: Icon(icon, color: ink, size: 22),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  formText(form['title']),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontFamily: K.font, fontSize: 15, fontWeight: FontWeight.w500, color: s.ink),
                ),
                const SizedBox(height: 2),
                Text(formStatusText(form), style: TextStyle(fontFamily: K.font, fontSize: 13, color: s.inkSoft, height: 1.3)),
              ],
            ),
          ),
          const SizedBox(width: 4),
          Icon(LucideIcons.chevronRight, color: s.inkSoft),
        ],
      ),
    );
  }
}
