"""Build Officer's web editor hooks in disposable, pinned upstream checkouts."""
import subprocess,sys
from pathlib import Path
import json
tool,dir=sys.argv[1:]
root=Path(__file__).resolve().parent
pins={k:v["revision"] for k,v in json.loads((root/"sources.json").read_text()).items()}
repo=Path(dir).resolve()
def git(*args):return subprocess.check_output(['git','-C',str(repo),*args]).decode()
if git('rev-parse','HEAD').strip()!=pins[tool]:
    raise SystemExit('Check the upstream source version')
editor={'ani':'crate::app::App','material':'super::MaterialCraftApp','light':'super::WebApp'}.get(tool,'super::WebShell')
web='src/web.rs' if tool=='ani' else f'apps/{tool}craft-web/src/web.rs'
ui='crates/ui-egui/src/lib.rs'
changes={}
def change(path,old,new):
    s=changes.get(path)
    if s is None:s=git('show','HEAD:'+path)
    if old and s.count(old)!=1:raise ValueError((path,old,s.count(old)))
    changes[path]=s.replace(old,new) if old else s+new
def patch(a,b):change(web,a,b)
if tool=='vector':
    patch('pub fn start() {','''pub fn start() {
    if let Ok(v)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()){
        let bytes=js_sys::Uint8Array::new(&v).to_vec();
        if !bytes.is_empty() && vectorcraft_text::FontDb::global().add_font(bytes.clone())>0 {
            let _=vectorcraft_ui_egui::OFFICER_FONT.set(bytes);
        }
    }
    if js_sys::Reflect::get(&js_sys::global(),&"officerHeadless".into()).ok().and_then(|x|x.as_bool())==Some(true){return;}''')
    patch('', '\n'+(root/'headless.rs').read_text().replace("TOOL",tool).replace("// SESSION",(root/(tool+"-headless.rs")).read_text().strip()))
    change(ui,'','\npub static OFFICER_FONT: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();\n')
    change('crates/ui-egui/src/ui_fonts.rs','    #[cfg(not(target_arch = "wasm32"))]\n    {','''    let fonts = if let Some(bytes)=crate::OFFICER_FONT.get(){
        fonts.craft_faces(&[vectorcraft_text::EmbeddedFace{family:"Noto Sans KR",style:"Regular",scripts:&["Kore"],index:0,bytes,role:None}])
    }else{fonts};
    #[cfg(not(target_arch = "wasm32"))]
    {''')
    change('crates/ui-egui/src/i18n.rs','embedded.iter().map(|f| f.scripts).chain(served).collect()',
           'embedded.iter().map(|f| f.scripts).chain(served).chain(crate::OFFICER_FONT.get().map(|_| &["Kore"][..])).collect()')
if tool=="design":
    from korean import design
    design(change)
if tool=='ani':
    patch('anicraft_engine::doc::sample::demo()', 'Document::default()')
    patch('                if app.prefs.start_screen {\n                    crate::start::open(&mut app);\n                }','')
    patch('    faces\n}', """    if let Ok(font)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()) {
        if font.is_instance_of::<js_sys::Uint8Array>(){
            faces.push(Arc::from(js_sys::Uint8Array::new(&font).to_vec()));
        }
    }
    faces
}""")
if tool in ['ani','material']:
    patch('    eframe::WebRunner::new()\n        .start(', '    let runner=eframe::WebRunner::new();\n    runner.start(')
elif tool=='fig':
    patch('let result = eframe::WebRunner::new()', 'let runner=eframe::WebRunner::new();\n        let result = runner')
hook='officer::LIVE.with(|s|*s.borrow_mut()=Some((live,cc.egui_ctx.clone())));'
if tool=='fig':
    from korean import localized
    hook+="""
                    if let Ok(font)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()){
                        figcraft_text::fontdb::load_font_bytes(js_sys::Uint8Array::new(&font).to_vec());
                    }
    """
    change("crates/ui-egui/src/theme.rs","    extra.extend(craft(true));","""
    if let Some(face)=figcraft_text::find_face("Noto Sans KR","Regular"){
        extra.push(("officer-ko".into(),font_data(&face)));
    }
    extra.extend(craft(true));""")
    start="pub fn tr(key: &str) -> &str {"
    change("crates/ui-egui/src/i18n.rs",start,start+'\n'+localized('key'))
if tool=='light':
    patch('session.open_library_in(stores, true)','session.open_library_in(stores, false)')
    patch('app.ui = app.ui.sanitized();','app.ui = app.ui.sanitized();\n        app.ui.seen_version=Some(env!("CARGO_PKG_VERSION").into());')
    patch('let r = runner.start(canvas, eframe::WebOptions::default(), Box::new(move |cc| Ok(Box::new(WebApp::new(cc, boot, chinese_font)?)))).await;',
        'let live=runner.clone();let r=runner.start(canvas,eframe::WebOptions::default(),Box::new(move |cc|{'+hook+'Ok(Box::new(WebApp::new(cc,boot,chinese_font)?))})).await;')
