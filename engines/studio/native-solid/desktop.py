"""Adapt the pinned Folio-patched modeler to a standalone native window."""

from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile
from subprocess import check_output
import sys

here = Path(__file__).resolve().parent
repo = Path(sys.argv[1]).resolve(strict=True)
app = repo / "apps/solidcraft/src"
ui = repo / "crates/ui-egui/src"
engine = repo / "crates/engine/src"
locale = repo / "crates/ui-text/src/lib.rs"
pin = json.loads((here.parent / "sources.json").read_text())["solid"]


def git(*args):
    return check_output(["git", "-C", repo, *args], text=True, encoding="utf-8")


if git("rev-parse", "HEAD").strip() != pin["revision"]:
    raise ValueError("Unexpected 3D engine revision")


def replace(path, before, after):
    data = path.read_text()
    if data.count(before) != 1:
        raise ValueError(f"Review the native adapter for {path.name}: {before[:70]}")
    path.write_text(data.replace(before, after))


# The browser host supplies tabs and a ribbon selector. The native window needs
# those from the engine itself, including its normal unsaved-design prompts.
toolbar = ui / "toolbar.rs"
toolbar.write_text(git("show", "HEAD:crates/ui-egui/src/toolbar.rs"))
replace(ui / "lib.rs", """        // Folio dispatches document actions into this same live session.
        self.home.open = false;""", """        if !self.embedded && !self.embed_editor {
            toolbar::app_bar(self, ui);
        }""")
replace(ui / "lib.rs", "header: toolbar::HeaderLayout::DESKTOP,", "header: toolbar::HeaderLayout::COMPACT,")
# Keep the native title bar's matching background and icon colors. The web
# host hides this row and only needs the light face for its tool panels.
replace(ui / "theme.rs", "            window.app_bar = face;\n", "")
replace(ui / "import_options.rs", "ui_kit::text_field_reserving(ui, text, hint, 0.0)",
        "ui_kit::text_field_reserving(ui, text, solidcraft_ui_text::tr_label(hint), 0.0)")

# Resolve 'system' through the desktop language on each launch. Explicit
# choices made in the design window still win. Use the common Folio catalogs
# prepared by frame/solid.py, leaving project data and unit settings alone.
replace(locale, "    SYSTEM_LANGUAGE.get_or_init(|| {", """    SYSTEM_LANGUAGE.get_or_init(|| {
        match std::env::var("FOLIO_LANGUAGE").as_deref() {
            Ok("en") => return "en",
            Ok("ko") => return "ko",
            _ => {}
        }""")
# Font discovery is asynchronous. Make Hangul legible from frame one and
# reuse the bundled font data when rebuilding the egui font definitions.
font = here.parents[2] / "public/pdfjs/fonts/FolioSans-Regular.ttf"
if sha256(font.read_bytes()).hexdigest() != "0a97915f69d277e020b566c4ed569350b51e934e84fb2b70745bcf2ad55525ae":
    raise ValueError("Review the Folio UI font")
copyfile(font, ui / "folio-kr.ttf")
replace(ui / "fonts.rs", "    let fonts = with_symbol_fallback(fonts);", """    let mut fonts = with_symbol_fallback(fonts);
    if !fonts.font_data.contains_key(HANGUL_FALLBACK) {
        static KOREAN: std::sync::OnceLock<Arc<egui::FontData>> = std::sync::OnceLock::new();
        let face = KOREAN.get_or_init(|| Arc::new(egui::FontData::from_static(include_bytes!("folio-kr.ttf"))));
        fonts.font_data.insert(HANGUL_FALLBACK.into(), face.clone());
        for family in all_families() {
            fonts.families.entry(family).or_default().push(HANGUL_FALLBACK.into());
        }
    }""")

# Only new profiles take these defaults. User settings and recovery remain
# in effect. A plain click in Folio should land on the modeling canvas.
fields = ui / "prefs/fields"
if "agent_control: bool = false," not in (fields / "assistant.rs").read_text():
    raise ValueError("The desktop editor must not enable a control listener on first launch")
