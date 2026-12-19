/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

package com.dframework.native

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import org.json.JSONObject

class HapticsPlugin(private val context: Context, private val bridge: Bridge) {
    private val vibrator: Vibrator? by lazy {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                manager?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
        } catch (e: Exception) {
            null
        }
    }

    fun handle(method: String, args: JSONObject, callId: String) {
        val vib = vibrator
        if (vib == null || !vib.hasVibrator()) {
            bridge.resolve(callId, false)
            return
        }

        try {
            when (method) {
                "impact" -> {
                    val style = args.optString("style", "medium")
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val effectId = when (style) {
                            "heavy" -> VibrationEffect.EFFECT_HEAVY_CLICK
                            "light", "soft" -> VibrationEffect.EFFECT_TICK
                            else -> VibrationEffect.EFFECT_CLICK
                        }
                        vib.vibrate(VibrationEffect.createPredefined(effectId))
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val duration = if (style == "heavy") 30L else if (style == "light") 10L else 20L
                        val amplitude = if (style == "heavy") 255 else if (style == "light") 80 else 160
                        vib.vibrate(VibrationEffect.createOneShot(duration, amplitude))
                    } else {
                        @Suppress("DEPRECATION")
                        vib.vibrate(20L)
                    }
                    bridge.resolve(callId, true)
                }

                "notification" -> {
                    val type = args.optString("type", "success")
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val effectId = when (type) {
                            "error" -> VibrationEffect.EFFECT_HEAVY_CLICK
                            "warning" -> VibrationEffect.EFFECT_DOUBLE_CLICK
                            else -> VibrationEffect.EFFECT_CLICK
                        }
                        vib.vibrate(VibrationEffect.createPredefined(effectId))
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val timings = when (type) {
                            "error" -> ERROR_TIMINGS
                            "warning" -> WARNING_TIMINGS
                            else -> SUCCESS_TIMINGS
                        }
                        val amplitudes = when (type) {
                            "error" -> ERROR_AMPLITUDES
                            "warning" -> WARNING_AMPLITUDES
                            else -> SUCCESS_AMPLITUDES
                        }
                        vib.vibrate(VibrationEffect.createWaveform(timings, amplitudes, -1))
                    } else {
                        val pattern = when (type) {
                            "error" -> ERROR_TIMINGS
                            "warning" -> WARNING_TIMINGS
                            else -> SUCCESS_TIMINGS
                        }
                        @Suppress("DEPRECATION")
                        vib.vibrate(pattern, -1)
                    }
                    bridge.resolve(callId, true)
                }

                "selection" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        vib.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vib.vibrate(VibrationEffect.createOneShot(10L, 80))
                    } else {
                        @Suppress("DEPRECATION")
                        vib.vibrate(10L)
                    }
                    bridge.resolve(callId, true)
                }

                "vibrate" -> {
                    val duration = args.optLong("duration", 40L).coerceAtLeast(1L)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vib.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE))
                    } else {
                        @Suppress("DEPRECATION")
                        vib.vibrate(duration)
                    }
                    bridge.resolve(callId, true)
                }

                else -> bridge.reject(callId, "haptics: unknown method $method")
            }
        } catch (e: Exception) {
            bridge.resolve(callId, false)
        }
    }

    companion object {
        private val ERROR_TIMINGS = longArrayOf(0, 40, 60, 40)
        private val WARNING_TIMINGS = longArrayOf(0, 30, 60, 30)
        private val SUCCESS_TIMINGS = longArrayOf(0, 20, 60, 20)

        private val ERROR_AMPLITUDES = intArrayOf(0, 255, 0, 255)
        private val WARNING_AMPLITUDES = intArrayOf(0, 200, 0, 200)
        private val SUCCESS_AMPLITUDES = intArrayOf(0, 160, 0, 160)
    }
}
