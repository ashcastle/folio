use vectorcraft_engine::cmd::fileio;
use vectorcraft_ui_egui::{control,menus,unsaved,VectorcraftApp};
use vectorcraft_ui_egui::i18n::{self,LangExt};
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|shell,ctx|{
        let app=editor(shell)?;
        vectorcraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        // ui_language also respects an open Preferences preview.
        i18n::set_current(app.ui_language());
        ctx.request_repaint();
        Ok(())
    })
}
fn editor(shell:&mut Editor)->Result<&mut VectorcraftApp,String>{
    shell.app.as_mut().ok_or_else(||"그래픽을 다시 준비하고 있습니다.".into())
}
fn invoke(shell:&mut Editor,_ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=editor(shell)?;
    let s=&app.session;
    match kind {
        "commands"=>Ok(control::all_commands(app)),
        "menus"=>Ok(json!([])),
        "state"=>Ok(json!({"active":s.active().is_some(),"count":s.documents().len(),"uiLanguage":app.ui_language().code(),
            "closePending":unsaved::folio_close_pending(app),
            "workspace":{"id":s.active().map(|d|d.uid),"items":s.documents().iter().map(|d|
                json!({"id":d.uid,"name":d.title(),"dirty":unsaved::has_unsaved_changes(app,d)})).collect::<Vec<_>>()},
            "dirty":unsaved::any_dirty(app),
            "name":s.active().and_then(|d|d.path.as_ref()),"revision":s.active().map(|d|d.revision)})),
        "run"=>{menus::check_params(s,id,&params)?;app.run(id,params)}
        _=>Err("이 명령은 편집기 메뉴에서 선택하세요.".into())
    }
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let app=editor(shell)?;
    fileio::open_bytes(&mut app.session,name,&bytes,None).map_err(|e|e.to_string())?;
    let _=app.run("view.fitArtboard",json!({}));
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let st=editor(shell)?.session.active().ok_or("아트보드를 먼저 여세요.")?;
    if !matches!(format,"vectorcraft"|"png"|"svg"|"pdf"|"ai"|"eps"|"dxf"|"jpg"){return Err("지원하지 않는 벡터 내보내기 형식입니다.".into());}
    let format=fileio::format_for_name(&format!("Officer.{format}")).ok_or("형식을 확인하세요.")?;
    fileio::encode(&st.doc,format.id,&json!({})).map_err(|e|e.to_string())
}

#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|shell,ctx|{
        let app=editor(shell)?;
        let docs=&app.session.documents();
        let pos=docs.iter().position(|d|d.uid==id).ok_or("문서가 닫혔습니다.")?;
        if action=="close"&&docs.len()<=1{return Err("마지막 탭은 창에서 닫아 주세요.".into());}
        if action=="close"{
            unsaved::folio_close(app,pos)?;
        }else{
            vectorcraft_ui_egui::folio_activate(app,pos);
        }
        ctx.request_repaint();
        Ok(())
    })
}
