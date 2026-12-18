package dev.openiptv.tv

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.graphics.Color
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.annotation.OptIn
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

@OptIn(UnstableApi::class)
class MainActivity : ComponentActivity() {
    private var browser: WebView? = null
    private var playback: AndroidPlayer? = null
    private val management by lazy { AndroidRemoteServer(assets, ::send) }
    private var reply: JavaScriptReplyProxy? = null
    @Volatile private var editing = false
    private var keyboardVisible = false
    private var keyboardRequest = 0
    private var foreground = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val web = object : WebView(this) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean =
                dispatchRemoteKey(event) || super.dispatchKeyEvent(event)

            override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
                val connection = super.onCreateInputConnection(outAttrs) ?: return null
                return object : InputConnectionWrapper(connection, false) {
                    override fun performEditorAction(actionCode: Int): Boolean {
                        if (editing && actionCode in setOf(
                                EditorInfo.IME_ACTION_DONE, EditorInfo.IME_ACTION_SEARCH,
                                EditorInfo.IME_ACTION_GO, EditorInfo.IME_ACTION_SEND,
                            )
                        ) {
                            super.finishComposingText()
                            runOnUiThread { finishEditing(true) }
                            return true
                        }
                        return super.performEditorAction(actionCode)
                    }
                }
            }
        }
        browser = web
        web.isFocusable = true
        web.isFocusableInTouchMode = true
        ViewCompat.setOnApplyWindowInsetsListener(web) { _, insets ->
            val visible = insets.isVisible(WindowInsetsCompat.Type.ime())
            if (keyboardVisible && !visible && editing) finishEditing(false)
            keyboardVisible = visible
            insets
        }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            web.destroy()
            browser = null
            setContentView(TextView(this).apply {
                text = "Update Android System WebView in the emulator, then reopen OpenIPTV."
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.BLACK)
                textSize = 24f
                setPadding(48, 48, 48, 48)
            })
            return
        }

        val surface = PlayerView(this).apply {
            useController = false
            isFocusable = false
            descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
            setBackgroundColor(Color.BLACK)
        }
        playback = AndroidPlayer(this, surface, ::send)
        val frame = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(surface, FrameLayout.LayoutParams(-1, -1))
            addView(web, FrameLayout.LayoutParams(-1, -1))
        }
        setContentView(frame)

        web.setBackgroundColor(Color.TRANSPARENT)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        web.setInitialScale(0)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.webViewClient = AppWebViewClient(assets)
        WebViewCompat.addWebMessageListener(
            web,
            "OpenIPTVAndroid",
            setOf(APP_ORIGIN),
        ) { _, message, origin, isMainFrame, proxy ->
            if (isMainFrame && isAppOrigin(origin)) {
                try {
                    handle(JSONObject(message.data ?: ""), proxy)
                } catch (_: Exception) {
                    // Do not log bridge payloads or exception messages containing provider URLs.
                    val session = playback?.session ?: 0
                    send(
                        JSONObject().put("type", "player").put("session", session)
                            .put("event", "error").put("code", "ANDROID_COMMAND_FAILED"),
                    )
                }
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (reply == null) finish()
                else if (editing) finishEditing(false)
                else {
                    sendKey(10_009, "keydown")
                    sendKey(10_009, "keyup")
                }
            }
        })
        web.loadUrl(APP_PAGE)
        web.requestFocus()
    }

    private fun handle(command: JSONObject, proxy: JavaScriptReplyProxy) {
        val engine = playback ?: return
        when (command.optString("action")) {
            "ready" -> {
                reply = proxy
                send(JSONObject().put("type", "host").put("distribution", BuildConfig.DISTRIBUTION))
                send(JSONObject().put("type", "visibility").put("hidden", !foreground))
                engine.publishState()
            }
            "editing" -> setEditing(command.optBoolean("value"))
            "exit" -> finish()
            "privacy" -> startActivity(Intent(this, PrivacyActivity::class.java))
            "store" -> if (BuildConfig.DISTRIBUTION == "play") openStoreListing()
            "remote:start", "remote:stop", "remote:response" -> management.handle(command)
            "play" -> engine.play(command, foreground)
            "fit" -> engine.setFit(command.optString("fit"))
            "mute" -> engine.setMuted(command.optBoolean("muted"))
            "volume" -> {
                val direction = command.optDouble("delta")
                if (direction != 0.0) {
                    (getSystemService(AUDIO_SERVICE) as AudioManager).adjustStreamVolume(
                        AudioManager.STREAM_MUSIC,
                        if (direction > 0) AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER,
                        AudioManager.FLAG_SHOW_UI,
                    )
                }
            }
            else -> {
                if (command.optLong("session") != engine.session) return
                when (command.optString("action")) {
                    "quality" -> engine.setQuality(command)
                    "track" -> engine.selectTrack(
                        command.optString("kind"),
                        if (command.isNull("index")) null else command.optInt("index", -1),
                        command.optLong("revision", -1),
                    )
                    "stop" -> engine.stop()
                    "pause" -> engine.pause()
                    "resume" -> if (foreground) engine.resumePlayback()
                    "seek" -> engine.seek(command.optDouble("seconds"))
                    "suspend" -> engine.suspendPlayback()
                    "restore" -> if (foreground) engine.restore()
                }
            }
        }
    }

    private fun setEditing(value: Boolean) {
        if (editing == value) return
        editing = value
        val request = ++keyboardRequest
        val web = browser ?: return
        val keyboard = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        if (value) {
            web.post {
                if (editing && foreground && request == keyboardRequest) {
                    // Re-requesting WebView focus can move DOM focus back to its first control.
                    if (!web.hasFocus()) web.requestFocus()
                    keyboard.restartInput(web)
                    showKeyboard(web, keyboard, request)
                }
            }
        } else {
            keyboard.hideSoftInputFromWindow(web.windowToken, 0)
        }
    }

    private fun showKeyboard(
        web: WebView,
        keyboard: InputMethodManager,
        request: Int,
        attempt: Int = 0,
    ) {
        if (!editing || !foreground || request != keyboardRequest || browser !== web) return
        if (web.hasWindowFocus() && web.hasFocus()) {
            if (keyboard.isActive(web) && keyboard.isAcceptingText) {
                // OK and Search explicitly request editing, so a TV IME must not treat it as implicit.
                if (keyboard.showSoftInput(web, 0)) return
            }
        }
        if (attempt < 10) {
            web.postDelayed({ showKeyboard(web, keyboard, request, attempt + 1) }, 100)
        }
    }

    private fun finishEditing(confirmed: Boolean) {
        if (!editing) return
        setEditing(false)
        val code = if (confirmed) 65_376 else 65_385
        sendKey(code, "keydown")
        sendKey(code, "keyup")
    }

    private fun dispatchRemoteKey(event: KeyEvent): Boolean {
        if (reply == null) return false
        if (editing && event.keyCode in setOf(
                KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER,
            )
        ) return false
        val code = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> 37
            KeyEvent.KEYCODE_DPAD_UP -> 38
            KeyEvent.KEYCODE_DPAD_RIGHT -> 39
            KeyEvent.KEYCODE_DPAD_DOWN -> 40
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> 13
            KeyEvent.KEYCODE_CHANNEL_UP -> 427
            KeyEvent.KEYCODE_CHANNEL_DOWN -> 428
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> 10_252
            KeyEvent.KEYCODE_MEDIA_PLAY -> 415
            KeyEvent.KEYCODE_MEDIA_PAUSE -> 19
            KeyEvent.KEYCODE_MEDIA_STOP -> 413
            KeyEvent.KEYCODE_MEDIA_REWIND -> 412
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> 417
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> 10_232
            KeyEvent.KEYCODE_MEDIA_NEXT -> 10_233
            KeyEvent.KEYCODE_PROG_RED -> 403
            KeyEvent.KEYCODE_PROG_GREEN -> 404
            KeyEvent.KEYCODE_PROG_YELLOW -> 405
            KeyEvent.KEYCODE_PROG_BLUE -> 406
            KeyEvent.KEYCODE_ESCAPE -> 10_009
            else -> return false
        }
        if (event.action == KeyEvent.ACTION_DOWN || event.action == KeyEvent.ACTION_UP) {
            sendKey(
                code,
                if (event.action == KeyEvent.ACTION_DOWN) "keydown" else "keyup",
                event.repeatCount > 0,
            )
        }
        return true
    }

    private fun sendKey(code: Int, action: String, repeat: Boolean = false) {
        send(
            JSONObject().put("type", "key").put("code", code)
                .put("action", action).put("repeat", repeat),
        )
    }

    private fun send(message: JSONObject) {
        reply?.postMessage(message.toString())
    }

    // Play installs Play updates, so the app only opens its listing, with the web listing as a fallback.
    private fun openStoreListing() {
        for (address in listOf(
            "market://details?id=$packageName",
            "https://play.google.com/store/apps/details?id=$packageName",
        )) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address)))
                return
            } catch (_: ActivityNotFoundException) {
                // Try the next address.
            }
        }
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        browser?.resumeTimers()
        browser?.onResume()
        management.resume()
        playback?.restore()
        send(JSONObject().put("type", "visibility").put("hidden", false))
        hideSystemBars()
    }

    override fun onPause() {
        foreground = false
        finishEditing(false)
        management.suspend()
        send(JSONObject().put("type", "visibility").put("hidden", true))
        playback?.suspendPlayback()
        browser?.onPause()
        browser?.pauseTimers()
        super.onPause()
    }

    override fun onDestroy() {
        management.stop()
        reply = null
        playback?.stop()
        playback = null
        browser?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        browser = null
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.decorView.windowInsetsController?.apply {
                hide(WindowInsets.Type.systemBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
    }
}
