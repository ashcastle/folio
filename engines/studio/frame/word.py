"""Folio supplies the title, file commands and list of open documents."""
replace(repo / "apps/wordcraft-web/src/web.rs", "app.session.set_document(doc);", """app.session.set_document(doc);
                        if app.session.is_untouched_blank() {
                            app.session.mark_saved(None);
                        }""")
replace(ui / "app/frame.rs", '            .title_bar_if(mode != craft::ui::shell::ScreenMode::Focus, WordApp::title_bar_slot_version, chrome::title_bar::show)\n', '')
replace(ui / "ribbon.rs", 'let mut names: Vec<(String, bool)> = vec![("File".to_string(), false)];',
        'let mut names: Vec<(String, bool)> = Vec::new();')
replace(ui / "ribbon.rs", 'names.insert(1.min(names.len()),', 'names.insert(0,')
replace(ui / "documents.rs", 'pub(crate) fn show_document(&mut self, id: u64)',
        'pub fn show_document(&mut self, id: u64)')

# File actions are supplied by Folio. Retain the document-specific tasks.
replace(ui / "backstage.rs", "    for (id, name, icon) in PAGES {",
        '    for (id, name, icon) in PAGES {\n        if matches!(id,"home"|"open"|"save"|"saveAs"|"close"){continue;}')
replace(ui / "backstage.rs", "    let show_discord = app.ui.show_discord;", "    let show_discord = false;")

