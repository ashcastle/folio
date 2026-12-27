package com.estimate.editor

import android.content.Intent
import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onNewIntent(intent: Intent) {
    // A singleTask activity can receive a second document before the mobile
    // plugin loads. Its initial read must see the most recent document.
    if (intent.action == Intent.ACTION_VIEW || intent.action == Intent.ACTION_EDIT ||
        intent.action == Intent.ACTION_SEND) setIntent(intent)
    super.onNewIntent(intent)
  }
  private fun leaveHome() {
    // A launcher sharing another app's task must not background that app.
    if (!isTaskRoot) finish() else moveTaskToBack(true)
  }
  override fun onWebViewCreate(webView: android.webkit.WebView) {
    super.onWebViewCreate(webView)
    onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("!window.dispatchEvent(new CustomEvent('officer:android-back',{cancelable:true}))") { handled ->
          if (handled != "true") leaveHome()
        }
      }
    })
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Apply system bars and IME insets once at the native content root. The editor
    // uses its actual viewport height, so the active cell stays above the keyboard.
    val content = findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }
}
