# Only the embedded editor delegates tabs, File and mode selection to Folio.
# Standalone hosts must keep the shell that owns those controls.
replace(ui / "chrome.rs", """        .title_follows_lights(true)
        .title_bar(|_| None, |ui, _, app: &mut PdfCraftApp| title_bar(app, ui))
        .top(Slot::new("modes").visible(modes_visible), |_| None, |ui, _, app: &mut PdfCraftApp| mode_bar::show(app, ui))""", """        .title_follows_lights(true);
    #[cfg(not(target_arch = "wasm32"))]
    let out = out
        .title_bar(|_| None, |ui, _, app: &mut PdfCraftApp| title_bar(app, ui))
        .top(Slot::new("modes").visible(modes_visible), |_| None, |ui, _, app: &mut PdfCraftApp| mode_bar::show(app, ui));
    let out = out""")
replace(ui / "menus.rs", '            Menu::new(tl!("File"), file).role(MenuRole::File),',
        """            #[cfg(not(target_arch = "wasm32"))]
            Menu::new(tl!("File"), file).role(MenuRole::File),""")
from textwrap import indent
mode_bar = ui / "chrome/mode_bar.rs"
mode_source = mode_bar.read_text()
start_row = mode_source.index('    let hidden = app.hidden_interface();')
row = mode_source[start_row:mode_source.index('    if app.palette_open {', start_row)]
replace(mode_bar, row, '    #[cfg(not(target_arch = "wasm32"))]\n    {\n' + indent(row, "    ") + "    }\n")
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# Share the immutable UI font with the PDF text writer. Merely adding it to
# egui allows preedit but leaves replacement text without any Hangul outlines.
replace(ui / "lib.rs", "pub static OFFICER_FONT:", '''pub fn register_folio_korean_font(bytes: Vec<u8>) {
    let bytes = OFFICER_FONT.get_or_init(|| bytes);
    pdfcraft_fonts::install_folio_korean_font(bytes);
}
pub static OFFICER_FONT:''')
replace(repo / "apps/pdfcraft-web/src/main.rs", "let _=pdfcraft_ui_egui::OFFICER_FONT.set(bytes);",
        "pdfcraft_ui_egui::register_folio_korean_font(bytes);")

# The PDF web crate obtains wasm-bindgen through eframe.
with (repo / "apps/pdfcraft-web/src/main.rs").open("a") as out:
    out.write("\nuse eframe::wasm_bindgen;\n")

replace(repo / "apps/pdfcraft-web/src/main.rs", 'if query_flag("embedded") {', '{')
replace(ui / "menus.rs", 'const APP_NAME: &str = "PdfCraft";', 'const APP_NAME: &str = if cfg!(target_arch = "wasm32") { "PDF review" } else { "PdfCraft" };')
replace(ui / "menus.rs", "LayoutOptions::new(APP_NAME)",
        'LayoutOptions::new(if cfg!(target_arch = "wasm32") && crate::i18n::current().code() == "ko" { "PDF 검토" } else { APP_NAME })')
replace(ui / "workflows/web_print.rs", "<title>PdfCraft</title>", "<title>PDF</title>")

# The embedded command palette is drawn separately from the native mode bar.
replace(ui / "chrome.rs", "    app.set_screen_mode(out.screen_mode);",
        """    app.set_screen_mode(out.screen_mode);
    #[cfg(target_arch = "wasm32")]
    if modes_visible && app.palette_open { mode_bar::show(app,ui); }""")
replace(ui / "app/commands.rs", "    pub(crate) fn switch_mode(", "    pub fn switch_mode(")

