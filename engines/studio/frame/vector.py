replace(ui / "chrome.rs", "const SHOWN: [Trailing; 4] = [Trailing::Discord, Trailing::Search,",
        "const SHOWN: [Trailing; 3] = [Trailing::Search,")
section(ui / "chrome.rs", "    if !matches!(WindowHost::of(ui.ctx()).frame(), Frame::Native) {",
        "    // With the macOS menu bar", "")
section(ui / "app.rs", "            .tabs(|ui, _cx| {", "            .show(ui, |ui, _cx| {", "")
replace(ui / "menus/model.rs", "    let laid = layout(&app.menus.bar, target, &options).bar;",
        """    let mut laid = layout(&app.menus.bar, target, &options).bar;
    laid.menus.retain(|m| m.role != MenuRole::File);""")
# Switch the same view the document was showing before its tab lost focus.
with (ui / "doc_windows.rs").open("a") as out:
    out.write("""
pub fn folio_activate(app:&mut VectorcraftApp, i:usize) {
    let n=views::shown(app,i);
    show_window(app,(i,n));
}
""")
replace(ui / "lib.rs", "pub mod chrome;", "pub mod chrome;\npub use doc_windows::folio_activate;")

# Use the engine's guard for SVG Source drafts, including drafts on hidden tabs.
unsaved = ui / "unsaved.rs"
replace(unsaved, "pub(crate) fn has_unsaved_changes(", "pub fn has_unsaved_changes(")

# Remember which prompt originated in Folio's tab strip. The editor's own Close,
# Close All and Quit keep their existing selection and save behavior.
replace(unsaved, "    front: Option<u64>,\n    then: Then,",
        "    front: Option<u64>,\n    folio_target: Option<u64>,\n    then: Then,")
replace(unsaved, "Closing { guard, front, then, saving: None }",
        "Closing { guard, front, folio_target: None, then, saving: None }")
replace(unsaved, "Closing { guard, front: None, then: Then::Close, saving: Some(uid) }",
        "Closing { guard, front: None, folio_target: None, then: Then::Close, saving: Some(uid) }")
with unsaved.open("a") as out:
    out.write("""
pub fn folio_close_pending(app: &VectorcraftApp) -> bool {
    app.closing.as_ref().is_some_and(|c| c.folio_target.is_some())
}
pub(crate) fn folio_close_download(app: &VectorcraftApp, uid: u64) -> bool {
    cfg!(target_arch = "wasm32") && app.services.download.is_some()
        && app.closing.as_ref().is_some_and(|c| c.folio_target == Some(uid) && c.saving == Some(uid))
}
pub fn folio_close(app: &mut VectorcraftApp, i: usize) -> Result<Value, String> {
    let target = app.session.documents().get(i).map(|d| d.uid);
    let result = close(app, i)?;
    if result.get("pending").and_then(Value::as_str) == Some(KIND)
        && let Some(closing) = app.closing.as_mut()
    {
        closing.folio_target = target;
    }
    Ok(result)
}
""")
replace(unsaved, "            GuardStep::Cancelled => return,", """            GuardStep::Cancelled => {
                // Do not override a later switch or reuse a closed document's index.
                if let Some(target) = closing.folio_target
                    && app.session.active().is_some_and(|d| d.uid == target)
                    && let Some(i) = closing.front.and_then(|uid| position(app, uid))
                {
                    crate::folio_activate(app, i);
                }
                return;
            }""")

# Keep the same guard installed during synchronous writes and delayed Save As
# prompts. Finish through cancellation once the editor's dialogs have settled.
save_step = '            GuardStep::Save(uid) => match position(app, uid) {'
replace(unsaved, save_step, '''            #[cfg(target_arch = "wasm32")]
            GuardStep::Save(uid) if closing.folio_target == Some(uid) && app.services.download.is_some() => {
                let Some(i) = position(app, uid) else { return };
                app.session.set_active(i);
                closing.saving = Some(uid);
                app.closing = Some(closing);
                if let Err(error) = io::save(app, SaveMode::Save, &json!({}), false) {
                    app.status(error);
                }
                return;
            }
''' + save_step)
replace(unsaved, '    if unsaved.is_some() && (app.file_dialog_open() || asking || app.background.busy_with(uid) || io::save::checking(app, uid)) {',
        '''    let folio_download = folio_close_download(app, uid);
    if (unsaved.is_some() || (folio_download && doc.is_some()))
        && (app.file_dialog_open() || asking || app.background.busy_with(uid) || io::save::checking(app, uid)) {''')
