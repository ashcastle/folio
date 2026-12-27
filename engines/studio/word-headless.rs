if !matches!(format,"docx"|"pdf"|"txt"|"md"|"odt"|"rtf"|"png") {return Err("출력 형식을 확인하세요.".into());}
        let doc=if input.is_empty(){wordcraft_doc::Document::new()}else{engine::io::open_bytes(input,source)?};
        let mut session=engine::Session::new(doc);
        for step in steps {
            let id=step["id"].as_str().ok_or("명령 이름을 확인하세요.")?;
            if !matches!(id,"file.new"|"layout.size"|"layout.margins"|"styles.apply"|"text.insert"|"text.newParagraph"|"insert.pageNumber"|"edit.replaceAll"|"insert.header"|"insert.footer"){return Err("지원하지 않는 문서 명령입니다.".into());}
            session.run(id,&step["params"]).map_err(|e|format!("{id}: {e:?}"))?;
        }
        engine::io::save_bytes(&format!("Officer.{format}"),&session.doc)
