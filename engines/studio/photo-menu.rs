// Keep the application's modal restrictions, command availability and history.
#[cfg(target_arch="wasm32")]
pub fn officer_rows(app:&mut PhotocraftApp,ctx:&egui::Context)->Value {
    let rows=model(app,ctx).rows().to_vec();
    Value::Array(rows.iter().map(|r|json!({
        "id":r.command.id, "label":r.label, "menu":r.path,
        "shortcut":r.shortcut.as_ref().map(|s|s.to_string()),
        "enabled":r.enabled && allows(app,&r.command), "checked":r.kind.checked()
    })).collect())
}
#[cfg(target_arch="wasm32")]
pub fn officer_run(app:&mut PhotocraftApp,ctx:&egui::Context,id:&str,params:Value,as_menu:bool)->Result<Value,String> {
    if !allows(app,&CommandRef::new(id)){return Err("진행 중인 작업을 적용하거나 취소한 뒤 다시 시도하세요.".into());}
    if as_menu {
        if !is_enabled(app,id) {return Err("이 상태에서는 해당 메뉴를 사용할 수 없습니다.".into());}
        return invoke(app,ctx,id,params);
    }
    if photocraft_engine::commands::find(id).is_none(){
        return Err("등록되지 않은 사진 명령입니다.".into());
    }
    if id!=photocraft_engine::artboard_cmds::SHOW_NAMES_COMMAND { crate::type_box_preview::end_drag(app); }
    let reveal=(id=="layer.select").then(||crate::layer_reveal::mark(app));
    let prior=std::mem::replace(&mut app.programmatic_playback,true);
    let result=app.run(id,params);
    app.programmatic_playback=prior;
    if let Some(anchor)=reveal{crate::layer_reveal::file(app,anchor);}
    result
}
