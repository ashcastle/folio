replace(ui / "header.rs", "let x = brand_and_home(app, ui, &p, start.x, cy);", "let x = start.x;")
replace(ui / "menus/bar.rs", """            for node in effectcraft_engine::menus::menu_bar() {
                let MenuNode::Submenu { label, children } = node else { continue };""",
        """            for node in effectcraft_engine::menus::menu_bar() {
                let MenuNode::Submenu { label, children } = node else { continue };
                if *label=="File"{continue;}""")

replace(ui / "app/frame.rs", 'if self.ui.show_menu_bar {',
        'if crate::folio_menus(ui.ctx()) {')
from runpy import run_path
from pathlib import Path
run_path(str(Path(__file__).with_name("menus.py")), init_globals={"repo":repo, "ui":ui, "adapter":__file__})

# Keep the full workspace dropdown. The row of preset tabs repeated it.
replace(ui / "header.rs", """    let rx = workspace_menu(app, ui, p, rx, cy);
    if !compact {
        workspace_tabs(app, ui, p, rx, left, cy);
    }""",
        """    let _ = left;
    workspace_menu(app, ui, p, rx, cy);""")

from frame.labels import catalog, translate_at
effect_labels = catalog("effect")
effect_labels.update({
    "EffectCraft may use: {} of {}": "사용 가능한 메모리 {} / {}",
    "EffectCraft may use: {} (installed RAM unknown)": "사용 가능한 메모리 {} (설치된 메모리 알 수 없음)",
    "Limited by free disk space: EffectCraft keeps {} GB of this disk free.":
        "저장 공간이 부족해 디스크에 {}GB를 남겨 둡니다.",
})
translate_at(replace, ui / "i18n/ui.rs", "pub(super) fn korean(text: &str)->&str{", effect_labels, "text")
translate_at(replace, ui / "i18n/ui.rs", "pub fn tr(text: &str) -> &str {", {
    "SVG paste failed. EffectCraft used its internal clipboard.":
        "Could not paste the SVG. Used the internal clipboard.",
    "Hands-on tutorials that run inside EffectCraft. Do each step yourself, or press Show me.":
        "Follow each step in the editor or press Show me.",
    "Stored, but not used by EffectCraft yet": "Saved for later use",
    "Restart EffectCraft to finish": "Restart Folio to finish",
    "Needs a newer EffectCraft": "Requires a newer version of the editor",
    "EffectCraft didn't quit normally last time.": "The editor closed unexpectedly last time.",
    "EffectCraft may use: {} of {}": "Available memory: {} of {}",
    "EffectCraft may use: {} (installed RAM unknown)": "Available memory: {} (installed RAM unknown)",
    "Limited by free disk space: EffectCraft keeps {} GB of this disk free.":
        "Limited by disk space. The editor leaves {} GB free on this disk.",
    "About EffectCraft": "About motion graphics",
    "Welcome to EffectCraft": "Motion graphics",
}, "text", 'current() == "en"')
replace(ui / "panels/dialogs.rs", 'name: format!("Comp {n}")', 'name: format!("컴포지션 {n}")')
replace(ui / "panels/comp_settings.rs", 'name: "Comp 1".into()', 'name: "컴포지션 1".into()')
props = ui / "panels/properties.rs"
replace(props, "Align2::LEFT_CENTER, title, Tokens::semibold(12.0)", "Align2::LEFT_CENTER, crate::i18n::tr(title), Tokens::semibold(12.0)")
# Solids is the reserved name used by the import/export and lookup paths.
# Keep it intact when accessing the actual folder, files and editable names.
project=ui / "panels/project.rs"
anchor='        if !cell_edit(app, ui, &mut actions, &editing, id.0, "name", name_rect) {'
replace(project, anchor, anchor + '''
            let caption = if matches!(it.kind, ItemKind::Folder) && it.name=="Solids" {
                crate::i18n::tr("Solids")
            } else { it.name.as_str() };''')
replace(project, "lp.layout_no_wrap(it.name.clone(),", "lp.layout_no_wrap(caption.to_owned(),")
replace(project, "                &it.name,\n                Tokens::ui(12.0),", "                caption,\n                Tokens::ui(12.0),")


