/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * device plugin: ios native implementation
 * matches core/native/plugins/device/index.js method names
 */

import Foundation
import UIKit

struct DevicePlugin {
    weak var bridge: Bridge?

    func handle(method: String, params: [String: Any], callId: String) {
        switch method {
        case "name":
            bridge?.resolve(callId: callId, result: UIDevice.current.name)
        case "model":
            bridge?.resolve(callId: callId, result: UIDevice.current.model)
        case "platform":
            bridge?.resolve(callId: callId, result: "ios")
        default:
            bridge?.reject(callId: callId, error: "device: unknown method \(method)")
        }
    }
}
