/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * bridge: ios host dispatcher.
 * receives postMessage from the webview, validates origin, routes to the
 * generated PluginRegistry (which fans out to per plugin Plugin.swift files).
 * owns the callback Map, the per call token echoed in every response,
 * the timeout invariants, and the event channel.
 */

import Foundation
import WebKit

class Bridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    weak var viewController: UIViewController?
    var allowedOrigins: Set<String> = []

    private var tokens: [String: String] = [:]
    private var timers: [String: Timer] = [:]
    private let timeoutMs: TimeInterval = 30.0

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        let frame = message.frameInfo
        let origin = "\(frame.securityOrigin.protocol)://\(frame.securityOrigin.host)"
        let port = frame.securityOrigin.port
        let fullOrigin = port > 0 ? "\(origin):\(port)" : origin
        if frame.securityOrigin.protocol != "file" && (allowedOrigins.isEmpty || !allowedOrigins.contains(fullOrigin)) {
            NSLog("[dstrn] origin rejected: \(fullOrigin)")
            return
        }

        guard let body = message.body as? [String: Any] else { return }
        if let type = body["type"] as? String, let logMsg = body["message"] as? String {
            if type == "error" {
                NSLog("[dstrn-webview-error] %@", logMsg)
            } else {
                NSLog("[dstrn-webview-log] %@", logMsg)
            }
            return
        }
        guard let id = body["id"] as? String,
              let module = body["module"] as? String,
              let method = body["method"] as? String else { return }
        let token = (body["token"] as? String) ?? ""
        let args = body["args"]

        var params: [String: Any] = [:]
        if let arr = args as? [Any], arr.count > 0 {
            if let dict = arr[0] as? [String: Any] {
                params = dict
            } else {
                for (index, val) in arr.enumerated() {
                    params["arg\(index)"] = val
                }
            }
        } else if let dict = args as? [String: Any] {
            params = dict
        }

        let callId = id
        if let oldTimer = timers.removeValue(forKey: callId) {
            oldTimer.invalidate()
        }
        tokens[callId] = token
        let timer = Timer(timeInterval: timeoutMs, repeats: false) { [weak self, callId] _ in
            self?.timeout(callId: callId)
        }
        RunLoop.main.add(timer, forMode: .common)
        timers[callId] = timer

        PluginRegistry.shared.dispatch(name: module, method: method, params: params, callId: callId, bridge: self)
    }

    func resolve(callId: String, result: Any?) {
        finish(callId: callId, success: true, result: result)
    }

    func reject(callId: String, error: String) {
        finish(callId: callId, success: false, result: error)
    }

    private func finish(callId: String, success: Bool, result: Any?) {
        if Thread.isMainThread {
            self.performFinish(callId: callId, success: success, result: result)
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.performFinish(callId: callId, success: success, result: result)
            }
        }
    }

    private func performFinish(callId: String, success: Bool, result: Any?) {
        if let timer = timers.removeValue(forKey: callId) { timer.invalidate() }
        let token = tokens.removeValue(forKey: callId) ?? ""
        let payload: [String: Any] = [
            "id": callId,
            "token": token,
            "success": success,
            "result": result ?? NSNull(),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let escaped = json.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'").replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        let script = "window.__dstrnNativeResponse('\(escaped)');"
        self.webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    private func timeout(callId: String) {
        if Thread.isMainThread {
            self.performTimeout(callId: callId)
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.performTimeout(callId: callId)
            }
        }
    }

    private func performTimeout(callId: String) {
        if let timer = timers.removeValue(forKey: callId) { timer.invalidate() }
        let token = tokens.removeValue(forKey: callId) ?? ""
        let payload: [String: Any] = [
            "id": callId,
            "token": token,
            "success": false,
            "result": "native: timed out after \(Int(timeoutMs * 1000))ms",
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let escaped = json.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'").replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        let script = "window.__dstrnNativeResponse('\(escaped)');"
        self.webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    func emit(event: String, data: Any?) {
        let payload: [String: Any] = [
            "event": event,
            "payload": data ?? NSNull(),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let escaped = json.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'").replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        let script = "window.__dstrnNativeEvent('\(escaped)');"
        if Thread.isMainThread {
            self.webView?.evaluateJavaScript(script, completionHandler: nil)
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript(script, completionHandler: nil)
            }
        }
    }

    func registerNativeMethods() {
        let mapping = PluginRegistry.shared.nativeMethodsMapping()
        guard let data = try? JSONSerialization.data(withJSONObject: mapping),
              let json = String(data: data, encoding: .utf8) else { return }
        let escaped = json.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'").replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        let script = "window.__dstrn_register_native_methods('\(escaped)');"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }
}
