web = repo / "apps/cadcraft-web/src/main.rs"
replace(web, "Option<web_sys::MediaQueryList>, Option<String>);",
        "Option<web_sys::MediaQueryList>, Option<String>, officer::SurfaceFrames);")
replace(web, "Shell(app, inbox, host, reduced_motion, None)",
        "Shell(app, inbox, host, reduced_motion, None, officer::SurfaceFrames::default())")
# Layout can take several egui passes per presented frame.
replace(web, "            self.0.ui(ui);", """            self.0.ui(ui);
            if first_pass {
                self.5.present(ui.ctx());
            }""")

for suffix in ("{}", "{}{}"):
    replace(ui / "chrome.rs", '"CADCraft      ' + suffix + '"', '"' + suffix + '"')
replace(ui / "closing.rs", 'crate::tl!("CADCraft")', 'crate::tl!("CAD Drawing")')
# Only drawing/layout tabs (Model, Paper) belong on the canvas.
replace(ui / "lib.rs", """        if self.ui.show_file_tabs {
            chrome::file_tabs(self, ui);
        }""", """        if !self.session.docs.is_empty() { self.ui.start_tab = false; }""")
replace(ui / "lib.rs", "            theme: theme::ThemePref::default(),", "            theme: theme::ThemePref::Light,")
replace(ui / "menus.rs", "    let tree = tree(app);\n    let mut clicked = None;",
        """    let mut tree = tree(app);
    tree.retain(|(menu,_)| menu != "File");
    let mut clicked = None;""")
section(ui / "chrome.rs", '    &[\n        (Icon::New, "new"', '    &[\n        (Icon::Plot, "plot"', '')
for field, rgb in {"chrome": "0xe4, 0xe7, 0xeb", "chrome_dark": "0xd5, 0xd9, 0xdf", "panel": "0xee, 0xf0, 0xf3"}.items():
    replace(ui / "theme.rs", field + ": Color32::from_rgb(" + rgb + "),",
            field + ": Color32::from_rgb(236, 233, 216),")

# A newly requested workspace opens directly on a metric drawing. Opening an
# existing file skips this, so it never inserts a throwaway sibling tab.
entry = repo / "apps/cadcraft-web/src/main.rs"
replace(entry, '                        if query().contains("sample") {',
        '''                        if query().split('&').any(|p|p=="blank") && app.session.docs.is_empty() {
                            let _ = app.run("new", serde_json::json!({"metric":true}));
                            app.ui.start_tab=false;
                        }
                        if query().contains("sample") {''')
replace(ui / "os_window.rs", "    name_for(identity())", '    crate::tl!("CAD Drawing")')
chrome = ui / "chrome.rs"
section(chrome, "    // A downstream build can add a long", "    let mut y = left.top()", "")
replace(chrome, "let mut y = left.top() + 140.0;", "let mut y = left.top() + 108.0;")
replace(ui / "options/dialog.rs", 'crate::tl!(\n                "AI apps reach the open CADCraft window once ArtCraft Launcher › Settings › AI agents is available on this computer. Until then they work with CADCraft without a window."\n            )',
        'crate::tl!("Use the Folio CLI to automate drawing tasks.")')
replace(ui / "lib.rs", '''        chrome::title_and_toolbar(self, ui);
        if self.ui.in_window_menu {''', '''        if crate::folio_menus(ui.ctx()) {
            chrome::title_and_toolbar(self, ui);''')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

replace(ui / "dialogs.rs", 'egui::Window::new(crate::tl!("About CADCraft"))', 'egui::Window::new(crate::tl!("About CAD"))')
section(ui / "dialogs.rs",'                    ui.hyperlink_to("getartcraft.com/apps/cadcraft",',
        '                    ui.add_space(6.0);','')
replace(ui / "menus.rs", '"About CADCraft", &["Help", "About CADCraft"]', '"About CAD", &["Help", "About CAD"]')
replace(ui / "menus.rs", '"CADCraft Help"', '"CAD Help"')
replace(ui / "menus.rs", '"Quit CADCraft"', '"Close Drawing"')
replace(ui / "aliasdlg.rs", '"Aliases are saved in your CADCraft profile and survive restarts."',
        '"Command aliases are saved in your drawing preferences."')
