# Use Folio's Korean catalog and shared document tabs. Command IDs and
# theme names are serialized in files, so only change display labels here.
# Only a WebAssembly frame has a host locale and a parent title bar.
# Keep the standalone language registry and system fallback intact.
native_languages = 'pub static LANGUAGES: [&str; 4] = ["en", "de", "fr", "es"];'
replace(ui / "i18n.rs", native_languages,
        '#[cfg(not(target_arch = "wasm32"))]\n'
        'pub static LANGUAGES: [&str; 5] = ["en", "de", "fr", "es", "ko"];\n'
        '#[cfg(target_arch = "wasm32")]\n'
        'pub static LANGUAGES: [&str; 5] = ["ko", "en", "de", "fr", "es"];')
# The upstream registry test enumerates the four original locales. Keep its
# exact equality check with the fifth catalog Folio ships. The native
# locale integration test also exercises switching and a real Hangul layout.
replace(ui / "i18n/tests.rs", "French and Spanish are offered", "French, Spanish and Korean are offered")
replace(ui / "i18n/tests.rs", 'for code in ["fr", "es"] {', 'for code in ["fr", "es", "ko"] {')
replace(ui / "i18n.rs", 'Lang::from_code(pref).unwrap_or_else(system_lang)',
        '#[cfg(target_arch = "wasm32")]\n'
        '        let language = Lang::from_code(pref).or_else(||Lang::from_code("ko"));\n'
        '        #[cfg(not(target_arch = "wasm32"))]\n'
        '        let language = Lang::from_code(pref);\n'
        '        language.unwrap_or_else(system_lang)')
replace(ui / "app.rs", '        AppShell::new(WindowKey::main())\n'
        '            .title_bar(|_| None, |ui, cx, app| ribbon::title_bar(app, ui, cx))',
        '        let shell = AppShell::new(WindowKey::main());\n'
        '        #[cfg(not(target_arch = "wasm32"))]\n'
        '        let shell = shell.title_bar(|_| None, |ui, cx, app| ribbon::title_bar(app, ui, cx));\n'
        '        shell')
replace(repo / "apps/deckcraft-web/src/web.rs", 'let hide_about_community_link = query_flag("embedded");',
        'let hide_about_community_link = true;')

# Track only the automatic first blank. The host's adoption path closes it
# after a successful open, leaving edited and user-created decks intact.
replace(repo / "apps/deckcraft-web/src/web.rs",
        'else if let Err(e) = app.run("file.new", serde_json::json!({})) {',
        'else if let Err(e) = app.start_for_host() {')
replace(ui / "app/files.rs",
        'd.uid == uid && d.path.is_none() && !d.is_dirty()',
        'd.uid == uid && d.path.is_none() && d.revision == 1 && !d.is_dirty() && d.composition.is_none() && d.interaction.is_none()')

# In a Folio frame, opening, saving and closing belong to the host.
entries = 'pub fn entries(has_doc: bool) -> (Vec<Nav>, Vec<Nav>, Vec<Nav>) {'
replace(ui / "backstage.rs", entries, entries + """
    if cfg!(target_arch = "wasm32") {
        let document = if has_doc {
            vec![Nav::Page(Page::Info), Nav::Page(Page::Print), Nav::Page(Page::Export)]
        } else {
            Vec::new()
        };
        return (vec![Nav::Page(Page::New)], document, vec![Nav::Options]);
    }""")
replace(ui / "backstage/files.rs", '    let _ = Link::new(tl!("Join the ArtCraft community on Discord")).url(deckcraft_engine::links::DISCORD).show(ui);', '')

# The empty list omits only the inner tab strip. Ribbon::show consumes
# the bound current key to render its groups and keep the overflow menu.
ribbon = ui / "ribbon.rs"
replace(ribbon, 'fn contextual(app: &SlideApp)', 'pub fn contextual(app: &SlideApp)')
replace(ribbon, 'const TABS: [&str; 10]', 'pub const TABS: [&str; 10]')
replace(ribbon, '    let tabs = tabs(app);',
        '    let tabs = if cfg!(target_arch = "wasm32") { Vec::new() } else { tabs(app) };')

