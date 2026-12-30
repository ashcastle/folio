"""Exercise a real Folio 3D window in a disposable profile (requires a GUI)."""

import argparse
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time


def elapsed(start):
    return round((time.monotonic() - start) * 1000)


def wait_for(process, condition, label, timeout=60):
    deadline = time.monotonic() + timeout
    while process.poll() is None and time.monotonic() < deadline:
        value = condition()
        if value:
            return value
        time.sleep(0.01)
    raise RuntimeError(f"Failed waiting for {label}, exit status {process.poll()}")


@contextmanager
def window(binary, profile, label, *args):
    # No preference, document, control token or recovery data is shared with
    # a running instance. Only talk to a process created by this test.
    env = {k: v for k, v in os.environ.items() if not k.startswith("SOLIDCRAFT_")}
    profile.mkdir(exist_ok=True)
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"):
        env[key] = str(profile)
    for key in ("SETTINGS", "RECOVERY", "CONTROL"):
        env["SOLIDCRAFT_" + key + "_DIR"] = str(profile / key)
    env.update(FOLIO_LANGUAGE="ko", SOLIDCRAFT_PROFILE_STARTUP="1")
    log = profile / (label + ".log")
    with log.open("wb") as output:
        start = time.monotonic()
        linux = sys.platform.startswith("linux")
        process = subprocess.Popen([binary, *args], cwd=profile, env=env, stdout=output, stderr=subprocess.STDOUT,
                                   start_new_session=linux)
        try:
            yield process, start, log
        except Exception:
            print(log.read_text(encoding="utf-8", errors="replace")[-4000:])
            raise
        finally:
            if process.poll() is None:
                if linux:
                    # The normal Linux launch supervises a separate window.
                    # Signal only this test session, including its window.
                    try:
                        os.killpg(process.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                else:
                    process.terminate()
                try:
                    process.wait(60 if linux else 8)
                except subprocess.TimeoutExpired:
                    if linux:
                        os.killpg(process.pid, signal.SIGKILL)
                    else:
                        process.kill()
                    process.wait()
                    raise


def close_windows_modeler(process, binary):
    """Close the test's window, which can belong to its watchdog's child."""
    import ctypes as c
    from ctypes import wintypes as w

    class ProcessEntry(c.Structure):
        _fields_ = [
            ("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD), ("heap", c.c_size_t),
            ("module", w.DWORD), ("threads", w.DWORD), ("parent", w.DWORD),
            ("priority", w.LONG), ("flags", w.DWORD), ("name", w.WCHAR * 260),
        ]

    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.argtypes = [w.DWORD, w.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [w.HANDLE, c.POINTER(ProcessEntry)]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    if snapshot == w.HANDLE(-1).value:
        raise c.WinError(c.get_last_error())
    owners = {process.pid}
    try:
        entry = ProcessEntry(size=c.sizeof(ProcessEntry))
        more = kernel.Process32FirstW(snapshot, c.byref(entry))
        while more:
            if entry.parent == process.pid and entry.name.casefold() == binary.name.casefold():
                owners.add(entry.pid)
            more = kernel.Process32NextW(snapshot, c.byref(entry))
    finally:
        kernel.CloseHandle(snapshot)

    user = c.WinDLL("user32", use_last_error=True)
    callback = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    user.EnumWindows.argtypes = [callback, w.LPARAM]
    user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
    user.IsWindowVisible.argtypes = [w.HWND]
    user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]

    def close():
        windows = []

        @callback
        def collect(hwnd, _):
            owner = w.DWORD()
            user.GetWindowThreadProcessId(hwnd, c.byref(owner))
            if owner.value in owners and user.IsWindowVisible(hwnd):
                windows.append(hwnd)
            return True

        if not user.EnumWindows(collect, 0):
            raise c.WinError(c.get_last_error())
        if not windows or process.poll() is not None:
            return False
        if not user.PostMessageW(windows[0], 0x0010, 0, 0):  # WM_CLOSE
            raise c.WinError(c.get_last_error())
        return True

    wait_for(process, close, "test window on Windows")
    if process.wait(60):
        raise RuntimeError("3D window did not quit cleanly between benchmark runs")


def launch(binary, directory, count, design=None):
    # No control flags in this pass. Measure the same startup path GPUI uses.
    files = []
    if design is not None:
        # Route even the editor's file lock and any recovery writes to scratch.
        directory.mkdir(exist_ok=True)
        fixture = directory / design.name
        shutil.copyfile(design, fixture)
        files.append(str(fixture))
    for i in range(count):
        with window(binary, directory, f"start-{i+1}", *files) as (process, start, log):
            def markers():
                return {step: int(ms) for ms, step in re.findall(
                    r"startup\s+(\d+) ms\s+([^\n\r]+)", log.read_text(encoding="utf-8", errors="replace"))}

            ready = "app up (3D view ready)"
            wait_for(process, lambda: markers().get(ready), ready)
            report = {"launch": i + 1, "with_design": bool(files), "wall_ms": elapsed(start), "startup_ms": markers()}
            print(json.dumps(report), flush=True)
            if any((directory / "CONTROL").glob("*.token")):
                raise RuntimeError("An ordinary launch should not start a control server")
            if sys.platform == "win32":
                close_windows_modeler(process, binary)
            elif sys.platform == "darwin":
                # Close through AppKit as a user would. Let the window finish
                # shutting down before timing a new process in this profile.
                quit_child = """ObjC.import("AppKit");
function run(args) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));
    if (!app || ObjC.unwrap(app.executableURL.path) !== args[1]) throw Error("Unexpected test process");
    if (!app.terminate) throw Error("Test editor did not accept quit");
}"""
                subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", quit_child,
                                str(process.pid), str(binary)], check=True, timeout=10)
                if process.wait(15):
                    raise RuntimeError("3D window did not quit cleanly between benchmark runs")
        if sys.platform.startswith("linux") and process.returncode:
            raise RuntimeError(f"3D window exited with status {process.returncode}")


