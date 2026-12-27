# Web language selection checks a representative glyph in the registered
# family list before opening the matching ko.toml catalog (including plurals).
replace(ui / "cjk.rs", '"NanumBarunGothic", "UnDotum"];', '"NanumBarunGothic", "UnDotum", "Folio Sans"];')
# Resolve the bundled font by its internal family name before falling back to older exports.
replace(ui / "theme.rs", 'figcraft_text::find_face("Noto Sans KR","Regular")',
        'figcraft_text::find_face("Folio Sans","Regular").or_else(||figcraft_text::find_face("Noto Sans KR","Regular"))')
replace(ui / "app.rs", "        if !view_only {\n            tabs::tab_bar(self, ui);\n        }\n", "")
# Keep the presenter and the engine's pending-change prompts working.
with (ui / "tabs.rs").open("a") as out:
    out.write("""
pub fn folio_tab(app:&mut FigApp,ctx:&egui::Context,i:usize,close:bool){
    if close{
        crate::windows::ask_close_tab(app,i);
    }else{
        let previous=app.session.ds().ok().map(|d|d.uid);
        pause_present(app);
        app.run("doc.switch",json!({"index":i}));
        app.ui.home=false;
        // A switch from Folio does not send a pointer press into the editor.
        // Don't leave focus on the previous file's local style or popup.
        let current=app.session.ds().ok().map(|d|d.uid);
        if current.is_some() && current!=previous && !crate::a11y::overlay_open(app,ctx) {
            if let Some(canvas)=crate::a11y::canvas_id(ctx){
                ctx.memory_mut(|m|m.request_focus(canvas));
                app.field_focus=false;
            }
            app.ui.nav.go(crate::a11y::Region::Canvas);
        }
    }
}
""")

# A tab close can hand the file to Folio, which still has to ask where to
# write it. Preserve the target's dirty state if that write is cancelled.
target = '''            // Saving acts on the file shown.
            app.session.active = i;'''
replace(ui / "windows.rs", target, target + '''
            #[cfg(target_arch = "wasm32")]
            if app.services.downloads() {
                match app.session.execute("file.saveAs", &json!({"data": true})) {
                    Ok(file) => {
                        let name = file["name"].as_str().unwrap_or_default();
                        app.download(name, &file);
                    }
                    Err(e) => app.failed("file.saveAs", &e),
                }
                ctx.request_repaint();
                return;
            }''')

# An imported file's basename belongs to the tab that finished opening it.
# Keep the document title, path, history and the serialized bytes untouched.
replace(ui / "lib.rs", "pub struct FigApp {", """pub struct FigApp {
    folio_sources: std::collections::BTreeMap<u64, (String, String)>,""")
replace(ui / "app.rs", "            canvas: canvas::CanvasState::default(),",
        """            folio_sources: Default::default(),
            canvas: canvas::CanvasState::default(),""")
file_ops = ui / "app/files.rs"
replace(file_ops, "    pub fn save_as_dialog(&mut self) {", r'''    pub fn folio_opened(&mut self, uid: u64, source: &str) {
        let docs = &self.session.docs;
        self.folio_sources.retain(|id, _| docs.iter().any(|d| d.uid == *id));
        let Some(doc) = docs.iter().find(|d| d.uid == uid) else { return };
        if let Some(name) = source.rsplit(['/', '\\']).next().filter(|s| !s.is_empty()) {
            self.folio_sources.insert(uid, (doc.doc.name.clone(), name.to_owned()));
        }
    }

    // A later explicit rename wins. Undoing it restores the source label.
    fn folio_source(&self, doc: &figcraft_engine::DocState) -> Option<&str> {
        let (original, source) = self.folio_sources.get(&doc.uid)?;
        (original == &doc.doc.name).then_some(source.as_str())
    }

    pub fn folio_display_name<'a>(&'a self, doc: &'a figcraft_engine::DocState) -> &'a str {
        self.folio_source(doc).and_then(|n| Path::new(n).file_stem()).and_then(OsStr::to_str)
            .unwrap_or(doc.doc.name.as_str())
    }

    pub(crate) fn folio_project_name(&self) -> Option<String> {
        let doc = self.session.docs.get(figcraft_engine::branches::file_tab(&self.session))?;
        let source = self.folio_source(doc)?;
        // Save As produces a native project even for an imported .fig.
        Some(if is_document_file(source) { source.to_owned() } else { format!("{}.figcraft", self.folio_display_name(doc)) })
    }

    pub fn save_as_dialog(&mut self) {''')
