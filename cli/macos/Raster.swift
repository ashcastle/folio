import CoreGraphics
import Foundation
import ImageIO

// Use the system decoder for still previews and publication sizes. No
// thumbnails embedded by the sender, EXIF, GPS or XMP are copied. Source
// names stay in the workspace and never reach a decoder as a path or URL.
enum Raster {
    struct Request: Decodable {
        let sizes: [Int]
        let format: String
        let quality: Int
        let inputBudget: Int
        let outputBudget: Int
    }
    struct Picture {
        let width: Int, height: Int
        let bytes: Data
    }
    private static let formats = ["jpg":"public.jpeg","jpeg":"public.jpeg","png":"public.png","heic":"public.heic"]
    static func sizes(_ path: String, options: String, workspace: Workspace) throws -> (Int, [Picture]) {
        let req = try JSONDecoder().decode(Request.self, from: Data(options.utf8))
        guard (1...4).contains(req.sizes.count), req.sizes.allSatisfy({ (1...4096).contains($0) }),
              Set(req.sizes).count == req.sizes.count, ["jpg","png"].contains(req.format),
              (1...100).contains(req.quality), (1...Workspace.maxOutput).contains(req.outputBudget),
              (1...128*1024*1024).contains(req.inputBudget) else {
            throw Failure("사진의 크기, 품질과 용량을 확인하세요.")
        }
        let input = try workspace.read(path)
        guard input.count <= req.inputBudget else { throw Failure("사진 입력 합계가 128MB를 넘습니다.") }
        guard let expected = formats[(path as NSString).pathExtension.lowercased()],
              let source = CGImageSourceCreateWithData(input as CFData, [kCGImageSourceShouldCache:false] as CFDictionary),
              CGImageSourceGetType(source) as String? == expected else {
            throw Failure("JPEG·PNG·HEIC 파일 형식과 확장자를 확인하세요.")
        }
        let index = expected == "public.heic" ? CGImageSourceGetPrimaryImageIndex(source) : 0
        guard CGImageSourceGetCount(source) > index,
              expected == "public.heic" || CGImageSourceGetCount(source) == 1,
              let props = CGImageSourceCopyPropertiesAtIndex(source,index,nil) as? [CFString:Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
              (1...16384).contains(w), (1...16384).contains(h), w*h <= 48_000_000 else {
            throw Failure("일괄 크기 변경에는 4,800만 화소 이하의 정지 사진을 사용하세요.")
        }
        let orientation = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let (width,height) = (5...8).contains(orientation) ? (h,w) : (w,h)
        var budget = req.outputBudget
        let result = try req.sizes.map { edge in
            try autoreleasepool { () throws -> Picture in
                let ratio = min(1.0,Double(edge)/Double(max(width,height)))
                let outW = max(1,Int((Double(width)*ratio).rounded())), outH = max(1,Int((Double(height)*ratio).rounded()))
                let options: [CFString:Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways:true,
                    kCGImageSourceCreateThumbnailWithTransform:true,
                    kCGImageSourceThumbnailMaxPixelSize:max(outW,outH),
                    kCGImageSourceShouldCacheImmediately:true
                ]
                guard let image = CGImageSourceCreateThumbnailAtIndex(source,index,options as CFDictionary),
                      CGImageSourceGetStatusAtIndex(source,index).rawValue == 0 else {
                    throw Failure("사진이 손상되었거나 지원하지 않는 형식입니다.")
                }
                // Draw from a fresh decode at each requested edge. This also
                // converts wide-gamut images to the declared sRGB output.
                let alpha: CGImageAlphaInfo = req.format == "png" ? .premultipliedLast : .noneSkipLast
                guard let rgb = CGColorSpace(name:CGColorSpace.sRGB),
                      let ctx = CGContext(data:nil,width:outW,height:outH,bitsPerComponent:8,bytesPerRow:0,
                                          space:rgb,bitmapInfo:alpha.rawValue) else {
                    throw Failure("사진을 처리할 메모리가 부족합니다.")
                }
                let rect = CGRect(x:0,y:0,width:outW,height:outH)
                if req.format == "jpg" {
                    ctx.setFillColor(red:1,green:1,blue:1,alpha:1)
                    ctx.fill(rect)
                }
                ctx.interpolationQuality = .high
                ctx.draw(image,in:rect)
                let bytes = NSMutableData()
                guard let output = ctx.makeImage(), let uti = formats[req.format],
                      let sink = CGImageDestinationCreateWithData(bytes,uti as CFString,1,nil) else {
                    throw Failure("사진 출력 형식을 만들 수 없습니다.")
                }
                let attributes: [CFString:Any] = req.format == "jpg"
                    ? [kCGImageDestinationLossyCompressionQuality:Double(req.quality)/100] : [:]
                CGImageDestinationAddImage(sink,output,attributes as CFDictionary)
                guard CGImageDestinationFinalize(sink), bytes.length > 0 else { throw Failure("사진 변환에 실패했습니다.") }
                guard bytes.length <= budget else { throw Failure("출력 용량을 넘었습니다. 크기나 사진 수를 줄이세요.") }
                budget -= bytes.length
                return Picture(width:outW,height:outH,bytes:bytes as Data)
            }
        }
        return (input.count,result)
    }
}