failure = '    let failure = unsaved.map(|d| unsaved_close_status(app, d));'
replace(unsaved, failure, '''    if folio_download {
        if let Some(closing) = app.closing.take() {
            advance(app, closing, GuardStep::Cancelled);
        }
        return;
    }
''' + failure)

# A download has not yet been written by Folio. Preserve the previous file,
# recovery state, and any omitted SVG draft until a write can be confirmed.
complete = '        done.complete(&mut app.session, uid);'
replace(ui / "io/save.rs", complete, '''        if crate::unsaved::folio_close_download(app, uid) {
            if let Some(note) = draft_note {
                prepend_save_note(&mut r, note);
                app.status(note);
            }
            return Ok(r);
        }
''' + complete)

replace(ui / "app.rs", '.title_bar_if(true, |app| chrome::title_version(app, &ctx), chrome::app_bar)',
        '.title_bar_if(crate::folio_menus(ui.ctx()), |app| chrome::title_version(app, &ctx), chrome::app_bar)')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

home = ui / "canvas/home.rs"
section(home, '    let mut links = vec![];', '    let mut pressed = None;', '    let links: [StartLink; 0] = [];\n')
replace(home,'tl!("Welcome to VectorCraft")','tl!("Vector drawing")')
replace(home,'tl!("Vector illustration — fast, open, scriptable.")','tl!("Choose a size or open an existing drawing.")')
replace(ui / "screen_color.rs", 'ScreenColorPicker::new(&mut app.screen_pick, "VectorCraft")','ScreenColorPicker::new(&mut app.screen_pick, crate::i18n::t("Vector drawing"))')

from frame.labels import augment_tsv, catalog, translate_at
# Contextual file filters and diagnostics use catalog lookups directly.
# Keep the context, source strings and keys used by the parser untouched.
labels = catalog("vector")
labels.update({"Vector drawing":"벡터 드로잉", "Choose a size or open an existing drawing.":"작업 크기를 선택하거나 기존 그림을 여세요.",
               "Open a document to see its properties.":"그림을 열면 속성이 표시됩니다."})
catalog_path = ui / "i18n/ko.tsv"
rows = catalog_path.read_text(encoding="utf-8").splitlines()
for i, line in enumerate(rows):
    fields = line.split("\t")
    if len(fields) == 3 and fields[0] in ("@msg", "file-filter") and fields[1] in labels:
        rows[i] = "\t".join([*fields[:2], labels[fields[1]]])
catalog_path.write_text("\n".join(rows) + "\n", encoding="utf-8")
translate_at(replace, ui / "i18n.rs", "pub fn tr(lang: Lang, s: &str) -> &str {",
             labels, "s", 'lang.code() == "ko"')
# The first argument is a stable command key. Only the second is the card label.
replace(home, 'Template::new(s.name.clone(), s.name.clone(), s.size_label())',
        'Template::new(s.name.clone(), crate::i18n::t(&s.name).to_owned(), s.size_label())')
learn = ui / "panels/learn.rs"
for path, keys in [(home, ["Text::new(skill.title)", "Link::new(t.title)"]),
                   (learn, ["ListRow::new(skill.title)", "Text::new(skill.title)",
                            "List::new(skill.title)", "ListRow::new(tutorial.title)",
                            "Text::new(tutorial.title)", "Text::new(next.title)"])]:
    for key in keys:
        localized = key.replace("(", "(tl!(") + ")"
        if localized not in path.read_text():
            replace(path, key, key.replace("(", "(crate::i18n::t(") + ")")
marker = '    for (i, step) in tutorial.steps.iter().enumerate() {'
replace(learn, marker, marker + """
        let step = &catalog::Step { text:crate::i18n::t(step.text), tool:step.tool, command:step.command };""")
