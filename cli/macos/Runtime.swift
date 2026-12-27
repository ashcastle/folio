import JavaScriptCore
import Foundation
import CryptoKit

@_silgen_name("officer_section")
private func section(_ key: UnsafePointer<CChar>, _ size: UnsafeMutablePointer<UInt>) -> UnsafePointer<UInt8>?
@_silgen_name("officer_inflate")
private func inflateData(_ start: UnsafeRawPointer, _ size: Int, _ destination: UnsafeMutableRawPointer, _ count: Int) -> Int32

@_silgen_name("officer_unpack_studio")
private func unpackStudio(_ start: UnsafeRawPointer, _ size: Int, _ destination: UnsafeMutableRawPointer, _ count: Int) -> Int32

private func embedded(_ name: String) throws -> Data {
    var length: UInt = 0
    guard let ptr = section(name, &length), length > 0 else { throw Failure("CLI 구성 요소를 찾을 수 없습니다.") }
    return Data(bytesNoCopy: UnsafeMutableRawPointer(mutating: ptr), count: Int(length), deallocator: .none)
}

func officerLicenses() throws -> String {
    String(decoding: try PackedResource("licenses").data(), as: UTF8.self)
}

private func resource(_ name: String) throws -> Data {
    if name == "licenses" { return try embedded("__offnotice") }
    if name == "pdfCodec" { return try embedded("__offpdf") }
    if name == "rhwp" { return try embedded("__offrhwp") }
    if name == "font" { return try embedded("__offfont") }
    guard let digest = OfficerBuild.engines[name] else { throw Failure("지원하지 않는 편집 엔진입니다.") }
    let url = URL(fileURLWithPath: OfficerBuild.studio, isDirectory: true).appendingPathComponent(name + ".ofw")
    // Read into private storage before verifying the digest. Never evaluate a script from disk.
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
          let count = attrs[.size] as? NSNumber, count.intValue <= 96 * 1024 * 1024,
          let data = try? Data(contentsOf: url), data.count == count.intValue,
          SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == digest else {
        throw Failure("편집에 필요한 파일이 없거나 Folio 앱과 CLI의 버전이 맞지 않습니다. 같은 설치 패키지로 앱과 CLI를 함께 업데이트하세요.")
    }
    return data
}

func checkInstallation() throws -> [String: Any] {
    var engines = [String: Bool]()
    for key in OfficerBuild.engines.keys.sorted() { engines[key] = (try? resource(key)) != nil }
    return ["ok": engines.values.allSatisfy { $0 }, "version": OfficerBuild.version, "engines": engines, "runtime":"JavaScriptCore", "gui":false]
}

private struct PackedResource {
    let bytes: Data
    let count: Int
    private let studio: Bool

    init(_ name: String) throws {
        let input = try resource(name)
        guard input.count >= 18 else { throw Failure("편집 엔진을 읽지 못했습니다.") }
        let isStudio = OfficerBuild.engines[name] != nil
        let sizeField = isStudio ? input[4..<8] : input.suffix(4)
        let length = sizeField.reversed().reduce(0) { $0 * 256 + Int($1) }
        guard (1...320*1024*1024).contains(length) else { throw Failure("편집 엔진 크기를 확인하세요.") }
        bytes = input
        studio = isStudio
        count = length
    }

    func decode(into destination: UnsafeMutableRawPointer) throws {
        let ok = bytes.withUnsafeBytes { raw in
            studio ? unpackStudio(raw.baseAddress!, raw.count, destination, count)
                   : inflateData(raw.baseAddress!, raw.count, destination, count)
        }
        guard ok == 1 else { throw Failure("편집 엔진의 압축을 풀지 못했습니다.") }
    }

    func data() throws -> Data {
        var output = Data(count: count)
        try output.withUnsafeMutableBytes { buf in try decode(into: buf.baseAddress!) }
        return output
    }
}

private func data(_ value: JSValue) throws -> Data {
    let ctx = value.context.jsGlobalContextRef
    guard let obj = JSValueToObject(ctx, value.jsValueRef, nil),
          JSValueGetTypedArrayType(ctx, obj, nil) == kJSTypedArrayTypeUint8Array else { throw Failure("바이트 배열을 확인하세요.") }
    let size = JSObjectGetTypedArrayByteLength(ctx, obj, nil)
    let offset = JSObjectGetTypedArrayByteOffset(ctx, obj, nil)
    guard size <= Workspace.maxOutput else { throw Failure("결과 파일이 너무 큽니다.") }
    if size == 0 { return Data() }
    guard let buffer = JSObjectGetTypedArrayBuffer(ctx, obj, nil),
          let ptr = JSObjectGetArrayBufferBytesPtr(ctx, buffer, nil) else { throw Failure("데이터를 읽지 못했습니다.") }
    return Data(bytes: ptr.advanced(by: offset), count: size)
}

