import 'package:flutter/services.dart';

/// Native Android thumbnail extractor and compressor (`unidrive/media_thumbs`).
/// Returns `null` gracefully in unit tests or unsupported platforms.
class MediaThumb {
  static const MethodChannel _channel = MethodChannel('unidrive/media_thumbs');

  static Future<Uint8List?> videoThumb(String path, {int maxWidth = 400}) async {
    try {
      return await _channel.invokeMethod<Uint8List>('videoThumb', {
        'path': path,
        'maxWidth': maxWidth,
      });
    } catch (_) {
      return null;
    }
  }

  static Future<Uint8List?> imageThumb(String path, {int maxWidth = 400}) async {
    try {
      return await _channel.invokeMethod<Uint8List>('imageThumb', {
        'path': path,
        'maxWidth': maxWidth,
      });
    } catch (_) {
      return null;
    }
  }

  static Future<Uint8List?> imageThumbBytes(Uint8List bytes, {int maxWidth = 400}) async {
    try {
      return await _channel.invokeMethod<Uint8List>('imageThumbBytes', {
        'bytes': bytes,
        'maxWidth': maxWidth,
      });
    } catch (_) {
      return null;
    }
  }
}
