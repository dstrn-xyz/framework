/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * crypto plugin: android native implementation
 * ecdsa p256 sha256 via the android keystore
 * private key never leaves the keystore
 * matches core/native/plugins/crypto/index.js method names
 */

package com.dframework.native

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import kotlin.math.max

class CryptoPlugin(private val context: Context, private val bridge: Bridge) {
    private val algorithm = "ECDSA-P256-SHA256"
    private val keyAlias = "dstrn_crypto_main_key"

    private fun ensureKey() {
        val ks = KeyStore.getInstance("AndroidKeyStore")
        ks.load(null)
        if (!ks.containsAlias(keyAlias)) {
            val gen = java.security.KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            gen.initialize(
                KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                    .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build()
            )
            gen.generateKeyPair()
        }
    }

    private fun rawPublicKey(pubKey: java.security.PublicKey): ByteArray {
        val ecPub = pubKey as java.security.interfaces.ECPublicKey
        val w = ecPub.w
        val x = w.affineX.toByteArray()
        val y = w.affineY.toByteArray()
        val xPadded = ByteArray(32)
        val yPadded = ByteArray(32)
        val xStart = kotlin.math.max(0, x.size - 32)
        val yStart = kotlin.math.max(0, y.size - 32)
        System.arraycopy(x, xStart, xPadded, 32 - (x.size - xStart), x.size - xStart)
        System.arraycopy(y, yStart, yPadded, 32 - (y.size - yStart), y.size - yStart)
        val out = ByteArray(65)
        out[0] = 0x04
        System.arraycopy(xPadded, 0, out, 1, 32)
        System.arraycopy(yPadded, 0, out, 33, 32)
        return out
    }

    private fun parseRawPublicKey(raw: ByteArray): java.security.PublicKey {
        if (raw.size != 65 || raw[0] != 0x04.toByte()) {
            throw IllegalArgumentException("invalid raw ec p256 public key (expected 65 bytes with 0x04 prefix)")
        }
        val x = BigInteger(1, raw.copyOfRange(1, 33))
        val y = BigInteger(1, raw.copyOfRange(33, 65))
        val kf = KeyFactory.getInstance("EC")
        val spec = ECPublicKeySpec(ECPoint(x, y), ecP256Params())
        return kf.generatePublic(spec)
    }

    private fun ecP256Params(): ECParameterSpec {
        val params = java.security.AlgorithmParameters.getInstance("EC")
        params.init(java.security.spec.ECGenParameterSpec("secp256r1"))
        return params.getParameterSpec(ECParameterSpec::class.java)
    }

    private fun rawToDer(raw: ByteArray): ByteArray {
        if (raw.size != 64) return raw
        fun encodeInt(bytes: ByteArray, start: Int): ByteArray {
            var i = 0
            while (i < 31 && bytes[start + i] == 0.toByte()) i++
            val trimmedLen = 32 - i
            val needsPadding = (bytes[start + i].toInt() and 0x80) != 0
            val len = if (needsPadding) trimmedLen + 1 else trimmedLen
            val out = ByteArray(2 + len)
            out[0] = 0x02
            out[1] = len.toByte()
            val destPos = if (needsPadding) { out[2] = 0; 3 } else 2
            System.arraycopy(bytes, start + i, out, destPos, trimmedLen)
            return out
        }
        val r = encodeInt(raw, 0)
        val s = encodeInt(raw, 32)
        val out = ByteArray(2 + r.size + s.size)
        out[0] = 0x30
        out[1] = (r.size + s.size).toByte()
        System.arraycopy(r, 0, out, 2, r.size)
        System.arraycopy(s, 0, out, 2 + r.size, s.size)
        return out
    }

    fun handle(method: String, args: org.json.JSONObject, callId: String) {
        try {
            when (method) {
                "generate" -> {
                    ensureKey()
                    val ks = KeyStore.getInstance("AndroidKeyStore")
                    ks.load(null)
                    val pubKey = ks.getCertificate(keyAlias).publicKey
                    val res = org.json.JSONObject()
                    res.put("publicKey", Base64.encodeToString(rawPublicKey(pubKey), Base64.NO_WRAP))
                    res.put("algorithm", algorithm)
                    bridge.resolve(callId, res)
                }
                "sign" -> {
                    ensureKey()
                    val data = Base64.decode(args.optString("data", ""), Base64.DEFAULT)
                    val ks = KeyStore.getInstance("AndroidKeyStore")
                    ks.load(null)
                    val privateKey = ks.getKey(keyAlias, null) as java.security.PrivateKey
                    val s = Signature.getInstance("SHA256withECDSA")
                    s.initSign(privateKey)
                    s.update(data)
                    val res = org.json.JSONObject()
                    res.put("signature", Base64.encodeToString(s.sign(), Base64.NO_WRAP))
                    res.put("algorithm", algorithm)
                    bridge.resolve(callId, res)
                }
                "verify" -> {
                    ensureKey()
                    val data = Base64.decode(args.optString("data", ""), Base64.DEFAULT)
                    val rawSignature = Base64.decode(args.optString("signature", ""), Base64.DEFAULT)
                    val signature = if (rawSignature.size == 64) rawToDer(rawSignature) else rawSignature
                    val publicKeyB64 = args.optString("publicKey", "")
                    val pubRaw = Base64.decode(publicKeyB64, Base64.DEFAULT)
                    val pubKey = try { parseRawPublicKey(pubRaw) }
                        catch (e: Exception) {
                            bridge.resolve(callId, false)
                            return
                        }
                    val s = Signature.getInstance("SHA256withECDSA")
                    s.initVerify(pubKey)
                    s.update(data)
                    bridge.resolve(callId, s.verify(signature))
                }
                "digest" -> {
                    val data = Base64.decode(args.optString("data", ""), Base64.DEFAULT)
                    val algo = args.optString("algo", "SHA-256").replace("-", "")
                    val hash = MessageDigest.getInstance(algo).digest(data)
                    bridge.resolve(callId, Base64.encodeToString(hash, Base64.NO_WRAP))
                }
                "export" -> {
                    ensureKey()
                    val ks = KeyStore.getInstance("AndroidKeyStore")
                    ks.load(null)
                    val pubKey = ks.getCertificate(keyAlias).publicKey
                    val res = org.json.JSONObject()
                    res.put("publicKey", Base64.encodeToString(rawPublicKey(pubKey), Base64.NO_WRAP))
                    res.put("algorithm", algorithm)
                    bridge.resolve(callId, res)
                }
                "import" -> {
                    bridge.resolve(callId, true)
                }
                else -> bridge.reject(callId, "crypto: unknown method $method")
            }
        } catch (e: Exception) {
            bridge.reject(callId, "crypto: $method failed: ${e.message}")
        }
    }
}
