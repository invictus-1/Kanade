// SPDX-License-Identifier: GPL-3.0-only
package app.kanade.player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject

/**
 * The page reaches the phone as window.KanadePhone (src/phone.ts); answers and news go back through
 * window.__kanadePhone(json).
 */
class MainActivity : TauriActivity() {
  private lateinit var files: Files
  private var updater: Updater? = null
  private var web: WebView? = null
  @Volatile private var insets = "0,0,0,0"
  /** The playing screen is open, without the system's bars. */
  private var staged = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Pickers answer to the copy of the app that asked, so they are registered before it starts.
    files = Files(this, ::tell)
    files.unpack()
    super.onCreate(savedInstanceState)
    // The volume keys change the music, also before the first note.
    volumeControlStream = AudioManager.STREAM_MUSIC
    val noisy = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    if (Build.VERSION.SDK_INT >= 33) registerReceiver(unplugged, noisy, Context.RECEIVER_NOT_EXPORTED)
    else @Suppress("UnspecifiedRegisterReceiverFlag") registerReceiver(unplugged, noisy)
    if (savedInstanceState == null) files.opened(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    files.opened(intent)
  }

  override fun onResume() { super.onResume(); updater?.resumed(true) }
  override fun onPause() { updater?.resumed(false); super.onPause() }
  override fun onDestroy() {
    updater?.unregister()
    unregisterReceiver(unplugged)
    super.onDestroy()
  }

  /** Headphones pulled out: the song stops instead of going on aloud. */
  private val unplugged = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) = tell(JSONObject().put("kind", "quiet"))
  }

  /** A call, or another app that starts to play: the song stops. For a short sound Android only turns it down. */
  private val focus by lazy {
    AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
      .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) tell(JSONObject().put("kind", "quiet")) }
      .build()
  }

  private fun tell(o: JSONObject) {
    val js = "window.__kanadePhone && window.__kanadePhone(${JSONObject.quote(o.toString())})"
    runOnUiThread { web?.evaluateJavascript(js, null) }
  }

  override fun onWebViewCreate(webView: WebView) {
    OldWebView.tell(this, webView)
    web = webView
    updater = Updater(this, ::tell).also {
      if (it.debug) it.testFeed = intent?.getStringExtra("kanade-update-feed")
      it.register()
    }
    webView.addJavascriptInterface(Bridge(), "KanadePhone")
    // The page draws to the edges and leaves room for the camera and the system's bars itself.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, all ->
      // Before Android 11, bars that are hidden still count.
      val gone = staged && Build.VERSION.SDK_INT < 30
      val i = all.getInsets(WindowInsetsCompat.Type.displayCutout() or if (gone) 0 else WindowInsetsCompat.Type.systemBars())
      val d = resources.displayMetrics.density
      insets = listOf(i.top, i.right, i.bottom, i.left).joinToString(",") { Math.round(it / d).toString() }
      tell(JSONObject().put("kind", "insets").put("insets", insets))
      all
    }
    // Back belongs to the page: it closes what is open or goes to the screen before. On the first screen it
    // answers false, and Kanade goes to the background, with whatever it is still copying.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("(window.__kanadeBack ? window.__kanadeBack() : false) === true") { handled ->
          if (handled != "true") moveTaskToBack(true)
        }
      }
    })
  }

  inner class Bridge {
    /** Space the camera and the system's bars take: top, right, bottom, left. */
    @JavascriptInterface fun insets(): String = insets
    @JavascriptInterface fun songsFolder(): String = files.songs.path
    /** A song Kanade was opened with, once; empty if none. */
    @JavascriptInterface fun openedWith(): String = files.takeOpened()
    @JavascriptInterface fun addSongs() = runOnUiThread { files.pickSongs() }
    @JavascriptInterface fun addFolder() = runOnUiThread { files.pickFolder() }
    /** Takes songs or folders out of Kanade's own folder. True if they are gone. */
    @JavascriptInterface fun remove(path: String): Boolean = files.remove(path)

    /** Kanade's licence and those of everything in it. */
    @JavascriptInterface fun licences(): String = assets.open("licences.txt").bufferedReader().use { it.readText() }

    /** The playing screen: lying on its side, without the system's bars. */
    @JavascriptInterface fun stage(on: Boolean) = runOnUiThread {
      requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      val bars = WindowCompat.getInsetsController(window, window.decorView)
      bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (on) {
        bars.hide(WindowInsetsCompat.Type.systemBars())
      } else {
        bars.show(WindowInsetsCompat.Type.systemBars())
      }
      staged = on
      web?.let { ViewCompat.requestApplyInsets(it) }
    }

    /** The screen stays on, or goes dark as Android's settings say. */
    @JavascriptInterface fun awake(on: Boolean) = runOnUiThread {
      if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    @JavascriptInterface fun sound(on: Boolean) {
      val audio = getSystemService(AudioManager::class.java)
      if (on) audio.requestAudioFocus(focus) else audio.abandonAudioFocusRequest(focus)
    }

    /** Dark or light icons in the system's bars, to go with the theme. */
    @JavascriptInterface fun lightBars(light: Boolean) = runOnUiThread {
      WindowCompat.getInsetsController(window, window.decorView).let {
        it.isAppearanceLightStatusBars = light
        it.isAppearanceLightNavigationBars = light
      }
    }

    @JavascriptInterface fun checkUpdate() { updater?.check() }
    @JavascriptInterface fun installUpdate() { updater?.install() }
    @JavascriptInterface fun openReleasePage(url: String) { updater?.open(url) }
  }
}