replace(file_ops, 'let name = keep.unwrap_or_else(|| r["name"].as_str().unwrap_or_default()).to_string();',
        '''let name = keep.map(str::to_owned).or_else(|| self.folio_project_name())
            .unwrap_or_else(|| r["name"].as_str().unwrap_or_default().to_owned());''')
layers_panel = ui / "panels/layers.rs"
replace(layers_panel, 'app.session.docs.get(main_idx).map(|d| d.doc.name.clone())',
        'app.session.docs.get(main_idx).map(|d| app.folio_display_name(d).to_owned())')
replace(layers_panel, 'app.session.doc().map(|d| d.name.clone()).unwrap_or_default()',
        'app.session.ds().map(|d| app.folio_display_name(d).to_owned()).unwrap_or_default()')
closing = ui / "windows.rs"
replace(closing, 'self.unsaved_files().map(|d| d.doc.name.clone()).collect()',
        'self.unsaved_files().map(|d| self.folio_display_name(d).to_owned()).collect()')
replace(closing, 'app.session.docs.get(i).map(|d| d.doc.name.clone()).into_iter().collect()',
        'app.session.docs.get(i).map(|d| app.folio_display_name(d).to_owned()).into_iter().collect()')
replace(closing, 'let name = file["name"].as_str().unwrap_or_default();',
        '''let suggested = app.folio_project_name();
                        let name = suggested.as_deref().unwrap_or_else(|| file["name"].as_str().unwrap_or_default());''')

# The question is a foreground Window, not an egui Modal. Do not let the
# canvas duplicate a selection or start editing before the question sees D
# or Return. Escape keeps its normal topmost-dialog handling.
replace(ui / "app.rs", "        crate::framework::return_window_escape(&ctx);",
        """        crate::framework::return_window_escape(&ctx);
        let folio_asking = self.ui.confirm_close || matches!(self.ui.close_tab, Some(windows::TabClose::Ask(_)));""")
replace(ui / "app.rs", "            shortcuts::home_keys(self, &ctx);",
        "            if !folio_asking { shortcuts::home_keys(self, &ctx); }")
replace(ui / "app.rs", "            shortcuts::handle_input(self, &ctx, typing, paste, ime_input, field_save);",
        """            if folio_asking {
                shortcuts::clear_field_save_marker(&ctx);
            } else {
                shortcuts::handle_input(self, &ctx, typing, paste, ime_input, field_save);
            }""")
replace(closing, '    crate::dialogs::window(tr("Unsaved changes"), ctx).order(egui::Order::Foreground).open(&mut open).show(ctx, |ui| {',
        '''    let focused = crate::a11y::field_focused(ctx);
    let blocked = egui::Popup::is_any_open(ctx) || ctx.memory(|m| m.top_modal_layer().is_some());
    let first_pass = ctx.current_pass_index() == 0;
    if !blocked {
        ctx.input_mut(|input| input.events.retain(|event| {
            let egui::Event::Key { key, pressed: true, repeat, modifiers: m, .. } = event else { return true };
            let key_answer = match *key {
                // A focused button can still be activated by a single Return.
                Key::Enter if focused => return first_pass && !*repeat && m.is_none(),
                Key::Enter if m.is_none() => CloseAnswer::Save,
                Key::Enter => return false,
                Key::D if !m.alt && !m.shift && (m.command || m.ctrl || m.mac_cmd)
                    && !(m.ctrl && m.mac_cmd) => CloseAnswer::DontSave,
                _ => return true,
            };
            if first_pass && !*repeat && !focused {
                answer.get_or_insert(key_answer);
            }
            false
        }));
    }
    crate::dialogs::window(tr("Unsaved changes"), ctx).order(egui::Order::Foreground).open(&mut open).show(ctx, |ui| {''')
replace(closing, '''        // Save is the default: Enter answers it when no button has the keyboard.
        if answer.is_none() && !crate::a11y::field_focused(ui.ctx()) && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
            answer = Some(CloseAnswer::Save);
        }
''', '')

# The left tab chooses the page/layer tree. It isn't another file menu.
rail = ui / "panels/layers.rs"
replace(rail, '(Icon::Page, tr("File"), Some(LeftTab::File))',
        '(Icon::Page, tr("Structure"), Some(LeftTab::File))')
