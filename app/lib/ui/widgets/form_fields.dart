// The pieces the trainer's forms are drawn with (screens/form.dart) and the onboarding flow's
// screens (onboarding/onboarding_flow.dart): Yes / No, a tick row, a picker field, a notice and
// the error line.

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import 'common.dart';

/// A Yes / No answer: the segmented pill, nothing picked until tapped.
class YesNoField extends StatelessWidget {
  const YesNoField({super.key, required this.value, required this.onChanged});
  final bool? value;
  final ValueChanged<bool?> onChanged;

  @override
  Widget build(BuildContext context) => KSegmented<bool?>(
    options: const [(true, 'Yes', null), (false, 'No', null)],
    value: value,
    onChanged: onChanged,
  );
}

/// A tick box with its text, the whole row tappable.
class TickRow extends StatelessWidget {
  const TickRow({super.key, required this.value, required this.onChanged, required this.text, this.textStyle});
  final bool value;
  final ValueChanged<bool> onChanged;
  final String text;

  /// The text's style; plain body text when null.
  final TextStyle? textStyle;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return Semantics(
      checked: value,
      child: InkWell(
        borderRadius: BorderRadius.circular(K.radiusSm),
        onTap: () => onChanged(!value),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                width: 24,
                height: 24,
                decoration: value
                    ? BoxDecoration(color: s.accent, borderRadius: BorderRadius.circular(7))
                    : glassBox(context, radius: BorderRadius.circular(7)),
                child: value ? Icon(LucideIcons.check, size: 18, color: s.onAccent) : null,
              ),
              const SizedBox(width: 12),
              Expanded(child: Text(text, style: textStyle ?? TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.4, color: s.ink))),
            ],
          ),
        ),
      ),
    );
  }
}

/// A field that opens a picker (a date) on tap, drawn like a text field.
class PickerField extends StatelessWidget {
  const PickerField({super.key, required this.icon, required this.text, required this.hint, required this.onTap});
  final IconData icon;
  final String text;
  final String hint;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => InkWell(
    onTap: onTap,
    borderRadius: BorderRadius.circular(K.radiusSm),
    child: InputDecorator(
      decoration: InputDecoration(prefixIcon: Icon(icon), hintText: hint),
      isEmpty: text.isEmpty,
      child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 16, color: surfacesOf(context).ink)),
    ),
  );
}

/// A tinted note with an icon (a rack colour), read out as it appears.
class Notice extends StatelessWidget {
  const Notice({super.key, required this.icon, required this.rack, required this.text});
  final IconData icon;
  final int rack;
  final String text;

  @override
  Widget build(BuildContext context) {
    final (fill, ink) = rackOf(rack);
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: glassBox(context, tint: fill, opacity: 0.85, radius: BorderRadius.circular(K.radius)),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: ink, size: 20),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: ink, fontWeight: FontWeight.w500))),
          ],
        ),
      ),
    );
  }
}

/// A line saying what went wrong, in the error colour, read out as it appears.
class ErrorLine extends StatelessWidget {
  const ErrorLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    final err = Theme.of(context).colorScheme.error;
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(color: err.withValues(alpha: 0.10), borderRadius: BorderRadius.circular(K.radiusSm)),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(LucideIcons.circleAlert, size: 18, color: err),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.4, color: err))),
          ],
        ),
      ),
    );
  }
}
