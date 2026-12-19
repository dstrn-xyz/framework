/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * auth plugin: android native implementation
 * session id is stored in encrypted shared preferences, db in plain prefs
 * matches core/native/plugins/auth/index.js method names
 */

package com.dframework.native

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class AuthPlugin(private val context: Context, private val bridge: Bridge) {
    private val encryptedPrefs by lazy {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "dstrn_secure",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        when (method) {
            "setSession" -> {
                val id = args.optString("id", "")
                if (id.isEmpty()) {
                    bridge.reject(callId, "auth: invalid session id")
                } else {
                    encryptedPrefs.edit().putString("dstrn.session.id", id).apply()
                    bridge.resolve(callId, true)
                }
            }
            "getSession" -> {
                bridge.resolve(callId, encryptedPrefs.getString("dstrn.session.id", null))
            }
            "clearSession" -> {
                encryptedPrefs.edit().remove("dstrn.session.id").apply()
                bridge.resolve(callId, true)
            }
            "db_get" -> {
                val prefs = context.getSharedPreferences("dstrn_db", Context.MODE_PRIVATE)
                bridge.resolve(callId, prefs.getString(args.optString("key", ""), null))
            }
            "db_set" -> {
                val prefs = context.getSharedPreferences("dstrn_db", Context.MODE_PRIVATE)
                prefs.edit().putString(args.optString("key", ""), args.optString("value", "")).apply()
                bridge.resolve(callId, true)
            }
            else -> bridge.reject(callId, "auth: unknown method $method")
        }
    }
}
