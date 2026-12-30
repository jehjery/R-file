package com.rclone.manager

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Future

private val groups = mapOf(
  "documents" to "pdf doc docx odt rtf xls xlsx ods ppt pptx odp txt md csv epub html xml json",
  "photos" to "jpg jpeg png gif webp bmp heic heif avif dng tif tiff",
  "videos" to "mp4 mov webm avi mkv m4v 3gp ts mpeg mpg flv",
  "music" to "mp3 wav aac flac ogg m4a opus wma amr mid",
  "archives" to "zip rar 7z gz bz2 tar xz tgz zst",
  "apk" to "apk apks xapk"
).flatMap { (kind, extensions) -> extensions.split(' ').map { it to kind } }.toMap()

internal fun mobileCategory(file: File) = groups[file.extension.lowercase()]

private val publicFolders = setOf("Download", "Documents", "DCIM", "Pictures", "Movies", "Music")
private val incompleteExtensions = setOf("part", "tmp", "crdownload")

internal fun cleanupPath(prefix: String, path: String): Boolean {
  if (!path.startsWith(prefix) || path.contains("/.")) return false
  val end = path.indexOf('/', prefix.length)
  return end > prefix.length && path.substring(prefix.length, end) in publicFolders &&
    path.substringAfterLast('.', "").lowercase() !in incompleteExtensions
}

internal data class LibraryItem(val id: Long, val file: File, val size: Long, val changed: Long) {
  fun current(root: File): Boolean {
    if (!file.path.startsWith(root.path + File.separator) || !file.isFile || file.canonicalFile != file ||
        file.length() != size || file.lastModified() != changed) return false
    var parent = file.parentFile
    while (parent != null && parent != root) {
      if (parent.name.startsWith('.') || File(parent, ".stfolder").exists()) return false
      parent = parent.parentFile
    }
    return parent == root && !file.name.startsWith('.')
  }

  fun hash(): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(65536)
    file.inputStream().use { stream ->
      while (true) {
        check(!Thread.currentThread().isInterrupted)
        val n = stream.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
      }
    }
    return java.math.BigInteger(1, digest.digest()).toString(16)
  }
}

internal data class CleanItem(val item: LibraryItem, val keep: LibraryItem?) {
  fun valid(root: File): Boolean = runCatching {
    item.current(root) && if (keep == null) item.size == 0L
    else keep.file != item.file && keep.id != item.id && keep.current(root) &&
      item.hash() == keep.hash() && item.current(root) && keep.current(root)
  }.getOrDefault(false)
}

// Only public user folders. Never include app data, hidden files or active sync roots.
internal fun cleanupPlan(root: File, items: List<LibraryItem>): List<CleanItem> {
  val result = mutableListOf<CleanItem>()
  val prefix = root.invariantSeparatorsPath + "/"
  val sizes = items.asSequence()
    .filter { it.changed > 0 && cleanupPath(prefix, it.file.invariantSeparatorsPath) }
    .distinctBy { it.file }.groupBy { it.size }
  for ((size, group) in sizes) {
    if (size > 0 && group.size == 1) continue
    val originals = mutableMapOf<String, LibraryItem>()
    for (item in group) {
      check(!Thread.currentThread().isInterrupted)
      // Only empty files and potential duplicates need canonical path and sync marker checks.
      if (!item.current(root)) continue
      if (size == 0L) result.add(CleanItem(item, null))
      else {
        val hash = try { item.hash() } catch (_: java.io.IOException) { continue }
        val keep = originals.getOrPut(hash) { item }
        if (keep !== item) result.add(CleanItem(item, keep))
      }
      if (result.size == 200) return result
    }
  }
  return result
}

// Accept only positions in this scan. The WebView cannot submit file names or arbitrary media IDs.
internal fun selectedCandidates(plan: List<CleanItem>, selection: String, previews: Boolean): List<CleanItem> {
  require(selection.length <= 800)
  if (selection.isEmpty()) {
    require(previews)
    return emptyList()
  }
  val selected = selection.split(',').map { plan[it.toInt()] }
  require(selected.distinctBy { it.item.id }.size == selected.size)
  return selected
}

// Validate the entire selection after confirmation, before changing the first file.
internal fun trashReviewed(root: File, selected: List<CleanItem>, trash: (LibraryItem) -> Boolean) {
  check(selected.all { it.valid(root) })
  selected.forEach {
    check(!Thread.currentThread().isInterrupted && it.item.current(root) &&
      it.keep?.current(root) != false && trash(it.item))
  }
}

internal fun cleanOldPreviews(cache: File, before: Long): Long {
  val views = File(cache, "temp_views")
  if (views.canonicalFile != views) return 0
  var cleared = 0L
  for (file in views.listFiles().orEmpty()) {
    if (file.canonicalFile != file || !file.isFile || file.lastModified() !in 1L until before) continue
    val bytes = file.length()
    if (file.delete()) cleared += bytes
  }
  return cleared
}

