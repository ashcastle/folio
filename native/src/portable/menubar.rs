//! The same in-window menus and command handlers are available on every
//! desktop. Engine entries refer to current UI controls, including file
//! pickers and editable values, rather than synthesising engine commands.
use super::{Command, CopyTo, Kind, MarkdownView, Portable, chooser::List, home, icons, toolbar};
use super::{language, tr};
use crate::studio::api::Control;
use gpui::{
    Context, Div, KeyDownEvent, MouseButton, PromptLevel, ScrollHandle, div, prelude::*, px, rgb,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Group {
    File,
    Edit,
    View,
    Insert,
    Format,
    Data,
    Export,
    Tools,
    Window,
    Help,
}
use Group::*;
impl Group {
    fn label(self) -> &'static str {
        match self {
            File => "파일",
            Edit => "편집",
            View => "보기",
            Insert => "삽입",
            Format => "서식",
            Data => "데이터",
            Export => "내보내기",
            Tools => "도구",
            Window => "창",
            Help => "도움말",
        }
    }
}

#[derive(Clone)]
enum Action {
    App(Command),
    Control {
        side: bool,
        index: usize,
        id: String,
    },
    Search,
    Inspector,
    Chooser(List),
    Minimize,
    Maximize,
    Shortcuts,
}
#[derive(Clone)]
struct Item {
    label: String,
    icon: Option<&'static str>,
    action: Action,
}
impl Item {
    fn caption(&self) -> &str {
        match &self.action {
            Action::App(Command::Tab(_)) => &self.label,
            Action::Control { id, .. } => language::control(id, &self.label),
            _ => tr(&self.label),
        }
    }

    fn new(label: impl Into<String>, icon: &'static str, command: Command) -> Self {
        Self {
            label: label.into(),
            icon: Some(icon),
            action: Action::App(command),
        }
    }
    fn other(label: &str, icon: &'static str, action: Action) -> Self {
        Self {
            label: label.into(),
            icon: Some(icon),
            action,
        }
    }
    fn control<'a>(&self, view: &'a crate::studio::api::View) -> Option<&'a Control> {
        let Action::Control { side, index, id } = &self.action else {
            return None;
        };
        let item = if *side {
            view.side.get(*index)
        } else {
            view.toolbar.get(*index)
        }?;
        let (key, label) = info(item)?;
        (key == id && label == self.label).then_some(item)
    }
}
fn info(c: &Control) -> Option<(&str, &str)> {
    match c {
        Control::Field { id, label, .. }
        | Control::Button { id, label, .. }
        | Control::Files { id, label, .. }
        | Control::Export { id, label, .. } => Some((id, label)),
        _ => None,
    }
}
fn category(control: &Control) -> Option<Group> {
    let (id, _) = info(control)?;
    Some(if matches!(control, Control::Export { .. }) {
        Export
    } else if matches!(control, Control::Files { .. })
        || id.starts_with("insert")
        || matches!(
            id,
            "picture"
                | "table"
                | "shape"
                | "text"
                | "slide.new"
                | "rect"
                | "ellipse"
                | "image"
                | "new-layer"
                | "marker"
                | "note"
                | "page.add"
                | "row-add"
                | "col-add"
                | "review.newComment"
                | "add-frame"
                | "add-comment"
        )
    {
        Insert
    } else if [
        "format.", "format:", "para.", "home.", "table.", "layout.", "align.", "style:", "border:",
        "text.",
    ]
    .iter()
    .any(|prefix| id.starts_with(prefix))
        || matches!(
            id,
            "font"
                | "color"
                | "size"
                | "toolbar-font"
                | "toolbar-size"
                | "bold"
                | "italic"
                | "underline"
                | "highlight"
                | "fill"
                | "stroke"
                | "pageSetup"
        )
    {
        Format
    } else if [
        "data.",
        "sort-",
        "validation-",
        "cond-",
        "sum:",
        "chart",
        "pivot",
        "filter",
    ]
    .iter()
    .any(|prefix| id.starts_with(prefix))
        || matches!(id, "formulas" | "data" | "recalculate")
    {
        Data
    } else if matches!(
        id,
        "find"
            | "search"
            | "duplicate"
            | "delete"
            | "select.all"
            | "select-all"
            | "clipboard.paste-values"
            | "replace"
            | "replaceAll"
            | "replace-all"
    ) {
        Edit
    } else if matches!(
        id,
        "fit"
            | "zoom+"
            | "zoom-"
            | "zoom.in"
            | "zoom.out"
            | "zoom-in"
            | "zoom-out"
            | "zoom-reset"
            | "zoom.reset"
            | "actual"
            | "view"
            | "width"
            | "grid"
            | "top"
            | "front"
            | "right"
            | "show"
            | "compare"
    ) {
        View
    } else {
        return None;
    })
}

