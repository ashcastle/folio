path = ui / "menus/menubar.rs"
replace(path, '    let bar = menu_bar(app);\n    let mac = ui.ctx().os()',
        '    let mut bar = menu_bar(app);\n    if cfg!(target_arch = "wasm32") { bar.retain(|(title, _)| title != "File"); }\n    let mac = ui.ctx().os()')
replace(path, '    MENUS\n        .iter()\n        .map(|m| {', '    MENUS\n        .iter()\n        .filter(|m| !cfg!(target_arch = "wasm32") || **m != "File")\n        .map(|m| {')

replace(ui / "menus/menubar.rs", 'pub fn show_in_window(app: &mut LightcraftApp, ui: &mut egui::Ui, max_width: f32) -> f32 {',
        'pub fn show_in_window(app: &mut LightcraftApp, ui: &mut egui::Ui, max_width: f32) -> f32 {\n    if cfg!(target_arch = "wasm32") && !crate::folio_menus(ui.ctx()) { return 0.0; }\n')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# The empty library and its buttons already use tr() at draw time. Keep the
# English source text so a live language change also updates an empty editor.
replace(ui / "panels/right.rs", '"No photos yet", "Import photos to get started"',
        '"No photo selected", "Import photos to get started"')

import json
from frame.labels import catalog, translate_at
labels = catalog("light")
# Resolve the command and dialog title before the English fallback.
for locale, title in [("En", "About the RAW developer"), ("Ko", "사진 현상 정보")]:
    translate_at(replace, ui / "i18n.rs", "fn tr_in(language: Locale, source: &str) -> &str {",
                 {"About LightCraft": title}, "source", f"language == Locale::{locale}")
# Web frames have no external editor or launcher. Keep the native settings,
# command IDs and saved keymap intact; hide only these controls on the web.
def desktop_section(path, start, end):
    source = path.read_text()
    left = source.index(start)
    block = source[left:source.index(end, left)]
    replace(path, block, '    #[cfg(not(target_arch = "wasm32"))]\n    {\n'
            + ''.join('    ' + line for line in block.splitlines(keepends=True)) + '    }\n')

desktop_section(ui / "dialogs/settings/general.rs", '    heading(ui, t, "External Editing");',
                '    #[cfg(not(target_arch = "wasm32"))]\n    lens_profiles(app, ui, t);')
desktop_section(ui / "panels/grid.rs", '    let can_edit_in = crate::menus::ui_enabled(app, "photo.editInPhotoCraft");',
                '    let can_search = lightcraft_engine::cmd::similar::no_search_running')
with (ui / "menus.rs").open("a") as out:
    out.write("""
pub(crate) fn folio_action_visible(id: &str) -> bool {
    !cfg!(target_arch = "wasm32") || !matches!(id,
        "photo.editInPhotoCraft" | "photo.editInExternal" | "photo.openOriginalInExternal"
        | "app.discord" | "app.website" | "app.github" | "app.artcraft" | "app.help" | "app.feedback"
        | "app.openLogFolder" | "app.checkForUpdates")
}
""")
replace(ui / "menus/menubar.rs", "fn host_supports(app: &LightcraftApp, id: &str) -> bool {",
        "fn host_supports(app: &LightcraftApp, id: &str) -> bool {\n    if !crate::menus::folio_action_visible(id) { return false; }")
replace(ui / "dialogs/keymap.rs", " = shortcuts::bindable()\n        .iter()",
        " = shortcuts::bindable()\n        .iter()\n        .filter(|b| crate::menus::folio_action_visible(b.id))")
replace(ui / "shortcuts.rs", "        for b in bindable() {",
        "        for b in bindable() {\n            if !crate::menus::folio_action_visible(b.id) { continue; }")
replace(ui / "panels/topbar.rs", '        ("discord", Icon::Chat, "Join the ArtCraft community on Discord", "app.discord"),',
        '        #[cfg(not(target_arch = "wasm32"))]\n        ("discord", Icon::Chat, "Join the ArtCraft community on Discord", "app.discord"),')

# Only change what the None choice displays. User preset names and IDs are
# supplied separately, and never go through this rewrite.
imports = ui / "dialogs/settings/import.rs"
for prefix in ('crate::i18n::tr(', 'd.raw_preset.as_deref(), '):
    replace(imports, prefix + '"LightCraft Default"', prefix + '"Built-in default"')
