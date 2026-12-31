//! The launcher draws lightweight GPUI choices. Tool sessions start on demand.
use crate::portable::language::{english, tr};
use crate::{document::Kind, history::History, portable::icons};
use gpui::{
    ClickEvent, Context, Div, FontWeight, Img, RenderImage, Stateful, Window, div, img, prelude::*,
    px, rgb,
};
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum View {
    #[default]
    Tiles,
    Icons,
    List,
}
impl View {
    fn code(self) -> &'static str {
        match self {
            Self::Tiles => "tiles",
            Self::Icons => "icons",
            Self::List => "list",
        }
    }
    fn columns(self, width: f32) -> usize {
        let english = english();
        let (minimum, limit) = match self {
            Self::Tiles => (if english { 190. } else { 166. }, 6),
            Self::Icons => (if english { 166. } else { 140. }, 8),
            Self::List => return 1,
        };
        ((width / minimum).floor() as usize).clamp(1, limit)
    }
}

pub struct Launcher {
    pub view: View,
    pub tasks: bool,
    preference: Option<PathBuf>,
}
impl Launcher {
    pub fn load() -> Self {
        let testing = cfg!(test)
            || (cfg!(feature = "visual-tests")
                && std::env::args_os().any(|a| a == "--native-check"));
        let file = if testing {
            None
        } else {
            crate::history::directory().map(|p| p.join("launcher-view"))
        };
        Self::from_file(file)
    }
    fn from_file(preference: Option<PathBuf>) -> Self {
        let view = preference
            .as_deref()
            .and_then(Self::read)
            .unwrap_or_default();
        Self {
            view,
            tasks: true,
            preference,
        }
    }
    fn read(path: &Path) -> Option<View> {
        let info = path.symlink_metadata().ok()?;
        if !info.is_file() || info.len() > 5 {
            return None;
        }
        match std::fs::read(path).ok()?.as_slice() {
            b"tiles" => Some(View::Tiles),
            b"icons" => Some(View::Icons),
            b"list" => Some(View::List),
            _ => None,
        }
    }
    pub fn select(&mut self, view: View) -> io::Result<()> {
        if view == self.view {
            return Ok(());
        }
        self.view = view;
        let Some(path) = &self.preference else {
            return Ok(());
        };
        let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        std::fs::create_dir_all(dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(view.code().as_bytes())?;
        tmp.persist(path)?;
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub enum Action {
    Language(bool),
    Layout(View),
    ToggleTasks,
    New(Kind),
    Open,
    SimpleOpen,
    SearchRecent,
    Tool(&'static str),
    Recover(usize),
    Recent(usize),
    Forget(usize),
    Clear,
}
type Handler<T> = fn(&mut T, Action, &mut Window, &mut Context<T>);
type Choice = (&'static str, &'static str, &'static str, Action);
use Action::{New, Tool};
const NEW: &[Choice] = &[
    ("new-docx", "Word 문서", "DOCX", Tool("word")),
    ("new-hwpx", "한글 문서", "HWPX", Tool("hwp")),
    ("new-xlsx", "스프레드시트", "XLSX", Tool("grid")),
    ("new-pptx", "프레젠테이션", "PPTX", Tool("deck")),
    ("new-md", "Markdown", "MD", New(Kind::Markdown)),
    (
        "new-template",
        "양식 선택",
        "회의록 · 보고서",
        Tool("templates"),
    ),
];
const STUDIO: &[Choice] = &[
    ("solid", "3D 설계", "스케치 · 솔리드", Tool("solid")),
    ("cad", "CAD 도면", "도면 · 치수", Tool("cad")),
    ("texture", "3D 페인팅", "재질 · 텍스처", Tool("texture")),
    ("material", "재질 제작", "노드 · PBR", Tool("material")),
    ("photo", "사진 편집", "레이어 · 보정", Tool("photo")),
    ("light", "사진 현상", "RAW · 원본 보존", Tool("light")),
    ("vector", "벡터 드로잉", "로고 · 일러스트", Tool("vector")),
    ("fig", "화면 디자인", "UI · 프로토타입", Tool("fig")),
    ("design", "편집 디자인", "책자 · 페이지", Tool("design")),
    ("film", "영상 편집", "컷 · 타임라인", Tool("film")),
    ("ani", "애니메이션", "프레임 · 트윈", Tool("ani")),
    ("effect", "모션 그래픽", "합성 · 키프레임", Tool("effect")),
    ("sound", "오디오", "녹음 · 믹싱", Tool("sound")),
    ("batch", "사진 일괄 처리", "여러 크기 · ZIP", Tool("batch")),
];
const OFFICE: &[Choice] = &[
    ("hwp", "한글 편집", "쪽 · 글자 서식", Tool("hwp")),
    ("word", "문서 교정", "서식 · 검토", Tool("word")),
    ("grid", "데이터 분석", "피벗 · 차트", Tool("grid")),
    ("deck", "슬라이드 디자인", "마스터 · 효과", Tool("deck")),
    ("pdf", "PDF 검토", "비교 · 페이지 추출", Tool("pdf")),
];
pub fn tools() -> impl Iterator<Item = &'static str> {
    STUDIO.iter().chain(OFFICE).map(|choice| choice.0)
}
pub fn description(id: &str) -> &'static str {
    STUDIO
        .iter()
        .chain(OFFICE)
        .find(|choice| choice.0 == id)
        .map(|choice| choice.2)
        .unwrap_or_default()
}
pub fn title(id: &str) -> &'static str {
    STUDIO
        .iter()
        .chain(OFFICE)
        .find(|(name, ..)| *name == id)
        .map(|(_, title, ..)| *title)
        .unwrap_or("Folio")
}

/// Rasterize each embedded symbol once at its display resolution. SVGs
/// without explicit dimensions can otherwise allocate their whole font
/// coordinate grid, and asynchronous requests leave the first toolbar blank.
pub(crate) fn raster(svg: &[u8], pixels: i32) -> Arc<RenderImage> {
    use gpui::{DevicePixels, SvgRenderer, SvgSize, size};
    thread_local! {
        static RENDERER: SvgRenderer = SvgRenderer::new(Arc::new(()));
    }
    RENDERER.with(|renderer| {
        let tree = renderer.parse_svg(svg).expect("embedded desktop artwork");
        let length = DevicePixels(pixels);
        renderer
            .render_parsed(&tree, SvgSize::Size(size(length, length)))
            .expect("rasterize desktop artwork")
    })
}

pub fn art(name: &str) -> Img {
    let name = if name == "hwp" { "new-hwpx" } else { name };
    macro_rules! images { ($($name:literal),+) => {
        match name {
            $($name => {
                static DATA: OnceLock<Arc<RenderImage>> = OnceLock::new();
                DATA.get_or_init(||raster(
                    include_bytes!(concat!("../art/home-",$name,".svg")), 96)).clone()
            },)+
            _ => unreachable!("unknown home artwork")
        }
    }}
    img(images!(
        "new-docx",
        "new-hwpx",
        "new-xlsx",
        "new-pptx",
        "new-md",
        "new-template",
        "folder",
        "solid",
        "cad",
        "texture",
        "material",
        "photo",
        "light",
        "vector",
        "fig",
        "design",
        "film",
        "ani",
        "effect",
        "sound",
        "word",
        "grid",
        "deck",
        "pdf",
        "batch"
    ))
    .size(px(38.))
    .flex_none()
}
fn button<T: 'static>(
    id: impl Into<gpui::ElementId>,
    action: Action,
    cx: &Context<T>,
    run: Handler<T>,
) -> Stateful<Div> {
    let selected_language = matches!(action, Action::Language(en) if english() == en);
    div()
        .id(id)
        .flex()
        .items_center()
        .min_w_0()
        .cursor_pointer()
        .rounded(px(3.))
        .on_click(cx.listener(move |this, e: &ClickEvent, w, cx| {
            cx.stop_propagation();
            if e.click_count() == 1 {
                run(this, action, w, cx);
            }
        }))
        .hover(move |s| {
            if selected_language {
                s.bg(rgb(0x123f86)).text_color(rgb(0xffffff))
            } else {
                s.bg(rgb(0xe4efff)).text_color(rgb(0x0039a6))
            }
        })
        .active(move |s| {
            if selected_language {
                s.bg(rgb(0x0b326e)).text_color(rgb(0xffffff))
            } else {
                s.bg(rgb(0xc5ddff))
            }
        })
}
fn heading(label: &'static str) -> Div {
    div()
        .flex()
        .items_center()
        .w_full()
        .h(px(30.))
        .mb(px(4.))
        .gap(px(12.))
        .text_color(rgb(0x153f84))
        .font_weight(FontWeight::BOLD)
        .text_size(px(14.))
        .child(tr(label))
        .child(div().flex_1().h(px(1.)).bg(rgb(0xb0c8ed)))
}
fn view_icon(view: View) -> Div {
    // Draw the three small layout symbols in logical pixels so they stay sharp
    // when GPUI moves the window between screens with different scale factors.
    let mut icon = div().flex().flex_col().gap(px(2.));
    let (rows, size) = match view {
        View::Tiles => (2, 7.),
        View::Icons | View::List => (3, 4.),
    };
    for _ in 0..rows {
        let mut row = div().flex().items_center().gap(px(2.));
        let block = || div().bg(rgb(0x295495)).rounded(px(1.));
        if view == View::List {
            row = row
                .child(block().size(px(4.)))
                .child(block().w(px(10.)).h(px(2.)));
        } else {
            for _ in 0..rows {
                row = row.child(block().size(px(size)));
            }
        }
        icon = icon.child(row);
    }
    icon
}

fn layout_bar<T: 'static>(state: &Launcher, wide: bool, cx: &Context<T>, run: Handler<T>) -> Div {
    let action = |id: &'static str, op: Action, label: &'static str, active: bool| {
        let item = button(id, op, cx, run);
        #[cfg(feature = "visual-tests")]
        let item = crate::portable::qa::check_target(item, id);
        item.debug_selector(move || id.into())
            .h(px(29.))
            .px(px(7.))
            .gap(px(5.))
            .tooltip(icons::hint(tr(label)))
            .when(active, |d| {
                d.bg(rgb(0xdceaff)).border_1().border_color(rgb(0x88add9))
            })
    };
    let mut bar = div()
        .flex()
        .items_center()
        .w_full()
        .gap(px(3.))
        .mb(px(9.))
        .child(
            action("all-tools", Tool("chooser"), "도구 검색", false)
                .child(icons::app("find", 17.))
                .child(tr("도구 검색"))
                .child(
                    div()
                        .ml(px(4.))
                        .text_color(rgb(0x596e8a))
                        .child(tr("이름 또는 확장자")),
                ),
        )
        .child(div().flex_1());
    if wide {
        bar = bar
            .child(
                action(
                    "home-tasks",
                    Action::ToggleTasks,
                    "작업창 표시 및 숨기기",
                    state.tasks,
                )
                .child(icons::app("inspector", 16.))
                .child(tr("작업창")),
            )
            .child(div().w(px(1.)).h(px(16.)).mx(px(6.)).bg(rgb(0xc5d4e6)));
    }
    for (id, label, view) in [
        ("home-tiles", "큰 아이콘", View::Tiles),
        ("home-icons", "작은 아이콘", View::Icons),
        ("home-list", "목록", View::List),
    ] {
        bar = bar.child(
            action(id, Action::Layout(view), label, state.view == view)
                .w(px(32.))
                .justify_center()
                .child(view_icon(view)),
        );
    }
    bar
}

