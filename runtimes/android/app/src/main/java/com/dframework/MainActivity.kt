/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

package com.dframework

import android.os.Bundle
import android.webkit.*
import android.util.Log
import android.os.Build
import android.content.Intent
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import android.graphics.Bitmap
import android.net.Uri
import com.dframework.native.Bridge

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var bridge: Bridge? = null
    private val pendingPermissionCallbacks = mutableListOf<(Boolean) -> Unit>()
    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val callbacks = pendingPermissionCallbacks.toList()
        pendingPermissionCallbacks.clear()
        callbacks.forEach { it(granted) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.colorBackground))
        val launchBackgroundCss = "(function(){var s=document.createElement('style');s.textContent='html{background-color:#0a0a0a!important}body{background-color:#0a0a0a!important}';(document.head||document.documentElement).appendChild(s);})();"
        setContentView(webView)

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = BuildConfig.DEBUG
            allowContentAccess = BuildConfig.DEBUG
            mixedContentMode = if (BuildConfig.DEBUG) WebSettings.MIXED_CONTENT_ALWAYS_ALLOW else WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = webView.settings.userAgentString + " dstrn-native/android"
        }

        val b = Bridge(this, webView)
        b.permissionRequester = { permission, callback ->
            runOnUiThread {
                pendingPermissionCallbacks.add(callback)
                try {
                    permissionLauncher.launch(permission)
                } catch (e: Exception) {
                    val callbacks = pendingPermissionCallbacks.toList()
                    pendingPermissionCallbacks.clear()
                    callbacks.forEach { it(false) }
                }
            }
        }
        b.allowedOrigins = setOf("http://localhost:8250", "http://10.0.2.2:8250")
        webView.addJavascriptInterface(b, "dstrnAndroid")
        this.bridge = b

        var polyfillSource = ""
        try {
            polyfillSource = assets.open("bridge.js").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            Log.e("dstrn", "failed to load polyfill: ${e.message}")
        }

        val androidNetworkPatch = """
            (function() {
                if (window.__dstrn_network_patched) return;
                window.__dstrn_network_patched = true;

                if (!document.querySelector('meta[name="viewport"]')) {
                    var meta = document.createElement('meta');
                    meta.name = 'viewport';
                    meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
                    if (document.head) document.head.appendChild(meta);
                }

                if (typeof window.fetch !== 'function') return;
                var _origFetch = window.fetch;
                window.fetch = function(url, opts) {
                    if (typeof url === 'string') {
                        url = url.replace('localhost', '10.0.2.2').replace('127.0.0.1', '10.0.2.2');
                    }
                    return _origFetch.call(window, url, opts);
                };
                var OldWebSocket = window.WebSocket;
                if (OldWebSocket) {
                    window.WebSocket = function(url, protocols) {
                        var targetUrl = url;
                        if (targetUrl.indexOf('localhost') !== -1 || targetUrl.indexOf('127.0.0.1') !== -1) {
                            targetUrl = targetUrl.replace('localhost', '10.0.2.2').replace('127.0.0.1', '10.0.2.2');
                        }
                        return new OldWebSocket(targetUrl, protocols);
                    };
                    window.WebSocket.prototype = OldWebSocket.prototype;
                    for (var key in OldWebSocket) {
                        if (OldWebSocket.hasOwnProperty(key)) window.WebSocket[key] = OldWebSocket[key];
                    }
                }
            })();
        """.trimIndent()

        polyfillSource = polyfillSource + "\n" + androidNetworkPatch

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val url = uri.toString()
                if (url.startsWith("file:///android_asset/")) {
                    return false
                }
                val scheme = uri.scheme ?: ""
                val host = uri.host ?: ""
                val port = uri.port
                val origin = if (scheme.isNotEmpty() && host.isNotEmpty()) {
                    if (port > 0) "$scheme://$host:$port" else "$scheme://$host"
                } else {
                    url
                }
                val originAlt = origin.replace("10.0.2.2", "localhost")
                val isAllowed = b.allowedOrigins.isEmpty() || b.allowedOrigins.contains(origin) || b.allowedOrigins.contains(originAlt)
                if (isAllowed) {
                    return false
                }
                try {
                    val intent = Intent(Intent.ACTION_VIEW, uri)
                    startActivity(intent)
                } catch (e: Exception) {
                    Log.e("dstrn", "failed to open external url: ${e.message}")
                }
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                if (url != null) {
                    b.resetOrigin()
                    b.setCurrentOrigin(url)
                }
                val secret = b.getBridgeSecret()
                val secretScript = if (secret.isNotEmpty()) "window.__dstrn_bridge_secret = '$secret';\n" else ""
                view?.evaluateJavascript(secretScript + polyfillSource, null)
                view?.evaluateJavascript(launchBackgroundCss, null)
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                val secret = b.getBridgeSecret()
                if (secret.isNotEmpty()) {
                    view?.evaluateJavascript("window.__dstrn_bridge_secret = '$secret';\n", null)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                view?.evaluateJavascript("window.__dstrn_network_patched ? 'true' : 'false'") { result ->
                    if (result != "\"true\"") {
                        view?.evaluateJavascript(polyfillSource, null)
                    }
                }
                view?.evaluateJavascript("window.__dstrn_initialized ? 'true' : 'false'") { result ->
                    if (result != "\"true\"") {
                        view?.evaluateJavascript(polyfillSource, null)
                    }
                }
                b.registerNativeMethods()
                Log.v("dstrn", "webview ready")
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                val url = request?.url?.toString() ?: ""
                Log.e("dstrn", "load failed: ${error?.description}")

                if (url.startsWith("http")) {
                    Log.v("dstrn", "attempting fallback")
                    view?.loadUrl("file:///android_asset/static/index.html")
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                return true
            }
        }

        val devUrl = if (BuildConfig.DEBUG) intent.getStringExtra("DSTRN_DEV_URL") else null
        val targetUrl = if (devUrl != null) {
            devUrl
        } else {
            try {
                resources.getString(R.string.dstrn_target_url)
            } catch (e: Exception) {
                "http://10.0.2.2:8250"
            }
        }

        if (targetUrl.isNotEmpty() && !targetUrl.contains("@@DSTRN")) {
            val u = Uri.parse(targetUrl)
            val s = u.scheme ?: ""
            val h = u.host ?: ""
            if (s.isNotEmpty() && h.isNotEmpty()) {
                val origin = if (u.port > 0) "$s://$h:${u.port}" else "$s://$h"
                b.allowedOrigins = b.allowedOrigins + origin + origin.replace("10.0.2.2", "localhost")
            }
        }

        val fallbackUrl = "file:///android_asset/static/index.html"

        if (targetUrl.isNotEmpty() && !targetUrl.contains("@@DSTRN")) {
            Log.v("dstrn", "loading remote: $targetUrl")
            webView.loadUrl(targetUrl)
        } else {
            Log.v("dstrn", "loading local fallback")
            webView.loadUrl(fallbackUrl)
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        val devUrl = if (BuildConfig.DEBUG) intent?.getStringExtra("DSTRN_DEV_URL") else null
        if (devUrl != null) {
            val u = Uri.parse(devUrl)
            val s = u.scheme ?: ""
            val h = u.host ?: ""
            if (s.isNotEmpty() && h.isNotEmpty()) {
                val origin = if (u.port > 0) "$s://$h:${u.port}" else "$s://$h"
                bridge?.let { br ->
                    br.allowedOrigins = br.allowedOrigins + origin + origin.replace("10.0.2.2", "localhost")
                }
            }
            Log.v("dstrn", "reloading: $devUrl")
            webView.loadUrl(devUrl)
        }
    }

    override fun onResume() {
        super.onResume()
        bridge?.emit("app:foreground", null)
    }

    override fun onPause() {
        super.onPause()
        bridge?.emit("app:background", null)
    }

    override fun onDestroy() {
        bridge?.emit("app:terminate", null)
        super.onDestroy()
    }
}
