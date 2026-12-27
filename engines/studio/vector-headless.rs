if !matches!(format,"png"|"pdf"|"svg"|"vectorcraft"|"dxf"|"eps"){return Err("벡터 형식을 확인하세요.".into());}
        use engine::cmd::fileio;
        let mut s=engine::Session::new();
        if !input.is_empty(){
            if !matches!(input,"Input.vectorcraft"|"Input.svg"){return Err("벡터 원본을 확인하세요.".into());}
            fileio::open_bytes(&mut s,input,source,None).map_err(|e|e.to_string())?;
        }
        for step in steps {
            let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?;
            if !matches!(id,"file.new"|"shape.rectangle"|"shape.ellipse"|"shape.star"|"paint.setFill"|"paint.setStroke"|"text.create"|"select.none"|"view.fitArtboard"|"type.createOutlines"){return Err("지원하지 않는 벡터 명령입니다.".into());}
            s.execute(id,&step["params"]).map_err(|e|format!("{id}: {e}"))?;
        }
        let st=s.active().ok_or("아트보드를 만들 수 없습니다.")?;
        let format=fileio::format_for_name(&format!("Officer.{format}")).ok_or("형식을 확인하세요.")?;
        fileio::encode(&st.doc,format.id,&serde_json::json!({})).map_err(|e|e.to_string())
