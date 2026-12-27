# The menu toggle and document tabs belong to the outer WebAssembly frame.
replace(ui / "app/frame.rs", "        if !presenting {\n            chrome::doc_tabs(self, ui);",
        '        if !cfg!(target_arch = "wasm32") && !presenting {\n            chrome::doc_tabs(self, ui);')
for menu_path in ("menus/bar.rs", "chrome/app_bar.rs"):
    replace(ui / menu_path, "shared_menu_tree()\n            .iter()\n            .map(",
            'shared_menu_tree()\n            .iter()\n'
            '            .filter(|(menu, _)| !cfg!(target_arch = "wasm32") || *menu != "File")\n            .map(')
section(ui / "chrome/app_bar.rs", '                    app_mark(crate::channel::current()).show(ui);',
        '                    if !native_menu {', '')
replace(ui / "chrome/app_bar.rs", 'if !native_menu {',
        'let show_menus = if cfg!(target_arch = "wasm32") { crate::folio_menus(ui.ctx()) } else { !native_menu };\n'
        '                    if show_menus {')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# A browser download only hands the bytes to Folio. Keep the open document
# dirty when Save was chosen in a tab's close prompt. Normal Save and Quit
# retain their original continuations, including the IDML loss warning.
export = ui / "menus/export.rs"
replace(export, 'fn download_as(app: &mut DesignApp, format: designcraft_engine::SaveFormat) -> Result<Value, String> {',
        '''#[cfg(target_arch = "wasm32")]
pub(crate) fn folio_download_on_close(app: &mut DesignApp) -> Result<Value, String> {
    use super::run::LossyAnswer;
    let format = app.session.prefs.save_format;
    super::run::guard_idml_loss(app, format == designcraft_engine::SaveFormat::Idml, move |app, answer| {
        let chosen = match answer {
            LossyAnswer::SaveAnyway => format,
            LossyAnswer::SaveAsDesigncraft => designcraft_engine::SaveFormat::Designcraft,
            LossyAnswer::Cancel => return Ok(Value::Null),
        };
        download_copy(app, chosen)?;
        Ok(Value::Null)
    })
}

fn download_copy(app: &mut DesignApp, format: designcraft_engine::SaveFormat) -> Result<String, String> {''')
replace(export, '    // Marks the document saved; on the web the engine doesn\'t touch a file system. The question',
        '''    Ok(name)
}

fn download_as(app: &mut DesignApp, format: designcraft_engine::SaveFormat) -> Result<Value, String> {
    let name = download_copy(app, format)?;
    // Marks the document saved; on the web the engine doesn't touch a file system. The question''')
replace(ui / "menus.rs", "mod export;", '''mod export;
#[cfg(target_arch = "wasm32")]
pub(crate) use export::folio_download_on_close;''')
replace(ui / "dialogs.rs", "            crate::menus::save_then(app, close)",
        '''            #[cfg(target_arch = "wasm32")]
            if app.services.download.is_some() {
                return crate::menus::folio_download_on_close(app);
            }
            crate::menus::save_then(app, close)''')

# The window caption always belongs to the selected Folio tab.
section(ui / "chrome/app_bar.rs", '        let title = match app.session.active() {',
        '        let native_menu = app.native_menu;', '')
replace(ui / "chrome/app_bar.rs", 'TitleBar::new().title_when_native().show_titled(\n                ui,\n                title,', 'TitleBar::new().show_fitted(\n                ui,')

# Keep the engine preset key for selection. Visible labels omit dimensions
# already shown in the second row so they fit narrow tiles.
replace(ui / "chrome/start_screen.rs", "Tile::new(p.name, &face).id_salt(p.name)",
        "Tile::new(crate::i18n::tr(&app.ui.language, p.name), &face).id_salt(p.name)")
from frame.labels import catalog, translate_at
# The preference search index and its select show the same caption. Only
# the second item of the tuple is a label; the first is the saved format.
design_labels = catalog("design")
prefs = ui / "dialogs/preferences.rs"
for prefix in ('            ', '("designcraft", '):
    replace(prefs, prefix + '"DesignCraft (.designcraft)"', prefix + '"Page layout document (.designcraft)"')
