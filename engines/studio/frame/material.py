replace(ui / "commands.rs", "    let mut wanted = craft_menu::from_items(&tops, &rows);",
        '    let mut wanted = craft_menu::from_items(&tops, &rows);\n    wanted.menus.retain(|menu|menu.title!=tr("File"));')
# Keep graph-specific actions immediately available alongside the menus.
section(ui / "material_craft_app.rs", "fn title_bar(ui: &mut egui::Ui,", "/// The installed macOS menu bar",
        """fn title_bar(ui: &mut egui::Ui, app: &MaterialCraftApp) {
    ui.horizontal_centered(|ui| {
        craft_menu::MenuBarUi::new(&app.menu).show(ui);
        if app.ui.prefs.show_toolbar {
            use craft_ui::{bars::{BarItem,BarItems},contract::Show};
            ui.separator();
            BarItems::new(vec![BarItem::new("ui.newGraph"),BarItem::new("ui.export")]).show(ui);
        }
    });
}

""")
replace(ui / "material_craft_app.rs",
        "                .options_bar(show_toolbar, |_: &MaterialCraftApp| Some(0), |ui, cx, app: &mut MaterialCraftApp| toolbar::main_toolbar(app, ui, cx))\n", "")

replace(ui / "material_craft_app.rs", '!system_frame || in_window,',
        'crate::folio_menus(ui.ctx()),')
replace(ui / "material_craft_app.rs", 'title_bar(ui, system_frame, in_window.then_some(&app.menu));', 'title_bar(ui, app);')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

from frame.labels import catalog, translate_at
material_labels = catalog("material")
material_labels["MaterialCraft Material (*.mcmat)"] = "재질 파일 (*.mcmat)"
translate_at(replace, ui / 'i18n.rs', 'pub fn tr(text: &str) -> &str {', material_labels, 'text')
# Both the frame captions and the shared overrides from extend.py are Korean.
replace(ui / 'i18n.rs', 'pub fn tr(text: &str) -> &str {',
        '''pub fn tr(text: &str) -> &str {
    if current().code!="ko" { return I18N.t(lang(),text); }''')
# The package dialog uses tr() directly, while the platform pickers keep
# their match patterns and extension arrays separate from the visible names.
translate_at(replace, ui / 'i18n.rs', 'pub fn tr(text: &str) -> &str {', {
    "MaterialCraft Project (*.mcraft)": "Material project (*.mcraft)",
    "MaterialCraft Material (*.mcmat)": "Material file (*.mcmat)",
    "Show nodes not in MaterialCraft yet": "Show unsupported nodes",
    "Not in MaterialCraft yet": "Not supported yet",
    "Pick an image file (a mesh map baked in TextureCraft)": "Choose a baked mesh map image",
    "Built-in stroke font (MaterialCraft only)": "Built-in stroke font (material editor only)",
    "No plugins are installed. MaterialCraft does not load plugins yet.": "Loading plugins is not supported yet.",
    "placeholder node(s) stand in for nodes MaterialCraft doesn't have yet (see the warnings above)":
        "placeholder nodes represent unsupported nodes. See the warnings above.",
    "Welcome to MaterialCraft": "Create a material",
}, 'text', 'current().code == "en"')
for title in ("MaterialCraft Project (*.mcraft)", "MaterialCraft Material (*.mcmat)"):
    replace(ui / "windows.rs", f'("{title}", &[', f'(tr("{title}"), &[')

# A browser cannot write to another editor's local library. Keep export to
# .mcmat and the engine command ID intact, and omit the unsupported UI entries.
replace(ui / "menus.rs", '    it("File", "Send to TextureCraft", "file.sendToTextureCraft", None),',
        '''    #[cfg(not(target_arch = "wasm32"))]
    it("File", "Send to TextureCraft", "file.sendToTextureCraft", None),''')
replace(ui / "explorer/context_menu.rs", "menus::EXPLORER_SHOW_IN_FOLDER | menus::EXPLORER_OPEN_DEPENDENCIES)",
        'menus::EXPLORER_SHOW_IN_FOLDER | menus::EXPLORER_OPEN_DEPENDENCIES | "file.sendToTextureCraft")')