@contextmanager
def editor(binary, profile, label, *files, allow_software=False):
    timeout = 120 if allow_software else 60
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        endpoint = probe.getsockname()
    port = str(endpoint[1])
    with window(binary, profile, label, "--control", port, *files) as (process, start, _):
        token = profile / "CONTROL" / (port + ".token")
        owner = token.with_suffix(".pid")

        def ours():
            # On Windows the engine sets the token ACL before publishing
            # its PID. Retry transient sharing violations and accept only
            # the PID of this specific child process.
            try:
                if owner.read_text(encoding="utf-8").split()[:1] == [str(process.pid)]:
                    return token.read_text(encoding="utf-8").strip()
            except (FileNotFoundError, PermissionError):
                pass

        secret = wait_for(process, ours, "private control endpoint", timeout)
        control_ms = elapsed(start)
        with socket.create_connection(endpoint, timeout=timeout) as sock, sock.makefile("rb") as reader:
            def request(method, **params):
                message = {"id": 1, "method": method, "params": params, "token": secret}
                sock.sendall(json.dumps(message).encode() + b"\n")
                line = reader.readline()
                if not line:
                    raise RuntimeError(f"3D window disconnected during {method}")
                response = json.loads(line)
                if not response.get("ok"):
                    raise RuntimeError(f"{method}: {response.get('error')}")
                return response["result"]

            def execute(command, **params):
                return request("engine.execute", command=command, params=params)

            def ready():
                ui = request("ui.inspect")
                view = ui.get("viewport")
                return ui if not ui["file_busy"] and view and min(view[2:]) > 0 else None

            ui = wait_for(process, ready, "interactive viewport", timeout)
            print(json.dumps({"session": label, "control_ms": control_ms, "interactive_ms": elapsed(start),
                              "renderer": ui["renderer"], "adapter": ui["adapter"]}), flush=True)
            if ui["renderer"] != "gpu" and not (allow_software and ui["renderer"] == "cpu"):
                raise RuntimeError("3D acceleration unavailable")
            yield request, execute
            request("app.quit", ask=False)
            if process.wait(timeout):
                raise RuntimeError("3D window did not exit cleanly")


def capture_window(request, path):
    # On a software GPU the first draw of an imported body can take longer
    # than the editor's eight-second capture deadline. Only retry that read.
    # A separate offscreen render cannot prove the actual window was drawn.
    for attempt in range(3):
        try:
            request("ui.screenshot", path=str(path))
        except RuntimeError as error:
            if attempt == 2 or not str(error).startswith("ui.screenshot: no frame was presented"):
                raise
            time.sleep(0.1)
        else:
            with path.open("rb") as stream:
                if stream.read(8) != b"\x89PNG\r\n\x1a\n":
                    raise RuntimeError(f"Invalid window screenshot: {path.name}")
            return


