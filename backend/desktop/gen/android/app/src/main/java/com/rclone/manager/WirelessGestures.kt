package com.rclone.manager

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent

internal fun validTouch(x: Double, y: Double, u: Double, v: Double) =
  x in 0.0..1.0 && y in 0.0..1.0 && u in 0.0..1.0 && v in 0.0..1.0

// Map both ends to actual capture pixels, including the last valid pixel at the far edge.
internal fun touchPixel(fraction: Double, extent: Int) = (fraction * (extent - 1)).toFloat()

// Only the focused, full-screen app may consume touches without a system gesture.
internal fun useWindowTouch(focused: Boolean, visible: Boolean, multiWindow: Boolean) =
  focused && visible && !multiWindow

/** No window inspection, keyboard hooks or automatic approval of Android prompts. */
class WirelessGestures : AccessibilityService() {
  companion object {
    @Volatile internal var active: WirelessGestures? = null
      private set
  }
  override fun onServiceConnected() {
    active = this
    WirelessService.active?.controlChanged()
  }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  // Android interrupts accessibility feedback independently of the projection
  // and file session. Only an actual unbind removes system-wide control.
  override fun onInterrupt() {}
  override fun onUnbind(intent: android.content.Intent?): Boolean {
    detach()
    return super.onUnbind(intent)
  }
  override fun onDestroy() {
    detach()
    super.onDestroy()
  }

  private fun detach() {
    if (active !== this) return
    active = null
    WirelessService.active?.controlChanged()
  }

  internal fun touch(x: Double, y: Double, endX: Double, endY: Double, duration: Long, size: Pair<Int, Int>) {
    if (getSystemService(KeyguardManager::class.java).isKeyguardLocked) return
    if (!validTouch(x, y, endX, endY)) return
    val (w, h) = size
    val path = Path().apply {
      moveTo(touchPixel(x, w), touchPixel(y, h))
      if (x != endX || y != endY) lineTo(touchPixel(endX, w), touchPixel(endY, h))
    }
    val stroke = GestureDescription.StrokeDescription(path, 0, duration.coerceIn(65, 1300))
    val gesture = GestureDescription.Builder().apply {
      if (android.os.Build.VERSION.SDK_INT >= 30) setDisplayId(android.view.Display.DEFAULT_DISPLAY)
    }.addStroke(stroke).build()
    val result = object : GestureResultCallback() {
      override fun onCancelled(gestureDescription: GestureDescription) {
        android.util.Log.w("R-file", "Android cancelled the shared-screen gesture")
      }
    }
    if (!dispatchGesture(gesture, result, null))
      android.widget.Toast.makeText(this, R.string.wire_view, android.widget.Toast.LENGTH_SHORT).show()
  }
}