for key in ("show_home_on_startup", "reopen_designs", "show_donate_button", "show_discord_button", "check_updates"):
    replace(fields / "general.rs", f"{key}: bool = true,", f"{key}: bool = false,")
for key in ("ai_features", "connect_ai_apps"):
    replace(fields / "assistant.rs", f"{key}: bool = true,", f"{key}: bool = false,")
replace(app / "lib.rs", "        app.apply_off_thread = Some(solidcraft_ui_egui::dialogs::APPLY_AT_ONCE);", """
        app.ui.dark = false;
        app.preferences.theme = "light".into();
        app.preferences.viewport_theme = solidcraft_ui_egui::theme::ViewportTheme::Dark;
        app.ui.layout = solidcraft_ui_egui::FolioLayout::Docked;
        app.preferences.layout = app.ui.layout;
        app.preferences.extrude_view_isometric = true;
        app.preferences.hide_origin = solidcraft_ui_egui::prefs::OriginDisplay::Automatic;
        app.apply_off_thread = Some(solidcraft_ui_egui::dialogs::APPLY_AT_ONCE);""")

# Keep the actual File / Save / Export menu, recovery and normal tab model.
# The helper must never update, add a CLI to PATH or enroll other apps on launch.
main = app / "lib.rs"
replace(main, """                // A DMG install has no installer step: put solidcraft-cli on PATH, quietly.
                // A system out of threads skips it: the next launch tries again (#26214).
                #[cfg(target_os = "macos")]
                if let Err(e) = solidcraft_ui_egui::worker::spawn("cli link", solidcraft_ui_egui::cli_link::install_on_launch) {
                    log::warn!("solidcraft-cli was not linked onto PATH: {e}");
                }
""", "")
replace(main, "                    solidcraft_ui_egui::ai_connect::begin(&mut self.solve);", "")
replace(ui / "agent_chat/settings.rs",
        '            ("ai.prefs.connect_apps", "ai.prefs.connect_apps_note", "connect_ai_apps", &mut app.preferences.connect_ai_apps),\n', "")
replace(ui / "update.rs", 'pub const STORE_BUILD: bool = cfg!(feature = "mas");',
        'pub const STORE_BUILD: bool = true; // Folio manages the whole bundle.')
replace(ui / "help.rs", '"install_cli" => cfg!(target_os = "macos"),', '"install_cli" | "connect" => false,')
replace(ui / "help.rs", 'if item == "updates" && crate::update::STORE_BUILD {', 'if !listed(item) {')
menu = app / "native_menu.rs"
replace(menu, '.filter(|h| **h != "updates" || !solidcraft_ui_egui::update::STORE_BUILD)',
        '.filter(|h| solidcraft_ui_egui::help::listed(h))')

# Isolate prefs, autosaves, plugin storage and credentials from installations
# of the upstream application. Keep data format IDs and attribution intact.
replace(main, 'eframe::storage_dir("SolidCraft")', 'solidcraft_engine::recovery::data_dir()')
storage = engine / "plugin/user_storage.rs"
source = storage.read_text()
start = source.index("    if cfg!(windows) {")
end = source.index("\n}", start)
replace(storage, source[start:end], "    crate::recovery::data_dir()")
recovery = engine / "recovery.rs"
replace(recovery, 'join("Library/Application Support/SolidCraft")', 'join("Library/Application Support/Folio/3D")')
replace(recovery, 'join("Library/Caches/SolidCraft")', 'join("Library/Caches/Folio/3D")')
replace(recovery, 'root.join(if title_case { "SolidCraft" } else { "solidcraft" })',
        'root.join(if title_case { "Folio/3D" } else { "folio/3d" })')
for old, new in [('join("SolidCraft")', 'join("Folio/3D")'), ('join("solidcraft")', 'join("folio/3d")')]:
    data = recovery.read_text()
    if data.count(old) != 2:
        raise ValueError("Review application data and cache locations")
    recovery.write_text(data.replace(old, new))
