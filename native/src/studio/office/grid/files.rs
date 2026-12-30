use super::*;
use std::fs;

impl Tab {
    pub(super) fn from_bytes(name: String, bytes: Vec<u8>) -> Result<Self> {
        let _sandbox = io::ScriptSandbox::enter();
        ensure!(!bytes.is_empty(), "빈 통합 문서입니다.");
        match io::open_bytes(&name, &bytes) {
            Ok((wb, warnings)) => Self::imported(name, wb, warnings),
            Err(e) if e.to_string().contains(io::PASSWORD_REQUIRED) => Ok(Self::Locked {
                data: Lock::Open(name, bytes),
                prompt: true,
                message: "통합 문서 열기 암호가 필요합니다.".into(),
            }),
            Err(e) => Err(e).context("통합 문서를 읽을 수 없습니다."),
        }
    }
    pub(super) fn imported(name: String, wb: Workbook, warnings: Vec<String>) -> Result<Self> {
        if wb
            .write_reservation
            .as_ref()
            .and_then(|r| r.password.as_ref())
            .is_some()
        {
            return Ok(Self::Locked {
                data: Lock::Modify(name, Box::new(wb), warnings),
                prompt: true,
                message: "통합 문서 수정 암호가 필요합니다.".into(),
            });
        }
        Ok(Self::Active(Box::new(Grid::imported(name, wb, warnings)?)))
    }
    pub(super) fn enter(&mut self, secret: &str) -> Result<()> {
        let _sandbox = io::ScriptSandbox::enter();
        let Self::Locked {
            data,
            prompt,
            message,
        } = self
        else {
            return Ok(());
        };
        match data {
            Lock::Open(name, bytes) => {
                match io::open_bytes_with_password(name, bytes, Some(secret)) {
                    Ok((wb, warnings)) => {
                        *self = Self::imported(name.clone(), wb, warnings)?;
                        return Ok(());
                    }
                    Err(e) if e.to_string().contains(io::WRONG_PASSWORD) => {}
                    Err(e) => return Err(e).context("통합 문서를 읽을 수 없습니다."),
                }
            }
            Lock::Modify(name, wb, warnings) => {
                let hash = wb
                    .write_reservation
                    .as_ref()
                    .and_then(|r| r.password.as_ref())
                    .context("수정 권한을 확인하세요.")?;
                if hash.verify(secret).map_err(anyhow::Error::msg)? {
                    let grid = Grid::imported(name.clone(), (**wb).clone(), warnings.clone())?;
                    *self = Self::Active(Box::new(grid));
                    return Ok(());
                }
            }
        }
        *prompt = true;
        *message = "암호를 확인하고 다시 입력하세요.".into();
        Ok(())
    }
}

impl Grid {
    fn imported(name: String, mut wb: Workbook, mut warnings: Vec<String>) -> Result<Self> {
        let encrypted = warnings.iter().any(|s| s == io::DECRYPTED_NOTICE);
        if wb.vba_project.is_some() {
            warnings.push("VBA는 실행하지 않습니다. VBA를 보존하려면 XLSM으로 내보내세요.".into());
        }
        let replaceable = name.to_ascii_lowercase().ends_with(".xlsx")
            && warnings.is_empty()
            && wb.write_reservation.is_none();
        wb.source_dir = None;
        wb.source_path = None;
        let mut session = Session::new();
        wb.region = session.region();
        session.add_document(DocState::new(wb, None, name, Trust::FromFile));
        let mut grid = Self::init(session, warnings, encrypted, replaceable)?;
        if !grid.warnings.is_empty() {
            grid.panel = Panel::File;
        }
        Ok(grid)
    }
    pub(super) fn files(&mut self, id: &str, paths: Vec<PathBuf>) -> Result<()> {
        ensure!(paths.len() == 1, "한 번에 파일 하나를 선택하세요.");
        let path = &paths[0];
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        match (id, ext.as_str()) {
            ("picture" | "drop", "png" | "jpg" | "jpeg") => {
                let data = read(path)?;
                let (w, h) = io::image_size(&data).context("PNG 또는 JPEG 이미지를 선택하세요.")?;
                ensure!(
                    w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 32_000_000,
                    "이미지 크기를 확인하세요."
                );
                let scale = (360. / w as f32).min(265. / h as f32).min(1.);
                let reply = self.run(
                    "insert.picture",
                    json!({"base64":io::base64_encode(&data),"at":self.cell().a1(),
                    "width":w as f32*scale,"height":h as f32*scale,"alt":file_name(path)?}),
                )?;
                self.select_inserted("image", &reply)
            }
            ("import" | "drop", "csv" | "tsv" | "txt" | "json") => {
                let bytes = read(path)?;
                ensure!(
                    bytes.len() <= 48 << 20,
                    "표로 가져올 수 있는 데이터는 최대 48MB입니다."
                );
                let text = if let Ok(utf8) = std::str::from_utf8(&bytes) {
                    utf8.trim_start_matches('\u{feff}').to_owned()
                } else {
                    let (text, _, bad) = encoding_rs::EUC_KR.decode(&bytes);
                    ensure!(!bad, "UTF-8 또는 한국어 CSV를 사용하세요.");
                    text.into_owned()
                };
                self.run("data.fromTextCsv", json!({"text":text}))?;
            }
            _ => bail!(
                "새 표는 CSV, TSV, JSON을, 이미지는 PNG, JPEG를 선택하세요. 통합 문서는 파일 열기로 여세요."
            ),
        }
        Ok(())
    }
    pub(super) fn pdf(&mut self, sheets: &str) -> Result<Vec<u8>> {
        let params = if sheets == "selection" {
            json!({"range":self.range().a1(),"fitToPage":true})
        } else {
            json!({"sheets":sheets})
        };
        let out = self.run("file.exportPdf", params)?;
        let bytes = out["base64"]
            .as_str()
            .and_then(io::base64_decode)
            .context("인쇄할 PDF가 없습니다.")?;
        ensure!(bytes.starts_with(b"%PDF-"), "PDF 출력을 확인하세요.");
        print_pdf::localize(bytes)
    }
    pub(super) fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        self.commit()?;
        let _sandbox = io::ScriptSandbox::enter();
        let bytes = match format {
            "" | "xlsx" => io::save_bytes(self.book(), "Workbook.xlsx")?,
            "xlsm" => io::save_bytes(self.book(), "Workbook.xlsm")?,
            "csv" | "tsv" | "html" | "json" => {
                io::save_bytes(self.book(), &format!("Sheet.{format}"))?
            }
            "pdf" | "print" => self.pdf("all")?,
            "sheet-pdf" => self.pdf("active")?,
            "area-pdf" => self.pdf("selection")?,
            _ => bail!("지원하지 않는 내보내기 형식입니다."),
        };
        ensure!(!bytes.is_empty(), "빈 파일은 저장할 수 없습니다.");
        fs::write(path, bytes)?;
        Ok(())
    }
}
