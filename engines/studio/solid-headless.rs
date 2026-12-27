if !matches!(format,"sc"|"step"|"stl"|"3mf"|"obj")||!input.is_empty()||!source.is_empty(){return Err("새 부품 출력 형식을 확인하세요.".into());}
        let mut s=engine::Session::default();
        for step in steps {
            let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?;
            if !matches!(id,"solid.box"|"solid.cylinder"|"solid.sphere"|"view.home"){return Err("지원하지 않는 부품 명령입니다.".into());}
            s.execute(id,&step["params"]).map_err(|e|format!("{id}: {e}"))?;
        }
        if format=="sc"{return engine::io::write_design_container(&s.design()).map_err(|e|e.to_string());}
        use engine::io::vfs;
        let path=format!("Officer.{format}");
        let result=s.execute("file.export",&serde_json::json!({"path":path,"format":format}));
        let bytes=vfs::read(&path,128*1024*1024);
        let _=vfs::remove(&path);
        result.map_err(|e|e.to_string())?;
        bytes.map_err(|e|e.to_string())