# Localize freshly generated artboard names only. Loaded and user-supplied names are data.
with (repo / "crates/doc/src/lib.rs").open("a") as out:
    out.write("""
#[doc(hidden)]
pub static FOLIO_KOREAN:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
pub fn folio_artboard(number:impl std::fmt::Display)->String {
    let title = if FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed) { "아트보드" } else { "Artboard" };
    format!("{title} {number}")
}
""")
replace(repo / "crates/engine/src/cmd/newdoc.rs", 'name: format!("Artboard {}", i + 1)',
        'name: vectorcraft_doc::folio_artboard(i + 1)')
replace(repo / "crates/doc/src/document.rs", 'name: "Artboard 1".into()', 'name: crate::folio_artboard(1)')
for offset in ("d.artboards.len()", "self.index", "e.index"):
    key = 'format!("Artboard {}", ' + offset + ' + 1)'
    replace(repo / "crates/engine/src/cmd/layer.rs", key, 'vectorcraft_doc::folio_artboard(' + offset + ' + 1)')


# Display the local label but return Unit, not a translated command parameter.
for local in ("panels/properties/document_sections.rs", "dialogs/dxf_import.rs"):
    if 'Entry::new(*u, tl!(u.label()))' in (ui / local).read_text():continue
    replace(ui / local, 'Entry::new(*u, u.label())', 'Entry::new(*u, crate::i18n::t(u.label()))')

from frame.host_language import apply_captions
apply_captions(ui, "vector")


# Keep the original status in the command API. Only the status bar looks up
# formatted messages in the @msg and @msgplural sections of this catalog.
report = {
    "The document was reverted. Reopen this dialog to continue.": "문서를 되돌렸습니다. 계속하려면 이 창을 다시 여세요.",
    "The add-on settings apply only to the drawing where the dialog opened.": "추가 기능 설정은 이 창을 연 그림에만 적용됩니다.",
    "no window": "열린 창이 없습니다.",
    "Recording limit reached": "기록할 수 있는 한도에 도달했습니다.",
    "A contour gradient could not be rasterized. The canvas displays its first color stop.": "윤곽 그라디언트를 래스터화할 수 없어 첫 번째 색상으로 표시합니다.",
    "{message} (no window to ask in)": "{message} (확인 창을 열 수 없습니다.)",
    "“{name}” is not a word the custom dictionary takes": "사용자 사전에 “{name}” 단어를 추가할 수 없습니다.",
    "The active document changed while the Color Picker was open": "색상 선택기가 열린 동안 활성 문서가 바뀌었습니다.",
    "The fonts are available now, so nothing was downloaded": "글꼴을 이미 사용할 수 있어 다운로드하지 않았습니다.",
    "There is no window to show the dialog in.": "대화 상자를 표시할 창이 없습니다.",
    "Open a document before editing paths.": "패스를 편집하려면 먼저 문서를 여세요.",
    "Open a document before using Split Into Grid.": "격자로 나누려면 먼저 문서를 여세요.",
    "no window to show the {kind} dialog": "{kind} 대화 상자를 표시할 창이 없습니다.",
    "Imported {n} SVG filter|Imported {n} SVG filters": "SVG 필터 {n}개를 가져왔습니다.",
    "Open a document before drawing a graph": "그래프를 그리려면 먼저 문서를 여세요.",
    "The file chooser can only save “{_1}”: confirm “{name}” to save it": "파일 선택기에서는 “{_1}” 파일만 저장할 수 있습니다. “{name}” 이름을 확인하세요.",
    "Copied the color as {text}": "색상을 {text} 형식으로 복사했습니다.",
    "Concept to Vector stopped: its thread ended without results (please report this bug)": "벡터 변환을 마치지 못했습니다. 다시 시도해 주세요.",
    "Copied the value": "값을 복사했습니다.",
    "no such tracing preset": "해당 추적 사전 설정을 찾을 수 없습니다.",
    "The export returned no file contents": "내보낼 파일 내용이 없습니다.",
    "{_1} stopped: the document or the plug-in changed meanwhile: run it again": "{_1} 작업 중 문서나 플러그인이 바뀌었습니다. 다시 실행하세요.",
    "Retype failed: internal error: its thread stopped (please report this bug)": "글꼴 인식이 중단되었습니다. 다시 시도해 주세요.",
    "Retype finished, but the document or its selection changed meanwhile: run it again": "글꼴을 인식하는 동안 문서 또는 선택 영역이 바뀌었습니다. 다시 실행하세요.",
    "the shortcut set is full: Zoom In's Cmd+= could not be added, so it still shares Cmd+Shift+= with the saved command": "단축키 목록이 가득 차서 확대에 Cmd+=를 추가하지 못했습니다. Cmd+Shift+=가 저장된 명령과 겹칩니다.",
    "Couldn't paste: the document it was pasted in is no longer shown": "붙여넣을 문서가 더 이상 표시되지 않습니다.",
    "Closed a tool strip whose group is no longer in the toolbar.": "도구 모음에서 사라진 그룹의 도구 막대를 닫았습니다.",
    "Closed tool strips whose groups are no longer in the toolbar.": "도구 모음에서 사라진 그룹의 도구 막대를 모두 닫았습니다.",
    "Workspace exported": "작업 영역을 내보냈습니다.",
    "Imported workspace {name}": "작업 영역 {name}을(를) 가져왔습니다.",
}
translations = catalog_path.read_text(encoding="utf-8").rstrip("\n")
for source, label in report.items():
    key = ("@msgplural" if "|" in source else "@msg") + "\t" + source + "\t"
    if "\n" + key in translations:
        raise ValueError(f"Review vector status {source!r}")
    translations += "\n" + key + label
