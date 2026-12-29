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

private fun listing(folder: File): JSONArray {
  val rows = JSONArray()
  sharedEntries(folder).forEach { item ->
    rows.put(JSONObject().put("name", item.name).put("dir", item.isDirectory)
      .put("size", item.length()).put("time", item.lastModified()))
  }
  return rows
}

// Only the directory open on the desktop is observed. Tree expansion and sync
// use ordinary list requests and cannot steal the live subscription.
internal class DirectoryFeed(private val send: (JSONObject) -> Unit) : Closeable {
  private val worker = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
  private var observer: FileObserver? = null
  private var task: ScheduledFuture<*>? = null
  private var revision = 0L

  @Synchronized fun watch(root: File, path: String, id: Int) {
    val folder = if (path.isEmpty()) root else confinedFile(root, path)
    require(folder.isDirectory)
    stop()
    val ticket = revision
    val mask = FileObserver.CREATE or FileObserver.DELETE or FileObserver.MOVED_FROM or
      FileObserver.MOVED_TO or FileObserver.CLOSE_WRITE or FileObserver.DELETE_SELF or FileObserver.MOVE_SELF
    val changed = { schedule(root, path, id, ticket) }
    observer = if (android.os.Build.VERSION.SDK_INT >= 29) {
      object : FileObserver(folder, mask) {
        override fun onEvent(event: Int, name: String?) { if (name?.startsWith('.') != true) changed() }
      }
    } else {
      object : FileObserver(folder.path, mask) {
        override fun onEvent(event: Int, name: String?) { if (name?.startsWith('.') != true) changed() }
      }
    }
    observer?.startWatching()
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
    observer?.stopWatching()
    observer = null
    task?.cancel(false)
    task = null
  }

  override fun close() {
    stop()
    worker.shutdownNow()
  }
}

internal class WirelessFiles(private val root: File?) : Closeable {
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
    val file=if(path=="" && verb=="list") base else confinedFile(base,path)
    val out=JSONObject()
    when(verb) {
      "list" -> out.put("rows", listing(file))
      "size" -> out.put("bytes", sharedBytes(file))
      "mkdir" -> require(file.mkdir())
      "copy", "move" -> pasteSharedFile(base, file, data.getString("destination"), verb == "move")
      "rename" -> renameSharedFile(base,file,data.getString("name"))
      "delete" -> trashSharedFile(base,file)
      "hash" -> out.put("hash",hash(file))
      "read" -> RandomAccessFile(file,"r").use {
        val offset=data.getLong("offset")
        require(offset in 0..it.length())
        it.seek(offset)
        val bytes=ByteArray(minOf(it.length()-offset,196608L).toInt())
        it.readFully(bytes)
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
