# The embedded host owns the outer menu, tabs and docking layout. Preserve the
# standalone application's own chrome on native targets, including Linux.
def _photo_shell_item(path, native, embedded=None):
    """Choose a complete Rust statement or match arm for the target."""
    indent = native[:len(native) - len(native.lstrip())]
    body = indent + '#[cfg(not(target_arch = "wasm32"))]\n' + native
    if embedded is not None:
        body += '\n' + indent + '#[cfg(target_arch = "wasm32")]\n' + embedded
    replace(path, native, body)


_photo_shell_item(ui / "panels/title_bar.rs", "            brand::mark().show(ui);")
replace(ui / "menus/items.rs", "    let laid = layout(&bar, target(app.ctx()), &options).bar;",
        """    let mut laid = layout(&bar, target(app.ctx()), &options).bar;
    if cfg!(target_arch = "wasm32") {
        laid.menus.retain(|m| m.role != MenuRole::File);
    }""")
photo_area = ui / "canvas/document_area.rs"
for line in (
    "    let panes_show = app.jobs.focus.is_none() && !app.session.documents().is_empty() && arranged_panes(app, area).is_some();",
    "    let has_tabs = !panes_show && (opening || app.ui.document_windows.docked.iter().any(|group| !group.documents.is_empty()));",
    "        let large_tabs = crate::prefs_ui::large_tabs(app);",
    "        if has_tabs {",
):
    _photo_shell_item(photo_area, line)
_photo_shell_item(photo_area, "        let mut panel = CanvasPanel::new().opening(opening).large_tabs(large_tabs);",
                  "        let panel = CanvasPanel::new().opening(opening);")
with (ui / "canvas.rs").open("a") as out:
    out.write("""
pub fn folio_tab(app:&mut PhotocraftApp,ctx:&egui::Context,i:usize,close:bool){
    let id=app.session.documents()[i].doc.id;
    // "Opened …" describes the last import. Retire just that notice on
    // a tab change, never an I/O warning or an in-progress operation.
    if !app.ui.status_error
        && let Some(was)=app.session.active()
        && (if close { was.doc.id == id } else { was.doc.id != id })
        && app.ui.status == crate::i18n::fmt(tl!("Opened {name}"), &[("name", was.doc.name.as_str())])
    {
        app.ui.status.clear();
    }
    if close{
        tabs::close_document(app,ctx,id);
    }else{
        if let Some(key)=document_windows::views_of(app,id).into_iter().next() {
            document_windows::activate_view(app,key);
        } else {
            app.session.set_active(i);
        }
        app.jobs.focus=None;
    }
}
""")

replace(ui / "app/frame.rs", '.title_bar_if(menu_bar, |app|',
        '.title_bar_if(if cfg!(target_arch = "wasm32") { crate::folio_menus(ui.ctx()) } else { menu_bar }, |app|')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# An unconfirmed web download must not release a tab's close prompt into
# file.close or mark the download path as the document's saved file.
prompt = '/// The command the prompt holds back and its params, for the automation policy to see before a'
replace(ui / "dialogs/discard_ui.rs", prompt, '''#[cfg(target_arch = "wasm32")]
pub(crate) fn folio_keep_download_open(app: &mut PhotocraftApp, doc: DocId) -> bool {
    if app.services.write_unconfirmed && app.discard.as_ref().is_some_and(|p|
        p.id == "file.close" && p.target == Some(doc) && p.docs.first() == Some(&doc)
    ) {
        app.discard = None;
        return true;
    }
    false
}

''' + prompt)
write = '        write(&path, &bytes)?;'
replace(ui / "app/files.rs", write, write + '''
        #[cfg(target_arch = "wasm32")]
        if crate::discard_ui::folio_keep_download_open(self, doc) {
            return Ok(Some((path, warnings)));
        }''')

# The canvas owns the blank page as well as the menus. It used to display
# a second application name and navigation to external sites on first launch.
start = ui / "canvas/start_screen.rs"
replace(start, "let links = links();", "let links: [StartLink; 0] = [];")
replace(start, "let footer = footer_links();", "let footer: [StartLink; 0] = [];")
replace(ui / "menus/native_menu.rs", 'APP_NAME: &str = "PhotoCraft";', 'APP_NAME: &str = "Folio";')
replace(ui / "app/framework.rs", 'let mut builder = Host::builder(AppInfo { id: "photocraft", name: "PhotoCraft",',
        'let mut builder = Host::builder(AppInfo { id: "photocraft", name: if lang == "ko" { "사진 편집" } else { "Photo editor" },')
replace(ui / "file_open.rs", 'Alert::new("PhotoCraft", failures.join("\\n"))', 'Alert::new(tl!("PhotoCraft"), failures.join("\\n"))')
replace(ui / "prefs/prefs_ui/custom_rows.rs", 'title: "PhotoCraft".into(), message', 'title: tl!("PhotoCraft").into(), message')

# Leave tl! calls and their const inputs intact. The English UI also needs
# Folio names when a dialog is opened after changing language in-place.
# Match only reviewed UI catalog keys, never filenames or formatted results.
from frame.labels import augment_tsv, catalog, expression, translate_at
labels = catalog("photo")
labels.update({
    "PhotoCraft": "사진 편집",
    'Could not open "{name}" because PhotoCraft does not recognize this type of file.':
        "파일 형식을 확인할 수 없어 ‘{name}’을 열지 못했습니다.",
    "This change will take effect the next time you start PhotoCraft.": "다음에 사진 편집을 열 때 적용됩니다.",
    "Generative fill is not available in PhotoCraft yet, so the Remove tool fills without generative AI":
        "제거 도구는 주변 픽셀로 영역을 채웁니다.",
    "{n} unsupported step|{n} unsupported steps": "지원하지 않는 단계 {n}개",
})
english_captions = {key: key.replace("PhotoCraft", "Folio") for key in labels if "PhotoCraft" in key and "|" not in key}
english_captions.update({
    "PhotoCraft": "Photo editor",
    "This change will take effect the next time you start PhotoCraft.": "This change takes effect when you reopen the photo editor.",
    "Generative fill is not available in PhotoCraft yet, so the Remove tool fills without generative AI":
        "The Remove tool fills the area with nearby pixels.",
    "PhotoCraft can't keep an appearance of its own yet: these settings apply to all Craft apps.":
        "These appearance settings apply to all editors.",
})
translate_at(replace, ui / "i18n.rs", "pub fn tr(lang: Lang, s: &str) -> &str {",
             english_captions, "s", 'cfg!(target_arch = "wasm32") && lang.code() == "en"')
augment_tsv(repo.parent / "lang-photo/locales/ko/photocraft.tsv", labels)

# Folio photo preferences. Only the embedded editor's settings UI changes.
# Retain stored preferences, including on a section reset, and keep the
# existing page IDs reachable from Edit and command search.
prefs_ui = ui / "prefs/prefs_ui"
fields = prefs_ui / "fields.rs"
dialogs = prefs_ui / "dialogs.rs"
custom_rows = prefs_ui / "custom_rows.rs"
replace(fields, "    rules.into_values().collect()", '''    #[cfg(target_arch = "wasm32")]
    {
        // No native update, beep, image clipboard, recovery or folder services.
        // Keep Large Tabs: floating document windows use it even in Folio.
        for key in [
            "general.automaticallyCheckUpdates", "general.beepWhenDone", "general.exportClipboard",
            "interface.systemTitleBar",
            "fileHandling.saveInBackground", "fileHandling.autosave", "fileHandling.autosaveMinutes",
            "fileHandling.recoverOnLaunch", "fileHandling.lutFolder", "fileHandling.scriptsFolder",
            "plugIns.useAdditionalPluginsFolder", "plugIns.additionalPluginsFolder",
            "export.quickExportLocation", "rawDefaults.writeXmpSidecars", "rawDefaults.ignoreXmpSidecars",
        ] {
            tweak(&mut rules, key, |r| r.hidden().keep_on_reset());
        }
        for page in ["integrations", "historyLog", "scratchDisks"] {
            if let Some(table) = defaults.get(page).and_then(Value::as_object) {
                for key in table.keys() {
                    tweak(&mut rules, &format!("{page}.{key}"), |r| r.hidden().keep_on_reset());
                }
            }
        }
    }
    rules.into_values().collect()''')
replace(dialogs, '.custom_page("cursors");', '''.custom_page("cursors");
    #[cfg(target_arch = "wasm32")]
    let doc = doc.custom_page("integrations").custom_page("historyLog").custom_page("scratchDisks");''')
replace(custom_rows, '        if page == "cursors" {', '''        #[cfg(target_arch = "wasm32")]
        match page {
            "integrations" => help(ui, tl!("External agents cannot control the photo editor in Folio.")),
            "historyLog" => help(ui, tl!("Folio does not write a separate history log. You can review edits in the History panel.")),
            "scratchDisks" => help(ui, tl!("The photo editor in Folio does not support scratch disks.")),
            _ => {}
        }
        if page == "cursors" {''')

