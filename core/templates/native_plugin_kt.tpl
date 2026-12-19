package com.dframework.native.plugins

import android.content.Context
import org.json.JSONObject

class {className}Plugin(private val context: Context, private val bridge: Bridge) {
    fun handle(method: String, args: JSONObject, callId: String) {
        when (method) {
            "hello" -> {
                val msg = args.optString("msg", "")
                bridge.resolve(callId, "hello from android: $msg")
            }
            else -> bridge.reject(callId, "unknown method: $method")
        }
    }
}