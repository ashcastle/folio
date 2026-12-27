"""Create a drag-to-Applications DMG from the two matching macOS builds."""
from argparse import ArgumentParser
from hashlib import file_digest
import os
from pathlib import Path
import plistlib
import subprocess
from tempfile import TemporaryDirectory


def run(*args):
    return subprocess.check_output(list(map(str, args)), text=True).strip()


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def inspect(app, architectures):
    run("codesign", "--verify", "--deep", "--strict", "-R=identifier \"com.estimate.editor\"", app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != "com.estimate.editor" or info["CFBundleExecutable"] != "estimate-editor":
        raise ValueError("Unexpected application identity")
    exe = app / "Contents/MacOS/estimate-editor"
    if set(run("lipo", "-archs", exe).split()) != set(architectures):
        raise ValueError("Unexpected slices in " + str(exe))
    for arch in architectures:
        for line in run("otool", "-arch", arch, "-L", exe).splitlines()[1:]:
            if not line.strip().startswith(("/System/Library/", "/usr/lib/")):
                raise ValueError("Unbundled library " + line)
    if any(prefix in exe.read_bytes() for prefix in (b"/Users/", b"/private/tmp/", b"/var/folders/")):
        raise ValueError("Build paths in the executable")
    return info, exe


def contents(app):
    result = {}
    for path in app.rglob("*"):
        if path.is_symlink():
            raise ValueError("Unexpected link in the application")
        if path.is_file():
            result[path.relative_to(app)] = (digest(path), path.stat().st_mode & 0o777)
    return result


def build(arm, intel, output):
    if output.exists() or output.is_symlink() or output.suffix != ".dmg":
        raise ValueError("Choose an unused .dmg path")
    a, arm_bin = inspect(arm, ["arm64"])
    b, intel_bin = inspect(intel, ["x86_64"])
    if a != b:
        raise ValueError("Bundle metadata differs")
    resources = contents(arm / "Contents/Resources")
    if contents(intel / "Contents/Resources") != resources or sum(p.suffix == ".ofw" for p in resources) != 17:
        raise ValueError("Expected the same full Studio resources in both apps")
    output.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix="folio-universal-", dir=output.parent) as tmp:
        base = Path(tmp)
        image = base / "image"
        image.mkdir()
        app = image / "Folio.app"
        run("ditto", arm, app)
        exe = app / "Contents/MacOS/estimate-editor"
        run("lipo", "-create", arm_bin, intel_bin, "-output", exe)
        run("codesign", "--force", "--sign", "-", "--identifier", a["CFBundleIdentifier"], app)
        inspect(app, ["arm64", "x86_64"])
        if contents(app / "Contents/Resources") != resources:
            raise ValueError("Universal bundle resources changed")
        os.symlink("/Applications", image / "Applications")
        disk = base / "Folio.dmg"
        run("hdiutil", "create", "-volname", "Folio", "-srcfolder", image, "-format", "UDZO", disk)
        run("hdiutil", "verify", disk)
        mount = base / "volume"
        mount.mkdir()
        run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, disk)
        try:
            mounted = mount / "Folio.app"
            inspect(mounted, ["arm64", "x86_64"])
            if contents(mounted) != contents(app) or os.readlink(mount / "Applications") != "/Applications":
                raise ValueError("Disk image content differs")
        finally:
            run("hdiutil", "detach", mount)
        os.link(disk, output)
        print(digest(output), output.name)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    for name in ("arm", "intel", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    build(**vars(parser.parse_args()))
