package com.rcmiku.ncmapi

import com.rcmiku.ncmapi.utils.DebugLog
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class DebugLogExportTest {

    @Test
    fun exportKeepsPreviousRunCrashStackAfterRestart() {
        val dir = Files.createTempDirectory("sonisle-debuglog-test").toFile()
        try {
            DebugLog.init(dir)
            DebugLog.append("first run: about to crash")
            DebugLog.append("CRASH thread=main\njava.lang.IllegalStateException: boom")

            // 模拟闪退后重启：init() 把上一次日志轮转为 prev。
            DebugLog.init(dir)
            DebugLog.append("second run: app started")

            val exported = DebugLog.export()
            assertTrue(exported.contains("first run: about to crash"))
            assertTrue(exported.contains("java.lang.IllegalStateException: boom"))
            assertTrue(exported.contains("second run: app started"))
        } finally {
            dir.deleteRecursively()
        }
    }
}