labels["Built-in default"] = "기본 설정"
replace(imports, '"In-memory session: these settings last until LightCraft quits."',
        '"These settings are kept only for this session."')
labels["These settings are kept only for this session."] = "이 설정은 현재 작업을 마칠 때까지만 유지됩니다."

# Known display-only strings, with their existing reviewed Korean versions.
for relative, fragment, caption in (
    ("dialogs/settings/performance.rs", "LightCraft builds previews", "the editor builds previews"),
    ("dialogs/settings/map.rs", "LightCraft's name and version", "the map client’s name and version"),
    ("dialogs/settings/map.rs", "LightCraft's settings folder", "the editor’s settings folder"),
    ("panels/detail/info.rs", "until LightCraft has rendered the raw", "until the raw image has been rendered"),
    ("dialogs/merge.rs", "LightCraft could not align these photos with the included set,",
     "These photos could not be aligned with the others,"),
    ("dialogs/merge.rs", "LightCraft could not align these photos with the included set.",
     "These photos could not be aligned with the others."),
    ("panels/notices.rs", "LightCraft renders on the CPU", "the editor renders on the CPU"),
):
    original, = [key for key in labels if fragment in key]
    display = original.replace(fragment, caption)
    replace(ui / relative, '"' + original + '"', '"' + display + '"')
    labels[display] = labels[original]
# Preserve the distinction between literal template tags and Rust format strings.
# English plural suffixes are string arguments. {:.0} consumes them without adding "s".
import re
library = json.loads((Path(__file__).with_name("ko") / "light-library.json").read_text(encoding="utf-8"))
def fields(text):
    return sorted(re.findall(r"\{[^{}]*}", re.sub(r"\{(plural|s)?:\.0}", r"{\1}", text)))
for group in library.values():
    for src, ko in group.items():
        if not src or not ko or fields(src) != fields(ko):
            raise ValueError(f"Changed placeholders in photo library label {src!r}")
replace(ui / "panels/detail/filmstrip.rs", 'egui::RichText::new(why).font(Tokens::role(ui, TypeRole::Body))',
        'egui::RichText::new(crate::i18n::tr(why)).font(Tokens::role(ui, TypeRole::Body))')
# Work from complete reviewed strings. Only replace display literals in
# these views, never a preset's saved name, a model ID or a wire message.
known = {**labels, **library["labels"], **library["formats"]}
for relative, prefix, old, new, count in (
    ("dialogs.rs", "Welcome to LightCraft", "Welcome to LightCraft", "Photo editing tour", 1),
    ("dialogs.rs", "This is a Lightroom catalog", "a LightCraft library", "a photo library", 1),
    ("widgets.rs", "LightCraft can't decode this raw", "LightCraft", "The editor", 1),
    ("widgets.rs", "Nikon High Efficiency NEF", "LightCraft does not", "This editor does not", 1),
    ("app.rs", "{n} change{} saved in memory", "LightCraft will retry", "the editor will retry", 1),
    ("app/frame.rs", "The XMP sidecars of {n} photos", "LightCraft keeps trying", "The editor will keep trying", 1),
    ("panels/library_problem.rs", "LightCraft couldn't find where", "LightCraft", "The editor", 2),
    ("panels/library_problem.rs", "LightCraft couldn't open the library", "LightCraft", "The editor", 2),
    ("panels/library_problem.rs", "There is no LightCraft library", "LightCraft library", "photo library", 2),
    ("dialogs/lightroom_destination.rs", "LightCraft opens the new library", "LightCraft", "The editor", 1),
    ("menus/run.rs", "LightCraft Preset", "LightCraft Preset", "Photo preset", 1),
    ("menus/run.rs", "LightCraft Effect Presets", "LightCraft Effect Presets", "Photo effect presets", 1),
):
    path = ui / relative
    text = path.read_text()
    found = 0
    for original, ko in known.items():
        if not original.startswith(prefix) or old not in original:
            continue
        if relative == "menus/run.rs" and original != prefix:
            continue  # The suggested .lcpreset file name is not a picker label.
        literal = json.dumps(original, ensure_ascii=False)
        if literal not in text:
            continue
        caption = original.replace(old, new)
        found += text.count(literal)
        text = text.replace(literal, json.dumps(caption, ensure_ascii=False))
        labels[caption] = ko
    if found != count:
        raise ValueError("Review photo editor caption in " + relative + ": " + prefix)
    path.write_text(text)

