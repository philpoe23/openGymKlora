// Progress photos: pictures the person takes of themselves as they train, so the change shows
// over the weeks. A card on Home ([ProgressPhotosCard]) with the latest few, and this screen with
// all of them by month; tap one to see it full size (pinch to zoom, swipe between them) or delete
// it. The photos live on the server (data/photos.dart, api/photos.js), not in the state document.

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';

import '../../data/api.dart';
import '../../data/photos.dart';
import '../../data/store.dart';
import '../../engine/format.dart' show MONTHS_LONG, todayISO;
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../widgets/common.dart';

/// Opens the progress photos screen.
Future<void> openProgressPhotos(BuildContext context) => Navigator.of(context).push(
  MaterialPageRoute<void>(settings: const RouteSettings(name: 'photos'), builder: (_) => const ProgressPhotosScreen()),
);

/// Asks camera or library, shrinks the pick to a JPEG of at most 1600 px and uploads it, filed
/// under today. Resolves to the stored photo, or null when nothing was added (cancelled, or the
/// failure was already shown as a toast).
Future<ProgressPhoto?> addProgressPhoto(BuildContext context, {ImagePicker? picker}) async {
  final api = context.read<AppStore>().api;
  if (api == null) {
    showKToast(context, 'You’re not signed in.');
    return null;
  }
  final source = await showModalBottomSheet<ImageSource>(
    context: context,
    backgroundColor: Colors.transparent,
    builder: (ctx) {
      final s = surfacesOf(ctx);
      Widget row(IconData icon, String label, ImageSource src, int rack) {
        final (fill, ink) = rackOf(rack);
        return KCard(
          radius: 20,
          padding: const EdgeInsets.all(12),
          onTap: () => Navigator.pop(ctx, src),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: glassBox(ctx, tint: fill, radius: BorderRadius.circular(13)),
                child: Icon(icon, color: ink, size: 21),
              ),
              const SizedBox(width: 12),
              Text(label, style: TextStyle(fontFamily: K.font, fontSize: 16, fontWeight: FontWeight.w500, color: s.ink)),
            ],
          ),
        );
      }

      return SafeArea(
        child: KGlassSheet(
          margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const KSheetGrab(),
              const SizedBox(height: 14),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: Text('Add a progress photo', style: Theme.of(ctx).textTheme.titleLarge?.copyWith(fontSize: 20)),
              ),
              const SizedBox(height: 14),
              row(Icons.photo_camera_rounded, 'Take a photo', ImageSource.camera, 1),
              const SizedBox(height: 8),
              row(Icons.photo_library_rounded, 'Choose from library', ImageSource.gallery, 4),
            ],
          ),
        ),
      );
    },
  );
  if (source == null || !context.mounted) return null;
  XFile? file;
  try {
    file = await (picker ?? ImagePicker()).pickImage(source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 85);
  } catch (_) {
    if (context.mounted) {
      showKToast(context, source == ImageSource.camera ? 'Couldn’t open the camera.' : 'Couldn’t open your photos.');
    }
    return null;
  }
  if (file == null || !context.mounted) return null;
  try {
    final bytes = await file.readAsBytes();
    final mime = bytes.length > 4 && bytes[0] == 0x89 && bytes[1] == 0x50 ? 'image/png' : 'image/jpeg';
    final photo = await api.addPhoto(bytes, day: todayISO(), mime: mime);
    if (context.mounted) showKToast(context, 'Photo added');
    return photo;
  } catch (e) {
    if (context.mounted) showKToast(context, photoErrorText(e));
    return null;
  }
}

/// One photo from the server, sized to fill its box.
class PhotoImage extends StatelessWidget {
  const PhotoImage({super.key, required this.api, required this.photo, this.fit = BoxFit.cover});
  final Api api;
  final ProgressPhoto photo;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final s = surfacesOf(context);
    return Image.network(
      api.photoUrl(photo.id),
      headers: api.authHeaders,
      fit: fit,
      gaplessPlayback: true,
      loadingBuilder: (context, child, progress) =>
          progress == null ? child : ColoredBox(color: s.slab2, child: const SizedBox.expand()),
      errorBuilder: (context, _, _) => ColoredBox(
        color: s.slab2,
        child: Center(child: Icon(Icons.broken_image_outlined, color: s.inkSoft)),
      ),
    );
  }
}

/* ------------------------------------------------------------------ Home card */

/// "Progress photos" on Home: the latest few and an Add button; tapping opens the full screen.
/// Nothing signed out.
class ProgressPhotosCard extends StatefulWidget {
  const ProgressPhotosCard({super.key, this.padding = EdgeInsets.zero});
  final EdgeInsetsGeometry padding;

  @override
  State<ProgressPhotosCard> createState() => _ProgressPhotosCardState();
}

