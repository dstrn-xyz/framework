/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Foundation
import UIKit
import AudioToolbox

struct HapticsPlugin {
    weak var bridge: Bridge?

    private static let impactGenerators: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [
        .light: UIImpactFeedbackGenerator(style: .light),
        .medium: UIImpactFeedbackGenerator(style: .medium),
        .heavy: UIImpactFeedbackGenerator(style: .heavy),
        .rigid: UIImpactFeedbackGenerator(style: .rigid),
        .soft: UIImpactFeedbackGenerator(style: .soft)
    ]
    private static let notificationGenerator = UINotificationFeedbackGenerator()
    private static let selectionGenerator = UISelectionFeedbackGenerator()

    func handle(method: String, params: [String: Any], callId: String) {
        DispatchQueue.main.async {
            switch method {
            case "impact":
                let styleStr = (params["style"] as? String) ?? "medium"
                let feedbackStyle: UIImpactFeedbackGenerator.FeedbackStyle
                switch styleStr {
                case "light":
                    feedbackStyle = .light
                case "heavy":
                    feedbackStyle = .heavy
                case "rigid":
                    feedbackStyle = .rigid
                case "soft":
                    feedbackStyle = .soft
                default:
                    feedbackStyle = .medium
                }
                let generator = Self.impactGenerators[feedbackStyle] ?? Self.impactGenerators[.medium]!
                generator.prepare()
                generator.impactOccurred()
                self.bridge?.resolve(callId: callId, result: true)

            case "notification":
                let typeStr = (params["type"] as? String) ?? "success"
                let feedbackType: UINotificationFeedbackGenerator.FeedbackType
                switch typeStr {
                case "warning":
                    feedbackType = .warning
                case "error":
                    feedbackType = .error
                default:
                    feedbackType = .success
                }
                let generator = Self.notificationGenerator
                generator.prepare()
                generator.notificationOccurred(feedbackType)
                self.bridge?.resolve(callId: callId, result: true)

            case "selection":
                let generator = Self.selectionGenerator
                generator.prepare()
                generator.selectionChanged()
                self.bridge?.resolve(callId: callId, result: true)

            case "vibrate":
                AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
                self.bridge?.resolve(callId: callId, result: true)

            default:
                self.bridge?.reject(callId: callId, error: "haptics: unknown method \(method)")
            }
        }
    }
}