replace(ui / "panels/second.rs", 'crate::i18n::tr("LightCraft — Second Window")',
        'crate::i18n::tr("Photo preview window")')
labels["Photo preview window"] = "사진 미리 보기 창"

for relative in ("dialogs/faces.rs", "panels/denoise.rs"):
    for prefix, expected in (("Downloads from {host}. LightCraft then verifies", 2),
                             ("LightCraft does not know this model", 1),
                             ("Nothing is fetched until you accept.", 1),
                             ("The model is kept on this computer only.", 1)):
        path = ui / relative
        originals = [s for s in known if s.startswith(prefix) and "LightCraft" in s
                     and '"' + s + '"' in path.read_text()]
        if len(originals) != expected:
            raise ValueError("Review model settings in " + relative + ": " + prefix)
        for original in originals:
            caption = original.replace("LightCraft", "The editor").replace("; The editor", ". The editor")
            replace(path, '"' + original + '"', '"' + caption + '"')
            labels[caption] = known[original]

for relative, original, caption, ko in (
    ("panels/aidefringe.rs", "This build of LightCraft can't run AI models.",
     "AI models are unavailable in this editor.", "이 편집기에서는 AI 모델을 실행할 수 없습니다."),
    ("panels/notices.rs", "LightCraft closed unexpectedly",
     "The photo editor closed unexpectedly", "사진 편집기가 예기치 않게 종료되었습니다"),
):
    replace(ui / relative, '"' + original + '"', '"' + caption + '"')
    labels[caption] = ko

# Keep the reason provided by the model, using our own text only as the
# fallback. The optional metadata file still has the same name and purpose.
replace(ui / "dialogs/faces.rs", 'unwrap_or("It is not a face recognition model LightCraft understands")',
        'unwrap_or_else(|| crate::i18n::tr("This face recognition model is not supported"))')
labels["This face recognition model is not supported"] = "지원하지 않는 얼굴 인식 모델입니다"
replace(ui / "panels/denoise.rs", '"It is not a denoise model LightCraft understands"',
        '"This noise reduction model is not supported"')
labels["This noise reduction model is not supported"] = "지원하지 않는 노이즈 감소 모델입니다"
defringe = "Install an ONNX defringe model to get started. A defringe-model.json file beside it supplies its name and licence. Without that file, the model uses its file name."
replace(ui / "panels/aidefringe.rs",
        '"No defringe model is installed. LightCraft doesn\'t come with one: install any ONNX defringe model. A defringe-model.json beside it gives its name and licence; without one, LightCraft names it after its file."',
        '"' + defringe + '"')
labels[defringe] = "색수차 제거용 ONNX 모델을 설치하세요. 같은 폴더에 defringe-model.json 파일이 있으면 모델 이름과 라이선스를 읽습니다. 파일이 없으면 모델의 파일 이름을 사용합니다."

# Preserve the count, cause and data-loss warning in both the toast and
# the toolbar tooltip. The two unnamed fields carry English inflections.
unsaved = "{n} change{} saved in memory but not written to disk: {e}\\nThe editor retries automatically. Closing now would lose {}."
replace(ui / "panels/topbar.rs",
        "{n} change{} saved in memory but not written to disk: {e}\\nLightCraft retries automatically; quitting now would lose {}.",
        unsaved)
labels[unsaved.replace("\\n", "\n")] = "변경 사항 {n}건이 메모리에만 남아 있습니다.{:.0} 저장 오류: {e}\n자동으로 다시 시도합니다. 지금 닫으면 변경 사항이 사라집니다.{:.0}"
for formatted in (False, True):
    path = ui.parent / "locales" / ("ko-formats.json" if formatted else "ko.json")
    entries = {} if formatted else json.loads(path.read_text())
    entries.update({k: v for k, v in labels.items() if ("{" in k) == formatted})
    entries.update(library["formats" if formatted else "labels"])
    if not formatted:
        entries.update({
            "Your library is empty": "사진 현상",
            "Photos you import show up here. Nothing is copied or moved unless you choose to.": "보정할 사진을 가져오세요. 원본 파일은 그대로 유지됩니다.",
            "or drop photos into this window": "이 창에 사진을 끌어다 놓을 수도 있습니다.",
            "No photo selected": "선택한 사진 없음",
            "Import photos to get started": "사진을 가져오면 보정 도구가 표시됩니다.",
            "No photos yet": "사진 없음",
            "Import Photos…": "사진 가져오기…",
            "Paste AI masks in their original positions": "AI 마스크를 원본 사진과 같은 위치에 붙여넣기",
        })
    path.write_text(json.dumps(entries, ensure_ascii=False))