replace(main, 'Keychain("SolidCraft agent chat")', 'Keychain("Folio 3D agent chat")')
replace(main, 'Keychain("SolidCraft tickets")', 'Keychain("Folio 3D tickets")')
replace(main, 'const APP_ID: &str = solidcraft_engine::io::APP_ID;', 'const APP_ID: &str = "com.estimate.editor.solid";')
replace(main, 'viewport("SolidCraft", APP_ID', 'viewport("Folio 3D", APP_ID')
replace(main, 'ns_string!("SolidCraft")', 'ns_string!("Folio 3D")')
replace(menu, 'title: "SolidCraft".into(),', 'title: "Folio 3D".into(),')
replace(menu, '"{} SolidCraft", solidcraft_ui_egui::tr!', '"{} Folio 3D", solidcraft_ui_egui::tr!')
replace(menu, '    let window = vec![item(app.tr_label("Agent Chat"), &FileAction::AgentChat)];',
        """    let window = if app.preferences.ai_features {
        vec![item(app.tr_label("Agent Chat"), &FileAction::AgentChat)]
    } else {
        Vec::new()
    };
    let window_label = match solidcraft_ui_text::effective_language(&app.preferences.language) {
        "ko" => "창",
        _ => app.tr_label("Window"),
    };""")
replace(menu, 'submenu(native_menu::WINDOW, "Window", window)', 'submenu(native_menu::WINDOW, window_label, window)')
replace(repo / "assets/locales/en.json", '"About SolidCraft": "About SolidCraft"', '"About SolidCraft": "About Folio 3D"')
replace(ui / "help.rs", '"SolidCraft {VERSION} (', '"Folio 3D (SolidCraft {VERSION}) (')
replace(toolbar, 'name: "SolidCraft",', 'name: "Folio 3D",')
replace(ui / "starting.rs", 'Align2::CENTER_BOTTOM, "SolidCraft",', 'Align2::CENTER_BOTTOM, "Folio 3D",')
replace(ui / "documents.rs", 'format!("SolidCraft ({kernel})")', 'format!("Folio 3D ({kernel})")')
replace(ui / "documents.rs", 'None => "SolidCraft".into(),', 'None => "Folio 3D".into(),')
# solid-icons.py has already replaced the toolbar artwork and brand mark.
# Also replace the mark used by optional 3D input hardware.
lcd = app / "space_mouse/lcd.rs"
replace(lcd, 'include_str!("../../../../assets/branding/logo/solidcraft-mark.svg")',
        '''r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="none" stroke="#4188ce" stroke-width="2" d="M5 2h9l5 5v15H5z M14 2v5h5 M9 18V8h5 M9 13h4"/></svg>"##''')
replace(lcd, 'App::new("SolidCraft").with_icon', 'App::new("Folio 3D").with_icon')

# The offscreen thumbnail pipeline duplicates most viewport shaders with
# a different target. Register its callbacks now and materialize it exactly
# once per device, on first use. Existing device-loss and CPU fallback stay.
gpu = ui / "gpu.rs"
replace(gpu, """    match solidcraft_viewport_gpu::capture::Capturer::new(&rs.adapter, rs.device.clone(), rs.queue.clone()) {
        Ok(capturer) => install_capturer(capturer.watching(solidcraft_viewport_egui::window_device(rs).lost.flag())),
        Err(e) => {
            log::warn!("pictures of the model are drawn by the CPU rasterizer: the GPU cannot draw them: {e}");
            install_cpu_picture_renderer();
        }
    }""", (here / "capture.rs").read_text().rstrip())
replace(gpu, """/// Draw this process's headless pictures with `capturer`; once its device is lost (the graphics
/// driver was reset, #4172) the CPU rasterizer draws them, so saving still writes a thumbnail.
#[cfg(not(target_arch = "wasm32"))]
fn install_capturer(capturer: solidcraft_viewport_gpu::capture::Capturer) {
    let capturer = std::sync::Arc::new(capturer);
    let for_seq = std::sync::Arc::clone(&capturer);
    solidcraft_engine::capture::install(std::sync::Arc::new(move |scene, cam, w, h| picture(&capturer, scene, cam, w, h)));
    solidcraft_engine::capture::install_sequence(std::sync::Arc::new(move |scene, w, h| {
        let seq = for_seq.begin_sequence(scene, w, h).map_err(|e| e.to_string())?;
        Ok(Some(Box::new(GpuSequence { seq })))
    }));
}

""", "")

