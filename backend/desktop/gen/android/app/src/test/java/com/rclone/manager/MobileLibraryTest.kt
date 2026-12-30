package com.rclone.manager

import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MobileLibraryTest {
  @get:Rule val folder = TemporaryFolder()

  @Test fun cleanupChecksPublicDirectoryBoundariesBeforeAccessingStorage() {
    val prefix = "/storage/emulated/0/"
    for (path in listOf("Download/file", "Music/nhạc/song.mp3", "Pictures/a.b/name.JPG")) {
      assertTrue(cleanupPath(prefix, prefix + path))
    }
    for (path in listOf("", "Download", "DownloadExtra/a", "Android/data/a", "Documents/.old/a",
        "Music/../a", "Documents/tmp.PART", "Pictures/a.Tmp", "Download/test.crdownload")) {
      assertFalse(cleanupPath(prefix, prefix + path))
    }
    assertFalse(cleanupPath(prefix, "/storage/emulated/10/Download/a"))
  }

  @Test fun invalidOrMissingFirstCopyNeverBecomesTheKeptFile() {
    val root = folder.root.canonicalFile
    val dir = File(root, "Download").apply { mkdir() }
    val items = (1L..4L).map { id ->
      val file = File(dir, "sample-$id.txt").apply { writeText("same") }
      LibraryItem(id, file, file.length(), file.lastModified())
    }
    items[0].file.delete()
    items[1].file.appendText(" changed")
    assertEquals(listOf(CleanItem(items[3], items[2])), cleanupPlan(root, items))
    assertTrue(cleanupPlan(root, items.take(3)).isEmpty())
  }

  @Test fun categoriesIgnoreCaseAndDoNotGuessUnknownFiles() {
    listOf("Tân.pdf","A.JPEG","1.MOV","a.FlAc","x.tar.gz","x.APK").map { mobileCategory(File(it)) }
      .let { assertEquals(listOf("documents","photos","videos","music","archives","apk"), it) }
    assertNull(mobileCategory(File("apk.txt.unknown")))
    assertNull(mobileCategory(File("")))
  }

  @Test fun cleanupKeepsOneVerifiedCopyAndRechecksBothBeforeTrash() {
    val root = folder.root.canonicalFile
    fun item(path: String, data: String): LibraryItem {
      val file = File(root,path)
      file.parentFile!!.mkdirs()
      file.writeText(data)
      return LibraryItem(path.hashCode().toLong(), file, file.length(), file.lastModified())
    }
    val keep = item("Pictures/a", "abc")
    val copy = item("Download/b", "abc")
    val zero = item("Documents/empty", "")
    val sync = item("Music/demo/empty", "")
    item("Music/demo/.stfolder", "")
    val all = listOf(keep,copy,copy,zero,sync,item("Pictures/not-a-copy","xyz"),
      item("Android/private",""),item("DCIM/.hidden",""),item("Music/new.part",""))
    assertTrue(cleanupPlan(root, emptyList()).isEmpty())
    val result = cleanupPlan(root, all)
    assertEquals(listOf(CleanItem(copy,keep), CleanItem(zero,null)),result)
    assertTrue(result.all { it.valid(root) })
    assertEquals(listOf(result.last()), selectedCandidates(result,"1",false))
    assertEquals(result, selectedCandidates(result,"0,1",true))
    assertTrue(selectedCandidates(result,"",true).isEmpty())
    for (invalid in listOf("", "0,0", "2", "-1", "../a", "0,", "1.5")) {
      assertThrows(RuntimeException::class.java) { selectedCandidates(result,invalid,false) }
    }
    keep.file.writeText("def")
    keep.file.setLastModified(keep.changed)
    zero.file.writeText("data")
    assertFalse(result.any { it.valid(root) })
    assertTrue(all.all { it.file.exists() })
  }

  @Test fun trashRechecksWholeBatchAndStopsIfProviderRefuses() {
    val root = folder.root.canonicalFile
    val files = listOf("one.txt", "two.txt", "three.txt").mapIndexed { i, name ->
      val file = File(root, "Download/$name")
      file.parentFile!!.mkdirs()
      file.createNewFile()
      LibraryItem(i.toLong(), file, 0, file.lastModified())
    }
    val selected = selectedCandidates(cleanupPlan(root, files), "0,2", false)
    val moved = mutableListOf<Long>()
    trashReviewed(root, selected) { moved.add(it.id) }
    assertEquals(listOf(0L,2L), moved)
    moved.clear()
    assertThrows(IllegalStateException::class.java) {
      trashReviewed(root, selected) { moved.add(it.id); false }
    }
    assertEquals(listOf(0L), moved)
    files.last().file.writeText("now valuable")
    assertThrows(IllegalStateException::class.java) {
      trashReviewed(root, selected) { moved.add(it.id) }
    }
    assertEquals(listOf(0L), moved)
  }

  @Test fun cacheCleanupOnlyTouchesStalePreviewFiles() {
    val root = folder.root.canonicalFile
    val dir = File(root,"temp_views").apply { mkdir() }
    val old = File(dir,"old").apply { writeText("abc"); setLastModified(100000) }
    val fresh = File(dir,"new").apply { writeText("test") }
    val other = File(root,"old").apply { writeText("private"); setLastModified(100000) }
    assertEquals(3L,cleanOldPreviews(root,200000))
    assertFalse(old.exists())
    assertTrue(fresh.exists())
    assertTrue(other.exists())
  }
}
