// Capture the actual composition, including the current view. Do not
// mutate the project name, adopt a file or mark the live composition clean.
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerSnapshot)]
pub fn officer_snapshot()->js_sys::Promise {
    js_sys::Promise::new(&mut |resolve,reject|{
        crate::post(move |app|{
            let s=&app.session;
            match s.project.to_file_json_with_view(&s.saved_view(),s.prefs.project.compact_project_files) {
                Ok(doc)=>{let _=resolve.call1(&wasm_bindgen::JsValue::NULL,&js_sys::Uint8Array::from(doc.as_bytes()));}
                Err(e)=>{let _=reject.call1(&wasm_bindgen::JsValue::NULL,&e.to_string().into());}
            }
        });
    })
}

#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerSetLanguage)]
pub fn officer_set_language(english:bool) {
    // The normal frame pass resolves General > Language before laying out
    // the panels and installing fonts. Leave the render workers alone.
    effectcraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
    crate::repaint();
}

#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerState)]
pub fn officer_state()->Result<wasm_bindgen::JsValue,wasm_bindgen::JsValue> {
    let language=effectcraft_ui_egui::i18n::folio_current_language();
    js_sys::JSON::parse(&serde_json::json!({"uiLanguage":language}).to_string())
}

#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerLoadFont)]
pub fn officer_load_font(bytes:Vec<u8>)->bool {
    let ids=effectcraft_engine::officer_fonts::add_font_data(bytes);
    effectcraft_engine::officer_fonts::set_cjk_locale("ko");
    !ids.is_empty()
}

// Populate the virtual files and decoder input without importing any items
// into the composition that the user is about to leave.
#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerSupply)]
pub fn officer_supply(name:&str,bytes:Vec<u8>)->Result<String,wasm_bindgen::JsValue>{
    if bytes.is_empty() || bytes.len()>512*1024*1024 || name.is_empty()
        || name.len()>240 || name.starts_with('.') || name.contains(['/','\\',':'])
        || name.chars().any(char::is_control) || name.trim()!=name {
        return Err("이름과 내용을 확인하세요.".into());
    }
    let key=files::path_for(name);
    let data:std::sync::Arc<[u8]>=bytes.into();
    files::put(&key,data.clone());
    if !name.to_ascii_lowercase().ends_with(".ecproj") {
        let p=key.clone();
        crate::post(move |app|{
            if let Some(reader)=&app.session.importer {reader.register(&p,&data);}
        });
    }
    Ok(key)
}