catalog_path.write_text(translations + "\n", encoding="utf-8")
# The host reads dialog words from ordinary rows before filling {name}.
# The shorter save question elsewhere in this catalog is a different key.
augment_tsv(catalog_path, {
    "Unsaved changes": "저장하지 않은 변경 사항",
    "Do you want to save the changes you made to “{name}” before closing?": "닫기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Do you want to save the changes you made to “{name}” before quitting?": "종료하기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Revert “{name}” to the last saved version? Your changes will be lost.": "“{name}” 문서를 마지막으로 저장한 버전으로 되돌리시겠습니까? 저장하지 않은 변경 사항은 사라집니다.",
})

replace(ui / "original_editor.rs", 'unwrap_or_else(|| "PhotoCraft".into())',
        'unwrap_or_else(|| if crate::folio_english() {"Photo editor"} else {"사진 편집"}.into())')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "apps/vectorcraft-web/src/web.rs", 'InstallSpec::new(ShellInfo::current(), Arc::new(SystemWindows))',
        'InstallSpec::new(ShellInfo::current().os(craft::host::target::Os::of_egui(cc.egui_ctx.os())), Arc::new(SystemWindows))')

from frame.host_language import install as bind_language
bind_language(repo, "vector", replace)
# The web frame can receive a new system locale after the first draw.
# Keep explicit preferences and drafts in VectorcraftApp::ui_language.
replace(ui / "i18n.rs", "pub fn system_lang() -> Lang {", """pub fn system_lang() -> Lang {
    if cfg!(target_arch = "wasm32") {
        return <Lang as LangExt>::from_code(crate::folio_locale()).unwrap_or(Lang::EN);
    }""")
replace(ui / "i18n.rs", "pub fn set_current(lang: Lang) {", """pub fn set_current(lang: Lang) {
    vectorcraft_doc::FOLIO_KOREAN.store(lang.code() == "ko", Ordering::Relaxed);""")
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { !vectorcraft_doc::FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed) }')
replace(repo / "apps/vectorcraft-web/src/web.rs", "    detect_language();",
        "    detect_language();\n    i18n::set_current(i18n::system_lang());")

# Use the built-in format ID plus its original label. Importers, user-defined
# presets, profiles and the values committed by each picker remain untouched.
with (ui / "i18n.rs").open("a", encoding="utf-8") as out:
    out.write("""
pub(crate) fn folio_format_caption<'a>(id: &str, label: &'a str) -> &'a str {
    match (id, label) {
        ("vectorcraft", "VectorCraft") => t("Vector drawing"),
        ("template", "VectorCraft Template") => t("VectorCraft Template"),
        _ => label,
    }
}
""")
save_options = ui / "dialogs/save_options.rs"
replace(save_options, 'fileio::format(format).map_or("", |f| f.label)',
        'fileio::format(format).map_or("", |f| crate::i18n::folio_format_caption(f.id, f.label))')
