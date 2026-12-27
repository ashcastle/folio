replace(ui / "menus.rs", 'ui.menu_button(crate::localization::text("SoundCraft")',
        'ui.menu_button(crate::localization::text("Audio")')

replace(ui / "menus.rs", '                for root in tree() {\n                    ui.menu_button',
        '                for root in tree() {\n                    if root.label=="File"{continue;}\n                    ui.menu_button')
replace(ui / "menus.rs", 'ui.button(crate::localization::text("About SoundCraft"))', 'ui.button(crate::localization::text("About Audio Editor"))')

replace(ui / "app.rs","if !self.native_menu_bar {\n            menus::menu_bar(self, ui);",
        "if crate::folio_menus(ui.ctx()) {\n            menus::menu_bar(self, ui);")
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

replace(ui / "preferences.rs", 'crate::localization::text("SoundCraft Preferences")', 'crate::localization::text("Audio Preferences")')
replace(ui / "menus.rs", '("window.about", "About SoundCraft",', '("window.about", "About Audio Editor",')

from frame.labels import catalog, translate_at
labels = catalog("sound")
# Only exact display strings. Keep the contributor notice, stable IDs,
# recording paths and file-format metadata intact.
replace(ui / "panels/about.rs", 'crate::localization::text("About SoundCraft")',
        'crate::localization::text("About Audio Editor")')
replace(ui / "panels/about.rs", 'let channel = crate::os_window::name_for(crate::os_window::identity());',
        'let channel = crate::localization::text("Audio");')
translate_at(replace, ui / "localization.rs", "    pub fn text(self, source: &str) -> &str {", {
    "Use Reconnect audio device in Setup › Playback Engine, or restart SoundCraft.":
        "Reconnect the audio device in Setup › Playback Engine or restart Folio.",
    "SoundCraft hit an internal error (see the log). Your changes were autosaved: save them, then restart SoundCraft.":
        "An internal error occurred. Your changes were autosaved. Save them, then restart Folio.",
    "SoundCraft hit an internal error (see the log). Restart SoundCraft to be safe.":
        "An internal error occurred. Restart Folio before continuing.",
    "Scanning for CLAP and VST3 plugins isn't available in this version of SoundCraft.":
        "This editor cannot scan for CLAP and VST3 plug-ins.",
    "Go back to SoundCraft's color": "Restore the default color",
}, "source", "self == Self::English")
labels.update({"Audio": "오디오", "About Audio Editor": "오디오 편집기 정보", "Audio Preferences": "오디오 환경 설정"})
translate_at(replace, ui / "localization.rs", "    pub fn text(self, source: &str) -> &str {",
             labels, "source", "self == Self::Korean")
# Give the blank session its final name before Engine::new takes its clean
# snapshot. Opening or importing an existing named session bypasses this.
replace(repo / "crates/engine/src/lib.rs", '        new_session_view(&mut s);\n        Engine::new(s)',
        '        new_session_view(&mut s);\n        s.name = "제목 없음".to_owned();\n        Engine::new(s)')
dialogs=ui / 'dialogs.rs'
source=dialogs.read_text()
assert source.count('Dialog::NewSession { name: "Untitled".into()')==2
dialogs.write_text(source.replace('Dialog::NewSession { name: "Untitled".into()', 'Dialog::NewSession { name: crate::localization::text("Untitled").into()'))
tracks = ui / "dialogs/new_tracks.rs"
replace(tracks, 'timebase: "samples".into(), name: "Audio".into()',
        'timebase: "samples".into(), name: crate::localization::text("Audio").into()')
replace(tracks, 'name == old.default_name()', 'name == crate::localization::text(old.default_name())')
replace(tracks, '*name = next.default_name().to_string();', '*name = crate::localization::text(next.default_name()).to_string();')
replace(tracks, '["Create", "new", "in", "Name:"].iter().map(|s| text_width(ui, s))',
        '["Create", "new", "in", "Name:"].iter().map(|s| text_width(ui, crate::localization::text(s)))')

from frame.host_language import apply_captions
apply_captions(ui, "sound")

from frame.host_language import install as bind_language
bind_language(repo, "sound", replace)
# Host language supplies the initial default. Supplemental labels use the
# selected language for this frame, including a manual language override.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { localization::current_language() != localization::Language::Korean }')
replace(ui / "localization.rs", 'Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]\npub enum Language {\n    #[default]',
        'Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]\npub enum Language {')
with (ui / "localization.rs").open("a") as output:
    output.write('''
impl Default for Language {
    fn default()->Self {
        if cfg!(target_arch="wasm32") && crate::folio_locale()=="ko" { Self::Korean } else { Self::English }
    }
}
''')
replace(ui / "localization.rs", 'const { Cell::new(Language::Korean) };', 'Cell::new(Language::default());')
replace(repo/"crates/engine/src/lib.rs", '        s.name = "제목 없음".to_owned();',
        '        if FOLIO_KO.load(std::sync::atomic::Ordering::Relaxed) {s.name = "제목 없음".to_owned();}')
with (repo/"crates/engine/src/lib.rs").open("a") as output:
    output.write('\n#[doc(hidden)] pub static FOLIO_KO:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);\n')
replace(repo/"apps/soundcraft-web/src/web.rs", 'soundcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,',
        'soundcraft_engine::FOLIO_KO.store(!folio_en,std::sync::atomic::Ordering::Relaxed);\n    soundcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,')

# The web UI has no "system" enum value. Remember an explicit selection only
# after a successful set, including choosing the already visible language.
replace(ui / "lib.rs", '    pub ui: UiState,',
        '    pub ui: UiState,\n    #[cfg(target_arch="wasm32")]\n    pub folio_explicit_language: bool,')
replace(ui / "app.rs", '            ui: UiState::default(),',
        '            ui: UiState::default(),\n            #[cfg(target_arch="wasm32")]\n            folio_explicit_language: false,')
replace(ui / "app/commands.rs", '        if let Some(r) = menus::run_ui_command(self, id, &params) {',
        '''        if let Some(r) = menus::run_ui_command(self, id, &params) {
            #[cfg(target_arch="wasm32")]
            if r.is_ok() && matches!(id, "ui.language" | "ui.set") && params.get("language").and_then(Value::as_str).is_some() {
                self.folio_explicit_language = true;
                soundcraft_engine::FOLIO_KO.store(self.ui.language == crate::localization::Language::Korean, std::sync::atomic::Ordering::Relaxed);
            }''')
web = repo / "apps/soundcraft-web/src/web.rs"
replace(web, 'struct WebShell {\n    app: SoundApp,',
        'struct WebShell {\n    app: SoundApp,\n    folio_ctx: egui::Context,')
replace(web, 'WebShell { app, inbox: Rc::default(), samples: Rc::default() }',
        'WebShell { app, folio_ctx: cc.egui_ctx.clone(), inbox: Rc::default(), samples: Rc::default() }')
replace(web, 'web_sys::window().and_then(|w| w.navigator().language()).and_then(|tag| Language::parse(&tag)).unwrap_or_default()',
        'Language::default()')
