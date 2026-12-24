import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../models/models.dart';
import '../services/api_client.dart';
import '../utils/format.dart';

class DrivesScreen extends StatefulWidget {
  final UniDriveApi api;
  final PoolOverview pool;
  final AppSettings? settings;
  final Future<void> Function() onRefreshAll;
  final void Function(String message, {bool isError}) onNotify;

  const DrivesScreen({
    super.key,
    required this.api,
    required this.pool,
    required this.settings,
    required this.onRefreshAll,
    required this.onNotify,
  });

  @override
  State<DrivesScreen> createState() => _DrivesScreenState();
}

class _DrivesScreenState extends State<DrivesScreen> {
  bool _busy = false;

  Future<void> _openTelegramModal() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => _TelegramConnectSheet(
        api: widget.api,
        telegramConfigured: widget.settings?.isTelegramConfigured ?? false,
        isAdmin: widget.settings?.isAdmin ?? true,
        onConnected: (msg) async {
          await widget.onRefreshAll();
          widget.onNotify(msg);
        },
      ),
    );
  }

  Future<void> _connectGoogle() async {
    setState(() => _busy = true);
    try {
      final url = await widget.api.getGoogleAuthUrl();
      if (url.isNotEmpty) {
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
        widget.onNotify('Complete Google sign-in in browser, then tap Sync Quotas.');
      }
    } catch (e) {
      widget.onNotify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _syncAll() async {
    setState(() => _busy = true);
    try {
      await widget.api.syncAllAccounts();
      await widget.onRefreshAll();
      widget.onNotify('Synced all connected drives');
    } catch (e) {
      widget.onNotify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _syncCatalog() async {
    setState(() => _busy = true);
    try {
      final res = await widget.api.syncCatalog();
      await widget.onRefreshAll();
      final recF = (res['recoveredFiles'] as num?)?.toInt() ?? 0;
      final recD = (res['recoveredFolders'] as num?)?.toInt() ?? 0;
      widget.onNotify('Synced with Cloud/Desktop (+$recD folders, +$recF files)');
    } catch (e) {
      widget.onNotify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _backupCatalog() async {
    setState(() => _busy = true);
    try {
      final res = await widget.api.backupToCloud();
      widget.onNotify('Catalog backed up to ${res['savedTo'] ?? 1} cloud account(s)');
    } catch (e) {
      widget.onNotify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _disconnectAccount(StorageAccount acc) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Disconnect Storage Node?'),
        content: Text('Disconnect ${acc.email} from this pool?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Disconnect')),
        ],
      ),
    );
    if (confirm != true) return;
    try {
      await widget.api.deleteAccount(acc.id);
      await widget.onRefreshAll();
      widget.onNotify('Disconnected ${acc.email}');
    } catch (e) {
      try {
        await widget.api.deleteAccount(acc.id, force: true);
        await widget.onRefreshAll();
        widget.onNotify('Disconnected ${acc.email}');
      } catch (e2) {
        widget.onNotify(e2.toString(), isError: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final p = widget.pool;
    return RefreshIndicator(
      onRefresh: widget.onRefreshAll,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              Expanded(
                child: _StatTile(
                  label: 'Total Capacity',
                  value: p.hasUnlimitedTelegram
                      ? (p.totalBytes > 0 ? 'Unlimited + ${formatBytes(p.totalBytes)}' : 'Unlimited')
                      : formatBytes(p.totalBytes),
                  sub: '${p.telegramCount} Telegram • ${p.googleCount} Google',
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _StatTile(
                  label: 'Used Space',
                  value: formatBytes(p.usedBytes),
                  sub: '${p.fileCount} files stored',
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton.icon(
                onPressed: _busy ? null : _openTelegramModal,
                icon: const Icon(Icons.send_rounded, size: 18),
                label: const Text('Connect Telegram (Unlimited)'),
              ),
              if (!widget.api.isStandalone)
                OutlinedButton.icon(
                  onPressed: _busy ? null : _connectGoogle,
                  icon: const Icon(Icons.add_to_drive_rounded, size: 18),
                  label: const Text('Connect Google Drive'),
                ),
              OutlinedButton.icon(
                onPressed: _busy || p.accountCount == 0 ? null : _syncCatalog,
                icon: const Icon(Icons.cloud_sync_rounded, size: 18),
                label: const Text('Sync with Desktop'),
              ),
              OutlinedButton.icon(
                onPressed: _busy || p.accountCount == 0 ? null : _syncAll,
                icon: const Icon(Icons.refresh_rounded, size: 18),
                label: const Text('Sync Quotas'),
              ),
              OutlinedButton.icon(
                onPressed: _busy || (p.telegramCount + p.googleCount) == 0 ? null : _backupCatalog,
                icon: const Icon(Icons.cloud_upload_rounded, size: 18),
                label: const Text('Backup Catalog'),
              ),
            ],
          ),
          const SizedBox(height: 16),
          if (p.accounts.isEmpty)
            Card(
              elevation: 0,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(16),
                side: BorderSide(color: cs.outlineVariant),
              ),
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    Icon(Icons.storage_rounded, size: 42, color: cs.primary),
                    const SizedBox(height: 10),
                    const Text(
                      'No storage accounts connected yet',
                      style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Connect Telegram for unlimited storage or merge 15 GB Google Drive accounts.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: cs.onSurfaceVariant, fontSize: 13),
                    ),
                  ],
                ),
              ),
            )
          else
            ...p.accounts.map((acc) {
              final pct = (!acc.isTelegram && acc.quotaTotal > 0)
                  ? (acc.quotaUsed / acc.quotaTotal).clamp(0.0, 1.0)
                  : 0.25;
              return Card(
                elevation: 0,
                margin: const EdgeInsets.only(bottom: 10),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(16),
                  side: BorderSide(color: cs.outlineVariant),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          CircleAvatar(
                            backgroundColor: acc.isTelegram
                                ? const Color(0xFFE0F2FE)
                                : const Color(0xFFE8F0FE),
                            child: Icon(
                              acc.isTelegram ? Icons.send_rounded : Icons.cloud_rounded,
                              color: acc.isTelegram ? const Color(0xFF0284C7) : cs.primary,
                              size: 20,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  acc.displayName.isNotEmpty ? acc.displayName : acc.email,
                                  style: const TextStyle(fontWeight: FontWeight.w600),
                                ),
                                Text(
                                  acc.email,
                                  style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant),
                                ),
                              ],
                            ),
                          ),
                          IconButton(
                            onPressed: () => _disconnectAccount(acc),
                            icon: const Icon(Icons.delete_outline_rounded),
                            tooltip: 'Disconnect',
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(999),
                        child: LinearProgressIndicator(value: pct, minHeight: 6),
                      ),
                      const SizedBox(height: 6),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            acc.isTelegram
                                ? '${formatBytes(acc.quotaUsed)} used • Unlimited'
                                : '${formatBytes(acc.quotaUsed)} of ${formatBytes(acc.quotaTotal)}',
                            style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant),
                          ),
                          Text(
                            acc.isTelegram
                                ? 'Max ${formatBytes(acc.quotaFree)}/file'
                                : '${formatBytes(acc.quotaFree)} free',
                            style: TextStyle(fontSize: 12, color: cs.primary),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }
}

class _StatTile extends StatelessWidget {
  final String label;
  final String value;
  final String sub;

  const _StatTile({required this.label, required this.value, required this.sub});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Card(
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: cs.outlineVariant),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant)),
            const SizedBox(height: 4),
            Text(
              value,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 2),
            Text(sub, style: TextStyle(fontSize: 11.5, color: cs.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }
}