# The custom rows use the app's own translator in addition to framework
# words. Preview only for the duration of this dialog's drawing pass.
replace(custom_rows, '    lang: crate::i18n::Lang,\n    gpu_info: Vec<String>,',
        '    pub(super) lang: crate::i18n::Lang,\n    gpu_info: Vec<String>,')
replace(dialogs, '        let overlay_before = draft_overlay_key(doc.draft());', '''        let code = crate::i18n::framework_i18n().code(self.labels);
        let preview = crate::i18n::Lang::from_code(code).unwrap_or(self.custom.lang);
        let _language = crate::i18n::language_scope(preview);
        self.custom.lang = preview;
        let overlay_before = draft_overlay_key(doc.draft());''')

# A shared suite selector would offer to configure other apps and to
# import/remove theme files. Use the live library and the same draft keys
# for only the appearance settings the embedded editor can commit.
replace(custom_rows, '            APPEARANCE_MODE => self.appearance_row(ui, draft),',
        '''            APPEARANCE_MODE => {
                if cfg!(target_arch = "wasm32") {
                    self.folio_appearance_row(ui, draft);
                } else {
                    self.appearance_row(ui, draft);
                }
            }''')
with custom_rows.open("a", encoding="utf-8") as out:
    out.write("""
impl PrefsCustom {
    fn folio_appearance_row(&self, ui: &mut egui::Ui, draft: &mut SettingsDraft) {
        let mode = draft.get::<String>(APPEARANCE_MODE).unwrap_or_default();
        let modes = [
            ("auto".into(), tl!("Auto").to_string()),
            ("light".into(), tl!("Light mode").to_string()),
            ("dark".into(), tl!("Dark mode").to_string()),
        ];
        if let Some(next) = choose(ui, tl!("Appearance Mode"), APPEARANCE_MODE, mode, &modes) {
            draft.set(APPEARANCE_MODE, &next);
        }
        if let Some(view) = &self.suite {
            let themes: Vec<(String, String)> = view.snapshot.app_themes().into_iter().map(|theme| {
                let id = theme.id.as_str();
                let label = if id == "craft.artcraft" && theme.name == "ArtCraft" {
                    tl!("Default theme").to_string()
                } else {
                    theme.name.to_string()
                };
                (id.to_owned(), label)
            }).collect();
            for (key, caption, star) in [
                (LIGHT_THEME, tl!("Light Theme"), tl!("Favorite light theme")),
                (DARK_THEME, tl!("Dark Theme"), tl!("Favorite dark theme")),
            ] {
                let mut current = draft.get::<String>(key).unwrap_or_default();
                if let Some(next) = choose(ui, caption, key, current.clone(), &themes) {
                    current = next;
                    draft.set(key, &current);
                }
                if themes.iter().any(|(id, _)| id == &current) {
                    let mut saved = draft.get::<Vec<String>>(FAVORITE_THEMES).unwrap_or_default();
                    let old = saved.contains(&current);
                    let mut on = old;
                    Checkbox::new(Bind::bound(&mut on)).label(star).show(ui);
                    if old != on {
                        saved.retain(|id| id != &current);
                        if on { saved.push(current); }
                        draft.set(FAVORITE_THEMES, &saved);
                    }
                }
            }
        }
        let density = draft.get::<String>(DENSITY).unwrap_or_default();
        let sizes = [
            ("compact".into(), tl!("Compact").to_string()),
            ("comfortable".into(), tl!("Comfortable").to_string()),
        ];
        if let Some(next) = choose(ui, tl!("Interface spacing"), DENSITY, density, &sizes) {
            draft.set(DENSITY, &next);
        }
    }
}
""")

