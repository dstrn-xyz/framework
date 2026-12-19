/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * auth plugin: ios native implementation
 * session id is stored in the keychain, the db key/value store in user defaults
 * matches core/native/plugins/auth/index.js method names
 */

import Foundation
import Security

struct AuthPlugin {
    weak var bridge: Bridge?

    private let sessionKey = "dstrn.session.id"

    func handle(method: String, params: [String: Any], callId: String) {
        switch method {
        case "setSession":
            let id = (params["id"] as? String) ?? (params["id"] != nil ? String(describing: params["id"]!) : "")
            guard !id.isEmpty && id != "nil" && id != "<null>" else {
                bridge?.reject(callId: callId, error: "auth: invalid session id")
                return
            }
            AuthPlugin.keychainSet(key: sessionKey, value: id)
            bridge?.resolve(callId: callId, result: true)
        case "getSession":
            let val = AuthPlugin.keychainGet(key: sessionKey)
            bridge?.resolve(callId: callId, result: val)
        case "clearSession":
            AuthPlugin.keychainDelete(key: sessionKey)
            bridge?.resolve(callId: callId, result: true)
        case "db_get":
            let key = params["key"] as? String ?? ""
            let val = UserDefaults.standard.string(forKey: "dstrn.db.\(key)")
            bridge?.resolve(callId: callId, result: val)
        case "db_set":
            let key = params["key"] as? String ?? ""
            let val = params["value"] as? String ?? ""
            UserDefaults.standard.set(val, forKey: "dstrn.db.\(key)")
            bridge?.resolve(callId: callId, result: true)
        default:
            bridge?.reject(callId: callId, error: "auth: unknown method \(method)")
        }
    }

    static func keychainSet(key: String, value: String) {
        let data = value.data(using: .utf8)!
        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key
        ]
        SecItemDelete(deleteQuery as CFDictionary)
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecValueData as String: data
        ]
        SecItemAdd(addQuery as CFDictionary, nil)
    }

    static func keychainGet(key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func keychainDelete(key: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccount as String: key
        ]
        SecItemDelete(query as CFDictionary)
    }
}