from frame.labels import augment_tsv, catalog, translate_at
# Localize the actual caption at paint time. Keep the underlying menu
# commands, original URLs, About credits and document labels intact.
home_labels = {
    "Files you open in PdfCraft appear here. Drop a PDF anywhere to open it.":
        ("Recent PDFs appear here.", "최근에 연 PDF가 여기에 표시됩니다."),
    "Welcome to PdfCraft": ("PDF review", "PDF 검토"),
    "An open-source PDF workbench — local, private, and scriptable.":
        ("Open a PDF from the File menu or drop it here.", "파일 메뉴에서 PDF를 열거나 이곳에 놓으세요."),
    "PdfCraft works offline. No telemetry, no account, and no cloud processing unless you add a provider.":
        ("Your documents are processed on this device.", "문서 작업은 이 기기에서 처리합니다."),
}
pdf_labels = catalog("pdf")
pdf_labels.update({key: value[1] for key, value in home_labels.items()})
augment_tsv(repo.parent / "lang-pdf/locales/ko/pdfcraft.tsv", pdf_labels)
translate_at(replace, ui / "i18n.rs", "pub fn tr(lang: Lang, s: &str) -> &str {", {
    **{key: value[0] for key, value in home_labels.items()},
    "Reopen the files that were open when PdfCraft last closed": "Reopen files from the last session",
    "Only web (http, https) and email addresses open, and PdfCraft asks first, as for other links.":
        "Only web (http, https) and email links can open. You will be asked first.",
    "This is a dynamic XFA form, which PdfCraft can't display yet. What you see is the file's placeholder page.":
        "This dynamic XFA form is not supported. You are viewing the file’s placeholder page.",
    "Page {page} holds more content than PdfCraft can read: part of it isn't drawn, and only part of its text can be found or copied.":
        "Page {page} exceeds the reading limit. Only part of the page is visible, and some text cannot be found or copied.",
    "{n} pages hold more content than PdfCraft can read, page {page} first: parts of them aren't drawn, and only part of their text can be found or copied.":
        "{n} pages exceed the reading limit, starting on page {page}. Parts of these pages are hidden, and some text cannot be found or copied.",
    "This document has more than {n} tags, the most PdfCraft reads. Later tags are not listed.":
        "Only the first {n} tags in this document are listed.",
    "This document has more than {n} tags, the most PdfCraft reads. Figures in later tags are not listed.":
        "Only figures in the first {n} tags are listed.",
    "No tagged figures were found in the first {n} tags. This document has more tags than PdfCraft reads, so later figures are not listed.":
        "No figures were found in the first {n} tags. Later tags are outside the reading limit.",
    "PdfCraft's checks found no problems for {level}. This is not a validator result.":
        "The built-in checks found no problems for {level}. These checks do not certify conformance.",
    "PdfCraft's checks now find no problems for {level}. This is not a validator result. Save to keep the changes.":
        "The built-in checks found no more problems for {level}. These checks do not certify conformance. Save to keep your changes.",
    "Sign a sheet of white paper and take a photo of it in bright, even light (use the flash). Choose the photo or drop it here: PdfCraft finds the signature and removes the paper.":
        "Sign a sheet of white paper and take a well-lit photo. Choose the photo or drop it here to isolate the signature and remove the background.",
    "This field's font can't draw “{c}” ({code}), so PdfCraft shows ? in its place. The value is saved, and other PDF viewers redraw the field from it.":
        "This field’s font cannot display “{c}” ({code}). A question mark appears here. The value is saved so other PDF viewers can redraw the field.",
    "The fonts PdfCraft writes with can't draw “{c}” ({code}), so it shows as ? in every PDF viewer. The text is saved.":
        "The available fonts cannot display “{c}” ({code}). The text is saved, but a question mark appears in every PDF viewer.",
}, "s", 'cfg!(target_arch = "wasm32") && lang.code() == "en"')
replace(ui / "i18n.rs", "pub fn menu_label(id: &str, label: &str) -> String {", '''pub fn menu_label(id: &str, label: &str) -> String {
    let caption = match id {
        "help.about" => Some(("About the PDF editor", "PDF 편집기 정보")),
        "help.app_page" => Some(("Original PDF editor website", "원본 PDF 편집기 웹사이트")),
        "help.github" => Some(("Original PDF editor on GitHub", "원본 PDF 편집기 GitHub")),
        "help.website" => Some(("Original project website", "원본 프로젝트 웹사이트")),
        "help.discord" => Some(("Original project on Discord", "원본 프로젝트 Discord")),
        _ => None,
    };
    if let Some((en, ko)) = caption {
        match current().code() {
            "en" => return en.to_owned(),
            "ko" => return ko.to_owned(),
            _ => {}
        }
    }''')

from frame.host_language import apply_captions
apply_captions(ui, "pdf")


# The web clipboard only accepted text and the file-copy branch always failed.
# Keep the original JPEG/PNG in this document and offer its pixels via egui,
# without giving an embedded editor host file paths or clipboard read access.
clipboard = ui / "app/clipboard.rs"
pick = ui / "canvas/image_pick.rs"
content = ui / "tools/content_ui.rs"
decode = repo / "crates/engine/src/copy_image.rs"
replace(decode, '''        let (_, bytes) = self.page_image_copy_file(page, index)?;
        let opts = craft_image_codecs::DecodeOptions {''', '''        let (_, bytes) = self.page_image_copy_file(page, index)?;
        Self::folio_clip_pixels(&bytes, MAX_COPY_PIXELS)
    }

    pub fn folio_clip_pixels(bytes: &[u8], pixel_limit: u64) -> Result<(u32, u32, Vec<u8>), String> {
        let limit = pixel_limit.min(MAX_COPY_PIXELS);
        let opts = craft_image_codecs::DecodeOptions {''')
replace(decode, 'max_pixels: MAX_COPY_PIXELS, max_alloc: MAX_COPY_PIXELS * 4',
        'max_pixels: limit, max_alloc: limit * 4')
