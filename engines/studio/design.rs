use designcraft_ui_egui::{control::{ControlRequest,Outcome,handle},ImportedFile};
use designcraft_engine::cmd;
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|shell,ctx|{
        designcraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        shell.app.ui.folio_sync_language();
        ctx.request_repaint();
        Ok(())
    })
}
fn invoke(shell:&mut Editor,ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.app;
    let s=&app.session;
    let (request,_rx)=match kind{
        "commands"=>ControlRequest::new("engine.commands",json!({})),
        "menus"=>return Ok(json!([])),
        "state"=>return Ok(json!({"uiLanguage":app.ui.folio_ui_language(),"active":s.active().is_some(),"name":s.active().and_then(|d|d.path.as_ref()),"count":s.documents().len(),
            "opening":!shell.inbox.lock().map_err(|_|"파일을 처리 중입니다.")?.is_empty(),
            "closePending":app.ui.dialog.as_ref().is_some_and(|d|matches!(d.id.as_str(),"closeDocument"|"idmlLoss")),
            "workspace":{"id":s.active().map(|d|d.uid),"items":s.documents().iter().map(|d|
                json!({"id":d.uid,"name":d.title(),"dirty":d.is_dirty()})).collect::<Vec<_>>()},
            "dirty":s.documents().iter().any(|d|d.is_dirty()),"revision":s.active().map(|d|d.revision)})),
        "run"=>ControlRequest::new("engine.execute",json!({"command":id,"params":params})),
        _=>return Err("이 항목은 편집기 메뉴에서 선택하세요.".into())
    };
    let Outcome::Done(mut out)=handle(app,ctx,&request) else{return Err("다른 명령을 선택하세요.".to_string())};
    if out["ok"]!=true{return Err(out["error"].as_str().unwrap_or("편집 명령 실행 실패").into());}
    Ok(out["result"].take())
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let request=shell.app.import_request("drop");
    shell.inbox.lock().map_err(|_|"파일을 처리 중입니다.")?.push(ImportedFile{request,name:name.to_owned(),bytes});
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let session=&mut shell.app.session;
    let doc=&session.active().ok_or("문서를 먼저 여세요.")?.doc;
    if format=="designcraft"{return cmd::file_bytes(doc).map_err(|e|e.to_string());}
    let id=match format{
        "pdf"=>"file.exportPdf","pptx"=>"file.exportPptx","epub"=>"file.exportEpub",
        _=>return Err("지원하지 않는 내보내기 형식입니다.".into())
    };
    let data=session.execute(id,&json!({})).map_err(|e|e.to_string())?;
    Ok(cmd::base64_decode(data["base64"].as_str().ok_or("파일을 만들지 못했습니다.")?))
}

#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|shell,ctx|{
        let app=&mut shell.app;
        let docs=&app.session.documents();
        let pos=docs.iter().position(|d|d.uid==id).ok_or("문서가 닫혔습니다.")?;
        if action=="close"&&docs.len()<=1{return Err("마지막 탭은 창에서 닫아 주세요.".into());}
        if action=="close"{
            designcraft_ui_egui::menus::close_document(app,Some(pos));
        }else{
            app.run("file.activate",json!({"index":pos}))?;
        }
        ctx.request_repaint();
        Ok(())
    })
}