# Framework and photo settings use exact English message keys. The shared
# language picker supplies the locale. Only the disposable Korean catalog changes.
preference_captions = {
    "Search settings": "설정 검색",
    "Search Preferences": "환경 설정 검색",
    "Clear search": "검색어 지우기",
    "{n} match": "검색 결과 {n}개",
    "{n} matches": "검색 결과 {n}개",
    "Suggested settings": "추천 설정",
    "{text} - see all results": "‘{text}’ 검색 결과 모두 보기",
    "No results found for \"{text}\"": "‘{text}’ 검색 결과가 없습니다.",
    "{setting}: {page} page": "{page} 페이지의 {setting}",
    "These settings aren't available yet.": "아직 사용할 수 없는 설정입니다.",
    "Prev": "이전",
    "Hex color": "16진수 색상 코드",
    "These settings can't be applied yet.": "아직 이 설정을 적용할 수 없습니다.",
    "Setting description": "설정 설명",
    "These settings can't be applied: {error}": "설정을 적용하지 못했습니다. {error}",
    "Notifications": "알림",
    "Notifications…": "알림…",
    "Camera Raw Defaults": "카메라 RAW 기본 설정",
    "Camera Raw Defaults…": "카메라 RAW 기본 설정…",
    "Create new layer when brushing": "브러시 사용 시 새 레이어 만들기",
    "Auto show the Home Screen": "홈 화면 자동 표시",
    "Skip Transform when Placing": "가져와 배치할 때 변형 건너뛰기",
    "Use Legacy Free Transform": "기존 자유 변형 방식 사용",
    "Resize Image During Place": "배치할 때 이미지 크기 조정",
    "Always Create Smart Objects when Placing": "배치할 때 항상 스마트 오브젝트로 만들기",
    "Zoom with Scroll Wheel": "스크롤 휠로 확대 및 축소",
    "Animated Zoom": "부드럽게 확대 및 축소",
    "Zoom Resizes Windows": "확대 및 축소에 맞춰 창 크기 조절",
    "Controls": "컨트롤",
    "Font Menu": "글꼴 메뉴",
    "Hover layer bounds": "포인터를 올린 레이어의 경계",
    "Quick Export Format": "빠른 내보내기 형식",
    "Quick Export Metadata": "빠른 내보내기 메타데이터",
    "Quick Export Color Space": "빠른 내보내기 색상 공간",
    "Transparency Settings": "투명도 설정",
    "File Saving Options": "파일 저장 옵션",
    "File Compatibility": "파일 호환성",
    "Never Save": "저장 안 함",
    "Always Save": "항상 저장",
    "Ask When Saving": "저장할 때 확인",
    "Use Lower Case": "소문자 사용",
    "Use Upper Case": "대문자 사용",
    "More Options": "추가 옵션",
    "Enable Gestures": "제스처 사용",
    "Use Shift Key for Tool Switch": "Shift 키로 도구 전환",
    "Enable Flick Panning": "관성 스크롤 사용",
    "Double Click Layer Mask Launches Select and Mask Workspace": "레이어 마스크를 두 번 클릭하면 선택 및 마스크 작업 영역 열기",
    "Vary Round Brush Hardness based on HUD vertical movement": "화면에서 위아래로 드래그해 원형 브러시 경도 조정",
    "Disable brush opacity based on HUD vertical movement": "위아래로 드래그할 때 브러시 불투명도 유지",
    "Arrow Keys Rotate Brush Tip": "방향키로 브러시 끝 회전",
    "Snap Vector Tools and Transforms to Pixel Grid": "벡터 도구와 변형을 픽셀 격자에 맞추기",
    "Show Reference Point when using Transform": "변형할 때 기준점 표시",
    "Spring-loaded Tool Shortcuts": "누르고 있는 동안 도구 전환",
    "Zoom Clicked Point to Center": "클릭한 지점을 가운데로 확대",
    "Use Smart Quotes": "스마트 따옴표 사용",
    "Enable Missing Glyph Protection": "누락된 글리프 보호",
    "Show Font Names in English": "글꼴 이름을 영어로 표시",
    "Use ESC key to commit text": "Esc 키로 텍스트 입력 확정",
    "Set default font size automatically": "기본 글꼴 크기 자동 설정",
    "Enable Type layer glyph alternates": "문자 레이어에서 대체 글리프 사용",
    "Fill new type layers with placeholder text": "새 문자 레이어에 예시 텍스트 채우기",
    "Automatic detection of Bulleted and Numbered lists while typing": "입력 중 글머리 기호와 번호 매기기 목록 자동 감지",
    "Generator": "생성기",
    "UI Language": "화면 언어",
    "UI Font Size": "화면 글꼴 크기",
    "UI Scaling": "화면 배율",
    "Smaller File (8-bit)": "파일 크기 줄이기(8비트)",
    "Show Menu Colors": "메뉴 색상 표시",
    "Open in RAW Develop": "RAW 현상에서 열기",
    "Open as Smart Object": "스마트 오브젝트로 열기",
    "Ignore rotation metadata": "회전 메타데이터 무시",
    "Pdf dpi": "PDF 해상도(DPI)",
    "Pdf first page": "PDF 시작 페이지",
    "Pdf last page": "PDF 마지막 페이지",
    "Brush tip outline": "브러시 끝 윤곽선",
    "No cursor while painting": "그리는 동안 커서 숨기기",
    "Show brush leash while smoothing": "매끄럽게 그릴 때 브러시 연결선 표시",
    "Brush leash color": "브러시 연결선 색상",
    "Artboard guide color": "아트보드 안내선 색상",
    "Artboard guide style": "아트보드 안내선 스타일",
    "Show inactive artboard guides": "비활성 아트보드 안내선 표시",
    "Inactive artboard guide color": "비활성 아트보드 안내선 색상",
    "Inactive artboard guide style": "비활성 아트보드 안내선 스타일",
    "Path options width": "패스 선 너비",
    "Check spelling as you type": "입력 중 맞춤법 검사",
    "Canvas guide color": "캔버스 안내선 색상",
    "Canvas guide style": "캔버스 안내선 스타일",
    "Choose canvas guide color": "캔버스 안내선 색상 선택",
    "Choose artboard guide color": "아트보드 안내선 색상 선택",
    "Inactive Artboard": "비활성 아트보드",
    "Choose inactive artboard guide color": "비활성 아트보드 안내선 색상 선택",
    "Choose smart guide color": "고급 안내선 색상 선택",
    "Choose grid color": "격자 색상 선택",
    "Slice line color": "분할 영역 선 색상",
    "External agents cannot control the photo editor in Folio.": "Folio에서는 외부 에이전트가 사진 편집기를 제어할 수 없습니다.",
    "The photo editor in Folio does not support scratch disks.": "Folio의 사진 편집기는 스크래치 디스크를 지원하지 않습니다.",
    "Folio does not write a separate history log. You can review edits in the History panel.": "Folio에서는 편집 기록을 별도 파일에 저장하지 않습니다. 작업 내역 패널에서 편집 기록을 확인할 수 있습니다.",
    "Compact": "좁게",
    "Comfortable": "여유 있게",
    "Interface spacing": "화면 요소 간격",
    "Default theme": "기본 테마",
    "Light mode": "밝은 모드",
    "Dark mode": "어두운 모드",
    "Favorite light theme": "밝은 테마 즐겨찾기",
    "Favorite dark theme": "어두운 테마 즐겨찾기",
    "Spring loaded timing ms": "도구 전환 대기 시간(ms)",
    "The size of the tiles the GPU canvas draws the image in: larger tiles suit large images, smaller ones small images with many layers.": "GPU 캔버스의 타일 크기입니다. 큰 이미지에는 큰 타일이, 레이어가 많은 작은 이미지에는 작은 타일이 적합합니다.",
    "Live previews of large documents draw from a smaller copy while you adjust: faster, but blocky when zoomed in. Applies at once.": "큰 문서를 조정할 때 축소본을 사용해 빠르게 미리 봅니다. 확대하면 픽셀이 보일 수 있습니다. 즉시 적용됩니다.",
    "How much graphics memory the canvas may keep for layers and effects, in MB; 0 picks an amount for you. Applies at once.": "레이어와 효과에 사용할 그래픽 메모리 용량(MB)입니다. 0으로 설정하면 자동으로 결정됩니다. 즉시 적용됩니다.",
    "How much memory layer effects may keep so they redraw faster, in MB. Applies at once.": "레이어 효과를 빠르게 다시 그리기 위해 사용할 메모리 용량(MB)입니다. 즉시 적용됩니다.",
    "Lets touch gestures on a touch screen or trackpad pan and zoom the document.": "터치스크린이나 트랙패드에서 제스처로 문서를 이동하거나 확대 및 축소합니다.",
    "Shows a short explanation when the pointer rests on a control.": "컨트롤 위에 포인터를 두면 짧은 설명을 표시합니다.",
    "Pressing a tool's shortcut again moves to the next tool of its group only while Shift is held.": "Shift 키를 누른 채 도구 단축키를 다시 눌러야 같은 그룹의 다음 도구로 전환됩니다.",
    "A click with the Zoom tool also moves the clicked point to the middle of the view.": "확대 도구로 클릭한 지점을 화면 중앙에 표시합니다.",
    "Turning the scroll wheel zooms the document instead of scrolling it.": "스크롤 휠을 돌리면 문서를 확대하거나 축소합니다.",
    "Zooming with the wheel eases to the new magnification instead of jumping to it.": "휠을 돌리면 새 배율까지 부드럽게 확대하거나 축소합니다.",
    "Zooming in or out with the keyboard shortcuts also resizes the document's window to fit.": "단축키로 확대하거나 축소할 때 문서 창의 크기도 조절합니다.",
    "A quick throw with the Hand tool keeps the document gliding after you let go.": "손 도구로 빠르게 드래그한 뒤 놓으면 문서가 관성에 따라 계속 이동합니다.",
    "Dragging up or down while resizing a round brush on the canvas changes its hardness; off, it changes opacity.": "캔버스에서 원형 브러시 크기를 조절할 때 위아래로 드래그하면 경도가 바뀝니다. 끄면 불투명도가 바뀝니다.",
    "Dragging up or down while resizing a brush on the canvas leaves its opacity as it is.": "캔버스에서 브러시 크기를 조절할 때 위아래로 드래그해도 불투명도가 유지됩니다.",
    "Points placed by vector tools and transforms land on whole pixels.": "벡터 도구와 변형으로 지정한 지점을 픽셀 격자에 맞춥니다.",
    "Whether, and at which corner of the pointer, the size, angle or offset of a drag shows while you draw, move, resize or turn.": "그리거나 이동, 크기 조절, 회전할 때 크기·각도·이동 거리를 표시할지, 포인터의 어느 쪽에 표시할지 정합니다.",
    "Shows the point a transform turns and scales around.": "회전과 크기 조절의 기준점을 표시합니다.",
    "With the Move tool's Auto-Select on, outlines the layer a click would pick.": "이동 도구의 자동 선택이 켜져 있으면 클릭할 때 선택될 레이어의 윤곽선을 표시합니다.",
    "Lets the document scroll past the edges of the window.": "문서를 창 가장자리 너머까지 스크롤할 수 있습니다.",
    "Double-clicking a layer mask thumbnail opens Select and Mask; off, it opens the mask's Properties.": "레이어 마스크 축소판을 두 번 클릭하면 선택 및 마스크가 열립니다. 끄면 마스크 속성이 열립니다.",
    "Whether a right-click on the canvas opens the brush picker or erases with the Brush and Eraser.": "브러시와 지우개를 사용할 때 캔버스를 마우스 오른쪽 버튼으로 클릭하면 브러시 목록을 열지, 지울지 정합니다.",
    "A pen's pressure, tilt and rotation shape the stroke; off, a pen paints like a mouse.": "펜의 압력과 기울기, 회전을 획에 반영합니다. 끄면 마우스처럼 그립니다.",
    "Arrow-key nudges made in quick succession become one History step.": "방향키로 빠르게 연속 이동한 작업을 한 단계로 기록합니다.",
    "The longest pause between two nudges that still joins them into one History step.": "방향키로 이동한 두 작업을 한 단계로 기록할 수 있는 최대 시간 간격입니다.",
    "Closes expanded icon panels when you click outside them.": "아이콘 패널을 펼친 뒤 바깥을 클릭하면 패널을 닫습니다.",
    "Reveals hidden panels when the pointer reaches their edge of the workspace.": "포인터가 작업 영역 가장자리에 닿으면 그곳에 숨겨진 패널을 표시합니다.",
    "Opens documents in tabs instead of separate floating windows.": "문서를 탭으로 엽니다. 끄면 각 문서가 별도의 창에서 열립니다.",
    "Increases the size of document tabs.": "보조 창에 열린 문서 탭을 크게 표시합니다.",
    "Uses compact options bar controls to leave more room in the workspace.": "옵션 막대의 컨트롤을 작게 표시해 작업 공간을 확보합니다.",
    "Saves changes to the workspace layout so they can be restored at the next launch.": "작업 영역 배치를 저장해 다음에 편집기를 열 때 복원합니다.",
    "The colour around the document in the standard screen mode.": "기본 화면 모드에서 문서 주변에 표시할 색상입니다.",
    "The colour Custom uses for the area around the document.": "사용자 지정을 선택했을 때 문서 주변에 표시할 색상입니다.",
    "How the edge of the document is marked against the area around it.": "문서와 주변 영역의 경계를 표시하는 방식입니다.",
    "The language of menus, panels and dialogs; Auto follows the system.": "메뉴, 패널, 대화상자에 사용할 언어입니다. 자동을 선택하면 Folio의 언어를 따릅니다.",
    "The size of the text in menus, panels and dialogs.": "메뉴, 패널, 대화상자에 표시할 글자의 크기입니다.",
    "Makes the whole interface larger or smaller.": "전체 인터페이스의 크기를 조절합니다.",
    "Draws a faint dot pattern on the area around the document; off, it is one flat colour.": "문서 주변에 옅은 점무늬를 표시합니다. 끄면 단색으로 표시합니다.",
    "Lists recently opened files on the Home screen; File › Open Recent keeps them either way.": "홈 화면에 최근에 연 파일을 표시합니다. 꺼도 최근 파일 목록은 유지됩니다.",
    "Shows each colour channel in its own colour in the Channels panel instead of in grey.": "채널 패널에서 각 채널을 고유한 색상으로 표시합니다. 끄면 회색으로 표시합니다.",
    "Colour sliders preview the colours each position would give.": "색상 슬라이더의 각 위치에 해당하는 색상을 미리 보여 줍니다.",
    "Shows the colours given to menu items with Edit › Menus.": "편집 › 메뉴에서 메뉴 항목에 지정한 색상을 표시합니다.",
    "Layer thumbnails frame the layer's own pixels instead of the whole canvas.": "레이어 축소판에 해당 레이어의 픽셀 영역만 표시합니다.",
    "While dragging a layer with the Move tool, shows only its outline until you let go.": "이동 도구로 레이어를 드래그하는 동안 윤곽선만 표시합니다.",
    "Shows the active document's file name in the window title.": "창 제목에 현재 문서의 파일 이름을 표시합니다.",
    "Notices in the corner of the window close by themselves unless the pointer rests on them.": "창 모서리에 표시된 알림은 그 위에 포인터를 두지 않으면 자동으로 닫힙니다.",
    "How long a notice stays on screen before it closes by itself.": "알림이 자동으로 닫힐 때까지 화면에 표시되는 시간입니다.",
    "Typed straight quotation marks become curly opening and closing marks.": "곧은 따옴표를 입력하면 여는 따옴표와 닫는 따옴표로 바꿉니다.",
    "Characters the chosen font has no shape for are drawn with a font that has them.": "선택한 글꼴에 없는 문자는 해당 문자를 지원하는 다른 글꼴로 표시합니다.",
    "Fonts made for other scripts are listed by their English name instead of their own.": "다른 문자 체계의 글꼴 이름을 영어로 표시합니다.",
    "On, Esc keeps the text you typed; off, Esc throws the changes away.": "켜면 Esc 키로 입력한 텍스트를 확정합니다. 끄면 변경 사항을 취소합니다.",
    "New type starts at a size that suits the document's resolution and the zoom.": "문서의 해상도와 화면 배율에 맞게 새 텍스트의 크기를 정합니다.",
    "Selecting one character of a type layer offers its other forms in a flyout.": "문자 레이어에서 한 글자를 선택하면 사용할 수 있는 다른 글자 모양을 팝업에 표시합니다.",
    "A new type layer starts with sample words you can type over.": "새 문자 레이어에 바로 바꿔 입력할 수 있는 예시 텍스트를 채웁니다.",
    "Typing 1., a), * or - and a space at the start of a paragraph turns it into a numbered, lettered or bulleted list item.": "문단 처음에 1., a), * 또는 -를 입력하고 공백을 넣으면 번호, 문자 또는 글머리 기호 목록이 시작됩니다.",
}
augment_tsv(repo.parent / "lang-photo/locales/ko/photocraft.tsv", preference_captions)

