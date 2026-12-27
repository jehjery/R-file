package com.rclone.manager

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Environment
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/** Only the bundled Tauri main frame can access the transfer worker. */
internal class LanTransfer(context: Context, private val instance: String) {
  private val app = context.applicationContext
  private val worker = Executors.newSingleThreadExecutor()
  private var process: Process? = null
  private var reader: java.io.BufferedReader? = null
  private var lock: WifiManager.MulticastLock? = null

  fun attach(view: WebView, name: String) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    WebViewCompat.addWebMessageListener(
      view, name, setOf("https://tauri.localhost", "http://tauri.localhost")
    ) { _, message, _, mainFrame, reply ->
      val raw = message.data
      if (mainFrame && raw != null && raw.length < 1024 * 1024) {
        worker.execute {
          val response = try {
            command(raw)
          } catch (_: Exception) {
            stop()
            """{"phase":"failed"}"""
          }
          view.post { reply.postMessage(response) }
        }
      }
    }
  }

  private fun command(raw: String): String {
    val action = JSONObject(raw).getString("action")
    if (action == "stop") {
      stop()
      return """{"phase":"idle"}"""
    }
    if (action == "scan" || action == "receive") {
      stop()
      val wifi = app.getSystemService(Context.WIFI_SERVICE) as? WifiManager
      lock = wifi?.createMulticastLock("RfileLocalSend")?.apply { acquire() }
      val bin = File(app.applicationInfo.nativeLibraryDir, "librfilelan.so")
      val builder = ProcessBuilder(bin.absolutePath)
      val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
      builder.environment()["RFILE_INSTANCE"] = instance
      builder.environment()["RFILE_INBOX"] = File(downloads, "R-file").absolutePath
      process = builder.start()
      reader = process!!.inputStream.bufferedReader()
    }
    val child = checkNotNull(process)
    child.outputStream.apply {
      write((JSONObject(raw).toString() + "\n").toByteArray())
      flush()
    }
    val line = checkNotNull(reader?.readLine())
    when (JSONObject(line).getString("phase")) {
      "ready" -> releaseMulticast()
      "failed", "declined", "done" -> stop()
    }
    return line
  }

  private fun releaseMulticast() {
    lock?.let { if (it.isHeld) it.release() }
    lock = null
  }

  private fun stop() {
    releaseMulticast()
    process?.let { child ->
      runCatching { child.outputStream.close() }
      runCatching { reader?.close() }
    }
    reader = null
    process = null
  }

  fun close() {
    worker.execute { stop() }
    worker.shutdown()
  }
}
