use super::*;
use std::fs;

const SIZE: Size = Size {
    w: 960.,
    h: 600.,
    scale: 1.,
};
const TABLE: &str = "지역\t금액\n서울\t3\n부산\t1\n서울\t7";

fn blank() -> Result<Tab> {
    let mut t = Tab::Active(Box::new(Grid::new()?));
    t.view(SIZE)?;
    Ok(t)
}
fn grid(t: &Tab) -> &Grid {
    let Tab::Active(g) = t else {
        panic!("locked workbook")
    };
    g
}
fn value(t: &mut Tab, id: &str, text: &str) -> Result<()> {
    t.event(Event::Value(id.into(), text.into()))
        .with_context(|| format!("set {id}"))
}
fn act(t: &mut Tab, id: &str) -> Result<()> {
    t.event(Event::Action(id.into()))
        .with_context(|| format!("action {id}"))
}
fn go(t: &mut Tab, address: &str) -> Result<()> {
    value(t, "address", address)
}
fn key(t: &mut Tab, k: &str) -> Result<()> {
    t.event(Event::Key(Key {
        key: k.into(),
        ctrl: false,
        shift: false,
        alt: false,
    }))
}
fn cell(s: &str) -> CellRef {
    CellRef::parse(s).unwrap()
}
fn content(t: &Tab, c: &str) -> String {
    let g = grid(t);
    display::cell_text(g.book(), g.sheet(), cell(c))
}
fn roundtrip(t: &mut Tab) -> Result<Tab> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("테스트.xlsx");
    t.write(&path, "")?;
    let mut out = Tab::from_bytes("테스트.xlsx".into(), fs::read(path)?)?;
    out.view(SIZE)?;
    Ok(out)
}
fn point([x, y, w, h]: Rect) -> Point {
    [x + w * 0.5, y + h * 0.5]
}
fn drag(t: &mut Tab, from: Point, to: Point) -> Result<()> {
    for (phase, at) in [(Phase::Down, from), (Phase::Move, to), (Phase::Up, to)] {
        t.event(Event::Pointer(Pointer {
            phase,
            at,
            button: Button::Left,
            delta: [0., 0.],
            clicks: 1,
            ctrl: false,
            shift: false,
            alt: false,
        }))?;
        t.view(SIZE)?;
    }
    Ok(())
}

#[test]
fn typing_ime_edits_are_transactional_and_undo_tracks_save_points() -> Result<()> {
    let mut t = blank()?;
    let start = t.revision();
    assert!(t.text_input().is_some());
    let tmp = tempfile::tempdir()?;
    let draft = tmp.path().join("recover.xlsx");
    value(&mut t, "input", "가나")?;
    value(&mut t, "input", "다")?;
    assert_ne!(start, t.revision());
    assert!(!t.autosave(&draft)?);
    assert!(!draft.exists());
    key(&mut t, "left")?;
    key(&mut t, "backspace")?;
    value(&mut t, "input", "한")?;
    key(&mut t, "enter")?;
    assert_eq!(grid(&t).cell(), cell("A2"));
    assert_eq!(content(&t, "A1"), "가한다");
    let saved = t.revision();
    assert!(t.autosave(&draft)?);
    assert_eq!(
        content(
            &Tab::from_bytes("recover.xlsx".into(), fs::read(&draft)?)?,
            "A1"
        ),
        "가한다"
    );
    go(&mut t, "A1")?;
    key(&mut t, "f2")?;
    value(&mut t, "input", "x")?;
    key(&mut t, "escape")?;
    assert_eq!(t.revision(), saved);
    assert!(t.can_undo());
    t.event(Event::Undo)?;
    assert_eq!(content(&t, "A1"), "");
    assert_eq!(start, t.revision());
    assert!(t.can_redo());
    t.event(Event::Redo)?;
    assert_eq!(content(&t, "A1"), "가한다");
    assert_eq!(saved, t.revision());
    t.event(Event::Undo)?;
    go(&mut t, "A1")?;
    value(&mut t, "cell", "새 값")?;
    assert!(!t.can_redo());
    assert_ne!(t.revision(), saved);
    value(&mut t, "input", "저장 중")?;
    assert_eq!(content(&roundtrip(&mut t)?, "A1"), "저장 중");
    Ok(())
}

