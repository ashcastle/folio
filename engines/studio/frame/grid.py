# The built-in theme key is serialized in macros. Keep it in command data.
replace(ui / "ribbon/page_layout.rs",
        '                if ui.button(name).clicked() {\n                    act(app, "pageLayout.theme", json!({"name": name}));',
        """                let title = if name == "Craft" {
                    if app.ui.language == crate::i18n::Language::Ko { "기본" } else { "Default" }
                } else { name };
                if ui.button(title).clicked() {
                    act(app, "pageLayout.theme", json!({"name": name}));""")

# Keep Backstage available under Folio's File menu. Suppressing file_tab in
# the engine's Chrome settings would close the view on every redraw.
section(ui / "app.rs", '        if self.chrome.title_bar {\n            ribbon::title_bar(self, ui);',
        '        if self.backstage.is_some() {', '')
replace(ui / "ribbon.rs", '                    if app.chrome.file_tab {\n                        file_menu(app, ui);\n                    }\n', '')

path = ui / "backstage.rs"
section(path, '            for page in [Page::Home, Page::New, Page::Open] {',
        '        });\n    egui::CentralPanel::default()', '''            for page in [Page::New,Page::Info,Page::Print,Page::Export,Page::Options] {
                if nav_item(ui,page.icon(),lang.tr(page.label()),bs.page==page,nav_text,nav_sel).clicked(){
                    out.page=Some(page);
                }
            }
''')
path.write_text(path.read_text().replace('"GridCraft".into()', '"Folio".into()'))

# The embedded updater always returns a fixed message. Keep the About row
# and credit details, but give the tab and dialogs the active editor's labels.
section(ui / "ribbon/automate.rs", r'    let __k = big_button(ui, Icon::Script, "Check for\nUpdates…"',
        r'    let __k = big_button(ui, Icon::Script, "About\nGridCraft"', '')
replace(ui / "macro_ui.rs", '"This workbook also has a VBA project. GridCraft keeps it when you save but does not run it."',
        'app.ui.language.tr("VBA macros are preserved when you save this workbook, but they do not run here.")')
replace(ui / "dialogs/show.rs", '"GridCraft is fully drivable by agents. Every menu item, button and gesture is a command:"',
        'app.ui.language.tr("Search the command list to find an action.")')
replace(ui / "dialogs.rs", 'Dialog::custom("start", "GridCraft",', 'Dialog::custom("start", "New workbook",')
replace(ui / "app/files.rs", '"This workbook contains VBA macros. GridCraft keeps them when you save as .xlsm, but does not run them."',
        'self.ui.language.tr("This workbook contains VBA macros. The editor keeps them when you save as .xlsm, but does not run them.")')
replace(ui / "app/clipboard.rs", '''"GridCraft can't read the clipboard here. Paste the text into a cell, then use Text to Columns."''',
        'self.ui.language.tr("Cannot read the clipboard here. Paste the text into a cell, then use Text to Columns.")')

# Replace only the engine's default alert titles. The author may supply a
# different title, including the legacy name, in a validation rule.
for relative in ("app/commands.rs", "app/editing.rs", "app/files.rs", "app/prefs.rs",
                 "app/quit.rs", "backstage/options.rs", "formula_bar.rs", "grid/interact.rs", "grid/menus.rs"):
    alert = ui / relative
    before = 'message = Some(("GridCraft".into(),'
    text = alert.read_text()
    if before not in text:
        raise ValueError("Review alert titles in " + relative)
    alert.write_text(text.replace(before, 'message = Some(("Folio".into(),'))
replace(ui / "app/editing.rs", 'if dv.error_title.is_empty() { "GridCraft".to_string() }',
        'if dv.error_title.is_empty() { "Folio".to_string() }')

# A single Folio menu selects the command surface. Never draw a second tab
# strip, including when a table, chart, header or footer is selected.
ribbon = ui / "ribbon.rs"
replace(ribbon, 'fn contextual_tabs(app: &SheetApp)', 'pub fn contextual_tabs(app: &SheetApp)')
replace(ribbon, '    let collapsed = app.ui.ribbon_collapsed;\n    let h = if collapsed { 34.0 } else { 34.0 + 92.0 };',
        '    if app.ui.ribbon_collapsed { return; }\n    let h = 90.0;')
section(ribbon, '            // Tabs row.', '            // Ribbon card.', '')
replace(ribbon, 'egui::Margin { left: 10, right: 10, top: 0, bottom: 6 }', 'egui::Margin { left: 0, right: 0, top: 0, bottom: 2 }')
replace(ribbon, 'rect_filled(card, 10.0, t.ribbon)', 'rect_filled(card, 0.0, egui::Color32::from_rgb(236,233,216))')
replace(ribbon, 'rect_stroke(card, 10.0, Stroke::new(1.0, t.ribbon_border)', 'rect_stroke(card, 0.0, Stroke::new(1.0, egui::Color32::from_rgb(172,168,153))')