elif tool=='material':
    marker='    runner.start(canvas, options, Box::new(|cc| Ok(Box::new(MaterialCraftApp::new(cc, session, materialcraft_ui_egui::StartOptions::browser())))))'
    patch(marker, marker.replace('Box::new(|cc| Ok(', '{let live=runner.clone(); Box::new(move |cc| {'+hook+'Ok(')[:-2]+'})})')
else:
    marker='Box::new(move |cc| {'
    # Wrap just this factory, so the runner outlives the first frame.
    patch(marker,'{let live=runner.clone();Box::new(move |cc| {\n                    '+hook)
    s=changes[web]
    start=s.index(hook)
    indent=' '*(12 if tool in ['ani','material','vector'] else 16)
    end=s.index('\n'+indent+'}),',start)
    offset=end+len(indent)+3
    changes[web]=s[:offset]+'}'+s[offset:]
if tool!='design':
    path={'ani':'src/app.rs','material':'crates/ui-egui/src/material_craft_app.rs'}.get(tool,web)
    name={'ani':'App','material':'MaterialCraftApp','light':'WebApp'}.get(tool,'WebShell')
    marker='impl eframe::App for '+name+' {'
    change(path,marker,marker+'\n    #[cfg(target_arch="wasm32")]\n    fn as_any_mut(&mut self)->Option<&mut dyn std::any::Any>{Some(self)}')
live=(root/'live.rs').read_text().replace('EDITOR_TYPE',editor).replace('// TOOL_METHODS',(root/(tool+'.rs')).read_text())
if tool=='material':
    from korean import localized
    change(ui,'','\npub static OFFICER_FONT: std::sync::OnceLock<Vec<u8>>=std::sync::OnceLock::new();\n')
    patch('pub fn start() {','''pub fn start() {
    if let Ok(v)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()){
        let bytes=js_sys::Uint8Array::new(&v).to_vec();
        if !bytes.is_empty(){let _=materialcraft_ui_egui::OFFICER_FONT.set(bytes);}
    }''')
    marker='    egui_phosphor::add_to_fonts(&mut fonts, egui_phosphor::Variant::Regular);\n    fonts\n'
    change('crates/ui-egui/src/theme.rs',marker,'''    if let Some(bytes)=crate::OFFICER_FONT.get(){
        fonts.font_data.insert("officer-ko".into(),std::sync::Arc::new(egui::FontData::from_static(bytes)));
        for family in fonts.families.values_mut(){family.push("officer-ko".into());}
    }
'''+marker)
    marker='pub fn tr(text: &str) -> &str {'
    change('crates/ui-egui/src/i18n.rs',marker,marker+'\n'+localized('text'))
    change("crates/ui-egui/src/material_craft_app.rs","app.ui.windows.home = app.ui.prefs.show_home && app.session.path.is_none() && app.session.load_warnings.is_empty();","app.ui.windows.home = false;")
    change("crates/ui-egui/src/material_craft_app.rs","pub(crate) fn close_subgraph_after(","pub fn close_subgraph_after(")
    change("crates/formats/src/project.rs","", """
// Optional view state. The SBS and resource paths stay in the portable format.
#[cfg(target_arch="wasm32")]
pub fn officer_graph(bytes:&[u8])->Option<usize>{
    if !is_archive(bytes){return None;}
    // Read the optional view through the same limits and path validation as the project.
    let mut archive=ProjectArchive::open(bytes,MAX_TOTAL_EXPANDED_BYTES).ok()?;
    let entry=archive.read_root_resource("Officer/view.graph",16).ok()??;
    std::str::from_utf8(&entry).ok()?.parse().ok()
}
""")
    change("crates/formats/build.rs",'let browser = std::env::var("CARGO_CFG_TARGET_ARCH").is_ok_and(|arch| arch == "wasm32");',
        "let browser=false; // Officer ships resources inside the offline module.")
    change(ui,'','\n#[cfg(target_arch="wasm32")]\npub use serde_json as officer_json;\n')
    live=live.replace('use serde_json::{Value,json};','use materialcraft_ui_egui::officer_json as serde_json;\n    use serde_json::{Value,json};')
patch('', '\n'+live)
mark='// End of Officer web bridge\n'
for path,s in changes.items():
    old=(repo/path).read_text()
    if old!=git('show','HEAD:'+path) and not old.endswith(mark):raise ValueError('Changes in '+path)
for path,s in changes.items():
    if (repo/path).read_text()!=s+mark:(repo/path).write_text(s+mark)

