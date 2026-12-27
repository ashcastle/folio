import Cocoa
import WebKit

// Real system WKWebView layout, without opening a window or browser automation.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let bundle = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
let input = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))) as! [String: Any]
let output = URL(fileURLWithPath: CommandLine.arguments[3])
let script = bundle + "; return JSON.stringify(await OfficerDocumentRegression.run(input));"

class Runner: NSObject, WKNavigationDelegate {
    var web: WKWebView!
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(script, arguments: ["input": input], in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                guard let report = value as? String else { print("No result"); exit(1) }
                do { try report.write(to: output, atomically: true, encoding: .utf8) }
                catch { print(error); exit(1) }
                print("macOS WKWebView document regression completed: \(output.path)"); exit(0)
            case .failure(let error): print(error); exit(1)
            }
        }
    }
}
let runner = Runner()
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
runner.web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1500, height: 1200), configuration: configuration)
runner.web.navigationDelegate = runner
let window = NSWindow(contentRect: runner.web.frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = runner.web
runner.web.loadHTMLString("<!doctype html><meta charset='utf-8'><title>Folio document regression</title><body></body>", baseURL: URL(string: "https://localhost/"))
DispatchQueue.main.asyncAfter(deadline: .now() + 110) { print("Native WebKit document check timed out"); exit(2) }
app.run()