from frame.labels import catalog, translate_at
marker = "    pub fn tr(self, text: &str) -> &str {"
captions = {
    "About\nGridCraft": ("About", "정보"),
    "About GridCraft": ("About data analysis", "데이터 분석 정보"),
    "Version, contributors and the AI models that helped": ("Version, contributors and AI models", "버전, 기여자 및 사용한 AI 모델"),
    "Agent\nControl": ("AI tools", "AI 도구"),
    "Agent Control": ("AI tools", "AI 도구"),
    "How agents drive GridCraft (MCP / control channel)": ("Connect AI tools with MCP", "MCP로 AI 도구 연결"),
    "Save as GridCraft Workbook…": ("Save as a JSON workbook…", "JSON 통합 문서로 저장…"),
    "This workbook has a PivotTable with a Distinct Count value field. In the .xlsx file it is stored as a plain Count plus a marker that only GridCraft reads, so Excel's Refresh turns it into a plain count.": (
        "This PivotTable uses Distinct Count. Refreshing the .xlsx file in Excel changes it to Count because Excel ignores the extra marker.",
        "이 피벗 테이블은 고유 개수를 사용합니다. Excel은 .xlsx 파일의 추가 표식을 읽지 않으므로 새로 고치면 일반 개수로 바뀝니다.",
    ),
}
translate_at(replace, ui / "i18n.rs", marker, {k: v[0] for k, v in captions.items()}, "text", "matches!(self, Self::En)")
translate_at(replace, ui / "i18n.rs", marker, {
    **catalog("grid"), **{k: v[1] for k, v in captions.items()},
    "New workbook": "새 통합 문서",
    "Save Changes?": "변경 사항 저장", "Don't Save": "저장 안 함", "this workbook": "이 통합 문서",
    "Command\nPalette": "명령 찾기", "Search and run any command": "명령 검색 및 실행",
    "Search Commands": "명령 찾기", "Action\nJournal": "실행 기록",
    "Every command run in this session (replayable)": "이번 작업에서 실행한 명령과 다시 실행할 수 있는 기록",
    "Search the command list to find an action.": "명령 목록에서 원하는 작업을 검색하세요.",
    "In your working folder, check the connection settings for read-only access.":
        "AI 도구에서 파일을 읽으려면 작업 폴더에서 연결 설정을 확인하세요.",
    "If you allow editing, changes are saved to a new file. The original stays intact.":
        "편집을 허용하면 원본을 유지하고 결과를 새 파일로 저장합니다.",
    "VBA macros are preserved when you save this workbook, but they do not run here.":
        "이 통합 문서의 VBA 매크로는 저장할 때 보존되며 여기서는 실행되지 않습니다.",
    "This workbook contains VBA macros. The editor keeps them when you save as .xlsm, but does not run them.":
        ".xlsm으로 저장하면 이 통합 문서의 VBA 매크로가 보존됩니다. 여기서는 매크로가 실행되지 않습니다.",
    "Cannot read the clipboard here. Paste the text into a cell, then use Text to Columns.":
        "클립보드를 읽을 수 없습니다. 셀에 텍스트를 붙여넣은 다음 텍스트 나누기를 사용하세요.",
}, "text", "matches!(self, Self::Ko)")

# Only the Save Changes prompt owns these keys. Take them before egui can
# turn Enter into a click on a focused button, including Don't Save.
save_prompt = ui / "dialogs/show.rs"
replace(save_prompt, '    let window_id = egui::Id::unique("dialog").with(&d.name);',
        '''    let mut save_choice = None;
    if d.name == "saveChanges" && app.message.is_none() && app.macros.question.is_none()
        && !egui::Popup::is_any_open(ctx) && ctx.memory(|m| m.top_modal_layer().is_none())
    {
        ctx.input_mut(|input| input.events.retain(|event| {
            let egui::Event::Key { key, pressed: true, repeat, modifiers: m, .. } = event else { return true };
            let answer = match *key {
                Key::Enter if m.is_none() => crate::SaveAnswer::Save,
                Key::Enter => return false,
                Key::D if !m.alt && !m.shift && (m.command || m.ctrl || m.mac_cmd)
                    && !(m.ctrl && m.mac_cmd) => crate::SaveAnswer::DontSave,
                _ => return true,
            };
            if !*repeat {
                save_choice.get_or_insert(answer);
            }
            false
        }));
    }
    let window_id = egui::Id::unique("dialog").with(&d.name);''')
replace(save_prompt, 'd.values.get("title").and_then(Json::as_str).unwrap_or("this workbook")',
        'd.values.get("title").and_then(Json::as_str).unwrap_or_else(|| app.ui.language.tr("this workbook"))')
replace(save_prompt, '                    let quitting = d.values.get("quit").and_then(Json::as_bool) == Some(true);\n', '')
replace(save_prompt, '''                            if ui.button(label).clicked() && app.answer_save_changes(answer, quitting, ui.ctx()) {
                                open = false;
                            }''',
        '''                            if ui.button(app.ui.language.tr(label)).clicked() {
                                save_choice.get_or_insert(answer);
                            }''')
# Dispatch once after the existing Escape and window-close cancellation path.
replace(save_prompt, '    if confirm && d.name == "insertPicture" && d.view_target != app.view_key() {',
        '''    if open && let Some(answer) = save_choice {
        let quitting = d.values.get("quit").and_then(Json::as_bool) == Some(true);
        if app.answer_save_changes(answer, quitting, ctx) {
            open = false;
        }
    }
    if confirm && d.name == "insertPicture" && d.view_target != app.view_key() {''')


