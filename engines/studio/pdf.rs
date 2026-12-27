// Update only the fallback locale. A language selected in this editor wins.
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|editor,ctx|{
        use pdfcraft_ui_egui::{i18n,FOLIO_ENGLISH};
        FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        i18n::set_current(i18n::Lang::from_pref(&editor.language));
        ctx.request_repaint();
        Ok(())
    })
}

fn integer(value:&Value,key:&str,min:u64,max:u64)->Result<usize,String>{
    value[key].as_u64().filter(|n| (min..=max).contains(n)).map(|n|n as usize)
        .ok_or_else(||format!("{} 값을 {}에서 {} 사이로 입력하세요.",key,min,max))
}
fn invoke(app:&mut Editor,ctx:&Ctx,kind:&str,id:&str,p:Value)->Result<Value,String>{
    let active=app.active_ids().map(|(_,id)|id);
    let paste=kind=="commands"&&app.folio_image_target(ctx).is_some()&&app.can_paste_image();
    let docs=app.session.docs();
    let doc=active.and_then(|id|app.session.get(id));
    match kind {
        "commands"=>{
            let mut rows=app.commands()["commands"].take();
            if let Some(list)=rows.as_array_mut(){
                list.retain(|v|v["id"]!="ui.panel");
                for (command,ko,en,enabled,params) in [
                    ("edit.pasteImage","복사한 그림 붙여넣기","Paste copied image",paste,"{}"),
                    ("page.blank","빈 PDF 만들기","Create blank PDF",true,"{width, height, count}"),
                    ("page.copyRange","범위를 새 PDF로 추출","Extract pages to a new PDF",active.is_some(),"{first, last}"),
                    ("page.compareCopy","두 PDF의 본문 차이 표시","Compare text in two PDFs",active.is_some()&&docs.len()>=2,"{}")
                ]{
                    let label=if pdfcraft_ui_egui::folio_english(){en}else{ko};
                    list.push(json!({"id":command,"label":label,"enabled":enabled,"params":params}));
                }
            }
            Ok(rows)
        }
        "menus"=>Ok(json!([])),
        "state" if id=="view"=>{
            let view=app.active.and_then(|i|app.views.get(i)).ok_or("PDF를 먼저 여세요.")?;
            let page=view.current();
            let rect=|r:eframe::egui::Rect| [r.min.x,r.min.y,r.width(),r.height()];
            Ok(json!({"page":page+1, "viewport":rect(view.viewport_rect()),
                "pageRect":view.page_screen_rect(page).map(rect),
                "firstPageVisible":view.page_screen_rect(0).is_some(),
                "selectedFields":view.session.prepare.names().len()}))
        }
        "state"=>Ok(json!({"active":active.is_some(),"count":docs.len(),"name":doc.map(|d|&d.name),
            "uiLanguage":pdfcraft_ui_egui::i18n::current().code(),
            "closePending":app.folio_close_pending(),
            "documentId":active.map(|id|id.0),"tabs":docs.iter().zip(app.session.autosave_docs()).map(|(d,(_,rev,_))|json!({
                "id":d.id.0,"name":d.name,"dirty":d.dirty,"revision":rev})).collect::<Vec<_>>(),
            "pages":doc.map(|d|d.info.pages.len()),"dirty":docs.iter().any(|d|d.dirty),
            "revision":app.session.autosave_docs().find(|(id,_,_)|Some(*id)==active).map(|(_,rev,_)|rev)})),
        "run"=>match id{
            "edit.pasteImage"=>{
                if app.folio_image_target(ctx).is_none() || !app.can_paste_image() {
                    return Err("PDF에서 그림을 먼저 복사하세요.".into());
                }
                let page=app.views.get(app.active.ok_or("PDF를 먼저 여세요.")?)
                    .ok_or("페이지를 선택하세요.")?.current();
                if !app.folio_paste_cached(ctx){return Err("그림을 붙여넣지 못했습니다.".into());}
                Ok(json!({"page":page+1}))
            }
            "page.blank"=>{
                let count=integer(&p,"count",1,500)?;
                let size=|key:&str|p[key].as_f64().filter(|v|(10.0..=1500.0).contains(v)).map(|v|v*72.0/25.4)
                    .ok_or_else(||"용지 크기를 확인하세요.".to_string());
                let bytes=app.session.create_blank(size("width")?,size("height")?,count).map_err(|e|e.to_string())?;
                app.open_bytes(ctx,"빈 문서.pdf",None,(*bytes).clone())?;
                Ok(json!({"pages":count}))
            }
            "page.copyRange"=>{
                let doc=doc.ok_or("PDF를 여세요.")?;
                let n=doc.info.pages.len() as u64;
                let first=integer(&p,"first",1,n)?;
                let last=integer(&p,"last",first as u64,n)?;
                let pages:Vec<usize>=(first-1..last).collect();
                let output=app.session.extract(doc.id,&pages).map_err(|e|e.to_string())?;
                app.open_bytes(ctx,&format!("추출 {first}-{last}.pdf"),None,(*output).clone())?;
                Ok(json!({"pages":pages.len()}))
            }
            "page.compareCopy"=>{
                let doc=doc.ok_or("변경한 PDF를 여세요.")?;
                let old=docs.iter().rev().find(|d|d.id!=doc.id).ok_or("먼저 원본을 연 뒤 변경한 PDF를 여세요.")?.id;
                let bytes=app.session.save_bytes(doc.id).map_err(|e|e.to_string())?;
                app.open_bytes(ctx,"본문 변경 표시.pdf",None,(*bytes).clone())?;
                let copy=app.active_ids().ok_or("비교용 사본을 만들지 못했습니다.")?.1;
                let count=app.session.officer_mark_changes(old,copy,&[],pdfcraft_ui_egui::i18n::current().code()=="ko").map_err(|e|e.to_string())?;
                Ok(json!({"changes":count}))
            }
            _=>app.command(ctx,id)
        },
        _=>Err("명령을 선택하세요.".into())
    }
}
fn load(app:&mut Editor,ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    app.open_bytes(ctx,name,None,bytes)
}
fn capture(app:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    if let Some(raw)=format.strip_prefix("recovery:"){
        let number=raw.parse::<u64>().map_err(|_|"문서 식별자를 확인하세요.")?;
        let doc=app.session.docs().iter().find(|d|d.id.0==number).ok_or("복구할 문서가 닫혔습니다.")?;
        let snapshot=app.session.recovery_snapshot(doc.id).ok_or("복구용 문서를 만들 수 없습니다.")?;
        return Ok((*snapshot.bytes).clone());
    }
    let id=if let Some(raw)=format.strip_prefix("tab:"){
        let number=raw.parse::<u64>().map_err(|_|"문서 식별자를 확인하세요.")?;
        app.session.docs().iter().find(|d|d.id.0==number).ok_or("보관할 문서가 닫혔습니다.")?.id
    }else{
        if format!="pdf"{return Err("PDF 형식으로 내보내세요.".into());}
        app.active_ids().ok_or("PDF를 먼저 여세요.")?.1
    };
    let bytes=app.session.save_bytes(id).map_err(|e|e.to_string())?;
    app.session.check_save(id,&bytes).map_err(|e|e.to_string())?;
    Ok((*bytes).clone())
}
// Use the editor's normal focus and save-confirmation path for host document tabs.
#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    if !matches!(action,"select"|"close"|"files")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
        return Err("탭 작업을 확인하세요.".into());
    }
    let id=token as u64;
    with(|editor,ctx|{
        let pos=editor.views.iter().position(|v|v.id.0 as u64==id).ok_or("PDF가 닫혔습니다.")?;
        if action=="close"{
            // The close guard already adjusts the active index. Keep the
            // current PDF visible when closing a different document.
            if editor.session.docs().len()>1{editor.request_close_tab(ctx,pos);}
        }else{
            editor.active=Some(pos);
            editor.combine_tab.focused=false;
        }
        ctx.request_repaint();
        Ok(())
    })
}

