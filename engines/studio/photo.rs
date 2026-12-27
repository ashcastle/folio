// Appended to the pinned web shell by adapt.py. Only the isolated frame
// holds this handle. There is no socket, remote control server or native IO.
mod officer {
    use super::{WebShell, PoisonError};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;

    thread_local! {
        pub(super) static LIVE: RefCell<Option<(eframe::WebRunner, egui::Context)>> = const {RefCell::new(None)};
    }
    fn with<T>(f:impl FnOnce(&mut WebShell, &egui::Context) -> Result<T, String>) -> Result<T,JsValue> {
        LIVE.with(|slot| {
            let frame=slot.try_borrow().map_err(|_| "사진을 편집 중입니다.")?;
            let (runner,ctx)=frame.as_ref().ok_or("사진 편집기를 준비하고 있습니다.")?;
            let mut shell=runner.app_mut::<WebShell>().ok_or("사진 처리가 끝나면 다시 시도하세요.")?;
            f(&mut shell,ctx).map_err(JsValue::from)
        })
    }
    // The frame supplies the system locale. Resolve the saved preference
    // exactly as the next drawing pass does, without a prefs or document edit.
    #[wasm_bindgen(js_name = officerSetLanguage)]
    pub fn set_language(english: bool) -> Result<(), JsValue> {
        with(|shell, ctx| {
            use photocraft_ui_egui::i18n;
            if !english && i18n::Lang::from_code("ko").is_none() {
                return Err("Korean photo editor resources are unavailable.".into());
            }
            photocraft_doc::folio_set_english(english);
            i18n::sync_context(ctx, &shell.app.session.prefs().interface.language);
            ctx.request_repaint();
            Ok(())
        })
    }
    // Wake the WebGL / WebGPU surface without faking user input, a
    // language change, a selection or a document edit.
    #[wasm_bindgen(js_name = officerRepaint)]
    pub fn repaint() -> Result<(), JsValue> {
        with(|_, ctx| {
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name = officerOpen)]
    pub fn open(name:String, bytes:Vec<u8>, place:bool)->Result<(),JsValue>{
        with(|shell,ctx|{
            if bytes.is_empty() || bytes.len()>512*1024*1024{return Err("사진 파일 크기를 확인하세요.".into());}
            if place {
                let target=shell.app.session.active().ok_or("사진을 먼저 열어 주세요.")?.doc.id;
                let mut files=shell.place_inbox.lock().unwrap_or_else(PoisonError::into_inner);
                let used=files.iter().fold(0usize,|n,(_,_,b)|n.saturating_add(b.len()));
                if !photocraft_ui_egui::file_open::place_inbox_takes(files.len(),used,bytes.len()){
                    return Err("새 레이어를 넣을 공간이 부족합니다.".into());
                }
                files.push((target,name,bytes));
            } else {
                let mut files=shell.inbox.lock().unwrap_or_else(PoisonError::into_inner);
                if files.len()>=32 || files.iter().fold(bytes.len(),|n,(_,b)|n.saturating_add(b.len()))>512*1024*1024 {
                    return Err("다른 사진을 불러오는 동안 잠시 기다려 주세요.".into());
                }
                files.push((name,bytes));
            }
            ctx.request_repaint();
            Ok(())
        })
    }
    // The host owns the document tabs. Report what painting actually
    // affects, without adding display text to the name used at save time.
    fn paint_target(app:&photocraft_ui_egui::PhotocraftApp)->Option<&'static str>{
        use photocraft_engine::channel_cmds::ChannelTarget;
        let st=app.session.active()?;
        match photocraft_ui_egui::canvas::paint_target(app).as_str(){
            Some("quickMask")=>Some("quickMask"),
            Some("filterMask")=>Some("filterMask"),
            Some("mask")=>Some("layerMask"),
            _=>match st.channel_view.target {
                ChannelTarget::Alpha(_)=>Some("alpha"),
                ChannelTarget::Color(_)=>Some("color"),
                ChannelTarget::VectorMask=>Some("vectorMask"),
                _=>None
            }
        }
    }
    #[wasm_bindgen(js_name = officerCall)]
    pub fn call(kind:&str, id:&str, raw:&str)->Result<JsValue,JsValue>{
        with(|shell,ctx|{
            let app=&mut shell.app;
            let data=match kind {
                "state"=>json!({
                    "uiLanguage":photocraft_ui_egui::i18n::current().code(),
                    "dirty":app.has_unsaved_work(), "count":app.session.documents().len(),
                    "closePending":photocraft_ui_egui::discard_ui::pending_command(app).is_some_and(|(id,_)|id=="file.close"),
                    "workspace":{"id":app.session.active().map(|s|s.doc.id.0),"paintTarget":paint_target(app),
                        "items":app.session.documents().iter().map(|d|
                            json!({"id":d.doc.id.0,"name":d.doc.name,"dirty":d.is_dirty()})).collect::<Vec<_>>()},
                    "active":app.session.active().map(|st|json!({"id":st.doc.id.0,"name":st.doc.name,"width":st.doc.size.width,"height":st.doc.size.height,
                         "revision":st.revision,"dirty":st.is_dirty()}))
                }),
                "commands"=>app.run("command.list",json!({}))?,
                "menus"=>photocraft_ui_egui::menus::officer_rows(app,ctx),
                "run"|"menu"=>{
                    if raw.len()>65536 || id.len()>150 {return Err("명령이 너무 깁니다.".into());}
                    let params:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
                    if !params.is_object(){return Err("명령의 입력값을 확인하세요.".into());}
                    let result=photocraft_ui_egui::menus::officer_run(app,ctx,id,params,kind=="menu");
                    ctx.request_repaint();
                    result?
                }
                _=>return Err("지원하지 않는 편집 명령입니다.".into())
            };
            Ok(data.to_string())
        }).and_then(|s| js_sys::JSON::parse(&s))
    }
    #[wasm_bindgen(js_name=officerWorkspace)]
    pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
        if !matches!(action,"select"|"close")||token<0.0||token.fract()!=0.0||token>9007199254740991.0{
            return Err("탭 작업을 확인하세요.".into());
        }
        with(|shell,ctx|{
            let app=&mut shell.app;
            let docs=app.session.documents();
            let pos=docs.iter().position(|d|d.doc.id.0 as u64==token as u64).ok_or("사진이 닫혔습니다.")?;
            if action=="close"&&docs.len()<=1{return Err("마지막 탭은 창에서 닫아 주세요.".into());}
            photocraft_ui_egui::canvas::folio_tab(app,ctx,pos,action=="close");
            ctx.request_repaint();
            Ok(())
        })
    }
    // Grab the document itself, before zooming, compositing the chrome or
    // adding the checkerboard. This must never change the Save path/dirty bit.
    #[wasm_bindgen(js_name = officerExport)]
    pub fn export(format:&str)->Result<Vec<u8>,JsValue>{
        with(|shell,_ctx|{
            let st=shell.app.session.active().ok_or("사진을 먼저 열어 주세요.")?;
            if !matches!(format,"png"|"jpg"|"psd"|"pcraft"|"webp"|"tiff"|"ora"){
                return Err("지원하지 않는 내보내기 형식입니다.".into());
            }
            let doc=&st.doc;
            let image=photocraft_io::export(doc,&format!("Officer.{format}"),&photocraft_io::ExportOptions::default()).map_err(|e|e.to_string())?;
            if image.bytes.is_empty() || image.bytes.len()>512*1024*1024 {return Err("내보낸 파일의 크기가 허용 범위를 벗어났습니다.".into());}
            Ok(image.bytes)
        })
    }
}
