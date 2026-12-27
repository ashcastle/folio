use anicraft_engine::{self as engine,Session,vfs};
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|app,ctx|{
        crate::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        app.folio_apply_language();
        ctx.request_repaint();
        Ok(())
    })
}
#[wasm_bindgen(js_name=officerState)]
pub fn state()->Result<JsValue,JsValue>{call("state","","{}")}
fn invoke(app:&mut Editor,_ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    match kind {
        "state"=>Ok(json!({"uiLanguage":crate::i18n::code(),"active":true,"name":app.save_suggestion(),"dirty":crate::tabs::any_dirty(app),"frame":app.s.frame,
            "closePending":app.tabs.closing.is_some(),
            "workspace":{"id":app.tabs.active_id(),"items":crate::tabs::infos(app).iter().map(|d|
                json!({"id":d.id,"name":d.name,"dirty":d.dirty})).collect::<Vec<_>>() }})),
        "commands"=>Ok(Value::Array(engine::commands().iter().map(|c|{
            let mut row=c.to_json();
            row["menu"]=json!(c.menu.split('/').filter(|s|!s.is_empty()).collect::<Vec<_>>());
            row
        }).collect())),
        "menus"=>Ok(json!([])),
        "run"=>{
            crate::ink::flush(app);
            app.playing=false;
            if id=="file.new"{
                // Route palette creation through the same tab manager as Open.
                return crate::tabs::open(app,id,params)
                    .ok_or_else(||"새 애니메이션을 열 수 없습니다. 작업 상태와 크기를 확인하세요.".to_owned());
            }
            app.s.execute(id,&params).map_err(|e|e.to_string())
        }
        _=>Err("이 명령은 애니메이션 메뉴에서 선택하세요.".into())
    }
}
fn load(app:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_place:bool)->Result<(),String>{
    vfs::put(std::path::Path::new(name),bytes).map_err(|e|e.to_string())?;
    let file=matches!(name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str(),"anicraft"|"fla"|"xfl");
    app.playing=false;
    if file{
        crate::tabs::open(app,"file.open",json!({"path":name})).ok_or("애니메이션 파일을 열 수 없습니다.")?;
    }else{
        app.s.execute("file.import",&json!({"path":name})).map_err(|e|e.to_string())?;
    }
    Ok(())
}
fn capture(app:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    crate::ink::flush(app);
    if format=="anicraft"{return engine::format::to_json(&app.s.doc).map(String::into_bytes).map_err(|e|e.to_string());}
    if !matches!(format,"png"|"svg"|"gif"|"apng"|"webp"|"lottie"){return Err("이 형식으로 내보낼 수 없습니다.".into());}
    let mut snapshot=Session::new(app.s.doc.clone());
    let name=format!("Officer.{}",if format=="lottie"{"json"}else{format});
    let mut params=json!({"path":name,"confirm":true});
    if matches!(format,"png"|"svg"){params["frame"]=json!(app.s.frame);}
    let result=snapshot.execute(&format!("file.export_{format}"),&params);
    let mut files=vfs::take_written();
    result.map_err(|e|e.to_string())?;
    if files.len()!=1{return Err("내보낸 애니메이션을 확인하세요.".into());}
    Ok(files.remove(0).1)
}

#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|app,ctx|{
        if app.tabs.closing.is_some(){return Err("열려 있는 저장 창을 먼저 닫으세요.".into());}
        let tabs=crate::tabs::infos(app);
        if !tabs.iter().any(|d|d.id==id){return Err("문서가 닫혔습니다.".into());}
        if action=="close"&&tabs.len()>1{crate::tabs::close(app,vec![id]);}
        else if !crate::tabs::activate_id(app,id){return Err("현재 동작을 마친 뒤 전환하세요.".into());}
        ctx.request_repaint();
        Ok(())
    })
}