# Use the print page's display labels, without translating setting values.
import json
words = {
    "Auto orientation":"자동 방향", "Portrait":"세로", "Landscape":"가로",
    "Pages per sheet":"한 장에 인쇄할 쪽 수", "Scale to paper size":"용지 크기에 맞춤",
    "No Scaling":"크기 조정 안 함", "Booklet (left binding)":"소책자 (왼쪽 제본)",
    "Booklet (right binding)":"소책자 (오른쪽 제본)", "Sheet {page} of {pages}":"{page} / {pages}장",
    "Next sheet":"다음 장", "Previous sheet":"이전 장", "Collate copies":"한 부씩 인쇄",
    "Advanced Properties…":"고급 속성…", "Browse in WordCraft…":"파일 찾아보기…",
    "Missing fonts":"대체 글꼴", "Not installed — shown as":"원래 글꼴 → 대체 글꼴",
    "Shown in substitute fonts. Click for details.":"설치되지 않은 글꼴과 대신 적용한 글꼴을 확인합니다.",
    "Applies the next time WordCraft starts.":"다시 시작하면 적용됩니다.",
    "AutoSave documents you have saved in WordCraft":"이미 저장한 문서의 변경 사항 자동 저장",
    "Make WordCraft the default for Word documents…":"Word 문서의 기본 앱으로 설정…",
    "Show the Start screen when WordCraft starts":"편집기를 열 때 시작 화면 표시",
    "No other WordCraft windows are open.":"열려 있는 다른 문서 창이 없습니다.",
    "Open a file with WordCraft's own browser when the system file dialog doesn't appear.":"파일 대화 상자가 열리지 않을 때 문서를 찾아 엽니다.",
    "Studio handout":"수업 자료","WordCraft document":"워드 문서",
    "To open Word documents with WordCraft by default: select one in Finder, choose File › Get Info, pick WordCraft under Open with, then click Change All.":"Finder에서 문서를 선택한 후 정보 가져오기의 ‘다음으로 열기’에서 Folio를 선택하세요. 같은 형식에 모두 적용하려면 ‘모두 변경’을 누르세요.",
    "On: WordCraft opens on File › Home, with a blank document, the templates and your recent documents. Off: it opens a blank document.":"이 옵션을 켜면 빈 문서, 서식 파일 및 최근 문서를 선택할 수 있습니다. 끄면 빈 문서로 시작합니다.",
    "New documents will use WordCraft's built-in formatting. Your saved defaults can't be recovered. Reset?":"새 문서에 기본 서식을 적용합니다. 저장해 둔 기본값은 복구할 수 없습니다. 초기화할까요?",
    "{language}: WordCraft doesn't check spelling or grammar in this language yet.":"{language}의 맞춤법과 문법 검사는 아직 지원하지 않습니다.",
    "The spelling and hyphenation data WordCraft uses, and their licences.":"맞춤법과 하이픈 연결에 쓰는 데이터 및 라이선스입니다.",
    "Every command is available to scripts and AI agents: run `wordcraft-cli mcp` for an MCP server, or start the app with `--control <port>` for the JSON control channel.": "AI 도구에서 문서 파일을 읽으려면 작업 폴더에서 folio mcp-config --root . --read-only 명령으로 연결 설정을 확인하세요. 편집을 허용하면 원본을 유지하고 결과를 새 파일로 저장합니다.",
    "No spelling dictionary for {language} is installed, so it isn't checked. WordCraft looks for the Hunspell dictionary {name} in the WORDCRAFT_DICTIONARIES folder and in the usual system locations.": "{language} 맞춤법 사전이 없습니다. {name} 사전을 설치한 후 다시 시도하세요.",
    "Researcher needs an online service; WordCraft keeps your documents offline.": "조사 도우미는 온라인 서비스가 필요합니다. 이 편집기는 문서를 기기에서 처리합니다.",
    "WordCraft":"문서 교정","About WordCraft":"문서 교정 정보",
    "Then add it to WordCraft":"다운로드한 글꼴 추가",
    "Send the document straight to the system print dialog, or save a copy in another format below.":"인쇄할 쪽과 매수를 선택하세요.",
    "Save a copy in another format. Printing goes through a PDF you can print from any viewer.":"인쇄할 쪽을 PDF로 저장하세요.",
    "Save these pages as PDF…":"선택한 쪽을 PDF로 저장…"
}
from frame.labels import catalog, translate_at
words.update(catalog("word"))
marker = "pub fn tr(lang: Lang, s: &str) -> &str {"
# Retain the source keys, shortcuts, template names and spelling dictionary IDs.
english = {
    "Browse in WordCraft…": "Browse files…",
    "Open a file with WordCraft's own browser when the system file dialog doesn't appear.":
        "Browse files here if the system file dialog does not open.",
    "AutoSave documents you have saved in WordCraft": "Automatically save changes to previously saved documents",
    "Show the Start screen when WordCraft starts": "Show the start screen when the editor opens",
    "On: WordCraft opens on File › Home, with a blank document, the templates and your recent documents. Off: it opens a blank document.":
        "Choose a blank document, a template or a recent document at startup. Turn this off to start with a blank document.",
    "No other WordCraft windows are open.": "No other document windows are open.",
    "New documents will use WordCraft's built-in formatting. Your saved defaults can't be recovered. Reset?":
        "Reset formatting for new documents? Your saved defaults cannot be recovered.",
    "{language}: WordCraft doesn't check spelling or grammar in this language yet.":
        "Spelling and grammar checks are not available for {language} yet.",
    "No spelling dictionary for {language} is installed, so it isn't checked. WordCraft looks for the Hunspell dictionary {name} in the WORDCRAFT_DICTIONARIES folder and in the usual system locations.":
        "Spell check is unavailable for {language}. Install the {name} Hunspell dictionary and try again.",
    "Researcher needs an online service; WordCraft keeps your documents offline.":
        "Researcher needs an online service. Your documents stay on this device.",
    "Applies the next time WordCraft starts.": "Applies when you reopen the editor.",
    "Then add it to WordCraft": "Add the downloaded font",
}
for key in words:
    if key.startswith("Or install it for every app:") and key.endswith("then restart WordCraft."):
        english[key] = key.replace("then restart WordCraft.", "then reopen the editor.")
translate_at(replace, ui / "i18n.rs", marker, english, "s", 'lang.code() == "en"')
pairs = "".join("        " + json.dumps(key,ensure_ascii=False) + "=>" + json.dumps(value,ensure_ascii=False) + ",\n"
                for key,value in words.items())
replace(ui / "i18n.rs", marker, marker+'''
    if lang.code()=="ko" {
        let translated = match s {
''' + pairs + '''            _ => s,
        };
        if translated!=s { return translated; }
    }''')
