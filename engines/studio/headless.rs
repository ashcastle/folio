// The CLI passes typed recipes and bytes only. No browser, window or live document.
#[cfg(target_arch="wasm32")]
mod officer_cli {
    use wasm_bindgen::prelude::*;
    use serde_json::Value;
    use TOOLcraft_engine as engine;
    #[wasm_bindgen(js_name=officerHeadless)]
    pub fn headless(input:&str,source:&[u8],raw:&str,format:&str)->Result<Vec<u8>,JsValue>{
        let steps:Vec<Value>=serde_json::from_str(raw).map_err(|_|"명령 목록을 확인하세요.")?;
        if steps.len()>64 || source.len()>64*1024*1024 {return Err("작업이 너무 큽니다.".into());}
        run(input,source,steps,format).map_err(|s|s.into())
    }
    fn run(input:&str,source:&[u8],steps:Vec<Value>,format:&str)->Result<Vec<u8>,String>{
        // SESSION
    }
}