fn choices<T: 'static>(
    options: &[Choice],
    view: View,
    cols: usize,
    cx: &Context<T>,
    run: Handler<T>,
) -> Div {
    let mut box_ = div().flex().flex_col().mb(px(12.)).gap(px(3.)).w_full();
    let (icon, height) = match view {
        View::Tiles => (38., 58.),
        View::Icons => (23., 35.),
        View::List => (19., 29.),
    };
    for group in options.chunks(cols) {
        let mut row = div().flex().items_center().w_full().gap(px(4.));
        for &(id, title, description, action) in group {
            let label = div()
                .truncate()
                .font_weight(FontWeight::SEMIBOLD)
                .text_size(px(if view == View::Icons { 12. } else { 13. }))
                .when(view == View::List, |d| d.w(px(180.)).flex_none())
                .child(tr(title));
            let detail = div()
                .truncate()
                .text_size(px(if view == View::List { 12. } else { 11. }))
                .text_color(rgb(0x596e8a))
                .child(tr(description));
            let item = button(id, action, cx, run)
                .flex_1()
                .px(px(6.))
                .gap(px(if view == View::Icons { 7. } else { 9. }))
                .h(px(height))
                .child(art(id).size(px(icon)));
            row = row.child(match view {
                View::Tiles => item.child(
                    div()
                        .flex()
                        .flex_col()
                        .flex_1()
                        .min_w_0()
                        .gap(px(2.))
                        .child(label)
                        .child(detail),
                ),
                View::Icons => item
                    .tooltip(icons::hint(format!("{} · {}", tr(title), tr(description))))
                    .child(label),
                View::List => item.child(label).child(detail),
            });
        }
        for _ in group.len()..cols {
            row = row.child(div().flex_1().px(px(6.)));
        }
        box_ = box_.child(row);
    }
    box_
}
pub fn render<T: 'static>(
    history: &History,
    state: &Launcher,
    width: f32,
    cx: &Context<T>,
    run: Handler<T>,
) -> Stateful<Div> {
    let wide = width >= 880.;
    let side = if wide && state.tasks { 216. } else { 0. };
    let cols = state.view.columns(width - side - 48.);
    let mut languages = div()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(2.))
        .rounded(px(5.))
        .bg(rgb(0xeaf1fc))
        .p(px(3.));
    for (id, en, label) in [("lang-ko", false, "한국어"), ("lang-en", true, "English")] {
        let toggle = button(id, Action::Language(en), cx, run);
        #[cfg(feature = "visual-tests")]
        let toggle = crate::portable::qa::check_target(toggle, id);
        languages = languages.child(
            toggle
                .debug_selector(move || id.to_string())
                .px(px(8.))
                .h(px(27.))
                .when(english() == en, |d| {
                    d.bg(rgb(0x16499b))
                        .text_color(rgb(0xffffff))
                        .font_weight(FontWeight::SEMIBOLD)
                })
                .child(label),
        );
    }
    let mut main = div()
        .flex()
        .flex_col()
        .flex_1()
        .min_w_0()
        .px(px(22.))
        .pt(px(16.))
        .pb(px(14.))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(12.))
                .mb(px(9.))
                .child(art("folder"))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(
                            div()
                                .text_size(px(19.))
                                .line_height(px(25.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(rgb(0x16499b))
                                .child("Folio"),
                        )
                        .child(
                            div()
                                .text_color(rgb(0x546784))
                                .whitespace_normal()
                                .child(tr("파일을 여기에 끌어 놓거나 새 작업을 선택하세요.")),
                        ),
                )
                .child(
                    button("home-open", Action::Open, cx, run)
                        .border_1()
                        .border_color(rgb(0x7b9dcc))
                        .px(px(18.))
                        .py(px(7.))
                        .gap(px(6.))
                        .child(icons::app("open", 19.))
                        .child(tr("파일 열기…")),
                )
                .child(languages),
        )
        .child(layout_bar(state, wide, cx, run))
        .child(
            heading("새로 만들기").child(
                button("new-binary-hwp", New(Kind::Hwp), cx, run)
                    .text_size(px(12.))
                    .px(px(6.))
                    .gap(px(5.))
                    .child(icons::app("hwp", 17.))
                    .child(tr("HWP로 만들기")),
            ),
        )
        .child(choices(NEW, state.view, cols, cx, run));
    main = main
        .child(heading("창작 도구"))
        .child(choices(STUDIO, state.view, cols, cx, run))
        .child(heading("고급 문서 작업"))
        .child(choices(OFFICE, state.view, cols, cx, run));
    let mut side = div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .pt(px(18.))
        .px(px(14.))
        .pb(px(24.))
        .bg(rgb(0xeff5ff))
        .when(wide, |d| {
            d.w(px(216.))
                .flex_none()
                .border_r_1()
                .border_color(rgb(0xb7c9e8))
        });
    if !history.drafts.is_empty() {
        side = side.child(heading("복구 가능한 문서"));
        for (i, item) in history.drafts.iter().enumerate() {
            side = side.child(
                button(("draft", i), Action::Recover(i), cx, run)
                    .w_full()
                    .h(px(25.))
                    .px(px(3.))
                    .gap(px(5.))
                    .child(icons::app("recent", 16.))
                    .child(div().truncate().child(item.name.clone())),
            );
        }
        side = side.child(div().h(px(12.)));
    }
    side = side.child(
        heading("최근 문서").child(
            button("search-recent", Action::SearchRecent, cx, run)
                .gap(px(4.))
                .text_size(px(12.))
                .px(px(5.))
                .py(px(3.))
                .tooltip(icons::hint(tr("최근 문서 열기")))
                .child(icons::app("find", 15.))
                .child(tr("검색")),
        ),
    );
    if history.entries.is_empty() {
        side = side.child(
            div()
                .text_color(rgb(0x516481))
                .child(tr("최근에 연 문서가 없습니다.")),
        );
    } else {
        for (i, entry) in history.entries.iter().enumerate() {
            side = side.child(
                div()
                    .flex()
                    .items_center()
                    .w_full()
                    .child(
                        button(("recent", i), Action::Recent(i), cx, run)
                            .flex_1()
                            .h(px(25.))
                            .px(px(3.))
                            .gap(px(5.))
                            .tooltip(icons::hint(entry.path().display().to_string()))
                            .child(icons::path_icon(entry.path(), 16.))
                            .child(div().min_w_0().truncate().child(entry.name.clone())),
                    )
                    .child(
                        button(("forget", i), Action::Forget(i), cx, run)
                            .px(px(5.))
                            .tooltip(icons::hint(tr("최근 문서 목록에서 제외")))
                            .child(icons::app("close", 13.)),
                    ),
            );
        }
        side = side.child(
            button("clear-history", Action::Clear, cx, run)
                .mt(px(4.))
                .gap(px(5.))
                .child(icons::app("delete", 16.))
                .child(tr("목록 비우기")),
        );
    }
    side = side
        .child(heading("문서 도구").mt(px(16.)))
        .child(
            button("simple-open", Action::SimpleOpen, cx, run)
                .py(px(4.))
                .gap(px(5.))
                .child(icons::app("simple", 16.))
                .child(tr("문단 · 셀 간편 편집으로 열기…")),
        )
        .child(
            button("plain", New(Kind::Text), cx, run)
                .py(px(4.))
                .gap(px(5.))
                .child(icons::app("txt", 16.))
                .child(tr("새 텍스트 파일")),
        );
    let body = if wide {
        div()
            .flex()
            .min_h_full()
            .w_full()
            .when(state.tasks, |d| d.child(side))
            .child(main)
    } else {
        div().w_full().child(main).child(side)
    };
    div()
        .id("home")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .bg(rgb(0xffffff))
        .text_color(rgb(0x142644))
        .text_size(px(12.))
        .line_height(px(17.))
        .child(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launcher_remembers_only_a_valid_layout_and_qa_never_writes() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("settings/launcher-view");
        let open = || Launcher::from_file(Some(file.clone()));
        let mut state = open();
        assert!(state.tasks);
        assert_eq!(state.view, View::Tiles);
        for view in [View::List, View::Icons, View::Tiles] {
            state.select(view)?;
            assert_eq!(open().view, view);
        }
        std::fs::write(&file, b"unknown")?;
        assert_eq!(open().view, View::Tiles);
        let mut qa = Launcher::load();
        assert!(qa.preference.is_none());
        qa.select(View::List)?;
        assert_eq!(qa.view, View::List);
        Ok(())
    }

    #[test]
    fn layouts_fit_the_narrow_home_and_expand_when_tasks_hide() {
        for width in [625., 879., 880., 1180., 1440.] {
            let available = width - 48. - if width < 880. { 0. } else { 216. };
            assert!(View::Tiles.columns(available) >= 3);
            assert!(View::Icons.columns(available) >= View::Tiles.columns(available));
            assert_eq!(View::List.columns(available), 1);
        }
        assert!(View::Tiles.columns(1180. - 48.) > View::Tiles.columns(1180. - 48. - 216.));
        crate::portable::language::in_english(|| {
            assert_eq!(View::Tiles.columns(625. - 48.), 3);
            assert_eq!(View::List.columns(625. - 48.), 1);
            for caption in [
                "도구 검색",
                "이름 또는 확장자",
                "큰 아이콘",
                "작은 아이콘",
                "목록",
                "작업창",
            ] {
                assert_ne!(tr(caption), caption);
            }
        });
    }

    #[test]
    fn english_home_covers_every_tool_without_changing_canonical_titles() {
        crate::portable::language::in_english(|| {
            for (id, title, detail, _) in NEW.iter().chain(STUDIO).chain(OFFICE) {
                assert!(
                    tr(title).chars().all(|c| !('가'..='힣').contains(&c)),
                    "{id}: {title}"
                );
                assert!(
                    tr(detail).chars().all(|c| !('가'..='힣').contains(&c)),
                    "{id}: {detail}"
                );
            }
            assert_eq!(title("photo"), "사진 편집");
            assert_eq!(tr(title("photo")), "Photo editor");
        });
    }

    #[test]
    fn structured_documents_open_native_layout_tools_from_home() {
        for (key, target) in [
            ("new-docx", "word"),
            ("new-hwpx", "hwp"),
            ("new-xlsx", "grid"),
            ("new-pptx", "deck"),
        ] {
            assert!(
                NEW.iter()
                    .any(|item| item.0 == key && matches!(item.3,Action::Tool(id) if id==target))
            );
            assert!(tools().any(|id| id == target));
        }
    }
}
