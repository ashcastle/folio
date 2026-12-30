//! Original Folio forms emitted as structured DOCX blocks. Every blank cell
//! has a text run so it remains editable in both native document editors.
use crate::document::{Document, Kind};
use anyhow::{Context, Result};
use std::fmt::Write;

pub const FORMS: [(&str, &str); 3] = [
    ("회의록", "회의 정보 · 안건 · 논의 · 결정 사항과 담당자"),
    (
        "주간 업무보고서",
        "금주 실적 · 차주 계획 · 문제점과 요청 사항",
    ),
    (
        "프로젝트 계획서",
        "목적 · 작업 범위 · 산출물 · 일정 · 검토 사항",
    ),
];

fn heading(xml: &mut String, label: &str, title: bool) {
    let align = if title { "center" } else { "left" };
    let size = if title { 36 } else { 24 };
    write!(xml,r#"<w:p><w:pPr><w:keepNext/><w:spacing w:before="260" w:after="140"/><w:jc w:val="{align}"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="164980"/><w:sz w:val="{size}"/></w:rPr><w:t>{label}</w:t></w:r></w:p>"#).unwrap();
}
fn table(xml: &mut String, fields: &[&str], rows: usize) {
    let cols = if rows == 0 { 2 } else { fields.len() };
    let width = 9000 / cols;
    xml.push_str(r#"<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>"#);
    for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        write!(
            xml,
            r#"<w:{edge} w:val="single" w:sz="5" w:color="A5BAD2"/>"#
        )
        .unwrap();
    }
    xml.push_str("</w:tblBorders></w:tblPr><w:tblGrid>");
    for _ in 0..cols {
        write!(xml, r#"<w:gridCol w:w="{width}"/>"#).unwrap();
    }
    xml.push_str("</w:tblGrid>");
    for r in 0..if rows == 0 { fields.len() } else { rows + 1 } {
        xml.push_str(r#"<w:tr><w:trPr><w:trHeight w:val="460" w:hRule="atLeast"/></w:trPr>"#);
        for c in 0..cols {
            write!(xml, r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>"#).unwrap();
            let label = if rows == 0 && c == 0 {
                Some(fields[r])
            } else if rows > 0 && r == 0 {
                Some(fields[c])
            } else {
                None
            };
            if let Some(label) = label {
                write!(xml,r#"<w:shd w:val="clear" w:fill="E7EFF9"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{label}</w:t></w:r></w:p>"#).unwrap();
            } else {
                xml.push_str("</w:tcPr><w:p><w:r><w:t/></w:r></w:p>");
            }
            xml.push_str("</w:tc>");
        }
        xml.push_str("</w:tr>");
    }
    xml.push_str("</w:tbl>");
}
fn body(xml: &mut String, label: &str) {
    heading(xml, label, false);
    xml.push_str("<w:p><w:r><w:t/></w:r></w:p>");
}
pub fn open(index: usize) -> Result<Document> {
    let &(name, _) = FORMS.get(index).context("양식을 선택하세요.")?;
    let mut xml = String::new();
    let x = &mut xml;
    heading(x, name, true);
    match index {
        0 => {
            table(x, &["회의명", "일시 / 장소", "작성자 / 부서", "참석자"], 0);
            body(x, "1. 안건");
            heading(x, "2. 논의 내용", false);
            table(x, &["안건", "논의 내용"], 2);
            heading(x, "3. 결정 및 후속 작업", false);
            table(x, &["결정 사항", "담당자", "기한"], 2);
            body(x, "4. 특이 사항");
        }
        1 => {
            table(x, &["보고 기간", "작성자 / 부서"], 0);
            heading(x, "1. 금주 진행 업무", false);
            table(x, &["업무", "진행 상태", "산출물", "비고"], 2);
            heading(x, "2. 차주 계획", false);
            table(x, &["예정 업무", "담당자", "완료 예정일", "예상 문제점"], 2);
            body(x, "3. 문제점 및 요청 사항");
        }
        _ => {
            table(x, &["프로젝트명", "작성일 / 작성자"], 0);
            body(x, "1. 배경과 목적");
            heading(x, "2. 작업 범위", false);
            table(x, &["구분", "내용", "산출물"], 2);
            heading(x, "3. 추진 일정", false);
            table(x, &["단계", "작업", "담당자", "시작일", "완료일"], 2);
            body(x, "4. 검토 및 의사결정 사항");
            body(x, "5. 기대 효과");
        }
    }
    let mut doc = Document::decode(
        format!("{name}.docx").into(),
        super::blank::create(Kind::Word, &xml)?,
    )?;
    doc.path = None;
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blank_cells_in_all_three_forms_round_trip() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for index in 0..FORMS.len() {
            let mut doc = open(index)?;
            let cell = doc
                .fields
                .iter()
                .position(|f| f.value.is_empty() && !f.read_only)
                .unwrap();
            doc.update(cell, "고객 & 제품".into());
            let path = dir.path().join(&doc.title);
            doc.save(&path)?;
            assert_eq!(
                Document::open(&path)?.fields[cell].value.as_ref(),
                "고객 & 제품"
            );
        }
        Ok(())
    }
}
