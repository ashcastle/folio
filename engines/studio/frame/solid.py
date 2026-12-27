"""Folio owns the file menu, project tabs and caption. Keep the modeling ribbon."""
# The existing predicate includes the assistant prompt and remains set
# while a close awaits the web writer. Keep its actual write checks intact.
replace(ui / "documents.rs", "    pub(crate) fn save_prompt_busy(&self) -> bool {",
        "    pub fn save_prompt_busy(&self) -> bool {")
lib = ui / "lib.rs"
replace(lib, """        if !self.embedded && !self.embed_editor {
            toolbar::app_bar(self, ui);
        }""", """        // Folio dispatches document actions into this same live session.
        self.home.open = false;""")

# Keep modeling colors separate from the palette for text and controls.
main = repo / "apps/solidcraft-web/src/main.rs"
# This web shell now implements the eframe hook used by the shared adapter.
# Retain its own implementation.
if 'fn as_any_mut(&mut self) -> Option<&mut dyn std::any::Any>' not in main.read_text():
    raise ValueError("Review the solid web shell dispatch hook")
replace(main, '    fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}\n', '')
# The UI kit has a floating default, but the Folio work area uses docked tools.
replace(lib, "pub use solidcraft_ui_kit::blur;", "pub use solidcraft_ui_kit::{blur, LayoutMode as FolioLayout};")
replace(main, "                        app.embedded = launch.embed;", """                        app.embedded = launch.embed;
                        app.ui.dark = false;
                        app.preferences.theme = "light".into();
                        app.preferences.viewport_theme = solidcraft_ui_egui::theme::ViewportTheme::Dark;
                        app.ui.layout = solidcraft_ui_egui::FolioLayout::Docked;
                        app.preferences.layout = app.ui.layout;
                        // These are defaults. Previously saved preferences load next.
                        app.preferences.extrude_view_isometric = true;
                        app.preferences.hide_origin = solidcraft_ui_egui::prefs::OriginDisplay::Automatic;""")

# A tall, thin part should cast a contact shadow near its foot. The original
# radius grows with height even when the footprint stays the same.
replace(ui / "viewport.rs",
        "    (size.x * 0.62 + size.z * 0.15, size.y * 0.62 + size.z * 0.15)",
        """    let spread = (size.z * 0.15).min(size.x.max(size.y) * 0.18);
    (size.x * 0.62 + spread, size.y * 0.62 + spread)""")

# Keep the existing orbit gesture, custom Home and the model's working frame.
# Only an explicit standard-view choice changes the projection to parallel.
anchor = "    pub fn animate_view(&mut self, v: &str) {"
replace(lib, "    /// Animated view changes for the axis view and navigation bar.\n" + anchor,
        """    pub fn folio_standard_view(&mut self, name: &str) -> bool {
        if dialogs_sheet::flat_active(self) || drawing_workspace::active(self)
            || render_workspace::active(self) {
            return false;
        }
        let Some(view) = StandardView::parse(name) else { return false };
        self.cancel_view_animation();
        self.viewport.orbit_free = None;
        self.ui.auto_ortho_faces = false;
        self.ui.perspective = false;
        self.cam.fov = 0.0;
        let mut target = self.cam;
        target.set_view(view);
        // Keep the normal usable-area fit, including the docked tree. Empty
        // designs also have a view, even before there is anything to frame.
        if solidcraft_engine::view::bounds(&self.session).is_ok() {
            self.animate_to_fitted(target);
        } else {
            self.animate_to(target);
        }
        true
    }

    /// Animated view changes for the axis view and navigation bar.
""" + anchor)

replace(ui / "theme.rs", "            let window = own.map_or(window, |view| window.with_viewport(view));", """            let mut window = own.map_or(window, |view| window.with_viewport(view));
        if !environment.dark && self.prepared.is_none() {
            use egui::Color32;
            let face = Color32::from_rgb(236, 233, 216);
            window.app_bar = face;
            window.toolbar = face;
            window.panel = face;
            window.panel_header = Color32::from_rgb(213, 224, 249);
            window.border = Color32::from_rgb(172, 168, 153);
            window.text = Color32::BLACK;
            window.text_dim = Color32::from_gray(55);
            window.hover = Color32::from_rgb(193, 210, 238);
            window.accent = Color32::from_rgb(49, 106, 197);
            window.accent_soft = Color32::from_rgb(193, 210, 238);
            window.radius_md = 2;
            window.radius_lg = 3;
            window.radius_xl = 3;
        }""")

