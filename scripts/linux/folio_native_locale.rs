//! Isolated native locale check. In-memory harness adapted from autocraft_regression_1926.rs.
use std::sync::Arc;

use deckcraft_engine::Session;
use deckcraft_ui_egui::{Platform, Services, SlideApp};
use egui_kittest::Harness;
use serde_json::json;

struct Window(SlideApp);

impl eframe::App for Window {
    fn raw_input_hook(&mut self, ctx: &egui::Context, raw: &mut egui::RawInput) {
        self.0.raw_input_hook(ctx, raw);
    }

    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.0.logic(ctx);
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.0.ui(ui);
    }
}

fn window(cc: &mut eframe::CreationContext<'_>, session: Session) -> Window {
    let host = craft::host::Host::builder(craft::host::AppInfo { id: "deckcraft", name: "DeckCraft", version: "0" })
        .files(Arc::new(craft::host::ScriptedFiles::new()))
        .i18n(deckcraft_ui_egui::i18n::host_i18n())
        .build();
    let clipboard = craft::platform::clipboard::Clipboard::new(craft::platform::clipboard::MemoryClipboard::default());
    let platform = Platform {
        install: craft::ui::runtime::InstallSpec::new(Default::default(), Arc::new(craft::window::system::SystemWindows))
            .app_id("deckcraft")
            .clipboard(clipboard),
        host,
        settings: craft::settings::Location::Memory,
        intake: None,
        audio_out: None,
        control: None,
        frame: craft::window::policy::Frame::Native,
        at_exit: None,
    };
    let mut app = SlideApp::new(&cc.egui_ctx, platform).unwrap_or_else(|error| panic!("window installation failed: {error}"));
    app.session = session;
    app.services = Services::default();
    Window(app)
}

fn harness_of(session: Session) -> Harness<'static, Window> {
    let mut h = Harness::builder().with_size(egui::vec2(1440.0, 900.0)).with_step_dt(1.0 / 60.0).build_eframe(move |cc| window(cc, session));
    h.run_steps(4);
    h
}


use deckcraft_ui_egui::i18n;
use egui::accesskit::Role;
use egui_kittest::kittest::Queryable;

fn check_hangul(ctx: &egui::Context) {
    ctx.fonts_mut(|fonts| {
        let text = "붙여넣기새슬라이드삽입닭값꽃잎읽기";
        let font = egui::FontId::proportional(14.);
        for ch in text.chars() {
            assert!(fonts.has_glyph(&font, ch), "missing glyph {ch}");
        }
        let label = fonts.layout_no_wrap(text.to_string(), font, egui::Color32::WHITE);
        let mut seen = String::new();
        for glyph in label.rows.iter().flat_map(|row| &row.glyphs) {
            assert!(glyph.uv_rect.size.x > 0. && glyph.uv_rect.size.y > 0., "no ink for {}", glyph.chr);
            seen.push(glyph.chr);
        }
        assert_eq!(seen, text);
    });
}

#[test]
fn folio_native_locale_and_hangul() {
    // The OS locale is resolved once. Run this executable in two separate processes.
    let (expected, tab, other, other_tab) = match std::env::var("FOLIO_EXPECT_LANGUAGE").as_deref() {
        Ok("en") => ("en", "Insert", "ko", "삽입"),
        Ok("ko") => ("ko", "삽입", "en", "Insert"),
        _ => panic!("Specify FOLIO_EXPECT_LANGUAGE=en or ko independently of the process locale"),
    };
    assert_eq!(i18n::lang_from_tag("en_US.UTF-8").unwrap().code(), "en");
    assert_eq!(i18n::lang_from_tag("ko_KR.UTF-8").unwrap().code(), "ko");
    assert_eq!(i18n::system_lang().code(), expected);
    let mut h = harness_of(Session::with_new());
    assert_eq!(h.state().0.ui.language, i18n::AUTO);
    assert_eq!(i18n::current().code(), expected);
    h.get_by_role_and_label(Role::Tab, tab);
    check_hangul(&h.ctx);
    for (choice, effective, caption) in [(other, other, other_tab), (i18n::AUTO, expected, tab)] {
        let state = h.state_mut().0.run("app.language", json!({"language": choice})).unwrap();
        assert_eq!(state["current"], effective);
        h.run_steps(4);
        h.get_by_role_and_label(Role::Tab, caption);
        check_hangul(&h.ctx);
    }
    let legacy = egui::Context::default();
    deckcraft_ui_egui::theme::install_fonts(&legacy);
    legacy.run_ui(Default::default(), |_| {}).textures_delta.clear();
    check_hangul(&legacy);
    legacy.run_ui(Default::default(), |_| {}).textures_delta.clear();
}
