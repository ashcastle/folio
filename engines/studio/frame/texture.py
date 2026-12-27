# The outer file menu and the toggle only exist in the embedded WebView.
# A desktop window must still have an accessible menu on its first frame.
replace(ui / "menus.rs", "let menus: Vec<Menu> = TOP\n        .iter()\n        .map(",
        'let menus: Vec<Menu> = TOP\n        .iter()\n        .filter(|m| !cfg!(target_arch = "wasm32") || **m != "File")\n        .map(')
replace(ui / "titlebar.rs", "            app_icon(ui);\n",
        '            #[cfg(not(target_arch = "wasm32"))]\n            app_icon(ui);\n')

from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

from frame.labels import augment_tsv, catalog
# Keep the shader switch and serialized specGloss value independent of its
# captions. Retain the original catalog entries for other consumers.
texture_labels = catalog("texture")
# The menu and shortcut list share this label. Keep the About dialog and
# its original contributor and licence information available as provided.
replace(ui / "menus.rs", 'it("Help", "About TextureCraft", "ui.about", None)',
        'it("Help", "About the texture editor", "ui.about", None)')
texture_labels["About the texture editor"] = texture_labels["About TextureCraft"]
for model, korean in (("Specular Glossiness", "PBR · 반사 및 광택"),
                      ("Metallic Roughness", "PBR · 금속성 및 거칠기")):
    caption = "PBR - " + model
    replace(ui / "shader_settings.rs", 'tr("TextureCraft ' + caption + '")', 'tr("' + caption + '")')
    texture_labels[caption] = korean

# Review individual display keys, never material IDs, author credits or paths.
for path, before, after in (
    ("lib.rs", "so TextureCraft runs on WebGL2:", "so the editor uses WebGL2."),
    ("settings_window.rs", "TextureCraft frees inputs", "the editor frees inputs"),
    ("settings_window.rs", "Memory for maps TextureCraft can rebuild", "Memory for maps the editor can rebuild"),
    ("shelf_updates.rs", "TextureCraft doesn't update", "The editor doesn't update"),
    ("mesh_export_options.rs", "TextureCraft keeps meshes", "The editor keeps meshes"),
    ("resources_updater.rs", "This MaterialCraft package", "This material package"),
):
    original, = [key for key in texture_labels if before in key]
    caption = original.replace(before, after)
    replace(ui / path, '"' + original + '"', '"' + caption + '"')
    texture_labels[caption] = texture_labels[original]
for path, action, label in (("web_files.rs", "open", "project"),
                            ("windows.rs", "open", "project or mesh"),
                            ("windows.rs", "save", "project")):
    prefix = 'PickRequest::' + action + '("project").filter(tr("'
    replace(ui / path, prefix + 'TextureCraft ' + label + '")', prefix + 'Texture ' + label + '")')
replace(ui / "windows.rs", '.title(tr("Open Sample Project")).filter(tr("TextureCraft project")',
        '.title(tr("Open Sample Project")).filter(tr("Texture project")')
texture_labels.update({"Texture project": "텍스처 프로젝트", "Texture project or mesh": "텍스처 프로젝트 또는 메시"})
# The common dialog resolves these Korean templates before inserting the
# project name. The app's Korean catalog takes precedence over common.tsv.
texture_labels.update({
    "Unsaved changes": "저장하지 않은 변경 사항",
    "Do you want to save the changes you made to “{name}” before closing?": "닫기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Do you want to save the changes you made to “{name}” before quitting?": "종료하기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Revert “{name}” to the last saved version? Your changes will be lost.": "“{name}” 프로젝트를 마지막으로 저장한 버전으로 되돌리시겠습니까? 저장하지 않은 변경 사항은 사라집니다.",
    "Apply to All": "모두 적용",
})
# The generator picker sorts by the translated title. Keep the English
# name and its old aliases as search targets even when the visible title
# changes. Do not translate the wire IDs, projects or user layer names.
texture_labels.update({
    "Worn Metal Edges": "마모된 금속 모서리",
    "Exposed Glass Fibers": "노출된 유리 섬유",
    "World Space Normals": "월드 공간 노멀",
    "3D Distance": "3D 거리",
    "3D Linear Gradient": "3D 선형 그라데이션",
    "UV Border Distance": "UV 경계까지 거리",
    "Rust Runoff": "녹물 자국",
    "UV Random Color": "UV 무작위 색상",
    "UV Checker": "UV 체크 무늬",
})
# "Light" normally denotes a colour variation. As a generator this is
# the incident light direction, not a lighter colour.
replace(ui / "generator_slot.rs", "tr(kind.label()).to_owned()", "folio_name(kind).to_owned()")
with (ui / "generator_slot.rs").open("a") as out:
    out.write("""
pub(crate) fn folio_name(kind: GeneratorKind) -> &'static str {
    if matches!(kind, GeneratorKind::Direction) && !crate::folio_english() {
        "광원 방향"
    } else {
        tr(kind.label())
    }
}
""")
replace(ui / "generator_preview_window.rs", "use crate::i18n::tr;\n", "")
for name in ("generator_panel.rs", "generator_preview_window.rs"):
    replace(ui / name, "tr(generator.kind.label())", "crate::generator_slot::folio_name(generator.kind)")
replace(ui / "resource_picker_item.rs",
        'TilePicture::Generator(kind) if !kind.former_labels().is_empty() => Some(kind.former_labels().join(" ")),',
        '''TilePicture::Generator(kind) => {
                let names = kind.former_labels();
                let source = kind.label();
                if self.label == source {
                    return (!names.is_empty()).then(|| names.join(" "));
                }
                let mut search = source.to_owned();
                for alias in names {
                    search.push(' ');
                    search.push_str(alias);
                }
                Some(search)
            }''')
augment_tsv(repo.parent / "lang-texture/locales/ko/texturecraft.tsv", texture_labels)

# The camera only points to a separate command-line program. Folio owns
# image export. Retain the working layout, projection and UV controls.
section(ui / "toolbar.rs", '    let screenshot = IconButton::new(IconId::new("camera"))',
        '    let checker = app.session.view == ', '')
# Only the built-in shelf is translated. Keep material IDs and custom files,
# and allow lookup by the Korean label as well as the original English.
replace(ui / "shelf_entry.rs", "ShelfEntry::Material(material) => material.label,",
        "ShelfEntry::Material(material) => tr(material.label),")
replace(ui / "shelf_entry.rs", "vec![material.category, material.id]",
        "vec![material.label, material.category, material.id, tr(material.category)]")
with (repo / "crates/engine/src/lib.rs").open("a") as out:
    out.write("""
#[doc(hidden)]
pub static FOLIO_KOREAN:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
""")
replace(repo / "crates/engine/src/session.rs", 'Layer::new(id, "Layer 1", LayerKind::Paint, &ts.channel_list())',
        'Layer::new(id, if folio_ko {"레이어 1"} else {"Layer 1"}, LayerKind::Paint, &ts.channel_list())')
for part in ("Layers", "Mask"):
    replace(ui / "gpu.rs", 'format!("' + part + ': {backend} for texture set {} at {w}×{h}: {detail}", ts + 1)',
            'crate::i18n::trf("' + part + ' {backend} · {index} · {w}×{h} · {detail}", &[("backend",&backend),("index",&(ts+1)),("w",&w),("h",&h),("detail",&crate::i18n::tr(detail))])')

