package com.rclone.manager

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WirelessFilesTest {
  @get:Rule val temporary = TemporaryFolder()

  @Test fun renameDoesNotOverwriteOrLeaveSharedFolder() {
    val root = temporary.root.canonicalFile
    val file = File(root, "a.txt").apply { writeText("a") }
    File(root, "b.txt").writeText("b")
    assertTrue(runCatching { renameSharedFile(root, file, "b.txt") }.isFailure)
    assertTrue(runCatching { renameSharedFile(root, file, "../outside") }.isFailure)
    renameSharedFile(root, file, "c.txt")
    assertFalse(file.exists())
    assertEquals("a", File(root, "c.txt").readText())
    assertEquals("b", File(root, "b.txt").readText())
  }

  @Test fun deleteMovesToRecoverableTrash() {
    val root = temporary.root.canonicalFile
    val file = File(root, "a.txt").apply { writeText("a") }
    trashSharedFile(root, file)
    assertFalse(file.exists())
    val trashed = File(root, ".rfile-trash").listFiles()
    assertEquals(1, trashed?.size)
    assertEquals("a", trashed?.first()?.readText())
  }
}
