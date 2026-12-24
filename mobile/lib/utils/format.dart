import 'dart:math' as math;

String formatBytes(num? bytes) {
  final value = (bytes ?? 0).toDouble();
  if (value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  final i = math.min(
    units.length - 1,
    (math.log(value) / math.log(1024)).floor(),
  );
  final scaled = value / math.pow(1024, i);
  return '${scaled >= 100 || i == 0 ? scaled.toStringAsFixed(0) : scaled.toStringAsFixed(2)} ${units[i]}';
}

String formatSpeed(num? bps) {
  final value = (bps ?? 0).toDouble();
  if (value <= 0) return '—';
  return '${formatBytes(value)}/s';
}

String formatDuration(num? seconds) {
  final s = (seconds ?? 0).round();
  if (s <= 0) return '—';
  if (s < 60) return '${s}s';
  final m = s ~/ 60;
  final remS = s % 60;
  if (m < 60) return remS > 0 ? '${m}m ${remS}s' : '${m}m';
  final h = m ~/ 60;
  final remM = m % 60;
  return remM > 0 ? '${h}h ${remM}m' : '${h}h';
}

String formatDate(String? iso) {
  if (iso == null || iso.isEmpty) return '—';
  final dt = DateTime.tryParse(iso)?.toLocal();
  if (dt == null) return '—';
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  return '${months[dt.month - 1]} ${dt.day}, ${dt.year}';
}

String previewKind(String mimeType, String name) {
  final lower = name.toLowerCase();
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType == 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
}
