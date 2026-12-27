// Compiled in the web shell only. Keep the command path identical to the UI.
mod officer {
    use super::TextureCraftApp;
    use texturecraft_ui_egui::{control,web_files,officer_json as serde_json};
    use serde_json::{Value,json};
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;
    use eframe::egui;
    thread_local! {
        static STARTER: std::cell::Cell<Option<u64>> = const {std::cell::Cell::new(None)};
        pub(super) static LIVE: RefCell<Option<(eframe::WebRunner,egui::Context)>>=const {RefCell::new(None)};
    }
    fn with<T>(f:impl FnOnce(&mut TextureCraftApp,&egui::Context)->Result<T,String>)->Result<T,JsValue>{
        LIVE.with(|slot|{
            let frame=slot.try_borrow().map_err(|_|"처리 중입니다.")?;
            let (runner,ctx)=frame.as_ref().ok_or("3D 페인팅을 준비하고 있습니다.")?;
            let mut app=runner.app_mut::<TextureCraftApp>().ok_or("다른 작업을 마친 뒤 다시 시도하세요.")?;
            f(&mut app,ctx).map_err(JsValue::from)
        })
    }
    #[wasm_bindgen(js_name=officerSetLanguage)]
    pub fn set_language(english:bool)->Result<(),JsValue>{
        with(|app,ctx|{
            use texturecraft_ui_egui::i18n;
            texturecraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
            i18n::set_language(&app.ui.prefs.language);
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerStart)]
    pub fn start_painting()->Result<(),JsValue>{
        with(|app,ctx|{
            if app.session.project_open {return Ok(());}
            // Choose a starter name only at creation. Resuming a parked
            // document in another language must keep its original filename.
            let name=if texturecraft_ui_egui::folio_english() { "Material Practice" } else { "재질 연습" };
            let result=control::handle(app,ctx,"command.run",&json!({
                "id":"project.new","params":{"mesh":"material_ball","resolution":1024,"name":name}
            }));
            if result["ok"]!=true||!app.session.project_open {
                return Err("기본 모델을 준비하지 못했습니다. 새 탭에서 다시 시도하세요.".into());
            }
            // Keep the first exercise responsive on the single-threaded
            // WebView. Output resolution is still selectable per texture set.
            // An imported or recovered project never takes this path.
            for set in &mut app.session.doc.project.texture_sets {
                set.bake.common.resolution=texturecraft_engine::core::BakeResolution::R256;
            }
            STARTER.with(|s|s.set(Some(app.session.project_id)));
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerOpen)]
    pub fn open(name:String,bytes:Vec<u8>)->Result<(),JsValue>{
        with(|app,ctx|{
            if bytes.is_empty()||bytes.len()>512*1024*1024{return Err("파일 크기를 확인하세요.".into());}
            let ext=name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
            let material=matches!(ext.as_str(),"mcmat"|"mcraft"|"tcmat");
            let image=web_files::IMAGE_EXTS.contains(&ext.as_str());
            if (image||material)&&!app.session.project_open {
                let result=control::handle(app,ctx,"command.run",&json!({
                    "id":"project.new","params":{"mesh":"material_ball","resolution":1024}
                }));
                if result["ok"]!=true{return Err("먼저 모델을 여세요.".into());}
            }
            if material{
                app.session.add_smart_material_bytes(&bytes).map_err(|_|String::from("재질을 불러올 수 없습니다. 파일을 확인하세요."))?;
            }else{
                web_files::folio_load(app,&name,bytes,image,ext=="tcraft")?;
            }
            STARTER.with(|s|s.set(None));
            ctx.request_repaint();
            Ok(())
        })
    }
    #[wasm_bindgen(js_name=officerCall)]
    pub fn call(kind:&str,id:&str,raw:&str)->Result<JsValue,JsValue>{
        with(|app,ctx|{
            if kind=="state" {
                let starter=STARTER.with(|s|{
                    if app.session.modified||s.get()!=Some(app.session.project_id) {s.set(None);}
                    s.get().is_some()
                });
                return Ok(json!({"dirty":app.session.modified,"active":app.session.project_open,"starter":starter,
                    "baking":app.bake.is_some(),
                    "uiLanguage":texturecraft_ui_egui::i18n::current().code,
                    "name":web_files::project_file_name(app)}).to_string());
            }
            if raw.len()>65536 || id.len()>150 {return Err("명령이 너무 깁니다.".into());}
            let params:Value=serde_json::from_str(raw).map_err(|e|e.to_string())?;
            if !params.is_object(){return Err("명령의 입력값을 확인하세요.".into());}
            let (method,body)=match kind {
                "commands"=>("command.list",json!({})),
                "menus"=>("ui.menu.list",json!({})),
                "inspect"=>("session.inspect",json!({})),
                "run"=>("command.run",json!({"id":id,"params":params})),
                "menu"=>{
                    if !texturecraft_ui_egui::menus::enabled(app,id){return Err("현재 상태에서는 사용할 수 없습니다.".into());}
                    ("ui.menu.invoke",json!({"id":id}))
                }
                _=>return Err("지원하지 않는 편집 명령입니다.".into()),
            };
            let mut answer=control::handle(app,ctx,method,&body);
            if matches!(kind,"run"|"menu"){ctx.request_repaint();}
            if answer["ok"]!=true{return Err(answer["error"].as_str().unwrap_or("명령 실행 실패").to_owned());}
            Ok(answer["result"].take().to_string())
        }).and_then(|s|js_sys::JSON::parse(&s))
    }
    #[wasm_bindgen(js_name=officerPreview)]
    pub fn preview(begin:bool)->Result<Vec<u8>,JsValue>{
        with(|app,_|texturecraft_ui_egui::officer::preview(app,begin))
    }
    #[wasm_bindgen(js_name=officerExport)]
    pub fn export(format:&str)->Result<Vec<u8>,JsValue>{
        with(|app,_|{
            if !app.session.project_open{return Err("먼저 3D 모델을 여세요.".into());}
            if app.bake.is_some(){
                return Err(if texturecraft_ui_egui::folio_english() { "Finish or cancel baking before saving." }
                    else { "베이크가 끝나거나 취소한 뒤 저장하세요." }.into());
            }
            match format {
                "tcraft"=>app.session.to_project_bytes().map_err(|e|e.to_string()),
                "glb"=>app.session.mesh_glb_bytes().map_err(|e|e.to_string()),
                "obj"=>app.session.mesh_obj_bytes().map_err(|e|e.to_string()),
                "zip"=>texturecraft_ui_egui::officer::maps(app),
                _=>Err("이 형식으로 내보낼 수 없습니다.".into())
            }
        })
    }
}
