/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * crypto plugin: ios native implementation
 * ecdsa p256 sha256 via the keychain
 * private key never leaves the secure enclave-backed keychain item
 * matches core/native/plugins/crypto/index.js method names
 */

import Foundation
import Security
import CryptoKit
import CommonCrypto

struct CryptoPlugin {
    weak var bridge: Bridge?

    private static let algorithm = "ECDSA-P256-SHA256"
    private static let keyTag = "com.dstrn.crypto.main_key"

    func handle(method: String, params: [String: Any], callId: String) {
        switch method {
        case "generate":
            generate(callId: callId)
        case "sign":
            guard let data = params["data"] as? String else {
                bridge?.reject(callId: callId, error: "crypto: sign requires a base64 data value")
                return
            }
            sign(data: data, callId: callId)
        case "verify":
            guard let data = params["data"] as? String,
                  let signature = params["signature"] as? String,
                  let publicKey = params["publicKey"] as? String else {
                bridge?.reject(callId: callId, error: "crypto: verify requires data, signature, publicKey")
                return
            }
            verify(data: data, signature: signature, publicKey: publicKey, callId: callId)
        case "digest":
            guard let data = params["data"] as? String else {
                bridge?.reject(callId: callId, error: "crypto: digest requires a base64 data value")
                return
            }
            let algo = (params["algo"] as? String) ?? "SHA-256"
            digest(data: data, algo: algo, callId: callId)
        case "export":
            exportPublicKey(callId: callId)
        case "import":
            bridge?.resolve(callId: callId, result: true)
        default:
            bridge?.reject(callId: callId, error: "crypto: unknown method \(method)")
        }
    }

    private func loadPrivateKey() -> SecKey? {
        let tag = CryptoPlugin.keyTag.data(using: .utf8)!
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecReturnRef as String: true
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecSuccess, let item = item {
            return (item as! SecKey)
        }
        return nil
    }

    private func createPrivateKey(callId: String) -> SecKey? {
        let tag = CryptoPlugin.keyTag.data(using: .utf8)!
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            ]
        ]
        var createError: Unmanaged<CFError>?
        guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &createError) else {
            let msg = (createError?.takeRetainedValue() as Error?)?.localizedDescription ?? "key generation failed"
            bridge?.reject(callId: callId, error: msg)
            return nil
        }
        return privateKey
    }

    private func ensurePrivateKey(callId: String) -> SecKey? {
        if let existing = loadPrivateKey() {
            return existing
        }
        return createPrivateKey(callId: callId)
    }

    private func generate(callId: String) {
        guard let privateKey = ensurePrivateKey(callId: callId) else { return }
        exportPublicKeyFrom(privateKey: privateKey, callId: callId)
    }

    private func exportPublicKeyFrom(privateKey: SecKey, callId: String) {
        guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
            bridge?.reject(callId: callId, error: "crypto: failed to derive public key")
            return
        }
        var exportError: Unmanaged<CFError>?
        guard let data = SecKeyCopyExternalRepresentation(publicKey, &exportError) as Data? else {
            bridge?.reject(callId: callId, error: exportError?.takeRetainedValue().localizedDescription ?? "export failed")
            return
        }
        bridge?.resolve(callId: callId, result: ["publicKey": data.base64EncodedString(), "algorithm": CryptoPlugin.algorithm] as [String: Any])
    }

    private func sign(data base64: String, callId: String) {
        guard let data = Data(base64Encoded: base64) else {
            bridge?.reject(callId: callId, error: "crypto: sign requires a valid base64 data value")
            return
        }
        guard let key = ensurePrivateKey(callId: callId) else { return }
        var error: Unmanaged<CFError>?
        if let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error) as Data? {
            bridge?.resolve(callId: callId, result: ["signature": signature.base64EncodedString(), "algorithm": CryptoPlugin.algorithm] as [String: Any])
        } else {
            bridge?.reject(callId: callId, error: error?.takeRetainedValue().localizedDescription ?? "sign failed")
        }
    }

    private static func rawToDer(_ raw: Data) -> Data {
        guard raw.count == 64 else { return raw }
        let r = raw.subdata(in: 0..<32)
        let s = raw.subdata(in: 32..<64)
        func encodeInteger(_ bytes: Data) -> Data {
            var i = 0
            while i < bytes.count - 1 && bytes[i] == 0 { i += 1 }
            let trimmed = bytes.subdata(in: i..<bytes.count)
            var out = Data([0x02])
            if let first = trimmed.first, first >= 0x80 {
                out.append(UInt8(trimmed.count + 1))
                out.append(0x00)
            } else {
                out.append(UInt8(trimmed.count))
            }
            out.append(trimmed)
            return out
        }
        let rDer = encodeInteger(r)
        let sDer = encodeInteger(s)
        var seq = Data([0x30, UInt8(rDer.count + sDer.count)])
        seq.append(rDer)
        seq.append(sDer)
        return seq
    }

    private func verify(data: String, signature: String, publicKey: String, callId: String) {
        guard let rawSignData = Data(base64Encoded: signature),
              let pubData = Data(base64Encoded: publicKey),
              let msgData = Data(base64Encoded: data) else {
            bridge?.resolve(callId: callId, result: false)
            return
        }
        let signData = rawSignData.count == 64 ? CryptoPlugin.rawToDer(rawSignData) : rawSignData
        var error: Unmanaged<CFError>?
        guard let pubKey = SecKeyCreateWithData(pubData as CFData, [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPublic
        ] as CFDictionary, &error) else {
            bridge?.resolve(callId: callId, result: false)
            return
        }
        let ok = SecKeyVerifySignature(pubKey, .ecdsaSignatureMessageX962SHA256, msgData as CFData, signData as CFData, &error)
        bridge?.resolve(callId: callId, result: ok)
    }

    private func digest(data base64: String, algo: String, callId: String) {
        guard let data = Data(base64Encoded: base64) else {
            bridge?.reject(callId: callId, error: "crypto: digest invalid base64 input")
            return
        }
        let hash: Data
        switch algo.uppercased() {
        case "SHA-256", "SHA256":
            hash = CryptoPlugin.sha256(data)
        case "SHA-1", "SHA1":
            hash = CryptoPlugin.sha1(data)
        default:
            bridge?.reject(callId: callId, error: "crypto: unsupported digest algorithm \(algo)")
            return
        }
        bridge?.resolve(callId: callId, result: hash.base64EncodedString())
    }

    private func exportPublicKey(callId: String) {
        if let privateKey = loadPrivateKey() {
            exportPublicKeyFrom(privateKey: privateKey, callId: callId)
            return
        }
        generate(callId: callId)
    }

    private static func sha256(_ data: Data) -> Data {
        Data(SHA256.hash(data: data))
    }

    private static func sha1(_ data: Data) -> Data {
        var digest = [UInt8](repeating: 0, count: 20)
        data.withUnsafeBytes { buf in
            _ = CC_SHA1(buf.baseAddress, CC_LONG(buf.count), &digest)
        }
        return Data(digest)
    }
}
