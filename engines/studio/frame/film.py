from frame.labels import augment_tsv, catalog

augment_tsv(ui / "i18n/ko.tsv", catalog("film"))
# The integrated build supplies its own Hangul fallback in shared_fonts.py.
# Respect explicit project language choices. Use the host locale for System.
replace(ui / "i18n.rs", 'if value == "system" { system_lang(hooks) }',
        'if value == "system" { lang_for_pref("ko", &[]) }')
# The project title and the File menu live in Folio. Keep the three editing modes.
replace(ui / "menu_model.rs", '    let mut bar = from_items(&MENUS, &rows(app));',
        '    let mut bar = from_items(&MENUS, &rows(app));\n    bar.menus.retain(|menu|menu.title!="File" && menu.english.as_deref()!=Some("File"));')
section(ui / "header.rs", '            let house = IconButton::new', '            if show_menu_bar {', '')
section(ui / "header.rs", '            let discord = Button::new', '            let rows: Vec<CommandRef>', '')
replace(ui / "header.rs", 'TitleBar::new().title_when_native().title_centre(TitleCentre::Gap).popups_below().show_titled(\n        ui,\n        title,',
        'TitleBar::new().popups_below().show_fitted(\n        ui,')
replace(ui / "header.rs", 'let show_menu_bar = app.ui.show_menu_bar;', 'let show_menu_bar = crate::folio_menus(ui.ctx());')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# Media modes are a selector in Folio's menu, not a second tab strip.
replace(ui / "app/playback.rs", "    pub(crate) fn set_mode(&mut self, mode: state::Mode) {",
        "    pub fn set_mode(&mut self, mode: state::Mode) {")

engine = repo / "crates/engine/src"
commands = engine / "commands.rs"
# #6841 applies to every input route (monitor, keyboard, panel, command).
# Resolve crossing within the very same undo operation. A matching In and Out
# still describe one frame. Leave an explicit pair and a clear command alone.
anchor = 'let it = pr.item_mut(id).ok_or_else(|| bad("project.setMarks", "no such item"))?;'
replace(commands, anchor, anchor + """
                let mut p = p;
                if let Some((start,end)) = it.as_media().map(|m|(m.mark_in,m.mark_out))
                    .or_else(||it.as_sequence().map(|q|(q.mark_in,q.mark_out))) {
                    match (p.get("in"),p.get("out")) {
                        (Some(v), None) if v.as_i64().is_some_and(|t| end.is_some_and(|o| o.0 < t)) => p["out"]=Value::Null,
                        (None, Some(v)) if v.as_i64().is_some_and(|t| start.is_some_and(|i| i.0 > t)) => p["in"]=Value::Null,
                        _=>{}
                    }
                }""")

# Creation defaults are private to each WebAssembly editor. Nothing in the
# project, undo history or saved preferences is updated by a language switch.
project = repo / "crates/project/src/lib.rs"
imports = 'use filmcraft_project::{ClipId, ItemId, Project, Sequence, Track, TrackId, TrackItem, TrackKind};'
replace(engine / "lib.rs", imports, imports + """

static FOLIO_ENGLISH_NAMES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[doc(hidden)]
pub fn folio_set_name_language(english: bool) {
    FOLIO_ENGLISH_NAMES.store(english, std::sync::atomic::Ordering::Relaxed);
}

#[doc(hidden)]
pub fn folio_name(en: &'static str, ko: &'static str) -> &'static str {
    if FOLIO_ENGLISH_NAMES.load(std::sync::atomic::Ordering::Relaxed) { en } else { ko }
}

fn folio_track_names() -> (&'static str, &'static str) {
    (folio_name("Video", "비디오"), folio_name("Audio", "오디오"))
}""")
for path in (engine / "lib.rs", engine / "clip_ops/file.rs"):
    replace(path, 'Project::new("Untitled")', 'Project::new(crate::folio_name("Untitled", "제목 없음"))')
