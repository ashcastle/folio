import Foundation
import Darwin

let usage = """
Folio \(OfficerBuild.version) · Mac용 문서 및 미디어 도구

  folio tools [--format openai|responses|mcp] [--read-only]
  folio call <도구> [JSON|-] --root <작업 폴더>
  folio run [JSON|-] --root <작업 폴더> [--read-only]
  folio run --jsonl --root <작업 폴더> [--read-only] [--idle-seconds 초]
  folio mcp --root <작업 폴더> [--read-only] [--idle-seconds 초]
  folio mcp-config --root <작업 폴더> [--read-only] [--idle-seconds 초] [--format json|codex]
  folio doctor | --version | --licenses

  folio call officer_list '{}' --root .
  folio call officer_read '{"path":"회의록.hwp"}' --root .
  folio call officer_replace '{"path":"초안.docx","find":"검토 중","replace":"확정","output":"최종.docx"}' --root .

기존 officer 명령과 officer_로 시작하는 도구 이름도 계속 쓸 수 있습니다.
mcp-config는 연결 설정 예시만 출력합니다. AI 클라이언트 설정 파일을 수정하지 않습니다.
run은 도구 호출 객체 하나를 받습니다. JSON을 생략하거나 - 로 지정하면 표준 입력을 읽습니다.
run --jsonl은 표준 입력 한 줄마다 호출하고 응답합니다. 실패해도 다음 줄을 처리합니다.
도구 호출이 30초간 없으면 연결은 그대로 두고 엔진 메모리를 정리합니다.
--idle-seconds로 1~3600초를 지정하거나 0으로 엔진을 계속 유지할 수 있습니다.
mcp는 표준 입출력으로만 통신합니다. 작업 폴더 안에 새 파일만 만들며 원본을 덮어쓰지 않습니다.
"""

let limit = 2 * 1024 * 1024
func output(_ value: String) {
    FileHandle.standardOutput.write(Data((value + "\n").utf8))
}
func json(_ value: Any) -> String {
    guard let bytes = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes]) else {
        return "{\"error\":\"JSON\"}"
    }
    return String(decoding: bytes, as: UTF8.self)
}

// Keep the open workspace capability and the line decoder alive across idle
// periods. Drop the entire JSContext, including compiled modules and large
// WebAssembly memories. This runs between requests on the JS thread itself.
// No periodic polling, wakeups or release timer while no modules are resident.
func stream(workspace: Workspace, idle: Int, _ receive: (Runtime, String?) throws -> Void) throws {
    var runtime: Runtime?
    var deadline: UInt64?
    let interval = UInt64(idle) * 1_000_000_000
    var buffer = [UInt8](repeating: 0, count: 32768)
    var line = Data()
    var overflow = false
    func emit() throws {
        if overflow || !line.isEmpty {
            try autoreleasepool {
                if runtime == nil {
                    runtime = try Runtime(workspace: workspace, readOnly: workspace.readOnly)
                }
                guard let vm = runtime else { throw Failure("편집 엔진을 준비하지 못했습니다.") }
                let text = overflow ? nil : String(data: line, encoding: .utf8)
                try receive(vm, text)
                // Client pings and tool-list requests must not pin heavy editors.
                if idle > 0 && (deadline == nil || (text != nil && vm.toolRequest)) {
                    deadline = DispatchTime.now().uptimeNanoseconds + interval
                }
            }
        }
        line.removeAll(keepingCapacity: true)
        overflow = false
    }
    while true {
        if let end = deadline {
            let now = DispatchTime.now().uptimeNanoseconds
            if now >= end {
                autoreleasepool { runtime = nil }
                deadline = nil
                continue
            }
            var descriptor = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
            let timeout = Int32((end - now + 999_999) / 1_000_000)
            let ready = poll(&descriptor, 1, timeout)
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            if ready < 0 { throw Failure("표준 입력을 기다릴 수 없습니다.") }
        }
        let n = read(STDIN_FILENO, &buffer, buffer.count)
        if n < 0 && errno == EINTR { continue }
        if n < 0 { throw Failure("표준 입력을 읽지 못했습니다.") }
        if n == 0 { try emit(); return }
        for byte in buffer.prefix(n) {
            if byte == 10 { try emit() }
            else if line.count >= limit { overflow = true }
            else if !overflow { line.append(byte) }
        }
    }
}