design_labels["Page layout document (.designcraft)"] = "출판 편집 문서(.designcraft)"
for path, original, caption, korean in (
    ("chrome/start_screen.rs", "Welcome to DesignCraft", "Page layout editor", "출판 편집"),
    ("app/clipboard.rs", "The clipboard holds nothing DesignCraft can paste.",
     "There’s nothing on the clipboard to paste here.", "클립보드에 붙여넣을 수 있는 내용이 없습니다."),
    ("dialogs/simple_forms.rs", "Save as DesignCraft…", "Save as .designcraft…", ".designcraft로 저장…"),
    ("dialogs/simple_forms.rs", "Saved as DesignCraft, the document keeps everything.",
     "Save as .designcraft to keep all document features.", "모든 문서 기능을 유지하려면 .designcraft로 저장하세요."),
    ("presets_dialog.rs", "Built-in presets can't be exported: every copy of DesignCraft has them.",
     "Built-in presets are included with the editor and can’t be exported.",
     "편집기에 포함된 기본 사전 설정은 내보낼 수 없습니다."),
):
    replace(ui / path, '"' + original + '"', '"' + caption + '"')
    design_labels[caption] = korean
translate_at(replace, ui / "i18n.rs", "pub fn tr<'a>(lang: &str, s: &'a str) -> &'a str {",
             design_labels, "s", 'matches!(lang, "en"|""|"ko"|"ko-KR")')
# Keep the original command, contributor list and licence text.
translate_at(replace, ui / "i18n.rs", "pub fn tr<'a>(lang: &str, s: &'a str) -> &'a str {",
             {"About DesignCraft": "About the page layout editor"}, "s", 'matches!(lang, "en" | "")')
# Both the in-frame menus and Quick Apply use this visibility test. Leave
# the registry and the About page with its contributors and licences alone.
shown = "pub fn shown(app: &DesignApp, id: &str) -> bool {"
replace(ui / "menus/ui_commands.rs", shown, shown + """
    if cfg!(target_arch = "wasm32") && matches!(id,
        "links.editOriginal" | "links.reveal" | "links.findMissingDialog"
        | "window.panel.window" | "window.workspace.lock" | "help.checkForUpdates"
        | "help.discord" | "help.appPage" | "help.github" | "help.issues" | "help.website" | "help.app"
    ) { return false; }""")

# Browser dialog captions are not looked up through the in-canvas catalog.
web_design = repo / "apps/designcraft-web/src/web.rs"
for before, en, ko, count in (
    ("DesignCraft presets", "Page layout presets", "출판 편집 사전 설정", 1),
    ("DesignCraft, IDML or InDesign", "Page layout, IDML or InDesign", "출판 편집 문서, IDML 또는 InDesign", 1),
    ("DesignCraft couldn't start. Reload this page to try again.",
     "Could not start the page layout editor. Reopen it to try again.", "출판 편집기를 시작하지 못했습니다. 다시 열어 주세요.", 1),
    ("DesignCraft failed to start", "Could not start the page layout editor", "출판 편집기를 시작하지 못했습니다", 2),
    ("Reload this page to try again.", "Reopen the editor to try again.", "편집기를 다시 열어 주세요.", 1),
    ("Reload this page to try again. A browser with WebGPU or WebGL2 is required.",
     "Reopen the editor to try again. WebGPU or WebGL2 is required.",
     "편집기를 다시 열어 주세요. WebGPU 또는 WebGL2가 필요합니다.", 1),
):
    text = web_design.read_text()
    old = '"' + before + '"'
    if text.count(old) != count:
        raise ValueError("Review page layout browser caption: " + before)
    web_design.write_text(text.replace(old, 'if designcraft_ui_egui::folio_english() { "' + en + '" } else { "' + ko + '" }'))
# Paper names are IDs accepted by file.new and must not be translated there.
replace(ui / "chrome/start_screen.rs", "                            p.name,",
        "                            crate::i18n::tr(&app.ui.language, p.name),")
