// Klora: one of the trainer's own forms, filled in (api/forms.js). She builds them on the web — a
// title, a few words, and fields of a handful of kinds — and the client answers them here, opened
// from Home's forms card (widgets/forms.dart). The pieces are the consultation form's
// (onboarding/intake_screen.dart): text fields, Yes / No, ticks, chips and the date field.
//
// A form answered once (a consultation) opens with the answer they sent, and sending again
// replaces it ("Update answers"); a repeating one (a check-in) starts empty every time ("Send").
// Required questions are checked here before anything is sent; the server checks again and its
// 400 names the question at fault.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart' show ApiError;
import '../../data/store.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../onboarding/intake_screen.dart' show ErrorLine, PickerField, TickRow, YesNoField;
import '../widgets/common.dart';

/// The field kinds of api/forms.js. A field of any other kind (a newer server's) is not shown.
const kFormFieldTypes = ['short', 'long', 'number', 'date', 'choice', 'multi', 'yesno', 'scale', 'heading'];

/// The fields of a form the app can show, in order.
List<JMap> formFields(JMap form) => [
  for (final f in asList(form['fields']))
    if (f is Map && f['id'] is String && kFormFieldTypes.contains(f['type'])) asMap(f),
];

/// A scale's bounds: whole numbers, 1..10 unless the form says otherwise (as the server keeps them).
(int, int) scaleBounds(JMap field) {
  final min = field['min'] is num ? (field['min'] as num).round() : 1;
  final max = field['max'] is num ? (field['max'] as num).round() : 10;
  return (min, max < min ? min : max);
}

String _fmtNum(num n) => n == n.roundToDouble() ? n.toInt().toString() : n.toString();

/// What is wrong with [value] as the answer to [field], or null when it will do. [value] is null
/// for no answer; a number field's text that is not a number arrives as that text.
String? formFieldProblem(JMap field, dynamic value) {
  if (field['type'] == 'heading') return null;
  if (value == null || (value is String && value.trim().isEmpty) || (value is List && value.isEmpty)) {
    return field['required'] == true ? 'This one needs an answer' : null;
  }
  if (field['type'] == 'number') {
    if (value is! num) return 'Give a number';
    final min = field['min'] is num ? field['min'] as num : null;
    final max = field['max'] is num ? field['max'] as num : null;
    if ((min != null && value < min) || (max != null && value > max)) {
      if (min != null && max != null) return 'Between ${_fmtNum(min)} and ${_fmtNum(max)}';
      return min != null ? 'At least ${_fmtNum(min)}' : 'At most ${_fmtNum(max!)}';
    }
  }
  return null;
}

/// What to say when sending a form failed.
String formSendError(Object e) {
  if (e is! ApiError) return 'Something went wrong: $e';
  if (e.isNetwork) return 'Couldn’t reach the server. Check your connection and try again.';
  if (e.status == 404) return 'This form isn’t open any more: your trainer may have taken it down.';
  return e.message;
}

String _fmtDay(String iso) {
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${m[d.month - 1]} ${d.year}';
}