# Grid #5757, #5853, #5933 and #1131. Validate before the engine removes
# any cells or adds a history entry. Keep explicit paste across workbooks.
from pathlib import Path
logic=repo / 'crates/engine/src'
(logic / 'folio_clipboard.rs').write_bytes(Path(__file__).with_name('grid_clipboard.rs').read_bytes())
replace(logic / 'lib.rs','mod clip_html;', 'mod clip_html;\nmod folio_clipboard;')
mark='        if spec.journal && result.is_ok() && self.journal_paused == 0 {'
replace(logic / 'lib.rs',mark,'''        if result.is_ok() && !query {
            if let Some((uid, old, _)) = before.as_ref() {
                self.folio_check_copy(*uid, old);
            }
        }
''' + mark)
# After the source identity and in-place checks, before the first write.
mark='    let revision = d.revision;\n    let before = (d.wb.clone(), d.selection.clone());\n    // Inside an undo group'
replace(logic / 'cmd/sheet.rs',mark,'''    if cut {
        crate::folio_clipboard::check_move(&d.wb, clip.sheet, clip.selected, None)?;
    }
''' + mark)
mark='            let dest = RangeRef::new(at, end);'
replace(logic / 'cmd/edit/paste_special.rs', mark, mark + '''
            crate::folio_clipboard::check_move(&s.doc()?.wb, src_index, src, Some((dest_sheet, dest)))?;''')
for path in ['grid/keyboard.rs','grid/show.rs','tabs.rs']:
    replace(ui / path, 'app.session.clipboard.is_some()', 'app.session.folio_copy_active()')

# Imported workbook metadata that must survive a save from both Studio and
# the headless engine. These edits are tied to the pinned Grid sources.
model = repo / "crates/model/src"
xlsx = repo / "crates/xlsx/src"
reader, writer = xlsx / "sheet_read.rs", xlsx / "sheet_write.rs"
sheet = model / "sheet.rs"

# Grid #5356. Sparse cells alone cannot describe an imported table's
# trailing fields. Use its parsed width for both raw and displayed CSV/TSV.
csv = xlsx / "csv.rs"
replace(csv, '        // A blank line is an empty row.', '''        let width = rec.len().min(MAX_COLS as usize) as u32;
        sheet.delimited_shape = Some((row + 1, width.max(sheet.delimited_shape.map_or(0, |(_, n)| n))));
        // A blank line is an empty row.''')
replace(csv, '    let Some(r) = sheet.used_range() else { return Ok(Vec::new()) };',
'''    let (imported_rows, width) = sheet.delimited_shape.unwrap_or_default();
    let (last_row, last_col) = match sheet.used_range() {
        Some(r) => (r.end.row, r.end.col.max(width.saturating_sub(1))),
        None if imported_rows > 0 && width > 0 => (imported_rows - 1, width - 1),
        None => return Ok(Vec::new()),
    };''')
replace(csv, 'let cols = (r.end.col + 1).max(min_columns);','let cols = (last_col + 1).max(min_columns);')
replace(csv, 'let rows = u64::from(r.end.row) + 1;','let rows = u64::from(last_row) + 1;')
replace(csv, '    for row in 0..=r.end.row {', '    for row in 0..=last_row {')
replace(sheet, '    pub freeze: Option<(u32, u32)>,','    pub freeze: Option<(u32, u32)>,\n    #[serde(skip)]\n    pub delimited_shape: Option<(u32, u32)>,')
replace(sheet, '            freeze: None,','            freeze: None,\n            delimited_shape: None,')

# Files opened as bytes have no writable filesystem path. An empty file or
# a workbook containing only drawings is still a document the user opened.
replace(logic / "cmd/file.rs",
        'd.path.is_none() && !d.is_dirty() && d.undo.is_empty() && d.wb.sheets.iter().all',
        'd.path.is_none() && d.wb.source_path.is_none() && d.trust == crate::Trust::Local\n'
        '            && !d.is_dirty() && d.undo.is_empty() && d.redo.is_empty() && d.wb.sheets.iter().all')
with (logic / "tests.rs").open("a", encoding="utf-8") as out:
    out.write(r'''
#[test]
fn folio_empty_byte_import_replaces_only_the_untouched_starting_document() {
    let mut s = s();
    let bytes = s.execute("file.saveBytes", json!({"format":"xlsx"})).unwrap();
    for (i, title) in ["앞.xlsx", "뒤.xlsx", "옆.xlsx"].iter().enumerate() {
        s.execute("file.open", json!({"name":title, "base64":bytes["base64"]})).unwrap();
        assert_eq!(s.documents().len(), i + 1);
        assert_eq!(s.documents()[0].title, "앞.xlsx");
        assert_eq!(&s.active().unwrap().title, *title);
    }
}

#[test]
fn folio_open_keeps_a_blank_workbook_with_redo_history() {
    let mut s = s();
    let bytes = s.execute("file.saveBytes", json!({"format":"xlsx"})).unwrap();
    s.execute("cell.set", json!({"cell":"A1","input":"이력"})).unwrap();
    s.execute("edit.undo", json!({})).unwrap();
    s.execute("file.open", json!({"name":"새 파일.xlsx", "base64":bytes["base64"]})).unwrap();
    assert_eq!(s.documents().len(), 2);
    assert!(!s.documents()[0].redo.is_empty());
}
''')

# Grid #5942. A no-op replace must not mark a document dirty or erase redo.
find = logic / "cmd/edit/find.rs"
replace(find, '    let mut skipped = 0usize;', '    let unchanged = s.doc()?.wb.clone();\n    let mut skipped = 0usize;')
replace(find, '                total = total.saturating_add(new.len());',
             '                if new == text { continue; }\n                total = total.saturating_add(new.len());')
replace(find, '    if skipped > 0 {', '''    if n == 0 {
        s.doc_mut()?.wb = unchanged;
    }
    if skipped > 0 {''')

