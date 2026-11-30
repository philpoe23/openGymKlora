// How an exercise is done: the looping demo clip of the built-in library (the same stills and
// animations the web app shows, served by the Klora server under /exercise-media/), and the sheet
// with the demo, the muscles and the "how to" steps.
//
// The clip streams from the server (an MP4 of a few dozen KB), muted and mixed with whatever music
// is playing. While it loads, or when it cannot play (no connection, a platform without a video
// player such as the Windows dev build), the still frame stands in; when the still fails too, a
// neutral tile does. A tap on a failed demo tries again.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:video_player/video_player.dart';

import '../../data/store.dart';
import '../../engine/exercises.dart' show figureOf, gifSrc, imgSrc, isCustomEx, isVideoSrc;
import '../../engine/format.dart' show capWords, exerciseNameText;
import '../../engine/js.dart';
import '../../engine/muscles.dart' show MUSCLE_NAME;
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../workout/sheets.dart';
import 'common.dart';
import 'exercise_db.dart';

/// Whether [ex] has a demo of the built-in library to show.
bool hasExerciseDemo(dynamic ex) => ex != null && !isCustomEx(ex) && truthy(at(ex, 'gif'));

/// The demo size the workout card uses: S.gifSize, shared with the web app ('full', 'mini', 'off').
String demoSizeOf(JMap S) => switch (S['gifSize']) {
  'mini' => 'mini',
  'off' => 'off',
  _ => 'full',
};

typedef ClipControllerFactory = VideoPlayerController Function(Uri url);

/// The looping demo of a built-in exercise. Nothing when the exercise has none or there is no
/// server to load it from.
class ExerciseDemo extends StatefulWidget {
  const ExerciseDemo({super.key, required this.ex, this.height = 220, this.onTap, this.playable = true});

  final dynamic ex;
  final double height;

  /// What a tap does; by default a tap pauses and plays the clip.
  final VoidCallback? onTap;

  /// False shows the still frame only (a thumbnail).
  final bool playable;

  /// Makes the clip's player (tests and the platforms without one swap it).
  static ClipControllerFactory clipFactory = (url) =>
      VideoPlayerController.networkUrl(url, videoPlayerOptions: VideoPlayerOptions(mixWithOthers: true));

  @override
  State<ExerciseDemo> createState() => _ExerciseDemoState();
}