replace(project, '"type" => it.type_name().to_string()', '"type" => crate::i18n::tr(it.type_name()).to_owned()')
# Style strings are the font engine's lookup keys. Keep the original array
# and the exact original selected value when mapping a menu index back.
character=ui / "panels/text_panels.rs"
# Avoid translating colour names such as Black as font weights elsewhere.
replace(ui / "i18n.rs", "mod ui;", """mod ui;
#[doc(hidden)]
pub fn folio_current_language() -> &'static str { ui::current() }
pub(crate) fn folio_weight(name: &str) -> &str {
    if ui::current() != "ko" { return name; }
    match name {
        "Light" => tr("font.Light"),
        "Medium" => tr("font.Medium"),
        "Black" => tr("font.Black"),
        "Thin" => tr("font.Thin"),
        _ => tr(name),
    }
}""")
for field in [props,character]:
    replace(field, 'widgets::dropdown(ui, sr, &doc.style,', 'widgets::dropdown(ui, sr, crate::i18n::folio_weight(&doc.style),')
    replace(field, '    if let Some(st) = widgets::popup_menu(ui, spop, sr.left_bottom(), &styles,',
            """    let captions: Vec<_> = styles.iter().map(|s| crate::i18n::folio_weight(s).to_owned()).collect();
    if let Some(st) = widgets::popup_menu(ui, spop, sr.left_bottom(), &captions,""")
    anchor = '("stroke", "Stroke", doc.apply_stroke, doc.stroke)].into_iter().enumerate() {'
    replace(field, anchor, anchor + '\n        let label = crate::i18n::tr(label);')
timeline=ui / "panels/timeline.rs"
for anchor,word in [('unwrap_or(', 'None'),('None => ', 'No Track Matte')]:
    replace(timeline, anchor+'"'+word+'".into()', anchor+'crate::i18n::tr("'+word+'").into()')
for key in ("No Track Matte",):
    replace(timeline, 'vec!["'+key+'".to_string(),', 'vec![crate::i18n::tr("'+key+'").to_string(),')

from frame.host_language import apply_captions
apply_captions(ui, "effect")

replace(ui / "panels/key_dialogs.rs",
        'format!("{} keyframe{} selected", d.count, if d.count == 1 { "" } else { "s" })',
        'format!("키프레임 {}개 선택", d.count)')

# WebAssembly defaults to Linux. Use the WebView keyboard layout while keeping browser capabilities.
replace(repo / "crates/ui-egui/src/framework.rs", '    if let Err(error) = install_with(ctx, ShellInfo::default(), Arc::new(',
        '    let shell = ShellInfo::default();\n    #[cfg(target_arch = "wasm32")]\n    let shell = shell.os(craft_host::target::Os::of_egui(ctx.os()));\n    if let Err(error) = install_with(ctx, shell, Arc::new(')

# The quantized device step has only 256 possible neutral values. Rounding
# around half a byte after the second conversion is visible at partial alpha
# on Metal. Use the CPU reference for these values, including non-identity
# display matrices. An ICC cube and a two-step conversion are mutually
# exclusive, so this reuses the existing texture slot (4 KiB, one profile).
display = ui / "display_gpu.rs"
replace(display, "/// The pass's uniform block (`Params` in the shader).",
        '''#[derive(Clone, Copy, PartialEq)]
pub struct DisplayParams {
    raw: [u8; UNIFORM_BYTES],
    neutral: Option<PassConv>,
}

impl std::hash::Hash for DisplayParams {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        std::hash::Hash::hash(&self.raw, h);
    }
}

/// The pass's uniform block and the device-to-screen conversion it encodes.''')
replace(display, "pub fn uniform(pass: &DisplayPass) -> [u8; UNIFORM_BYTES] {",
        "pub fn uniform(pass: &DisplayPass) -> DisplayParams {")
replace(display, "    out.copy_from_slice(&b);\n    out",
        "    out.copy_from_slice(&b);\n    DisplayParams { raw: out, neutral: second.filter(|_| quantize) }")
replace(display, "    no_lut: wgpu::TextureView,",
        """    no_lut: wgpu::TextureView,
    neutral: std::sync::Mutex<Option<(PassConv, wgpu::TextureView)>>,""")
replace(display, "            no_lut: no_lut.create_view(&Default::default()),",
        """            no_lut: no_lut.create_view(&Default::default()),
            neutral: std::sync::Mutex::new(None),""")