replace(main, "                        solidcraft_ui_egui::fonts::setup_fonts(&cc.egui_ctx);",
        """                        officer::VIEW.with(|slot|{slot.get_or_init(||cc.egui_ctx.clone());});
                        solidcraft_ui_egui::fonts::setup_fonts(&cc.egui_ctx);""")
# Translate only shown captions. Leave STEP producer metadata, preferences
# and all compatibility checks untouched.
locale = repo / "crates/ui-text/src/lib.rs"
for fn, var in (("text", "id"), ("label", "label")):
    start = f"    pub fn {fn}(self, {var}: &str) -> &str {{"
    replace(locale, start, start + '''
        match PARAM {
            "SolidCraft" => return if self.0.id == "ko" { "3D 설계" } else { "3D modeling" },
            "About SolidCraft" => return if self.0.id == "ko" { "3D 설계 정보" } else { "About 3D modeling" },
            "SolidCraft closed before these designs were saved. Their last autosave can be opened." =>
                return if self.0.id == "ko" { "저장되지 않은 설계가 있습니다. 자동 저장본을 열 수 있습니다." }
                       else { "Some designs were not saved. You can open the last autosaved copies." },
            _ => {}
        }'''.replace("PARAM", var))


# No in-canvas second menu. Reserve only the tool panels. The left-hand
# workspace selector is still needed to switch between design and rendering.
toolbar = ui / "toolbar.rs"
replace(toolbar, "pub use crate::ribbon::TAB_ROW_HEIGHT;", "pub const TAB_ROW_HEIGHT: f32 = 0.0;")
replace(toolbar, "        let tab_click = ribbon_tabs(app, ui, Rect::from_min_max(pos2(ribbon_left, r.top()), pos2(r.right(), r.top() + TAB_ROW_HEIGHT)));",
        "        let tab_click: Option<bool> = None;")
section(toolbar, 'pub(crate) fn tabs_only(app: &SolveApp) -> bool {', '\n}', 'pub(crate) fn tabs_only(_app: &SolveApp) -> bool { false')
replace(toolbar, 'pub fn toolbar(app: &mut SolveApp, ui: &mut egui::Ui) {', '''
thread_local!{pub static FOLIO_HIDDEN:std::cell::Cell<bool>=const {std::cell::Cell::new(false)};}
pub fn toolbar(app: &mut SolveApp, ui: &mut egui::Ui) {
    if FOLIO_HIDDEN.with(|v|v.get()) {return;}''')

# Only fill messages missing in the pinned Korean catalog.
import json
import re
from pathlib import Path
from frame.labels import catalog, translate_at
resources = repo / 'assets/locales'
path = resources / 'ko.json'
ko = json.loads(path.read_text())
en = json.loads((resources / 'en.json').read_text())
patch = json.loads(Path(__file__).with_name('ko').joinpath('solid-locale.json').read_text())
if patch["upstream"] != "b294063f26b7ab30f7e0ca9e6365f7a8d9397359":
    raise ValueError("Review changed solid catalog")
if set(en) - set(ko) != set(patch["local"]):
    raise ValueError("Review changed Solid translation keys")
for key, label in patch["local"].items():
    if not label or sorted(re.findall(r"\{[^{}]*}", en[key])) != sorted(re.findall(r"\{[^{}]*}", label)):
        raise ValueError("Check placeholders in solid label " + key)
    ko[key] = label
for key, label in ko.items():
    if 'SolidCraft' in label and '://' not in label:
        ko[key] = label.replace('SolidCraft를', '3D 설계를').replace('SolidCraft가','3D 설계가').replace('SolidCraft','3D 설계')
path.write_text(json.dumps(ko, ensure_ascii=False, indent=2) + "\n")
# The build script merges three catalogs per language. New upstream messages
# can reside in pending files even when the main catalog is complete.
shared = repo / "crates/ui-text/locales"
merged = {"en": dict(en), "ko": dict(ko)}
def merge(language, messages):
    catalog0 = merged[language]
    if catalog0.keys() & messages.keys():
        raise ValueError("Overlapping 3D design translations")
    catalog0.update(messages)

for language in merged:
    merge(language, json.loads((shared / f"{language}.json").read_text()))
