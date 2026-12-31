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

fn tool(
    id: &'static str,
    icon: &str,
    label: &'static str,
    op: Command,
    cx: &Context<Portable>,
) -> Stateful<Div> {
    let button = button(id, op, cx);
    #[cfg(feature = "visual-tests")]
    let button = super::qa::interactions::target(button, id);
    button
        .debug_selector(|| format!("doc-{id}"))
        .h(px(30.))
        .px(px(5.))
        .gap(px(4.))
        .tooltip(icons::hint(tr(label)))
        .child(icons::app(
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
        .mx(px(4.))
        .w(px(1.))
        .h(px(18.))
        .flex_none()
        .bg(rgb(0xbecfe4))
}

pub(super) fn document(editor: &Editor, width: f32, cx: &Context<Portable>) -> Stateful<Div> {
    let kind = editor.buffer.doc.kind;
    let mut bar = div()
        .id("toolbar")
        .flex()
        .flex_none()
        .flex_wrap()
        .overflow_y_scroll()
        .items_center()
        .py(px(4.))
        .px(px(7.))
        .gap(px(2.))
        .max_h(px(106.))
        .bg(rgb(0xffffff))
        .border_b_1()
        .border_color(rgb(0xb6c9e4))
        .child(tool("new", "new", "새 문서", Command::New(kind), cx))
        .child(tool("open", "open", "열기…", Command::Open, cx).when(
            width > 950. && (kind != Kind::Markdown || width > 1240.),
            |d| d.child(tr("열기")),
        ))
        .child(tool("save", "save", "저장", Command::Save(false), cx).when(
            width > 950. && (kind != Kind::Markdown || width > 1240.),
            |d| d.child(tr("저장")),
        ))
        .child(tool(
            "save-as",
            "save-as",
            "다른 이름으로 저장…",
            Command::Save(true),
            cx,
        ));
    bar = bar
        .child(tool(
            "print-preview",
            "print-preview",
            "인쇄 미리 보기",
            Command::PrintPreview,
            cx,
        ))
        .child(tool("print", "print", "인쇄…", Command::Print, cx));
    bar = bar.child(divider());
    for (id, label, redo, live) in [
        ("undo", "실행 취소", false, editor.can_undo()),
        ("redo", "다시 실행", true, editor.can_redo()),
    ] {
        if live {
            bar = bar.child(tool(id, id, label, Command::History(redo), cx));
        } else {
            bar = bar.child(
                div()
                    .id(id)
                    .flex()
                    .items_center()
                    .px(px(6.))
                    .h(px(30.))
                    .opacity(0.4)
                    .tooltip(icons::hint(tr(label)))
                    .child(icons::app(id, 16.)),
            );
        }
    }
    bar = bar.child(divider());
    for (id, label, key) in [
        ("cut", "잘라내기", "ctrl-x"),
        ("copy", "복사", "ctrl-c"),
        ("paste", "붙여넣기", "ctrl-v"),
    ] {
        bar = bar.child(tool(id, id, label, Command::Clipboard(key), cx));
    }
    bar = bar
        .child(tool("find", "find", "찾기 및 바꾸기", Command::Find, cx))
        .child(divider());
    if kind == Kind::Markdown {
        for &(id, label, marker) in MARKDOWN {
            bar = bar.child(tool(id, id, label, Command::Format(marker), cx));
        }
        bar = bar.child(divider());
        for (id, label, mode) in [
            ("edit", "원문", MarkdownView::Edit),
            ("split", "나란히", MarkdownView::Split),
            ("read", "읽기", MarkdownView::Read),
        ] {
            bar = bar.child(
                tool(id, id, label, Command::Markdown(mode), cx)
                    .when(editor.markdown_view() == mode, |d| {
                        d.bg(rgb(0xdcecff)).border_1().border_color(rgb(0x7aa1d2))
                    })
                    .when(width > 1030., |d| d.child(tr(label))),
            );
        }
    }
    if matches!(kind, Kind::Hwp | Kind::Hwpx) {
        bar = bar
            .child(tool("export-pdf", "export-pdf", "PDF로 저장…", Command::Pdf, cx).child("PDF"));
    }
    if matches!(
        kind,
        Kind::Word | Kind::Sheet | Kind::Slides | Kind::Hwp | Kind::Hwpx
    ) {
        bar = bar.child(
            tool(
                "layout",
                "layout",
                "페이지 · 서식 편집기로 전환",
                Command::FullEditor,
                cx,
            )
            .bg(rgb(0xdcecff))
            .text_color(rgb(0x16499b))
            .child(tr("페이지 · 서식 편집")),
        );
    }
    let zoom = div()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(2.))
        .child(tool("smaller", "minus", "축소", Command::Zoom(-1), cx))
        .child(
            button("reset-zoom", Command::Zoom(0), cx)
                .tooltip(icons::hint(tr("기본 크기")))
                .child(format!("{}%", editor.zoom)),
        )
        .child(tool("larger", "plus", "확대", Command::Zoom(1), cx));
    bar.child(div().flex_1()).child(zoom)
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