#[test]
fn clipboard_formulas_recalculate_copy_relative_references_and_roundtrip() -> Result<()> {
    let mut t = blank()?;
    t.paste("3\t4\n5\t6")?;
    go(&mut t, "C1")?;
    value(&mut t, "cell", "=A1+B1")?;
    assert_eq!(content(&t, "C1"), "7");
    let version = t.revision();
    let text = t.copy(false)?.unwrap();
    assert_eq!(text, "7");
    go(&mut t, "C2")?;
    assert_eq!(t.revision(), version);
    t.paste(&text)?;
    assert_eq!(grid(&t).raw(), "=A2+B2");
    assert_eq!(content(&t, "C2"), "11");
    go(&mut t, "A2")?;
    value(&mut t, "cell", "15")?;
    assert_eq!(content(&t, "C2"), "21");
    go(&mut t, "D1")?;
    value(&mut t, "cell", "=SUM(C1:C2)")?;
    act(&mut t, "home.bold")?;
    act(&mut t, "home.italic")?;
    value(&mut t, "format", "0.00")?;
    let mut t = roundtrip(&mut t)?;
    assert!(!grid(&t).doc().scripts_trusted);
    assert_eq!(content(&t, "D1"), "28.00");
    let view = t.view(SIZE)?;
    assert!(
        view.scene
            .marks
            .iter()
            .any(|m| matches!(m,Mark::StyledText(_,text,_,_,true,true,_) if text=="28.00"))
    );
    go(&mut t, "C2")?;
    assert_eq!(grid(&t).raw(), "=A2+B2");
    let _ = t.copy(false)?;
    go(&mut t, "D3")?;
    t.paste("외부 텍스트")?;
    assert_eq!(content(&t, "D3"), "외부 텍스트");
    Ok(())
}

#[test]
fn tables_sort_and_filter_preserve_header_rows_and_undo() -> Result<()> {
    let mut t = blank()?;
    t.paste(TABLE)?;
    go(&mut t, "A1:B4")?;
    act(&mut t, "table")?;
    value(&mut t, "table-name", "Sales")?;
    assert_eq!(grid(&t).sheet().tables.len(), 1);
    go(&mut t, "B2")?;
    let before = t.revision();
    act(&mut t, "sort-up")?;
    assert_eq!(content(&t, "A1"), "지역");
    assert_eq!(content(&t, "A2"), "부산");
    assert_eq!(content(&t, "B2"), "1");
    t.event(Event::Undo)?;
    assert_eq!(t.revision(), before);
    assert_eq!(content(&t, "A2"), "서울");
    t.event(Event::Redo)?;
    go(&mut t, "A2")?;
    value(&mut t, "filter-value", "서울")?;
    t.view(SIZE)?;
    assert!(!grid(&t).layout.rows.visible.contains(&1));
    act(&mut t, "data.clearFilter")?;
    t.view(SIZE)?;
    assert!(grid(&t).layout.rows.visible.contains(&1));
    let mut t = roundtrip(&mut t)?;
    assert_eq!(grid(&t).sheet().tables[0].name, "Sales");
    go(&mut t, "B2")?;
    value(&mut t, "cell", "42")?;
    assert_eq!(content(&t, "B2"), "42");
    act(&mut t, "table.convertToRange")?;
    assert!(grid(&t).sheet().tables.is_empty());
    Ok(())
}

