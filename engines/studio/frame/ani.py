src = repo / "src"
replace(src / "app.rs", 'tr!("Welcome to AniCraft. Press Enter to play the sample animation.")',
        '"Enter를 누르면 예제 애니메이션을 재생합니다."')
replace(src / "app.rs", 'tr!("{report} Save to keep it as an AniCraft document.", report = r)',
        'format!("{}  애니메이션 문서로 보관하려면 저장하세요.", r)')
replace(src / "dock_ui.rs", 'let stage_header_height = crate::tabs::BAR_HEIGHT + edit_bar_height;', 'let stage_header_height = edit_bar_height;')
replace(src / "dock_ui.rs", 'let tabs = egui::Panel::top("stage_document_tabs").exact_size(crate::tabs::BAR_HEIGHT)\n            .frame(egui::Frame::NONE.fill(T.chrome)).show(ui, |ui| crate::tabs::bar(app, ui)).inner;', 'let tabs = Vec::new();')
replace(src / "menus.rs", 'const TOP_MENUS: [&str; 9] = [tr_noop!("File"), ', 'const TOP_MENUS: [&str; 8] = [')

replace(src / "app.rs", '        let menu = egui::Panel::top("menu_bar").frame(bar(T.chrome)).show(ui, |ui| menus::bar(self, ui));\n        // Floating windows stay below the menu bar (crate::windows).\n        crate::windows::set_work_area(&ctx, menu.response.rect.max.y);',
        '        let top=if crate::folio_menus(ui.ctx()){\n            egui::Panel::top("menu_bar").frame(bar(T.chrome)).show(ui, |ui| menus::bar(self, ui)).response.rect.max.y\n        }else{ui.max_rect().min.y};\n        crate::windows::set_work_area(&ctx, top);')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# Keep a short primary-button stroke when all its events arrive in a single
# WebKit message. Ordinary clicks, right clicks and long drags stay on egui.
app = src / "app.rs"
hook = "    fn raw_input_hook(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) {"
replace(app, hook, hook + "\n        folio_pointer_frames(ctx, raw);")
with app.open("a") as out:
    out.write("\n" + Path(__file__).with_name("pointer.rs").read_text())


from frame.labels import augment_tsv, catalog, translate_at
augment_tsv(src / "i18n/officer-ko.tsv", catalog("ani"))
# Only t() takes static UI messages. Names and script bodies are user data.
translate_at(replace, src / "i18n/mod.rs", "pub fn t(source: &'static str) -> &'static str {", {
    "A recovery copy of your unsaved work. If AniCraft closes unexpectedly, the next start offers it back.":
        "A recovery copy of your unsaved work. You can restore it if the editor closes unexpectedly.",
    "Autosave failed: {error}. Save your work to be safe; AniCraft will keep trying.":
        "Autosave failed: {error}. Save manually while automatic retries continue.",
    "Some artwork on this frame is left out: it holds more than AniCraft draws at once. Nothing is lost. Look for symbols nested many times over.":
        "Some artwork in this frame exceeds the drawing limit. Your work is intact. Check for deeply nested symbols.",
    "Plug-ins run sandboxed: they can change the open document through AniCraft's commands, never your files. An export format only reads the frames; AniCraft writes its file.":
        "Sandboxed plug-ins can edit the open document through commands. They have no direct file access. Export plug-ins read the frames and the editor writes the file.",
    "Show this screen when AniCraft starts": "Show this screen on startup",
}, "source", "code() == ENGLISH")

# Only select labels at a creation site. Deserialization, history and the names
# already stored in a document do not participate in a UI language switch.
doc = repo / "crates/doc/src/lib.rs"
engine = repo / "crates/engine/src"
replace(doc, "pub use anicraft_audio as audio;", """pub use anicraft_audio as audio;

// Each Folio web editor has its own WebAssembly instance. The unhosted
// document model retains its original English defaults.
static FOLIO_KOREAN_NAMES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[doc(hidden)]
pub fn folio_set_name_language(code: &str) {
    FOLIO_KOREAN_NAMES.store(code == "ko", std::sync::atomic::Ordering::Relaxed);
}

#[doc(hidden)]
pub fn folio_default_name(en: &'static str, ko: &'static str) -> &'static str {
    if FOLIO_KOREAN_NAMES.load(std::sync::atomic::Ordering::Relaxed) { ko } else { en }
}""")
replace(doc, 'stage: Stage::default(), scenes: vec![Arc::new(Scene::new("Scene 1"))]',
        'stage: Stage::default(), scenes: vec![Arc::new(Scene::new(folio_default_name("Scene 1", "장면 1")))]')
