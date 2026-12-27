if !matches!(format,"pptx"|"pdf"|"txt"|"rtf"|"ppsx"){return Err("출력 형식을 확인하세요.".into());}
        let mut session=engine::Session::new();
        if !input.is_empty(){
            let p=engine::cmd::file::open_presentation(input,source).map_err(|e|e.to_string())?;
            engine::cmd::file::add_opened(&mut session,input,None,p);
        }
        for step in steps {
            let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?;
            if !matches!(id,"file.new"|"slide.fromOutline"|"format.languageAll"|"slide.first"|"design.headerFooter"|"transition.set"|"transition.applyAll"|"slide.new"|"slide.last"|"slide.notes"){return Err("지원하지 않는 슬라이드 명령입니다.".into());}
            session.execute(id,&step["params"]).map_err(|e|format!("{id}: {e}"))?;
        }
        let doc=session.active().ok_or("빈 프레젠테이션입니다.")?;
        engine::cmd::file::save_bytes(&doc.doc,format).map_err(|e|e.to_string())
