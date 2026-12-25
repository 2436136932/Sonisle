package com.rcmiku.ncmapi.utils

import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 轻量诊断日志。
 *
 * 必须落盘：闪退时进程直接终止，内存里的日志会全部丢失。
 * 每次启动轮转文件，否则导出时读到的永远是历史上最早的内容。
 */
object DebugLog {
    private const val MAX_ENTRIES = 2000
    private const val MAX_FILE_BYTES = 512 * 1024L
    private const val FILE_NAME = "sonisle-log.txt"
    private const val PREV_NAME = "sonisle-log-prev.txt"
    private val format = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)
    private val entries = ArrayDeque<String>()

    @Volatile
    private var logFile: File? = null

    /**
     * 由 Application 在启动时调用。
     *
     * 启动即清空本次日志文件，保证「复制诊断日志」拿到的是**这一次运行**的内容，
     * 而不是几天前残留的记录。
     */
    fun init(dir: File) {
        runCatching {
            if (!dir.exists()) dir.mkdirs()
            val current = File(dir, FILE_NAME)
            // 保留上一次运行的日志作为参考，但不再无限增长。
            if (current.exists() && current.length() > 0) {
                val prev = File(dir, PREV_NAME)
                runCatching {
                    if (prev.exists()) prev.delete()
                    current.renameTo(prev)
                }
            }
            logFile = File(dir, FILE_NAME)
        }
    }

    @Synchronized
    fun append(message: String) {
        val line = "${format.format(Date())} $message"
        if (entries.size >= MAX_ENTRIES) entries.removeFirst()
        entries.addLast(line)
        runCatching {
            val file = logFile ?: return@runCatching
            // 超过上限时截断，避免长期运行把文件撑大。
            if (file.exists() && file.length() > MAX_FILE_BYTES) {
                val keep = file.readLines().takeLast(MAX_ENTRIES / 2)
                file.writeText(keep.joinToString("\n") + "\n")
            }
            file.appendText(line + "\n")
        }
    }

    @Synchronized
    fun export(): String {
        val parent = logFile?.parentFile
        val current = runCatching {
            logFile?.takeIf { it.exists() && it.length() > 0 }?.readText()
        }.getOrNull()?.takeIf { it.isNotBlank() }
        // 闪退后进程被杀，下次启动时 init() 会把带崩溃堆栈的日志轮转为
        // sonisle-log-prev.txt。只导出本次日志的话，用户复制到的永远只有
        // 重启后的新日志，正好把最需要的崩溃堆栈漏掉。
        val previous = runCatching {
            parent?.let { File(it, PREV_NAME) }
                ?.takeIf { it.exists() && it.length() > 0 }
                ?.readText()
        }.getOrNull()?.takeIf { it.isNotBlank() }
        if (current == null && previous == null) return entries.joinToString("\n")
        return buildString {
            if (previous != null) {
                append("=== 上次运行日志（闪退堆栈在这里） ===\n")
                // 崩溃堆栈在文件末尾；限制长度，避免大日志塞满剪贴板。
                append(previous.takeLast(96 * 1024))
                if (!previous.endsWith("\n")) append('\n')
                append("\n=== 本次运行日志 ===\n")
            }
            append(current ?: entries.joinToString("\n"))
        }
    }

    /** 清空日志。 */
    @Synchronized
    fun clear() {
        entries.clear()
        runCatching {
            logFile?.takeIf { it.exists() }?.delete()
        }
    }
}