replace(ui / "options/dialog.rs", '"Check for updates when CADCraft starts"', '"Check for updates on startup"')

from frame.labels import augment_tsv, catalog
labels = catalog("cad")
# These are display captions, not shortcut bindings, profile fields or
# command IDs. Do not promise account persistence in an embedded frame.
for filename, original, caption, korean in (
    ("options/dialog.rs",
     "CADCraft keeps these preferences, object snap modes and drafting toggles for your user account and restores them when it starts.",
     "This profile includes drawing preferences, object snap modes and drafting aids.",
     "프로필에는 도면 환경 설정, 객체 스냅 모드와 제도 보조 기능 설정이 포함됩니다."),
    ("keys.rs", "Back to CADCraft's shortcut", "Restore the default shortcut", "기본 단축키로 되돌리기"),
    ("keys.rs", "A shortcut you give wins over CADCraft's own. Changes apply at once and are kept for next time.",
     "Custom shortcuts override the defaults and take effect immediately.",
     "직접 지정한 단축키가 기본 단축키보다 우선하며 변경 사항은 즉시 적용됩니다."),
    ("managers/textstyle.rs", "Not available yet: CADCraft doesn't keep this setting.",
     "This setting can’t be saved yet.", "아직 이 설정을 저장할 수 없습니다."),
):
    replace(ui / filename, '"' + original + '"', '"' + caption + '"')
    labels[caption] = korean

# Only the error text changes. Preserve the file name and the original size limit.
replace(ui / "lib.rs", """            format!(
                "Open: {name} is {:.1} MB, larger than the {} MB CADCraft opens in the browser",
                len as f64 / 1048576.0,
                Self::MAX_OPEN_BYTES >> 20
            )""", """            let size = len as f64 / 1048576.0;
            let limit = Self::MAX_OPEN_BYTES >> 20;
            if crate::folio_english() {
                format!("“{name}” is {size:.1} MB. Open a drawing no larger than {limit} MB.")
            } else {
                format!("‘{name}’의 크기는 {size:.1} MB입니다. {limit} MB 이하의 도면을 여세요.")
            }""")
# Keep stable English lookup keys in the command registry. The active catalog
# translates only the presentation, including dialogs already on screen.
labels.update({
    "CAD Drawing": "CAD 도면",
    "About CAD": "CAD 도면 정보",
    "CAD Help": "CAD 도면 도움말",
    "Close Drawing": "도면 닫기",
    "Command aliases are saved in your drawing preferences.": "명령 별칭은 도면 환경 설정에 저장됩니다.",
    "Check for updates on startup": "시작할 때 업데이트 확인",
    "Use the Folio CLI to automate drawing tasks.": "Folio CLI로 도면 작업을 자동화할 수 있습니다.",
})
# This pinned version embeds its own Korean TSV in i18n.rs. The external
# checkout is used only to cross-check a shared Simplified Chinese row.
korean = ui / "i18n/folio-ko.tsv"
korean.write_bytes((ui / "i18n/ko.tsv").read_bytes())
augment_tsv(korean, labels)
# A fixed Latin character width underestimates the Korean status-bar label.
replace(ui / "chrome.rs", "let width = label.chars().count() as f32 * 6.6 + 16.0;",
        "let width = p.layout_no_wrap(label.to_owned(), crate::theme::small(), t.text).size().x.ceil() + 16.0;")
for source in ("i18n.rs", "theme.rs"):
    replace(ui / source, 'include_str!("i18n/ko.tsv")', 'include_str!("i18n/folio-ko.tsv")')
