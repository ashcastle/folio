"""Attach the one shared Officer font to the UI *and* document shaper.
Only touched in the isolated wasm32 web sources. Never read user font files.
"""
paths={
    'photo':['text/cjk_fonts.rs'],
    'film':['appearance.rs'],
    'sound':['fonts.rs'],
    'cad':['theme.rs'],
}
def extra(tool):
    if tool=='photo':
        return ['crates/text/src/fonts.rs','crates/ui-egui/src/lib.rs','crates/ui-egui/src/text/cjk_fonts.rs']
    return ['crates/ui-egui/src/'+p for p in ['lib.rs',*paths[tool]]] if tool in paths else []

def boot(tool,patch):
    start={'photo':'pub fn start() {','film':'pub async fn start(canvas_id: String, asset_base: Option<String>) -> Result<(), JsValue> {',
           'cad':'pub fn start() {','sound':'pub fn start() {'}
    if tool not in start:return
    patch(start[tool],start[tool]+'''
    if let Ok(v)=js_sys::Reflect::get(&js_sys::global(),&"officerFont".into()){
        let bytes=js_sys::Uint8Array::new(&v).to_vec();
        if !bytes.is_empty(){ TOOLcraft_ui_egui::officer_font(bytes); }
    }
'''.replace("TOOL",tool))
def wire(tool,path,patch):
    if tool=='photo':
        if path=='crates/text/src/fonts.rs':
            marker='        db.refresh_generics();'
            patch(marker,'''        if let Some(bytes)=OFFICER_FONT.get(){db.register_static_font(bytes);}
'''+marker)
            return '\npub static OFFICER_FONT: std::sync::OnceLock<Vec<u8>>=std::sync::OnceLock::new();\n'
        if path.endswith('/lib.rs'):
            return '\npub fn officer_font(bytes:Vec<u8>){let _=photocraft_text::fonts::OFFICER_FONT.set(bytes);}\n'
        patch('    embedded(craft_fonts::CRAFT_FONTS)', '''    let mut faces=embedded(craft_fonts::CRAFT_FONTS);
    if let Some(bytes)=photocraft_text::fonts::OFFICER_FONT.get(){
        faces.push(EmbeddedFace{family:"Noto Sans KR",style:"Regular",scripts:&["Kore"],index:0,bytes,role:None});
    }
    faces''')
        return ''
    if path.endswith('/lib.rs'):
        register={'film':'let _=filmcraft_text::fonts::add_font_data(bytes.clone());',
                  'cad':'cadcraft_fonts::ttf::register("Noto Sans KR",bytes.clone());',
                  'sound':''}[tool]
        return '''
static OFFICER_FONT: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
pub fn officer_font(bytes:Vec<u8>){
    REGISTER
    let _=OFFICER_FONT.set(bytes);
}
'''.replace('REGISTER',register)
    if tool=='film' and path.endswith('/appearance.rs'):
        marker='    filmcraft_text::fonts::CRAFT_FONTS\n        .iter()'
        patch(marker,'''    let hangul=crate::OFFICER_FONT.get().map(|bytes| EmbeddedFace::new("Noto Sans KR","Regular",&["Hang","Kore"],bytes));
    let rest=filmcraft_text::fonts::CRAFT_FONTS
        .iter()''')
        patch('role: None })\n        .collect()','''role: None });
    hangul.into_iter().chain(rest).collect()''')
    if tool=='sound':
        marker='        add_fallback(&mut fonts, "web-han", bundled_han());'
        patch(marker,'''        if let Some(bytes)=crate::OFFICER_FONT.get(){
            add_fallback(&mut fonts,"officer-ko",FontData::from_static(bytes));
        }
'''+marker)
    if tool=='cad':
        marker = 'cadcraft_fonts::CRAFT_FONTS.iter().map(|f| craft_ui::fonts::EmbeddedFace::new(f.family, f.style, f.scripts, f.bytes)).collect()'
        patch(marker,'''crate::OFFICER_FONT.get().into_iter()
            .map(|bytes| craft_ui::fonts::EmbeddedFace::new("Noto Sans KR","Regular",&["Hang","Kore"],bytes))
            .chain(cadcraft_fonts::CRAFT_FONTS.iter().map(|f| craft_ui::fonts::EmbeddedFace::new(f.family, f.style, f.scripts, f.bytes))).collect()''')
        marker='            for font in cadcraft_fonts::CRAFT_FONTS.iter().filter(|f| f.scripts.iter().any(|s| matches!(*s, "Hang" | "Kore"))) {'
        patch(marker,'''            if let Some(bytes)=crate::OFFICER_FONT.get(){
                if let Some(face)=korean_face(std::sync::Arc::new(bytes.clone())){return Some(face);}
            }
'''+marker)
    return ''

