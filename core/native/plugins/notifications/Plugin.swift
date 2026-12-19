/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * notifications plugin: ios native implementation
 * uses the user notification center
 * matches core/native/plugins/notifications/index.js method names
 */

import Foundation
import UserNotifications

struct NotificationsPlugin {
    weak var bridge: Bridge?

    func handle(method: String, params: [String: Any], callId: String) {
        switch method {
        case "requestPermission":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
                self.bridge?.resolve(callId: callId, result: granted ? "granted" : "denied")
            }
        case "show":
            let title = params["title"] as? String ?? ""
            let body = params["body"] as? String
            let id = params["id"] as? String
            let content = UNMutableNotificationContent()
            content.title = title
            if let b = body { content.body = b }
            let identifier = id ?? "dstrn-\(UUID().uuidString)"
            let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request) { _ in
                self.bridge?.resolve(callId: callId, result: identifier)
            }
        case "cancel":
            guard let id = params["id"] as? String else {
                bridge?.reject(callId: callId, error: "notifications: cancel requires an id")
                return
            }
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
            bridge?.resolve(callId: callId, result: true)
        default:
            bridge?.reject(callId: callId, error: "notifications: unknown method \(method)")
        }
    }
}