replace(save_options, '(g.id.to_string(), Label::from(g.label))',
        '(g.id.to_string(), Label::from(crate::i18n::folio_format_caption(g.id, g.label)))')
replace(ui / "dialogs/export_as.rs", 'let choices = all.iter().map(|f| (f.id, f.label));',
        'let choices = all.iter().map(|f| (f.id, crate::i18n::folio_format_caption(f.id, f.label)));')
screen_formats = ui / "dialogs/screen_formats.rs"
replace(screen_formats, '.map(|(i, (label, _, _, print))| {', '.map(|(i, (label, id, _, print))| {')
replace(screen_formats, 'Entry::new(i, *label)', 'Entry::new(i, crate::i18n::folio_format_caption(id, *label))')
replace(ui / "chrome.rs", '{ tl!("VectorCraft") } else { crate::os_window::name() }',
        '{ tl!("Vector drawing") } else { crate::os_window::name() }')
replace(ui / "original_editor.rs", 'Button::new(if crate::folio_english() { "PhotoCraft" } else { "사진 편집" })',
        'Button::new(if crate::folio_english() { "Photo editor" } else { "사진 편집" })')
replace(ui / "shortcut_editor.rs", 'Format::new("json", "VectorCraft shortcut set", &["json"])',
        'Format::new("json", tl!("VectorCraft shortcut set"), &["json"])')