replace(ui / "explorer.rs", "        for command in EXPORT_COMMANDS {",
        '''        for command in EXPORT_COMMANDS {
            if cfg!(target_arch = "wasm32") && command == "file.sendToTextureCraft" { continue; }''')
replace(ui / 'view3d.rs', '.map_or(id.as_str(), |(_, label)| label).to_string()',
        '.map_or(id.as_str(), |(_, label)| tr(label)).to_string()')
# Graph.name is a stable SBS identifier. Give a brand new graph a localized
# display label instead. Never rename graphs or packages read from disk.
engine = repo / 'crates/engine/src'
with (engine / "lib.rs").open("a") as out:
    out.write("""
#[doc(hidden)]
pub static FOLIO_KOREAN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn folio_korean() -> bool { FOLIO_KOREAN.load(std::sync::atomic::Ordering::Relaxed) }
fn folio_untitled() -> &'static str { if folio_korean() { "제목 없는 패키지" } else { "Untitled package" } }
""")
replace(engine / 'startup.rs', 'core::Package::new("Untitled package")', 'core::Package::new(crate::folio_untitled())')
replace(engine / 'startup.rs', 'pkg.graphs.push(core::Graph::new("New_graph"));',
        '''let mut graph=core::Graph::new("New_graph");
    if crate::folio_korean() { graph.attributes.label="새 그래프".into(); }
    pkg.graphs.push(graph);''')
replace(engine / 'file_cmds.rs', 'Package::new("Untitled package")', 'Package::new(crate::folio_untitled())')
replace(engine / 'file_cmds.rs', 'unwrap_or("Untitled package")', 'unwrap_or(crate::folio_untitled())')
replace(engine / 'file_cmds.rs', 'pkg.graphs.push(template("pbr", "New_graph", materialcraft_core::DEFAULT_PARENT_SIZE.ilog2())?);',
        '''let mut graph=template("pbr", "New_graph", materialcraft_core::DEFAULT_PARENT_SIZE.ilog2())?;
    if crate::folio_korean() { graph.attributes.label="새 그래프".into(); }
    pkg.graphs.push(graph);''')

# Each package remembers its selected graph. Use that graph for untitled
# document tabs and export names, even while another package has focus.
replace(engine / 'package_commands.rs', '    pub fn open_packages(&self)',
        '''    pub fn folio_graph_index(&self, id: u64) -> usize {
        if id == self.document_id { self.graph }
        else { self.documents.get(&id).map_or(0, |document| document.graph) }
    }

    pub fn open_packages(&self)''')

# The tree's rename editor and drag payload must still read graph.name.
tree = ui / "explorer/explorer_tree.rs"
replace(tree, "    name: String,\n    icon:", "    name: String,\n    starter: bool,\n    icon:")
for column in ['icon: "package",','icon: "folder",','name: resource.name.clone(),','name: crate::graph::node_label(node),']:
    replace(tree, column, 'starter: false, ' + column)
replace(tree, 'name: graph.name.clone(),',
        'name: graph.name.clone(), starter: graph.name=="New_graph" && graph.attributes.label=="새 그래프",')
replace(tree, 'ListRow::new(row.name.clone())', 'ListRow::new(if row.starter {"새 그래프".to_owned()} else {row.name.clone()})')
# Localize semantic output names in the graph/preview, retaining all user
# labels and the literal export identifiers in the property inspector.
replace(ui / 'graph/node_style.rs', '    let label = match n.def.as_str() {',
        '''    if n.def=="output" {
        let id=materialcraft_engine::eval::identifier(n);
        if let Some(channel)=materialcraft_engine::core::ComponentUsage::ALL.iter().find(|c| c.id.eq_ignore_ascii_case(&id)) {
            return tr(channel.label).to_owned();
        }
    }
    let label = match n.def.as_str() {''')
replace(ui / 'property/graph.rs', 'materialcraft_engine::core::ComponentUsage::from_index(usage).label,',
        'tr(materialcraft_engine::core::ComponentUsage::from_index(usage).label),')
for kind in ['ListRow','Tile']:
    replace(ui / 'library.rs', kind+'::new(entry.label.clone())', kind+'::new(tr(&entry.label).to_owned())')
replace(ui / 'library.rs', 'entry.label, tr(&entry.category)', 'tr(&entry.label), tr(&entry.category)')

