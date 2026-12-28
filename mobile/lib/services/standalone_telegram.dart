import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:mtflute/mtflute.dart' as tg;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/models.dart';
import '../utils/format.dart';
import '../utils/media_thumb.dart';

String formatTelegramCaption(String fileName, [String folderPath = '']) {
  final cleanFolder = folderPath
      .replaceAll(RegExp(r'[\[\]\r\n]'), ' ')
      .replaceAll(RegExp(r'^/+|/+$'), '')
      .trim();
  final tag = cleanFolder.isNotEmpty ? '[UniDrive|folder:$cleanFolder]' : '[UniDrive|root]';
  final full = '$tag $fileName';
  return full.length > 1024 ? full.substring(0, 1024) : full;
}

({String? folderPath, String fileName}) parseTelegramCaption(String caption, String fallbackName) {
  final text = caption.trim();
  final folderMatch = RegExp(r'^\[UniDrive\|folder:([^\]]+)\]\s*(.*)$', dotAll: true).firstMatch(text);
  if (folderMatch != null) {
    final name = (folderMatch.group(2) ?? '').trim();
    return (
      folderPath: (folderMatch.group(1) ?? '').trim(),
      fileName: name.isNotEmpty ? name : fallbackName,
    );
  }
  final rootMatch = RegExp(r'^\[UniDrive\|root\]\s*(.*)$', dotAll: true).firstMatch(text);
  if (rootMatch != null) {
    final name = (rootMatch.group(1) ?? '').trim();
    return (
      folderPath: '',
      fileName: name.isNotEmpty ? name : fallbackName,
    );
  }
  return (
    folderPath: null,
    fileName: fallbackName.isNotEmpty ? fallbackName : text,
  );
}

class _PauseException implements Exception {
  const _PauseException();
}

class StandaloneTelegramPool {
  static const _kApiId = 'unidrive_standalone_tg_api_id';
  static const _kApiHash = 'unidrive_standalone_tg_api_hash';
  static const _kPhone = 'unidrive_standalone_tg_phone';
  static const _kHandle = 'unidrive_standalone_tg_handle';
  static const _kDisplayName = 'unidrive_standalone_tg_display_name';
  static const _kRootChannelId = 'unidrive_standalone_root_channel';
  static const _kAuthorized = 'unidrive_standalone_authorized';
  static const _kIsPremium = 'unidrive_standalone_is_premium';

  static const _rootTitle = 'UniDrive - Root';
  static const _freeLimit = 2 * 1024 * 1024 * 1024;
  static const _premiumLimit = 4 * 1024 * 1024 * 1024;

  String _apiId = '';
  String _apiHash = '';
  String _phone = '';
  String _handle = '';
  String _displayName = '';
  String _rootChannelId = '';
  bool _authorized = false;
  bool _isPremium = false;

  tg.MtpClient? _client;
  tg.MtpClient? _pendingClient;
  String _pendingPhone = '';
  String _pendingCodeHash = '';

  final Map<String, Map<String, dynamic>> _folders = {};
  final Map<String, Map<String, dynamic>> _files = {};
  final List<Map<String, dynamic>> _jobs = [];

  final Map<String, tg.Channel> _channelCache = {};
  final Map<String, Uint8List> _memThumbs = {};
  final Map<String, Uint8List> _memPreviews = {};
  final Map<String, Future<Uint8List?>> _thumbInFlight = {};
  final Map<String, Future<Uint8List?>> _previewInFlight = {};
  String? _cachedThumbDirPath;
  int _activeThumbDownloads = 0;
  final List<Completer<void>> _thumbWaiters = [];
  int _thumbRevision = 0;
  bool _queuePaused = false;
  bool _pumping = false;
  final Set<String> _pausedIds = {};
  final Set<String> _cancelledIds = {};
  int _rateLimitUntilMs = 0;

  int get thumbRevision => _thumbRevision;
  Uint8List? cachedThumbnailSync(String fileId) => _memThumbs[fileId];
  Uint8List? cachedPreviewSync(String fileId) => _memPreviews[fileId] ?? _memThumbs[fileId];

  Future<void> _cacheThumbBytes(String fileId, Uint8List bytes) async {
    if (bytes.isEmpty) return;
    _putMemThumb(fileId, bytes);
    try {
      final tDir = await _thumbDir();
      final cacheFile = File('${tDir.path}${Platform.pathSeparator}$fileId.jpg');
      await cacheFile.writeAsBytes(bytes);
    } catch (_) {}
  }

  Uint8List? _extractInlineThumbBytes(List<tg.PhotoSize>? sizes) {
    if (sizes == null || sizes.isEmpty) return null;
    for (final s in sizes.reversed) {
      if (s is tg.PhotoCachedSize && s.bytes.isNotEmpty) {
        return s.bytes;
      }
    }
    for (final s in sizes.reversed) {
      if (s is tg.PhotoStrippedSize && s.bytes.isNotEmpty) {
        final inflated = tg.inflateStrippedThumb(s.bytes);
        if (inflated.isNotEmpty) return inflated;
      }
    }
    return null;
  }

  void _putMemThumb(String fileId, Uint8List bytes) {
    _memThumbs.remove(fileId);
    _memThumbs[fileId] = bytes;
    while (_memThumbs.length > 240) {
      _memThumbs.remove(_memThumbs.keys.first);
    }
  }

  void _putMemPreview(String fileId, Uint8List bytes) {
    _memPreviews.remove(fileId);
    _memPreviews[fileId] = bytes;
    while (_memPreviews.length > 32) {
      _memPreviews.remove(_memPreviews.keys.first);
    }
  }

  Future<T> _withThumbGate<T>(Future<T> Function() fn) async {
    while (_activeThumbDownloads >= 4) {
      final c = Completer<void>();
      _thumbWaiters.add(c);
      await c.future;
    }
    _activeThumbDownloads++;
    try {
      return await fn();
    } finally {
      _activeThumbDownloads--;
      if (_thumbWaiters.isNotEmpty) {
        _thumbWaiters.removeAt(0).complete();
      }
    }
  }