class _ProgressPhotosCardState extends State<ProgressPhotosCard> {
  List<ProgressPhoto>? _photos;
  Api? _loadedFor;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final api = context.read<AppStore>().api;
    if (!identical(api, _loadedFor)) _load();
  }

  Future<void> _load() async {
    final api = context.read<AppStore>().api;
    _loadedFor = api;
    if (api == null) return;
    try {
      final list = await api.photos();
      if (mounted && identical(api, _loadedFor)) setState(() => _photos = list);
    } catch (_) {
      if (mounted && identical(api, _loadedFor) && _photos == null) setState(() => _photos = const []);
    }
  }

  Future<void> _open() async {
    await openProgressPhotos(context);
    if (mounted) _load();
  }

  Future<void> _add() async {
    final p = await addProgressPhoto(context);
    if (p != null && mounted) _load();
  }

  @override
  Widget build(BuildContext context) {
    final store = context.watch<AppStore>();
    final api = store.api;
    if (!store.signedIn || api == null) return const SizedBox.shrink();
    final s = surfacesOf(context);
    final t = Theme.of(context).textTheme;
    final photos = _photos ?? const <ProgressPhoto>[];
    final shown = photos.take(4).toList();

    return Padding(
      padding: widget.padding,
      child: KCard(
        key: const ValueKey('photos-card'),
        radius: 24,
        onTap: _open,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Progress photos', style: t.titleMedium?.copyWith(color: s.ink, fontWeight: FontWeight.w600)),
                      if (photos.isNotEmpty) ...[
                        const SizedBox(height: 2),
                        Text(
                          '${photos.length} ${photos.length == 1 ? 'photo' : 'photos'} · latest ${fmtShortDate(photos.first.day)}',
                          style: t.bodySmall?.copyWith(color: s.inkSoft),
                        ),
                      ],
                    ],
                  ),
                ),
                KTintedButton(
                  key: const ValueKey('add-photo'),
                  label: 'Add',
                  icon: Icons.add_a_photo_rounded,
                  small: true,
                  onPressed: _add,
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (shown.isEmpty)
              Text(
                'Snap a photo every few weeks and watch the change add up. Only you and your trainer see them.',
                style: t.bodyMedium?.copyWith(color: s.inkSoft),
              )
            else
              Row(
                children: [
                  for (var i = 0; i < 4; i++) ...[
                    if (i > 0) const SizedBox(width: 8),
                    Expanded(
                      child: AspectRatio(
                        aspectRatio: 3 / 4,
                        child: i < shown.length
                            ? ClipRRect(borderRadius: BorderRadius.circular(14), child: PhotoImage(api: api, photo: shown[i]))
                            : const SizedBox.shrink(),
                      ),
                    ),
                  ],
                ],
              ),
          ],
        ),
      ),
    );
  }
}

/* ------------------------------------------------------------------ the screen */

class ProgressPhotosScreen extends StatefulWidget {
  const ProgressPhotosScreen({super.key});

  @override
  State<ProgressPhotosScreen> createState() => _ProgressPhotosScreenState();
}

