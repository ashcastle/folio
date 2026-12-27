use lightcraft_engine::{Selection,catalog::{Catalog,Source,PhotoId},export::{self,ExportOptions,ExportFormat,MetadataPolicy}};
use crate::{backup,store};
use std::{collections::{BTreeMap,BTreeSet},sync::Arc};
const LIMIT:usize=512*1024*1024;
const DAMAGED:&str="사진 보정 프로젝트가 불완전하거나 손상되었습니다.";
const META:&str="Officer/1/catalog.json";

#[wasm_bindgen(js_name=officerSetLanguage)]
pub fn set_language(english:bool)->Result<(),JsValue>{
    with(|shell,ctx|{
        use lightcraft_ui_egui::{FOLIO_ENGLISH,i18n};
        FOLIO_ENGLISH.store(english,std::sync::atomic::Ordering::Relaxed);
        // resolve_language only changes the displayed locale in Sync with System.
        shell.app.ui.resolve_language();
        i18n::set_language(shell.app.ui.language);
        ctx.request_repaint();
        Ok(())
    })
}
#[wasm_bindgen(js_name=officerState)]
pub fn state()->Result<JsValue,JsValue>{call("state","","{}")}

fn invoke(shell:&mut Editor,_ctx:&Ctx,kind:&str,id:&str,params:Value)->Result<Value,String>{
    let app=&mut shell.app;
    match kind {
        "commands"=>Ok(lightcraft_ui_egui::control::all_commands(app)),
        "menus"=>Ok(json!([])),
        "state"=>{
            let s=&app.session;
            let p=s.active().and_then(|k|s.catalog.photo(k));
            Ok(json!({"uiLanguage":app.ui.language.code(),"active":s.catalog.len()>0,"photos":s.catalog.len(),"selected":s.selected().len(),
                "name":p.map(|p|&p.file_name),"width":p.map(|p|p.width),"height":p.map(|p|p.height)}))
        }
        "run"=>app.run(id,params),
        _=>Err("명령을 확인하세요.".into())
    }
}

// A stored ZIP containing the editable, non-destructive catalog and only
// referenced originals. Virtual copies share one original. No external paths.
fn package(shell:&Editor)->Result<Vec<u8>,String>{
    let s=&shell.app.session;
    if s.catalog.len()==0{return Err("보정할 사진을 먼저 여세요.".into());}
    let mut writer=backup::ZipWriter::default();
    let mut out=Vec::new();
    let meta=serde_json::to_vec(&(&s.catalog,s.active())).map_err(|e|e.to_string())?;
    if meta.len()>32*1024*1024{return Err("보정 기록이 너무 큽니다.".into());}
    out.extend(writer.entry(META,&meta)?);
    out.extend_from_slice(&meta);
    let mut added=BTreeSet::new();
    for photo in s.catalog.photos(){
        let Source::File{path}=&photo.source else{continue};
        let hash=store::hash_of_path(path).ok_or("보정할 사진의 원본을 확인하세요.")?;
        if !added.insert(hash){continue}
        let bytes=shell.originals.get(path).ok_or("원본 사진을 다시 연결하세요.")?;
        if added.len()>4096||out.len()+bytes.len()>LIMIT{return Err("사진 보관 용량을 초과했습니다.".into());}
        out.extend(writer.entry(&store::storage_key(hash),&bytes)?);
        out.extend_from_slice(&bytes);
    }
    out.extend(writer.finish()?); Ok(out)
}