engine = repo / "crates/engine/src"
replace(engine / "session/files.rs", 'format!("Drawing{}", self.untitled_counter)', 'format!("{} {}", if crate::FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) {"Drawing"} else {"도면"}, self.untitled_counter)')
replace(engine / "cmd/file/template.rs", 'format!("Drawing{}", s.untitled_counter)', 'format!("{} {}", if crate::FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) {"Drawing"} else {"도면"}, s.untitled_counter)')
replace(ui / "lib.rs", 'format!("Drawing.{}", self.as_str())', 'format!("{}.{}", if crate::folio_english() {"Drawing"} else {"도면"}, self.as_str())')
replace(ui / "exchange.rs", 'Pick::Save("Drawing1.dxf".into())', 'Pick::Save(if crate::folio_english() {"Drawing 1.dxf"} else {"도면 1.dxf"}.into())')
# Never change the command buffer, names in DXF or raw engine log. Only the
# command prefix and presentation of a fresh drawing's default tabs change.
replace(ui / "chrome.rs",
    'let shown_name = |i: usize, name: &str| if i == 0 { crate::tl!("Model").to_string() } else { name.to_string() };',
    '''let fresh = app.language()=="ko" && app.session.state().is_ok_and(|s|s.path.is_none());
        let shown_name = |i:usize,name:&str| match (i,name) {
            (0,_) => crate::tl!("Model").to_string(),
            (_, "Layout1") if fresh => "배치 1".to_string(),
            (_, "Layout2") if fresh => "배치 2".to_string(),
            _ => name.to_string(),
        };''')
with (ui / "cmdline.rs").open("a") as f:
    f.write('''
fn folio_command_echo(line:&str)->std::borrow::Cow<'_,str>{
    if line=="These clipboard objects are only available in the CADCraft window that copied them." {
        return if crate::folio_english() { "Paste these objects in the drawing window where you copied them." }
            else { "이 객체를 복사한 도면 창에서 붙여넣으세요." }.into();
    }
    if crate::folio_english(){ return line.into(); }
    if let Some(cmd)=line.strip_prefix("Command: "){
        return format!("명령  {cmd}").into();
    }
    if line=="*Cancel*" { return "*취소*".into(); }
    line.into()
}
''')
for align in ("LEFT_TOP","LEFT_CENTER"):
    replace(ui/"cmdline.rs", 'egui::Align2::'+align+', l, crate::theme::small(), t.text_dim)',
            'egui::Align2::'+align+', folio_command_echo(l), crate::theme::small(), t.text_dim)')
# 'None' on a plot-style picker is a sentinel. A user layer named 'None'
# remains untouched. Send the original token to the engine in either case.
pick = 'fn pick_menu(ui: &mut egui::Ui, current: &str, items: impl IntoIterator<Item = String>) -> Option<String> {'
replace(ui/"palettes.rs",pick,pick+'''
    pick_names(ui,current,items,false)
}

fn pick_names(ui: &mut egui::Ui, current: &str, items: impl IntoIterator<Item=String>, plot:bool)->Option<String>{''')
replace(ui/"palettes.rs",'if ["ByLayer", "ByBlock"].contains(&s)', 'if (plot && s=="None") || ["ByLayer", "ByBlock"].contains(&s)')
replace(ui/"palettes.rs",'match pick_menu(ui, &shown, items) {','match pick_names(ui, &shown, items, true) {')

from frame.host_language import apply_captions
apply_captions(ui, "cad")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", '    if let Err(error) = install_with(ctx, ShellInfo::default(), Arc::new(',
        '    let shell = ShellInfo::default();\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft_host::target::Os::of_egui(ctx.os()));\n    if let Err(error) = install_with(ctx, shell, Arc::new(')