replace(display, "    /// Run the pass from `input` into level 0 of `out`, then fill its mips.",
        """    fn neutral_view(&self, device: &wgpu::Device, queue: &wgpu::Queue, conv: PassConv) -> wgpu::TextureView {
        use wgpu::util::DeviceExt as _;
        let mut cached = self.neutral.lock().unwrap_or_else(|err| err.into_inner());
        if let Some((prev, view)) = &*cached
            && *prev == conv
        {
            return view.clone();
        }
        let texels: [[f32; 4]; 256] = std::array::from_fn(|i| {
            let [r, g, b] = conv.apply([i as f32 / 255.0; 3]);
            [r, g, b, 1.0]
        });
        let tex = device.create_texture_with_data(queue, &wgpu::TextureDescriptor {
            label: Some("viewer neutral ramp"),
            size: wgpu::Extent3d { width: 256, height: 1, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D3,
            format: wgpu::TextureFormat::Rgba32Float,
            usage: wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        }, wgpu::util::TextureDataOrder::LayerMajor, bytemuck::cast_slice(&texels));
        let view = tex.create_view(&Default::default());
        *cached = Some((conv, view.clone()));
        view
    }

    /// Run the pass from `input` into level 0 of `out`, then fill its mips.""")
replace(display, "        params: &[u8; UNIFORM_BYTES],", "        params: &DisplayParams,")
replace(display, "            contents: params,", "            contents: &params.raw,")
replace(display, "        let lut_view = lut.map(|l| l.create_view(&Default::default()));",
        """        let lut_view = lut.map(|l| l.create_view(&Default::default()))
            .or_else(|| params.neutral.map(|c| self.neutral_view(device, queue, c)));""")
replace(display, "    params: Option<[u8; UNIFORM_BYTES]>,", "    params: Option<DisplayParams>,")
replace(ui / "display_gpu.wgsl", "            o = decode3(P.ids2.z, P.vals1.z, o);",
        """            if (P.ids1.y == 1u && all(o == o.xxx)) {
                let i = u32(round(o.x * 255.0));
                return clamp(textureLoad(lut, vec3<u32>(i, 0u, 0u), 0).xyz, vec3<f32>(0.0), vec3<f32>(1.0));
            }
            o = decode3(P.ids2.z, P.vals1.z, o);""")

with (ui / "display_gpu/tests.rs").open("a", encoding="utf-8") as tests:
    tests.write("""
#[test]
fn folio_neutral_ramp_is_alpha_and_profile_correct() {
    use effectcraft_engine::viewer::{PassColor, PassConv};
    let _guard = DEVICE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(d) = device() else { return };
    let gpu = DisplayGpu::new(&d.device);
    let px: Vec<[f32; 4]> = [0.25, 0.5, 1.0].into_iter().flat_map(|a| {
        (0..256).map(move |i| { let v = i as f32 / 255.0 * a; [v,v,v,a] })
    }).collect();
    let f = frame(&px, 256, SRGB);
    let first = PassConv { from: PassCurve::Linear, to: PassCurve::Linear, matrix: None };
    let tint = [[0.8,0.,0.],[0.,1.,0.],[0.,0.,0.9]];
    for matrix in [None, Some(tint), None] {
        let second = PassConv { from: PassCurve::Srgb, to: PassCurve::Srgb, matrix };
        let mut pass = DisplayPass::new(Channel::Rgb, false, 0.0, SRGB, None);
        pass.color = Some(PassColor::Convs { first, quantize: true, second: Some(second) });
        let (got, _) = bake(&d, &gpu, &Source::F16(f.clone()), &pass);
        assert_eq!(got.len(), px.len());
        for (i, pixel) in got.iter().enumerate() {
            assert_eq!(*pixel, pass.pixel(f.pixel(i).unwrap()), "neutral {i} {matrix:?}");
        }
    }
}
""")

from frame.host_language import install as bind_language
bind_language(repo, "effect", replace)
replace(ui / "i18n.rs", '"system" if cfg!(target_arch="wasm32") => "ko",',
        '"system" if cfg!(target_arch="wasm32") => crate::folio_locale(),')
# System follows Folio; supplemental captions follow the resolved UI language.
replace(ui / "lib.rs", 'if folio_english() { "en" } else { "ko" }',
        'if FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) { "en" } else { "ko" }')
replace(ui / "lib.rs", 'pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }',
        'pub fn folio_english() -> bool { i18n::folio_current_language() != "ko" }')