replace(repo / "apps/filmcraft-web/src/host.rs", '"Untitled.fcproj"', '"제목 없음.fcproj"')
replace(commands, 'str_p(p, "name").unwrap_or("Untitled")',
        'str_p(p, "name").unwrap_or(crate::folio_name("Untitled", "제목 없음"))')
replace(commands, 'format!("Sequence {n:02}")', 'format!("{} {n:02}", crate::folio_name("Sequence", "시퀀스"))')
replace(commands, 'format!("Nested Sequence {k:02}")',
        'format!("{} {k:02}", crate::folio_name("Nested Sequence", "중첩 시퀀스"))')
for path in (commands, engine / "multicam.rs"):
    replace(path, 'format!("Audio {}", k + 1)', 'format!("{} {}", crate::folio_name("Audio", "오디오"), k + 1)')
for pre in ('let prefix = ', 'let (word, n) = ('):
    replace(commands, pre+'if kind == TrackKind::Video { "Video" } else { "Audio" }',
            pre+'if kind == TrackKind::Video { crate::folio_name("Video", "비디오") } else { crate::folio_name("Audio", "오디오") }')

# Keep the original constructor's output for importers, demos and format
# helpers. Only commands that create tracks pass the editor's current labels.
constructor = '    pub fn new_sequence(&mut self, name: &str, settings: SequenceSettings, v: usize, a: usize, bin: Option<BinId>) -> ItemId {'
replace(project, constructor, constructor + '''
        self.folio_new_sequence(name, settings, v, a, bin, ("비디오", "오디오"))
    }

    #[doc(hidden)]
    pub fn folio_new_sequence(&mut self, name: &str, settings: SequenceSettings, v: usize, a: usize,
                              bin: Option<BinId>, tracks: (&str, &str)) -> ItemId {''')
for index, label in enumerate(("Video", "Audio")):
    replace(project, f'format!("{label} {{}}", i + 1)', f'format!("{{}} {{}}", tracks.{index}, i + 1)')
for owner, args in (
    ("commands.rs", "st, nv as usize, na as usize, bin"),
    ("commands.rs", "q.settings.clone(), nv, na, None"),
    ("clip_ops/file.rs", "settings, 1, n_audio.max(1), bin"),
    ("sequence_tools.rs", "q.settings.clone(), q.video_tracks.len(), q.audio_tracks.len(), None"),
    ("multicam.rs", "settings.clone(), video.is_some() as usize, n_audio, bin"),
    ("multicam.rs", "settings.clone(), nv, na.max(1), None"),
):
    replace(engine / owner, f'pr.new_sequence(&name, {args})',
            f'pr.folio_new_sequence(&name, {args}, crate::folio_track_names())')
demo = engine / "demo.rs"
for before, after in (('Footage','영상'),('Audio','오디오'),('Graphics','그래픽'),('Sequences','시퀀스')):
    replace(demo, 'p.add_bin("'+before+'", None)', 'p.add_bin("'+after+'", None)')
replace(demo, 'p.new_sequence("Rough Cut",', 'p.new_sequence("가편집",')
source = demo.read_text()
for before, after in (('Project::new("FilmCraft – Demo Project")','Project::new("영상 편집 예제")'),
                      ('p.new_sequence("Main Edit",','p.new_sequence("본편",')):
    if source.count(before) != 2:
        raise ValueError("Check film demo labels")
    source = source.replace(before, after)
demo.write_text(source)
replace(repo / "apps/filmcraft-web/src/lib.rs", 'format!("Recovered unsaved changes to {name}")', 'format!("{name}에서 저장하지 않은 변경 사항을 복구했습니다.")')

from frame.host_language import apply_captions
apply_captions(ui, "film")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", 'InstallSpec::new(ShellInfo::default(), Arc::new(NoWindows))',
        'InstallSpec::new(ShellInfo::default().os(craft::host::target::Os::of_egui(ctx.os())), Arc::new(NoWindows))')