replace(decode, 'craft_image_codecs::decode_with(&bytes, &opts)', 'craft_image_codecs::decode_with(bytes, &opts)')
replace(clipboard, '''Only text goes out; the browser takes no other flavour from
/// a canvas app.
#[cfg(target_arch = "wasm32")]
pub(super) fn web_clipboard''', '''Text and pixels can be offered without exposing a host file.
#[cfg(any(target_arch = "wasm32", test))]
pub(super) fn web_clipboard''')
replace(clipboard, '''            let (index, text) = flavors.iter().enumerate().find(|(_, f)| f.mime == TEXT).ok_or(ClipboardError::NoFormat)?;''',
        '''            if let Some((index, bitmap)) = flavors.iter().enumerate().find(|(_, f)| f.mime == RGBA8) {
                if bitmap.data.len() > crate::create_ui::MAX_IMAGE_BYTES + 8 {
                    return Err(ClipboardError::BadImage);
                }
                let data = bitmap.rgba8_image().ok_or(ClipboardError::BadImage)?;
                if data.width as usize > crate::create_ui::MAX_IMAGE_SIDE
                    || data.height as usize > crate::create_ui::MAX_IMAGE_SIDE {
                    return Err(ClipboardError::BadImage);
                }
                out.copy_image(color_image(&data).ok_or(ClipboardError::BadImage)?);
                return Ok(index);
            }
            let (index, text) = flavors.iter().enumerate().find(|(_, f)| f.mime == TEXT).ok_or(ClipboardError::NoFormat)?;''')
replace(clipboard, '''        match self.clipboard.write_text(text) {
            Ok(_) => true,''', '''        match self.clipboard.write_text(text) {
            Ok(craft::platform::clipboard::Written::Written) => {
                self.last_copied_file = None;
                self.last_copied_image = None;
                true
            }
            Ok(_) => true,''')
replace(clipboard, '''        if !rich {
            self.put_text(&text);
        }''', '''        if rich {
            self.last_copied_file = None;
            self.last_copied_image = None;
        } else {
            self.put_text(&text);
        }''')
replace(pick, '''            self.put_file_on_clipboard(&name, &bytes)?;
            self.last_copied_image = None;''', '''            #[cfg(not(target_arch = "wasm32"))]
            {
                self.put_file_on_clipboard(&name, &bytes)?;
                self.last_copied_image = None;
            }
            #[cfg(target_arch = "wasm32")]
            self.folio_clip_bitmap(&bytes)?;''')
replace(pick, '''            Ok(ext) => self.notify_fmt("The image has been copied as a {ext} file",''',
        '''            #[cfg(target_arch = "wasm32")]
            Ok(_) => self.notify("이 문서에서 붙여넣을 수 있도록 그림을 복사했습니다."),
            #[cfg(not(target_arch = "wasm32"))]
            Ok(ext) => self.notify_fmt("The image has been copied as a {ext} file",''')
replace(pick, '''    #[cfg(target_arch = "wasm32")]
    fn put_file_on_clipboard(&mut self, _name: &str, _bytes: &[u8]) -> Result<(), String> {
        Err("the web version can't put files on the clipboard yet; use Save Image As".to_string())
    }''', '''    #[cfg(any(test, target_arch = "wasm32"))]
    pub(crate) fn folio_clip_bitmap(&mut self, bytes: &[u8]) -> Result<(), String> {
        use craft::platform::clipboard::{ClipboardImage, Written};
        let (width, height, rgba) = pdfcraft_engine::Document::folio_clip_pixels(
            bytes, (crate::create_ui::MAX_IMAGE_BYTES / 4) as u64,
        ).map_err(|_| String::from("그림을 읽지 못했거나 크기가 너무 큽니다."))?;
        let image = ClipboardImage { width, height, rgba };
        match self.clipboard.write_image(&image) {
            Ok(Written::Written) => {
                self.last_copied_image = Some((width, height, image.rgba));
                Ok(())
            }
            _ => Err(String::from("클립보드에 그림을 담지 못했습니다.")),
        }
    }''')
# Keep the original compressed bytes only for the very same received pixels.
replace(content, '''                if !is_same {
                    self.last_copied_file = None;
                    self.last_copied_image = Some((width as u32, height as u32, rgba.clone()));
                }
                crate::create_ui::png_from_rgba(width, height, &rgba).ok().map(|b| ("pasted_image.png".to_string(), b))''',
        '''                if is_same && let Some(original) = self.last_copied_file.clone() {
                    Some(original)
                } else {
                    if !is_same {
                        self.last_copied_file = None;
                        self.last_copied_image = Some((width as u32, height as u32, rgba.clone()));
                    }
                    crate::create_ui::png_from_rgba(width, height, &rgba).ok().map(|b| ("pasted_image.png".to_string(), b))
                }''')
