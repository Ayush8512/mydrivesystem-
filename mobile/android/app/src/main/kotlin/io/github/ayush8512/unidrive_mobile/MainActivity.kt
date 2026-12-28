package io.github.ayush8512.unidrive_mobile

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.max

class MainActivity : FlutterActivity() {
    private val thumbExecutor = Executors.newFixedThreadPool(2)
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "unidrive/media_thumbs")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "videoThumb" -> {
                        val path = call.argument<String>("path")
                        val maxWidth = call.argument<Int>("maxWidth") ?: 400
                        if (path.isNullOrEmpty()) {
                            result.success(null)
                            return@setMethodCallHandler
                        }
                        thumbExecutor.execute {
                            val bytes = extractVideoThumb(path, maxWidth)
                            mainHandler.post { result.success(bytes) }
                        }
                    }
                    "imageThumb" -> {
                        val path = call.argument<String>("path")
                        val maxWidth = call.argument<Int>("maxWidth") ?: 400
                        if (path.isNullOrEmpty()) {
                            result.success(null)
                            return@setMethodCallHandler
                        }
                        thumbExecutor.execute {
                            val bytes = extractImageThumbFromPath(path, maxWidth)
                            mainHandler.post { result.success(bytes) }
                        }
                    }
                    "imageThumbBytes" -> {
                        val raw = call.argument<ByteArray>("bytes")
                        val maxWidth = call.argument<Int>("maxWidth") ?: 400
                        if (raw == null || raw.isEmpty()) {
                            result.success(null)
                            return@setMethodCallHandler
                        }
                        thumbExecutor.execute {
                            val bytes = extractImageThumbFromBytes(raw, maxWidth)
                            mainHandler.post { result.success(bytes) }
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }

    override fun onDestroy() {
        thumbExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun extractVideoThumb(path: String, maxWidth: Int): ByteArray? {
        val retriever = MediaMetadataRetriever()
        var bmp: Bitmap? = null
        return try {
            retriever.setDataSource(path)
            bmp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                retriever.getScaledFrameAtTime(
                    1_000_000L,
                    MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                    maxWidth,
                    maxWidth
                ) ?: retriever.getScaledFrameAtTime(
                    0L,
                    MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                    maxWidth,
                    maxWidth
                )
            } else {
                retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    ?: retriever.getFrameAtTime(0L)
            }
            if (bmp == null) null else encodeScaledJpeg(bmp, maxWidth, 0)
        } catch (_: Throwable) {
            null
        } finally {
            try {
                bmp?.recycle()
            } catch (_: Throwable) {}
            try {
                retriever.release()
            } catch (_: Throwable) {}
        }
    }

    private fun extractImageThumbFromPath(path: String, maxWidth: Int): ByteArray? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(path, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            val opts = BitmapFactory.Options().apply {
                inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, maxWidth)
            }
            val decoded = BitmapFactory.decodeFile(path, opts) ?: return null
            val rotation = try {
                exifRotation(ExifInterface(path))
            } catch (_: Throwable) {
                0
            }
            try {
                encodeScaledJpeg(decoded, maxWidth, rotation)
            } finally {
                if (!decoded.isRecycled) decoded.recycle()
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun extractImageThumbFromBytes(raw: ByteArray, maxWidth: Int): ByteArray? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            val opts = BitmapFactory.Options().apply {
                inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, maxWidth)
            }
            val decoded = BitmapFactory.decodeByteArray(raw, 0, raw.size, opts) ?: return null
            val rotation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    ByteArrayInputStream(raw).use { exifRotation(ExifInterface(it)) }
                } catch (_: Throwable) {
                    0
                }
            } else {
                0
            }
            try {
                encodeScaledJpeg(decoded, maxWidth, rotation)
            } finally {
                if (!decoded.isRecycled) decoded.recycle()
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun computeInSampleSize(width: Int, height: Int, maxDim: Int): Int {
        var sample = 1
        val longest = max(width, height)
        while (longest / (sample * 2) >= maxDim) {
            sample *= 2
        }
        return sample
    }

    private fun exifRotation(exif: ExifInterface): Int {
        return when (exif.getAttributeInt(
            ExifInterface.TAG_ORIENTATION,
            ExifInterface.ORIENTATION_NORMAL
        )) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90
            ExifInterface.ORIENTATION_ROTATE_180 -> 180
            ExifInterface.ORIENTATION_ROTATE_270 -> 270
            else -> 0
        }
    }

    private fun encodeScaledJpeg(src: Bitmap, maxWidth: Int, rotationDeg: Int): ByteArray? {
        var current = src
        var allocated = false
        try {
            val maxDim = max(current.width, current.height)
            val scale = if (maxDim > maxWidth) maxWidth.toFloat() / maxDim.toFloat() else 1f
            if (scale < 1f || rotationDeg != 0) {
                val matrix = Matrix().apply {
                    if (scale < 1f) postScale(scale, scale)
                    if (rotationDeg != 0) postRotate(rotationDeg.toFloat())
                }
                val transformed = Bitmap.createBitmap(
                    current,
                    0,
                    0,
                    current.width,
                    current.height,
                    matrix,
                    true
                )
                if (transformed !== current) {
                    current = transformed
                    allocated = true
                }
            }
            val out = ByteArrayOutputStream()
            val ok = current.compress(Bitmap.CompressFormat.JPEG, 80, out)
            return if (ok) out.toByteArray() else null
        } finally {
            if (allocated && !current.isRecycled) {
                current.recycle()
            }
        }
    }
}
