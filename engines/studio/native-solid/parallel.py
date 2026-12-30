"""Prepare the viewport's mandatory startup checks on its existing workers."""

from pathlib import Path
import sys

src = Path(sys.argv[1]) / "crates/viewport-gpu/src"
scene = src / "view.rs"
oit = src / "view/oit.rs"


def replace(source, before, after):
    if source.count(before) != 1:
        raise ValueError(f"Review the native viewport startup code: {before[:70]}")
    return source.replace(before, after)


# This is an addition to the shared lazy pipelines, applied only in the
# native build. Keep the renderer's full MSAA and OIT validation scenes.
text = scene.read_text(encoding="utf-8")
if "mod folio_pipelines;" not in text:
    raise ValueError("Apply the shared Solid pipeline adapter first")
anchor = "        let blits = || {"
text = replace(text, anchor, """        // The native MSAA check immediately draws a solid triangle and a
        // translucent overlay, then copies the resolve to the window. Prepare
        // those pipelines in the existing jobs alongside the transparency
        // check, and reuse the same handles when drawing a real design.
        #[cfg(not(target_arch = "wasm32"))]
        let probe = t.depth.is_some() && window.depth.is_none() && window.samples == 1
            && crate::concurrent::threads_allowed(device);
        #[cfg(target_arch = "wasm32")]
        let probe = false;
        let msaa = |pipeline: folio_pipelines::Pipeline| {
            if probe {
                std::sync::LazyLock::force(&pipeline);
            }
            pipeline
        };
""" + anchor)
for expression in (
    'blit("fs_copy", window.samples.max(1), pass_depth.clone())',
    'solid("sc_tris_whole", "fs_solid_whole", None, opaque(), TriSource::Built)',
    'pipeline("sc_xray", "vs_tri", "fs_tri", tri_layout(), depth(wgpu::CompareFunction::Always, false), alpha)',
):
    text = replace(text, expression, f"msaa({expression})")

transparency = replace(oit.read_text(encoding="utf-8"), """        let built = pipeline("sc_oit", TriSource::Built);
        let planned = pipeline("sc_oit_planned", TriSource::Planned);
        let instanced = pipeline("sc_oit_instanced", TriSource::Instanced);
        let instanced_flat = pipeline("sc_oit_instanced_flat", TriSource::InstancedFlat);""", """        // OIT support depends on all four variants. The viewport compiler
        // retries failed jobs under the caller's original error scopes and
        // runs serially on backends without thread-safe shader compilation.
        let (built, planned, instanced, instanced_flat) = crate::concurrent::scope(device, |jobs| {
            let planned = jobs.spawn(|| pipeline("sc_oit_planned", TriSource::Planned));
            let instanced = jobs.spawn(|| pipeline("sc_oit_instanced", TriSource::Instanced));
            let instanced_flat = jobs.spawn(|| pipeline("sc_oit_instanced_flat", TriSource::InstancedFlat));
            let built = pipeline("sc_oit", TriSource::Built);
            (built, planned.join(), instanced.join(), instanced_flat.join())
        });""")
scene.write_text(text, encoding="utf-8")
oit.write_text(transparency, encoding="utf-8")