# A fast move and release may arrive in the same WebKit frame. Preserve the
# event order, including the original press position, without promoting hover.
web=repo / "apps/deckcraft-web/src/web.rs"
from pathlib import Path
with web.open("a") as out:
    out.write("\n"+Path(__file__).with_name("pointer.rs").read_text())
replace(web, "        self.app.raw_input_hook(ctx, raw);", """        folio_pointer_frames(ctx, raw);
        if raw.events.iter().any(|ev| matches!(ev, egui::Event::WindowFocused(false))) {
            self.app.session.cancel_drag();
        }
        self.app.raw_input_hook(ctx, raw);""")

from frame.host_language import apply_captions
apply_captions(ui, "deck")

# Keep the anchor and preset IDs in the command while changing its caption.
replace(ui / 'ribbon/masters.rs', '.label(format!("{n} Slide{}", if n == 1 { "" } else { "s" }))',
        """.label(if crate::folio_english() {
                        format!("{n} Slide{}", if n == 1 { "" } else { "s" })
                    } else {
                        format!("슬라이드 {n}장")
                    })""")
replace(ui / 'ribbon/table.rs', '                for (label, anchor, position) in [("Top", "top", "top"), ("Center", "middle", "center"), ("Bottom", "bottom", "bottom")] {',
        """                for (en, ko, anchor, position) in [
                    ("Top", "위쪽", "top", "top"), ("Center", "가운데", "middle", "center"), ("Bottom", "아래쪽", "bottom", "bottom"),
                ] {
                    let label = if crate::folio_english() { en } else { ko };""")
replace(ui / 'ribbon/table.rs', '.tooltip(format!("Align text to the {position} of the cell"))',
        """.tooltip(if crate::folio_english() {
                            format!("Align text to the {position} of the cell")
                        } else {
                            format!("셀 {ko}에 맞춤")
                        })""")
replace(ui / 'ribbon/table.rs', '                    for (label, preset) in [("Normal", "normal"), ("None", "none"), ("Narrow", "narrow"), ("Wide", "wide")] {',
        """                    for (en, ko, preset) in [
                        ("Normal", "보통", "normal"), ("None", "없음", "none"), ("Narrow", "좁게", "narrow"), ("Wide", "넓게", "wide"),
                    ] {
                        let label = if crate::folio_english() { en } else { ko };""")

# The shared UI face omits several macOS key glyphs. Keep this OFL subset
# last in each UI fallback chain. Never use it as a slide's document font.
from hashlib import sha256
from pathlib import Path

keys = (Path(__file__).resolve().parents[1] / "dependencies/FolioKeys.ttf").read_bytes()
if sha256(keys).hexdigest() != "0d806a8f5ea4d769c007d0750fad24b0cdf45b4a8c02d345eb007809329a03e7":
    raise ValueError("Check Folio Keys and its OFL before embedding")
(ui / "FolioKeys.ttf").write_bytes(keys)
replace(ui / "theme.rs", "    add_fallback_faces(&mut defs, extra);", """    add_fallback_faces(&mut defs, extra);
    defs.font_data.insert("folio-keys".into(), std::sync::Arc::new(
        FontData::from_static(include_bytes!("FolioKeys.ttf"))));
    for families in defs.families.values_mut() {
        families.push("folio-keys".into());
    }""")

# The current release builds both the editing window and the audience window with
# app::ui_fonts(). The older theme helper alone does not seed the runtime.
replace(ui / "app.rs", """    // craft-fonts has no emoji face.
    let mut emoji = craft::ui::fonts::Emoji::default();""", """    let mut faces = faces;
    if let Some(bytes) = crate::OFFICER_FONT.get() {
        faces.push(craft::ui::fonts::EmbeddedFace {
            family: "Noto Sans KR", style: "Regular", scripts: &["Kore"],
            index: 0, bytes, role: None,
        });
    }
    faces.push(craft::ui::fonts::EmbeddedFace {
        family: "Folio Keys", style: "Regular", scripts: &["Zsym"],
        index: 0, bytes: include_bytes!("FolioKeys.ttf"), role: None,
    });
    // craft-fonts has no emoji face.
    let mut emoji = craft::ui::fonts::Emoji::default();""")
