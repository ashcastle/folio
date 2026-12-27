import Darwin
import Foundation

struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

// A capability for exactly one directory. Continue from an open directory
// descriptor on every step so a replaced symlink cannot redirect an operation.
final class Workspace {
    static let maxFile = 64 * 1024 * 1024
    static let maxOutput = 128 * 1024 * 1024
    let readOnly: Bool
    private var root: Int32 = -1
    private let directoryFlags = O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW

    init(_ directory: String, readOnly: Bool) throws {
        self.readOnly = readOnly
        guard !directory.isEmpty, !directory.utf8.contains(0) else { throw Failure("--root에 작업 폴더를 지정하세요.") }
        root = open(directory, directoryFlags)
        guard root >= 0 else { throw Failure("작업 폴더를 열 수 없습니다. 실제 폴더를 지정하세요.") }
        var a = stat(), b = stat()
        guard fstat(root, &a) == 0, stat("/", &b) == 0, a.st_dev != b.st_dev || a.st_ino != b.st_ino else {
            throw Failure("시스템 루트 대신 문서가 있는 작업 폴더를 선택하세요.")
        }
    }
    deinit { if root >= 0 { close(root) } }

    private func valid(_ name: String) -> Bool {
        // POSIX separates paths by bytes even if a combining mark follows a slash.
        let bytes = name.utf8
        return !bytes.isEmpty && bytes.first != 46 && bytes.count <= 255 &&
            bytes.allSatisfy { $0 > 31 && $0 != 127 && $0 != 47 && $0 != 92 && $0 != 58 }
    }
    private func parent<T>(_ path: String, _ action: (Int32, String) throws -> T) throws -> T {
        guard path.utf8.count < 4096 else { throw Failure("경로가 너무 깁니다.") }
        var parts = path.utf8.split(separator: 47, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
        guard parts.count <= 32, parts.allSatisfy(valid),
              let name = parts.popLast() else { throw Failure("숨김 경로와 상위 경로를 빼고 작업 폴더 기준 상대 경로를 지정하세요.") }
        var fd = dup(root)
        guard fd >= 0 else { throw Failure("작업 폴더를 사용할 수 없습니다.") }
        defer { close(fd) }
        for part in parts {
            let next = openat(fd, part, directoryFlags)
            guard next >= 0 else { throw Failure("작업 폴더 안의 기존 하위 폴더만 사용할 수 있습니다.") }
            close(fd)
            fd = next
        }
        return try action(fd, name)
    }
    func list(_ path: String) throws -> [[String: Any]] {
        try parent(path.isEmpty ? "files" : path + "/files") { dir, _ in
            // dup() shares offsets. Re-open "." for repeatable, independent enumeration.
            let fd = openat(dir, ".", directoryFlags)
            guard fd >= 0 else { throw Failure("폴더를 열 수 없습니다.") }
            guard let stream = fdopendir(fd) else { close(fd); throw Failure("폴더를 읽을 수 없습니다.") }
            defer { closedir(stream) }
            var result: [[String: Any]] = []
            while let entry = readdir(stream) {
                let count = Int(entry.pointee.d_namlen)
                let name = withUnsafeBytes(of: &entry.pointee.d_name) { String(bytes: $0.prefix(count), encoding: .utf8) }
                guard let name = name, valid(name) else { continue }
                var meta = stat()
                guard fstatat(fd, name, &meta, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
                let kind = meta.st_mode & S_IFMT
                guard kind == S_IFDIR || (kind == S_IFREG && meta.st_nlink == 1) else { continue }
                if result.count >= 10000 { throw Failure("항목이 10,000개를 넘습니다. 하위 폴더를 지정하세요.") }
                result.append(["name": name.precomposedStringWithCanonicalMapping, "directory": kind == S_IFDIR,
                               "bytes": kind == S_IFDIR ? 0 : Int(meta.st_size)])
            }
            return result
        }
    }
    func read(_ path: String) throws -> Data {
        try parent(path) { dir, name in
            var before = stat(), meta = stat()
            guard fstatat(dir, name, &before, AT_SYMLINK_NOFOLLOW) == 0, before.st_mode & S_IFMT == S_IFREG,
                  before.st_nlink == 1 else { throw Failure("실제 파일을 찾을 수 없습니다. 링크는 사용할 수 없습니다.") }
            let fd = openat(dir, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
            guard fd >= 0 else { throw Failure("파일을 읽을 수 없습니다.") }
            defer { close(fd) }
            guard fstat(fd, &meta) == 0, meta.st_mode & S_IFMT == S_IFREG, meta.st_nlink == 1,
                  meta.st_ino == before.st_ino, meta.st_dev == before.st_dev, meta.st_size <= Self.maxFile else {
                throw Failure("64MB 이하의 일반 파일을 지정하세요.")
            }
            var data = Data(count: Int(meta.st_size))
            try data.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) in
                var cursor = 0
                while cursor < raw.count {
                    let amount = Darwin.read(fd, raw.baseAddress!.advanced(by: cursor), raw.count - cursor)
                    if amount < 0 && errno == EINTR { continue }
                    guard amount > 0 else { throw Failure("파일을 모두 읽지 못했습니다.") }
                    cursor += amount
                }
            }
            var end = stat()
            guard fstat(fd, &end) == 0, end.st_size == meta.st_size, end.st_mtimespec.tv_sec == meta.st_mtimespec.tv_sec,
                  end.st_mtimespec.tv_nsec == meta.st_mtimespec.tv_nsec else { throw Failure("읽는 동안 파일이 바뀌었습니다. 다시 시도하세요.") }
            return data
        }
    }
    // Reject known collisions before starting an expensive export. The
    // exclusive rename in write remains the authority even after this check.
    func checkNewOutput(_ path: String) throws {
        guard !readOnly else { throw Failure("읽기 전용 모드입니다.") }
        try parent(path) { dir, name in
            var existing = stat()
            if fstatat(dir, name, &existing, AT_SYMLINK_NOFOLLOW) == 0 {
                throw Failure("출력 경로에 이미 파일이 있습니다. 새 이름을 사용하세요.")
            }
            guard errno == ENOENT else { throw Failure("출력 위치를 확인할 수 없습니다.") }
        }
    }
    func write(_ path: String, _ bytes: Data) throws {
        guard !readOnly else { throw Failure("읽기 전용 모드입니다.") }
        guard bytes.count <= Self.maxOutput else { throw Failure("출력 파일이 128MB를 넘습니다.") }
        try parent(path) { dir, name in
            let temp = ".officer-" + UUID().uuidString
            let fd = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, mode_t(0o600))
            guard fd >= 0 else { throw Failure("작업 폴더에 파일을 만들 수 없습니다.") }
            var committed = false
            defer { close(fd); if !committed { unlinkat(dir, temp, 0) } }
            try bytes.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
                var cursor = 0
                while cursor < raw.count {
                    let amount = Darwin.write(fd, raw.baseAddress!.advanced(by: cursor), raw.count - cursor)
                    if amount < 0 && errno == EINTR { continue }
                    guard amount > 0 else { throw Failure("새 파일에 쓰지 못했습니다.") }
                    cursor += amount
                }
            }
            guard fsync(fd) == 0 else { throw Failure("저장 결과를 동기화하지 못했습니다.") }
            // Commit without ever overwriting an existing destination, even on a race.
            if renameatx_np(dir, temp, dir, name, UInt32(RENAME_EXCL)) != 0 {
                throw Failure(errno == EEXIST ? "출력 경로에 이미 파일이 있습니다. 새 이름을 사용하세요." : "결과 파일을 저장하지 못했습니다.")
            }
            committed = true
        }
    }
}
