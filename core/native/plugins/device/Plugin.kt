/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * device plugin: android native implementation
 * matches core/native/plugins/device/index.js method names
 */

package com.dframework.native

import android.content.Context
import android.os.Build

class DevicePlugin(private val context: Context, private val bridge: Bridge) {
    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        when (method) {
            "name" -> bridge.resolve(callId, "${Build.MANUFACTURER} ${Build.MODEL}")
            "model" -> bridge.resolve(callId, Build.MODEL)
            "platform" -> bridge.resolve(callId, "android")
            else -> bridge.reject(callId, "device: unknown method $method")
        }
    }
}
