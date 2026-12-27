use figcraft_ui_egui::control;
use base64::{Engine,engine::general_purpose::STANDARD};

#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|shell,ctx|{
        figcraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        shell.fig.folio_sync_language();
        ctx.request_repaint();
        Ok(())
    })
}

// Read only the selected frame. Labels and examples are shown in the local
// column mapper. The entire graphic, paths and other pages never leave the frame.
#[wasm_bindgen(js_name=officerTemplate)]
pub fn template()->Result<JsValue,JsValue>{
    with(|shell,_|{
        let s=&shell.fig.session;
        let Ok(doc)=s.doc() else{return Ok("null".into());};
        let selection=s.selection();
        let [id]=selection.as_slice() else{return Ok("null".into());};
        let Some(frame)=doc.node(*id).filter(|n|n.kind.is_frame_like())else{return Ok("null".into());};
        let mut fields=Vec::new();
        for key in doc.subtree(*id){
            let Some(layer)=doc.node(key)else{continue};
            if let Some(text)=layer.kind.text(){
                fields.push(json!({"name":layer.name,"example":text.characters.chars().take(130).collect::<String>(),
                    "fit":!matches!(text.auto_resize,figcraft_engine::doc::TextAutoResize::WidthAndHeight),
                    "multiline":text.characters.contains('\n')}));
                if fields.len()>200{return Err("텍스트 레이어가 200개 이하인 프레임을 선택하세요.".into());}
            }
        }
        Ok(json!({"id":id.0,"name":frame.name,"fields":fields,"width":frame.width,"height":frame.height,
            "revision":s.ds().map_err(|e|e.to_string())?.revision}).to_string())
    }).and_then(|s|js_sys::JSON::parse(&s))
}
#[wasm_bindgen(js_name=officerCopyExport)]
pub fn copy_export(id:f64,format:&str)->Result<Vec<u8>,JsValue>{
    with(|shell,_|{
        if !(1.0..=9007199254740991.0).contains(&id)||id.fract()!=0.0||!matches!(format,"png"|"jpg"|"svg"|"pdf"){
            return Err("내보내기 옵션을 확인하세요.".into());
        }
        let s=&mut shell.fig.session;
        let params=json!({"ids":[id as u64],"format":format});
        let out=s.execute("file.export",&params).map_err(|e|e.to_string())?;
        let data=out["data"].as_str().ok_or("프레임을 내보낼 수 없습니다.")?;
        if data.is_empty()||data.len()>90*1024*1024{return Err("프레임 하나의 크기가 64MB를 넘습니다.".into());}
        STANDARD.decode(data).map_err(|e|e.to_string())
    })
}
fn invoke(shell:&mut Editor,ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.fig;
    match kind{
        "commands"=>control::handle(app,ctx,"engine.commands",&json!({})),
        "menus"=>Ok(json!([])),
        "state"=>{
            let s=&app.session;
            let active=s.ds().ok();
            Ok(json!({"active":active.is_some(),"count":s.docs.len(),"uiLanguage":figcraft_ui_egui::i18n::current_code(),
            "opening":!app.ui.pending_opens.is_empty(),
            "closePending":app.ui.close_tab.is_some(),
            "workspace":{"id":active.map(|d|d.uid),"items":s.docs.iter().map(|d|
                json!({"id":d.uid,"name":app.folio_display_name(d),"dirty":d.is_dirty()})).collect::<Vec<_>>()},"dirty":s.docs.iter().any(|d|d.is_dirty()),
                "name":active.map(|d|app.folio_display_name(d)),"revision":active.map(|d|d.revision)}))
        }
        "run"=>control::handle(app,ctx,"engine.execute",&json!({"command":id,"params":params})),
        _=>Err("해당 메뉴는 직접 선택하세요.".into())
    }
}
fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let read:figcraft_ui_egui::ReadFuture=Box::pin(std::future::ready(Ok(bytes)));
    let source=name.to_owned();
    shell.fig.ui.pending_opens.push(figcraft_ui_egui::pending_open::PendingOpen{
        label:name.to_owned(),params:json!({"name":name}),command:"file.open",target:None,read:Some(read),
        opened:Some(Box::new(move |app,uid|{
            if let Some(uid)=uid{app.folio_opened(uid,&source);}
        }))});
    Ok(())
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let s=&mut shell.fig.session;
    let ds=s.ds().map_err(|e|e.to_string())?;
    if format=="figcraft"{return figcraft_engine::cmd::file::file_bytes(ds).map_err(|e|e.to_string());}
    if !matches!(format,"pdf"|"png"|"svg"|"jpg"|"fig"){return Err("이 형식으로 내보낼 수 없습니다.".into());}
    let r=s.execute("file.export",&json!({"format":format})).map_err(|e|e.to_string())?;
    STANDARD.decode(r["data"].as_str().ok_or("내보낼 프레임을 선택하세요.")?).map_err(|e|e.to_string())
}

#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|shell,ctx|{
        let app=&mut shell.fig;
        let docs=&app.session.docs;
        let pos=docs.iter().position(|d|d.uid==id).ok_or("문서가 닫혔습니다.")?;
        if action=="close"&&docs.len()<=1{return Err("마지막 탭은 창에서 닫아 주세요.".into());}
        figcraft_ui_egui::tabs::folio_tab(app,ctx,pos,action=="close");
        ctx.request_repaint();
        Ok(())
    })
}

// These entries open the editor's own UI. File selection, replacement and
// saving still go through the host. Never accept arbitrary command names.
#[wasm_bindgen(js_name=folioDesign)]
pub fn folio_design(key:&str)->Result<(),JsValue>{
    let command=match key{
        "board"=>"file.newBoard","templates"=>"file.newFromTemplate",
        "version"=>"file.saveVersion","history"=>"file.versionHistory","branch"=>"branch.create",
        "copy"=>"file.duplicate","color"=>"file.colorProfile","reopen"=>"file.reopenClosed",
        "search"=>"app.actions","export"=>"file.export",
        "frames"=>"file.exportFramesPdf","prototype"=>"file.exportPrototypeHtml",
        "markdown"=>"file.exportMarkdown","gif"=>"motion.exportGif",
        _=>return Err("디자인 명령을 확인하세요.".into())
    };
    with(|shell,ctx|{
        figcraft_ui_egui::menus::invoke(&mut shell.fig,command);
        ctx.request_repaint();
        Ok(())
    })
}