#[test]
fn pivot_grouping_aggregates_and_refreshes_real_source_data() -> Result<()> {
    let mut t = blank()?;
    t.paste(TABLE)?;
    go(&mut t, "A1:B4")?;
    let source = grid(&t).sheet().name.clone();
    act(&mut t, "pivot")?;
    assert_eq!(grid(&t).book().sheets.len(), 2);
    assert_eq!(grid(&t).sheet().pivots.len(), 1);
    let data = |t: &Tab| {
        (1..=12)
            .map(|i| content(t, &format!("B{i}")))
            .collect::<Vec<_>>()
    };
    let values = data(&t);
    assert!(values.iter().any(|v| v == "10"), "{values:?}");
    assert!(values.iter().any(|v| v == "11"), "{values:?}");
    let mut t = roundtrip(&mut t)?;
    let data_tab = grid(&t)
        .book()
        .sheets
        .iter()
        .position(|s| s.name == source)
        .unwrap();
    let pivot_tab = grid(&t)
        .book()
        .sheets
        .iter()
        .position(|s| !s.pivots.is_empty())
        .unwrap();
    act(&mut t, &format!("tab:{data_tab}"))?;
    go(&mut t, "B2")?;
    value(&mut t, "cell", "5")?;
    act(&mut t, &format!("tab:{pivot_tab}"))?;
    assert_eq!(grid(&t).sheet().pivots.len(), 1);
    let id = grid(&t).sheet().pivots[0].id;
    act(&mut t, &format!("refresh:{id}"))?;
    let values = data(&t);
    assert!(values.iter().any(|v| v == "12"), "{values:?}");
    Ok(())
}
#[test]
fn chart_raster_is_cached_rebuilt_and_editable_after_save() -> Result<()> {
    let mut t = blank()?;
    t.paste(TABLE)?;
    go(&mut t, "A1:B4")?;
    act(&mut t, "chart:column")?;
    assert!(grid(&t).active_chart().is_some());
    fn chart(t: &mut Tab) -> Result<Arc<image::RgbaImage>> {
        t.view(SIZE)?
            .scene
            .marks
            .into_iter()
            .find_map(|m| {
                if let Mark::Image(_, pic) = m {
                    Some(pic)
                } else {
                    None
                }
            })
            .context("chart image")
    }
    let pic = chart(&mut t)?;
    assert!(pic.pixels().any(|p| p.0[0] != p.0[1]));
    assert!(Arc::ptr_eq(&pic, &chart(&mut t)?));
    value(&mut t, "chart-title", "지역 합계")?;
    act(&mut t, "chart:line")?;
    assert_eq!(grid(&t).sheet().charts.len(), 1);
    assert_ne!(pic, chart(&mut t)?);
    let mut t = roundtrip(&mut t)?;
    assert_eq!(grid(&t).sheet().charts.len(), 1);
    let rendered = t.view(SIZE)?;
    assert!(
        rendered
            .scene
            .marks
            .iter()
            .any(|m| matches!(m,Mark::StyledText(_,s,_,_,_,_,_) if s=="지역 합계"))
    );
    let old = grid(&t).layout.objects[0].0;
    let from = point(old);
    drag(&mut t, from, [from[0] + 100., from[1] + 34.])?;
    let new = grid(&t).layout.objects[0].0;
    assert!((new[0] - old[0] - 100.).abs() < 2.);
    act(&mut t, "object-delete")?;
    assert!(grid(&t).sheet().charts.is_empty());
    t.event(Event::Undo)?;
    assert_eq!(grid(&t).sheet().charts.len(), 1);
    Ok(())
}

#[test]
fn pointer_selection_fill_resize_and_sparse_frozen_panes() -> Result<()> {
    let mut t = blank()?;
    t.paste("10\n20")?;
    t.view(SIZE)?;
    let at = |t: &Tab, c: &str| point(grid(t).layout.bounds(RangeRef::cell(cell(c))));
    let start = at(&t, "A1");
    let end = at(&t, "A2");
    drag(&mut t, start, end)?;
    assert_eq!(grid(&t).range().a1(), "A1:A2");
    let fill = point(grid(&t).layout.fill.unwrap());
    let dest = at(&t, "A4");
    drag(&mut t, fill, dest)?;
    assert_eq!(content(&t, "A4"), "40");
    let cols = &grid(&t).layout.cols;
    let old = cols.size(0);
    let edge = [cols.pos(1), grid(&t).layout.rows.head - 10.];
    drag(&mut t, edge, [edge[0] + 40., edge[1]])?;
    assert!(
        (grid(&t).layout.cols.size(0) - old - 40.).abs() < 3.,
        "{old} → {} {edge:?} z{}",
        grid(&t).layout.cols.size(0),
        grid(&t).layout.z
    );
    go(&mut t, "B2")?;
    act(&mut t, "freeze")?;
    go(&mut t, "XFD1048576")?;
    value(&mut t, "cell", "끝")?;
    let version = t.revision();
    let v = t.view(SIZE)?;
    assert!(v.scene.marks.len() < 5000);
    assert!(grid(&t).layout.rows.visible.contains(&0));
    assert!(grid(&t).layout.cols.visible.contains(&0));
    assert!(grid(&t).layout.rows.visible.contains(&(MAX_ROWS - 1)));
    assert!(grid(&t).layout.cols.visible.contains(&(MAX_COLS - 1)));
    let last = at(&t, "XFD1048576");
    assert_eq!(grid(&t).layout.cell_at(last), cell("XFD1048576"));
    key(&mut t, "right")?;
    key(&mut t, "down")?;
    assert_eq!(grid(&t).cell(), cell("XFD1048576"));
    go(&mut t, "A1")?;
    value(&mut t, "zoom", "125%")?;
    t.view(SIZE)?;
    assert_eq!(t.revision(), version);
    assert!(grid(&t).layout.rows.visible.contains(&1));
    Ok(())
}