# A library label (Add, Light, Output...) can mean something different from
# an application menu. Keep this dictionary scoped to node display text.
from frame.labels import expression
nodes = catalog("material-library")
nodes.update({"Light": "빛", "Step": "단계", "Subtraction smooth": "부드러운 차집합"})
with (ui / "i18n.rs").open("a") as file:
    file.write("\npub(crate) fn folio_node(s: &str) -> &str {\n" +
               expression(nodes, 's', 'tr(s)') + "\n}\n")

library = ui / "library.rs"
replace(library, 'return translations.t(language, &entry.label).to_lowercase().contains(&query)',
        'return crate::i18n::folio_node(&entry.label).to_lowercase().contains(&query) || entry.label.to_lowercase().contains(&query)')
replace(library, 'entry.label.as_str()', 'crate::i18n::folio_node(&entry.label)')
replace(library, 'name: entry.label.clone()', 'name: crate::i18n::folio_node(&entry.label).to_owned()')
assert library.read_text().count("tr(&entry.label)") == 3
library.write_text(library.read_text().replace("tr(&entry.label)", "crate::i18n::folio_node(&entry.label)"))
replace(library, 'tr(&entry.category));', '''entry.category.split('/').map(tr).collect::<Vec<_>>().join(" › "));''')
replace(library, r'tip.push_str(&format!("\n\n{}", entry.description));',
        r'''if crate::i18n::current().code != "ko" {
            tip.push_str(&format!("\n\n{}", tr(&entry.description)));
        } else {
        let desc = &entry.description;
        let other = || crate::i18n::folio_node(desc).to_owned();
        // The engine generates a few regular descriptions. Localize their
        // headings but retain the real input and output identifiers.
        let text = if let Some((_,rest)) = desc.split_once(": processing graph. Inputs: ") {
            format!("처리 그래프\n입력 · {rest}")
        } else if let Some((_,rest)) = desc.split_once(": reusable value function. Inputs: ") {
            format!("공용 함수\n입력 · {rest}")
        } else if desc.starts_with("Evaluates ") {
            desc.split_once(". Result type: ").map(|(_,rest)| format!("반환 형식 · {rest}")).unwrap_or_else(other)
        } else {other()};
        let text = text.replace(". Outputs: ", "\n출력 · ").replace(". Inputs: ", "\n입력 · ")
            .replace("declared function result.", "함수 결과").replace("· none.", "· 없음").replace("· none\n","· 없음\n");
        tip.push_str(&format!("\n\n{text}"));
        }''')

style = ui / "graph/node_style.rs"
replace(style,'return tr(definition.label).into();','return crate::i18n::folio_node(definition.label).into();')
replace(style,'return if instance.label.is_empty() { instance.graph.clone() } else { instance.label.clone() };',
        '''if instance.label.is_empty() {return instance.graph.clone();}
        return if instance.package.starts_with("sbs://") {crate::i18n::folio_node(&instance.label).into()}
               else {instance.label.clone()};''')
replace(ui / 'graph/node_kind.rs', 'crate::i18n::tr(definition.description)', 'crate::i18n::folio_node(definition.description)')
control = ui / 'property/parameter_control.rs'
replace(control, 'let label = tr(&descriptor.label).to_owned();',
        '''let label = if node.instance.as_ref().is_none_or(|instance|instance.package.starts_with("sbs://")) {
        crate::i18n::folio_node(&descriptor.label).to_owned()
    } else {descriptor.label.clone()};''')
replace(control, 'tr("Parameter actions"), descriptor.label', 'tr("Parameter actions"), label')
replace(ui / 'property/parameter.rs','Entry::new(index as u32, tr(option))',
        'Entry::new(index as u32, crate::i18n::folio_node(option))')

from frame.host_language import apply_captions
apply_captions(ui, "material")

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/material_craft_app.rs", '        craft_ui::install(ctx, Self::install_spec(frame, system, links))?;',
        '        let spec = Self::install_spec(frame, system, links);\n        #[cfg(target_arch = "wasm32")]\n        let spec = { let mut spec = spec; spec.shell_info.os = craft_host::target::Os::of_egui(ctx.os()); spec };\n        craft_ui::install(ctx, spec)?;')

# The current app installs appearance::ui_font_stack() on both first paint
# and language changes. Keep the icon face in its original position.
from hashlib import sha256
from pathlib import Path

