import Foundation

class {className}Plugin {
    weak var bridge: Bridge?

    init(bridge: Bridge? = nil) {
        self.bridge = bridge
    }

    func handle(method: String, params: [String: Any], callId: String) {
        if method == "hello" {
            let msg = params["msg"] as? String ?? ""
            bridge?.resolve(callId: callId, result: "hello from ios: \(msg)")
        } else {
            bridge?.reject(callId: callId, error: "unknown method: \(method)")
        }
    }
}