#[test]
fn sheet_tabs_search_annotations_and_conditional_styles_survive_save() -> Result<()> {
    let mut t = blank()?;
    t.paste(TABLE)?;
    value(&mut t, "sheet-name", "매출")?;
    go(&mut t, "B2:B4")?;
    act(&mut t, "cond-bar")?;
    let view = t.view(SIZE)?;
    assert!(
        view.scene
            .marks
            .iter()
            .any(|m| matches!(m,Mark::Tint(_,_,a) if *a==0.5))
    );
    go(&mut t, "A3")?;
    value(&mut t, "comment", "확인 바랍니다")?;
    assert!(grid(&t).sheet().comments.contains_key(&cell("A3")));
    let plus = point(grid(&t).layout.plus);
    drag(&mut t, plus, plus)?;
    assert_eq!(grid(&t).book().sheets.len(), 2);
    value(&mut t, "sheet-name", "합계")?;
    value(&mut t, "cell", "=SUM('매출'!B2:B4)")?;
    assert_eq!(content(&t, "A1"), "11");
    let version = t.revision();
    let tab = point(grid(&t).layout.tabs[0].0);
    drag(&mut t, tab, tab)?;
    assert_eq!(grid(&t).sheet().name, "매출");
    act(&mut t, "find")?;
    assert_eq!(t.take_focus().as_deref(), Some("query"));
    value(&mut t, "query", "서울")?;
    value(&mut t, "replacement", "대구")?;
    assert_eq!(t.revision(), version);
    act(&mut t, "replace-all")?;
    assert_eq!(content(&t, "A2"), "대구");
    assert_eq!(content(&t, "A4"), "대구");
    let mut t = roundtrip(&mut t)?;
    act(&mut t, "tab:0")?;
    assert_eq!(grid(&t).sheet().name, "매출");
    assert!(grid(&t).sheet().comments.contains_key(&cell("A3")));
    act(&mut t, "tab:1")?;
    assert_eq!(grid(&t).sheet().name, "합계");
    assert_eq!(content(&t, "A1"), "11");
    Ok(())
}

#[test]
fn drop_import_and_export_never_run_workbook_code_or_overwrite_imports() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let csv = tmp.path().join("매출.csv");
    let sample = TABLE.replace('\t', ",");
    fs::write(&csv, sample.as_bytes())?;
    let mut t = Tab::from_bytes("매출.csv".into(), fs::read(&csv)?)?;
    assert!(!t.can_replace_source());
    assert_eq!(content(&t, "A2"), "서울");
    assert!(act(&mut t, "file.open").is_err());
    assert!(act(&mut t, "macros.run").is_err());
    assert!(!grid(&t).doc().scripts_trusted);
    assert!(grid(&t).book().source_dir.is_none());
    let mut t = blank()?;
    t.event(Event::Files("drop".into(), vec![csv]))?;
    assert_eq!(content(&t, "A2"), "서울");
    let version = t.revision();
    for format in ["pdf", "sheet-pdf", "csv", "tsv", "html"] {
        let p = tmp.path().join(format);
        t.write(&p, format)
            .with_context(|| format!("export {format}"))?;
        let bytes = fs::read(p)?;
        if format.ends_with("pdf") {
            assert!(bytes.starts_with(b"%PDF-"));
        } else {
            assert!(String::from_utf8_lossy(&bytes).contains("부산"));
        }
    }
    go(&mut t, "A1:B3")?;
    t.write(&tmp.path().join("area.pdf"), "area-pdf")?;
    assert_eq!(t.revision(), version);
    let image = tmp.path().join("sample.png");
    image::RgbaImage::from_pixel(32, 20, image::Rgba([15, 80, 117, 255])).save(&image)?;
    t.event(Event::Files("drop".into(), vec![image]))?;
    let mut t = roundtrip(&mut t)?;
    assert_eq!(grid(&t).sheet().images.len(), 1);
    let v = t.view(SIZE)?;
    assert!(
        v.scene
            .marks
            .iter()
            .any(|m| matches!(m,Mark::Image(_,img) if img.get_pixel(0,0).0==[15,80,117,255]))
    );
    assert!(Tab::from_bytes("broken.xlsx".into(), b"PK\x03\x04invalid".to_vec()).is_err());
    assert!(Tab::from_bytes("blank.xlsx".into(), Vec::new()).is_err());
    Ok(())
}