# The project bin, timeline and dock read the shared library's catalog from
# Host. Without it the application draws translated panels with English widgets.
replace(ui / "framework.rs",
        """/// `ctx` unless the context has one. FilmCraft's own catalogs are not craft-i18n's, so the host carries none and the
/// framework's words are English.""",
        """/// `ctx` unless the context already has one. Share the app's active language with the framework.""")
replace(ui / "framework.rs", '            .files(files)\n            .install(ctx);',
        '''            .files(files)
            .i18n(Arc::clone(&crate::i18n::I18N))
            .lang(crate::i18n::lang())
            .install(ctx);''')
replace(engine / "graphics.rs", 'format!("Video {n}")', 'format!("{} {n}", crate::folio_name("Video", "비디오"))')

# A status expires after eight seconds. Schedule the actual deadline, including
# on its first paint. New messages may replace it before this wake-up.
replace(ui / "app/frame.rs", '''            self.status_seen = (self.ui.status.clone(), now);
        } else if !self.ui.status.is_empty() {
            if now - self.status_seen.1 > 8.0 {
                self.ui.status.clear();
            } else {
                ui.ctx().request_repaint_after(std::time::Duration::from_secs(1));
            }
        }''','''            self.status_seen = (self.ui.status.clone(), now);
        }
        if !self.ui.status.is_empty() {
            let remaining = 8.0 - (now - self.status_seen.1).max(0.0);
            if remaining <= 0.0 {
                self.ui.status.clear();
            } else {
                ui.ctx().request_repaint_after(std::time::Duration::from_secs_f64(remaining));
            }
        }''')

with (ui.parent / "tests/it/perf_ui.rs").open("a", encoding="utf-8") as tests:
    tests.write('''
#[test]
fn folio_status_expiry_keeps_a_newer_message_and_does_not_poll() {
    let mut d = Driver::demo();
    d.frames(3);
    let start = d.harness.ctx.input(|i| i.time);
    d.harness.state_mut().status("자막 수정");
    d.frames(1);
    d.harness.input_mut().time = Some(start + 6.0);
    d.frames(1);
    assert_eq!(d.harness.state().ui.status, "자막 수정");
    d.harness.state_mut().status("클립 복제");
    d.frames(1);
    d.harness.input_mut().time = Some(start + 9.0);
    d.frames(1);
    assert_eq!(d.harness.state().ui.status, "클립 복제");
    d.harness.input_mut().time = Some(start + 15.0);
    d.frames(1);
    assert!(d.harness.state().ui.status.is_empty());
}

#[test]
fn folio_shared_bin_and_timeline_labels_follow_host_language() {
    use filmcraft_ui_egui::i18n::{I18N, set_lang};
    let mut d = Driver::demo();
    d.frames(1);
    let ctx = &d.harness.ctx;
    let ko = I18N.from_code("ko").unwrap();
    set_lang(ctx, ko);
    let host = craft::host::Host::try_of_ctx(ctx).unwrap();
    assert_eq!(host.lang(), ko);
    let bin = host.words().set::<craft::browse::ui::bin::BinWords>();
    for (n, digits) in [(1, "1"), (2, "2")] {
        let status = bin.items.text(n, digits);
        assert!(status.contains("항목") && status.contains(digits), "{status}");
    }
    assert_eq!(host.i18n().unwrap().tid(ko, "mediaBin.search", "Search"), "검색");
    assert_eq!(host.i18n().unwrap().tid(ko, "timeline.mix", "Mix"), "믹스");
    set_lang(ctx, craft::i18n::Lang::EN);
    assert_eq!(craft::host::Host::try_of_ctx(ctx).unwrap().lang(), craft::i18n::Lang::EN);
}
''')

