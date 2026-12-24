import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/api_client.dart';

class ConnectScreen extends StatefulWidget {
  final UniDriveApi api;
  final void Function(AuthUser user) onAuthenticated;

  const ConnectScreen({
    super.key,
    required this.api,
    required this.onAuthenticated,
  });

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabCtrl;
  final _urlCtrl = TextEditingController();
  final _pairCodeCtrl = TextEditingController();
  final _nameCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _passCtrl = TextEditingController();

  // Standalone Telegram controllers
  final _tgApiIdCtrl = TextEditingController();
  final _tgApiHashCtrl = TextEditingController();
  final _tgPhoneCtrl = TextEditingController();
  final _tgOtpCtrl = TextEditingController();
  final _tg2faCtrl = TextEditingController();

  bool _isRegister = false;
  bool _busy = false;
  bool _testingUrl = false;
  String? _urlStatus;
  bool _urlOk = false;
  String? _error;

  String _tgStep = 'phone'; // phone | code | password

  @override
  void initState() {
    super.initState();
    _tabCtrl = TabController(length: 3, vsync: this);
    _tabCtrl.addListener(() {
      if (mounted) setState(() => _error = null);
    });
    _urlCtrl.text = widget.api.serverUrl.isNotEmpty
        ? widget.api.serverUrl
        : 'http://192.168.1.10:4000';
    _tgApiIdCtrl.text = widget.api.standalone.apiId;
    _tgApiHashCtrl.text = widget.api.standalone.apiHash;
  }

  @override
  void dispose() {
    _tabCtrl.dispose();
    _urlCtrl.dispose();
    _pairCodeCtrl.dispose();
    _nameCtrl.dispose();
    _emailCtrl.dispose();
    _passCtrl.dispose();
    _tgApiIdCtrl.dispose();
    _tgApiHashCtrl.dispose();
    _tgPhoneCtrl.dispose();
    _tgOtpCtrl.dispose();
    _tg2faCtrl.dispose();
    super.dispose();
  }

  Future<void> _resumeStandalone() async {
    await widget.api.setMode(AppMode.standalone);
    if (!mounted) return;
    widget.onAuthenticated(widget.api.standalone.currentUser());
  }

