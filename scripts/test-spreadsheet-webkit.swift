import Cocoa
import WebKit

// Exercise the codec in the same system WebKit used by Tauri, with no window,
// browser automation, network requests, or writes to the input workbook.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let codec = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
let input = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let script = codec + """
;const verify = book => {
  if (book.sheetOrder.length !== expected.length) throw new Error('Sheet count differs');
  let cells = 0;
  for (const [index, sheet] of expected.entries()) {
    const actual = book.sheets[book.sheetOrder[index]];
    if (actual.name !== sheet.name) throw new Error('Sheet order/name differs');
    for (const cell of sheet.cells) {
      const value = actual.cellData?.[cell.r]?.[cell.c];
      if (value?.v !== cell.v) throw new Error(`Cell differs: sheet ${index + 1}, row ${cell.r + 1}, column ${cell.c + 1}`);
      if (cell.f && value.f !== '=' + cell.f) throw new Error('Formula differs');
      if (cell.z && cell.z !== 'General' && value.s?.n?.pattern !== cell.z) throw new Error('Number format differs');
      cells++;
    }
  }
  return cells;
};
const imported = await OfficerCodec.importSpreadsheet(new Uint8Array(bytes), 'regression.xlsx');
const cells = verify(imported.workbook);
const saved = await OfficerCodec.exportSpreadsheet(imported.workbook);
const reopened = await OfficerCodec.importSpreadsheet(saved, 'saved.xlsx');
verify(reopened.workbook);
const unchanged = saved.length === bytes.length && saved.every((value, index) => value === bytes[index]);
for (const edit of edits) {
  const sheet = reopened.workbook.sheets[reopened.workbook.sheetOrder[edit.sheet]];
  const expectedCell = expected[edit.sheet]?.cells.find(cell => cell.r === edit.r && cell.c === edit.c);
  if (!sheet?.cellData?.[edit.r]?.[edit.c] || !expectedCell) throw new Error('Edit target is missing');
  sheet.cellData[edit.r][edit.c].v = edit.v;
  expectedCell.v = edit.v;
}
const edited = edits.length ? await OfficerCodec.exportSpreadsheet(reopened.workbook) : saved;
if (edits.length) verify((await OfficerCodec.importSpreadsheet(edited, 'edited.xlsx')).workbook);
return JSON.stringify({engine:'macOS WKWebView', sheets:expected.length, cells, roundtrip:true, unchanged, editedCells:edits.length, ...(returnBytes ? {savedBytes:Array.from(edited)} : {})});
"""

class Runner: NSObject, WKNavigationDelegate {
    var web: WKWebView!
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(script, arguments: input, in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                guard let report = value as? String else { print("No result"); exit(1) }
                do {
                    var result = try JSONSerialization.jsonObject(with: Data(report.utf8)) as! [String: Any]
                    if let bytes = result.removeValue(forKey: "savedBytes") as? [UInt8] {
                        guard CommandLine.arguments.count > 3 else { print("Missing output path"); exit(1) }
                        try Data(bytes).write(to: URL(fileURLWithPath: CommandLine.arguments[3]))
                    }
                    print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!); exit(0)
                } catch { print(error); exit(1) }
            case .failure(let error): print(error); exit(1)
            }
        }
    }
}
let runner = Runner()
runner.web = WKWebView(frame: .zero)
runner.web.navigationDelegate = runner
// A secure base origin enables crypto.randomUUID as in the Tauri asset origin.
// loadHTMLString supplies the whole page; this does not navigate to the network.
runner.web.loadHTMLString("<!doctype html><title>Folio codec regression</title>", baseURL: URL(string: "https://localhost/"))
DispatchQueue.main.asyncAfter(deadline: .now() + 45) { print("Native WebKit check timed out"); exit(2) }
app.run()