pending = resources / "pending"
reviewed = dict(patch["reviewed"])
for part in sorted(pending.glob("*.json")):
    record = json.loads(part.read_text())
    localized = record.get("ko", {})
    changed = False
    for key, value in localized.items():
        if key in reviewed:
            label = reviewed.pop(key)
            original = record.get("en", {}).get(key, merged["en"].get(key))
            if original != value or not label or sorted(re.findall(r"\{[^{}]*}", value)) != sorted(re.findall(r"\{[^{}]*}", label)):
                raise ValueError("Review updated translation " + key)
            localized[key] = label
            changed = True
        if "SolidCraft" in value and "://" not in value:
            localized[key] = value.replace("SolidCraft를", "3D 설계를").replace("SolidCraft가", "3D 설계가").replace("SolidCraft", "3D 설계")
            changed = True
    if changed:
        part.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
    for language in merged:
        merge(language, record.get(language, {}))
if reviewed:
    raise ValueError("Missing reviewed messages: " + str(list(reviewed)))
extra = patch["supplement"]
if set(merged["en"]) - set(merged["ko"]) != set(extra):
    raise ValueError("Review pending Solid messages")
for key, value in extra.items():
    if not value or sorted(re.findall(r"\{[^{}]*}", merged["en"][key])) != sorted(re.findall(r"\{[^{}]*}", value)):
        raise ValueError("Check pending Solid placeholders: " + key)
(pending / "folio-ko.json").write_text(json.dumps({"ko": extra}, ensure_ascii=False, indent=2) + "\n")

words = catalog("solid")
for fn,var in (('text','id'), ('label','label')):
    translate_at(replace,locale,f"    pub fn {fn}(self, {var}: &str) -> &str {{",words,var,guard='self.0.id == "ko"')
# Static tool hints sometimes bypass the message catalog, especially when
# called directly from a keyboard shortcut. Do not rewrite arbitrary status text.
replace(ui/'tools.rs', 'pub fn hint(id: &str) -> String {',
        '''pub fn hint(id: &str) -> String {
    let text = folio_hint_source(id);
    crate::i18n::tr_dyn(&text)
}
fn folio_hint_source(id: &str) -> String {''')
report = ui / "sketch_report.rs"
replace(report,'solidcraft_ui_text::tr_label("Sketch"), |ui| ui_kit::text(ui, name, ui_kit::Text::Cell)',
        'solidcraft_ui_text::tr_label("Sketch"), |ui| ui_kit::text(ui, &crate::i18n::tr_name(name), ui_kit::Text::Cell)')
replace(report,'format!("{} ({construction} construction)", count(v, "curves"))','if crate::folio_english() { format!("{} ({construction} construction)", count(v, "curves")) } else { format!("{} (보조선 {construction}개)", count(v, "curves")) }')
replace(report,'Value::String(s) => s.clone(),','''Value::String(s) if !crate::folio_english() => match s.as_str() {
            "well" => "완전 구속".into(), "under" => "구속 부족".into(), "over" => "과다 구속".into(),
            "inconsistent" => "구속 조건 충돌".into(), "redundant" => "중복 구속".into(),
            _ => s.clone()
        },
        Value::String(s) => s.clone(),''')

# Completion notices in file_load.rs bypass the regular language catalog.
load = ui / 'file_load.rs'
replace(load, 'format!("recovered {}: save it to keep it", request.path)',
        'if crate::folio_english() { format!("recovered {}: save it to keep it", request.path) } else { format!("{} 복구 완료 · 변경 내용을 저장하세요.", request.path) }')
replace(load, 'format!("could not recover {}: {shown}. Discard it or choose Later", request.path)',
        'if crate::folio_english() { format!("could not recover {}: {shown}. Discard it or choose Later", request.path) } else { format!("{} 복구 실패 · {shown}. 복구본을 버리거나 나중에 다시 시도하세요.", request.path) }')

# Only the screen follows the current language. File metadata and layer
# names must keep their own values when the host changes language.
with lib.open("a") as output:
    output.write('\npub fn folio_english() -> bool { solidcraft_ui_text::language() != "ko" }\n')
from frame.host_language import apply_captions
apply_captions(ui, "solid")

# Keep the command preview illustrative, with no home path in the shipped module.
apps_preview = repo / "crates/engine/src/apps.rs"
demo = apps_preview.read_text()
demo_home = "/home/me"
if demo.count(demo_home) != 4 or demo.count(f"{demo_home}/My part-v1.") != 3:
    raise ValueError("Review the app template preview and its fixture")
apps_preview.write_text(demo.replace(demo_home, "예시").replace("My part-v1.", "내 부품-v1.")
                        .replace('name: "My part", dir: "예시"', 'name: "내 부품", dir: "예시"')
                        .replace('--title="My part" "예시/', '--title="내 부품" "예시/')
                        .replace('"--title=My part" "예시/', '"--title=내 부품" "예시/')
                        .replace('"<program>"', '"<프로그램>"'))

