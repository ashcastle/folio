"""Run the installed GPUI editor in a private X11 session and check a real save."""
import argparse
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time


def run_editor(exe, directory, captures):
    document = directory / '검토 문서.md'
    sample = '# Folio 한글 검토'
    document.write_text(sample, encoding='utf-8')

    def xdo(*args):
        return subprocess.check_output(('xdotool', *args), text=True, timeout=5).strip()

    def wait_until(condition, context, timeout=35):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if app.poll() is not None:
                raise RuntimeError(f'Folio quit with {app.returncode} while waiting for {context}')
            if value := condition():
                return value
            time.sleep(0.1)
        raise RuntimeError(f'Timed out waiting for {context}')

    def capture(stem):
        if captures:
            from PIL import ImageGrab
            ImageGrab.grab().save(captures / (stem + '.png'))

    def window_id():
        try:
            return xdo('search', '--onlyvisible', '--name', 'Folio').splitlines()[-1]
        except (subprocess.CalledProcessError, IndexError):
            return None

    def title():
        return xdo('getwindowname', window)

    for index, suffix in enumerate(['gpui', '42']):
        start = time.monotonic()
        app = subprocess.Popen([exe, document], cwd=directory)
        try:
            window = wait_until(window_id, 'a GPUI window', 60)
            wait_until(lambda: document.name in title(), 'open document')
            print(f'{title()} · window and document in {time.monotonic() - start:.2f}s', flush=True)
            xdo('windowfocus', '--sync', window)
            time.sleep(0.6)
            capture('opened-' + str(index))
            xdo('key', 'ctrl+End')
            xdo('type', '--delay', '70', suffix)
            wait_until(lambda: title().startswith('●'), 'unsaved edits')
            xdo('key', 'ctrl+w')
            time.sleep(0.5)
            capture('save-question-' + str(index))
            xdo('key', 'Escape')
            time.sleep(0.3)
            if not title().startswith('●') or document.read_text(encoding='utf-8') != sample:
                raise RuntimeError('Cancel must keep both the pending edit and the unmodified file')
            xdo('key', 'ctrl+s')
            sample += suffix
            wait_until(lambda: document.read_text(encoding='utf-8') == sample, f'saved {sample!r}')
            xdo('key', 'ctrl+t')
            wait_until(lambda: document.name not in title(), 'new tab')
            xdo('key', 'ctrl+w')
            wait_until(lambda: document.name in title(), 'original tab')
            xdo('key', 'ctrl+w')
            wait_until(lambda: title() == 'Folio', 'home screen')
            time.sleep(0.5)
            capture('home-' + str(index))
            xdo('key', 'ctrl+q')
            if app.wait(timeout=15):
                raise RuntimeError('Folio quit with an error')
        finally:
            if app.poll() is None:
                capture('failure')
                app.terminate()
                app.wait(timeout=10)
    print('GPUI X11 open, input, cancel close, save, new tab, close, reopen and quit passed')


def drilled_plate_visible(frame):
    """Look for the two separate bores in the light face of check.py's plate."""
    # Use a small greyscale crop away from the toolbar, tree and status area.
    # Exclude the outside of the part and thin edges touching the crop border.
    view = frame.convert('L').resize((160, 100)).crop((14, 25, 112, 83))
    return plate_has_two_bores(view.tobytes(), *view.size)