String _iso(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

class FormScreen extends StatefulWidget {
  const FormScreen({super.key, required this.form});

  /// One entry of GET /api/client/forms.
  final JMap form;

  @override
  State<FormScreen> createState() => _FormScreenState();
}

class _FormScreenState extends State<FormScreen> {
  late final List<JMap> _fields = formFields(widget.form);

  /// The answers that are not typed: date, choice, multi, yesno, scale.
  final _a = <String, dynamic>{};
  final _ctl = <String, TextEditingController>{};
  final _keys = <String, GlobalKey>{};
  final _scroll = ScrollController();

  /// Field id → what is wrong with its answer, after a send was tried.
  Map<String, String> _bad = const {};
  String? _error;
  bool _busy = false;

  JMap? get _last => widget.form['last'] is Map ? asMap(widget.form['last']) : null;
  bool get _repeat => widget.form['repeat'] == true;

  /// A one-off form already answered: it opens with that answer, and sending replaces it.
  bool get _updating => !_repeat && _last != null;

  @override
  void initState() {
    super.initState();
    final prior = _updating && _last!['answers'] is Map ? asMap(_last!['answers']) : const <String, dynamic>{};
    for (final f in _fields) {
      final id = f['id'] as String;
      final v = prior[id];
      switch (f['type']) {
        case 'heading':
          break;
        case 'short' || 'long':
          _ctl[id] = TextEditingController(text: v is String ? v : '');
        case 'number':
          _ctl[id] = TextEditingController(text: v is num ? _fmtNum(v) : '');
        case 'multi':
          if (v is List) _a[id] = [for (final o in v) if (o is String) o];
        case 'scale':
          if (v is num) _a[id] = v.round();
        default:
          if (v != null) _a[id] = v;
      }
    }
  }

  @override
  void dispose() {
    for (final c in _ctl.values) {
      c.dispose();
    }
    _scroll.dispose();
    super.dispose();
  }

  /* ---------------------------------------------------------------- answers */

  dynamic _value(JMap f) {
    final id = f['id'] as String;
    switch (f['type']) {
      case 'short' || 'long':
        final t = _ctl[id]!.text.trim();
        return t.isEmpty ? null : t;
      case 'number':
        final t = _ctl[id]!.text.trim().replaceAll(',', '.');
        return t.isEmpty ? null : (num.tryParse(t) ?? t);
      case 'multi':
        final l = _a[id];
        return l is List && l.isNotEmpty ? List<String>.of(l.cast<String>()) : null;
      default:
        return _a[id];
    }
  }

  /// An answer changed: its mark (and the message about it) goes.
  void _touched(String id) {
    if (!_bad.containsKey(id) && _error == null) return;
    setState(() {
      _bad = {..._bad}..remove(id);
      _error = null;
    });
  }

  void _set(String id, dynamic v) {
    setState(() {
      if (v == null) {
        _a.remove(id);
      } else {
        _a[id] = v;
      }
      _bad = {..._bad}..remove(id);
      _error = null;
    });
  }

  Future<void> _send() async {
    FocusScope.of(context).unfocus();
    final answers = <String, dynamic>{};
    final bad = <String, String>{};
    for (final f in _fields) {
      if (f['type'] == 'heading') continue;
      final id = f['id'] as String;
      final v = _value(f);
      final problem = formFieldProblem(f, v);
      if (problem != null) {
        bad[id] = problem;
      } else if (v != null) {
        answers[id] = v;
      }
    }
    if (bad.isNotEmpty) {
      setState(() {
        _bad = bad;
        _error = bad.length == 1 ? 'One question needs a look before this can go.' : '${bad.length} questions need a look before this can go.';
      });
      final first = _fields.firstWhere((f) => bad.containsKey(f['id']));
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final ctx = _keys[first['id']]?.currentContext;
        if (ctx != null && ctx.mounted) {
          Scrollable.ensureVisible(ctx, duration: const Duration(milliseconds: 300), curve: Curves.easeOutCubic, alignment: 0.1);
        }
      });
      return;
    }
    final store = context.read<AppStore>();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await store.submitForm(widget.form['id'] as String, answers);
      if (!mounted) return;
      final who = store.trainerName ?? 'your trainer';
      final messenger = ScaffoldMessenger.maybeOf(context);
      Navigator.of(context).pop(true);
      messenger
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text('Sent to $who'), duration: const Duration(seconds: 3)));
    } catch (e) {
      if (mounted) setState(() => _error = formSendError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /* ---------------------------------------------------------------- build */

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final description = jsString(widget.form['description']).trim();
    final last = _last;
    final at = last?['at'] is num ? DateTime.fromMillisecondsSinceEpoch((last!['at'] as num).toInt()) : null;
    final sentLine = at == null
        ? null
        : _repeat
        ? 'Last sent ${fmtShortDate(at)}.'
        : 'You sent this on ${fmtShortDate(at)}. Sending it again replaces your answers.';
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
                      key: const ValueKey('form-scroll'),
                      controller: _scroll,
                      padding: const EdgeInsets.fromLTRB(kGutter, 0, kGutter, 24),
                      // Not a lazy list: the first unanswered question must be there to scroll to.
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          KHeader(
                            jsString(widget.form['title']),
                            padding: const EdgeInsets.fromLTRB(0, 12, 0, 6),
                            leading: KIconButton(icon: Icons.arrow_back_rounded, tooltip: 'Back', onPressed: () => Navigator.of(context).maybePop()),
                          ),
                          if (description.isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
                              child: Text(description, style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: s.inkSoft)),
                            ),
                          if (sentLine != null)
                            Padding(
                              padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                              child: Text(sentLine, key: const ValueKey('form-sent-line'), style: _hintStyle()),
                            ),
                          const SizedBox(height: 16),
                          for (final f in _fields) ...[_field(f), const SizedBox(height: 10)],
                        ],
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(kGutter, 6, kGutter, 14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        AnimatedSize(
                          duration: const Duration(milliseconds: 200),
                          alignment: Alignment.topCenter,
                          child: _error == null
                              ? const SizedBox(width: double.infinity)
                              : Padding(padding: const EdgeInsets.only(bottom: 10), child: ErrorLine(_error!)),
                        ),
                        KPrimaryButton(
                          key: const ValueKey('form-send'),
                          label: _updating ? 'Update answers' : 'Send',
                          icon: _updating ? Icons.check_rounded : Icons.send_rounded,
                          loading: _busy,
                          onPressed: _send,
                        ),
                      ],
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

  TextStyle _qStyle() => TextStyle(fontFamily: K.font, fontSize: 15, height: 1.4, fontWeight: FontWeight.w500, color: surfacesOf(context).ink);
  TextStyle _hintStyle() => TextStyle(fontFamily: K.font, fontSize: 12.5, height: 1.4, color: surfacesOf(context).inkSoft);

  Widget _field(JMap f) {
    final s = surfacesOf(context);
    final id = f['id'] as String;
    final label = jsString(f['label']).trim();
    final help = jsString(f['help']).trim();
    if (f['type'] == 'heading') {
      final t = Theme.of(context).textTheme;
      return Padding(
        key: ValueKey('form-field-$id'),
        padding: const EdgeInsets.fromLTRB(4, 10, 4, 2),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (label.isNotEmpty) Text(label, style: t.titleMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w600)),
            if (help.isNotEmpty) ...[
              if (label.isNotEmpty) const SizedBox(height: 4),
              Text(help, style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.45, color: s.inkSoft)),
            ],
          ],
        ),
      );
    }
    final required = f['required'] == true;
    final problem = _bad[id];
    final err = Theme.of(context).colorScheme.error;
    return KeyedSubtree(
      key: _keys.putIfAbsent(id, GlobalKey.new),
      child: KCard(
        key: ValueKey('form-field-$id'),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        border: problem == null ? null : BorderSide(color: err, width: 1.5),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              label: required ? '$label, required' : null,
              excludeSemantics: required,
              child: Text.rich(
                TextSpan(
                  text: label,
                  children: [
                    if (required) TextSpan(text: ' *', style: TextStyle(color: s.accent, fontWeight: FontWeight.w700)),
                  ],
                ),
                style: _qStyle(),
              ),
            ),
            if (help.isNotEmpty) ...[const SizedBox(height: 4), Text(help, style: _hintStyle())],
            const SizedBox(height: 12),
            _input(f),
            if (problem != null) ...[
              const SizedBox(height: 8),
              Text(problem, key: ValueKey('form-problem-$id'), style: TextStyle(fontFamily: K.font, fontSize: 13, color: err, fontWeight: FontWeight.w500)),
            ],
          ],
        ),
      ),
    );
  }

  Widget _input(JMap f) {
    final id = f['id'] as String;
    final key = ValueKey('form-input-$id');
    switch (f['type']) {
      case 'short' || 'long':
        final long = f['type'] == 'long';
        return TextField(
          key: key,
          controller: _ctl[id],
          minLines: long ? 3 : 1,
          maxLines: long ? 8 : 1,
          maxLength: 5000,
          keyboardType: long ? TextInputType.multiline : TextInputType.text,
          textCapitalization: TextCapitalization.sentences,
          textInputAction: long ? TextInputAction.newline : TextInputAction.next,
          decoration: const InputDecoration(counterText: ''),
          onChanged: (_) => _touched(id),
        );
      case 'number':
        final min = f['min'] is num ? f['min'] as num : null;
        final max = f['max'] is num ? f['max'] as num : null;
        final hint = min != null && max != null
            ? '${_fmtNum(min)} – ${_fmtNum(max)}'
            : min != null
            ? 'At least ${_fmtNum(min)}'
            : max != null
            ? 'Up to ${_fmtNum(max)}'
            : null;
        final signed = min == null || min < 0;
        return TextField(
          key: key,
          controller: _ctl[id],
          keyboardType: TextInputType.numberWithOptions(decimal: true, signed: signed),
          inputFormatters: [FilteringTextInputFormatter.allow(RegExp(signed ? r'[0-9.,\-]' : r'[0-9.,]'))],
          textInputAction: TextInputAction.next,
          decoration: InputDecoration(hintText: hint),
          onChanged: (_) => _touched(id),
        );
      case 'date':
        final v = _a[id] is String ? _a[id] as String : '';
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            PickerField(key: key, icon: Icons.event_rounded, text: v.isEmpty ? '' : _fmtDay(v), hint: 'Pick a date', onTap: () => _pickDate(id, v)),
            if (v.isNotEmpty && f['required'] != true)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(onPressed: () => _set(id, null), child: const Text('Clear', style: TextStyle(fontFamily: K.font, fontWeight: FontWeight.w600))),
              ),
          ],
        );
      case 'choice':
        final options = [for (final o in asList(f['options'])) if (o is String) o];
        return Wrap(
          key: key,
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (i, o) in options.indexed)
              Semantics(
                selected: _a[id] == o,
                button: true,
                child: KChip(o, key: ValueKey('form-$id-opt-$i'), hot: _a[id] == o, onTap: () => _set(id, _a[id] == o ? null : o)),
              ),
          ],
        );
      case 'multi':
        final options = [for (final o in asList(f['options'])) if (o is String) o];
        final picked = _a[id] is List ? (_a[id] as List).cast<String>() : const <String>[];
        return Column(
          key: key,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final (i, o) in options.indexed)
              TickRow(
                key: ValueKey('form-$id-opt-$i'),
                value: picked.contains(o),
                text: o,
                onChanged: (on) {
                  // Read now, not when built: two taps can land before the next frame.
                  final cur = _a[id] is List ? (_a[id] as List).cast<String>() : const <String>[];
                  final next = [for (final x in options) if (x == o ? on : cur.contains(x)) x];
                  _set(id, next.isEmpty ? null : next);
                },
              ),
          ],
        );
      case 'yesno':
        return YesNoField(key: key, value: _a[id] is bool ? _a[id] as bool : null, onChanged: (v) => _set(id, v));
      case 'scale':
        final (min, max) = scaleBounds(f);
        return KSegmented<int?>(
          key: key,
          options: [for (var i = min; i <= max; i++) (i, '$i', null)],
          value: _a[id] is int ? _a[id] as int : null,
          onChanged: (v) => _set(id, v),
        );
    }
    return const SizedBox.shrink();
  }

  Future<void> _pickDate(String id, String current) async {
    final now = DateTime.now();
    final first = DateTime(1900), last = DateTime(now.year + 10, 12, 31);
    var initial = DateTime.tryParse(current) ?? now;
    if (initial.isBefore(first) || initial.isAfter(last)) initial = now;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
      initialEntryMode: DatePickerEntryMode.calendarOnly,
    );
    if (picked == null || !mounted) return;
    _set(id, _iso(picked));
  }
}
