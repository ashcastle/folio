// The browser control interface normally queues each command until the next
// frame, then polls a timer for the response. For Officer, borrow the same
// running CAD workspace once per step and request only a single repaint.
pub(crate) mod officer {
    use super::Shell;
    use cadcraft_ui_egui::{ControlRequest,control::{handle,Outcome}};
    use serde_json::{Value,json};
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;
    // WKWebView may rotate through three WebGPU surfaces even while egui
    // is idle. A newly allocated surface has no previous drawing to show.
    // Finish a short sequence of *real* frames at the new size. No fake
    // input, CAD commands, or continuous redraws while the document is idle.
    #[derive(Default)]
    pub(super) struct SurfaceFrames {
        extent: [u32; 2],
        focused: bool,
        remaining: u8,
    }

    impl SurfaceFrames {
        pub(super) fn present(&mut self, ctx: &egui::Context) {
            let size = ctx.viewport_rect().size() * ctx.pixels_per_point();
            let extent = [size.x.round() as u32, size.y.round() as u32];
            let focused = ctx.input(|input| input.focused);
            if extent != self.extent || (focused && !self.focused) {
                self.extent = extent;
                self.remaining = 2; // this draw plus two subsequent frames
            }
            self.focused = focused;
            if !extent.contains(&0) && self.remaining > 0 {
                self.remaining -= 1;
                ctx.request_repaint();
            }
        }
    }

    thread_local! {
        pub(super) static LIVE: RefCell<Option<(eframe::WebRunner,egui::Context)>>=const {RefCell::new(None)};
    }
    thread_local! {
        pub(crate) static NOTES: RefCell<Vec<String>>=const {RefCell::new(Vec::new())};
    }
    #[wasm_bindgen(js_name=officerCadWarnings)]
    pub fn warnings()->String {
        NOTES.with(|notes|serde_json::to_string(&notes.take()).unwrap_or_else(|_|"[]".to_owned()))
    }
    #[wasm_bindgen(js_name=officerSetLanguage)]
    pub fn set_language(english:bool)->Result<(),JsValue>{
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"CAD is busy.")?;
            let (runner,ctx)=frame.as_ref().ok_or("CAD is not ready.")?;
            let mut shell=runner.app_mut::<Shell>().ok_or("CAD is busy.")?;
            // Folio supplies the system locale. An explicit CAD preference
            // still wins. Leave the command in progress and all drawings alone.
            shell.0.system_languages=vec![String::from(if english {"en"} else {"ko"})];
            shell.0.folio_sync_language();
            // Language changes can reach a stationary canvas without a resize.
            shell.5.remaining=2;
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerState)]
    pub fn state()->Result<JsValue,JsValue>{
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"도면을 처리하고 있습니다.")?;
            let (runner,_)=frame.as_ref().ok_or("도면을 준비하고 있습니다.")?;
            let shell=runner.app_mut::<Shell>().ok_or("다른 작업을 마친 뒤 다시 시도하세요.")?;
            let session=&shell.0.session;
            let active=session.docs.get(session.active);
            let items=session.docs.iter().enumerate().map(|(id,d)|
                json!({"id":id,"name":d.title,"dirty":d.is_dirty()})).collect::<Vec<_>>();
            let drawing=session.state().ok();
            js_sys::JSON::parse(&json!({"name":active.map(|d|&d.title),"dirty":session.docs.iter().any(|d|d.is_dirty()),
                "closePending":shell.0.closing.is_some(),
                "active":active.is_some(),"count":drawing.map(|d|d.doc.entity_count()),
                "uiLanguage":shell.0.language(),
                "workspace":{"id":session.active,"items":items}}).to_string())
        })
    }
    #[wasm_bindgen(js_name=officerWorkspace)]
    pub fn workspace(action:&str,index:usize)->Result<(),JsValue>{
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"도면을 처리하고 있습니다.")?;
            let (runner,ctx)=frame.as_ref().ok_or("도면을 준비하고 있습니다.")?;
            let mut shell=runner.app_mut::<Shell>().ok_or("다른 작업을 마친 뒤 다시 시도하세요.")?;
            let app=&mut shell.0;
            if app.closing.is_some(){return Err("열려 있는 저장 창을 먼저 닫으세요.".into());}
            if action!="settings" && index>=app.session.docs.len(){return Err("도면 탭을 다시 선택하세요.".into());}
            match action{
                "select"=>{app.run("document.switch",json!({"index":index})).map_err(JsValue::from)?;app.ui.start_tab=false;},
                "close" if app.session.docs.len()>1=>app.request_close(Some(index)),
                "settings"=>app.start("options"),
                _=>return Err("도면 탭 작업을 확인하세요.".into())
            }
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerCad)]
    pub fn invoke(command:&str,params:&str)->Result<JsValue,JsValue> {
        if params.len()>65536 || command.len()>150 {return Err("도면 명령이 너무 깁니다.".into());}
        let params:Value=serde_json::from_str(params).map_err(|e|e.to_string())?;
        if !params.is_object(){return Err("도면 명령의 입력값을 확인하세요.".into());}
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"처리 중입니다.")?;
            let (runner,ctx)=frame.as_ref().ok_or("도면을 준비하고 있습니다.")?;
            let mut shell=runner.app_mut::<Shell>().ok_or("다른 작업을 마친 뒤 다시 시도하세요.")?;
            let (req,_pending)=if command.is_empty(){
                ControlRequest::new("engine.commands",json!({}))
            }else{
                ControlRequest::new("engine.execute",json!({"command":command,"params":params}))
            };
            let Outcome::Done(mut answer)=handle(&mut shell.0,ctx,&req) else{return Err("도면을 불러올 수 없습니다.".into())};
            if !command.is_empty(){ctx.request_repaint();}
            if answer["ok"]!=true{return Err(answer["error"].as_str().unwrap_or("명령 실행 실패").into());}
            js_sys::JSON::parse(&answer["result"].take().to_string())
        })
    }
}