actions = ui / "panels/actions/files.rs"
text = actions.read_text()
for noun, replacement in (("step has", "step"), ("steps have", "steps")):
    message = '"{n} ' + noun + ' no PhotoCraft equivalent yet"'
    if text.count(message) != 2:
        raise ValueError("Review the actions panel's two counts")
    text = text.replace(message, '"{n} unsupported ' + replacement + '"')
actions.write_text(text)
replace(ui / "dialogs/new_doc_ui.rs", '.app_name("PhotoCraft")', '.app_name("Folio")')
replace(ui / "app/files.rs", 'const UNTITLED: &str = "Untitled-1";', 'const UNTITLED: &str = "제목 없음-1";')
# Localize the fixed background row and generated names only. In particular,
# do not rewrite layer names from layered documents or from a command caller.
replace(ui / "panels/layers_tree.rs", 'if index_row { tl!("Index").to_string() } else { l.name.clone() }',
        '''if index_row { tl!("Index").to_string() }
            else if doc.is_background(l.id) && l.name=="Background" && crate::i18n::current().code()=="ko" { "배경".to_owned() }
            else { l.name.clone() }''')
names = ("Brightness/Contrast", "Levels", "Curves", "Exposure", "Vibrance",
         "Hue/Saturation", "Color Balance", "Black & White", "Photo Filter",
         "Channel Mixer", "Color Lookup", "Invert", "Posterize", "Threshold",
         "Gradient Map", "Selective Color", "Adjustment")
replace(repo / "crates/engine-core/src/cmd/adjust_params.rs", "let default_name = adj.layer_label().to_string();",
        "let default_name = if photocraft_doc::folio_ko() { (" + expression({k:labels[k] for k in names}, "adj.layer_label()") + ").to_string() } else { adj.layer_label().to_string() };")
flat = repo / "crates/io/src/flat.rs"
source = flat.read_text()
generated = 'Layer::new("Layer 0", LayerContent::Raster(s))'
if source.count(generated) != 2:
    raise ValueError("Review generated raster layer names")
flat.write_text(source.replace(generated, 'Layer::new(if photocraft_doc::folio_ko() { "레이어 0" } else { "Layer 0" }, LayerContent::Raster(s))'))


# PSD text (#5608, upstream PR 24390). With fallback fonts, the bidi prefix
# can leave Parley's trailing_whitespace at zero. Derive the unwrapped line's
# logical tail from its actual clusters. Its advance still belongs to the caret.
lines = repo / "crates/text/src/layout/lines.rs"
replace(lines, "exact_kern: Option<&[f32]>, line_index: usize) -> (f32, f32)",
        "exact_kern: Option<&[f32]>, line_index: usize, rtl_point: bool) -> (f32, f32)")
replace(lines, "let rest_blank = last_inked.is_none_or(|k| k <= j);",
        "let rest_blank = if rtl_point { s.text_range.start >= ink_end } else { last_inked.is_none_or(|k| k <= j) };")
replace(lines, "exact_kern.as_deref(), f.index);", "exact_kern.as_deref(), f.index, rtl_point);")
replace(lines, "(&slots, &mut kern_px, Some(&exact), f.index);", "(&slots, &mut kern_px, Some(&exact), f.index, rtl_point);")
section(lines, "    /// (#12326). Lines with right-to-left clusters", "    /// The width the line may fill:", """    /// (#12326). The trailing space of RTL point text is at the visual left,
    /// possibly on a different font run. Parley still aligns wrapped text.
    fn trailing_blank(&self, slots: &[KernSlot], parley: f32, rtl_point: bool) -> f32 {
        if self.env.wraps || (!rtl_point && slots.iter().any(|s| s.rtl)) {
            return parley;
        }
        let ink_end = slots.iter().filter(|s| !s.blank).map(|s| s.text_range.end).max().unwrap_or(0);
        let hung: f32 = slots.iter().filter(|s| s.blank && s.text_range.start >= ink_end).map(|s| s.advance - s.growth).sum();
        if rtl_point { hung } else { hung.max(parley) }
    }

""")
replace(lines, "let adv = m.advance - self.trailing_blank(&slots, m.trailing_whitespace);",
        """let rtl_point = f.rtl && !env.wraps;
        let tail = self.trailing_blank(&slots, m.trailing_whitespace, rtl_point);
        let adv = m.advance - tail;""")
replace(lines, "let lc = LineCtx { dx, baseline:", """// Keep the ink's left edge at dx + offset; hang just the logical tail
        // outside it. Shift runs together, preserving glyphs, decorations and stops.
        let hang = if rtl_point { tail + trailing_growth + trailing_tabs } else { 0.0 };
        let lc = LineCtx { dx: dx - hang, baseline:""")

