mod officer {
    use super::{WebShell,io};
    use wasm_bindgen::prelude::*;
    thread_local! {
        pub(super) static LIVE: std::cell::RefCell<Option<eframe::WebRunner>>=const {std::cell::RefCell::new(None)};
    }
    fn with<T>(f:impl FnOnce(&mut WebShell)->Result<T,JsValue>)->Result<T,JsValue>{
        LIVE.with(|slot|{
            let runner=slot.try_borrow().map_err(|_|"오디오를 처리하고 있습니다.")?;
            let mut shell=runner.as_ref().and_then(|r|r.app_mut::<WebShell>()).ok_or("오디오를 준비하고 있습니다.")?;
            f(&mut shell)
        })
    }
    #[wasm_bindgen(js_name=officerSetLanguage)]
    pub fn set_language(english:bool)->Result<(),JsValue>{
        with(|shell|{
            use soundcraft_ui_egui::{FOLIO_ENGLISH, localization::Language};
            use std::sync::atomic::Ordering;
            FOLIO_ENGLISH.store(english,Ordering::Relaxed);
            if !shell.app.folio_explicit_language {
                shell.app.ui.language=if english {Language::English} else {Language::Korean};
                soundcraft_engine::FOLIO_KO.store(!english,Ordering::Relaxed);
            }
            shell.folio_ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerState)]
    pub fn state()->Result<JsValue,JsValue>{
        with(|shell|{
            let e=&shell.app.engine;
            js_sys::JSON::parse(&serde_json::json!({"dirty":e.is_dirty(),"active":!e.session().tracks.is_empty(),"uiLanguage":shell.app.ui.language.id()}).to_string())
        })
    }
    #[wasm_bindgen(js_name=officerExport)]
    pub fn export(format:&str)->Result<Vec<u8>,JsValue>{
        with(|shell|{
            if format!="scraftz" {return Err("오디오 세션 형식을 확인하세요.".into());}
            io::session_bundle(shell.app.engine.session()).map(|(bytes,_)|bytes).map_err(|e|e.to_string().into())
        })
    }
}
