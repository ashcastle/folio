if !matches!(format,"xlsx"|"csv"|"tsv"|"json"){return Err("출력 형식을 확인하세요.".into());}
        let mut session=engine::Session::new();
        if !input.is_empty(){
            let (wb,_)=engine::io::open_bytes_with(input,source,None,true).map_err(|e|e.to_string())?;
            session.add_document(engine::DocState::new(wb,None,input.to_owned(),engine::Trust::FromFile));
        }
        for mut step in steps {
            let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?.to_owned();
            if !matches!(id.as_str(),"file.new"|"range.setValues"|"selection.set"|"home.autofitColumnWidth"|"view.freezeTopRow"|"insert.table"|"insert.pivotTable"|"insert.pivotChart"|"sheet.activate"|"home.autofitRowHeight"){return Err("지원하지 않는 표 명령입니다.".into());}
            if id=="range.setValues" {
                step["params"]["parse"]=Value::Bool(false);
                step["params"]["officerLiteralText"]=Value::Bool(true);
            }
            session.execute(&id,step["params"].take()).map_err(|e|format!("{id}: {e}"))?;
        }
        let doc=session.active().ok_or("빈 시트입니다.")?;
        engine::io::save_bytes(&doc.wb,&format!("Officer.{format}")).map_err(|e|e.to_string())