replace(ui / "app.rs", "        .craft_faces(&faces)", """        .craft_faces(&faces)
        .languages(&["ko", "en", "de", "fr", "es"])""")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "apps/deckcraft-web/src/web.rs", 'let shell_info = ShellInfo::default();',
        'let shell_info = ShellInfo::default().os(craft::host::target::Os::of_egui(cc.egui_ctx.os()));')

# Korean words are separated by spaces. The shared model drives selection,
# arrow navigation and word deletion. Preserve its scalar offsets, even in NFD.
words = repo / "crates/model/src/words.rs"
replace(words, "each CJK ideograph, kana or Hangul syllable", "each CJK ideograph or kana")
replace(words, "/// CJK ideographs, kana and Hangul: every one is a word of its own.",
        "/// CJK ideographs and kana are separate. Korean letters use the word class below.")
replace(words, "        c if is_ideo(c) => Class::Ideo,", r"""        '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}' | '\u{a960}'..='\u{a97f}'
        | '\u{ac00}'..='\u{d7ff}' | '\u{ffa0}'..='\u{ffdc}' => Class::Word,
        c if is_ideo(c) => Class::Ideo,""")
# Keep the other scripts' token boundaries in the mixed-language regression.
replace(words, "|한|국|어 |문|장 |", "|한국어 |문장 |")
replace(words, "    fn cjk_each_character() {", r"""    fn korean_word_navigation() {
        let nfd = "\u{1111}\u{1161}\u{110b}\u{1175}\u{11af}";
        for word in ["파일", nfd, "ㄱㅏㄴㅏ", "보고서2"] {
            let line = format!("한글 {word}");
            let end = line.chars().count();
            assert_eq!(prev_stop(&line, end), Some(3));
            assert_eq!(next_stop(&line, 3), Some(end));
            assert_eq!(word_at(&line, 4), (3, end));
            assert_eq!(delete_forward_end(&line, 3), Some(end));
        }
        assert_eq!(word_at("문서, 그림", 1), (0, 2));
    }

    #[test]
    fn cjk_and_korean_boundaries() {""")


# Resolve names for presentation only. The document's proofreading and date
# tags must still travel unchanged, including when the locale is not listed.
replace(ui / "canvas/squiggles.rs",
        """    if ctx.fonts_mut(|f| f.has_glyphs(&egui::FontId::proportional(13.0), &name)) { name } else { tag.to_string() }""",
        """    // An unknown proofing tag is user data, never a catalog key.
    if name == tag {
        return name;
    }
    let supported = |text: &str| ctx.fonts_mut(|fonts| fonts.has_glyphs(&egui::FontId::proportional(13.0), text));
    let localized = crate::i18n::t(&name);
    if supported(localized) {
        return localized.to_owned();
    }
    if localized != name && supported(&name) {
        return name;
    }
    let (en, ko) = match tag.to_ascii_lowercase().as_str() {
        "he-il" => ("Hebrew", "히브리어"),
        "ar-sa" => ("Arabic", "아랍어"),
        _ => return tag.to_owned(),
    };
    if !crate::folio_english() && supported(ko) { ko.to_owned() } else { en.to_owned() }""")
replace(ui / 'dialogs/date_time.rs', 'List::new("Available formats")',
        'List::new(if crate::folio_english() { "Available formats" } else { tl!("Available formats:") })')
replace(ui / "dialogs/date_time.rs", 'DATE_LANGS.iter().map(|(tag, name)| ((*tag).into(), (*name).into()))',
        'DATE_LANGS.iter().map(|(tag, name)| ((*tag).into(), crate::i18n::t(name).into()))')