# Grid #5610. Recompute row height only for changes that influence the
# fit calculation. Do not collapse imported tall rows on a mere alignment.
fmt = logic / 'cmd/format.rs'
replace(fmt, '/// Applies `f` to the style of every targeted cell (whole rows/columns set the line format too).',
'''fn folio_needs_fit(a: &Style, b: &Style) -> bool {
    a.font.size != b.font.size || a.align.wrap != b.align.wrap ||
        (b.align.wrap && (a.font.bold != b.font.bold || a.num_fmt != b.num_fmt))
}

/// Applies `f` to the style of every targeted cell (whole rows/columns set the line format too).''')
replace(fmt, '''                    guard_flags!(*st, new);
                    cx.sheet_mut(sheet)?.set_style(*c, new);
                }
                // Formatting touched these cells: re-fit their rows (Excel auto-fits).
                cx.fit_rows.extend(cells.iter().map(|(c, _)| (sheet, c.row)));''',
'''                    guard_flags!(*st, new);
                    if *st != new && folio_needs_fit(cx.wb.styles.get(*st), cx.wb.styles.get(new)) {
                        cx.fit_rows.push((sheet, c.row));
                    }
                    cx.sheet_mut(sheet)?.set_style(*c, new);
                }''')
replace(fmt, '''            if r.height() <= 100_000 {
                cx.fit_rows.extend((r.start.row..=r.end.row).map(|row| (sheet, row)));
            }
            for c in r.iter() {''','''            let mut fitted = None;
            for c in r.iter() {''')
replace(fmt, '''                    guard_flags!(st, new);
                    cx.sheet_mut(sheet)?.set_style(c, new);''','''                    guard_flags!(st, new);
                    if r.height() <= 100_000 && fitted != Some(c.row) && folio_needs_fit(cx.wb.styles.get(st), cx.wb.styles.get(new)) {
                        cx.fit_rows.push((sheet, c.row));
                        fitted = Some(c.row);
                    }
                    cx.sheet_mut(sheet)?.set_style(c, new);''')

# Folio provides a stdio MCP server, not a live window control port.
section(ui / "dialogs/show.rs", '                    ui.monospace("gridcraft --control 7979',
        '                }\n                "about" => about', '''                    ui.label(app.ui.language.tr("In your working folder, check the connection settings for read-only access."));
                    ui.monospace("folio mcp-config --root . --read-only");
                    ui.add_space(4.0);
                    ui.label(app.ui.language.tr("If you allow editing, changes are saved to a new file. The original stays intact."));
''')

from frame.host_language import apply_captions
apply_captions(ui, "grid")

# In radio buttons the first string is the persisted choice, the second its
# caption. Matching both prevents translating any saved action or range key.
for key, english, korean in (
    ("macro", "Run a macro", "매크로 실행"),
    ("command", "Run a command", "명령 실행"),
    ("selection", "The selection when the button is pressed", "버튼을 누를 때 선택한 범위"),
    ("fixed", "Always this range:", "항상 지정한 범위"),
):
    prefix = '"' + key + '".to_string(), '
    replace(ui / "control_ui.rs", prefix + '"' + english + '"',
            prefix + 'if crate::folio_english() { "' + english + '" } else { "' + korean + '" }')

# Labels passed via helper closures and conditional expressions do not go
# through egui's direct button/label calls. Preserve all command keys.
for path, english, korean in (
    ("dialogs/charts.rs", "Chart data range:", "차트 데이터 범위"),
    ("dialogs/charts.rs", "Horizontal (Category) Axis Labels:", "가로축 항목 이름"),
    ("panes.rs", "Reopen", "다시 열기"),
    ("panes.rs", "Resolve", "해결"),
    ("macro_editor.rs", "Change the command", "명령 바꾸기"),
    ("macro_editor.rs", "Add a step", "단계 추가"),
):
    replace(ui / path, '"' + english + '"',
            'if crate::folio_english() { "' + english + '" } else { "' + korean + '" }')
replace(ui / "backstage.rs",
        "\"Exporting needs a file picker, which this window doesn't have.\".into()",
        '(if crate::folio_english() { "This window cannot show the file picker." } else { "이 창에서는 내보낼 파일을 선택할 수 없습니다." }).into()')



# Explicit destinations arrive from Folio's command palette and editor
# automation. Their input is typed at the start of the first requested area,
# independent of a stale cursor on another sheet. Keyboard fill without a
# destination keeps using the active cell, including a backwards selection.
replace(repo / "crates/engine/src/cmd/edit/cell.rs",
        "    let origin = s.doc()?.selection.active;",
        """    let origin = if str_param(p, "range").or_else(|| str_param(p, "cell")).is_some() {
        ranges.first().ok_or_else(|| bad("range.fill", "missing destination"))?.start
    } else {
        s.doc()?.selection.active
    };""")