pub(super) struct Popup {
    group: Group,
    index: usize,
    scroll: ScrollHandle,
}

impl Popup {
    fn new(group: Group) -> Self {
        Self {
            group,
            index: 0,
            scroll: ScrollHandle::new(),
        }
    }
}

fn header_button(
    id: &'static str,
    icon: &str,
    label: &'static str,
    hint: &'static str,
    active: bool,
    width: f32,
) -> gpui::Stateful<Div> {
    let b = div()
        .id(id)
        .debug_selector(|| id.into())
        .role(gpui::Role::Button)
        .aria_label(label)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .h(px(28.))
        .gap(px(5.))
        .rounded(px(5.))
        .cursor_pointer()
        .when(active, |b| b.bg(rgb(0xc6ddfc)).text_color(rgb(0x144a92)))
        .hover(|b| b.bg(rgb(0xeff6ff)))
        .tooltip(icons::hint(hint))
        .child(icons::app(icon, 17.))
        .when(width < 900., |b| b.w(px(26.)))
        .when(width >= 900., |b| b.px(px(7.)).child(label));
    #[cfg(feature = "visual-tests")]
    let b = super::qa::interactions::target(b, id);
    b
}

impl Portable {
    fn groups(&self, cx: &gpui::App) -> Vec<Group> {
        let mut groups = vec![File, Edit, View];
        if let Some(pane) = self.pane().map(|p| p.read(cx))
            && let Some(frame) = &pane.frame
        {
            // Group discovery now runs only while the menu is open. A long
            // inspector can put export and formatting after the first page.
            let mut available = [false; 4];
            for c in frame.view.toolbar.iter().chain(&frame.view.side) {
                match category(c) {
                    Some(Insert) => available[0] = true,
                    Some(Format) => available[1] = true,
                    Some(Data) => available[2] = true,
                    Some(Export) => available[3] = true,
                    _ => {}
                }
                if available == [true; 4] {
                    break;
                }
            }
            groups.extend(
                [Insert, Format, Data, Export]
                    .into_iter()
                    .zip(available)
                    .filter_map(|(g, show)| show.then_some(g)),
            );
        } else if self
            .current()
            .is_some_and(|e| e.read(cx).buffer.doc.kind == Kind::Markdown)
        {
            groups.extend([Insert, Format])
        }
        groups.extend([Tools, Window, Help]);
        groups
    }