# New object names follow the effective UI preference. Headless calls have
# no active UI and retain their existing Korean defaults.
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
replace(ui / "i18n.rs", 'pub fn set_current(lang: Lang) {',
        '''pub fn set_current(lang: Lang) {
    deckcraft_engine::folio_default_language(lang.code()=="ko");''')
initial = 'let mut app = SlideApp::new(&cc.egui_ctx, platform).map_err(|error| std::io::Error::other(error.to_string()))?;'
replace(web, initial, initial + '''
                    deckcraft_ui_egui::i18n::set_current(deckcraft_ui_egui::i18n::Lang::from_pref(&app.ui.language));''')

# Translate the generated example, before chart parameters replace it. Imported
# charts, series supplied by callers and explicit (including null) titles skip
# this path. Keep the model's file-reader and round-trip defaults unchanged.
charts = repo / "crates/engine/src/cmd/insert/chart.rs"
replace(charts, '    let mut c = Chart::sample(kind);', '''    let mut c = Chart::sample(kind);
    if crate::folio_korean() {
        c.title = Some("차트 제목".into());
        let label = |s: &mut String| {
            let translated = match s.as_str() {
                "Q1" => "1분기", "Q2" => "2분기", "Q3" => "3분기", "Q4" => "4분기",
                "Jan" => "1월", "Feb" => "2월", "Mar" => "3월", "Apr" => "4월",
                "May" => "5월", "Jun" => "6월", "Jul" => "7월", "Aug" => "8월",
                "Mon" => "월", "Tue" => "화", "Wed" => "수", "Thu" => "목", "Fri" => "금",
                "Group A" => "그룹 A", "Group B" => "그룹 B",
                "High" => "고가", "Low" => "저가", "Close" => "종가",
                other => {
                    if let Some(number) = other.strip_prefix("Series ") {
                        *s = format!("계열 {number}");
                    }
                    return;
                }
            };
            *s = translated.into();
        };
        c.categories.iter_mut().for_each(label);
        c.category_levels.iter_mut().flatten().for_each(label);
        for series in &mut c.series {
            label(&mut series.name);
        }
    }''')
source = charts.read_text()
if source.count('unwrap_or("Series")') != 2:
    raise ValueError("Review Deck's series-name defaults")
charts.write_text(source.replace('unwrap_or("Series")', 'unwrap_or(if crate::folio_korean() { "계열" } else { "Series" })'))

# The standard layout title is shown in three different galleries. Resolve
# only those names for display. The layout identifier, stored name and
# rename field must continue to refer to the same master in the document.
with (ui / "i18n.rs").open("a") as file:
    file.write('''
pub(crate) fn folio_layout(name: &str) -> &str {
    match name {
        "Title Slide" | "Title and Content" | "Section Header" | "Two Content" | "Comparison"
        | "Title Only" | "Blank" | "Content with Caption" | "Picture with Caption"
        | "Title and Vertical Text" | "Vertical Title and Text" => t(name),
        _ => name,
    }
}
''')
for gallery in ["panels/thumbs.rs", "canvas/context_menu.rs"]:
    replace(ui / gallery, "(layout.name.clone(), layout.id.0)",
            "(crate::i18n::folio_layout(&layout.name).to_owned(), layout.id.0)")
replace(ui / "panels/thumbs.rs", "((mi, Some(li)), layout.name.clone())",
        "((mi, Some(li)), crate::i18n::folio_layout(&layout.name).to_owned())")
replace(ui / "panels/thumbs.rs", "doc.masters[master].layouts[layout].name.clone()",
        "crate::i18n::folio_layout(&doc.masters[master].layouts[layout].name).to_owned()")
replace(ui / "ribbon/galleries.rs", "layout.name.as_str().into()",
        "crate::i18n::folio_layout(&layout.name).into()")
replace(ui / "ribbon/galleries.rs", "let name = &layouts[item.at].name;",
        "let name = crate::i18n::folio_layout(&layouts[item.at].name).to_owned();")

