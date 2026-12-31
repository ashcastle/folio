//! Compact controls for text, Markdown and package-preserving field editing.
use super::*;

pub(super) const MARKDOWN: &[(&str, &str, &str)] = &[
    ("h1", "제목 1", "#"),
    ("h2", "제목 2", "##"),
    ("bold", "굵게", "**"),
    ("italic", "기울임", "*"),
    ("strike", "취소선", "~~"),
    ("bullets", "글머리 기호", "- "),
    ("numbers", "번호 매기기", "1. "),
    ("tasks", "할 일", "- [ ] "),
    ("quote", "인용", "> "),
    ("code", "인라인 코드", "`"),
    ("code-block", "코드 블록", "```"),
    ("link", "링크", "[]()"),
    ("image", "그림 링크", "![]()"),
    ("table", "표 삽입", "|"),
    ("rule", "구분선", "---"),
];

fn action(
    id: &'static str,
    label: &'static str,
    op: Command,
    cx: &Context<Portable>,
) -> Stateful<Div> {
    let button = button(id, op, cx);
    #[cfg(feature = "visual-tests")]
    let button = super::qa::interactions::target(button, id);
    let key = match op {
        Command::New(Kind::Text) => "N",
        Command::New(Kind::Markdown) => "T",
        Command::Open => "O",
        Command::Save(false) => "S",
        Command::Save(true) => "Shift+S",
        Command::Print => "P",
        Command::History(false) => "Z",
        Command::History(true) => "Shift+Z",
        Command::Clipboard("ctrl-x") => "X",
        Command::Clipboard("ctrl-c") => "C",
        Command::Clipboard("ctrl-v") => "V",
        Command::Find => "F",
        Command::Format("**") => "B",
        Command::Format("*") => "I",
        Command::Zoom(-1) => "−",
        Command::Zoom(0) => "0",
        Command::Zoom(1) => "+",
        _ => "",
    };
    let mut hint = tr(label).to_owned();
    if !key.is_empty() {
        hint.push_str(if cfg!(target_os = "macos") {
            "  ⌘"
        } else {
            "  Ctrl+"
        });
        hint.push_str(key);
    }
    button
        .debug_selector(|| format!("doc-{id}"))
        .role(gpui::Role::Button)
        .aria_label(tr(label))
        .h(px(30.))
        .px(px(5.))
        .gap(px(4.))
        .tooltip(icons::hint(hint))
}

fn tool(
    id: &'static str,
    icon: &str,
    label: &'static str,
    op: Command,
    cx: &Context<Portable>,
) -> Stateful<Div> {
    action(id, label, op, cx).child(icons::app(
        icon,
        if matches!(
            icon,
            "open"
                | "save"
                | "undo"
                | "redo"
                | "print"
                | "find"
                | "table"
                | "bold"
                | "italic"
                | "plus"
                | "minus"
        ) {
            16.
        } else {
            18.
        },
    ))
}

fn divider() -> Div {
    div()
        .mx(px(3.))
        .w(px(1.))
        .h(px(18.))
        .flex_none()
        .bg(rgb(0xbecfe4))
}

// Keep the hit box independent of artwork size and selected borders.
fn compact(button: Stateful<Div>, width: f32) -> Stateful<Div> {
    button.w(px(width)).px(px(2.))
}

fn caption(button: Stateful<Div>, label: &'static str, width: f32) -> Stateful<Div> {
    button
        .w(px(width))
        .child(div().min_w_0().truncate().child(tr(label)))
}

pub(super) fn quick(editor: &Editor, width: f32, cx: &Context<Portable>) -> Stateful<Div> {
    let kind = editor.buffer.doc.kind;
    let wide = width >= 900.;
    let size = if wide { 30. } else { 26. };
    // At the 625 px minimum, 13 buttons and two dividers consume 352 px.
    let mut bar = div()
        .id("document-quick")
        .flex()
        .flex_none()
        .items_center()
        .h(px(32.))
        .gap(px(if wide { 2. } else { 0. }));
    for (id, label, op) in [
        ("new", "새 문서", Command::New(kind)),
        ("open", "열기…", Command::Open),
        ("save", "저장", Command::Save(false)),
        ("save-as", "다른 이름으로 저장…", Command::Save(true)),
        ("print-preview", "인쇄 미리 보기", Command::PrintPreview),
        ("print", "인쇄…", Command::Print),
        ("undo", "실행 취소", Command::History(false)),
        ("redo", "다시 실행", Command::History(true)),
        ("cut", "잘라내기", Command::Clipboard("ctrl-x")),
        ("copy", "복사", Command::Clipboard("ctrl-c")),
        ("paste", "붙여넣기", Command::Clipboard("ctrl-v")),
        ("find", "찾기 및 바꾸기", Command::Find),
    ] {
        if matches!(id, "undo" | "cut") {
            bar = bar.child(divider());
        }
        if (id == "undo" && !editor.can_undo()) || (id == "redo" && !editor.can_redo()) {
            bar = bar.child(
                div()
                    .id(id)
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .w(px(size))
                    .h(px(30.))
                    .opacity(0.4)
                    .tooltip(icons::hint(tr(label)))
                    .child(icons::app(id, 16.)),
            );
            continue;
        }
        let button = tool(id, id, label, op, cx);
        bar = bar.child(match id {
            "open" if wide => caption(button, "열기", 70.),
            "save" if wide => caption(button, "저장", 70.),
            _ => compact(button, size),
        });
    }
    if matches!(
        kind,
        Kind::Word | Kind::Sheet | Kind::Slides | Kind::Hwp | Kind::Hwpx
    ) {
        let layout = tool(
            "layout",
            "layout",
            "페이지 · 서식 편집기로 전환",
            Command::FullEditor,
            cx,
        )
        .bg(rgb(0xdcecff))
        .text_color(rgb(0x16499b));
        bar = bar.child(if width >= 1100. {
            caption(layout, "페이지 · 서식 편집", 138.)
        } else {
            compact(layout, size)
        });
    }
    bar
}