#[test]
fn korean_pdf_output_is_searchable_in_both_pages_and_charts() -> Result<()> {
    use pdfcraft_render::{PageRenderer, RenderRequest, RequestKind};
    let mut t = blank()?;
    t.paste(TABLE)?;
    go(&mut t, "A1:B4")?;
    act(&mut t, "chart:column")?;
    value(&mut t, "chart-title", "지역 합계")?;
    act(&mut t, "add-sheet")?;
    value(&mut t, "cell", "지점 12")?;
    let data = t.ready()?.pdf("all")?;
    let mut session = pdfcraft_engine::Session::new();
    session.set_javascript(false);
    let id = session.open("매출.pdf", None, Arc::new(data), None)?;
    let doc = session.get(id).unwrap();
    let config = session.render_config(id).unwrap().on_screen();
    let mut renderer = PageRenderer::new(doc.display.clone(), config);
    let mut texts = vec![];
    for page in 0..2 {
        let output = renderer.render(RenderRequest {
            page,
            kind: RequestKind::Text,
            ..Default::default()
        });
        let text = output.text.context("missing searchable text")?.plain_text();
        texts.push(text);
    }
    let first = texts[0].replace(char::is_whitespace, "");
    assert!(first.contains("부산"), "{texts:?}");
    assert!(first.contains("지역합계"), "{texts:?}");
    assert!(texts[1].contains("지점"), "{texts:?}");
    Ok(())
}

#[test]
fn protected_documents_skip_recovery_and_templates_always_save_a_copy() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let recovery = temp.path().join("autosave.xlsx");
    let wb = Workbook::new();
    let mut t = Tab::imported(
        "보호.xlsx".to_owned(),
        wb,
        vec![io::DECRYPTED_NOTICE.into()],
    )?;
    assert!(!t.can_replace_source());
    assert!(!t.autosave(&recovery)?);
    assert!(!recovery.exists());
    let t = Tab::imported("서식.xltx".to_owned(), Workbook::new(), vec![])?;
    assert!(!t.can_replace_source());
    let mut t = blank()?;
    assert!(act(&mut t, "data.externalConnections").is_err());
    assert!(act(&mut t, "file.open").is_err());
    assert!(act(&mut t, "file.saveAs").is_err());
    assert_eq!(t.revision(), 0);
    Ok(())
}

#[test]
fn picking_a_range_while_editing_a_formula_changes_only_the_formula() -> Result<()> {
    let mut t = blank()?;
    t.paste(TABLE)?;
    go(&mut t, "C2")?;
    value(&mut t, "input", "=SUM(")?;
    t.view(SIZE)?;
    let origin = point(grid(&t).layout.bounds(RangeRef::cell(cell("B2"))));
    let dest = point(grid(&t).layout.bounds(RangeRef::cell(cell("B4"))));
    drag(&mut t, origin, dest)?;
    assert_eq!(grid(&t).cell(), cell("C2"));
    assert_eq!(grid(&t).draft.as_ref().unwrap().text, "=SUM(B2:B4");
    value(&mut t, "input", ")")?;
    key(&mut t, "enter")?;
    assert_eq!(content(&t, "C2"), "11");
    t.event(Event::Undo)?;
    assert_eq!(content(&t, "C2"), "");
    assert_eq!(content(&t, "B4"), "7");
    let revision = t.revision();
    go(&mut t, "A1")?;
    assert!(value(&mut t, "input", &"가".repeat(MAX_CELL_CHARS as usize + 1)).is_err());
    assert!(grid(&t).draft.is_none());
    assert_eq!(content(&t, "A1"), "지역");
    assert_eq!(t.revision(), revision);
    t.event(Event::Pointer(Pointer {
        phase: Phase::Wheel,
        at: [300., 200.],
        button: Button::None,
        delta: [-520., -1300.],
        clicks: 0,
        shift: false,
        ctrl: false,
        alt: false,
    }))?;
    t.view(SIZE)?;
    assert!(t.text_input().is_some());
    value(&mut t, "input", "입력")?;
    t.view(SIZE)?;
    assert!(grid(&t).layout.rows.visible.contains(&0));
    Ok(())
}