with (repo / "crates/engine/src/tests.rs").open("a", encoding="utf-8") as out:
    out.write(r'''
#[test]
fn folio_explicit_fill_starts_at_the_destination_and_tracks_moved_cells() {
    let mut s = s();
    s.execute("range.setValues", json!({"range":"M5", "values":[[4,750],[5,900]]})).unwrap();
    s.execute("selection.set", json!({"cell":"A3"})).unwrap();
    s.execute("range.fill", json!({"range":"O5:O6","input":"=M5*N5"})).unwrap();
    s.execute("cell.set", json!({"cell":"P5","input":"=SUM(O5:O6)"})).unwrap();
    assert_eq!(v(&s, "O5"), Value::Number(3000.0));
    assert_eq!(v(&s, "O6"), Value::Number(4500.0));
    assert_eq!(v(&s, "P5"), Value::Number(7500.0));
    s.execute("range.move", json!({"range":"M4:O6","to":"M8"})).unwrap();
    s.execute("cell.set", json!({"cell":"N10","input":"1000"})).unwrap();
    assert_eq!(v(&s, "P5"), Value::Number(8000.0));
    s.execute("edit.undo", json!({})).unwrap();
    assert_eq!(v(&s, "P5"), Value::Number(7500.0));
    s.execute("edit.redo", json!({})).unwrap();
    assert_eq!(v(&s, "P5"), Value::Number(8000.0));
    assert_matches_full_recalc(&s);
}

#[test]
fn folio_fill_respects_mixed_refs_cell_alias_and_active_end_of_selection() {
    let mut s = s();
    s.execute("range.setValues", json!({"range":"A1","values":[[1,2],[10,20],[100,200]]})).unwrap();
    s.execute("selection.set", json!({"cell":"Z9"})).unwrap();
    s.execute("range.fill", json!({"cell":"C2","input":"=B1"})).unwrap();
    assert_eq!(v(&s, "C2"), Value::Number(2.0));
    s.execute("range.fill", json!({"range":"E2:F3","input":"=$A2+A$1"})).unwrap();
    assert_eq!(v(&s, "E2"), Value::Number(11.0));
    assert_eq!(v(&s, "F3"), Value::Number(102.0));
    s.execute("selection.set", json!({"range":"D1:D3"})).unwrap();
    s.doc_mut().unwrap().selection.active = CellRef::parse("D3").unwrap();
    s.execute("range.fill", json!({"input":"=A3"})).unwrap();
    assert_eq!(v(&s, "D1"), Value::Number(1.0));
    assert_eq!(v(&s, "D3"), Value::Number(100.0));
    assert_matches_full_recalc(&s);
}
''')

# Match the main editor's default on newly authored comments and revisions.
# Imported authors and user-specified settings must remain untouched.
replace(repo / "crates/engine/src/lib.rs",
        'user_name: "GridCraft User".into(),',
        'user_name: "사용자".into(),')

# Choose localized defaults only in the interactive editor. Templates,
# imports and names from commands are document content. The headless adapter
# stays compatible with callers using Sheet1 as the initial address.
replace(logic / "lib.rs", "pub struct Session {\n    docs: Vec<DocState>,", """pub struct Session {
    pub folio_korean_sheets: bool,
    docs: Vec<DocState>,""")
replace(logic / "lib.rs", "    /// A new blank workbook titled `BookN`.", '''    fn folio_free_sheet_name(&self, wb: &Workbook) -> String {
        if !self.folio_korean_sheets { return wb.next_sheet_name(); }
        (1..=wb.sheets.len() + 1)
            .map(|n| format!("시트{n}"))
            .find(|name| wb.sheet_index(name).is_none())
            .unwrap_or_else(|| wb.next_sheet_name())
    }
    /// A new blank workbook titled `BookN`.''')
replace(logic / "lib.rs", "        wb.region = self.region();\n        wb.props.author = self.prefs.user_name.clone();", '''        if self.folio_korean_sheets {
            Arc::make_mut(&mut wb.sheets[0]).name = "시트1".into();
        }
        wb.region = self.region();
        wb.props.author = self.prefs.user_name.clone();''')
replace(logic / "lib.rs", "let name = wb.next_sheet_name();", "let name = self.folio_free_sheet_name(&wb);")
replace(logic / "cmd/sheet/tabs.rs", "None => s.doc()?.wb.next_sheet_name(),", "None => s.folio_free_sheet_name(&s.doc()?.wb),")
replace(repo / "apps/gridcraft-web/src/web.rs", "                    let mut session = Session::new();",
        "                    let mut session = Session::new();\n                    session.folio_korean_sheets = true;")
with (logic / "tests.rs").open("a", encoding="utf-8") as out:
    out.write('''
#[test]
fn folio_korean_sheet_defaults_are_opt_in_and_do_not_rename_supplied_sheets() {
    let mut cli = Session::new();
    cli.new_workbook();
    assert_eq!(cli.doc().unwrap().wb.sheets[0].name, "Sheet1");
    let mut s = Session::new();
    s.folio_korean_sheets = true;
    s.prefs.sheets_in_new_workbook = 2;
    s.new_workbook();
    s.execute("home.insertSheet", json!({"name":"Sheet1"})).unwrap();
    s.execute("home.insertSheet", json!({"name":"시트4"})).unwrap();
    s.execute("home.insertSheet", json!({})).unwrap();
    let wb = &s.doc().unwrap().wb;
    assert_eq!(wb.sheets.len(), 5);
    for name in ["시트1", "시트2", "시트3", "시트4", "Sheet1"] {
        assert!(wb.sheet_index(name).is_some(), "{name}");
    }
}
''')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", '    if let Err(error) = install_with(ctx, ShellInfo::default(), Arc::new(',
        '    let shell = ShellInfo::default();\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft_host::target::Os::of_egui(ctx.os()));\n    if let Err(error) = install_with(ctx, shell, Arc::new(')