# Only the labels of standard font weights are localized. Preserve actual
# font families, named faces, variable font axes, and saved style identifiers.
picker=ui / "panels.rs"
anchor="pub fn style_shown(current: &str) -> String {"
replace(picker, anchor, """pub fn folio_face(face: &str) -> &str {
    if crate::folio_english() {return face;}
    match face {
        "Regular" => "보통", "Bold" => "굵게", "Italic" => "기울임",
        "Bold Italic" => "굵은 기울임", "Medium" => "중간 굵기",
        "Light" => "얇게", "Thin" => "가는 글씨", "SemiBold" | "Semi Bold" => "약간 굵게",
        "ExtraBold" | "Extra Bold" => "더 굵게", "Black" => "아주 굵게",
        "ExtraLight" | "Extra Light" => "더 얇게", _ => face,
    }
}

""" + anchor)
replace(picker, "        current.to_string()\n    }\n}", "        folio_face(current).to_string()\n    }\n}")
replace(ui / "framework_transform.rs", "styles.iter().map(|s| Entry::new(s.clone(), s.clone()))",
        "styles.iter().map(|s| Entry::new(s.clone(), crate::panels::folio_face(s).to_owned()))")

# Generate names only for new layers. Existing document names, including
# literal "Layer 1" and user-supplied names, must round-trip verbatim.
doc = repo / "crates/doc/src"
layout = repo / "crates/engine/src/cmd/layout"
replace(doc / "build.rs", 'name: "Layer 1".into(),',
        'name: if cfg!(target_arch="wasm32") && !crate::folio_english() { "레이어 1" } else { "Layer 1" }.into(),')
replace(layout / "registry.rs",
        'let name = name.clone().unwrap_or_else(|| format!("Layer {}", n + 1));',
        '''let name = name.clone().unwrap_or_else(|| {
                    let label=if cfg!(target_arch="wasm32") && !designcraft_doc::folio_english() { "레이어" } else { "Layer" };
                    let mut number=n+1;
                    loop {
                        let candidate=format!("{label} {number}");
                        if !d.layers.iter().any(|l| l.name==candidate) {break candidate;}
                        number+=1;
                    }
                });''')
replace(layout / "layers.rs", 'let base = format!("{name} copy");',
        'let base = if cfg!(target_arch="wasm32") && !designcraft_doc::folio_english(){format!("{name} 사본")}else{format!("{name} copy")};')
panel = ui / "panels/layers.rs"
# Only the fallback for a nameless item. The text and filename branches
# precede this fallback and may contain the same literal words.
replace(panel, '    it.default_label().to_string()',
        '''    if !cfg!(target_arch="wasm32") || crate::folio_english() {return it.default_label().to_string();}
    match it.default_label() {
        "<group>"=>"<그룹>", "<text frame>"=>"<텍스트 프레임>", "<image>"=>"<이미지>",
        "<rectangle>"=>"<사각형>", "<ellipse>"=>"<타원>", "<polygon>"=>"<다각형>",
        "<line>"=>"<선>", "<path>"=>"<패스>", other=>other,
    }.to_string()''')
signature = 'pub fn count_label(lang: &str, noun: &str, count: usize) -> String {'
replace(ui / "i18n.rs", signature, signature + '''
    if matches!(lang,"en"|""|"ko"|"ko-KR") && matches!(noun,"layer"|"layers") {
        return format!("레이어 {count}개");
    }''')

from frame.host_language import apply_captions
apply_captions(ui, "design")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework_transform.rs", '    let shell = ShellInfo::default().backend(backend).window(WindowInfo::new(WindowKind::Main).chrome(chrome));',
        '    let shell = ShellInfo::default().backend(backend).window(WindowInfo::new(WindowKind::Main).chrome(chrome));\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft_host::target::Os::of_egui(ctx.os()));')

from frame.host_language import install as bind_language
bind_language(repo, "design", replace)

for condition in ['matches!(lang,"en"|""|"ko"|"ko-KR")', 'matches!(lang, "en"|""|"ko"|"ko-KR")']:
    path=ui / "i18n.rs"
    assert path.read_text().count(condition) in (1,2)
    path.write_text(path.read_text().replace(condition, 'matches!(lang,"ko"|"ko-KR")'))
