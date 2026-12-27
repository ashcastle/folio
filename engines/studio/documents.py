"""Apply the live, byte-only hooks to the exact pinned office web crate."""
from pathlib import Path
from json import loads
from subprocess import check_output
import sys
root=Path(__file__).resolve().parent
tool,path=sys.argv[1:]
if tool not in ('word','deck','pdf','grid'):raise ValueError(tool)
repo=Path(path)
def git(*args):return check_output(['git','-C',repo,*args]).decode()
if git('rev-parse','HEAD').strip()!=loads((root/'sources.json').read_text())[tool]['revision']:
    raise ValueError("Check source revision")
changes={}
def change(path,old,new):
    source=changes.get(path)
    if source is None:source=git('show','HEAD:'+path)
    if old and source.count(old)!=1:raise ValueError((path,old,source.count(old)))
    changes[path]=source.replace(old,new,1) if old else source+new
pdf=tool=='pdf'
ui='crates/ui-egui/src/'
web=f'apps/{tool}craft-web/src/'+('main.rs' if pdf else 'web.rs')
editor='pdfcraft_ui_egui::PdfCraftApp' if pdf else 'super::WebShell'
var='started' if pdf else 'result'
def patch(old,new):change(web,old,new)
patch(f'let {var} = eframe::WebRunner::new()',f'let runner=eframe::WebRunner::new();\n        let {var}=runner')
patch('Box::new(|cc| {' if pdf else 'Box::new(move |cc| {',
      '{let live=runner.clone(); Box::new(move |cc| {\n                    officer::LIVE.with(|s|*s.borrow_mut()=Some((live,cc.egui_ctx.clone())));')
patch('                }),','                })},')
kind='PdfCraftApp' if pdf else 'WebShell'
marker='impl eframe::App for '+kind+' {'
change(ui+'app.rs' if pdf else web,marker,marker+'\n    #[cfg(target_arch="wasm32")]\n    fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}')
if tool in ('word','pdf'):
    # Officer supplies the same fallback font for the UI and document exports.
    # Keep the language menu working, with Korean as Officer's initial language.
    change(ui+'i18n.rs','        Lang::from_code(pref).unwrap_or_else(system_lang)',
           '        Lang::from_code(pref).or_else(||Lang::from_code("ko")).unwrap_or_else(system_lang)')
    if tool=='word':
        patch('                        app.start_screen();','                        app.ui.backstage=false;')