# The drawing preset id and any stored or user-supplied name are untouched.
# Tile labels are localized independently from automatic names for new objects.
from pathlib import Path
import json

gallery = ui / "ribbon/galleries.rs"
replace(gallery, "preset.name, preset.label,", "preset.name, crate::i18n::t(preset.label),")
replace(gallery, "tiles.push((*name, *label, IconSpec::glyph(glyph)))",
        "tiles.push((*name, crate::i18n::t(label), IconSpec::glyph(glyph)))")
replace(gallery, "TileGroup::new(cat.label(), start, tiles.len() - start, cat.label())",
        "TileGroup::new(cat.label(), start, tiles.len() - start, crate::i18n::t(cat.label()))")

cmd = repo / "crates/engine/src/cmd"
labels = json.loads((Path(__file__).with_name("ko") / "deck.json").read_text())
def rust(text):
    return json.dumps(text, ensure_ascii=False)
stems = (
    'Line', 'Arrow', 'Connector', 'Rectangle', 'Text Box', 'Oval',
    'Isosceles Triangle', 'Right Triangle', 'Parallelogram', 'Trapezoid', 'Diamond', 'Regular Pentagon',
    'Hexagon', 'Heptagon', 'Octagon', 'Decagon', 'Dodecagon', 'Partial Circle',
    'Quarter Wedge', 'Chord', 'Teardrop', 'Frame', 'Corner Tabs', 'Half Frame',
    'L-Shape', 'Diagonal Stripe', 'Cross', 'Plaque', 'Cylinder', 'Cube',
    'Bevel', 'Donut', '"Not Allowed" Symbol', 'Block Arc', 'Folded Corner', 'Smiley Face',
    'Heart', 'Lightning Bolt', 'Sun', 'Moon', 'Cloud', 'Gear',
    'Funnel', 'Arc', 'Double Bracket', 'Double Brace', 'Left Bracket', 'Right Bracket',
    'Left Brace', 'Right Brace', 'Chart Marker', 'Callout', 'Plus Sign', 'Minus Sign',
    'Multiplication Sign', 'Division Sign', 'Equals', 'Not Equal', 'Flowchart', 'Explosion',
    'Star', 'Ribbon', 'Scroll', 'Wave', 'Double Wave', 'Speech Bubble',
    'Thought Bubble', 'Action Button', 'Picture', 'Table', 'Chart', 'Video',
    'Audio', 'TextBox', 'Shape', '3D Model',
)
names = "\n".join(f"        {rust(key)} => {rust(labels[key])}," for key in stems)
replace(cmd / "insert.rs", """pub(crate) fn auto_name_base(shape: &Shape) -> String {
    match &shape.kind {""", """pub(crate) fn auto_name_base(shape: &Shape) -> String {
    let base = original_auto_name(shape);
    if !crate::folio_korean() { return base; }
    match base.as_str() {
""" + names + """
        _ => return base,
    }.to_owned()
}

fn original_auto_name(shape: &Shape) -> String {
    match &shape.kind {""")
replace(cmd / "arrange.rs", 'name: format!("Group {}", n + 1),',
        'name: format!("{} {}", if crate::folio_korean() { "그룹" } else { "Group" }, n + 1),')
replace(cmd / "edit.rs", 'if sh.is_group() { "Group".to_string() }',
        'if sh.is_group() { (if crate::folio_korean() { "그룹" } else { "Group" }).to_string() }')


# The web clipboard bridge cannot query the macOS owner. It hands the text
# back as an egui event. Match a per-copy tag to this exact clipboard entry,
# including cut and cross-slide paste. Replacing Clipboard drops the old tag.
replace(repo / "crates/engine/src/lib.rs", "pub struct Clipboard {", """pub struct Clipboard {
    #[cfg(target_arch = "wasm32")]
    pub folio_object_tag: Option<String>,""")