# Generated reports use the same automatic sheet names as the tab strip.
# Persist headings as workbook captions so importing a report never rewrites it.
create = logic / "cmd/pivot/create.rs"
fields = logic / "cmd/pivot/fields.rs"
for source in ["cmd/analysis.rs", "cmd/forecast.rs"]:
    replace(logic / source, "d.wb.next_sheet_name()", "s.folio_free_sheet_name(&d.wb)")
replace(create, "fn next_pivot_name(wb: &Workbook)", "fn next_pivot_name(wb: &Workbook, korean: bool)")
replace(create, 'format!("PivotTable{n}")', 'if korean { format!("피벗테이블{n}") } else { format!("PivotTable{n}") }')
replace(create, "next_pivot_name(&s.doc()?.wb)", "next_pivot_name(&s.doc()?.wb, s.folio_korean_sheets)")
replace(create, "fn insert_sheet_before_active(cx: &mut Ctx)", "fn insert_sheet_before_active(cx: &mut Ctx, nm: String)")
replace(create, "    let nm = cx.wb.next_sheet_name();\n", "")
replace(create, '    let filters = field_list(p.get("filters"));', '''    let filters = field_list(p.get("filters"));
    let korean = s.folio_korean_sheets;
    let sheet_name = s.folio_free_sheet_name(&s.doc()?.wb);''')
replace(create, '    let count = records.len();', '''    let count = records.len();
    let sheet_name = s.folio_free_sheet_name(&s.doc()?.wb);''')
for var in ["at", "si"]:
    replace(create, f"let {var} = insert_sheet_before_active(cx);",
            f"let {var} = insert_sheet_before_active(cx, sheet_name.clone());")
replace(create, '''        pt.row_header_caption = str_param(p, "rowHeaderCaption").map(str::to_owned);
        pt.grand_total_caption = str_param(p, "grandTotalCaption").map(str::to_owned);''', '''        let caption = |key: &str, default: &str| {
            str_param(p, key).map(str::to_owned).or_else(|| korean.then(|| default.to_owned()))
        };
        pt.row_header_caption = caption("rowHeaderCaption", "행 레이블");
        pt.col_header_caption = caption("colHeaderCaption", "열 레이블");
        pt.grand_total_caption = caption("grandTotalCaption", "총합계");
        pt.data_caption = caption("dataCaption", "값");''')
for func in ["add_field", "calculated_field", "move_field"]:
    signature = f"pub(super) fn {func}(s: &mut Session, p: &Json) -> Result<Json> {{"
    replace(fields, signature, signature + "\n    let korean = s.folio_korean_sheets;")
replace(fields, "pub(super) struct AreaPlacement<'a> {", "pub(super) struct AreaPlacement<'a> {\n    pub(super) korean: bool,")
replace(fields, "let AreaPlacement { cmd, field", "let AreaPlacement { korean, cmd, field")
for src, count in [(fields, 3), (create, 2)]:
    contents = src.read_text()
    if contents.count("AreaPlacement { cmd:") != count:
        raise ValueError("Review generated pivot field names")
    src.write_text(contents.replace("AreaPlacement { cmd:", "AreaPlacement { korean, cmd:"))
replace(fields, 'fn auto_name(f: PivotFunc, field: &str) -> String {', '''fn auto_name(f: PivotFunc, field: &str, korean: bool) -> String {
    if korean {
        let title = match f {
            PivotFunc::Sum => "합계", PivotFunc::Average => "평균",
            PivotFunc::Count => "개수", PivotFunc::CountNumbers => "숫자 개수",
            PivotFunc::Max => "최대값", PivotFunc::Min => "최소값",
            PivotFunc::DistinctCount => "고유 개수", PivotFunc::Product => "곱",
            PivotFunc::StdDev => "표준편차", PivotFunc::StdDevP => "모표준편차",
            PivotFunc::Var => "분산", PivotFunc::VarP => "모분산",
        };
        return format!("{field} {title}");
    }''')
replace(fields, "_ => auto_name(f, &field),", "_ => auto_name(f, &field, korean),")
replace(fields, '''            if is_auto(&auto_name(cur.func, &cur.source_col)) || legacy {
                v.name = unique_value_name(pt, &auto_name(f, &cur.source_col), Some(i));''', '''            let korean = is_auto(&auto_name(cur.func, &cur.source_col, true));
            if korean || is_auto(&auto_name(cur.func, &cur.source_col, false)) || legacy {
                v.name = unique_value_name(pt, &auto_name(f, &cur.source_col, korean), Some(i));''')
