//! Minimal, editable Office documents. Only the fixed package structure is
//! generated here. User text always goes through the XML patcher in package.rs.
use crate::document::Kind;
use anyhow::{Result, bail};
use std::{
    fmt::Write as _,
    io::{Cursor, Write},
    sync::Arc,
};
use zip::{ZipWriter, write::SimpleFileOptions};

const NS: &str = "http://schemas.openxmlformats.org";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SHEET: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DRAW: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const SLIDE: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";

struct Office {
    zip: ZipWriter<Cursor<Vec<u8>>>,
    types: String,
}

impl Office {
    fn write(&mut self, path: &str, xml: &str) -> Result<()> {
        self.zip.start_file(path, SimpleFileOptions::default())?;
        self.zip.write_all(xml.as_bytes())?;
        Ok(())
    }

    fn part(&mut self, path: &str, content: &str, xml: &str) -> Result<()> {
        write!(
            self.types,
            r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.{content}+xml"/>"#
        )?;
        self.write(path, xml)
    }

    fn links(&mut self, path: &str, links: &[(&str, &str)]) -> Result<()> {
        let mut xml = format!(r#"<Relationships xmlns="{NS}/package/2006/relationships">"#);
        for (i, (kind, target)) in links.iter().enumerate() {
            write!(
                xml,
                r#"<Relationship Id="rId{}" Type="{REL}/{kind}" Target="{target}"/>"#,
                i + 1
            )?;
        }
        xml.push_str("</Relationships>");
        self.write(path, &xml)
    }

    fn word(&mut self, body: &str) -> Result<()> {
        self.part("word/document.xml", "wordprocessingml.document.main", &format!(r#"
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    {body}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1417" w:bottom="1134" w:left="1417" w:header="709" w:footer="709" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>"#))
    }

    fn sheet(&mut self) -> Result<()> {
        self.part(
            "xl/workbook.xml",
            "spreadsheetml.sheet.main",
            &format!(
                r#"
<workbook xmlns="{SHEET}" xmlns:r="{REL}">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#
            ),
        )?;
        self.links(
            "xl/_rels/workbook.xml.rels",
            &[("worksheet", "worksheets/sheet1.xml")],
        )?;
        // The native field editor navigates actual cells. Give a new workbook
        // a small range of addressable cells without filling it with zeroes.
        let mut xml = format!(
            r#"<worksheet xmlns="{SHEET}"><sheetFormatPr defaultColWidth="16" defaultRowHeight="18"/><sheetData>"#
        );
        for row in 1..=32 {
            write!(xml, r#"<row r="{row}">"#)?;
            for col in 'A'..='H' {
                write!(xml, r#"<c r="{col}{row}"/>"#)?;
            }
            xml.push_str("</row>");
        }
        xml.push_str("</sheetData></worksheet>");
        self.part("xl/worksheets/sheet1.xml", "spreadsheetml.worksheet", &xml)
    }

    fn slides(&mut self) -> Result<()> {
        let ns = format!(r#"xmlns:p="{SLIDE}" xmlns:a="{DRAW}" xmlns:r="{REL}""#);
        self.part(
            "ppt/presentation.xml",
            "presentationml.presentation.main",
            &format!(
                r#"
<p:presentation {ns}>
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>"#
            ),
        )?;
        self.links(
            "ppt/_rels/presentation.xml.rels",
            &[
                ("slideMaster", "slideMasters/slideMaster1.xml"),
                ("slide", "slides/slide1.xml"),
            ],
        )?;
        let tree = r#"<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>"#;
        let end = "</p:spTree></p:cSld>";
        let inherit = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
        self.part("ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster", &format!(r#"
<p:sldMaster {ns}>
  {tree}{end}
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>"#))?;
        self.links(
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            &[
                ("slideLayout", "../slideLayouts/slideLayout1.xml"),
                ("theme", "../theme/theme1.xml"),
            ],
        )?;
        self.part("ppt/theme/theme1.xml", "theme", &theme())?;
        self.part(
            "ppt/slideLayouts/slideLayout1.xml",
            "presentationml.slideLayout",
            &format!(
                r#"<p:sldLayout {ns} type="blank" preserve="1">{tree}{end}{inherit}</p:sldLayout>"#
            ),
        )?;
        self.links(
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            &[("slideMaster", "../slideMasters/slideMaster1.xml")],
        )?;
        let title = text_box(2, "제목", 650_000, 1_050_000, 3400, true);
        let body = text_box(3, "본문", 1_870_000, 4_290_000, 2200, false);
        self.part(
            "ppt/slides/slide1.xml",
            "presentationml.slide",
            &format!(r#"<p:sld {ns}>{tree}{title}{body}{end}{inherit}</p:sld>"#),
        )?;
        self.links(
            "ppt/slides/_rels/slide1.xml.rels",
            &[("slideLayout", "../slideLayouts/slideLayout1.xml")],
        )
    }
}

fn text_box(id: u8, name: &str, y: u32, height: u32, size: u16, bold: bool) -> String {
    format!(
        r#"
<p:sp>
  <p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="762000" y="{y}"/><a:ext cx="10668000" cy="{height}"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>
  </p:spPr>
  <p:txBody>
    <a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr>
    <a:p><a:r><a:rPr lang="ko-KR" sz="{size}" b="{bold}"/><a:t/></a:r></a:p>
  </p:txBody>
</p:sp>"#
    )
}

fn theme() -> String {
    let colors = [
        ("dk1", "162936"),
        ("lt1", "FFFFFF"),
        ("dk2", "163650"),
        ("lt2", "E6EFF8"),
        ("accent1", "1B628E"),
        ("accent2", "08776F"),
        ("accent3", "BD7031"),
        ("accent4", "346BAC"),
        ("accent5", "625295"),
        ("accent6", "B14444"),
        ("hlink", "265B92"),
        ("folHlink", "705691"),
    ]
    .map(|(key, val)| format!(r#"<a:{key}><a:srgbClr val="{val}"/></a:{key}>"#))
    .join("");
    let fonts = r#"<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hang" typeface="맑은 고딕"/>"#;
    let fill = r#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#;
    let lines = [6350, 12700, 19050]
        .map(|w| format!(r#"<a:ln w="{w}">{fill}</a:ln>"#))
        .join("");
    let fills = fill.repeat(3);
    let effects = "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3);
    format!(
        r#"
<a:theme xmlns:a="{DRAW}" name="Folio">
  <a:themeElements>
    <a:clrScheme name="Folio">{colors}</a:clrScheme>
    <a:fontScheme name="Folio"><a:majorFont>{fonts}</a:majorFont><a:minorFont>{fonts}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="Folio">
      <a:fillStyleLst>{fills}</a:fillStyleLst><a:lnStyleLst>{lines}</a:lnStyleLst>
      <a:effectStyleLst>{effects}</a:effectStyleLst><a:bgFillStyleLst>{fills}</a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>"#
    )
}

pub fn blank(kind: Kind) -> Result<Arc<[u8]>> {
    create(kind, "<w:p><w:r><w:t/></w:r></w:p>")
}

pub fn create(kind: Kind, body: &str) -> Result<Arc<[u8]>> {
    let mut office = Office {
        zip: ZipWriter::new(Cursor::new(Vec::new())),
        types: format!(
            r#"<Types xmlns="{NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>"#
        ),
    };
    let root = match kind {
        Kind::Word => {
            office.word(body)?;
            "word/document.xml"
        }
        Kind::Sheet => {
            office.sheet()?;
            "xl/workbook.xml"
        }
        Kind::Slides => {
            office.slides()?;
            "ppt/presentation.xml"
        }
        _ => bail!("새 Office 문서 형식을 확인하세요."),
    };
    office.links("_rels/.rels", &[("officeDocument", root)])?;
    let mut types = std::mem::take(&mut office.types);
    types.push_str("</Types>");
    office.write("[Content_Types].xml", &types)?;
    Ok(office.zip.finish()?.into_inner().into())
}
