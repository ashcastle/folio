use gridcraft_ui_egui::control::{handle,Outcome};
use gridcraft_engine::io;
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|editor,ctx|{
        use gridcraft_ui_egui::i18n::{self,Language};
        let app=&mut editor.app;
        if app.folio_follow_language {
            app.folio_apply_language(if english { Language::En } else { Language::Ko });
        }
        i18n::set_current(ctx,app.ui.language);
        ctx.request_repaint();
        Ok(())
    })
}
fn invoke(shell:&mut Editor,ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.app;
    let s=&app.session;
    let (method,args)=match kind{
        "commands"=>("engine.commands",json!({})),
        "menus"=>return Ok(json!([])),
        "state"=>return Ok(json!({"active":s.active().is_some(),"name":s.active().map(|d|&d.title),"count":s.documents().len(),
            "uiLanguage":app.ui.language.code(),"closePending":app.dialog.as_ref().is_some_and(|d| matches!(d.name.as_str(),"saveChanges"|"saveLoss"))
                || app.macros.editor.as_ref().is_some_and(|e|e.then_close.is_some()),
            "documentId":s.active().map(|d|d.uid),
            "tabs":s.documents().iter().map(|d|json!({"id":d.uid,"name":d.title,"dirty":d.is_dirty(),"revision":d.revision})).collect::<Vec<_>>(),
            "dirty":s.documents().iter().any(|d|d.is_dirty()),"revision":s.active().map(|d|d.revision)})),
        "run"=>("engine.execute",json!({"command":id,"params":params})),
        _=>return Err("명령을 선택하세요.".into())
    };
    let Outcome::Done(mut out)=handle(app,ctx,method,&args) else{return Err("다른 명령을 선택하세요.".into())};
    if out["ok"]!=true{return Err(out["error"].as_str().unwrap_or("명령 실행 실패").into());}
    Ok(out["result"].take())
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let app=&mut shell.app;
    let info=app.run("file.open",json!({"name":name,"base64":io::base64_encode(&bytes)}))?;
    app.backstage=None;
    app.show_open_warnings(&info);
    app.after_engine();
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let tab=format.strip_prefix("tab:");
    let format=if tab.is_some(){"xlsx"}else{format};
    if !matches!(format,"xlsx"|"csv"|"tsv"|"json"|"html"){return Err("통합 문서 내보내기 형식을 확인하세요.".into());}
    let session=&shell.app.session;
    let doc=if let Some(raw)=tab{
        let id=raw.parse::<u64>().map_err(|_|"문서 식별자를 확인하세요.")?;
        session.documents().iter().find(|d|d.uid==id)
    }else{session.active()}.ok_or("통합 문서를 여세요.")?;
    io::save_bytes(&doc.wb,&format!("Officer.{format}")).map_err(|e|e.to_string())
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
        if !app.commit_edit(0,0,false,false){return Err("셀의 입력값을 확인하세요.".into());}
        if matches!(action,"files"|"properties"|"templates"){
            use gridcraft_ui_egui::backstage::{Backstage,Page};
            app.chrome.file_tab=true;
            app.backstage=Some(Backstage::new(match action{"files"=>Page::Print,"properties"=>Page::Info,_=>Page::New}));
        }else{
            let pos=app.session.documents().iter().position(|d|d.uid as u64==id).ok_or("통합 문서가 닫혔습니다.")?;
            app.session.set_active(pos);
            app.backstage=None;
            if action=="close"&&app.session.documents().len()>1{app.run_or_alert("file.close",json!({}));}
        }
        ctx.request_repaint();
        Ok(())
    })
}


// Only the selected command groups are painted by egui. The Folio window
// owns the menu strip and receives the exact live set of contextual tools.
#[wasm_bindgen(js_name=folioRibbonState)]
pub fn folio_ribbon_state()->Result<JsValue,JsValue>{
    use gridcraft_ui_egui::ribbon;
    with(|editor,_|{
        let app=&editor.app;
        let mut tabs=ribbon::TABS.to_vec();
        tabs.extend(ribbon::contextual_tabs(app));
        Ok(json!({"tabs":tabs,"active":app.ui.ribbon_tab,"collapsed":app.ui.ribbon_collapsed,
            "backstage":app.backstage.is_some(),"status":app.ui.status_bar}).to_string())
    }).and_then(|s|js_sys::JSON::parse(&s))
}
#[wasm_bindgen(js_name=folioRibbon)]
pub fn folio_ribbon(tab:&str)->Result<(),JsValue>{
    use gridcraft_ui_egui::ribbon;
    with(|editor,ctx|{
        let app=&mut editor.app;
        if tab=="@hide" { app.ui.ribbon_collapsed=true; }
        else if tab=="@show" { app.ui.ribbon_collapsed=false; }
        else if ribbon::TABS.contains(&tab)||ribbon::contextual_tabs(app).contains(&tab) {
            app.ui.ribbon_tab=tab.to_string();
            app.ui.ribbon_collapsed=false;
        } else { return Err("현재 선택한 셀이나 개체에 맞는 도구를 선택하세요.".into()); }
        app.backstage=None;
        ctx.request_repaint();
        Ok(())
    })
}
