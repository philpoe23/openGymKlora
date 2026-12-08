// Sign-in, for the trainer's clients (a staff account is turned away: it signs in on the website).
// First choice: "Continue with Google" (data/google_auth.dart → POST /api/login/google), when this
// build has the client ids (lib/config.dart) on a platform Google sign-in runs on. Behind "Sign in
// with a password" (or straight away without Google): a name and password, or a pairing code
// made on a device that is already signed in (web Settings → Account → "Pair the mobile app",
// POST /api/pair/create; the code lasts 5 minutes). The server is built in (lib/config.dart);
// another one can be typed behind "Use a different server".

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../config.dart';
import '../../data/api.dart';
import '../../data/google_auth.dart';
import '../../data/store.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../widgets/common.dart';

enum SignInMode { password, pair, google }

const staffAccountMessage = 'This is a staff account — please sign in on the Klora website.';

/// What to say for a failed sign-in.
String signInError(Object e, SignInMode mode) {
  if (e is GoogleAuthError) return e.message;
  if (e is! ApiError) return 'Something went wrong: $e';
  switch (e.code) {
    case 'staff-account':
      return staffAccountMessage;
    case 'google-off':
      return 'Google sign-in isn’t switched on for this server yet. Sign in with your password, or ask your trainer.';
    case 'google-invalid':
      return 'Google couldn’t confirm your account. Try again.';
    case 'invite':
      return 'New here? Enter the invite code from your trainer, then continue with Google again.';
    case 'busy':
      return 'The server couldn’t reach Google just now. Try again in a moment.';
    case 'bad-credentials':
      return 'Wrong name or password. Check both and try again.';
    case 'missing':
      return 'Enter your name and your password.';
    case 'pair-invalid':
      return 'That code didn’t work. Codes last 5 minutes and work once — make a new one and try again.';
    case 'disabled':
      return 'This account has been switched off. Ask your trainer to turn it back on.';
    case 'locked':
      return 'Too many tries. Wait a few minutes, then try again.';
    case 'bad-url':
      return 'That doesn’t look like a server address. It looks like gym.example.com.';
    case 'timeout':
      return 'The server took too long to answer. Check the address and your connection.';
    case 'network':
      return 'Couldn’t reach the server. Check the address and your connection.';
    case 'bad-response':
      return e.message;
  }
  if (e.isNetwork) return 'Couldn’t reach the server. Check the address and your connection.';
  if (e.status == 401) {
    return switch (mode) {
      SignInMode.password => 'Wrong name or password. Check both and try again.',
      SignInMode.pair => 'That code didn’t work.',
      SignInMode.google => 'Google couldn’t confirm your account. Try again.',
    };
  }
  if (e.status == 404) return 'No Klora server answered at that address. Check it with your trainer.';
  if (e.status >= 500) return 'The server had a problem (${e.status}). Try again in a moment.';
  return e.message;
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, this.defaultServer = kDefaultServer, this.google});

  /// The server this build signs in to ([kDefaultServer]). While set, the address field stays
  /// hidden behind "Use a different server"; empty shows the field from the start.
  final String defaultServer;

  /// Google's account picker; defaults to the google_sign_in plugin ([PluginGoogleAuth]).
  final GoogleAuth? google;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  late final TextEditingController _server;
  final _name = TextEditingController();
  final _pw = TextEditingController();
  final _code = TextEditingController();
  final _invite = TextEditingController();
  SignInMode _mode = SignInMode.password;
  bool _show = false;
  bool _busy = false;
  bool _googleBusy = false;
  String? _error;
  String? _googleError;

  late final GoogleAuth _google;

  /// Google is offered: this build can, and the server did not say it can't (GET /api/config).
  bool _googleOn = false;

  /// The password sign-in is showing (always, when Google is not offered).
  bool _passwordOpen = false;

  /// An invite-only server asked for a code for this new Google account; the ID token is kept
  /// for the retry with it.
  bool _needInvite = false;
  String? _googleToken;

  /// Whether the address field is showing: no built-in server, the person asked for another one,
  /// or this phone last signed in somewhere else.
  late bool _custom;

  @override
  void initState() {
    super.initState();
    final store = context.read<AppStore>();
    final remembered = store.server;
    final builtIn = Api.normalizeBase(widget.defaultServer);
    _custom = builtIn == null || (remembered != null && remembered != builtIn);
    final start = remembered ?? builtIn;
    _server = TextEditingController(text: start == null ? '' : _display(start));
    final n = store.user?['name'];
    if (n is String) _name.text = n;
    _google = widget.google ?? PluginGoogleAuth();
    _googleOn = _google.available;
    if (_googleOn && start != null) _askServer(start);
  }

  // A server that answers its config without `google_login` has no Google sign-in: the password
  // sign-in shows instead of a button that can only fail. No answer leaves the button.
  Future<void> _askServer(String server) async {
    final cfg = await context.read<AppStore>().serverConfig(server);
    if (!mounted || cfg == null || cfg['google_login'] == true) return;
    setState(() => _googleOn = false);
  }

  bool get _passwordShown => !_googleOn || _passwordOpen;

  // https://gym.example.com → gym.example.com (https is what a bare address means).
  static String _display(String base) => base.startsWith('https://') ? base.substring(8) : base;

  @override
  void dispose() {
    _server.dispose();
    _name.dispose();
    _pw.dispose();
    _code.dispose();
    _invite.dispose();
    super.dispose();
  }

  String get _serverText => _custom ? _server.text.trim() : widget.defaultServer;

  Future<void> _continueWithGoogle() async {
    if (_busy || _googleBusy) return;
    FocusScope.of(context).unfocus();
    final server = _serverText;
    if (server.isEmpty) {
      setState(() => _googleError = 'Enter your trainer’s server address.');
      return;
    }
    setState(() {
      _googleBusy = true;
      _googleError = null;
    });
    final store = context.read<AppStore>();
    try {
      // The retry after an invite code reuses the token Google gave (it lasts an hour).
      final token = _needInvite && _googleToken != null ? _googleToken : await _google.idToken();
      if (token == null) return; // the picker was closed
      _googleToken = token;
      await store.signInGoogle(server, token, code: _needInvite ? _invite.text : null);
    } catch (e) {
      final invite = e is ApiError && e.code == 'invite';
      if (!invite) {
        _googleToken = null;
        // Another Google account may be the right one: the picker shows again next time.
        await _google.signOut();
      }
      if (mounted) {
        setState(() {
          if (invite) _needInvite = true;
          _googleError = signInError(e, SignInMode.google);
        });
      }
    } finally {
      if (mounted) setState(() => _googleBusy = false);
    }
  }

  Future<void> _submit() async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    final server = _serverText;
    String? local;
    if (server.isEmpty) {
      local = 'Enter your trainer’s server address.';
    } else if (_mode == SignInMode.password && (_name.text.trim().isEmpty || _pw.text.isEmpty)) {
      local = 'Enter your name and your password.';
    } else if (_mode == SignInMode.pair && _code.text.trim().isEmpty) {
      local = 'Enter the pairing code.';
    }
    if (local != null) {
      setState(() => _error = local);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final store = context.read<AppStore>();
    try {
      if (_mode == SignInMode.password) {
        await store.signInPassword(server, _name.text.trim(), _pw.text);
      } else {
        await store.signInPair(server, _code.text.trim());
      }
    } catch (e) {
      if (mounted) setState(() => _error = signInError(e, _mode));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _serverField() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _Label('Server address'),
      TextField(
        key: const ValueKey('login-server'),
        controller: _server,
        keyboardType: TextInputType.url,
        autocorrect: false,
        enableSuggestions: false,
        textInputAction: TextInputAction.next,
        autofillHints: const [AutofillHints.url],
        decoration: const InputDecoration(hintText: 'gym.example.com', prefixIcon: Icon(Icons.dns_rounded)),
      ),
      const SizedBox(height: 18),
    ],
  );

  Widget _errorSlot(String? error) => AnimatedSize(
    duration: const Duration(milliseconds: 200),
    alignment: Alignment.topCenter,
    child: error == null
        ? const SizedBox(width: double.infinity)
        : Padding(padding: const EdgeInsets.only(top: 14), child: _ErrorLine(error)),
  );

  Widget _googleCard(KSurfaces s) => KCard(
    radius: 24,
    padding: const EdgeInsets.fromLTRB(16, 20, 16, 18),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_custom) _serverField(),
        _GoogleButton(key: const ValueKey('login-google'), loading: _googleBusy, onPressed: _continueWithGoogle),
        if (_needInvite) ...[
          const SizedBox(height: 16),
          _Label('Invite code'),
          TextField(
            key: const ValueKey('login-invite'),
            controller: _invite,
            autocorrect: false,
            enableSuggestions: false,
            textCapitalization: TextCapitalization.characters,
            textInputAction: TextInputAction.go,
            onSubmitted: (_) => _continueWithGoogle(),
            decoration: const InputDecoration(hintText: 'From your trainer', prefixIcon: Icon(Icons.card_giftcard_rounded)),
          ),
        ],
        _errorSlot(_googleError),
        const SizedBox(height: 12),
        Text(
          'Use the Google account your trainer knows you by. New here? Your account is set up as you sign in.',
          textAlign: TextAlign.center,
          style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
        ),
      ],
    ),
  );

  Widget _passwordCard(KSurfaces s) {
    final pw = _mode == SignInMode.password;
    return KCard(
      radius: 24,
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_custom && !_googleOn) _serverField(),
            KSegmented<SignInMode>(
              options: const [
                (SignInMode.password, 'Password', Icons.key_rounded),
                (SignInMode.pair, 'Pairing code', Icons.qr_code_2_rounded),
              ],
              value: _mode,
              onChanged: (m) => setState(() {
                _mode = m;
                _error = null;
              }),
            ),
            const SizedBox(height: 18),
            if (pw) ...[
              _Label('Name or e-mail'),
              TextField(
                key: const ValueKey('login-name'),
                controller: _name,
                autocorrect: false,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.username],
                decoration: const InputDecoration(hintText: 'Your name', prefixIcon: Icon(Icons.person_rounded)),
              ),
              const SizedBox(height: 14),
              _Label('Password'),
              TextField(
                key: const ValueKey('login-password'),
                controller: _pw,
                obscureText: !_show,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.go,
                autofillHints: const [AutofillHints.password],
                onSubmitted: (_) => _submit(),
                decoration: InputDecoration(
                  hintText: 'Password',
                  prefixIcon: const Icon(Icons.lock_rounded),
                  suffixIcon: IconButton(
                    tooltip: _show ? 'Hide password' : 'Show password',
                    icon: Icon(_show ? Icons.visibility_off_rounded : Icons.visibility_rounded),
                    onPressed: () => setState(() => _show = !_show),
                  ),
                ),
              ),
            ] else ...[
              _Label('Pairing code'),
              TextField(
                key: const ValueKey('login-code'),
                controller: _code,
                autocorrect: false,
                enableSuggestions: false,
                textCapitalization: TextCapitalization.characters,
                textInputAction: TextInputAction.go,
                onSubmitted: (_) => _submit(),
                style: TextStyle(fontFamily: K.font, fontSize: 22, fontWeight: FontWeight.w600, letterSpacing: 4, color: s.ink),
                decoration: const InputDecoration(hintText: 'ABCD1234', prefixIcon: Icon(Icons.pin_rounded)),
              ),
              const SizedBox(height: 10),
              Text(
                'On a phone or computer where you’re already signed in to Klora on the web, open '
                'Settings → Account → Pair the mobile app. Enter the code it shows here — it lasts 5 minutes.',
                style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
              ),
            ],
            _errorSlot(_error),
            const SizedBox(height: 18),
            // With Google as the first choice, this one is the quieter, secondary button.
            _googleOn
                ? KTintedButton(
                    key: const ValueKey('login-submit'),
                    label: _busy ? 'Signing in…' : 'Sign in',
                    icon: Icons.arrow_forward_rounded,
                    expand: true,
                    onPressed: _busy ? null : _submit,
                  )
                : KPrimaryButton(
                    key: const ValueKey('login-submit'),
                    label: 'Sign in',
                    icon: Icons.arrow_forward_rounded,
                    loading: _busy,
                    onPressed: _submit,
                  ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final expired = context.select<AppStore, bool>((st) => st.authExpired);
    final small = TextStyle(fontFamily: K.font, fontSize: 13.5, fontWeight: FontWeight.w600);
    return KBackdrop(child: Scaffold(backgroundColor: Colors.transparent,
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
              children: [
                Center(child: Image.asset('assets/klora-logo.png', height: 72, semanticLabel: 'Klora')),
                const SizedBox(height: 28),
                Text(
                  'Klora Fitness',
                  textAlign: TextAlign.center,
                  style: t.displayLarge?.copyWith(fontSize: 40, color: s.ink),
                ),
                const SizedBox(height: 8),
                Text(
                  'Sign in to train with your coach',
                  textAlign: TextAlign.center,
                  style: t.bodyLarge?.copyWith(color: s.inkSoft),
                ),
                const SizedBox(height: 28),
                if (expired) ...[
                  const _Notice(
                    icon: Icons.lock_clock_rounded,
                    rack: 1,
                    text: 'Your session ended — sign in again. Nothing logged on this phone was lost.',
                  ),
                  const SizedBox(height: 16),
                ],
                if (_googleOn) _googleCard(s),
                if (_googleOn)
                  Center(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: TextButton.icon(
                        key: const ValueKey('login-password-toggle'),
                        onPressed: () => setState(() {
                          _passwordOpen = !_passwordOpen;
                          _error = null;
                        }),
                        icon: Icon(_passwordOpen ? Icons.expand_less_rounded : Icons.key_rounded, size: 18),
                        label: Text(_passwordOpen ? 'Hide password sign-in' : 'Sign in with a password', style: small),
                      ),
                    ),
                  ),
                AnimatedSize(
                  duration: const Duration(milliseconds: 220),
                  curve: Curves.easeOutCubic,
                  alignment: Alignment.topCenter,
                  child: _passwordShown ? _passwordCard(s) : const SizedBox(width: double.infinity),
                ),
                const SizedBox(height: 20),
                Text(
                  _custom
                      ? 'No account yet? Your trainer sets it up and sends you the server address.'
                      : _googleOn
                      ? 'Trainers and staff: sign in on the Klora website.'
                      : 'No account yet? Your trainer sets one up for you.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontFamily: K.font, fontSize: 13, height: 1.45, color: s.inkSoft),
                ),
                if (Api.normalizeBase(widget.defaultServer) != null) ...[
                  const SizedBox(height: 4),
                  Center(
                    child: TextButton(
                      key: const ValueKey('login-server-toggle'),
                      onPressed: () => setState(() {
                        _custom = !_custom;
                        _error = null;
                        _googleError = null;
                        if (!_custom) _server.text = _display(Api.normalizeBase(widget.defaultServer)!);
                      }),
                      child: Text(_custom ? 'Use Klora’s server' : 'Use a different server', style: small),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    ));
  }
}

/// "Continue with Google": a white pill with Google's G, the first way in.
class _GoogleButton extends StatelessWidget {
  const _GoogleButton({super.key, required this.onPressed, this.loading = false});
  final VoidCallback onPressed;
  final bool loading;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return Semantics(
      button: true,
      enabled: !loading,
      child: SizedBox(
        width: double.infinity,
        child: Material(
          color: Colors.white,
          shape: StadiumBorder(side: BorderSide(color: s.slab3, width: 1.5)),
          clipBehavior: Clip.antiAlias,
          elevation: 0,
          child: InkWell(
            onTap: loading ? null : onPressed,
            child: Container(
              height: 56,
              padding: const EdgeInsets.symmetric(horizontal: 22),
              alignment: Alignment.center,
              child: loading
                  ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: s.accent))
                  : const Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'G',
                          style: TextStyle(fontFamily: 'Roboto', fontSize: 22, fontWeight: FontWeight.w700, color: Color(0xFF4285F4)),
                        ),
                        SizedBox(width: 12),
                        Flexible(
                          child: Text(
                            'Continue with Google',
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontFamily: K.font, fontSize: 16.5, fontWeight: FontWeight.w600, color: Color(0xFF1F1F1F)),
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

class _Label extends StatelessWidget {
  const _Label(this.text);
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

class _ErrorLine extends StatelessWidget {
  const _ErrorLine(this.text);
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
            Expanded(
              child: Text(
                text,
                style: TextStyle(fontFamily: K.font, fontSize: 14, height: 1.4, color: err),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.rack, required this.text});
  final IconData icon;
  final int rack;
  final String text;

  @override
  Widget build(BuildContext context) {
    final (fill, ink) = rackOf(rack);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(K.radius)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: ink, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontFamily: K.font, fontSize: 14.5, height: 1.4, color: ink, fontWeight: FontWeight.w500),
            ),
          ),
        ],
      ),
    );
  }
}
