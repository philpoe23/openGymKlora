// Realtime: the app's end of GET /api/realtime (api/realtime.js), a port of
// frontend/src/lib/realtime.js. Server-sent events, PocketBase-style: `connect` first on every
// (re)connect — re-read what is on screen then, nothing missed while offline is replayed — and
// `checkin` ({client, message}) as messages land in the thread with the trainer.

import 'dart:async';
import 'dart:convert';

import 'api.dart';

class SseEvent {
  const SseEvent(this.event, this.data);
  final String event;

  /// JSON-decoded when it is JSON, the raw text otherwise.
  final dynamic data;

  @override
  String toString() => 'SseEvent($event, $data)';
}

/// Feeds raw SSE text in with [add]; complete events come out through [onEvent]. Comments
/// (`: ping`) are skipped; `retry:` is reported through [onRetry].
class SseParser {
  SseParser(this.onEvent, {this.onRetry});
  final void Function(SseEvent) onEvent;
  final void Function(int ms)? onRetry;
  String _buf = '';

  void add(String chunk) {
    _buf = (_buf + chunk).replaceAll('\r\n', '\n');
    int i;
    while ((i = _buf.indexOf('\n\n')) >= 0) {
      final block = _buf.substring(0, i);
      _buf = _buf.substring(i + 2);
      var event = 'message';
      final data = <String>[];
      for (final line in block.split('\n')) {
        if (line.isEmpty || line.startsWith(':')) continue;
        final c = line.indexOf(':');
        final field = c < 0 ? line : line.substring(0, c);
        var value = c < 0 ? '' : line.substring(c + 1);
        if (value.startsWith(' ')) value = value.substring(1);
        if (field == 'event') {
          event = value;
        } else if (field == 'data') {
          data.add(value);
        } else if (field == 'retry') {
          final ms = int.tryParse(value);
          if (ms != null) onRetry?.call(ms);
        }
      }
      if (data.isEmpty && event == 'message') continue;
      final raw = data.join('\n');
      dynamic parsed = raw;
      try {
        parsed = jsonDecode(raw);
      } catch (_) {}
      onEvent(SseEvent(event, parsed));
    }
  }
}

/// Wait before reconnect attempt [n] (0-based): doubling from [baseMs] up to 30 s.
Duration realtimeBackoff(int n, [int baseMs = 3000]) {
  final ms = baseMs * (1 << (n < 4 ? n : 4));
  return Duration(milliseconds: ms > 30000 ? 30000 : ms);
}

/// The events of [api]'s stream, reconnecting on its own until the subscription is cancelled.
/// Stops for good on a 401 (signed out) or 404 (a server without realtime).
Stream<SseEvent> realtimeEvents(Api Function() api, {Duration Function(int n, int baseMs) wait = _wait}) {
  late StreamController<SseEvent> out;
  var stopped = false;
  StreamSubscription<String>? body;
  Timer? timer;
  var attempt = 0;
  var base = 3000;

  Future<void> connect() async {
    if (stopped) return;
    try {
      final res = await api().openRealtime();
      if (stopped) {
        unawaited(res.stream.drain<void>().catchError((_) {}));
        return;
      }
      final parser = SseParser((e) {
        if (e.event == 'connect') attempt = 0;
        if (!out.isClosed) out.add(e);
      }, onRetry: (ms) => base = ms);
      final done = Completer<void>();
      body = res.stream.transform(utf8.decoder).listen(parser.add,
          onError: (_) => done.isCompleted ? null : done.complete(),
          onDone: () => done.isCompleted ? null : done.complete(),
          cancelOnError: true);
      await done.future;
    } on ApiError catch (e) {
      if (e.status == 401 || e.status == 404) return;
    } catch (_) {}
    if (stopped) return;
    timer = Timer(wait(attempt++, base), connect);
  }

  out = StreamController<SseEvent>(
    onListen: connect,
    onCancel: () async {
      stopped = true;
      timer?.cancel();
      await body?.cancel();
    },
  );
  return out.stream;
}

Duration _wait(int n, int baseMs) => realtimeBackoff(n, baseMs);