func start() throws -> Int32 {
    var args = Array(CommandLine.arguments.dropFirst())
    if args.isEmpty || args == ["-h"] || args == ["--help"] || args == ["help"] { output(usage); return 0 }
    if args == ["--version"] { output(OfficerBuild.version); return 0 }
    if args == ["--licenses"] { output(try officerLicenses()); return 0 }
    if args == ["doctor"] {
        let report = try checkInstallation()
        output(json(report))
        return report["ok"] as? Bool == true ? 0 : 1
    }
    let verb = args.removeFirst()
    func option(_ name: String) throws -> String? {
        guard let i = args.firstIndex(of: name) else { return nil }
        guard i + 1 < args.count, !args[i+1].isEmpty, !args[i+1].hasPrefix("--") else { throw Failure("\(name) 값을 입력하세요.") }
        let value = args[i+1]
        args.removeSubrange(i...i+1)
        return value
    }
    let readOnly = args.contains("--read-only")
    if let i = args.firstIndex(of:"--read-only") { args.remove(at:i) }
    if verb == "tools" {
        let format = try option("--format") ?? "openai"
        guard args.isEmpty && ["openai", "responses", "mcp"].contains(format) else { throw Failure("도구 목록 형식을 확인하세요.") }
        let vm = try Runtime(workspace:nil, readOnly: readOnly)
        output(try vm.invoke(verb,format,""))
        return 0
    }
    guard ["mcp", "call", "run", "mcp-config"].contains(verb), let root = try option("--root") else {
        throw Failure("folio call, run, mcp 또는 mcp-config에 --root <작업 폴더>를 명시하세요. folio --help에서 예시를 볼 수 있습니다.")
    }
    let idleArg = try option("--idle-seconds")
    guard let idle = Int(idleArg ?? "30"), (0...3600).contains(idle),
          idleArg == nil || verb == "mcp" || verb == "mcp-config" || (verb == "run" && args.contains("--jsonl")) else {
        throw Failure("--idle-seconds는 mcp, mcp-config, run --jsonl에서 0~3600초까지 지정할 수 있습니다.")
    }
    let workspace = try Workspace(root, readOnly:readOnly)
    if verb == "mcp-config" {
        let format = try option("--format") ?? "json"
        guard ["json", "codex"].contains(format), args.isEmpty, let exe = Bundle.main.executableURL?.resolvingSymlinksInPath().path else {
            throw Failure("mcp-config의 작업 폴더, 읽기 전용 옵션과 설정 형식(json, codex)을 확인하세요.")
        }
        let path = URL(fileURLWithPath: root, isDirectory: true).resolvingSymlinksInPath().path
        let options = ["mcp","--root",path] + (readOnly ? ["--read-only"] : []) + (idleArg != nil ? ["--idle-seconds",String(idle)] : [])
        if format == "codex" {
            // A JSON UTF-8 string quoted without escaping '/' is a TOML basic
            // string after escaping DEL. Print text only, never edit a config.
            func quoted(_ s: String) -> String {
                String(json([s]).dropFirst().dropLast()).replacingOccurrences(of: "\u{7f}", with: "\\u007F")
            }
            output("[mcp_servers.folio]\ncommand = \(quoted(exe))\nargs = [\(options.map(quoted).joined(separator: ", "))]")
        } else {
            output(json(["mcpServers":["folio":["command":exe, "args":options] as [String:Any]]]))
        }
        return 0
    }
    if verb == "mcp" {
        guard args.isEmpty else { throw Failure("mcp 옵션을 확인하세요.") }
        try stream(workspace: workspace, idle: idle) { vm, line in
            guard let text = line else {
                output(json(["jsonrpc":"2.0","id":NSNull(),"error":["code":-32700,"message":"UTF-8 JSON 한 줄은 2MB까지 가능합니다."]]))
                return
            }
            let response = try vm.invoke("mcp","",text)
            if !response.isEmpty { output(response) }
        }
        return 0
    }
    if verb == "run", args.contains("--jsonl") {
        guard args == ["--jsonl"] || args == ["--jsonl", "-"] else {
            throw Failure("run --jsonl은 표준 입력으로 도구 호출을 한 줄씩 받습니다.")
        }
        // Reuse the same JS engine and root directory handle for a pipeline.
        // Emit each response before asking for more input. Never buffer results
        // or treat a model-supplied argument as a command or workspace option.
        var failed = false
        try stream(workspace: workspace, idle: idle) { vm, line in
            guard let text = line else {
                output(json(["ok":false,"error":"UTF-8 JSON 한 줄은 2MB까지 가능합니다."]))
                failed = true
                return
            }
            let result = try vm.invoke("run","",text)
            if !result.hasPrefix("{\"ok\":true,") { failed = true }
            output(result)
        }
        return failed ? 1 : 0
    }
    var name = ""
    if verb == "call" {
        guard !args.isEmpty else { throw Failure("호출할 도구 이름을 지정하세요.") }
        name = args.removeFirst()
    }
    guard args.count <= 1 else { throw Failure("도구 호출은 JSON 하나씩 전달하세요.") }
    var raw: String
    if args.isEmpty || args.first == "-" {
        if isatty(STDIN_FILENO) == 1 && args.isEmpty { raw = "{}" }
        else {
            var bytes = Data()
            while bytes.count <= limit, let block = try FileHandle.standardInput.read(upToCount:min(32768,limit + 1 - bytes.count)), !block.isEmpty {
                bytes.append(block)
            }
            guard bytes.count <= limit, let text = String(data: bytes, encoding: .utf8) else {
                throw Failure("UTF-8 JSON은 2MB까지 가능합니다.")
            }
            raw = text.isEmpty ? "{}" : text
        }
    } else { raw = args[0] }
    guard raw.utf8.count <= limit else { throw Failure("요청은 2MB까지 가능합니다.") }
    let vm = try Runtime(workspace:workspace, readOnly:readOnly)
    let result = try vm.invoke(verb,name,raw)
    output(result)
    return result.hasPrefix("{\"ok\":true,") ? 0 : 1
}

do { exit(try start()) }
catch {
    let message = json(["ok":false, "error":String(describing:error)])
    if CommandLine.arguments.dropFirst().first == "mcp" {
        FileHandle.standardError.write(Data((message + "\n").utf8))
    } else { output(message) }
    exit(2)
}