// Keep the array protected while filling its storage. The backing pointer
// can move at the next JavaScriptCore call, so the writer is synchronous and
// never re-enters JS. Rust's scoped decoder joins all workers before return.
private func typed(count: Int, in ctx: JSContext, fill: (UnsafeMutableRawPointer) throws -> Void) throws -> JSValue {
    let ref = ctx.jsGlobalContextRef
    guard let obj = JSObjectMakeTypedArray(ref, kJSTypedArrayTypeUint8Array, count, nil),
          let value = JSValue(jsValueRef: obj, in: ctx) else {
        throw Failure("바이트 배열을 만들 수 없습니다.")
    }
    if count != 0 {
        guard let ptr = JSObjectGetTypedArrayBytesPtr(ref, obj, nil) else { throw Failure("데이터를 옮길 수 없습니다.") }
        try fill(ptr)
    }
    return value
}
private func typed(_ bytes: Data, _ ctx: JSContext) throws -> JSValue {
    try typed(count: bytes.count, in: ctx) { ptr in
        bytes.copyBytes(to: ptr.assumingMemoryBound(to: UInt8.self), count: bytes.count)
    }
}

private func withJS(_ action: (JSContext) throws -> Any) -> Any {
    let ctx = JSContext.current()!
    do { return try action(ctx) }
    catch {
        let message = error is Failure ? String(describing: error) : "문서 처리 요청을 확인하세요."
        ctx.exception = JSValue(newErrorFromMessage: message, in: ctx)
        return NSNull()
    }
}

