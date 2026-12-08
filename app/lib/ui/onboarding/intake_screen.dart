// Onboarding: Klora's Client Consultation Form and the Adult Pre-Exercise Screening System (APSS
// V2, 2019), as one step-by-step flow. Filled in once after the first sign-in (IntakeGate), and
// open again from Settings to update. The answers go to the trainer (POST /api/client/intake);
// until then they are kept on this phone as a draft, so nothing is lost if the app closes.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/store.dart';
import '../../engine/intake.dart';
import '../../engine/js.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../widgets/common.dart';

const _steps = IntakeStep.values;

String _fmtDob(String iso) {
  final d = DateTime.tryParse(iso);
  if (d == null) return '';
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${d.day} ${m[d.month - 1]} ${d.year}';
}

/// What to say when sending the forms failed.
String intakeSendError(Object e) {
  if (e is! ApiError) return 'Something went wrong: $e';
  if (e.isNetwork) return 'Couldn’t reach the server. Your answers are saved on this phone, so try again in a moment.';
  if (e.status == 404) return 'Your trainer’s server doesn’t take these forms yet. Your answers are saved on this phone.';
  if (e.code == 'intake-incomplete') return 'Not quite finished: ${e.message}.';
  return e.message;
}

class IntakeScreen extends StatefulWidget {
  const IntakeScreen({super.key, this.initial, required this.onDone, this.editing = false, this.now});

  /// Answers to start from: this phone's draft, or the copy the server holds when editing.
  final JMap? initial;

  /// After the forms are sent and the client has read the result.
  final VoidCallback onDone;

  /// Opened from Settings: a back button, and "Save changes" wording.
  final bool editing;

  final DateTime Function()? now;

  @override
  State<IntakeScreen> createState() => _IntakeScreenState();
}

class _IntakeScreenState extends State<IntakeScreen> {
  late JMap _a;
  int _step = 0;
  bool _busy = false;
  String? _error;
  JMap? _result;
  Timer? _saveTimer;
  final _ctl = <String, TextEditingController>{};
  final _scroll = ScrollController();

  DateTime get _now => (widget.now ?? DateTime.now)();
  IntakeStep get _cur => _steps[_step];

  @override
  void initState() {
    super.initState();
    final store = context.read<AppStore>();
    _a = intakeFrom(widget.initial, name: store.user?['name'] as String?);
    if (widget.editing) _step = 1;
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    for (final c in _ctl.values) {
      c.dispose();
    }
    _scroll.dispose();
    super.dispose();
  }

  /* ---------------------------------------------------------------- state */

  void _changed() {
    _saveTimer?.cancel();
    _saveTimer = Timer(const Duration(milliseconds: 600), _saveDraft);
  }

  void _saveDraft() {
    _saveTimer?.cancel();
    _saveTimer = null;
    if (!mounted || widget.editing || _result != null || _busy) return;
    unawaited(context.read<AppStore>().saveIntakeDraft(_a).catchError((_) {}));
  }

  void _set(String path, dynamic v) {
    setState(() {
      intakeSet(_a, path, v);
      _error = null;
    });
    _changed();
  }

  dynamic _get(String path) => intakeGet(_a, path);

  TextEditingController _c(String path, {bool number = false}) => _ctl.putIfAbsent(path, () {
    final v = _get(path);
    final text = v == null ? '' : (v is num ? (v == v.roundToDouble() ? v.toInt().toString() : v.toString()) : '$v');
    return TextEditingController(text: text);
  });

  void _go(int to) {
    FocusScope.of(context).unfocus();
    setState(() {
      _step = to.clamp(0, _steps.length - 1);
      _error = null;
    });
    _saveDraft();
    if (_scroll.hasClients) _scroll.jumpTo(0);
  }

  void _next() {
    final problem = intakeProblem(_a, _cur);
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    if (_cur == IntakeStep.agreement) {
      unawaited(_send());
    } else {
      _go(_step + 1);
    }
  }

