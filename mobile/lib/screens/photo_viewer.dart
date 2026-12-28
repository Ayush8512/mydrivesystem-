import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/models.dart';
import '../services/api_client.dart';
import '../utils/format.dart';

/// Fast cached image widget for pooled Telegram/Google Drive files.
///
/// Reads synchronously from the in-memory LRU cache on frame 1 when available
/// and caches the download future in [State] so parent rebuilds never flicker.
class PoolFileImage extends StatefulWidget {
  final UniDriveApi api;
  final DriveFile file;
  final bool isPreview;
  final BoxFit fit;
  final int? decodeWidth;
  final int revision;
  final Widget fallback;

  const PoolFileImage({
    super.key,
    required this.api,
    required this.file,
    this.isPreview = false,
    required this.fit,
    this.decodeWidth = 400,
    this.revision = 0,
    required this.fallback,
  });

  @override
  State<PoolFileImage> createState() => _PoolFileImageState();
}

class _PoolFileImageState extends State<PoolFileImage> {
  Future<Uint8List?>? _future;
  Uint8List? _syncBytes;

  @override
  void initState() {
    super.initState();
    _initSource();
  }

  @override
  void didUpdateWidget(covariant PoolFileImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.file.id != widget.file.id ||
        oldWidget.isPreview != widget.isPreview ||
        oldWidget.api.isStandalone != widget.api.isStandalone ||
        (oldWidget.revision != widget.revision && _syncBytes == null && widget.api.cachedThumbnailSync(widget.file.id) == null)) {
      _initSource();
    }
  }

  void _initSource() {
    if (!widget.api.isStandalone) {
      _syncBytes = null;
      _future = null;
      return;
    }
    _syncBytes = widget.isPreview
        ? widget.api.cachedPreviewSync(widget.file.id)
        : widget.api.cachedThumbnailSync(widget.file.id);
    if (_syncBytes != null && !widget.isPreview) {
      _future = null;
      return;
    }
    _future = widget.isPreview
        ? widget.api.fetchPreviewBytes(widget.file)
        : widget.api.fetchThumbnailBytes(widget.file);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    if (!widget.api.isStandalone) {
      return Image.network(
        widget.api.assetUrl(
          '/api/drive/files/${widget.file.id}/${widget.isPreview ? 'preview' : 'thumbnail'}',
        ),
        fit: widget.fit,
        cacheWidth: widget.decodeWidth,
        gaplessPlayback: true,
        frameBuilder: (_, child, frame, wasSync) {
          if (wasSync || frame != null) return child;
          return Container(color: cs.surfaceContainerHighest.withValues(alpha: 0.5));
        },
        errorBuilder: (_, _, _) => widget.fallback,
      );
    }

    if (_syncBytes != null && (!widget.isPreview || _future == null)) {
      return Image.memory(
        _syncBytes!,
        fit: widget.fit,
        cacheWidth: widget.decodeWidth,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => widget.fallback,
      );
    }

    return FutureBuilder<Uint8List?>(
      future: _future,
      builder: (_, snap) {
        final data = snap.data ?? _syncBytes;
        if (data != null && data.isNotEmpty) {
          return Image.memory(
            data,
            fit: widget.fit,
            cacheWidth: widget.decodeWidth,
            gaplessPlayback: true,
            errorBuilder: (_, _, _) => widget.fallback,
          );
        }
        if (snap.connectionState == ConnectionState.waiting) {
          return Container(
            color: cs.surfaceContainerHighest.withValues(alpha: 0.55),
            child: widget.isPreview
                ? const Center(child: CircularProgressIndicator(strokeWidth: 2.2))
                : null,
          );
        }
        return widget.fallback;
      },
    );
  }
}

/// Full-screen Google Photos-style swipeable lightbox with pinch-to-zoom,
/// double-tap zoom, adjacent preloading, and quick actions.
class PhotoGalleryViewer extends StatefulWidget {
  final UniDriveApi api;
  final List<DriveFile> files;
  final int initialIndex;
  final Future<void> Function(DriveFile file) onDownload;
  final Future<bool> Function(DriveFile file) onToggleStar;
  final Future<void> Function(DriveFile file) onMove;
  final Future<bool> Function(DriveFile file) onTrash;

  const PhotoGalleryViewer({
    super.key,
    required this.api,
    required this.files,
    required this.initialIndex,
    required this.onDownload,
    required this.onToggleStar,
    required this.onMove,
    required this.onTrash,
  });

  @override
  State<PhotoGalleryViewer> createState() => _PhotoGalleryViewerState();
}

class _PhotoGalleryViewerState extends State<PhotoGalleryViewer> {
  late final PageController _pageCtrl;
  late int _index;
  late List<DriveFile> _files;
  bool _showChrome = true;
  final Map<int, TransformationController> _zoomCtrls = {};

  @override
  void initState() {
    super.initState();
    _files = List.of(widget.files);
    _index = widget.initialIndex.clamp(0, _files.length - 1);
    _pageCtrl = PageController(initialPage: _index);
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    _preloadAdjacent(_index);
  }

  @override
  void dispose() {
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    _pageCtrl.dispose();
    for (final c in _zoomCtrls.values) {
      c.dispose();
    }
    super.dispose();
  }

  TransformationController _zoomCtrlFor(int idx) =>
      _zoomCtrls.putIfAbsent(idx, TransformationController.new);

