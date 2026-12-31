package com.rclone.manager

import android.os.FileObserver
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal fun confinedFile(root: File, path: String): File {
  require(path.isNotEmpty() && path.length < 4096)
  require(path.split('/').none { it.isBlank() || it.startsWith('.') || '\\' in it || it.any(Char::isISOControl) })
  val file = File(root,path)
  require(file.canonicalFile == file && file.path.startsWith(root.path + File.separator))
  return file
}

internal fun renameSharedFile(base: File, file: File, name: String) {
  require('/' !in name)
  val parent=file.parentFile!!.relativeTo(base).invariantSeparatorsPath
  val target=confinedFile(base,if(parent.isEmpty()) name else "$parent/$name")
  require(file.exists() && !target.exists() && file.renameTo(target))
}

internal fun trashSharedFile(base: File, file: File) {
  val trash=File(base,".rfile-trash")
  require(trash.canonicalFile==trash && (trash.isDirectory || trash.mkdir()))
  val target=File(trash,UUID.randomUUID().toString()+"-"+file.name)
  require(file.exists() && file.renameTo(target))
}

internal fun sharedEntries(folder: File): List<File> =
  requireNotNull(folder.listFiles()).filter { !it.name.startsWith('.') && it.canonicalFile == it }

// Keep same-device transfers inside the granted root.
internal fun pasteSharedFile(root: File, source: File, destination: String, move: Boolean) {
  val parent = if (destination.isEmpty()) root else confinedFile(root, destination)
  require(parent.isDirectory && source.exists() && source.canonicalFile == source)
  val target = confinedFile(root, if (destination.isEmpty()) source.name else destination + "/" + source.name)
  require(!target.exists() && !target.path.startsWith(source.path + File.separator, ignoreCase = true))
  if (move) {
    require(source.renameTo(target))
    return
  }

  fun copyEntry(from: File, to: File) {
    require(from.canonicalFile == from && to.canonicalFile == to)
    if (from.isDirectory) {
      require(to.mkdir())
      sharedEntries(from).forEach { child -> copyEntry(child, File(to, child.name)) }
    } else {
      require(from.isFile)
      val size = from.length()
      val modified = from.lastModified()
      require(to.createNewFile())
      from.inputStream().use { input ->
        to.outputStream().use { output -> require(input.copyTo(output, 131072) == size) }
      }
      require(from.length() == size && from.lastModified() == modified)
      to.setLastModified(modified)
    }
  }

  // Publish a complete copy without exposing partial data to other clients.
  val staging = File(parent, ".rfile-copy-" + UUID.randomUUID())
  require(staging.mkdir())
  try {
    val staged = File(staging, "data")
    copyEntry(source, staged)
    require(!target.exists() && staged.renameTo(target))
  } finally {
    staging.deleteRecursively()
  }
}

// Count only files shareable by this connection. A denied subtree has unknown size.
internal fun sharedBytes(folder: File): Long {
  require(folder.isDirectory)
  var total = 0L
  val pending = java.util.ArrayDeque<File>()
  pending.add(folder)
  while (!pending.isEmpty()) {
    check(!Thread.currentThread().isInterrupted)
    for (child in sharedEntries(pending.removeLast())) {
      if (child.isDirectory) pending.add(child)
      else if (child.isFile) total = Math.addExact(total, child.length())
    }
  }
  return total
}

// Bound each read even for a stale or malformed request. A preview must not
// splice chunks of a replacement file into a response already in progress.
internal fun readSharedRange(
  file: File, offset: Long, count: Long = 196608, size: Long? = null, time: Long? = null
): ByteArray {
  require(file.isFile && count in 1..196608L)
  return RandomAccessFile(file, "r").use { input ->
    val length = input.length()
    require(offset in 0..length)
    if (size != null) require(length == size && file.lastModified() == time && count <= length - offset)
    val bytes = ByteArray(minOf(count, length - offset).toInt())
    input.seek(offset)
    input.readFully(bytes)
    if (size != null) require(input.length() == size && file.lastModified() == time)
    bytes
  }
}