if not pdf:
    # One shared, already signed and packaged OFL face instead of a copy in every WASM.
    fonts='crates/fonts/src/'
    db=ui if tool=='grid' else fonts
    change(db+'lib.rs','',"""
pub static OFFICER_FONT: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
""")
    if db!=ui:
        change(ui+'lib.rs','',f'\npub use {tool}craft_fonts::OFFICER_FONT;\n')
    patch('pub fn start() {','''pub fn start() {
    if let Ok(v)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()) {
        let bytes=js_sys::Uint8Array::new(&v).to_vec();
        if !bytes.is_empty(){ let _=TOOLcraft_ui_egui::OFFICER_FONT.set(bytes); }
    }
    if js_sys::Reflect::get(&js_sys::global(),&"officerHeadless".into()).ok().and_then(|x|x.as_bool())==Some(true){return;}
'''.replace('TOOL',tool))
    command=(root/'headless.rs').read_text().replace("TOOL",tool).replace("// SESSION",(root/(tool+"-headless.rs")).read_text().strip())
    patch('', '\n'+command)
    if tool=='grid':
        # A tool writes data, never formulas. Upstream parse:false still interprets '='.
        change('crates/engine/src/cmd/edit/cell.rs',
               "Json::String(text) if !parse && !text.starts_with('=') => {",
               """Json::String(text) if !parse && (!text.starts_with('=') || p["officerLiteralText"]==true) => {""")
    if tool=='word':
        md='crates/formats/src/markdown.rs'
        change(md,'    Ok(craft_markdown::export(&to_shared(doc)?))','    officer_markdown(doc)')
        change(md,'',(root/'word-markdown.rs').read_text())
        change(fonts+'fontdb.rs','BUNDLED.iter().copied().chain(craft)','BUNDLED.iter().copied().chain(craft).chain(crate::OFFICER_FONT.get().map(Vec::as_slice))')
        # The Word font picker waits for a native catalog scan. wasm32 cannot
        # start that thread. Offer exactly the faces the layout engine includes.
        change(fonts+'fontdb.rs','',"""
impl FontDb {
    pub fn officer_picker_faces() -> impl Iterator<Item=&'static [u8]> {
        BUNDLED.iter().copied()
            .chain(crate::CRAFT_FONTS.iter().map(|font| font.bytes))
            .chain(crate::OFFICER_FONT.get().map(Vec::as_slice))
    }
}
""")
        change(ui+'lib.rs','',"""
#[cfg(target_arch="wasm32")]
pub fn officer_init_picker() {
    use craft::font_manager::{Catalog,Source};
    let catalog=Catalog::global();
    for face in wordcraft_fonts::FontDb::officer_picker_faces() {
        let _=catalog.add_static(face,Source::Bundled);
    }
    let _=catalog.listed_families();
}
""")
        patch('                    font_store::load_all(ctx.clone());','''                    wordcraft_ui_egui::officer_init_picker();
                    font_store::load_all(ctx.clone());''')
        change(ui+'app/fonts.rs','    let fonts = match os_locale {','''    let fonts = if let Some(bytes)=crate::OFFICER_FONT.get(){
        fonts.craft_faces(&[EmbeddedFace{family:"Noto Sans KR",style:"Regular",scripts:&["Hang"],index:0,bytes,role:None}])
    }else{fonts};
    let fonts = match os_locale {''')
    else:
        if tool=='grid':
            patch("                    // Preferences from an earlier visit",'''                    if query_param("lang").as_deref()==Some("ko") && gridcraft_ui_egui::OFFICER_FONT.get().is_some() {
                        app.ui.language=gridcraft_ui_egui::i18n::Language::Ko;
                    }
                    // Preferences from an earlier visit''')
        if tool=='deck':
            change(fonts+'fontdb.rs','    v.push(epaint_default_fonts::UBUNTU_LIGHT);','''    v.push(epaint_default_fonts::UBUNTU_LIGHT);
    if let Some(bytes)=crate::OFFICER_FONT.get() { v.push(bytes); }''')
        defs='defs' if tool=='deck' else 'fonts'
        marker='    '+defs+'\n}'
        change(ui+('theme.rs' if tool=='deck' else 'theme/font_setup.rs'),marker,"""
    if let Some(bytes)=crate::OFFICER_FONT.get(){
        DEFS.font_data.insert("officer-ko".into(),std::sync::Arc::new(egui::FontData::from_static(bytes)));
        for names in DEFS.families.values_mut(){names.push("officer-ko".into());}
    }
""".replace('DEFS',defs)+marker)
live=(root/'live.rs').read_text().replace('EDITOR_TYPE',editor).replace('// TOOL_METHODS',(root/(tool+'.rs')).read_text())
if pdf:
    change(ui+'lib.rs','','\npub static OFFICER_FONT: std::sync::OnceLock<Vec<u8>>=std::sync::OnceLock::new();\n')
    patch('fn main() {\n    use std::sync::Arc;', '''fn main() {
    use std::sync::Arc;
    if let Ok(v)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()){
        let bytes=js_sys::Uint8Array::new(&v).to_vec();
        if !bytes.is_empty(){let _=pdfcraft_ui_egui::OFFICER_FONT.set(bytes);}
    }''')
    change(ui+'fonts.rs','        .languages(&codes)','''        .craft_faces(&crate::OFFICER_FONT.get().map(|bytes|pdfcraft_fonts::EmbeddedFace{
            family:"Noto Sans KR",style:"Regular",scripts:&["Kore"],index:0,bytes,role:None
        }).into_iter().collect::<Vec<_>>())
        .languages(&codes)''')
    # The web app depends on eframe's wasm-bindgen re-export.
    live=live.replace('use wasm_bindgen::prelude::*;','use eframe::wasm_bindgen;\n    use wasm_bindgen::prelude::*;')
    for fn in ['commands','command']:
        name=f'fn {fn}('
        change(ui+'control/host.rs','pub(crate) '+name,'pub '+name)
patch('', '\n#[cfg(target_arch="wasm32")]\n'+live)
mark='// End of Officer web bridge\n'
for path in changes:
    old=(repo/path).read_text()
    if old!=git('show','HEAD:'+path) and not old.endswith(mark):raise ValueError('Changes in '+path)
for path,data in changes.items():
    if (repo/path).read_text()!=data+mark:(repo/path).write_text(data+mark)