with (doc / "lib.rs").open("a") as out:
    out.write("""
#[doc(hidden)]
pub static FOLIO_ENGLISH:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
pub fn folio_english()->bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }
""")
with (ui / "lib.rs").open("a") as out:
    out.write("\n#[doc(hidden)] pub use designcraft_doc::FOLIO_ENGLISH as DOC_ENGLISH;\n")
replace(repo / "apps/designcraft-web/src/web.rs", "designcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,",
        "designcraft_ui_egui::DOC_ENGLISH.store(folio_en,std::sync::atomic::Ordering::Relaxed);\n    designcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,")

# UiState.language is a cache key for the host, menus, fonts and panels.
# Keep it resolved, while persisting just the user's original choice. The
# existing empty string explicitly means English in DesignCraft.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { designcraft_doc::folio_english() }')
replace(ui / "state.rs", '    pub language: String,',
        '''    #[cfg_attr(target_arch="wasm32", serde(skip))]
    pub language: String,
    #[cfg(target_arch="wasm32")]
    #[serde(rename="language")]
    pub folio_language_choice: String,''')
replace(ui / "state.rs", '            language: String::new(),',
        '''            language: String::new(),
            #[cfg(target_arch="wasm32")]
            folio_language_choice: "system".into(),''')
with (ui / "state.rs").open("a") as out:
    out.write("""
impl UiState {
    pub fn folio_ui_language(&self) -> &str {
        match self.language.as_str() { "" => "en", "ko-KR" => "ko", code => code }
    }
    pub(crate) fn folio_preference(&self) -> &str {
        #[cfg(target_arch="wasm32")]
        { &self.folio_language_choice }
        #[cfg(not(target_arch="wasm32"))]
        { &self.language }
    }
    pub fn folio_sync_language(&mut self) {
        #[cfg(target_arch="wasm32")]
        {
            let selected=match self.folio_preference() {
                "system"|"auto" => crate::folio_locale(),
                code => code,
            };
            self.language=match selected { "en" => "", "ko-KR" => "ko", code => code }.to_owned();
            crate::DOC_ENGLISH.store(self.language!="ko",std::sync::atomic::Ordering::Relaxed);
        }
    }
}
""")
replace(repo / "apps/designcraft-web/src/web.rs", '                    // The interface theme chosen in an earlier visit;',
        '''                    app.ui.folio_sync_language();
                    // The interface theme chosen in an earlier visit;''')
replace(ui / "i18n.rs", 'pub fn is_supported_language(code: &str) -> bool {',
        '''pub fn is_supported_language(code: &str) -> bool {
    if cfg!(target_arch="wasm32") && matches!(code,"system"|"auto"|"en"|"ko"|"ko-KR") {return true;}''')
replace(ui / "i18n.rs", '    picker_languages_with(shared_language_loaded("tr"))',
        '''    let mut choices=picker_languages_with(shared_language_loaded("tr"));
    if cfg!(target_arch="wasm32") {
        choices.insert(0,("system", if crate::folio_english() {"Follow Folio"} else {"Folio 언어 따르기"}));
        choices.insert(2,("ko","한국어"));
    }
    choices''')
replace(ui / "menus/run.rs", '            app.ui.language = v.to_string();',
        '''            #[cfg(target_arch="wasm32")]
            { app.ui.folio_language_choice = v.to_string(); app.ui.folio_sync_language(); }
            #[cfg(not(target_arch="wasm32"))]
            { app.ui.language = v.to_string(); }''')
replace(ui / "menus/run.rs", 'f["openedLanguage"] = json!(app.ui.language);',
        'f["openedLanguage"] = json!(app.ui.folio_preference());')
replace(ui / "dialogs.rs", '&& lang != app.ui.language', '&& lang != app.ui.folio_preference()')
replace(ui / "menus/state.rs", '"app.language" => app.ui.language == params.get("lang")',
        '"app.language" => app.ui.folio_preference() == params.get("lang")')