  void _preloadAdjacent(int center) {
    if (!widget.api.isStandalone) return;
    for (final offset in const [-1, 1, 2]) {
      final i = center + offset;
      if (i >= 0 && i < _files.length) {
        final f = _files[i];
        if (previewKind(f.mimeType, f.name) == 'image') {
          unawaited(widget.api.fetchPreviewBytes(f).catchError((_) => null));
        }
      }
    }
  }

  void _toggleZoom(int idx) {
    final ctrl = _zoomCtrlFor(idx);
    if (ctrl.value != Matrix4.identity()) {
      ctrl.value = Matrix4.identity();
    } else {
      ctrl.value = Matrix4.diagonal3Values(2.3, 2.3, 1.0);
    }
  }

  Future<void> _handleStar(DriveFile file) async {
    final ok = await widget.onToggleStar(file);
    if (!ok || !mounted) return;
    setState(() {
      _files[_index] = DriveFile(
        id: file.id,
        folderId: file.folderId,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        accountId: file.accountId,
        accountEmail: file.accountEmail,
        accountProvider: file.accountProvider,
        starred: !file.starred,
        trashedAt: file.trashedAt,
        updatedAt: file.updatedAt,
      );
    });
  }

  Future<void> _handleTrash(DriveFile file) async {
    final removed = await widget.onTrash(file);
    if (!removed || !mounted) return;
    setState(() {
      _files.removeAt(_index);
      if (_files.isEmpty) {
        Navigator.of(context).pop();
        return;
      }
      if (_index >= _files.length) {
        _index = _files.length - 1;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_files.isEmpty) return const SizedBox.shrink();
    final current = _files[_index];

    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          PageView.builder(
            controller: _pageCtrl,
            itemCount: _files.length,
            onPageChanged: (idx) {
              setState(() => _index = idx);
              _preloadAdjacent(idx);
            },
            itemBuilder: (_, idx) {
              final file = _files[idx];
              final kind = previewKind(file.mimeType, file.name);
              if (kind == 'video') {
                return GestureDetector(
                  onTap: () => setState(() => _showChrome = !_showChrome),
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Center(
                        child: PoolFileImage(
                          api: widget.api,
                          file: file,
                          isPreview: true,
                          decodeWidth: 1200,
                          fit: BoxFit.contain,
                          fallback: const Icon(
                            Icons.videocam_rounded,
                            color: Colors.white54,
                            size: 80,
                          ),
                        ),
                      ),
                      Center(
                        child: FilledButton.icon(
                          style: FilledButton.styleFrom(
                            backgroundColor: Colors.black.withValues(alpha: 0.72),
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
                          ),
                          onPressed: () => widget.onDownload(file),
                          icon: const Icon(Icons.play_arrow_rounded, size: 28),
                          label: Text('Play Video (${formatBytes(file.size)})'),
                        ),
                      ),
                    ],
                  ),
                );
              }
              return GestureDetector(
                onTap: () => setState(() => _showChrome = !_showChrome),
                onDoubleTap: () => _toggleZoom(idx),
                child: InteractiveViewer(
                  transformationController: _zoomCtrlFor(idx),
                  minScale: 1.0,
                  maxScale: 4.0,
                  child: Center(
                    child: Hero(
                      tag: 'media_${file.id}',
                      child: PoolFileImage(
                        api: widget.api,
                        file: file,
                        isPreview: true,
                        decodeWidth: 1600,
                        fit: BoxFit.contain,
                        fallback: const Icon(
                          Icons.broken_image_rounded,
                          color: Colors.white54,
                          size: 64,
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
          if (_showChrome)
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: Container(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.black.withValues(alpha: 0.72),
                      Colors.transparent,
                    ],
                  ),
                ),
                child: SafeArea(
                  bottom: false,
                  child: Row(
                    children: [
                      IconButton(
                        icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
                        onPressed: () => Navigator.of(context).pop(),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              current.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w600,
                                fontSize: 15,
                              ),
                            ),
                            Text(
                              '${formatDate(current.updatedAt)} • ${current.size > 0 ? formatBytes(current.size) : 'Photo'} • ${_index + 1}/${_files.length}',
                              style: const TextStyle(color: Colors.white70, fontSize: 12),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          if (_showChrome)
            Positioned(
              bottom: 0,
              left: 0,
              right: 0,
              child: Container(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.bottomCenter,
                    end: Alignment.topCenter,
                    colors: [
                      Colors.black.withValues(alpha: 0.8),
                      Colors.transparent,
                    ],
                  ),
                ),
                child: SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 12),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceAround,
                      children: [
                        _ViewerAction(
                          icon: current.starred ? Icons.star_rounded : Icons.star_outline_rounded,
                          color: current.starred ? Colors.amber : Colors.white,
                          label: current.starred ? 'Starred' : 'Star',
                          onTap: () => _handleStar(current),
                        ),
                        _ViewerAction(
                          icon: Icons.download_rounded,
                          label: 'Download',
                          onTap: () => widget.onDownload(current),
                        ),
                        _ViewerAction(
                          icon: Icons.drive_file_move_outline,
                          label: 'Move',
                          onTap: () => widget.onMove(current),
                        ),
                        _ViewerAction(
                          icon: Icons.delete_outline_rounded,
                          label: 'Trash',
                          onTap: () => _handleTrash(current),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ViewerAction extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color color;

  const _ViewerAction({
    required this.icon,
    required this.label,
    required this.onTap,
    this.color = Colors.white,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, color: color, size: 22),
            const SizedBox(height: 3),
            Text(label, style: TextStyle(color: color, fontSize: 11.5)),
          ],
        ),
      ),
    );
  }
}