with (repo / "crates/text/src/tests.rs").open("a", encoding="utf-8") as out:
    out.write("""
/// The PSD type layer's alignment anchor is the ink extent. Trailing whitespace
/// needs a caret position outside that extent on the visual left for RTL.
#[test]
fn rtl_point_ink_extent_excludes_final_spaces() {
    let mut e = TextEngine::new();
    for align in [TextAlign::Left, TextAlign::Center, TextAlign::Right] {
        for fractional_widths in [false, true] {
            for scale in [1.0, 0.75, 1.6] {
                let mut lay = |s: &str| {
                    let style = CharStyle { font_family: "Inter".into(), size_pt: 13.0, horizontal_scale: scale, ..Default::default() };
                    let layer = TextLayer { fractional_widths, ..styled(s, style) };
                    e.layout(&with_para(layer, ParagraphStyle { direction: TextDirection::Rtl, align, ..Default::default() }), 72.0)
                };
                for base in ["שלום", "שלום abc", "abc שלום", "한글 123", "123"] {
                    let original = lay(base);
                    let padded = lay(&format!("{base}  "));
                    let (a, b) = (&original.lines[0], &padded.lines[0]);
                    assert!((a.x0 - b.x0).abs() < 0.01 && (a.x1 - b.x1).abs() < 0.01, "{align:?} {fractional_widths} {scale} {a:?} {b:?}");
                    for c in &original.clusters {
                        let d = padded.clusters.iter().find(|d| d.range == c.range).unwrap();
                        assert!((c.x - d.x).abs() < 0.01, "ink {align:?} {scale} {c:?} {d:?}");
                    }
                    let first = padded.clusters.iter().find(|c| c.range.start == base.len()).unwrap();
                    let last = padded.clusters.iter().find(|c| c.range.start == base.len() + 1).unwrap();
                    assert!(last.x < first.x && (first.x + first.advance - b.x0).abs() < 0.01, "{align:?} {scale} {b:?} {first:?} {last:?}");
                }
            }
        }
    }
}
""")

# Route "automatic" through the same locale resolver in the settings preview
# and on the canvas. Explicit document and user choices still win.
replace(ui / "i18n/system.rs", "        let i18n = super::framework_i18n();",
        """        if cfg!(target_arch = "wasm32") && let Some(host) = Lang::from_code(if photocraft_doc::folio_ko() { "ko" } else { "en" }) {
            return host;
        }
        let i18n = super::framework_i18n();""")
replace(ui / "prefs/prefs_ui/dialogs.rs", 'if code == "auto" { i18n.system_lang() } else { i18n.from_code(code).unwrap_or_else(|| host.lang()) }',
        """let code = if code == "auto" { crate::i18n::system_lang().code() } else { code };
    i18n.from_code(code).unwrap_or_else(|| host.lang())""")



# Japanese paper sizes retain their standard dimensions and saved identifiers.
# The Korean UI font is subset to Hangul. Avoid a missing-glyph label for the
# Japanese postcard and photographic paper names in the print dialog.
replace(ui / "dialogs/file_ui/print.rs", '''fn print_paper_label(name: &'static str) -> &'static str {
    match name {''', '''fn print_paper_label(name: &'static str) -> &'static str {
    if crate::i18n::current().code() == "ko" {
        match name {
            "letter" => return "레터 (216 × 279 mm)",
            "legal" => return "리걸 (216 × 356 mm)",
            "tabloid" => return "타블로이드 (279 × 432 mm)",
            "4x6" => return "4 × 6인치",
            "5x7" => return "5 × 7인치",
            "postcard" => return "일본 엽서 (100 × 148 mm)",
            "double-postcard" => return "일본 왕복 엽서 (148 × 200 mm)",
            "l" => return "L판 (89 × 127 mm)",
            "2l" => return "2L판 (127 × 178 mm)",
            "kg" => return "KG판 (102 × 152 mm)",
            "6cut" => return "6절 (203 × 254 mm)",
            "4cut" => return "4절 (254 × 305 mm)",
            _ => {}
        }
    }
    match name {''')



# Use the text engine's physical-key policy. A fabricated Command modifier
# made the composition and editor paths disagree on a numeric keypad press.
replace(ui / "tools/type_tool/controls.rs", ".esc_commits(mask || esc_commits)",
        ".esc_commits(mask || esc_commits)\n            .keypad_enter_commits(true)")
editing = ui / "tools/type_tool/editing.rs"
section(editing, "/// The numeric keypad's Enter commits", "pub(crate) fn keypad_enter_commits(",
        """/// Only the focused canvas editor owns keypad Enter (#15084). Its TextEditor
/// handles committing and IME state. Leave panel inputs and main Enter alone.
""")
section(editing, "/// Gives the keypad Enter presses", "    for event in &mut raw.events {",
        """/// Prevent keypad modifier combinations from activating path shortcuts.
fn keypad_enter_as_commit(raw: &mut egui::RawInput) {
""")
for arg in ("raw", "input"):
    replace(editing, f"keypad_enter_as_commit(ctx, {arg});", f"keypad_enter_as_commit({arg});")
replace(editing, "*modifiers = craft::keymap::Mods { cmd: true, ..Default::default() }.to_egui(platform);",
        "*modifiers = egui::Modifiers::NONE;")

# Only translate names at their creation sites. The arguments of
# next_layer_name can be paths or user text, and saved names are data.
doc_names = repo / "crates/doc/src/lib.rs"
cmd = repo / "crates/engine-core/src/cmd"
shape_names = cmd / "vector_cmds/shape.rs"
for english, korean in (("Rectangle", "사각형"), ("Rounded Rectangle", "둥근 사각형"),
                        ("Ellipse", "타원"), ("Polygon", "다각형"), ("Triangle", "삼각형"),
                        ("Star", "별"), ("Line", "선"), ("Shape", "도형")):
    replace(shape_names, f'=> "{english}",', f'=> if photocraft_doc::folio_ko() {{ "{korean}" }} else {{ "{english}" }},')
replace(doc_names, 'layer.name.strip_prefix("Layer ")',
        'layer.name.strip_prefix("레이어 ").or_else(|| layer.name.strip_prefix("Layer "))')
replace(doc_names, 'format!("Layer {}", highest(&self.layers)', 'format!("{} {}", if folio_ko() { "레이어" } else { "Layer" }, highest(&self.layers)')
# Use the same suffix parser for generating names and following automatic type layer names.
replace(doc_names, 'impl Document {', '''pub fn layer_copy_root(name: &str) -> Option<&str> {
    [" 복사본", " copy"].into_iter().find_map(|suffix| {
        let (root, rest) = name.rsplit_once(suffix)?;
        let numbered = rest.strip_prefix(' ').is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
        (rest.is_empty() || numbered).then_some(root)
    })
}

impl Document {''')
section(doc_names, '        let root = match name.rsplit_once(', '        let names: std::collections::HashSet',
        '        let root = layer_copy_root(name).unwrap_or(name);\n')
section(repo / "crates/engine-core/src/cmd/type_cmds.rs", 'fn copy_root(name: &str)', '/// How long a name',
        '''fn copy_root(name: &str) -> Option<&str> {
    photocraft_doc::layer_copy_root(name)
}

''')
replace(doc_names, 'format!("{root} copy")', 'format!("{root} {}", if folio_ko() { "복사본" } else { "copy" })')
replace(doc_names, 'format!("{root} copy {n}")', 'format!("{root} {} {n}", if folio_ko() { "복사본" } else { "copy" })')
replace(cmd / "pattern_cmds.rs", 'name.strip_prefix("Layer ").is_some_and(',
        'name.strip_prefix("레이어 ").or_else(|| name.strip_prefix("Layer ")).is_some_and(')
for filename, label, korean, count in (
    ("engine-core/src/cmd/edit_cmds.rs", "Layer", "레이어", 3),
    ("engine-core/src/cmd/frame_cmds.rs", "Frame", "프레임", 4),
    ("engine-core/src/cmd/gradient_fill_cmds.rs", "Gradient Fill", "그레이디언트 칠", 1),
    ("engine-core/src/cmd/layer_copy_cmds.rs", "Layer", "레이어", 1),
    ("engine-core/src/cmd/layer_multi_cmds/structure.rs", "Group", "그룹", 1),
    ("engine-core/src/cmd/solid_fill_cmds.rs", "Background", "배경", 1),
    ("engine-core/src/cmd/table/store/layer_menu.rs", "Gradient Fill", "그레이디언트 칠", 1),
    ("engine-core/src/cmd/video_cmds.rs", "Video Layer", "비디오 레이어", 1),
    ("engine-core/src/cmd/vp_cmds.rs", "Vanishing Point", "소실점", 1),
    ("engine-core/src/presets/gradients.rs", "Gradient Fill", "그레이디언트 칠", 2),
    ("engine-paint/src/cmd/paint_cmds.rs", "Layer", "레이어", 1),
    ("engine-paint/src/cmd/stamp_cmds.rs", "Layer", "레이어", 1),
    ("engine-vector/src/cmd/align_cmds.rs", "Blended", "혼합", 1),
    ("engine-vector/src/cmd/align_cmds.rs", "Depth", "깊이", 1),
    ("ui-egui/src/tools/type_tool/pointer.rs", "Layer", "레이어", 1),
):
    target = repo / "crates" / filename
    raw = target.read_text()
    literal = f'next_layer_name("{label}")'
    if raw.count(literal) != count:
        raise ValueError(f"Review automatic name in {filename}: {label}")
    target.write_text(raw.replace(literal, f'next_layer_name(if photocraft_doc::folio_ko() {{ "{korean}" }} else {{ "{label}" }})'))

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/app/framework.rs", '    let mut spec = InstallSpec::new(ShellInfo::default().backend(Backend::from_env()), desktop)',
        '    let shell = ShellInfo::default().backend(Backend::from_env());\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft::host::target::Os::of_egui(ctx.os()));\n    let mut spec = InstallSpec::new(shell, desktop)')