# Let paint_release order the stroke only after WebKit's coalesced events have
# been separated. Queue state stays local to each eframe context.
path = ui / "lib.rs"
hook = "    fn raw_input_hook(&mut self, ctx: &egui::Context, raw_input: &mut egui::RawInput) {"
replace(path, hook, hook + "\n        folio_pointer_frames(ctx, raw_input);")
with path.open("a") as out:
    out.write("\n" + Path(__file__).with_name("pointer.rs").read_text())

# The viewport now uses ToolPointer press and drag, so each original point
# is already supplied by the paint tool (including coalesced movements).
# The upstream file picker only displays a toast for a failed open. Folio
# needs a fallible result before it can change the document name.
with (ui / "web_files.rs").open("a") as out:
    out.write("""
pub fn folio_load(app:&mut TextureCraftApp, name:&str, bytes:Vec<u8>, image:bool, project:bool)->Result<(),String> {
    if image {
        let _ = app.session.import_resource_bytes(name,bytes)
            .map_err(|_|String::from("이미지를 가져오지 못했습니다. 형식과 파일 상태를 확인하세요."))?;
        app.ui.dock.focus(crate::docking::Panel::Assets);
        return Ok(());
    }
    if app.session.modified || app.session.stroke_active() || app.paint_release.pending() {
        return Err("현재 작업을 저장하거나 닫은 뒤 다른 모델을 여세요.".into());
    }
    let stem = std::path::Path::new(name).file_stem().and_then(|s|s.to_str()).unwrap_or(if crate::folio_english() {"Untitled"} else {"제목 없음"});
    let next = if project {Session::from_project_bytes(&bytes)} else {
        Session::from_mesh_bytes(name, &bytes, MESH_RESOLUTION, stem)
    }.map_err(|_|String::from("3D 파일을 열지 못했습니다. 형식과 파일 상태를 확인하세요."))?;
    app.session.switch_to(next);
    app.project_replaced();
    Ok(())
}
""")
# Names for newly generated starter sets. No renaming in loaded meshes or projects.
replace(repo / "crates/engine/src/session.rs", 'let mut ts = TextureSet::new(m.clone(), i, res);',
        '''let folio_ko = crate::FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed);
            let title = match (mesh_ref, m.as_str()) {
                ("builtin:material_ball", "Ball") if folio_ko => "구체",
                ("builtin:material_ball", "Base") if folio_ko => "받침",
                _ => m.as_str()
            };
            let mut ts = TextureSet::new(title.to_owned(), i, res);''')
replace(ui / "toolbar/cache_status.rs", '("gpu", &adapter)', '("gpu", &tr(adapter))')

from frame.host_language import apply_captions
apply_captions(ui, "texture")
for path in ("lib.rs", "link_import.rs"):
    replace(ui / path, '"Another MaterialCraft cook is still running"', '"Another material is still being processed."')
replace(ui / "link_import.rs", '"Cooking MaterialCraft material"', '"Processing material…"')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", '    if let Err(error) = install_with(ctx, ShellInfo::default(), Arc::new(',
        '    let shell = ShellInfo::default();\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft::host::target::Os::of_egui(ctx.os()));\n    if let Err(error) = install_with(ctx, shell, Arc::new(')

# DockArea paints hosted bodies with egui's panel_fill. The default may
# still be light even in a dark workspace. Inherit the active dock surface
# on this child UI only, leaving the viewport and user theme in place.
replace(ui / "lib.rs",
        "ui.add_enabled_ui(!app.project_loading(), |ui| docking::show(app, ui, chrome_hidden));",
        """let panel_fill = craft::ui::style::StyleCx::with_root(ui.ctx(), |cx| {
                            cx.color(cx.tokens.color.surface.panel).egui()
                        });
                        ui.add_enabled_ui(!app.project_loading(), |ui| {
                            ui.visuals_mut().panel_fill = panel_fill;
                            docking::show(app, ui, chrome_hidden);
                        });""")

# The expanded mesh overlay can cover every action at laptop height.
# Open it on demand and use the combined width for the bake controls
# whenever a split viewport cannot fit a labelled action and its progress.
replace(ui / "state.rs", """        BakeCardSections {
            card: true,""", """        BakeCardSections {
            card: !cfg!(target_arch = "wasm32"),""")
# The keyboard can interrupt a user-requested bake, including when the
# progress bar only fits in the status strip. Never take Escape from an
# overlay, a text field, a shortcut capture or an automatic rebake.
replace(ui / "lib.rs", "    fn poll_bake(&mut self, ctx: &egui::Context) {", """    fn poll_bake(&mut self, ctx: &egui::Context) {
        #[cfg(target_arch = "wasm32")]
        if self.bake.as_ref().is_some_and(|job| job.rebake.is_none())
            && !self.ui.windows.editing_shortcuts()
            && !egui::Popup::is_any_open(ctx)
            && ctx.memory(|m| m.top_modal_layer().is_none())
            && !craft::ui::runtime::overlay::any_open(ctx, craft::ui::runtime::overlay::OpenFilter::Keys)
            && !craft::ui::runtime::windows::WindowHost::of(ctx).typing()
            // The runtime normally delivers Escape as a window intent before
            // logic runs. A raw key may remain if the framework did not take it.
            && (crate::framework::take_window_cancel(ctx)
                || ctx.input_mut(|i| i.consume_key(egui::Modifiers::NONE, egui::Key::Escape)))
        {
            self.cancel_bake();
            ctx.request_repaint();
            return;
        }""")

# Keep a visible Cancel target on laptop displays. The bottom status
# strip still shows progress, so a smaller toolbar only needs the percent.
replace(ui / "lib.rs", "    pub viewport_rect: egui::Rect,", """    pub viewport_rect: egui::Rect,
    pub(crate) folio_bake_width: f32,""")
replace(ui / "lib.rs", "            viewport_rect: egui::Rect::NOTHING,", """            viewport_rect: egui::Rect::NOTHING,
            folio_bake_width: 0.0,""")
replace(ui / "viewport/layout.rs",
        "full.width() * app.ui.split_ratio < crate::bake_mode::bake_bar::BAKE_PROGRESS_WIDTH;",
        """full.width() * app.ui.split_ratio < crate::bake_mode::bake_bar::BAKE_PROGRESS_WIDTH
            // The idle bar already has compact buttons. Keep their failure
            // card inside the scene while those fit, even on a narrow split.
            .max(if app.bake.is_some() { 730.0 } else { 260.0 });
    app.folio_bake_width = if layout == ViewLayout::Split && !app.bake_spans_views {
        full.width() * app.ui.split_ratio
    } else {
        full.width()
    };""")
bar = ui / "bake_mode/bake_bar.rs"
replace(bar, "    let progress = app.bake_progress();", """    let progress = app.bake_progress();
    let room = app.folio_bake_width;
    let compact = room < if progress.is_some() { 730.0 } else { 360.0 };
    let back = if compact { tr("Painting") } else { tr("Return to Painting Mode") };""")
replace(bar, "            Progress::new(fraction).show(ui);", """            if !compact {
                Progress::new(fraction).show(ui);
            }""")
