package com.rclone.manager

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent

internal fun validTouch(x: Double, y: Double, u: Double, v: Double) =
  x in 0.0..1.0 && y in 0.0..1.0 && u in 0.0..1.0 && v in 0.0..1.0

/** No window inspection, keyboard hooks or automatic approval of Android prompts. */
class WirelessGestures : AccessibilityService() {
  companion object {
    @Volatile internal var active: WirelessGestures? = null
      private set
  }
  override fun onServiceConnected() { active = this }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  // Android interrupts accessibility feedback independently of the projection
  // and file session. Only an actual unbind removes system-wide control.
  override fun onInterrupt() {}
  override fun onUnbind(intent: android.content.Intent?): Boolean {
    if (active === this) active = null
    return super.onUnbind(intent)
  }
  override fun onDestroy() {
    if (active === this) active = null
    super.onDestroy()
  }

  internal fun touch(x: Double, y: Double, endX: Double, endY: Double, duration: Long) {
    if (getSystemService(KeyguardManager::class.java).isKeyguardLocked) return
    if (!validTouch(x, y, endX, endY)) return
    val bounds = if (android.os.Build.VERSION.SDK_INT >= 30)
      getSystemService(android.view.WindowManager::class.java).maximumWindowMetrics.bounds else null
    val w = (bounds?.width() ?: resources.displayMetrics.widthPixels) - 1
    val h = (bounds?.height() ?: resources.displayMetrics.heightPixels) - 1
    val path = Path().apply {
      moveTo((x*w).toFloat(), (y*h).toFloat())
      if (x!=endX || y!=endY) lineTo((endX*w).toFloat(), (endY*h).toFloat())
    }
    val stroke = GestureDescription.StrokeDescription(path, 0, duration.coerceIn(65, 1300))
    val gesture = GestureDescription.Builder().addStroke(stroke).build()
    if (!dispatchGesture(gesture, null, null))
      android.widget.Toast.makeText(this, R.string.wire_view, android.widget.Toast.LENGTH_SHORT).show()
  }
}