section(rail, '    // Main menu (logo).', '    let mut items = vec![', """    let mut focused = false;
""")
replace(ui / "menus.rs", '    tr_noop("File"),\n', '')
replace(ui / "toolbar.rs", 'tr("About FigCraft")', 'tr("About interface design")')

from frame.labels import catalog, expression, translate_at
import json

labels = catalog("fig")
labels.update({"Check designs":"디자인 검사", "Find hard-coded values":"고정된 값 찾기",
               "Structure":"구조", "About interface design":"화면 디자인 정보"})
# extend.py also adds a shared Korean dictionary immediately after this
# signature. Bypass both dictionaries for the original non-Korean catalogs.
translate_at(replace, ui / "i18n.rs", "pub fn tr(key: &str) -> &str {", labels, "key")
replace(ui / "i18n.rs", "pub fn tr(key: &str) -> &str {",
        '''pub fn tr(key: &str) -> &str {
    if current_code()!="ko" { return try_tr(key).unwrap_or(key); }''')
# Overrides at the translation boundary only. Do not rewrite layer names,
# server addresses, file paths or command IDs.
translate_at(replace, ui / "i18n.rs", "pub fn tr(key: &str) -> &str {", {
    "Videos play without sound in FigCraft: Mute is saved, but nothing is heard either way.":
        "Video previews play without sound. Your mute setting is saved.",
    "Cut to FigCraft’s clipboard. This selection could not be exported as SVG.":
        "Cut to the internal clipboard. The selection could not be exported as SVG.",
    "FigCraft doesn't support every feature of these files yet. The notes list what was left out or changed in the imported copy; the original file is unchanged.":
        "Some features are not supported. The notes list changes and omissions in the imported copy. The original file is unchanged.",
    "It lasts until FigCraft closes: preferences aren't kept here":
        "Preferences are kept for this session only.",
    "FigCraft stopped because of an internal error.": "An internal error stopped the editor.",
    "the page hosting FigCraft opened another file before confirming it":
        "another file opened before the change was confirmed",
    "the page hosting FigCraft didn't confirm it within {n} seconds":
        "there was no confirmation within {n} seconds",
    "About FigCraft": "About interface design",
}, "key", 'current_code() == "en"')
replace(ui / "app.rs",
        """i18n::set(&self.session.prefs.language, self.services.system_language().as_deref());
            self.language = Some(self.session.prefs.language.clone());
            self.ui.mirrored = i18n::right_to_left();""", "self.folio_sync_language();")

# Only supply defaults for newly created items. Leave incoming file content,
# command identifiers, explicit names and text-derived layer names alone.
engine = repo / "crates/engine/src"
with (repo / "crates/doc/src/lib.rs").open("a") as out:
    out.write("""
#[doc(hidden)]
pub static FOLIO_ENGLISH:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
pub fn folio_english()->bool {FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed)}
pub fn folio_name(en:&'static str,ko:&'static str)->&'static str { if folio_english() {en} else {ko} }
""")
with (engine / "lib.rs").open("a") as out:
    out.write("\n#[doc(hidden)] pub use figcraft_doc::FOLIO_ENGLISH as DOC_ENGLISH;\n")
def object_name(names, token):
    return "if figcraft_doc::folio_english() {" + token + "} else {" + expression(names,token) + "}"
replace(engine / "session/new.rs", 'Document::new("Untitled")', 'Document::new(figcraft_doc::folio_name("Untitled","제목 없음"))')
replace(engine / "cmd/file.rs", '{ "Untitled board" } else { "Untitled" }', '{ figcraft_doc::folio_name("Untitled board","새 보드") } else { figcraft_doc::folio_name("Untitled","제목 없음") }')
replace(repo / "crates/doc/src/lib.rs", 'let p = doc.add_page("Page 1");', 'let p = doc.add_page(crate::folio_name("Page 1","페이지 1"));')
replace(engine / "cmd/page.rs", 'format!("Page {}", doc.pages.len() + 1)', 'format!("{} {}", figcraft_doc::folio_name("Page","페이지"), doc.pages.len() + 1)')
layers = {name:labels[name] for name in ("Frame","Section","Slice","Rectangle","Ellipse","Polygon","Star","Line",
                                         "Arrow","Group","Vector","Text","Image","Component")}
replace(engine / "canvas/tools/draw.rs", "            let name = match tool {",
        "            let base = "+ object_name(layers,"base") + ";\n            let name = match tool {")