replace(bar, 'if Button::new(tr("Return to Painting Mode")).show(ui).clicked() {',
        '''if Button::new(back).tooltip(tr("Return to Painting Mode")).show(ui).clicked() {''')

# Removing only the title text reserves an empty band for it. Let the
# host's menu toggle control both painting and the slot's layout.
replace(ui / "lib.rs", "                    .title_bar(\n                        |_| None,",
        """                    .title_bar_if(
                        !cfg!(target_arch = "wasm32") || crate::folio_menus(ui.ctx()),
                        |_| None,""")
# Keep performance details in the Log and in the cache tooltip. They
# duplicate the status label and keep the previous language after a switch.
replace(ui / "toolbar.rs", "else if let Some(entry) = app.session.log.last() {",
        'else if let Some(entry) = app.session.log.last().filter(|e| e.source != "Performance") {')
replace(ui / "toolbar/cache_status.rs",
        'DetailText::new(format!("{cache} | {version}"), details(app, ui, gpu_bytes, gpu_cap))',
        'DetailText::new(cache, format!("{version}\\n{}", details(app, ui, gpu_bytes, gpu_cap)))')
# Keep raw log records and exported diagnostics intact. Treat only the
# engine's default source as this tool, never replace project text.
replace(ui / "log_panel.rs",
        "LogEvent::new(id, level_of(entry.level), entry.source.clone(), entry.line(), time_ms)",
        '''let source = if entry.source == texturecraft_engine::log::DEFAULT_SOURCE {
                if crate::folio_english() { "3D painting" } else { "3D 페인팅" }
            } else {
                entry.source.as_str()
            };
            LogEvent::new(id, level_of(entry.level), source.to_owned(), format!("[{source}] {}", entry.message), time_ms)''')

# Make the headless and WebKit paths use the same UI font list instead
# of relying on per-platform script detection in a transparent iframe.
fonts = ui / "fonts.rs"
# Phosphor reserves a-z and '-' as zero-width ligature components.
# Put the text face ahead of it. They share no private-use icons.
icons = '    if let Some(bytes) = icon_font() {'
replace(fonts, icons, '''    if let Some(face) = FOLIO_FACE.get() {
        fonts = fonts.app_face("Folio Sans", FontData::from_static(face),
            &[FontRef::proportional(), FontRef::named(SEMIBOLD), FontRef::monospace()]);
    }
''' + icons)
replace(fonts, '    fonts\n}', '''    fonts
}

static FOLIO_FACE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
pub fn folio_face(bytes: Vec<u8>) {
    let _ = FOLIO_FACE.set(bytes);
}''')
replace(repo / "apps/texturecraft-web/src/web.rs", '    texturecraft_ui_egui::web_assets::install(icon_font, studio);',
        '''    texturecraft_ui_egui::web_assets::install(icon_font, studio);
    if let Ok(data) = js_sys::Reflect::get(&js_sys::global(), &"officerFont".into())
        && let Ok(bytes) = data.dyn_into::<js_sys::Uint8Array>() {
        texturecraft_ui_egui::fonts::folio_face(bytes.to_vec());
    }''')

from frame.host_language import install as bind_language
bind_language(repo, "texture", replace)
replace(ui / "i18n.rs", '    let locale = web_sys::window().and_then(|w| w.navigator().language());',
        '    let locale = Some(crate::folio_locale().to_string());')
# The web locale may change during a stroke. Resolve the live host code
# only for System, then keep the native font and menu refresh paths.
replace(ui / "i18n.rs", '    SYSTEM.get_or_init(os_language)',
        '    if cfg!(target_arch = "wasm32") { crate::folio_locale() } else { SYSTEM.get_or_init(os_language) }')
set_current = '    CURRENT.set(LANGUAGES.iter().position(|l| l.code.eq_ignore_ascii_case(code) && available(l.code)).unwrap_or(0));'
replace(ui / "i18n.rs", set_current, set_current + '''
    texturecraft_engine::FOLIO_KOREAN.store(current().code == "ko",std::sync::atomic::Ordering::Relaxed);''')
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::current().code != "ko" }')

# Common save and close dialogs need the catalog on both native and web.
# Update the language without replacing the host's file or window services.
replace(ui / "i18n.rs", "static I18N: LazyLock<craft::i18n::I18n>",
        "pub(crate) static I18N: LazyLock<std::sync::Arc<craft::i18n::I18n>>")
replace(ui / "i18n.rs", "    i18n\n});", "    std::sync::Arc::new(i18n)\n});")
replace(ui / "i18n.rs", """    let lang = shared_languages().get(CURRENT.get()).copied().unwrap_or(craft::i18n::Lang::EN);
    I18N.t(lang, text)""", """    I18N.t(folio_host_language(), text)
}

pub(crate) fn folio_host_language() -> craft::i18n::Lang {
    shared_languages().get(CURRENT.get()).copied().unwrap_or(craft::i18n::Lang::EN)""")
replace(ui / "framework.rs", """    Arc::new(
        Host::builder(AppInfo { id: "texturecraft", name: "TextureCraft", version: texturecraft_engine::VERSION })""",
        """    let builder = Host::builder(AppInfo { id: "texturecraft", name: "TextureCraft", version: texturecraft_engine::VERSION });
    let builder = builder.i18n(Arc::clone(&crate::i18n::I18N));
    Arc::new(
        builder""")
frame_host = "        FrameInput::new(root).commands(commands).host(Arc::clone(&self.framework_host))"
replace(ui / "framework.rs", frame_host, """        let lang = crate::i18n::folio_host_language();
        if self.framework_host.lang() != lang {
            self.framework_host = Arc::new(self.framework_host.with_lang(lang));
        }
""" + frame_host)

