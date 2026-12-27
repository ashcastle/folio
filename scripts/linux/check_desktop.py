#!/usr/bin/env python3
"""Exercise Folio's installed Linux surface on a new X display, never the user's display."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import signal
import subprocess as sp
import sys
import time

from PIL import ImageChops, ImageGrab, ImageStat

# Launcher centres relative to a new window at 100% scale. A changed layout
# must fail inspection before we accept any result with the wrong editor.
ROWS = (
    (249, "docx hwpx xlsx pptx markdown"),
    (378, "photo light vector fig design film ani"),
    (471, "effect sound cad solid material texture"),
    (599, "word grid deck pdf"),
)
CARDS = {key: (338 + 141 * i, y) for y, row in ROWS for i, key in enumerate(row.split())}
# The window title must identify the selected tool. The document editors
# with a shared untitled name still require visual review of the actual page.
TITLES = {
    "docx": ("Document1", "문서1"), "hwpx": ("Document1", "문서1"),
    "xlsx": ("Book1", "통합 문서1"), "pptx": ("Presentation1", "프레젠테이션1"),
    "markdown": ("Document1", "문서1"), "photo": ("Photo editor 1", "사진 편집 1"),
    "light": ("RAW developer 1", "사진 현상 1"), "vector": ("Vector drawing 1", "벡터 드로잉 1"),
    "fig": ("Interface design 1", "화면 디자인 1"), "design": ("Page layout 1", "편집 디자인 1"),
    "film": ("Video editor 1", "영상 편집 1"), "ani": ("Animation 1", "애니메이션 1"),
    "effect": ("Motion graphics 1", "모션 그래픽 1"), "sound": ("Audio 1", "오디오 1"),
    "cad": ("Drawing 1 - CAD drafting", "도면 1 - CAD 도면"), "solid": ("3D modeling 1", "3D 설계 1"),
    "material": ("New_graph - Material editor", "새 그래프 - 재질 제작"), "texture": ("3D painting 1", "3D 페인팅 1"),
    "word": ("Proofreading 1", "문서 교정 1"), "grid": ("Data analysis 1", "데이터 분석 1"),
    "deck": ("Slide design 1", "슬라이드 디자인 1"), "pdf": ("PDF review 1", "PDF 검토 1"),
}
LANGUAGES = {"en": "en_US.UTF-8", "ko": "ko_KR.UTF-8"}


def call(*args):
    return sp.check_output(args, text=True, stderr=sp.DEVNULL, timeout=8).strip()


def move(x, y, click=False):
    args = ["xdotool", "mousemove", str(x), str(y)]
    if click:
        args += ["sleep", "0.12", "click", "1"]
    call(*args)


def window(app):
    for line in call("wmctrl", "-lpG").splitlines():
        fields = line.split(maxsplit=8)
        if len(fields) == 9 and fields[2] == str(app.pid) and int(fields[5]) > 1000:
            return tuple(map(int, fields[3:7])), fields[8]
    return None, ""


def grab():
    return ImageGrab.grab(xdisplay=os.environ["DISPLAY"]).convert("RGB")


def detail(screen, rect):
    x, y = rect[:2]
    area = screen.crop((x+4, y+67, x+1276, y+860)).resize((420, 260)).convert("L")
    edges = ImageChops.difference(area, ImageChops.offset(area, 1, 0))
    return sum(edges.histogram()[10:]), round(ImageStat.Stat(area).stddev[0], 2)


def has_launcher(screen, rect):
    x, y = rect[:2]
    rail = screen.crop((x+10, y+125, x+232, y+820)).resize((56, 176))
    return sum(1 for r, g, b in rail.getdata() if b-r > 58 and b-g > 35 and b > 178) >= 1650


def await_menu_change(before, region, out, name):
    start = time.monotonic()
    while True:
        time.sleep(0.2)
        screen = grab()
        difference = ImageChops.difference(before.crop(region), screen.crop(region)).convert("L")
        elapsed = time.monotonic() - start
        changed = sum(difference.histogram()[9:])
        if changed > 1250 or elapsed >= 30:
            screen.save(out / (name + ".png"))
            if changed <= 1250:
                raise RuntimeError(f"Menu did not change ({name})")
            return screen, round(elapsed, 2)


def markdown_sample(app, rect, out):
    """A new Markdown source is deliberately blank. Type and check a real split preview."""
    x, y = rect[:2]
    call("xdotool", "type", "--delay", "60", "# Folio")
    call("xdotool", "key", "Return")
    # Clipboard is local to this Xvfb server.
    sp.run(["xclip", "-selection", "clipboard", "-in"], input="문서 편집 27".encode(),
           stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=6, check=True)
    call("xdotool", "key", "ctrl+v")
    for _ in range(60):
        time.sleep(0.2)
        if "*" in window(app)[1]:
            break
    else:
        raise RuntimeError("Typing failed to mark the empty file as modified")
    move(x+126, y+79, True)
    for _ in range(60):
        time.sleep(0.2)
        screen = grab()
        # Text in both the source and the preview, below the toolbar.
        bands = [screen.crop((x+l, y+114, x+r, y+266)).convert("L") for l, r in
                 ((175, 470), (663, 1100))]
        if all(sum(b.histogram()[:170]) > 60 for b in bands):
            return screen
    raise RuntimeError("Missing Markdown text or split preview")


def discard_sample(rect, out):
    # Only used for the unsaved scratch note in the new profile created below.
    x, y = rect[:2]
    for _ in range(60):
        time.sleep(0.25)
        image = grab()
        bar = image.crop((x+540, y+383, x+752, y+419))
        if sum(b-r > 100 and b > 151 for r, g, b in bar.getdata()) > 2800:
            image.save(out / "confirm.png")
            move(x+675, y+480, True)
            return
    raise RuntimeError("No save confirmation for modified Markdown")


IME_EDITORS = ("docx", "hwpx", "xlsx", "pptx", "markdown")
PHRASE = "한글 확인 27"


def verify_saved(path, edited=False):
    """Read the bytes from the real Save dialog, independently of the editor."""
    import xml.etree.ElementTree as ET
    import zipfile

    if path.suffix == ".md":
        actual = path.read_text(encoding="utf-8")
    else:
        with zipfile.ZipFile(path) as archive:
            bad = archive.testzip()
            if bad:
                raise RuntimeError(f"Unreadable document part {bad}")
            def xml(part):
                return ET.fromstring(archive.read(part))

            def text(node):
                return "".join(t.text or "" for t in node.iter() if t.tag.endswith("}t"))

            if path.suffix == ".xlsx":
                strings = [text(entry) for entry in xml("xl/sharedStrings.xml").findall("{*}si")]
                cells = xml("xl/worksheets/sheet1.xml").findall(".//{*}c")
                values = {cell.attrib["r"]: strings[int(cell.findtext("{*}v"))]
                          for cell in cells if cell.get("t") == "s"}
                expected = {"C2": PHRASE, "C3": "셀 수정"}
                if edited:
                    expected["C4"] = "103"
                    values.update({cell.attrib["r"]: cell.findtext("{*}v") for cell in cells
                                   if cell.get("t") in {None, "n"} and cell.find("{*}f") is None})
                if len(cells) != len(expected) or values != expected:
                    raise RuntimeError(f"Unexpected spreadsheet text or cell movement: {values!r}")
                return values
            parts = {".docx": "word/document.xml", ".hwpx": "Contents/section0.xml",
                     ".pptx": "ppt/slides/slide1.xml"}
            actual = text(xml(parts[path.suffix]))
    if actual != PHRASE + ("!" if edited else ""):
        raise RuntimeError(f"Unexpected saved text: {actual!r}")
    return actual


def input_sample(app, name, rect, out, state):
    x, y = rect[:2]
    if name == "pptx":
        call("xdotool", "mousemove", str(x+763), str(y+441), "click", "--repeat", "2", "--delay", "96", "1")
    elif name in {"hwpx", "xlsx"}:
        dx, dy = (451, 259) if name == "hwpx" else (186, 153)
        move(x+dx, y+dy, True)
    move(25, 30)
    time.sleep(0.9)
    # Activate two-set Hangul via IBus. No clipboard or JS for document text.
    call("xdotool", "key", "--delay", "105", "shift+space", *"gksrmf", "space", *"ghkrdls", "space", "2", "7")
    if name == "xlsx":
        call("xdotool", "key", "Return")
        time.sleep(0.45)
        # End the second cell on a composing syllable, then advance once.
        call("xdotool", "key", "--delay", "94", *"tpf", "space", *"tnwjd", "Return")
    for _ in range(100):
        time.sleep(0.2)
        if "*" in window(app)[1]:
            break
    else:
        raise RuntimeError("No change after Hangul input")
    time.sleep(3)
    grab().save(out / "typed.png")
    dest = out / ("sample." + ("md" if name == "markdown" else name))
    if dest.exists():
        raise RuntimeError("Save target already exists")
    call("xdotool", "key", "ctrl+s")
    for _ in range(120):
        time.sleep(0.25)
        dialogs = [line.split(maxsplit=4) for line in call("wmctrl", "-lp").splitlines()]
        if any(len(d) == 5 and d[2] == str(app.pid) and d[4] == "문서 저장" for d in dialogs):
            break
    else:
        raise RuntimeError("GTK Save dialog missing")
    time.sleep(0.7)
    # Only the destination path is pasted, into the private display's save dialog.
    sp.run(["xclip", "-selection", "clipboard", "-in"], input=os.fsencode(dest),
           stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=6, check=True)
    call("xdotool", "key", "ctrl+a", "ctrl+v")
    time.sleep(0.7)
    call("xdotool", "key", "Return")
    for _ in range(120):
        time.sleep(0.25)
        if dest.is_file() and dest.stat().st_size and window(app)[1] == "sample - Folio":
            break
    else:
        raise RuntimeError("The document was not saved or is still marked dirty")
    state["saved"] = verify_saved(dest)
    grab().save(out / "saved.png")
    call("xdotool", "key", "ctrl+q")
    state["exit"] = app.wait(timeout=35)
    if state["exit"]:
        raise RuntimeError("Ctrl+Q did not exit after saving")


def with_ibus(args):
    """One private X11 and D-Bus session per input test, including the input method."""
    os.environ.update(GTK_IM_MODULE="ibus", XMODIFIERS="@im=ibus",
                      IBUS_ADDRESS=f"unix:abstract=folio-test-ibus-{os.getpid()}")
    with (args.out / "ibus.log").open("wb") as log:
        daemon = sp.Popen(["ibus-daemon", "--address=" + os.environ["IBUS_ADDRESS"],
                           "--panel=disable", "--cache=none"], stdout=log, stderr=sp.STDOUT)
        try:
            for _ in range(80):
                time.sleep(0.25)
                if daemon.poll() is not None:
                    raise RuntimeError("IBus stopped unexpectedly")
                try:
                    if "hangul -" in call("ibus", "list-engine"):
                        break
                except sp.CalledProcessError:
                    continue
            else:
                raise RuntimeError("Install ibus-hangul in the test environment")
            sp.run(["ibus", "engine", "hangul"], check=True, timeout=30)
            if call("ibus", "engine") != "hangul":
                raise RuntimeError("IBus Hangul was not activated")
            return run(args.ime, args.exe, args.out, args.lang, ime=True, reopen=args.reopen)
        finally:
            if daemon.poll() is None:
                daemon.terminate()
                daemon.wait(timeout=6)


def inspect(app, name, out, state, repeat_tab=False):
    start = time.monotonic()
    while time.monotonic() - start < 90 and app.poll() is None:
        time.sleep(0.3)
        rect, _ = window(app)
        if not rect:
            continue
        if rect[2:] != (1280, 900):
            raise RuntimeError(f"Unexpected window geometry {rect}")
        image = grab()
        if has_launcher(image, rect) and detail(image, rect)[0] > 1900:
            break
    else:
        raise RuntimeError("Missing launcher")

    time.sleep(0.7)
    grab().save(out / "home.png")
    state["home_s"] = round(time.monotonic()-start, 2)
    x, y = rect[:2]
    cx, cy = CARDS[name]
    move(x+cx, y+cy, True)
    move(35, 20)
    clicked = time.monotonic()
    ready = 0
    while time.monotonic()-clicked < 240 and app.poll() is None:
        time.sleep(0.8)
        geometry, title = window(app)
        if geometry is None:
            ready = 0
            continue
        rect = geometry
        image = grab()
        count, sd = detail(image, rect)
        state.update(title=title, edges=count, contrast=sd)
        visible = (count > 750 and sd > 3) if name == "markdown" else (count > 1040 and sd > 7.5)
        if title and title != "Folio" and not has_launcher(image, rect) and visible:
            ready += 1
            if ready >= 3:
                break
        else:
            ready = 0
    else:
        raise RuntimeError("No detailed editor surface")
    state["open_s"] = round(time.monotonic()-clicked, 2)
    expected = TITLES[name][int(state["locale"] == "ko")] + " - Folio"
    if title != expected:
        raise RuntimeError(f"Unexpected window title {title!r}, expected {expected!r}")
    if state.get("ime"):
        image.save(out / "screen.png")
        return input_sample(app, name, rect, out, state)
    if name == "markdown":
        image = markdown_sample(app, rect, out)
        state["split"] = True
    image.save(out / "screen.png")

    # Actual pointer and keyboard input through X11. Pixel changes are a
    # smoke check. Review titles and the screen/menu images before sign-off.
    x, y = rect[:2]
    area = (x+11, y+57, x+224, y+260)
    move(x+34, y+40, True)
    opened, state["menu_s"] = await_menu_change(image, area, out, "menu")
    call("xdotool", "key", "Escape")
    returned, state["escape_s"] = await_menu_change(opened, area, out, "returned")
    delta = ImageChops.difference(image.crop(area), returned.crop(area)).convert("L")
    # A blinking caret or a hovered button may still differ.
    state["menu_residual"] = sum(delta.histogram()[9:])
    if state["menu_residual"] > 1250:
        raise RuntimeError("Escape did not restore the editor under the menu")
    # These host menus have different meanings for the same Korean word as
    # the formatting toolbar (Sort versus Alignment, Equation versus Formulas).
    if name in ("docx", "xlsx"):
        menu = "insert" if name == "docx" else "data"
        dx = 204 if menu == "insert" else (370 if state["locale"] == "ko" else 416)
        region = (x+dx, y+61, x+dx+194, y+256)
        move(x+dx, y+40, True)
        active, state[menu+"_s"] = await_menu_change(returned, region, out, menu)
        call("xdotool", "key", "Escape")
        closed, _ = await_menu_change(active, region, out, menu+"-closed")
        remainder = ImageChops.difference(returned.crop(region), closed.crop(region)).convert("L")
        state[menu+"_residual"] = sum(remainder.histogram()[9:])
        if state[menu+"_residual"] > 1250:
            raise RuntimeError(f"Escape did not restore the {menu} menu area")
    if app.poll() is not None:
        raise RuntimeError("Exited before Ctrl+Q")
    if repeat_tab:
        # Close only the current blank tab and choose the same card again in
        # this process. Keep both results and images, including the launcher.
        second = out / "second"
        second.mkdir()
        state["second"] = {"engine": name, "locale": state["locale"]}
        call("xdotool", "key", "ctrl+w")
        inspect(app, name, second, state["second"])
        state["exit"] = state["second"]["exit"]
        return
    call("xdotool", "key", "ctrl+q")
    if name == "markdown":
        discard_sample(rect, out)
        state["confirmed"] = True
    state["exit"] = app.wait(timeout=35)
    if state["exit"] != 0:
        raise RuntimeError("Ctrl+Q did not exit cleanly")


@contextmanager
def editor_process(exe, env, out, log_name, *paths):
    with (out / log_name).open("wb") as log:
        child = sp.Popen([exe, *paths], env=env, stdin=sp.DEVNULL, stdout=log,
                         stderr=sp.STDOUT, start_new_session=True)
        try:
            yield child
        except Exception:
            grab().save(out / "last.png")
            raise
        finally:
            # Only the child started in a fresh profile by this test.
            for sig in (signal.SIGTERM, signal.SIGKILL):
                if child.poll() is not None:
                    break
                try:
                    os.killpg(child.pid, sig)
                    child.wait(timeout=3)
                except ProcessLookupError:
                    break
                except sp.TimeoutExpired:
                    continue


def reopen_sample(exe, env, out, name, state):
    """Open a copy with a Korean filename, edit it, save and launch it once more."""
    source = out / ("sample." + ("md" if name == "markdown" else name))
    dest = source.with_stem("다시 열기 28")
    with dest.open("xb") as fp:
        fp.write(source.read_bytes())
    title = dest.stem + " - Folio"

    def wait_title(app, dirty=False, timeout=75):
        until = time.monotonic() + timeout
        while app.poll() is None and time.monotonic() < until:
            time.sleep(0.2)
            rect, text = window(app)
            if rect and rect[2:] == (1280, 900) and (("*" in text) if dirty else text == title):
                return rect[:2]
        raise RuntimeError(f"Missing {'modified' if dirty else 'clean'} document title")

    def keys(*names):
        call("xdotool", "key", "--delay", "105", *names)

    def quit_once(app):
        keys("ctrl+q")
        if app.wait(timeout=35) != 0:
            raise RuntimeError("Ctrl+Q failed after reopen")

    with editor_process(exe, env, out, "reopen.log", dest) as app:
        x, y = wait_title(app)
        time.sleep(3)
        grab().save(out / "reopened.png")
        if name == "xlsx":
            move(x+187, y+185, True)
            time.sleep(0.6)
            keys("1", "0", "3", "Return")
        else:
            if name == "markdown":
                # A hidden Word selection used to absorb input in Markdown read mode.
                keys("ctrl+End", "exclam")
                time.sleep(1)
                grab().save(out / "read.png")
                if window(app)[1] != title:
                    raise RuntimeError("Typing in Markdown read mode changed the document")
                state["read_stayed_clean"] = True
                move(x+77, y+79, True)
            elif name == "pptx":
                call("xdotool", "mousemove", str(x+746), str(y+440), "click", "--repeat", "2", "--delay", "108", "1")
            elif name == "hwpx":
                move(x+510, y+251, True)
            # DOCX must accept input right after the file opens, without a click.
            time.sleep(0.6)
            keys("ctrl+End" if name in {"docx", "markdown"} else "End")
            time.sleep(0.4)
            keys("exclam")
        time.sleep(0.5)
        move(26, 38)
        wait_title(app, dirty=True, timeout=12)
        grab().save(out / "edited.png")
        keys("ctrl+s")
        wait_title(app, timeout=35)
        state["edited"] = verify_saved(dest, edited=True)
        quit_once(app)

    digest = sha256(dest.read_bytes()).hexdigest()
    with editor_process(exe, env, out, "review.log", dest) as app:
        wait_title(app)
        time.sleep(3)
        grab().save(out / "review.png")
        quit_once(app)
    if sha256(dest.read_bytes()).hexdigest() != digest:
        raise RuntimeError("Read-only reopen changed the file")
    state["reopened_sha256"] = digest


def run(key, exe, dest, lang, ime=False, reopen=False, repeat_tab=False):
    out = dest / key
    out.mkdir()
    env = dict(os.environ)
    for var, folder in (("HOME", "home"), ("XDG_CONFIG_HOME", "config"),
                        ("XDG_DATA_HOME", "data"), ("XDG_CACHE_HOME", "cache"),
                        ("XDG_STATE_HOME", "state")):
        d = out / folder
        d.mkdir(mode=0o700)
        env[var] = str(d)
    state = {"engine": key, "locale": lang, "pass": False}
    if ime:
        state["ime"] = "ibus-hangul"
    move(30, 15)
    try:
        with editor_process(exe, env, out, "app.log") as app:
            inspect(app, key, out, state, repeat_tab)
        if reopen:
            reopen_sample(exe, env, out, key, state)
        state["pass"] = True
    except (RuntimeError, OSError, sp.SubprocessError) as exc:
        state["error"] = str(exc)
        if not (out / "last.png").exists():
            grab().save(out / "last.png")
    (out / "result.json").write_text(json.dumps(state, ensure_ascii=False, indent=2)+"\n")
    print(json.dumps(state, ensure_ascii=False), flush=True)
    return state


def pdf_ink(args):
    """Use an image-only PDF created here. Save through Folio and check ink in Poppler."""
    from io import BytesIO
    from PIL import Image, ImageDraw

    out = args.out
    source, edited = out / "original.pdf", out / "pen.pdf"
    page = Image.new("RGB", (612, 792), "white")
    draw = ImageDraw.Draw(page)
    draw.rectangle((30, 25, 582, 764), outline="#244864", width=3)
    draw.rectangle((58, 58, 222, 80), fill="#175c85")
    draw.rectangle((58, 92, 505, 97), fill="#afc5d4")
    page.save(source, "PDF", resolution=72, quality=97)
    edited.write_bytes(source.read_bytes())
    original = sha256(source.read_bytes()).hexdigest()
    state = {"engine": "pdf-ink", "locale": args.lang, "pass": False, "original": original}

    def check_title(app, dirty=False):
        deadline = time.monotonic() + 45
        while app.poll() is None and time.monotonic() < deadline:
            rect, title = window(app)
            if rect and rect[2:] == (1280, 900) and title == ("pen * - Folio" if dirty else "pen - Folio"):
                return rect[:2]
            time.sleep(0.15)
        raise RuntimeError("PDF did not reach the expected title")

    def render(path):
        raw = sp.check_output(["pdftoppm", "-singlefile", "-r", "72", str(path)], timeout=15)
        return Image.open(BytesIO(raw)).convert("RGB")

    def red(image):
        r, g, _ = image.convert("RGB").split()
        return sum(ImageChops.subtract(r, g).histogram()[96:])

    def surface(app, expected, label):
        until = time.monotonic() + 25
        while app.poll() is None and time.monotonic() < until:
            time.sleep(0.25)
            snap = grab()
            r, _, b = snap.crop((x+290, y+150, x+945, y+610)).convert("RGB").split()
            if sum(ImageChops.subtract(b, r).histogram()[72:]) < 1000:
                continue
            count = red(snap.crop((x+425, y+285, x+875, y+580)))
            if (count > 300 if expected else count == 0):
                state[label] = count
                snap.save(out / (label+".png"))
                return
        raise RuntimeError(f"Missing page or incorrect PDF ink at {label}")

    env = dict(os.environ)
    with editor_process(args.exe, env, out, "app.log", edited) as app:
        x, y = check_title(app)
        surface(app, False, "opened")
        move(x+(536 if args.lang == "ko" else 600), y+75, True)
        move(x+510, y+386)
        call("xdotool", "mousedown", "1")
        try:
            for i in range(1, 25):
                move(x+510+12*i, y+506-10*abs(i-12))
                time.sleep(0.035)
        finally:
            call("xdotool", "mouseup", "1")
        call("xdotool", "key", "Escape")
        check_title(app, True)
        surface(app, True, "drawn")
        call("xdotool", "key", "ctrl+z")
        surface(app, False, "undone")
        call("xdotool", "key", "ctrl+shift+z")
        surface(app, True, "redone")
        check_title(app, True)
        call("xdotool", "key", "ctrl+s")
        check_title(app)
        call("xdotool", "key", "ctrl+q")
        if app.wait(timeout=35):
            raise RuntimeError("PDF did not close normally")
    state["saved_sha256"] = sha256(edited.read_bytes()).hexdigest()
    before, after = render(source), render(edited)
    state["rendered_red"] = red(after)
    if (state["saved_sha256"] == original or sha256(source.read_bytes()).hexdigest() != original or
            before.size != (612, 792) or after.size != before.size or red(before) or state["rendered_red"] <= 200):
        raise RuntimeError("Poppler could not confirm saved PDF ink or original file changed")
    # The red V belongs near (197, 200) to (439, 303) at 72 dpi. An
    # unrelated page change, missing arm or shifted annotation must fail.
    bounds = ImageChops.difference(before, after).getbbox()
    if not bounds or any(abs(a-b) > 12 for a, b in zip(bounds, (197, 200, 439, 303))):
        raise RuntimeError(f"Unexpected PDF changes outside the drawn region: {bounds}")
    state["change_bounds"] = bounds
    with editor_process(args.exe, env, out, "review.log", edited) as app:
        x, y = check_title(app)
        surface(app, True, "reopened")
        call("xdotool", "key", "ctrl+q")
        state["exit"] = app.wait(timeout=35)
    if state["exit"] or sha256(edited.read_bytes()).hexdigest() != state["saved_sha256"]:
        raise RuntimeError("Reopening the PDF changed it or Ctrl+Q failed")
    state["pass"] = True
    result = json.dumps(state, ensure_ascii=False, indent=2)
    (out / "result.json").write_text(result+"\n")
    print(result)
    return 0


def isolated(args):
    expected = (1280, 900) if args.wayland_sheet else (1440, 960)
    if not os.getenv("FOLIO_XVFB") or not os.getenv("XAUTHORITY") or grab().size != expected:
        sys.exit(f"Expected private display {expected}")
    if args.wayland_sheet:
        import sheet_wayland
        return sheet_wayland.run(args, grab, call, verify_saved)
    with (args.out / "openbox.log").open("wb") as log:
        wm = sp.Popen(["openbox"], stdout=log, stderr=sp.STDOUT)
        try:
            for _ in range(100):
                if wm.poll() is not None:
                    raise RuntimeError("Openbox exited before the private desktop was ready")
                if sp.run(["wmctrl", "-m"], stdout=sp.DEVNULL, stderr=sp.DEVNULL).returncode == 0:
                    break
                time.sleep(0.15)
            else:
                raise RuntimeError("Openbox did not start")
            if args.pdf_ink:
                return pdf_ink(args)
            results = ([with_ibus(args)] if args.ime else
                       [run(k, args.exe, args.out, args.lang, repeat_tab=bool(args.repeat_tab))
                        for k in args.only or args.repeat_tab or CARDS])
            (args.out / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2)+"\n")
            return 0 if all(r["pass"] for r in results) else 1
        finally:
            if wm.poll() is None:
                wm.terminate()
                wm.wait(timeout=6)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exe", type=Path, required=True, help="Linux binary built with tauri/custom-protocol")
    parser.add_argument("--out", type=Path, required=True, help="new results directory")
    parser.add_argument("--lang", choices=LANGUAGES, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--only", choices=CARDS, nargs="+")
    mode.add_argument("--repeat-tab", choices=("solid", "texture"), nargs="+",
                      help="close each blank 3D tab with Ctrl+W and reopen it in the same process")
    mode.add_argument("--ime", choices=IME_EDITORS, help="type through IBus and inspect the saved file (Korean)")
    mode.add_argument("--pdf-ink", action="store_true", help="open, mark and save a generated PDF")
    mode.add_argument("--wayland-sheet", type=Path, metavar="SAMPLE.xlsx",
                      help="reopen the --ime xlsx sample and test drag, context menus and scroll under Weston")
    parser.add_argument("--reopen", action="store_true", help="with --ime, edit a copy and reopen the saved changes")
    parser.add_argument("--private-child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.reopen and not args.ime:
        parser.error("--reopen requires --ime")
    if args.ime and args.lang != "ko":
        parser.error("--ime needs --lang ko")
    selection = args.only or args.repeat_tab or []
    if len(set(selection)) != len(selection):
        parser.error("duplicate editor name")
    args.exe = args.exe.resolve(strict=True)
    args.out = args.out.absolute()
    if args.private_child:
        return isolated(args)
    if sys.platform != "linux":
        parser.error("run on Linux")
    args.out.mkdir(mode=0o700)
    profile = args.out / "profile"
    profile.mkdir(mode=0o700)
    locale = LANGUAGES[args.lang]
    env = dict(os.environ, HOME=str(profile), XDG_RUNTIME_DIR=str(profile), FOLIO_XVFB="1",
               GDK_BACKEND="x11", GDK_SCALE="1", GDK_DPI_SCALE="1", GSETTINGS_BACKEND="memory",
               LANG=locale, LC_ALL=locale, LANGUAGE=args.lang)
    for name in ("DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS",
                 "IBUS_ADDRESS", "IBUS_ADDRESS_FILE", "GTK_IM_MODULE", "XMODIFIERS",
                 "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"):
        env.pop(name, None)
    size = "1280x900" if args.wayland_sheet else "1440x960"
    cmd = ["dbus-run-session", "--", "xvfb-run", "-a", "-s", f"-screen 0 {size}x24 -nolisten tcp -noreset",
           sys.executable, "-Bu", __file__, "--private-child", *sys.argv[1:]]
    return sp.run(cmd, env=env).returncode


if __name__ == "__main__":
    sys.exit(main())