  Future<void> _send() async {
    final store = context.read<AppStore>();
    final api = store.api;
    if (api == null) return;
    final unfinished = firstUnfinished(_a);
    if (unfinished != null) {
      setState(() {
        _step = unfinished.index;
        _error = intakeProblem(_a, unfinished);
      });
      return;
    }
    // A draft written after the send would bring the forms back on the next start.
    _saveTimer?.cancel();
    _saveTimer = null;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final r = await api.sendIntake(_a);
      await store.markIntakeDone();
      if (!mounted) return;
      setState(() => _result = r['assessment'] is Map ? asMap(r['assessment']) : <String, dynamic>{});
      if (_scroll.hasClients) _scroll.jumpTo(0);
    } catch (e) {
      if (mounted) setState(() => _error = intakeSendError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
    if (_result == null) _saveDraft();
  }

  Future<void> _signOut() async {
    final store = context.read<AppStore>();
    _saveTimer?.cancel();
    await store.signOut(force: false);
  }

  /* ---------------------------------------------------------------- build */

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final result = _result;
    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: result != null
                  ? _Result(result: result, editing: widget.editing, onDone: widget.onDone)
                  : Column(
                      children: [
                        _top(s),
                        Expanded(
                          child: ListView(
                            key: ValueKey('intake-step-${_cur.name}'),
                            controller: _scroll,
                            padding: const EdgeInsets.fromLTRB(kGutter, 8, kGutter, 24),
                            children: _page(_cur),
                          ),
                        ),
                        _bottom(s),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _top(KSurfaces s) {
    final shown = _step == 0 ? null : _step;
    final total = _steps.length - 1;
    return Padding(
      padding: const EdgeInsets.fromLTRB(kGutter - 6, 8, kGutter, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              if (widget.editing)
                KIconButton(icon: Icons.close_rounded, tooltip: 'Close', onPressed: () => Navigator.of(context).maybePop())
              else
                const SizedBox(width: 6),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  shown == null ? 'Getting started' : 'Step $shown of $total',
                  style: TextStyle(fontFamily: K.font, fontSize: 13.5, fontWeight: FontWeight.w600, color: s.inkSoft),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Padding(
            padding: const EdgeInsets.only(left: 6),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(K.radiusPill),
              child: TweenAnimationBuilder<double>(
                tween: Tween(end: _step / total),
                duration: const Duration(milliseconds: 280),
                curve: Curves.easeOutCubic,
                builder: (_, v, _) => LinearProgressIndicator(
                  value: v,
                  minHeight: 6,
                  backgroundColor: s.slab3.withValues(alpha: 0.6),
                  color: s.accent,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _bottom(KSurfaces s) {
    final last = _cur == IntakeStep.agreement;
    final first = _step == 0 || (widget.editing && _step == 1);
    return Padding(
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
          Row(
            children: [
              if (!first) ...[
                KTintedButton(key: const ValueKey('intake-back'), label: 'Back', icon: Icons.arrow_back_rounded, onPressed: _busy ? null : () => _go(_step - 1)),
                const SizedBox(width: 10),
              ],
              Expanded(
                child: KPrimaryButton(
                  key: const ValueKey('intake-next'),
                  label: _step == 0 ? 'Let’s start' : last ? (widget.editing ? 'Save changes' : 'Sign and send') : 'Next',
                  icon: last ? Icons.check_rounded : Icons.arrow_forward_rounded,
                  loading: _busy,
                  onPressed: _next,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  /* ---------------------------------------------------------------- pages */

  List<Widget> _page(IntakeStep step) => switch (step) {
    IntakeStep.welcome => _welcome(),
    IntakeStep.about => _about(),
    IntakeStep.emergency => _emergency(),
    IntakeStep.screening => _screening(),
    IntakeStep.activity => _activity(),
    IntakeStep.health => _health(),
    IntakeStep.goals => _goals(),
    IntakeStep.training => _training(),
    IntakeStep.agreement => _agreement(),
  };

  Widget _title(String text, [String? sub]) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 12, 4, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(text, style: t.headlineMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w700)),
          if (sub != null) ...[
            const SizedBox(height: 6),
            Text(sub, style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: s.inkSoft)),
          ],
        ],
      ),
    );
  }

  List<Widget> _welcome() {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    return [
      const SizedBox(height: 12),
      Center(child: Image.asset('assets/klora-logo.png', height: 64, semanticLabel: 'Klora')),
      const SizedBox(height: 22),
      Text('Before your first session', textAlign: TextAlign.center, style: t.headlineMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w700)),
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
            _bullet(Icons.favorite_rounded, 1, 'Consultation', 'Your goals, how you want to feel, and how you like to train.'),
            const SizedBox(height: 12),
            _bullet(Icons.monitor_heart_rounded, 2, 'Pre-exercise screening', 'The standard Australian health check (APSS) every new client does.'),
            const SizedBox(height: 12),
            _bullet(Icons.draw_rounded, 3, 'Agreement', 'Read and sign the participation agreement.'),
          ],
        ),
      ),
      const SizedBox(height: 14),
      Text(
        'About 10 minutes. Only your trainer sees your answers. Your progress saves as you go.',
        textAlign: TextAlign.center,
        style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
      ),
      if (!widget.editing) ...[
        const SizedBox(height: 8),
        Center(
          child: TextButton(
            onPressed: _signOut,
            child: const Text('Not you? Sign out', style: TextStyle(fontFamily: K.font, fontSize: 13.5, fontWeight: FontWeight.w600)),
          ),
        ),
      ],
    ];
  }

  Widget _bullet(IconData icon, int rack, String title, String body) {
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
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: TextStyle(fontFamily: K.font, fontSize: 15.5, fontWeight: FontWeight.w600, color: s.ink)),
              const SizedBox(height: 2),
              Text(body, style: TextStyle(fontFamily: K.font, fontSize: 13.5, height: 1.4, color: s.inkSoft)),
            ],
          ),
        ),
      ],
    );
  }

  List<Widget> _about() {
    final dob = (_get('about.dob') as String?) ?? '';
    final age = ageOn(dob, _now);
    return [
      _title('About you'),
      _card([
        _text('Full name', 'about.name', hint: 'First and last name', caps: TextCapitalization.words, autofill: AutofillHints.name),
        _label('Date of birth'),
        PickerField(
          key: const ValueKey('intake-about.dob'),
          icon: Icons.cake_rounded,
          text: dob.isEmpty ? '' : '${_fmtDob(dob)}${age == null ? '' : ' · $age years'}',
          hint: 'Pick a date',
          onTap: () => _pickDob(dob),
        ),
        const SizedBox(height: 14),
        _label('Sex'),
        KSegmented<String?>(
          options: const [('female', 'Female', null), ('male', 'Male', null), ('other', 'Other / N/A', null)],
          value: _get('about.sex') as String?,
          onChanged: (v) => _set('about.sex', v),
        ),
        const SizedBox(height: 14),
        _text('E-mail', 'about.email', type: TextInputType.emailAddress, autofill: AutofillHints.email),
        _text('Phone', 'about.phone', type: TextInputType.phone, autofill: AutofillHints.telephoneNumber, last: true),
      ]),
    ];
  }

  Future<void> _pickDob(String current) async {
    final now = _now;
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(current) ?? DateTime(now.year - 30, 1, 1),
      firstDate: DateTime(1900),
      lastDate: now,
      initialEntryMode: DatePickerEntryMode.calendarOnly,
      helpText: 'Date of birth',
    );
    if (picked == null) return;
    final iso = '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}-${picked.day.toString().padLeft(2, '0')}';
    _set('about.dob', iso);
  }

  List<Widget> _emergency() => [
    _title('Emergency contact', 'Who should we call if something happens during a session?'),
    _card([
      _text('Full name', 'emergency.name', caps: TextCapitalization.words),
      _text('Phone', 'emergency.phone', type: TextInputType.phone),
      _text('Relationship', 'emergency.relationship', hint: 'Partner, parent, friend…', caps: TextCapitalization.sentences, last: true),
    ]),
  ];

  List<Widget> _screening() {
    final yes = stage1Yes(_a);
    return [
      _title('Health check', 'Adult Pre-Exercise Screening, stage 1. This finds anything that means you should see a doctor before you start.'),
      for (var i = 0; i < kStage1.length; i++) ...[
        KCard(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('${i + 1}. ${kStage1[i]}', style: _qStyle()),
              const SizedBox(height: 12),
              YesNoField(key: ValueKey('intake-stage1.$i'), value: _get('stage1.$i') as bool?, onChanged: (v) => _set('stage1.$i', v)),
            ],
          ),
        ),
        const SizedBox(height: 10),
      ],
      if (yes.isNotEmpty) ...[
        const SizedBox(height: 4),
        const _Notice(
          key: ValueKey('intake-guidance'),
          icon: Icons.local_hospital_rounded,
          rack: 4,
          text: 'Because you answered yes, please get the OK from your doctor or an allied health professional before you '
              'start exercising. Your trainer will see this and talk it through with you.',
        ),
        const SizedBox(height: 12),
        _card([_text('Anything your trainer should know about it? (optional)', 'stage1Details', lines: 3, last: true)]),
      ],
    ];
  }

  List<Widget> _activity() {
    final s = surfacesOf(context);
    final total = weightedMinutes(_a);
    final enough = total >= 150;
    return [
      _title('How active you are now', 'In a typical week, how often and for how long do you exercise at each intensity?'),
      _intensity('light', 'Light', 0, 'Breathing barely changes. You could keep it up for an hour or more, like an easy walk.'),
      _intensity('moderate', 'Moderate', 2, 'You can still hold a conversation. Lasts 30 to 60 minutes, like a brisk walk.'),
      _intensity('vigorous', 'Vigorous / high', 4, 'Too puffed to chat, or to talk at all. Up to 30 minutes, like running or hard intervals.'),
      const SizedBox(height: 4),
      KCard(
        key: const ValueKey('intake-activity-total'),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Weighted total', style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w600, color: s.inkSoft)),
            const SizedBox(height: 4),
            Text.rich(
              TextSpan(children: [
                TextSpan(text: total.round().toString(), style: TextStyle(fontFamily: K.font, fontSize: 30, fontWeight: FontWeight.w700, color: s.ink)),
                TextSpan(text: '  min / week', style: TextStyle(fontFamily: K.font, fontSize: 14, color: s.inkSoft)),
              ]),
            ),
            const SizedBox(height: 6),
            Text(
              enough
                  ? 'Keep going at the level you’re at now; your trainer will build from here.'
                  : 'Light to moderate exercise is the place to start, building up slowly.',
              style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.45, color: s.ink),
            ),
            const SizedBox(height: 4),
            Text('Light + moderate minutes, plus vigorous minutes twice.', style: TextStyle(fontFamily: K.font, fontSize: 12.5, color: s.inkSoft)),
          ],
        ),
      ),
    ];
  }

  Widget _intensity(String key, String title, int rack, String body) {
    final s = surfacesOf(context);
    final (fill, ink) = rackOf(rack);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: KCard(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(color: fill, borderRadius: BorderRadius.circular(K.radiusPill)),
                  child: Text(title, style: TextStyle(fontFamily: K.font, fontSize: 13, fontWeight: FontWeight.w700, color: ink)),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(body, style: TextStyle(fontFamily: K.font, fontSize: 13.5, height: 1.4, color: s.inkSoft)),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(child: _num('activity.$key.sessions', 'Sessions / week', decimals: false)),
                const SizedBox(width: 10),
                Expanded(child: _num('activity.$key.minutes', 'Total min / week', decimals: false)),
              ],
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _health() {
    final bmi = bmiOf(_get('health.weightKg') as num?, _get('health.heightCm') as num?);
    final family = (_get('health.family') as List?) ?? const [];
    return [
      _title('Health details', 'Screening stage 2. Fill in what you know; anything you’re unsure of, you can go through with your trainer.'),
      _card([
        _label('Body'),
        Row(children: [
          Expanded(child: _num('health.weightKg', 'Weight (kg)')),
          const SizedBox(width: 10),
          Expanded(child: _num('health.heightCm', 'Height (cm)')),
        ]),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(child: _num('health.waistCm', 'Waist (cm)')),
          const SizedBox(width: 10),
          Expanded(child: _Readout(label: 'BMI', value: bmi?.toStringAsFixed(1) ?? '–')),
        ]),
      ]),
      const SizedBox(height: 10),
      _card([
        Text('Has anyone in your family had heart disease (a heart attack, a stroke)?', style: _qStyle()),
        const SizedBox(height: 4),
        Text('Parents, grandparents, uncles or aunts. Add their age at the time.', style: _hintStyle()),
        const SizedBox(height: 10),
        for (var i = 0; i < family.length; i++)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Row(
              children: [
                Expanded(flex: 3, child: _bare('health.family.$i.relationship', 'Relationship (e.g. father)')),
                const SizedBox(width: 8),
                Expanded(flex: 2, child: _num('health.family.$i.age', 'Age', decimals: false)),
                KIconButton(icon: Icons.remove_circle_outline_rounded, tooltip: 'Remove', onPressed: () => _removeRelative(i)),
              ],
            ),
          ),
        if (family.length < 4)
          Align(
            alignment: Alignment.centerLeft,
            child: KTintedButton(key: const ValueKey('intake-add-relative'), small: true, icon: Icons.add_rounded, label: 'Add a relative', onPressed: _addRelative),
          ),
      ]),
      const SizedBox(height: 10),
      _yesNoCard('health.smoking', 'Do you smoke cigarettes daily or weekly, or have you quit in the last 6 months?', details: 'How many a day or week?'),
      _yesNoCard('health.bp', 'Have you been told you have high blood pressure?', extra: () => [
        Row(children: [
          Expanded(child: _num('health.bp.systolic', 'Systolic', decimals: false)),
          const SizedBox(width: 10),
          Expanded(child: _num('health.bp.diastolic', 'Diastolic', decimals: false)),
        ]),
        Padding(padding: const EdgeInsets.only(top: 4, left: 4), child: Text('If known, in mmHg.', style: _hintStyle())),
        ..._medsBlock('health.bp.meds'),
      ]),
      _yesNoCard('health.cholesterol', 'Have you been told you have high cholesterol or blood lipids?', extra: () => [
        Row(children: [
          Expanded(child: _num('health.cholesterol.total', 'Total')),
          const SizedBox(width: 10),
          Expanded(child: _num('health.cholesterol.hdl', 'HDL')),
        ]),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(child: _num('health.cholesterol.ldl', 'LDL')),
          const SizedBox(width: 10),
          Expanded(child: _num('health.cholesterol.triglycerides', 'Triglycerides')),
        ]),
        Padding(padding: const EdgeInsets.only(top: 4, left: 4), child: Text('If known, in mmol/L.', style: _hintStyle())),
        ..._medsBlock('health.cholesterol.meds'),
      ]),
      _yesNoCard('health.glucose', 'Have you been told you have high blood sugar (glucose)?', extra: () => [
        _num('health.glucose.fasting', 'Fasting blood glucose (mmol/L), if known'),
        ..._medsBlock('health.glucose.meds'),
      ]),
      _yesNoCard('health.medication', 'Do you take any other prescribed medication?', details: 'What conditions is it for?'),
      _yesNoCard('health.hospital', 'Have you spent time in hospital (day admissions too) in the last 12 months?', details: 'What for?'),
      _yesNoCard('health.pregnancy', 'Are you pregnant, or have you given birth in the last 12 months?', details: 'Tell us more'),
      _yesNoCard('health.musculoskeletal', 'Do you have a diagnosed muscle, bone, tendon, ligament or joint problem that exercise could make worse?', details: 'What is it, and where?'),
    ];
  }

  void _addRelative() {
    setState(() => (_get('health.family') as List).add(<String, dynamic>{'relationship': '', 'age': null}));
    _changed();
  }

  void _removeRelative(int i) {
    setState(() {
      (_get('health.family') as List).removeAt(i);
      // The rows below move up a place: their fields are rebuilt from the answers.
      for (final k in _ctl.keys.where((k) => k.startsWith('health.family.')).toList()) {
        _ctl.remove(k)?.dispose();
      }
    });
    _changed();
  }

  List<Widget> _medsBlock(String path) => [
    const SizedBox(height: 14),
    Text('Are you taking medication for it?', style: _qStyle()),
    const SizedBox(height: 10),
    YesNoField(key: ValueKey('intake-$path'), value: _get('$path.yes') as bool?, onChanged: (v) => _set('$path.yes', v)),
    if (_get('$path.yes') == true) ...[const SizedBox(height: 10), _bare('$path.details', 'Which one?')],
  ];

  Widget _yesNoCard(String path, String question, {String? details, List<Widget> Function()? extra}) {
    final yes = _get('$path.yes') == true;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: KCard(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(question, style: _qStyle()),
            const SizedBox(height: 12),
            YesNoField(key: ValueKey('intake-$path'), value: _get('$path.yes') as bool?, onChanged: (v) => _set('$path.yes', v)),
            if (yes && details != null) ...[const SizedBox(height: 12), _bare('$path.details', details, lines: 2)],
            if (yes && extra != null) ...[const SizedBox(height: 12), ...extra()],
          ],
        ),
      ),
    );
  }

  List<Widget> _goals() => [
    _title('Your goals', 'There are no wrong answers. Write as much or as little as you like.'),
    _card([
      _text('If you could change or improve one thing about your fitness, what would it be?', 'goals.improve', lines: 3),
      _text('Where specifically do you want to see the change?', 'goals.where', hint: 'e.g. build muscle in my back, lose weight around my stomach', lines: 2),
      _text('Why do you want these changes?', 'goals.why', lines: 2),
      _text('When would you like to reach these goals by?', 'goals.when', last: true),
    ]),
    const SizedBox(height: 10),
    _card([
      Text('In 2–3 words, how do you…', style: _qStyle()),
      const SizedBox(height: 12),
      _text('…feel right now?', 'goals.feelNow', hint: 'e.g. tired, stuck'),
      _text('…want to feel?', 'goals.feelWant', hint: 'e.g. strong, confident'),
      _text('…think you’d feel if you didn’t reach your goals?', 'goals.feelMissed', last: true),
    ]),
    const SizedBox(height: 10),
    _card([
      _text('Have any habits led you to where you are now? Which ones?', 'goals.habits', lines: 2),
      _text('What do you think needs to change?', 'goals.change', hint: 'New habits, routine, nutrition, exercise…', lines: 2),
      _text('What do you most need help and guidance with?', 'goals.help', lines: 2, last: true),
    ]),
  ];

  List<Widget> _training() {
    final days = ((_get('training.days') as List?) ?? const []).cast<dynamic>();
    return [
      _title('Training', 'So your trainer can plan around your week.'),
      _card([
        _label('How many days a week could you exercise?'),
        KSegmented<num?>(
          key: const ValueKey('intake-training.daysPerWeek'),
          options: [for (var i = 1; i <= 7; i++) (i, '$i', null)],
          value: _get('training.daysPerWeek') as num?,
          onChanged: (v) => _set('training.daysPerWeek', v),
        ),
        const SizedBox(height: 16),
        _label('Which days?'),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (var i = 0; i < kIntakeDays.length; i++)
              KChip(
                kIntakeDayLabels[i],
                key: ValueKey('intake-day-${kIntakeDays[i]}'),
                hot: days.contains(kIntakeDays[i]),
                onTap: () {
                  // Read now, not when built: two taps can land before the next frame.
                  final next = List<dynamic>.of((_get('training.days') as List?) ?? const []);
                  next.contains(kIntakeDays[i]) ? next.remove(kIntakeDays[i]) : next.add(kIntakeDays[i]);
                  next.sort((a, b) => kIntakeDays.indexOf('$a').compareTo(kIntakeDays.indexOf('$b')));
                  _set('training.days', next);
                },
              ),
          ],
        ),
        const SizedBox(height: 16),
        _text('What times suit you?', 'training.times', hint: 'e.g. early mornings, after 5 pm'),
        _label('How long do you like to train for?'),
        KSegmented<String?>(
          options: const [('<30', '<30 min', null), ('30-45', '30–45', null), ('45-60', '45–60', null), ('>60', '60+', null)],
          value: _get('training.length') as String?,
          onChanged: (v) => _set('training.length', v),
        ),
      ]),
      const SizedBox(height: 10),
      _card([
        _text('Favourite exercises?', 'training.favourite', lines: 2),
        _text('Least favourite exercises?', 'training.leastFavourite', lines: 2),
        _text('How long have you been thinking about starting? What’s been stopping you?', 'training.thinking', lines: 3),
        _text('Have you had a trainer or coach, or done a program before? What did you enjoy, and what was missing?', 'training.pastCoach', lines: 3),
        _text('What 2–3 things would your ideal session or long-term program have?', 'training.ideal', lines: 3),
        _text('Anything else your trainer should know or consider, aside from injuries or health?', 'training.other', lines: 3, last: true),
      ]),
    ];
  }

  List<Widget> _agreement() {
    final s = surfacesOf(context);
    final signed = ((_get('consent.signature') as String?) ?? '').trim();
    return [
      _title('Agreement', 'For participating in personal strength, fitness and conditioning training.'),
      KCard(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final p in kAgreement) ...[
              Text(p, style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.5, color: s.ink)),
              const SizedBox(height: 10),
            ],
          ],
        ),
      ),
      const SizedBox(height: 12),
      TickRow(key: const ValueKey('intake-consent.agreed'), value: _get('consent.agreed') == true, onChanged: (v) => _set('consent.agreed', v), text: 'I have read this agreement, understand it, and accept it.'),
      TickRow(key: const ValueKey('intake-consent.adult'), value: _get('consent.adult') == true, onChanged: (v) => _set('consent.adult', v), text: 'I am 18 years or older.'),
      TickRow(
        key: const ValueKey('intake-consent.accurate'),
        value: _get('consent.accurate') == true,
        onChanged: (v) => _set('consent.accurate', v),
        text: 'To the best of my knowledge, everything I’ve told you in these forms is correct.',
      ),
      const SizedBox(height: 10),
      _card([
        _text('Signature: type your full name', 'consent.signature', caps: TextCapitalization.words, last: true, signature: true),
        Padding(
          padding: const EdgeInsets.only(left: 4, top: 6),
          child: Text(
            signed.isEmpty ? 'Signed and dated when you send it.' : 'Signed by $signed, ${_fmtDob(_now.toIso8601String().substring(0, 10))}',
            style: _hintStyle(),
          ),
        ),
      ]),
    ];
  }

  /* ---------------------------------------------------------------- fields */

  TextStyle _qStyle() => TextStyle(fontFamily: K.font, fontSize: 15, height: 1.4, fontWeight: FontWeight.w500, color: surfacesOf(context).ink);
  TextStyle _hintStyle() => TextStyle(fontFamily: K.font, fontSize: 12.5, height: 1.4, color: surfacesOf(context).inkSoft);

  Widget _card(List<Widget> children) => KCard(
    padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
  );

  Widget _label(String text) => Padding(
    padding: const EdgeInsets.only(left: 4, bottom: 6),
    child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 13.5, height: 1.35, fontWeight: FontWeight.w600, color: surfacesOf(context).inkSoft)),
  );

  Widget _text(
    String label,
    String path, {
    String? hint,
    int lines = 1,
    TextInputType? type,
    TextCapitalization caps = TextCapitalization.sentences,
    String? autofill,
    bool last = false,
    bool signature = false,
  }) => Padding(
    padding: EdgeInsets.only(bottom: last ? 0 : 14),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [_label(label), _bare(path, hint, lines: lines, type: type, caps: caps, autofill: autofill, signature: signature)],
    ),
  );

  Widget _bare(String path, String? hint, {int lines = 1, TextInputType? type, TextCapitalization caps = TextCapitalization.sentences, String? autofill, bool signature = false}) =>
      TextField(
        key: ValueKey('intake-$path'),
        controller: _c(path),
        minLines: lines,
        maxLines: lines == 1 ? 1 : lines + 3,
        maxLength: lines == 1 ? 120 : 1000,
        keyboardType: lines > 1 ? TextInputType.multiline : type,
        textCapitalization: type == null || type == TextInputType.text ? caps : TextCapitalization.none,
        textInputAction: lines > 1 ? TextInputAction.newline : TextInputAction.next,
        autofillHints: autofill == null ? null : [autofill],
        style: signature ? const TextStyle(fontFamily: K.font, fontSize: 20, fontStyle: FontStyle.italic, fontWeight: FontWeight.w500) : null,
        decoration: InputDecoration(hintText: hint, counterText: ''),
        onChanged: (v) {
          intakeSet(_a, path, v);
          if (_error != null || signature) setState(() => _error = null);
          _changed();
        },
      );

  Widget _num(String path, String label, {bool decimals = true}) => TextField(
    key: ValueKey('intake-$path'),
    controller: _c(path, number: true),
    keyboardType: TextInputType.numberWithOptions(decimal: decimals),
    inputFormatters: [FilteringTextInputFormatter.allow(RegExp(decimals ? r'[0-9.,]' : r'[0-9]'))],
    textInputAction: TextInputAction.next,
    decoration: InputDecoration(labelText: label),
    onChanged: (v) => _set(path, num.tryParse(v.replaceAll(',', '.'))),
  );
}