replace(clipboard, '''    #[test]
    fn delivered_image_is_authoritative_and_not_duplicated_by_keys()''', '''    #[test]
    fn folio_web_image_and_newer_text_are_exclusive() {
        let (mut app, _) = app_with_clipboard();
        let ctx = egui::Context::default();
        app.clipboard = web_clipboard(&ctx);
        let data = crate::create_ui::png_from_rgba(1, 1, &[0, 255, 0, 255]).unwrap();
        app.folio_clip_bitmap(&data).expect("copy the bitmap");
        app.last_copied_file = Some(("sample.png".into(), data.clone()));
        let image = ctx.output(|out| out.commands.iter().find_map(|cmd| match cmd {
            egui::OutputCommand::CopyImage(pixels) => Some(pixels.clone()),
            _ => None,
        })).expect("web copy produces pixels");
        assert_eq!((image.size, image.pixels[0]), ([1, 1], egui::Color32::GREEN));
        assert_eq!(paste(&mut app, vec![green()]), 1);
        assert_eq!(app.last_copied_file.as_ref().unwrap().1, data);
        assert!(app.folio_clip_bitmap(&[0, 1, 2]).is_err());
        assert!(app.put_text("새 글자"));
        assert!(app.last_copied_file.is_none() && app.last_copied_image.is_none());
    }

    #[test]
    fn delivered_image_is_authoritative_and_not_duplicated_by_keys()''')

# The web runner accepts paste events as plain text and ignores RequestPaste.
# Use the PDF canvas's real paste path for a user-delivered image. Never read
# a system clipboard or attach a path to the sandboxed document.
replace(ui / "commands.rs", '''            ctx.send_viewport_cmd(egui::ViewportCommand::RequestPaste);
            return;
        }
        let page_command =''', '''            #[cfg(target_arch = "wasm32")]
            if !organize && self.folio_image_target(ctx).is_some() && self.can_paste_image() {
                self.execute(ctx, id);
                return;
            }
            ctx.send_viewport_cmd(egui::ViewportCommand::RequestPaste);
            return;
        }
        let page_command =''')
replace(content, '''    /// Paste the integration's delivered pixels''', '''    // Reading a File from a paste event is asynchronous. A page change,
    // document switch, or another edit must invalidate that destination.
    #[cfg(any(test, target_arch = "wasm32"))]
    pub fn folio_image_target(&self, ctx: &egui::Context) -> Option<String> {
        if ctx.text_edit_focused() || self.modal_open() || self.palette_open || self.is_preparing() {
            return None;
        }
        let (i, id) = self.active_ids()?;
        let view = self.views.get(i)?;
        let doc = self.session.get(id)?;
        if view.organize || view.session.forms.focus.is_some() || !doc.allows_modification() {
            return None;
        }
        let page = view.current();
        doc.info.pages.get(page)?;
        Some(format!("{}:{page}:{}", id.0, doc.edit_generation()))
    }

    #[cfg(any(test, target_arch = "wasm32"))]
    pub fn folio_paste_bitmap(&mut self, ctx: &egui::Context, target: &str, data: &[u8]) -> Result<(), String> {
        if self.folio_image_target(ctx).as_deref() != Some(target) {
            return Err("문서나 페이지가 바뀌었습니다. 다시 붙여넣으세요.".into());
        }
        let (i, _) = self.active_ids().ok_or("PDF를 먼저 여세요.")?;
        let page = self.views[i].current();
        if data.len() > crate::create_ui::MAX_IMAGE_BYTES || data.is_empty() {
            return Err("그림 파일은 64MB까지 붙여넣을 수 있습니다.".into());
        }
        let (w, h, rgba) = pdfcraft_engine::Document::folio_clip_pixels(
            data, (crate::create_ui::MAX_IMAGE_BYTES / 4) as u64,
        ).map_err(|_| String::from("그림을 읽지 못했거나 크기가 너무 큽니다."))?;
        let (width, height) = (w as usize, h as usize);
        if width > crate::create_ui::MAX_IMAGE_SIDE || height > crate::create_ui::MAX_IMAGE_SIDE {
            return Err("그림의 가로와 세로는 각각 16,384픽셀까지 지원합니다.".into());
        }
        let image = crate::create_ui::Clip::Image { width, height, rgba };
        if self.paste_image_with_system(ctx, page, None, None, None, false, Some(image)) {
            Ok(())
        } else {
            Err("현재 페이지에 그림을 붙여넣을 수 없습니다.".into())
        }
    }

    #[cfg(any(test, target_arch = "wasm32"))]
    pub fn folio_paste_cached(&mut self, ctx: &egui::Context) -> bool {
        let Some((i, _)) = self.active_ids() else { return false };
        if self.folio_image_target(ctx).is_none() || self.clipboard.has(&[TEXT])
            || (self.last_copied_image.is_none() && self.last_copied_file.is_none()) {
            return false;
        }
        let page = self.views[i].current();
        self.paste_image_with_system(ctx, page, None, None, None, false, None)
    }

    /// Paste the integration's delivered pixels''')