class _TelegramConnectSheet extends StatefulWidget {
  final UniDriveApi api;
  final bool telegramConfigured;
  final bool isAdmin;
  final Future<void> Function(String msg) onConnected;

  const _TelegramConnectSheet({
    required this.api,
    required this.telegramConfigured,
    required this.isAdmin,
    required this.onConnected,
  });

  @override
  State<_TelegramConnectSheet> createState() => _TelegramConnectSheetState();
}

class _TelegramConnectSheetState extends State<_TelegramConnectSheet> {
  final _phoneCtrl = TextEditingController();
  final _apiIdCtrl = TextEditingController();
  final _apiHashCtrl = TextEditingController();
  final _otpCtrl = TextEditingController();
  final _passCtrl = TextEditingController();

  String _step = 'phone'; // 'phone' | 'code' | 'password'
  late bool _showApiFields;
  String _loginToken = '';
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _showApiFields = !widget.telegramConfigured;
  }

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _apiIdCtrl.dispose();
    _apiHashCtrl.dispose();
    _otpCtrl.dispose();
    _passCtrl.dispose();
    super.dispose();
  }

  Future<void> _sendCode() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (_showApiFields && _apiIdCtrl.text.trim().isNotEmpty && _apiHashCtrl.text.trim().isNotEmpty) {
        await widget.api.saveSettings({
          'telegramApiId': _apiIdCtrl.text.trim(),
          'telegramApiHash': _apiHashCtrl.text.trim(),
        });
        _showApiFields = false;
      }
      _loginToken = await widget.api.sendTelegramCode(_phoneCtrl.text);
      if (mounted) setState(() => _step = 'code');
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verify() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final res = await widget.api.verifyTelegramLogin(
        loginToken: _loginToken,
        phoneCode: _step == 'code' ? _otpCtrl.text.trim() : null,
        password: _step == 'password' ? _passCtrl.text : null,
      );
      if (res['needsPassword'] == true) {
        if (mounted) setState(() => _step = 'password');
      } else {
        if (mounted) Navigator.pop(context);
        final rec = ((res['recoveredFiles'] as num?)?.toInt() ?? 0) +
            ((res['recoveredFolders'] as num?)?.toInt() ?? 0);
        await widget.onConnected(
          rec > 0
              ? 'Connected ${res['handle']} & recovered $rec items!'
              : 'Connected ${res['handle']} to Telegram Pool!',
        );
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, bottom + 20),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.send_rounded, color: Color(0xFF1A73E8)),
                const SizedBox(width: 8),
                const Expanded(
                  child: Text(
                    'Connect Telegram Storage',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                ),
                IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close)),
              ],
            ),
            const SizedBox(height: 8),
            if (_step == 'phone') ...[
              TextField(
                controller: _phoneCtrl,
                keyboardType: TextInputType.phone,
                decoration: const InputDecoration(
                  labelText: 'Phone Number (with country code)',
                  hintText: '+919876543210',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              if (_showApiFields) ...[
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'One-time API setup from my.telegram.org/apps:',
                        style: TextStyle(fontSize: 12),
                      ),
                    ),
                    TextButton(
                      onPressed: () => launchUrl(
                        Uri.parse('https://my.telegram.org/apps'),
                        mode: LaunchMode.externalApplication,
                      ),
                      child: const Text('Open Link'),
                    ),
                  ],
                ),
                TextField(
                  controller: _apiIdCtrl,
                  keyboardType: TextInputType.number,
                  enabled: widget.isAdmin,
                  decoration: const InputDecoration(
                    labelText: 'Telegram App api_id',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _apiHashCtrl,
                  enabled: widget.isAdmin,
                  decoration: const InputDecoration(
                    labelText: 'Telegram App api_hash',
                    border: OutlineInputBorder(),
                  ),
                ),
              ] else if (widget.isAdmin)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: () => setState(() => _showApiFields = true),
                    child: const Text('Update Telegram API ID / Hash'),
                  ),
                ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _busy ? null : _sendCode,
                child: Text(_busy ? 'Sending OTP...' : 'Send Telegram OTP'),
              ),
            ] else if (_step == 'code') ...[
              TextField(
                controller: _otpCtrl,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                  labelText: 'OTP Code (from Telegram app)',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _busy ? null : _verify,
                child: Text(_busy ? 'Verifying...' : 'Verify & Connect'),
              ),
            ] else ...[
              TextField(
                controller: _passCtrl,
                obscureText: true,
                decoration: const InputDecoration(
                  labelText: 'Telegram 2-Step Verification Password',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _busy ? null : _verify,
                child: Text(_busy ? 'Signing in...' : 'Verify 2FA Password'),
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 12.5)),
            ],
          ],
        ),
      ),
    );
  }
}
