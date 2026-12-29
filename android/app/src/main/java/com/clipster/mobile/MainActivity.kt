package com.clipster.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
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

private val Bg = Color(0xFF0B0D12)
private val Panel = Color(0xFF151923)
private val Accent = Color(0xFF8B5CF6)
private val Muted = Color(0xFF9AA3B2)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { ClipsterApp() }
    }
}

@Composable
private fun ClipsterApp() {
    var link by remember { mutableStateOf("") }
    var fileName by remember { mutableStateOf<String?>(null) }
    var clipCount by remember { mutableFloatStateOf(5f) }
    var subtitles by remember { mutableStateOf(true) }
    var status by remember { mutableStateOf("Готов к работе") }
    var info by remember { mutableStateOf(false) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) fileName = uri.lastPathSegment ?: "Видео выбрано"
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
                    Text("умная нарезка стримов", fontSize = 12.sp, color = Muted)
                }
                IconButton(onClick = { info = true }) { Icon(Icons.Default.Info, "Информация", tint = Muted) }
            }
            Spacer(Modifier.height(28.dp))
            Text("Преврати стрим\nв лучшие моменты", fontSize = 30.sp, lineHeight = 36.sp,
                fontWeight = FontWeight.Bold, color = Color.White)
            Spacer(Modifier.height(8.dp))
            Text("Добавь ссылку или выбери видео. Настрой нарезку и подготовь проект.",
                color = Muted, fontSize = 14.sp)
            Spacer(Modifier.height(24.dp))
            Text("ИСТОЧНИК ВИДЕО", color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            CardBlock {
                OutlinedTextField(
                    value = link, onValueChange = { link = it }, modifier = Modifier.fillMaxWidth(),
                    placeholder = { Text("Ссылка на стрим или запись") },
                    leadingIcon = { Icon(Icons.Default.Link, null) }, singleLine = true,
                    shape = RoundedCornerShape(14.dp)
                )
                Spacer(Modifier.height(10.dp))
                OutlinedButton(onClick = { picker.launch(arrayOf("video/*")) },
                    modifier = Modifier.fillMaxWidth().height(50.dp), shape = RoundedCornerShape(14.dp)) {
                    Icon(Icons.Default.VideoFile, null)
                    Spacer(Modifier.width(8.dp))
                    Text(fileName ?: "Выбрать видео на телефоне", maxLines = 1)
                }
            }
            Spacer(Modifier.height(20.dp))
            Text("НАСТРОЙКИ", color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            CardBlock {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Количество клипов", color = Color.White, fontWeight = FontWeight.SemiBold)
                        Text("От 1 до 15 лучших моментов", color = Muted, fontSize = 12.sp)
                    }
                    Text(clipCount.toInt().toString(), color = Accent, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                }
                Slider(value = clipCount, onValueChange = { clipCount = it }, valueRange = 1f..15f, steps = 13)
                HorizontalDivider(color = Color(0xFF303746))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Автоматические субтитры", color = Color.White, fontWeight = FontWeight.SemiBold)
                        Text("Для готовых клипов", color = Muted, fontSize = 12.sp)
                    }
                    Switch(checked = subtitles, onCheckedChange = { subtitles = it })
                }
                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.CloudQueue, null, tint = Accent)
                    Spacer(Modifier.width(8.dp))
                    Text("Обработка в облаке — телефон не нагружается",
                        color = Muted, fontSize = 12.sp)
                }
            }
            Spacer(Modifier.height(22.dp))
            Button(onClick = {
                status = if (link.isBlank() && fileName == null)
                    "Сначала добавь ссылку или выбери видео"
                else "Источник выбран. Облачный анализатор ещё не подключён."
            }, modifier = Modifier.fillMaxWidth().height(56.dp), shape = RoundedCornerShape(16.dp)) {
                Icon(Icons.Default.AutoAwesome, null)
                Spacer(Modifier.width(9.dp))
                Text("Найти лучшие моменты", fontSize = 16.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(12.dp))
            CardBlock {
                Text(status, color = Color.White, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text("Мобильная версия 0.1.0 · анализатор будет подключён отдельно",
                    color = Muted, fontSize = 12.sp)
            }
            Spacer(Modifier.height(22.dp))
            Text("CLIPSTER AI · MOBILE", color = Color(0xFF626B7A), fontSize = 11.sp,
                modifier = Modifier.align(Alignment.CenterHorizontally))
        }
        if (info) AlertDialog(
            onDismissRequest = { info = false },
            title = { Text("CLIPSTER AI") },
            text = { Text("Это первая Android-сборка интерфейса. Настоящий анализ видео, чата и реакции стримера, создание субтитров и экспорт клипов требуют облачного backend-сервера. Эта версия пока не отправляет видео и не выполняет анализ.") },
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
