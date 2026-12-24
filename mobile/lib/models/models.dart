class AuthUser {
  final String id;
  final String email;
  final String name;
  final String role;

  AuthUser({
    required this.id,
    required this.email,
    required this.name,
    required this.role,
  });

  factory AuthUser.fromJson(Map<String, dynamic> json) => AuthUser(
        id: json['id']?.toString() ?? '',
        email: json['email']?.toString() ?? '',
        name: json['name']?.toString() ?? '',
        role: json['role']?.toString() ?? 'user',
      );
}

class StorageAccount {
  final String id;
  final String provider;
  final String email;
  final String displayName;
  final String? avatarUrl;
  final int quotaTotal;
  final int quotaUsed;
  final int quotaFree;
  final String status;
  final String? lastError;

  StorageAccount({
    required this.id,
    required this.provider,
    required this.email,
    required this.displayName,
    this.avatarUrl,
    required this.quotaTotal,
    required this.quotaUsed,
    required this.quotaFree,
    required this.status,
    this.lastError,
  });

  bool get isTelegram => provider == 'telegram';

  factory StorageAccount.fromJson(Map<String, dynamic> json) => StorageAccount(
        id: json['id']?.toString() ?? '',
        provider: json['provider']?.toString() ?? 'google',
        email: json['email']?.toString() ?? '',
        displayName: json['display_name']?.toString() ?? '',
        avatarUrl: json['avatar_url']?.toString(),
        quotaTotal: (json['quota_total'] as num?)?.toInt() ?? 0,
        quotaUsed: (json['quota_used'] as num?)?.toInt() ?? 0,
        quotaFree: (json['quota_free'] as num?)?.toInt() ?? 0,
        status: json['status']?.toString() ?? 'active',
        lastError: json['last_error']?.toString(),
      );
}

class PoolOverview {
  final int totalBytes;
  final int usedBytes;
  final int freeBytes;
  final int accountCount;
  final int googleCount;
  final int telegramCount;
  final bool hasUnlimitedTelegram;
  final int fileCount;
  final int trashedCount;
  final List<StorageAccount> accounts;

  PoolOverview({
    required this.totalBytes,
    required this.usedBytes,
    required this.freeBytes,
    required this.accountCount,
    required this.googleCount,
    required this.telegramCount,
    required this.hasUnlimitedTelegram,
    required this.fileCount,
    required this.trashedCount,
    required this.accounts,
  });

  factory PoolOverview.empty() => PoolOverview(
        totalBytes: 0,
        usedBytes: 0,
        freeBytes: 0,
        accountCount: 0,
        googleCount: 0,
        telegramCount: 0,
        hasUnlimitedTelegram: false,
        fileCount: 0,
        trashedCount: 0,
        accounts: const [],
      );

