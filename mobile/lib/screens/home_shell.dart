import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/models.dart';
import '../services/api_client.dart';
import '../utils/format.dart';
import 'drives_screen.dart';
import 'photo_viewer.dart';
import 'settings_screen.dart';

class HomeShell extends StatefulWidget {
  final UniDriveApi api;
  final AuthUser user;
  final VoidCallback onSwitchServer;

  const HomeShell({
    super.key,
    required this.api,
    required this.user,
    required this.onSwitchServer,
  });

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tabIndex = 0; // 0: photos, 1: pool, 2: drives, 3: trash, 4: setup
  bool _gridMode = true;
  int _photoCols = 3;
  String _photoFilter = 'all'; // all | image | video | starred
  bool _poolStarredOnly = false;
  String? _folderId;
  String _search = '';
  bool _loadingItems = false;
  bool _syncing = false;
  DateTime? _lastBackAt;

  final Set<String> _selectedIds = {};

  PoolOverview _pool = PoolOverview.empty();
  AppSettings? _settings;
  DriveItemsResult _items = DriveItemsResult.empty();
  QueueSnapshot _queue = QueueSnapshot(jobs: const []);
  final Set<String> _seenDoneIds = {};
  Timer? _pollTimer;
  Timer? _autoSyncTimer;
  Timer? _searchDebounce;
  bool _stagingUpload = false;

  final _searchCtrl = TextEditingController();

  String get _explorerView {
    if (_tabIndex == 0) return 'photos';
    if (_tabIndex == 3) return 'trash';
    if (_tabIndex == 1 && _poolStarredOnly) return 'starred';
    return 'pool';
  }

  bool get _isExplorerTab => _tabIndex == 0 || _tabIndex == 1 || _tabIndex == 3;
  bool get _isSelecting => _selectedIds.isNotEmpty;

