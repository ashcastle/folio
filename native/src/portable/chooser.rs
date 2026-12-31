//! Search the native tools and original document templates by title or task.
use super::*;
use crate::package::templates::{self, FORMS};

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum List {
    Tools,
    Templates,
    Recent,
}

enum Choice {
    Tool(&'static str),
    Document(Kind),
    Template(usize),
    File(PathBuf),
}

struct Row {
    choice: Choice,
    title: String,
    detail: String,
}
impl Row {
    fn icon(&self) -> gpui::Img {
        match &self.choice {
            Choice::Tool(id) => home::art(id),
            Choice::Document(kind) => icons::app(kind.ext(), 32.),
            Choice::Template(_) => home::art("new-template"),
            Choice::File(path) => icons::path_icon(path, 32.),
        }
    }
}

// These short examples make suffix search discoverable. Actual routing and
// import compatibility come from the same pure extension checks as Open/Drop.
fn examples(id: &str) -> &'static str {
    match id {
        "solid" => "STEP · STL · 3MF",
        "cad" => "DWG · DXF",
        "texture" => "TCRAFT · FBX · GLB",
        "material" => "MCRAFT · SBS",
        "photo" => "PSD · PNG · JPG",
        "light" => "DNG · NEF · CR3",
        "vector" => "SVG · EPS · AI",
        "fig" => "FIG · SKETCH",
        "design" => "INDD · IDML",
        "film" => "MP4 · MOV · MKV",
        "ani" => "FLA · XFL",
        "effect" => "AEP · AEPX",
        "sound" => "WAV · MP3 · FLAC",
        "batch" => "FBATCH · JPG · PNG",
        "hwp" => "HWP · HWPX",
        "word" => "DOCX · DOC · ODT",
        "grid" => "XLSX · XLS · CSV",
        "deck" => "PPTX · PPT · ODP",
        "pdf" => "PDF",
        _ => "",
    }
}

fn tools(query: &str) -> Vec<Row> {
    // Only static launcher metadata is shared between searches. Keep fields
    // separate so a suffix of the name cannot join the start of a description.
    static INDEX: std::sync::LazyLock<Vec<(&str, String)>> = std::sync::LazyLock::new(|| {
        home::tools()
            .map(|id| {
                let title = home::title(id);
                let tag = home::description(id);
                let keys = [
                    id,
                    title,
                    tag,
                    language::translate(title),
                    language::translate(tag),
                    examples(id),
                ]
                .map(search::terms)
                .join(" ");
                (id, keys)
            })
            .collect()
    });
    let query = query.to_lowercase();
    let words = query
        .split_whitespace()
        .map(|s| s.trim_start_matches(['*', '.']))
        .filter_map(|word| {
            // Route the original suffix first, including names like kicad_pcb.
            let path = PathBuf::from(format!("tool.{word}"));
            let key = search::compact(word);
            (!key.is_empty()).then(|| (key, engines::for_path(&path), path))
        })
        .collect::<Vec<_>>();
    let mut rows = vec![];
    for &(id, ref names) in INDEX.iter() {
        let mut rank = 0;
        let found = words.iter().all(|(word, opener, path)| {
            if *opener == Some(id) {
                return true;
            }
            if search::matches(names, std::slice::from_ref(word)) {
                if opener.is_some() {
                    rank = 1;
                }
                return true;
            }
            if engines::can_import_drop(id, std::slice::from_ref(path)) {
                rank = 2;
                return true;
            }
            false
        });
        if found {
            rows.push((
                rank,
                Row {
                    choice: Choice::Tool(id),
                    title: tr(home::title(id)).into(),
                    detail: format!("{}   ·   {}", tr(home::description(id)), examples(id)),
                },
            ));
        }
    }
    if !words.is_empty() {
        for (kind, title) in [
            (Kind::Markdown, "새 Markdown 문서"),
            (Kind::Text, "새 텍스트 파일"),
        ] {
            let names = [title, language::translate(title), kind.ext()]
                .map(search::terms)
                .join(" ");
            if words.iter().all(|(word, _, _)| names.contains(word)) {
                rows.push((
                    0,
                    Row {
                        choice: Choice::Document(kind),
                        title: tr(title).into(),
                        detail: kind.ext().to_uppercase(),
                    },
                ));
            }
        }
    }
    rows.sort_by_key(|(rank, _)| *rank);
    rows.into_iter().map(|(_, row)| row).collect()
}

pub(super) struct Chooser {
    list: List,
    selected: usize,
    scroll: gpui::ScrollHandle,
    previous: Option<usize>,
    search: Entity<Editor>,
    _subscription: Subscription,
}