keys = (Path(__file__).resolve().parents[1] / "dependencies/FolioKeys.ttf").read_bytes()
if sha256(keys).hexdigest() != "0d806a8f5ea4d769c007d0750fad24b0cdf45b4a8c02d345eb007809329a03e7":
    raise ValueError("Check Folio Keys and its OFL before embedding")
(ui / "FolioKeys.ttf").write_bytes(keys)
replace(ui / "appearance.rs", """    stack
}""", """    for family in families.iter().chain(std::iter::once(&FontRef::monospace())) {
        if stack.chain(family).is_empty() {
            continue;
        }
        if let Some(bytes) = crate::OFFICER_FONT.get() {
            stack.insert(family, usize::MAX, "Folio Sans", egui::FontData::from_static(bytes));
        }
        stack.insert(family, usize::MAX, "Folio Keys", egui::FontData::from_static(include_bytes!("FolioKeys.ttf")));
    }
    stack
}""")

# Export displays a human-readable color space. Its serialized value stays stable.
replace(ui / "export/outputs.rs", "Entry::new(Some(space), space.label())",
        "Entry::new(Some(space), tr(space.label()))")

# Shared panels, About, and command icons use Host words instead of the app's
# tr() function. Give both the same Korean labels, leaving document data alone.
from frame.labels import augment_tsv
korean = ui.parent / "locales/ko/materialcraft.tsv"
korean.parent.mkdir(exist_ok=True)
korean.touch()
# A browser download starts Folio's save panel. Only Picked::Saved has
# confirmed the write. Release a held single-package close on handoff,
# without adopting a new path, clearing edits or closing the package.
replace(ui / "native_dialogs.rs", "        Picked::Downloaded(name) => {", """
        #[cfg(target_arch = "wasm32")]
        Picked::Downloaded(_)
            if matches!(&then, Then::DownloadPackage { before_action: true, .. })
                && matches!(crate::unsaved::held(app), Some(crate::unsaved::Guarded::Package { reload: false, .. })) =>
        {
            cancelled(app, then);
        }
        Picked::Downloaded(name) => {""")
# The shared unsaved dialog looks up its template in the host's current
# catalog before substituting the package name, independently of tr().
augment_tsv(korean, {"Save": "저장", **material_labels,
    "Unsaved changes": "저장하지 않은 변경 사항",
    "Do you want to save the changes you made to “{name}” before closing?": "닫기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Do you want to save the changes you made to “{name}” before quitting?": "종료하기 전에 “{name}”의 변경 사항을 저장하시겠습니까?",
    "Revert “{name}” to the last saved version? Your changes will be lost.": "“{name}” 패키지를 마지막으로 저장한 버전으로 되돌리시겠습니까? 저장하지 않은 변경 사항은 사라집니다.",
    "Don't Save": "저장 안 함", "Apply to All": "모두 적용",
})
replace(ui / "i18n.rs", "pub static LANGUAGES: [Language; 2] = [",
        "pub static LANGUAGES: [Language; 3] = [")
replace(ui / "i18n.rs", 'name: "العربية" }];',
        'name: "العربية" }, Language { code: "ko", name: "한국어" }];')
replace(ui / "i18n.rs", "*at == 0 || stack.covers_language",
        '*at == 0 || (language.code == "ko" && crate::OFFICER_FONT.get().is_some()) || stack.covers_language')
replace(ui / "i18n.rs", "I18N.code(I18N.system_lang())",
        'if crate::OFFICER_FONT.get().is_some() { "ko" } else { I18N.code(I18N.system_lang()) }')
# Keep English command keys in the long-lived catalog. Host.with_lang()
# translates them against the current catalog after a language change.

# Match the canvas breadcrumb in both live and pinned inspector titles.
# The editable SBS identifier must keep its exact spelling.
properties = ui / 'property/mod.rs'
replace(properties, 'format!("{} - {}", graph.name, tr("Properties"))',
        'format!("{} - {}", graph.display_name(), tr("Properties"))')
replace(properties, 'map(|graph| graph.name.clone())', 'map(|graph| graph.display_name().to_owned())')
replace(properties, 'map(|g| g.name.clone())', 'map(|g| g.display_name().to_owned())')
replace(ui / 'property/pinned_properties.rs', 'Self::Graph(tab) => tab.target.get(&app.session).ok()?.name.clone(),',
        'Self::Graph(tab) => tab.target.get(&app.session).ok()?.display_name().to_owned(),')

