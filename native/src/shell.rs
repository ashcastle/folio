//! One document strip. The left navigator only owns rows, cells or headings.
use crate::{
    actions::Op,
    appkit::Edit,
    desk::{Desk, Surface, Tab},
    document::Kind,
    home,
};
use gpui::{
    Background, ClickEvent, Context, Div, ElementId, FontWeight, Image, ImageFormat, Img,
    MouseButton, Stateful, Window, div, img, linear_color_stop, linear_gradient, prelude::*, px,
    rgb, uniform_list,
};
use std::sync::{Arc, OnceLock};

const FACE: u32 = 0xece9d8;
const EDGE: u32 = 0xaca899;
const SELECT: u32 = 0x316ac5;
const HOVER: u32 = 0xc1d2ee;
const FRAME: u32 = 0x0855dc;
const MENUS: [(&str, f32); 5] = [
    ("파일(F)", 56.),
    ("편집(E)", 56.),
    ("보기(V)", 56.),
    ("창(W)", 48.),
    ("도움말(H)", 69.),
];

macro_rules! icon{
    ($($name:literal),+$(,)?)=>{
        fn art(name:&str)->Img{
            let image=match name{
                $($name=>{
                    static DATA:OnceLock<Arc<Image>>=OnceLock::new();
                    DATA.get_or_init(||Arc::new(Image::from_bytes(ImageFormat::Svg,include_bytes!(concat!("../art/",$name,".svg")).to_vec()))).clone()
                })+
                _=>unreachable!("missing icon {name}"),
            };
            img(image).size(px(16.)).flex_none()
        }
    }
}
icon!(
    "file-new",
    "folder-open",
    "save",
    "printer",
    "search",
    "undo-2",
    "redo-2",
    "markdown",
    "file-text",
    "hwp-document",
    "pdf-document",
    "presentation",
    "sheet-document",
    "panel-right-close",
    "bold",
    "italic",
    "table-2",
    "plus",
    "minus"
);
fn doc_icon(k: Kind) -> &'static str {
    match k {
        Kind::Hwp | Kind::Hwpx => "hwp-document",
        Kind::Sheet | Kind::Csv | Kind::Tsv => "sheet-document",
        Kind::Slides => "presentation",
        Kind::Pdf => "pdf-document",
        Kind::Markdown => "markdown",
        _ => "file-text",
    }
}
fn gloss(a: u32, b: u32) -> Background {
    linear_gradient(
        180.,
        linear_color_stop(rgb(a), 0.),
        linear_color_stop(rgb(b), 1.),
    )
}
fn row() -> Div {
    div().flex().flex_row().items_center().flex_none()
}
fn tap(id: impl Into<ElementId>, op: Op, cx: &Context<Desk>) -> Stateful<Div> {
    row()
        .id(id)
        .cursor_pointer()
        .justify_center()
        .on_click(cx.listener(move |desk, _: &ClickEvent, w, cx| {
            cx.stop_propagation();
            desk.run(op, w, cx);
        }))
}
fn action(
    id: &'static str,
    label: &'static str,
    op: Op,
    selected: bool,
    cx: &Context<Desk>,
) -> Stateful<Div> {
    let hint = match id {
        "file-new" => "새 Markdown 문서 (⌘T)",
        "folder-open" => "열기 (⌘O)",
        "save" if op == Op::SaveAs => "다른 이름으로 저장 (⇧⌘S)",
        "save" => "저장 (⌘S)",
        "printer" => "인쇄 (⌘P)",
        "undo-2" => "실행 취소 (⌘Z)",
        "redo-2" => "다시 실행 (⇧⌘Z)",
        "search" => "찾기 (⌘F)",
        "bold" => "굵게 (⌘B)",
        "italic" => "기울임 (⌘I)",
        "table-2" => "표 삽입",
        "panel-right-close" => "문서 탐색 (⇧⌘L)",
        "text-preview" => "미리 보기 전환 (⇧⌘V)",
        "text-prev" => "이전 항목 (⌥⌘↑)",
        "text-next" => "다음 항목 (⌥⌘↓)",
        "minus" => "축소 (⌘−)",
        "plus" => "확대 (⌘=)",
        _ => label,
    };
    tap(id, op, cx)
        .on_hover(cx.listener(move |d, over: &bool, _, cx| {
            if *over {
                d.hint = Some(hint);
            } else if d.hint == Some(hint) {
                d.hint = None;
            }
            cx.notify();
        }))
        .h(px(22.))
        .min_w(px(23.))
        .px(px(if label.is_empty() { 3. } else { 5. }))
        .gap(px(4.))
        .rounded(px(2.))
        .border_1()
        .border_color(rgb(FACE))
        .when(selected, |b| b.bg(rgb(0xdde8fa)).border_color(rgb(SELECT)))
        .hover(|s| s.bg(rgb(HOVER)).border_color(rgb(SELECT)))
        .active(|s| s.bg(rgb(0x93b5e7)).border_color(rgb(0x184696)))
        .when(!id.starts_with("text-"), |b| b.child(art(id)))
        .child(label)
}
fn divider() -> Div {
    div()
        .w(px(2.))
        .h(px(17.))
        .mx(px(4.))
        .bg(rgb(0xffffff))
        .border_l_1()
        .border_color(rgb(EDGE))
        .flex_none()
}
fn bevel() -> Div {
    row()
        .h(px(19.))
        .min_w_0()
        .overflow_hidden()
        .px(px(6.))
        .border_1()
        .border_color(rgb(0xffffff))
        .child(
            div()
                .absolute()
                .left_0()
                .top_0()
                .bottom_0()
                .w(px(1.))
                .bg(rgb(EDGE)),
        )
        .child(
            div()
                .absolute()
                .left_0()
                .top_0()
                .right_0()
                .h(px(1.))
                .bg(rgb(EDGE)),
        )
}
fn caption(title: &str) -> Div {
    row()
        .h(px(24.))
        .w_full()
        .px(px(8.))
        .bg(gloss(0xfafaff, 0xd7e3fa))
        .border_b_1()
        .border_color(rgb(0x9bb1d2))
        .font_weight(FontWeight::BOLD)
        .text_color(rgb(0x144389))
        .child(title.to_owned())
}
fn titlebar(t: Option<&Tab>, cx: &Context<Desk>) -> Div {
    let title = t
        .map(|t| format!("{} - Folio", t.name()))
        .unwrap_or_else(|| "Folio".to_owned());
    let mut bar = row()
        .relative()
        .w_full()
        .h(px(27.))
        .px(px(3.))
        .gap(px(2.))
        .text_color(rgb(0xffffff))
        .bg(gloss(0x127aff, 0x0045c8))
        .border_b_1()
        .border_color(rgb(0x003cb5))
        .child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .right_0()
                .h(px(5.))
                .bg(gloss(0x63aeff, 0x1074f6)),
        )
        .child(
            row()
                .id("caption")
                .flex_1()
                .min_w_0()
                .h_full()
                .pl(px(2.))
                .gap(px(5.))
                .overflow_hidden()
                .on_mouse_down(MouseButton::Left, |e, w, _| {
                    if e.click_count == 2 {
                        w.zoom_window();
                    } else {
                        w.start_window_move();
                    }
                })
                .child(art(t.map(|t| doc_icon(t.doc.kind)).unwrap_or("file-text")))
                .child(
                    div()
                        .flex_1()
                        .truncate()
                        .text_size(px(12.5))
                        .font_weight(FontWeight::BOLD)
                        .child(title),
                ),
        );
    for (i, op) in [Op::Minimize, Op::Maximize, Op::Quit]
        .into_iter()
        .enumerate()
    {
        let red = i == 2;
        let glyph = match i {
            0 => div()
                .mt(px(9.))
                .mr(px(4.))
                .w(px(9.))
                .h(px(3.))
                .bg(rgb(0xffffff)),
            1 => div()
                .size(px(11.))
                .border_2()
                .border_t(px(3.))
                .border_color(rgb(0xffffff)),
            _ => div()
                .font_weight(FontWeight::BOLD)
                .text_size(px(19.))
                .line_height(px(19.))
                .child("×"),
        };
        bar = bar.child(
            tap(("window", i), op, cx)
                .size(px(21.))
                .rounded(px(3.))
                .border_1()
                .border_color(rgb(0xf6faff))
                .bg(if red {
                    gloss(0xff9876, 0xd7290a)
                } else {
                    gloss(0x79aeff, 0x1357da)
                })
                .hover(move |s| {
                    s.bg(if red {
                        gloss(0xffbb76, 0xfa3607)
                    } else {
                        gloss(0xa8cdff, 0x3181f7)
                    })
                })
                .active(move |s| s.bg(rgb(if red { 0xbc260d } else { 0x144a9c })))
                .child(glyph),
        );
    }
    bar
}
fn strip(desk: &Desk, cx: &Context<Desk>) -> Div {
    let mut bar = row()
        .w_full()
        .h(px(25.))
        .px(px(2.))
        .bg(rgb(FACE))
        .border_b_1()
        .border_color(rgb(EDGE));
    let is_doc = desk.surface == Surface::Document;
    for (i, (name, width)) in MENUS
        .iter()
        .enumerate()
        .take(if is_doc { MENUS.len() } else { 0 })
    {
        bar = bar.child(
            tap(("menu", i), Op::ShowMenu(i), cx)
                .h_full()
                .w(px(*width))
                .border_1()
                .border_color(rgb(FACE))
                .when(desk.menu == Some(i), |d| {
                    d.bg(rgb(0xffffff)).border_color(rgb(SELECT))
                })
                .hover(|s| s.bg(rgb(HOVER)).border_color(rgb(SELECT)))
                .on_hover(cx.listener(move |d, over: &bool, w, cx| {
                    if *over && d.menu.is_some_and(|n| n != i) {
                        d.run(Op::ShowMenu(i), w, cx);
                    }
                }))
                .child(*name),
        );
    }
    bar = bar.child(
        tap("show-home", Op::Home, cx)
            .h_full()
            .px(px(8.))
            .gap(px(4.))
            .when(!is_doc, |b| b.child(art("folder-open")))
            .when(desk.surface == Surface::Home, |b| {
                b.text_color(rgb(0x114587)).font_weight(FontWeight::BOLD)
            })
            .hover(|s| s.bg(rgb(HOVER)))
            .child("시작"),
    );
    if desk.workspace.is_some() {
        bar = bar.child(
            tap("workspace", Op::Tool("resume"), cx)
                .h_full()
                .px(px(7.))
                .gap(px(5.))
                .when(desk.surface == Surface::Workspace, |b| {
                    b.bg(rgb(0xffffff)).font_weight(FontWeight::BOLD)
                })
                .hover(|s| s.bg(rgb(HOVER)))
                .child("편집기")
                .child(
                    tap("close-workspace", Op::DropWorkspace, cx)
                        .size(px(16.))
                        .hover(|s| s.bg(rgb(0xcd3d24)).text_color(rgb(0xffffff)))
                        .child("×"),
                ),
        );
    }
    let mut tabs = row()
        .id("tabs")
        .flex_1()
        .h_full()
        .min_w_0()
        .overflow_x_scroll()
        .track_scroll(&desk.tab_scroll);
    for (i, tab) in desk.tabs.iter().enumerate() {
        let selected = is_doc && desk.active == i;
        tabs = tabs.child(
            tap(("tab", tab.id), Op::Tab(i), cx)
                .on_mouse_up(
                    MouseButton::Middle,
                    cx.listener(move |d, _, w, cx| {
                        cx.stop_propagation();
                        d.run(Op::Drop(i), w, cx);
                    }),
                )
                .max_w(px(192.))
                .min_w(px(96.))
                .h(px(if selected { 24. } else { 21. }))
                .mt(px(if selected { 0. } else { 3. }))
                .border_1()
                .border_color(rgb(if selected { 0x829ac1 } else { 0xb0aa94 }))
                .rounded_t(px(3.))
                .border_b_0()
                .pl(px(5.))
                .pr(px(2.))
                .gap(px(4.))
                .bg(gloss(0xfdfcf6, 0xe4e0ce))
                .hover(|s| s.bg(rgb(0xfffcf0)))
                .when(selected, |d| {
                    d.pt(px(2.))
                        .child(
                            div()
                                .absolute()
                                .left_0()
                                .top_0()
                                .right_0()
                                .h(px(2.))
                                .bg(rgb(0xffbd43)),
                        )
                        .font_weight(FontWeight::BOLD)
                        .bg(rgb(0xffffff))
                })
                .child(art(doc_icon(tab.doc.kind)))
                .child(div().min_w_0().truncate().child(tab.name()))
                .child(
                    tap(("close", tab.id), Op::Drop(i), cx)
                        .size(px(16.))
                        .text_color(rgb(0x455064))
                        .text_size(px(14.))
                        .rounded(px(2.))
                        .hover(|s| s.bg(rgb(0xe24924)).text_color(rgb(0xffffff)))
                        .child("×"),
                ),
        );
    }
    let mut tail = bar.child(divider()).child(tabs);
    if desk.tabs.len() > 1 && desk.strip_width < px(335. + 122. * desk.tabs.len() as f32) {
        for (direction, label) in [(-1, "◀"), (1, "▶")] {
            tail = tail.child(
                tap(label, Op::Switch(direction), cx)
                    .w(px(18.))
                    .h_full()
                    .text_size(px(10.))
                    .text_color(rgb(0x244372))
                    .hover(|s| s.bg(rgb(HOVER)))
                    .child(label),
            );
        }
    }
    tail.child(
        tap("add", Op::Home, cx)
            .w(px(26.))
            .h_full()
            .text_size(px(18.))
            .text_color(rgb(0x14569a))
            .hover(|s| s.bg(rgb(HOVER)))
            .child("+"),
    )
}

