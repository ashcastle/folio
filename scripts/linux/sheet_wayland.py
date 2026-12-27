"""Drive a native Wayland Folio client in a nested Weston kiosk on a private X display."""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import time

from PIL import ImageChops


@contextmanager
def process(out, name, command, env):
    with (out / f"{name}.log").open("wb") as log:
        child = sp.Popen(command, env=env, stdin=sp.DEVNULL, stdout=log, stderr=sp.STDOUT)
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=8)
                except sp.TimeoutExpired:
                    child.kill()
                    child.wait()


def selected(image, axis):
    # Sample the body on both sides of the selection and across its centre,
    # outside the menu and headers. A full blue overlay must never pass.
    points = ([(x, 602) for x in (72, 131, 188, 245, 302, 811)] if axis == "columns"
              else [(756, y) for y in (128, 150, 168, 186, 207, 440)])
    values = [image.getpixel(p) for p in points]
    for rgb, inside in zip(values, (False, True, True, True, False, False)):
        if inside and min(rgb) >= 220 and max(rgb) <= 245 and max(rgb)-min(rgb) <= 2:
            continue
        if not inside and min(rgb) >= 251:
            continue
        raise RuntimeError(f"Unexpected {axis} selection colours {values}")


def exercise(out, grab, call, state):
    def shot(name):
        image = grab()
        image.save(out / f"{name}.png")
        return image

    def diff(a, b, box):
        delta = ImageChops.difference(a.crop(box), b.crop(box)).convert("L")
        return sum(delta.histogram()[9:])

    for _ in range(180):
        time.sleep(0.45)
        image = grab()
        # Two populated cells on the first sheet, the address bar and an empty grid.
        if (all(sum(image.crop((163, y, 219, y+14)).convert("L").histogram()[:166]) > 60
                for y in (143, 161)) and image.getpixel((756, 440)) == (255, 255, 255)
                and min(image.getpixel((180, 17))[:2]) < 60):
            break
    else:
        raise RuntimeError("No sheet data in C2 and C3")
    time.sleep(1)
    shot("opened")
    # Do not focus a cell first. The first drag also transfers focus into the frame.
    for axis, start, middle, last, region in (
        ("columns", (131, 111), (188, 111), (245, 111), (191, 121, 338, 441)),
        ("rows", (21, 149), (21, 165), (21, 185), (24, 174, 163, 461)),
    ):
        def point(pos):
            return ["mousemove", *map(str, pos), "sleep", "0.4"]

        call("xdotool", *point(start), "mousedown", "1", "sleep", "0.3",
             *point(middle), *point(last), "mouseup", "1", "sleep", "0.8")
        before = shot(axis)
        selected(before, axis)
        call("xdotool", *point(middle), "click", "3", "sleep", "1",
             *point((784, 501)), *point((898, 571)))
        menu = shot(axis + "-menu")
        selected(menu, axis)
        call("xdotool", "key", "Escape", "sleep", "0.8", *point((543, 704)))
        after = shot(axis + "-after")
        selected(after, axis)
        changed, residual = diff(before, menu, region), diff(before, after, region)
        if changed < 1600 or residual > 500:
            raise RuntimeError(f"{axis} menu did not open or close: {changed}/{residual}")
        state[axis] = {"selection": "B:D" if axis == "columns" else "2:4",
                       "menu_pixels": changed, "residual": residual}
    # A round trip must repaint text without relying on an extra click.
    call("xdotool", "click", "--repeat", "4", "--delay", "110", "5", "sleep", "1.2")
    away = shot("scrolled")
    call("xdotool", "click", "--repeat", "8", "--delay", "110", "4", "sleep", "1.4")
    returned = shot("returned")
    selected(returned, "rows")
    box = (160, 140, 274, 178)
    changed = diff(after, away, box)
    residual = diff(after, returned, box)
    if changed < 220 or residual > 30:
        raise RuntimeError(f"Scroll did not restore C2/C3: {changed}/{residual}")
    state["scroll"] = {"changed_pixels": changed, "residual": residual}


def run(args, grab, call, verify_saved):
    out = args.out
    if args.wayland_sheet.suffix != ".xlsx":
        raise ValueError("Expected the saved XLSX sample from --ime xlsx")
    book = out / "sample.xlsx"
    shutil.copyfile(args.wayland_sheet, book)
    state = {"pass": False, "backend": "wayland", "cells": verify_saved(book)}
    original = sha256(book.read_bytes()).hexdigest()
    env = dict(os.environ, WAYLAND_DISPLAY="folio-west", XDG_SESSION_TYPE="wayland")
    cmd = ["weston", "--backend=x11-backend.so", "--use-pixman", "--width=1280", "--height=900",
           "--shell=kiosk-shell.so", "--socket=" + env["WAYLAND_DISPLAY"], "-i", "0", "--no-config"]
    try:
        with process(out, "weston", cmd, env) as wm:
            socket = Path(env["XDG_RUNTIME_DIR"]) / env["WAYLAND_DISPLAY"]
            for _ in range(80):
                if wm.poll() is not None:
                    raise RuntimeError("Weston exited early")
                time.sleep(0.2)
                match = re.search(r'^\s*(0x[\da-f]+) "Weston Compositor', call("xwininfo", "-root", "-tree"), re.M)
                if match and socket.is_socket():
                    call("xdotool", "windowfocus", match[1])
                    break
            else:
                raise RuntimeError("Missing Weston display")
            # X11 is used only for the outer compositor, screenshots and input.
            for name in ("DISPLAY", "XAUTHORITY"):
                env.pop(name, None)
            env["GDK_BACKEND"] = "wayland"
            with process(out, "app", [args.exe, book], env) as app:
                exercise(out, grab, call, state)
                call("xdotool", "key", "ctrl+q")
                state["exit"] = app.wait(timeout=35)
                if state["exit"] != 0 or sha256(book.read_bytes()).hexdigest() != original:
                    raise RuntimeError("Failed to quit cleanly or changed the saved sheet")
                state["sha256"] = original
                state["pass"] = True
    except (OSError, sp.SubprocessError, RuntimeError) as exc:
        state["error"] = str(exc)
    result = json.dumps(state, ensure_ascii=False, indent=2)
    (out / "result.json").write_text(result + "\n")
    print(result)
    return 0 if state["pass"] else 1
