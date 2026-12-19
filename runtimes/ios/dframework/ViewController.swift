/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import UIKit
import WebKit

class ViewController: UIViewController, WKNavigationDelegate {
    override var preferredStatusBarStyle: UIStatusBarStyle { return .lightContent }
    var webView: WKWebView!
    var polyfillSource = ""
    var bridge: Bridge?
    var allowedOrigins: Set<String> = ["http://localhost", "http://localhost:8250", "http://127.0.0.1", "http://127.0.0.1:8250", "@@DSTRN_TARGET_URL@@"]

    override func viewDidLoad() {
        super.viewDidLoad()
        self.view.backgroundColor = UIColor(red: 0.039, green: 0.039, blue: 0.039, alpha: 1.0)

        let config = WKWebViewConfiguration()
        let bridge = Bridge()
        bridge.viewController = self
        config.userContentController.add(WeakScriptMessageHandler(delegate: bridge), name: "dstrn")
        self.bridge = bridge

        if let polyfillPath = Bundle.main.path(forResource: "bridge", ofType: "js", inDirectory: "polyfill") {
            self.polyfillSource = (try? String(contentsOfFile: polyfillPath, encoding: .utf8)) ?? ""
        } else {
            let bundlePath = Bundle.main.bundlePath
            let fallbackPath = bundlePath + "/polyfill/bridge.js"
            self.polyfillSource = (try? String(contentsOfFile: fallbackPath, encoding: .utf8)) ?? ""
        }

        let consoleScript = WKUserScript(source: self.polyfillSource, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(consoleScript)
        let launchBackgroundCss = "html{background-color:#0a0a0a!important}body{background-color:#0a0a0a!important}"
        let launchBackgroundScript = WKUserScript(source: "(function(){var s=document.createElement('style');s.textContent='\(launchBackgroundCss)';(document.head||document.documentElement).appendChild(s);})();", injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(launchBackgroundScript)

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.backgroundColor = UIColor(red: 0.039, green: 0.039, blue: 0.039, alpha: 1.0)
        webView.isOpaque = false
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 dstrn-native/ios"
        self.view.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: self.view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: self.view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: self.view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: self.view.trailingAnchor)
        ])

        self.bridge?.webView = self.webView
        self.bridge?.allowedOrigins = self.allowedOrigins

        // @@DSTRN_SPLASH_START@@
        let splashOverlay = UIView(frame: self.view.bounds)
        splashOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        splashOverlay.backgroundColor = UIColor(red: 0.039, green: 0.039, blue: 0.039, alpha: 1.0)
        splashOverlay.tag = 999
        let splashIcon = UIImageView(image: UIImage(named: "icon.png"))
        splashIcon.contentMode = .scaleAspectFit
        let iconSize: CGFloat = min(self.view.bounds.width, self.view.bounds.height) * 0.3
        splashIcon.frame = CGRect(x: 0, y: 0, width: iconSize, height: iconSize)
        splashIcon.center = splashOverlay.center
        splashIcon.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        splashOverlay.addSubview(splashIcon)
        self.view.addSubview(splashOverlay)
        // @@DSTRN_SPLASH_END@@

        var targetUrl = ProcessInfo.processInfo.environment["DSTRN_DEV_URL"]
        if targetUrl == nil {
            targetUrl = "@@DSTRN_TARGET_URL@@"
        }
        let finalTargetUrl = targetUrl ?? ""
        if let url = URL(string: finalTargetUrl), let scheme = url.scheme, let host = url.host {
            let portStr = url.port.map { ":\($0)" } ?? ""
            self.allowedOrigins.insert("\(scheme)://\(host)\(portStr)")
            self.bridge?.allowedOrigins = self.allowedOrigins
        }
        let fallbackPath = Bundle.main.path(forResource: "index", ofType: "html", inDirectory: "static")

        if let url = URL(string: finalTargetUrl), !finalTargetUrl.isEmpty, !finalTargetUrl.contains("@@DSTRN") {
            NSLog("[dstrn] loading remote: \(finalTargetUrl)")
            webView.load(URLRequest(url: url))
        } else if let localPath = fallbackPath {
            let localUrl = URL(fileURLWithPath: localPath)
            NSLog("[dstrn] loading local fallback")
            webView.loadFileURL(localUrl, allowingReadAccessTo: localUrl.deletingLastPathComponent())
        } else {
            NSLog("[dstrn] error: no valid url or fallback")
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("window.__dstrn_initialized ? 'true' : 'false'") { [weak self] result, error in
            guard let self = self else { return }
            if let result = result as? String, result == "true" {
                self.bridge?.registerNativeMethods()
            } else {
                webView.evaluateJavaScript(self.polyfillSource) { [weak self] _, _ in
                    self?.bridge?.registerNativeMethods()
                }
            }
        }

        // @@DSTRN_SPLASH_ANIMATE_START@@
        if let splash = self.view.viewWithTag(999) {
            UIView.animate(withDuration: 0.3, animations: {
                splash.alpha = 0
            }, completion: { _ in
                splash.removeFromSuperview()
            })
        }
        // @@DSTRN_SPLASH_ANIMATE_END@@
        NSLog("[dstrn] webview ready")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        NSLog("[dstrn] load failed: \(error.localizedDescription)")

        if let fallbackPath = Bundle.main.path(forResource: "index", ofType: "html", inDirectory: "static") {
            let localUrl = URL(fileURLWithPath: fallbackPath)
            NSLog("[dstrn] attempting fallback")
            webView.loadFileURL(localUrl, allowingReadAccessTo: localUrl.deletingLastPathComponent())
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if url.isFileURL {
            decisionHandler(.allow)
            return
        }
        if let scheme = url.scheme, let host = url.host {
            let portStr = url.port.map { ":\($0)" } ?? ""
            let origin = "\(scheme)://\(host)\(portStr)"
            if self.allowedOrigins.contains(origin) {
                decisionHandler(.allow)
                return
            }
        }
        if navigationAction.navigationType == .linkActivated {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
        super.init()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}