def check(binary, directory, capture, allow_software):
    design = directory / "판형 설계.solidcraft"
    step = design.with_suffix(".step")
    image = design.with_suffix(".png")
    profile = directory / "profile"
    with editor(binary, profile, "edit", allow_software=allow_software) as (request, execute):
        start = time.monotonic()
        execute("solid.box", length=60, width=40, height=10, body_name="판")
        box_ms = elapsed(start)
        for x, radius in ((15, 3), (45, 4)):
            execute("solid.cylinder", radius=radius, height=12, base=[x, 20, -1], operation="cut")
        request("ui.view", view="iso")
        measured = execute("inspect.measure")["total"]["volume_mm3"]
        expected = 60 * 40 * 10 - math.pi * (3 ** 2 + 4 ** 2) * 10
        if not math.isclose(measured, expected, rel_tol=1e-3):
            raise RuntimeError(f"Incorrect volume {measured} for the drilled plate")
        print(json.dumps({"first_box_ms": box_ms, "drilled_plate_ms": elapsed(start)}), flush=True)
        if capture:
            capture_window(request, directory / "창.png")
        render_start = time.monotonic()
        render = request("ui.render", width=600, height=400, path=str(image))
        print(json.dumps({"first_offscreen_render_ms": elapsed(render_start)}), flush=True)
        renderers = {"gpu", "gpu-software", "cpu"} if allow_software else {"gpu"}
        if render.get("renderer") not in renderers or not image.read_bytes().startswith(b"\x89PNG"):
            raise RuntimeError(f"Expected a PNG from {renderers}, got {render.get('renderer')}")
        execute("file.export", path=str(step))
        execute("file.save_as", path=str(design))
        if not step.read_bytes().startswith(b"ISO-10303-21") or design.stat().st_size == 0:
            raise RuntimeError("Saving or STEP export failed")
    start = time.monotonic()
    with editor(binary, profile, "reopen", str(design), allow_software=allow_software) as (request, execute):
        if capture:
            capture_window(request, directory / "다시 열기.png")
            print(json.dumps({"reopen_to_screenshot_ms": elapsed(start)}), flush=True)
        volume = execute("inspect.measure")["total"]["volume_mm3"]
        if not math.isclose(volume, measured):
            raise RuntimeError(f"Unexpected volume {volume} after reopening")
    # Opening a STEP file asks for import options before the first body
    # exists. A ready viewport or a valid STEP header alone misses this path.
    exported = step.read_bytes()
    with editor(binary, profile, "import-step", str(step), allow_software=allow_software) as (request, execute):
        request("ui.key", key="Enter")
        deadline = time.monotonic() + (120 if allow_software else 60)
        while time.monotonic() < deadline:
            if not request("ui.inspect")["file_busy"]:
                imported = execute("inspect.measure")
                if imported["body_count"]:
                    break
            time.sleep(0.05)
        else:
            raise RuntimeError("No solid after accepting the STEP import options")
        step_volume = imported["total"]["volume_mm3"]
        if imported["body_count"] != 1 or not math.isclose(step_volume, expected, rel_tol=1e-3):
            raise RuntimeError(f"Incorrect STEP geometry after import: {imported['total']}")
        if capture:
            capture_window(request, directory / "STEP 가져오기.png")
        converted = directory / "변환한 설계.solidcraft"
        execute("file.save_as", path=str(converted))
        if not converted.stat().st_size or step.read_bytes() != exported:
            raise RuntimeError("Saving the imported design failed or changed the STEP source")
    print(json.dumps({"volume_mm3": volume, "step_volume_mm3": step_volume,
                      "design_bytes": design.stat().st_size, "step_bytes": len(exported), "render": render["renderer"]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--artifacts", type=Path, help="retain test artifacts in a new subdirectory")
    parser.add_argument("--startup", type=int, default=0, help="also time this many ordinary launches")
    parser.add_argument("--startup-design", type=Path, help="launch with a copy of this .solidcraft design")
    parser.add_argument("--screenshot", action="store_true", help="capture the visible editor window")
    parser.add_argument("--allow-software", action="store_true", help="exercise software fallback in a VM")
    args = parser.parse_args()
    if args.startup < 0:
        parser.error("--startup cannot be negative")
    if args.startup_design and (args.startup <= 0 or args.startup_design.suffix.lower() != ".solidcraft"):
        parser.error("--startup-design requires a .solidcraft file and a positive --startup count")
    executable = args.binary.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="folio-solid-") as scratch:
        folder = Path(scratch).resolve()
        if args.artifacts:
            folder = Path(tempfile.mkdtemp(prefix="test-", dir=args.artifacts.resolve(strict=True)))
            print(folder, flush=True)
        launch(executable, folder / "launch", args.startup, args.startup_design)
        check(executable, folder, args.screenshot, args.allow_software)
