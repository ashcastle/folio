// Update only the fallback locale. A language selected in this editor wins.
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|editor,ctx|{
        use wordcraft_ui_egui::{i18n,FOLIO_ENGLISH};
        FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        i18n::apply_language(i18n::Lang::from_pref(&editor.app.ui.language));
        ctx.request_repaint();
        Ok(())
    })
}

use wordcraft_engine::{cmd::insert::base64_encode,io};
fn invoke(shell:&mut Editor,_ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.app;
    let s=&app.session;
    match kind{
        "commands"=>{
            let mut rows:Vec<Value>=s.registry.all().iter().map(|c|json!({
                "id":c.id,"label":c.label,"location":c.location,"shortcut":c.shortcut,"params":c.params,
                "enabled":s.why_disabled(c.id).is_none()
            })).collect();
            rows.extend(wordcraft_ui_egui::printing::commands(app));
            Ok(Value::Array(rows))
        }
        "menus"=>Ok(json!([])),
        "state"=>{
            let docs=s.documents();
            Ok(json!({"active":true,"name":docs.iter().find(|d|d.active).map(|d|&d.title),"count":docs.len(),"revision":s.rev(),
            "uiLanguage":wordcraft_ui_egui::i18n::current().code(),
                "closePending":app.folio_close_pending(),
                "documentId":s.document_id(),"tabs":docs.iter().map(|d|json!({"id":d.id,"name":d.title,"dirty":d.dirty,
                    "revision":s.officer_document(d.id).map(|(_,rev)|rev)})).collect::<Vec<_>>(),
                "dirty":s.dirty||docs.iter().any(|d|d.dirty)}))
        }
        "run"=>app.execute(id,params),
        _=>Err("명령을 선택하세요.".into())
    }
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    shell.app.open_from_platform(name,Some(&base64_encode(&bytes)))?;
    // Only a successfully loaded host file is a stable starting point.
    // Templates and edits restored from a dirty session still need saving.
    if !wordcraft_ui_egui::documents::is_word_template(name) && !shell.app.session.dirty {
        shell.app.session.mark_saved(None);
    }
    shell.app.ui.backstage=false;
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    if let Some(raw)=format.strip_prefix("tab:"){
        let id=raw.parse::<u64>().map_err(|_|"문서 식별자를 확인하세요.")?;
        let (doc,_)=shell.app.session.officer_document(id).ok_or("닫혔거나 암호로 보호된 문서는 보관할 수 없습니다.")?;
        return io::save_bytes("Officer.docx",doc);
    }
    if !matches!(format,"docx"|"txt"|"html"|"odt"|"md"|"rtf"|"pdf"|"png"){return Err("문서 내보내기 형식을 확인하세요.".into());}
    io::save_bytes(&format!("Officer.{format}"),&shell.app.session.doc)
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
        if matches!(action,"files"|"properties"|"templates") {
            app.ui.backstage_page=match action{"files"=>"print","properties"=>"info",_=>"new"}.into();
            app.ui.backstage=true;
        }else{
            let docs=app.session.documents();
            let key=docs.iter().find(|d|d.id==id).ok_or("문서가 닫혔습니다.")?.id;
            let count=docs.len();
            app.show_document(key)?;
            app.ui.backstage=false;
            if action=="close"&&count>1{app.run("file.close",json!({}))?;}
        }
        ctx.request_repaint();
        Ok(())
    })
}

#[wasm_bindgen(js_name=folioRibbonState)]
pub fn folio_ribbon_state()->Result<JsValue,JsValue>{
    with(|editor,_|{
        let app=&editor.app;
        let tabs=wordcraft_ui_egui::ribbon::folio_groups(app);
        Ok(json!({"tabs":tabs,"active":app.ui.tab,"collapsed":app.ui.ribbon_collapsed,
            "backstage":app.ui.backstage,"status":true}).to_string())
    }).and_then(|s|js_sys::JSON::parse(&s))
}
#[wasm_bindgen(js_name=folioRibbon)]
pub fn folio_ribbon(tab:&str)->Result<(),JsValue>{
    with(|editor,ctx|{
        let app=&mut editor.app;
        if tab=="@comments" { app.run("view.commentsPane",json!({}))?; }
        else if tab=="@track" || tab=="@edit" {app.run("review.trackChanges",json!({"value":tab=="@track"}))?;}
        else{
            let collapse=tab=="@hide";
            if !collapse&&tab!="@show"{
                if !wordcraft_ui_egui::ribbon::folio_groups(app).iter().any(|v|v==tab){return Err("현재 문서의 도구를 다시 선택하세요.".into());}
                app.ui.tab=tab.to_string();
            }
            if app.ui.ribbon_collapsed!=collapse{app.run("ui.collapseRibbon",json!({}))?;}
        }
        app.ui.backstage=false;
        ctx.request_repaint();
        Ok(())
    })
}