# The menu reads ID-specific rows, whereas the palette and tutorials use plain
# text. Only delegate known built-in command labels, never a workspace name.
i18n = ui / "i18n.rs"
by_id = "pub fn tr_id<'a>(lang: Lang, id: &str, label: &'a str) -> &'a str {"
replace(i18n, by_id, by_id + """
    if matches!(lang.code(), "en" | "ko") && matches!((id, label),
        ("help.discover", "VectorCraft Help…") | ("help.about", "About VectorCraft") | ("app.quit", "Quit VectorCraft")) {
        return tr(lang, label);
    }
""")
context = "pub fn tr_ctx<'a>(lang: Lang, context: &str, s: &'a str) -> &'a str {"
replace(i18n, context, context + """
    if context == "file-filter" && matches!(lang.code(), "en" | "ko") {
        match s {
            "VectorCraft" => return tr(lang, "Vector drawing"),
            "VectorCraft Template" => return tr(lang, s),
            _ => {}
        }
    }
""")
captions = {
    "VectorCraft Template": "Vector drawing template",
    "VectorCraft Workspace": "Vector workspace",
    "VectorCraft shortcut set": "Vector editor shortcuts",
    "Best of VectorCraft": "Getting started with vector drawing",
    "VectorCraft Help…": "Vector drawing help…",
    "About VectorCraft": "About the vector editor",
    "Quit VectorCraft": "Quit vector editor",
    "VectorCraft Updates": "Vector editor updates",
    "In VectorCraft": "In the vector editor",
    "Each entry of the file is matched to a VectorCraft tool, command or panel. Check the matches and answer what is left.":
        "Review the matching tools, commands and panels, then assign any remaining shortcuts.",
    "Start from VectorCraft Defaults": "Start with the default shortcuts",
    "VectorCraft read this script without running it.": "The editor read this script without running it.",
    "VectorCraft copies the fonts to {folder}.": "The editor copies the fonts to {folder}.",
    "it is one of VectorCraft's own files, which plug-ins can't read": "plug-ins cannot read the editor's internal files",
    "Documents (VectorCraft, PDF, .ai, EPS): on, one locked object updated when the file changes; off, an editable copy of the art.":
        "Link vector drawings, PDFs, .ai and EPS files as a locked object that updates when the file changes. Turn this off to place an editable copy.",
    "VectorCraft documents: one locked object, updated when the file changes.":
        "Vector drawings appear as one locked object that updates when the file changes.",
    "Opening it left out what VectorCraft can't read yet ({what}), so replacing it loses that for good. Save under another name to keep it.":
        "Unsupported content ({what}) was skipped when opening the file. Save under a different name to avoid losing it permanently.",
    "Opening “{name}” left out what VectorCraft can't read yet ({what}), so replacing it loses that for good. Export to another folder to keep it.":
        "Unsupported content ({what}) was skipped when opening “{name}”. Export to another folder to avoid losing it permanently.",
    "The name in the save panel was “{typed}”; VectorCraft added the file type's extension. Replacing the file overwrites its contents.":
        "The file extension was added to “{typed}”. Replacing the file overwrites its contents.",
    "VectorCraft didn't quit normally last time. These documents had unsaved changes:":
        "The editor closed unexpectedly. These documents had unsaved changes:",
    "Applies the next time VectorCraft starts.": "Takes effect the next time the editor starts.",
    "With this on, guides are locked when VectorCraft starts; changing this option locks or unlocks them at once, and View › Guides › Lock Guides still changes the lock.":
        "Lock guides when the editor starts. Changes take effect immediately. You can also use View › Guides › Lock Guides.",
    "The distance between major gridlines, in every open document and in new ones; a VectorCraft document opens with the grid it was saved with.":
        "Set the spacing between major gridlines in open and new documents. Vector drawings open with their saved grid.",
    "The tool pointers VectorCraft draws grow and shrink with UI Scaling; off, they keep their size.":
        "Resize tool pointers with UI Scaling. Turn this off to keep them at their original size.",
    "How many worker threads draw the artwork; -1 uses one fewer than the cores VectorCraft may use, at most 8, and 0 uses none. The web version always uses none.":
        "Set the number of rendering threads. −1 uses one fewer than the available cores, up to 8. Set 0 to use none. The web version always uses none.",
    "On the desktop, the folder recovery copies are kept in; leave it blank for VectorCraft's own folder. The web version keeps them in the browser.":
        "Choose a folder for recovery copies on the desktop. Leave it blank to use the default folder. The web version stores copies in the browser.",
    "Open Recent Files and the Home screen list at most this many recent files; 0 lists none, and VectorCraft still remembers up to 30.":
        "Set the maximum number of recent files shown in Open Recent Files and on the Home screen. Set 0 to hide the list. The editor still remembers up to 30 files.",
    "A file saved by an older VectorCraft version opens with [Converted] after its name, and Save asks where to save it; off, Save replaces the file.":
        "Add [Converted] to the names of files opened from older versions and ask where to save them. Turn this off to overwrite the original on save.",
    "VectorCraft files and templates are saved compressed, so they are smaller, unless a save says otherwise; saves for versions that cannot open compressed files stay uncompressed.":
        "Compress vector drawings and templates by default. Files saved for versions that cannot open compressed files stay uncompressed.",
    "VectorCraft stores this choice, but Copy and Cut do not use a legacy vector clipboard format yet.":
        "This setting is saved. Copy and Cut do not yet support the legacy vector clipboard format.",
    "Preserve Paths or Preserve Appearance and Overprints for the legacy vector clipboard; VectorCraft stores the choice but does not use it yet.":
        "Select Preserve Paths or Preserve Appearance and Overprints for the legacy vector clipboard. This setting is saved for future use.",
    "Keep Formatting keeps the styles of text copied from VectorCraft type when it is pasted into type; Keep Plain Text gives it the style where it lands.":
        "Keep Formatting preserves the original text styles. Keep Plain Text applies the style at the insertion point.",
    "Edit Original opens a linked file in the system's default app for its type; off, a linked raster image opens in PhotoCraft where it is installed.":
        "Edit Original opens linked files in the system’s default app. Turn this off to open linked raster images in the photo editor when available.",
    "VectorCraft is in Safe Mode: no plug-ins load or run until it starts normally.":
        "Safe Mode is on. Plug-ins cannot load or run until the editor starts normally.",
    "The last launch of VectorCraft stopped while the plug-in {name} was loading. It may not be what stopped it.":
        "The editor stopped during startup while loading {name}. The plug-in may be unrelated to the problem.",
    "The last launch of VectorCraft stopped while these plug-ins were loading. Any one of them, or none, may be what stopped it.":
        "The editor stopped during startup while loading these plug-ins. Any of them could be responsible, or the cause could be unrelated.",
}
signature = "pub fn tr(lang: Lang, s: &str) -> &str {"
translate_at(replace, i18n, signature, captions, "s", 'lang.code() == "en"')
translate_at(replace, i18n, signature, {"VectorCraft shortcut set":"벡터 편집 단축키"}, "s", 'lang.code() == "ko"')
