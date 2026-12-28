import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/models.dart';
import 'standalone_telegram.dart';

enum AppMode { standalone, server }

class ApiException implements Exception {
  final String message;
  final int? statusCode;
  ApiException(this.message, {this.statusCode});

  @override
  String toString() => message;
}

class UniDriveApi {
  static const _kServerUrlKey = 'unidrive_server_url';
  static const _kTokenKey = 'unidrive_auth_token';
  static const _kModeKey = 'unidrive_app_mode';

  final StandaloneTelegramPool standalone = StandaloneTelegramPool();

  AppMode _mode = AppMode.server;
  String _serverUrl = '';
  String _token = '';

  AppMode get mode => _mode;
  bool get isStandalone => _mode == AppMode.standalone;
  String get serverUrl => _serverUrl;
  String get token => _token;
  bool get hasServer => _serverUrl.isNotEmpty;
  bool get hasToken => _token.isNotEmpty;

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    _serverUrl = _normalizeUrl(prefs.getString(_kServerUrlKey) ?? '');
    _token = prefs.getString(_kTokenKey) ?? '';
    _mode = prefs.getString(_kModeKey) == 'standalone' ? AppMode.standalone : AppMode.server;
    await standalone.init();
  }

  Future<void> setMode(AppMode mode) async {
    _mode = mode;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kModeKey, mode == AppMode.standalone ? 'standalone' : 'server');
  }

  String _normalizeUrl(String raw) {
    var trimmed = raw.trim();
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.substring(0, trimmed.length - 1);
    }
    return trimmed;
  }

  Future<void> setServerUrl(String url) async {
    _serverUrl = _normalizeUrl(url);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kServerUrlKey, _serverUrl);
  }

  Future<void> setToken(String token) async {
    _token = token.trim();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kTokenKey, _token);
  }

  Future<void> clearAuth({bool disconnectStandalone = false}) async {
    if (disconnectStandalone) {
      await standalone.disconnect();
    } else if (!isStandalone) {
      _token = '';
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_kTokenKey);
    }
  }

  String assetUrl(String path) {
    if (_serverUrl.isEmpty) return '';
    final sep = path.contains('?') ? '&' : '?';
    final tok = _token.isNotEmpty ? '${sep}token=${Uri.encodeQueryComponent(_token)}' : '';
    return '$_serverUrl$path$tok';
  }

  Map<String, String> _headers({bool jsonBody = false}) => {
        if (jsonBody) 'Content-Type': 'application/json',
        if (_token.isNotEmpty) 'Authorization': 'Bearer $_token',
      };

  Future<Map<String, dynamic>> _requestJson(
    String method,
    String path, {
    Map<String, dynamic>? body,
    String? overrideBaseUrl,
  }) async {
    final base = overrideBaseUrl != null ? _normalizeUrl(overrideBaseUrl) : _serverUrl;
    if (base.isEmpty) {
      throw ApiException('Server URL is not configured.');
    }
    final uri = Uri.parse('$base$path');
    final req = http.Request(method, uri);
    req.headers.addAll(_headers(jsonBody: body != null));
    if (body != null) {
      req.body = jsonEncode(body);
    }
    final streamed = await req.send().timeout(const Duration(seconds: 30));
    final resp = await http.Response.fromStream(streamed);
    Map<String, dynamic> decoded = {};
    if (resp.body.isNotEmpty) {
      try {
        final raw = jsonDecode(resp.body);
        if (raw is Map<String, dynamic>) decoded = raw;
      } catch (_) {}
    }
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw ApiException(
        decoded['error']?.toString() ?? 'Request failed (${resp.statusCode})',
        statusCode: resp.statusCode,
      );
    }
    return decoded;
  }

  Future<Map<String, dynamic>> testHealth(String url) =>
      _requestJson('GET', '/api/health', overrideBaseUrl: url);

  Future<AuthUser?> getMe() async {
    if (isStandalone) {
      return standalone.isAuthorized ? standalone.currentUser() : null;
    }
    if (_serverUrl.isEmpty || _token.isEmpty) return null;
    final data = await _requestJson('GET', '/api/auth/me');
    final userJson = data['user'];
    if (userJson is Map<String, dynamic>) {
      return AuthUser.fromJson(userJson);
    }
    return null;
  }

  Future<void> sendStandaloneCode({
    required String apiId,
    required String apiHash,
    required String phoneNumber,
  }) =>
      standalone.sendCode(apiId: apiId, apiHash: apiHash, phoneNumber: phoneNumber);

  Future<({bool needsPassword, AuthUser? user})> verifyStandaloneLogin({
    String? phoneCode,
    String? password,
  }) async {
    final res = await standalone.verifyCode(phoneCode: phoneCode, password: password);
    if (!res.needsPassword && res.user != null) {
      await setMode(AppMode.standalone);
    }
    return res;
  }

  Future<AuthUser> pairLogin(String code) async {
    await setMode(AppMode.server);
    final data = await _requestJson('POST', '/api/auth/pair-login', body: {'code': code.trim()});
    final tok = data['token']?.toString() ?? '';
    if (tok.isNotEmpty) await setToken(tok);
    return AuthUser.fromJson(data['user'] as Map<String, dynamic>);
  }

  Future<AuthUser> login(String email, String password) async {
    await setMode(AppMode.server);
    final data = await _requestJson(
      'POST',
      '/api/auth/login',
      body: {'email': email.trim(), 'password': password},
    );
    final tok = data['token']?.toString() ?? '';
    if (tok.isNotEmpty) await setToken(tok);
    return AuthUser.fromJson(data['user'] as Map<String, dynamic>);
  }

  Future<AuthUser> register(String name, String email, String password) async {
    await setMode(AppMode.server);
    final data = await _requestJson(
      'POST',
      '/api/auth/register',
      body: {'name': name.trim(), 'email': email.trim(), 'password': password},
    );
    final tok = data['token']?.toString() ?? '';
    if (tok.isNotEmpty) await setToken(tok);
    return AuthUser.fromJson(data['user'] as Map<String, dynamic>);
  }

  Future<PoolOverview> getOverview() async {
    if (isStandalone) return standalone.getOverview();
    return PoolOverview.fromJson(await _requestJson('GET', '/api/overview'));
  }

  Future<AppSettings> getSettings() async {
    if (isStandalone) {
      return AppSettings(
        clientId: '',
        hasClientSecret: false,
        redirectUri: '',
        scopeMode: 'drive.file',
        telegramApiId: standalone.apiId,
        hasTelegramApiHash: standalone.apiHash.isNotEmpty,
        isTelegramConfigured: standalone.isConfigured,
        preferredStorage: 'telegram',
        maxFileSizeGb: 4,
        isConfigured: false,
        isAdmin: true,
      );
    }
    return AppSettings.fromJson(await _requestJson('GET', '/api/settings'));
  }

  Future<AppSettings> saveSettings(Map<String, dynamic> payload) async {
    if (isStandalone) return getSettings();
    return AppSettings.fromJson(await _requestJson('PUT', '/api/settings', body: payload));
  }

  Future<DriveItemsResult> getItems({
    String view = 'pool',
    String? folderId,
    String search = '',
    String accountId = '',
  }) async {
    if (isStandalone) {
      return standalone.getItems(folderId: folderId, search: search, view: view);
    }
    final params = <String, String>{'view': view};
    if (folderId != null && folderId.isNotEmpty) params['folderId'] = folderId;
    if (search.isNotEmpty) params['search'] = search;
    if (accountId.isNotEmpty) params['accountId'] = accountId;
    final qs = Uri(queryParameters: params).query;
    return DriveItemsResult.fromJson(await _requestJson('GET', '/api/drive/items?$qs'));
  }

  Future<List<DriveFolder>> getFolderTree() async {
    if (isStandalone) {
      return standalone.getAllFolders();
    }
    final data = await _requestJson('GET', '/api/drive/folders/tree');
    return (data['folders'] as List<dynamic>? ?? [])
        .map((e) => DriveFolder.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> createFolder(
    String name, {
    String? parentId,
    bool createTelegramChannel = false,
  }) async {
    if (isStandalone) {
      await standalone.createFolder(name, parentId: parentId);
      return;
    }
    await _requestJson(
      'POST',
      '/api/drive/folders',
      body: {
        'name': name,
        'parentId': parentId,
        'createTelegramChannel': createTelegramChannel,
      },
    );
  }

  Future<void> updateFolder(String id, Map<String, dynamic> updates) async {
    if (isStandalone) {
      await standalone.updateFolder(
        id,
        name: updates['name']?.toString(),
        starred: updates['starred'] is bool ? updates['starred'] as bool : null,
      );
      return;
    }
    await _requestJson('PATCH', '/api/drive/folders/$id', body: updates);
  }

  Future<void> restoreFolder(String id) async {
    if (isStandalone) {
      await standalone.restoreFolder(id);
      return;
    }
    await _requestJson('POST', '/api/drive/folders/$id/restore');
  }

  Future<void> deleteFolder(String id, {bool permanent = false}) async {
    if (isStandalone) {
      await standalone.deleteFolder(id, permanent: permanent);
      return;
    }
    await _requestJson('DELETE', '/api/drive/folders/$id${permanent ? '?permanent=true' : ''}');
  }

  Future<void> updateFile(String id, Map<String, dynamic> updates) async {
    if (isStandalone) {
      await standalone.updateFile(
        id,
        name: updates['name']?.toString(),
        starred: updates['starred'] is bool ? updates['starred'] as bool : null,
        hasFolderUpdate: updates.containsKey('folderId'),
        folderId: updates['folderId']?.toString(),
      );
      return;
    }
    await _requestJson('PATCH', '/api/drive/files/$id', body: updates);
  }

  Future<void> restoreFile(String id) async {
    if (isStandalone) {
      await standalone.restoreFile(id);
      return;
    }
    await _requestJson('POST', '/api/drive/files/$id/restore');
  }

  Future<void> deleteFile(String id, {bool permanent = false}) async {
    if (isStandalone) {
      await standalone.deleteFile(id, permanent: permanent);
      return;
    }
    await _requestJson('DELETE', '/api/drive/files/$id${permanent ? '?permanent=true' : ''}');
  }

  Future<int> bulkDeleteFiles(List<String> ids, {bool permanent = false}) async {
    if (isStandalone) {
      for (final id in ids) {
        await standalone.deleteFile(id, permanent: permanent);
      }
      return ids.length;
    }
    final data = await _requestJson(
      'POST',
      '/api/drive/files/bulk-delete',
      body: {'ids': ids, 'permanent': permanent},
    );
    return (data['deletedCount'] ?? data['trashedCount'] ?? ids.length) as int;
  }

  Future<int> emptyTrash() async {
    if (isStandalone) return standalone.emptyTrash();
    final data = await _requestJson('DELETE', '/api/drive/trash');
    return (data['emptiedFilesCount'] as num?)?.toInt() ?? 0;
  }

  Future<void> uploadLocalFile({
    required String filePath,
    required String fileName,
    String? folderId,
  }) async {
    if (isStandalone) {
      await standalone.enqueueUpload(filePath: filePath, fileName: fileName, folderId: folderId);
      return;
    }
    final uri = Uri.parse('$_serverUrl/api/drive/upload?async=true');
    final req = http.MultipartRequest('POST', uri);
    req.headers.addAll(_headers());
    if (folderId != null && folderId.isNotEmpty) {
      req.fields['folderId'] = folderId;
    }
    req.files.add(await http.MultipartFile.fromPath('file', filePath, filename: fileName));
    final streamed = await req.send();
    final resp = await http.Response.fromStream(streamed);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      String msg = 'Upload failed (${resp.statusCode})';
      try {
        final decoded = jsonDecode(resp.body) as Map<String, dynamic>;
        if (decoded['error'] != null) msg = decoded['error'].toString();
      } catch (_) {}
      throw ApiException(msg, statusCode: resp.statusCode);
    }
  }

  Future<QueueSnapshot> getUploadQueue() async {
    if (isStandalone) return standalone.getQueueSnapshot();
    return QueueSnapshot.fromJson(await _requestJson('GET', '/api/drive/queue'));
  }

  Future<void> pauseUploadJob(String id) async {
    if (isStandalone) {
      await standalone.pauseJob(id);
      return;
    }
    await _requestJson('POST', '/api/drive/queue/$id/pause');
  }

  Future<void> resumeUploadJob(String id) async {
    if (isStandalone) {
      await standalone.resumeJob(id);
      return;
    }
    await _requestJson('POST', '/api/drive/queue/$id/resume');
  }

  Future<void> pauseAllUploads() async {
    if (isStandalone) {
      await standalone.pauseAll();
      return;
    }
    await _requestJson('POST', '/api/drive/queue/pause-all');
  }

  Future<void> resumeAllUploads() async {
    if (isStandalone) {
      await standalone.resumeAll();
      return;
    }
    await _requestJson('POST', '/api/drive/queue/resume-all');
  }

  Future<void> retryUploadJob(String id) async {
    if (isStandalone) {
      await standalone.retryJob(id);
      return;
    }
    await _requestJson('POST', '/api/drive/queue/$id/retry');
  }

  Future<void> retryFailedUploads() async {
    if (isStandalone) {
      await standalone.retryFailed();
      return;
    }
    await _requestJson('POST', '/api/drive/queue/retry-failed');
  }

  Future<void> cancelUploadJob(String id) async {
    if (isStandalone) {
      await standalone.cancelJob(id);
      return;
    }
    await _requestJson('DELETE', '/api/drive/queue/$id');
  }

  Future<void> cancelPendingUploads() async {
    if (isStandalone) {
      await standalone.cancelPending();
      return;
    }
    await _requestJson('POST', '/api/drive/queue/cancel-pending');
  }

  Future<void> clearUploadQueue() async {
    if (isStandalone) {
      await standalone.clearFinished();
      return;
    }
    await _requestJson('DELETE', '/api/drive/queue');
  }

  Future<String> sendTelegramCode(String phoneNumber) async {
    final data = await _requestJson(
      'POST',
      '/api/accounts/telegram/send-code',
      body: {'phoneNumber': phoneNumber.trim()},
    );
    return data['loginToken']?.toString() ?? '';
  }

  Future<Map<String, dynamic>> verifyTelegramLogin({
    required String loginToken,
    String? phoneCode,
    String? password,
  }) =>
      _requestJson(
        'POST',
        '/api/accounts/telegram/verify',
        body: {
          'loginToken': loginToken,
          'phoneCode': ?phoneCode,
          'password': ?password,
        },
      );

  Future<String> getGoogleAuthUrl() async {
    final data = await _requestJson('GET', '/api/accounts/google/auth-url');
    return data['url']?.toString() ?? '';
  }

  Future<void> syncAllAccounts() async {
    if (isStandalone) {
      await standalone.syncCatalog(pushSnapshot: false);
      return;
    }
    await _requestJson('POST', '/api/accounts/sync-all');
  }

  Future<Map<String, dynamic>> backupToCloud() async {
    if (isStandalone) {
      return standalone.syncCatalog(pushSnapshot: true);
    }
    return _requestJson('POST', '/api/accounts/backup-cloud');
  }

  Future<Map<String, dynamic>> syncCatalog({bool pushSnapshot = true, bool quick = false}) async {
    if (isStandalone) {
      return standalone.syncCatalog(pushSnapshot: pushSnapshot, quick: quick);
    }
    return _requestJson('POST', '/api/accounts/sync-catalog');
  }

  Future<void> deleteAccount(String id, {bool force = false}) async {
    if (isStandalone) {
      await standalone.disconnect();
      return;
    }
    await _requestJson('DELETE', '/api/accounts/$id${force ? '?force=true' : ''}');
  }

  int get thumbRevision => isStandalone ? standalone.thumbRevision : 0;

  Uint8List? cachedThumbnailSync(String fileId) =>
      isStandalone ? standalone.cachedThumbnailSync(fileId) : null;

  Uint8List? cachedPreviewSync(String fileId) =>
      isStandalone ? standalone.cachedPreviewSync(fileId) : null;

  Future<Uint8List?> fetchThumbnailBytes(DriveFile file) async {
    if (isStandalone) return standalone.fetchThumbnailBytes(file);
    return null;
  }

  Future<Uint8List?> fetchPreviewBytes(DriveFile file) async {
    if (isStandalone) return standalone.fetchPreviewBytes(file);
    return null;
  }

  Future<String> downloadAndOpenFile(
    DriveFile file, {
    void Function(int received, int total)? onProgress,
  }) async {
    if (isStandalone) {
      return standalone.downloadAndOpenFile(file, onProgress: onProgress);
    }
    final dir = await getApplicationDocumentsDirectory();
    final dlDir = Directory('${dir.path}${Platform.pathSeparator}UniDriveDownloads');
    if (!dlDir.existsSync()) dlDir.createSync(recursive: true);

    final safeName = file.name.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final destFile = File('${dlDir.path}${Platform.pathSeparator}$safeName');

    final client = http.Client();
    try {
      final req = http.Request('GET', Uri.parse(assetUrl('/api/drive/files/${file.id}/download')));
      req.headers.addAll(_headers());
      final streamed = await client.send(req);
      if (streamed.statusCode < 200 || streamed.statusCode >= 300) {
        throw ApiException('Download failed (${streamed.statusCode})');
      }
      final total = streamed.contentLength ?? file.size;
      var received = 0;
      final sink = destFile.openWrite();
      await for (final chunk in streamed.stream) {
        sink.add(chunk);
        received += chunk.length;
        onProgress?.call(received, total);
      }
      await sink.close();
      await OpenFilex.open(destFile.path);
      return destFile.path;
    } finally {
      client.close();
    }
  }
}