fn can_print(tab: &Tab) -> bool {
    tab.doc.kind.plain() || matches!(tab.doc.kind, Kind::Hwp | Kind::Hwpx | Kind::Pdf)
}
fn toolbar(tab: &Tab, cx: &Context<Desk>) -> Div {
    let mut b = row()
        .id("tools")
        .w_full()
        .h_full()
        .px(px(3.))
        .overflow_x_scroll()
        .child(divider())
        .child(action("file-new", "", Op::New(Kind::Markdown), false, cx))
        .child(action("folder-open", "", Op::Open, false, cx))
        .child(action(
            "save",
            "",
            if tab.doc.kind == Kind::Pdf {
                Op::SaveAs
            } else {
                Op::Save
            },
            false,
            cx,
        ))
        .when(can_print(tab), |d| {
            d.child(action("printer", "", Op::Print, false, cx))
        })
        .child(divider());
    if tab.pdf.is_none() && tab.editor.is_some() {
        b = b
            .child(action("undo-2", "", Op::Edit(Edit::Undo), false, cx))
            .child(action("redo-2", "", Op::Edit(Edit::Redo), false, cx))
            .child(action("search", "", Op::Edit(Edit::Find), false, cx))
            .child(divider());
        if !tab.doc.kind.plain() || tab.doc.kind == Kind::Markdown {
            b = b.child(action(
                "panel-right-close",
                "탐색",
                Op::Outline,
                tab.outline,
                cx,
            ));
        }
        if tab.doc.kind == Kind::Markdown {
            b = b
                .child(divider())
                .child(action("bold", "", Op::Emphasis(true), false, cx))
                .child(action("italic", "", Op::Emphasis(false), false, cx))
                .child(action("table-2", "", Op::Table, false, cx));
        }
    }
    if matches!(tab.doc.kind, Kind::Hwp | Kind::Hwpx | Kind::Markdown) {
        b = b.child(action(
            "text-preview",
            if tab.pdf.is_some() {
                "편집으로"
            } else {
                "미리 보기"
            },
            Op::Preview,
            tab.mode(),
            cx,
        ));
    }
    if tab.pdf.is_some() || !tab.doc.kind.plain() {
        b = b
            .child(divider())
            .child(action("text-prev", "◀", Op::Step(-1), false, cx))
            .child(action("text-next", "▶", Op::Step(1), false, cx));
    }
    b = b
        .child(divider())
        .child(action("minus", "", Op::Zoom(-1), false, cx));
    let zoom = if let Some(pdf) = &tab.pdf {
        match &pdf.proof {
            Some(p) if p.zoom != 100 => format!("{}%", p.zoom),
            _ => "쪽 맞춤".into(),
        }
    } else {
        format!("{}%", tab.zoom)
    };
    b = b
        .child(
            tap("zoom", Op::Zoom(0), cx)
                .w(px(55.))
                .h(px(20.))
                .bg(rgb(0xffffff))
                .border_1()
                .border_color(rgb(0x7f9db9))
                .hover(|s| s.border_color(rgb(0x245edb)))
                .child(zoom),
        )
        .child(action("plus", "", Op::Zoom(1), false, cx));
    if tab.doc.path.is_some() && !tab.doc.kind.plain() {
        b = b.child(divider()).child(action(
            "text-compat",
            "페이지 · 서식 편집",
            Op::Compatibility,
            false,
            cx,
        ));
    }
    row()
        .w_full()
        .h(px(27.))
        .bg(rgb(FACE))
        .border_t_1()
        .border_b_1()
        .border_color(rgb(EDGE))
        .child(
            div()
                .absolute()
                .top_0()
                .left_0()
                .right_0()
                .h(px(1.))
                .bg(rgb(0xffffff)),
        )
        .child(b)
}
fn item(desk: &Desk, i: usize, cx: &Context<Desk>) -> Stateful<Div> {
    let tab = desk.current().unwrap();
    let selected = tab.selected() == Some(i);
    let mut row = tap(("entry", i), Op::Row(i), cx)
        .w_full()
        .justify_start()
        .flex_col()
        .items_start()
        .overflow_hidden()
        .px(px(7.))
        .border_b_1()
        .border_color(rgb(0xe0e6ef))
        .py(px(3.))
        .when(!selected, |r| r.hover(|s| s.bg(rgb(0xe8f1ff))))
        .when(selected, |r| {
            r.bg(rgb(SELECT))
                .text_color(rgb(0xffffff))
                .border_color(rgb(0x104ba2))
        });
    if tab.doc.kind == Kind::Markdown {
        row = row
            .h(px(27.))
            .justify_center()
            .child(div().w_full().truncate().child(tab.lines[i].1.clone()));
    } else {
        let field = &tab.doc.fields[i];
        let label = format!(
            "{}{}",
            field.label,
            if field.changed() {
                " *"
            } else if field.read_only {
                "  ·  읽기 전용"
            } else {
                ""
            }
        );
        let snippet = if field.value.is_empty() {
            "(빈 항목)".to_owned()
        } else {
            field
                .value
                .chars()
                .take(80)
                .collect::<String>()
                .replace(['\n', '\r', '\t'], " ")
        };
        row = row
            .h(px(42.))
            .child(
                div()
                    .w_full()
                    .truncate()
                    .font_weight(FontWeight::BOLD)
                    .when(!selected, |e| e.text_color(rgb(0x1a4f90)))
                    .child(label),
            )
            .child(div().w_full().truncate().text_size(px(12.)).child(snippet));
    }
    row
}
fn navigator(tab: &Tab, width: f32, cx: &mut Context<Desk>) -> Div {
    let count = tab.items_count();
    let what = match tab.doc.kind {
        Kind::Markdown => "개요",
        Kind::Sheet => "셀",
        Kind::Slides => "슬라이드 텍스트",
        _ => "문단",
    };
    let mut col = div()
        .flex_none()
        .flex()
        .flex_col()
        .h_full()
        .w(px(width))
        .bg(rgb(0xffffff))
        .border_r_1()
        .border_color(rgb(0x879ebb))
        .child(caption(&format!("{what}  ({count})")));
    if count == 0 {
        col = col.child(
            div()
                .p(px(10.))
                .text_color(rgb(0x526680))
                .child("제목을 입력하면 개요에 표시됩니다."),
        );
    } else {
        col = col.child(
            uniform_list(
                ("entries", tab.id),
                count,
                cx.processor(|desk, range: std::ops::Range<usize>, _, cx| {
                    range.map(|i| item(desk, i, cx)).collect()
                }),
            )
            .track_scroll(&tab.items)
            .w_full()
            .flex_1()
            .min_h_0(),
        );
    }
    col
}
fn body(tab: &Tab, width: f32, height: f32, cx: &mut Context<Desk>) -> Div {
    let body = row()
        .items_start()
        .relative()
        .flex_1()
        .min_h_0()
        .w_full()
        .overflow_hidden()
        .bg(rgb(0x808b9a));
    if let Some(pdf) = &tab.pdf {
        if let Some(page) = &pdf.proof {
            let h =
                (height - 128.).min((width - 36.) / page.ratio).max(30.) * page.zoom as f32 / 100.;
            let w = h * page.ratio;
            return body.child(
                div()
                    .id(("page", tab.id))
                    .size_full()
                    .overflow_scroll()
                    .child(
                        div()
                            .w(px(w + 24.))
                            .h(px(h + 22.))
                            .mx_auto()
                            .p(px(10.))
                            .child(
                                div()
                                    .w(px(w))
                                    .h(px(h))
                                    .bg(rgb(0xffffff))
                                    .shadow_md()
                                    .child(img(page.image.clone()).size_full()),
                            ),
                    ),
            );
        }
        return body.child(pdf.view.clone());
    }
    let Some(editor) = &tab.editor else {
        return body
            .justify_center()
            .items_center()
            .child("표시할 텍스트가 없습니다.");
    };
    let mut body = body;
    if tab.outline {
        body = body.child(navigator(
            tab,
            if width >= 1000. {
                224.
            } else if width >= 720. {
                170.
            } else {
                136.
            },
            cx,
        ));
    }
    let stack = width < 815. && tab.preview.is_some();
    let pane = || {
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .bg(rgb(0xffffff))
            .overflow_hidden()
    };
    let mount = |view: &gpui::NativeView| {
        div()
            .flex_1()
            .w_full()
            .min_h_0()
            .overflow_hidden()
            .child(view.clone())
    };
    let mut views = div()
        .flex()
        .flex_1()
        .min_w_0()
        .h_full()
        .when(stack, |d| d.flex_col());
    let mut source = pane();
    if tab.preview.is_some() {
        source = source.child(caption("Markdown 원문"));
    }
    if !tab.doc.kind.plain() {
        let field = &tab.doc.fields[tab.index];
        let label = if field.read_only {
            format!("{}  ·  읽기 전용", field.label)
        } else {
            field.label.clone()
        };
        source = source.child(caption(&label));
    }
    views = views.child(source.child(mount(&editor.view)));
    if let Some(preview) = &tab.preview {
        let line = div().bg(rgb(FACE)).border_color(rgb(EDGE)).flex_none();
        views = views.child(if stack {
            line.w_full().h(px(3.)).border_y_1()
        } else {
            line.h_full().w(px(3.)).border_x_1()
        });
        views = views.child(
            pane()
                .child(caption("미리 보기"))
                .child(mount(&preview.view)),
        );
    }
    body.child(views)
}
fn status(desk: &Desk, tab: &Tab) -> Div {
    let mut detail = String::new();
    if let Some((i, n)) = tab.pdf_page {
        detail = format!("{i} / {n} 쪽");
    } else if !tab.doc.fields.is_empty() {
        let sel = tab.caret.length;
        if !tab.doc.kind.plain() {
            detail = format!("{} / {}   ·   ", tab.index + 1, tab.doc.fields.len());
        }
        detail.push_str(&format!("{}자", tab.length));
        if sel > 0 {
            let count = String::from_utf16_lossy(
                &tab.doc.fields[tab.index]
                    .value
                    .encode_utf16()
                    .skip(tab.caret.location)
                    .take(sel)
                    .collect::<Vec<_>>(),
            )
            .chars()
            .count();
            detail.push_str(&format!("   ·   {count}자 선택"));
        }
    }
    let state = if let Some(hint) = desk.hint.filter(|_| !desk.busy) {
        hint
    } else if !desk.status.is_empty() {
        desk.status.as_str()
    } else if tab.doc.dirty() {
        "수정됨"
    } else if tab.doc.kind == Kind::Pdf {
        "읽기 전용"
    } else if tab.doc.kind == Kind::Hwp {
        "사본으로 저장"
    } else if tab.doc.kind.plain() {
        "준비"
    } else {
        "텍스트 편집"
    };
    row()
        .w_full()
        .h(px(23.))
        .px(px(2.))
        .gap(px(2.))
        .bg(rgb(FACE))
        .border_t_1()
        .border_color(rgb(0xffffff))
        .child(
            bevel()
                .flex_1()
                .child(div().truncate().child(state.to_owned())),
        )
        .child(bevel().child(detail))
        .child(bevel().child(format!("탭 {} / {}", desk.active + 1, desk.tabs.len())))
        .child(bevel().child(tab.doc.kind.name()))
        .child(
            div()
                .flex_none()
                .w(px(11.))
                .overflow_hidden()
                .text_color(rgb(0x7a8492))
                .child("◢"),
        )
}

