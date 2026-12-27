"""Measure only the child CLI's physical memory during idle periods on macOS.

Run python3 -B scripts/macos/test-cli-idle.py /path/to/officer [--compare].
The workloads use temporary synthetic files and do not start a model or the app.
"""
import argparse
import ctypes
import json
from pathlib import Path
import select
import subprocess
import tempfile
import time

parser = argparse.ArgumentParser()
parser.add_argument("binary", type=Path)
parser.add_argument("--compare", action="store_true")
parser.add_argument("--default", action="store_true")
args = parser.parse_args()
binary = args.binary.resolve(strict=True)
lib = ctypes.CDLL("/usr/lib/libproc.dylib")


def physical(pid):
    # sys/resource.h, rusage_info_v0: UUID, 7 uint64s, footprint, start, exit.
    data = (ctypes.c_uint64 * 12)()
    if lib.proc_pid_rusage(pid, 0, ctypes.byref(data)):
        raise RuntimeError("Cannot measure the child process")
    return round(data[9] / 1048576, 2)


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False) + "\n").encode()


def receive(process):
    if not select.select([process.stdout], [], [], 90)[0]:
        raise TimeoutError("No response from Folio")
    raw = process.stdout.readline()
    if not raw:
        raise RuntimeError("Folio exited early")
    return json.loads(raw)


def run(root, options):
    return subprocess.Popen([binary, *options, "--root", root], stdin=subprocess.PIPE, stdout=subprocess.PIPE)


def finish(process):
    process.stdin.close()
    try:
        assert process.wait(timeout=6) == 0
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
        raise


def workflow(idle):
    with tempfile.TemporaryDirectory(prefix="officer-idle-") as temp:
        folder = Path(temp).resolve()
        opts = ["mcp"]
        if idle is not None:
            opts += ["--idle-seconds", str(idle)]
        child = run(folder, opts)
        request_id = 0

        def rpc(method, **params):
            nonlocal request_id
            request_id += 1
            child.stdin.write(encode(dict(id=request_id, jsonrpc="2.0", method=method, params=params)))
            child.stdin.flush()
            reply = receive(child)
            assert reply["id"] == request_id and "error" not in reply, str(reply)[:200]
            return reply["result"]

        def call(tool, **kwargs):
            result = rpc("tools/call", name="officer_" + tool, arguments=kwargs)
            assert not result["isError"], str(result)[:180]
            return result["structuredContent"]

        try:
            rpc("initialize", protocolVersion="2025-11-25", capabilities={}, clientInfo=dict(name="officer-idle", version="1"))
            child.stdin.write(encode(dict(jsonrpc="2.0", method="notifications/initialized")))
            assert len(rpc("tools/list")["tools"]) == 24
            start = physical(child.pid)
            name = "한글 닭값 꽃잎 읽기"
            call("write", output="첫 문서.hwpx", text=name)
            call("sheet", output="명단.xlsx", values=[["이름", "수량"], [name, 2]])
            call("document", output="요약.docx", title="행사", body=name)
            ticket = dict(title=name, note="확인", fast=True)
            call("pass", output="초대장.png", **ticket)
            call("pass", output="준비.png", **ticket)
            before = physical(child.pid)
            # A keepalive is not a tool call. The transport must remain usable.
            start_wait = time.monotonic()
            wait_seconds = 30 if idle is None else max(2, idle)
            deadline = start_wait + wait_seconds + 1.25
            while time.monotonic() < deadline:
                time.sleep(min(0.45, max(0, deadline-time.monotonic())))
                assert rpc("ping") == {}
            after = physical(child.pid)
            waited = round(time.monotonic() - start_wait, 2)
            if idle != 0 and before > 200:
                assert after < before * 0.75, (before, after, waited)
            t = time.monotonic()
            call("pass", output="다시.png", **ticket)
            first_ms = round((time.monotonic() - t)*1000)
            assert (folder/"초대장.png").read_bytes() == (folder/"다시.png").read_bytes()
            assert name in call("read", path="첫 문서.hwpx")["text"]
            assert name in call("read", path="명단.xlsx")["text"]
            assert name in call("read", path="요약.docx")["text"]
            stats = dict(idle=idle if idle is not None else "default", startMiB=start,
                         busyMiB=before, idleMiB=after, waitedSeconds=waited, nextPNGMs=first_ms)
            print("WORKLOAD", json.dumps(stats), flush=True)
            return stats
        finally:
            finish(child)


def partial_and_access(mcp):
    with tempfile.TemporaryDirectory(prefix="officer-split-") as temp:
        root = Path(temp).resolve()/"작업"
        root.mkdir()
        (root/"메모.txt").write_text("이전 폴더", encoding="utf8")
        args = ["mcp"] if mcp else ["run", "--jsonl"]
        proc = run(root, [*args, "--read-only", "--idle-seconds", "1"])

        def send(call_id, tool, params):
            call = dict(name="officer_"+tool, arguments=params)
            if mcp:
                return encode(dict(id=call_id, jsonrpc="2.0", method="tools/call", params=call))
            return encode(dict(call_id=call_id, **call))

        try:
            if mcp:
                proc.stdin.write(encode(dict(jsonrpc="2.0", method="initialize", params=dict(protocolVersion="2025-11-25", capabilities={}, clientInfo=dict(name="test",version="1")), id=0)))
                proc.stdin.flush()
                assert receive(proc)["id"] == 0
                proc.stdin.write(encode(dict(jsonrpc="2.0", method="notifications/initialized")))
            proc.stdin.write(send(1, "list", {}))
            proc.stdin.flush()
            assert "메모.txt" in str(receive(proc))
            root.rename(root.with_name("원래 작업"))
            root.mkdir()
            (root/"메모.txt").write_text("다른 폴더", encoding="utf8")
            message = send(2, "read", dict(path="메모.txt"))
            split = message.index("메모".encode())+1
            proc.stdin.write(message[:split])
            proc.stdin.flush()
            time.sleep(1.6)
            proc.stdin.write(message[split:])
            proc.stdin.flush()
            result = receive(proc)
            assert "이전 폴더" in str(result) and "다른 폴더" not in str(result)
            if mcp:
                proc.stdin.write(send(3, "write", dict(output="금지.txt", text="금지")))
                proc.stdin.flush()
                assert receive(proc)["error"]["code"] == -32602
                assert not list(Path(temp).rglob("금지.txt"))
            else:
                proc.stdin.write(send(3, "list", {}))
                proc.stdin.flush()
                assert receive(proc)["call_id"] == 3
        finally:
            finish(proc)
    print("Workspace identity and split UTF-8 input OK", args)


if args.default:
    workflow(None)
elif args.compare:
    for i in range(3):
        for idle in ([0, 2] if i % 2 == 0 else [2, 0]):
            workflow(idle)
else:
    workflow(2)
for mode in [True, False]:
    partial_and_access(mode)

