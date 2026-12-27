import Foundation
import PDFKit
import CoreGraphics
import ImageIO

enum Pages {
    static func open(_ bytes: Data) throws -> PDFDocument {
        guard bytes.count <= Workspace.maxFile, let doc = PDFDocument(data: bytes), !doc.isLocked,
              doc.pageCount > 0, doc.pageCount <= 3000 else { throw Failure("손상되었거나 잠긴 PDF, 3,000쪽을 넘는 PDF는 열 수 없습니다.") }
        return doc
    }
    static func read(_ data: Data, page: Int) throws -> [String: Any] {
        let doc = try open(data)
        guard doc.allowsCopying else { throw Failure("텍스트를 복사할 수 없는 PDF입니다.") }
        guard page >= 0 && page <= doc.pageCount else { throw Failure("PDF 쪽 번호가 범위를 벗어납니다.") }
        let range = page > 0 ? (page - 1)..<page : 0..<doc.pageCount
        var sections = [[String: Any]]()
        var total = 0
        for i in range {
            try autoreleasepool {
                guard let source = doc.page(at: i) else { throw Failure("PDF 페이지를 읽을 수 없습니다.") }
                let text = source.string ?? ""
                let notes = source.annotations.compactMap { $0.contents }.filter { !$0.isEmpty }
                total += text.utf8.count + notes.reduce(0) { $0 + $1.utf8.count }
                guard total <= 8 * 1024 * 1024 else { throw Failure("텍스트가 많습니다. page로 읽을 쪽을 지정하세요.") }
                sections.append(["page": i + 1, "text": text, "annotations": notes])
            }
        }
        return ["pages": doc.pageCount, "sections": sections]
    }
    static func collect(_ raw: String, workspace: Workspace) throws -> Data {
        struct Source: Decodable { let path: String; let pages: [Int]? }
        let requests = try JSONDecoder().decode([Source].self, from: Data(raw.utf8))
        guard !requests.isEmpty && requests.count <= 32 else { throw Failure("PDF를 1~32개 지정하세요.") }
        return try join(requests.count) { i in
            let request = requests[i]
            guard request.path.lowercased().hasSuffix(".pdf") else { throw Failure("PDF만 합칠 수 있습니다.") }
            return (try workspace.read(request.path),request.pages)
        }
    }

    // Form letters are assembled in memory so temporary copies containing
    // personal information never have to be written to the working folder.
    static func join(_ count: Int, source: (Int) throws -> (Data,[Int]?)) throws -> Data {
        guard (1...100).contains(count) else { throw Failure("PDF를 1~100개 지정하세요.") }
        let out = PDFDocument()
        var volume = 0
        for i in 0..<count {
            let (data,pages) = try source(i)
            volume += data.count
            guard volume <= Workspace.maxOutput else { throw Failure("PDF를 나누어 처리하세요.") }
            let doc = try open(data)
            guard doc.allowsDocumentAssembly else { throw Failure("구성 변경을 허용하지 않는 PDF입니다.") }
            let chosen = pages ?? Array(1...doc.pageCount)
            guard !chosen.isEmpty && out.pageCount + chosen.count <= 1000 else { throw Failure("합친 PDF는 1~1,000쪽이어야 합니다.") }
            for n in chosen {
                guard n > 0 && n <= doc.pageCount, let page = doc.page(at: n - 1)?.copy() as? PDFPage else {
                    throw Failure("선택한 PDF 쪽 번호를 확인하세요.")
                }
                out.insert(page, at: out.pageCount)
            }
        }
        guard let bytes = out.dataRepresentation(), bytes.count <= Workspace.maxOutput, PDFDocument(data: bytes)?.pageCount == out.pageCount else {
            throw Failure("새 PDF를 확인할 수 없습니다.")
        }
        return bytes
    }
    static func preview(_ bytes: Data, page number: Int, edge: Int) throws -> Data {
        guard let provider = CGDataProvider(data: bytes as CFData), let doc = CGPDFDocument(provider),
              doc.isUnlocked, doc.allowsCopying, number > 0, number <= doc.numberOfPages,
              let page = doc.page(at: number), (64...4096).contains(edge) else { throw Failure("PDF 또는 미리 볼 쪽을 확인하세요.") }
        let box = page.getBoxRect(.cropBox)
        let rotated = page.rotationAngle % 180 != 0
        let w = rotated ? box.height : box.width, h = rotated ? box.width : box.height
        guard w.isFinite, h.isFinite, min(w,h) > 0 else { throw Failure("페이지 크기를 확인하세요.") }
        let width = max(1, Int((w / max(w,h) * CGFloat(edge)).rounded()))
        let height = max(1, Int((h / max(w,h) * CGFloat(edge)).rounded()))
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw Failure("미리 보기 캔버스를 만들 수 없습니다.")
        }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(rect)
        // Quartz fits small pages at their native size even when the requested
        // bitmap is larger. Scale the context for both paths so adding a PDF
        // annotation cannot change the preview's zoom or pointer coordinates.
        let scale = min(rect.width / w, rect.height / h)
        guard scale.isFinite, scale > 0 else { throw Failure("페이지 크기를 확인하세요.") }
        ctx.translateBy(x: (rect.width - w * scale) / 2, y: (rect.height - h * scale) / 2)
        ctx.scaleBy(x: scale, y: scale)
        let visiblePage = CGRect(x: 0, y: 0, width: w, height: h)
        ctx.clip(to: visiblePage)
        // CGPDFPage omits markup and stamps. Include their appearance streams,
        // the same way a saved PDF is viewed, without creating a window.
        if let document = PDFDocument(data: bytes), let annotated = document.page(at:number - 1), !annotated.annotations.isEmpty {
            // PDFPage keeps a weak reference to the document it draws from.
            withExtendedLifetime(document) {
                // PDFKit applies both the crop's origin and the rotation.
                // Applying the CGPDF transform as well would rotate twice.
                annotated.displaysAnnotations = true
                annotated.draw(with: .cropBox, to: ctx)
            }
        } else {
            ctx.concatenate(page.getDrawingTransform(.cropBox, rect: visiblePage, rotate: 0, preserveAspectRatio: true))
            ctx.drawPDFPage(page)
        }
        let out = NSMutableData()
        guard let image = ctx.makeImage(), let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil) else {
            throw Failure("PDF 미리 보기를 만들 수 없습니다.")
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { throw Failure("PNG 만들기에 실패했습니다.") }
        return out as Data
    }
}
