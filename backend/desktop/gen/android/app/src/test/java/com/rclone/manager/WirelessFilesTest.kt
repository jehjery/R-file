package com.rclone.manager

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WirelessFilesTest {
  @get:Rule val temporary = TemporaryFolder()

  @Test fun listsOnlyVisibleDirectChildrenAndTracksChanges() {
    val root = temporary.root.canonicalFile
    val folder = File(root, "Download").apply { mkdir() }
    File(folder, "nested.txt").writeText("inside")
    File(root, ".rfile-trash").mkdir()
    File(root, ".rfile-test.part").writeText("pending")
    val file = File(root, "Tân a.txt").apply { writeText("a") }
    assertEquals(7L, sharedBytes(root))
    assertEquals(6L, sharedBytes(folder))
    assertTrue(runCatching { sharedBytes(file) }.isFailure)
    assertEquals(setOf(file, folder), sharedEntries(root).toSet())
    renameSharedFile(root, file, "done.txt")
    assertEquals(setOf("Download", "done.txt"), sharedEntries(root).map { it.name }.toSet())
    trashSharedFile(root, File(root, "done.txt"))
    assertEquals(listOf(folder), sharedEntries(root))
    assertEquals(6L, sharedBytes(root))
    assertTrue(runCatching { sharedEntries(file) }.isFailure)
  }

  @Test fun directPastePreservesSourcesAndRejectsConflictsAndRecursion() {
    val root = temporary.root.canonicalFile
    val src = File(root, "Pictures").apply { mkdir() }
    val child = File(src, "Tân.txt").apply { writeText("abc") }
    val dest = File(root, "Download").apply { mkdir() }
    pasteSharedFile(root, src, dest.name, false)
    assertEquals("abc", File(dest, "Pictures/Tân.txt").readText())
    assertTrue(child.exists())
    assertTrue(runCatching { pasteSharedFile(root, src, dest.name, true) }.isFailure)
    assertTrue(runCatching { pasteSharedFile(root, src, src.name, false) }.isFailure)
    assertTrue(runCatching { pasteSharedFile(root, child, "../outside", false) }.isFailure)
    pasteSharedFile(root, child, dest.name, true)
    assertFalse(child.exists())
    assertEquals("abc", File(dest, "Tân.txt").readText())
    assertFalse(dest.listFiles()!!.any { it.name.startsWith(".rfile-copy-") })
  }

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