class _ExerciseDemoState extends State<ExerciseDemo> {
  VideoPlayerController? _clip;
  bool _ready = false;
  bool _clipFailed = false;
  bool _stillFailed = false;
  bool _paused = false;
  String? _clipUrl;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _sync();
  }

  @override
  void didUpdateWidget(covariant ExerciseDemo old) {
    super.didUpdateWidget(old);
    if (at(old.ex, 'id') != at(widget.ex, 'id') || old.playable != widget.playable) {
      _stillFailed = false;
      _clipFailed = false;
      _sync();
    }
  }

  ({String still, String? clip})? _urls() {
    final store = context.read<AppStore>();
    final api = store.api;
    if (api == null || !hasExerciseDemo(widget.ex)) return null;
    final fig = figureOf(store.S);
    final clip = gifSrc(widget.ex, fig);
    return (still: api.mediaUrl(imgSrc(widget.ex, fig)), clip: isVideoSrc(clip) ? api.mediaUrl(clip) : null);
  }

  void _sync() {
    final want = widget.playable && !_clipFailed ? _urls()?.clip : null;
    if (want == _clipUrl) return;
    _drop();
    _clipUrl = want;
    if (want != null) unawaited(_start(want));
  }

  Future<void> _start(String url) async {
    final VideoPlayerController c;
    try {
      c = ExerciseDemo.clipFactory(Uri.parse(url));
    } catch (_) {
      return _failClip();
    }
    _clip = c;
    try {
      await c.initialize();
      if (!mounted || _clip != c) return;
      await c.setVolume(0);
      await c.setLooping(true);
      if (!_paused) await c.play();
      if (mounted && _clip == c) setState(() => _ready = true);
    } catch (_) {
      if (_clip == c) _failClip();
    }
  }

  void _failClip() {
    _drop();
    if (mounted) setState(() => _clipFailed = true);
  }

  void _drop() {
    final c = _clip;
    _clip = null;
    _clipUrl = null;
    _ready = false;
    if (c != null) unawaited(c.dispose().catchError((_) {}));
  }

  @override
  void dispose() {
    _drop();
    super.dispose();
  }

  void _tap() {
    if (widget.onTap != null) return widget.onTap!();
    if (_clipFailed || _stillFailed) {
      setState(() {
        _clipFailed = false;
        _stillFailed = false;
      });
      _sync();
      return;
    }
    final c = _clip;
    if (c == null || !_ready) return;
    setState(() => _paused = !_paused);
    unawaited(_paused ? c.pause() : c.play());
  }

  @override
  Widget build(BuildContext context) {
    final urls = _urls();
    if (urls == null) return const SizedBox.shrink();
    final s = surfacesOf(context);
    final name = exerciseNameText(widget.ex);
    final tile = Container(
      color: s.slab2,
      alignment: Alignment.center,
      child: Icon(Icons.fitness_center_rounded, color: s.inkSoft, size: 32),
    );
    final still = _stillFailed
        ? tile
        : Image.network(
            urls.still,
            fit: BoxFit.contain,
            gaplessPlayback: true,
            errorBuilder: (_, _, _) {
              if (!_stillFailed) scheduleMicrotask(() => mounted ? setState(() => _stillFailed = true) : null);
              return tile;
            },
          );
    final c = _clip;
    final showClip = c != null && _ready;
    return Semantics(
      label: 'How to do $name',
      button: true,
      excludeSemantics: true,
      child: GestureDetector(
        key: ValueKey('demo-${at(widget.ex, 'id')}'),
        onTap: _tap,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(K.radiusSm),
          child: Container(
            height: widget.height,
            color: Colors.white,
            child: Stack(
              fit: StackFit.expand,
              children: [
                still,
                if (showClip)
                  FittedBox(
                    fit: BoxFit.contain,
                    child: SizedBox(width: c.value.size.width, height: c.value.size.height, child: VideoPlayer(c)),
                  ),
                if (widget.playable && widget.onTap == null && showClip)
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: Icon(
                      _paused ? Icons.play_circle_fill_rounded : Icons.pause_circle_filled_rounded,
                      color: Colors.black38,
                      size: 26,
                    ),
                  ),
                if (widget.onTap != null && widget.height >= 100)
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                      decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(K.radiusPill)),
                      child: const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.menu_book_rounded, color: Colors.white, size: 14),
                          SizedBox(width: 5),
                          Text(
                            'How to',
                            style: TextStyle(fontFamily: K.font, fontSize: 12, fontWeight: FontWeight.w600, color: Colors.white),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/* ------------------------------------------------------------------ the sheet */

/// The exercise's demo, its muscles and equipment, and the steps of how to do it.
Future<void> showExerciseDetail(BuildContext context, dynamic ex) {
  if (ex == null) return Future.value();
  return showKSheet<void>(context, (ctx) => _ExerciseDetail(ex: ex));
}

class _ExerciseDetail extends StatefulWidget {
  const _ExerciseDetail({required this.ex});
  final dynamic ex;

  @override
  State<_ExerciseDetail> createState() => _ExerciseDetailState();
}

class _ExerciseDetailState extends State<_ExerciseDetail> {
  List<String>? _steps;

  @override
  void initState() {
    super.initState();
    exerciseSteps(widget.ex).then((s) {
      if (mounted) setState(() => _steps = s);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    final ex = widget.ex;
    String muscle(dynamic m) => capWords(MUSCLE_NAME[m] ?? jsString(m));
    final tg = at(ex, 'tg'), eq = at(ex, 'eq');
    final also = [
      for (final m in asList(at(ex, 'sm')))
        if (truthy(m) && m != tg) muscle(m),
    ];
    final steps = _steps;
    final body = TextStyle(fontFamily: K.font, fontSize: 15, height: 1.4, color: s.ink);
    return KSheet(
      key: const ValueKey('exercise-detail'),
      title: exerciseNameText(ex),
      children: [
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.72),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (hasExerciseDemo(ex)) ...[ExerciseDemo(ex: ex, height: 260), const SizedBox(height: 14)],
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    if (truthy(tg)) KChip(muscle(tg), rackIndex: tierOf(jsString(tg))),
                    if (truthy(eq)) KChip(capWords(jsString(eq)), rackIndex: tierOf(jsString(eq)) + 2),
                  ],
                ),
                if (also.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Text('Also works: ${also.join(', ')}', style: body.copyWith(fontSize: 13.5, color: s.inkSoft)),
                ],
                const SizedBox(height: 18),
                if (steps == null)
                  const SizedBox.shrink()
                else if (steps.isEmpty)
                  Text('No written steps for this exercise yet. Ask your trainer to show you.', style: body.copyWith(color: s.inkSoft))
                else ...[
                  const KSectionLabel('How to'),
                  for (var i = 0; i < steps.length; i++)
                    Padding(
                      key: ValueKey('step-$i'),
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 24,
                            height: 24,
                            margin: const EdgeInsets.only(right: 10, top: 1),
                            alignment: Alignment.center,
                            decoration: BoxDecoration(color: s.accent.withValues(alpha: 0.14), shape: BoxShape.circle),
                            child: Text(
                              '${i + 1}',
                              style: TextStyle(fontFamily: K.font, fontSize: 12.5, fontWeight: FontWeight.w700, color: s.accent),
                            ),
                          ),
                          Expanded(child: Text(steps[i], style: body)),
                        ],
                      ),
                    ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}
