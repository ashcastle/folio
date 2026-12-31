"""Exercise the installed Folio 3D kernel through its private worker protocol."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import threading
import time
import zipfile


class Reply(dict):
    """Stop the worker clock before validating millions of mesh records in Python."""

    def __init__(self, header):
        self.received = time.monotonic()
        super().__init__(header)


def elapsed(start, reply=None):
    end = time.monotonic() if reply is None else reply.received
    return round((end - start) * 1000, 2)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def exact(pipe, n):
    data = pipe.read(n)
    require(len(data) == n, f"3D worker sent {len(data)} of {n} expected bytes")
    return data


def geometry(head, data):
    """Validate all typed arrays and face picks independently of GPUI."""
    offset = 0

    def array(code, n):
        nonlocal offset
        layout = struct.Struct("<" + code)
        for _ in range(n):
            row = layout.unpack_from(data, offset)
            offset += layout.size
            yield row

    def line():
        size, = next(array("I", 1))
        for point in array("3d", size):
            require(all(map(math.isfinite, point)), "Invalid polyline")

    for body in head["bodies"]:
        for vertex in array("3d3f", body["vertices"]):
            require(all(map(math.isfinite, vertex)), "Invalid vertex")
        for a, b, c, _ in array("4I", body["triangles"]):
            require(max(a, b, c) < body["vertices"], "Missing triangle vertex")
        for _ in range(body["edges"]):
            next(array("I", 1))
            line()
    for sketch in head["sketches"]:
        for _ in sketch["lines"]:
            line()
    for cloud in head["clouds"]:
        for point in array("3d3B", cloud["count"]):
            require(all(map(math.isfinite, point)), "Invalid cloud")
    require(offset == len(data), "Unexpected trailing display data")


@contextmanager
def worker(binary, profile, *, timeout=180):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("SOLIDCRAFT_")}
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"):
        env[key] = str(profile)
    env["SOLIDCRAFT_IMPORT_CACHE_DIR"] = str(profile / "cache")
    env["RUST_MIN_STACK"] = "8388608"
    with tempfile.TemporaryFile() as errors:
        start = time.monotonic()
        child = subprocess.Popen(
            [str(binary), "--worker-v1"], cwd=profile, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        timer = threading.Timer(timeout, child.kill)
        timer.daemon = True
        timer.start()

        def invoke(op, command=None, *, failed=False, update=None, **params):
            payload = dict(op=op, command=command, params=params) if command else dict(op=op, **params)
            request = json.dumps(payload, ensure_ascii=False, default=str, allow_nan=False).encode()
            child.stdin.write(struct.pack("<I", len(request)) + request)
            child.stdin.flush()
            while True:
                size, = struct.unpack("<I", exact(child.stdout, 4))
                require(0 < size <= 16 << 20, "Invalid worker response header")
                reply = json.loads(exact(child.stdout, size))
                require(reply.get("v") == 1 and 0 <= reply["bytes"] <= 512 << 20, "Wrong worker protocol")
                if not reply.get("progress"):
                    data = exact(child.stdout, reply["bytes"])
                    reply = Reply(reply)
                    break
                require(op == "open" and params.get("progress"), "Unexpected progress notification")
                done, total = reply["features"]
                require(0 <= done <= total, "Invalid feature count")
                allowed = (0, 512 * 384 * 4) if params.get("partial") else (0,)
                require(reply["bytes"] in allowed, "Invalid preview length")
                exact(child.stdout, reply["bytes"])
                if update:
                    update(reply)
            if failed:
                require("error" in reply, f"Expected failure for {op} {command}")
            elif "error" in reply:
                raise RuntimeError(f"{op} {command} failed: {reply['error']}")
            if "bodies" in reply:
                geometry(reply, data)
                reply.digest = hashlib.sha256(data).digest()
            return reply

        try:
            yield invoke, start
            child.stdin.close()
            require(child.wait(timeout=10) == 0, "Worker did not exit on pipe close")
        except BaseException:
            errors.seek(0)
            print(errors.read().decode(errors="replace")[-4000:])
            raise
        finally:
            timer.cancel()
            if child.poll() is None:
                child.kill()
            child.wait(timeout=10)
            child.stdin.close()
            child.stdout.close()


def measure(call):
    return call("query", "inspect.measure")["result"]["total"]["volume_mm3"]


def check_legacy_cache(binary, directory):
    """A design without recorded body names must stay reusable before the user saves it."""
    profile = directory / "legacy"
    profile.mkdir()
    source = profile / "이름 없는 부품.sc"
    feature = dict(id=1, name="Box1", suppressed=False, type="box", operation="new_body",
                   corner=[0, 0, 0], length="10", width="20", height="30")
    document = dict(format="solidcraft/101", name="Box", units="mm", params=[], features=[feature],
                    next_id=2, next_component_color_index=0)
    original = json.dumps(document).encode()
    source.write_bytes(original)
    with worker(binary, profile) as (call, _):
        first = call("open", path=source)
        require(first["recomputed"] > 0, "A new profile unexpectedly reused a model")
        require(math.isclose(measure(call), 6000), "Wrong volume on first open")
        call("finish-cache")
        again = call("open", path=source)
        require(again["recomputed"] == 0, "The same process rebuilt an unchanged document")
        require(first["bodies"] == again["bodies"], "Opening changed generated body names")
        require(math.isclose(measure(call), 6000), "Wrong volume on second open")
    require(source.read_bytes() == original, "Opening pinned names into the source")
    entries = list((profile / "cache" / "opened-designs").glob("*.sc"))
    require(len(entries) == 1, "Missing local design cache")
    with zipfile.ZipFile(entries[0]) as saved:
        cached = json.loads(saved.read("document.json"))
        require(not cached.get("reserved_body_names") and not cached["features"][0].get("body_names"),
                "Editing names reached the cache and changed the source fingerprint")
    with worker(binary, profile) as (call, _):
        fresh = call("open", path=source)
        require(fresh["recomputed"] == 0, "A fresh process rebuilt an unchanged document")
        require(math.isclose(measure(call), 6000), "Fresh worker lost the original part")
        # A broken local entry must fall back to the actual source. Also
        # exercise the path that writes a replacement on a normal close.
        entries[0].write_bytes(b"incomplete")
        rebuilt = call("open", path=source)
        require(rebuilt["recomputed"] > 0, "A damaged entry supplied an editable model")
        require(math.isclose(measure(call), 6000), "Cache recovery changed the geometry")
        call("finish-cache")
        require(call("open", path=source)["recomputed"] == 0, "Failed to replace a damaged cache")
        feature["height"] = "15"
        source.write_text(json.dumps(document), encoding="utf-8")
        changed = call("open", path=source)
        require(changed["recomputed"] > 0, "A source edit did not invalidate the cache")
        require(math.isclose(measure(call), 3000), "A changed source reused stale geometry")
        call("finish-cache")


def check_cold_history(binary, directory):
    """Exercise a real transfer, named cuts and the first undo after a cold load."""
    profile = directory / "cold-history"
    profile.mkdir()
    source = profile / "부품 이동.sc"
    identity = [[float(i == j) for i in range(4)] for j in range(4)]
    features = []
    names = [f"Plate {i}" for i in range(260)]

    def add(kind, **fields):
        index = len(features) + 1
        features.append(dict(id=index, name=f"Step{index}", suppressed=False, type=kind, **fields))

    for i, name in enumerate(names):
        if i == 130:
            add("body_transfer", bodies=names[:1], component=1001, to=1001, transform=identity, **{"from": 0})
        add("box", operation="new_body", body_names=[name], corner=[12 * i, 0, 0],
            length="10", width="10", height="10")
    for i in (0, 1, 130, 259):
        add("cylinder", operation="cut", component=1001 if i == 0 else 0, participants=[names[i]],
            base=[12 * i + 5, 5, -1], axis=[0, 0, 1], radius="1", height="12")
    document = dict(format="solidcraft/101", name="Plates", units="mm", params=[], features=features,
                    components=[dict(id=1001, name="Moved", parent=0)],
                    occurrences=[dict(id=1002, name="Moved:1", component=1001, parent=0,
                                      grounded=True, transform=identity)],
                    next_id=1003, next_component_color_index=0)
    original = json.dumps(document).encode()
    source.write_bytes(original)
    with worker(binary, profile, timeout=600) as (call, _):
        first = call("open", path=source, progress=True)
        require(first["recomputed"] == len(features) and not any(f["error"] for f in first["features"]),
                "Incomplete cold history")
        # The world state lists root bodies before the moved component.
        require([b["name"] for b in first["bodies"]] == names[1:] + names[:1], "Incorrect component order")
        expected = 1000 * len(names) - 40 * math.pi
        require(math.isclose(measure(call), expected, abs_tol=0.01), "Incorrect volume after transfer and cuts")
        edited = call("edit", "solid.move", bodies=[names[-1]], translate=[0, -23, 0],
                      axis=[0, 0, 1], angle=0, copy=False)
        require(edited.digest != first.digest, "First edit failed")
        require(call("edit", "edit.undo").digest == first.digest, "Undo changed the initial display")
        require(call("edit", "edit.redo").digest == edited.digest, "Redo changed the edited display")
        call("finish-cache")
    with worker(binary, profile, timeout=600) as (call, _):
        again = call("open", path=source)
        require(again["recomputed"] == 0 and again.digest == first.digest, "Reopen changed the initial model")
        # Exercise both sides of an output-history page and the point where
        # the original component is transferred. The active state can be
        # rebuilt from a sparse or a complete model cache.
        for count in (1, 63, 64, 65, 128, 130):
            at = call("edit", "timeline.rollback", feature=count)
            require([body["name"] for body in at["bodies"]] == names[:count],
                    f"Changed body order at feature {count}")
        end = call("edit", "timeline.rollback", position="end")
        require(end.digest == first.digest, "Displayed body changed after leaving rollback")
        cut = call("edit", "timeline.suppress", feature=len(features))
        require(cut.digest != first.digest, "Suppressing the final cut had no effect")
        require(call("edit", "edit.undo").digest == first.digest, "Undo after cached rollback lost a body")
        require(call("edit", "edit.redo").digest == cut.digest, "Redo after cached rollback changed the cut")
    require(source.read_bytes() == original, "Cold load changed the source")


def check_pending_reopen(binary, directory):
    """A close/reopen can reuse one untouched model, never stale or edited content."""
    profile = directory / "handoff"
    profile.mkdir()
    source = profile / "같은 이름.sc"
    features = [dict(id=i, name=f"Box{i}", suppressed=i > 1, type="box", operation="new_body",
                     corner=[0, 0, 0], length="10", width="20", height="30")
                for i in range(1, 1025)]
    design = dict(format="solidcraft/101", name="Box", units="mm", params=[], features=features,
                  next_id=1025, next_component_color_index=0)
    source.write_bytes(json.dumps(design).encode())
    with worker(binary, profile) as (call, _):
        def reopen():
            return call("open", path=source, reuse_pending=True, progress=True)

        initial = reopen()
        require(initial.get("reusable") and initial["recomputed"] > 0, "Missing handoff offer")
        call("finish-cache", poll=True)
        again = reopen()
        require(again.get("reusable") and again["recomputed"] == 0, "Did not resume in place")
        require(again["bodies"] == initial["bodies"] and not again["undo"], "Resumed wrong state")
        stamp = source.stat()
        features[0]["length"] = "11"
        replacement = json.dumps(design).encode()
        require(len(replacement) == stamp.st_size, "Handoff fixture changed size")
        source.write_bytes(replacement)
        os.utime(source, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        changed = reopen()
        require(changed["recomputed"] > 0, "Reused a replaced file with identical size and timestamp")
        require(changed.get("reusable"), "Expected an untouched replacement")
        edited = call("edit", "solid.box", length=3, width=4, height=5, corner=[40, 0, 0], operation="new_body")
        require(edited["undo"] and len(edited["bodies"]) == 2, "Missing edit before close")
        call("finish-cache")
        restored = reopen()
        require(not restored["undo"] and len(restored["bodies"]) == 1, "Discarded edit survived reopen")
        require(math.isclose(measure(call), 6600), "Replaced source geometry was not loaded")
        require(source.read_bytes() == replacement, "Handoff changed the source")


def check_display_cache(binary, directory):
    """A display hit may only replace tessellation of unchanged bodies."""
    profile = directory / "display"
    profile.mkdir()
    source = profile / "화면 시험.sc"
    features = [dict(id=i, name=f"Object{i}", suppressed=i > 128, operation="new_body",
                     **(dict(type="sphere", center=[i*15, 0, 0], radius="5") if i <= 8 else
                        dict(type="box", corner=[i*15, 0, 0], length="10", width="20", height="30")))
                for i in range(1, 1025)]
    design = dict(format="solidcraft/101", name="Display", units="mm", params=[], features=features,
                  next_id=1025, next_component_color_index=0)
    original = json.dumps(design).encode()
    source.write_bytes(original)
    with worker(binary, profile) as (call, _):
        first = call("open", path=source, display_cache=True)
        require(first["recomputed"] > 0 and len(first["bodies"]) == 128, "Fixture did not rebuild")
        call("finish-cache")
    saved, = (profile / "cache").rglob("*.folio-display")
    with worker(binary, profile) as (call, _):
        hit = call("open", path=source, display_cache=True)
        require(hit["recomputed"] == 0 and hit.get("display_hits") == 128, "Missing cached drawing")
        require(hit["bodies"] == first["bodies"] and hit.digest == first.digest, "Drawing changed")
        added = call("edit", "solid.box", length=7, width=9, height=5, corner=[0, 100, 0], operation="new_body")
        require(len(added["bodies"]) == 129 and added.get("display_hits") == 128, "Wrong drawing after edit")
        undo = call("edit", "edit.undo")
        redo = call("edit", "edit.redo")
        require(undo.digest == first.digest and redo.digest == added.digest, "Stale drawing after undo/redo")
        call("edit", "edit.undo")
        sphere = hit["bodies"][4]["name"]
        moved = call("edit", "solid.move", bodies=[sphere], translate=[0, -23, 0],
                     axis=[0, 0, 1], angle=0, copy=False)
        require(moved.get("display_hits") == 127 and moved.digest != hit.digest,
                "Moving one body must invalidate only that body's drawing")
        require(call("edit", "edit.undo").digest == hit.digest, "Move changed the original drawing")
        hidden = call("edit", "browser.visibility", items=[sphere], visible=False)
        require(hidden.get("display_hits") == 127 and sum(b["visible"] for b in hidden["bodies"]) == 127,
                "A cached body remained visible after hiding")
    saved.write_bytes(b"truncated")
    with worker(binary, profile) as (call, _):
        fallback = call("open", path=source, display_cache=True)
        require(not fallback.get("display_hits") and not fallback["recomputed"], "Expected a mesh-only miss")
        require(fallback["bodies"] == first["bodies"], "Damaged cache changed topology")
        call("finish-cache")
    require(saved.stat().st_size > 9 and source.read_bytes() == original, "Cache repair failed")


def check_assembly_and_sweep(binary, directory):
    profile = directory / "assembly"
    profile.mkdir()
    with worker(binary, profile) as (call, _):
        section = call("edit", "sketch.create", plane="XY")["active"]
        # File-backed fonts and insertion belong outside the edit channel.
        call("edit", "sketch.text", at=[0, 0], text="Label", font="external.ttf", failed=True)
        call("edit", "component.insert_design", path="other.sc", failed=True)
        call("edit", "sketch.circle.center", center=[0, 0], radius=3)
        call("edit", "sketch.finish")
        route = call("edit", "sketch.create", plane="XZ")["active"]
        line = call("edit", "sketch.line", points=[[0, 0], [0, 20]])["sketches"][-1]["lines"][0][0]
        before = call("edit", "sketch.finish")
        params = dict(sketch=section, path_sketch=route, path=[line], operation="new", body_name="Pin")
        preview = call("preview", "solid.sweep", **params)
        require(len(preview["bodies"]) == 1 and call("state")["revision"] == before["revision"], "Preview committed")
        call("edit", "solid.sweep", **params)
        require(math.isclose(measure(call), 180 * math.pi, rel_tol=1e-6), "Incorrect swept volume")
        call("edit", "solid.box", length=10, width=5, height=5, corner=[10, 0, 0], body_name="Arm")
        parts = call("edit", "component.from_bodies", bodies=["Pin", "Arm"])["occurrences"]
        joint = call("edit", "joint.as_built", a=parts[0][0], b=parts[1][0], type="revolute")["joints"][0]
        call("edit", "joint.limits", joint=joint[0], index=0, min=-45, max=60)
        limited = call("edit", "joint.drive", joint=joint[0], values=[90])
        require(math.isclose(limited["joints"][0][3][0][1], 60), "Joint ignored its upper limit")
        track = dict(joint=joint[0], index=0, points=[[0, 0], [5, 30], [10, 60]], easings=["ease_in_out"] * 2)
        before = call("edit", "motion.study", name="Hinge", steps=10, keys=[track])
        study = before["studies"][0][0]
        call("edit", "motion.play", study=study, step=5, preview=True, failed=True)
        frame = call("preview", "motion.play", study=study, step=5)
        require(frame.digest != before.digest and call("state").digest == before.digest, "Motion preview leaked")
        require(call("state")["revision"] == before["revision"], "Motion preview recorded an edit")
        call("edit", "motion.play", study=study, step=5)
        call("edit", "component.capture_position")
        path = directory / "조립.solidcraft"
        call("save", path=path)
        loaded = call("open", path=path)
        require(loaded["studies"] == before["studies"], "Motion study lost on reopen")
        reopened = loaded["joints"][0]
        require(reopened[:3] == joint[:3] and math.isclose(reopened[3][0][1], 30), "Joint or angle changed")


def check(binary, directory):
    design = directory / "판형 설계.solidcraft"
    step = design.with_suffix(".step")
    profile = directory / "workspace"
    profile.mkdir()
    expected = 60 * 40 * 10 - math.pi * (3 ** 2 + 4 ** 2) * 10
    with worker(binary, profile) as (call, start):
        before = call("state")
        require(before["revision"] == 0 and not before["bodies"], "New design is not empty")
        blank_ms = elapsed(start, before)
        start = time.monotonic()
        box = call("edit", "solid.box", length=60, width=40, height=10, body_name="판")
        box_ms = elapsed(start, box)
        require(box["bodies"][0]["triangles"] >= 12 and box["bodies"][0]["edges"] >= 12, "Incomplete box")
        require(box["undo"] and box["revision"] > 0, "Missing feature history")
        for x, radius in ((15, 3), (45, 4)):
            plate = call("edit", "solid.cylinder", radius=radius, height=12, base=[x, 20, -1], operation="cut")
        volume = measure(call)
        require(math.isclose(volume, expected, rel_tol=1e-3), f"Incorrect drilled volume {volume}")
        print(json.dumps(dict(blank_ms=blank_ms, first_box_ms=box_ms, drilled_plate_ms=elapsed(start))), flush=True)
        undo = call("edit", "edit.undo")
        require(undo["redo"] and undo["revision"] < plate["revision"], "Undo did not restore a prior revision")
        require(measure(call) > volume, "Undo did not restore removed material")
        redo = call("edit", "edit.redo")
        require(redo["revision"] == plate["revision"], "Redo changed the edit identity")
        require(math.isclose(measure(call), volume, rel_tol=1e-8), "Redo changed the volume")
        call("edit", "solid.box", length=0, width=10, height=5, failed=True)
        call("edit", "file.export", path=str(step), failed=True)
        require(not step.exists() and call("state")["revision"] == plate["revision"], "Failed edit changed design")
        draft = directory / "설계 복구본.solidcraft"
        staged = directory / ".folio-임시.solidcraft"
        call("save", path=draft, recovery=True, filename=design.name)
        call("save", path=staged, filename="../outside.solidcraft", failed=True)
        call("save", path=staged, filename=design.name)
        require(not design.exists(), "Worker published a staging file")
        staged.rename(design)
        with zipfile.ZipFile(design) as saved, zipfile.ZipFile(draft) as recovery:
            require("cache/model.json" in saved.namelist(), "Project cache missing")
            require("cache/model.json" not in recovery.namelist(), "Autosave serialized model cache")
            require(json.loads(saved.read("document.json"))["name"] == design.stem, "Staging name leaked")
            require(saved.read("document.json") == recovery.read("document.json"), "Recovery changed design")
        call("export", path=step)
        require(call("state")["revision"] == plate["revision"], "Saving changed the history")
        original = design.read_bytes()
        exported = step.read_bytes()
        require(len(original) > 100 and b"ISO-10303-21" in exported[:512], "Missing design or STEP")
    with worker(binary, profile) as (call, start):
        state = call("open", path=design, progress=True, partial=True)
        ready_ms = elapsed(start, state)
        require(len(state["features"]) >= 3 and state["bodies"][0]["name"] == "판", "Feature history lost")
        require(math.isclose(measure(call), volume, rel_tol=1e-6), "Project changed after reopening")
        restored = call("open", path=draft)
        require(len(restored["features"]) == len(state["features"]), "Draft history lost")
        require(math.isclose(measure(call), volume, rel_tol=1e-6), "Draft changed the volume")
        call("open", path=step)
        step_volume = measure(call)
        require(math.isclose(step_volume, volume, rel_tol=1e-3), f"STEP geometry changed to {step_volume}")
        call("save", path=directory / "변환한 설계.solidcraft")
        require(design.read_bytes() == original and step.read_bytes() == exported, "Modified the source")
    with worker(binary, profile) as (call, _):
        sketch = call("edit", "sketch.create", plane="XY")["active"]
        rect = call("edit", "sketch.rectangle.two_point", p0=[-20, -10], p1=[20, 10])
        require(rect["sketches"][0]["profiles"] == 1, "Rectangle failed to close")
        call("edit", "sketch.finish")
        part = call("edit", "solid.extrude", sketch=sketch, distance=15, operation="new")
        require(part["bodies"] and math.isclose(measure(call), 12000, rel_tol=1e-6), "Extrusion failed")
        project = directory / "정밀 스케치.sc"
        call("save", path=project)
        call("open", path=project)
        require(math.isclose(measure(call), 12000, rel_tol=1e-6), "Sketch extrusion lost on reopen")
    print(json.dumps(dict(volume_mm3=volume, step_volume_mm3=step_volume, design_ready_ms=ready_ms,
                          design_bytes=len(original), step_bytes=len(exported))), flush=True)


def large_design(binary, directory, source):
    """Compare first open, unchanged source, and saved copy in fresh processes."""
    def digest(path):
        with path.open("rb") as f:
            return hashlib.file_digest(f, "sha256").digest()

    def signature(reply):
        return (
            [(f["id"], f["kind"], f["suppressed"], bool(f["error"])) for f in reply["features"]],
            [(b["feature"], b["name"], b["visible"], b["triangles"]) for b in reply["bodies"]],
        )

    ext = source.suffix.lower()
    require(ext in (".solidcraft", ".sc", ".scprt", ".scasm"), "Select a saved SolidCraft design")
    folder = directory / "timeline"
    folder.mkdir()
    saved = folder / source.name
    draft = folder / ("draft-" + source.name)
    before = digest(source)
    results = {}

    with worker(binary, folder, timeout=900) as (call, start):
        updates = []

        def update(reply):
            updates.append(time.monotonic())
            if reply["features"][1]:
                results.setdefault("first_count_ms", elapsed(start))
            if reply["bytes"]:
                results.setdefault("first_partial_ms", elapsed(start))

        original = call("open", path=source, progress=True, partial=True, update=update)
        # Separate gaps between progress messages from process startup and
        # transfer of the final geometry. Small files may have no updates.
        results["progress_messages"] = len(updates)
        if len(updates) > 1:
            gap = max(b - a for a, b in zip(updates, updates[1:]))
            results["max_progress_gap_ms"] = round(1000 * gap, 2)
        results.update(open_ms=elapsed(start, original), recomputed=original["recomputed"],
                       display_bytes=original["bytes"], features=len(original["features"]),
                       bodies=len(original["bodies"]), triangles=sum(b["triangles"] for b in original["bodies"]))
        for path, recovery, label in ((draft, True, "draft_ms"), (saved, False, "save_ms")):
            start = time.monotonic()
            reply = call("save", path=path, filename=source.name, recovery=recovery)
            results[label] = elapsed(start, reply)
        results.update(saved_bytes=saved.stat().st_size, draft_bytes=draft.stat().st_size)
        require(signature(call("state")) == signature(original), "Save changed the active design")
        call("finish-cache")
    # Check the source path in the same profile, without the first session.
    # Some designs are deliberately uncached, including signed projects.
    with worker(binary, folder, timeout=900) as (call, start):
        repeat = call("open", path=source, progress=True)
        results.update(source_reopen_ms=elapsed(start, repeat), source_recomputed=repeat["recomputed"])
        require(signature(repeat) == signature(original), "Changed model after reopening the original")
    with zipfile.ZipFile(saved) as project, zipfile.ZipFile(draft) as recovery:
        require("cache/model.json" not in recovery.namelist(), "Draft retained optional model cache")
        for name in recovery.namelist():
            if name != "container.json" and not name.startswith("cache/"):
                require(project.read(name) == recovery.read(name), f"Draft and full project differ at {name}")
        if "cache/model.json" in project.namelist():
            info = project.getinfo("cache/model.json")
            manifest = json.loads(project.read(info))
            model = manifest["model"]
            results.update(cache=manifest["format"], cache_bytes=info.file_size,
                           retained=sum("state" in f for f in model["features"]), states=len(model["states"]))
        results["thumbnail"] = "cache/thumbnail.png" in project.namelist()
    # The saved copy must also work with no per-user cache.
    fresh = folder / "fresh"
    fresh.mkdir()
    with worker(binary, fresh, timeout=900) as (call, start):
        reopened = call("open", path=saved, progress=True)
        results.update(reopen_ms=elapsed(start, reopened), saved_recomputed=reopened["recomputed"])
        require(signature(reopened) == signature(original), "Changed feature or body on reopen")
    require(digest(source) == before, "Modified the original")
    print(json.dumps(results), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--artifacts", type=Path, help="retain files in a new subdirectory")
    parser.add_argument("--startup", type=int, default=0, help="also measure this many fresh worker launches")
    parser.add_argument("--startup-design", type=Path, help="measure opening an existing design")
    parser.add_argument("--roundtrip-design", type=Path, help="also time and check a self-contained SolidCraft project")
    parser.add_argument("--allow-software", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.startup < 0 or args.startup_design and args.startup < 1:
        parser.error("Set --startup to a positive count to use --startup-design")
    binary = args.binary.resolve(strict=True)
    model = args.startup_design.resolve(strict=True) if args.startup_design else None
    with tempfile.TemporaryDirectory(prefix="folio-solid-") as scratch:
        folder = Path(scratch).resolve()
        if args.artifacts:
            folder = Path(tempfile.mkdtemp(prefix="test-", dir=args.artifacts.resolve(strict=True)))
            print(folder, flush=True)
        for i in range(args.startup):
            with worker(binary, folder) as (call, start):
                state = call("open", path=model) if model else call("state")
                print(json.dumps(dict(launch=i + 1, bodies=len(state["bodies"]), wall_ms=elapsed(start, state))), flush=True)
        check(binary, folder)
        check_assembly_and_sweep(binary, folder)
        check_legacy_cache(binary, folder)
        check_cold_history(binary, folder)
        check_pending_reopen(binary, folder)
        check_display_cache(binary, folder)
        if args.roundtrip_design:
            large_design(binary, folder, args.roundtrip_design.resolve(strict=True))


if __name__ == "__main__":
    main()
