package com.clipster.mobile

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.File

private val Bg = Color(0xFF0B0D12)
private val Panel = Color(0xFF151923)
private val Accent = Color(0xFF8B5CF6)
private val Muted = Color(0xFF9AA3B2)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { ClipsterApp(this) }
    }
}

@Composable
private fun ClipsterApp(activity: ComponentActivity) {
    var selectedUri by remember { mutableStateOf<Uri?>(null) }
    var fileName by remember { mutableStateOf<String?>(null) }
    var clipCount by remember { mutableFloatStateOf(5f) }
    var status by remember { mutableStateOf("Готов к локальной обработке") }
    var processing by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf(false) }
    var clips by remember { mutableStateOf<List<File>>(emptyList()) }
    val processor = remember { LocalVideoProcessor(activity) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            try {
                activity.contentResolver.takePersistableUriPermission(
                    uri, Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
            } catch (_: Exception) { }
            selectedUri = uri
            fileName = uri.lastPathSegment?.substringAfterLast('/') ?: "Видео выбрано"
            clips = emptyList()
            status = "Видео выбрано. Можно запускать анализ."
        }
    }

    MaterialTheme(colorScheme = darkColorScheme(primary = Accent, background = Bg, surface = Panel)) {
        Column(
            Modifier.fillMaxSize().background(Bg).verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 18.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.ContentCut, null, tint = Accent, modifier = Modifier.size(34.dp))
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text("CLIPSTER AI", fontSize = 21.sp, fontWeight = FontWeight.ExtraBold, color = Color.White)
                    Text("локальная нарезка · без облака", fontSize = 12.sp, color = Muted)
                }
                IconButton(onClick = { info = true }) {
                    Icon(Icons.Default.Info, "Информация", tint = Muted)
                }
            }
            Spacer(Modifier.height(28.dp))
            Text("Твои лучшие моменты.\\nПрямо на телефоне.", fontSize = 29.sp, lineHeight = 35.sp,
                fontWeight = FontWeight.Bold, color = Color.White)
            Spacer(Modifier.height(8.dp))
            Text("Видео не загружается на сервер. Анализ и экспорт выполняются на Galaxy.",
                color = Muted, fontSize = 14.sp)
            Spacer(Modifier.height(24.dp))
            Text("ВИДЕОФАЙЛ", color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            CardBlock {
                OutlinedButton(
                    onClick = { picker.launch(arrayOf("video/*")) },
                    modifier = Modifier.fillMaxWidth().height(54.dp),
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Icon(Icons.Default.VideoFile, null)
                    Spacer(Modifier.width(8.dp))
                    Text(fileName ?: "Выбрать видео на телефоне", maxLines = 1)
                }
                Spacer(Modifier.height(8.dp))
                Text("Поддерживаются локальные видео, доступные Android.",
                    color = Muted, fontSize = 12.sp)
            }
            Spacer(Modifier.height(20.dp))
            Text("НАСТРОЙКИ", color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            CardBlock {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Количество клипов", color = Color.White, fontWeight = FontWeight.SemiBold)
                        Text("От 1 до 15 фрагментов", color = Muted, fontSize = 12.sp)
                    }
                    Text(clipCount.toInt().toString(), color = Accent, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                }
                Slider(value = clipCount, onValueChange = { clipCount = it }, valueRange = 1f..15f, steps = 13)
                HorizontalDivider(color = Color(0xFF303746))
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Phonelink, null, tint = Accent)
                    Spacer(Modifier.width(8.dp))
                    Column {
                        Text("Обработка на устройстве", color = Color.White, fontWeight = FontWeight.SemiBold)
                        Text("Без облака и отправки видео", color = Muted, fontSize = 12.sp)
                    }
                }
            }
            Spacer(Modifier.height(22.dp))
            Button(
                enabled = selectedUri != null && !processing,
                onClick = {
                    val uri = selectedUri ?: return@Button
                    processing = true
                    clips = emptyList()
                    status = "Запускаю локальный анализ…"
                    processor.analyzeAndExport(
                        uri = uri,
                        maxClips = clipCount.toInt(),
                        onStatus = { message -> activity.runOnUiThread { status = message } },
                        onFinished = { files ->
                            activity.runOnUiThread {
                                processing = false
                                clips = files
                                status = "Готово! Создано клипов: ${files.size}"
                            }
                        },
                        onError = { message ->
                            activity.runOnUiThread {
                                processing = false
                                status = "Ошибка: $message"
                            }
                        }
                    )
                },
                modifier = Modifier.fillMaxWidth().height(56.dp),
                shape = RoundedCornerShape(16.dp)
            ) {
                if (processing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        color = Color.White,
                        strokeWidth = 2.dp
                    )
                } else {
                    Icon(Icons.Default.AutoAwesome, null)
                }
                Spacer(Modifier.width(9.dp))
                Text(if (processing) "Обрабатываю…" else "Найти и сохранить клипы",
                    fontSize = 16.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(12.dp))
            CardBlock {
                Text(status, color = Color.White, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Первый локальный алгоритм ищет резкие изменения изображения и вырезает фрагменты вокруг них. Это ещё не распознавание речи и не анализ смеха.",
                    color = Muted, fontSize = 12.sp
                )
                if (clips.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    Text("ГОТОВЫЕ ФАЙЛЫ", color = Accent, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    clips.forEachIndexed { index, file ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(Icons.Default.Movie, null, tint = Muted)
                            Spacer(Modifier.width(8.dp))
                            Text("Клип ${index + 1}", color = Color.White, modifier = Modifier.weight(1f))
                            TextButton(onClick = {
                                val intent = Intent(Intent.ACTION_SEND).apply {
                                    type = "video/mp4"
                                    putExtra(Intent.EXTRA_STREAM, FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file))
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                                activity.startActivity(Intent.createChooser(intent, "Поделиться клипом"))
                            }) { Text("Поделиться") }
                        }
                    }
                    Text(
                        "Файлы сохранены в Android/data/com.clipster.mobile/files/Movies/CLIPSTER",
                        color = Muted, fontSize = 10.sp
                    )
                }
            }
            Spacer(Modifier.height(22.dp))
            Text("CLIPSTER AI · LOCAL 0.2.0", color = Color(0xFF626B7A), fontSize = 11.sp,
                modifier = Modifier.align(Alignment.CenterHorizontally))
        }
        if (info) AlertDialog(
            onDismissRequest = { info = false },
            title = { Text("CLIPSTER AI · Local") },
            text = {
                Text(
                    "Видео обрабатывается локально. Эта ранняя версия использует анализ визуальных изменений между кадрами и экспортирует выбранные отрезки. Автоматические субтитры, распознавание речи, смеха и чата пока не реализованы."
                )
            },
            confirmButton = { TextButton(onClick = { info = false }) { Text("Понятно") } }
        )
    }
}

@Composable
private fun CardBlock(content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = Panel)) {
        Column(Modifier.padding(16.dp), content = content)
    }
}

// Build trigger: Kotlin title string syntax fixed.