private fun listing(folder: File): JSONArray {
  val rows = JSONArray()
  sharedEntries(folder).forEach { item ->
    rows.put(JSONObject().put("name", item.name).put("dir", item.isDirectory)
      .put("size", item.length()).put("time", item.lastModified()))
  }
  return rows
}

// Android may reuse a watch descriptor for the same directory. Keep a single
// observer per folder even when it is both visible and synchronized.
internal class FolderChanges<T>(
  private val start: (File, (String?) -> Unit) -> T,
  private val stop: (T) -> Unit
) : Closeable {
  private val watches = mutableMapOf<File, T>()
  private val synced = mutableSetOf<File>()
  private var visible: File? = null
  private var refresh: (() -> Unit)? = null
  private var dirty = true
  private var changed: MutableSet<File>? = mutableSetOf()

  private fun observe(folder: File) {
    watches.getOrPut(folder) {
      start(folder) { name ->
        val callback = synchronized(this) {
          if (folder in synced) {
            dirty = true
            // Bound pending hints even when the desktop sleeps during a bulk edit.
            changed?.let { paths ->
              if (name == null || (paths.add(File(folder, name)) && paths.size > 256)) changed = null
            }
          }
          if (folder == visible) refresh else null
        }
        callback?.invoke()
      }
    }
  }

  @Synchronized fun show(folder: File?, callback: (() -> Unit)? = null) {
    visible?.let { if (it != folder && it !in synced) watches.remove(it)?.let(stop) }
    visible = folder
    refresh = callback
    if (folder != null) observe(folder)
  }

  @Synchronized fun track(folder: File) {
    if (synced.size >= 256) {
      dirty = true
      return
    }
    try {
      observe(folder)
      synced.add(folder)
    } catch (_: RuntimeException) {
      // Watch registration is optional. Keep scanning even if the OS refuses it.
      dirty = true
    }
  }

  @Synchronized fun unchanged() = !dirty && synced.isNotEmpty()

  @Synchronized fun reset(): Set<File>? {
    val previous = changed
    changed = mutableSetOf()
    for (folder in synced) if (folder != visible) watches.remove(folder)?.let(stop)
    synced.clear()
    dirty = false
    return previous
  }

  override fun close() {
    show(null)
    reset()
  }
}

internal class DirectoryFeed(private val send: (JSONObject) -> Unit) : Closeable {
  private val worker = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
  val changes = FolderChanges(::observe, FileObserver::stopWatching)
  private var task: ScheduledFuture<*>? = null
  private var revision = 0L

  @Synchronized fun watch(root: File, path: String, id: Int) {
    val folder = if (path.isEmpty()) root else confinedFile(root, path)
    require(folder.isDirectory)
    stop()
    val ticket = revision
    changes.show(folder) { schedule(root, path, id, ticket) }
  }

  private fun observe(folder: File, changed: (String?) -> Unit): FileObserver {
    val mask = FileObserver.CREATE or FileObserver.DELETE or FileObserver.MOVED_FROM or FileObserver.ATTRIB or
      FileObserver.MOVED_TO or FileObserver.CLOSE_WRITE or FileObserver.DELETE_SELF or FileObserver.MOVE_SELF
    val observer = if (android.os.Build.VERSION.SDK_INT >= 29) {
      object : FileObserver(folder, mask) {
        override fun onEvent(event: Int, name: String?) { if (name?.startsWith('.') != true) changed(name) }
      }
    } else {
      object : FileObserver(folder.path, mask) {
        override fun onEvent(event: Int, name: String?) { if (name?.startsWith('.') != true) changed(name) }
      }
    }
    observer.startWatching()
    return observer
  }

