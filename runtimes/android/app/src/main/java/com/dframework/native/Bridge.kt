/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * bridge: android host dispatcher.
 * receives @JavascriptInterface postMessage(json) from the webview,
 * validates origin via the currentOrigin captured by WebViewClient.onPageStarted,
 * routes to the generated PluginRegistry, owns callbacks, per-call tokens and timeouts.
 */

package com.dframework.native

import android.content.Context
import android.webkit.WebView
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class Bridge(private val context: Context, private val webView: WebView) {
    var allowedOrigins: Set<String> = emptySet()
    var permissionRequester: ((permission: String, callback: (Boolean) -> Unit) -> Unit)? = null
    private val currentOrigin = AtomicReference<String>("")
    private val bridgeSecret = AtomicReference<String>(java.util.UUID.randomUUID().toString())
    private val previousSecret = AtomicReference<String>("")
    @Volatile private var originLatch = CountDownLatch(1)
    private val tokens: ConcurrentHashMap<String, String> = ConcurrentHashMap()
    private val timers: ConcurrentHashMap<String, Runnable> = ConcurrentHashMap()
    private val timeoutMs = 30000L
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val registry by lazy { PluginRegistry(context, this) }

    fun getBridgeSecret(): String {
        var secret = bridgeSecret.get()
        if (secret.isEmpty()) {
            secret = java.util.UUID.randomUUID().toString()
            bridgeSecret.set(secret)
        }
        return secret
    }

    fun resetOrigin() {
        currentOrigin.set("")
        originLatch = CountDownLatch(1)
        val current = bridgeSecret.get()
        if (current.isNotEmpty()) {
            previousSecret.set(current)
        }
        bridgeSecret.set(java.util.UUID.randomUUID().toString())
    }

    fun setCurrentOrigin(url: String) {
        val resolved = try {
            val uri = android.net.Uri.parse(url)
            val scheme = uri.scheme ?: ""
            val host = uri.host ?: ""
            val port = uri.port
            if (scheme.isNotEmpty() && host.isNotEmpty()) {
                if (port > 0) "$scheme://$host:$port" else "$scheme://$host"
            } else {
                url
            }
        } catch (e: Exception) {
            url
        }
        currentOrigin.set(resolved)
        originLatch.countDown()
    }

    @android.webkit.JavascriptInterface
    fun postMessage(json: String) {
        if (!originLatch.await(5, TimeUnit.SECONDS)) {
            Log.w("dstrn", "origin not captured within 5s")
            return
        }
        val origin = currentOrigin.get()
        if (!origin.startsWith("file:///android_asset/")) {
            val originAlt = origin.replace("10.0.2.2", "localhost")
            if (allowedOrigins.isNotEmpty() && !allowedOrigins.contains(origin) && !allowedOrigins.contains(originAlt)) {
                Log.w("dstrn", "origin rejected: $origin")
                return
            }
        }

        var callId = ""
        try {
            val msg = JSONObject(json)
            val secret = msg.optString("bridgeSecret", "")
            val expectedSecret = bridgeSecret.get()
            val prevSecret = previousSecret.get()
            if (expectedSecret.isNotEmpty() && secret != expectedSecret && (prevSecret.isEmpty() || secret != prevSecret)) {
                Log.w("dstrn", "origin rejected: unauthorized frame")
                return
            }

            val type = msg.optString("type", "")
            if (type == "log" || type == "error") {
                val messageText = msg.optString("message", "")
                if (type == "error") Log.e("dstrn", messageText) else Log.d("dstrn", messageText)
                return
            }

            val id = msg.optString("id", "")
            callId = id
            val token = msg.optString("token", "")
            val module = msg.optString("module", "")
            val method = msg.optString("method", "")
            val rawArgs = msg.optJSONArray("args")
            val args = if (rawArgs != null && rawArgs.length() > 0) {
                val first = rawArgs.opt(0)
                if (first is JSONObject) {
                    first
                } else {
                    val obj = JSONObject()
                    for (i in 0 until rawArgs.length()) {
                        obj.put("arg$i", rawArgs.opt(i))
                    }
                    obj
                }
            } else JSONObject()

            val oldRunnable = timers.remove(id)
            if (oldRunnable != null) {
                mainHandler.removeCallbacks(oldRunnable)
            }
            tokens[id] = token
            val timeoutRunnable = Runnable { runTimeout(id) }
            timers[id] = timeoutRunnable
            mainHandler.postDelayed(timeoutRunnable, timeoutMs)

            registry.dispatch(module, method, args, id)
        } catch (e: Exception) {
            Log.e("dstrn", "bridge error: ${e.message}")
            if (callId.isNotEmpty()) {
                reject(callId, e.message ?: "bridge error")
            }
        }
    }

    fun resolve(callId: String, result: Any?) {
        finish(callId, true, result)
    }

    fun reject(callId: String, error: String) {
        finish(callId, false, error)
    }

    private fun finish(callId: String, success: Boolean, result: Any?) {
        val runnable = timers.remove(callId)
        if (runnable != null) {
            mainHandler.removeCallbacks(runnable)
        }
        val token = tokens.remove(callId) ?: ""
        val payload = JSONObject()
            .put("id", callId)
            .put("token", token)
            .put("success", success)
            .put("result", result ?: JSONObject.NULL)
        val json = payload.toString()
        val escaped = json.replace("\\", "\\\\").replace("'", "\\'").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        val script = "window.__dstrnNativeResponse('$escaped');\n"
        mainHandler.post {
            webView.evaluateJavascript(script, null)
        }
    }

    private fun runTimeout(callId: String) {
        timers.remove(callId)
        val token = tokens.remove(callId) ?: return
        val payload = JSONObject()
            .put("id", callId)
            .put("token", token)
            .put("success", false)
            .put("result", "native: timed out after ${timeoutMs}ms")
        val json = payload.toString()
        val escaped = json.replace("\\", "\\\\").replace("'", "\\'").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        val script = "window.__dstrnNativeResponse('$escaped');\n"
        mainHandler.post {
            webView.evaluateJavascript(script, null)
        }
    }

    fun emit(event: String, data: Any?) {
        val payload = JSONObject()
            .put("event", event)
            .put("payload", data ?: JSONObject.NULL)
        val json = payload.toString()
        val escaped = json.replace("\\", "\\\\").replace("'", "\\'").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        val script = "window.__dstrnNativeEvent('$escaped');\n"
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            webView.evaluateJavascript(script, null)
        } else {
            mainHandler.post {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    fun registerNativeMethods() {
        var secret = bridgeSecret.get()
        if (secret.isEmpty()) {
            secret = java.util.UUID.randomUUID().toString()
            bridgeSecret.set(secret)
        }
        val mapping = PluginRegistry(context, this).nativeMethodsMapping()
        val script = "window.__dstrn_bridge_secret = '$secret';\nwindow.__dstrn_register_native_methods(${JSONObject(mapping)});\n"
        mainHandler.post {
            webView.evaluateJavascript(script, null)
        }
    }
}