marker = 'pub fn tn(n: u64, one: &str, other: &str) -> String {'
replace(ui / "i18n.rs", marker, marker+'''
    if current().code()=="ko" && one=="{n} font not installed" {
        return format!("대체 글꼴 {n}개");
    }''')

# The upstream row widget can render the active group without the strip
# when given a selected key and an empty list of local headers.
ribbon = ui / "ribbon.rs"
section(ribbon, '    let tabs: Vec<RibbonTab<String>> = names', "    // The context menu's body captures", '')
replace(ribbon, 'Ribbon::new(tl!("Ribbon").to_string(), &tabs, Bind::given(app.ui.tab.clone()))\n        .trailing(&ends)',
        'Ribbon::new(tl!("Ribbon").to_string(), &[], Bind::given(app.ui.tab.clone()))')
with ribbon.open("a") as out:
    out.write("""
pub fn folio_groups(app:&WordApp)->Vec<String>{
    if app.session.view.read_mode {return Vec::new();}
    let mut list=app.session.ribbon.tabs().iter().filter(|v|!v.hidden)
        .map(|v|v.name.clone()).collect::<Vec<_>>();
    for tab in contextual_tabs(&app.session){
        if !list.iter().any(|n|n==tab){list.push(tab.to_string());}
    }
    list
}
""")

from frame.host_language import apply_captions
apply_captions(ui, "word")

# Only the editor creating a new object needs the effective UI locale.
# Headless calls have no UI and retain the previous Korean defaults.
engine = repo / "crates/engine/src"
with (engine / "lib.rs").open("a") as out:
    out.write("""
static FOLIO_KOREAN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
#[doc(hidden)]
pub fn folio_default_language(korean: bool) {
    FOLIO_KOREAN.store(korean, std::sync::atomic::Ordering::Relaxed);
}
fn folio_korean() -> bool {
    cfg!(target_arch="wasm32") && FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed)
}
""")
replace(ui / "i18n.rs", 'pub fn apply_language(lang: Lang) {',
        '''pub fn apply_language(lang: Lang) {
    wordcraft_engine::folio_default_language(lang.code()=="ko");''')
# The first session predates the first draw. Seed its fallback author
# before applying stored preferences or a host-provided author.
initial = 'let lang = wordcraft_ui_egui::i18n::Lang::from_pref(&settings.lock().get().language);'
replace(repo / "apps/wordcraft-web/src/web.rs", initial,
        initial + '\n                    wordcraft_ui_egui::i18n::apply_language(lang);')
replace(engine / "session/lifecycle.rs",
        'author: "WordCraft User".into(),',
        '''author: (if !cfg!(target_arch="wasm32") { "WordCraft User" }
                else if crate::folio_korean() { "사용자" } else { "User" }).into(),''')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "apps/wordcraft-web/src/web.rs", 'craft::host::target::ShellInfo::current(), Arc::new(NoWindows)',
        'craft::host::target::ShellInfo::current().os(craft::host::target::Os::of_egui(cc.egui_ctx.os())), Arc::new(NoWindows)')

# Localize just the Insert Chart example and a newly requested title.
# The document model, templates and OOXML reader keep their upstream defaults.
chart = engine / "cmd/chart.rs"
replace(chart, 'None => Some("Chart Title".into()),',
        'None => Some((if crate::folio_korean() { "차트 제목" } else { "Chart Title" }).into()),')
replace(chart, '    let mut spec = ChartSpec::sample(kind);',
        '''    let mut spec = ChartSpec::sample(kind);
    if v.get("data").is_none() && crate::folio_korean() {
        let label = |value: &mut String| {
            let translated = match value.as_str() {
                "North" => "북부", "East" => "동부", "South" => "남부", "West" => "서부",
                "Q1" => "1분기", "Q2" => "2분기", "Q3" => "3분기", "Q4" => "4분기",
                "Share" => "비율", "Series 1" => "계열 1", "Series 2" => "계열 2", "Series 3" => "계열 3",
                _ => return,
            };
            *value = translated.into();
        };
        spec.categories.iter_mut().for_each(label);
        for series in &mut spec.series { label(&mut series.name); }
    }''')


