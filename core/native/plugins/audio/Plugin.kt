/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * audio plugin: android native implementation
 * single url load, mediaplayer with setRate (preservePitch via PlaybackParams)
 * matches core/native/plugins/audio/index.js method names
 */

package com.dframework.native

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat

class AudioPlugin(private val context: Context, private val bridge: Bridge) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var mediaSession: MediaSessionCompat? = null

    private fun ensureSession() {
        if (mediaSession == null) {
            try {
                mediaSession = MediaSessionCompat(context, "dstrn_audio").apply {
                    isActive = true
                }
            } catch (e: Exception) {
                mediaSession = null
            }
        }
    }

    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        when (method) {
            "load" -> {
                val url = args.optString("url", "")
                if (url.isEmpty()) {
                    bridge.reject(callId, "audio: load requires a url string")
                    return
                }
                mainHandler.post {
                    try {
                        player?.release()
                        player = MediaPlayer().apply {
                            setAudioAttributes(
                                AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_MEDIA)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                    .build()
                            )
                            setDataSource(context, Uri.parse(url))
                            setOnPreparedListener {
                                ensureSession()
                                bridge.resolve(callId, true)
                            }
                            setOnErrorListener { _, what, extra ->
                                bridge.reject(callId, "audio: load failed (code $what, extra $extra)")
                                true
                            }
                            prepareAsync()
                        }
                    } catch (e: Exception) {
                        bridge.reject(callId, "audio: load failed: ${e.message}")
                    }
                }
            }
            "play" -> mainHandler.post {
                try {
                    player?.start(); bridge.resolve(callId, true)
                } catch (e: Exception) {
                    bridge.resolve(callId, false)
                }
            }
            "pause" -> mainHandler.post {
                try {
                    player?.pause(); bridge.resolve(callId, true)
                } catch (e: Exception) {
                    bridge.resolve(callId, false)
                }
            }
            "resume" -> mainHandler.post {
                try {
                    player?.start(); bridge.resolve(callId, true)
                } catch (e: Exception) {
                    bridge.resolve(callId, false)
                }
            }
            "seek" -> {
                val seconds = args.optDouble("seconds", 0.0)
                mainHandler.post {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            player?.seekTo((seconds * 1000).toLong(), MediaPlayer.SEEK_CLOSEST)
                        } else {
                            player?.seekTo((seconds * 1000).toLong().coerceIn(0L, Int.MAX_VALUE.toLong()).toInt())
                        }
                        bridge.resolve(callId, true)
                    } catch (e: Exception) {
                        bridge.resolve(callId, false)
                    }
                }
            }
            "stop" -> mainHandler.post {
                try {
                    player?.stop()
                } catch (_: Exception) {}
                player?.release()
                player = null
                bridge.resolve(callId, true)
            }
            "setRate" -> {
                val rate = args.optDouble("rate", Double.NaN)
                val preservePitch = args.optBoolean("preservePitch", false)
                if (rate.isNaN() || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                    bridge.reject(callId, "audio: setRate requires a rate value and api 23+")
                    return
                }
                mainHandler.post {
                    try {
                        val params = player?.playbackParams ?: PlaybackParams()
                        params.speed = rate.toFloat()
                        params.pitch = if (preservePitch) 1.0f else rate.toFloat()
                        player?.playbackParams = params
                        bridge.resolve(callId, true)
                    } catch (e: Exception) {
                        bridge.resolve(callId, false)
                    }
                }
            }
            "setMetadata" -> {
                ensureSession()
                val title = args.optString("title", "")
                val artist = args.optString("artist", "")
                val album = args.optString("album", "")
                val durationMs = (args.optDouble("duration", 0.0) * 1000).toLong()
                val artwork = args.optString("artwork", "")
                try {
                    val builder = MediaMetadataCompat.Builder()
                    if (title.isNotEmpty()) builder.putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                    if (artist.isNotEmpty()) builder.putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
                    if (album.isNotEmpty()) builder.putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
                    if (durationMs > 0L) builder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
                    if (artwork.isNotEmpty()) builder.putString(MediaMetadataCompat.METADATA_KEY_ART_URI, artwork)
                    mediaSession?.setMetadata(builder.build())
                    bridge.resolve(callId, true)
                } catch (e: Exception) {
                    bridge.resolve(callId, true)
                }
            }
            else -> bridge.reject(callId, "audio: unknown method $method")
        }
    }
}