from frame.host_language import install as bind_language
bind_language(repo, "material", replace)
replace(ui / "i18n.rs", 'if crate::OFFICER_FONT.get().is_some() { "ko" } else',
        'if crate::OFFICER_FONT.get().is_some() { crate::folio_locale() } else')
replace(ui / "i18n.rs", 'pub(crate) fn folio_node(s: &str) -> &str {',
        'pub(crate) fn folio_node(s: &str) -> &str {\n    if current().code!="ko" {return tr(s);}')

# Keep a distinct automatic choice. A concrete preference, even one equal
# to the initial host locale, is a user's choice and must survive a switch.
replace(ui / "state/prefs.rs", 'language: crate::i18n::os_language().into(),',
        'language: if cfg!(target_arch="wasm32") { "system" } else { crate::i18n::os_language() }.into(),')
replace(ui / "preference/general_page.rs", 'let languages = crate::i18n::offered().iter().map(',
        '''let automatic = (cfg!(target_arch="wasm32")).then(|| Entry::new("system",
        if crate::i18n::current().code=="ko" { "Folio 언어 따르기" } else { "Follow Folio" }));
    let languages = automatic.into_iter().chain(crate::i18n::offered().iter().map(''')
replace(ui / "preference/general_page.rs", 'Entry::new(language.code, language.name)).collect();',
        'Entry::new(language.code, language.name))).collect();')
replace(ui / "i18n.rs", 'pub fn set_language(code: &str) {',
        '''pub fn set_language(code: &str) {
    let code=if matches!(code,""|"auto"|"system") { os_language() } else { code };''')
replace(ui / "i18n.rs", '*CURRENT.write().unwrap_or_else(PoisonError::into_inner) = lang;',
        '''*CURRENT.write().unwrap_or_else(PoisonError::into_inner) = lang;
    materialcraft_engine::FOLIO_KOREAN.store(I18N.code(lang)=="ko",std::sync::atomic::Ordering::Relaxed);''')
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::current().code != "ko" }')
replace(repo / "apps/materialcraft-web/src/web.rs", 'materialcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,',
        '''materialcraft_engine::FOLIO_KOREAN.store(!folio_en, std::sync::atomic::Ordering::Relaxed);
    materialcraft_ui_egui::FOLIO_ENGLISH.store(folio_en,''')
for name in ["property/mod.rs", "property/node/base_section.rs"]:
    replace(ui / name, 'language: app.ui.prefs.language.clone(),', 'language: crate::i18n::current().code.to_owned(),')
replace(ui / "library.rs", '&app.ui.prefs.language,', 'crate::i18n::current().code,')

# Give the category name the real width of the pane. A list without a label
# column reserves a minimum text width and clips the row at the splitter.
# A fill column lets ListRow elide after measuring the tree indent and icon.
library = ui / "library.rs"
replace(library, '        .id(tree_actions::list_id())',
        '''        .id(tree_actions::list_id())
        .header(false)
        .columns(vec![ColumnSpec::new(NAME_COLUMN, tr("Name"), ColumnWidth::fill(1.0).giving_way())])''')
replace(library, '    let out = list.show_items(ui, &rows, &mut |category, _| {',
        '    let out = list.show_items(ui, &rows, &mut |category, icx| {')
replace(library, 'ListRow::new(name.clone()).icon(IconSpec::svg(tree_icon(app, &row.category)))',
        'ListRow::new(name.clone()).cells(icx.cells()).icon(IconSpec::svg(tree_icon(app, &row.category)))')
# Built-in categories already have a localized name and count in the tooltip.
# User folders have no count. Use the unmodified name for those as well.
replace(library, '''            None => item,
        };
        match row.open {''', '''            None => item.tooltip(name.clone()),
        };
        match row.open {''')