replace(ui / "dialogs/preferences.rs", 'let current = languages.iter().map(|(code, _)| *code).find(|code| *code == app.ui.language).unwrap_or("");',
        '''let selected=match app.ui.folio_preference() { "auto"=>"system", "en"=>"", "ko-KR"=>"ko", code=>code };
        let current = languages.iter().map(|(code, _)| *code).find(|code| *code == selected).unwrap_or("");''')

# The print preset key is also the command argument. Shorten only its painted
# caption, keeping the full localized name for focus and the dimensions in
# the tooltip. Recent files use a different tile and retain their own names.
start_screen = ui / "chrome/start_screen.rs"
print_tiles = "                    for p in designcraft_doc::build::PRESETS.iter().filter(|p| p.intent == designcraft_doc::Intent::Print) {"
section(start_screen, print_tiles, "                            asks.push(Ask::Preset(p.name));", print_tiles + r'''
                        let full = match (lang.as_str(), p.name) {
                            ("ko" | "ko-KR", "Japanese Double Postcard (148 × 200 mm)") => "일본 왕복 엽서",
                            _ => crate::i18n::tr(&lang, p.name),
                        };
                        let caption = match full {
                            "B6 (JIS 128 × 182 mm)" => "B6 (JIS)",
                            name if name.ends_with(" mm)") && name.contains('×') =>
                                name.split_once(" (").map_or(name, |(base, _)| base),
                            name => name,
                        };
                        let size = format!(
                            "{} × {}",
                            designcraft_geom::format_measure(p.width, p.units),
                            designcraft_geom::format_measure(p.height, p.units)
                        );
                        let tip = if caption == full { format!("{full}\n{size}") } else { full.to_owned() };
                        let face = |painter: &egui::Painter, cr: egui::Rect| {
                            let width = (cr.width() - 8.0).max(1.0);
                            let layout = |text: &str, font, ink, rows| {
                                let mut job = egui::text::LayoutJob::simple_singleline(text.to_owned(), font, ink);
                                job.halign = egui::Align::Center;
                                job.wrap = egui::text::TextWrapping::wrap_at_width(width);
                                job.wrap.max_rows = rows;
                                job.wrap.break_anywhere = rows == 1;
                                painter.layout_job(job)
                            };
                            let title = layout(caption, crate::theme::semibold(12.0), t.text_strong, 2);
                            let units = layout(&size, egui::FontId::proportional(10.0), t.text_dim, 1);
                            let units_y = cr.bottom() - 4.0 - units.size().y;
                            let title_y = units_y - 2.0 - title.size().y;
                            let edge = width.min(title_y - cr.top() - 8.0).clamp(0.0, 80.0);
                            let k = edge / p.width.max(p.height) as f32;
                            let center = cr.center().x;
                            let page = egui::Rect::from_center_size(
                                egui::pos2(center, (cr.top() + title_y) * 0.5),
                                egui::vec2(p.width as f32 * k, p.height as f32 * k),
                            );
                            painter.rect_filled(page, 0.0, egui::Color32::from_gray(245));
                            painter.galley(egui::pos2(center, title_y), title, t.text_strong);
                            painter.galley(egui::pos2(center, units_y), units, t.text_dim);
                        };
                        if clicked(&Tile::new(full.to_owned(), &face).id_salt(p.name).tooltip(tip).show(ui)) {
''')

# Use bundled fallback faces in new web layouts. Apply saved preferences
# afterwards, and leave the document/IDML constructors and readers alone.
def _folio_design_glyphs():
    engine = repo / "crates/engine/src"
    replace(engine / "lib.rs", "        self.default_units.apply(settings, preset);",
            '''        self.default_units.apply(settings, preset);
        #[cfg(target_arch = "wasm32")]
        { settings.glyph_fallback = true; }''')

    # prefs.set stores only differences from the factory value. An explicit
    # false must survive; null still restores the new-document default.
    replace(engine / "cmd/prefs.rs", "    let factory = DocSettings::default();",
            '''    let factory = DocSettings::default();
    #[cfg(target_arch = "wasm32")]
    let factory = DocSettings { glyph_fallback: true, ..factory };''')

    # Reset Section must show the same values as a new blank document.
    replace(ui / "menus/run.rs", '''    let du = designcraft_engine::Prefs::default().default_units;
    let mut settings = designcraft_doc::DocSettings { horizontal_units: du.horizontal_units, ..designcraft_doc::DocSettings::default() };
    du.apply(&mut settings, false);''',
            '''    let prefs = designcraft_engine::Prefs::default();
    let mut settings = designcraft_doc::DocSettings { horizontal_units: prefs.default_units.horizontal_units, ..designcraft_doc::DocSettings::default() };
    prefs.apply_new_document(&mut settings, false);''')