with (logic / 'cmd/pivot/tests.rs').open('a', encoding='utf-8') as out:
    out.write('''
#[test]
fn folio_pivot_captions_and_totals_survive_xlsx_and_refresh() {
    let mut s = store_sales();
    s.folio_korean_sheets = true;
    s.execute("selection.set", json!({"range":"A1:B4"})).unwrap();
    let r = s.execute("insert.pivotTable", json!({"rows":["Store"],"values":["Sales"]})).unwrap();
    assert_eq!(r["sheet"], "시트1");
    assert_eq!(r["name"], "피벗테이블1");
    assert_eq!(text(&s, "A3"), "행 레이블");
    assert_eq!(text(&s, "B3"), "Sales 합계");
    assert_eq!(text(&s, "A7"), "총합계");
    assert_eq!(val(&s, "B7"), Value::Number(60.0));
    let bytes = crate::io::save_bytes(&s.doc().unwrap().wb, "report.xlsx").unwrap();
    let mut back = Session::new();
    back.execute("file.open", json!({"name":"report.xlsx","base64":crate::io::base64_encode(&bytes)})).unwrap();
    back.execute("pivot.valueSettings", json!({"pivot":"피벗테이블1","index":0,"func":"average"})).unwrap();
    back.execute("pivot.refresh", json!({"pivot":"피벗테이블1"})).unwrap();
    assert_eq!(text(&back, "B3"), "Sales 평균");
    assert_eq!(text(&back, "A7"), "총합계");
    assert_eq!(val(&back, "B7"), Value::Number(20.0));
    assert_eq!(back.doc().unwrap().wb.sheets[1].name, "Sheet1");
}

#[test]
fn folio_pivot_preserves_custom_report_captions() {
    let mut s = store_sales();
    s.folio_korean_sheets = true;
    s.execute("selection.set", json!({"range":"A1:B4"})).unwrap();
    s.execute("insert.pivotTable", json!({"rows":["Store"],"name":"BranchStats",
        "values":[{"field":"Sales","name":"Revenue"}],"rowHeaderCaption":"Branch",
        "grandTotalCaption":"Overall"})).unwrap();
    s.execute("pivot.valueSettings", json!({"pivot":"BranchStats","index":0,"func":"average"})).unwrap();
    assert_eq!(text(&s, "A3"), "Branch");
    assert_eq!(text(&s, "B3"), "Revenue");
    assert_eq!(text(&s, "A7"), "Overall");
}
''')


# An imported header can be in a different Unicode representation from text
# typed in Folio. Prioritize the original exact header, only fold a unique
# fallback, and keep the workbook's spelling for cache and report references.
replace(logic.parent / 'Cargo.toml', 'unicode-segmentation = "=1.13.3"',
        'unicode-normalization = "=0.1.26"\nunicode-segmentation = "=1.13.3"')
marker = ' "unicode-segmentation",\n "url",\n "web-time",\n "zip",\n]\n\n[[package]]\nname = "gridcraft-formula"'
replace(repo / 'Cargo.lock', marker, ' "unicode-normalization",\n' + marker)
replace(logic / 'pivot.rs', 'impl Source {', '''pub(crate) fn folio_header_key(name: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    name.trim().nfc().collect::<String>().to_lowercase()
}

impl Source {''')
replace(logic / 'pivot.rs',
        'let mut found = self.headers.iter().enumerate().filter(|(_, h)| h.trim().to_lowercase() == name.trim().to_lowercase());',
        '''let key = folio_header_key(name);
            let mut found = self.headers.iter().enumerate().filter(|(_, h)| folio_header_key(h) == key);''')
replace(fields, 'let key = field.trim().to_lowercase();', 'let key = pv::folio_header_key(field);')
replace(fields, 'filter(|n| n.trim().to_lowercase() == key)', 'filter(|n| pv::folio_header_key(n) == key)')
with (logic / 'cmd/pivot/tests.rs').open('a', encoding='utf-8') as out:
    out.write(r'''
#[test]
fn folio_pivot_uses_original_header_for_canonically_equivalent_name() {
    use unicode_normalization::UnicodeNormalization;
    for (source, query) in [("항목", "항목".nfd().collect::<String>()), ("항목", "항목".to_owned())] {
        let mut s = store_sales();
        s.folio_korean_sheets = true;
        let amount = if source == "항목" { "금액" } else { "금액" };
        let value = if amount == "금액" { "금액" } else { "금액" };
        s.execute("range.setValues", json!({"range":"A1","values":[[source, amount]]})).unwrap();
        s.execute("selection.set", json!({"range":"A1:B4"})).unwrap();
        s.execute("insert.pivotTable", json!({"rows":[query],"values":[{"field":value,"func":"sum"}]})).unwrap();
        assert_eq!(val(&s, "B7"), Value::Number(60.0));
        let bytes = crate::io::save_bytes(&s.doc().unwrap().wb, "report.xlsx").unwrap();
        let mut back = Session::new();
        back.execute("file.open", json!({"name":"report.xlsx","base64":crate::io::base64_encode(&bytes)})).unwrap();
        back.execute("pivot.refresh", json!({"pivot":"피벗테이블1"})).unwrap();
        assert_eq!(val(&back, "B7"), Value::Number(60.0));
        let src = crate::pivot::read_source(&back.doc().unwrap().wb, "Sheet1!A1:B4", 0).unwrap();
        assert_eq!(src.headers, [source, amount]);
    }
}

#[test]
fn folio_pivot_exact_match_wins_over_equal_spelling_and_ambiguous_fallback_is_refused() {
    let mut s = store_sales();
    s.execute("range.setValues", json!({"range":"A1","values":[["금액","금액"]]})).unwrap();
    let src = crate::pivot::read_source(&s.doc().unwrap().wb, "A1:B4", 0).unwrap();
    assert_eq!(src.col("금액"), Some(0));
    assert_eq!(src.col("금액"), Some(1));
    assert_eq!(src.col(" 금액 "), None);
}
''')


# Use the host's Korean defaults only for generated captions. A title supplied
# by the caller (including an empty one) is still the caller's chart data.
replace(logic / "cmd/insert/chart.rs", 'Some("Chart Title".into())',
        'Some(if s.folio_korean_sheets { "차트 제목" } else { "Chart Title" }.into())')
replace(logic / "cmd/pivot/charts.rs",
        '_ => Some(if series.len() == 1 { "Total".to_string() } else { "Chart Title".to_string() }),',
        '''_ if s.folio_korean_sheets => Some(if series.len() == 1 { "합계" } else { "차트 제목" }.into()),
        _ => Some(if series.len() == 1 { "Total".to_string() } else { "Chart Title".to_string() }),''')
