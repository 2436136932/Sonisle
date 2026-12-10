package com.rcmiku.ncmapi.utils

import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 轻量诊断日志。
 *
 * 必须落盘：闪退时进程直接终止，内存里的日志会全部丢失，
 * 之前几轮就是因为这个拿不到崩溃堆栈。
 */
object DebugLog {
    private const val MAX_ENTRIES = 2000
    private const val FILE_NAME = "sonisle-log.txt"
    private val format = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)
    private val entries = ArrayDeque<String>()

    @Volatile
    private var logFile: File? = null

    /** 由 Application 在启动时调用，指定落盘位置。 */
    fun init(dir: File) {
        runCatching {
            if (!dir.exists()) dir.mkdirs()
            logFile = File(dir, FILE_NAME)
        }
    }

    @Synchronized
    fun append(message: String) {
        val line = "${format.format(Date())} $message"
        if (entries.size >= MAX_ENTRIES) entries.removeFirst()
        entries.addLast(line)
        // 每次写入都立即落盘，崩溃前的最后几行才不会丢。
        runCatching {
            logFile?.appendText(line + "\n")
        }
    }

    @Synchronized
    fun export(): String {
        val fromFile = runCatching { logFile?.takeIf { it.exists() }?.readText() }.getOrNull()
        return if (!fromFile.isNullOrBlank()) fromFile else entries.joinToString("\n")
    }

    /** 清空日志，避免长期累积。 */
    @Synchronized
    fun clear() {
        entries.clear()
        runCatching { logFile?.takeIf { it.exists() }?.delete() }
    }
}