clip = ui / "app/clipboard.rs"
replace(clip, "        if let Err(error) = ClipboardHandle::of(ctx).offer(&items) {", r'''        #[cfg(target_arch = "wasm32")]
        let items = if text.is_empty() {
            // Only the object branch above offers an item for empty text.
            let tag = folio_object_tag();
            self.session.clipboard.folio_object_tag = Some(tag.clone());
            vec![ClipItem::Text(tag.into())]
        } else {
            items
        };
        if let Err(error) = ClipboardHandle::of(ctx).offer(&items) {''')
replace(clip, "            let pasted = pasted.unwrap_or_default();", '''            let pasted = pasted.unwrap_or_default();
            #[cfg(target_arch = "wasm32")]
            if pasted.image.is_none()
                && let Some(tag) = pasted.text.as_deref().filter(|text| folio_object_tag_format(text))
            {
                if self.session.clipboard.folio_object_tag.as_deref() == Some(tag) {
                    return self.run("edit.paste", json!({})).map(|_| ());
                }
                // A marker from another session must never produce a blank text box.
                return Ok(());
            }''')
replace(clip, '''            let text = match system {''', '''            #[cfg(target_arch = "wasm32")]
            if system.as_deref().is_some_and(folio_object_tag_format) {
                return Ok(());
            }
            let text = match system {''')
with clip.open("a") as file:
    file.write(r'''
// Bind the existing invisible clipboard marker to one copy, without putting
// document bytes or object names on the plain-text clipboard.
#[cfg(target_arch = "wasm32")]
fn folio_object_tag() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static SEQUENCE: AtomicU32 = AtomicU32::new(0);
    let at = web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).unwrap_or_default();
    let id = egui::Id::new((at, SEQUENCE.fetch_add(1, Ordering::Relaxed))).value();
    let mut tag = String::from("\u{2060}");
    for shift in (0..64).step_by(4) {
        tag.push(char::from_u32(0xfe00 + ((id >> shift) & 15) as u32).unwrap());
    }
    tag
}

#[cfg(target_arch = "wasm32")]
fn folio_object_tag_format(text: &str) -> bool {
    text.len() == 51 && text.strip_prefix('\u{2060}')
        .is_some_and(|s| s.chars().all(|c| ('\u{fe00}'..='\u{fe0f}').contains(&c)))
}
''')


# The framework resolves dialog words from the host catalog each frame, outside
# tr(). Extend only this app's embedded Korean table, never the shared checkout.
# The framework substitutes the document name *after* looking up the template.
close_ko = (
    "\n@id\tunsaved.title\t저장하지 않은 변경 사항\n"
    "@id\tunsaved.closing\t닫기 전에 “{name}”의 변경 사항을 저장하시겠습니까?\n"
    "@id\tunsaved.quitting\t종료하기 전에 “{name}”의 변경 사항을 저장하시겠습니까?\n"
    "@id\tunsaved.reverting\t“{name}” 프레젠테이션을 마지막으로 저장한 버전으로 되돌리시겠습니까? 저장하지 않은 변경 사항은 사라집니다.\n"
    "@id\tunsaved.save\t저장\n"
    "@id\tunsaved.dontSave\t저장 안 함\n"
    "@id\tunsaved.yes\t예\n"
    "@id\tunsaved.no\t아니요\n"
    "@id\tunsaved.revert\t되돌리기\n"
    "@id\tunsaved.applyToAll\t모두 적용\n"
    "\tUnsaved Changes\t저장하지 않은 변경 사항\n"
    "\tQuit\t종료\n"
)
replace(ui.parent / "build.rs",
        '        let _ = writeln!(o, "    ({code:?}, {shared}, include_str!({app:?})),");',
        '        let extra = if code == "ko" { ' + json.dumps(close_ko, ensure_ascii=False) + ' } else { "" };\n'
        '        let _ = writeln!(o, "    ({code:?}, {shared}, concat!(include_str!({app:?}), {extra:?})),");')