impl Chooser {
    fn matches(&self, history: &History, cx: &gpui::App) -> Vec<Row> {
        let query = self.search.read(cx).buffer.text().to_lowercase();
        let matches = |text: String| {
            let text = text.to_lowercase();
            query.split_whitespace().all(|part| text.contains(part))
        };
        match self.list {
            List::Templates => FORMS
                .iter()
                .enumerate()
                .filter(|(_, (name, desc))| {
                    matches(format!("{name} {desc} {} {}", tr(name), tr(desc)))
                })
                .map(|(i, &(name, desc))| Row {
                    choice: Choice::Template(i),
                    title: tr(name).into(),
                    detail: tr(desc).into(),
                })
                .collect(),
            List::Tools => tools(&query),
            // Only use stored text on the UI thread. Resolving a network path
            // belongs to History::lookup, after the file has been chosen.
            List::Recent => history
                .entries
                .iter()
                .filter(|entry| matches(entry.path().to_string_lossy().into_owned()))
                .map(|entry| Row {
                    choice: Choice::File(entry.path().to_owned()),
                    title: entry.name.clone(),
                    detail: entry
                        .path()
                        .parent()
                        .unwrap_or(Path::new(""))
                        .display()
                        .to_string(),
                })
                .collect(),
        }
    }

