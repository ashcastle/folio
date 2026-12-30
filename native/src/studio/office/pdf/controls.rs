use super::*;
use Control as C;

const TOOLS: &[(Tool, &str, &str)] = &[
    (Tool::Select, "select", "선택"),
    (Tool::Hand, "hand", "이동"),
    (Tool::Text, "text", "글 추가"),
    (Tool::Edit, "edit", "원문 편집"),
    (Tool::Note, "note", "메모"),
    (Tool::Highlight, "highlight", "강조"),
    (Tool::Underline, "underline", "밑줄"),
    (Tool::Strike, "strike", "취소선"),
    (Tool::Ink, "pen", "펜"),
    (Tool::Rectangle, "rect", "사각형"),
    (Tool::Oval, "oval", "타원"),
    (Tool::Arrow, "arrow", "화살표"),
    (Tool::Field, "field", "입력 칸 추가"),
    (Tool::Check, "check", "체크 칸 추가"),
];
impl Tool {
    pub(super) fn by_id(id: &str) -> Option<Self> {
        TOOLS.iter().find(|(_, k, _)| *k == id).map(|x| x.0)
    }
    pub(super) fn hint(self) -> &'static str {
        match self {
            Self::Select => "드래그하여 텍스트 선택 · 두 번 눌러 단어 선택",
            Self::Hand => "쪽을 드래그해 이동하세요.",
            Self::Text => "쪽을 눌러 위치를 정하고 오른쪽에서 입력하세요.",
            Self::Edit => "원문의 줄이나 추가한 개체를 선택하세요.",
            Self::Note => "메모를 붙일 위치를 누르세요.",
            Self::Highlight | Self::Underline | Self::Strike => {
                "표시할 글자 또는 영역을 드래그하세요."
            }
            Self::Field | Self::Check => {
                "쪽을 눌러 양식 필드를 추가하거나 드래그하여 크기를 정하세요."
            }
            _ => "쪽에서 드래그하세요. Esc 키로 취소합니다.",
        }
    }
}

#[derive(Default, PartialEq, Eq, Clone, Copy)]
pub(super) enum Panel {
    #[default]
    Edit,
    Pages,
    Comments,
    Forms,
    Export,
}
const PANELS: &[(Panel, &str, &str)] = &[
    (Panel::Edit, "tools", "편집"),
    (Panel::Pages, "pages", "쪽 관리"),
    (Panel::Comments, "comments", "주석"),
    (Panel::Forms, "forms", "양식"),
    (Panel::Export, "output", "파일"),
];
impl Panel {
    pub(super) fn by_id(id: &str) -> Option<Self> {
        PANELS.iter().find(|(_, k, _)| *k == id).map(|x| x.0)
    }
}
fn short(s: &str) -> String {
    let v = s.replace(['\n', '\r'], " ");
    let mut c = v.chars();
    let mut out: String = c.by_ref().take(22).collect();
    if c.next().is_some() {
        out.push('…')
    }
    out
}

