/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * storage plugin: ios native implementation
 * backed by user defaults with the dstrn_storage_ prefix
 * matches core/native/plugins/storage/index.js method names
 */

import Foundation

struct StoragePlugin {
    weak var bridge: Bridge?

    func handle(method: String, params: [String: Any], callId: String) {
        let key = params["key"] as? String ?? ""
        switch method {
        case "set":
            let value = params["value"] as? String ?? ""
            UserDefaults.standard.set(value, forKey: "dstrn_storage_\(key)")
            bridge?.resolve(callId: callId, result: true)
        case "get":
            let val = UserDefaults.standard.string(forKey: "dstrn_storage_\(key)")
            bridge?.resolve(callId: callId, result: val)
        case "remove":
            UserDefaults.standard.removeObject(forKey: "dstrn_storage_\(key)")
            bridge?.resolve(callId: callId, result: true)
        default:
            bridge?.reject(callId: callId, error: "storage: unknown method \(method)")
        }
    }
}
