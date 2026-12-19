/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * notifications plugin: android native implementation
 * uses notification manager with a channel
 * matches core/native/plugins/notifications/index.js method names
 */

package com.dframework.native

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

class NotificationsPlugin(private val context: Context, private val bridge: Bridge) {
    private val channelId = "dstrn_notifications"
    private var counter = 0

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (mgr.getNotificationChannel(channelId) == null) {
            val channel = NotificationChannel(channelId, "dstrn", NotificationManager.IMPORTANCE_DEFAULT)
            mgr.createNotificationChannel(channel)
        }
    }

    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        when (method) {
            "requestPermission" -> {
                val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || enabled) {
                    bridge.resolve(callId, if (enabled) "granted" else "denied")
                } else {
                    val requester = bridge.permissionRequester
                    if (requester != null) {
                        requester(android.Manifest.permission.POST_NOTIFICATIONS) { granted ->
                            bridge.resolve(callId, if (granted) "granted" else "denied")
                        }
                    } else {
                        bridge.resolve(callId, "denied")
                    }
                }
            }
            "show" -> {
                ensureChannel()
                val title = args.optString("title", "")
                val body = args.optString("body", "")
                val requestedId = args.optString("id", "")
                val notificationId = if (requestedId.isEmpty()) counter++ else requestedId.hashCode()
                val id = if (requestedId.isEmpty()) "dstrn-$notificationId" else requestedId
                try {
                    val builder = NotificationCompat.Builder(context, channelId)
                        .setSmallIcon(android.R.drawable.ic_dialog_info)
                        .setContentTitle(title)
                        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                        .setAutoCancel(true)
                    if (body.isNotEmpty()) builder.setContentText(body)
                    NotificationManagerCompat.from(context).notify(notificationId, builder.build())
                    bridge.resolve(callId, id)
                } catch (e: SecurityException) {
                    bridge.reject(callId, "notifications: show denied: ${e.message}")
                }
            }
            "cancel" -> {
                val id = args.optString("id", "")
                if (id.isEmpty()) {
                    bridge.reject(callId, "notifications: cancel requires an id")
                    return
                }
                val autoId = if (id.startsWith("dstrn-")) id.removePrefix("dstrn-").toIntOrNull() else null
                NotificationManagerCompat.from(context).cancel(autoId ?: id.hashCode())
                bridge.resolve(callId, true)
            }
            else -> bridge.reject(callId, "notifications: unknown method $method")
        }
    }
}