# A browser has no job lanes. Drive one map from the first egui pass of each
# frame. Retain the original iterator (scene, excluded tiles, painted region),
# map sender, per-set commit, partial cancellation and undo paths.
def _texture_web_bake():
    task = repo / "crates/engine/src/bake/bake_task.rs"
    app = ui / "lib.rs"

    # Reuse the pinned streaming method verbatim except for its iteration.
    # A future owns all borrows across frames. Dropping it releases the scene.
    source = task.read_text()
    signature = "    pub fn run_streaming(&self, progress: &Progress, on_map: &mut dyn FnMut(StreamedMap)) -> Result<StreamedBake> {"
    start = source.index(signature)
    stop = source.index("\n    pub fn run(&self, progress: &Progress)", start)
    stream = source[start:stop]
    loop = "        for (index, (map, output)) in outputs.enumerate() {"
    if any(stream.count(marker) != 1 for marker in (
        loop, "passes.maps_in(", "preserve_tiles::restore_unchecked(", "on_map(StreamedMap {",
    )):
        raise ValueError("Review the texture map stream before adapting the web baker")
    stepped = stream.replace("pub fn run_streaming(", "pub async fn folio_run_streaming(")
    stepped = stepped.replace(loop, """        // Iterator::next performs the expensive work. Yield *before* the
        // next call, including the last call that seals this set's result.
        let mut outputs = outputs.enumerate();
        let mut first = true;
        loop {
            if !std::mem::take(&mut first) {
                let mut yielded = false;
                std::future::poll_fn(move |cx| {
                    if std::mem::replace(&mut yielded, true) {
                        std::task::Poll::Ready(())
                    } else {
                        cx.waker().wake_by_ref();
                        std::task::Poll::Pending
                    }
                }).await;
            }
            let Some((index, (map, output))) = outputs.next() else { break };""")
    replace(task, stream, stream + """
    #[cfg(target_arch = "wasm32")]
    #[doc(hidden)]
""" + stepped)

    # Keep the continuation local to this app. One texture set can run at a
    # time. Only a terminal result goes through the original no-lane queue.
    queue = "    pub bake_jobs: JobQueue<usize, texturecraft_engine::Result<texturecraft_engine::StreamedBake>>,"
    replace(app, queue, queue + """
    #[cfg(target_arch = "wasm32")]
    folio_bake: Option<std::pin::Pin<Box<dyn std::future::Future<
        Output = texturecraft_engine::Result<texturecraft_engine::StreamedBake>,
    >>>>,""")
    replace(app, "            bake_jobs,\n", """            bake_jobs,
            #[cfg(target_arch = "wasm32")]
            folio_bake: None,
""")

    submit = "                self.bake_jobs.submit(set_index, Priority::VISIBLE, move |_| {"
    replace(app, submit, """                #[cfg(target_arch = "wasm32")]
                {
                    self.folio_bake = Some(Box::pin(async move {
                        task.folio_run_streaming(&worker_progress, &mut |map| {
                            worker_done.fetch_add(1, Ordering::Relaxed);
                            // A frame now separates maps. Its fraction belongs
                            // to the next map, not the one just counted.
                            worker_progress.done.store(0, Ordering::Relaxed);
                            if sender.send(map).is_err() {
                                worker_progress.cancel();
                            }
                            wake.wake();
                        }).await
                    }));
                    ctx.request_repaint();
                }
                #[cfg(not(target_arch = "wasm32"))]
""" + submit)
    receive = "            // Wait for the sender to close so the last map also gets a preview frame"
    replace(app, receive, """            #[cfg(target_arch = "wasm32")]
            if let Some(work) = &mut self.folio_bake {
                // poll_bake runs only on pass 0. egui schedules the next poll,
                // so no separate executor can advance a map between frames.
                let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
                match std::future::Future::poll(work.as_mut(), &mut cx) {
                    std::task::Poll::Pending => ctx.request_repaint(),
                    std::task::Poll::Ready(result) => {
                        self.folio_bake = None;
                        self.bake_jobs.submit(set_index, Priority::VISIBLE, move |_| result);
                    }
                }
            }

""" + receive)
    stale = "            // Discard results for the replaced mesh"
    replace(app, stale, stale + """
            #[cfg(target_arch = "wasm32")]
            {
                self.folio_bake = None;
            }""")
    cancel = """            running.progress.cancel();
            let set_index = running.set_index;"""
    replace(app, cancel, cancel + """
            #[cfg(target_arch = "wasm32")]
            if self.folio_bake.take().is_some() {
                // Never poll a canceled task to get its result. Let the normal
                // cancellation path keep eligible maps or discard them on exit.
                self.bake_jobs.submit(set_index, Priority::VISIBLE, |_| {
                    Err(texturecraft_engine::EngineError::BakeCancelled)
                });
            }""")


_texture_web_bake()

