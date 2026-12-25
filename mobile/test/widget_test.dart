import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mtflute/mtflute.dart' as tg;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:unidrive_mobile/models/models.dart';
import 'package:unidrive_mobile/screens/connect_screen.dart';
import 'package:unidrive_mobile/screens/home_shell.dart';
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

  test('mtflute decodes PollObj and WallPaperNoFile with id before flags on wire', () {
    // Wire layout for poll#966e2dbf id:long flags:# ...
    final pollWire = tg.TlEncoder();
    pollWire.writeCrc(0x966e2dbf);
    pollWire.writeInt64(5432109876543210); // id BEFORE flags
    pollWire.writeUint32(1 << 2); // multiple_choice (0x4)
    tg.TextWithEntitiesObj(text: 'Pick', entities: const []).encode(pollWire);
    pollWire.writeCrc(0x1cb5c415); // Vector<PollAnswer>
    pollWire.writeInt32(1);
    tg.PollAnswerObj(
      text: tg.TextWithEntitiesObj(text: 'A', entities: const []),
      option: Uint8List.fromList([0x30]),
    ).encode(pollWire);
    pollWire.writeInt64(999);

    final decodedPoll = tg.decodeObject(tg.TlDecoder(pollWire.toBytes()));
    expect(decodedPoll, isA<tg.PollObj>());
    final p = decodedPoll as tg.PollObj;
    expect(p.id, 5432109876543210);
    expect(p.multipleChoice, true);
    expect((p.question as tg.TextWithEntitiesObj).text, 'Pick');
    expect(p.answers.length, 1);
    expect(p.hash, 999);

    // Wire layout for wallPaperNoFile#e0804116 id:long flags:# ...
    final wpWire = tg.TlEncoder();
    wpWire.writeCrc(0xe0804116);
    wpWire.writeInt64(777); // id BEFORE flags
    wpWire.writeUint32(1 << 2); // settings flag (0x4)
    tg.WallPaperSettingsObj().encode(wpWire);

    final decodedWp = tg.decodeObject(tg.TlDecoder(wpWire.toBytes()));
    expect(decodedWp, isA<tg.WallPaperNoFile>());
    final wp = decodedWp as tg.WallPaperNoFile;
    expect(wp.id, 777);
    expect(wp.settings, isA<tg.WallPaperSettingsObj>());
  });

  test('formatPhotoSectionDate groups dates like Google Photos timeline', () {
    final ref = DateTime(2026, 12, 25, 14, 0);
    expect(formatPhotoSectionDate(DateTime(2026, 12, 25, 9, 0).toIso8601String(), now: ref), 'Today');
    expect(formatPhotoSectionDate(DateTime(2026, 12, 24, 20, 0).toIso8601String(), now: ref), 'Yesterday');
    expect(formatPhotoSectionDate(DateTime(2026, 12, 21, 12, 0).toIso8601String(), now: ref), 'This Week');
    expect(formatPhotoSectionDate(DateTime(2026, 11, 10, 12, 0).toIso8601String(), now: ref), 'November');
    expect(formatPhotoSectionDate(DateTime(2025, 8, 5, 12, 0).toIso8601String(), now: ref), 'August 2025');
    expect(previewKind('application/octet-stream', 'IMG_102.HEIC'), 'image');
    expect(previewKind('application/octet-stream', 'clip.MOV'), 'video');
  });

  testWidgets('HomeShell renders Photos timeline and handles Back navigation between tabs', (tester) async {
    SharedPreferences.setMockInitialValues({'unidrive_app_mode': 'standalone'});
    final api = UniDriveApi();
    await api.setMode(AppMode.standalone);
    final user = AuthUser(id: 'u1', email: '@Ayush8512 (Standalone)', name: 'Ayush', role: 'admin');

    await tester.pumpWidget(
      MaterialApp(
        home: HomeShell(
          api: api,
          user: user,
          onSwitchServer: () {},
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 150));

    expect(find.text('Photos'), findsWidgets);
    expect(find.text('Pool'), findsOneWidget);
    expect(find.text('Drives'), findsOneWidget);
    expect(find.text('Trash'), findsOneWidget);
    expect(find.text('Setup'), findsOneWidget);

    // Switch to Pool tab, then trigger Android back: should return to Photos instead of exiting.
    await tester.tap(find.text('Pool'));
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('My Pool'), findsWidgets);

    final dynamic widgetsBinding = tester.binding;
    await widgetsBinding.handlePopRoute();
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('All Media'), findsOneWidget);

    // Pressing back on root Photos shows double-tap exit prompt instead of exiting immediately.
    await widgetsBinding.handlePopRoute();
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('Press back again to exit OmniDrive'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });
}
