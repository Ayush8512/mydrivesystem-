import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:unidrive_mobile/models/models.dart';
import 'package:unidrive_mobile/screens/connect_screen.dart';
import 'package:unidrive_mobile/services/api_client.dart';
import 'package:unidrive_mobile/services/standalone_telegram.dart';
import 'package:unidrive_mobile/utils/format.dart';

void main() {
  test('formatBytes and formatDuration format storage metrics accurately', () {
    expect(formatBytes(0), '0 B');
    expect(formatBytes(1024 * 1024), '1.00 MB');
    expect(formatBytes(5 * 1024 * 1024 * 1024), '5.00 GB');
    expect(formatDuration(45), '45s');
    expect(formatDuration(135), '2m 15s');
  });

  test('Telegram caption formatter and parser match Desktop tags', () {
    final cap = formatTelegramCaption('DSP U-2 L-1.mp4', '5th semester/Video lecture');
    expect(cap, '[UniDrive|folder:5th semester/Video lecture] DSP U-2 L-1.mp4');
    final parsed = parseTelegramCaption(cap, 'fallback.mp4');
    expect(parsed.folderPath, '5th semester/Video lecture');
    expect(parsed.fileName, 'DSP U-2 L-1.mp4');
  });

  test('QueueSummary parses pausedCount and isPaused', () {
    final summary = QueueSummary.fromJson({
      'totalCount': 480,
      'doneCount': 365,
      'uploadingCount': 0,
      'pausedCount': 115,
      'queuedCount': 0,
      'failedCount': 0,
      'remainingCount': 115,
      'isPaused': true,
      'totalBytes': 1000,
      'uploadedBytes': 500,
      'remainingBytes': 500,
      'overallPct': 50,
      'speedBps': 0,
      'etaSec': 0,
      'rateLimitWaitSec': 0,
    });
    expect(summary.pausedCount, 115);
    expect(summary.isPaused, true);
  });

  testWidgets('ConnectScreen renders Standalone, PC Wi-Fi, and Cloud tabs', (tester) async {
    final api = UniDriveApi();
    await tester.pumpWidget(
      MaterialApp(
        home: ConnectScreen(
          api: api,
          onAuthenticated: (_) {},
        ),
      ),
    );
    expect(find.text('OmniDrive Pool'), findsOneWidget);
    expect(find.text('Standalone'), findsOneWidget);
    expect(find.text('PC Wi-Fi'), findsOneWidget);
    expect(find.text('Cloud'), findsOneWidget);
    expect(find.text('Send OTP & Connect Standalone'), findsOneWidget);
  });
}