from frame.host_language import apply_captions
apply_captions(ui, "light")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/app.rs", '    if !native_menu {\n        // macOS can provide',
        '    #[cfg(target_arch = "wasm32")]\n    { shell.os = craft::host::target::Os::of_egui(ctx.os()); }\n    if !native_menu {\n        // macOS can provide')

# Without a segmentation backend, reusing a subject from another photo is
# intentional only if the user chooses the original mask coordinates.
paste = repo / "crates/engine/src/segment/paste.rs"
replace(paste, 'impl Session {\n    /// Paste `partial` onto `ids`.', '''impl Session {
    fn has_ai_mask_shapes(partial: &Value) -> bool {
        partial.get("masks").is_some() && DevelopSettings::default().merged(partial).is_ok_and(|copied|
            copied.masks.iter().flat_map(|mask| &mask.components).any(|component|
                matches!(&component.shape, MaskShape::Object { .. } | MaskShape::Prompt { .. })))
    }

    pub fn needs_mask_placement_choice(&self) -> bool {
        !super::Segmenter::AVAILABLE && self.clipboard.as_ref().is_some_and(Self::has_ai_mask_shapes)
    }

    pub(crate) fn check_mask_placement(&self, params: &Value, partial: &Value) -> Result<()> {
        if !super::Segmenter::AVAILABLE
            && params.get("useOriginalMaskPosition").and_then(Value::as_bool) == Some(false)
            && Self::has_ai_mask_shapes(partial)
        {
            return Err(crate::EngineError::Other(
                "SAM 3 모델이 없어 AI 마스크를 새 사진에 맞출 수 없습니다. ‘선택한 설정 붙여넣기’에서 마스크를 빼거나 원본 위치 사용을 선택하세요.".into(),
            ));
        }
        Ok(())
    }

    /// Paste `partial` onto `ids`.''')
commands = repo / "crates/engine/src/cmd/develop.rs"
for stmt, var in [('let mut out = s.paste_settings(&ids, Some(&prev_profile), partial, "Paste from Previous")?;', "partial"),
                  ('s.paste_settings(&ids, None, clip, "Paste Settings")', "clip")]:
    replace(commands, '                ' + stmt,
            '                if !ids.is_empty() { s.check_mask_placement(p, &' + var + ')?; }\n                ' + stmt)
replace(ui / "app.rs", '        let r = self.session.execute(id, &params).map_err(CommandError::from);', '''        let mut params = params;
        if matches!(id, "develop.paste" | "develop.pastePrevious") {
            if params.is_null() { params = serde_json::json!({}); }
            if let Some(fields) = params.as_object_mut() {
                fields.entry("useOriginalMaskPosition").or_insert(Value::Bool(false));
            }
        }
        let r = self.session.execute(id, &params).map_err(CommandError::from);''')
replace(ui / "state.rs", '    pub dialog: Option<Dialog>,',
        '    pub dialog: Option<Dialog>,\n    #[serde(skip)]\n    pub original_mask_position: Option<bool>,')
replace(ui / "state.rs", '            dialog: None,\n            print:', '            dialog: None,\n            original_mask_position: None,\n            print:')
replace(ui / "menus/run.rs", '            app.ui.dialog = Some(Dialog::PasteSettings { groups });',
        '            app.ui.original_mask_position = app.session.needs_mask_placement_choice().then_some(false);\n            app.ui.dialog = Some(Dialog::PasteSettings { groups });')
replace(ui / "dialogs.rs", '    group_checklist(ui, "pasteGroup", groups);', '''    group_checklist(ui, "pasteGroup", groups);
    if let Some(keep) = &mut app.ui.original_mask_position {
        let selected = groups.iter().any(|group| group == "masks");
        ui.add_enabled_ui(selected, |ui| {
            dialog_check(ui, "pasteOriginalMaskPosition", "Paste AI masks in their original positions", keep);
        });
    }''')
