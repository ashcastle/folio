#[cfg(target_arch="wasm32")]
pub mod officer {
    use crate::TextureCraftApp;
    use std::cell::RefCell;
    use texturecraft_render::readback::Readback;
    thread_local! {static QUEUED:RefCell<Option<Readback>>=const{RefCell::new(None)};}
    pub fn preview(app:&TextureCraftApp,begin:bool)->Result<Vec<u8>,String>{
        QUEUED.with(|slot|{
            let mut request=slot.borrow_mut();
            if begin {
                *request=None;
                if !app.session.project_open{return Err("먼저 3D 모델을 여세요.".into());}
                let rs=app.render_state.as_ref().ok_or("GPU 미리 보기를 사용할 수 없습니다.")?;
                let renderer=rs.renderer.read();
                let gpu=renderer.callback_resources.get::<crate::gpu::GpuState>().ok_or("모델을 그리는 중입니다.")?;
                let read=gpu.renderer.officer_copy(&rs.device,&rs.queue,crate::viewport::VIEW_3D)
                    .ok_or("3D 뷰를 열고 모델이 보일 때 내보내세요.")?;
                *request=Some(read);
                return Ok(Vec::new());
            }
            let Some(pixels)=request.as_ref().ok_or("대기 중인 그림이 없습니다.")?.take() else{return Ok(Vec::new())};
            *request=None;
            let (w,h,rgba)=pixels.ok_or("GPU에서 3D 이미지를 읽지 못했습니다.")?;
            let image = craft::image_codecs::Image::from_u8(w, h, craft::image_codecs::ChannelLayout::Rgba, rgba)
                .map_err(|_| String::from("미리 보기의 픽셀 데이터를 읽지 못했습니다."))?;
            craft::image_codecs::encode(&image, craft::image_codecs::Format::Png, &Default::default())
                .map_err(|_| String::from("PNG를 만들지 못했습니다."))
        })
    }
    pub fn maps(app:&mut TextureCraftApp)->Result<Vec<u8>,String>{
        let sets:Vec<usize>=(0..app.session.doc.project.texture_sets.len()).collect();
        if sets.is_empty(){return Err("내보낼 재질이 없습니다.".into());}
        let options=texturecraft_engine::file_cmds::export_options(&app.session,&serde_json::json!({"format":"png"}),"file.exportTextures").map_err(|e|e.to_string())?;
        let files=app.session.export_files(&sets,&options).map_err(|e|e.to_string())?;
        if files.is_empty(){return Err("내보낼 맵이 없습니다.".into());}
        crate::web_files::zip_files(files)
    }
}
