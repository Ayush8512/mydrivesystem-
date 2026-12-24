import 'package:flutter/material.dart';

import 'models/models.dart';
import 'screens/connect_screen.dart';
import 'screens/home_shell.dart';
import 'services/api_client.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const OmniDriveApp());
}

class OmniDriveApp extends StatefulWidget {
  const OmniDriveApp({super.key});

  @override
  State<OmniDriveApp> createState() => _OmniDriveAppState();
}

class _OmniDriveAppState extends State<OmniDriveApp> {
  final UniDriveApi _api = UniDriveApi();
  bool _loading = true;
  AuthUser? _user;

  @override
  void initState() {
    super.initState();
    _bootstrap();
  }

  Future<void> _bootstrap() async {
    await _api.init();
    AuthUser? user;
    if (_api.isStandalone && _api.standalone.isAuthorized) {
      user = _api.standalone.currentUser();
    } else if (_api.hasServer && _api.hasToken) {
      try {
        user = await _api.getMe();
      } catch (_) {}
    }
    if (!mounted) return;
    setState(() {
      _user = user;
      _loading = false;
    });
  }

  Future<void> _switchServer() async {
    if (!mounted) return;
    setState(() => _user = null);
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'OmniDrive Pool',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF1A73E8),
          surface: const Color(0xFFF8FAFC),
        ),
        scaffoldBackgroundColor: const Color(0xFFF5F7FB),
      ),
      home: _loading
          ? const Scaffold(
              body: Center(child: CircularProgressIndicator()),
            )
          : (_user == null
              ? ConnectScreen(
                  api: _api,
                  onAuthenticated: (u) => setState(() => _user = u),
                )
              : HomeShell(
                  api: _api,
                  user: _user!,
                  onSwitchServer: _switchServer,
                )),
    );
  }
}
