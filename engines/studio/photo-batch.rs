// A batch has no window, current document, clipboard or implicit destination.
// Each invocation gets a disposable session. Never dispatch a file command or
// a menu from a saved sequence. Decode and run the sequence once per source.
mod officer_batch {
    use photocraft_engine::Session;
    use photocraft_io::{ImportOptions,ExportOptions,XmpEmbed};
    use serde_json::{Value,json};
    use wasm_bindgen::prelude::*;
    const MAX_PIXELS:u64=48_000_000;
    fn allowed(id:&str)->bool{
        matches!(id,
            "image.imageSize"|"image.crop"|"image.trim"|"image.imageRotation.90cw"|
            "image.imageRotation.90ccw"|"image.imageRotation.180"|"image.imageRotation.flipCanvasHorizontal"|
            "image.imageRotation.flipCanvasVertical"|"image.autoTone"|"image.autoContrast"|"image.autoColor"|
            "image.adjustments.invert"|"layer.removeBackground"|"layer.duplicate"|
            "layer.newAdjustmentLayer.hueSaturation"|"layer.newAdjustmentLayer.brightnessContrast"|
            "layer.newAdjustmentLayer.exposure"|"layer.newAdjustmentLayer.blackWhite"|
            "filter.blur.gaussianBlur"|"filter.sharpen.unsharpMask"|"layer.renameLayer"|"tools.setColors")
    }
    fn dimensions(s:&Session)->Result<(u32,u32),String>{
        let size=s.active().ok_or("사진을 열 수 없습니다.")?.doc.size;
        if size.width==0||size.height==0||u64::from(size.width)*u64::from(size.height)>MAX_PIXELS{
            return Err("일괄 처리는 한 장당 4,800만 화소까지 가능합니다.".to_string());
        }
        Ok((size.width,size.height))
    }
    fn process(name:&str,bytes:&[u8],raw:&str)->Result<js_sys::Array,String>{
        if name.len()>240||bytes.is_empty()||bytes.len()>128*1024*1024||raw.len()>65536{
            return Err("파일 이름, 사진 또는 작업 순서가 너무 큽니다.".to_string());
        }
        let input:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
        let steps=input["steps"].as_array().ok_or("작업 순서를 확인하세요.")?;
        let sizes=input["sizes"].as_array().ok_or("크기를 확인하세요.")?;
        let fmt=input["format"].as_str().ok_or("출력 형식이 없습니다.")?;
        if steps.len()>32||sizes.is_empty()||sizes.len()>4||!matches!(fmt,"png"|"jpg"|"webp"|"psd"|"pcraft"|"tiff"|"ora"){
            return Err("지원하는 순서, 크기, 형식을 선택하세요.".to_string());
        }
        let opts=ImportOptions{flat_max_pixel_bytes:256*1024*1024,psd_max_pixel_bytes:384*1024*1024,..Default::default()};
        let decoded=photocraft_io::import_with_options(name,bytes,&opts).map_err(|e|e.to_string())?;
        if decoded.preview_only{return Err("미리 보기만 있는 파일은 일괄 처리할 수 없습니다.".to_string());}
        let mut session=Session::new();
        session.add_document(decoded.document,None);
        let mut size=dimensions(&session)?;
        for (index,step) in steps.iter().enumerate(){
            let id=step["id"].as_str().unwrap_or("");
            let params=&step["params"];
            if !allowed(id)||!params.is_object()||step["menu"]==true{return Err("일괄 처리할 수 없는 단계가 있습니다.".to_string());}
            if id=="image.imageSize"||id=="image.crop" {
                let scale=params["percent"].as_f64().unwrap_or(100.)/100.;
                let w=params["width"].as_f64().unwrap_or(f64::from(size.0)*scale);
                let h=params["height"].as_f64().unwrap_or(f64::from(size.1)*scale);
                if w<1.||h<1.||w*h>MAX_PIXELS as f64||params.get("units").is_some_and(|v|v!="px")||params["keepPrintSize"]==true{
                    return Err("일괄 처리에서 변경할 사진 크기를 확인하세요.".to_string());
                }
            }
            session.execute(id,params.clone()).map_err(|e|format!("{}단계 ({id}) · {e}",index+1))?;
            size=dimensions(&session)?;
        }
        let mut export=ExportOptions::default();
        let quality=input["quality"].as_u64().unwrap_or(90).clamp(1,100) as u8;
        export.encode.jpeg_quality=quality;
        export.encode.webp_lossless=quality==100;
        export.encode.webp_quality=quality;
        if input["strip"]==true {
            export.xmp=XmpEmbed::None;
            export.strip_exif=true;
            export.encode.embed_metadata=false;
        }
        let output=js_sys::Array::new();
        let mut volume=0usize;
        let long=size.0.max(size.1);
        for (index,value) in sizes.iter().enumerate(){
            let edge=value.as_u64().filter(|n|*n<=16384).ok_or("출력 크기를 확인하세요.")? as u32;
            let scaled=edge>0&&edge<long;
            if scaled{
                let shrink=|x:u32|((u64::from(x)*u64::from(edge)+u64::from(long)/2)/u64::from(long)).max(1);
                session.execute("image.imageSize",json!({"width":shrink(size.0),"height":shrink(size.1),"resample":"lanczos"})).map_err(|e|e.to_string())?;
            }
            let (w,h)=dimensions(&session)?;
            let doc=&session.active().ok_or("편집할 이미지가 없습니다.")?.doc;
            let image=photocraft_io::export(doc,&format!("Officer.{fmt}"),&export).map_err(|e|e.to_string())?;
            volume=volume.saturating_add(image.bytes.len());
            if image.bytes.is_empty()||volume>256*1024*1024{return Err("한 장의 결과가 256MB를 넘었습니다.".to_string());}
            let item=js_sys::Array::new();
            item.push(&JsValue::from(w));item.push(&JsValue::from(h));
            item.push(&js_sys::Uint8Array::from(image.bytes.as_slice()));
            item.push(&JsValue::from_str(&decoded.warnings.iter().chain(image.warnings.iter()).take(3).cloned().collect::<Vec<_>>().join(" · ")));
            output.push(&item);
            // Render the next output from the same post-edit document. Never
            // resample a downscaled preview or the exported JPEG.
            if scaled && index+1<sizes.len() && (!session.undo()||dimensions(&session)?!=size){
                return Err("원본 해상도로 복구할 수 없습니다.".to_string());
            }
        }
        Ok(output)
    }
    #[wasm_bindgen(js_name=officerBatch)]
    pub fn batch(name:&str,bytes:&[u8],raw:&str)->Result<js_sys::Array,JsValue>{
        process(name,bytes,raw).map_err(JsValue::from)
    }
}