# Keep the layer references used by the project and automation in their original
# spelling. Only the four list/picker captions use this localized fallback.
with (repo / "crates/project/src/graphic.rs").open("a", encoding="utf-8") as source:
    source.write('''
pub fn folio_layer_caption(e: &EffectInstance, index: usize) -> String {
    if ss(e, "name", Tick::ZERO).is_empty() {
        if e.effect != TEXT_LAYER {
            return format!("도형 {:02}", index + 1);
        }
        if ss(e, "text", Tick::ZERO).lines().next().unwrap_or("").trim().is_empty() {
            return "텍스트".into();
        }
    }
    layer_display_name(e, index)
}
''')
for item in ("graphics.rs", "graphics_templates.rs", "graphics_templates/template_dialogs.rs"):
    replace(ui / "panels" / item, ", layer_display_name, layer_indices};",
            ", folio_layer_caption as layer_display_name, layer_indices};")
replace(engine / "graphics.rs", 'str_p(p, "text").unwrap_or("New Text")',
        'str_p(p, "text").unwrap_or(crate::folio_name("New Text", "새 글자"))')
replace(ui / "panels/graphics/properties.rs", 'json!({"clip": clip.0, "text": "New Text"})',
        'json!({"clip": clip.0, "text": filmcraft_engine::folio_name("New Text", "새 글자")})')
subtitles = engine / "captions.rs"
replace(subtitles, 'str_p(p, "text").unwrap_or("New caption")',
        'str_p(p, "text").unwrap_or(crate::folio_name("New caption", "새 자막"))')
replace(subtitles, 'let name = str_p(p, "name").map(str::to_string).unwrap_or_else(|| format.label().to_string());',
        '''let name = str_p(p, "name").map(str::to_string).unwrap_or_else(|| {
                    if format == CaptionFormat::Subtitle { crate::folio_name(format.label(), "자막").into() } else { format.label().to_string() }
                });''')
# Only infer Korean when the initial text on a brand-new auto-created track
# is Korean. Never relabel an existing track or rewrite an explicit language.
replace(subtitles, '                    s.execute("captions.newTrack", json!({}))?;', r'''                    let initial = str_p(p, "text").unwrap_or(crate::folio_name("New caption", "새 자막"));
                    let korean = initial.chars().any(|ch| matches!(ch, '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}' | '가'..='힣'));
                    let language = str_p(p, "language").unwrap_or(if korean { "ko" } else { "en" });
                    s.execute("captions.newTrack", json!({"language": language}))?;''')
replace(ui / "app/frame.rs", '        if !self.ui.status.is_empty() { self.ui.status.clone() } else { self.hint_text() }',
        '''        if self.ui.status.is_empty() { return self.hint_text(); }
        if crate::i18n::code(lang()) == "ko" {
            let warning = &self.ui.status;
            if let Some((_, rest)) = warning.split_once("this edit would break sync: ")
                && let Some((track, _)) = rest.split_once(" is sync-locked and has a clip in the way")
                && track.len() < 12 && track.chars().all(|c| c.is_ascii_alphanumeric())
            {
                return format!("{track} 트랙의 클립과 겹칩니다. 해당 트랙을 고정하거나 동기화 잠금을 해제하세요.");
            }
            if warning.ends_with("no gaps to close") { return "닫을 빈 구간이 없습니다.".into(); }
        }
        self.ui.status.clone()''')

from frame.host_language import install as bind_language
bind_language(repo, "film", replace)
boot = '    filmcraft_ui_egui::FOLIO_ENGLISH.store(folio_en, std::sync::atomic::Ordering::Relaxed);'
replace(repo / "apps/filmcraft-web/src/lib.rs", boot, boot + '\n    filmcraft_engine::folio_set_name_language(folio_en);')
show = 'pub fn set_lang(ctx: &egui::Context, lang: Lang) {'
replace(ui / "i18n.rs", show, show + '''
    #[cfg(target_arch = "wasm32")]
    filmcraft_engine::folio_set_name_language(code(lang) != "ko");''')
replace(ui / "i18n.rs", 'if value == "system" { lang_for_pref("ko", &[]) }',
        'if value == "system" { lang_for_pref(crate::folio_locale(), &[]) }')
# Resolve system from the frame, but draw supplemental captions in the
# language actually selected by the user, including explicit preferences.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::code(i18n::lang()) != "ko" }')