class _ProgressPhotosScreenState extends State<ProgressPhotosScreen> {
  List<ProgressPhoto>? _photos;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = context.read<AppStore>().api;
    if (api == null) {
      setState(() => _error = 'You’re not signed in.');
      return;
    }
    try {
      final list = await api.photos();
      if (mounted) {
        setState(() {
          _photos = list;
          _error = null;
        });
      }
    } catch (e) {
      if (!mounted) return;
      if (_photos != null) {
        showKToast(context, photoErrorText(e));
      } else {
        setState(() => _error = photoErrorText(e));
      }
    }
  }

  Future<void> _add() async {
    final p = await addProgressPhoto(context);
    if (p != null && mounted) await _load();
  }

  Future<void> _view(List<ProgressPhoto> all, int index) async {
    final api = context.read<AppStore>().api;
    if (api == null) return;
    final deleted = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => _PhotoViewer(api: api, photos: all, initial: index)),
    );
    if (deleted == true && mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final store = context.watch<AppStore>();
    final api = store.api;
    final photos = _photos;
    final bottom = ShellInsets.bottomOf(context);
    final header = KHeader(
      'Progress photos',
      subtitle: photos == null || photos.isEmpty ? 'Only you and your trainer see them' : '${photos.length} ${photos.length == 1 ? 'photo' : 'photos'}',
      padding: const EdgeInsets.fromLTRB(kGutter, 12, kGutter, 4),
      leading: KIconButton(icon: Icons.arrow_back_rounded, tooltip: 'Back', onPressed: () => Navigator.of(context).maybePop()),
      trailing: KIconButton(icon: Icons.add_a_photo_rounded, tooltip: 'Add a photo', onPressed: _add),
    );

    final Widget body;
    if (photos == null || api == null) {
      body = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          header,
          Expanded(
            child: Center(
              child: _error == null
                  ? CircularProgressIndicator(color: surfacesOf(context).accent, strokeWidth: 2.6)
                  : KEmpty(
                      icon: Icons.cloud_off_rounded,
                      title: 'Couldn’t load your photos',
                      body: _error,
                      rackIndex: 4,
                      action: KTintedButton(
                        label: 'Try again',
                        icon: Icons.refresh_rounded,
                        onPressed: () {
                          setState(() => _error = null);
                          _load();
                        },
                      ),
                    ),
            ),
          ),
        ],
      );
    } else {
      final months = photosByMonth(photos);
      final now = DateTime.now();
      body = RefreshIndicator(
        color: surfacesOf(context).accent,
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.only(bottom: bottom + 24),
          children: [
            header,
            if (photos.isEmpty)
              KEmpty(
                icon: Icons.photo_camera_front_rounded,
                title: 'No photos yet',
                body: 'Take one now, in the same spot and light each time, and compare as the weeks go by.',
                rackIndex: 1,
                action: KPrimaryButton(label: 'Add a photo', icon: Icons.add_a_photo_rounded, expand: false, onPressed: _add),
              )
            else
              for (final m in months) ...[
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: kGutter),
                  child: KSectionLabel(
                    m.month.year == now.year ? MONTHS_LONG[m.month.month - 1] : '${MONTHS_LONG[m.month.month - 1]} ${m.month.year}',
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: kGutter),
                  child: GridView.count(
                    crossAxisCount: 3,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                    childAspectRatio: 3 / 4,
                    children: [
                      for (final p in m.photos)
                        GestureDetector(
                          key: ValueKey('photo-${p.id}'),
                          onTap: () => _view(photos, photos.indexOf(p)),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(16),
                            child: Stack(
                              fit: StackFit.expand,
                              children: [
                                Hero(tag: 'photo-${p.id}', child: PhotoImage(api: api, photo: p)),
                                Positioned(
                                  left: 6,
                                  bottom: 6,
                                  child: Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                                    decoration: BoxDecoration(
                                      color: Colors.black.withValues(alpha: 0.45),
                                      borderRadius: BorderRadius.circular(K.radiusPill),
                                    ),
                                    child: Text(
                                      '${p.day.day}',
                                      style: const TextStyle(fontFamily: K.font, fontSize: 12, fontWeight: FontWeight.w600, color: Colors.white),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
          ],
        ),
      );
    }

    return KBackdrop(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(bottom: false, child: body),
      ),
    );
  }
}

/* ------------------------------------------------------------------ full size */

/// The photos full screen on black: swipe between them, pinch to zoom, delete. Pops true when a
/// photo was deleted.
class _PhotoViewer extends StatefulWidget {
  const _PhotoViewer({required this.api, required this.photos, required this.initial});
  final Api api;
  final List<ProgressPhoto> photos;
  final int initial;

  @override
  State<_PhotoViewer> createState() => _PhotoViewerState();
}

class _PhotoViewerState extends State<_PhotoViewer> {
  late final PageController _pages = PageController(initialPage: widget.initial);
  late int _index = widget.initial;
  bool _busy = false;

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  Future<void> _delete() async {
    if (_busy) return;
    final p = widget.photos[_index];
    final ok = await showKConfirm(
      context,
      title: 'Delete this photo?',
      message: 'It’s removed from Klora for good, for you and your trainer.',
      confirmText: 'Delete photo',
      danger: true,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.api.deletePhoto(p.id);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        showKToast(context, photoErrorText(e));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.photos[_index];
    const ink = TextStyle(fontFamily: K.font, color: Colors.white);
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          PageView.builder(
            controller: _pages,
            itemCount: widget.photos.length,
            onPageChanged: (i) => setState(() => _index = i),
            itemBuilder: (context, i) => InteractiveViewer(
              maxScale: 4,
              child: Center(
                child: Hero(
                  tag: 'photo-${widget.photos[i].id}',
                  child: PhotoImage(api: widget.api, photo: widget.photos[i], fit: BoxFit.contain),
                ),
              ),
            ),
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
              child: Row(
                children: [
                  IconButton(
                    tooltip: 'Close',
                    icon: const Icon(Icons.close_rounded, color: Colors.white),
                    onPressed: () => Navigator.of(context).maybePop(),
                  ),
                  Expanded(
                    child: Column(
                      children: [
                        Text(
                          '${p.day.day} ${MONTHS_LONG[p.day.month - 1]} ${p.day.year}',
                          style: ink.copyWith(fontSize: 16, fontWeight: FontWeight.w600),
                        ),
                        if (p.note.isNotEmpty) Text(p.note, style: ink.copyWith(fontSize: 13, color: Colors.white70)),
                      ],
                    ),
                  ),
                  _busy
                      ? const Padding(
                          padding: EdgeInsets.all(12),
                          child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white)),
                        )
                      : IconButton(
                          key: const ValueKey('delete-photo'),
                          tooltip: 'Delete photo',
                          icon: const Icon(Icons.delete_outline_rounded, color: Colors.white),
                          onPressed: _delete,
                        ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