#[wasm_bindgen(js_name=folioMode)]
pub fn folio_mode(action:&str)->Result<String,JsValue>{
    use pdfcraft_ui_egui::Mode;
    with(|app,ctx|{
        let next=match action{
            ""=>None,"all"=>Some(Mode::AllTools),"edit"=>Some(Mode::Edit),
            "convert"=>Some(Mode::Convert),"sign"=>Some(Mode::Sign),"read"=>Some(Mode::Read),
            "file.properties"|"view.palette"|"print.dialog"=>{
                if !app.execute(ctx,action){return Err("현재 PDF에서 사용할 수 없는 도구입니다.".into());}
                None
            }
            _=>return Err("PDF 작업 모드를 확인하세요.".into())
        };
        if let Some(mode)=next{app.switch_mode(ctx,mode,true);}
        if !action.is_empty(){ctx.request_repaint();}
        Ok(match app.mode{
            Mode::AllTools=>"all",Mode::Edit=>"edit",Mode::Read=>"read",
            Mode::Convert=>"convert",Mode::Sign=>"sign"
        }.to_owned())
    })
}

// Only the bytes in a paste event, scoped to this editor. Do not ask for
// clipboard access or take an external file path.
#[wasm_bindgen(js_name=folioPdfPasteTarget)]
pub fn paste_target()->Result<String,JsValue>{
    with(|app,ctx| Ok(app.folio_image_target(ctx).unwrap_or_default()))
}

#[wasm_bindgen(js_name=folioPdfPasteImage)]
pub fn paste_image(target:&str,bytes:Vec<u8>)->Result<(),JsValue>{
    with(|app,ctx|{
        app.folio_paste_bitmap(ctx,target,&bytes)?;
        ctx.request_repaint();
        Ok(())
    })
}