# A sandbox can be a secure context yet not expose navigator.clipboard.
# Keep local paste working in either case.
replace(clipboard, '''                out.copy_image(color_image(&data).ok_or(ClipboardError::BadImage)?);''',
        '''                #[cfg(target_arch = "wasm32")]
                if !web_sys::window().is_some_and(|window|
                    js_sys::Reflect::get(window.navigator().as_ref(), &"clipboard".into()).ok()
                        .and_then(|board| js_sys::Reflect::get(&board, &"write".into()).ok())
                        .is_some_and(|write| write.is_function())) {
                    return Ok(index);
                }
                out.copy_image(color_image(&data).ok_or(ClipboardError::BadImage)?);''')
replace(clipboard, '''    #[test]
    fn folio_web_image_and_newer_text_are_exclusive()''', '''    #[test]
    fn folio_paste_is_bound_to_document_page_and_revision() {
        let (mut app, _) = app_with_clipboard();
        let ctx = egui::Context::default();
        app.clipboard = web_clipboard(&ctx);
        let data = crate::create_ui::png_from_rgba(1, 1, &[0, 255, 0, 255]).unwrap();
        let first = app.folio_image_target(&ctx).unwrap();
        app.create_blank();
        let second = app.folio_image_target(&ctx).unwrap();
        assert_ne!(first, second);
        assert!(app.folio_paste_bitmap(&ctx, &first, &data).is_err());
        assert!(app.folio_paste_bitmap(&ctx, &second, &[]).is_err());
        assert!(app.folio_paste_bitmap(&ctx, &second, &[1, 2, 3]).is_err());
        assert_eq!(app.folio_image_target(&ctx).unwrap(), second);
        app.folio_paste_bitmap(&ctx, &second, &data).unwrap();
        assert!(app.folio_paste_bitmap(&ctx, &second, &data).is_err());
        assert!(app.session.get(app.views[0].id).unwrap().page_images(0).is_empty());
        assert_eq!(app.session.get(app.views[1].id).unwrap().page_images(0).len(), 1);
        assert!(app.last_copied_image.is_some());
        assert!(app.folio_paste_cached(&ctx));
        assert_eq!(app.session.get(app.views[1].id).unwrap().page_images(0).len(), 2);
    }

    #[test]
    fn folio_web_image_and_newer_text_are_exclusive()''')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "apps/pdfcraft-web/src/main.rs", 'InstallSpec::new(ShellInfo::default(), std::sync::Arc::new(craft::window::system::SystemWindows))',
        'InstallSpec::new(ShellInfo::default().os(craft::host::target::Os::of_egui(cc.egui_ctx.os())), std::sync::Arc::new(craft::window::system::SystemWindows))')

from frame.host_language import install as bind_language
bind_language(repo, "pdf", replace)
# Without a Folio frame, retain the system locale for automatic preferences.
replace(ui / "i18n.rs", 'Lang::from_code(pref).or_else(||Lang::from_code(crate::folio_locale()))',
        """Lang::from_code(pref).or_else(|| {
            if cfg!(target_arch = "wasm32") { Lang::from_code(crate::folio_locale()) } else { None }
        })""")
# Keep the host fallback separate from the effective language of custom controls.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::current().code() != "ko" }')

# The single-tab question and Close All both use CloseScope::Close.
# Remember the single-tab origin through any signature question, then bind
# it to the browser ticket. A download does not confirm Folio wrote the PDF.
guard = '    pub(crate) close_guard: Option<craft::quit::CloseGuard<DocId>>,'
replace(ui / "lib.rs", guard, guard + '''
    #[cfg(target_arch = "wasm32")]
    pub(crate) folio_tab_question: Option<DocId>,''')
replace(ui / "app.rs", '            close_guard: None,', '''            close_guard: None,
            #[cfg(target_arch = "wasm32")]
            folio_tab_question: None,''')
closing = ui / "editing/close.rs"
start = '        self.close_guard = Some(CloseGuard::new(scope, docs));'
replace(closing, start, '''        #[cfg(target_arch = "wasm32")]
        { self.folio_tab_question = None; }
''' + start)
single = '            self.begin_close(ctx, CloseScope::Close, vec![id]);'
replace(closing, single, single + '''
            #[cfg(target_arch = "wasm32")]
            { self.folio_tab_question = Some(id); }''')
replace(closing, '        self.close_guard_dialog = None;', '''        self.close_guard_dialog = None;
        #[cfg(target_arch = "wasm32")]
        { self.folio_tab_question = None; }''')
save = ui / "editing/save.rs"
replace(save, 'struct BrowserSave {\n    ticket: PickId,', '''struct BrowserSave {
    ticket: PickId,
    folio_tab_close: bool,''')
replace(save, '        pending.browser = Some(BrowserSave { ticket, snapshot });', '''        let folio_tab_close = self.folio_tab_question == Some(id)
            && self.close_guard.as_ref().is_some_and(|g| g.current() == Some(&id));
        pending.browser = Some(BrowserSave { ticket, snapshot, folio_tab_close });''')
replace(save, '            Picked::Downloaded(file) => {', '''            Picked::Downloaded(_) if browser.folio_tab_close => false,
            Picked::Downloaded(file) => {''')