_folio_design_glyphs()

# Preserve button order, role, captions and IDs.
replace(ui / "dialogs/framework.rs", '''    for (label, _) in form.extra.iter().chain(form.actions) {
        buttons.push(FooterButton::new(tr(label), DialogRole::Other).enabled(enabled).stays_open(true));
    }''', '''    for &(label, field) in form.extra.iter().chain(form.actions) {
        let button = FooterButton::new(tr(label), DialogRole::Other).enabled(enabled).stays_open(true);
        // CMD maps to Ctrl off macOS. Bind only the Mac web document question.
        // The footer owns the chord while it is the top modal and feeds the
        // existing, UID-checked confirmation just as a button click would.
        let button = if cfg!(target_arch = "wasm32")
            && dialog_id == "closeDocument"
            && field == "discard"
            && !d.b("quitting") && !d.b("book")
            && d.fields.get("uid").and_then(serde_json::Value::as_u64).is_some()
            && ctx.os() == egui::os::OperatingSystem::Mac
        {
            use craft_keymap::{Chord, Key, Mods};
            button.chord(Chord::new(Mods::CMD, Key::D))
        } else {
            button
        };
        buttons.push(button);
    }''')


# Keep locale identity, ordering and storage unchanged. A missing font for
# one language name must not prevent opening Preferences in another.
pref_heading = '/// General: Interface Language (each language by its own name), then When Scaling, Transform and Page Numbering.'
replace(prefs, pref_heading, """// A select measures every option even when closed. Preserve the language
// code and native spelling, falling back only if this font cannot draw it.
fn folio_language_name(
    lang: &str, code: &'static str, name: &'static str, mut draws: impl FnMut(&str) -> bool,
) -> &'static str {
    if draws(name) {
        return name;
    }
    let english = match code {
        "ar" => "Arabic",
        "he" => "Hebrew",
        "ja" => "Japanese",
        "zh" => "Simplified Chinese",
        "ka" => "Georgian",
        "ru" => "Russian",
        "uk" => "Ukrainian",
        "ko" => "Korean",
        "fr" => "French",
        "pt-br" => "Portuguese (Brazil)",
        "es" => "Spanish",
        "cs" => "Czech",
        "tr" => "Turkish",
        "system" => "Follow Folio",
        _ => code,
    };
    let localized = crate::i18n::tr(lang, english);
    if draws(localized) { localized } else { english }
}

#[cfg(test)]
#[test]
fn folio_language_names_preserve_supported_scripts_and_fall_back_by_label() {
    for (code, name, latin, korean) in [("he", "עברית", "Hebrew", "히브리어"), ("ar", "العربية", "Arabic", "아랍어")] {
        assert_eq!(folio_language_name("ko", code, name, |_| true), name);
        assert_eq!(folio_language_name("ko", code, name, |s| s != name), korean);
        assert_eq!(folio_language_name("ko", code, name, str::is_ascii), latin);
        assert_eq!(folio_language_name("", code, name, str::is_ascii), latin);
    }
}

""" + pref_heading)
replace(prefs, """        let entries: Vec<Entry<&'static str>> = languages.iter().map(|(code, name)| Entry::new(*code, (*name).to_owned())).collect();""",
        """        let entries: Vec<Entry<&'static str>> = ui.fonts_mut(|fonts| {
            let font = egui::FontId::proportional(13.0);
            languages.iter().map(|&(code, name)| {
                let label = folio_language_name(&lang, code, name, |s| fonts.has_glyphs(&font, s));
                Entry::new(code, label.to_owned())
            }).collect()
        });""")