  @Synchronized private fun schedule(root: File, path: String, id: Int, ticket: Long) {
    if (ticket != revision || task != null) return
    task = worker.schedule(refresh@{
      synchronized(this) {
        if (ticket != revision) return@refresh
        task = null
      }
      val update = JSONObject().put("type", "listing").put("id", id)
      runCatching {
        val folder = if (path.isEmpty()) root else confinedFile(root, path)
        update.put("rows", listing(folder))
      }.onFailure { update.put("error", true) }
      if (synchronized(this) { ticket == revision }) runCatching { send(update) }
    }, 250, TimeUnit.MILLISECONDS)
  }

  @Synchronized fun stop() {
    revision++
    changes.show(null)
    task?.cancel(false)
    task = null
  }

  override fun close() {
    stop()
    changes.close()
    worker.shutdownNow()
  }
}

internal class WirelessFiles(private val root: File?, private val changes: FolderChanges<FileObserver>) : Closeable {
  private var pending: File? = null
  private var destination: File? = null
  private var stream: RandomAccessFile? = null
  private var expected = ""
  private var size = 0L
  private fun hash(file: File): String {
    val md=MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
      val bytes=ByteArray(65536)
      while (true) {
        val n=input.read(bytes)
        if(n<0) break
        md.update(bytes,0,n)
      }
    }
    return md.digest().joinToString("") { "%02x".format(it) }
  }
  fun request(data: JSONObject): JSONObject {
    val base=requireNotNull(root)
    val verb=data.getString("action")
    val path=data.getString("path")
    val out=JSONObject()
    if (verb == "syncProbe") return out.put("unchanged", changes.unchanged())
    if (verb == "syncReset") {
      val paths = changes.reset() ?: return out.put("rescan", true)
      if (paths.isNotEmpty()) out.put("changed", JSONArray(paths.map { it.relativeTo(base).invariantSeparatorsPath }))
      return out
    }
    val file=if(path=="" && verb=="list") base else confinedFile(base,path)
    when(verb) {
      "list" -> {
        if (data.optBoolean("syncWatch")) changes.track(file)
        out.put("rows", listing(file))
      }
      "size" -> out.put("bytes", sharedBytes(file))
      "mkdir" -> require(file.mkdir())
      "copy", "move" -> pasteSharedFile(base, file, data.getString("destination"), verb == "move")
      "rename" -> renameSharedFile(base,file,data.getString("name"))
      "delete" -> trashSharedFile(base,file)
      "hash" -> out.put("hash",hash(file))
      "stat" -> {
        require(file.isFile)
        out.put("size", file.length()).put("time", file.lastModified())
      }
      "read" -> {
        val offset = data.getLong("offset")
        val bytes = if (data.has("count")) {
          readSharedRange(file, offset, data.getLong("count"), data.getLong("size"), data.getLong("time"))
        } else readSharedRange(file, offset)
        out.put("data",Base64.encodeToString(bytes,Base64.NO_WRAP))
      }
      "begin" -> {
        close()
        expected=data.optString("expected")
        size=data.getLong("size")
        require(size>=0 && size<=base.usableSpace)
        require(if(expected=="") !file.exists() else file.isFile && hash(file)==expected)
        file.parentFile?.mkdirs()
        val tmp=File.createTempFile(".rfile-",".part",file.parentFile)
        pending=tmp
        destination=file
        stream=RandomAccessFile(tmp,"rw")
      }
      "write" -> {
        require(file==destination)
        val target=requireNotNull(stream)
        val bytes=Base64.decode(data.getString("data"),Base64.NO_WRAP)
        require(target.filePointer==data.getLong("offset") && target.filePointer+bytes.size<=size)
        target.write(bytes)
      }
      "finish" -> {
        require(file==destination)
        stream?.close()
        val tmp=requireNotNull(pending)
        require(tmp.length()==size && hash(tmp)==data.getString("hash"))
        require(if(expected=="") !file.exists() else file.isFile && hash(file)==expected)
        require(tmp.renameTo(file))
        pending=null
        close()
      }
      "abort" -> close()
      else -> error("unsupported")
    }
    return out
  }
  override fun close() {
    stream?.close()
    stream=null
    pending?.delete()
    pending=null
    destination=null
  }
}