  bool get isConfigured => _apiId.isNotEmpty && _apiHash.isNotEmpty;
  bool get isAuthorized => _authorized && isConfigured;
  String get apiId => _apiId;
  String get apiHash => _apiHash;
  String get handle => _handle.isNotEmpty ? _handle : (_phone.isNotEmpty ? _phone : 'Telegram');
  String get displayName => _displayName.isNotEmpty ? _displayName : 'Telegram Standalone';

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    _apiId = prefs.getString(_kApiId) ?? '';
    _apiHash = prefs.getString(_kApiHash) ?? '';
    _phone = prefs.getString(_kPhone) ?? '';
    _handle = prefs.getString(_kHandle) ?? '';
    _displayName = prefs.getString(_kDisplayName) ?? '';
    _rootChannelId = prefs.getString(_kRootChannelId) ?? '';
    _authorized = prefs.getBool(_kAuthorized) ?? false;
    _isPremium = prefs.getBool(_kIsPremium) ?? false;
    await _loadDiskState();
  }

  Future<Directory> _baseDir() async {
    final docs = await getApplicationDocumentsDirectory();
    final dir = Directory('${docs.path}${Platform.pathSeparator}UniDriveStandalone');
    if (!dir.existsSync()) dir.createSync(recursive: true);
    return dir;
  }

  Future<File> _sessionFile() async {
    final dir = await _baseDir();
    return File('${dir.path}${Platform.pathSeparator}mtflute.session');
  }

  Future<File> _catalogFile() async {
    final dir = await _baseDir();
    return File('${dir.path}${Platform.pathSeparator}catalog.json');
  }

  Future<File> _queueFile() async {
    final dir = await _baseDir();
    return File('${dir.path}${Platform.pathSeparator}queue.json');
  }

  Future<Directory> _stageDir() async {
    final dir = await _baseDir();
    final s = Directory('${dir.path}${Platform.pathSeparator}staged');
    if (!s.existsSync()) s.createSync(recursive: true);
    return s;
  }

  Future<Directory> _thumbDir() async {
    if (_cachedThumbDirPath != null) {
      return Directory(_cachedThumbDirPath!);
    }
    final dir = await _baseDir();
    final t = Directory('${dir.path}${Platform.pathSeparator}thumbs');
    if (!t.existsSync()) t.createSync(recursive: true);
    _cachedThumbDirPath = t.path;
    return t;
  }

  Future<void> _loadDiskState() async {
    try {
      final cat = await _catalogFile();
      if (cat.existsSync()) {
        final raw = jsonDecode(await cat.readAsString());
        if (raw is Map<String, dynamic>) {
          _folders.clear();
          _files.clear();
          for (final item in (raw['folders'] as List<dynamic>? ?? [])) {
            if (item is Map<String, dynamic> && item['id'] != null) {
              _folders[item['id'].toString()] = Map<String, dynamic>.from(item);
            }
          }
          for (final item in (raw['files'] as List<dynamic>? ?? [])) {
            if (item is Map<String, dynamic> && item['id'] != null) {
              _files[item['id'].toString()] = Map<String, dynamic>.from(item);
            }
          }
        }
      }
    } catch (_) {}

    try {
      final qf = await _queueFile();
      if (qf.existsSync()) {
        final raw = jsonDecode(await qf.readAsString());
        if (raw is Map<String, dynamic>) {
          _queuePaused = raw['paused'] == true;
          _jobs.clear();
          for (final item in (raw['jobs'] as List<dynamic>? ?? [])) {
            if (item is Map<String, dynamic>) {
              final copy = Map<String, dynamic>.from(item);
              if (copy['status'] == 'uploading') {
                copy['status'] = _queuePaused ? 'paused' : 'queued';
              }
              _jobs.add(copy);
            }
          }
        }
      }
    } catch (_) {}
  }

  Future<void> _saveCatalog() async {
    final cat = await _catalogFile();
    await cat.writeAsString(
      jsonEncode({
        'folders': _folders.values.toList(),
        'files': _files.values.toList(),
      }),
    );
  }

  Future<void> _saveQueue() async {
    final qf = await _queueFile();
    await qf.writeAsString(
      jsonEncode({
        'paused': _queuePaused,
        'jobs': _jobs,
      }),
    );
  }

  Future<void> _savePrefs() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kApiId, _apiId);
    await prefs.setString(_kApiHash, _apiHash);
    await prefs.setString(_kPhone, _phone);
    await prefs.setString(_kHandle, _handle);
    await prefs.setString(_kDisplayName, _displayName);
    await prefs.setString(_kRootChannelId, _rootChannelId);
    await prefs.setBool(_kAuthorized, _authorized);
    await prefs.setBool(_kIsPremium, _isPremium);
  }

  AuthUser currentUser() => AuthUser(
        id: 'standalone-local',
        name: displayName,
        email: '$handle (Standalone)',
        role: 'admin',
      );

  Future<tg.MtpClient> _ensureClient() async {
    if (_client != null) return _client!;
    final parsedId = int.tryParse(_apiId.trim()) ?? 0;
    if (parsedId <= 0 || _apiHash.trim().isEmpty) {
      throw Exception('Enter valid Telegram api_id and api_hash first.');
    }
    final sf = await _sessionFile();
    final c = tg.MtpClient(
      appId: parsedId,
      appHash: _apiHash.trim(),
      sessionFile: sf.path,
      deviceModel: 'OmniDrive Mobile',
      systemVersion: Platform.operatingSystemVersion,
      appVersion: '1.6.2',
    );
    await c.connect();
    _client = c;
    return c;
  }

  Future<void> disconnect() async {
    _authorized = false;
    _pendingCodeHash = '';
    _pendingPhone = '';
    _client = null;
    _pendingClient = null;
    final sf = await _sessionFile();
    if (sf.existsSync()) {
      await sf.delete().catchError((_) => sf);
    }
    await _savePrefs();
  }

  Future<void> sendCode({
    required String apiId,
    required String apiHash,
    required String phoneNumber,
  }) async {
    final cleanId = int.tryParse(apiId.trim()) ?? 0;
    final cleanHash = apiHash.trim();
    final cleanPhone = phoneNumber.trim();
    if (cleanId <= 0 || cleanHash.length < 16) {
      throw Exception('Enter a valid Telegram App api_id and 32-char api_hash.');
    }
    if (cleanPhone.isEmpty) {
      throw Exception('Enter phone number with country code (e.g. +91...).');
    }

    _apiId = cleanId.toString();
    _apiHash = cleanHash;
    _phone = cleanPhone;
    await _savePrefs();

    final sf = await _sessionFile();
    if (sf.existsSync()) await sf.delete().catchError((_) => sf);
    final client = tg.MtpClient(
      appId: cleanId,
      appHash: cleanHash,
      sessionFile: sf.path,
      deviceModel: 'OmniDrive Mobile',
      systemVersion: Platform.operatingSystemVersion,
      appVersion: '1.6.2',
    );
    await client.connect();
    final sent = await client.sendCode(cleanPhone);
    if (sent is tg.AuthSentCodeObj) {
      _pendingCodeHash = sent.phoneCodeHash;
      _pendingPhone = cleanPhone;
      _pendingClient = client;
    } else {
      throw Exception('Unexpected response from Telegram authentication.');
    }
  }

  Future<({bool needsPassword, AuthUser? user})> verifyCode({
    String? phoneCode,
    String? password,
  }) async {
    if (_authorized && _client != null) {
      return (needsPassword: false, user: currentUser());
    }
    final client = _pendingClient;
    if (client == null || _pendingCodeHash.isEmpty) {
      throw Exception('Session expired. Tap Send Code again.');
    }

    tg.AuthAuthorization? auth;
    try {
      if (password != null && password.isNotEmpty) {
        auth = await client.checkPassword(password);
      } else {
        final code = (phoneCode ?? '').trim();
        if (code.isEmpty) throw Exception('Enter the OTP sent to your Telegram app.');
        auth = await client.signIn(
          phone: _pendingPhone,
          codeHash: _pendingCodeHash,
          code: code,
        );
      }
    } on tg.TgError catch (e) {
      if (e.matches('SESSION_PASSWORD_NEEDED')) {
        return (needsPassword: true, user: null);
      }
      rethrow;
    }

    _client = client;
    _pendingClient = null;
    _pendingCodeHash = '';
    _authorized = true;

    if (auth is tg.AuthAuthorizationObj && auth.user is tg.UserObj) {
      final u = auth.user as tg.UserObj;
      _handle = (u.username != null && u.username!.isNotEmpty)
          ? '@${u.username}'
          : (_phone.isNotEmpty ? _phone : 'tg_${u.id}');
      _displayName = [u.firstName ?? '', u.lastName ?? ''].where((s) => s.trim().isNotEmpty).join(' ').trim();
      _isPremium = u.premium;
    }

    await _savePrefs();
    // Initial sync must not undo a completed Telegram login if a channel sync hits a transient error.
    try {
      await syncCatalog(pushSnapshot: false);
    } catch (_) {}
    return (needsPassword: false, user: currentUser());
  }

  String _toPeerChannelId(int rawId) {
    final s = rawId.toString();
    return s.startsWith('-100') ? s : '-100$s';
  }

  int _fromPeerChannelId(String peerId) {
    final s = peerId.trim();
    if (s.startsWith('-100')) {
      return int.parse(s.substring(4));
    }
    return int.parse(s);
  }

  void _registerCandidateChat(tg.Chat chat, Map<String, tg.Channel> found) {
    if (chat is tg.Channel && !chat.left) {
      final peerId = _toPeerChannelId(chat.id);
      if (chat.title == _rootTitle || chat.title.startsWith('UniDrive - ')) {
        _channelCache[peerId] = chat;
        found[peerId] = chat;
        if (chat.title == _rootTitle) {
          _rootChannelId = peerId;
        }
      }
    }
  }

  Future<Map<String, tg.Channel>> _loadUniDriveChannels(
    tg.MtpClient client, {
    bool quick = false,
  }) async {
    _channelCache.clear();
    final found = <String, tg.Channel>{};
    Object? primaryErr;
    var anyDiscoverySucceeded = false;

    // 1 & 2. Run server-side channel search and DialogFilters discovery in parallel.
    await Future.wait([
      () async {
        try {
          final searchRes = await client.invoke(
            tg.ContactsSearchRequest(
              broadcasts: true,
              bots: false,
              q: 'UniDrive',
              limit: 100,
            ),
          );
          anyDiscoverySucceeded = true;
          if (searchRes is tg.ContactsFoundObj) {
            for (final chat in searchRes.chats) {
              _registerCandidateChat(chat, found);
            }
          }
        } catch (e) {
          primaryErr ??= e;
        }
      }(),
      () async {
        try {
          final filtersRes = await client.invoke(tg.MessagesGetDialogFiltersRequest());
          anyDiscoverySucceeded = true;
          if (filtersRes is tg.MessagesDialogFiltersObj) {
            final inputChannels = <tg.InputChannel>[];
            final seenChannelIds = <int>{};
            for (final f in filtersRes.filters) {
              final peers = switch (f) {
                tg.DialogFilterObj(:final includePeers, :final pinnedPeers) => [
                  ...includePeers,
                  ...pinnedPeers,
                ],
                tg.DialogFilterChatlist(:final includePeers, :final pinnedPeers) => [
                  ...includePeers,
                  ...pinnedPeers,
                ],
                _ => const <tg.InputPeer>[],
              };
              for (final p in peers) {
                if (p is tg.InputPeerChannel && seenChannelIds.add(p.channelId)) {
                  inputChannels.add(
                    tg.InputChannelObj(channelId: p.channelId, accessHash: p.accessHash),
                  );
                }
              }
            }
            if (inputChannels.isNotEmpty) {
              final chRes = await client.invoke(tg.ChannelsGetChannelsRequest(id: inputChannels));
              final chats = switch (chRes) {
                tg.MessagesChatsObj(:final chats) => chats,
                tg.MessagesChatsSlice(:final chats) => chats,
                _ => const <tg.Chat>[],
              };
              for (final chat in chats) {
                _registerCandidateChat(chat, found);
              }
            }
          }
        } catch (e) {
          primaryErr ??= e;
        }
      }(),
    ]);

    // 3. Scan recent dialogs only when root wasn't found yet or full sync was requested.
    final needDialogs = !quick || _rootChannelId.isEmpty || !found.containsKey(_rootChannelId);
    if (needDialogs) {
      try {
        var offsetDate = 0;
        var offsetId = 0;
        tg.InputPeer offsetPeer = tg.InputPeerEmpty();
        final maxPages = quick ? 1 : 3;
        for (var page = 0; page < maxPages; page++) {
          final res = await client.invoke(
            tg.MessagesGetDialogsRequest(
              offsetDate: offsetDate,
              offsetId: offsetId,
              offsetPeer: offsetPeer,
              limit: 100,
              hash: 0,
            ),
          );
          anyDiscoverySucceeded = true;
          final List<tg.Dialog> dialogsList;
          final List<tg.Message> msgsList;
          final List<tg.Chat> chatsList;
          final List<tg.User> usersList;
          if (res is tg.MessagesDialogsObj) {
            dialogsList = res.dialogs;
            msgsList = res.messages;
            chatsList = res.chats;
            usersList = res.users;
          } else if (res is tg.MessagesDialogsSlice) {
            dialogsList = res.dialogs;
            msgsList = res.messages;
            chatsList = res.chats;
            usersList = res.users;
          } else {
            break;
          }
          client.cache.updateFromUsers(usersList);
          client.cache.updateFromChats(chatsList);
          for (final chat in chatsList) {
            _registerCandidateChat(chat, found);
          }
          if (dialogsList.length < 100) break;

          final lastDialog = dialogsList.last;
          tg.Peer? lastPeer;
          int? lastTopMsgId;
          if (lastDialog is tg.DialogObj) {
            lastPeer = lastDialog.peer;
            lastTopMsgId = lastDialog.topMessage;
          } else if (lastDialog is tg.DialogFolder) {
            lastPeer = lastDialog.peer;
            lastTopMsgId = lastDialog.topMessage;
          }
          if (lastPeer == null || lastTopMsgId == null) break;

          int? nextDate;
          for (final m in msgsList) {
            if (m is tg.MessageObj && m.id == lastTopMsgId) {
              nextDate = m.date;
              break;
            } else if (m is tg.MessageService && m.id == lastTopMsgId) {
              nextDate = m.date;
              break;
            }
          }
          if (nextDate == null || nextDate == offsetDate) break;
          offsetDate = nextDate;
          offsetId = lastTopMsgId;
          offsetPeer = switch (lastPeer) {
            tg.PeerUser(:final userId) => tg.InputPeerUser(
              userId: userId,
              accessHash: client.cache.getUserAccessHash(userId),
            ),
            tg.PeerChat(:final chatId) => tg.InputPeerChat(chatId: chatId),
            tg.PeerChannel(:final channelId) => tg.InputPeerChannel(
              channelId: channelId,
              accessHash: client.cache.getChannelAccessHash(channelId),
            ),
            _ => tg.InputPeerEmpty(),
          };
        }
      } catch (e) {
        primaryErr ??= e;
      }
    }

    final err = primaryErr;
    if (!anyDiscoverySucceeded && err != null) {
      throw err;
    }
    return found;
  }

  Future<tg.Channel> _ensureRootChannel(tg.MtpClient client, {bool quick = false}) async {
    await _loadUniDriveChannels(client, quick: quick);
    if (_rootChannelId.isNotEmpty && _channelCache.containsKey(_rootChannelId)) {
      return _channelCache[_rootChannelId]!;
    }
    final res = await client.invoke(
      tg.ChannelsCreateChannelRequest(
        broadcast: true,
        title: _rootTitle,
        about: 'UniDrive unified cloud storage root',
      ),
    );
    final chats = switch (res) {
      tg.UpdatesObj(:final chats) => chats,
      tg.UpdatesCombined(:final chats) => chats,
      _ => <tg.Chat>[],
    };
    for (final ch in chats) {
      if (ch is tg.Channel) {
        final peerId = _toPeerChannelId(ch.id);
        _rootChannelId = peerId;
        _channelCache[peerId] = ch;
        await _savePrefs();
        return ch;
      }
    }
    await _loadUniDriveChannels(client);
    if (_channelCache.containsKey(_rootChannelId)) {
      return _channelCache[_rootChannelId]!;
    }
    throw Exception('Could not create or locate UniDrive - Root Telegram channel.');
  }

  Future<tg.InputPeerChannel> _peerForChannel(tg.MtpClient client, String? channelId) async {
    final targetId = (channelId != null && channelId.isNotEmpty) ? channelId : _rootChannelId;
    var ch = _channelCache[targetId];
    if (ch == null) {
      await _loadUniDriveChannels(client);
      ch = _channelCache[targetId];
    }
    ch ??= await _ensureRootChannel(client);
    return tg.InputPeerChannel(channelId: ch.id, accessHash: ch.accessHash ?? 0);
  }

  String _newId() => '${DateTime.now().microsecondsSinceEpoch}-${_files.length + _folders.length + _jobs.length}';

  Future<String?> _ensureNestedFolderPath(String folderPath) async {
    final parts = folderPath.split('/').map((e) => e.trim()).where((e) => e.isNotEmpty);
    String? parentId;
    for (final part in parts) {
      final existing = _folders.values.cast<Map<String, dynamic>?>().firstWhere(
            (f) =>
                f != null &&
                f['trashed_at'] == null &&
                (f['parent_id']?.toString() ?? '') == (parentId ?? '') &&
                (f['name']?.toString().toLowerCase() ?? '') == part.toLowerCase(),
            orElse: () => null,
          );
      if (existing != null) {
        parentId = existing['id'].toString();
      } else {
        final id = 'fld-${_newId()}';
        final now = DateTime.now().toIso8601String();
        _folders[id] = {
          'id': id,
          'parent_id': parentId,
          'name': part,
          'telegram_channel_id': null,
          'starred': 0,
          'trashed_at': null,
          'created_at': now,
          'updated_at': now,
        };
        parentId = id;
      }
    }
    return parentId;
  }

  String _folderPathForId(String? folderId) {
    final names = <String>[];
    var cursor = folderId;
    final seen = <String>{};
    while (cursor != null && cursor.isNotEmpty && !seen.contains(cursor)) {
      seen.add(cursor);
      final fl = _folders[cursor];
      if (fl == null || fl['trashed_at'] != null) break;
      names.insert(0, fl['name']?.toString() ?? '');
      cursor = fl['parent_id']?.toString();
    }
    return names.join('/');
  }

  ({String? channelId, String folderPath}) _telegramMetaForFolder(String? folderId) {
    final names = <String>[];
    var cursor = folderId;
    final seen = <String>{};
    String? channelId;
    while (cursor != null && cursor.isNotEmpty && !seen.contains(cursor)) {
      seen.add(cursor);
      final fl = _folders[cursor];
      if (fl == null || fl['trashed_at'] != null) break;
      names.insert(0, fl['name']?.toString() ?? '');
      if (channelId == null && (fl['telegram_channel_id']?.toString().isNotEmpty ?? false)) {
        channelId = fl['telegram_channel_id'].toString();
      }
      cursor = fl['parent_id']?.toString();
    }
    return (channelId: channelId, folderPath: names.join('/'));
  }

  String? _docFileName(tg.DocumentObj doc) {
    for (final attr in doc.attributes) {
      if (attr is tg.DocumentAttributeFilename) {
        return attr.fileName;
      }
    }
    return null;
  }

  String _bestThumbSize(List<tg.PhotoSize>? sizes) {
    if (sizes == null || sizes.isEmpty) return '';
    // Prefer compact grid thumbnail ('m' = 320px, 's' = 100px, 'x' = 800px) for fast scrolling.
    for (final wanted in const ['m', 'x', 's']) {
      for (final s in sizes) {
        if (s is tg.PhotoSizeObj && s.type == wanted) return s.type;
        if (s is tg.PhotoSizeProgressive && s.type == wanted) return s.type;
      }
    }
    for (final s in sizes) {
      if (s is tg.PhotoSizeObj) return s.type;
      if (s is tg.PhotoSizeProgressive) return s.type;
    }
    return '';
  }

  String _fullPreviewSize(List<tg.PhotoSize>? sizes) {
    if (sizes == null || sizes.isEmpty) return '';
    for (final wanted in const ['y', 'w', 'x', 'm']) {
      for (final s in sizes) {
        if (s is tg.PhotoSizeObj && s.type == wanted) return s.type;
        if (s is tg.PhotoSizeProgressive && s.type == wanted) return s.type;
      }
    }
    for (final s in sizes.reversed) {
      if (s is tg.PhotoSizeObj) return s.type;
      if (s is tg.PhotoSizeProgressive) return s.type;
    }
    return '';
  }

  Future<Map<String, dynamic>>? _syncInFlight;

  Future<Map<String, dynamic>> syncCatalog({bool pushSnapshot = true, bool quick = false}) {
    final active = _syncInFlight;
    if (active != null) return active;
    final fut = _syncCatalogImpl(pushSnapshot: pushSnapshot, quick: quick).whenComplete(() {
      _syncInFlight = null;
    });
    _syncInFlight = fut;
    return fut;
  }

  Future<Map<String, dynamic>> _syncCatalogImpl({bool pushSnapshot = true, bool quick = false}) async {
    final client = await _ensureClient();
    await _ensureRootChannel(client, quick: quick);

    final knownRemoteIds = <String>{
      for (final f in _files.values)
        if (f['remote_file_id'] != null) f['remote_file_id'].toString(),
    };
    final liveRemoteIds = <String>{};
    final completeChannels = <String>{};
    var recoveredFolders = 0;
    var recoveredFiles = 0;
    var removedFiles = 0;

    // 1. Ensure top-level folders for dedicated "UniDrive - <Folder>" channels
    final channelToFolderId = <String, String>{};
    for (final fl in _folders.values) {
      final chId = fl['telegram_channel_id']?.toString();
      if (chId != null && chId.isNotEmpty) channelToFolderId[chId] = fl['id'].toString();
    }
    for (final entry in _channelCache.entries) {
      final ch = entry.value;
      if (ch.title != _rootTitle && ch.title.startsWith('UniDrive - ')) {
        final folderName = ch.title.substring('UniDrive - '.length).trim();
        if (folderName.isNotEmpty && !channelToFolderId.containsKey(entry.key)) {
          final id = 'fld-${_newId()}';
          final now = DateTime.now().toIso8601String();
          _folders[id] = {
            'id': id,
            'parent_id': null,
            'name': folderName,
            'telegram_channel_id': entry.key,
            'starred': 0,
            'trashed_at': null,
            'created_at': now,
            'updated_at': now,
          };
          channelToFolderId[entry.key] = id;
          recoveredFolders++;
        }
      }
    }

    // 2. Scan each channel history (up to 3 channels concurrently) & find latest unidrive-index.json
    Map<String, dynamic>? latestSnapshot;
    var latestSnapMsgId = -1;
    Object? historyErr;

    Future<void> scanChannel(MapEntry<String, tg.Channel> entry) async {
      final peerId = entry.key;
      final ch = entry.value;
      final peer = tg.InputPeerChannel(channelId: ch.id, accessHash: ch.accessHash ?? 0);

      var offsetId = 0;
      var channelComplete = true;
      try {
        for (var page = 0; page < 50; page++) {
          final hist = await client.getHistory(peer: peer, limit: 100, offsetId: offsetId);
          final msgs = switch (hist) {
            tg.MessagesMessagesObj(:final messages) => messages,
            tg.MessagesMessagesSlice(:final messages) => messages,
            tg.MessagesChannelMessages(:final messages) => messages,
            _ => <tg.Message>[],
          };
          if (msgs.isEmpty) break;

          var newInPage = 0;
          for (final m in msgs) {
            if (m is! tg.MessageObj) continue;
            final media = m.media;
            if (media == null) continue;

            if (media is tg.MessageMediaDocument && media.document is tg.DocumentObj) {
              final doc = media.document as tg.DocumentObj;
              final rawName = _docFileName(doc) ?? 'file_${m.id}';
              if (m.message.trim() == '#UNIDRIVE_INDEX_V1' || rawName == 'unidrive-index.json') {
                if (peerId == _rootChannelId && m.id > latestSnapMsgId) {
                  try {
                    final loc = tg.InputDocumentFileLocation(
                      id: doc.id,
                      accessHash: doc.accessHash,
                      fileReference: doc.fileReference,
                      thumbSize: '',
                    );
                    final bytes = await client.downloadFile(loc, dcId: doc.dcId, size: doc.size);
                    final decoded = jsonDecode(utf8.decode(bytes));
                    if (decoded is Map<String, dynamic>) {
                      latestSnapshot = decoded;
                      latestSnapMsgId = m.id;
                    }
                  } catch (_) {}
                }
                continue;
              }

              final remoteId = '$peerId:${m.id}';
              liveRemoteIds.add(remoteId);
              final parsed = parseTelegramCaption(m.message, rawName);
              String? folderId = parsed.folderPath != null && parsed.folderPath!.isNotEmpty
                  ? await _ensureNestedFolderPath(parsed.folderPath!)
                  : channelToFolderId[peerId];

              final bestThumb = _bestThumbSize(doc.thumbs);
              final tgMeta = {
                'kind': 'doc',
                'id': doc.id,
                'accessHash': doc.accessHash,
                'fileReference': base64Encode(doc.fileReference),
                'dcId': doc.dcId,
                'thumbSize': bestThumb,
                'previewSize': _fullPreviewSize(doc.thumbs),
                'peerId': peerId,
                'msgId': m.id,
              };
              final inlineBytes = bestThumb.isEmpty ? _extractInlineThumbBytes(doc.thumbs) : null;
              if (!knownRemoteIds.contains(remoteId)) {
                final id = 'fil-${_newId()}';
                final ts = DateTime.fromMillisecondsSinceEpoch(m.date * 1000).toIso8601String();
                _files[id] = {
                  'id': id,
                  'folder_id': folderId,
                  'name': parsed.fileName,
                  'mime_type': doc.mimeType,
                  'size': doc.size,
                  'account_id': 'tg-standalone',
                  'account_email': handle,
                  'account_provider': 'telegram',
                  'remote_file_id': remoteId,
                  'starred': 0,
                  'trashed_at': null,
                  'created_at': ts,
                  'updated_at': ts,
                  'tg': tgMeta,
                };
                if (inlineBytes != null) unawaited(_cacheThumbBytes(id, inlineBytes));
                knownRemoteIds.add(remoteId);
                recoveredFiles++;
                newInPage++;
              } else {
                final existing = _files.values.firstWhere((f) => f['remote_file_id'] == remoteId);
                existing['tg'] = tgMeta;
                if (inlineBytes != null) {
                  unawaited(_cacheThumbBytes(existing['id'].toString(), inlineBytes));
                }
              }
            } else if (media is tg.MessageMediaPhoto && media.photo is tg.PhotoObj) {
              final photo = media.photo as tg.PhotoObj;
              final remoteId = '$peerId:${m.id}';
              liveRemoteIds.add(remoteId);
              final parsed = parseTelegramCaption(m.message, 'photo_${m.id}.jpg');
              String? folderId = parsed.folderPath != null && parsed.folderPath!.isNotEmpty
                  ? await _ensureNestedFolderPath(parsed.folderPath!)
                  : channelToFolderId[peerId];
              final bestThumb = _bestThumbSize(photo.sizes);
              final tgMeta = {
                'kind': 'photo',
                'id': photo.id,
                'accessHash': photo.accessHash,
                'fileReference': base64Encode(photo.fileReference),
                'dcId': photo.dcId,
                'thumbSize': bestThumb,
                'previewSize': _fullPreviewSize(photo.sizes),
                'peerId': peerId,
                'msgId': m.id,
              };
              final inlineBytes = bestThumb.isEmpty ? _extractInlineThumbBytes(photo.sizes) : null;
              if (!knownRemoteIds.contains(remoteId)) {
                final id = 'fil-${_newId()}';
                final ts = DateTime.fromMillisecondsSinceEpoch(m.date * 1000).toIso8601String();
                _files[id] = {
                  'id': id,
                  'folder_id': folderId,
                  'name': parsed.fileName,
                  'mime_type': 'image/jpeg',
                  'size': 0,
                  'account_id': 'tg-standalone',
                  'account_email': handle,
                  'account_provider': 'telegram',
                  'remote_file_id': remoteId,
                  'starred': 0,
                  'trashed_at': null,
                  'created_at': ts,
                  'updated_at': ts,
                  'tg': tgMeta,
                };
                if (inlineBytes != null) unawaited(_cacheThumbBytes(id, inlineBytes));
                knownRemoteIds.add(remoteId);
                recoveredFiles++;
                newInPage++;
              } else {
                final existing = _files.values.firstWhere((f) => f['remote_file_id'] == remoteId);
                existing['tg'] = tgMeta;
                if (inlineBytes != null) {
                  unawaited(_cacheThumbBytes(existing['id'].toString(), inlineBytes));
                }
              }
            }
          }

          if (quick && newInPage == 0 && (peerId != _rootChannelId || latestSnapshot != null)) {
            channelComplete = false; // Incremental stop: don't prune older unseen pages
            break;
          }

          final last = msgs.last;
          if (last is tg.MessageObj) {
            offsetId = last.id;
          } else {
            break;
          }
          if (msgs.length < 100) break;
          if (page == 49) channelComplete = false;
        }
      } catch (e) {
        channelComplete = false;
        historyErr ??= e;
      }
      if (channelComplete) {
        completeChannels.add(peerId);
      }
    }

    final entries = _channelCache.entries.toList();
    for (var i = 0; i < entries.length; i += 3) {
      final batch = entries.skip(i).take(3).map(scanChannel);
      await Future.wait(batch);
    }
    final hErr = historyErr;
    if (hErr != null && _channelCache.isNotEmpty && completeChannels.isEmpty && recoveredFiles == 0 && _files.isEmpty) {
      await _saveCatalog();
      await _savePrefs();
      throw hErr;
    }

    // Reconcile files permanently deleted on Desktop/other devices
    if (completeChannels.isNotEmpty) {
      final toRemove = <String>[];
      for (final entry in _files.entries) {
        final rid = entry.value['remote_file_id']?.toString() ?? '';
        final sep = rid.lastIndexOf(':');
        final chId = sep > 0 ? rid.substring(0, sep) : _rootChannelId;
        if (completeChannels.contains(chId) && !liveRemoteIds.contains(rid)) {
          toRemove.add(entry.key);
        }
      }
      for (final fid in toRemove) {
        _files.remove(fid);
        removedFiles++;
      }
    }

    // 3. Apply snapshot metadata (folders hierarchy, starred, trashed_at) without losing local items
    final snap = latestSnapshot;
    if (snap != null) {
      for (final rawFl in (snap['folders'] as List<dynamic>? ?? [])) {
        if (rawFl is Map<String, dynamic> && rawFl['id'] != null) {
          final fid = rawFl['id'].toString();
          if (!_folders.containsKey(fid)) {
            _folders[fid] = Map<String, dynamic>.from(rawFl);
            recoveredFolders++;
          }
        }
      }
      for (final rawF in (snap['files'] as List<dynamic>? ?? [])) {
        if (rawF is! Map<String, dynamic>) continue;
        final rid = rawF['remote_file_id']?.toString();
        if (rid == null || rid.isEmpty) continue;
        final match = _files.values.cast<Map<String, dynamic>?>().firstWhere(
              (f) => f != null && f['remote_file_id'] == rid,
              orElse: () => null,
            );
        if (match != null) {
          if (rawF['folder_id'] != null && _folders.containsKey(rawF['folder_id'].toString())) {
            match['folder_id'] = rawF['folder_id'].toString();
          }
          if (rawF['starred'] == 1) match['starred'] = 1;
        }
      }
    }

    if (pushSnapshot) {
      await _pushSnapshotToTelegram(client);
    }
    _thumbRevision++;
    await _saveCatalog();
    await _savePrefs();

    return {
      'ok': true,
      'recoveredFolders': recoveredFolders,
      'recoveredFiles': recoveredFiles,
      'removedFiles': removedFiles,
      'savedTo': [handle],
      'foldersCount': _folders.length,
      'filesCount': _files.length,
    };
  }

  Future<void> _pushSnapshotToTelegram(tg.MtpClient client) async {
    final root = await _ensureRootChannel(client);
    final peer = tg.InputPeerChannel(channelId: root.id, accessHash: root.accessHash ?? 0);
    final payload = {
      'version': 1,
      'exportedAt': DateTime.now().toIso8601String(),
      'folders': _folders.values.toList(),
      'files': _files.values
          .map((f) => {
                'id': f['id'],
                'folder_id': f['folder_id'],
                'name': f['name'],
                'mime_type': f['mime_type'],
                'size': f['size'],
                'account_provider': 'telegram',
                'account_email': handle,
                'remote_file_id': f['remote_file_id'],
                'starred': f['starred'] ?? 0,
                'trashed_at': f['trashed_at'],
                'created_at': f['created_at'],
                'updated_at': f['updated_at'],
              })
          .toList(),
    };
    final dir = await _baseDir();
    final snapFile = File('${dir.path}${Platform.pathSeparator}unidrive-index.json');
    await snapFile.writeAsString(jsonEncode(payload));
    try {
      await client.sendFile(
        peer: peer,
        file: snapFile,
        fileName: 'unidrive-index.json',
        caption: '#UNIDRIVE_INDEX_V1',
        forceDocument: true,
      );
    } finally {
      if (snapFile.existsSync()) await snapFile.delete().catchError((_) => snapFile);
    }
  }

  PoolOverview getOverview() {
    var used = 0;
    var activeCount = 0;
    var trashedCount = 0;
    for (final f in _files.values) {
      used += (f['size'] as num?)?.toInt() ?? 0;
      if (f['trashed_at'] == null) {
        activeCount++;
      } else {
        trashedCount++;
      }
    }
    final maxPerFile = _isPremium ? _premiumLimit : _freeLimit;
    return PoolOverview(
      totalBytes: 0,
      usedBytes: used,
      freeBytes: maxPerFile,
      accountCount: isAuthorized ? 1 : 0,
      googleCount: 0,
      telegramCount: isAuthorized ? 1 : 0,
      hasUnlimitedTelegram: isAuthorized,
      fileCount: activeCount,
      trashedCount: trashedCount,
      accounts: isAuthorized
          ? [
              StorageAccount(
                id: 'tg-standalone',
                provider: 'telegram',
                email: handle,
                displayName: displayName,
                quotaTotal: 0,
                quotaUsed: used,
                quotaFree: maxPerFile,
                status: 'active',
              ),
            ]
          : const [],
    );
  }

  DriveItemsResult getItems({String? folderId, String? search, String view = 'pool'}) {
    final q = (search ?? '').trim().toLowerCase();
    final breadcrumbs = <BreadcrumbItem>[];
    if (view == 'pool' && q.isEmpty && folderId != null && folderId.isNotEmpty) {
      var cur = folderId;
      final seen = <String>{};
      while (cur.isNotEmpty && !seen.contains(cur)) {
        seen.add(cur);
        final fl = _folders[cur];
        if (fl == null) break;
        breadcrumbs.insert(0, BreadcrumbItem(id: fl['id'].toString(), name: fl['name'].toString()));
        cur = fl['parent_id']?.toString() ?? '';
      }
    }

    bool matchesFolder(Map<String, dynamic> item) {
      final trashed = item['trashed_at'] != null;
      if (view == 'trash') return trashed;
      if (trashed) return false;
      if (view == 'starred') return item['starred'] == 1;
      if (q.isNotEmpty) {
        return (item['name']?.toString().toLowerCase() ?? '').contains(q);
      }
      return (item['parent_id']?.toString() ?? '') == (folderId ?? '');
    }

    bool matchesFile(Map<String, dynamic> item) {
      final trashed = item['trashed_at'] != null;
      if (view == 'trash') return trashed;
      if (trashed) return false;
      if (view == 'starred') return item['starred'] == 1;
      if (view == 'photos') {
        final mime = item['mime_type']?.toString() ?? '';
        final name = (item['name']?.toString() ?? '').toLowerCase();
        final isMedia = mime.startsWith('image/') ||
            mime.startsWith('video/') ||
            name.endsWith('.jpg') ||
            name.endsWith('.jpeg') ||
            name.endsWith('.png') ||
            name.endsWith('.webp') ||
            name.endsWith('.gif') ||
            name.endsWith('.heic') ||
            name.endsWith('.mp4') ||
            name.endsWith('.mkv') ||
            name.endsWith('.mov') ||
            name.endsWith('.webm');
        if (!isMedia) return false;
        if (q.isNotEmpty) {
          return name.contains(q);
        }
        return true;
      }
      if (view == 'recent') return true;
      if (q.isNotEmpty) {
        return (item['name']?.toString().toLowerCase() ?? '').contains(q);
      }
      return (item['folder_id']?.toString() ?? '') == (folderId ?? '');
    }

    final folders = (view == 'photos' || view == 'recent')
        ? <DriveFolder>[]
        : (_folders.values
            .where(matchesFolder)
            .map(DriveFolder.fromJson)
            .toList()
          ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase())));

    final files = _files.values
        .where(matchesFile)
        .map(DriveFile.fromJson)
        .toList()
      ..sort((a, b) => (b.updatedAt ?? '').compareTo(a.updatedAt ?? ''));

    return DriveItemsResult(breadcrumbs: breadcrumbs, folders: folders, files: files);
  }

  List<DriveFolder> getAllFolders() {
    return _folders.values
        .where((f) => f['trashed_at'] == null)
        .map(DriveFolder.fromJson)
        .toList()
      ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
  }

  Future<void> createFolder(String name, {String? parentId}) async {
    final clean = name.trim();
    if (clean.isEmpty) throw Exception('Folder name cannot be empty.');
    final id = 'fld-${_newId()}';
    final now = DateTime.now().toIso8601String();
    _folders[id] = {
      'id': id,
      'parent_id': parentId,
      'name': clean,
      'telegram_channel_id': null,
      'starred': 0,
      'trashed_at': null,
      'created_at': now,
      'updated_at': now,
    };
    await _saveCatalog();
  }

  Future<void> updateFolder(String id, {String? name, bool? starred}) async {
    final fl = _folders[id];
    if (fl == null) return;
    if (name != null && name.trim().isNotEmpty) fl['name'] = name.trim();
    if (starred != null) fl['starred'] = starred ? 1 : 0;
    fl['updated_at'] = DateTime.now().toIso8601String();
    await _saveCatalog();
  }

  Future<void> restoreFolder(String id) async {
    final fl = _folders[id];
    if (fl != null) {
      fl['trashed_at'] = null;
      fl['updated_at'] = DateTime.now().toIso8601String();
      await _saveCatalog();
    }
  }

  Future<void> deleteFolder(String id, {bool permanent = false}) async {
    if (!permanent) {
      final fl = _folders[id];
      if (fl != null) {
        fl['trashed_at'] = DateTime.now().toIso8601String();
        await _saveCatalog();
      }
      return;
    }
    _folders.remove(id);
    final childFileIds = _files.entries
        .where((e) => e.value['folder_id'] == id)
        .map((e) => e.key)
        .toList();
    for (final fid in childFileIds) {
      await deleteFile(fid, permanent: true);
    }
    await _saveCatalog();
  }

  Future<void> updateFile(
    String id, {
    String? name,
    bool? starred,
    bool hasFolderUpdate = false,
    String? folderId,
  }) async {
    final f = _files[id];
    if (f == null) return;
    if (name != null && name.trim().isNotEmpty) f['name'] = name.trim();
    if (starred != null) f['starred'] = starred ? 1 : 0;
    if (hasFolderUpdate) f['folder_id'] = (folderId == null || folderId.isEmpty) ? null : folderId;
    f['updated_at'] = DateTime.now().toIso8601String();
    await _saveCatalog();
  }

  Future<void> restoreFile(String id) async {
    final f = _files[id];
    if (f != null) {
      f['trashed_at'] = null;
      f['updated_at'] = DateTime.now().toIso8601String();
      await _saveCatalog();
    }
  }

  Future<void> deleteFile(String id, {bool permanent = false}) async {
    final f = _files[id];
    if (f == null) return;
    if (!permanent) {
      f['trashed_at'] = DateTime.now().toIso8601String();
      await _saveCatalog();
      return;
    }
    final rid = f['remote_file_id']?.toString() ?? '';
    final idx = rid.lastIndexOf(':');
    if (idx > 0) {
      final peerId = rid.substring(0, idx);
      final msgId = int.tryParse(rid.substring(idx + 1));
      if (msgId != null) {
        try {
          final client = await _ensureClient();
          if (!_channelCache.containsKey(peerId)) {
            await _loadUniDriveChannels(client, quick: true);
          }
          final ch = _channelCache[peerId];
          final accessHash = ch?.accessHash ?? 0;
          await client.invoke(
            tg.ChannelsDeleteMessagesRequest(
              channel: tg.InputChannelObj(
                channelId: _fromPeerChannelId(peerId),
                accessHash: accessHash,
              ),
              id: [msgId],
            ),
          );
        } catch (_) {}
      }
    }
    _files.remove(id);
    await _saveCatalog();
  }

  Future<int> emptyTrash() async {
    final trashFiles = _files.entries.where((e) => e.value['trashed_at'] != null).map((e) => e.key).toList();
    for (final id in trashFiles) {
      await deleteFile(id, permanent: true);
    }
    final trashFolders = _folders.entries.where((e) => e.value['trashed_at'] != null).map((e) => e.key).toList();
    for (final id in trashFolders) {
      _folders.remove(id);
    }
    await _saveCatalog();
    return trashFiles.length;
  }

  Future<Uint8List?> fetchThumbnailBytes(DriveFile file) {
    final mem = _memThumbs[file.id];
    if (mem != null && mem.isNotEmpty) return Future.value(mem);
    final pending = _thumbInFlight[file.id];
    if (pending != null) return pending;
    final fut = _fetchThumbnailImpl(file).whenComplete(() {
      _thumbInFlight.remove(file.id);
    });
    _thumbInFlight[file.id] = fut;
    return fut;
  }

  Future<Map<String, dynamic>?> _refreshFileMeta(
    tg.MtpClient client,
    String fileId,
    Map<String, dynamic> raw,
  ) async {
    final rid = raw['remote_file_id']?.toString() ?? '';
    final sep = rid.lastIndexOf(':');
    if (sep <= 0) return raw['tg'] as Map<String, dynamic>?;
    final peerId = rid.substring(0, sep);
    final msgId = int.tryParse(rid.substring(sep + 1)) ?? 0;
    if (msgId <= 0) return raw['tg'] as Map<String, dynamic>?;

    if (!_channelCache.containsKey(peerId)) {
      await _loadUniDriveChannels(client);
    }
    final ch = _channelCache[peerId];
    if (ch == null) return raw['tg'] as Map<String, dynamic>?;

    final res = await client.invoke(
      tg.ChannelsGetMessagesRequest(
        channel: tg.InputChannelObj(
          channelId: ch.id,
          accessHash: ch.accessHash ?? 0,
        ),
        id: [tg.InputMessageID(id: msgId)],
      ),
    );
    final msgs = switch (res) {
      tg.MessagesMessagesObj(:final messages) => messages,
      tg.MessagesMessagesSlice(:final messages) => messages,
      tg.MessagesChannelMessages(:final messages) => messages,
      _ => <tg.Message>[],
    };
    for (final m in msgs) {
      if (m is! tg.MessageObj || m.id != msgId) continue;
      final media = m.media;
      if (media is tg.MessageMediaDocument && media.document is tg.DocumentObj) {
        final doc = media.document as tg.DocumentObj;
        final bestThumb = _bestThumbSize(doc.thumbs);
        final tgMeta = <String, dynamic>{
          'kind': 'doc',
          'id': doc.id,
          'accessHash': doc.accessHash,
          'fileReference': base64Encode(doc.fileReference),
          'dcId': doc.dcId,
          'thumbSize': bestThumb,
          'previewSize': _fullPreviewSize(doc.thumbs),
          'peerId': peerId,
          'msgId': m.id,
        };
        raw['tg'] = tgMeta;
        if (bestThumb.isEmpty) {
          final inlineBytes = _extractInlineThumbBytes(doc.thumbs);
          if (inlineBytes != null) unawaited(_cacheThumbBytes(fileId, inlineBytes));
        }
        unawaited(_saveCatalog());
        return tgMeta;
      }
      if (media is tg.MessageMediaPhoto && media.photo is tg.PhotoObj) {
        final photo = media.photo as tg.PhotoObj;
        final bestThumb = _bestThumbSize(photo.sizes);
        final tgMeta = <String, dynamic>{
          'kind': 'photo',
          'id': photo.id,
          'accessHash': photo.accessHash,
          'fileReference': base64Encode(photo.fileReference),
          'dcId': photo.dcId,
          'thumbSize': bestThumb,
          'previewSize': _fullPreviewSize(photo.sizes),
          'peerId': peerId,
          'msgId': m.id,
        };
        raw['tg'] = tgMeta;
        if (bestThumb.isEmpty) {
          final inlineBytes = _extractInlineThumbBytes(photo.sizes);
          if (inlineBytes != null) unawaited(_cacheThumbBytes(fileId, inlineBytes));
        }
        unawaited(_saveCatalog());
        return tgMeta;
      }
    }
    return raw['tg'] as Map<String, dynamic>?;
  }

  tg.FileReferenceRefresher _buildRefresher(
    tg.MtpClient client,
    String fileId,
    Map<String, dynamic> raw, {
    required bool isPhoto,
    required String thumbSize,
  }) {
    return (tg.InputFileLocation stale) async {
      final fresh = await _refreshFileMeta(client, fileId, raw);
      if (fresh == null) return stale;
      final freshId = (fresh['id'] as num).toInt();
      final freshHash = (fresh['accessHash'] as num).toInt();
      final freshRef = base64Decode(fresh['fileReference'].toString());
      return (fresh['kind'] == 'photo' || isPhoto)
          ? tg.InputPhotoFileLocation(
              id: freshId,
              accessHash: freshHash,
              fileReference: freshRef,
              thumbSize: thumbSize,
            )
          : tg.InputDocumentFileLocation(
              id: freshId,
              accessHash: freshHash,
              fileReference: freshRef,
              thumbSize: thumbSize,
            );
    };
  }

  Future<Uint8List?> _fetchThumbnailImpl(DriveFile file) async {
    final tDir = await _thumbDir();
    final cacheFile = File('${tDir.path}${Platform.pathSeparator}${file.id}.jpg');
    if (cacheFile.existsSync()) {
      final diskBytes = await cacheFile.readAsBytes();
      if (diskBytes.isNotEmpty) {
        _putMemThumb(file.id, diskBytes);
        return diskBytes;
      }
    }
    final raw = _files[file.id];
    if (raw == null) return null;

    return _withThumbGate(() async {
      final memNow = _memThumbs[file.id];
      if (memNow != null && memNow.isNotEmpty) return memNow;
      if (cacheFile.existsSync()) {
        final diskBytes = await cacheFile.readAsBytes();
        if (diskBytes.isNotEmpty) {
          _putMemThumb(file.id, diskBytes);
          return diskBytes;
        }
      }

      try {
        final client = await _ensureClient();
        var meta = raw['tg'];
        if (meta is! Map<String, dynamic>) {
          meta = await _refreshFileMeta(client, file.id, raw);
        }
        if (meta is! Map<String, dynamic>) return null;

        final memAfterMeta = _memThumbs[file.id];
        if (memAfterMeta != null && memAfterMeta.isNotEmpty) return memAfterMeta;

        final docId = (meta['id'] as num).toInt();
        final accessHash = (meta['accessHash'] as num).toInt();
        final fileRef = base64Decode(meta['fileReference'].toString());
        final dcId = (meta['dcId'] as num).toInt();
        final thumbSize = meta['thumbSize']?.toString() ?? '';
        final isPhoto = meta['kind'] == 'photo';

        // 1. Fast path: Telegram-provided thumbnail size ('m', 'x', 's', etc.)
        if (thumbSize.isNotEmpty) {
          final tg.InputFileLocation loc = isPhoto
              ? tg.InputPhotoFileLocation(
                  id: docId,
                  accessHash: accessHash,
                  fileReference: fileRef,
                  thumbSize: thumbSize,
                )
              : tg.InputDocumentFileLocation(
                  id: docId,
                  accessHash: accessHash,
                  fileReference: fileRef,
                  thumbSize: thumbSize,
                );
          final bytes = await client.downloadFile(
            loc,
            dcId: dcId,
            refreshLocation: _buildRefresher(
              client,
              file.id,
              raw,
              isPhoto: isPhoto,
              thumbSize: thumbSize,
            ),
          );
          if (bytes.isNotEmpty) {
            await _cacheThumbBytes(file.id, bytes);
            return bytes;
          }
        }

        final kind = previewKind(file.mimeType, file.name);

        // 2. Image document fallback (Desktop/raw document uploads without doc.thumbs)
        if (kind == 'image' && file.size <= 15 * 1024 * 1024) {
          final tg.InputFileLocation fullLoc = isPhoto
              ? tg.InputPhotoFileLocation(
                  id: docId,
                  accessHash: accessHash,
                  fileReference: fileRef,
                  thumbSize: meta['previewSize']?.toString() ?? '',
                )
              : tg.InputDocumentFileLocation(
                  id: docId,
                  accessHash: accessHash,
                  fileReference: fileRef,
                  thumbSize: '',
                );
          final rawBytes = await client.downloadFile(
            fullLoc,
            dcId: dcId,
            size: file.size,
            refreshLocation: _buildRefresher(
              client,
              file.id,
              raw,
              isPhoto: isPhoto,
              thumbSize: isPhoto ? (meta['previewSize']?.toString() ?? '') : '',
            ),
          );
          if (rawBytes.isNotEmpty) {
            final compact = await MediaThumb.imageThumbBytes(rawBytes, maxWidth: 400);
            final chosen = (compact != null && compact.isNotEmpty) ? compact : rawBytes;
            await _cacheThumbBytes(file.id, chosen);
            return chosen;
          }
        }

        // 3. Video fallback (for clips <= 25 MB uploaded without Telegram thumbs)
        if (kind == 'video' && file.size > 0 && file.size <= 25 * 1024 * 1024) {
          final tmpDir = await getTemporaryDirectory();
          final ext = file.name.contains('.') ? file.name.substring(file.name.lastIndexOf('.')) : '.mp4';
          final tmpFile = File('${tmpDir.path}${Platform.pathSeparator}thumb_src_${file.id}$ext');
          try {
            final loc = tg.InputDocumentFileLocation(
              id: docId,
              accessHash: accessHash,
              fileReference: fileRef,
              thumbSize: '',
            );
            await client.downloadToFile(
              loc,
              tmpFile.path,
              dcId: dcId,
              size: file.size,
              refreshLocation: _buildRefresher(
                client,
                file.id,
                raw,
                isPhoto: false,
                thumbSize: '',
              ),
            );
            final vidThumb = await MediaThumb.videoThumb(tmpFile.path, maxWidth: 400);
            if (vidThumb != null && vidThumb.isNotEmpty) {
              await _cacheThumbBytes(file.id, vidThumb);
              return vidThumb;
            }
          } finally {
            if (tmpFile.existsSync()) {
              await tmpFile.delete().catchError((_) => tmpFile);
            }
          }
        }
      } catch (_) {}
      return null;
    });
  }

  Future<Uint8List?> fetchPreviewBytes(DriveFile file) {
    final mem = _memPreviews[file.id];
    if (mem != null && mem.isNotEmpty) return Future.value(mem);
    final pending = _previewInFlight[file.id];
    if (pending != null) return pending;
    final fut = _fetchPreviewImpl(file).whenComplete(() {
      _previewInFlight.remove(file.id);
    });
    _previewInFlight[file.id] = fut;
    return fut;
  }

  Future<Uint8List?> _fetchPreviewImpl(DriveFile file) async {
    final raw = _files[file.id];
    if (raw == null) return fetchThumbnailBytes(file);
    try {
      final client = await _ensureClient();
      var meta = raw['tg'];
      if (meta is! Map<String, dynamic>) {
        meta = await _refreshFileMeta(client, file.id, raw);
      }
      if (meta is! Map<String, dynamic>) return await fetchThumbnailBytes(file);

      final docId = (meta['id'] as num).toInt();
      final accessHash = (meta['accessHash'] as num).toInt();
      final fileRef = base64Decode(meta['fileReference'].toString());
      final dcId = (meta['dcId'] as num).toInt();
      final previewSize = meta['previewSize']?.toString() ?? meta['thumbSize']?.toString() ?? '';
      final isPhoto = meta['kind'] == 'photo';
      final tg.InputFileLocation loc = isPhoto
          ? tg.InputPhotoFileLocation(
              id: docId,
              accessHash: accessHash,
              fileReference: fileRef,
              thumbSize: previewSize,
            )
          : tg.InputDocumentFileLocation(
              id: docId,
              accessHash: accessHash,
              fileReference: fileRef,
              thumbSize: '',
            );
      final bytes = await client.downloadFile(
        loc,
        dcId: dcId,
        size: file.size,
        refreshLocation: _buildRefresher(
          client,
          file.id,
          raw,
          isPhoto: isPhoto,
          thumbSize: isPhoto ? previewSize : '',
        ),
      );
      if (bytes.isNotEmpty) {
        _putMemPreview(file.id, bytes);
        return bytes;
      }
    } catch (_) {}
    return fetchThumbnailBytes(file);
  }

  Future<String> downloadAndOpenFile(
    DriveFile file, {
    void Function(int received, int total)? onProgress,
  }) async {
    final raw = _files[file.id];
    final meta = raw?['tg'];
    if (meta is! Map<String, dynamic>) {
      throw Exception('Missing Telegram file reference. Tap Sync first.');
    }
    final client = await _ensureClient();
    final docs = await getApplicationDocumentsDirectory();
    final dlDir = Directory('${docs.path}${Platform.pathSeparator}UniDriveDownloads');
    if (!dlDir.existsSync()) dlDir.createSync(recursive: true);

    final safeName = file.name.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final destFile = File('${dlDir.path}${Platform.pathSeparator}$safeName');

    final docId = (meta['id'] as num).toInt();
    final accessHash = (meta['accessHash'] as num).toInt();
    final fileRef = base64Decode(meta['fileReference'].toString());
    final dcId = (meta['dcId'] as num).toInt();
    final tg.InputFileLocation loc = meta['kind'] == 'photo'
        ? tg.InputPhotoFileLocation(
            id: docId,
            accessHash: accessHash,
            fileReference: fileRef,
            thumbSize: meta['thumbSize']?.toString() ?? '',
          )
        : tg.InputDocumentFileLocation(
            id: docId,
            accessHash: accessHash,
            fileReference: fileRef,
            thumbSize: '',
          );

    await client.downloadToFile(
      loc,
      destFile.path,
      dcId: dcId,
      size: file.size,
      onProgress: (cur, tot) => onProgress?.call(cur, tot > 0 ? tot : file.size),
    );
    await OpenFilex.open(destFile.path);
    return destFile.path;
  }

  // ---- Persistent Standalone Upload Queue (with Pause & Start/Resume) ----

  Future<void> enqueueUpload({
    required String filePath,
    required String fileName,
    String? folderId,
  }) async {
    final src = File(filePath);
    if (!src.existsSync()) throw Exception('Selected file does not exist.');
    final size = await src.length();
    final stage = await _stageDir();
    final id = 'job-${DateTime.now().microsecondsSinceEpoch}-${_jobs.length}';
    final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final stagedPath = '${stage.path}${Platform.pathSeparator}${id}_$safeName';
    await src.copy(stagedPath);

    _jobs.add({
      'id': id,
      'folder_id': folderId,
      'file_name': fileName,
      'relative_path': folderId != null ? '${_folderPathForId(folderId)}/$fileName' : fileName,
      'size': size,
      'local_temp_path': stagedPath,
      'status': _queuePaused ? 'paused' : 'queued',
      'progress': 0,
      'uploadedBytes': 0,
      'speedBps': 0,
      'etaSec': 0,
      'phase': _queuePaused ? 'Paused' : 'Queued',
      'account_email': handle,
      'error': null,
    });
    await _saveQueue();
    if (!_queuePaused) _pumpQueue();
  }

  QueueSnapshot getQueueSnapshot() {
    var doneCount = 0;
    var uploadingCount = 0;
    var pausedCount = 0;
    var queuedCount = 0;
    var failedCount = 0;
    var totalBytes = 0;
    var uploadedBytes = 0;
    var remainingBytes = 0;
    var speedBps = 0;
    var etaSec = 0;

    for (final j in _jobs) {
      final sz = (j['size'] as num?)?.toInt() ?? 0;
      final st = j['status']?.toString() ?? 'queued';
      if (st != 'cancelled') totalBytes += sz;
      if (st == 'done') {
        doneCount++;
        uploadedBytes += sz;
      } else if (st == 'uploading') {
        uploadingCount++;
        final up = (j['uploadedBytes'] as num?)?.toInt() ?? 0;
        uploadedBytes += up;
        remainingBytes += (sz - up).clamp(0, sz);
        speedBps = (j['speedBps'] as num?)?.toInt() ?? 0;
        etaSec = (j['etaSec'] as num?)?.toInt() ?? 0;
      } else if (st == 'paused') {
        pausedCount++;
        remainingBytes += sz;
      } else if (st == 'queued') {
        queuedCount++;
        remainingBytes += sz;
      } else if (st == 'failed') {
        failedCount++;
      }
    }

    final remainingCount = uploadingCount + pausedCount + queuedCount;
    final overallPct = totalBytes > 0 ? ((uploadedBytes / totalBytes) * 100).round().clamp(0, 100) : 0;
    final waitSec = _rateLimitUntilMs > DateTime.now().millisecondsSinceEpoch
        ? ((_rateLimitUntilMs - DateTime.now().millisecondsSinceEpoch) / 1000).ceil()
        : 0;

    final ordered = [
      ..._jobs.where((j) => j['status'] == 'uploading'),
      ..._jobs.where((j) => j['status'] == 'paused'),
      ..._jobs.where((j) => j['status'] == 'failed'),
      ..._jobs.where((j) => j['status'] == 'queued'),
      ..._jobs.where((j) => j['status'] == 'done' || j['status'] == 'cancelled').toList().reversed,
    ];

    return QueueSnapshot(
      summary: QueueSummary(
        totalCount: _jobs.length,
        doneCount: doneCount,
        uploadingCount: uploadingCount,
        pausedCount: pausedCount,
        queuedCount: queuedCount,
        failedCount: failedCount,
        remainingCount: remainingCount,
        isPaused: _queuePaused || (pausedCount > 0 && uploadingCount == 0 && queuedCount == 0),
        totalBytes: totalBytes,
        uploadedBytes: uploadedBytes,
        remainingBytes: remainingBytes,
        overallPct: overallPct,
        speedBps: speedBps,
        etaSec: etaSec,
        rateLimitWaitSec: waitSec,
      ),
      jobs: ordered.map(UploadJob.fromJson).toList(),
    );
  }

  Future<void> pauseAll() async {
    _queuePaused = true;
    for (final j in _jobs) {
      final st = j['status'];
      if (st == 'queued' || st == 'uploading') {
        _pausedIds.add(j['id'].toString());
        j['status'] = 'paused';
        j['phase'] = 'Paused';
        j['speedBps'] = 0;
        j['etaSec'] = 0;
      }
    }
    await _saveQueue();
  }

  Future<void> resumeAll() async {
    _queuePaused = false;
    for (final j in _jobs) {
      if (j['status'] == 'paused') {
        _pausedIds.remove(j['id'].toString());
        _cancelledIds.remove(j['id'].toString());
        j['status'] = 'queued';
        j['phase'] = 'Queued';
        j['error'] = null;
      }
    }
    await _saveQueue();
    _pumpQueue();
  }

  Future<void> pauseJob(String id) async {
    _pausedIds.add(id);
    for (final j in _jobs) {
      if (j['id'] == id && (j['status'] == 'queued' || j['status'] == 'uploading')) {
        j['status'] = 'paused';
        j['phase'] = 'Paused';
        j['speedBps'] = 0;
        j['etaSec'] = 0;
      }
    }
    await _saveQueue();
  }

  Future<void> resumeJob(String id) async {
    _queuePaused = false;
    _pausedIds.remove(id);
    _cancelledIds.remove(id);
    for (final j in _jobs) {
      if (j['id'] == id) {
        j['status'] = 'queued';
        j['phase'] = 'Queued';
        j['error'] = null;
      }
    }
    await _saveQueue();
    _pumpQueue();
  }

  Future<void> retryJob(String id) => resumeJob(id);

  Future<void> retryFailed() async {
    _queuePaused = false;
    for (final j in _jobs) {
      if (j['status'] == 'failed') {
        j['status'] = 'queued';
        j['phase'] = 'Queued';
        j['error'] = null;
      }
    }
    await _saveQueue();
    _pumpQueue();
  }

  Future<void> cancelJob(String id) async {
    _cancelledIds.add(id);
    for (final j in _jobs) {
      if (j['id'] == id) {
        j['status'] = 'cancelled';
        j['phase'] = 'Cancelled';
        final p = j['local_temp_path']?.toString();
        if (p != null && File(p).existsSync()) {
          await File(p).delete().catchError((_) => File(p));
        }
      }
    }
    await _saveQueue();
  }

  Future<void> cancelPending() async {
    for (final j in _jobs) {
      if (j['status'] == 'queued' || j['status'] == 'uploading' || j['status'] == 'paused') {
        _cancelledIds.add(j['id'].toString());
        j['status'] = 'cancelled';
        j['phase'] = 'Cancelled';
        final p = j['local_temp_path']?.toString();
        if (p != null && File(p).existsSync()) {
          await File(p).delete().catchError((_) => File(p));
        }
      }
    }
    await _saveQueue();
  }

  Future<void> clearFinished() async {
    _jobs.removeWhere((j) {
      final st = j['status'];
      final remove = st == 'done' || st == 'failed' || st == 'cancelled';
      if (remove) {
        final p = j['local_temp_path']?.toString();
        if (p != null && File(p).existsSync()) {
          File(p).delete().catchError((_) => File(p));
        }
      }
      return remove;
    });
    await _saveQueue();
  }

  Future<void> _pumpQueue() async {
    if (_pumping || _queuePaused) return;
    _pumping = true;
    var uploadedAny = false;
    tg.MtpClient? lastClient;
    try {
      while (!_queuePaused) {
        final idx = _jobs.indexWhere((j) => j['status'] == 'queued');
        if (idx == -1) break;
        final j = _jobs[idx];
        final id = j['id'].toString();
        if (_pausedIds.contains(id) || _queuePaused) {
          j['status'] = 'paused';
          j['phase'] = 'Paused';
          await _saveQueue();
          continue;
        }
        if (_cancelledIds.contains(id)) {
          j['status'] = 'cancelled';
          await _saveQueue();
          continue;
        }

        final path = j['local_temp_path']?.toString() ?? '';
        final file = File(path);
        if (!file.existsSync()) {
          j['status'] = 'failed';
          j['phase'] = 'Failed';
          j['error'] = 'Local staged file missing';
          await _saveQueue();
          continue;
        }

        j['status'] = 'uploading';
        j['phase'] = 'Connecting to Telegram';
        j['error'] = null;

        try {
          final client = await _ensureClient();
          lastClient = client;
          final folderId = j['folder_id']?.toString();
          final meta = _telegramMetaForFolder(folderId);
          final peer = await _peerForChannel(client, meta.channelId);
          final peerId = _toPeerChannelId(peer.channelId);
          final fileName = j['file_name'].toString();
          final caption = formatTelegramCaption(fileName, meta.folderPath);

          var lastAt = DateTime.now().millisecondsSinceEpoch;
          var lastBytes = 0;

          final uploadedInput = await client.uploadFile(
            file,
            fileName: fileName,
            onProgress: (cur, tot) {
              if (_pausedIds.contains(id) || _queuePaused || _cancelledIds.contains(id)) {
                return;
              }
              final nowMs = DateTime.now().millisecondsSinceEpoch;
              final dt = (nowMs - lastAt) / 1000.0;
              var bps = (j['speedBps'] as num?)?.toInt() ?? 0;
              if (dt >= 0.4 && cur >= lastBytes) {
                bps = ((cur - lastBytes) / dt).round();
                lastAt = nowMs;
                lastBytes = cur;
              }
              final rem = (tot - cur).clamp(0, tot);
              final eta = bps > 0 ? (rem / bps).ceil() : 0;
              j['progress'] = tot > 0 ? ((cur / tot) * 99).round().clamp(0, 99) : 0;
              j['uploadedBytes'] = cur;
              j['speedBps'] = bps;
              j['etaSec'] = eta;
              j['phase'] = 'Uploading to Telegram';
            },
          );

          if (_pausedIds.contains(id) || _queuePaused) {
            throw const _PauseException();
          }
          if (_cancelledIds.contains(id)) {
            j['status'] = 'cancelled';
            await _saveQueue();
            continue;
          }

          final mime = _guessMimeType(fileName);
          final kind = previewKind(mime, fileName);
          Uint8List? localThumbBytes;
          tg.InputFile? uploadedThumb;
          if (kind == 'image' || kind == 'video') {
            try {
              localThumbBytes = kind == 'video'
                  ? await MediaThumb.videoThumb(file.path, maxWidth: 400)
                  : await MediaThumb.imageThumb(file.path, maxWidth: 400);
              if (localThumbBytes != null && localThumbBytes.isNotEmpty) {
                final tmpDir = await getTemporaryDirectory();
                final tFile = File('${tmpDir.path}${Platform.pathSeparator}up_thumb_$id.jpg');
                await tFile.writeAsBytes(localThumbBytes);
                try {
                  uploadedThumb = await client.uploadFile(tFile, fileName: 'thumb.jpg');
                } finally {
                  if (tFile.existsSync()) await tFile.delete().catchError((_) => tFile);
                }
              }
            } catch (_) {}
          }

          final sendRes = await client.sendMedia(
            peer: peer,
            media: tg.InputMediaUploadedDocument(
              file: uploadedInput,
              thumb: uploadedThumb,
              mimeType: mime,
              attributes: [tg.DocumentAttributeFilename(fileName: fileName)],
            ),
            message: caption,
          );

          int msgId = 0;
          Map<String, dynamic>? tgMeta;
          if (sendRes is tg.UpdatesObj) {
            for (final u in sendRes.updates) {
              if (u is tg.UpdateMessageID) {
                msgId = u.id;
              } else if (u is tg.UpdateNewChannelMessage && u.message is tg.MessageObj) {
                final m = u.message as tg.MessageObj;
                if (msgId == 0) msgId = m.id;
                final media = m.media;
                if (media is tg.MessageMediaDocument && media.document is tg.DocumentObj) {
                  final doc = media.document as tg.DocumentObj;
                  tgMeta = {
                    'kind': 'doc',
                    'id': doc.id,
                    'accessHash': doc.accessHash,
                    'fileReference': base64Encode(doc.fileReference),
                    'dcId': doc.dcId,
                    'thumbSize': _bestThumbSize(doc.thumbs),
                    'previewSize': _fullPreviewSize(doc.thumbs),
                    'peerId': peerId,
                    'msgId': m.id,
                  };
                }
              }
            }
          }

          final nowIso = DateTime.now().toIso8601String();
          final fileId = 'fil-${_newId()}';
          final size = await file.length();
          _files[fileId] = {
            'id': fileId,
            'folder_id': folderId,
            'name': fileName,
            'mime_type': mime,
            'size': size,
            'account_id': 'tg-standalone',
            'account_email': handle,
            'account_provider': 'telegram',
            'remote_file_id': msgId > 0 ? '$peerId:$msgId' : '$peerId:${DateTime.now().millisecondsSinceEpoch}',
            'starred': 0,
            'trashed_at': null,
            'created_at': nowIso,
            'updated_at': nowIso,
            'tg': ?tgMeta,
          };
          if (localThumbBytes != null && localThumbBytes.isNotEmpty) {
            await _cacheThumbBytes(fileId, localThumbBytes);
          } else if (mime.startsWith('image/') && size <= 8 * 1024 * 1024) {
            try {
              final imgBytes = await file.readAsBytes();
              if (imgBytes.isNotEmpty) {
                await _cacheThumbBytes(fileId, imgBytes);
              }
            } catch (_) {}
          }
          await _saveCatalog();

          j['status'] = 'done';
          j['progress'] = 100;
          j['uploadedBytes'] = size;
          j['speedBps'] = 0;
          j['etaSec'] = 0;
          j['phase'] = 'Completed';
          if (file.existsSync()) await file.delete().catchError((_) => file);
          uploadedAny = true;
          await _saveQueue();
        } on _PauseException {
          j['status'] = 'paused';
          j['phase'] = 'Paused';
          j['speedBps'] = 0;
          j['etaSec'] = 0;
          await _saveQueue();
        } on tg.TgError catch (e) {
          if (e.isFlood && e.waitDuration != null) {
            final sec = e.waitDuration!.inSeconds + 1;
            _rateLimitUntilMs = DateTime.now().millisecondsSinceEpoch + sec * 1000;
            j['status'] = 'queued';
            j['phase'] = 'Telegram cooldown (${sec}s)';
            await _saveQueue();
            await Future<void>.delayed(Duration(seconds: sec));
            _rateLimitUntilMs = 0;
          } else {
            j['status'] = 'failed';
            j['phase'] = 'Failed';
            j['error'] = e.toString();
            await _saveQueue();
          }
        } catch (e) {
          j['status'] = 'failed';
          j['phase'] = 'Failed';
          j['error'] = e.toString();
          await _saveQueue();
        }
      }
    } finally {
      _pumping = false;
      if (uploadedAny && lastClient != null) {
        await _pushSnapshotToTelegram(lastClient).catchError((_) {});
      }
    }
  }

  String _guessMimeType(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
    if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
    if (lower.endsWith('.mov')) return 'video/quicktime';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.avi')) return 'video/x-msvideo';
    if (lower.endsWith('.mkv')) return 'video/x-matroska';
    if (lower.endsWith('.3gp')) return 'video/3gpp';
    if (lower.endsWith('.pdf')) return 'application/pdf';
    if (lower.endsWith('.zip')) return 'application/zip';
    return 'application/octet-stream';
  }
}