# Use the Korean face supplied by Folio. An opaque embedded page cannot
# fetch the standalone site's fallback fonts. Announcing a missing face to
# the upstream loader would silently switch the entire UI back to English.
replace(ui / "fonts.rs", "pub fn officer_font(data: Vec<u8>) {", """pub fn folio_font_ready() -> bool { OFFICER_FONT.get().is_some() }
#[cfg(target_arch = "wasm32")]
pub fn officer_font(data: Vec<u8>) {""")
replace(main, '                Some("ko") => self.korean_bytes.is_some(),',
        '                Some("ko") => solidcraft_ui_egui::fonts::folio_font_ready() || self.korean_bytes.is_some(),')
replace(main, '                        // Before any design opens: it may get its remembered views back',
        '''                        if app.preferences.language == "system" && solidcraft_ui_egui::fonts::folio_font_ready() {
                            app.preferences.language = "ko".into();
                        }
                        // Before any design opens: it may get its remembered views back''')
replace(main, '            if self.font.watching_text() && wanted && self.font.text_needs_font() {',
        '''            if !solidcraft_ui_egui::fonts::folio_font_ready() && self.font.watching_text() && wanted && self.font.text_needs_font() {''')
# Compile the offline build without the standalone application's optional
# usage counter, sender, notice and storage. Keep the geometry features.
replace(repo / 'apps/solidcraft-web/Cargo.toml',
        'default = ["profile", "usage-stats", "mesh-convert", "cadir", "solidcore"]',
        'default = ["profile", "mesh-convert", "cadir", "solidcore"]')

# Folio's compact modeling surface. All commands go through the real engine
# (including its availability and in-progress checks). The original full
# command set remains a single click away. Never serialize this UI choice.
replace(main, 'app.preferences.language = "ko".into();', '''
                            let english=query().trim_start_matches('?').split('&').any(|p|p=="lang=en");
                            officer::follow_host(&mut app.preferences.language, english);''')
replace(main, 'let saved = self.font.persisted_language(&self.app.preferences.language).to_owned();',
        '''let saved = if officer::follows_host(&self.app.preferences.language) { "system".to_owned() }
            else { self.font.persisted_language(&self.app.preferences.language).to_owned() };''')
replace(toolbar, 'pub(crate) fn reserved_height(app: &SolveApp) -> f32 {', '''
pub(crate) fn reserved_height(app: &SolveApp) -> f32 {
    if FOLIO_HIDDEN.with(|v|v.get()){return 0.;}
    if folio_quick_model(app) {return 41.;}''')
replace(toolbar, '    if FOLIO_HIDDEN.with(|v|v.get()) {return;}', '''
    if FOLIO_HIDDEN.with(|v|v.get()) {return;}
    crate::workspace::sync_context(app);
    if folio_quick_model(app) {
        app.ui.ribbon_open=false;
        folio_model(app,ui);
        return;
    }''')
# The entry point already synchronizes contextual mode before each toolbar.
replace(toolbar, '''    let t = Tokens::get();
    crate::workspace::sync_context(app);
    let layout = app.ui.layout;''','''    let t = Tokens::get();
    let layout = app.ui.layout;''')
