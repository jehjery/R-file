package com.rclone.manager

import android.app.*
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.os.*
import android.provider.Settings
import android.widget.Toast
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLSocket

/** Only a pending request from the current file session may consume a fresh Android grant. */
internal class ScreenRequest {
  private var latest = 0
  var id = 0
    private set
  private var prompted = false
  fun request(value: Int): Boolean {
    if (value <= latest || id != 0) return false
    id = value
    latest = value
    prompted = false
    return true
  }
  fun prompt(): Boolean {
    if (id == 0 || prompted) return false
    prompted = true
    return true
  }
  fun current(value: Int) = value > 0 && id == value
  fun clear() { id = 0 }
}

/** File access and screen sharing have separate lifetimes. */
class WirelessService : Service() {
  companion object {
    @Volatile internal var active: WirelessService? = null
      private set
  }
  private val main = Handler(Looper.getMainLooper())
  private val io = Executors.newSingleThreadExecutor()
  private val sizes = Executors.newSingleThreadExecutor { work ->
    Thread(work, "R-file folder size").apply { priority = Thread.MIN_PRIORITY }
  }
  private val stopped = AtomicBoolean()
  @Volatile private var socket: SSLSocket? = null
  @Volatile internal var connected = false
    private set
  @Volatile internal var usb = false
    private set
  private var display: WirelessDisplay? = null
  private val control get() = WirelessGestures.active != null || MainActivity.focusedForInput()
  private fun JSONObject.withControl(): JSONObject {
    val system = WirelessGestures.active != null
    return put("control", system || MainActivity.focusedForInput()).put("appOnly", !system)
  }
  // Settings can bind or release Accessibility during an existing projection.
  // Refresh the PC without waiting for its next heartbeat or restarting the link.
  internal fun controlChanged() {
    if (!connected || stopped.get()) return
    sizes.execute {
      if (!stopped.get()) runCatching { send(JSONObject().put("type", "pong").withControl()) }
    }
  }
  private var inputSequence = 0
  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null || intent.action == "stop") { stopSession(); return START_NOT_STICKY }
    if (active != null) return START_NOT_STICKY
    foreground(false)
    usb = intent.getBooleanExtra("usb", false)
    active = this
    try {
      val pair = WirelessPair.parse(intent.getStringExtra("pair").orEmpty(), usb)
      val root = intent.getStringExtra("folder")?.let { File(it) }
      io.execute {
        try {
          pair.connect().use { tls ->
            socket = tls
            if (stopped.get()) return@execute
            send(JSONObject().put("type","hello").put("secret",pair.secret).put("name",Settings.Global.getString(contentResolver,Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: Build.MODEL)
              .put("liveFiles", root != null).put("syncWatch", root != null)
              .put("rangeRead", root != null)
              .put("localPaste", root != null).put("sizes", root != null).put("manual",true).withControl()
              .put("folder",if (root == Environment.getExternalStorageDirectory().canonicalFile) "/" else root?.name ?: ""))
            val reader = tls.inputStream.bufferedReader()
            require(reader.readLine()=="OK")
            connected = true
            main.post { if (!stopped.get()) { foreground(false); promptIfReady() } }
            DirectoryFeed(::send).use { feed ->
              WirelessFiles(root, feed.changes).use { files ->
                while (!stopped.get()) {
                  val line = reader.readLine() ?: break
                  require(line.length < 400000)
                  val msg=JSONObject(line)
                  when (msg.getString("type")) {
                    "ping" -> send(JSONObject().put("type","pong").withControl())
                    "screen" -> main.post {
                      val id = msg.optInt("id")
                      if (stopped.get()) return@post
                      if (id == 0) stopDisplay()
                      else if (screen.request(id)) promptIfReady()
                    }
                    "tap" -> main.post {
                      if (display != null && screen.current(msg.optInt("id")) && control && !stopped.get())
                        dispatchTouch(msg)
                    }
                    "unwatch" -> feed.stop()
                    "file" -> {
                      if (msg.optString("action") == "size") {
                        sizes.execute {
                          val reply = runCatching { files.request(msg) }
                            .getOrElse { JSONObject().put("error", true) }
                          if (!stopped.get()) runCatching { send(reply.put("type","file").put("id",msg.getInt("id"))) }
                        }
                        continue
                      }
                      val watch = msg.optBoolean("watch") && msg.optString("action") == "list"
                      val reply = runCatching {
                        if (watch) feed.watch(requireNotNull(root), msg.getString("path"), msg.getInt("id"))
                        files.request(msg)
                      }.getOrElse {
                        if (watch) feed.stop()
                        JSONObject().put("error", true)
                      }
                      send(reply.put("type","file").put("id",msg.getInt("id")))
                    }
                    else -> break
                  }
                }
              }
            }
          }
          stopSession()
        } catch (e: Exception) {
          android.util.Log.w("R-file", "Link: " + e.javaClass.simpleName)
          stopSession(true)
        }
      }
    } catch (_: Exception) { stopSession(true) }
    return START_NOT_STICKY
  }

  // Deliver once to the focused R-file window. Accessibility handles other windows only.
  private fun dispatchTouch(msg: JSONObject) {
    val x = msg.optDouble("x")
    val y = msg.optDouble("y")
    val u = msg.optDouble("u")
    val v = msg.optDouble("v")
    if (!validTouch(x, y, u, v)) return
    val duration = msg.optLong("ms").coerceIn(65, 1300)
    val lock = getSystemService(android.app.KeyguardManager::class.java)
    if (lock.isKeyguardLocked) return
    val size = display?.capturedSize ?: return
    val host = MainActivity.foregroundHost()
    if (host == null || !useWindowTouch(host.hasWindowFocus(), host.window.decorView.isShown, host.isInMultiWindowMode)) {
      WirelessGestures.active?.touch(x, y, u, v, duration, size)
      return
    }
    val view = host.window.decorView
    val offset = IntArray(2)
    view.getLocationOnScreen(offset)
    val startX = touchPixel(x, size.first) - offset[0]
    val startY = touchPixel(y, size.second) - offset[1]
    val endX = touchPixel(u, size.first) - offset[0]
    val endY = touchPixel(v, size.second) - offset[1]
    if (startX < 0 || startY < 0 || startX >= view.width || startY >= view.height) return
    val sequence = ++inputSequence
    val down = android.os.SystemClock.uptimeMillis()
    val swipe = x != u || y != v
    fun step(first: Boolean) {
      if (sequence != inputSequence) return
      val now = android.os.SystemClock.uptimeMillis()
      val fraction = ((now - down).toDouble() / duration).coerceIn(0.0, 1.0)
      val action = when {
        stopped.get() || display?.capturedSize != size || lock.isKeyguardLocked || !view.isShown ||
          !host.hasWindowFocus() || MainActivity.foregroundHost() !== host -> android.view.MotionEvent.ACTION_CANCEL
        first -> android.view.MotionEvent.ACTION_DOWN
        fraction >= 1 -> android.view.MotionEvent.ACTION_UP
        else -> android.view.MotionEvent.ACTION_MOVE
      }
      val event = android.view.MotionEvent.obtain(down, now, action,
        (startX + (endX - startX) * fraction).toFloat(),
        (startY + (endY - startY) * fraction).toFloat(), 0)
      event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
      try { host.dispatchTouchEvent(event) } finally { event.recycle() }
      if (action == android.view.MotionEvent.ACTION_DOWN || action == android.view.MotionEvent.ACTION_MOVE)
        main.postDelayed({ step(false) }, if (swipe) 16L else duration)
    }
    step(true)
  }

  private val screen = ScreenRequest()

  private fun foreground(projecting: Boolean) {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26)
      manager.createNotificationChannel(NotificationChannel("wireless", getString(R.string.wire_title),NotificationManager.IMPORTANCE_LOW))
    val stop = PendingIntent.getService(this,0,Intent(this,javaClass).setAction("stop"),PendingIntent.FLAG_IMMUTABLE)
    val notice = NotificationCompat.Builder(this,"wireless")
      .setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle(getString(R.string.wire_title))
      .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
      .setContentText(getString(if (projecting) R.string.wire_active else if (connected) R.string.wire_linked else R.string.wire_waiting)).setOngoing(true)
      .addAction(android.R.drawable.ic_menu_close_clear_cancel,getString(R.string.wire_disconnect),stop).build()
    if (Build.VERSION.SDK_INT >= 29) {
      val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or
        (if (projecting) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
      startForeground(7042, notice, types)
    } else startForeground(7042, notice)
  }

  internal fun promptIfReady() {
    val host = MainActivity.foregroundHost() ?: return
    if (!stopped.get() && screen.prompt()) {
      host.startActivity(Intent(host, WirelessActivity::class.java).putExtra("screen", screen.id))
    }
  }

  internal fun pending(id: Int) = screen.current(id) && display == null && !stopped.get()

  internal fun consent(id: Int, data: Intent?) {
    if (!pending(id)) return
    if (data == null) { stopDisplay(); return }
    runCatching {
      foreground(true)
      val manager = getSystemService(MediaProjectionManager::class.java)
      val projection = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, data))
      display = WirelessDisplay(resources, projection, { frame ->
        send(frame.put("id", id))
      }) { error ->
        main.post {
          if (screen.current(id) && !stopped.get()) stopDisplay(error)
        }
      }
      controlChanged()
    }.onFailure {
      android.util.Log.w("R-file", "Projection: " + it.javaClass.simpleName)
      stopDisplay(true)
    }
  }

  private fun stopDisplay(error: Boolean = false) {
    val id = screen.id
    if (id == 0) return
    inputSequence++
    screen.clear()
    display?.close()
    display = null
    foreground(false)
    if (error) Toast.makeText(this, R.string.wire_error, Toast.LENGTH_LONG).show()
    // The file reader may be waiting for a request. Never write to the network on the UI thread.
    Thread({
      runCatching { send(JSONObject().put("type","screen").put("id",id)) }
    }, "R-file screen stop").start()
  }

  @Synchronized private fun send(msg: JSONObject) {
    socket?.outputStream?.write((msg.toString()+"\n").toByteArray())
  }

  override fun onConfigurationChanged(config: Configuration) {
    super.onConfigurationChanged(config)
    if(Build.VERSION.SDK_INT<34) display?.resize(resources.displayMetrics.widthPixels,resources.displayMetrics.heightPixels)
  }

  internal fun stopSession(error: Boolean=false) {
    if (!stopped.compareAndSet(false,true)) return
    main.post {
      if(error) Toast.makeText(this,R.string.wire_error,Toast.LENGTH_LONG).show()
      stopSelf()
    }
  }
  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    // Retain only an established link with a visible Disconnect action.
    val notifications = getSystemService(NotificationManager::class.java)
    if (!connected || RcloneSafBridge.quitRequested ||
        !androidx.core.app.NotificationManagerCompat.from(this).areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= 26 &&
          notifications.getNotificationChannel("wireless")?.importance == NotificationManager.IMPORTANCE_NONE)) {
      stopSession()
    }
  }
  override fun onDestroy() {
    stopped.set(true)
    connected = false
    if (active === this) active=null
    main.removeCallbacksAndMessages(null)
    runCatching { socket?.close() }
    sizes.shutdownNow()
    io.shutdownNow()
    display?.close()
    super.onDestroy()
  }
}