# Let Folio wait for the editor's own save decision before restoring the
# previously selected document. Keep the guard and its answers private.
with (repo / "crates/ui-egui/src/lib.rs").open("a", encoding="utf-8") as out:
    out.write("""
impl PdfCraftApp {
    pub fn folio_close_pending(&self) -> bool {
        self.close_guard.is_some()
    }
}
""")

# Share the existing document Korean face between Add Text and FreeText.
# A separate script key keeps glyph IDs local to their owning font. The
# original strings, style metadata and the user's font-resource choices stay
# with their existing writers. No font bytes or input files are added here.
def _folio_pdf_hangul():
    fonts = repo / "crates/fonts/src"
    added = repo / "crates/edit/src/added"
    annot = repo / "crates/annot/src"
    shaping = fonts / "shaping.rs"
    pieces = fonts / "shaped_text.rs"
    layout = added / "layout.rs"
    draw = added / "draw.rs"
    appearance = annot / "appearance.rs"
    modify = annot / "modify.rs"

    replace(shaping, "pub enum ShapedScript {\n    Arabic,", "pub enum ShapedScript {\n    Korean,\n    Arabic,")
    replace(shaping, "            Self::Arabic => crate::document_arabic_font(),",
            """            Self::Korean => crate::document_korean_font(),
            Self::Arabic => crate::document_arabic_font(),""")
    replace(shaping, "    let cache = match script {",
            """    static KOREAN: OnceLock<Option<(FontRef<'static>, ShaperData)>> = OnceLock::new();
    // An early query before web registration must not cache a missing face.
    if script == ShapedScript::Korean { script.font()?; }
    let cache = match script {
        ShapedScript::Korean => &KOREAN,""")
    replace(shaping, """    buffer.set_script(match kind {
        ShapedScript::Arabic => script::ARABIC,
        ShapedScript::Hebrew => script::HEBREW,
        ShapedScript::Thai => script::THAI,
        ShapedScript::Latin => match latin_run(text) {
            LatinRun::Greek => script::GREEK,
            LatinRun::Cyrillic => script::CYRILLIC,
            LatinRun::Latin => script::LATIN,
        },
    });""", """    match kind {
        ShapedScript::Korean => buffer.guess_segment_properties(),
        ShapedScript::Arabic => buffer.set_script(script::ARABIC),
        ShapedScript::Hebrew => buffer.set_script(script::HEBREW),
        ShapedScript::Thai => buffer.set_script(script::THAI),
        ShapedScript::Latin => buffer.set_script(match latin_run(text) {
            LatinRun::Greek => script::GREEK,
            LatinRun::Cyrillic => script::CYRILLIC,
            LatinRun::Latin => script::LATIN,
        }),
    }""")
    replace(shaping, "ShapedScript::Hebrew | ShapedScript::Thai | ShapedScript::Latin =>",
            "ShapedScript::Korean | ShapedScript::Hebrew | ShapedScript::Thai | ShapedScript::Latin =>")
    replace(shaping, "fn shape_script(text: &str,", """pub(crate) fn shape_korean(text: &str) -> Result<Vec<ShapedCluster>, GlyphError> {
    shape_script(text, false, ShapedScript::Korean)
}

fn shape_script(text: &str,""")
    replace(pieces, '                ShapedScript::Thai => "Thai",',
            '''                ShapedScript::Korean => "Korean",
                ShapedScript::Thai => "Thai",''')

    # Split out Korean syllables and conjoining jamo only. Preserve the existing
    # Thai/standard font split of every other part of a FreeText appearance.
    replace(pieces, "pub const GLYPHS_PER_FONT: usize = 240;", r'''pub const GLYPHS_PER_FONT: usize = 240;

pub fn folio_hangul(c: char) -> bool {
    matches!(u32::from(c), 0x1100..=0x11FF | 0x3130..=0x318F | 0xA960..=0xA97F |
        0xAC00..=0xD7A3 | 0xD7B0..=0xD7FF | 0xFFA0..=0xFFDC)
}

pub fn folio_shape(text: &str) -> Result<Vec<ShapedCluster>, GlyphError> {
    crate::shaping::shape_korean(text)
}

// Preflight whole runs, not individual jamo: the shaper may compose the
// corresponding syllable. Keep the input bytes in each cluster for ToUnicode.
pub fn folio_unavailable(text: &str) -> Option<char> {
    let mut checked = HashSet::new();
    for run in text.split(|c| !folio_hangul(c)).filter(|s| !s.is_empty()) {
        let Ok(shaped) = folio_shape(run) else {
            return run.chars().find(|c| folio_shape(&c.to_string()).is_err()).or_else(|| run.chars().next());
        };
        for cluster in shaped {
            for (id, _) in cluster.glyphs {
                if checked.insert(id) && shaped_glyph(ShapedScript::Korean, id).is_err() {
                    return cluster.text.chars().next().or_else(|| run.chars().next());
                }
            }
        }
    }
    None
}

pub fn folio_comment_problem(text: &str) -> Option<char> {
    if !text.chars().any(folio_hangul) { return first_undrawable(text); }
    folio_unavailable(text).or_else(|| {
        let rest: String = text.chars().map(|c| if folio_hangul(c) { ' ' } else { c }).collect();
        first_undrawable(&rest)
    })
}

pub fn folio_comment_pieces(line: &str) -> Result<Vec<Piece>, GlyphError> {
    let mut pieces = Vec::new();
    let mut chars = line.char_indices().peekable();
    while let Some((start, c)) = chars.next() {
        let korean = folio_hangul(c);
        while chars.peek().is_some_and(|&(_, ch)| folio_hangul(ch) == korean) {
            chars.next();
        }
        let end = chars.peek().map_or(line.len(), |&(i, _)| i);
        let run = line.get(start..end).ok_or(GlyphError::Missing)?;
        if korean {
            pieces.push(Piece::Shaped(folio_shape(run)?));
        } else {
            pieces.extend(thai_pieces(run)?);
        }
    }
    Ok(pieces)
}

// Unlike generic appearances, a failed Korean run must not silently send
// the entire line to the WinAnsi encoder. The editor retains the draft.
pub fn folio_comment_lines(lines: &[String], fonts: &mut Dict) -> Option<(Vec<Vec<Piece>>, ShapedFonts)> {
    if !lines.iter().any(|s| s.chars().any(folio_hangul)) {
        return Some(appearance_lines(lines, fonts));
    }
    let pieces = lines.iter().map(|line| folio_comment_pieces(line)).collect::<Result<Vec<_>, _>>().ok()?;
    let shaped = ShapedFonts::new(clusters(pieces.iter().map(Vec::as_slice)),
        shaped_glyph, &Dict::new(), fonts, "PCFoKo", &mut |o| o).ok()?;
    Some((pieces, shaped))
}''')
    replace(pieces, """    let pieces = thai_pieces(line).ok()?;
    let mut reach: Option<[f64; 2]> = None;""", """    folio_reach(thai_pieces(line).ok()?)
}

pub fn folio_comment_reach(line: &str) -> Option<[f64; 2]> {
    if !line.chars().any(folio_hangul) { return thai_reach(line); }
    folio_reach(folio_comment_pieces(line).ok()?)
}

fn folio_reach(pieces: Vec<Piece>) -> Option<[f64; 2]> {
    let mut reach: Option<[f64; 2]> = None;""")

    # Do not detach a medial or final jamo from the preceding Hangul in a
    # long wrapped word. Add Text already wraps whole shaped clusters.
    replace(fonts / "lib.rs", "                if !shaped_text::joins_previous(ch) {",
            """                let medial_or_final = matches!(ch as u32,
                    0x1160..=0x11FF | 0xD7B0..=0xD7C6 | 0xD7CB..=0xD7FB)
                    && word.get(..i).and_then(|s| s.chars().next_back()).is_some_and(shaped_text::folio_hangul);
                if !shaped_text::joins_previous(ch) && !medial_or_final {""")

    # The Add Text writer already owns the bounded Type3 writer, ActualText,
    # and PCAr resource lifecycle. Prefer a selected embedded font as before.
    replace(layout, "        let thai = para.chars().any(is_thai);",
            """        let thai = para.chars().any(is_thai)
            || (t.font_resource.is_none() && para.chars().any(pdfcraft_fonts::shaped_text::folio_hangul));""")
    replace(layout, """    if t.font_resource.is_some() {
        return None;
    }""", """    if t.font_resource.is_some() {
        return None;
    }
    if t.text.chars().any(pdfcraft_fonts::shaped_text::folio_hangul) {
        if let Some(c) = pdfcraft_fonts::shaped_text::folio_unavailable(&t.text) {
            return Some(c);
        }
        // This temporary validation string keeps run boundaries. Never store
        // it in the draft, the document dictionary or the ActualText stream.
        let text = t.text.chars().map(|c| if pdfcraft_fonts::shaped_text::folio_hangul(c) { ' ' } else { c }).collect();
        return first_undrawable(&AddedText { text, ..t.clone() });
    }""")
    replace(layout, "            let script = if is_thai(c) {",
            """            let script = if pdfcraft_fonts::shaped_text::folio_hangul(c) {
                Some(ShapedScript::Korean)
            } else if is_thai(c) {""")
    replace(layout, "                    ShapedScript::Thai => shape_thai(&s).map_err(|e| thai_error(e, &s))?,",
            """                    ShapedScript::Korean => pdfcraft_fonts::shaped_text::folio_shape(&s)
                        .map_err(|_| EditError::Invalid("This font cannot render the Korean text.".into()))?,
                    ShapedScript::Thai => shape_thai(&s).map_err(|e| thai_error(e, &s))?,""")
    replace(draw, "            ShapedScript::Thai => thai_error(e, &c.text),",
            """            ShapedScript::Korean => EditError::Invalid("Unable to draw a Korean character in this PDF.".into()),
            ShapedScript::Thai => thai_error(e, &c.text),""")
    replace(draw, "            if t.text.chars().any(is_thai)\n                || face_or_new(",
            """            if t.text.chars().any(shaped_text::folio_hangul)
                || t.text.chars().any(is_thai)
                || face_or_new(""")

    # FreeText and callouts use a separate appearance stream. Don't relax the
    # WinAnsi checks in controls, marks, redactions, headers or form fields.
    replace(appearance, "    shaped_text::thai_width(text, size, |s, size| face.text_width(s, size))",
            """    if text.chars().any(shaped_text::folio_hangul)
        && let Ok(pieces) = shaped_text::folio_comment_pieces(text)
    {
        return shaped_text::pieces_width(&pieces, size, 0.0, |s, size| face.text_width(s, size));
    }
    shaped_text::thai_width(text, size, |s, size| face.text_width(s, size))""")
    replace(appearance, "line.and_then(|l| shaped_text::thai_reach(l))",
            "line.and_then(|l| shaped_text::folio_comment_reach(l))")
    replace(appearance, 'shaped_text::first_undrawable(&text(b"Contents")?)?',
            'shaped_text::folio_comment_problem(&text(b"Contents")?)?')
    replace(appearance, "    let (pieces, shaped) = shaped_text::appearance_lines(&lines, &mut fonts);",
            "    let (pieces, shaped) = shaped_text::folio_comment_lines(&lines, &mut fonts)?;")
    replace(annot / "create.rs", "    if !text.chars().any(pdfcraft_fonts::shaped_text::is_thai) {",
            """    if !text.chars().any(|c| pdfcraft_fonts::shaped_text::is_thai(c) || pdfcraft_fonts::shaped_text::folio_hangul(c)) {""")

    # A valid appearance imported from another PDF producer may use a custom
    # font unavailable to this writer. Preserve the previous no-redraw guard
    # for such comments while allowing edits of our own generated resources.
    replace(modify, "pub(crate) fn refuse_foreign_text(doc: &Document, d: &Dict) -> Result<(), AnnotError> {",
            """pub(crate) fn refuse_foreign_text(doc: &Document, d: &Dict) -> Result<(), AnnotError> {
    fn folio_appearance(doc: &Document, d: &Dict) -> Option<bool> {
        let ap = doc.resolve(d.get(b"AP")?);
        let normal = doc.resolve(ap.as_dict()?.get(b"N")?);
        let Object::Stream(stream) = &*normal else { return None };
        let resources = doc.resolve(stream.dict.get(b"Resources")?);
        let fonts = doc.resolve(resources.as_dict()?.get(b"Font")?);
        let own = fonts.as_dict()?.iter().any(|(key, _)| key.starts_with(b"PCFoKo"));
        Some(own)
    }""")
    replace(modify, "    if drawn_elsewhere && let Some((what, c)) = appearance::undrawable_text(d) {",
            """    if drawn_elsewhere && d.name(b"Subtype") == Some(b"FreeText")
        && text_value(doc, d, b"Contents").is_some_and(|s| s.chars().any(pdfcraft_fonts::shaped_text::folio_hangul))
        && folio_appearance(doc, d) != Some(true)
    {
        return Err(AnnotError::Undrawable("This comment uses a different font. Its original appearance was kept.".into()));
    }
    if drawn_elsewhere && let Some((what, c)) = appearance::undrawable_text(d) {""")
    replace(modify, "    match free_text.then(|| pdfcraft_fonts::shaped_text::thai_refusal(text)).flatten() {",
            """    if free_text && let Some(c) = pdfcraft_fonts::shaped_text::folio_comment_problem(text)
        && !pdfcraft_fonts::shaped_text::is_thai(c)
    {
        return Err(AnnotError::Undrawable(format!("The PDF text fonts cannot draw U+{:04X}.", u32::from(c))));
    }
    match free_text.then(|| pdfcraft_fonts::shaped_text::thai_refusal(text)).flatten() {""")

    # Preserve the comment editor on failed submission and use the existing
    # localized missing-character notice. Sticky notes are not painted text.
    replace(ui / "tools/comments/composer.rs",
            """    let text = output.posted?;
    let c = view.session.comments.composer.take()?;""",
            """    let text = output.posted?;
    let free_text = matches!(c.kind, ComposerKind::TextBox { .. } | ComposerKind::Callout { .. })
        || matches!(c.kind, ComposerKind::Edit(index) if info.annotations.iter()
            .any(|a| a.page == page && a.index == index && a.subtype == "FreeText"));
    if free_text && let Some(ch) = pdfcraft_fonts::shaped_text::folio_comment_problem(&text) {
        c.text = text;
        c.focus = true;
        view.session.objects.notice = Some(crate::content_ui::undrawable_message(ch));
        return None;
    }
    let c = view.session.comments.composer.take()?;""")


_folio_pdf_hangul()