# Use the Folio app icon on Win32 and X11/Wayland as well as for the helper's
# CLI icon export. No external image tools or prebuilt resource compiler.
icons = here.parents[2] / "src-tauri/icons"
viewport = repo / "crates/viewport/src"
copyfile(icons / "128x128@2x.png", viewport / "folio.png")
(viewport / "app_icon.rs").write_text("""/// The window icon, decoded from the Folio desktop image.
pub fn rgba(size: usize) -> Result<Vec<u8>, String> {
    if !(1..=2048).contains(&size) {
        return Err("icon size must be 1..=2048".into());
    }
    let source = image::load_from_memory_with_format(include_bytes!("folio.png"), image::ImageFormat::Png)
        .map_err(|err| err.to_string())?;
    Ok(source.resize_exact(size as u32, size as u32, image::imageops::FilterType::Lanczos3).to_rgba8().into_raw())
}
""")
copyfile(icons / "icon.ico", app.parent / "folio.ico")
link = app.parent / "build.rs"
replace(link, "../../assets/icons/app/windows/exports/solidcraft-executable.ico", "folio.ico")
# Both Windows linkers need an 8 MiB main stack for the CAD kernel. MSVC
# accepts the generated resource directly. GNU ld needs the same data as COFF.
replace(link, '    if std::env::var("CARGO_CFG_TARGET_ENV")? == "msvc" {',
        """    let gnu = std::env::var("CARGO_CFG_TARGET_ENV")? == "gnu";
    if gnu {
        println!("cargo:rustc-link-arg-bins=-Wl,--stack,8388608");
    } else {""")
replace(link, """        // The icon and version resource as a compiled `.res`, written here (build/windows_res.rs)
        // with no resource compiler: the MSVC linker (and lld-link) takes a `.res` as an input as
        // it is. Releases build only the MSVC targets.
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").ok_or("missing OUT_DIR")?);
        let res = out.join("solidcraft.res");
        std::fs::write(&res, windows_res::resource_file(&std::fs::read(&icon)?, &std::env::var("CARGO_PKG_VERSION")?)?)?;
        println!("cargo:rustc-link-arg-bin=solidcraft={}", res.display());
    }""", """    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").ok_or("missing OUT_DIR")?);
    let res = out.join("solidcraft.res");
    std::fs::write(&res, windows_res::resource_file(&std::fs::read(&icon)?, &std::env::var("CARGO_PKG_VERSION")?)?)?;
    let resource = if gnu {
        println!("cargo:rerun-if-env-changed=WINDRES");
        let tool = std::env::var_os("WINDRES").unwrap_or_else(|| {
            if cfg!(windows) { return "windres".into() }
            match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
                Ok("aarch64") => "aarch64-w64-mingw32-windres",
                Ok("x86_64") => "x86_64-w64-mingw32-windres",
                Ok("x86") => "i686-w64-mingw32-windres",
                _ => "windres",
            }.into()
        });
        let obj = out.join("folio-resource.o");
        let status = std::process::Command::new(&tool).args(["-J", "res", "-O", "coff", "-i"])
            .arg(&res).arg("-o").arg(&obj).status()
            .map_err(|err| format!("cannot run {tool:?} to link the Folio resource: {err}"))?;
        if !status.success() {
            return Err(format!("{tool:?} could not convert the Folio resource: {status}").into());
        }
        obj
    } else { res };
    println!("cargo:rustc-link-arg-bin=solidcraft={}", resource.display());""")
resource = app.parent / "build/windows_res.rs"
for field, source, label in [
    ("CompanyName", "SolidCraft contributors", "Folio contributors"),
    ("FileDescription", "SolidCraft, parametric 3D CAD", "Folio 3D"),
    ("InternalName", "solidcraft", "folio-solid"),
    ("OriginalFilename", "solidcraft.exe", "folio-solid.exe"),
    ("ProductName", "SolidCraft", "Folio 3D"),
]:
    replace(resource, f'("{field}", "{source}")', f'("{field}", "{label}")')
