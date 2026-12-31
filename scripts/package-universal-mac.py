"""Create a drag-to-Applications DMG from the two matching macOS builds."""
from argparse import ArgumentParser
from hashlib import file_digest
import json
import os
from pathlib import Path
import plistlib
import subprocess
import shutil
from tempfile import TemporaryDirectory
from desktop_assets import check_resources
from desktop_binary import MAC_MODELER, check_mac_build_paths, mac_modeler


def run(*args):
    return subprocess.check_output(list(map(str, args)), text=True).strip()


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def check_audio_input(info, executables, architectures):
    if not info.get("NSMicrophoneUsageDescription", "").strip():
        raise ValueError("Missing microphone usage description")
    for name, exe in executables.items():
        for arch in architectures:
            xml = run("codesign", "--display", "--arch", arch, "--entitlements", "-", "--xml", exe)
            rights = plistlib.loads(xml.encode()) if xml else {}
            if rights.get("com.apple.security.device.audio-input", False) is not (name == "folio-desktop"):
                raise ValueError(f"Unexpected audio input entitlement on {name} ({arch})")


def inspect(app, architectures):
    run("codesign", "--verify", "--deep", "--strict", "-R=identifier \"com.estimate.editor\"", app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != "com.estimate.editor" or info["CFBundleExecutable"] != "folio-desktop":
        raise ValueError("Unexpected application identity")
    executables = {"folio-desktop": app / "Contents/MacOS/folio-desktop",
                   "folio-solid": mac_modeler(app, info)}
    run("codesign", "--verify", "--strict", '-R=identifier "com.estimate.editor.model"', app / MAC_MODELER)
    for exe in executables.values():
        check_binary(exe, architectures)
    check_audio_input(info, executables, architectures)
    check_resources(app / "Contents/Resources", mac=True)
    return info, executables


def check_binary(exe, architectures):
    if set(run("lipo", "-archs", exe).split()) != set(architectures):
        raise ValueError("Unexpected slices in " + str(exe))
    for arch in architectures:
        for line in run("otool", "-arch", arch, "-L", exe).splitlines()[1:]:
            if not line.strip().startswith(("/System/Library/", "/usr/lib/")):
                raise ValueError("Unbundled library " + line)
    check_mac_build_paths(exe)


def contents(app):
    result = {}
    for path in app.rglob("*"):
        if path.is_symlink():
            raise ValueError("Unexpected link in the application")
        if path.is_file():
            result[path.relative_to(app)] = (digest(path), path.stat().st_mode & 0o777)
    return result


def shared_resources(app):
    files = contents(app / "Contents/Resources")
    for name in ("Info.plist", "Resources/Folio.icns"):
        path = MAC_MODELER / "Contents" / name
        files[path] = digest(app / path)
    return {k:v for k,v in files.items() if k.parts[0] != "native-notices"}


def merge_notices(arm, intel, app):
    # Different CPUs can select different native Rust dependencies. Merge
    # their reviewed texts by digest without changing any editor resources.
    output = app / "Contents/Resources/native-notices"
    packages = {}
    for source in (arm, intel):
        folder = source / "Contents/Resources/native-notices"
        for item in json.loads((folder / "index.json").read_bytes()):
            key = item["name"], item["version"], item.get("revision") or ""
            if key in packages and packages[key] != item:
                raise ValueError("Conflicting license texts for " + str(key))
            packages[key] = item
            for filename in item["notices"]:
                if Path(filename).name != filename or filename != digest(folder / filename) + ".txt":
                    raise ValueError("Unexpected notice " + filename)
                if not (output / filename).exists():
                    shutil.copyfile(folder / filename, output / filename)
    (output / "index.json").write_text(json.dumps([packages[k] for k in sorted(packages)],
                                               indent=2, ensure_ascii=False) + "\n", encoding="utf8")


def build(arm, intel, output):
    if output.exists() or output.is_symlink() or output.suffix != ".dmg":
        raise ValueError("Choose an unused .dmg path")
    a, arm_bin = inspect(arm, ["arm64"])
    b, intel_bin = inspect(intel, ["x86_64"])
    if a != b:
        raise ValueError("Bundle metadata differs")
    resources = shared_resources(arm)
    if shared_resources(intel) != resources:
        raise ValueError("Expected the same native resources in both apps")
    output.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix="folio-universal-", dir=output.parent) as tmp:
        base = Path(tmp)
        image = base / "image"
        image.mkdir()
        app = image / "Folio.app"
        run("ditto", arm, app)
        for name, first in arm_bin.items():
            exe = app / first.relative_to(arm)
            run("lipo", "-create", first, intel_bin[name], "-output", exe)
        run("codesign", "--force", "--sign", "-", "--timestamp=none", app / MAC_MODELER)
        merge_notices(arm, intel, app)
        # Re-signing the merged host without this flag drops its recording entitlement.
        run("codesign", "--force", "--sign", "-", "--timestamp=none", "--preserve-metadata=entitlements",
            "--identifier", a["CFBundleIdentifier"], app)
        inspect(app, ["arm64", "x86_64"])
        if shared_resources(app) != resources:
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