  @override
  void initState() {
    super.initState();
    _refreshAll();
    _runQuietCloudSync();
    _autoSyncTimer = Timer.periodic(const Duration(seconds: 90), (_) {
      _runQuietCloudSync();
    });
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _autoSyncTimer?.cancel();
    _searchDebounce?.cancel();
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _runQuietCloudSync() async {
    if (!widget.api.isStandalone || !widget.api.standalone.isAuthorized) return;
    if (mounted) setState(() => _syncing = true);
    final prevRev = widget.api.thumbRevision;
    try {
      final res = await widget.api.syncCatalog(pushSnapshot: false, quick: true);
      final recF = (res['recoveredFiles'] as num?)?.toInt() ?? 0;
      final recD = (res['recoveredFolders'] as num?)?.toInt() ?? 0;
      final remF = (res['removedFiles'] as num?)?.toInt() ?? 0;
      final revChanged = widget.api.thumbRevision != prevRev;
      if (mounted && (recF > 0 || recD > 0 || remF > 0 || revChanged || _items.files.isEmpty)) {
        await Future.wait([_refreshOverview(), _refreshItems()]);
      }
    } catch (_) {
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  void _notify(String msg, {bool isError = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(msg),
          backgroundColor: isError ? Theme.of(context).colorScheme.error : null,
        ),
      );
  }

  Future<void> _refreshAll() async {
    await Future.wait([
      _refreshOverview(),
      _refreshSettings(),
      _refreshItems(),
      _refreshQueue(),
    ]);
  }

  Future<void> _refreshOverview() async {
    try {
      final p = await widget.api.getOverview();
      if (mounted) setState(() => _pool = p);
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _refreshSettings() async {
    try {
      final s = await widget.api.getSettings();
      if (mounted) setState(() => _settings = s);
    } catch (_) {}
  }

  Future<void> _refreshItems() async {
    if (!_isExplorerTab) return;
    final showLoader = _items.files.isEmpty && _items.folders.isEmpty;
    if (showLoader && mounted) setState(() => _loadingItems = true);
    try {
      final res = await widget.api.getItems(
        view: _explorerView,
        folderId: (_tabIndex == 1 && !_poolStarredOnly && _search.isEmpty) ? _folderId : null,
        search: (_tabIndex <= 1) ? _search : '',
      );
      if (mounted) {
        setState(() {
          _items = res;
          _selectedIds.removeWhere((id) => !res.files.any((f) => f.id == id));
        });
      }
    } catch (e) {
      _notify(e.toString(), isError: true);
    } finally {
      if (mounted && _loadingItems) setState(() => _loadingItems = false);
    }
  }

  Future<void> _refreshQueue() async {
    try {
      final snap = await widget.api.getUploadQueue();
      var newlyDone = false;
      for (final j in snap.jobs) {
        if (j.status == 'done' && !_seenDoneIds.contains(j.id)) {
          _seenDoneIds.add(j.id);
          newlyDone = true;
        }
      }
      if (!mounted) return;
      setState(() => _queue = snap);
      _syncPolling(snap);
      if (newlyDone) {
        _refreshOverview();
        _refreshItems();
      }
    } catch (_) {}
  }

  void _syncPolling(QueueSnapshot snap) {
    final s = snap.summary;
    final active = (s != null && (s.uploadingCount > 0 || s.queuedCount > 0)) ||
        snap.jobs.any((j) => j.status == 'queued' || j.status == 'uploading');
    if (active && _pollTimer == null) {
      _pollTimer = Timer.periodic(const Duration(milliseconds: 900), (_) {
        _refreshQueue();
      });
    } else if (!active && _pollTimer != null) {
      _pollTimer?.cancel();
      _pollTimer = null;
    }
  }

  Future<void> _syncDesktopCatalog() async {
    if (mounted) setState(() => _syncing = true);
    _notify('Syncing with Cloud & Desktop...');
    try {
      final res = await widget.api.syncCatalog(pushSnapshot: true, quick: false);
      await _refreshAll();
      final recD = (res['recoveredFolders'] as num?)?.toInt() ?? 0;
      final recF = (res['recoveredFiles'] as num?)?.toInt() ?? 0;
      _notify('Synced! +$recD folders, +$recF files');
    } catch (e) {
      _notify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  Future<void> _pickAndUpload({bool mediaOnly = false}) async {
    if (_pool.accountCount == 0) {
      setState(() => _tabIndex = 2);
      _notify('Connect Telegram or Google Drive first');
      return;
    }
    final files = await FilePicker.pickFiles(
      type: mediaOnly ? FileType.media : FileType.any,
    );
    if (files.isEmpty) return;

    setState(() => _stagingUpload = true);
    var queued = 0;
    try {
      for (final pf in files) {
        if (pf.path == null) continue;
        await widget.api.uploadLocalFile(
          filePath: pf.path!,
          fileName: pf.name,
          folderId: _tabIndex == 1 && !_poolStarredOnly ? _folderId : null,
        );
        queued++;
      }
      if (queued > 0) {
        _notify('Queued $queued file(s) for background upload');
        await _refreshQueue();
      }
    } catch (e) {
      _notify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _stagingUpload = false);
    }
  }

  Future<void> _createNewFolder() async {
    final ctrl = TextEditingController();
    var createTgChannel = _pool.telegramCount > 0 && _folderId == null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlgState) => AlertDialog(
          title: const Text('New Folder'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: ctrl,
                autofocus: true,
                decoration: const InputDecoration(
                  labelText: 'Folder name',
                  border: OutlineInputBorder(),
                ),
              ),
              if (_pool.telegramCount > 0 && _folderId == null) ...[
                const SizedBox(height: 8),
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  value: createTgChannel,
                  onChanged: (v) => setDlgState(() => createTgChannel = v ?? false),
                  title: const Text('Also create Telegram Private Channel', style: TextStyle(fontSize: 13)),
                ),
              ],
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Create')),
          ],
        ),
      ),
    );
    if (ok != true || ctrl.text.trim().isEmpty) return;
    try {
      await widget.api.createFolder(
        ctrl.text.trim(),
        parentId: _folderId,
        createTelegramChannel: createTgChannel,
      );
      _notify('Created folder "${ctrl.text.trim()}"');
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  void _showAddSheet() {
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Upload Photos & Videos'),
              onTap: () {
                Navigator.pop(ctx);
                _pickAndUpload(mediaOnly: true);
              },
            ),
            ListTile(
              leading: const Icon(Icons.upload_file_rounded),
              title: const Text('Upload Any Document or File'),
              onTap: () {
                Navigator.pop(ctx);
                _pickAndUpload(mediaOnly: false);
              },
            ),
            if (_tabIndex == 1)
              ListTile(
                leading: const Icon(Icons.create_new_folder_rounded),
                title: const Text('Create New Folder'),
                onTap: () {
                  Navigator.pop(ctx);
                  _createNewFolder();
                },
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _downloadFile(DriveFile file) async {
    _notify('Downloading "${file.name}"...');
    try {
      await widget.api.downloadAndOpenFile(file);
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  List<DriveFile> _filteredPhotoFiles() {
    return _items.files.where((f) {
      final kind = previewKind(f.mimeType, f.name);
      if (kind != 'image' && kind != 'video') return false;
      if (_photoFilter == 'image' && kind != 'image') return false;
      if (_photoFilter == 'video' && kind != 'video') return false;
      if (_photoFilter == 'starred' && !f.starred) return false;
      return true;
    }).toList();
  }

  Future<void> _openPreview(DriveFile file, {List<DriveFile>? gallerySource}) async {
    final kind = previewKind(file.mimeType, file.name);
    if (kind == 'image' || kind == 'video') {
      final pool = (gallerySource ?? _items.files)
          .where((f) {
            final k = previewKind(f.mimeType, f.name);
            return k == 'image' || k == 'video';
          })
          .toList();
      final idx = pool.indexWhere((f) => f.id == file.id);
      if (idx >= 0) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => PhotoGalleryViewer(
              api: widget.api,
              files: pool,
              initialIndex: idx,
              onDownload: _downloadFile,
              onToggleStar: (target) async {
                try {
                  await widget.api.updateFile(target.id, {'starred': !target.starred});
                  _refreshItems();
                  return true;
                } catch (e) {
                  _notify(e.toString(), isError: true);
                  return false;
                }
              },
              onMove: _moveFile,
              onTrash: (target) => _deleteFile(target, permanent: false),
            ),
          ),
        );
        return;
      }
    }
    await _downloadFile(file);
  }

  Future<bool> _deleteFile(DriveFile file, {required bool permanent}) async {
    if (permanent) {
      final confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Delete Forever?'),
          content: Text(
            'Permanently delete "${file.name}" from UniDrive AND ${file.accountEmail} (Telegram/Drive)?',
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Delete Forever'),
            ),
          ],
        ),
      );
      if (confirm != true) return false;
    }
    try {
      await widget.api.deleteFile(file.id, permanent: permanent);
      _notify(permanent ? 'Deleted "${file.name}" from Cloud' : 'Moved "${file.name}" to Trash');
      _refreshAll();
      return true;
    } catch (e) {
      _notify(e.toString(), isError: true);
      return false;
    }
  }

  Future<void> _deleteFolder(DriveFolder folder, {required bool permanent}) async {
    if (permanent) {
      final confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Delete Folder Forever?'),
          content: Text(
            'Permanently delete "${folder.name}" and ALL files inside from UniDrive AND Telegram/Drive?',
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Delete Forever'),
            ),
          ],
        ),
      );
      if (confirm != true) return;
    }
    try {
      await widget.api.deleteFolder(folder.id, permanent: permanent);
      _notify(permanent ? 'Deleted "${folder.name}" from Cloud' : 'Moved "${folder.name}" to Trash');
      _refreshAll();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _renameItem({DriveFolder? folder, DriveFile? file}) async {
    final initial = folder?.name ?? file?.name ?? '';
    final ctrl = TextEditingController(text: initial);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Rename ${folder != null ? 'Folder' : 'File'}'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(border: OutlineInputBorder()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      ),
    );
    if (ok != true || ctrl.text.trim().isEmpty) return;
    try {
      if (folder != null) {
        await widget.api.updateFolder(folder.id, {'name': ctrl.text.trim()});
      } else if (file != null) {
        await widget.api.updateFile(file.id, {'name': ctrl.text.trim()});
      }
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<String?> _pickTargetFolder() async {
    final folders = await widget.api.getFolderTree();
    if (!mounted) return null;
    return showModalBottomSheet<String?>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const ListTile(
              title: Text('Move to Folder', style: TextStyle(fontWeight: FontWeight.w700)),
            ),
            ListTile(
              leading: const Icon(Icons.home_outlined),
              title: const Text('My Pool (Root)'),
              onTap: () => Navigator.pop(ctx, ''),
            ),
            ...folders.map(
              (fl) => ListTile(
                leading: const Icon(Icons.folder_outlined),
                title: Text(fl.name),
                onTap: () => Navigator.pop(ctx, fl.id),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _moveFile(DriveFile file) async {
    final chosen = await _pickTargetFolder();
    if (chosen == null) return;
    try {
      await widget.api.updateFile(file.id, {'folderId': chosen.isEmpty ? null : chosen});
      _notify('Moved "${file.name}"');
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _bulkStarSelected() async {
    final ids = _selectedIds.toList();
    if (ids.isEmpty) return;
    try {
      for (final id in ids) {
        await widget.api.updateFile(id, {'starred': true});
      }
      setState(() => _selectedIds.clear());
      _notify('Starred ${ids.length} item(s)');
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _bulkMoveSelected() async {
    final ids = _selectedIds.toList();
    if (ids.isEmpty) return;
    final chosen = await _pickTargetFolder();
    if (chosen == null) return;
    try {
      final target = chosen.isEmpty ? null : chosen;
      for (final id in ids) {
        await widget.api.updateFile(id, {'folderId': target});
      }
      setState(() => _selectedIds.clear());
      _notify('Moved ${ids.length} item(s)');
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _bulkRestoreSelected() async {
    final ids = _selectedIds.toList();
    if (ids.isEmpty) return;
    try {
      for (final id in ids) {
        await widget.api.restoreFile(id);
      }
      setState(() => _selectedIds.clear());
      _notify('Restored ${ids.length} item(s)');
      _refreshAll();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _bulkDeleteSelected({required bool permanent}) async {
    final ids = _selectedIds.toList();
    if (ids.isEmpty) return;
    if (permanent) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Delete ${ids.length} item(s) forever?'),
          content: const Text('This removes them from UniDrive AND Telegram / Google Drive.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Delete Forever'),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    try {
      await widget.api.bulkDeleteFiles(ids, permanent: permanent);
      setState(() => _selectedIds.clear());
      _notify(permanent ? 'Deleted ${ids.length} item(s)' : 'Moved ${ids.length} item(s) to Trash');
      _refreshAll();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  void _toggleSelect(String fileId) {
    setState(() {
      if (_selectedIds.contains(fileId)) {
        _selectedIds.remove(fileId);
      } else {
        _selectedIds.add(fileId);
      }
    });
  }

  void _showFileMenu(DriveFile file) {
    final isTrash = _explorerView == 'trash';
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text('${formatBytes(file.size)} • ${file.accountEmail}'),
            ),
            const Divider(height: 1),
            if (!isTrash) ...[
              ListTile(
                leading: const Icon(Icons.check_circle_outline_rounded),
                title: const Text('Select Multiple'),
                onTap: () {
                  Navigator.pop(ctx);
                  _toggleSelect(file.id);
                },
              ),
              ListTile(
                leading: const Icon(Icons.download_rounded),
                title: const Text('Download & Open'),
                onTap: () {
                  Navigator.pop(ctx);
                  _downloadFile(file);
                },
              ),
              ListTile(
                leading: Icon(file.starred ? Icons.star_rounded : Icons.star_outline_rounded),
                title: Text(file.starred ? 'Remove from Starred' : 'Add to Starred'),
                onTap: () async {
                  Navigator.pop(ctx);
                  await widget.api.updateFile(file.id, {'starred': !file.starred});
                  _refreshItems();
                },
              ),
              ListTile(
                leading: const Icon(Icons.drive_file_move_outline),
                title: const Text('Move to Folder'),
                onTap: () {
                  Navigator.pop(ctx);
                  _moveFile(file);
                },
              ),
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: const Text('Rename'),
                onTap: () {
                  Navigator.pop(ctx);
                  _renameItem(file: file);
                },
              ),
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: const Text('Move to Trash'),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFile(file, permanent: false);
                },
              ),
              ListTile(
                leading: Icon(Icons.delete_forever_rounded, color: Theme.of(ctx).colorScheme.error),
                title: Text(
                  'Delete Forever (Cloud too)',
                  style: TextStyle(color: Theme.of(ctx).colorScheme.error),
                ),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFile(file, permanent: true);
                },
              ),
            ] else ...[
              ListTile(
                leading: const Icon(Icons.restore_rounded),
                title: const Text('Restore'),
                onTap: () async {
                  Navigator.pop(ctx);
                  await widget.api.restoreFile(file.id);
                  _refreshAll();
                },
              ),
              ListTile(
                leading: Icon(Icons.delete_forever_rounded, color: Theme.of(ctx).colorScheme.error),
                title: Text(
                  'Delete Forever (Cloud too)',
                  style: TextStyle(color: Theme.of(ctx).colorScheme.error),
                ),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFile(file, permanent: true);
                },
              ),
            ],
          ],
        ),
      ),
    );
  }

  void _showFolderMenu(DriveFolder folder) {
    final isTrash = _explorerView == 'trash';
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.folder_rounded),
              title: Text(folder.name),
            ),
            const Divider(height: 1),
            if (!isTrash) ...[
              ListTile(
                leading: Icon(folder.starred ? Icons.star_rounded : Icons.star_outline_rounded),
                title: Text(folder.starred ? 'Remove from Starred' : 'Add to Starred'),
                onTap: () async {
                  Navigator.pop(ctx);
                  await widget.api.updateFolder(folder.id, {'starred': !folder.starred});
                  _refreshItems();
                },
              ),
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: const Text('Rename'),
                onTap: () {
                  Navigator.pop(ctx);
                  _renameItem(folder: folder);
                },
              ),
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: const Text('Move to Trash'),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFolder(folder, permanent: false);
                },
              ),
              ListTile(
                leading: Icon(Icons.delete_forever_rounded, color: Theme.of(ctx).colorScheme.error),
                title: Text(
                  'Delete Forever (Cloud too)',
                  style: TextStyle(color: Theme.of(ctx).colorScheme.error),
                ),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFolder(folder, permanent: true);
                },
              ),
            ] else ...[
              ListTile(
                leading: const Icon(Icons.restore_rounded),
                title: const Text('Restore'),
                onTap: () async {
                  Navigator.pop(ctx);
                  await widget.api.restoreFolder(folder.id);
                  _refreshAll();
                },
              ),
              ListTile(
                leading: Icon(Icons.delete_forever_rounded, color: Theme.of(ctx).colorScheme.error),
                title: Text(
                  'Delete Forever (Cloud too)',
                  style: TextStyle(color: Theme.of(ctx).colorScheme.error),
                ),
                onTap: () {
                  Navigator.pop(ctx);
                  _deleteFolder(folder, permanent: true);
                },
              ),
            ],
          ],
        ),
      ),
    );
  }

  void _openQueueSheet() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => _QueueBottomSheet(
        api: widget.api,
        initialSnapshot: _queue,
        onQueueMutated: _refreshQueue,
      ),
    );
  }

  void _handleBackPress() {
    if (_selectedIds.isNotEmpty) {
      setState(() => _selectedIds.clear());
      return;
    }
    if (_search.isNotEmpty) {
      setState(() {
        _search = '';
        _searchCtrl.clear();
      });
      _refreshItems();
      return;
    }
    if (_tabIndex == 1 && _folderId != null) {
      final crumbs = _items.breadcrumbs;
      final parentId = crumbs.length >= 2 ? crumbs[crumbs.length - 2].id : null;
      setState(() => _folderId = parentId);
      _refreshItems();
      return;
    }
    if (_tabIndex == 1 && _poolStarredOnly) {
      setState(() => _poolStarredOnly = false);
      _refreshItems();
      return;
    }
    if (_tabIndex != 0) {
      setState(() {
        _tabIndex = 0;
        _folderId = null;
      });
      _refreshItems();
      return;
    }
    final now = DateTime.now();
    if (_lastBackAt == null || now.difference(_lastBackAt!) > const Duration(seconds: 2)) {
      _lastBackAt = now;
      _notify('Press back again to exit OmniDrive');
      return;
    }
    SystemNavigator.pop();
  }

  List<({String label, List<DriveFile> files})> _groupPhotosByDate(List<DriveFile> photos) {
    final groups = <String, List<DriveFile>>{};
    final order = <String>[];
    final now = DateTime.now();
    for (final f in photos) {
      final label = formatPhotoSectionDate(f.updatedAt, now: now);
      if (!groups.containsKey(label)) {
        groups[label] = [];
        order.add(label);
      }
      groups[label]!.add(f);
    }
    return [for (final key in order) (label: key, files: groups[key]!)];
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final titles = ['Photos', 'My Pool', 'Connected Drives', 'Trash', 'Settings'];
    final summary = _queue.summary;
    final hasQueue = _queue.jobs.isNotEmpty || _stagingUpload;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _handleBackPress();
      },
      child: Scaffold(
        appBar: _isSelecting
            ? AppBar(
                leading: IconButton(
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () => setState(() => _selectedIds.clear()),
                ),
                title: Text('${_selectedIds.length} selected', style: const TextStyle(fontWeight: FontWeight.w700)),
                actions: [
                  IconButton(
                    tooltip: 'Select all',
                    icon: const Icon(Icons.select_all_rounded),
                    onPressed: () {
                      final source = _tabIndex == 0 ? _filteredPhotoFiles() : _items.files;
                      setState(() {
                        for (final f in source) {
                          _selectedIds.add(f.id);
                        }
                      });
                    },
                  ),
                  if (_tabIndex != 3) ...[
                    IconButton(
                      tooltip: 'Star selected',
                      icon: const Icon(Icons.star_outline_rounded),
                      onPressed: _bulkStarSelected,
                    ),
                    IconButton(
                      tooltip: 'Move to folder',
                      icon: const Icon(Icons.drive_file_move_outline),
                      onPressed: _bulkMoveSelected,
                    ),
                    IconButton(
                      tooltip: 'Move to Trash',
                      icon: const Icon(Icons.delete_outline_rounded),
                      onPressed: () => _bulkDeleteSelected(permanent: false),
                    ),
                  ] else ...[
                    IconButton(
                      tooltip: 'Restore selected',
                      icon: const Icon(Icons.restore_rounded),
                      onPressed: _bulkRestoreSelected,
                    ),
                    IconButton(
                      tooltip: 'Delete Forever',
                      icon: Icon(Icons.delete_forever_rounded, color: cs.error),
                      onPressed: () => _bulkDeleteSelected(permanent: true),
                    ),
                  ],
                ],
              )
            : AppBar(
                leading: (_tabIndex == 1 && _folderId != null)
                    ? IconButton(
                        icon: const Icon(Icons.arrow_back_rounded),
                        onPressed: _handleBackPress,
                        tooltip: 'Back',
                      )
                    : null,
                title: Row(
                  children: [
                    if (_tabIndex == 0)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Icon(Icons.cloud_done_rounded, color: cs.primary, size: 22),
                      ),
                    Expanded(
                      child: Text(
                        _tabIndex == 1 && _items.breadcrumbs.isNotEmpty
                            ? _items.breadcrumbs.last.name
                            : titles[_tabIndex],
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
                actions: [
                  if (_tabIndex == 0)
                    IconButton(
                      icon: Icon(_photoCols == 3 ? Icons.grid_view_rounded : Icons.view_comfy_alt_outlined),
                      onPressed: () => setState(() => _photoCols = _photoCols == 3 ? 4 : 3),
                      tooltip: _photoCols == 3 ? 'Compact 4x4 grid' : '3x3 grid',
                    ),
                  if (_tabIndex == 1)
                    IconButton(
                      icon: Icon(_gridMode ? Icons.view_list_rounded : Icons.grid_view_rounded),
                      onPressed: () => setState(() => _gridMode = !_gridMode),
                      tooltip: 'Toggle layout',
                    ),
                  if (_tabIndex == 3)
                    TextButton(
                      onPressed: () async {
                        final ok = await showDialog<bool>(
                          context: context,
                          builder: (ctx) => AlertDialog(
                            title: const Text('Empty Trash?'),
                            content: const Text(
                              'Permanently delete all trashed items from UniDrive AND Telegram / Google Drive?',
                            ),
                            actions: [
                              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                              FilledButton(
                                style: FilledButton.styleFrom(backgroundColor: cs.error),
                                onPressed: () => Navigator.pop(ctx, true),
                                child: const Text('Empty Trash'),
                              ),
                            ],
                          ),
                        );
                        if (ok == true) {
                          final n = await widget.api.emptyTrash();
                          _notify('Emptied Trash ($n files deleted)');
                          _refreshAll();
                        }
                      },
                      child: const Text('Empty'),
                    ),
                  IconButton(
                    icon: const Icon(Icons.cloud_sync_rounded),
                    onPressed: _syncDesktopCatalog,
                    tooltip: 'Sync with Desktop & Cloud',
                  ),
                  IconButton(
                    icon: const Icon(Icons.refresh_rounded),
                    onPressed: _refreshAll,
                    tooltip: 'Refresh',
                  ),
                ],
              ),
        body: Column(
          children: [
            if (_syncing) const LinearProgressIndicator(minHeight: 2),
            if (hasQueue)
              InkWell(
                onTap: _openQueueSheet,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                  color: cs.primaryContainer.withValues(alpha: 0.55),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(
                            (summary?.pausedCount ?? 0) > 0 && (summary?.uploadingCount ?? 0) == 0
                                ? Icons.pause_circle_rounded
                                : Icons.cloud_upload_rounded,
                            size: 18,
                            color: cs.primary,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _stagingUpload
                                  ? 'Staging files to upload queue...'
                                  : (summary != null && (summary.uploadingCount > 0 || summary.queuedCount > 0))
                                      ? 'Uploading ${summary.doneCount}/${summary.totalCount} • ${summary.remainingCount} left • ${formatSpeed(summary.speedBps)}'
                                      : (summary != null && summary.pausedCount > 0)
                                          ? 'Paused (${summary.doneCount}/${summary.totalCount} done • ${summary.pausedCount} paused)'
                                          : 'Uploads done (${summary?.doneCount ?? _queue.jobs.length}) — tap to view/clear',
                              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5),
                            ),
                          ),
                          if (summary != null && (summary.uploadingCount > 0 || summary.queuedCount > 0))
                            IconButton(
                              visualDensity: VisualDensity.compact,
                              tooltip: 'Pause all uploads',
                              icon: const Icon(Icons.pause_rounded, size: 20),
                              onPressed: () async {
                                await widget.api.pauseAllUploads();
                                await _refreshQueue();
                              },
                            ),
                          if (summary != null && summary.pausedCount > 0)
                            IconButton(
                              visualDensity: VisualDensity.compact,
                              tooltip: 'Start / Resume uploads',
                              icon: const Icon(Icons.play_arrow_rounded, size: 22),
                              onPressed: () async {
                                await widget.api.resumeAllUploads();
                                await _refreshQueue();
                              },
                            ),
                          if (summary != null && summary.etaSec > 0)
                            Text(
                              'ETA ${formatDuration(summary.etaSec)}',
                              style: TextStyle(fontSize: 12, color: cs.primary),
                            ),
                        ],
                      ),
                      if (summary != null && summary.totalBytes > 0) ...[
                        const SizedBox(height: 6),
                        LinearProgressIndicator(value: summary.overallPct / 100.0, minHeight: 4),
                      ],
                    ],
                  ),
                ),
              ),
            Expanded(
              child: _tabIndex == 2
                  ? DrivesScreen(
                      api: widget.api,
                      pool: _pool,
                      settings: _settings,
                      onRefreshAll: _refreshAll,
                      onNotify: _notify,
                    )
                  : _tabIndex == 4
                      ? SettingsScreen(
                          api: widget.api,
                          user: widget.user,
                          settings: _settings,
                          onRefresh: _refreshSettings,
                          onSwitchServer: widget.onSwitchServer,
                          onNotify: _notify,
                        )
                      : _tabIndex == 0
                          ? _buildPhotosBody(cs)
                          : _buildExplorerBody(cs),
            ),
          ],
        ),
        floatingActionButton: (_tabIndex == 0 || _tabIndex == 1) && !_isSelecting
            ? FloatingActionButton.extended(
                onPressed: _tabIndex == 0 ? () => _pickAndUpload(mediaOnly: true) : _showAddSheet,
                icon: Icon(_tabIndex == 0 ? Icons.add_photo_alternate_rounded : Icons.add_rounded),
                label: Text(_tabIndex == 0 ? 'Back Up' : 'Add / Upload'),
              )
            : null,
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tabIndex,
          onDestinationSelected: (idx) {
            setState(() {
              _selectedIds.clear();
              _tabIndex = idx;
              if (idx != 1) _folderId = null;
            });
            if (idx == 0 || idx == 1 || idx == 3) _refreshItems();
          },
          destinations: [
            const NavigationDestination(
              icon: Icon(Icons.photo_library_outlined),
              selectedIcon: Icon(Icons.photo_library_rounded),
              label: 'Photos',
            ),
            const NavigationDestination(
              icon: Icon(Icons.folder_outlined),
              selectedIcon: Icon(Icons.folder_rounded),
              label: 'Pool',
            ),
            Badge(
              isLabelVisible: _pool.accountCount > 0,
              label: Text('${_pool.accountCount}'),
              child: const NavigationDestination(
                icon: Icon(Icons.dns_outlined),
                selectedIcon: Icon(Icons.dns_rounded),
                label: 'Drives',
              ),
            ),
            Badge(
              isLabelVisible: _pool.trashedCount > 0,
              label: Text('${_pool.trashedCount}'),
              child: const NavigationDestination(
                icon: Icon(Icons.delete_outline_rounded),
                selectedIcon: Icon(Icons.delete_rounded),
                label: 'Trash',
              ),
            ),
            const NavigationDestination(
              icon: Icon(Icons.settings_outlined),
              selectedIcon: Icon(Icons.settings_rounded),
              label: 'Setup',
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSearchField(String hint) {
    return TextField(
      controller: _searchCtrl,
      onChanged: (v) {
        setState(() => _search = v);
        _searchDebounce?.cancel();
        _searchDebounce = Timer(const Duration(milliseconds: 180), _refreshItems);
      },
      decoration: InputDecoration(
        hintText: hint,
        prefixIcon: const Icon(Icons.search_rounded),
        suffixIcon: _search.isNotEmpty
            ? IconButton(
                icon: const Icon(Icons.close_rounded, size: 18),
                onPressed: () {
                  setState(() {
                    _search = '';
                    _searchCtrl.clear();
                  });
                  _refreshItems();
                },
              )
            : null,
        filled: true,
        fillColor: Colors.white,
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(vertical: 10, horizontal: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(28),
          borderSide: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(28),
          borderSide: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
        ),
      ),
    );
  }

  Widget _buildPhotosBody(ColorScheme cs) {
    final photos = _filteredPhotoFiles();
    final sections = _groupPhotosByDate(photos);

    return RefreshIndicator(
      onRefresh: () async {
        await _refreshItems();
        await _runQuietCloudSync();
      },
      child: CustomScrollView(
        slivers: [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _buildSearchField('Search your photos & videos...'),
                  const SizedBox(height: 8),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final opt in const [
                          (id: 'all', label: 'All Media', icon: Icons.perm_media_outlined),
                          (id: 'image', label: 'Photos', icon: Icons.photo_outlined),
                          (id: 'video', label: 'Videos', icon: Icons.videocam_outlined),
                          (id: 'starred', label: 'Favorites', icon: Icons.star_outline_rounded),
                        ])
                          Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: FilterChip(
                              avatar: Icon(opt.icon, size: 16),
                              label: Text(opt.label),
                              selected: _photoFilter == opt.id,
                              onSelected: (_) => setState(() => _photoFilter = opt.id),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (_pool.accountCount == 0)
            _buildNoAccountSliver(cs)
          else if (_loadingItems && photos.isEmpty)
            const SliverFillRemaining(
              hasScrollBody: false,
              child: Center(child: CircularProgressIndicator()),
            )
          else if (photos.isEmpty)
            SliverFillRemaining(
              hasScrollBody: false,
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.photo_library_outlined, size: 54, color: cs.primary.withValues(alpha: 0.7)),
                      const SizedBox(height: 10),
                      const Text(
                        'No photos or videos here yet',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Tap Back Up below or Sync to load your Telegram photo timeline.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: cs.onSurfaceVariant, fontSize: 13),
                      ),
                    ],
                  ),
                ),
              ),
            )
          else
            for (final sec in sections) ...[
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(14, 14, 14, 6),
                  child: Row(
                    children: [
                      Text(
                        sec.label,
                        style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                      ),
                      const Spacer(),
                      Text(
                        '${sec.files.length}',
                        style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant),
                      ),
                    ],
                  ),
                ),
              ),
              SliverGrid.builder(
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: _photoCols,
                  mainAxisSpacing: 2.5,
                  crossAxisSpacing: 2.5,
                  childAspectRatio: 1.0,
                ),
                itemCount: sec.files.length,
                itemBuilder: (_, idx) {
                  final file = sec.files[idx];
                  final selected = _selectedIds.contains(file.id);
                  final isVideo = previewKind(file.mimeType, file.name) == 'video';
                  return GestureDetector(
                    onTap: _isSelecting
                        ? () => _toggleSelect(file.id)
                        : () => _openPreview(file, gallerySource: photos),
                    onLongPress: () => _toggleSelect(file.id),
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        AnimatedPadding(
                          duration: const Duration(milliseconds: 140),
                          padding: EdgeInsets.all(selected ? 6 : 0),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(selected ? 10 : 0),
                            child: Hero(
                              tag: 'media_${file.id}',
                              child: PoolFileImage(
                                api: widget.api,
                                file: file,
                                decodeWidth: _photoCols >= 4 ? 260 : 360,
                                revision: widget.api.thumbRevision,
                                fit: BoxFit.cover,
                                fallback: Container(
                                  color: cs.surfaceContainerHighest,
                                  child: Icon(
                                    isVideo ? Icons.videocam_rounded : Icons.image_outlined,
                                    color: cs.primary,
                                    size: 30,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        if (isVideo)
                          Positioned(
                            right: 6,
                            top: 6,
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                              decoration: BoxDecoration(
                                color: Colors.black.withValues(alpha: 0.62),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 15),
                            ),
                          ),
                        if (file.starred && !selected)
                          const Positioned(
                            left: 6,
                            bottom: 6,
                            child: Icon(Icons.star_rounded, color: Colors.amber, size: 16),
                          ),
                        if (selected)
                          Positioned(
                            top: 8,
                            left: 8,
                            child: CircleAvatar(
                              radius: 12,
                              backgroundColor: cs.primary,
                              child: const Icon(Icons.check_rounded, color: Colors.white, size: 15),
                            ),
                          ),
                      ],
                    ),
                  );
                },
              ),
            ],
          const SliverToBoxAdapter(child: SizedBox(height: 88)),
        ],
      ),
    );
  }

  Widget _buildNoAccountSliver(ColorScheme cs) {
    return SliverFillRemaining(
      hasScrollBody: false,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.cloud_off_rounded, size: 52, color: cs.primary),
              const SizedBox(height: 12),
              const Text(
                'No storage accounts connected yet',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 6),
              Text(
                'Connect Telegram (Unlimited) or Google Drive (15 GB) to start storing.',
                textAlign: TextAlign.center,
                style: TextStyle(color: cs.onSurfaceVariant),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: () => setState(() => _tabIndex = 2),
                icon: const Icon(Icons.send_rounded),
                label: const Text('Connect Telegram / Drives'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildExplorerBody(ColorScheme cs) {
    return RefreshIndicator(
      onRefresh: _refreshItems,
      child: CustomScrollView(
        slivers: [
          if (_tabIndex == 1)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _buildSearchField('Search across all pooled drives...'),
                    const SizedBox(height: 8),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Row(
                        children: [
                          FilterChip(
                            label: const Text('All Files'),
                            selected: !_poolStarredOnly,
                            onSelected: (_) {
                              setState(() => _poolStarredOnly = false);
                              _refreshItems();
                            },
                          ),
                          const SizedBox(width: 8),
                          FilterChip(
                            avatar: const Icon(Icons.star_outline_rounded, size: 16),
                            label: const Text('Starred'),
                            selected: _poolStarredOnly,
                            onSelected: (_) {
                              setState(() {
                                _poolStarredOnly = true;
                                _folderId = null;
                              });
                              _refreshItems();
                            },
                          ),
                        ],
                      ),
                    ),
                    if (!_poolStarredOnly && (_items.breadcrumbs.isNotEmpty || _folderId != null))
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.only(top: 6),
                        child: Row(
                          children: [
                            ActionChip(
                              label: const Text('My Pool'),
                              onPressed: () {
                                setState(() => _folderId = null);
                                _refreshItems();
                              },
                            ),
                            ..._items.breadcrumbs.map(
                              (b) => Row(
                                children: [
                                  const Icon(Icons.chevron_right_rounded, size: 18),
                                  ActionChip(
                                    label: Text(b.name),
                                    onPressed: () {
                                      setState(() => _folderId = b.id);
                                      _refreshItems();
                                    },
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ),
          if (_pool.accountCount == 0 && _tabIndex == 1)
            _buildNoAccountSliver(cs)
          else if (_loadingItems && _items.folders.isEmpty && _items.files.isEmpty)
            const SliverFillRemaining(
              hasScrollBody: false,
              child: Center(child: CircularProgressIndicator()),
            )
          else if (_items.folders.isEmpty && _items.files.isEmpty)
            const SliverFillRemaining(
              hasScrollBody: false,
              child: Center(child: Text('No items here yet')),
            )
          else ...[
            if (_items.folders.isNotEmpty)
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
                sliver: SliverList.builder(
                  itemCount: _items.folders.length,
                  itemBuilder: (_, idx) {
                    final folder = _items.folders[idx];
                    return Card(
                      elevation: 0,
                      margin: const EdgeInsets.only(bottom: 8),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(color: cs.outlineVariant),
                      ),
                      child: ListTile(
                        leading: Icon(Icons.folder_rounded, color: cs.primary, size: 28),
                        title: Text(folder.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text(folder.telegramChannelId != null ? 'Telegram Channel' : 'Folder'),
                        trailing: IconButton(
                          icon: const Icon(Icons.more_vert_rounded),
                          onPressed: () => _showFolderMenu(folder),
                        ),
                        onTap: _explorerView == 'trash'
                            ? null
                            : () {
                                setState(() {
                                  _tabIndex = 1;
                                  _poolStarredOnly = false;
                                  _folderId = folder.id;
                                });
                                _refreshItems();
                              },
                      ),
                    );
                  },
                ),
              ),
            if (_items.files.isNotEmpty && _gridMode)
              SliverPadding(
                padding: const EdgeInsets.all(14),
                sliver: SliverGrid.builder(
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 2,
                    mainAxisSpacing: 10,
                    crossAxisSpacing: 10,
                    childAspectRatio: 0.9,
                  ),
                  itemCount: _items.files.length,
                  itemBuilder: (_, idx) {
                    final file = _items.files[idx];
                    final kind = previewKind(file.mimeType, file.name);
                    final isMedia = kind == 'image' || kind == 'video';
                    final selected = _selectedIds.contains(file.id);
                    return Card(
                      elevation: 0,
                      clipBehavior: Clip.antiAlias,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(
                          color: selected ? cs.primary : cs.outlineVariant,
                          width: selected ? 2 : 1,
                        ),
                      ),
                      child: InkWell(
                        onTap: _isSelecting
                            ? () => _toggleSelect(file.id)
                            : (_explorerView == 'trash'
                                ? () => _showFileMenu(file)
                                : () => _openPreview(file)),
                        onLongPress: () => _toggleSelect(file.id),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Expanded(
                              child: Stack(
                                fit: StackFit.expand,
                                children: [
                                  isMedia
                                      ? PoolFileImage(
                                          api: widget.api,
                                          file: file,
                                          decodeWidth: 420,
                                          revision: widget.api.thumbRevision,
                                          fit: BoxFit.cover,
                                          fallback: Container(
                                            color: cs.surfaceContainerHighest.withValues(alpha: 0.45),
                                            child: Center(
                                              child: Icon(
                                                kind == 'video'
                                                    ? Icons.play_circle_outline_rounded
                                                    : Icons.image_outlined,
                                                size: 40,
                                                color: cs.primary,
                                              ),
                                            ),
                                          ),
                                        )
                                      : Container(
                                          color: cs.surfaceContainerHighest.withValues(alpha: 0.45),
                                          child: Center(
                                            child: Icon(
                                              kind == 'pdf'
                                                  ? Icons.picture_as_pdf_outlined
                                                  : Icons.insert_drive_file_outlined,
                                              size: 40,
                                              color: cs.primary,
                                            ),
                                          ),
                                        ),
                                  if (kind == 'video')
                                    Positioned(
                                      right: 8,
                                      top: 8,
                                      child: Container(
                                        padding: const EdgeInsets.all(4),
                                        decoration: BoxDecoration(
                                          color: Colors.black.withValues(alpha: 0.6),
                                          shape: BoxShape.circle,
                                        ),
                                        child: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 16),
                                      ),
                                    ),
                                  if (selected)
                                    Positioned(
                                      top: 8,
                                      left: 8,
                                      child: CircleAvatar(
                                        radius: 12,
                                        backgroundColor: cs.primary,
                                        child: const Icon(Icons.check_rounded, color: Colors.white, size: 15),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(10, 6, 4, 8),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          file.name,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5),
                                        ),
                                        Text(
                                          '${formatBytes(file.size)} • ${file.accountEmail}',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(fontSize: 11, color: cs.onSurfaceVariant),
                                        ),
                                      ],
                                    ),
                                  ),
                                  IconButton(
                                    visualDensity: VisualDensity.compact,
                                    icon: const Icon(Icons.more_vert_rounded, size: 18),
                                    onPressed: () => _showFileMenu(file),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
              )
            else if (_items.files.isNotEmpty)
              SliverPadding(
                padding: const EdgeInsets.all(14),
                sliver: SliverList.builder(
                  itemCount: _items.files.length,
                  itemBuilder: (_, idx) {
                    final file = _items.files[idx];
                    final kind = previewKind(file.mimeType, file.name);
                    final isMedia = kind == 'image' || kind == 'video';
                    final selected = _selectedIds.contains(file.id);
                    return Card(
                      elevation: 0,
                      margin: const EdgeInsets.only(bottom: 8),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(
                          color: selected ? cs.primary : cs.outlineVariant,
                          width: selected ? 2 : 1,
                        ),
                      ),
                      child: ListTile(
                        leading: isMedia
                            ? ClipRRect(
                                borderRadius: BorderRadius.circular(8),
                                child: SizedBox(
                                  width: 44,
                                  height: 44,
                                  child: PoolFileImage(
                                    api: widget.api,
                                    file: file,
                                    decodeWidth: 160,
                                    revision: widget.api.thumbRevision,
                                    fit: BoxFit.cover,
                                    fallback: Icon(
                                      kind == 'video' ? Icons.videocam_rounded : Icons.image_outlined,
                                      color: cs.primary,
                                    ),
                                  ),
                                ),
                              )
                            : Icon(Icons.insert_drive_file_outlined, color: cs.primary),
                        title: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text('${formatBytes(file.size)} • ${file.accountEmail}'),
                        trailing: IconButton(
                          icon: const Icon(Icons.more_vert_rounded),
                          onPressed: () => _showFileMenu(file),
                        ),
                        onLongPress: () => _toggleSelect(file.id),
                        onTap: _isSelecting
                            ? () => _toggleSelect(file.id)
                            : (_explorerView == 'trash'
                                ? () => _showFileMenu(file)
                                : () => _openPreview(file)),
                      ),
                    );
                  },
                ),
              ),
          ],
          const SliverToBoxAdapter(child: SizedBox(height: 88)),
        ],
      ),
    );
  }
}

class _QueueBottomSheet extends StatefulWidget {
  final UniDriveApi api;
  final QueueSnapshot initialSnapshot;
  final Future<void> Function() onQueueMutated;

  const _QueueBottomSheet({
    required this.api,
    required this.initialSnapshot,
    required this.onQueueMutated,
  });

  @override
  State<_QueueBottomSheet> createState() => _QueueBottomSheetState();
}

class _QueueBottomSheetState extends State<_QueueBottomSheet> {
  late QueueSnapshot _snap;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _snap = widget.initialSnapshot;
    _timer = Timer.periodic(const Duration(milliseconds: 900), (_) => _reload());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _reload() async {
    try {
      final next = await widget.api.getUploadQueue();
      if (mounted) setState(() => _snap = next);
      await widget.onQueueMutated();
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final s = _snap.summary;
    final hasRunning = (s?.uploadingCount ?? 0) > 0 || (s?.queuedCount ?? 0) > 0;
    final hasPaused = (s?.pausedCount ?? 0) > 0;

    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      s != null
                          ? (hasRunning
                              ? 'Uploading (${s.doneCount}/${s.totalCount} done • ${s.remainingCount} left)'
                              : hasPaused
                                  ? 'Paused (${s.doneCount}/${s.totalCount} done • ${s.pausedCount} paused)'
                                  : 'Uploads (${s.doneCount}/${s.totalCount} done)')
                          : 'Uploads',
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                    ),
                    if (s != null && s.totalBytes > 0)
                      Text(
                        '${formatBytes(s.uploadedBytes)} / ${formatBytes(s.totalBytes)} • ${formatSpeed(s.speedBps)} • ETA ${formatDuration(s.etaSec)}',
                        style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant),
                      ),
                  ],
                ),
              ),
              if (hasRunning)
                IconButton(
                  tooltip: 'Pause All',
                  onPressed: () async {
                    await widget.api.pauseAllUploads();
                    await _reload();
                  },
                  icon: const Icon(Icons.pause_rounded),
                ),
              if (hasPaused)
                IconButton(
                  tooltip: 'Start / Resume All',
                  onPressed: () async {
                    await widget.api.resumeAllUploads();
                    await _reload();
                  },
                  icon: const Icon(Icons.play_arrow_rounded),
                ),
              if ((s?.failedCount ?? 0) > 0)
                IconButton(
                  tooltip: 'Retry failed',
                  onPressed: () async {
                    await widget.api.retryFailedUploads();
                    await _reload();
                  },
                  icon: const Icon(Icons.refresh_rounded),
                ),
              IconButton(
                tooltip: 'Clear / Cancel',
                onPressed: () async {
                  final nav = Navigator.of(context);
                  if ((s?.remainingCount ?? 0) > 0) {
                    await widget.api.cancelPendingUploads();
                  }
                  await widget.api.clearUploadQueue();
                  await _reload();
                  if (mounted) nav.pop();
                },
                icon: const Icon(Icons.clear_all_rounded),
              ),
            ],
          ),
          if ((s?.rateLimitWaitSec ?? 0) > 0) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: const Color(0xFFFFFBEB),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFFDE68A)),
              ),
              child: Text(
                'Telegram rate-limit cooldown (${s!.rateLimitWaitSec}s) — auto-resuming safely',
                style: const TextStyle(color: Color(0xFFB45309), fontSize: 12),
              ),
            ),
          ],
          const SizedBox(height: 10),
          Flexible(
            child: ListView.separated(
              shrinkWrap: true,
              itemCount: _snap.jobs.length,
              separatorBuilder: (_, _) => const Divider(height: 12),
              itemBuilder: (_, idx) {
                final j = _snap.jobs[idx];
                final pct = j.status == 'done' ? 100 : (j.status == 'queued' ? 0 : j.progress);
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            j.relativePath ?? j.fileName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                          ),
                        ),
                        Text('$pct%', style: const TextStyle(fontSize: 12)),
                        if (j.status == 'paused')
                          IconButton(
                            visualDensity: VisualDensity.compact,
                            tooltip: 'Start / Resume',
                            icon: const Icon(Icons.play_arrow_rounded, size: 19),
                            onPressed: () async {
                              await widget.api.resumeUploadJob(j.id);
                              await _reload();
                            },
                          ),
                        if (j.status == 'queued' || j.status == 'uploading')
                          IconButton(
                            visualDensity: VisualDensity.compact,
                            tooltip: 'Pause',
                            icon: const Icon(Icons.pause_rounded, size: 18),
                            onPressed: () async {
                              await widget.api.pauseUploadJob(j.id);
                              await _reload();
                            },
                          ),
                        if (j.status == 'failed')
                          IconButton(
                            visualDensity: VisualDensity.compact,
                            tooltip: 'Retry',
                            icon: const Icon(Icons.refresh_rounded, size: 18),
                            onPressed: () async {
                              await widget.api.retryUploadJob(j.id);
                              await _reload();
                            },
                          ),
                        if (j.status == 'queued' || j.status == 'uploading' || j.status == 'paused')
                          IconButton(
                            visualDensity: VisualDensity.compact,
                            tooltip: 'Cancel',
                            icon: const Icon(Icons.close_rounded, size: 18),
                            onPressed: () async {
                              await widget.api.cancelUploadJob(j.id);
                              await _reload();
                            },
                          ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    LinearProgressIndicator(value: pct / 100.0, minHeight: 5),
                    const SizedBox(height: 3),
                    Text(
                      j.error ??
                          '${j.phase} • ${formatBytes(j.uploadedBytes)} / ${formatBytes(j.size)}'
                              '${j.speedBps > 0 ? ' • ${formatSpeed(j.speedBps)}' : ''}'
                              '${j.etaSec > 0 ? ' • ${formatDuration(j.etaSec)}' : ''}',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: j.error != null ? Theme.of(context).colorScheme.error : Colors.grey.shade700,
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