pub(super) fn document(editor: &Editor, width: f32, cx: &Context<Portable>) -> Stateful<Div> {
    let kind = editor.buffer.doc.kind;
    // Markdown fits at minimum width with all three groups and a 240% readout.
    let (size, gap) = if width >= 900. {
        (30., 2.)
    } else if width >= 700. {
        (29., 1.)
    } else {
        (26., 0.)
    };
    let mut bar = div()
        .id("toolbar")
        .flex()
        .flex_none()
        .items_center()
        .h(px(38.))
        .px(px(7.))
        .gap(px(gap))
        .bg(rgb(0xffffff))
        .border_b_1()
        .border_color(rgb(0xb6c9e4));
    if kind == Kind::Markdown {
        for &(id, label, marker) in MARKDOWN {
            if matches!(id, "bullets" | "code") {
                bar = bar.child(divider());
            }
            let button = tool(id, id, label, Command::Format(marker), cx);
            bar = bar.child(
                if width >= 1100. && matches!(id, "bold" | "italic" | "link") {
                    caption(button, label, 76.)
                } else {
                    compact(button, size)
                },
            );
        }
        bar = bar.child(divider());
        for (id, label, mode) in [
            ("edit", "원문", MarkdownView::Edit),
            ("split", "나란히", MarkdownView::Split),
            ("read", "읽기", MarkdownView::Read),
        ] {
            let button = tool(id, id, label, Command::Markdown(mode), cx)
                .when(editor.markdown_view() == mode, |d| {
                    d.bg(rgb(0xdcecff)).border_1().border_color(rgb(0x7aa1d2))
                });
            bar = bar.child(if width >= 900. {
                caption(button, label, 82.)
            } else {
                compact(button, size)
            });
        }
    }
    if matches!(kind, Kind::Hwp | Kind::Hwpx) {
        let pdf = tool("export-pdf", "export-pdf", "PDF로 저장…", Command::Pdf, cx);
        bar = bar.child(if width >= 900. {
            pdf.child("PDF")
        } else {
            compact(pdf, size)
        });
    }
    bar.child(div().flex_1())
        .child(compact(
            tool("smaller", "minus", "축소", Command::Zoom(-1), cx),
            size,
        ))
        .child(
            compact(action("reset-zoom", "기본 크기", Command::Zoom(0), cx), 52.)
                .child(format!("{}%", editor.zoom)),
        )
        .child(compact(
            tool("larger", "plus", "확대", Command::Zoom(1), cx),
            size,
        ))
}

fn slot(input: &Entity<Editor>) -> Div {
    div()
        .flex()
        .flex_1()
        .min_w(px(92.))
        .max_w(px(400.))
        .h(px(35.))
        .overflow_hidden()
        .border_1()
        .rounded(px(4.))
        .border_color(rgb(0x7996b9))
        .bg(rgb(0xffffff))
        .child(input.clone())
}

pub(super) fn find(
    query: &Entity<Editor>,
    to: &Entity<Editor>,
    width: f32,
    cx: &Context<Portable>,
) -> Div {
    let row = || {
        div()
            .flex()
            .items_center()
            .min_w_0()
            .gap(px(4.))
            .when(width >= 765., |d| d.flex_1())
            .when(width < 765., |d| d.w_full())
    };
    div()
        .flex()
        .when(width < 765., |d| d.flex_col())
        .items_center()
        .gap(px(5.))
        .flex_none()
        .py(px(4.))
        .px(px(10.))
        .bg(rgb(0xeaf1fc))
        .border_b_1()
        .border_color(rgb(0xb6c9e4))
        .child(
            row()
                .child(
                    div()
                        .w(px(if language::english() { 54. } else { 39. }))
                        .child(tr("찾기")),
                )
                .child(slot(query))
                .child(tool(
                    "find-previous",
                    "up",
                    "이전 항목",
                    Command::FindNext(false),
                    cx,
                ))
                .child(tool(
                    "find-next",
                    "down",
                    "다음 항목",
                    Command::FindNext(true),
                    cx,
                )),
        )
        .child(
            row()
                .child(
                    div()
                        .w(px(if language::english() { 54. } else { 39. }))
                        .child(tr("바꾸기")),
                )
                .child(slot(to))
                .child(
                    tool(
                        "replace",
                        "replace",
                        "하나 바꾸기",
                        Command::Replace(false),
                        cx,
                    )
                    .child(tr("바꾸기")),
                )
                .child(
                    tool(
                        "replace-all",
                        "replace-all",
                        "모두 바꾸기",
                        Command::Replace(true),
                        cx,
                    )
                    .child(tr("모두")),
                )
                .child(tool(
                    "hide-find",
                    "close",
                    "닫기  Esc",
                    Command::HideFind,
                    cx,
                )),
        )
}