# The frame URL carries only a locale code and launch options. A user's
# saved interface choice and customized workspace take precedence.
replace(web, '                        app.system_languages = vec![String::from("ko")];', '''
                        let english=cadcraft_ui_egui::folio_english();
                        app.system_languages=vec![String::from(if english {"en"}else{"ko"})];
                        app.options.model_background=Some(egui::Color32::from_rgb(240,246,250));
                        app.ui.show_viewcube=false;
                        let _=app.run("ui.toggle.toolsets",serde_json::json!({"on":false}));
''')
# A single drafting strip instead of a full-height tool tree. These start
# the exact same command state machines as the command line. The plus
# button reopens the complete dock, including user-defined tools.
section(ui / "palettes.rs", "/// The strip collapsed Tool Sets leave", "/// Right palette panel", '''
/// Folio drafting tools for the collapsed dock. Model units are untouched.
pub fn toolsets_strip(app: &mut CadApp, ui: &mut egui::Ui) {
    let ko=app.language()=="ko";
    let t=Tokens::get();
    let mut fire=None;
    let commands=[
        ("line","선","Line"),("pline","연속선","Polyline"),("rectang","사각형","Box"),
        ("circle","원","Circle"),("arc","호","Arc"),("move","이동","Move"),
        ("offset","간격 띄우기","Offset"),("trim","자르기","Trim"),
        ("dimlinear","치수","Dimension"),("dist","거리","Distance"),
    ];
    egui::Panel::top("folio_drafting").exact_size(32.0).resizable(false)
        .frame(egui::Frame::NONE.fill(t.chrome)).show(ui,|ui|{
        ui.horizontal_centered(|ui|{
            ui.spacing_mut().item_spacing.x=2.0;
            ui.add_space(4.0);
            let title=if ko {"＋ 도구"}else{"＋ Tools"};
            if ui.button(egui::RichText::new(title).strong()).on_hover_text(crate::tl!("Tool Sets")).clicked(){
                fire=Some("");
            }
            ui.separator();
            egui::ScrollArea::horizontal().id_salt("folio_drawing_commands")
                .auto_shrink([false,false]).show(ui,|ui|{
                ui.horizontal_centered(|ui|{
                    ui.spacing_mut().item_spacing.x=3.0;
                    for (index,(command,kr,en)) in commands.iter().copied().enumerate(){
                        if index==5||index==8 {ui.separator();}
                        let label=if ko{kr}else{en};
                        let response=ui.add(egui::Button::new(egui::RichText::new(format!("      {label}")).size(12.0))
                            .min_size(egui::vec2(44.0,25.0)).frame(false));
                        let rect=response.rect;
                        if ui.is_rect_visible(rect) {
                            let pen=if t.chrome.r()>135{Color32::from_rgb(19,72,126)}else{Color32::from_rgb(155,214,255)};
                            let stroke=Stroke::new(1.45,pen);
                            let p=ui.painter();
                            let o=pos2(rect.left()+13.0,rect.center().y);
                            let v=|x:f32,y:f32|o+vec2(x,y);
                            let line=|a,b,c,d|{p.line_segment([v(a,b),v(c,d)],stroke);};
                            match index{
                                0=>line(-6.,5.,6.,-5.),
                                1=>{line(-6.,4.,-2.,-5.);line(-2.,-5.,3.,3.);line(3.,3.,6.,-4.);},
                                2=>{p.rect_stroke(Rect::from_min_max(v(-6.,-5.),v(6.,5.)),0.,stroke,egui::StrokeKind::Inside);},
                                3=>{p.circle_stroke(o,5.5,stroke);},
                                4=>for n in 0..12 {
                                    let a=n as f32*std::f32::consts::PI/12.;
                                    let b=(n+1) as f32*std::f32::consts::PI/12.;
                                    line(-6.*a.cos(),2.-6.*a.sin(),-6.*b.cos(),2.-6.*b.sin());
                                },
                                5=>{line(-6.,0.,6.,0.);line(0.,-6.,0.,6.);line(3.,-3.,6.,0.);line(0.,-6.,-3.,-3.);},
                                6=>{line(-6.,3.,3.,-6.);line(-3.,6.,6.,-3.);},
                                7=>{line(-4.,-6.,-4.,5.);line(-4.,-1.,6.,-1.);line(3.,-6.,3.,4.);},
                                8=>{line(-6.,-5.,-6.,5.);line(6.,-5.,6.,5.);line(-6.,-1.,6.,-1.);line(-6.,-1.,-3.,-4.);line(6.,-1.,3.,2.);},
                                _=>{line(-6.,4.,5.,-5.);line(-6.,0.,-2.,5.);line(2.,-6.,6.,-1.);},
                            }
                            p.circle_filled(if index==3{o}else{v(-5.,4.)},1.65,Color32::from_rgb(228,118,12));
                        }
                        icons::describe_control(ui,&response,en,None,false);
                        if response.on_hover_text(format!("{label} · {}",command.to_uppercase())).clicked(){
                            fire=Some(command);
                        }
                    }
                });
            });
        });
    });
    match fire {
        Some("")=>{let _=app.run("ui.toggle.toolsets",json!({"on":true}));},
        Some(command)=>{app.cmd.buffer.clear(); app.start(command);},
        _=>{},
    }
}

''')