# Extend the web map continuation above. CPU jobs with more than 128x128
# samples can yield between whole rows. Keep native, small and GPU bakes
# on the original iterator, without adding a timer to their inner loops.
def _texture_web_batches():
    root = repo / "crates/bake/src"
    kernel = root / "lib.rs"
    geometry = root / "bake_passes/geometry.rs"
    passes = root / "bake_passes.rs"
    task = repo / "crates/engine/src/bake/bake_task.rs"

    def part(text, left, right):
        if text.count(left) != 1:
            raise ValueError("Review the texture bake block at " + left[:60])
        start = text.index(left)
        return text[start:text.index(right, start + len(left))]

    def change(text, old, new):
        if text.count(old) != 1:
            raise ValueError("Review the texture bake step at " + old[:60])
        return text.replace(old, new)

    # Generate the async kernel from the pinned one. Keep its allocation,
    # rasterization, strip boundaries, padding, repair and output steps.
    # The actual ray casts and pixel reductions still use bake_rows itself.
    prepared = part(kernel.read_text(), "fn bake_prepared(\n",
                    "\n#[allow(clippy::too_many_arguments)]\nfn bake_rows(")
    work = part(prepared, "        let mut bake_strip = || {",
                "\n    }\n\n    if let Some(region) = region {")
    padding = part(work, "            let padding = || {", "\n            let (padding, baked) = rayon::join(")
    rows = part(work, "                if progress.cancel.load(Relaxed) {", "\n            }\n            Ok(())")
    rows = change(rows, "                    batch_index * rows_per_batch,",
                  "                    batch_index * rows_per_batch + chunk_index * rows_per_chunk,")
    if "sample_start_y * sample_width" not in rows or "rows_done += batch.len()" not in rows:
        raise ValueError("Review the texture bake sample addressing")

    # On this path there is one CPU lane. Do the same final-strip padding
    # preparation in sequence and check the row result first, as in join.
    chunked = """        folio_bake_checkpoint(progress, checkpoint).await?;
        let pending_padding = if strip_start + rows < height || (settings.common.dilation == 0 && !settings.common.apply_diffusion) {
            None
        } else {
""" + padding + """
            Some(padding())
        };

        // Retain the strip's UV buffer and the exact global sample seed. No
        // row, pixel, supersampling group or per-pixel sum spans two calls.
        let sample_budget: usize = if context.casts_rays() { 1 << 10 } else { 1 << 14 };
        let rows_per_chunk = (sample_budget / (sample_width * samples_per_axis)).max(1);
        for (batch_index, whole) in output_rows.chunks_mut(rows_per_batch).enumerate() {
            for (chunk_index, batch) in whole.chunks_mut(rows_per_chunk).enumerate() {
                folio_bake_checkpoint(progress, checkpoint).await?;
""" + rows + """
            }
        }
        if let Some(padding) = pending_padding {
            padding_map = Some(padding?);
        }"""

    sliced = change(prepared, work, chunked)
    sliced = change(sliced, "fn bake_prepared(", "async fn folio_bake_prepared(")
    for ty in ("BakeRequest", "map::BakeContext", "bake_passes::BakeWindow"):
        sliced = change(sliced, ty + ",\n", ty + "<'_>,\n")
    sliced = change(sliced, "    tracer_name: String,\n", """    tracer_name: String,
    checkpoint: &mut dyn FnMut() -> std::task::Poll<()>,
""")
    for anchor in (
        "        let mut gbuffer = UvGBuffer::try_new(",
        "    let mut output: BTreeMap<BakedMap, Vec<f32>> = ",
        "    let (bounds_min, bounds_max) = request.mesh.bounds();",
        "        for (map, data) in output.iter_mut() {",
    ):
        indent = anchor[:len(anchor) - len(anchor.lstrip())]
        sliced = change(sliced, anchor, indent + "folio_bake_checkpoint(progress, checkpoint).await?;\n" + anchor)
    check = """
#[cfg(target_arch = "wasm32")]
async fn folio_bake_checkpoint(
    progress: &Progress,
    checkpoint: &mut dyn FnMut() -> std::task::Poll<()>,
) -> Result<(), BakeError> {
    use std::task::Poll;
    std::future::poll_fn(|cx| {
        if progress.cancel.load(Relaxed) {
            return Poll::Ready(Err(BakeError::Cancelled));
        }
        match checkpoint() {
            Poll::Ready(()) => Poll::Ready(Ok(())),
            Poll::Pending => {
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        }
    }).await
}

#[cfg(target_arch = "wasm32")]
"""

    # Both methods below live next to the original iterator. All CPU maps
    # in this set share the same prepared geometry. A map still owns its CPU
    # ray scene, exactly as in the original geometry.bake CPU branch.
    init = part(geometry.read_text(), "        let context = BakeContext::with_frame(",
                "        let bake = |scene:")
    cpu = """    #[cfg(target_arch = "wasm32")]
    pub(super) async fn folio_cpu_map(
        &self,
        request: &BakeRequest<'_>,
        progress: &Progress,
        window: BakeWindow<'_>,
        checkpoint: &mut dyn FnMut() -> std::task::Poll<()>,
    ) -> Result<BakeOutput, BakeError> {
""" + init + """        let cpu = CpuTracer;
        let scene_meshes = meshes();
        let mut scene = cpu.scene(&scene_meshes)?;
        crate::folio_bake_prepared(request, &context, progress, window, scene.as_mut(), cpu.name(), checkpoint).await
    }

"""
    select = """    #[cfg(target_arch = "wasm32")]
    #[doc(hidden)]
    pub async fn folio_cpu_map_in(
        &mut self,
        map: BakedMap,
        progress: &Progress,
        excluded_tiles: &[(u32, u32)],
        region: Option<RegionBake<'_>>,
        checkpoint: &mut dyn FnMut() -> std::task::Poll<()>,
    ) -> Result<BakeOutput, BakeError> {
        let mut settings = self.request.settings.clone();
        settings.maps.select([map]);
        let request = BakeRequest { settings: &settings, ..self.request };
        validate_pass(&request, progress)?;
        let geometry = self.prepare(excluded_tiles)?;
        let window = BakeWindow { excluded_tiles, region, strip_texels: super::STRIP_TEXELS };
        geometry.folio_cpu_map(&request, progress, window, checkpoint).await
    }

"""
    # Alter only the web continuation. Keep its one-map preview boundary,
    # output assembly, retained tiles and error/commit/cancel paths intact.
    web = part(task.read_text(), "    pub async fn folio_run_streaming(",
               "\n    pub fn run(&self, progress: &Progress)")
    prepare = part(web, "        let mut passes = BakePasses::new(self.request());", "        let mut first = true;")
    if prepare.count("passes.maps_in(") != 1 or prepare.count("outputs.enumerate()") != 1:
        raise ValueError("Apply the per-map web continuation before the row scheduler")
    web_sliced = change(web, prepare, """        let (width, height) = self.settings.common.output_size();
        let aa = self.settings.common.antialiasing.samples_per_axis();
        let samples = [width, height, self.tiles.0, self.tiles.1, aa, aa]
            .into_iter().fold(1u64, |n, side| n.saturating_mul(u64::from(side)));
        let mut passes = BakePasses::new(self.request());
        let mut cpu = (self.tracer.is_none() && !maps.is_empty() && samples > 128 * 128)
            .then(|| BakePasses::new(self.request()));
        let mut outputs = if cpu.is_none() {
            Some(passes.maps_in(progress, &self.excluded_tiles, self.region(), self.tracer.as_deref())
                .map_err(bake_error)?.enumerate())
        } else {
            None
        };
        let mut scheduled = maps.iter().copied().enumerate();
""")
    next_map = "            let Some((index, (map, output))) = outputs.next() else { break };"
    web_sliced = change(web_sliced, next_map, """            let (index, map, output) = if let Some(cpu) = cpu.as_mut() {
                let Some((index, map)) = scheduled.next() else { break };
                // Charge only active work. Reset time after egui resumes this
                // exact checkpoint, not before waiting for the next frame.
                let mut start = web_time::Instant::now();
                let mut paused = false;
                let mut checks = 0u32;
                let mut checkpoint = || {
                    if paused {
                        start = web_time::Instant::now();
                        paused = false;
                        checks = 0;
                    } else {
                        checks += 1;
                        // The count also bounds work when a web clock is coarse.
                        if checks >= 32 || start.elapsed() >= std::time::Duration::from_millis(6) {
                            paused = true;
                            return std::task::Poll::Pending;
                        }
                    }
                    std::task::Poll::Ready(())
                };
                let result = cpu.folio_cpu_map_in(map, progress, &self.excluded_tiles, self.region(), &mut checkpoint).await;
                (index, map, result)
            } else {
                let Some((index, (map, result))) = outputs.as_mut().and_then(|it| it.next()) else { break };
                (index, map, result)
            };""")

    geom_anchor = "    pub(super) fn bake<'work>("
    pass_anchor = "    pub(super) fn run(\n"
    replace(kernel, prepared, prepared + check + sliced)
    replace(geometry, geom_anchor, cpu + geom_anchor)
    replace(passes, pass_anchor, select + pass_anchor)
    replace(task, web, web_sliced)


_texture_web_batches()

