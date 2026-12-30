package com.rclone.manager

import android.content.res.Resources
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Base64
import android.view.Surface
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max

internal fun captureSize(width: Int, height: Int): Pair<Int,Int> {
  require(width > 0 && height > 0)
  val scale = 1024.0 / max(1024, max(width, height))
  return max(2, (width * scale).toInt() and -2) to max(2, (height * scale).toInt() and -2)
}

// All display and codec operations run on the same thread, including rotation and teardown.
internal class WirelessDisplay(
  private val resources: Resources,
  private val projection: MediaProjection,
  private val send: (JSONObject) -> Unit,
  private val stop: (Boolean) -> Unit
) : Closeable {
  private val thread = HandlerThread("R-file display").apply { start() }
  private val worker = Handler(thread.looper)
  private val closed = AtomicBoolean()
  private var codec: MediaCodec? = null
  private var input: Surface? = null
  private var display: VirtualDisplay? = null
  private var size: Pair<Int,Int>? = null
  @Volatile var capturedSize: Pair<Int, Int>? = null
    private set
  private var config = byteArrayOf()
  private val callback = object : MediaProjection.Callback() {
    override fun onStop() { stop(false) }
    override fun onCapturedContentResize(width: Int, height: Int) { resize(width, height) }
  }

  init {
    projection.registerCallback(callback, worker)
    resize(resources.displayMetrics.widthPixels, resources.displayMetrics.heightPixels)
  }

  fun resize(width: Int, height: Int) {
    if (width <= 0 || height <= 0 || closed.get()) return
    capturedSize = width to height
    val next = captureSize(width, height)
    worker.post {
      if (closed.get() || next == size) return@post
      try {
        display?.surface = null
        releaseCodec()
        size = next
        val (w,h) = next
        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC,w,h).apply {
          setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
          setInteger(MediaFormat.KEY_BIT_RATE,2_000_000)
          setInteger(MediaFormat.KEY_FRAME_RATE,24)
          setInteger(MediaFormat.KEY_I_FRAME_INTERVAL,1)
          setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER,1_000_000L)
          if (Build.VERSION.SDK_INT >= 29) setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER,24f)
        }
        val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        codec = encoder
        encoder.setCallback(object : MediaCodec.Callback() {
          override fun onInputBufferAvailable(codec: MediaCodec,index: Int) {}
          override fun onOutputFormatChanged(codec: MediaCodec,format: MediaFormat) {}
          override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) { stop(true) }
          override fun onOutputBufferAvailable(codec: MediaCodec,index: Int,info: MediaCodec.BufferInfo) {
            if (closed.get() || codec !== encoder || encoder !== this@WirelessDisplay.codec) return
            try {
              val data = ByteArray(info.size)
              try { requireNotNull(codec.getOutputBuffer(index)).get(data) }
              finally { codec.releaseOutputBuffer(index,false) }
              if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                config = data
              } else if (data.isNotEmpty()) {
                val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                val frame = if (key) config + data else data
                send(JSONObject().put("type","frame").put("key",key)
                  .put("time",info.presentationTimeUs)
                  .put("data",Base64.encodeToString(frame,Base64.NO_WRAP)))
              }
            } catch (_:Exception) { stop(true) }
          }
        },worker)
        encoder.configure(format,null,null,MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = encoder.createInputSurface()
        input = surface
        encoder.start()
        val dpi = resources.displayMetrics.densityDpi
        val existing = display
        if (existing == null) {
          display = requireNotNull(projection.createVirtualDisplay("R-file",w,h,dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,surface,null,worker))
        } else {
          existing.resize(w,h,dpi)
          existing.surface = surface
        }
      } catch (_:Exception) { stop(true) }
    }
  }
  private fun releaseCodec() {
    runCatching { codec?.stop() }
    codec?.release()
    codec = null
    input?.release()
    input = null
    config = byteArrayOf()
  }
  override fun close() {
    if (!closed.compareAndSet(false,true)) return
    worker.post {
      try {
        projection.unregisterCallback(callback)
        display?.release()
        releaseCodec()
      } finally {
        projection.stop()
        thread.quitSafely()
      }
    }
  }
}