final class Runtime {
    let ctx: JSContext
    private let entry: JSValue
    private(set) var toolRequest = false
    init(workspace: Workspace?, readOnly: Bool) throws {
        guard let ctx = JSContext() else { throw Failure("JavaScriptCore를 시작할 수 없습니다.") }
        self.ctx = ctx
        func register(_ key:String, _ value:Any) { ctx.setObject(value, forKeyedSubscript: key as NSString) }
        register("officerHeadless", true)
        register("_officerVersion", OfficerBuild.version)
        register("_officerReadOnly", readOnly)
        // Share the unpacked Korean font across pages and recipients in this
        // process. List/read calls pay no decompression or memory cost.
        var font: Data?
        func fontBytes() throws -> Data {
            if let existing = font { return existing }
            let ready = try PackedResource("font").data()
            font = ready
            return ready
        }
        register("_asset", { (name: String) in
            withJS { ctx in
                if name == "font" { return try typed(fontBytes(), ctx) }
                let packed = try PackedResource(name)
                return try typed(count: packed.count, in: ctx, fill: packed.decode)
            }
        } as @convention(block) (String) -> Any)
        // Only load the embedded codec when an annotation operation needs it.
        // Disk paths, documents and request strings are never used as code.
        register("_pdfCodec", {
            withJS { ctx in
                let payload = try PackedResource("pdfCodec").data()
                guard let codec = ctx.evaluateScript(String(decoding: payload, as: UTF8.self)),
                      ctx.exception == nil, codec.isObject else {
                    throw Failure("PDF 편집 모듈을 열 수 없습니다.")
                }
                return codec
            }
        } as @convention(block) () -> Any)
        register("_markId", { UUID().uuidString } as @convention(block) () -> String)
        register("_unbase64", { (encoded: String) in
            withJS { ctx in
                guard encoded.utf8.count <= 6_000_000, let bytes = Data(base64Encoded: encoded) else {
                    throw Failure("PDF 안의 사진 데이터를 확인하세요.")
                }
                return try typed(bytes,ctx)
            }
        } as @convention(block) (String) -> Any)
        register("_encode", { (value: String) in
            withJS { ctx in try typed(Data(value.utf8), ctx) }
        } as @convention(block) (String) -> Any)
        // Both JavaScript offsets and NSString ranges count UTF-16 units.
        register("_clusterEnd", { (value: NSString, boundary: Int) in
            guard boundary > 0, boundary < value.length else { return boundary }
            return NSMaxRange(value.rangeOfComposedCharacterSequence(at: boundary - 1))
        } as @convention(block) (NSString, Int) -> Int)
        // Compare canonically equivalent syllables without normalizing or
        // resplitting the untouched parts of the source document. Return
        // original UTF-16 ranges so an OOXML match can span styled runs.
        register("_literalRanges", { (value: NSString, needle: String) in
            withJS { _ in
                guard !needle.isEmpty else { throw Failure("찾을 문구가 비었습니다.") }
                var ranges = [Int](), start = 0
                while start < value.length {
                    let match = value.range(of:needle, options:[], range:NSRange(location:start, length:value.length-start))
                    guard match.location != NSNotFound, match.length > 0 else { break }
                    let whole = value.rangeOfComposedCharacterSequences(for:match)
                    if NSEqualRanges(whole, match) {
                        if ranges.count >= 100000 { throw Failure("바꾸는 항목이 너무 많습니다.") }
                        ranges.append(match.location)
                        ranges.append(match.length)
                    }
                    start = NSMaxRange(whole)
                }
                return ranges
            }
        } as @convention(block) (NSString, String) -> Any)
        register("_decode", { (value: JSValue, encoding: String) in
            withJS { _ in
                let enc: String.Encoding
                switch encoding {
                case "utf-8": enc = .utf8
                case "utf-16le": enc = .utf16LittleEndian
                case "utf-16be": enc = .utf16BigEndian
                case "euc-kr", "cp949":
                    enc = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.dosKorean.rawValue)))
                default: throw Failure("지원하지 않는 문자 인코딩입니다.")
                }
                guard let s = String(data: try data(value), encoding: enc) else { throw Failure("문자 인코딩을 확인하세요.") }
                return s
            }
        } as @convention(block) (JSValue, String) -> Any)
        if let files = workspace {
            register("_list", { (path: String) in
                withJS { _ in try files.list(path) }
            } as @convention(block) (String) -> Any)
            register("_read", { (path: String) in
                withJS { ctx in try typed(files.read(path), ctx) }
            } as @convention(block) (String) -> Any)
            register("_rasters", { (path: String, options: String) in
                withJS { ctx in
                    let (n, images) = try Raster.sizes(path, options:options, workspace:files)
                    let rows: [[String:Any]] = try images.map { p in
                        ["width":p.width, "height":p.height, "bytes":try typed(p.bytes,ctx)]
                    }
                    return ["sourceBytes":n,"rows":rows] as [String:Any]
                }
            } as @convention(block) (String, String) -> Any)
            register("_checkNewOutput", { (path: String) in
                withJS { _ in try files.checkNewOutput(path); return true }
            } as @convention(block) (String) -> Any)
            register("_write", { (path: String, bytes: JSValue) in
                withJS { _ in try files.write(path, data(bytes)); return true }
            } as @convention(block) (String, JSValue) -> Any)
            register("_pagePDF", { (render:JSValue, count:Int) in
                withJS { ctx in try typed(PrintDocument.convert(render, count: count, font: fontBytes()),ctx) }
            } as @convention(block) (JSValue,Int) -> Any)
            register("_base64", { (bytes: JSValue) in
                withJS { _ in try data(bytes).base64EncodedString() }
            } as @convention(block) (JSValue) -> Any)
            register("_readPDF", { (bytes: JSValue, page: Int) in
                withJS { _ in try Pages.read(data(bytes), page: page) }
            } as @convention(block) (JSValue, Int) -> Any)
            register("_joinPDF", { (files: JSValue) in
                withJS { ctx in
                    guard files.isArray, let length = files.forProperty("length") else { throw Failure("인쇄할 문서가 없습니다.") }
                    let bytes = try Pages.join(Int(length.toInt32())) { i in
                        guard let input = files.atIndex(i) else { throw Failure("인쇄할 문서를 찾지 못했습니다.") }
                        return (try data(input),nil)
                    }
                    return try typed(bytes,ctx)
                }
            } as @convention(block) (JSValue) -> Any)
            register("_collectPDF", { (raw: String) in
                withJS { ctx in try typed(Pages.collect(raw, workspace: files), ctx) }
            } as @convention(block) (String) -> Any)
            register("_editClips", { (raw:String) in
                withJS { _ in try Clips.edit(raw,workspace:files) }
            } as @convention(block) (String) -> Any)
            register("_videoFrame", { (path:String, at:Double, edge:Int) in
                withJS { ctx in try typed(Clips.frame(path,at:at,edge:edge,workspace:files),ctx) }
            } as @convention(block) (String,Double,Int) -> Any)
            register("_preview", { (bytes: JSValue, page: Int, size: Int) in
                withJS { ctx in try typed(Pages.preview(data(bytes), page: page, edge: size), ctx) }
            } as @convention(block) (JSValue, Int, Int) -> Any)
        }
        let source = try embedded("__offruntime")
        // Only this immutable, signed section is code. Requests are passed as arguments.
        ctx.evaluateScript(String(decoding: source, as: UTF8.self))
        guard ctx.exception == nil, let fn = ctx.objectForKeyedSubscript("OfficerTools")?.forProperty("dispatch"),
              fn.isObject else { throw Failure(ctx.exception?.toString() ?? "CLI 실행 준비에 실패했습니다.") }
        self.entry = fn
    }
    func invoke(_ mode: String, _ name: String, _ request: String) throws -> String {
        ctx.exception = nil
        let value = entry.call(withArguments: [mode, name, request])
        toolRequest = value?.forProperty("toolRequest")?.toBool() == true
        guard ctx.exception == nil, let json = value?.forProperty("json"), json.isString, let result = json.toString() else {
            throw Failure(ctx.exception?.toString() ?? "명령 실행에 실패했습니다.")
        }
        return result
    }
}