  Future<void> _sendStandaloneCode() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.sendStandaloneCode(
        apiId: _tgApiIdCtrl.text,
        apiHash: _tgApiHashCtrl.text,
        phoneNumber: _tgPhoneCtrl.text,
      );
      if (!mounted) return;
      setState(() => _tgStep = 'code');
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verifyStandalone() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final res = await widget.api.verifyStandaloneLogin(
        phoneCode: _tgStep == 'code' ? _tgOtpCtrl.text : null,
        password: _tgStep == 'password' ? _tg2faCtrl.text : null,
      );
      if (!mounted) return;
      if (res.needsPassword) {
        setState(() => _tgStep = 'password');
        return;
      }
      if (res.user != null) {
        widget.onAuthenticated(res.user!);
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _testServer() async {
    setState(() {
      _testingUrl = true;
      _urlStatus = null;
      _error = null;
    });
    try {
      final res = await widget.api.testHealth(_urlCtrl.text);
      await widget.api.setServerUrl(_urlCtrl.text);
      if (!mounted) return;
      setState(() {
        _urlOk = res['ok'] == true;
        _urlStatus = 'Connected (${res['dbDialect'] ?? 'ok'})';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _urlOk = false;
        _urlStatus = 'Cannot reach server: $e';
      });
    } finally {
      if (mounted) setState(() => _testingUrl = false);
    }
  }

  Future<void> _submitPairCode() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.setServerUrl(_urlCtrl.text);
      final user = await widget.api.pairLogin(_pairCodeCtrl.text);
      if (!mounted) return;
      widget.onAuthenticated(user);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitEmailAuth() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.setServerUrl(_urlCtrl.text);
      final user = _isRegister
          ? await widget.api.register(_nameCtrl.text, _emailCtrl.text, _passCtrl.text)
          : await widget.api.login(_emailCtrl.text, _passCtrl.text);
      if (!mounted) return;
      widget.onAuthenticated(user);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final showServerUrl = _tabCtrl.index != 0;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Card(
                elevation: 0,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                  side: BorderSide(color: cs.outlineVariant),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(22),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              gradient: const LinearGradient(
                                colors: [Color(0xFF1A73E8), Color(0xFF34A853)],
                              ),
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: const Icon(Icons.cloud_done_rounded, color: Colors.white),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'OmniDrive Pool',
                                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                                        fontWeight: FontWeight.w700,
                                      ),
                                ),
                                Text(
                                  'Standalone Telegram + PC & Cloud Sync',
                                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                                        color: cs.onSurfaceVariant,
                                      ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      TabBar(
                        controller: _tabCtrl,
                        tabs: const [
                          Tab(text: 'Standalone'),
                          Tab(text: 'PC Wi-Fi'),
                          Tab(text: 'Cloud'),
                        ],
                      ),
                      const SizedBox(height: 14),
                      if (showServerUrl) ...[
                        TextField(
                          controller: _urlCtrl,
                          keyboardType: TextInputType.url,
                          decoration: InputDecoration(
                            labelText: 'Server URL (PC Wi-Fi or Cloud)',
                            hintText: 'http://192.168.1.5:4000 or https://...onrender.com',
                            border: const OutlineInputBorder(),
                            suffixIcon: IconButton(
                              onPressed: _testingUrl ? null : _testServer,
                              tooltip: 'Test connection',
                              icon: _testingUrl
                                  ? const SizedBox(
                                      width: 18,
                                      height: 18,
                                      child: CircularProgressIndicator(strokeWidth: 2),
                                    )
                                  : const Icon(Icons.wifi_tethering_rounded),
                            ),
                          ),
                        ),
                        if (_urlStatus != null) ...[
                          const SizedBox(height: 6),
                          Text(
                            _urlStatus!,
                            style: TextStyle(
                              fontSize: 12,
                              color: _urlOk ? Colors.green.shade700 : cs.error,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                        const SizedBox(height: 14),
                      ],
                      if (_tabCtrl.index == 0) _buildStandaloneTab(cs),
                      if (_tabCtrl.index == 1) _buildPcPairTab(cs),
                      if (_tabCtrl.index == 2) _buildCloudTab(),
                      if (_error != null) ...[
                        const SizedBox(height: 10),
                        Container(
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: cs.errorContainer,
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            _error!,
                            style: TextStyle(color: cs.onErrorContainer, fontSize: 12.5),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildStandaloneTab(ColorScheme cs) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: cs.primaryContainer.withValues(alpha: 0.45),
            borderRadius: BorderRadius.circular(10),
          ),
          child: const Text(
            'Phone par bina PC ya server ke direct chalta hai aur Telegram ke UniDrive channels se Desktop ke saath auto-sync rehta hai.',
            style: TextStyle(fontSize: 12),
          ),
        ),
        if (widget.api.standalone.isAuthorized) ...[
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: _busy ? null : _resumeStandalone,
            icon: const Icon(Icons.bolt_rounded),
            label: Text('Open ${widget.api.standalone.handle} (Saved Session)'),
          ),
          const Divider(height: 22),
        ] else
          const SizedBox(height: 12),
        if (_tgStep == 'phone') ...[
          TextField(
            controller: _tgApiIdCtrl,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(
              labelText: 'Telegram api_id (from my.telegram.org)',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _tgApiHashCtrl,
            decoration: const InputDecoration(
              labelText: 'Telegram api_hash',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _tgPhoneCtrl,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(
              labelText: 'Phone Number (with country code)',
              hintText: '+919876543210',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: _busy ? null : _sendStandaloneCode,
            icon: const Icon(Icons.send_rounded),
            label: Text(_busy ? 'Sending OTP...' : 'Send OTP & Connect Standalone'),
          ),
        ] else if (_tgStep == 'code') ...[
          TextField(
            controller: _tgOtpCtrl,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(
              labelText: 'Telegram Login OTP Code',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              TextButton(
                onPressed: _busy ? null : () => setState(() => _tgStep = 'phone'),
                child: const Text('Back'),
              ),
              const Spacer(),
              FilledButton(
                onPressed: _busy ? null : _verifyStandalone,
                child: Text(_busy ? 'Verifying...' : 'Verify & Open Pool'),
              ),
            ],
          ),
        ] else ...[
          TextField(
            controller: _tg2faCtrl,
            obscureText: true,
            decoration: const InputDecoration(
              labelText: 'Telegram 2-Step Verification Password',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _busy ? null : _verifyStandalone,
            child: Text(_busy ? 'Signing in...' : 'Unlock & Open Pool'),
          ),
        ],
      ],
    );
  }

  Widget _buildPcPairTab(ColorScheme cs) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Open UniDrive Desktop -> OAuth Setup -> Generate 6-Digit Phone Pairing Code.',
          style: Theme.of(context).textTheme.bodySmall?.copyWith(color: cs.onSurfaceVariant),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _pairCodeCtrl,
          keyboardType: TextInputType.number,
          maxLength: 6,
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700, letterSpacing: 6),
          decoration: const InputDecoration(
            labelText: '6-Digit Pairing Code',
            counterText: '',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 12),
        FilledButton.icon(
          onPressed: _busy ? null : _submitPairCode,
          icon: const Icon(Icons.link_rounded),
          label: Text(_busy ? 'Connecting...' : 'Connect Phone to PC'),
        ),
      ],
    );
  }

  Widget _buildCloudTab() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_isRegister) ...[
          TextField(
            controller: _nameCtrl,
            decoration: const InputDecoration(
              labelText: 'Your Name',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 10),
        ],
        TextField(
          controller: _emailCtrl,
          keyboardType: TextInputType.emailAddress,
          decoration: const InputDecoration(
            labelText: 'Email',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _passCtrl,
          obscureText: true,
          decoration: const InputDecoration(
            labelText: 'Password',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 10),
        FilledButton(
          onPressed: _busy ? null : _submitEmailAuth,
          child: Text(_busy ? 'Please wait...' : (_isRegister ? 'Create Account' : 'Sign In')),
        ),
        TextButton(
          onPressed: () => setState(() => _isRegister = !_isRegister),
          child: Text(
            _isRegister
                ? 'Already have an account? Sign In'
                : 'First time on cloud server? Create Account',
          ),
        ),
      ],
    );
  }
}