def plate_has_two_bores(pixels, width, height):
    dark = {(i % width, i // width) for i, value in enumerate(pixels) if value < 155}
    if width * height - len(dark) < 900:
        return False
    holes = []
    while dark:
        x, y = dark.pop()
        left = right = x
        top = bottom = y
        pending = [(x, y)]
        size = 0
        while pending:
            x, y = pending.pop()
            size += 1
            left, right = min(left, x), max(right, x)
            top, bottom = min(top, y), max(bottom, y)
            for neighbour in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if neighbour in dark:
                    dark.remove(neighbour)
                    pending.append(neighbour)
        if not left or not top or right == width - 1 or bottom == height - 1:
            continue
        # The antialiased near edge forms thin, disconnected diagonals.
        # A projected bore fills most of its enclosing rectangle.
        area = (right - left + 1) * (bottom - top + 1)
        if 10 <= size <= 200 and size >= 0.49 * area and 4 <= right - left <= 18 and 2 <= bottom - top <= 14:
            holes.append((left + right) / 2)
    return len(holes) == 2 and abs(holes[0] - holes[1]) > width / 5


def check_model(exe, directory, source, captures, expect_plate=False):
    """Time the native viewport and optionally the first visible drilled plate."""
    helper = exe.resolve().with_name('folio-solid')
    model = directory / '한글 설계 검토.solidcraft'
    shutil.copyfile(source, model)
    log = directory / 'startup.log'
    env = {k: v for k, v in os.environ.items() if not k.startswith('SOLIDCRAFT_')}
    env.update(FOLIO_PROFILE='1', XDG_CACHE_HOME=str(directory))
    with log.open('wb') as output:
        start = time.monotonic()
        app = subprocess.Popen([exe, model], cwd=directory, env=env, start_new_session=True,
                               stdout=output, stderr=subprocess.STDOUT)
        try:
            while time.monotonic() - start < 120:
                if app.poll() is not None:
                    raise RuntimeError('GPUI quit before the model was ready')
                if b'Folio solid GPUI first frame prepared in' in log.read_bytes():
                    break
                time.sleep(0.025)
            else:
                raise RuntimeError('Timed out opening the design')
            ready = time.monotonic() - start
            # The sole editor window must belong to GPUI. Even under binfmt,
            # the private geometry process receives the model over a pipe.
            children = subprocess.check_output(['pgrep', '-P', str(app.pid)], text=True).split()
            commands = []
            for pid in children:
                try:
                    commands.append(Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0'))
                except FileNotFoundError:
                    continue
            workers = [cmd for cmd in commands if os.fsencode(helper) in cmd]
            if len(workers) != 1 or b'--worker-v1' not in workers[0] or os.fsencode(model) in workers[0]:
                raise RuntimeError('Expected one private geometry process')
            title = model.name + ' · Folio'
            for _ in range(100):
                result = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', 'Folio'],
                                        text=True, stdout=subprocess.PIPE, timeout=5)
                windows = result.stdout.splitlines()
                if len(windows) == 1 and subprocess.check_output(
                        ['xdotool', 'getwindowname', windows[0]], text=True, timeout=5).strip() == title:
                    break
                time.sleep(0.05)
            else:
                raise RuntimeError('Expected the loaded model in one GPUI window')
            if captures or expect_plate:
                from PIL import ImageGrab
                geometry = subprocess.check_output(['xdotool', 'getwindowgeometry', '--shell', windows[0]],
                                                   text=True, timeout=5)
                fields = dict(line.split('=', 1) for line in geometry.splitlines() if '=' in line)
                x, y, w, h = (int(fields[key]) for key in ('X', 'Y', 'WIDTH', 'HEIGHT'))
                bounds = (x, y, x + w, y + h)
                frame = ImageGrab.grab(bounds)
                if expect_plate:
                    while not drilled_plate_visible(frame):
                        if time.monotonic() - start >= 120 or app.poll() is not None:
                            if captures:
                                frame.save(captures / 'model-failure.png')
                            raise RuntimeError('Did not see the two holes in the plate')
                        time.sleep(0.08)
                        frame = ImageGrab.grab(bounds)
                    print(f'GPUI to visible drilled plate in {time.monotonic() - start:.3f}s', flush=True)
                if captures:
                    frame.save(captures / 'model.png')
            if source.read_bytes() != model.read_bytes():
                raise RuntimeError('Opening the design modified its content')
            print(f'GPUI to editable 3D tab in {ready:.3f}s', flush=True)
            def key(combo):
                subprocess.run(['xdotool', 'key', combo], check=True, timeout=5)
            subprocess.run(['xdotool', 'windowfocus', '--sync', windows[0]], check=True, timeout=5)
            key('ctrl+w')
            for _ in range(200):
                if subprocess.check_output(['xdotool', 'getwindowname', windows[0]], text=True).strip() == 'Folio':
                    break
                time.sleep(0.05)
            else:
                raise RuntimeError('Closing a design must return to the GPUI home screen')
            key('ctrl+q')
            if app.wait(timeout=15):
                raise RuntimeError('Folio quit with an error')
        except Exception:
            print(log.read_text(errors='replace')[-3000:])
            raise
        finally:
            # Only terminate our own failed run. A successful quit must reap
            # its geometry worker without the test sending it a signal.
            try:
                if app.poll() is None:
                    os.killpg(app.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            app.wait(timeout=15)
            # Also detect a geometry process left running after closing the tab.
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                try:
                    os.killpg(app.pid, 0)
                except ProcessLookupError:
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError('The 3D test session did not exit')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--captures', type=Path)
    parser.add_argument('--design', type=Path, help='also open a private copy of a .solidcraft model')
    parser.add_argument('--expect-plate', action='store_true',
                        help='verify the drilled plate from native-solid/check.py on screen (needs Pillow)')
    args = parser.parse_args()
    if not args.binary.is_file():
        parser.error('Folio binary not found')
    if args.design and (not args.design.is_file() or args.design.suffix.lower() != '.solidcraft'):
        parser.error('Expected an existing .solidcraft file')
    if args.expect_plate and not args.design:
        parser.error('--expect-plate requires --design')
    if 'FOLIO_TEST_DISPLAY' not in os.environ:
        env = dict(os.environ, FOLIO_TEST_DISPLAY='private', LIBGL_ALWAYS_SOFTWARE='1')
        for name in ('WAYLAND_DISPLAY', 'DISPLAY', 'DBUS_SESSION_BUS_ADDRESS'):
            env.pop(name, None)
        # xdotool can be the first X client. Do not reset the server between
        # its first poll and the renderer connecting, or when switching apps.
        subprocess.run(['xvfb-run', '-a', '-s', '-noreset -screen 0 1440x960x24', 'dbus-run-session',
                        '--', sys.executable, '-B', *sys.argv], env=env, check=True)
        return
    if args.captures:
        args.captures.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='folio-x11-') as tmp:
        os.environ.update(HOME=tmp, XDG_RUNTIME_DIR=tmp, XDG_DATA_HOME=tmp, XDG_CONFIG_HOME=tmp)
        run_editor(args.binary.absolute(), Path(tmp), args.captures)
        if args.design:
            check_model(args.binary.absolute(), Path(tmp), args.design, args.captures, args.expect_plate)


if __name__ == '__main__':
    main()