    fn items(&self, g: Group, cx: &gpui::App) -> Vec<Item> {
        use Command as C;
        let pane = self.pane().map(|p| p.read(cx));
        let doc = self.current().map(|e| e.read(cx).buffer.doc.kind);
        let mut out = Vec::new();
        let item = Item::new;
        match g {
            File => {
                out.extend([
                    item("새 Word 문서", "docx", C::NewTool("word")),
                    item("새 한글 문서 (HWPX)", "hwpx", C::NewTool("hwp")),
                    item("새 한글 문서 (HWP)", "hwp", C::New(Kind::Hwp)),
                    item("새 스프레드시트", "xlsx", C::NewTool("grid")),
                    item("새 프레젠테이션", "pptx", C::NewTool("deck")),
                    item("새 Markdown 문서", "md", C::New(Kind::Markdown)),
                    item("새 텍스트 파일", "txt", C::New(Kind::Text)),
                    Item::other("양식 선택…", "layout", Action::Chooser(List::Templates)),
                    item("열기…", "open", C::Open),
                    item("최근 문서 열기…", "recent", C::Recent),
                    item("간편 편집으로 열기…", "simple", C::SimpleOpen),
                    item("저장", "save", C::Save(false)),
                    item("다른 이름으로 저장…", "save-as", C::Save(true)),
                ]);
                if let Some(dest) = pane.and_then(|p| CopyTo::for_tool(p.id)) {
                    out.push(item(dest.label(), "exchange", C::SendTo(dest)));
                }
                if doc.is_some()
                    || pane.is_some_and(|p| super::printing::supports(p.id) && p.ready && !p.failed)
                {
                    out.push(item("인쇄 미리 보기", "print-preview", C::PrintPreview));
                    out.push(item("인쇄…", "print", C::Print));
                }
                if let Some(index) = self.active {
                    out.push(item("현재 탭 닫기", "close", C::Close(index)));
                }
                out.push(item("시작 화면", "home", C::Home));
            }
            Edit => {
                out.extend([
                    item("실행 취소", "undo", C::History(false)),
                    item("다시 실행", "redo", C::History(true)),
                ]);
                if doc.is_some() || pane.is_some_and(|p| p.has_clipboard()) {
                    out.extend([
                        item("잘라내기", "cut", C::Clipboard("ctrl-x")),
                        item("복사", "copy", C::Clipboard("ctrl-c")),
                        item("붙여넣기", "paste", C::Clipboard("ctrl-v")),
                    ]);
                }
                if doc.is_some()
                    || pane.is_some_and(|p| matches!(p.id, "word" | "hwp" | "grid" | "deck"))
                {
                    out.push(item("모두 선택", "select-all", C::Clipboard("ctrl-a")));
                }
                if doc.is_some() {
                    out.push(item("찾기 및 바꾸기…", "find", C::Find));
                }
            }
            View => {
                if doc.is_some() {
                    out.extend([
                        item("확대", "plus", C::Zoom(1)),
                        item("축소", "minus", C::Zoom(-1)),
                        item("기본 크기", "fit", C::Zoom(0)),
                    ]);
                    if doc == Some(Kind::Markdown) {
                        out.extend([
                            item("원문 편집", "edit", C::Markdown(MarkdownView::Edit)),
                            item("나란히 보기", "split", C::Markdown(MarkdownView::Split)),
                            item("읽기", "read", C::Markdown(MarkdownView::Read)),
                        ]);
                    } else if doc.is_some_and(|kind| !kind.plain()) {
                        out.push(item("페이지 · 서식 편집", "layout", C::FullEditor));
                    }
                } else if let Some(p) = pane {
                    if p.frame.as_ref().is_some_and(|f| !f.view.side.is_empty()) {
                        out.push(Item::other(
                            "속성 창 표시 또는 숨기기",
                            "inspector",
                            Action::Inspector,
                        ));
                    }
                    if p.has_simple_editor() {
                        out.push(item("문단 · 셀 간편 편집", "simple", C::SimpleEditor));
                    }
                }
            }
            Insert | Format if doc == Some(Kind::Markdown) => {
                for &(icon, label, marker) in toolbar::MARKDOWN {
                    if matches!(icon, "link" | "image" | "rule" | "table") == (g == Insert) {
                        out.push(item(label, icon, C::Format(marker)));
                    }
                }
            }
            Tools => {
                if pane.is_some() {
                    out.push(Item::other("현재 도구 명령 찾기…", "find", Action::Search));
                }
                out.push(Item::other(
                    "작업 찾기…",
                    "commands",
                    Action::Chooser(List::Tools),
                ));
                for id in home::tools() {
                    out.push(Item {
                        label: home::title(id).into(),
                        icon: None,
                        action: Action::App(C::NewTool(id)),
                    });
                }
            }
            Window => {
                out.push(Item::other("최소화", "minimize", Action::Minimize));
                out.push(Item::other(
                    "확대 또는 이전 크기로",
                    "maximize",
                    Action::Maximize,
                ));
                for (i, tab) in self.tabs.iter().enumerate() {
                    out.push(Item {
                        label: tab.title(cx),
                        icon: None,
                        action: Action::App(C::Tab(i)),
                    });
                }
            }
            Help => out.push(Item::other("키보드 단축키", "keys", Action::Shortcuts)),
            _ => {}
        }
        if matches!(g, Insert | Format | Edit | View | Export | Data)
            && let Some(frame) = pane.and_then(|p| p.frame.as_ref())
        {
            let mut seen = std::collections::HashSet::new();
            for (side, list) in [(false, &frame.view.toolbar), (true, &frame.view.side)] {
                for (index, control) in list.iter().enumerate() {
                    if category(control) != Some(g) {
                        continue;
                    }
                    let Some((id, label)) = info(control) else {
                        continue;
                    };
                    if g == Edit
                        && matches!(
                            id,
                            "select.all" | "select-all" | "edit.selectAll" | "edit:select-all"
                        )
                        && pane.is_some_and(|p| p.id != "pdf")
                    {
                        continue;
                    }
                    if seen.insert(id) {
                        out.push(Item {
                            label: label.to_owned(),
                            icon: None,
                            action: Action::Control {
                                side,
                                index,
                                id: id.to_owned(),
                            },
                        });
                    }
                }
            }
        }
        out
    }