replace(doc, 'd.timeline_mut(0).layers.push(Arc::new(Layer::new(id, "Layer 1")));',
        'd.timeline_mut(0).layers.push(Arc::new(Layer::new(id, folio_default_name("Layer 1", "레이어 1"))));')
replace(doc, 'Layer::new(layer, "Layer 1")', 'Layer::new(layer, folio_default_name("Layer 1", "레이어 1"))')

replace(engine / "cmds_timeline.rs", 'format!("Layer {n}")',
        'format!("{} {n}", anicraft_doc::folio_default_name("Layer", "레이어"))')
replace(engine / "cmds_timeline.rs", 'format!("Folder {}", tl.layers.iter()',
        'format!("{} {}", anicraft_doc::folio_default_name("Folder", "폴더"), tl.layers.iter()')
replace(engine / "cmds_scene.rs", 'format!("Scene {k}")',
        'format!("{} {k}", anicraft_doc::folio_default_name("Scene", "장면"))')
replace(engine / "cmds_scene.rs", 'unwrap_or_else(|| "Scene".into())',
        'unwrap_or_else(|| anicraft_doc::folio_default_name("Scene", "장면").into())')
for owner in ["cmds_scene.rs", "cmds_library.rs"]:
    replace(engine / owner, 'format!("{} copy", src.name)',
            'format!("{} {}", src.name, anicraft_doc::folio_default_name("copy", "복사본"))')
replace(engine / "cmds_camera.rs", 'Layer::new(id, "Camera")',
        'Layer::new(id, anicraft_doc::folio_default_name("Camera", "카메라"))')
replace(engine / "cmds_scene.rs", 'Layer::new(id, "Layer 1")',
        'Layer::new(id, anicraft_doc::folio_default_name("Layer 1", "레이어 1"))')
replace(engine / "cmds_library.rs", 'Layer::new(LayerId(s.doc.alloc_id()), "Layer 1")',
        'Layer::new(LayerId(s.doc.alloc_id()), anicraft_doc::folio_default_name("Layer 1", "레이어 1"))')
replace(engine / "cmds_draw.rs", 'if single { "Layer 1".to_string() } else { source }',
        'if single { anicraft_doc::folio_default_name("Layer 1", "레이어 1").to_string() } else { source }')
replace(engine / "cmds_timeline.rs", 'format!("Guide: {}", l.name)',
        'format!("{} {}", anicraft_doc::folio_default_name("Guide:", "안내선 ·"), l.name)')
replace(engine / "cmds_motion.rs", 'format!("Tween {}", s.doc.library.len()',
        'format!("{} {}", anicraft_doc::folio_default_name("Tween", "트윈"), s.doc.library.len()')
replace(engine / "cmds_modify.rs", 'format!("Layer {}", count + 1)',
        'format!("{} {}", anicraft_doc::folio_default_name("Layer", "레이어"), count + 1)')
replace(engine / "cmds_bone.rs", 'fresh_name(s, "Armature_")',
        'fresh_name(s, anicraft_doc::folio_default_name("Armature_", "골격_"))')
replace(engine / "cmds_bone.rs", 'fresh_name(s, "Layer ")',
        'fresh_name(s, anicraft_doc::folio_default_name("Layer ", "레이어 "))')
replace(engine / "cmds_draw.rs", 'numbered_name(None, "Bitmap", 1)',
        'numbered_name(None, anicraft_doc::folio_default_name("Bitmap", "비트맵"), 1)')
replace(engine / "cmds_library.rs", 'numbered_name(parent, "Folder", 1)',
        'numbered_name(parent, anicraft_doc::folio_default_name("Folder", "폴더"), 1)')
for owner in [engine / "cmds_library.rs", engine / "cmds_symbol_layers.rs", engine / "cmds_draw.rs",
              src / "new_symbol.rs", src / "convert_symbol.rs"]:
    model = "anicraft_engine::doc" if owner.parent == src else "anicraft_doc"
    replace(owner, 'numbered_name(folder, "Symbol",',
            f'numbered_name(folder, {model}::folio_default_name("Symbol", "심볼"),')

from frame.host_language import install as bind_language
bind_language(repo, "ani", replace, src)
i18n = src / "i18n/mod.rs"
replace(i18n, 'if pref==AUTO{"ko"}else{pref}', 'if pref==AUTO{crate::folio_locale()}else{pref}')
replace(i18n, 'LANGUAGES.get(LANGUAGES.resolve(AUTO, system.as_deref())).name.as_str()',
        'LANGUAGES.get(LANGUAGES.resolve(crate::folio_locale(), system.as_deref())).name.as_str()')
replace(i18n, '    set_current(i);\n    code()', '''    set_current(i);
    #[cfg(target_arch = "wasm32")]
    anicraft_engine::doc::folio_set_name_language(code());
    code()''')