replace(engine / "cmd/create.rs", '''        if matches!(base, "Frame" | "Section" | "Component" | "Group" | "Document") {
            s.doc().map(|d| d.next_name(base)).unwrap_or_else(|_| base.to_string())
        } else {
            base.to_string()
        }''', '        let local = '+ object_name(layers,"base") + ''';
        if matches!(base, "Frame" | "Section" | "Component" | "Group" | "Document") {
            s.doc().map(|d| d.next_name(local)).unwrap_or_else(|_| local.to_string())
        } else {
            local.to_owned()
        }''')
# Keep user names (including English ones) and search identifiers untouched.
# These are the default names assigned when constructing new objects.
replace(engine / "cmd/page.rs", 'format!("Copy of {}", doc.get(src)?.name)', 'if figcraft_doc::folio_english() {format!("Copy of {}",doc.get(src)?.name)} else {format!("{} 복사본",doc.get(src)?.name)}')
wrap = engine / "cmd/structure.rs"
groups = {**layers, "Union":"합집합", "Subtract":"빼기", "Intersect":"교집합", "Exclude":"겹침 제외"}
default = '    let name = string(p, "name").unwrap_or_else(|| if matches!(w, Wrap::Bool(_))'
replace(wrap, default, '    let base = ' + object_name(groups, "base") + ';\n' + default)
replace(wrap, '"name": "Mask group"', '"name": figcraft_doc::folio_name("Mask group","마스크 그룹")')
replace(wrap, 'doc.next_name("Frame")', 'doc.next_name(figcraft_doc::folio_name("Frame","프레임"))')
replace(wrap, 'first.strip_prefix("Frame ")', 'first.strip_prefix(figcraft_doc::folio_name("Frame ","프레임 "))')
replace(wrap, 'format!("Frame {n}")', 'format!("{} {n}", figcraft_doc::folio_name("Frame","프레임"))')
replace(engine / "cmd/image/vectorize.rs", 'doc.next_name("Vector")', 'doc.next_name(figcraft_doc::folio_name("Vector","벡터"))')
variants = engine / "cmd/component/variants.rs"
if variants.read_text().count('doc.next_name("Component")') != 3:
    raise ValueError("Review component defaults")
variants.write_text(variants.read_text().replace('doc.next_name("Component")', 'doc.next_name(figcraft_doc::folio_name("Component","구성 요소"))'))

board = engine / "boards/board"
replace(board / "edit.rs", 'NodeKind::Frame, "Label",', 'NodeKind::Frame, figcraft_doc::folio_name("Label","연결선 이름"),')
replace(board / "tools.rs", '"id": whole, "text": "Label"', '"id": whole, "text": figcraft_doc::folio_name("Label","연결선 이름")')
replace(board / "stack.rs", 'NodeKind::Frame, "Stack",', 'NodeKind::Frame, figcraft_doc::folio_name("Stack","묶음"),')
replace(board / "stack.rs", 'NodeKind::Text(td.into()), "Count",', 'NodeKind::Text(td.into()), figcraft_doc::folio_name("Count","개수"),')
replace(board / "mindmap/image.rs", 'NodeKind::Rectangle, "Image",', 'NodeKind::Rectangle, figcraft_doc::folio_name("Image","그림"),')
replace(board / "link.rs", 'NodeKind::Frame, "Link",', 'NodeKind::Frame, figcraft_doc::folio_name("Link","링크"),')
replace(board / "items.rs", 'NodeKind::Frame, "Sticky", at,', 'NodeKind::Frame, figcraft_doc::folio_name("Sticky","메모지"), at,')
replace(board / "items.rs", 'n.name = "Author".into();', 'n.name = figcraft_doc::folio_name("Author","작성자").into();')
replace(board / "items.rs", 'if first.trim().is_empty() { "Text" }', 'if first.trim().is_empty() { figcraft_doc::folio_name("Text","텍스트") }')
replace(board / "connectors.rs", '}, "Connector", (0.0, 0.0),', '}, figcraft_doc::folio_name("Connector","연결선"), (0.0, 0.0),')
replace(board / "mindmap.rs", 'NodeKind::Frame, "Mind map node", at,', 'NodeKind::Frame, figcraft_doc::folio_name("Mind map node","마인드맵 항목"), at,')
replace(board / "code.rs", 'NodeKind::Frame, "Code block", at,', 'NodeKind::Frame, figcraft_doc::folio_name("Code block","코드 블록"), at,')
shape_names = {**layers,
    "Rounded rectangle":"둥근 사각형", "Diamond":"마름모", "Triangle":"삼각형", "Triangle down":"역삼각형",
    "Parallelogram right":"오른쪽 평행사변형", "Parallelogram left":"왼쪽 평행사변형", "Trapezoid":"사다리꼴",
    "Pentagon":"오각형", "Hexagon":"육각형", "Octagon":"팔각형", "Plus":"더하기", "Arrow left":"왼쪽 화살표",
    "Arrow right":"오른쪽 화살표", "Chevron":"갈매기형", "Speech bubble":"말풍선", "Database":"데이터베이스",
    "Document":"문서", "Predefined process":"정의된 처리", "Manual input":"수동 입력", "Internal storage":"내부 저장소",
    "Queue":"대기열", "File":"파일", "Folder":"폴더", "Shield":"방패", "Multiple documents":"여러 문서",
    "Summing junction":"합산점", "Or":"논리합", "Server":"서버", "Cloud":"클라우드", "User":"사용자",
    "Firewall":"방화벽", "Browser window":"브라우저 창", "Mobile device":"모바일 기기", "Action":"동작", "State":"상태",
    "Final node":"종료점", "Send signal":"신호 보내기", "Receive signal":"신호 받기", "Web page":"웹 페이지",
    "Page group":"페이지 그룹", "Milestone":"주요 단계",
}
for filename, source, names in [
    ("items.rs", "shape", shape_names),
    ("sticker.rs", "sticker", {"Sun sticker":"해 스티커", "Smile sticker":"미소 스티커", "Idea sticker":"전구 스티커",
                                "Rocket sticker":"로켓 스티커", "Rainbow sticker":"무지개 스티커", "Coffee sticker":"커피 스티커"}),
    ("tape.rs", "pattern", {"Striped tape":"줄무늬 테이프", "Dotted tape":"물방울무늬 테이프", "Grid tape":"격자 테이프",
                              "Plain tape":"단색 테이프", "Image tape":"그림 테이프"}),
]:
    field = source + ".label()"
    replace(board / filename, "NodeKind::Frame, " + field + ",", "NodeKind::Frame, " + object_name(names, field) + ",")