chart = logic / "cmd/extra/chart.rs"
for command in ("add_element", "quick_layout"):
    signature = f"pub(super) fn {command}(s: &mut Session, p: &Json) -> Result<Json> {{"
    replace(chart, signature, signature + '\n    let ko = s.folio_korean_sheets;')
replace(chart, 'Some("Chart Title".into())', 'Some(if ko { "차트 제목" } else { "Chart Title" }.into())')
text = chart.read_text()
if text.count('"Axis Title".into()') != 4:
    raise ValueError("Review automatic horizontal and vertical axis captions")
chart.write_text(text.replace('"Axis Title".into()', 'if ko { "축 제목" } else { "Axis Title" }.into()'))
# Resolve only unnamed series at display time, never a user label. Each WebView
# has its own WebAssembly instance. Headless sessions keep their prior fallback.
chart_src = repo / "crates/chart/src"
with (chart_src / "lib.rs").open("a") as out:
    out.write('''
static FOLIO_KOREAN_LABELS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
#[doc(hidden)]
pub fn folio_chart_language(korean: bool) {
    FOLIO_KOREAN_LABELS.store(korean, std::sync::atomic::Ordering::Relaxed);
}
#[doc(hidden)]
pub fn folio_series_caption(number: impl std::fmt::Display) -> String {
    if FOLIO_KOREAN_LABELS.load(std::sync::atomic::Ordering::Relaxed) {
        format!("계열 {number}")
    } else {
        format!("Series {number}")
    }
}
''')
for relative in ("panes.rs", "dialogs/charts.rs"):
    before = 'Series {}' if relative == 'panes.rs' else 'Series{}'
    replace(ui / relative, 'format!("' + before + '", i + 1)', 'gridcraft_chart::folio_series_caption(i + 1)')
replace(chart_src / "resolve.rs", 'format!("Series{}", i + 1)', 'crate::folio_series_caption(i + 1)')


from frame.host_language import install as bind_language
bind_language(repo, "grid", replace)

web = repo / "apps/gridcraft-web/src/web.rs"
replace(web, "session.folio_korean_sheets = true;", "session.folio_korean_sheets = !gridcraft_ui_egui::folio_english();")
replace(web, 'if query_param("lang").as_deref()==Some("ko") && gridcraft_ui_egui::OFFICER_FONT.get().is_some() {',
        """if gridcraft_ui_egui::folio_english() {
                        app.ui.language=gridcraft_ui_egui::i18n::Language::En;
                    } else if gridcraft_ui_egui::OFFICER_FONT.get().is_some() {""")

# A host language is transient. Only a choice made in Grid pins the language.
replace(ui / "lib.rs", "pub struct SheetApp {", """pub struct SheetApp {
    pub folio_follow_language: bool,""")
replace(ui / "app.rs", "ui: UiState::default(),", """ui: UiState::default(),
            folio_follow_language: false,""")
replace(ui / "app.rs", "impl SheetApp {", """impl SheetApp {
    pub fn folio_apply_language(&mut self, language: i18n::Language) {
        let korean = language == i18n::Language::Ko;
        crate::FOLIO_ENGLISH.store(!korean, std::sync::atomic::Ordering::Relaxed);
        // Used when creating new sheets and charts. Existing names are kept.
        self.session.folio_korean_sheets = korean;
        gridcraft_chart::folio_chart_language(korean);
        if self.ui.language != language {
            self.ui.language = language;
            self.chart_cache.get_mut().unwrap_or_else(std::sync::PoisonError::into_inner).clear();
        }
    }
""")
commands = ui / "app/commands.rs"
for choice in ("l", "i18n::Language::En", "i18n::Language::Ja"):
    indent = " " * (24 if choice == "l" else 16)
    previous = f"self.ui.language = {choice};\n"
    if choice == "l":
        previous += indent + "// Chart text is translated: cached primitives hold the old language.\n"
    previous += indent + "self.chart_cache.get_mut().unwrap_or_else(std::sync::PoisonError::into_inner).clear();"
    replace(commands, previous, f"self.folio_follow_language = false;\n{indent}self.folio_apply_language({choice});")

prefs = web.with_name("prefs.rs")
replace(prefs, "let readable = |s: &&str|", """app.folio_follow_language = true;
    let readable = |s: &&str|""")
replace(prefs, "let language = gridcraft_ui_egui::i18n::saved_language(&json).unwrap_or(app.ui.language);",
        """let saved = gridcraft_ui_egui::i18n::saved_language(&json);
        app.folio_follow_language = saved.is_none();
        let language = saved.unwrap_or(app.ui.language);""")
replace(prefs, "if let Some(s) = prefs.filter(readable)", """app.folio_apply_language(app.ui.language);
    if let Some(s) = prefs.filter(readable)""")
replace(prefs, "serde_json::to_string(&app.ui)", "folio_ui_json(app)")
replace(prefs, "impl PrefsSync {", """fn folio_ui_json(app: &SheetApp) -> Result<String, serde_json::Error> {
    if !app.folio_follow_language {
        return serde_json::to_string(&app.ui);
    }
    let mut ui = serde_json::to_value(&app.ui)?;
    if let Some(fields) = ui.as_object_mut() {
        fields.remove("language");
    }
    serde_json::to_string(&ui)
}

impl PrefsSync {""")
