        use crate::web::officer::NOTES;
        NOTES.with(|n|n.borrow_mut().clear());
        if !matches!(format,"dxf"|"dwg"|"png"|"pdf"|"svg"){return Err("도면 형식을 확인하세요.".into());}
        let drawing;
        let mut session;
        let d=if !input.is_empty(){
            if !matches!(input,"Input.dxf"|"Input.dwg"){return Err("도면 확장자를 확인하세요.".into());}
            if source.starts_with(b"AC10") && source.len()>16*1024*1024 {
                return Err("16MB 이하의 DWG 도면을 선택하세요.".into());
            }
            drawing=cadcraft_io::read(source,input).map_err(|e|format!("도면을 열 수 없습니다. {e}"))?;
            &drawing
        } else {
            session=engine::Session::empty();
            session.execute("new",&serde_json::json!({"metric":true})).map_err(|e|e.to_string())?;
            for step in steps {
                let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?;
                if !matches!(id,"rectang"|"circle"|"dimlinear"|"line"|"zoom.extents"|"text"){return Err("지원하지 않는 도면 명령입니다.".into());}
                session.execute(id,&step["params"]).map_err(|e|format!("{id}: {e}"))?;
            }
            session.doc().map_err(|e|e.to_string())?
        };
        let name=format!("Officer.{format}");
        let (bytes,render_notes)=if format=="dwg" {
            let (bytes,omitted)=cadcraft_io::write_noted(d,&name,&cadcraft_io::SaveOptions::default()).map_err(|e|e.to_string())?;
            if !omitted.is_empty() {
                return Err(format!("DWG에서 빠지는 개체가 있어 저장을 중단했습니다. DXF로 보관하세요. {omitted:?}"));
            }
            if bytes.len()>16*1024*1024 {return Err("DWG가 16MB를 넘습니다. DXF로 내보내세요.".into());}
            (bytes,Vec::new())
        }else{
            cadcraft_io::write_framed_noted(d,&name,None).map_err(|e|e.to_string())?
        };
        // Do not hide partial import or display warnings from the calling AI.
        NOTES.with(|n|n.borrow_mut().extend(d.read_notes.iter().chain(render_notes.iter()).take(20)
            .map(|s|s.chars().take(280).collect::<String>())));
        Ok(bytes)