# The opt-in 'Rename layers' command recognizes generated names in either language.
defaults = "const DEFAULT_BASES: &[&str] = &["
replace(engine / "cmd/edit/rename_content.rs", defaults,
        defaults + "\n    " + ", ".join(json.dumps(s,ensure_ascii=False) for s in layers.values()) + ",")

from frame.host_language import apply_captions
apply_captions(ui, "fig")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", '    if let Err(error) = install_with(ctx, ShellInfo::default(), Arc::new(',
        '    let shell = ShellInfo::default();\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft_host::target::Os::of_egui(ctx.os()));\n    if let Err(error) = install_with(ctx, shell, Arc::new(')

# The board stores frame names separately from editable cell contents. Only
# change names assigned when a new table is constructed (not CSV headers).
table = engine / "boards/board_table.rs"
for source, translated in [
    ('frame(doc, row, index, "Cell",', 'frame(doc, row, index, figcraft_doc::folio_name("Cell","셀"),'),
    ('frame(doc, table, index, "Row",', 'frame(doc, table, index, figcraft_doc::folio_name("Row","행"),'),
    ('frame(doc, parent, None, "Table",', 'frame(doc, parent, None, figcraft_doc::folio_name("Table","표"),'),
    ('NodeKind::Rectangle, "Column line",', 'NodeKind::Rectangle, figcraft_doc::folio_name("Column line","열 구분선"),'),
]:
    replace(table, source, translated)

from frame.host_language import install as bind_language
bind_language(repo, "fig", replace)
# The host locale is the fallback for "system". Caption helpers and new
# objects follow the resolved preference without changing existing layers.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(',
        'pub fn folio_english() -> bool { figcraft_engine::DOC_ENGLISH.load(')
with (ui / "lib.rs").open("a") as out:
    out.write("""
impl FigApp {
    pub fn folio_sync_language(&mut self) {
        i18n::set(&self.session.prefs.language, Some(folio_locale()));
        self.language = Some(self.session.prefs.language.clone());
        self.ui.mirrored = i18n::right_to_left();
        figcraft_engine::DOC_ENGLISH.store(i18n::current_code() != "ko", std::sync::atomic::Ordering::Relaxed);
    }
}
""")
replace(repo / "apps/figcraft-web/src/web.rs", "figcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,",
        "figcraft_engine::DOC_ENGLISH.store(folio_en,std::sync::atomic::Ordering::Relaxed);\n    figcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,")