type MenuRow = (&'static str, &'static str, Op);
const RULE: MenuRow = ("", "", Op::Dismiss);
fn entries(menu: usize, t: &Tab) -> Vec<MenuRow> {
    use crate::appkit::Edit as TextOp;
    use Op::*;
    let mut v = vec![];
    match menu {
        0 => {
            v.extend([
                ("시작 화면", "⇧⌘H", Home),
                ("새 Word 문서", "", New(Kind::Word)),
                ("새 한글 문서", "", New(Kind::Hwpx)),
                ("새 스프레드시트", "", New(Kind::Sheet)),
                ("새 프레젠테이션", "", New(Kind::Slides)),
                ("새 텍스트 파일", "⌘N", New(Kind::Text)),
                ("새 Markdown 문서", "⌘T", New(Kind::Markdown)),
                ("열기…", "⌘O", Open),
                RULE,
            ]);
            if t.doc.kind != Kind::Pdf {
                v.push((
                    if t.doc.kind == Kind::Hwp {
                        "사본 저장…"
                    } else {
                        "저장"
                    },
                    "⌘S",
                    Save,
                ));
            }
            v.push(("다른 이름으로 저장…", "⇧⌘S", SaveAs));
            if can_print(t) {
                v.push(("인쇄…", "⌘P", Print));
            }
            if t.doc.path.is_some() {
                v.extend([
                    RULE,
                    ("Finder에 표시", "", Reveal),
                    ("페이지 · 서식 편집", "", Compatibility),
                ]);
            }
            v.extend([
                RULE,
                ("현재 탭 닫기", "⌘W", Close),
                ("Folio 종료", "⌘Q", Quit),
            ]);
        }
        1 => {
            if t.pdf.is_none() {
                v.extend([
                    ("실행 취소", "⌘Z", Edit(TextOp::Undo)),
                    ("다시 실행", "⇧⌘Z", Edit(TextOp::Redo)),
                    RULE,
                    ("잘라내기", "⌘X", Edit(TextOp::Cut)),
                ]);
            }
            v.push(("복사", "⌘C", Edit(TextOp::Copy)));
            if t.pdf.is_none() {
                v.push(("붙여넣기", "⌘V", Edit(TextOp::Paste)));
            }
            v.push(("전체 선택", "⌘A", Edit(TextOp::All)));
            if t.pdf.is_none() {
                v.extend([RULE, ("찾기…", "⌘F", Edit(TextOp::Find))]);
            }
            if t.doc.kind == Kind::Markdown {
                v.extend([
                    RULE,
                    ("굵게", "⌘B", Emphasis(true)),
                    ("기울임", "⌘I", Emphasis(false)),
                    ("표 삽입", "", Table),
                ]);
            }
        }
        2 => {
            if matches!(t.doc.kind, Kind::Hwp | Kind::Hwpx | Kind::Markdown) {
                v.push((
                    if t.mode() {
                        "✓  미리 보기"
                    } else {
                        "미리 보기"
                    },
                    "⇧⌘V",
                    Preview,
                ));
            }
            if t.pdf.is_none() && (!t.doc.kind.plain() || t.doc.kind == Kind::Markdown) {
                v.push((
                    if t.outline {
                        "✓  문서 탐색"
                    } else {
                        "문서 탐색"
                    },
                    "⇧⌘L",
                    Outline,
                ));
            }
            if !v.is_empty() {
                v.push(RULE);
            }
            v.extend([
                ("확대", "⌘=", Zoom(1)),
                ("축소", "⌘−", Zoom(-1)),
                ("기본 크기", "⌘0", Zoom(0)),
            ]);
        }
        3 => {
            v.extend([
                ("다음 탭", "⌃Tab", Switch(1)),
                ("이전 탭", "⌃⇧Tab", Switch(-1)),
                RULE,
                ("최소화", "", Minimize),
                ("최대화 / 이전 크기", "", Maximize),
            ]);
            if t.pdf.is_some() || t.items_count() != 0 {
                v.extend([
                    RULE,
                    ("이전 항목", "⌥⌘↑", Step(-1)),
                    ("다음 항목", "⌥⌘↓", Step(1)),
                ]);
            }
        }
        _ => v.push(("Folio 정보", "⌘,", Info)),
    }
    v
}
fn popup(menu: usize, t: &Tab, desk: &Desk, height: f32, cx: &Context<Desk>) -> Stateful<Div> {
    let x = MENUS.iter().take(menu).map(|item| item.1).sum::<f32>() + 2.;
    let mut v = div()
        .id("popup")
        .absolute()
        .top(px(51.))
        .left(px(x))
        .flex()
        .flex_col()
        .w(px(228.))
        .max_h(px(height - 58.))
        .overflow_y_scroll()
        .track_scroll(&desk.menu_scroll)
        .occlude()
        .shadow_md()
        .p(px(2.))
        .bg(rgb(0xffffff))
        .border_1()
        .border_color(rgb(0x636f8f));
    for (i, (label, key, op)) in entries(menu, t).into_iter().enumerate() {
        if label.is_empty() {
            v = v.child(
                div()
                    .flex_none()
                    .my(px(3.))
                    .ml(px(16.))
                    .h(px(1.))
                    .bg(rgb(0xcecebf)),
            );
        } else {
            v = v.child(
                tap(("command", i), op, cx)
                    .when(desk.menu_row == Some(i), |d| {
                        d.bg(rgb(SELECT)).text_color(rgb(0xffffff))
                    })
                    .on_hover(cx.listener(move |d, over: &bool, _, cx| {
                        if *over && d.menu_row != Some(i) {
                            d.menu_row = Some(i);
                            cx.notify();
                        }
                    }))
                    .w_full()
                    .px(px(11.))
                    .h(px(23.))
                    .justify_between()
                    .hover(|s| s.bg(rgb(SELECT)).text_color(rgb(0xffffff)))
                    .child(label)
                    .child(key),
            );
        }
    }
    v
}
fn next_row(rows: &[MenuRow], current: Option<usize>, forward: bool) -> Option<usize> {
    let n = rows.len();
    if n == 0 {
        return None;
    }
    let start = current.unwrap_or(if forward { n - 1 } else { 0 });
    (1..=n)
        .map(|k| (start + if forward { k } else { n - k }) % n)
        .find(|i| !rows[*i].0.is_empty())
}
impl Desk {
    fn keys(&mut self, e: &gpui::KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let key = e.keystroke.key.as_str();
        if !self.menu_focus.is_focused(w)
            || e.keystroke.modifiers.platform
            || e.keystroke.modifiers.control
            || e.keystroke.modifiers.alt
        {
            return;
        }
        let Some(tab) = self.current() else {
            return;
        };
        let op = if let Some(m) = self.menu {
            let rows = entries(m, tab);
            match key {
                "down" | "up" | "home" | "end" => {
                    let start = if matches!(key, "home" | "end") {
                        None
                    } else {
                        self.menu_row
                    };
                    self.menu_row = next_row(&rows, start, matches!(key, "down" | "home"));
                    if let Some(i) = self.menu_row {
                        self.menu_scroll.scroll_to_item(i);
                    }
                    cx.stop_propagation();
                    cx.notify();
                    return;
                }
                "left" => Op::ShowMenu((m + MENUS.len() - 1) % MENUS.len()),
                "right" => Op::ShowMenu((m + 1) % MENUS.len()),
                "enter" | "space" => {
                    if let Some(i) = self.menu_row.and_then(|i| rows.get(i)) {
                        i.2
                    } else {
                        return;
                    }
                }
                "escape" => Op::Dismiss,
                _ => return,
            }
        } else if tab.pdf.as_ref().is_some_and(|pdf| pdf.proof.is_some()) {
            match key {
                "escape" => Op::Preview,
                "left" | "pageup" => Op::Step(-1),
                "right" | "pagedown" | "space" => Op::Step(1),
                _ => return,
            }
        } else {
            return;
        };
        cx.stop_propagation();
        self.run(op, w, cx);
    }
}
impl Render for Desk {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let size = w.viewport_size();
        if self.strip_width != size.width {
            self.strip_width = size.width;
            self.tab_scroll.scroll_to_item(self.active);
        }
        let mut frame = div()
            .id("window")
            .track_focus(&self.menu_focus)
            .on_key_down(cx.listener(Desk::keys))
            .map(|root| crate::drop_files::listen(root, w, cx, Self::load))
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(rgb(FRAME))
            .px(px(3.))
            .pb(px(3.))
            .text_color(rgb(0x101010))
            .font_family(".SystemUIFont")
            .text_size(px(11.5))
            .line_height(px(16.))
            .child(titlebar(self.current(), cx))
            .child(strip(self, cx));
        if let Some(t) = self.current() {
            frame = frame
                .child(toolbar(t, cx))
                .child(body(t, size.width.into(), size.height.into(), cx))
                .child(status(self, t));
            if let Some(i) = self.menu {
                frame = frame
                    .child(
                        div()
                            .absolute()
                            .left_0()
                            .right_0()
                            .bottom_0()
                            .top(px(52.))
                            .occlude()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|d, _, w, cx| {
                                    cx.stop_propagation();
                                    d.run(Op::Dismiss, w, cx);
                                }),
                            ),
                    )
                    .child(popup(i, t, self, size.height.into(), cx));
            }
        } else if let Some(workspace) = self
            .workspace
            .as_ref()
            .filter(|_| self.surface == Surface::Workspace)
        {
            frame = frame.child(
                div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .bg(rgb(0xffffff))
                    .overflow_hidden()
                    .child(workspace.view.clone()),
            );
        } else {
            frame = frame
                .child(home::render(
                    &self.history,
                    size.width.into(),
                    cx,
                    Desk::home_action,
                ))
                .child(
                    row()
                        .h(px(23.))
                        .px(px(4.))
                        .bg(rgb(FACE))
                        .child(bevel().flex_1().child(if self.status.is_empty() {
                            "준비됨".to_string()
                        } else {
                            self.status.clone()
                        }))
                        .child(bevel().child("Folio · GPUI")),
                );
        }
        frame
    }
}