    fn invoke_menu(&mut self, item: &Item, w: &mut gpui::Window, cx: &mut Context<Self>) {
        self.menu = None;
        if self.busy {
            return;
        }
        match &item.action {
            Action::App(cmd) => self.run(*cmd, w, cx),
            Action::Chooser(list) => self.show_chooser(*list, w, cx),
            Action::Minimize => w.minimize_window(),
            Action::Maximize => w.zoom_window(),
            Action::Search => {
                if let Some(p) = self.pane() {
                    p.update(cx, |p, cx| p.toggle_commands(w, cx))
                }
            }
            Action::Inspector => {
                if let Some(p) = self.pane() {
                    p.update(cx, |p, cx| p.toggle_inspector(w, cx))
                }
            }
            Action::Control { side, index, .. } => {
                if let Some(p) = self.pane() {
                    p.update(cx, |p, cx| {
                        if let Some(control) = p
                            .frame
                            .as_ref()
                            .and_then(|f| item.control(&f.view))
                            .cloned()
                        {
                            p.use_control(control, *side, *index, w, cx);
                        }
                    });
                }
            }
            Action::Shortcuts => {
                let key = if cfg!(target_os = "macos") {
                    "⌘"
                } else {
                    "Ctrl+"
                };
                let body = if language::english() {
                    format!(
                        "{key}O  Open     {key}S  Save     {key}W  Close tab\n{key}Z  Undo     {key}Shift+Z  Redo\n{key}Shift+O  Recent     {key}Alt+O  Simple edit\n{key}K  Commands     {key}Shift+P  Find a tool\n{key}F  Find     Ctrl+Tab  Next tab\nEnter  Apply     Esc  Cancel"
                    )
                } else {
                    format!(
                        "{key}O  열기     {key}S  저장     {key}W  탭 닫기\n{key}Z  실행 취소     {key}Shift+Z  다시 실행\n{key}Shift+O  최근 문서     {key}Alt+O  간편 편집\n{key}K  명령 찾기     {key}Shift+P  작업 찾기\n{key}F  찾기     Ctrl+Tab  다음 탭\nEnter  입력 적용     Esc  취소"
                    )
                };
                drop(w.prompt(
                    PromptLevel::Info,
                    tr("키보드 단축키"),
                    Some(&body),
                    &[tr("확인")],
                    cx,
                ));
            }
        }
        cx.notify();
    }

    pub(super) fn menu_keydown(
        &mut self,
        event: &KeyDownEvent,
        w: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) {
        if self.print_view.is_some() {
            self.preview_key(event, w, cx);
            cx.stop_propagation();
            return;
        }
        if !self.busy && self.handle_chooser(event, w, cx) {
            return;
        }
        if self.active.is_none() || self.busy || event.prefer_character_input {
            return;
        }
        let key = event.keystroke.key.as_str();
        if self.menu.is_none() {
            if key == "f10" {
                self.menu = Some(Popup::new(File));
                cx.stop_propagation();
                cx.notify();
            }
            return;
        }
        let menu = self.menu.as_ref().unwrap();
        let group = menu.group;
        let selected = menu.index;
        match key {
            "escape" | "f10" => self.menu = None,
            "left" | "right" => {
                let groups = self.groups(cx);
                let i = groups.iter().position(|g| *g == group).unwrap_or_default();
                let next = if key == "left" {
                    (i + groups.len() - 1) % groups.len()
                } else {
                    (i + 1) % groups.len()
                };
                self.menu = Some(Popup::new(groups[next]));
            }
            "up" | "down" => {
                let len = self.items(group, cx).len();
                if len > 0 {
                    let menu = self.menu.as_mut().unwrap();
                    menu.index = if key == "up" {
                        (selected + len - 1) % len
                    } else {
                        (selected + 1) % len
                    };
                    menu.scroll.scroll_to_item(menu.index);
                }
            }
            "enter" => {
                if let Some(item) = self.items(group, cx).get(selected) {
                    self.invoke_menu(item, w, cx);
                }
            }
            _ => {
                self.menu = None;
                cx.notify();
                return;
            }
        }
        cx.stop_propagation();
        cx.notify();
    }

    pub(super) fn menu_button(&self, width: f32, cx: &Context<Self>) -> Div {
        let (label, hint) = if language::english() {
            ("Menu", "Menu (F10)")
        } else {
            ("메뉴", "메뉴 (F10)")
        };
        let button = header_button(
            "menu-button",
            "menu",
            label,
            hint,
            self.menu.is_some(),
            width,
        )
        // The workspace also tracks focus. A click that only opens or
        // dismisses the menu must not move the caret out of the editor.
        .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
        .on_click(cx.listener(|desk, _, _, cx| {
            if !desk.busy && desk.active.is_some() {
                desk.menu = if desk.menu.is_some() {
                    None
                } else {
                    Some(Popup::new(File))
                };
                cx.notify();
            }
            cx.stop_propagation();
        }));
        div().flex().flex_none().child(button)
    }

