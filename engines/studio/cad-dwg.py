"""Build CADCraft's pinned DWG converter in the isolated byte-only WASM.
No system process or filesystem is available to the converter at run time.
acadrust is unmodified. All changes are confined to disposable build sources.
"""
from pathlib import Path
from subprocess import check_output
import json, sys

pin=json.loads(Path(__file__).with_name("sources.json").read_text())["cad"]
repo,libs=map(Path,sys.argv[1:])
def git(base,*args):
    return check_output(["git","-C",base,*args]).decode()
for base,rev in ((repo,pin["revision"]),(libs,pin["dwg"])):
    if git(base,"rev-parse","HEAD").strip()!=rev:raise SystemExit("Check CAD and craft-libs revisions")
def once(source,before,after):
    if source.count(before)!=1:raise SystemExit("Unexpected source: "+before)
    return source.replace(before,after)
def upstream(path):
    return git(libs,"show","HEAD:crates/dwg/"+path)

# Reuse the exact source, options, postprocessing, diagnostics and capped writer
# used by the native release. Wire the in-memory entry points in place of the
# optional OS subprocess, with stricter limits for the webview and CLI.
source=upstream("src/lib.rs")
worker=source.index("#[cfg(not(no_dwg_bridge))]\npub mod worker;")
proxy=source.index("#[cfg(not(no_dwg_bridge))]\nmod proxy_transport;")
a=source.index("/// There's no worker without a bridge.")
b=source.index("#[cfg(no_dwg_bridge)]\npub fn dwg_to_dxf(",a)
memory=source[a:b].replace("#[cfg(no_dwg_bridge)]\n","")
source=source[:worker]+memory+source[proxy:a]+source[b:]
source=once(source,"max_dwg_bytes: 512 << 20, max_dxf_bytes: 1 << 30",
            "max_dwg_bytes: 16 << 20, max_dxf_bytes: 64 << 20")
target=repo/"crates"/"officer-dwg"
if target.exists() and not (target/"Officer-generated").is_file():raise SystemExit("Use an empty checkout")
(target/"src").mkdir(exist_ok=True,parents=True)
(target/"Officer-generated").touch()
(target/"src"/"lib.rs").write_text(source)
(target/"src"/"proxy_transport.rs").write_text(upstream("src/proxy_transport.rs"))
dep=next(line for line in git(libs,"show","HEAD:Cargo.toml").splitlines() if line.startswith("acadrust = "))
(target/"Cargo.toml").write_text(f'''[package]
name = "craft-dwg"
version = "0.1.0"
edition.workspace = true
license.workspace = true

[lints.rust]
unexpected_cfgs = {{level="warn", check-cfg=["cfg(no_dwg_bridge)"]}}

[dependencies]
{dep}
craft-dxf.workspace = true
log = "0.4"
''')
rev=pin['dwg']
original=f'craft-dwg = {{ git = "https://github.com/storytold/craft-libs", rev = "{rev}" }}'
manifest=once(git(repo,"show","HEAD:Cargo.toml"),original,'craft-dwg = { path = "crates/officer-dwg" }')
header='name = "craft-dwg"\nversion = "0.1.0"\n'
lock=once(git(repo,"show","HEAD:Cargo.lock"),header+f'source = "git+https://github.com/storytold/craft-libs?rev={rev}#{rev}"\n',header)
(repo/"Cargo.toml").write_text(manifest)
(repo/"Cargo.lock").write_text(lock)

# This private byte-only build has no worker executable, including in the native
# regression harness. The integration must not re-export its worker test hooks.
io = repo/"crates"/"io"/"src"/"lib.rs"
worker_test_hooks = '''    #[cfg(all(not(target_arch = "wasm32"), not(all(target_os = "freebsd", target_arch = "aarch64"))))]
    pub use craft_dwg::{crash_worker_for_test, use_worker};
'''
io.write_text(once(io.read_text(), worker_test_hooks, ""))

