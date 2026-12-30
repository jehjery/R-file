package com.rclone.manager

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.google.zxing.BarcodeFormat
import java.io.File

class WirelessActivity : AppCompatActivity() {
  companion object {
    private var cableInvite: String? = null
    private var expiresAt = 0L
  }
  private val usb get() = intent.component?.className == "com.rclone.manager.UsbConnect"
  private var owner: WirelessService? = null
  private var requestId = 0
  private var autoCable = false
  private lateinit var status: TextView
  private lateinit var page: LinearLayout
  private val handler = Handler(Looper.getMainLooper())
  private fun requestCapture() {
    if (owner !== WirelessService.active || owner?.pending(requestId) != true) {
      finish()
      return
    }
    val manager = getSystemService(MediaProjectionManager::class.java)
    capture.launch(if (Build.VERSION.SDK_INT >= 34)
      manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
      else manager.createScreenCaptureIntent())
  }

  private val accessibility = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
    // Binding may finish just after Settings returns to our activity.
    handler.postDelayed({ checkControl() }, 600)
  }

  private fun checkControl() {
    if (isDestroyed || isFinishing) return
    val service = owner
    if (service == null || service !== WirelessService.active || !service.pending(requestId)) {
      finish()
      return
    }
    if (WirelessGestures.active != null) return requestCapture()
    android.app.AlertDialog.Builder(this)
      .setTitle(R.string.wire_control)
      .setMessage(R.string.wire_access)
      .setPositiveButton(R.string.wire_control) { _, _ ->
        accessibility.launch(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
      }
      .setNegativeButton(R.string.wire_start) { _, _ -> requestCapture() }
      .setOnCancelListener { service.consent(requestId, null); finish() }
      .show()
  }
  private val scanner = registerForActivityResult(ScanContract()) { result ->
    val code = result.contents ?: return@registerForActivityResult
    if (runCatching { WirelessPair.parse(code) }.isFailure) {
      status.setText(R.string.wire_error)
      return@registerForActivityResult
    }
    startSession(code, false)
  }
  private val capture = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    if (owner === WirelessService.active)
      owner?.consent(requestId, result.data.takeIf { result.resultCode == Activity.RESULT_OK })
    finish()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val service = WirelessService.active
    requestId = intent.getIntExtra("screen", 0)
    if (service != null && requestId > 0 && service.pending(requestId)) {
      owner = service
      if (savedInstanceState == null) checkControl()
      return
    }
    if (usb) {
      val code = intent.getStringExtra("invite").orEmpty()
      intent.removeExtra("invite")
      cableInvite = code.takeIf { runCatching { WirelessPair.parse(it, true) }.isSuccess }
      expiresAt = android.os.SystemClock.elapsedRealtime() + 600000
      autoCable = service == null && cableInvite != null &&
        intent.getBooleanExtra("auto_usb", false)
      intent.removeExtra("auto_usb")
    }
    val pad = (resources.displayMetrics.density * 20).toInt()
    page = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(pad, pad * 2, pad, pad)
    }
    val heading = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      orientation = LinearLayout.HORIZONTAL
    }
    val icon = ImageView(this).apply { setImageResource(R.drawable.ic_rfile_phone) }
    heading.addView(icon, LinearLayout.LayoutParams(pad, pad).apply { marginEnd = pad / 2 })
    heading.addView(TextView(this).apply {
      setText(R.string.wire_pair)
      textSize = 20f
    })
    page.addView(heading)
    status = TextView(this).apply {
      textSize = 16f
      setPadding(0, pad, 0, pad)
      if (service == null) text = getString(R.string.wire_offline) + "\n" +
        getString(if (usb) R.string.wire_cable else R.string.wire_help)
    }
    page.addView(status)
    if (service != null) {
      handler.post(object : Runnable {
        override fun run() {
          if (service !== WirelessService.active) { finish(); return }
          status.text = if (service.connected) getString(R.string.wire_linked) +
            (if (service.usb) " · USB" else " · Wi-Fi") else getString(R.string.wire_waiting)
          handler.postDelayed(this, 1000)
        }
      })
    }
    if (service == null && !usb) {
      page.addView(MaterialButton(this).apply {
        isAllCaps = false
        setText(R.string.wire_cable)
        setOnClickListener { connectCable() }
      })
    }
    val action = MaterialButton(this).apply {
      setText(if (service != null) R.string.wire_disconnect else if (usb) R.string.wire_pair else R.string.wire_scan)
      isAllCaps = false
      setOnClickListener {
        if (service != null) {
          service.stopSession()
          finish()
        } else if (usb) {
          connectCable()
        } else {
          scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setOrientationLocked(false).setBeepEnabled(false).setPrompt(getString(R.string.wire_scan)))
        }
      }
    }
    page.addView(action, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    val gestures = MaterialButton(this).apply {
      isAllCaps = false
      setOnClickListener {
        startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
      }
    }
    page.addView(gestures)
    handler.post(object : Runnable {
      override fun run() {
        val enabled = WirelessGestures.active != null
        gestures.visibility = if (enabled) android.view.View.GONE else android.view.View.VISIBLE
        gestures.setText(R.string.wire_control)
        handler.postDelayed(this, 1000)
      }
    })
    setContentView(ScrollView(this).apply { addView(page) })
  }

  override fun onResume() {
    super.onResume()
    if (autoCable) {
      autoCable = false
      if (WirelessService.active == null) connectCable()
    }
  }

  private fun connectCable() {
    val code = cableInvite
    if (code == null || android.os.SystemClock.elapsedRealtime() >= expiresAt) {
      status.setText(R.string.wire_usb_help)
      return
    }
    startSession(code, true)
  }

  private fun storageRoot(): File {
    val shared = Environment.getExternalStorageDirectory().canonicalFile
    val canShare = (Build.VERSION.SDK_INT < 30 || Environment.isExternalStorageManager()) &&
      shared.canRead() && shared.canWrite()
    return if (canShare) shared else (getExternalFilesDir("R-file") ?: File(filesDir, "R-file")).canonicalFile
  }

  private fun startSession(code: String, cable: Boolean) {
    // Use already granted shared-storage access when available. Otherwise keep
    // the session in the app's own folder without requesting permissions.
    val root = storageRoot()
    if ((!root.isDirectory && !root.mkdirs()) || !root.canRead()) {
      status.setText(R.string.wire_error)
      return
    }
    val request = Intent(this, WirelessService::class.java)
      .putExtra("usb", cable).putExtra("pair", code)
      .putExtra("folder", root.absolutePath)
    ContextCompat.startForegroundService(this, request)
    cableInvite = null
    finish()
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    super.onDestroy()
  }
}
