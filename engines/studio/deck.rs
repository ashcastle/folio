// Update only the fallback locale. A language selected in this editor wins.
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|editor,ctx|{
        use deckcraft_ui_egui::{i18n,FOLIO_ENGLISH};
        FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        i18n::set_current(i18n::Lang::from_pref(&editor.app.ui.language));
        ctx.request_repaint();
        Ok(())
    })
}

fn invoke(shell:&mut Editor,_ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.app;
    let s=&app.session;
    match kind{
        "commands"=>Ok(deckcraft_ui_egui::control::all_commands(app)),
        "menus"=>Ok(json!([])),
        "state"=>Ok(json!({"active":s.active().is_some(),"name":s.active().map(|d|&d.title),"count":s.documents().len(),
            "uiLanguage":deckcraft_ui_egui::i18n::current().code(),
            "closePending":app.folio_close_pending(),
            "documentId":s.active().map(|d|d.uid),
            "tabs":s.documents().iter().map(|d|json!({"id":d.uid,"name":d.title,"dirty":d.is_dirty(),"revision":d.revision})).collect::<Vec<_>>(),
            "dirty":s.documents().iter().any(|d|d.is_dirty()),"revision":s.active().map(|d|d.revision)})),
        "run"=>app.run(id,params),
        _=>Err("명령을 선택하세요.".into())
    }
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let app=&mut shell.app;
    let before=app.session.active().map(|d|d.uid);
    app.open_from_host(Some(name),&bytes);
    if before==app.session.active().map(|d|d.uid){return Err("프레젠테이션을 열지 못했습니다.".into());}
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let tab=format.strip_prefix("tab:");
    let format=if tab.is_some(){"pptx"}else{format};
    if !matches!(format,"pptx"|"ppsx"|"potx"|"pdf"|"deckcraft"|"rtf"|"txt"|"gif"){
        return Err("프레젠테이션 내보내기 형식을 확인하세요.".into());
    }
    let session=&shell.app.session;
    let doc=if let Some(raw)=tab{
        let id=raw.parse::<u64>().map_err(|_|"문서 식별자를 확인하세요.")?;
        session.documents().iter().find(|d|d.uid==id)
    }else{session.active()}.ok_or("프레젠테이션을 여세요.")?;
    deckcraft_engine::cmd::file::save_bytes(&doc.doc,format).map_err(|e|e.to_string())
}
// Use the editor's normal focus and save-confirmation path for host document tabs.
#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close"|"files"|"properties"|"templates")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|editor,ctx|{
        let app=&mut editor.app;
        if matches!(action,"files"|"properties"|"templates"){
            use deckcraft_ui_egui::backstage::Page;
            app.open_backstage(match action{"files"=>Page::Print,"properties"=>Page::Info,_=>Page::New});
        }else{
            let pos=app.session.documents().iter().position(|d|d.uid as u64==id).ok_or("프레젠테이션이 닫혔습니다.")?;
            app.session.set_active(pos);
            app.close_backstage();
            if action=="close"&&app.session.documents().len()>1{app.close_presentation();}
        }
        ctx.request_repaint();
        Ok(())
    })
}

// Only the selected command groups are painted by egui. The Folio window
// owns the menu strip and receives the exact live set of contextual tools.
#[wasm_bindgen(js_name=folioRibbonState)]
pub fn folio_ribbon_state()->Result<JsValue,JsValue>{
    use deckcraft_ui_egui::ribbon;
    with(|editor,_|{
        let app=&editor.app;
        let mut tabs=ribbon::TABS.to_vec();
        tabs.extend(ribbon::contextual(app));
        Ok(json!({"tabs":tabs,"active":app.ui.tab,"collapsed":app.ui.ribbon_collapsed,
            "backstage":app.backstage.is_some(),"status":true}).to_string())
    }).and_then(|s|js_sys::JSON::parse(&s))
}
#[wasm_bindgen(js_name=folioRibbon)]
pub fn folio_ribbon(tab:&str)->Result<(),JsValue>{
    use deckcraft_ui_egui::ribbon;
    with(|editor,ctx|{
        let app=&mut editor.app;
        if tab=="@hide" { app.ui.ribbon_collapsed=true; }
        else if tab=="@show" { app.ui.ribbon_collapsed=false; }
        else if ribbon::TABS.contains(&tab)||ribbon::contextual(app).contains(&tab) {
            app.ui.tab=tab.to_string();
            app.ui.ribbon_collapsed=false;
        } else { return Err("현재 선택한 슬라이드나 개체에 맞는 도구를 선택하세요.".into()); }
        app.backstage=None;
        ctx.request_repaint();
        Ok(())
    })
}
