import Foundation
import JavaScriptCore
import PDFKit

@_silgen_name("officer_print_page")
private func makePage(_ svg: UnsafeRawPointer, _ length: Int, _ font: UnsafeRawPointer, _ size: Int,
                      _ output: UnsafeMutablePointer<UnsafeMutableRawPointer?>) -> Int
@_silgen_name("officer_free_page")
private func freePage(_ data: UnsafeMutableRawPointer, _ size: Int)

enum PrintDocument {
    private static func page(_ source: Data, font: Data) throws -> Data {
        guard !source.isEmpty, !font.isEmpty else { throw Failure("한글 렌더링에 필요한 데이터가 없습니다.") }
        var output: UnsafeMutableRawPointer?
        let count = source.withUnsafeBytes { data in
            font.withUnsafeBytes { bytes in
                makePage(data.baseAddress!, data.count, bytes.baseAddress!, bytes.count, &output)
            }
        }
        guard count > 0, let buffer = output else {
            switch count {
            case -2: throw Failure("외부 그림이나 지원하지 않는 그림이 있어 출력을 중단했습니다.")
            case -4: throw Failure("인쇄용 한글 글꼴을 불러올 수 없습니다.")
            default: throw Failure("한글 페이지를 PDF로 만들 수 없습니다.")
            }
        }
        return Data(bytesNoCopy: buffer, count: count, deallocator: .custom { p,n in freePage(p,n) })
    }

    static func convert(_ renderer: JSValue, count: Int, font: Data) throws -> Data {
        guard (1...200).contains(count) else { throw Failure("한글 PDF 변환은 한 번에 200쪽까지 가능합니다.") }
        var inputs = 0, output = 0
        let doc = PDFDocument()
        for index in 0..<count {
            let result: Data = try autoreleasepool {
                guard let value = renderer.call(withArguments: [index]), value.isString,
                      let text = value.toString() else { throw Failure("\(index+1)쪽의 배치를 읽지 못했습니다.") }
                let source = Data(text.utf8)
                inputs += source.count
                guard inputs <= 192 * 1024 * 1024 else { throw Failure("한글 문서의 인쇄 데이터가 너무 큽니다.") }
                return try page(source, font: font)
            }
            output += result.count
            guard output <= Workspace.maxFile, let rendered = PDFDocument(data: result),
                  rendered.pageCount == 1 else { throw Failure("한글 PDF 페이지를 확인하지 못했거나 64MB를 넘습니다.") }
            if count == 1 { return result }
            guard let next = rendered.page(at: 0)?.copy() as? PDFPage else { throw Failure("한글 PDF를 조립하지 못했습니다.") }
            doc.insert(next, at: index)
        }
        guard let bytes = doc.dataRepresentation(), bytes.count <= Workspace.maxFile,
              PDFDocument(data: bytes)?.pageCount == count else { throw Failure("한글 PDF의 쪽 수 또는 크기를 확인하세요.") }
        return bytes
    }
}
