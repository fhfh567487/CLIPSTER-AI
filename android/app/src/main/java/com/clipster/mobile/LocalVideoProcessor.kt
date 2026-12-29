package com.clipster.mobile

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Environment
import androidx.media3.common.MediaItem
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.abs

/**
 * Fully on-device first-pass clipper.
 * It scores visual changes between sampled frames, then exports selected ranges locally.
 * No video bytes are uploaded or sent to a server.
 */
class LocalVideoProcessor(private val context: Context) {
    private val worker = Executors.newSingleThreadExecutor()

    data class ClipRange(val startMs: Long, val endMs: Long, val score: Double)

    fun analyzeAndExport(
        uri: Uri,
        maxClips: Int,
        onStatus: (String) -> Unit,
        onFinished: (List<File>) -> Unit,
        onError: (String) -> Unit
    ) {
        worker.execute {
            val retriever = MediaMetadataRetriever()
            try {
                onStatus("Изучаю видео на телефоне…")
                retriever.setDataSource(context, uri)
                val durationMs = retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_DURATION
                )?.toLongOrNull() ?: error("Не удалось определить длительность видео")
                require(durationMs >= 8_000L) { "Видео слишком короткое: нужно хотя бы 8 секунд" }

                val stepMs = 2_000L
                val samples = mutableListOf<Pair<Long, DoubleArray>>()
                var t = 0L
                while (t < durationMs) {
                    val bitmap = retriever.getFrameAtTime(
                        t * 1_000L,
                        MediaMetadataRetriever.OPTION_CLOSEST_SYNC
                    )
                    if (bitmap != null) {
                        val pixels = DoubleArray(48)
                        val w = bitmap.width.coerceAtLeast(1)
                        val h = bitmap.height.coerceAtLeast(1)
                        var index = 0
                        for (gy in 0 until 6) {
                            for (gx in 0 until 8) {
                                val x = (gx * w / 8 + w / 16).coerceIn(0, w - 1)
                                val y = (gy * h / 6 + h / 12).coerceIn(0, h - 1)
                                val c = bitmap.getPixel(x, y)
                                val r = (c shr 16 and 0xff).toDouble()
                                val g = (c shr 8 and 0xff).toDouble()
                                val b = (c and 0xff).toDouble()
                                pixels[index++] = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                            }
                        }
                        samples += t to pixels
                        bitmap.recycle()
                    }
                    t += stepMs
                }
                require(samples.size >= 3) { "Не получилось прочитать кадры видео" }

                val candidates = mutableListOf<ClipRange>()
                for (i in 1 until samples.size) {
                    val previous = samples[i - 1].second
                    val current = samples[i].second
                    var difference = 0.0
                    for (j in current.indices) difference += abs(current[j] - previous[j])
                    val score = difference / current.size
                    val center = samples[i].first
                    val start = (center - 8_000L).coerceAtLeast(0L)
                    val end = (center + 8_000L).coerceAtMost(durationMs)
                    if (end - start >= 6_000L) candidates += ClipRange(start, end, score)
                }

                val selected = mutableListOf<ClipRange>()
                for (candidate in candidates.sortedByDescending { it.score }) {
                    if (selected.size >= maxClips.coerceIn(1, 15)) break
                    if (selected.none { abs(it.startMs - candidate.startMs) < 12_000L }) {
                        selected += candidate
                    }
                }
                require(selected.isNotEmpty()) { "Не удалось найти фрагменты для нарезки" }

                val outputDir = File(
                    context.getExternalFilesDir(Environment.DIRECTORY_MOVIES),
                    "CLIPSTER"
                ).apply { mkdirs() }

                val exported = mutableListOf<File>()
                exportNext(uri, selected.sortedBy { it.startMs }, 0, outputDir, exported,
                    onStatus, onFinished, onError)
            } catch (e: Exception) {
                onError(e.message ?: "Ошибка локального анализа")
            } finally {
                retriever.release()
            }
        }
    }

    private fun exportNext(
        uri: Uri,
        ranges: List<ClipRange>,
        index: Int,
        outputDir: File,
        exported: MutableList<File>,
        onStatus: (String) -> Unit,
        onFinished: (List<File>) -> Unit,
        onError: (String) -> Unit
    ) {
        if (index >= ranges.size) {
            onFinished(exported)
            return
        }
        val range = ranges[index]
        val output = File(outputDir, "clip_${System.currentTimeMillis()}_${index + 1}.mp4")
        onStatus("Сохраняю клип ${index + 1} из ${ranges.size}…")
        val clippedItem = MediaItem.Builder()
            .setUri(uri)
            .setClippingConfiguration(
                MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(range.startMs)
                    .setEndPositionMs(range.endMs)
                    .build()
            )
            .build()
        val edited = EditedMediaItem.Builder(clippedItem).build()
        val transformer = Transformer.Builder(context).addListener(
            object : Transformer.Listener {
                override fun onCompleted(composition: androidx.media3.transformer.Composition, exportResult: ExportResult) {
                    exported += output
                    exportNext(uri, ranges, index + 1, outputDir, exported, onStatus, onFinished, onError)
                }

                override fun onError(
                    composition: androidx.media3.transformer.Composition,
                    exportResult: ExportResult,
                    exportException: ExportException
                ) {
                    output.delete()
                    onError("Не удалось сохранить клип: ${exportException.message ?: "ошибка кодека"}")
                }
            }
        ).build()
        try {
            transformer.start(edited, output.absolutePath)
        } catch (e: Exception) {
            output.delete()
            onError(e.message ?: "Ошибка экспорта клипа")
        }
    }
}
