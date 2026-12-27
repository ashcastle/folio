import Cocoa
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let output = URL(fileURLWithPath: CommandLine.arguments[2])
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
// WebKit throttles timers in an offscreen window to one per second. Run the
// test's waits and rAF shim on the main queue without activating an app window.
class TestDelay: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if let request = message.body as? [String: [Double]], let box = request["glyph"],
           box.count == 4, let web = message.webView {
            web.takeSnapshot(with: nil) { image, _ in
                guard let bytes = image?.tiffRepresentation, let b = NSBitmapImageRep(data: bytes)
                else { replyHandler(nil, "No glyph bitmap"); return }
                let sx = Double(b.pixelsWide) / web.bounds.width, sy = Double(b.pixelsHigh) / web.bounds.height
                let left = Int(ceil(box[0] * sx)), right = Int(floor(box[2] * sx))
                let top = Int(ceil(box[1] * sy)), bottom = Int(floor(box[3] * sy))
                guard 0 <= left, left < right, right <= b.pixelsWide,
                      0 <= top, top < bottom, bottom <= b.pixelsHigh
                else { replyHandler(nil, "Invalid glyph box"); return }
                var pixels = [Int]()
                for y in top..<bottom {
                    for x in left..<right {
                        guard let pixel = b.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)
                        else { replyHandler(nil, "No glyph pixel"); return }
                        pixels.append(Int(pixel.redComponent * 255))
                    }
                }
                replyHandler(pixels, nil)
            }
            return
        }
        let ms = max(0, min(1000, message.body as? Int ?? 0))
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { replyHandler(true, nil) }
    }
}
if CommandLine.arguments.contains("--frames") {
configuration.userContentController.addScriptMessageHandler(TestDelay(), contentWorld: .page, name: "testDelay")
configuration.userContentController.addUserScript(WKUserScript(source: """
(() => {
  let id = 0;
  const pending = new Set();
  window.requestAnimationFrame = callback => {
    const token = ++id;
    pending.add(token);
    window.webkit.messageHandlers.testDelay.postMessage(16).then(() => {
      if (pending.delete(token)) callback(performance.now());
    });
    return token;
  };
  window.cancelAnimationFrame = token => pending.delete(token);
})();
""", injectionTime: .atDocumentStart, forMainFrameOnly: false))
}
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 900), configuration: configuration)
let window = NSWindow(contentRect: web.frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
var polling = false
var previousProgress = ""
let timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
    if polling { return }
    polling = true
    web.evaluateJavaScript("JSON.stringify({result:window.officerPdfResult || null,progress:window.officerPdfProgress || ''})") { value, error in
        polling = false
        guard let snapshot = value as? String, let data = snapshot.data(using: .utf8),
              let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        if let progress = parsed["progress"] as? String, progress != previousProgress {
            previousProgress = progress; print(progress)
        }
        guard let result = parsed["result"] as? [String: Any],
              let resultData = try? JSONSerialization.data(withJSONObject: result),
              let json = String(data: resultData, encoding: .utf8) else { return }
        do { try json.write(to: output, atomically: true, encoding: .utf8) }
        catch { print(error); exit(1) }
        print(json)
        exit(0)
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 100) { print("PDF compatibility test timed out"); exit(2) }
app.run()
