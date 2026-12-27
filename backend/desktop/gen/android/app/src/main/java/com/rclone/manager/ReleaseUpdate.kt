package com.rclone.manager

import android.content.Context
import android.content.Intent
import android.webkit.WebView
import androidx.core.content.FileProvider
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

internal class ReleaseUpdate(private val context: Context) {
  private val busy = AtomicBoolean()
  private val repo = "jehjery/R-file"
  private var offer: JSONObject? = null

  fun attach(view: WebView) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    WebViewCompat.addWebMessageListener(
      view, "rfileUpdates", setOf("https://tauri.localhost", "http://tauri.localhost")
    ) { _, message, _, main, reply ->
      if (main && busy.compareAndSet(false, true)) {
        val raw = message.data.orEmpty()
        thread(name = "R-file Update") {
          val answer = runCatching {
            val request = JSONObject(raw)
            when (request.getString("action")) {
              "check" -> checkRelease()
              "install" -> install(request.getString("version"))
              else -> error("action")
            }
          }.getOrElse { "false" }
          busy.set(false)
          view.post { reply.postMessage(answer) }
        }
      }
    }
  }

  private fun open(url: String): HttpsURLConnection {
    val connection = URL(url).openConnection() as HttpsURLConnection
    connection.instanceFollowRedirects = false
    connection.connectTimeout = 15000
    connection.readTimeout = 30000
    connection.setRequestProperty("User-Agent", "R-file Android")
    return connection
  }

  private fun checkRelease(): String {
    val current = requireNotNull(context.packageManager.getPackageInfo(context.packageName, 0).versionName)
    val api = open("https://api.github.com/repos/$repo/releases/latest")
    val json = try {
      require(api.responseCode == 200)
      JSONObject(api.inputStream.bufferedReader().use { it.readText() })
    } finally { api.disconnect() }
    require(!json.getBoolean("draft") && !json.getBoolean("prerelease"))
    val tag = json.getString("tag_name")
    require(tag.matches(Regex("""v\d{1,6}\.\d{1,6}\.\d{1,6}""")))
    val version = tag.drop(1)
    val available = version.split('.').zip(current.split('.'))
      .map { (a, b) -> a.toInt() - b.toInt() }.firstOrNull { it != 0 }?.let { it > 0 } ?: false
    offer = null
    if (available) {
      val name = "R-file-$version-android-arm64.apk"
      val assets = json.getJSONArray("assets")
      val item = (0 until assets.length()).map { assets.getJSONObject(it) }.single { it.getString("name") == name }
      require(item.getString("browser_download_url") == "https://github.com/$repo/releases/download/$tag/$name")
      require(item.getString("digest").matches(Regex("sha256:[0-9a-f]{64}")))
      require(item.getLong("size") in 1L..1073741824L)
      offer = item.put("version", version)
    }
    return JSONObject().put("version", version).put("currentVersion", current)
      .put("updateAvailable", available)
      .put("installation", JSONObject().put("installation", "android").put("canInstall", true)).toString()
  }

  private fun install(version: String): String {
    val item = requireNotNull(offer)
    require(item.getString("version") == version)
    val size = item.getLong("size")
    val digest = MessageDigest.getInstance("SHA-256")
    val partial = File(context.cacheDir, "update.part")
    val apk = File(context.cacheDir, "R-file.apk")
    var connection = open(item.getString("browser_download_url"))
    try {
      if (connection.responseCode == 302) {
        val next = URL(connection.getHeaderField("Location"))
        require(next.protocol == "https" && next.host.endsWith(".githubusercontent.com"))
        connection.disconnect()
        connection = open(next.toString())
      }
      require(connection.responseCode == 200)
      var bytes = 0L
      connection.inputStream.use { input ->
        partial.outputStream().use { output ->
          val buffer = ByteArray(65536)
          while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            bytes += n
            require(bytes <= size)
            digest.update(buffer, 0, n)
            output.write(buffer, 0, n)
          }
        }
      }
      require(bytes == size && "sha256:" + digest.digest().joinToString("") { "%02x".format(it) } == item.getString("digest"))
      require(partial.renameTo(apk))
    } finally {
      connection.disconnect()
      partial.delete()
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
    context.startActivity(Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    })
    return "true"
  }
}
