// Web shell access for the sandboxed editor alone. Officer never passes a
// file path to the editor. Sessions here own virtual files or byte slices.
mod officer {
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;
    use serde_json::{Value,json};
    type Editor=EDITOR_TYPE;
    type Ctx=eframe::egui::Context;
    thread_local! {pub(super) static LIVE: RefCell<Option<(eframe::WebRunner,Ctx)>>=const {RefCell::new(None)};}
    fn with<T>(f:impl FnOnce(&mut Editor,&Ctx)->Result<T,String>)->Result<T,JsValue>{
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"처리 중입니다.")?;
            let (runner,ctx)=frame.as_ref().ok_or("도구를 준비하고 있습니다.")?;
            let mut shell=runner.app_mut::<Editor>().ok_or("다른 작업을 마친 뒤 다시 시도하세요.")?;
            f(&mut shell,ctx).map_err(JsValue::from)
        })
    }
    #[wasm_bindgen(js_name=officerCall)]
    pub fn call(kind:&str,id:&str,raw:&str)->Result<JsValue,JsValue>{
        if !matches!(kind,"commands"|"menus"|"state"|"run"|"menu")||id.len()>150||raw.len()>65536{return Err("명령을 확인하세요.".into());}
        let params:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
        if !params.is_object(){return Err("입력 형식을 확인하세요.".into());}
        with(|app,ctx|{
            let value=invoke(app,ctx,kind,id,params)?;
            if matches!(kind,"run"|"menu"){ctx.request_repaint();}
            Ok(value.to_string())
        }).and_then(|s|js_sys::JSON::parse(&s))
    }
    #[wasm_bindgen(js_name=officerOpen)]
    pub fn open(name:&str,bytes:Vec<u8>,place:bool)->Result<(),JsValue>{
        if name.is_empty()||name.len()>240||name.starts_with('.')||name.contains(['/',':','\\','\0'])||bytes.is_empty()||bytes.len()>512*1024*1024{
            return Err("파일 이름이나 크기를 확인하세요.".into());
        }
        with(|app,ctx|{load(app,ctx,name,bytes,place)?;ctx.request_repaint();Ok(())})
    }
    #[wasm_bindgen(js_name=officerExport)]
    pub fn export(format:&str)->Result<Vec<u8>,JsValue>{
        with(|app,ctx|{
            let data=capture(app,ctx,format)?;
            if data.is_empty()||data.len()>512*1024*1024{return Err("파일이 비어 있거나 크기가 512MB를 넘습니다.".into());}
            Ok(data)
        })
    }
    // TOOL_METHODS
}