# The hidden File menu still has user-configurable key and pointer bindings.
# Route project operations through the active Folio frame. A requested copy
# proves neither that the user chose a path nor that the write succeeded.
def _texture_web_project_files():
    files = ui / "web_files.rs"
    menus = ui / "menus.rs"
    windows = ui / "windows.rs"

    # Preserve native semantics. On the web the host chooses between another
    # tab and an import; never ask to discard edits before the user picks a file.
    replace(menus, """    if (id == "file.close" || (cfg!(target_arch = "wasm32") && id == "file.open"))
        && crate::windows::ask_to_save(app, crate::state::Unsaved::Command(id.into()))""",
            """    #[cfg(not(target_arch = "wasm32"))]
    if id == "file.close" && crate::windows::ask_to_save(app, crate::state::Unsaved::Command(id.into()))""")
    replace(windows, '        "file.open" => crate::web_files::open(app),',
            """        "file.open" => crate::web_files::open(app),
        "file.close" => crate::web_files::folio_file(app, "close"),""")
    replace(windows, '        "file.save" | "file.saveAs" | "file.saveCopy" => crate::web_files::save_project(app),',
            """        "file.save" => crate::web_files::save_project(app),
        "file.saveAs" | "file.saveCopy" => crate::web_files::folio_file(app, "save-as"),""")

    # Keep the mesh picker for New Project, sample chooser, resource import,
    # environment picker and smart-material import bound to their own targets.
    replace(files, """        app.ask_contents(PickRequest::open("project").filter(tr("Projects and meshes"), OPEN_EXTS), Bound::App, load_all);""",
            """        super::folio_file(app, "pick");""")
    replace(files, """    /// File › Save: download the project as `<name>.tcraft`.
    pub fn save_project(app: &mut TextureCraftApp) {
        let name = project_file_name(app);

        match app.session.to_project_bytes().map_err(|e| e.to_string()).and_then(|bytes| download(&name, &bytes)) {
            Ok(()) => {
                app.session.modified = false;
                app.session.log.info("Project", format!("Saved {name}"));
                app.toast(trf("Downloaded {name}", &[("name", &name)]), false);
            }
            Err(e) => app.toast(trf("Couldn't save {name}: {error}", &[("name", &name), ("error", &e)]), true),
        }
    }""", """    /// Request a copy through the same host as the Save button.
    pub fn save_project(app: &mut TextureCraftApp) {
        super::folio_file(app, "save-project");
    }""")

    # If an in-editor replacement prompt asks for Save, keep the document and
    # its undo history open even when the host cancels or refuses the copy.
    replace(windows, """    // The download is the save: it clears `modified` at once
    #[cfg(target_arch = "wasm32")]
    {
        file_action(app, ctx, "file.save");
        let saved = !app.session.modified;
        if let Some(dialog) = app.framework_dialogs.get_mut::<HostedUnsavedChangesDialog>() {
            if saved {
                dialog.answer_ok(Ok(()));
            } else {
                dialog.withdraw_ok();
            }
        }
    }""", """    #[cfg(target_arch = "wasm32")]
    {
        // A detached save request must not also approve the pending replacement.
        cancel_prompt(app, &pending);
        ctx.request_repaint();
        file_action(app, ctx, "file.save");
    }""")

    # A failed in-editor sample/import must not clear the project's dirty
    # marker. Web loads here are synchronous; switch_to installs a new ID.
    marker = "            // Going ahead anyway: the changes are let go"
    replace(windows, marker, """            #[cfg(target_arch = "wasm32")]
            if matches!(&pending, Unsaved::Load(..)) {
                let previous = app.session.project_id;
                let modified = std::mem::take(&mut app.session.modified);
                finish_prompt(app, ctx, pending, false);
                if app.session.project_id == previous && modified {
                    app.session.modified = true;
                }
                return;
            }

""" + marker)

    # A host read can finish after the user has started a bake. Images and
    # materials are additive and do not enter this replacement branch.
    marker = "    if app.session.modified || app.session.stroke_active() || app.paint_release.pending() {"
    replace(files, marker, """    #[cfg(target_arch = "wasm32")]
    if app.bake.is_some() {
        return Err(if crate::folio_english() {
            "Finish or cancel baking before replacing the model."
        } else {
            "베이크가 끝나거나 취소한 뒤 모델을 교체하세요."
        }.into());
    }
""" + marker)

    # Re-check on submission even if the export dialog opened before baking.
    for signature in (
        "    pub fn export_mesh(app: &mut TextureCraftApp, ext: &str) {",
        "    pub fn export_textures(app: &mut TextureCraftApp, jobs: &[(usize, Value)]) {",
    ):
        replace(files, signature, signature + "\n        if super::folio_bake_busy(app) { return; }")

    module = '#[cfg(target_arch = "wasm32")]\nmod web {'
    replace(files, module, """#[cfg(target_arch = "wasm32")]
fn folio_bake_busy(app: &mut TextureCraftApp) -> bool {
    if app.bake.is_none() {
        return false;
    }
    app.toast(if crate::folio_english() {
        "Finish or cancel baking before saving, exporting or closing."
    } else {
        "베이크를 완료하거나 취소한 뒤에 저장, 내보내기, 닫기를 할 수 있습니다."
    }, false);
    true
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn folio_file(app: &mut TextureCraftApp, action: &str) {
    use wasm_bindgen::{JsCast as _, JsValue};

    if action != "pick" && folio_bake_busy(app) {
        return;
    }
    // No path, bytes or command parameters leave this frame. The host
    // accepts just the four fixed actions, only while this editor is active.
    let accepted = web_sys::window().and_then(|window| {
        let key = JsValue::from_str("folioTextureFile");
        let callback = js_sys::Reflect::get(window.as_ref(), &key).ok()?;
        callback.dyn_ref::<js_sys::Function>()?
            .call1(window.as_ref(), &JsValue::from_str(action)).ok()?.as_bool()
    });
    if accepted != Some(true) {
        app.toast(if crate::folio_english() {
            "Return to the project tab and try the File menu."
        } else {
            "프로젝트 탭으로 돌아가 파일 메뉴에서 다시 시도하세요."
        }, true);
    }
}

""" + module)


_texture_web_project_files()

# A background rebake can start after the final input check. Publish the
# transition, never map progress or file contents. The frame schedules a
# deferred state read; a synchronous officerCall would reborrow the live app.
def _texture_web_bake_signal():
    replace(ui / "web_files.rs", """    pub fn sync_unsaved(app: &TextureCraftApp) {
        UNSAVED.store(app.session.modified, std::sync::atomic::Ordering::Relaxed);
    }""", """    pub fn sync_unsaved(app: &TextureCraftApp) {
        use std::sync::atomic::{AtomicBool, Ordering::Relaxed};

        // The wasm editor owns one session per isolated frame.
        static BAKING: AtomicBool = AtomicBool::new(false);
        let modified = app.session.modified;
        let baking = app.bake.is_some();
        if UNSAVED.load(Relaxed) == modified && BAKING.load(Relaxed) == baking {
            return;
        }
        UNSAVED.store(modified, Relaxed);
        BAKING.store(baking, Relaxed);

        let Some(window) = web_sys::window() else { return };
        let key = wasm_bindgen::JsValue::from_str("folioTextureChanged");
        if let Ok(callback) = js_sys::Reflect::get(window.as_ref(), &key)
            && let Some(notify) = callback.dyn_ref::<js_sys::Function>()
        {
            let _ = notify.call0(window.as_ref());
        }
    }""")


_texture_web_bake_signal()

# A command can arrive from the palette, the recorder or a remapped key.
# Respect unsaved work at the control boundary, not only in the menu. Keep
# the synchronous bake's target, transaction and return value for automation.
def _texture_web_control():
    handle = "pub fn handle(app: &mut TextureCraftApp, ctx: &egui::Context, method: &str, params: &Value) -> Value {"
    replace(ui / "control.rs", handle, handle + """
    #[cfg(target_arch = "wasm32")]
    {
        let id = params.get("id").and_then(Value::as_str).unwrap_or_default();
        let replacing = (method == "command.run" && REPLACING_IDS.contains(&id))
            || (method == "ui.menu.invoke" && id == "project.new");
        let painting = app.session.stroke_active() || app.paint_release.pending();
        if replacing && app.session.project_open
            && (app.bake.is_some() || app.session.modified || painting || crate::bake_running::exit_pending(app))
        {
            return err(if crate::folio_english() {
                "Use the File menu or open the model in a new tab."
            } else {
                "파일 메뉴를 사용하거나 새 탭에서 모델을 여세요."
            });
        }
        let direct = matches!(method, "command.run" | "ui.menu.invoke") && id == "bake.run";
        if direct && (app.bake.is_some() || crate::bake_running::exit_pending(app)) {
            return err(if crate::folio_english() {
                "Finish or cancel the current bake first."
            } else {
                "진행 중인 베이크가 끝나거나 취소한 뒤 다시 시도하세요."
            });
        }
        if (direct || method == "ui.bake.start") && painting {
            return err(if crate::folio_english() {
                "Finish the brush stroke before baking."
            } else {
                "브러시로 그리기를 마친 뒤 베이크를 시작하세요."
            });
        }
    }
""")


