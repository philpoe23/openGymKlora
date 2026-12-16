// The profile sign-up asks for: first and last name on one row, date of birth and phone. Shared
// by "Create an account" (screens/login.dart) and "Finish your profile" (onboarding/finish_profile.dart).

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import 'form_fields.dart' show PickerField;

/// A small label above a field.
class FieldLabel extends StatelessWidget {
  const FieldLabel(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 4, bottom: 6),
    child: Text(
      text,
      style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w600, color: surfacesOf(context).inkSoft),
    ),
  );
}

/// YYYY-MM-DD.
String isoDay(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// '6 May 1990' for '1990-05-06'.
String fmtDay(String iso) {
  final d = DateTime.parse(iso);
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${m[d.month - 1]} ${d.year}';
}

/// First name and last name side by side, the date of birth (a picker, up to today) and the phone.
/// [dob] is YYYY-MM-DD or ''; [onDob] gets the day picked. Keys are `$keyPrefix-first-name`,
/// `-last-name`, `-dob` and `-phone`.
class ProfileFields extends StatelessWidget {
  const ProfileFields({
    super.key,
    required this.keyPrefix,
    required this.first,
    required this.last,
    required this.phone,
    required this.dob,
    required this.onDob,
  });
  final String keyPrefix;
  final TextEditingController first, last, phone;
  final String dob;
  final ValueChanged<String> onDob;

  Future<void> _pickDob(BuildContext context) async {
    FocusScope.of(context).unfocus();
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(dob) ?? DateTime(now.year - 30, now.month, 1),
      firstDate: DateTime(1900),
      lastDate: DateTime(now.year, now.month, now.day),
      initialDatePickerMode: DatePickerMode.year,
    );
    if (picked != null) onDob(isoDay(picked));
  }

  Widget _name(String label, String key, TextEditingController c, String hint) => Expanded(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        FieldLabel(label),
        TextField(
          key: ValueKey('$keyPrefix-$key'),
          controller: c,
          autocorrect: false,
          textCapitalization: TextCapitalization.words,
          textInputAction: TextInputAction.next,
          autofillHints: [hint],
          decoration: InputDecoration(hintText: label),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _name('First name', 'first-name', first, AutofillHints.givenName),
          const SizedBox(width: 12),
          _name('Last name', 'last-name', last, AutofillHints.familyName),
        ],
      ),
      const SizedBox(height: 14),
      const FieldLabel('Date of birth'),
      PickerField(
        key: ValueKey('$keyPrefix-dob'),
        icon: LucideIcons.cake,
        text: dob.isEmpty ? '' : fmtDay(dob),
        hint: 'Pick a date',
        onTap: () => _pickDob(context),
      ),
      const SizedBox(height: 14),
      const FieldLabel('Phone'),
      TextField(
        key: ValueKey('$keyPrefix-phone'),
        controller: phone,
        keyboardType: TextInputType.phone,
        textInputAction: TextInputAction.next,
        autofillHints: const [AutofillHints.telephoneNumber],
        decoration: const InputDecoration(hintText: '+44 20 7946 0958', prefixIcon: Icon(LucideIcons.phone)),
      ),
    ],
  );
}

/// What to say for a refused profile field (sign-up or "Finish your profile"), or null.
String? profileError(String? code) => switch (code) {
  'dob-invalid' => 'Pick your date of birth.',
  'phone-invalid' => 'Enter your phone number, such as +44 20 7946 0958.',
  _ => null,
};