# Resolve the warning along with the title and buttons even if the host
# switches languages while the dialog is already open.
replace(ui / "dialogs/closing.rs",
        """.note(tl!("Your changes will be lost if you don't save them."))""",
        """.note(craft::ui::runtime::env::Word::plain("Your changes will be lost if you don't save them."))""")

from frame.host_language import install as bind_language
bind_language(repo, "deck", replace)
# Keep the host fallback separate from the effective language of custom controls.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::current().code() != "ko" }')

# Only the display columns of the file-type list are localized. Its first
# column is the original format ID used by both save and export.
from frame.labels import translate_at
translate_at(replace, ui / "i18n.rs", "pub fn tr(lang: Lang, s: &str) -> &str {", {
    "DeckCraft Presentation (*.deckcraft)": "Presentation project (*.deckcraft)",
    "DeckCraft's own format: everything is kept": "Keep all slides and editing data.",
    "DeckCraft prints through a PDF: it opens in your PDF viewer, where you choose the printer.":
        "Choose a printer when the PDF opens in your PDF viewer.",
    "DeckCraft prints through a PDF: it downloads, ready to print from your browser or PDF viewer.":
        "Save the PDF, then print it from your PDF viewer.",
    "Presenter View — DeckCraft": "Presenter View",
}, "s", 'lang.code() == "en"')
replace(ui / "backstage/info.rs", "Entry::new(*id, *label)", "Entry::new(*id, crate::i18n::t(*label))")
replace(ui / "backstage/print.rs", "map(|(id, label, detail)| (id, label, detail, None))",
        "map(|(id, label, detail)| (id, crate::i18n::t(label), crate::i18n::t(detail), None))")
replace(ui / "show/presenter.rs", 'Word::plain("Presenter View — DeckCraft")',
        'Word::plain(crate::i18n::t("Presenter View — DeckCraft"))')
replace(ui / "dialogs/find.rs", '''format!("DeckCraft can't find “{query}”.")''',
        '''if crate::i18n::current().code() == "ko" { format!("‘{query}’을 찾을 수 없습니다.") }
    else { format!("No matches for “{query}”.") }''')

# The browser has only handed this presentation to Folio. Keep the dirty
# snapshot open until a real write is confirmed. Leave Quit and Save alone.
completed = "        SaveOutcome::Saved | SaveOutcome::Downloaded => {"
replace(ui / "dialogs/closing.rs", completed, '''        #[cfg(target_arch = "wasm32")]
        SaveOutcome::Downloaded if closing.scope == CloseScope::Close => closing.guard.save_failed(),
''' + completed)

# Let Folio wait for the editor's own save decision before restoring the
# previously selected document. Keep the guard and its answers private.
with (repo / "crates/ui-egui/src/lib.rs").open("a", encoding="utf-8") as out:
    out.write("""
impl SlideApp {
    pub fn folio_close_pending(&self) -> bool {
        self.dialogs.closing.is_some()
    }
}
""")


# Share one checked face across the standalone document, editor and audience
# windows. WebAssembly keeps using the host's in-memory face.
from korean import font_bytes
font_src = repo / "crates/fonts/src"
with (font_src / "lib.rs").open("a") as out:
    out.write("""
/// A Folio frame receives one face from its host. Standalone windows share the
/// same verified bytes with the renderer and the legacy font stack.
#[doc(hidden)]
pub fn folio_face() -> Option<&'static [u8]> {
    #[cfg(target_arch = "wasm32")]
    { OFFICER_FONT.get().map(Vec::as_slice) }
    #[cfg(not(target_arch = "wasm32"))]
    { Some(FOLIO_NATIVE_BYTES) }
}
""".replace("FOLIO_NATIVE_BYTES", font_bytes))
replace(font_src / "fontdb.rs", "crate::OFFICER_FONT.get()", "crate::folio_face()")
for face_user in ("app.rs", "theme.rs"):
    replace(ui / face_user, "crate::OFFICER_FONT.get()", "deckcraft_fonts::folio_face()")