# macOS reserves Command + grave for cycling windows. The legacy channel
# preset should still have a reachable composite slot. Let the normal action,
# disabled-command and explicit-assignment checks below own any conflicts.
dispatch = ui / "input/shortcut_dispatch.rs"
replace(dispatch, "    let table = legacy_channel_shortcuts(layout);",
        '''    let mut table = legacy_channel_shortcuts(layout);
    if cfg!(target_os="macos") || (cfg!(target_arch="wasm32") && app.ctx().os() == egui::os::OperatingSystem::Mac) {
        for (key, _) in &mut table {
            if key == "Cmd+`" { *key = "Ctrl+`".into(); }
        }
    }''')
replace(ui / "panels/channels_panel.rs",
        'channel_chord_text(&photocraft_engine::prefs::legacy_channel_key(layout, slot)?)',
        '''let key=photocraft_engine::prefs::legacy_channel_key(layout, slot)?;
        if cfg!(target_os="macos") || (cfg!(target_arch="wasm32") && app.ctx().os() == egui::os::OperatingSystem::Mac) {
            let mods = if key=="`" { Mods::CTRL } else { Mods::CMD };
            return Some(craft::keymap::Chord::new(mods,craft::keymap::Key::parse(&key)?)
                .display(craft::keymap::Platform::Mac));
        }
        channel_chord_text(&key)''')
# Keep the unmodified upstream+Cmd matrix. Also check the macOS-specific
# binding with the same cases, including the other numeric shortcuts.
tests = ui / "input/shortcut_dispatch/tests.rs"
matrix = tests.read_text(encoding='utf-8').split('fn legacy_channel_keys_follow_cmyk_lab_and_grayscale() {',1)[1].split('\n}',1)[0]
if matrix.count('"Cmd+`"') != 3:
    raise RuntimeError("Check legacy channel preset tests")
with tests.open('a',encoding='utf-8') as f:
    f.write('''
#[test]
#[cfg(target_os="macos")]
fn folio_legacy_composite_uses_control_on_mac() {''' + matrix.replace('"Cmd+`"','"Ctrl+`"') + '\n}\n')
with tests.open('a',encoding='utf-8') as f:
    f.write('''
#[test]
#[cfg(target_os="macos")]
fn folio_legacy_composite_keeps_window_and_user_shortcuts() {
    let keys=["Ctrl+`","Cmd+`"];
    let rgb=legacy_channel_fired(true,"rgb",json!({}),&keys);
    assert_eq!(rgb[0],["channel.target.composite"]);
    assert!(rgb[1].is_empty(),"macOS owns window cycling");
    for (on, assigned) in [
        (false,json!({})),
        (true,json!({"channel.target.composite":""})),
        (true,json!({"channel.target.slot3":"Ctrl+`"}))
    ] {
        let custom=legacy_channel_fired(on,"rgb",assigned.clone(),&keys);
        assert!(!custom[0].iter().any(|id|id=="channel.target.composite"));
        if assigned.get("channel.target.slot3").is_some(){
            assert_eq!(custom[0],["channel.target.slot3"]);
        }
    }
}
''')

# Language and layout belong to this frame only. Do not translate the user's
# existing layer data, nor import the host's preferences into a project.
with doc_names.open("a") as source:
    source.write('''
static FOLIO_KOREAN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(cfg!(target_arch = "wasm32"));
pub fn folio_ko() -> bool { FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed) }
pub fn folio_set_english(english: bool) { FOLIO_KOREAN.store(!english, std::sync::atomic::Ordering::Relaxed); }
''')
web = repo / "apps/photocraft-web/src/web.rs"
replace(web, "    if web_sys::window().is_none(){return;}", '''
    if web_sys::window().is_none(){return;}
    let english = js_sys::Reflect::get(&js_sys::global(), &"folioLanguage".into()).ok()
        .and_then(|v| v.as_string()).as_deref() == Some("en");
    photocraft_doc::folio_set_english(english);''')
replace(ui / "app/files.rs", "options.name = UNTITLED.to_owned();",
        'options.name = if photocraft_doc::folio_ko() { UNTITLED } else { "Untitled-1" }.to_owned();')

# One working column on the left for history and layers, the tool rail
# next to the pointer on the right. Other groups can still be reopened,
# moved and restored through Window. Leave user-saved workspaces alone.
for call in ["PhotocraftApp::setup_context", "app.set_theme"]:
    replace(web, call+"(&cc.egui_ctx, AppTheme::pro());", call+"(&cc.egui_ctx, AppTheme::classic());")
panels = ui / "panels/registry.rs"
_photo_shell_item(panels, 'const EXPANDED_GROUPS: [&str; 4] = ["color", "properties", "character", "layers"];',
                  'const EXPANDED_GROUPS: [&str; 5] = ["history", "layers", "properties", "character", "color"];')
_photo_shell_item(panels, '        _ => &["color", "properties", "layers", "navigator", "history", "brushes"],',
                  '        _ => &["history", "layers", "properties"],')
_photo_shell_item(panels, '    let toolbar = Column::new(vec![Group::new(vec![TOOLBAR.to_owned()], 0)]).with_steps(1);',
                  '    let toolbar = Column::new(vec![Group::new(vec![TOOLBAR.to_owned()], 0)]).with_steps(2);')
_photo_shell_item(panels, '    let beside = Node::split(Axis::X, SplitSize::Ratio(0.8), canvas, Node::dock(DockEdge::End, vec![expanded, icons]));',
                  '    let beside = Node::split(Axis::X, SplitSize::Ratio(0.21), Node::dock(DockEdge::Start, vec![expanded, icons]), canvas);')
_photo_shell_item(panels, '    let root = Node::split(Axis::X, SplitSize::FixedFirst(TOOLBAR_DOCK_WIDTH), Node::dock(DockEdge::Start, vec![toolbar]), beside);',
                  '    let root = Node::split(Axis::X, SplitSize::FixedSecond(TOOLBAR_DOCK_WIDTH), beside, Node::dock(DockEdge::End, vec![toolbar]));')

# eframe-web sets command for Ctrl on every platform. In the Mac keymap
# that produces Command+Control. Correct only this physical key, before
# normal user shortcuts, action conflicts and focused editors are resolved.
replace(ui / "app.rs", "        let brush_repeats = crate::shortcut_dispatch::brush_shortcut_repeats(self, raw_input);", '''
        #[cfg(target_arch="wasm32")]
        if ctx.os() == egui::os::OperatingSystem::Mac {
            for event in &mut raw_input.events {
                if let egui::Event::Key { key: egui::Key::Backtick, modifiers, .. } = event
                    && modifiers.ctrl && !modifiers.mac_cmd {
                    modifiers.command = false;
                }
            }
        }
        let brush_repeats = crate::shortcut_dispatch::brush_shortcut_repeats(self, raw_input);''')

# History labels are generated by the engine. Do not touch snapshots,
# layer names, action descriptors or labels provided by the document.
history = {
    "Image Size":"이미지 크기", "Canvas Size":"캔버스 크기", "New Layer":"새 레이어",
    "Delete Layer":"레이어 삭제", "Duplicate Layer":"레이어 복제", "Layer Via Copy":"복사한 레이어",
    "Flatten Image":"이미지 병합", "Merge Down":"아래 레이어와 병합", "Merge Layers":"레이어 병합",
    "Move":"이동", "Move Tool":"이동 도구", "Crop":"자르기", "Paste":"붙여넣기",
    "Clear":"지우기", "Free Transform":"자유 변형", "Brush Tool":"브러시 도구",
    "Eraser Tool":"지우개 도구", "Add Layer Mask":"레이어 마스크 추가",
    "Delete Layer Mask":"레이어 마스크 삭제", "Layer Mask":"레이어 마스크",
    "New Channel":"새 채널", "Deselect":"선택 해제", "Select All":"모두 선택",
    "Opacity Change":"불투명도 변경", "Gaussian Blur":"가우시안 흐림", "Place":"배치",
    "Rotate Canvas":"캔버스 회전", "Fill":"채우기", "Rename Layer":"레이어 이름 변경",
}
for name in names:
    history[name] = labels[name]
    history["New " + name + " Layer"] = labels[name] + " 레이어 추가"
