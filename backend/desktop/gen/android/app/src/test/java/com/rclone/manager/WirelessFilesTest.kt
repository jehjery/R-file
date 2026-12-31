package com.rclone.manager

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WirelessFilesTest {
  @get:Rule val temporary = TemporaryFolder()

  @Test fun previewReadsOnlyRequestedBytesAndDetectsModifiedFiles() {
    val file = temporary.newFile("Ảnh #1.bin")
    val data = ByteArray(200000) { it.toByte() }
    file.writeBytes(data)
    val size = file.length()
    val time = file.lastModified()
    assertArrayEquals(data.copyOfRange(0, 2), readSharedRange(file, 0, 2, size, time))
    assertArrayEquals(data.takeLast(4).toByteArray(), readSharedRange(file, size - 4, 4, size, time))
    // Existing desktop clients and full-file transfers keep the original chunk size and EOF.
    assertEquals(196608, readSharedRange(file, 0).size)
    assertArrayEquals(data.copyOfRange(196608, data.size), readSharedRange(file, 196608))
    assertTrue(readSharedRange(file, size).isEmpty())
    for (count in listOf(-1L, 0L, 196609L, Long.MAX_VALUE)) {
      assertThrows(IllegalArgumentException::class.java) { readSharedRange(file, 0, count, size, time) }
    }
    assertThrows(IllegalArgumentException::class.java) { readSharedRange(file, -1) }
    assertThrows(IllegalArgumentException::class.java) { readSharedRange(file, size - 1, 2, size, time) }
    assertThrows(IllegalArgumentException::class.java) { readSharedRange(file, 0, 1, size, time - 1) }
    assertThrows(IllegalArgumentException::class.java) { readSharedRange(temporary.root, 0) }
    file.writeText("replaced")
    assertThrows(IllegalArgumentException::class.java) { readSharedRange(file, 0, 1, size, time) }
  }

  @Test fun sharesObserversAndKeepsChangesUntilNextScan() {
    val watchers = mutableMapOf<File, (String?) -> Unit>()
    val changes = FolderChanges<File>({ file, callback ->
      assertNull(watchers.put(file, callback))
      file
    }, { watchers.remove(it) })
    val folder = temporary.root
    val child = File(folder, "Thử")
    var refreshed = 0
    changes.show(folder) { refreshed++ }
    changes.reset()
    assertFalse(changes.unchanged())
    changes.track(folder)
    changes.track(child)
    assertTrue(changes.unchanged())
    watchers.getValue(child)("Ảnh.txt")
    watchers.getValue(child)("Ảnh.txt")
    assertFalse(changes.unchanged())
    assertEquals(0, refreshed)
    assertEquals(setOf(File(child, "Ảnh.txt")), changes.reset())
    assertEquals(setOf(folder), watchers.keys)
    changes.track(folder)
    watchers.getValue(folder)(null)
    assertEquals(1, refreshed)
    changes.show(null)
    assertFalse(changes.unchanged())
    assertEquals(1, watchers.size)
    assertNull(changes.reset())
    repeat(257) { changes.track(File(folder, it.toString())) }
    assertFalse(changes.unchanged())
    assertEquals(256, watchers.size)
    repeat(257) { watchers.getValue(File(folder, "0"))("file-$it") }
    assertNull(changes.reset())
    assertEquals(emptySet<File>(), changes.reset())
    changes.close()
    assertTrue(watchers.isEmpty())
  }

  @Test fun missingChildObserverForcesAnotherScan() {
    val root = temporary.root
    val changes = FolderChanges<File>({ file, _ ->
      if (file != root) throw SecurityException()
      file
    }, {})
    changes.reset()
    changes.track(root)
    assertTrue(changes.unchanged())
    changes.track(File(root, "child"))
    assertFalse(changes.unchanged())
    changes.close()
  }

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
