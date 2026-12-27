use materialcraft_engine::{file_cmds,material_cmds,ExportRequest};
use materialcraft_ui_egui::{control,web_files};
#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|app,ctx|{
        materialcraft_ui_egui::FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        materialcraft_ui_egui::i18n::set_language(&app.ui.prefs.language);
        ctx.request_repaint();
        Ok(())
    })
}
fn invoke(app:&mut Editor,ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let (method,params)=match kind {
        "state"=>{
            let s=&app.session;
            let packages=s.open_packages();
            let items=packages.iter().map(|(id,p,path,dirty)|{
                let name=path.or_else(||p.graphs.get(s.folio_graph_index(*id)).map(|g|{
                    if g.name=="New_graph" && g.attributes.label=="새 그래프" {
                        g.attributes.label.as_str()
                    } else { g.name.as_str() }
                })).unwrap_or(p.name.as_str());
                json!({"id":id,"name":name,"dirty":dirty})
            }).collect::<Vec<_>>();
            return Ok(json!({"uiLanguage":materialcraft_ui_egui::i18n::current().code,
                "render3dBusy":app.view3d.busy(),"render3dFrames":app.view3d.renders,
                "render3dMs":app.view3d.render_ms,
                "closePending":materialcraft_ui_egui::unsaved::held(app).is_some(),
                "active":s.has_package(),"dirty":packages.iter().any(|p|p.3),
                "name":items.iter().find(|item|item["id"]==s.document_id).and_then(|item|item["name"].as_str()),
                "count":items.len(),"workspace":{"id":s.document_id,"items":items}}));
        }
        "commands"=>("command.list",json!({})),
        "menus"=>return Ok(json!([])),
        "run"=>("command.run",json!({"id":id,"params":params})),
        _=>return Err("메뉴 동작을 확인하세요.".into())
    };
    let mut response=control::handle(app,ctx,method,&params);
    if response["ok"]!=true{return Err(response["error"].as_str().unwrap_or("명령 실행 실패").to_string());}
    Ok(response["result"].take())
}
#[wasm_bindgen(js_name=officerWorkspace)]
pub fn workspace(action:&str,token:f64)->Result<(),JsValue>{
    use materialcraft_ui_egui::unsaved::{self,Guarded};
    if !token.is_finite() || token<0.0 || token.fract()!=0.0 || token>9007199254740991.0{
        return Err("재질 탭을 다시 선택하세요.".into());
    }
    let id=token as u64;
    with(|app,ctx|{
        if unsaved::held(app).is_some(){return Err("열려 있는 저장 창을 먼저 닫으세요.".into());}
        let packages=app.session.open_packages();
        let count=packages.len();
        if !packages.iter().any(|p|p.0==id){return Err("재질 탭이 이미 닫혔습니다.".into());}
        match action{
            "select"=>{
                if app.run("package.activate",json!({"document":id})).is_none(){
                    return Err("재질을 전환할 수 없습니다.".into());
                }
            }
            "close" if count>1=>unsaved::guard(app,Guarded::Package{document:id,reload:false}),
            _=>return Err("재질 탭 작업을 확인하세요.".into())
        }
        ctx.request_repaint();
        Ok(())
    })
}
fn load(app:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    let ext=name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    if !matches!(ext.as_str(),"mcraft"|"sbs"|"mcmat"){
        web_files::load(app,name,bytes,true);
        return Ok(());
    }
    let index=materialcraft_engine::formats::project::officer_graph(&bytes);
    file_cmds::open_bytes(&mut app.session,&bytes,Some(name.to_string())).map_err(|e|e.to_string())?;
    if let Some(i)=index.filter(|&i|i<app.session.pkg.graphs.len()){
        app.session.graph=i;
    }
    app.close_subgraph_after("file.open");
    app.ui.frame_all=true;
    materialcraft_ui_egui::windows::after_open(app);
    Ok(())
}
fn capture(app:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    let s=&app.session;
    match format {
        "mcraft"=>{
            let mut project=file_cmds::save_files_at(s,"Officer.mcraft").map_err(|e|e.to_string())?;
            let view=materialcraft_engine::core::ResourceBytes::new(s.graph.to_string().into_bytes());
            project.files.insert("Officer/view.graph".to_string(),view);
            project.zip().map_err(|e|e.to_string())
        },
        "mcmat"=>material_cmds::material_bytes(s,s.graph).map_err(|e|e.to_string()),
        "png"|"zip"=>{
            let mut outputs=file_cmds::export_outputs(s,&ExportRequest::new(s.graph)).map_err(|e|e.to_string())?;
            if outputs.is_empty(){return Err("그래프에 출력 노드를 연결하세요.".into());}
            if format=="png"{
                let first=outputs.iter().position(|v|v.file.to_lowercase().contains("basecolor")).unwrap_or(0);
                return Ok(outputs.swap_remove(first).bytes);
            }
            let files:Vec<_>=outputs.into_iter().map(|entry|(entry.file,entry.bytes)).collect();
            web_files::zip_files(&files)
        }
        _=>Err("지원하지 않는 재질 형식입니다.".into())
    }
}
