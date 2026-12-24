import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/api_client.dart';

class SettingsScreen extends StatefulWidget {
  final UniDriveApi api;
  final AuthUser user;
  final AppSettings? settings;
  final Future<void> Function() onRefresh;
  final VoidCallback onSwitchServer;
  final void Function(String msg, {bool isError}) onNotify;

  const SettingsScreen({
    super.key,
    required this.api,
    required this.user,
    required this.settings,
    required this.onRefresh,
    required this.onSwitchServer,
    required this.onNotify,
  });

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _tgIdCtrl = TextEditingController();
  final _tgHashCtrl = TextEditingController();
  final _gIdCtrl = TextEditingController();
  final _gSecCtrl = TextEditingController();
  final _maxGbCtrl = TextEditingController();
  String _preferredStorage = 'auto';
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _syncFromProps();
  }

  @override
  void didUpdateWidget(covariant SettingsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.settings != widget.settings) _syncFromProps();
  }

  void _syncFromProps() {
    final s = widget.settings;
    if (s == null) return;
    _tgIdCtrl.text = s.telegramApiId;
    _gIdCtrl.text = s.clientId;
    _maxGbCtrl.text = s.maxFileSizeGb.toString();
    _preferredStorage = s.preferredStorage;
  }

  @override
  void dispose() {
    _tgIdCtrl.dispose();
    _tgHashCtrl.dispose();
    _gIdCtrl.dispose();
    _gSecCtrl.dispose();
    _maxGbCtrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      await widget.api.saveSettings({
        'telegramApiId': _tgIdCtrl.text.trim(),
        if (_tgHashCtrl.text.trim().isNotEmpty) 'telegramApiHash': _tgHashCtrl.text.trim(),
        'clientId': _gIdCtrl.text.trim(),
        if (_gSecCtrl.text.trim().isNotEmpty) 'clientSecret': _gSecCtrl.text.trim(),
        'preferredStorage': _preferredStorage,
        'maxFileSizeGb': int.tryParse(_maxGbCtrl.text.trim()) ?? 5,
      });
      await widget.onRefresh();
      widget.onNotify('Settings saved');
    } catch (e) {
      widget.onNotify(e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final isAdmin = widget.settings?.isAdmin ?? true;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: BorderSide(color: cs.outlineVariant),
          ),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  widget.api.isStandalone
                      ? 'Standalone Mode (Direct Telegram)'
                      : 'Connected Server',
                  style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                ),
                const SizedBox(height: 6),
                Text(
                  widget.api.isStandalone
                      ? 'Works anywhere without PC • Syncs via Telegram UniDrive channels'
                      : widget.api.serverUrl,
                  style: TextStyle(color: cs.primary),
                ),
                const SizedBox(height: 4),
                Text(
                  'Signed in as ${widget.user.name} (${widget.user.email})',
                  style: TextStyle(fontSize: 12.5, color: cs.onSurfaceVariant),
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    OutlinedButton.icon(
                      onPressed: widget.onSwitchServer,
                      icon: const Icon(Icons.swap_horiz_rounded),
                      label: const Text('Switch Standalone / PC Wi-Fi / Cloud'),
                    ),
                    if (widget.api.isStandalone)
                      TextButton.icon(
                        onPressed: () async {
                          await widget.api.clearAuth(disconnectStandalone: true);
                          widget.onSwitchServer();
                        },
                        icon: Icon(Icons.logout_rounded, color: cs.error),
                        label: Text('Sign Out Telegram', style: TextStyle(color: cs.error)),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        if (isAdmin)
          Card(
            elevation: 0,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(color: cs.outlineVariant),
            ),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Telegram & Drive API Settings',
                    style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: _preferredStorage,
                    decoration: const InputDecoration(
                      labelText: 'Default Upload Destination',
                      border: OutlineInputBorder(),
                    ),
                    items: const [
                      DropdownMenuItem(value: 'auto', child: Text('Smart Auto (Telegram -> Drive)')),
                      DropdownMenuItem(value: 'telegram', child: Text('Telegram Unlimited Pool')),
                      DropdownMenuItem(value: 'google', child: Text('Google Drive 15 GB Pool')),
                    ],
                    onChanged: (v) => setState(() => _preferredStorage = v ?? 'auto'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _maxGbCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                      labelText: 'Max Single-File Upload (GB)',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _tgIdCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                      labelText: 'Telegram App api_id',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _tgHashCtrl,
                    obscureText: true,
                    decoration: InputDecoration(
                      labelText: widget.settings?.hasTelegramApiHash == true
                          ? 'Telegram api_hash (saved — leave blank to keep)'
                          : 'Telegram App api_hash',
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _gIdCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Google OAuth Client ID (Optional)',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _gSecCtrl,
                    obscureText: true,
                    decoration: InputDecoration(
                      labelText: widget.settings?.hasClientSecret == true
                          ? 'Google Client Secret (saved — leave blank to keep)'
                          : 'Google OAuth Client Secret',
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 14),
                  FilledButton.icon(
                    onPressed: _saving ? null : _save,
                    icon: const Icon(Icons.save_rounded),
                    label: Text(_saving ? 'Saving...' : 'Save Settings'),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}