_texture_web_control()

# The web frame has already fetched Folio Sans for egui. Use the same
# allocation for text stamps and decals without replacing the default face.
def _folio_texture_text():
    commands = repo / "crates/engine/src/text_cmds.rs"
    paint = repo / "crates/paint/src/text.rs"
    slot = "static FOLIO_FACE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();"
    replace(ui / "fonts.rs", slot, "use texturecraft_engine::text_cmds::FOLIO_FACE;")
    # The WebView supplies the typeface before mounting the canvas. A native
    # window has no such callback, including when its system locale is Korean.
    from korean import font_bytes
    anchor = "    if let Some(face) = FOLIO_FACE.get() {"
    replace(ui / "fonts.rs", anchor, '    #[cfg(not(target_arch = "wasm32"))]\n'
            '    FOLIO_FACE.get_or_init(|| ' + font_bytes + '.to_vec());\n' + anchor)
    replace(commands, "use texturecraft_paint::text::{", """pub use texturecraft_paint::text::FOLIO_FACE;
use texturecraft_paint::text::{""")
    replace(commands, '"builtIn": built_in().map(|(name, _)| name),', '''"builtIn": built_in().into_iter().map(|(name, _)| name)
            .chain(FOLIO_FACE.get().map(|_| "Folio Sans")).collect::<Vec<_>>(),''')
    replace(commands, "    let built_in = built_in();", '''    if family.is_some_and(|f| is(f, "Folio Sans"))
        && let Some(bytes) = FOLIO_FACE.get()
    {
        return Ok((std::borrow::Cow::Borrowed(bytes.as_slice()), 0));
    }
    let built_in = built_in();''')

    # The original shaper gets a whole line unless a Hangul glyph is absent.
    # Store positions in primary em units, but draw each outline at its own scale.
    replace(paint, "type Placed = (u32, f32, f32);",
            "type Placed = (u32, f32, f32, bool);\n\npub " + slot)
    replace(paint, '''    let mut lines: Vec<(f32, Vec<Placed>)> = Vec::new();
    for t in text.lines() {
        let mut buffer = UnicodeBuffer::new();
        buffer.push_str(t);
        buffer.guess_segment_properties();
        let shaped = shaper.shape(buffer, ShapeOptions::new());
        let mut x = 0.0;
        let mut glyphs = Vec::new();
        for (info, pos) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            glyphs.push((info.glyph_id, x + pos.x_offset as f32, pos.y_offset as f32));
            x += pos.x_advance as f32;
        }''', '''    let korean = |c: char| matches!(c as u32, 0x1100..=0x11FF | 0x3130..=0x318F |
        0xA960..=0xA97F | 0xAC00..=0xD7A3 | 0xD7B0..=0xD7FF | 0xFFA0..=0xFFDC);
    let primary = font.charmap();
    let missing = |c: char| korean(c) && primary.map(c).is_none_or(|id| id.to_u32() == 0);
    let alt = FOLIO_FACE.get().filter(|_| text.chars().any(missing))
        .and_then(|bytes| FontRef::from_index(bytes.as_slice(), 0).ok());
    let alt_map = alt.as_ref().map(|f| f.charmap());
    let use_alt = |c: char| missing(c) && alt_map.as_ref()
        .and_then(|map| map.map(c)).is_some_and(|id| id.to_u32() != 0);
    let alt_em = alt.as_ref().map_or(upem, |f|
        f32::from(f.metrics(Size::unscaled(), LocationRef::default()).units_per_em.max(1)));
    let alt_data = alt.as_ref().map(|f| ShaperData::new(f));
    let alt_shaper = alt.as_ref().zip(alt_data.as_ref()).map(|(f, d)| d.shaper(f).build());
    let mut lines: Vec<(f32, Vec<Placed>)> = Vec::new();
    for t in text.lines() {
        let mut x = 0.0;
        let mut glyphs = Vec::new();
        let mut chars = t.char_indices().peekable();
        while let Some((start, c)) = chars.next() {
            let fallback = use_alt(c);
            while chars.peek().is_some_and(|&(_, ch)| use_alt(ch) == fallback) {
                chars.next();
            }
            let end = chars.peek().map_or(t.len(), |&(i, _)| i);
            let mut buffer = UnicodeBuffer::new();
            buffer.push_str(&t[start..end]);
            buffer.guess_segment_properties();
            let face = if fallback { alt_shaper.as_ref().unwrap_or(&shaper) } else { &shaper };
            let shaped = face.shape(buffer, ShapeOptions::new());
            let ratio = if fallback { upem / alt_em } else { 1.0 };
            for (info, pos) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
                glyphs.push((info.glyph_id, x + pos.x_offset as f32 * ratio, pos.y_offset as f32 * ratio, fallback));
                x += pos.x_advance as f32 * ratio;
            }
        }''')
    replace(paint, '    let outlines = font.outline_glyphs();', '''    let outlines = font.outline_glyphs();
    let alt_outlines = alt.as_ref().map(|f| f.outline_glyphs());
    let base_scale = px / upem;''')
    replace(paint, '''        for (id, x, y) in glyphs {
            let Some(glyph) = outlines.get(skrifa::GlyphId::new(id)) else { continue };
            pen.origin = ((left + x) * pen.scale, (line * row as f32 - y) * pen.scale);''',
            '''        for (id, x, y, fallback) in glyphs {
            let face = if fallback { alt_outlines.as_ref().unwrap_or(&outlines) } else { &outlines };
            let Some(glyph) = face.get(skrifa::GlyphId::new(id)) else { continue };
            pen.scale = if fallback { px / alt_em } else { base_scale };
            pen.origin = ((left + x) * base_scale, (line * row as f32 - y) * base_scale);''')


_folio_texture_text()

# Only blocked file requests during a
# bake use this status message. A regular toast registers a TAB_LAYER, so
# OpenFilter::Keys would keep poll_bake from reading Escape for three seconds.
def _texture_busy_status():
    app = ui / "lib.rs"
    anchor = "    pub bake: Option<BakeJob>,"
    replace(app, anchor, anchor + """
    #[cfg(target_arch = "wasm32")]
    folio_bake_notice_until: f64,""")
    anchor = "            folio_bake: None,"
    replace(app, anchor, anchor + """
            #[cfg(target_arch = "wasm32")]
            folio_bake_notice_until: 0.0,""")
    anchor = "            web_files::sync_unsaved(self);"
    replace(app, anchor, """            if self.bake.is_none() {
                self.folio_bake_notice_until = 0.0;
            }
""" + anchor)
    replace(ui / "web_files.rs", """    app.toast(if crate::folio_english() {
        "Finish or cancel baking before saving, exporting or closing."
    } else {
        "베이크를 완료하거나 취소한 뒤에 저장, 내보내기, 닫기를 할 수 있습니다."
    }, false);""", """    app.folio_bake_notice_until = app.last_time + 3.0;""")
    anchor = '            cancel_bake |= StatusProgress::new(tr("Baking"), Some(progress)).cancel(tr("Cancel")).show(ui).cancelled;'
    replace(ui / "toolbar.rs", anchor, anchor + """
            #[cfg(target_arch = "wasm32")]
            if app.last_time < app.folio_bake_notice_until {
                let message = if crate::folio_english() {
                    "Finish or cancel baking before saving, exporting or closing."
                } else {
                    "베이크를 완료하거나 취소한 뒤에 저장, 내보내기, 닫기를 할 수 있습니다."
                };
                StatusMessage::new(message.to_owned()).automation_key("status.bake.busy").show(ui);
            }""")

