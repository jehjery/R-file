package com.rclone.manager

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.UUID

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
      "list" -> {
        val rows=JSONArray()
        requireNotNull(file.listFiles()).forEach { item ->
          if(!item.name.startsWith('.') && item.canonicalFile==item) rows.put(JSONObject()
            .put("name",item.name).put("dir",item.isDirectory).put("size",item.length()).put("time",item.lastModified()))
        }
        out.put("rows",rows)
      }
      "mkdir" -> require(file.mkdir())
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