/* ------------------------------------------------------------------ pieces */

// Public: the trainer's own forms (screens/form.dart) are drawn with the same pieces.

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
  const TickRow({super.key, required this.value, required this.onChanged, required this.text});
  final bool value;
  final ValueChanged<bool> onChanged;
  final String text;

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
                child: value ? Icon(Icons.check_rounded, size: 18, color: s.onAccent) : null,
              ),
              const SizedBox(width: 12),
              Expanded(child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.4, color: s.ink))),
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

class _Readout extends StatelessWidget {
  const _Readout({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => InputDecorator(
    decoration: InputDecoration(labelText: label, enabled: false),
    child: Text(value, style: TextStyle(fontFamily: K.font, fontSize: 16, fontWeight: FontWeight.w600, color: surfacesOf(context).ink)),
  );
}

class _Notice extends StatelessWidget {
  const _Notice({super.key, required this.icon, required this.rack, required this.text});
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
            Icon(Icons.error_outline_rounded, size: 18, color: err),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.4, color: err))),
          ],
        ),
      ),
    );
  }
}

/// After sending: what the screening says, by the APSS rules (the server's read-out).
class _Result extends StatelessWidget {
  const _Result({required this.result, required this.editing, required this.onDone});
  final JMap result;
  final bool editing;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final guidance = result['seekGuidance'] == true;
    final minutes = result['minutes'] is num ? (result['minutes'] as num).round() : null;
    final build = result['activity'] == 'build';
    return ListView(
      key: const ValueKey('intake-result'),
      padding: const EdgeInsets.fromLTRB(kGutter, 32, kGutter, 24),
      children: [
        Center(
          child: Container(
            width: 72,
            height: 72,
            decoration: const BoxDecoration(color: K.rackMint, shape: BoxShape.circle),
            child: const Icon(Icons.check_rounded, size: 38, color: K.rackMintInk),
          ),
        ),
        const SizedBox(height: 18),
        Text(editing ? 'Changes saved' : 'All sent to your trainer', textAlign: TextAlign.center, style: t.headlineMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        Text(
          'You can look over or update your answers any time in Settings.',
          textAlign: TextAlign.center,
          style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.45, color: s.inkSoft),
        ),
        const SizedBox(height: 22),
        if (guidance) ...[
          const _Notice(
            icon: Icons.local_hospital_rounded,
            rack: 4,
            text: 'Before you start: please get the OK from your doctor or an allied health professional, because of your '
                'health check answers. Your trainer has been told and will talk it through with you.',
          ),
          const SizedBox(height: 12),
        ],
        if (minutes != null)
          _Notice(
            icon: Icons.directions_walk_rounded,
            rack: build ? 2 : 1,
            text: build
                ? 'You do about $minutes weighted minutes a week. Light to moderate exercise is the place to start, building up slowly.'
                : 'You do about $minutes weighted minutes a week. Keep that up; your trainer will build from there.',
          ),
        const SizedBox(height: 12),
        Text(
          'Talk any change in volume, intensity or type of training through with your trainer.',
          textAlign: TextAlign.center,
          style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
        ),
        const SizedBox(height: 28),
        KPrimaryButton(
          key: const ValueKey('intake-done'),
          label: editing ? 'Done' : 'Start training',
          icon: Icons.arrow_forward_rounded,
          onPressed: onDone,
        ),
      ],
    );
  }
}