replace(ui / "dialogs/confirm.rs", '        Dialog::PasteSettings { groups } => app.run("develop.paste", json!({"groups": groups})),',
        '''        Dialog::PasteSettings { groups } => app.run("develop.paste", json!({
            "groups": groups, "useOriginalMaskPosition": app.ui.original_mask_position == Some(true)
        })),''')


# Exercise the visible opt-in, its one-operation lifetime, and undo.
test = ui / "tests/paste_feedback.rs"
with test.open("a") as stream:
    stream.write(r"""
#[test]
fn folio_mask_position_choice_is_local_to_one_paste() {
    let mut f = Fixture::new();
    open_dialog(&mut f.h);
    assert_eq!(f.h.app.ui.original_mask_position, Some(false));
    request(&mut f.h, "ui.clickWidget", json!({"id":"pasteOriginalMaskPosition"}));
    assert_eq!(f.h.app.ui.original_mask_position, Some(true));
    request(&mut f.h, "ui.clickWidget", json!({"id":"button:dialogOk"}));
    assert!(f.h.app.ui.dialog.is_none());
    for id in f.ids {
        let d = f.h.app.session.develop_of(id).unwrap();
        assert_eq!(d.light.exposure, 0.7);
        assert!(matches!(&d.masks[0].components[0].shape, MaskShape::Prompt {seg:Some(_),..}));
    }
    assert_eq!(f.h.app.session.commits(), f.commits + 1);
    f.h.app.session.undo_step().unwrap();
    for (i, id) in f.ids.into_iter().enumerate() {
        assert_eq!(f.h.app.session.develop_of(id).unwrap(), f.before[i]);
    }
    open_dialog(&mut f.h);
    assert_eq!(f.h.app.ui.original_mask_position, Some(false));
}
""")


from frame.host_language import install as bind_language
bind_language(repo, "light", replace)
replace(ui / "i18n.rs", '        .unwrap_or(Locale::Ko)',
        """        .or_else(|| {
            if cfg!(target_arch = "wasm32") {
                Some(if crate::folio_locale() == "en" { Locale::En } else { Locale::Ko })
            } else {
                DEFAULT_LANGUAGE.with(std::cell::Cell::get)
            }
        })
        .unwrap_or(Locale::En)""")
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::language() != i18n::Locale::Ko }')

# Web export and slideshow/print text use ab_glyph separately from egui.
# Borrow the same face as the UI, behind the engine's existing faces.
def _folio_light_hangul():
    text = repo / "crates/engine/src/text.rs"
    replace(text, "pub const MAX_CHARS: usize = 4000;", '''pub const MAX_CHARS: usize = 4000;

#[cfg(target_arch = "wasm32")]
pub static FOLIO_FACE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();''')
    replace(ui / "app.rs",
            "            self.chinese_font = Some(std::sync::Arc::new(egui::FontData::from_owned(bytes)));",
            '''            #[cfg(target_arch = "wasm32")]
            let data = egui::FontData::from_static(lightcraft_engine::text::FOLIO_FACE.get_or_init(|| bytes).as_slice());
            #[cfg(not(target_arch = "wasm32"))]
            let data = egui::FontData::from_owned(bytes);
            self.chinese_font = Some(std::sync::Arc::new(data));''')
    replace(text, "        let (bytes, fonts): (Vec<_>, Vec<_>) = faces_with_data(craft).unzip();",
            '''        let faces = faces_with_data(craft);
        #[cfg(target_arch = "wasm32")]
        let faces = faces.chain(FOLIO_FACE.get()
            .filter(|_| text.chars().any(|c| matches!(c as u32, 0x1100..=0x11FF | 0x3130..=0x318F |
                0xA960..=0xA97F | 0xAC00..=0xD7A3 | 0xD7B0..=0xD7FF | 0xFFA0..=0xFFDC)))
            .map(Vec::as_slice)
            .and_then(|bytes| Some((bytes, FontRef::try_from_slice(bytes).ok()?))));
        let (bytes, fonts): (Vec<_>, Vec<_>) = faces.unzip();''')


_folio_light_hangul()