replace(ui / "panels/history.rs", "pub(crate) fn step_text(label: &str) -> String {",
        "pub(crate) fn step_text(label: &str) -> String {\n"
        '    if crate::i18n::current().code()=="ko" {\n'
        # Generated initial states and layer operations, never the snapshot name.
        '        #[cfg(target_arch="wasm32")]\n'
        '        match label {\n'
        '            "Open" => return "열기".to_owned(),\n'
        '            "New" => return "새 문서".to_owned(),\n'
        '            "Master Opacity Change" => return "불투명도 변경".to_owned(),\n'
        '            "Fill Opacity Change" => return "칠 불투명도 변경".to_owned(),\n'
        '            "Blending Change" => return "혼합 모드 변경".to_owned(),\n'
        '            _ => {}\n        }\n'
        "        match label {\n" + "".join(f'            "{k}" => return "{v}".to_owned(),\n' for k,v in history.items())
        + "            _=>{}\n        }\n    }")

# In Folio the recent list belongs to the document launcher. Offer the
# editor's real file chooser and new-canvas dialog in the empty artboard.
replace(start, "    let actions = {", """    let actions = if cfg!(target_arch="wasm32") {
        folio_photo_start(ui).into_iter().collect()
    } else {""")
with start.open("a") as output:
    output.write(r'''
fn folio_photo_start(ui:&mut egui::Ui) -> Option<StartAction> {
    use egui::{pos2,vec2,Align2,Color32,Rect,Stroke,FontId};
    let ko=crate::i18n::current().code()=="ko";
    let bounds=ui.available_rect_before_wrap();
    let paint=ui.painter().with_clip_rect(bounds);
    let rgb=Color32::from_rgb;
    let blue=rgb(27,72,143);
    let navy=rgb(26,48,89);
    let body=rgb(67,84,105);
    let sky=rgb(212,229,252);
    let white=Color32::WHITE;
    paint.rect_filled(bounds,0.,rgb(232,239,248));
    let wide=bounds.width()>=585. && bounds.height()>=246.;
    let compact=bounds.height()<230.;
    let size=vec2((bounds.width()-24.).clamp(192.,if wide{614.}else{338.}),
        if compact{116.}else if wide{212.}else{190.});
    let panel=Rect::from_center_size(bounds.center(),size);
    let line=|a,b,w,c|{paint.line_segment([a,b],Stroke::new(w,c));};
    paint.rect_filled(panel.translate(vec2(3.,4.)),5.,rgb(196,210,230));
    paint.rect_filled(panel,5.,rgb(118,146,192));
    paint.rect_filled(panel.shrink(1.),4.,white);
    let y=panel.center().y;
    if wide {
        // A pair of contact prints with crop handles. These are vector
        // primitives, independent of the user's images and clipboard.
        let x=panel.min.x+134.;
        let landscape=Rect::from_center_size(pos2(x,y),vec2(174.,110.));
        let pad=landscape.expand(6.);
        let card=pad.translate(vec2(-14.,-12.));
        paint.rect_filled(card.expand(1.),2.,rgb(151,175,213));
        paint.rect_filled(card,2.,rgb(244,249,255));
        paint.rect_filled(card.shrink(5.),0.,rgb(106,142,209));
        paint.rect_filled(pad.translate(vec2(3.,3.)),2.,rgb(206,215,229));
        paint.rect_filled(pad.expand(1.),2.,rgb(103,132,180));
        paint.rect_filled(pad,2.,white);
        paint.rect_filled(landscape,0.,sky);
        paint.circle_filled(pos2(x+43.,y-24.),17.,rgb(250,165,36));
        let tri=|points:[(f32,f32);3],c| {
            paint.add(egui::Shape::convex_polygon(points.iter().map(|(a,b)|pos2(x+*a,y+*b)).collect(),c,Stroke::NONE));
        };
        tri([(-87.,32.),(-35.,-35.),(38.,32.)],rgb(90,145,200));
        tri([(-52.,-13.),(-35.,-35.),(-12.,-14.)],white);
        tri([(-35.,-35.),(-34.,32.),(38.,32.)],rgb(69,119,181));
        tri([(-23.,32.),(25.,-12.),(87.,32.)],rgb(31,83,150));
        tri([(-87.,16.),(-32.,32.),(-87.,32.)],navy);
        paint.rect_filled(Rect::from_min_max(pos2(x-87.,y+32.),landscape.max),0.,rgb(47,157,165));
        line(pos2(x-61.,y+40.),pos2(x-18.,y+40.),1.5,white);
        line(pos2(x+12.,y+46.),pos2(x+45.,y+46.),1.,white);
        for p in [landscape.min,landscape.max,landscape.left_bottom(),landscape.right_top()]{
            paint.rect_filled(Rect::from_center_size(p,vec2(7.,7.)),0.,blue);
            paint.rect_filled(Rect::from_center_size(p,vec2(4.,4.)),0.,white);
        }
        line(pos2(x+124.,panel.top()+26.),pos2(x+124.,panel.bottom()-26.),1.,rgb(220,229,241));
    }
    let x=if wide{panel.left()+288.}else{panel.left()+16.};
    let width=panel.right()-x-if wide{31.}else{16.};
    let title_y=y-if compact{32.}else{58.};
    paint.text(pos2(x,title_y),Align2::LEFT_CENTER,if ko{"사진 편집"}else{"Photo editor"},FontId::proportional(22.),navy);
    if !compact{
        let hint=if ko{"사진이나 PSD 파일을 여기로 끌어오세요."}
            else if width<260.{"Drop an image here."}else{"Drop an image or PSD file here."};
        paint.text(pos2(x,y-21.),Align2::LEFT_CENTER,hint,FontId::proportional(if width<235.{11.}else{13.}),body);
        paint.text(pos2(x,y+66.),Align2::LEFT_CENTER,"PSD   ·   PNG   ·   JPEG   ·   TIFF   ·   WebP",FontId::proportional(if width<245.{10.}else{12.}),body);
    }
    let step=(width-9.)/2.;
    let mut action=None;
    for (index,text) in (if ko{["사진 열기…","새 캔버스…"]}else{["Open image…","New canvas…"]}).into_iter().enumerate(){
        let offset=index as f32*(step+9.);
        let rect=Rect::from_min_size(pos2(x+offset,y+2.),vec2(step,36.));
        let b=egui::Button::new(egui::RichText::new(text).size(if step<103.{11.}else{13.}).color(if index==0{white}else{blue}))
            .fill(if index==0{blue}else{rgb(243,247,252)})
            .stroke(Stroke::new(1.,if index==0{navy}else{rgb(143,166,202)}));
        let r=ui.put(rect,b).on_hover_cursor(egui::CursorIcon::PointingHand);
        if r.hovered()||r.has_focus(){
            let left=pos2(r.rect.left()+3.,r.rect.bottom()-1.);
            line(left,pos2(r.rect.right()-3.,left.y),2.,rgb(236,147,25));
        }
        if r.clicked(){action=Some(if index==0{StartAction::Open}else{StartAction::New});}
    }
    action
}
''')

# Compact dock names and localized editing controls in the embedded photo editor.
# Only display strings change. In particular, snapshot names, text, font families,
# command IDs, history steps and document metadata retain their original values.
photo_ko = repo.parent / "lang-photo/locales/ko/photocraft.tsv"
augment_tsv(photo_ko, {
    "Color Picker (Solid Color)": "색상 선택기(단색)",
    "No spelling dictionary for {languages}": "맞춤법 사전 없음 · {languages}",
    "Words in these languages are not checked for spelling.": "이 언어로 작성한 단어는 맞춤법을 검사하지 않습니다.",
})

# The shared font chooser looks up these two filters by stable UI IDs.
# Keep the generic Script label and the script names in font data untouched.
photo_font_filters = {
    "fontPicker.allScripts": "모든 문자 체계",
    "fontPicker.noIndicPreset": "인도계 문자 프리셋 없음",
}
photo_catalog = photo_ko.read_text(encoding="utf-8")
if any(f"@id\t{key}\t" in photo_catalog for key in photo_font_filters):
    raise ValueError("Review photo font chooser translations")
with photo_ko.open("a", encoding="utf-8") as photo_labels:
    for key, caption in photo_font_filters.items():
        photo_labels.write(f"@id\t{key}\t{caption}\n")

# Translate only the built-in Solid Color title. The shared open_for function
# also accepts labels supplied by callers and must not translate arbitrary names.
for source, count in [("solid_fill_ui.rs", 3), ("shape_fill_ui.rs", 1)]:
    picker = ui / "dialogs" / source
    before = picker.read_text()
    call = 'color_picker_ui::open_for(app, "Color Picker (Solid Color)",'
    if before.count(call) != count:
        raise ValueError("Review photo Solid Color picker calls in " + source)
    picker.write_text(before.replace(call, 'color_picker_ui::open_for(app, tl!("Color Picker (Solid Color)"),'))

# "As:" is the copy's name in Duplicate Layer, not a file format. Keep the
# separate destination document name, disabled multi-selection and field IDs.
for field in ["name", "asSeveral"]:
    replace(ui / "dialogs/duplicate_layer_ui.rs",
            f'Param::new("{field}", tl!("As:"),',
            f'Param::new("{field}", if crate::i18n::current().code() == "ko" {{ "복제본 이름" }} else {{ tl!("As:") }},')