// A single bounded page crosses the WebView bridge. Never scan on the UI thread.
internal class MobileLibrary(private val context: Context) {
  private val root = Environment.getExternalStorageDirectory().canonicalFile
  private val files = MediaStore.Files.getContentUri(if (Build.VERSION.SDK_INT >= 29) "external_primary" else "external")
  private val worker = java.util.concurrent.ThreadPoolExecutor(0, 1, 10, java.util.concurrent.TimeUnit.SECONDS,
    java.util.concurrent.LinkedBlockingQueue()) { job -> Thread(job, "R-file library").apply { priority = Thread.MIN_PRIORITY } }
  private var job: Future<*>? = null
  private var generation = 0L
  private var output = ""
  private var plan = emptyList<CleanItem>()
  private var reviewReady = false
  private var awaitingConfirmation = false
  private var clearPreviews = false

  @Synchronized fun cancel() {
    generation++
    job?.cancel(true)
    job = null
    plan = emptyList()
    reviewReady = false
    awaitingConfirmation = false
    clearPreviews = false
    output = ""
  }

  @Synchronized fun read(ticket: Long) = if (ticket == generation) output else "error"

  @Synchronized fun scan(kind: String, page: Int): Long {
    cancel()
    val ticket = generation
    job = worker.submit {
      try {
        require(page in 0..100000 && (kind in groups.values || kind == "recent" || kind == "clean"))
        if (Build.VERSION.SDK_INT >= 30) require(Environment.isExternalStorageManager())
        val items = mutableListOf<LibraryItem>()
        val columns = arrayOf("_id", "_data")
        val prefix = root.path + "/"
        val cleaning = kind == "clean"
        val cutoff = System.currentTimeMillis() - 3600000L
        val filter = "_data LIKE ? AND _size IS NOT NULL" +
          (if (Build.VERSION.SDK_INT >= 29) " AND is_pending=0" else "") +
          (if (Build.VERSION.SDK_INT >= 30) " AND is_trashed=0" else "")
        var skip = page * 64
        requireNotNull(context.contentResolver.query(files, columns, filter, arrayOf(prefix + "%"),
          "date_modified DESC, _id DESC")).use { cursor ->
          while (cursor.moveToNext()) {
            if (Thread.currentThread().isInterrupted) return@submit
            val path = cursor.getString(1) ?: continue
            if (cleaning) {
              if (!cleanupPath(prefix, path)) continue
              val file = File(path)
              val modified = file.lastModified()
              if (modified in 1L..cutoff) {
                items.add(LibraryItem(cursor.getLong(0), file, file.length(), modified))
              }
              continue
            }
            if (!path.startsWith(prefix) || path.contains("/.") || path.startsWith(prefix+"Android/")) continue
            val file = File(path)
            if (kind != "recent" && mobileCategory(file) != kind) continue
            if (!file.isFile || file.canonicalFile != file) continue
            if (skip-- > 0) continue
            items.add(LibraryItem(cursor.getLong(0), file, file.length(), 0))
            if (items.size == 65) break
          }
        }
        val candidates = if (cleaning) cleanupPlan(root, items) else emptyList()
        val rows = JSONArray()
        val visible = if (cleaning) candidates.map { it.item } else items.take(64)
        visible.forEachIndexed { index, item ->
          rows.put(JSONObject().put("path", item.file.path.removePrefix(prefix)).put("size", item.size)
            .put("keep", candidates.getOrNull(index)?.keep?.file?.path?.removePrefix(prefix)))
        }
        val response = JSONObject().put("rows", rows).put("more", !cleaning && items.size > 64).toString()
        synchronized(this) {
          if (generation == ticket) {
            plan = candidates
            reviewReady = cleaning
            output = response
          }
        }
      } catch (_: Exception) {
        synchronized(this) { if (generation == ticket) output = "error" }
      }
    }
    return ticket
  }

  @Synchronized fun review(ticket: Long, selection: String, previews: Boolean): List<String>? {
    if (ticket != generation || !reviewReady) return null
    reviewReady = false
    plan = runCatching { selectedCandidates(plan, selection, previews) }.getOrElse {
      output = "error"
      return null
    }
    awaitingConfirmation = true
    clearPreviews = previews
    output = ""
    return plan.map { it.item.file.relativeTo(root).path }
  }

  @Synchronized fun finish(ticket: Long, accepted: Boolean) {
    if (generation != ticket || !awaitingConfirmation) return
    awaitingConfirmation = false
    val reviewed = plan
    val previews = clearPreviews
    plan = emptyList()
    if (!accepted) { output = "error"; return }
    job = worker.submit {
      val result = runCatching {
        // createTrashRequest rejects generic Files URIs (documents, archives, etc.).
        // Use the existing file-manager grant and Android's reversible trash flag.
        if (reviewed.isNotEmpty()) {
          check(Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager())
          val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_TRASHED, 1) }
          trashReviewed(root, reviewed) { item ->
            val uri = ContentUris.withAppendedId(files, item.id)
            context.contentResolver.update(uri, values, "_data=? AND is_trashed=0 AND is_pending=0",
              arrayOf(item.file.path)) == 1 && !item.file.exists()
          }
        }
        check(!Thread.currentThread().isInterrupted)
        val bytes = if (previews) cleanOldPreviews(context.cacheDir, System.currentTimeMillis() - 86400000L) else 0L
        JSONObject().put("cleared", bytes).toString()
      }.onFailure { android.util.Log.w("R-file", "Cleanup: " + it.javaClass.simpleName) }.getOrDefault("error")
      synchronized(this) { if (generation == ticket) output = result }
    }
  }
}