# Only literal captions and built-in command labels go through this helper.
# The original renderer values, command aliases, file filters' IDs, recovery
# names and the catalogs' lookup keys must survive the display translation.
from frame.labels import expression
captions = {
    "FilmCraft Project": "Video project",
    "Selection as FilmCraft Project…": "Save selection as video project…",
    "FilmCraft Graphics Template": "Graphics template",
    "Saved as a FilmCraft graphics template (.fcgt) in your templates folder.":
        "Saved as a graphics template (.fcgt) in your templates folder.",
    "FilmCraft shortcuts": "Video editor shortcuts",
    "FilmCraft Help…": "Video editing help…",
    "Quit FilmCraft": "Quit video editor",
    "FilmCraft Updates": "Video editor updates",
    "FilmCraft hit an error": "Video editing error",
    "FilmCraft was closed while “{name}” had unsaved changes.":
        "The editor closed while “{name}” had unsaved changes.",
    "FilmCraft quit unexpectedly while “{name}” had unsaved changes.":
        "The editor quit unexpectedly while “{name}” had unsaved changes.",
    "FilmCraft cannot confirm this is the same footage used by linked Lined Script takes.":
        "Unable to confirm that this footage matches the linked Lined Script takes.",
    "FilmCraft GPU Acceleration (wgpu)": "GPU acceleration (wgpu)",
    "FilmCraft Software Only (CPU)": "Software only (CPU)",
    "FilmCraft keeps the rest of the RAM free for other applications.":
        "The remaining memory is reserved for other applications.",
    "FilmCraft always composites in linear light": "Compositing always uses linear light.",
    "Not supported in FilmCraft yet": "Not supported yet",
    "Not supported by FilmCraft's encoders yet": "The available encoders do not support this option.",
    "AV1 needs a hardware encoder; none was found on this machine, and FilmCraft has no software AV1 encoder yet.":
        "AV1 requires a hardware encoder. None was found on this device.",
    "H.265 (HEVC) needs a hardware encoder (NVENC on NVIDIA GPUs, VideoToolbox on macOS); none was found on this machine, and FilmCraft has no software H.265 encoder yet. Choose H.264 or ProRes instead.":
        "H.265 (HEVC) requires a hardware encoder (NVENC on NVIDIA GPUs or VideoToolbox on macOS). None was found on this device. Choose H.264 or ProRes instead.",
}
with (ui / "i18n.rs").open("a", encoding="utf-8") as out:
    out.write("""
pub(crate) fn folio_caption(text: &str) -> &str {
    let locale = lang();
    if code(locale) == "en" {
        """ + expression(captions, "text") + """
    } else {
        I18N.t(locale, text)
    }
}
""")
replace(ui / "lib.rs", '$crate::i18n::I18N.t($crate::i18n::lang(), $s)', '$crate::i18n::folio_caption($s)')
replace(ui / "panels/sequence_settings.rs", 'use crate::{FilmcraftApp, i18n::t};',
        'use crate::{FilmcraftApp, i18n::folio_caption as t};')
replace(ui / "menu_model.rs", 'crate::i18n::I18N.t(crate::i18n::lang(), text).to_string()',
        'crate::i18n::folio_caption(text).to_string()')
replace(ui / "menus.rs", 'crate::i18n::I18N.t(crate::i18n::lang(), &def.label).to_string()',
        'crate::i18n::folio_caption(&def.label).to_string()')
shortcuts = ui / "panels/shortcuts.rs"
replace(shortcuts, 'use crate::i18n::{I18N, lang};', 'use crate::i18n::folio_caption;')
replace(shortcuts, 'I18N.t(lang(), &c.label).to_owned()', 'folio_caption(&c.label).to_owned()')
replace(shortcuts, 'Format::new("filmcraft", "FilmCraft shortcuts", &["json"])',
        'Format::new("filmcraft", tl!("FilmCraft shortcuts"), &["json"])')