  factory PoolOverview.fromJson(Map<String, dynamic> json) => PoolOverview(
        totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
        usedBytes: (json['usedBytes'] as num?)?.toInt() ?? 0,
        freeBytes: (json['freeBytes'] as num?)?.toInt() ?? 0,
        accountCount: (json['accountCount'] as num?)?.toInt() ?? 0,
        googleCount: (json['googleCount'] as num?)?.toInt() ?? 0,
        telegramCount: (json['telegramCount'] as num?)?.toInt() ?? 0,
        hasUnlimitedTelegram: json['hasUnlimitedTelegram'] == true,
        fileCount: (json['fileCount'] as num?)?.toInt() ?? 0,
        trashedCount: (json['trashedCount'] as num?)?.toInt() ?? 0,
        accounts: (json['accounts'] as List<dynamic>? ?? [])
            .map((e) => StorageAccount.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

class DriveFolder {
  final String id;
  final String? parentId;
  final String name;
  final String? telegramChannelId;
  final bool starred;
  final String? trashedAt;
  final String? updatedAt;

  DriveFolder({
    required this.id,
    this.parentId,
    required this.name,
    this.telegramChannelId,
    required this.starred,
    this.trashedAt,
    this.updatedAt,
  });

  factory DriveFolder.fromJson(Map<String, dynamic> json) => DriveFolder(
        id: json['id']?.toString() ?? '',
        parentId: json['parent_id']?.toString(),
        name: json['name']?.toString() ?? '',
        telegramChannelId: json['telegram_channel_id']?.toString(),
        starred: json['starred'] == 1 || json['starred'] == true,
        trashedAt: json['trashed_at']?.toString(),
        updatedAt: json['updated_at']?.toString(),
      );
}

class DriveFile {
  final String id;
  final String? folderId;
  final String name;
  final String mimeType;
  final int size;
  final String accountId;
  final String accountEmail;
  final String accountProvider;
  final bool starred;
  final String? trashedAt;
  final String? updatedAt;

  DriveFile({
    required this.id,
    this.folderId,
    required this.name,
    required this.mimeType,
    required this.size,
    required this.accountId,
    required this.accountEmail,
    required this.accountProvider,
    required this.starred,
    this.trashedAt,
    this.updatedAt,
  });

  factory DriveFile.fromJson(Map<String, dynamic> json) => DriveFile(
        id: json['id']?.toString() ?? '',
        folderId: json['folder_id']?.toString(),
        name: json['name']?.toString() ?? '',
        mimeType: json['mime_type']?.toString() ?? 'application/octet-stream',
        size: (json['size'] as num?)?.toInt() ?? 0,
        accountId: json['account_id']?.toString() ?? '',
        accountEmail: json['account_email']?.toString() ?? '',
        accountProvider: json['account_provider']?.toString() ?? '',
        starred: json['starred'] == 1 || json['starred'] == true,
        trashedAt: json['trashed_at']?.toString(),
        updatedAt: json['updated_at']?.toString(),
      );
}

class BreadcrumbItem {
  final String id;
  final String name;
  BreadcrumbItem({required this.id, required this.name});

  factory BreadcrumbItem.fromJson(Map<String, dynamic> json) => BreadcrumbItem(
        id: json['id']?.toString() ?? '',
        name: json['name']?.toString() ?? '',
      );
}

class DriveItemsResult {
  final List<BreadcrumbItem> breadcrumbs;
  final List<DriveFolder> folders;
  final List<DriveFile> files;

  DriveItemsResult({
    required this.breadcrumbs,
    required this.folders,
    required this.files,
  });

  factory DriveItemsResult.empty() =>
      DriveItemsResult(breadcrumbs: const [], folders: const [], files: const []);

  factory DriveItemsResult.fromJson(Map<String, dynamic> json) => DriveItemsResult(
        breadcrumbs: (json['breadcrumbs'] as List<dynamic>? ?? [])
            .map((e) => BreadcrumbItem.fromJson(e as Map<String, dynamic>))
            .toList(),
        folders: (json['folders'] as List<dynamic>? ?? [])
            .map((e) => DriveFolder.fromJson(e as Map<String, dynamic>))
            .toList(),
        files: (json['files'] as List<dynamic>? ?? [])
            .map((e) => DriveFile.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

class UploadJob {
  final String id;
  final String fileName;
  final String? relativePath;
  final int size;
  final String status;
  final int progress;
  final int uploadedBytes;
  final int speedBps;
  final int etaSec;
  final String phase;
  final int rateLimitSec;
  final String? accountEmail;
  final String? error;

  UploadJob({
    required this.id,
    required this.fileName,
    this.relativePath,
    required this.size,
    required this.status,
    required this.progress,
    required this.uploadedBytes,
    required this.speedBps,
    required this.etaSec,
    required this.phase,
    required this.rateLimitSec,
    this.accountEmail,
    this.error,
  });

  factory UploadJob.fromJson(Map<String, dynamic> json) => UploadJob(
        id: json['id']?.toString() ?? '',
        fileName: json['file_name']?.toString() ?? '',
        relativePath: json['relative_path']?.toString(),
        size: (json['size'] as num?)?.toInt() ?? 0,
        status: json['status']?.toString() ?? 'queued',
        progress: (json['progress'] as num?)?.toInt() ?? 0,
        uploadedBytes: (json['uploadedBytes'] as num?)?.toInt() ?? 0,
        speedBps: (json['speedBps'] as num?)?.toInt() ?? 0,
        etaSec: (json['etaSec'] as num?)?.toInt() ?? 0,
        phase: json['phase']?.toString() ?? '',
        rateLimitSec: (json['rateLimitSec'] as num?)?.toInt() ?? 0,
        accountEmail: json['account_email']?.toString(),
        error: json['error']?.toString(),
      );
}

class QueueSummary {
  final int totalCount;
  final int doneCount;
  final int uploadingCount;
  final int pausedCount;
  final int queuedCount;
  final int failedCount;
  final int remainingCount;
  final bool isPaused;
  final int totalBytes;
  final int uploadedBytes;
  final int remainingBytes;
  final int overallPct;
  final int speedBps;
  final int etaSec;
  final int rateLimitWaitSec;

  QueueSummary({
    required this.totalCount,
    required this.doneCount,
    required this.uploadingCount,
    this.pausedCount = 0,
    required this.queuedCount,
    required this.failedCount,
    required this.remainingCount,
    this.isPaused = false,
    required this.totalBytes,
    required this.uploadedBytes,
    required this.remainingBytes,
    required this.overallPct,
    required this.speedBps,
    required this.etaSec,
    required this.rateLimitWaitSec,
  });

  factory QueueSummary.fromJson(Map<String, dynamic> json) => QueueSummary(
        totalCount: (json['totalCount'] as num?)?.toInt() ?? 0,
        doneCount: (json['doneCount'] as num?)?.toInt() ?? 0,
        uploadingCount: (json['uploadingCount'] as num?)?.toInt() ?? 0,
        pausedCount: (json['pausedCount'] as num?)?.toInt() ?? 0,
        queuedCount: (json['queuedCount'] as num?)?.toInt() ?? 0,
        failedCount: (json['failedCount'] as num?)?.toInt() ?? 0,
        remainingCount: (json['remainingCount'] as num?)?.toInt() ?? 0,
        isPaused: json['isPaused'] == true,
        totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
        uploadedBytes: (json['uploadedBytes'] as num?)?.toInt() ?? 0,
        remainingBytes: (json['remainingBytes'] as num?)?.toInt() ?? 0,
        overallPct: (json['overallPct'] as num?)?.toInt() ?? 0,
        speedBps: (json['speedBps'] as num?)?.toInt() ?? 0,
        etaSec: (json['etaSec'] as num?)?.toInt() ?? 0,
        rateLimitWaitSec: (json['rateLimitWaitSec'] as num?)?.toInt() ?? 0,
      );
}

class QueueSnapshot {
  final QueueSummary? summary;
  final List<UploadJob> jobs;

  QueueSnapshot({this.summary, required this.jobs});

  factory QueueSnapshot.fromJson(Map<String, dynamic> json) => QueueSnapshot(
        summary: json['summary'] is Map<String, dynamic>
            ? QueueSummary.fromJson(json['summary'] as Map<String, dynamic>)
            : null,
        jobs: (json['jobs'] as List<dynamic>? ?? [])
            .map((e) => UploadJob.fromJson(e as Map<String, dynamic>))
            .toList(),
      );
}

class AppSettings {
  final String clientId;
  final bool hasClientSecret;
  final String redirectUri;
  final String scopeMode;
  final String telegramApiId;
  final bool hasTelegramApiHash;
  final bool isTelegramConfigured;
  final String preferredStorage;
  final int maxFileSizeGb;
  final bool isConfigured;
  final bool isAdmin;

  AppSettings({
    required this.clientId,
    required this.hasClientSecret,
    required this.redirectUri,
    required this.scopeMode,
    required this.telegramApiId,
    required this.hasTelegramApiHash,
    required this.isTelegramConfigured,
    required this.preferredStorage,
    required this.maxFileSizeGb,
    required this.isConfigured,
    required this.isAdmin,
  });

  factory AppSettings.fromJson(Map<String, dynamic> json) => AppSettings(
        clientId: json['clientId']?.toString() ?? '',
        hasClientSecret: json['hasClientSecret'] == true,
        redirectUri: json['redirectUri']?.toString() ?? '',
        scopeMode: json['scopeMode']?.toString() ?? 'drive.file',
        telegramApiId: json['telegramApiId']?.toString() ?? '',
        hasTelegramApiHash: json['hasTelegramApiHash'] == true,
        isTelegramConfigured: json['isTelegramConfigured'] == true,
        preferredStorage: json['preferredStorage']?.toString() ?? 'auto',
        maxFileSizeGb: (json['maxFileSizeGb'] as num?)?.toInt() ?? 5,
        isConfigured: json['isConfigured'] == true,
        isAdmin: json['isAdmin'] != false,
      );
}