impl Pdf {
    fn active_controls(&self, out: &mut Vec<C>) {
        let Some(sel) = &self.selected else { return };
        match sel {
            Selection::Text(r) => {
                if !r.is_empty() && self.doc().allows_copying() {
                    out.push(C::button("clipboard.copy", "선택한 텍스트 복사"));
                }
            }
            Selection::Comment(i) => {
                if let Some(a) = self.comment(*i) {
                    out.push(C::section("선택한 주석"));
                    if a.locked {
                        out.push(C::note(short(a.contents.as_deref().unwrap_or("잠긴 주석"))));
                    } else {
                        out.push(C::field(
                            "comment",
                            "내용",
                            a.contents.as_deref().unwrap_or(""),
                        ));
                        out.push(C::field("reply", "답글", ""));
                    }
                    if self.doc().annotation_deletable(self.page, *i) {
                        out.push(C::button("delete", "주석 삭제"))
                    }
                }
            }
            Selection::Field(i, j) => {
                if let Some(f) = self.doc().form.get(*i)
                    && let Some(w) = f.widgets.get(*j)
                {
                    out.push(C::section(short(&f.name)));
                    if !self.writable(f, w) {
                        out.push(C::note("읽기 전용 필드"));
                        return;
                    }
                    match f.kind {
                        FormFieldKind::CheckBox | FormFieldKind::Radio => out.push(C::choice(
                            "field-toggle",
                            if f.widget_on(*j) {
                                "선택됨"
                            } else {
                                "선택"
                            },
                            f.widget_on(*j),
                        )),
                        FormFieldKind::Text => {
                            out.push(C::field("field-value", "값", f.display_value()))
                        }
                        FormFieldKind::Combo | FormFieldKind::List => {
                            if f.has(field_flags::EDIT) {
                                out.push(C::field("field-value", "값", f.display_value()));
                            }
                            let selected = f.picked_in_order();
                            for (k, (export, label)) in f.options.iter().take(256).enumerate() {
                                out.push(C::choice(
                                    format!("choice:{k}"),
                                    short(if label.is_empty() { export } else { label }),
                                    selected.contains(&k),
                                ))
                            }
                        }
                        _ => out.push(C::note("버튼 동작과 서명은 실행하지 않습니다.")),
                    }
                    if self.doc().allows_modification() {
                        out.push(C::button("delete", "필드 제거"));
                    }
                }
            }
            Selection::Line(_, t, _) => out.extend([
                C::section("원문 편집"),
                C::field("text", "문장", t),
                C::button("delete", "줄 삭제"),
            ]),
            Selection::Insert(_) => {
                out.extend([C::section("텍스트 추가"), C::field("text", "내용", "")])
            }
            Selection::Object(i) => {
                if let Some(item) = self.object(*i) {
                    out.push(C::section("선택한 개체"));
                    if let AddedContent::Text(t) = item {
                        out.push(C::field("text", "내용", &t.text));
                        out.push(C::choice("bold", "굵게", t.bold));
                        out.push(C::choice("italic", "기울임", t.italic));
                        for (id, name, align) in [
                            ("left", "왼쪽", engine::TextAlign::Left),
                            ("center", "가운데", engine::TextAlign::Center),
                            ("right", "오른쪽", engine::TextAlign::Right),
                        ] {
                            out.push(C::choice(id, name, align == t.align))
                        }
                    }
                    let [a, b, c, d] = item.rect();
                    out.push(C::field("object-width", "폭", format!("{:.1}", c - a)));
                    if matches!(item, AddedContent::Image(_)) {
                        out.push(C::field("object-height", "높이", format!("{:.1}", d - b)));
                    }
                    out.push(C::button("delete", "개체 삭제"));
                }
            }
        }
    }
    pub(super) fn controls(&self) -> (Vec<C>, Vec<C>) {
        let mut bar = vec![
            C::button("prev", "이전"),
            C::button("next", "다음"),
            C::button("zoom-", "−"),
            C::choice("fit", "한 쪽", self.zoom == Zoom::Page),
            C::choice("width", "폭 맞춤", self.zoom == Zoom::Width),
            C::button("zoom+", "+"),
            C::button("find", "찾기"),
            C::Separator,
        ];
        for &(tool, id, label) in TOOLS.iter().take(9) {
            bar.push(C::choice(id, label, self.tool == tool));
        }
        bar.push(C::Separator);
        for &(p, id, label) in PANELS {
            bar.push(C::choice(id, label, self.panel == p))
        }
        let mut out = vec![];
        self.active_controls(&mut out);
        out.extend([
            C::section(format!("{}쪽 중", self.count())),
            C::field("page", "현재 쪽", self.page + 1),
            C::field(
                "zoom",
                "확대 (%)",
                format!("{:.0}", self.viewport.zoom * 100.),
            ),
            C::field("search", "찾기", &self.search.query),
        ]);
        if !self.search.query.is_empty() {
            let state = if self.search.scan.is_some() {
                " • 검색 중"
            } else {
                ""
            };
            let n = self.search.current.map_or(0, |i| i + 1);
            out.extend([
                C::note(format!("{n} / {}개{state}", self.search.hits.len())),
                C::button("hit-prev", "이전 결과"),
                C::button("hit-next", "다음 결과"),
                C::choice("case", "대소문자 구분", self.search.case),
                C::choice("whole", "단어 단위", self.search.whole),
                C::button("clear-search", "검색 해제"),
            ]);
            if self.search.skipped > 0 {
                out.push(C::note(format!(
                    "검색할 수 없는 쪽 {}개",
                    self.search.skipped
                )))
            }
        }
        match self.panel {
            Panel::Edit => {
                out.extend([
                    C::section("텍스트와 도형"),
                    C::field("size", "글자 크기", self.size),
                    C::field("color", "색상", format!("#{:06X}", self.color)),
                    C::field("weight", "선 굵기", self.weight),
                    C::field("marker", "강조색", format!("#{:06X}", self.marker)),
                ]);
                for &(tool, id, label) in &TOOLS[9..12] {
                    out.push(C::choice(id, label, self.tool == tool))
                }
                out.push(C::files("image", "이미지 추가", false));
                out.push(C::button("prepare", "그룹 내 글 편집 준비"));
                if self.tool == Tool::Edit {
                    for (i, item) in self.objects().enumerate().take(100) {
                        out.push(C::button(
                            format!("object:{i}"),
                            match &item.content {
                                AddedContent::Text(t) => short(&t.text),
                                AddedContent::Image(_) => format!("이미지 {}", i + 1),
                            },
                        ))
                    }
                }
            }
            Panel::Pages => {
                out.extend([
                    C::section("쪽 이동"),
                    C::button("first", "처음으로"),
                    C::button("last", "끝으로"),
                    C::button("move-prev", "한 쪽 앞으로"),
                    C::button("move-next", "한 쪽 뒤로"),
                    C::section("쪽 구성"),
                    C::note("비우면 현재 쪽만 적용됩니다. 예) 1-3, 5"),
                    C::field("range", "범위", &self.pages),
                    C::button("range-all", "모든 쪽"),
                    C::button("range-reset", "현재 쪽만"),
                    C::button("rotate-left", "왼쪽 90°"),
                    C::button("rotate", "오른쪽 90°"),
                    C::button("duplicate", "복제"),
                    C::button("reverse", "순서 뒤집기"),
                    C::button("remove", "선택 쪽 삭제"),
                    C::export("extract", "선택 쪽 추출", "pdf"),
                    C::section("현재 쪽 뒤에"),
                    C::button("insert", "빈 A4 추가"),
                    C::files("merge", "다른 파일 병합", true),
                    C::section("책갈피"),
                    C::field("bookmark", "새 책갈피", ""),
                ]);
                if let Some(list) = self.session.bookmark_page(self.id, 0, 150) {
                    for (i, b) in list.rows.into_iter().enumerate() {
                        if let Some(page) = b.page {
                            out.push(C::button(
                                format!("bookmark-go:{page}:{i}"),
                                format!("{} • {}", page + 1, short(&b.title)),
                            ))
                        }
                    }
                }
            }
            Panel::Comments => {
                out.extend([
                    C::section("주석"),
                    C::field("author", "작성자", &self.author),
                    C::choice(
                        "comments-visibility",
                        "주석 표시",
                        !self.doc().comments_hidden(),
                    ),
                    C::field("marker", "강조색", format!("#{:06X}", self.marker)),
                    C::field("color", "선 색상", format!("#{:06X}", self.color)),
                    C::field("weight", "선 굵기", self.weight),
                ]);
                for &(tool, id, label) in &TOOLS[9..12] {
                    out.push(C::choice(id, label, self.tool == tool))
                }
                out.push(C::section("현재 쪽의 주석"));
                for a in self
                    .doc()
                    .info
                    .annotations
                    .iter()
                    .filter(|a| a.page == self.page && a.is_comment())
                    .take(256)
                {
                    let label = a
                        .contents
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or(&a.subtype);
                    out.push(C::button(format!("comment:{}", a.index), short(label)));
                }
            }
            Panel::Forms => {
                out.extend([
                    C::section("양식"),
                    C::choice("field-visibility", "입력 칸 표시", self.forms),
                ]);
                for &(tool, id, label) in &TOOLS[12..] {
                    out.push(C::choice(id, label, self.tool == tool))
                }
                out.push(C::button("field-reset", "양식 초기화"));
                out.push(C::section("현재 쪽의 필드"));
                for (i, f) in self
                    .doc()
                    .form
                    .iter()
                    .enumerate()
                    .filter(|(_, f)| {
                        f.widgets
                            .iter()
                            .any(|w| w.page == Some(self.page) && !w.hidden)
                    })
                    .take(256)
                {
                    out.push(C::button(format!("form:{i}"), short(&f.name)))
                }
            }
            Panel::Export => {
                let doc = self.doc();
                out.push(C::section("내보내기"));
                out.push(C::export("pdf", "편집 가능한 PDF", "pdf"));
                if doc.allows_copying() {
                    out.extend([
                        C::field("dpi", "해상도", self.export_dpi),
                        C::export("png", "현재 쪽 PNG", "png"),
                        C::export("jpg", "현재 쪽 JPEG", "jpg"),
                        C::export("txt", "전체 텍스트", "txt"),
                        C::export("xfdf", "주석 및 양식 데이터", "xfdf"),
                        C::files("compare", "다른 PDF와 비교", false),
                    ]);
                    if self.compare.is_some() {
                        out.extend([
                            C::button("compare-page", "현재 쪽 비교"),
                            C::export("report", "글 차이 보고서", "pdf"),
                            C::button("compare-close", "비교 종료"),
                        ]);
                    }
                }
                if doc.editable() && !doc.is_signed() {
                    out.push(C::export("reduced", "크기 줄인 PDF", "pdf"));
                }
                out.extend([
                    C::section("문서 정보"),
                    C::note(format!("PDF {} • {}쪽", doc.info.pdf_version, self.count())),
                ]);
                if doc.allows_modification() {
                    for (k, label, v) in [
                        ("title", "제목", &doc.info.title),
                        ("creator", "지은이", &doc.info.author),
                        ("subject", "주제", &doc.info.subject),
                    ] {
                        out.push(C::field(k, label, v.as_deref().unwrap_or("")))
                    }
                }
                if !doc.info.layers.is_empty() {
                    out.push(C::section("레이어"));
                    out.push(C::button("reset-layers", "표시 초기화"));
                    for (i, l) in doc.info.layers.iter().take(128).enumerate() {
                        out.push(C::choice(format!("layer:{i}"), short(&l.name), l.visible))
                    }
                }
            }
        }
        (bar, out)
    }
}