# The framework resolves dialog words from the host catalog each frame, outside
# tr(). Extend only this app's embedded Korean table, never the shared checkout.
# The framework substitutes the document name *after* looking up the template.
close_ko = (
    "\n@id\tunsaved.title\t저장하지 않은 변경 사항\n"
    "@id\tunsaved.closing\t닫기 전에 “{name}”의 변경 사항을 저장하시겠습니까?\n"
    "@id\tunsaved.quitting\t종료하기 전에 “{name}”의 변경 사항을 저장하시겠습니까?\n"
    "@id\tunsaved.reverting\t“{name}” 문서를 마지막으로 저장한 버전으로 되돌리시겠습니까? 저장하지 않은 변경 사항은 사라집니다.\n"
    "@id\tunsaved.save\t저장\n"
    "@id\tunsaved.dontSave\t저장 안 함\n"
    "@id\tunsaved.revert\t되돌리기\n"
    "@id\tunsaved.applyToAll\t모두 적용\n"
    "\tUnsaved Changes\t저장하지 않은 변경 사항\n"
    "\tQuit\t종료\n"
)
replace(ui.parent / "build.rs",
        '        let _ = writeln!(o, "    ({code:?}, {shared}, include_str!({app:?})),");',
        '        let extra = if code == "ko" { ' + json.dumps(close_ko, ensure_ascii=False) + ' } else { "" };\n'
        '        let _ = writeln!(o, "    ({code:?}, {shared}, concat!(include_str!({app:?}), {extra:?})),");')

from frame.host_language import install as bind_language
bind_language(repo, "word", replace)
# Keep the host fallback separate from the effective language of custom controls.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::current().code() != "ko" }')
# The upstream setter also writes default run styles and increments the
# revision of an untouched blank document. A host UI switch is not an edit.
replace(ui / "app.rs", "            self.session.set_editing_language(editing.as_deref());", '''
            let host_switch = self.ui.language == i18n::AUTO
                && self.applied_editing.as_ref().is_some_and(|(previous, _)| *previous != lang);
            if !host_switch {
                self.session.set_editing_language(editing.as_deref());
            }''')
replace(ui / "options.rs", "let system = crate::i18n::system_lang();", "let system = Lang::from_pref(AUTO);")

# A download is handed to Folio before its save panel answers. Only the
# exact ticket started by a single tab close may settle that close.
files = ui / "app/files.rs"
replace(files, "    pub prompt: Option<DialogId>,", """    pub prompt: Option<DialogId>,
    folio_close_ticket: Option<u64>,""")
replace(files, "Closing { guard, then, params, prompt: None,",
        "Closing { guard, then, params, prompt: None, folio_close_ticket: None,")
replace(files, '        Ok(match v.get("pendingSave").and_then(Value::as_u64) {', '''        let ticket = v.get("pendingSave").and_then(Value::as_u64);
        if cfg!(target_arch = "wasm32")
            && let Some(c) = self.closing.as_mut().filter(|c| c.then == "file.close" && c.guard.scope() == CloseScope::Close)
        {
            c.folio_close_ticket = ticket;
        }
        Ok(match ticket {''')
start = "            // What a later save of this document has, when one of it wrote the file or is still"
replace(files, start, '''            let close_ticket = self.closing.as_ref().and_then(|c| c.folio_close_ticket);
            let unconfirmed = close_ticket == Some(ticket.0 as u64) && matches!(&picked, Picked::Downloaded(_));
            // Restore the original stamp and dirty state with the picker's
            // existing cancellation path, including edits made in the meantime.
            let picked = if unconfirmed { Picked::Cancelled } else { picked };
''' + start)
wait = "            // The guard waits on this save when it asks about no one and its front document is"
replace(files, wait, '''            if unconfirmed {
                self.cancel_closing();
                continue;
            }
            if close_ticket.is_some_and(|expected| expected != ticket.0 as u64) {
                continue;
            }
''' + wait)

# Let Folio wait for the editor's own save decision before restoring the
# previously selected document. Keep the guard and its answers private.
with (repo / "crates/ui-egui/src/lib.rs").open("a", encoding="utf-8") as out:
    out.write("""
impl WordApp {
    pub fn folio_close_pending(&self) -> bool {
        self.closing.is_some()
    }
}
""")