from frame.host_language import install as bind_language
bind_language(repo, "cad", replace)

with (engine / "lib.rs").open("a") as out:
    out.write("\n#[doc(hidden)] pub static FOLIO_ENGLISH:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);\n")
replace(web, "cadcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,",
        "cadcraft_engine::FOLIO_ENGLISH.store(folio_en,std::sync::atomic::Ordering::Relaxed);\n    cadcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,")

# Use the same resolved locale as CadApp::ui and its font stack. The host
# changes only system_languages. CAD owns and persists its own preference.
with (ui / "lib.rs").open("a") as out:
    out.write("""
impl CadApp {
    pub fn folio_sync_language(&self) {
        let english = self.language() != "ko";
        FOLIO_ENGLISH.store(english, std::sync::atomic::Ordering::Relaxed);
        cadcraft_engine::FOLIO_ENGLISH.store(english, std::sync::atomic::Ordering::Relaxed);
    }
}
""")
replace(web, "                            app.load_prefs(&prefs);\n                        }",
        "                            app.load_prefs(&prefs);\n                        }\n                        app.folio_sync_language();")
for source, assignment in (("menus.rs", "app.ui.interface_language = preference;"),
                           ("options.rs", "app.ui.interface_language = l;")):
    replace(ui / source, assignment, assignment + "\n    app.folio_sync_language();")

# A page-hosted QSAVE returns after sending the bytes. Remember which
# requests started as single closes (not the last drawing of a batch).
closing = ui / "closing.rs"
replace(closing, "    queue: VecDeque<u64>,", """    queue: VecDeque<u64>,
    #[cfg(target_arch = "wasm32")]
    folio_single: bool,""")
replace(closing, "Closing { queue: uids, asking: None, quit: true }", """Closing {
                #[cfg(target_arch = "wasm32")]
                folio_single: false,
                queue: uids, asking: None, quit: true
            }""")
replace(closing, "Closing { queue: uids.into(), asking: None, quit: false }", """Closing {
            #[cfg(target_arch = "wasm32")]
            folio_single: uids.len() == 1,
            queue: uids.into(), asking: None, quit: false
        }""")
qsave = '                let r = r.and_then(|_| self.run("qsave", Value::Null));'
replace(closing, qsave, """                #[cfg(target_arch = "wasm32")]
                let prior = if self.closing.as_ref().is_some_and(|c| c.folio_single) {
                    let Some(d) = self.session.docs.get(self.session.active).filter(|d| d.uid == uid) else {
                        self.closing = None;
                        return;
                    };
                    Some((d.saved.clone(), d.path.clone(), d.title.clone(), d.disk, d.binary_dxf))
                } else { None };
""" + qsave + """
                // The web picker is synchronous, but Folio's write is not.
                // Preserve the saved drawing for undo, and leave the edited
                // drawing and any BSAVE changes in the open tab.
                #[cfg(target_arch = "wasm32")]
                if let Some((saved, path, title, disk, binary)) = prior {
                    if let Some(d) = self.session.docs.iter_mut().find(|d| d.uid == uid) {
                        d.saved = saved;
                        d.path = path;
                        d.title = title;
                        d.disk = disk;
                        d.binary_dxf = binary;
                    }
                    if r.is_ok() {
                        self.closing = None;
                        return;
                    }
                }""")
