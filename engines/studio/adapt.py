"""Apply Officer's supervised in-process editing hooks to temporary pinned source trees."""
from pathlib import Path
from sys import argv
from subprocess import check_output

root = Path(__file__).resolve().parent
import json
versions = {k:v["revision"] for k,v in json.loads((root / "sources.json").read_text()).items()}
tool, directory = argv[1:]
if tool not in versions:
    raise SystemExit("unsupported tool")
repo = Path(directory).resolve()
if check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip() != versions[tool]:
    raise SystemExit("Pin the supported revision before adapting")
module = {"cad":"main","solid":"main", "film":"lib", "effect":"lib"}.get(tool,"web")
shell = f"apps/{tool}craft-web/src/{module}.rs"
ui = "crates/ui-egui/src/lib.rs"
menu = "crates/ui-egui/src/menus.rs"
paths = [shell] + ({"effect":["crates/engine/src/lib.rs","crates/engine/src/footage/doc_path.rs"],"photo":[menu], "texture":[ui,"crates/render/src/renderer.rs","crates/ui-egui/src/web_files.rs"]}.get(tool,[]))
import shared_fonts
paths += shared_fonts.extra(tool)
pending = {}
for path in paths:
    file = repo / path
    raw = check_output(["git", "-C", repo, "show", "HEAD:"+path]).decode()
    existing = file.read_text()
    if existing != raw and not existing.endswith("// End of Officer web bridge\n"):
        raise SystemExit("Non-bridge changes in " + str(file))
    def patch(token, replacement):
        global raw
        if raw.count(token) != 1:
            raise RuntimeError("Source changed: " + token)
        raw = raw.replace(token, replacement)
    if path == shell:
        shared_fonts.boot(tool, patch)
    if path in shared_fonts.extra(tool):
        # wire() may patch raw. Read raw only after those replacements have run.
        suffix = shared_fonts.wire(tool,path,patch)
        raw += suffix
    elif path=="crates/render/src/renderer.rs":
        raw+="\n"+(root/"texture-readback.rs").read_text()
    elif path=="crates/ui-egui/src/web_files.rs":
        patch('fn zip_files(files: Vec<ExportedFile>)', 'pub(crate) fn zip_files(files: Vec<ExportedFile>)')
    elif tool == "cad":
        patch('''                        app.system_languages =
                            web_sys::window().map(|w| w.navigator().languages().iter().filter_map(|v| v.as_string()).collect()).unwrap_or_default();''',
              '''                        app.system_languages = vec![String::from("ko")];''')
        marker = "    impl eframe::App for Shell {"
        patch(marker, (root/"cad.rs").read_text()+"\n"+marker+'\n        fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}')
        patch("let result = eframe::WebRunner::new()", "let runner = eframe::WebRunner::new();\n            let result = runner")
        patch("Box::new(move |cc| {","{ let live = runner.clone(); Box::new(move |cc| {\n                        officer::LIVE.with(|s|*s.borrow_mut()=Some((live,cc.egui_ctx.clone())));")
        patch("}),\n                )\n                .await;", "})},\n                )\n                .await;")
    elif path=="crates/engine/src/lib.rs":
        raw+='\n#[cfg(target_arch="wasm32")]\npub use effectcraft_text::fonts as officer_fonts;\n'
    elif path=="crates/engine/src/footage/doc_path.rs":
        # wasm32-unknown-unknown cannot make a std::path absolute. On this
        # target, represent only an isolated table key, never a host path.
        marker="    let project = project.filter(|p| !p.is_empty()).map(|p| {"
        patch(marker,r"""    #[cfg(target_arch="wasm32")]
    if let Some(base)=stored.strip_prefix('/')
        && !base.is_empty() && !base.starts_with('.') && base.len()<=240
        && !base.contains(['/','\\',':']) && !base.chars().any(char::is_control)
        && base.trim()==base
    { return Ok(PathBuf::from(stored)); }
"""+marker)
    elif tool in ("film","effect"):
        raw += '\n#[cfg(target_arch="wasm32")]\n' + (root / (tool+".rs")).read_text()
    elif tool in ("solid","sound"):
        if tool=="solid":
            patch("""                                let rev = app.session.revision;
                                app.home.show(rev);""","""                            app.home.open = false;""")
        marker = "impl eframe::App for "+("Shell" if tool=="solid" else "WebShell")+" {"
        patch(marker, (root/(tool+".rs")).read_text()+"\n"+marker+'\n    fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}')
        if tool == "solid":
            patch("let runner = eframe::WebRunner::new();", "let runner = eframe::WebRunner::new();\n            officer::LIVE.with(|s|*s.borrow_mut()=Some(runner.clone()));")
        else:
            patch("let result = eframe::WebRunner::new()", "let runner = eframe::WebRunner::new();\n            officer::LIVE.with(|s|*s.borrow_mut()=Some(runner.clone()));\n            let result = runner")
    elif path == shell:
        if tool == "texture":
            patch("    eframe::WebRunner::new()\n        .start(", "    let runner=eframe::WebRunner::new();\n    runner\n        .start(")
        patch("Box::new(move |cc| {" if tool == "photo" else "Box::new(|cc| {",
              "{ let live=runner.clone(); Box::new(move |cc| {\n                    officer::LIVE.with(|s|*s.borrow_mut()=Some((live,cc.egui_ctx.clone())));")
        patch("}),\n            )\n            .await;" if tool == "photo" else "}),\n        )\n        .await",
              "})},\n            )\n            .await;" if tool == "photo" else "})},\n        )\n        .await")
        raw += "\n" + (root / (tool+".rs")).read_text()
    if tool=="photo" and path==shell:
        patch("pub fn start() {", "pub fn start() {\n    if web_sys::window().is_none(){return;}")
        raw+="\n"+(root/"photo-batch.rs").read_text()
    if tool=='texture' and path == ui:
        raw += '\n#[cfg(target_arch="wasm32")]\npub use serde_json as officer_json;\n' + (root/"texture-ui.rs").read_text()
    if path == menu:
        raw += "\n" + (root / "photo-menu.rs").read_text()
    if tool in ("photo","texture") and path == (shell if tool == "photo" else ui):
        app = "WebShell" if tool == "photo" else "TextureCraftApp"
        marker = "impl eframe::App for "+app+" {"
        patch(marker, marker+'\n    #[cfg(target_arch="wasm32")]\n    fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}')
    if path==shell and tool in ("cad","solid"):
        stop='if js_sys::Reflect::get(&js_sys::global(),&"officerHeadless".into()).ok().and_then(|x|x.as_bool())==Some(true){return;}'
        marker='        eframe::WebLogger::init(log::LevelFilter::Info).ok();'
        patch(marker,'        '+stop+'\n'+marker)
        raw+='\n'+(root/'headless.rs').read_text().replace("TOOL",tool).replace("// SESSION",(root/(tool+"-headless.rs")).read_text().strip())
    pending[file] = raw + "// End of Officer web bridge\n"
for file, body in pending.items():
    if file.read_text()!=body:
        file.write_text(body)
