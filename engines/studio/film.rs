// Serialize without adopting a new path, marking the edit clean, or asking
// the browser to download a copy. /files/ assets travel with the Officer file.
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerSnapshot)]
pub fn officer_snapshot()->js_sys::Promise {
    js_sys::Promise::new(&mut |resolve,_reject|{
        crate::post(move |web,_ctx|{
            let session=&web.app.session;
            let view=session.project_view();
            let data=filmcraft_format::encode_with_view(&session.project,Some(&view),false);
            let _=resolve.call1(&wasm_bindgen::JsValue::NULL,&js_sys::Uint8Array::from(data.as_slice()));
        });
    })
}

#[wasm_bindgen::prelude::wasm_bindgen(js_name=folioMode)]
pub fn folio_mode(action:String)->js_sys::Promise {
    use filmcraft_ui_egui::state::Mode;
    js_sys::Promise::new(&mut |resolve,reject|{
        let action=action.clone();
        crate::post(move |web,ctx|{
            let next=match action.as_str(){
                ""=>None,
                "import"=>Some(Mode::Import),
                "edit"=>Some(Mode::Edit),
                "export"=>Some(Mode::Export),
                _=>{
                    let _=reject.call1(&wasm_bindgen::JsValue::NULL,&"영상 편집 모드를 확인하세요.".into());
                    return;
                }
            };
            if let Some(mode)=next{
                web.app.set_mode(mode);
                ctx.request_repaint();
            }
            let active=match web.app.ui.mode{
                Mode::Home=>"home",Mode::Import=>"import",Mode::Edit=>"edit",Mode::Export=>"export"
            };
            let _=resolve.call1(&wasm_bindgen::JsValue::NULL,&active.into());
        });
    })
}

#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerSetLanguage)]
pub fn officer_set_language(english:bool) {
    use filmcraft_ui_egui::{FOLIO_ENGLISH,folio_locale,i18n};
    FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
    // Resolve the latest host choice on the next UI pass. Do not run the
    // settings command, which would persist an explicit project preference.
    crate::post(|web,ctx|{
        if web.app.session.prefs.general.interface_language=="system"
            && i18n::code(i18n::lang())!=folio_locale() {
            i18n::apply_language(&mut web.app,ctx,"system");
        }
        // The effective language can differ from the host if the editor has
        // an explicit preference or is waiting for a font.
        filmcraft_engine::folio_set_name_language(i18n::code(i18n::lang())!="ko");
        ctx.request_repaint();
    });
}

#[cfg(target_arch="wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=officerState)]
pub fn officer_state()->Result<wasm_bindgen::JsValue,wasm_bindgen::JsValue> {
    use filmcraft_ui_egui::i18n;
    js_sys::JSON::parse(&serde_json::json!({"uiLanguage":i18n::code(i18n::lang())}).to_string())
}