    pub fn render(&self, history: &History, cx: &Context<Portable>) -> Div {
        let back = button("back-home", Command::Home, cx);
        #[cfg(feature = "visual-tests")]
        let back = crate::portable::qa::check_target(back, "back-home");
        let mut entries = div()
            .id("choice-list")
            .track_scroll(&self.scroll)
            .overflow_y_scroll()
            .flex_1()
            .min_h_0()
            .pb(px(18.));
        let items = self.matches(history, cx);
        if items.is_empty() {
            entries = entries.child(div().p(px(12.)).child(
                if self.list == List::Recent && history.entries.is_empty() {
                    tr("최근에 연 문서가 없습니다.")
                } else {
                    tr("검색 결과가 없습니다.")
                },
            ));
        }
        for (index, row) in items.into_iter().enumerate() {
            let icon = row.icon();
            let detail = if self.list == List::Recent {
                let folder = Path::new(&row.detail);
                if folder.components().count() > 3 {
                    let start = folder.ancestors().nth(2).unwrap_or(folder);
                    format!(
                        "…{}{}",
                        std::path::MAIN_SEPARATOR,
                        folder.strip_prefix(start).unwrap_or(folder).display()
                    )
                } else {
                    row.detail.clone()
                }
            } else {
                row.detail.clone()
            };
            entries = entries.child(
                div()
                    .id(("choice", index))
                    .flex()
                    .items_center()
                    .h(px(60.))
                    .gap(px(14.))
                    .cursor_pointer()
                    .px(px(12.))
                    .mb(px(4.))
                    .bg(rgb(0xffffff))
                    .rounded(px(5.))
                    .border_1()
                    .border_color(rgb(0xd4e1f2))
                    .hover(|d| d.bg(rgb(0xe8f1ff)).border_color(rgb(0x8badd6)))
                    .when(index == self.selected, |d| {
                        d.bg(rgb(0xe1efff)).border_color(rgb(0x3777bd))
                    })
                    .child(icon)
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .w(px(match self.list {
                                List::Recent => 225.,
                                List::Tools => 166.,
                                List::Templates => 145.,
                            }))
                            .truncate()
                            .id(("choice-title", index))
                            .tooltip(icons::hint(row.title.clone()))
                            .child(row.title),
                    )
                    .child(
                        div()
                            .flex_1()
                            .truncate()
                            .text_color(rgb(0x536d8c))
                            .id(("choice-parent", index))
                            .tooltip(icons::hint(row.detail.clone()))
                            .child(detail),
                    )
                    .on_click(cx.listener(move |desk, _: &ClickEvent, w, cx| {
                        desk.choose(&row.choice, w, cx)
                    })),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .w_full()
            .max_w(px(810.))
            .mx_auto()
            .gap(px(13.))
            .px(px(30.))
            .pt(px(25.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_size(px(19.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(match self.list {
                                List::Templates => tr("양식으로 새 문서 만들기"),
                                List::Tools => tr("작업 찾기"),
                                List::Recent => tr("최근 문서 열기"),
                            }),
                    )
                    .child(
                        back.gap(px(5.))
                            .child(icons::app("home", 17.))
                            .child(tr("시작 화면")),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
                    .child(icons::app("find", 18.))
                    .child(tr(if self.list == List::Tools {
                        "이름 또는 확장자"
                    } else {
                        "검색"
                    }))
                    .child(
                        div()
                            .flex_1()
                            .h(px(38.))
                            .border_1()
                            .border_color(rgb(0x759ac8))
                            .child(self.search.clone()),
                    ),
            )
            .child(entries)
    }
    #[cfg(target_os = "macos")]
    pub fn input(&self) -> &Entity<Editor> {
        &self.search
    }
}
impl Portable {
    pub(super) fn show_chooser(&mut self, list: List, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let previous = self
            .active
            .or_else(|| self.chooser.as_ref().and_then(|s| s.previous));
        self.switch(None, w, cx);
        let doc = Document::blank(Kind::Text, 0).expect("빈 검색어");
        let search = cx.new(|cx| Editor::search_field(doc, cx));
        let subscription = cx.subscribe(&search, |desk, _, _: &editor::Changed, cx| {
            if let Some(chooser) = &mut desk.chooser {
                chooser.selected = 0;
                chooser.scroll.scroll_to_item(0);
            }
            cx.notify();
        });
        w.focus(&search.read(cx).focus.clone(), cx);
        self.chooser = Some(Chooser {
            list,
            selected: 0,
            previous,
            scroll: gpui::ScrollHandle::new(),
            search,
            _subscription: subscription,
        });
        cx.notify();
    }
    fn choose(&mut self, choice: &Choice, w: &mut Window, cx: &mut Context<Self>) {
        let result = match choice {
            Choice::Template(i) => templates::open(*i).and_then(|doc| self.add(doc, w, cx)),
            Choice::Tool(id) => self.mount(id, Source::New, false, w, cx),
            Choice::Document(kind) => {
                self.run(Command::New(*kind), w, cx);
                return;
            }
            Choice::File(path) => {
                if let Some(i) = self.history.entries.iter().position(|e| e.path() == path) {
                    self.home_action(Action::Recent(i), w, cx);
                }
                return;
            }
        };
        if let Err(e) = result {
            self.issue(e, w, cx);
        }
    }
    pub(super) fn handle_chooser(
        &mut self,
        e: &KeyDownEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(chooser) = &mut self.chooser else {
            return false;
        };
        if e.prefer_character_input || chooser.search.read(cx).buffer.marked.is_some() {
            return false;
        }
        match e.keystroke.key.as_str() {
            "escape" => {
                let index = chooser.previous.filter(|i| *i < self.tabs.len());
                self.switch(index, w, cx);
            }
            "up" | "down" => {
                let count = chooser.matches(&self.history, cx).len();
                if count > 0 {
                    let delta = if e.keystroke.key == "up" {
                        count - 1
                    } else {
                        1
                    };
                    chooser.selected = (chooser.selected + delta) % count;
                    chooser.scroll.scroll_to_item(chooser.selected);
                    cx.notify();
                }
            }
            "enter" => {
                let items = chooser.matches(&self.history, cx);
                if let Some(row) = items.get(chooser.selected) {
                    self.choose(&row.choice, w, cx);
                }
            }
            _ => return false,
        }
        cx.stop_propagation();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(query: &str) -> Vec<&'static str> {
        tools(query)
            .into_iter()
            .filter_map(|row| match row.choice {
                Choice::Tool(id) => Some(id),
                Choice::Document(kind) => Some(kind.ext()),
                _ => None,
            })
            .collect()
    }
    #[test]
    fn tool_search_uses_openers_before_compatible_importers_and_keeps_home_order() {
        assert_eq!(ids(""), home::tools().collect::<Vec<_>>());
        for (query, primary) in [
            (".PcRaFt", "photo"),
            ("*.psd", "photo"),
            ("jpg", "photo"),
            ("midi", "sound"),
            (".CR3", "light"),
            ("dxf", "cad"),
            ("STEP", "solid"),
            (".KICAD_PCB", "solid"),
            ("docx", "word"),
            ("HWPX", "hwp"),
            ("XLSX", "grid"),
            ("pptx", "deck"),
            (".md", "md"),
            ("txt", "txt"),
        ] {
            assert_eq!(ids(query).first(), Some(&primary), "{query}");
        }
        assert!(ids("jpg").contains(&"batch"));
        assert!(ids("jpg").contains(&"light"));
        assert!(ids("photo .xlsx").is_empty());
        assert!(ids("unsupported-ext-123").is_empty());
    }

    #[test]
    fn tool_search_is_bilingual_in_either_display_language() {
        let cases = [
            ("사진편집 .png", "photo"),
            ("Photo EDITOR", "photo"),
            ("ㅅㅈㅍㅈ .PSD", "photo"),
            ("ㅅㅈ·ㅍㅈ photo-editor *.pSd", "photo"),
            ("ㅅㅈ ㅎㅅ RAW_developer", "light"),
            ("ㅎㄱㅍㅈ Hangul .hWpX", "hwp"),
            ("RAW developer", "light"),
            ("한글 편집 .hwpx", "hwp"),
            ("CAD 도면 .DWG", "cad"),
            ("motion graphics", "effect"),
        ];
        let check = || {
            for (query, tool) in cases {
                assert_eq!(ids(query), [tool], "{query}");
            }
        };
        check();
        language::in_english(check);
    }
}