# The web shell creates the first blank timeline before App applies preferences.
# Resolve the saved choice (or the host language) before that first allocation.
replace(src / "web.rs", '    let session = anicraft_engine::Session::new(Document::default());',
        '''    crate::i18n::set_language(&crate::prefs::Prefs::load().language);
    let session = anicraft_engine::Session::new(Document::default());''')

# The web shell starts with a blank timeline, not the desktop sample.
prefs_doc = '    /// Applies scale and fonts from `self.prefs`. System fonts need the font scan; until it'
replace(app, prefs_doc,
        '''    const FOLIO_HINT_EN: &'static str = "Press Enter to play the animation.";
    const FOLIO_HINT_KO: &'static str = "Enter를 누르면 애니메이션을 재생합니다.";

    fn folio_play_hint() -> &'static str {
        if crate::i18n::code() == "ko" { Self::FOLIO_HINT_KO } else { Self::FOLIO_HINT_EN }
    }

    pub(crate) fn folio_apply_language(&mut self) {
        crate::i18n::set_language(&self.prefs.language);
        // Change only the initial hint while it is still visible. Its clock,
        // other messages and the animation itself must remain untouched.
        if let Some(hint) = self.status.as_mut()
            && !hint.error && matches!(hint.text.as_str(), Self::FOLIO_HINT_EN | Self::FOLIO_HINT_KO) {
            hint.text = Self::folio_play_hint().to_owned();
        }
    }

''' + prefs_doc)
replace(app, 'crate::i18n::set_language(&self.prefs.language);\n        ctx.request_repaint();',
        'self.folio_apply_language();\n        ctx.request_repaint();')
replace(app, 'app.status_ok("Enter를 누르면 예제 애니메이션을 재생합니다.");', 'app.status_ok(Self::folio_play_hint());')
replace(app, 'format!("{}  애니메이션 문서로 보관하려면 저장하세요.", r)',
        'if crate::i18n::code() != "ko" { format!("{}  Save to keep this animation.", r) } else { format!("{}  애니메이션 문서로 보관하려면 저장하세요.", r) }')

# A single web tab can ask for a name and overwrite confirmation over
# several frames. Keep that tab's ID through those dialogs. A download
# does not mean Folio has written the file.
tabs = src / "tabs.rs"
replace(tabs, "pub struct CloseFlow {", """pub struct CloseFlow {
    #[cfg(target_arch = "wasm32")]
    folio_single: Option<u64>,""")
replace(tabs, "impl Tabs {", """impl Tabs {
    #[cfg(target_arch = "wasm32")]
    pub(crate) fn folio_save_target(&self) -> Option<u64> {
        let flow = self.closing.as_ref()?;
        flow.folio_single.filter(|&id| flow.saving && flow.asked == Some(id))
    }
""")
replace(tabs, "CloseFlow { ids, quit: false,", """CloseFlow {
        #[cfg(target_arch = "wasm32")]
        folio_single: (ids.len() == 1).then(|| ids[0]),
        ids, quit: false,""")
replace(tabs, "CloseFlow { ids: Vec::new(), quit: true,", """CloseFlow {
        #[cfg(target_arch = "wasm32")]
        folio_single: None,
        ids: Vec::new(), quit: true,""")
replace(tabs, "            flow.asked = Some(id);", """            flow.asked = Some(id);
            #[cfg(target_arch = "wasm32")]
            if flow.folio_single == Some(id) {
                app.tabs.closing = Some(flow);
                save_shown(app);
                ctx.request_repaint();
                return;
            }""")
# Use the same serialization as engine::format::save and officerExport.
# Leave the live history, saved revision, path, import and recovery intact.
perform = "    pub(crate) fn perform_here(&mut self, id: &str, params: Value) -> Option<Value> {"
replace(src / "app.rs", perform, perform + """
        #[cfg(target_arch = "wasm32")]
        if matches!(id, "file.save" | "file.save_as")
            && let Some(target) = self.tabs.folio_save_target()
        {
            self.tabs.closing = None;
            if target != self.tabs.active_id() || crate::array_panel::blocked_command(self, id) {
                return None;
            }
            crate::ink::flush(self);
            let path = params.get("path").and_then(Value::as_str).map(PathBuf::from)
                .or_else(|| self.s.path.clone())?;
            return match anicraft_engine::format::to_json(&self.s.doc) {
                Ok(data) => {
                    platform::deliver(vec![(path, data.into_bytes())]);
                    Some(json!({}))
                }
                Err(error) => {
                    self.status_err(crate::i18n::t_dyn(&error.to_string()).into_owned());
                    None
                }
            };
        }""")