# The compact dock clips the final character of both full titles. Keep the
# registry and all workspace keys intact, including the full Window menu name.
photo_dock_label = "    let label = specs.labels.iter().find(|(id, _)| id == panel).map_or_else(|| (entry.label)(), |(_, label)| label.clone());"
replace(ui / "panels/panel_docking.rs", photo_dock_label, photo_dock_label + '''
    #[cfg(target_arch = "wasm32")]
    let label = match (panel, specs.lang.as_str()) {
        ("layerComps", "ko") => "레이어 구성".to_owned(),
        ("layerComps", "en") => "Comps".to_owned(),
        _ => label,
    };''')

# Extend only the existing Korean display mapping in step_text, after the
# engine's history icon lookup and outside the user-named snapshot path.
photo_history_marker = '            "Blending Change" => return "혼합 모드 변경".to_owned(),'
replace(ui / "panels/history.rs", photo_history_marker, photo_history_marker + '''
            "Name Change" => return "이름 변경".to_owned(),
            "Enter Quick Mask" => return "빠른 마스크 모드 시작".to_owned(),
            "Exit Quick Mask" => return "빠른 마스크 모드 종료".to_owned(),
            "New Type Layer" => return "새 문자 레이어".to_owned(),
            "Edit Type Layer" => return "문자 레이어 편집".to_owned(),
            "Remove Background" => return "배경 제거".to_owned(),
            "Background Solid Fill" => return "배경을 단색으로 채우기".to_owned(),''')

# The embedded editor cannot scan plug-in folders or write Generator assets.
# Keep the existing category and menu target, but search no longer suggests
# unusable controls. All five plug-in preferences survive a section reset.
photo_plugins_ui = ui / "prefs/prefs_ui"
replace(photo_plugins_ui / "fields.rs",
        '            "plugIns.useAdditionalPluginsFolder", "plugIns.additionalPluginsFolder",\n', '')
replace(photo_plugins_ui / "fields.rs",
        'for page in ["integrations", "historyLog", "scratchDisks"] {',
        'for page in ["integrations", "historyLog", "scratchDisks", "plugIns"] {')
replace(photo_plugins_ui / "dialogs.rs",
        '.custom_page("scratchDisks");', '.custom_page("scratchDisks").custom_page("plugIns");')
photo_scratch_note = '            "scratchDisks" => help(ui, tl!("The photo editor in Folio does not support scratch disks.")),'
replace(photo_plugins_ui / "custom_rows.rs", photo_scratch_note, photo_scratch_note + '''
            "plugIns" => {
                help(ui, tl!("Folio does not support plug-in folders."));
                help(ui, tl!("Image assets cannot be generated on save."));
            }''')
augment_tsv(repo.parent / "lang-photo/locales/ko/photocraft.tsv", {
    "Folio does not support plug-in folders.": "Folio는 플러그인 폴더를 지원하지 않습니다.",
    "Image assets cannot be generated on save.": "저장 시 이미지 에셋을 자동으로 만들 수 없습니다.",
})

# In a quick re-edit the previous session's spelling notice can still be on
# screen. Match only the language tags whose queued or visible card survives.
photo_notices = ui / "notices.rs"
photo_underline = ui / "tools/type_tool/spell_underline.rs"
photo_live = "    removals: Vec<ToastId>,\n}"
replace(photo_notices, photo_live, photo_live + '''

#[cfg(target_arch = "wasm32")]
impl Live {
    pub(crate) fn contains_notice(&self, id: u64) -> bool {
        self.posted.iter().any(|(posted, _, _)| *posted == id)
    }
}''')
photo_noticed = "    noticed: Option<(String, Vec<String>)>,"
replace(photo_underline, photo_noticed, photo_noticed + '''
    #[cfg(target_arch = "wasm32")]
    active_warnings: Vec<(u64, Vec<String>)>,''')
# Keep the upstream per-session accounting even when a still-visible card
# already covers a language. Dismissing it must not re-post it on the next frame.
photo_seen = "    seen.extend(new.iter().cloned());"
replace(photo_underline, photo_seen, photo_seen + '''
    #[cfg(target_arch = "wasm32")]
    let new = {
        let waiting = &app.ui.notices;
        let live = &app.notices_live;
        spell.active_warnings.retain(|(id, _)| waiting.iter().any(|n| n.id == *id) || live.contains_notice(*id));
        let mut tags = new;
        tags.retain(|tag| !spell.active_warnings.iter().any(|(_, shown)| shown.contains(tag)));
        if tags.is_empty() {
            return;
        }
        tags
    };''')
photo_notice_args = '''        notice.args = vec![("languages".to_owned(), new.join(", "))];
    }'''
replace(photo_underline, photo_notice_args, photo_notice_args + '''
    #[cfg(target_arch = "wasm32")]
    app.canvas_tools.type_tool.spell.active_warnings.push((id, new));''')

# The web host provides Folio Sans. Register it once in the picker and
# allow it to shape missing Hangul while leaving saved style runs, font
# preferences and the protection setting intact. The typing fallback is
# deliberately separate: changing it would rewrite the user's selection.
def _photo_hangul():
    fonts = repo / "crates/text/src/fonts.rs"
    before = '        for f in crate::craft_fonts::CRAFT_FONTS {\n            let _ = catalog().add_bytes(f.bytes.to_vec(), Source::Bundled, &limits);\n        }'
    replace(fonts, before, before + '''
        #[cfg(target_arch = "wasm32")]
        if let Some(bytes) = OFFICER_FONT.get() {
            let _ = catalog().add_bytes(bytes.clone(), Source::Bundled, &limits);
        }''')
    shaping = repo / "crates/text/src/layout/shaping.rs"
    before = "        let fallback = fonts.fallback_stack().map(str::to_string).collect();"
    replace(shaping, before, before + '''
        #[cfg(target_arch = "wasm32")]
        let fallback = {
            let mut stack: Vec<String> = fallback;
            if fonts.missing_glyph_protection()
                && crate::fonts::OFFICER_FONT.get().is_some()
                && ptext.chars().any(|ch| crate::cjk::classify(ch) == Some(crate::cjk::CjkChar::Hangul))
                && !stack.iter().any(|family| family == "Folio Sans")
            {
                stack.push("Folio Sans".to_owned());
            }
            stack
        };''')


_photo_hangul()

# Keep the macOS / Apple Color Emoji test exactly as pinned. Its sbix glyphs
# cannot exercise Linux's CBDT fallback. Run all of the same rendering assertions
# against Debian's fonts-noto-color-emoji package on Linux as a separate case.
def _photo_linux_emoji():
    path = repo / "crates/text/src/color_tests.rs"
    source = path.read_text(encoding="utf-8")
    mac = 'fn macos_emoji_renders_in_colour_with_the_default_font() {'
    linux = 'fn linux_emoji_renders_in_colour_with_the_default_font() {'
    if source.count(mac) != 1 or linux in source:
        raise ValueError("Review the photo system emoji tests")
    body, end, _ = source.split(mac)[1].partition("\n}")
    if not end or body.count('"Apple Color Emoji"') != 1:
        raise ValueError("Review the macOS emoji fixture")
    with path.open("a", encoding="utf-8") as out:
        out.write('\n#[cfg(target_os = "linux")]\n#[test]\n' + linux)
        # Debian's wolf pictogram is intentionally grey. The fox has coloured
        # ink, so dropping the CBDT layer still fails the pixel assertion.
        body = body.replace('"Apple Color Emoji"', '"Noto Color Emoji"')
        if "🐺" not in body or "wolf" not in body:
            raise ValueError("Review the emoji fixture and colour assertion")
        out.write(body.replace("🐺", "🦊").replace("wolf", "fox") + end + '\n')


_photo_linux_emoji()

# The default catalog indexes outlines. Noto Color Emoji is often bitmap-only
# on Linux. Use the font service to find the fallback already in the text
# engine's stack, retaining the same lazy, per-file registration as other faces.
_text_fonts = repo / 'crates/text/src/fonts.rs'
_after_paths = '        // Faces without a file (a suitcase font, added bytes) load from the Catalog. The'
replace(_text_fonts, _after_paths, '''        #[cfg(target_os = "linux")]
        if self.fcx.collection.family_id("Noto Color Emoji").is_none()
            && let Some(emoji) = craft_font_catalog::system::collection().family_by_name("Noto Color Emoji")
        {
            for face in emoji.fonts() {
                if let parley::fontique::SourceKind::Path(path) = face.source().kind()
                    && self.installed.insert(path.to_path_buf())
                {
                    self.fcx.collection.load_fonts_from_paths([path.as_ref()]);
                }
            }
        }
''' + _after_paths)