# A WebView has no native render worker. Draw a small, complete picture first,
# then refine it between UI events. Never upload a partially written buffer.
def _folio_material_frames():
    preview = repo / "crates/render/src/preview.rs"
    frame = ui / "view3d/frame.rs"
    state = ui / "view3d/view3d_state.rs"
    # Keep the original ray integrator, absolute pixel coordinates, subpixel
    # pattern and camera. A tile may start or end in the middle of a scanline.
    left = 'pub fn render_cancellable('
    text = preview.read_text()
    start = text.index('    let cam = camera(scene, s);', text.index(left))
    end = text.index('\n}\n', start)
    kernel = text[start:end]
    def edit(before, after):
        nonlocal kernel
        if kernel.count(before) != 1:
            raise ValueError("Review material preview loop at " + before)
        kernel = kernel.replace(before, after)

    edit('    let mut out = vec![0u8; (w * h * 4) as usize];\n', '')
    edit('|(y, row)| {', '|(index, row)| {')
    edit('        for x in 0..w as usize {', '''        let offset = first + index * w as usize;
        for i in 0..row.len() / 4 {
            let x = (offset + i) % w as usize;
            let y = (offset + i) / w as usize;''')
    edit('row.get_mut(x * 4..x * 4 + 4)', 'row.get_mut(i * 4..i * 4 + 4)')
    edit('\n    if cancel.load(Ordering::Relaxed) { None } else { Some(out) }','')
    # Compile the extra entry only for the web and the CPU equivalence test.
    # The normal render() remains an independent reference.
    insert = '/// A display value 0..1 as a byte'
    replace(preview, insert, '''#[cfg(any(target_arch = "wasm32", test))]
pub fn render_tile(scene: &Scene, maps: &Maps, light: &Lighting, s: &Settings,
                   (w, h): (u32, u32), first: usize, out: &mut [u8]) {
    assert!((1..=4096).contains(&w) && (1..=4096).contains(&h));
    assert!(out.len() % 4 == 0 && first.checked_add(out.len() / 4).is_some_and(|n| n <= (w * h) as usize));
    let cancel = AtomicBool::new(false);
''' + kernel + '''
}

#[test]
fn folio_preview_tiles_match_the_original_camera_and_sampling() {
    let scene = Scene::builtin("sphere");
    let maps = Maps::default();
    let light = Lighting::new("studio");
    for samples in [1, 3, 4, 8] {
        let settings = Settings { supersample: samples, ..Settings::default() };
        let original = render(&scene, &maps, &light, &settings, 71, 47);
        let mut tiled = vec![0; original.len()];
        for (index, part) in tiled.chunks_mut(113 * 4).enumerate() {
            render_tile(&scene, &maps, &light, &settings, (71, 47), index * 113, part);
        }
        assert_eq!(original, tiled);
    }
}

''' + insert)
    replace(state, '    pub(super) job: Option<FrameJob>,', '''    pub(super) job: Option<FrameJob>,
    #[cfg(target_arch = "wasm32")]
    pub(super) refinement: Option<super::frame::Refinement>,
    #[cfg(target_arch = "wasm32")]
    pub(super) present_frames: u8,''')
    replace(state, '    pub fn busy(&self) -> bool {', '''    pub fn busy(&self) -> bool {
        #[cfg(target_arch = "wasm32")]
        if self.refinement.is_some() || self.present_frames > 0 { return true; }''')
    replace(state, '        let (_, gathered_samples, _) = self.path_progress?;', '''        #[cfg(target_arch = "wasm32")]
        if let Some(work) = &self.refinement {
            return Some(work.progress());
        }
        let (_, gathered_samples, _) = self.path_progress?;''')
    # Copying an unfinished low-resolution preview can quietly replace the
    # clipboard with fewer pixels than requested. Do not queue delayed copies.
    copy = "    export(app, context, Destination::Clipboard);"
    replace(ui / "view3d/output.rs", copy, '''    #[cfg(target_arch = "wasm32")]
    if app.view3d.refinement.is_some() || matches!(app.view3d.key, Some((_, false))) {
        let message = if crate::i18n::current().code == "ko" {
            "렌더링이 끝나면 원본 크기로 복사할 수 있습니다."
        } else {
            "Wait for rendering to finish, then copy at full size."
        };
        app.toast(message, false);
        return;
    }
''' + copy)
    draw = '    if let Some(pin) = &mut app.view3d.pinned {'
    replace(frame, draw, """    // The final texture still has to reach the browser's front buffer.
    // Keep the preview busy until the swap chain has had distinct frames.
    // Extra layout passes in one frame do not present a new image.
    #[cfg(target_arch = "wasm32")]
    if app.view3d.present_frames > 0 {
        if ctx.current_pass_index() == 0 {
            app.view3d.present_frames -= 1;
        }
        ctx.request_repaint();
    }
""" + draw)
    key = '    let (key, content) = content_key(app, size, full_pixels, relief_shown);'
    replace(frame, key, key + '''
    #[cfg(target_arch = "wasm32")]
    if app.view3d.refinement.as_ref().is_some_and(|work| work.key != key) {
        app.view3d.refinement = None;
    }''')
    moving = '        let pixels = moving_pixels(&app.session.view3d, rect, ctx.pixels_per_point(), scale);'
    replace(frame, moving, moving + '''
        #[cfg(target_arch = "wasm32")]
        let (pixels, rays) = (draft_pixels(pixels), rays.min(1));''')
    section(frame, '/// The browser has no threads: the full-quality frame renders here (the page pauses).',
            '/// Upload a frame and remember what it shows.', r'''#[cfg(target_arch = "wasm32")]
fn draft_pixels((w, h): (u32, u32)) -> (u32, u32) {
    let scale = (120.0 / w.max(h) as f32).min(1.0);
    let side = |n: u32| ((n as f32 * scale).round() as u32).max(View3d::MIN_RENDER_SIDE);
    (side(w), side(h))
}

#[cfg(target_arch = "wasm32")]
pub(super) struct Refinement {
    key: u64,
    frame: Frame,
    light: Arc<Lighting>,
    maps: Maps,
    settings: Settings,
    next: usize,
}

#[cfg(target_arch = "wasm32")]
impl Refinement {
    pub(super) fn progress(&self) -> f32 {
        (4 * self.next) as f32 / self.frame.pixels.len() as f32
    }

    fn advance(&mut self) -> bool {
        let frame = &mut self.frame;
        let total = frame.pixels.len() / 4;
        // Keep each tile short even when the scene is costly. Limit the
        // total to about one frame, including all completed tiles.
        let count = 2048 / self.settings.supersample.clamp(1, 16) as usize;
        let started = crate::now_ms();
        loop {
            let end = (self.next + count).min(total);
            materialcraft_render::preview::render_tile(
                &frame.scene.scene, &self.maps, &self.light, &self.settings,
                (frame.width, frame.height), self.next, &mut frame.pixels[self.next * 4..end * 4],
            );
            self.next = end;
            let elapsed = crate::now_ms() - started;
            if end == total || elapsed >= 17.0 {
                frame.milliseconds += elapsed as f32;
                return end == total;
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
fn start_full(app: &mut MaterialCraftApp, ctx: &egui::Context, rect: Rect, key: u64, size: (u32, u32)) {
    if app.view3d.refinement.is_none() {
        let samples = resting_samples(&app.session.view3d);
        let (width, height) = frame_pixels(&app.session.view3d, rect, ctx.pixels_per_point());
        let Some((scene, light, maps, settings)) = inputs(app, ctx, samples, true) else { return };
        if !app.view3d.key.is_some_and(|(shown, _)| shown == key) {
            let (w, h) = draft_pixels((width, height));
            let mut draft = settings;
            draft.supersample = 1;
            let started = crate::now_ms();
            let pixels = materialcraft_render::render(&scene.scene, &maps, &light, &draft, w, h);
            let shown = FrameScene { scene: scene.scene.clone(), view: scene.view.clone(), label: scene.label.clone() };
            let first = Frame { width: w, height: h, pixels, milliseconds: (crate::now_ms() - started) as f32, scene: shown };
            show_frame(app, ctx, first, key, false, size);
        }
        let frame = Frame { width, height, pixels: vec![0; (width * height * 4) as usize], milliseconds: 0.0, scene };
        app.view3d.refinement = Some(Refinement { key, frame, light, maps, settings, next: 0 });
        ctx.request_repaint();
        return;
    }
    if let Some(mut work) = app.view3d.refinement.take()
        && work.key == key
    {
        if work.advance() {
            show_frame(app, ctx, work.frame, key, true, size);
            app.view3d.present_frames = 4;
        } else {
            app.view3d.refinement = Some(work);
        }
        ctx.request_repaint();
    }
}

''')

_folio_material_frames()