fn restore(shell:&mut Editor,data:&[u8])->Result<(),String>{
    let total=data.len() as u64;
    let (cd,size)=backup::find_central(&data[data.len()-backup::tail_len(total) as usize..])?;
    if cd+size>total || size>2*1024*1024 {return Err(DAMAGED.into());}
    let entries=backup::parse_central(&data[cd as usize..(cd+size) as usize])?;
    if entries.len()>4097{return Err(DAMAGED.into());}
    let mut metadata=None;
    let mut originals=BTreeMap::new();
    let mut end=0;
    for entry in &entries{
        if entry.header!=end || entry.header+30>cd || entry.method!=0 {return Err(DAMAGED.into());}
        let start=backup::data_offset(entry,&data[entry.header as usize..entry.header as usize+30])?;
        end=start+entry.size;
        if end>cd{return Err(DAMAGED.into());}
        let bytes=&data[start as usize..end as usize];
        backup::verify(entry,bytes)?;
        if entry.name==META && entry.size<=32*1024*1024 && metadata.is_none(){
            metadata=Some(bytes);
        }else{
            let hash=entry.name.strip_prefix("originals/").ok_or(DAMAGED)?;
            backup::verify_original(entry,hash,bytes)?;
            if originals.insert(hash,bytes).is_some(){return Err(DAMAGED.into());}
        }
    }
    let (catalog,active):(Catalog,Option<PhotoId>)=serde_json::from_slice(metadata.ok_or(DAMAGED)?).map_err(|_|DAMAGED)?;
    if catalog.len()==0{return Err(DAMAGED.into());}
    let mut used=BTreeSet::new();
    for photo in catalog.photos(){
        if let Source::File{path}=&photo.source{
            let hash=store::hash_of_path(path).ok_or(DAMAGED)?;
            if !originals.contains_key(hash) || path!=&store::original_path(hash,&photo.file_name){return Err(DAMAGED.into());}
            used.insert(hash);
        }
    }
    if used.len()!=originals.len(){return Err(DAMAGED.into());}
    // This call is only allowed in a new frame. Retain the session's file
    // services and renderer cache, both of which close over the originals.
    if shell.app.session.catalog.len()!=0{return Err("현재 작업을 보관하고 새 창에서 프로젝트를 여세요.".into());}
    for (hash,bytes) in originals{shell.originals.insert(hash,Arc::from(bytes));}
    let next=&mut shell.app.session;
    next.catalog=catalog;
    next.refresh_view();
    if let Some(key)=active.filter(|&key|next.catalog.photo(key).is_some()).or_else(||next.catalog.photos().next().map(|p|p.id)){
        next.selection=Selection::single(key);
    }
    Ok(())
}

fn load(shell:&mut Editor,_ctx:&Ctx,name:&str,bytes:Vec<u8>,_:bool)->Result<(),String>{
    if name.to_ascii_lowercase().ends_with(".olight"){return restore(shell,&bytes);}
    let hash=store::content_hash(&bytes);
    let path=store::original_path(&hash,name);
    if !shell.originals.contains(&path) && shell.originals.usage().1+bytes.len()>LIMIT-1024*1024 {
        return Err("사진을 추가하면 512MB 보관 용량을 넘습니다.".into());
    }
    shell.originals.insert(&hash,Arc::from(bytes));
    let app=&mut shell.app;
    let report=app.run("library.import",json!({"paths":[path]}))?;
    let id=app.session.catalog.photos().find(|p|matches!(&p.source,Source::File{path:q} if store::hash_of_path(q)==Some(hash.as_str()))).map(|p|p.id);
    if let Some(key)=id{
        app.session.selection=Selection::single(key);
        app.session.refresh_view();
        Ok(())
    }else{Err(format!("사진을 읽지 못했습니다. {}",report["errors"]))}
}
fn capture(shell:&mut Editor,_ctx:&Ctx,format:&str)->Result<Vec<u8>,String>{
    if format=="olight"{return package(shell);}
    let s=&mut shell.app.session;
    let id=s.active().ok_or("내보낼 사진을 선택하세요.")?;
    let fmt=match format {
        "xmp"=>return Ok(lightcraft_engine::sidecar::sidecar_packet(s.catalog.photo(id).ok_or(DAMAGED)?,&s.catalog).into_bytes()),
        "png"=>ExportFormat::Png,"jpg"=>ExportFormat::Jpeg,"tiff"=>ExportFormat::Tiff,
        "webp"=>ExportFormat::Webp,"psd"=>ExportFormat::Psd,
        _=>return Err("사진 형식을 확인하세요.".into())
    };
    let opts=ExportOptions{format:fmt,metadata:MetadataPolicy::None,quality:94,..Default::default()};
    export::export_photo(s,id,&opts,1).map(|image|image.bytes)
}
