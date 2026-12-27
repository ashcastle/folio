package com.estimate.editor

import java.io.FileNotFoundException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OfficerMobilePluginTest {
    @Test fun providerDetailsNeverReachTheUi() {
        val messages = listOf("문서를 읽지 못했습니다.", "저장하지 못했습니다.", "인쇄 창을 열지 못했습니다.")
        val external = listOf(
            FileNotFoundException("content://example.invalid/private/test.md"),
            SecurityException("Permission denied /private/example.pdf"),
            IllegalArgumentException("Provider 66 synthetic failure"),
            IllegalArgumentException("32 MB 이하의 문서만 지원합니다.")
        )
        for (fallback in messages) {
            for (error in external) assertEquals(fallback, error.documentNotice(fallback))
        }
    }

    @Test fun appValidationKeepsSpecificHelp() {
        for (notice in listOf("32 MB 이하의 문서만 지원합니다.", "파일 확장자를 바꾸지 말고 저장해 주세요.",
                "공유한 파일은 Folio에서 열 수 있는 문서 형식이 아닙니다.")) {
            val issue = DocumentFailure(notice)
            issue.addSuppressed(SecurityException("content://example.invalid/private"))
            assertEquals(notice, issue.documentNotice("저장하지 못했습니다."))
        }
    }

    @Test fun aQueuedShareWinsInEitherOrderWithoutMovingOtherFiles() {
        for (firstShared in listOf(true, false)) {
            val queue = IncomingDocuments<String>()
            queue.add("one", firstShared)
            queue.add("two", false)
            queue.add("one", !firstShared)
            queue.add("one", false)
            assertEquals(IncomingDocuments.Request("one", true), queue.take())
            assertEquals(IncomingDocuments.Request("two", false), queue.take())
            assertNull(queue.take())
        }
    }

    @Test fun separateViewSessionsRetainTheirOriginalMode() {
        val queue = IncomingDocuments<String>()
        queue.add("same", false)
        queue.add("same", false)
        val opened = queue.take()
        queue.add("same", true)
        assertEquals(IncomingDocuments.Request("same", true), queue.take())
        assertEquals(IncomingDocuments.Request("same", false), opened)
        queue.add("same", false)
        assertEquals(opened, queue.take())
        assertNull(queue.take())
    }

    @Test fun theQueueLimitStillAllowsDowngradingAWritableRequest() {
        val queue = IncomingDocuments<Int>()
        repeat(64) { assertTrue(queue.add(it, false)) }
        assertFalse(queue.add(64, true))
        assertTrue(queue.add(0, true))
        assertEquals(IncomingDocuments.Request(0, true), queue.take())
        assertTrue(queue.add(64, false))
        for (i in 1..64) assertEquals(IncomingDocuments.Request(i, false), queue.take())
        assertNull(queue.take())
    }
}