    pub(super) fn writing_button(&self, width: f32, cx: &Context<Self>) -> Div {
        let button = header_button(
            "writing-panel",
            "writing",
            tr("AI 글쓰기"),
            tr("AI 글쓰기 열기 또는 닫기"),
            self.writing.is_some(),
            width,
        )
        .on_click(cx.listener(|desk, _, w, cx| {
            desk.menu = None;
            desk.toggle_writing(w, cx);
            cx.stop_propagation();
        }));
        div().flex().flex_none().child(button)
    }

    pub(super) fn menu_overlay(&self, width: f32, cx: &Context<Self>) -> Option<Div> {
        let menu = self.menu.as_ref()?;
        let groups = self.groups(cx);
        let items = self.items(menu.group, cx);
        let rows = groups.len().max(items.len()).min(18);
        let mut rail = div()
            .id("menu-groups")
            .flex()
            .flex_col()
            .flex_none()
            .min_h_0()
            .w(px(108.))
            .p(px(4.))
            .overflow_y_scroll()
            .bg(rgb(0xf2f6fd))
            .border_r_1()
            .border_color(rgb(0xd5e1f2));
        for (i, group) in groups.into_iter().enumerate() {
            let entry = div()
                .id(("menu", i))
                .debug_selector(|| format!("menu-{}", group.label()))
                .flex()
                .flex_none()
                .items_center()
                .justify_between()
                .cursor_pointer()
                .h(px(30.))
                .px(px(9.))
                .rounded(px(4.))
                .hover(|d| d.bg(rgb(0xdbeaff)))
                .child(tr(group.label()))
                .when(group == menu.group, |d| {
                    d.bg(rgb(0xcfe4ff))
                        .text_color(rgb(0x174c96))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .child(icons::app("next", 12.))
                })
                .on_click(cx.listener(move |desk, _, _, cx| {
                    desk.menu = Some(Popup::new(group));
                    cx.stop_propagation();
                    cx.notify();
                }));
            #[cfg(feature = "visual-tests")]
            let entry = super::qa::interactions::target(entry, &format!("menu-{}", group.label()));
            rail = rail.child(entry);
        }
        let mut panel = div()
            .id("menu-entries")
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .p(px(4.))
            .overflow_y_scroll()
            .track_scroll(&menu.scroll);
        for (i, item) in items.into_iter().enumerate() {
            let icon = match &item.action {
                Action::App(Command::NewTool(id)) => Some(icons::studio(id, 19.)),
                Action::App(Command::Tab(i)) => self.tabs.get(*i).map(|tab| tab.icon(cx)),
                Action::Control { .. } => self.pane().and_then(|p| {
                    let p = p.read(cx);
                    let control = item.control(&p.frame.as_ref()?.view)?;
                    icons::action(p.id, control, 18.)
                }),
                _ => item.icon.map(|name| icons::app(name, 17.)),
            };
            let choice = div()
                .id(("menu-choice", i))
                .debug_selector(|| format!("item-{}", item.label))
                .flex()
                .flex_none()
                .items_center()
                .h(px(30.))
                .px(px(7.))
                .gap(px(8.))
                .cursor_pointer()
                .rounded(px(3.))
                .when(menu.index == i, |d| d.bg(rgb(0xe4f0ff)))
                .hover(|d| d.bg(rgb(0xd4e8ff)))
                .child(div().w(px(19.)).flex_none().children(icon))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .child(item.caption().to_owned()),
                );
            #[cfg(feature = "visual-tests")]
            let choice = super::qa::interactions::target(choice, &format!("item-{}", item.label));
            panel = panel.child(
                choice.on_click(cx.listener(move |desk, _, w, cx| desk.invoke_menu(&item, w, cx))),
            );
        }
        let desired: f32 = if language::english() { 424. } else { 372. };
        let popup = div()
            .flex()
            .w(px(desired.min((width - 14.).max(0.))))
            .h(px(rows as f32 * 30. + 10.))
            .max_h(gpui::relative(0.97))
            .overflow_hidden()
            .bg(rgb(0xffffff))
            .rounded(px(7.))
            .border_1()
            .border_color(rgb(0xadbed9))
            .shadow_lg()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(rail)
            .child(panel);
        Some(
            div()
                .absolute()
                .inset_0()
                .top(px(38.))
                .pl(px(7.))
                .occlude()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|desk, _, w, cx| {
                        w.prevent_default();
                        desk.menu = None;
                        cx.notify()
                    }),
                )
                .child(popup),
        )
    }
}
