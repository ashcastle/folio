mod officer {
    use super::{Shell,vfs};
    use wasm_bindgen::prelude::*;
    thread_local! {
        pub(super) static VIEW: std::cell::OnceCell<egui::Context>=const {std::cell::OnceCell::new()};
        pub(super) static LIVE: std::cell::RefCell<Option<eframe::WebRunner>>=const {std::cell::RefCell::new(None)};
    }
    fn with<T>(f:impl FnOnce(&mut Shell)->Result<T,JsValue>)->Result<T,JsValue>{
        LIVE.with(|slot|{
            let runner=slot.try_borrow().map_err(|_|"3D 모델을 처리하고 있습니다.")?;
            let mut shell=runner.as_ref().and_then(|r|r.app_mut::<Shell>()).ok_or("3D 설계를 준비하고 있습니다.")?;
            f(&mut shell)
        })
    }
    // The frame may follow Folio or have an explicit language of its own.
    // Auto selection is presentation state. Never write it into the design or
    // convert it to an explicit editor preference on the next settings flush.
    thread_local! {
        static FOLLOWING: std::cell::Cell<Option<&'static str>> = const {std::cell::Cell::new(None)};
    }
    pub(super) fn follows_host(current:&str)->bool {
        current=="system" || FOLLOWING.with(|last|last.get()==Some(current))
    }
    pub(super) fn follow_host(current:&mut String, english:bool) {
        if follows_host(current) {
            let code = if english { "en" } else { "ko" };
            FOLLOWING.with(|last|last.set(Some(code)));
            *current=code.into();
        } else {
            FOLLOWING.with(|last|last.set(None));
        }
    }
    #[wasm_bindgen(js_name=officerSetLanguage)]
    pub fn set_language(english:bool)->Result<(),JsValue> {
        with(|shell|{
            follow_host(&mut shell.app.preferences.language,english);
            VIEW.with(|slot|if let Some(ctx)=slot.get(){ctx.request_repaint();});
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerState)]
    pub fn state()->Result<JsValue,JsValue>{
        with(|shell|{
            let s=&shell.app.session;
            let app=&shell.app;
            let tabs=solidcraft_ui_egui::documents::tabs_info(app);
            js_sys::JSON::parse(&serde_json::json!({
                "dirty":tabs.iter().any(|(_,dirty)|*dirty),
                "closePending":app.docs.save_prompt_busy(),
                "uiLanguage":app.preferences.language,"revision":s.revision,"name":s.doc.name,"active":true,
                "workspace":{"id":app.docs.active,"items":tabs.iter().enumerate().map(|(id,(name,dirty))|
                    serde_json::json!({"id":id,"name":name,"dirty":dirty})).collect::<Vec<_>>()}
            }).to_string())
        })
    }
    // The engine's file.new command replaces its live session. Build the
    // design off-screen and let the editor move the old session into a tab.
    #[wasm_bindgen(js_name=officerNewDesign)]
    pub fn new_design(name:&str)->Result<JsValue,JsValue>{
        with(|shell|{
            let app=&mut shell.app;
            if app.docs.save_prompt_busy()||app.file_picker_busy(){return Err("파일 작업을 마친 뒤 새 설계를 만드세요.".into());}
            let mut fresh=solidcraft_engine::Session::default();
            let result=fresh.execute("file.new",&serde_json::json!({"name":name}))
                .map_err(|e|JsValue::from(e.to_string()))?;
            solidcraft_ui_egui::documents::open_tab(app,fresh)
                .map_err(|_|JsValue::from("설계 탭을 하나 닫은 뒤 다시 시도하세요."))?;
            solidcraft_ui_egui::prefs::apply_new_design(app);
            VIEW.with(|slot|if let Some(ctx)=slot.get(){ctx.request_repaint();});
            js_sys::JSON::parse(&result.to_string())
        })
    }
    #[wasm_bindgen(js_name=officerWorkspace)]
    pub fn workspace(action:&str,index:usize)->Result<(),JsValue>{
        with(|shell|{
            let app=&mut shell.app;
            if app.docs.save_prompt_busy(){return Err("열려 있는 저장 창을 먼저 닫으세요.".into());}
            if index>=app.docs.count(){return Err("설계 탭을 다시 선택하세요.".into());}
            match action{
                "select"=>solidcraft_ui_egui::documents::switch(app,index),
                "close" if app.docs.count()>1=>solidcraft_ui_egui::documents::close(app,index,false),
                "settings"=>solidcraft_ui_egui::prefs::open_at(app,0),
                _=>return Err("설계 탭 작업을 확인하세요.".into())
            }
            VIEW.with(|slot|if let Some(ctx)=slot.get(){ctx.request_repaint();});
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=folioRibbonState)]
    pub fn folio_ribbon_state()->Result<JsValue,JsValue>{
        use solidcraft_ui_egui::{toolbar::FOLIO_HIDDEN,workspace::visible_tabs};
        with(|shell|{
            let app=&shell.app;
            js_sys::JSON::parse(&serde_json::json!({
                "tabs":visible_tabs(app),"active":app.ui.tab,"collapsed":FOLIO_HIDDEN.with(|v|v.get()),
                "backstage":false,"status":false,"standardViews":true,
                "fullModel":solidcraft_ui_egui::toolbar::FOLIO_ALL_TOOLS.with(|v|v.get())
            }).to_string())
        })
    }
    #[wasm_bindgen(js_name=folioRibbon)]
    pub fn folio_ribbon(tab:&str)->Result<(),JsValue>{
        use solidcraft_ui_egui::{toolbar::FOLIO_HIDDEN,workspace::visible_tabs,shortcut_box,context_menu};
        with(|shell|{
            let app=&mut shell.app;
            match tab{
                "@view-iso"|"@view-front"|"@view-right"|"@view-top" => {
                    if !app.folio_standard_view(&tab["@view-".len()..]) {
                        return Err("모델링 화면에서 시점을 바꿀 수 있습니다.".into());
                    }
                }
                "@search"=>shortcut_box::open(app,None),
                "@configure"=>context_menu::open_for(app,egui::pos2(35.0,10.0),context_menu::Target::Toolbar),
                "@show"|"@hide"=>FOLIO_HIDDEN.with(|v|v.set(tab=="@hide")),
                tab if visible_tabs(app).contains(&tab)=>{
                    FOLIO_HIDDEN.with(|v|v.set(false));
                    if tab=="MODEL" {solidcraft_ui_egui::toolbar::FOLIO_ALL_TOOLS.with(|v|v.set(false));}
                    app.ui.tab=tab.to_string();
                }
                _=>return Err("현재 선택한 모델의 도구를 확인하세요.".into())
            }
            Ok(())
        })?;
        VIEW.with(|slot|if let Some(ctx)=slot.get(){ctx.request_repaint();});
        Ok(())
    }
    #[wasm_bindgen(js_name=officerExport)]
    pub fn export(format:&str)->Result<Vec<u8>,JsValue>{
        with(|shell|{
            let s=&mut shell.app.session;
            if format=="sc" {
                return solidcraft_engine::io::write_design_container(&s.design()).map_err(|e|e.to_string().into());
            }
            if !matches!(format,"obj"|"stl"|"3mf"|"step"){return Err("3D 내보내기 형식을 확인하세요.".into());}
            // In-memory export. Remove only our own unique output so the
            // web file downloader will not also display a save prompt.
            let path=format!("officer-{}.{format}",js_sys::Date::now());
            if vfs::exists(&path){return Err("다른 파일을 내보내고 있습니다.".into());}
            let written=s.execute("file.export",&serde_json::json!({"path":path,"format":format}));
            let bytes=vfs::read(&path,512*1024*1024);
            let _=vfs::remove(&path);
            written.map_err(|e|JsValue::from(e.to_string()))?;
            bytes.map_err(|e|e.to_string().into())
        })
    }
}