with toolbar.open('a') as out:
    out.write('''
thread_local! { pub static FOLIO_ALL_TOOLS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
fn folio_quick_model(app:&SolveApp)->bool {
    app.ui.tab=="MODEL" && !FOLIO_ALL_TOOLS.with(|flag|flag.get())
        && !crate::drawing_workspace::active(app) && !crate::render_workspace::active(app)
}
fn folio_model(app:&mut SolveApp, ui:&mut egui::Ui){
    let t=Tokens::get();
    let ko=app.preferences.language=="ko";
    let mut action=None;
    let mut view=None;
    let current=running_command(app);
    let accent=if t.toolbar.r()>145 {Color32::from_rgb(24,73,144)}else{Color32::from_rgb(163,207,255)};
    let tasks=[
        ("sketch.create","새 스케치","Sketch"), ("solid.extrude","돌출","Extrude"),
        ("solid.revolve","회전","Revolve"), ("solid.hole","구멍","Hole"),
        ("solid.fillet","둥글게","Fillet"), ("solid.chamfer","모따기","Chamfer"),
        ("solid.shell","두께 주기","Shell"), ("solid.press_pull","면 이동","Press / pull"),
    ];
    egui::Panel::top("folio_quick_model").exact_size(41.).resizable(false)
        .frame(egui::Frame::NONE.fill(t.toolbar)).show(ui,|ui|{
        ui.horizontal_centered(|ui|{
            ui.spacing_mut().item_spacing.x=3.;
            ui.add_space(4.);
            if ui.button(egui::RichText::new(if ko {"전체 도구"}else{"All tools"}).strong().color(accent))
                .on_hover_text(if ko {"작업 공간과 전체 명령을 엽니다. 모델 메뉴를 누르면 기본 도구로 돌아갑니다."}
                    else {"Show workspaces and the full toolset. Select Model to return to quick tools."}).clicked(){
                FOLIO_ALL_TOOLS.with(|v|v.set(true));ui.ctx().request_repaint();
            }
            ui.separator();
            egui::ScrollArea::horizontal().id_salt("folio_model_cmds").auto_shrink([false,false]).show(ui,|ui|{
                ui.horizontal_centered(|ui|{
                    ui.spacing_mut().item_spacing.x=3.;
                    for (index,(id,kr,en)) in tasks.iter().copied().enumerate(){
                        if index==1||index==4 {ui.separator();}
                        let Some(spec)=solidcraft_engine::find_command(id) else {continue};
                        let info=crate::render_workspace::interactive_command_info(app,spec);
                        let enabled=can_start(app,&info);
                        let active=current.as_deref()==Some(id);
                        let label=if ko{kr}else{en};
                        let b=egui::Button::new(egui::RichText::new(format!("        {label}")).size(12.))
                            .min_size(vec2(62.,31.)).selected(active);
                        let response=ui.add_enabled(enabled,b);
                        let area=response.rect;
                        if ui.is_rect_visible(area){
                            let origin=pos2(area.left()+15.,area.center().y);
                            let painter=ui.painter();
                            let ink=if enabled{accent}else{t.text_dim.gamma_multiply(0.6)};
                            let orange=if enabled{Color32::from_rgb(228,116,12)}else{ink};
                            let xy=|x:f32,y:f32|origin+vec2(x,y);
                            let draw=|path:&[(f32,f32)],color:Color32,width:f32|{
                                painter.add(egui::Shape::line(path.iter().map(|(x,y)|xy(*x,*y)).collect(),Stroke::new(width,color)));
                            };
                            match index {
                                0=>{draw(&[(-8.,-7.),(5.,-7.),(5.,6.),(-8.,6.),(-8.,-7.)],ink,1.4);
                                    draw(&[(-4.,4.),(7.,-7.)],orange,3.);},
                                1=>{draw(&[(-7.,-3.),(0.,0.),(7.,-3.),(7.,5.),(0.,8.),(-7.,5.),(-7.,-3.),(0.,-6.),(7.,-3.)],ink,1.4);
                                    draw(&[(0.,-2.),(0.,-9.)],orange,2.);draw(&[(-3.,-6.),(0.,-9.),(3.,-6.)],orange,1.6);},
                                2=>{painter.circle_stroke(origin,6.5,Stroke::new(1.5,ink));draw(&[(0.,-9.),(0.,9.)],orange,1.8);
                                    draw(&[(3.,2.),(6.,-1.),(9.,2.)],ink,1.5);},
                                3=>{draw(&[(-7.,-6.),(7.,-6.),(7.,6.),(-7.,6.),(-7.,-6.)],ink,1.3);
                                    painter.circle_stroke(origin,3.,Stroke::new(2.,orange));},
                                4=>{draw(&[(-7.,7.),(-7.,-6.),(7.,-6.)],ink,1.4);
                                    draw(&[(-7.,3.),(-6.,-1.),(-4.,-4.),(-1.,-6.),(4.,-6.)],orange,2.3);},
                                5=>{draw(&[(-7.,7.),(-7.,-6.),(7.,-6.)],ink,1.4);draw(&[(-7.,4.),(3.,-6.)],orange,2.3);},
                                6=>{draw(&[(-7.,-7.),(-7.,6.),(7.,6.),(7.,-7.)],ink,1.5);
                                    draw(&[(-4.,-7.),(-4.,3.),(4.,3.),(4.,-7.)],orange,1.7);},
                                _=>{draw(&[(-7.,-6.),(-7.,7.),(1.,7.),(1.,-6.),(-7.,-6.)],ink,1.4);
                                    draw(&[(-2.,0.),(8.,0.)],orange,2.);draw(&[(5.,-3.),(8.,0.),(5.,3.)],orange,1.7);}
                            }
                        }
                        if response.on_hover_text(persistent_button_name(app,spec)).clicked(){action=Some((id,area));}
                    }
                    ui.separator();
                    for (id,kr,en) in [("iso","등각","Iso"),("front","정면","Front"),("right","오른쪽","Right"),("top","윗면","Top")]{
                        if ui.button(egui::RichText::new(if ko{kr}else{en}).color(accent)).clicked(){view=Some(id);}
                    }
                    ui.add_space(6.);
                });
            });
        });
    });
    if let Some((cmd,rect))=action && !end_running_tool(app,cmd) { app.start_pinned(cmd,Some(rect)); }
    if let Some(id)=view {app.folio_standard_view(id);}
}
''')

