import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/api_client.dart';
import '../utils/format.dart';
import 'drives_screen.dart';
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
  int _tabIndex = 0; // 0: pool, 1: starred, 2: trash, 3: drives, 4: setup
  bool _gridMode = true;
  String? _folderId;
  String _search = '';
  bool _loadingItems = false;

  PoolOverview _pool = PoolOverview.empty();
  AppSettings? _settings;
  DriveItemsResult _items = DriveItemsResult.empty();
  QueueSnapshot _queue = QueueSnapshot(jobs: const []);
  final Set<String> _seenDoneIds = {};
  Timer? _pollTimer;
  Timer? _autoSyncTimer;
  bool _stagingUpload = false;

  final _searchCtrl = TextEditingController();

  String get _explorerView {
    if (_tabIndex == 1) return 'starred';
    if (_tabIndex == 2) return 'trash';
    return 'pool';
  }

  bool get _isExplorerTab => _tabIndex <= 2;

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
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _runQuietCloudSync() async {
    if (!widget.api.isStandalone) return;
    try {
      final res = await widget.api.syncCatalog(pushSnapshot: false);
      final recF = (res['recoveredFiles'] as num?)?.toInt() ?? 0;
      final recD = (res['recoveredFolders'] as num?)?.toInt() ?? 0;
      final remF = (res['removedFiles'] as num?)?.toInt() ?? 0;
      if (mounted && (recF > 0 || recD > 0 || remF > 0)) {
        await Future.wait([_refreshOverview(), _refreshItems()]);
      }
    } catch (_) {}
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
    _runQuietCloudSync();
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
    if (mounted) setState(() => _loadingItems = true);
    try {
      final res = await widget.api.getItems(
        view: _explorerView,
        folderId: (_explorerView == 'pool' && _search.isEmpty) ? _folderId : null,
        search: _explorerView == 'pool' ? _search : '',
      );
      if (mounted) setState(() => _items = res);
    } catch (e) {
      _notify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _loadingItems = false);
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
    _notify('Syncing with Cloud & Desktop...');
    try {
      final res = await widget.api.syncCatalog();
      await _refreshAll();
      final recD = (res['recoveredFolders'] as num?)?.toInt() ?? 0;
      final recF = (res['recoveredFiles'] as num?)?.toInt() ?? 0;
      _notify('Synced! +$recD folders, +$recF files');
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
  }

  Future<void> _pickAndUpload() async {
    if (_pool.accountCount == 0) {
      setState(() => _tabIndex = 3);
      _notify('Connect Telegram or Google Drive first');
      return;
    }
    final files = await FilePicker.pickFiles();
    if (files.isEmpty) return;

    setState(() => _stagingUpload = true);
    var queued = 0;
    try {
      for (final pf in files) {
        if (pf.path == null) continue;
        await widget.api.uploadLocalFile(
          filePath: pf.path!,
          fileName: pf.name,
          folderId: _explorerView == 'pool' ? _folderId : null,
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
              leading: const Icon(Icons.upload_file_rounded),
              title: const Text('Upload Photos, Videos & Files'),
              onTap: () {
                Navigator.pop(ctx);
                _pickAndUpload();
              },
            ),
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

  void _openPreview(DriveFile file) {
    if (previewKind(file.mimeType, file.name) == 'image') {
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            backgroundColor: Colors.black,
            appBar: AppBar(
              backgroundColor: Colors.black,
              foregroundColor: Colors.white,
              title: Text(file.name, overflow: TextOverflow.ellipsis),
              actions: [
                IconButton(
                  icon: const Icon(Icons.download_rounded),
                  onPressed: () => _downloadFile(file),
                ),
              ],
            ),
            body: Center(
              child: InteractiveViewer(
                child: _PoolFileImage(
                  api: widget.api,
                  file: file,
                  isPreview: true,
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
        ),
      );
      return;
    }
    _downloadFile(file);
  }

  Future<void> _deleteFile(DriveFile file, {required bool permanent}) async {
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
      if (confirm != true) return;
    }
    try {
      await widget.api.deleteFile(file.id, permanent: permanent);
      _notify(permanent ? 'Deleted "${file.name}" from Cloud' : 'Moved "${file.name}" to Trash');
      _refreshAll();
    } catch (e) {
      _notify(e.toString(), isError: true);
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

  Future<void> _moveFile(DriveFile file) async {
    final folders = await widget.api.getFolderTree();
    if (!mounted) return;
    final chosen = await showModalBottomSheet<String?>(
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
    if (chosen == null) return;
    try {
      await widget.api.updateFile(file.id, {'folderId': chosen.isEmpty ? null : chosen});
      _notify('Moved "${file.name}"');
      _refreshItems();
    } catch (e) {
      _notify(e.toString(), isError: true);
    }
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

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final titles = ['My Drive Pool', 'Starred', 'Trash', 'Connected Drives', 'Settings'];
    final summary = _queue.summary;
    final hasQueue = _queue.jobs.isNotEmpty || _stagingUpload;

    return Scaffold(
      appBar: AppBar(
        title: Text(titles[_tabIndex], style: const TextStyle(fontWeight: FontWeight.w700)),
        actions: [
          if (_isExplorerTab) ...[
            if (_tabIndex == 2)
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
              icon: Icon(_gridMode ? Icons.view_list_rounded : Icons.grid_view_rounded),
              onPressed: () => setState(() => _gridMode = !_gridMode),
              tooltip: 'Toggle layout',
            ),
          ],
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
            child: _tabIndex == 3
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
                    : _buildExplorerBody(cs),
          ),
        ],
      ),
      floatingActionButton: _tabIndex == 0
          ? FloatingActionButton.extended(
              onPressed: _showAddSheet,
              icon: const Icon(Icons.add_rounded),
              label: const Text('Add / Upload'),
            )
          : null,
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (idx) {
          setState(() {
            _tabIndex = idx;
            if (idx != 0) _folderId = null;
          });
          if (idx <= 2) _refreshItems();
        },
        destinations: [
          const NavigationDestination(icon: Icon(Icons.folder_outlined), label: 'Pool'),
          const NavigationDestination(icon: Icon(Icons.star_outline_rounded), label: 'Starred'),
          Badge(
            isLabelVisible: _pool.trashedCount > 0,
            label: Text('${_pool.trashedCount}'),
            child: const NavigationDestination(icon: Icon(Icons.delete_outline), label: 'Trash'),
          ),
          Badge(
            label: Text('${_pool.accountCount}'),
            child: const NavigationDestination(icon: Icon(Icons.dns_outlined), label: 'Drives'),
          ),
          const NavigationDestination(icon: Icon(Icons.settings_outlined), label: 'Setup'),
        ],
      ),
    );
  }

  Widget _buildExplorerBody(ColorScheme cs) {
    return RefreshIndicator(
      onRefresh: _refreshItems,
      child: CustomScrollView(
        slivers: [
          if (_tabIndex == 0)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      controller: _searchCtrl,
                      onChanged: (v) {
                        _search = v;
                        _refreshItems();
                      },
                      decoration: InputDecoration(
                        hintText: 'Search across all pooled drives...',
                        prefixIcon: const Icon(Icons.search_rounded),
                        isDense: true,
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                    ),
                    if (_items.breadcrumbs.isNotEmpty || _folderId != null)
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
          if (_pool.accountCount == 0 && _tabIndex == 0)
            SliverFillRemaining(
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
                        onPressed: () => setState(() => _tabIndex = 3),
                        icon: const Icon(Icons.send_rounded),
                        label: const Text('Connect Telegram / Drives'),
                      ),
                    ],
                  ),
                ),
              ),
            )
          else if (_loadingItems)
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
                                  _tabIndex = 0;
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
                    final isImg = previewKind(file.mimeType, file.name) == 'image';
                    return Card(
                      elevation: 0,
                      clipBehavior: Clip.antiAlias,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(color: cs.outlineVariant),
                      ),
                      child: InkWell(
                        onTap: _explorerView == 'trash' ? () => _showFileMenu(file) : () => _openPreview(file),
                        onLongPress: () => _showFileMenu(file),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Expanded(
                              child: isImg
                                  ? _PoolFileImage(
                                      api: widget.api,
                                      file: file,
                                      fit: BoxFit.cover,
                                      fallback: const Center(
                                        child: Icon(Icons.image_outlined, size: 36),
                                      ),
                                    )
                                  : Container(
                                      color: cs.surfaceContainerHighest.withValues(alpha: 0.45),
                                      child: Center(
                                        child: Icon(
                                          previewKind(file.mimeType, file.name) == 'video'
                                              ? Icons.play_circle_outline_rounded
                                              : Icons.insert_drive_file_outlined,
                                          size: 40,
                                          color: cs.primary,
                                        ),
                                      ),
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
                    return Card(
                      elevation: 0,
                      margin: const EdgeInsets.only(bottom: 8),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(color: cs.outlineVariant),
                      ),
                      child: ListTile(
                        leading: previewKind(file.mimeType, file.name) == 'image'
                            ? ClipRRect(
                                borderRadius: BorderRadius.circular(8),
                                child: SizedBox(
                                  width: 44,
                                  height: 44,
                                  child: _PoolFileImage(
                                    api: widget.api,
                                    file: file,
                                    fit: BoxFit.cover,
                                    fallback: const Icon(Icons.image_outlined),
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
                        onTap: _explorerView == 'trash' ? () => _showFileMenu(file) : () => _openPreview(file),
                      ),
                    );
                  },
                ),
              ),
          ],
          const SliverToBoxAdapter(child: SizedBox(height: 84)),
        ],
      ),
    );
  }
}

class _PoolFileImage extends StatelessWidget {
  final UniDriveApi api;
  final DriveFile file;
  final bool isPreview;
  final BoxFit fit;
  final Widget fallback;

  const _PoolFileImage({
    required this.api,
    required this.file,
    this.isPreview = false,
    required this.fit,
    required this.fallback,
  });

  @override
  Widget build(BuildContext context) {
    if (!api.isStandalone) {
      return Image.network(
        api.assetUrl('/api/drive/files/${file.id}/${isPreview ? 'preview' : 'thumbnail'}'),
        fit: fit,
        errorBuilder: (_, _, _) => fallback,
      );
    }
    return FutureBuilder<Uint8List?>(
      future: isPreview ? api.fetchPreviewBytes(file) : api.fetchThumbnailBytes(file),
      builder: (_, snap) {
        final data = snap.data;
        if (data != null && data.isNotEmpty) {
          return Image.memory(data, fit: fit, errorBuilder: (_, _, _) => fallback);
        }
        if (snap.connectionState == ConnectionState.waiting) {
          return const Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)));
        }
        return fallback;
      },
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
