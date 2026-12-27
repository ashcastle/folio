import Foundation
import AVFoundation
import CoreGraphics
import ImageIO

// A host path never reaches AVFoundation. Work on validated, private copies
// with external media references disabled. Export atomically into the same
// workspace as document commands, only after checking the resulting tracks.
enum Clips {
    struct Range: Decodable {
        let path: String
        let start: Double?
        let end: Double?
    }
    struct Request: Decodable {
        let sources: [Range]
        let output: String
        let mute: Bool?
    }

    static func local<T>(_ perform: (URL) throws -> T) throws -> T {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("officer-clips-"+UUID().uuidString)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: base) }
        return try perform(base)
    }

    private static func asset(_ url: URL) -> AVURLAsset {
        AVURLAsset(url: url, options:[
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
            AVURLAssetPreferPreciseDurationAndTimingKey: true
        ])
    }

    private static func source(_ path: String, _ work: Workspace, _ base: URL, _ id: Int, _ budget: inout Int) throws -> AVURLAsset {
        let ext = (path as NSString).pathExtension.lowercased()
        let data = try work.read(path)
        guard data.count >= 16, data.count <= budget else { throw Failure("소스 용량 또는 형식을 확인하세요.") }
        budget -= data.count
        func tag(_ i: Int, _ n: Int = 4) -> String {
            String(decoding:data[i..<(i+n)], as:UTF8.self)
        }
        switch ext {
        case "mp4","m4v","mov","m4a":
            guard ["ftyp","moov","mdat","wide","free"].contains(tag(4)) else { throw Failure("MP4 또는 QuickTime 소스가 아닙니다.") }
        case "wav":
            guard tag(0) == "RIFF", tag(8) == "WAVE" else { throw Failure("WAV 소스를 확인하세요.") }
        case "mp3":
            guard tag(0,3) == "ID3" || (data[0] == 0xff && data[1]&0xe0 == 0xe0) else { throw Failure("MP3 소스를 확인하세요.") }
        default: throw Failure("지원하지 않는 영상 또는 오디오 형식입니다.")
        }
        let url = base.appendingPathComponent(String(id)+"."+ext)
        try data.write(to:url, options:.withoutOverwriting)
        let input = asset(url)
        guard !input.hasProtectedContent, input.isReadable, input.duration.seconds.isFinite, input.duration.seconds > 0 else {
            throw Failure("보호되었거나 읽을 수 없는 미디어입니다.")
        }
        return input
    }

    static func frame(_ path: String, at: Double, edge: Int, workspace: Workspace) throws -> Data {
        try local { folder in
            var budget=Workspace.maxFile
            let input=try source(path,workspace,folder,0,&budget)
            guard at >= 0, at < input.duration.seconds, !input.tracks(withMediaType:.video).isEmpty,
                  (64...4096).contains(edge) else { throw Failure("추출할 시각과 영상 크기를 확인하세요.") }
            let generator=AVAssetImageGenerator(asset:input)
            generator.appliesPreferredTrackTransform=true
            generator.maximumSize=CGSize(width:edge,height:edge)
            generator.requestedTimeToleranceBefore=CMTime(seconds:0.08,preferredTimescale:600)
            generator.requestedTimeToleranceAfter=generator.requestedTimeToleranceBefore
            let image=try generator.copyCGImage(at:CMTime(seconds:at,preferredTimescale:60000),actualTime:nil)
            let out=NSMutableData()
            guard let dest=CGImageDestinationCreateWithData(out,"public.png" as CFString,1,nil) else {
                throw Failure("영상 프레임을 준비할 수 없습니다.")
            }
            CGImageDestinationAddImage(dest,image,nil)
            guard CGImageDestinationFinalize(dest) else { throw Failure("프레임을 저장할 수 없습니다.") }
            return out as Data
        }
    }

    static func edit(_ raw: String, workspace: Workspace) throws -> [String:Any] {
        let req=try JSONDecoder().decode(Request.self,from:Data(raw.utf8))
        let ext=(req.output as NSString).pathExtension.lowercased()
        let audioOnly=ext=="m4a", silent=req.mute==true
        guard !workspace.readOnly, ["mp4","mov","m4a"].contains(ext), !(audioOnly && silent),
              (1...32).contains(req.sources.count) else { throw Failure("출력 종류와 1~32개의 소스를 지정하세요.") }
        return try local { folder in
            var remaining=Workspace.maxOutput, assets=[String:AVURLAsset]()
            let timeline=AVMutableComposition()
            let video=audioOnly ? nil : timeline.addMutableTrack(withMediaType:.video,preferredTrackID:kCMPersistentTrackID_Invalid)
            var audio: AVMutableCompositionTrack?
            var cursor=CMTime.zero, canvas=CGSize.zero
            var instructions=[AVMutableVideoCompositionInstruction]()
            var frameRate:Int32=30
            for (i,cut) in req.sources.enumerated() {
                let clip:AVURLAsset
                if let cached=assets[cut.path] { clip=cached }
                else {
                    clip=try source(cut.path,workspace,folder,i,&remaining)
                    assets[cut.path]=clip
                }
                let start=cut.start ?? 0, end=cut.end ?? clip.duration.seconds
                guard start.isFinite,end.isFinite,start>=0,end>start,end<=clip.duration.seconds+0.001,
                      end-start>=0.04, cursor.seconds+end-start<=600.001 else {
                    throw Failure("구간은 0.04초 이상, 전체는 10분 이내입니다. 소스의 시작과 끝을 확인하세요.")
                }
                let time=CMTimeRange(start:CMTime(seconds:start,preferredTimescale:60000),
                                     end:CMTimeMinimum(clip.duration,CMTime(seconds:end,preferredTimescale:60000)))
                if !audioOnly {
                    guard let src=clip.tracks(withMediaType:.video).first, let dest=video else {
                        throw Failure("영상 출력에는 각 소스에 영상 트랙이 필요합니다.")
                    }
                    let rotated=CGRect(origin:.zero,size:src.naturalSize).applying(src.preferredTransform).standardized
                    guard [rotated.width,rotated.height].allSatisfy({$0.isFinite && $0 >= 2 && $0 <= 8192}) else {
                        throw Failure("영상의 가로와 세로는 8192픽셀 이내여야 합니다.")
                    }
                    if i==0 {
                        let cap=min(1,3840/max(rotated.width,rotated.height))
                        canvas=CGSize(width:max(2,floor(rotated.width*cap/2)*2),height:max(2,floor(rotated.height*cap/2)*2))
                        let fps=src.nominalFrameRate
                        if fps.isFinite && fps>0 { frameRate=Int32(min(60,max(1,fps.rounded()))) }
                    }
                    try dest.insertTimeRange(time,of:src,at:cursor)
                    // Centre each oriented clip without cropping or stretching.
                    let k=min(canvas.width/rotated.width,canvas.height/rotated.height)
                    let transform=src.preferredTransform
                        .concatenating(CGAffineTransform(translationX:-rotated.minX,y:-rotated.minY))
                        .concatenating(CGAffineTransform(scaleX:k,y:k))
                        .concatenating(CGAffineTransform(translationX:(canvas.width-rotated.width*k)/2,y:(canvas.height-rotated.height*k)/2))
                    let layer=AVMutableVideoCompositionLayerInstruction(assetTrack:dest)
                    layer.setTransform(transform,at:cursor)
                    let instruction=AVMutableVideoCompositionInstruction()
                    instruction.timeRange=CMTimeRange(start:cursor,duration:time.duration)
                    instruction.layerInstructions=[layer]
                    instructions.append(instruction)
                }
                if !silent {
                    if let src=clip.tracks(withMediaType:.audio).first {
                        if audio==nil { audio=timeline.addMutableTrack(withMediaType:.audio,preferredTrackID:kCMPersistentTrackID_Invalid) }
                        guard let dest=audio else { throw Failure("오디오 트랙을 만들 수 없습니다.") }
                        let audible=CMTimeRangeGetIntersection(time,otherRange:src.timeRange)
                        if audible.duration.seconds>0 {
                            try dest.insertTimeRange(audible,of:src,at:cursor+(audible.start-time.start))
                        } else if audioOnly { throw Failure("이 구간에는 오디오가 없습니다.") }
                    } else if audioOnly { throw Failure("오디오 트랙이 없는 소스입니다.") }
                }
                cursor=cursor+time.duration
            }
            let preset=audioOnly ? AVAssetExportPresetAppleM4A : AVAssetExportPresetHighestQuality
            guard let session=AVAssetExportSession(asset:timeline,presetName:preset) else { throw Failure("출력 설정을 확인하세요.") }
            let dest=folder.appendingPathComponent("output."+ext)
            session.outputURL=dest
            let target:AVFileType=audioOnly ? .m4a : (ext=="mp4" ? .mp4 : .mov)
            guard session.supportedFileTypes.contains(target) else { throw Failure("이 Mac에서 해당 형식을 내보낼 수 없습니다.") }
            session.outputFileType=target
            session.metadata=[]
            session.fileLengthLimit=Int64(Workspace.maxOutput)
            if !audioOnly {
                let map=AVMutableVideoComposition()
                map.instructions=instructions
                map.renderSize=canvas
                map.frameDuration=CMTime(value:1,timescale:frameRate)
                session.videoComposition=map
            }
            let ready=DispatchSemaphore(value:0)
            session.exportAsynchronously { ready.signal() }
            guard ready.wait(timeout:.now()+300) == .success else {
                session.cancelExport()
                throw Failure("내보내기 시간이 길어졌습니다. 구간을 나눠 주세요.")
            }
            guard session.status == .completed else {
                throw Failure("미디어 내보내기에 실패했습니다. 구간, 용량, 코덱을 확인하세요.")
            }
            let result=asset(dest),duration=result.duration.seconds
            let hasSound = !result.tracks(withMediaType:.audio).isEmpty
            guard duration.isFinite,abs(duration-cursor.seconds)<=max(0.12,1.1/Double(frameRate)),
                  result.tracks(withMediaType:.video).isEmpty==audioOnly,
                  hasSound==(audio != nil) else { throw Failure("출력 길이 또는 트랙이 예상과 달라 저장하지 않았습니다.") }
            let size=try dest.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
            guard size>0,size<=Workspace.maxOutput else { throw Failure("출력 파일은 128MB까지 가능합니다.") }
            try workspace.write(req.output,Data(contentsOf:dest))
            return ["output":req.output,"bytes":size,"seconds":duration,"audio":hasSound,"video":!audioOnly,
                    "width":Int(canvas.width),"height":Int(canvas.height),"clips":req.sources.count]
        }
    }
}

