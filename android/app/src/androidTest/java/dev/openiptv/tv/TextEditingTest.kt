package dev.openiptv.tv

import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TextEditingTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var activity: MainActivity
    private lateinit var browser: WebView
    private lateinit var keyboard: InputMethodManager

    @Before
    fun openApp() {
        val power = instrumentation.targetContext.getSystemService(Context.POWER_SERVICE) as PowerManager
        assertTrue("Wake and unlock the TV emulator before running text input tests", power.isInteractive)
        activity = instrumentation.startActivitySync(
            Intent(instrumentation.targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        ) as MainActivity
        instrumentation.runOnMainSync {
            browser = findWebView(activity.window.decorView) ?: error("The app must contain its WebView")
            keyboard = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        }
        await("The bundled app must initialize the Android bridge") {
            javascript(
                """Boolean(window.OpenIPTVAndroid &&
                    typeof window.OpenIPTVAndroid.onmessage === "function" &&
                    document.readyState === "complete" &&
                    document.querySelector("#root").childElementCount)""",
            ) == "true"
        }
    }

    @After
    fun closeApp() {
        if (::activity.isInitialized) instrumentation.runOnMainSync { activity.finish() }
    }

    @Test
    fun navigationFocusDoesNotOpenTheKeyboard() {
        mountField("text")
        assertEquals("true", javascript("document.activeElement.readOnly"))
        assertKeyboardStaysHidden(300)
    }

    @Test
    fun editableFieldsConnectToTheImeAndAcceptText() {
        for (type in listOf("url", "text", "password", "search")) {
            mountField(type)
            activateField()
            await("The $type field must connect to Android text input") { acceptsText() }
            await("The $type field must display the native keyboard") {
                assertEquals(
                    "The $type field must retain DOM focus while the keyboard opens",
                    JSONObject.quote("ime-test-field"),
                    javascript("document.activeElement.id"),
                )
                keyboardVisible()
            }
            // The IME owns another window, whose input setup can outlast the first visible inset.
            instrumentation.uiAutomation.waitForIdle(500, 5_000)
            commitText("openiptv94")
            await(
                "The $type field must receive the entered text",
                detail = { javascript("""JSON.stringify({
                    focused: document.activeElement.id,
                    value: document.getElementById("ime-test-field").value
                })""") },
            ) {
                javascript("""document.getElementById("ime-test-field").value""") ==
                    JSONObject.quote("openiptv94")
            }
            javascript(
                """(() => {
                    const field = document.getElementById("ime-test-field");
                    field.blur();
                    field.remove();
                })()""",
            )
            await("Leaving the $type field must dismiss the keyboard") { !keyboardVisible() }
        }
    }

    @Test
    fun cancellingBeforeTheInputConnectionIsReadyDoesNotReopenTheKeyboard() {
        mountField("text")
        javascript(
            """(() => {
                const field = document.getElementById("ime-test-field");
                field.readOnly = false;
                field.blur();
                field.focus();
                field.readOnly = true;
                field.blur();
            })()""",
        )
        assertKeyboardStaysHidden(1500)
    }

    private fun mountField(type: String) {
        // Temporary fields use the bundled app's focus bridge without changing saved playlists.
        javascript(
            """(() => {
                document.getElementById("ime-test-field")?.remove();
                const field = document.createElement("input");
                field.id = "ime-test-field";
                field.type = ${JSONObject.quote(type)};
                field.autocomplete = "off";
                field.spellcheck = false;
                field.readOnly = true;
                field.style.cssText = "position:fixed;top:20px;left:20px;z-index:2147483647";
                document.body.appendChild(field);
                field.focus();
            })()""",
        )
        assertEquals(
            JSONObject.quote("ime-test-field"),
            javascript("document.activeElement.id"),
        )
        await("Navigation focus must leave the keyboard closed") { !keyboardVisible() }
    }

    private fun activateField() {
        javascript(
            """(() => {
                const field = document.getElementById("ime-test-field");
                field.readOnly = false;
                field.blur();
                field.focus();
            })()""",
        )
    }

    private fun commitText(value: String) {
        val connection = AtomicReference<InputConnection>()
        instrumentation.runOnMainSync {
            connection.set(browser.onCreateInputConnection(EditorInfo()))
        }
        val input = connection.get()
        assertTrue("The native editor must expose an input connection", input != null)
        val completed = CountDownLatch(1)
        var accepted = false
        // Shell key injection can be consumed by the IME before reaching the editor.
        (input.handler ?: browser.handler).post {
            accepted = input.commitText(value, 1)
            completed.countDown()
        }
        assertTrue("The input connection must answer", completed.await(5, TimeUnit.SECONDS))
        assertTrue("The input connection must accept the entered text", accepted)
    }

    private fun acceptsText(): Boolean {
        var accepting = false
        instrumentation.runOnMainSync {
            accepting = keyboard.isActive(browser) && keyboard.isAcceptingText
        }
        return accepting
    }

    private fun keyboardVisible(): Boolean {
        var visible = false
        instrumentation.runOnMainSync {
            visible = ViewCompat.getRootWindowInsets(browser)
                ?.isVisible(WindowInsetsCompat.Type.ime()) == true
        }
        return visible
    }

    private fun assertKeyboardStaysHidden(milliseconds: Long) {
        val deadline = SystemClock.uptimeMillis() + milliseconds
        do {
            assertFalse("A cancelled or navigation only field must not open the keyboard", keyboardVisible())
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
    }

    private fun await(
        message: String,
        detail: (() -> String)? = null,
        condition: () -> Boolean,
    ) {
        val deadline = SystemClock.uptimeMillis() + 10_000
        while (SystemClock.uptimeMillis() < deadline) {
            if (condition()) return
            SystemClock.sleep(50)
        }
        assertTrue(detail?.let { "$message (${it()})" } ?: message, condition())
    }

    private fun javascript(source: String): String {
        val completed = CountDownLatch(1)
        val result = AtomicReference<String>()
        instrumentation.runOnMainSync {
            browser.evaluateJavascript(source) {
                result.set(it)
                completed.countDown()
            }
        }
        assertTrue("WebView must answer the test script", completed.await(5, TimeUnit.SECONDS))
        return result.get()
    }

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) {
                findWebView(view.getChildAt(index))?.let { return it }
            }
        }
        return null
    }
}