_texture_busy_status()


# Mesa's llvmpipe WebGL2 backend can stall on the first HDR mesh draw at
# 4x MSAA. In Linux web views, keep the temporal accumulation and full
# resolution, but write WebGL scenes straight to the resolved attachment.
# Native backends and WebGPU still use the upstream multisample count.
def _texture_linux_surface():
    renderer = repo / "crates/render/src/renderer.rs"
    replace(renderer, "    msaa: wgpu::TextureView,", "    msaa: Option<wgpu::TextureView>,")
    replace(renderer, "    hdr_format: wgpu::TextureFormat,",
            "    hdr_format: wgpu::TextureFormat,\n    scene_samples: u32,")
    replace(renderer, "fn hdr_renderable(device: &wgpu::Device) -> bool {",
            "fn hdr_renderable(device: &wgpu::Device, samples: u32) -> bool {")
    replace(renderer, '"tc_probe", [1, 1], HDR_FORMAT, MSAA,', '"tc_probe", [1, 1], HDR_FORMAT, samples,')
    constructor = """    pub(crate) fn new_with_compiles(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        target_format: wgpu::TextureFormat,
        compiles: Arc<crate::PipelineCompiles>,
    ) -> Renderer {"""
    replace(renderer, constructor, constructor + """
        Self::with_scene_samples(device, queue, target_format, compiles, MSAA)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn new_for_web(
        device: &wgpu::Device, queue: &wgpu::Queue, target_format: wgpu::TextureFormat,
        linux_desktop: bool,
    ) -> Renderer {
        if !linux_desktop || device.adapter_info().backend != wgpu::Backend::Gl {
            return Self::new(device, queue, target_format);
        }
        let compiles = Arc::new(crate::PipelineCompiles::default());
        compiles.accepts_device(device);
        Self::with_scene_samples(device, queue, target_format, compiles, 1)
    }

    fn with_scene_samples(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        target_format: wgpu::TextureFormat,
        compiles: Arc<crate::PipelineCompiles>,
        scene_samples: u32,
    ) -> Renderer {""")
    source = renderer.read_text()
    first = source.index("        let hdr_format = if hdr_renderable(device)")
    end = source.index("            hdr_format,", first) + len("            hdr_format,")
    original = source[first:end]
    if original.count("MSAA,") != 12:
        raise ValueError("Check the texture scene pipeline sample counts")
    replace(renderer, original, original.replace("hdr_renderable(device)", "hdr_renderable(device, scene_samples)")
            .replace("MSAA,", "scene_samples,") + "\n            scene_samples,")
    replace(renderer, """            msaa: target_view(device, "tc_msaa", size, self.hdr_format, MSAA),
            depth: target_view(device, "tc_depth", size, DEPTH_FORMAT, MSAA),""",
            """            msaa: (self.scene_samples > 1).then(|| target_view(device, "tc_msaa", size, self.hdr_format, self.scene_samples)),
            depth: target_view(device, "tc_depth", size, DEPTH_FORMAT, self.scene_samples),""")
    replace(renderer, """                view: &targets.msaa,
                resolve_target: Some(resolve),
                depth_slice: None,
                ops: wgpu::Operations { load: CLEAR, store: wgpu::StoreOp::Discard },""",
            """                view: targets.msaa.as_ref().unwrap_or(resolve),
                resolve_target: targets.msaa.as_ref().map(|_| resolve),
                depth_slice: None,
                ops: wgpu::Operations {
                    load: CLEAR,
                    store: if targets.msaa.is_some() { wgpu::StoreOp::Discard } else { wgpu::StoreOp::Store },
                },""")
    # A synchronous WebGL blend can stall WebKit for a second on every
    # refinement, even while a menu is opening. Let a slow scene keep the
    # average it already rendered. A new camera or material retries the full
    # budget. Never limit the texture resolution or the bake itself.
    replace(renderer, "    set_heights: Vec<ViewportHeight>,\n    samples: u32,",
            "    set_heights: Vec<ViewportHeight>,\n    samples: u32,\n    slow_refinement: bool,")
    replace(renderer, "            samples: 0,",
            "            samples: 0,\n            slow_refinement: false,")
    replace(renderer, "        v.samples = sample;", """        v.samples = sample;
        if sample == 0 {
            v.slow_refinement = false;
        }""")
    replace(renderer, "&& v.samples + 1 < TAA_SAMPLES)",
            "&& !v.slow_refinement && v.samples + 1 < TAA_SAMPLES)")
    replace(renderer, "&& taa && samples + 1 < TAA_SAMPLES).then_some(samples + 1)",
            "&& taa && self.accumulating(frame.view_id)).then_some(samples + 1)")
    anchor = "    /// Whether view `id` is still accumulating anti-aliasing samples: the shell should draw it"
    replace(renderer, anchor, """    /// Bound repeated idle work on the Linux WebGL2 path. A long initial
    /// scene upload is not a measure of the cost of a refinement.
    #[cfg(target_arch = "wasm32")]
    pub fn note_web_draw(&mut self, id: u64, draw: ViewDraw, elapsed_ms: f64) {
        if self.scene_samples == 1 && matches!(draw, ViewDraw::Accumulating) && elapsed_ms > 50.0
            && let Some(view) = self.views.get_mut(&id)
        {
            view.slow_refinement = true;
        }
    }

""" + anchor)
    draw = "        let draw = gpu.renderer.submit_view_with_heights(device, queue, &self.frame, &self.set_heights);"
    replace(ui / "gpu.rs", draw, """        #[cfg(target_arch = "wasm32")]
        let started = crate::now_ms();
""" + draw)
    replace(ui / "gpu.rs", "        let _ = draw;",
            "        gpu.renderer.note_web_draw(self.frame.view_id, draw, crate::now_ms() - started);")
    replace(ui / "gpu.rs", "    let mut renderer = Renderer::new(&rs.device, &rs.queue, rs.target_format);",
            """    let mut renderer = {
        let linux = web_sys::window().is_some_and(|window| {
            let navigator = window.navigator();
            let ua = navigator.user_agent().unwrap_or_default();
            !ua.contains("Android") && (ua.contains("Linux") || navigator.platform().unwrap_or_default().starts_with("Linux"))
        });
        Renderer::new_for_web(&rs.device, &rs.queue, rs.target_format, linux)
    };""")
    # Folio has no upstream loading overlay. Report the actual asynchronous
    # start result, including device failures before the first frame.
    web = repo / "apps/texturecraft-web/src/web.rs"
    marker = "        if let Some(el) = document.get_element_by_id(LOADING_ID) {"
    replace(web, marker, """        if let Some(root) = document.document_element() {
            let status = if result.is_ok() { "ready" } else { "failed" };
            let _ = root.set_attribute("data-folio-renderer", status);
        }
""" + marker)


_texture_linux_surface()

