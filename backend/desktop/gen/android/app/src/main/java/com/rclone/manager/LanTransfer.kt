package com.rclone.manager

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import java.net.Inet4Address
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

  // Native interface enumeration can be restricted on Android.
  private fun wifiAddress(): String? = runCatching {
    val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    manager.allNetworks.firstNotNullOfOrNull { network ->
      val caps = manager.getNetworkCapabilities(network)
      if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) != true) return@firstNotNullOfOrNull null
      val link = manager.getLinkProperties(network)?.linkAddresses?.firstOrNull {
        it.address is Inet4Address && it.address.isSiteLocalAddress
      } ?: return@firstNotNullOfOrNull null
      link.address.hostAddress + "/" + link.prefixLength
    }
  }.getOrNull()

  private var network: String? = null
  private var listening = false
  private var alias = ""

  private fun command(raw: String): String {
    val action = JSONObject(raw).getString("action")
    if (action == "stop") {
      stop()
      return """{"phase":"idle"}"""
    }
    if (action == "status" && listening && network != wifiAddress()) {
      return command(JSONObject().put("action", "receive").put("alias", alias).toString())
    }
    if (action == "scan" || action == "receive") {
      stop()
      val wifi = app.getSystemService(Context.WIFI_SERVICE) as? WifiManager
      lock = runCatching { wifi?.createMulticastLock("RfileLocalSend")?.apply { acquire() } }.getOrNull()
      val bin = File(app.applicationInfo.nativeLibraryDir, "librfilelan.so")
      val builder = ProcessBuilder(bin.absolutePath)
      val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
      network = wifiAddress()
      network?.let { builder.environment()["RFILE_WIFI"] = it }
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
    val state = JSONObject(line)
    val phase = state.getString("phase")
    listening = phase == "listening"
    if (listening) alias = state.optString("alias")
    when (phase) {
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
    listening = false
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
