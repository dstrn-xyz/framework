/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * storage plugin: android native implementation
 * backed by shared preferences
 * matches core/native/plugins/storage/index.js method names
 */

package com.dframework.native

import android.content.Context

class StoragePlugin(private val context: Context, private val bridge: Bridge) {
    private val prefs by lazy {
        context.getSharedPreferences("dstrn_storage", Context.MODE_PRIVATE)
    }

    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        val key = args.optString("key", "")
        when (method) {
            "set" -> {
                prefs.edit().putString(key, args.optString("value", "")).apply()
                bridge.resolve(callId, true)
            }
            "get" -> {
                bridge.resolve(callId, prefs.getString(key, null))
            }
            "remove" -> {
                prefs.edit().remove(key).apply()
                bridge.resolve(callId, true)
            }
            else -> bridge.reject(callId, "storage: unknown method $method")
        }
    }
}