# The web drawing engine resolves WebFont by ID and parses the supplied
# sfnt bytes. Its .otf asset path is a cache key, not a conversion request.
replace(repo / "apps/solidcraft-web/src/main.rs",
        '            solidcraft_ui_egui::fonts::officer_font(data.unchecked_into::<js_sys::Uint8Array>().to_vec());',
        '''            let bytes = data.unchecked_into::<js_sys::Uint8Array>().to_vec();
            solidcraft_ui_egui::fonts::officer_font(bytes.clone());
            if solidcraft_ui_egui::fonts::folio_font_ready() {
                use solidcraft_engine::sketch::fallback::{self, WebFont};
                fallback::provide_web_font(WebFont::Korean, bytes);
            }''')

# Use the drawing engine's exact script ranges, not language settings or
# a hard-coded family name. Never change the primary font, text or style.
solid_scripts = repo / "crates/sketch/src/fonts/fallback.rs"
solid_text = repo / "crates/sketch/src/text.rs"
replace(solid_scripts, '    })\n}\n\n/// How a drawing', '''    })
}

pub(crate) fn folio_hangul(ch: char) -> bool {
    cfg!(target_arch = "wasm32") && matches!(script(ch), Some(Script::Hangul))
}

/// How a drawing''')

# Only static sketch text has the engine's keep-saved-outlines guarantee
# (doc/src/project.rs). Do not reshape path text or parameter-driven geometry.
# Thread this fact through the private layout calls; no saved field or global.
for solid_link, solid_first in [
    ("text_geometry_styled_with_missing", "    let (geom, _) = "),
    ("saved_text_geometry_with_missing", "    let out = "),
]:
    for solid_fn in (solid_link, solid_link + "_in"):
        solid_decl = "pub(crate) fn " + solid_fn + "(\n"
        replace(solid_text, solid_decl, solid_decl + "    folio_static: bool,\n")
    replace(solid_text, solid_first + solid_link + "_in(dirs, ", solid_first + solid_link + "_in(false, dirs, ")
    replace(solid_text, "    " + solid_link + "_in(&font_dirs(), ", "    " + solid_link + "_in(folio_static, &font_dirs(), ")
    replace(solid_text, "        " + solid_link + "(font.as_deref(), ",
            '''        let folio_static = path.is_none() && style.path.is_none()
            && matches!(src, LinkSource::Text { exprs, .. } if exprs.is_empty());
        ''' + solid_link + "(folio_static, font.as_deref(), ")

# Keep the original low-level helper's signature for the native test suite.
solid_lay = "pub(crate) fn lay_text_with_missing_in(\n"
solid_body = solid_text.read_text()
solid_head = solid_body[solid_body.index(solid_lay):solid_body.index("    let metrics = TextMetrics::new(data, style)?;", solid_body.index(solid_lay))]
replace(solid_text, solid_head, '#[cfg(test)]\n' + solid_head + '''    folio_lay_link(false, dirs, data, slant, text, at, height, angle, style, path)
}

#[allow(clippy::too_many_arguments)]
''' + solid_head.replace(solid_lay, "fn folio_lay_link(\n    folio_static: bool,\n"))
for solid_prefix in ("let (geom, _, _, missing) = ", "let (geom, unresolved_complex, used_fallback, missing) = "):
    replace(solid_text, solid_prefix + "lay_text_with_missing_in(dirs, &data, ",
            solid_prefix + "folio_lay_link(folio_static, dirs, &data, ")
replace(solid_text,
        '''.filter(|ch| is_complex_script(*ch)).collect();
    let (other_data, found) = sketch_fallback_faces''',
        '''.filter(|ch| is_complex_script(*ch) || (folio_static && fallback::folio_hangul(*ch))).collect();
    let (other_data, found) = sketch_fallback_faces''')
