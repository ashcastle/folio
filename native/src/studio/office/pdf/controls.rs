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
            Self::Stamp => "쪽을 누르거나 드래그해 도장을 찍으세요. Esc로 선택 도구로 돌아갑니다.",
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
    Compare,
    Stamps,
    Comments,
    Forms,
    Export,
}
const PANELS: &[(Panel, &str, &str)] = &[
    (Panel::Edit, "tools", "편집"),
    (Panel::Pages, "pages", "쪽 관리"),
    (Panel::Comments, "comments", "주석"),
    (Panel::Forms, "forms", "양식"),
    (Panel::Stamps, "stamps", "인감·도장"),
    (Panel::Compare, "compare-panel", "비교"),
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

fn nearby(current: usize, count: usize) -> Range<usize> {
    let start = current.saturating_sub(2).min(count.saturating_sub(5));
    start..(start + 5).min(count)
}

impl Pdf {
    fn active_controls(&self, out: &mut Vec<C>) {
        let Some(sel) = &self.selected else { return };
        if self.doc().allows_copying()
            && (matches!(sel, Selection::Picture(..))
                || matches!(sel,Selection::Object(i) if matches!(self.object(*i),Some(AddedContent::Image(_)))))
        {
            out.push(C::button("image-copy", "이미지 복사"));
        }
        match sel {
            Selection::Picture(_, _, true) => out.extend([
                C::section("선택한 그래픽 그룹"),
                C::button("image-ungroup", "그룹 해제"),
            ]),
            Selection::Picture(_, [left, top, right, bottom], false) => {
                out.extend([
                    C::section("선택한 이미지"),
                    C::field("object-width", "폭", format!("{:.1}", right - left)),
                    C::field("object-height", "높이", format!("{:.1}", bottom - top)),
                    C::button("image-turn", "오른쪽으로 90° 회전"),
                    C::button("image-flip", "좌우 반전"),
                    C::files("image-replace", "이미지 교체", false),
                    C::button("delete", "이미지 삭제"),
                ]);
                if self.doc().allows_copying() {
                    out.push(C::export("image-save", "선택한 이미지 PNG", "png"));
                }
            }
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
                        out.push(C::files("image-replace", "이미지 교체", false));
                    }
                    out.push(C::button("delete", "개체 삭제"));
                }
            }
        }
    }
    pub(super) fn controls(&self) -> (Vec<C>, Vec<C>) {
        let mut bar = vec![];
        for &(panel, id, label) in PANELS {
            if (panel == Panel::Compare && !self.doc().allows_copying())
                || (panel == Panel::Stamps && !self.doc().editable())
            {
                continue;
            }
            bar.push(C::panel(id, label, self.panel == panel));
        }
        bar.push(C::Separator);
        for &(tool, id, label) in &TOOLS[..4] {
            bar.push(C::choice(id, label, self.tool == tool));
        }
        if self.doc().editable() {
            bar.push(C::files("image", "사진 넣기", false));
        }
        for &(tool, id, label) in &TOOLS[4..9] {
            bar.push(C::choice(id, label, self.tool == tool));
        }
        let mut out = vec![];
        self.active_controls(&mut out);
        if out
            .iter()
            .any(|c| matches!(c, C::Button { id, .. } if id == "delete"))
        {
            bar.push(C::button("delete", "삭제"));
        }
        if self.tool == Tool::Ink {
            for (color, name) in [(0x171717, "검정"), (0xC62C35, "빨강"), (0x245DC1, "파랑")]
            {
                bar.push(C::choice(
                    format!("pen-color:#{color:06X}"),
                    name,
                    self.color == color,
                ));
            }
            for width in [1, 3, 6] {
                bar.push(C::choice(
                    format!("pen-width:{width}"),
                    format!("{width}pt"),
                    self.weight == f64::from(width),
                ));
            }
        }
        bar.extend([
            C::Separator,
            C::button("prev", "이전"),
            C::button("next", "다음"),
            C::button("zoom-", "−"),
            C::choice("fit", "한 쪽", self.zoom == Zoom::Page),
            C::choice("width", "폭 맞춤", self.zoom == Zoom::Width),
            C::button("zoom-reset", "100%"),
            C::button("zoom+", "+"),
            C::button("rotate-page", "현재 쪽 회전"),
            C::button("find", "찾기"),
        ]);
        if self.picture.is_some() {
            out.push(C::button("image-paste", "이 쪽에 이미지 붙여넣기"));
        }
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
            for i in nearby(self.search.current.unwrap_or(0), self.search.hits.len()) {
                let page = self.search.hits[i].0 + 1;
                out.push(C::choice(
                    format!("match:{i}"),
                    format!("결과 {} · {page}쪽", i + 1),
                    self.search.current == Some(i),
                ));
            }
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
                out.push(C::button("select-all", "현재 쪽 텍스트 전체 선택"));
                out.push(C::button("prepare", "그룹 내 글 편집 준비"));
                if self.tool == Tool::Edit {
                    let images = self.doc().page_images(self.page);
                    if !images.is_empty() {
                        out.push(C::section("원본 이미지와 그룹"));
                    }
                    for (i, img) in images.iter().enumerate().take(100) {
                        let kind = if img.is_form {
                            "그룹"
                        } else {
                            "원본 이미지"
                        };
                        out.push(C::choice(
                            format!("picture:{i}"),
                            format!("{kind} {}", i + 1),
                            matches!(self.selected,Some(Selection::Picture(j,..)) if j==i),
                        ));
                    }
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
                out.push(C::section("쪽 이동"));
                for i in nearby(self.page, self.count()) {
                    out.push(C::choice(
                        format!("go:{i}"),
                        format!("{}쪽", i + 1),
                        self.page == i,
                    ));
                }
                out.extend([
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
            Panel::Stamps => {
                out.extend([
                    C::section("이 탭의 인감"),
                    C::files("stamp-import","인감 이미지 불러오기",false),
                    C::note("사진이나 도장을 선택한 뒤 쪽을 누르거나 드래그하세요. 탭을 닫으면 찍지 않은 인감은 남지 않습니다."),
                ]);
                for (i, file) in self.stamps.iter().enumerate() {
                    out.push(C::choice(
                        format!("seal:{i}"),
                        short(&file.name),
                        self.tool == Tool::Stamp && self.stamp == Stamp::Custom(i),
                    ));
                }
                if matches!(self.stamp, Stamp::Custom(_)) {
                    out.push(C::button("seal-remove", "선택한 인감을 목록에서 삭제"));
                }
                out.push(C::section("업무용 도장"));
                for (i, stamp) in engine::StampKind::ALL
                    .into_iter()
                    .enumerate()
                    .filter(|(_, stamp)| stamp.group() != engine::StampGroup::Dynamic)
                {
                    out.push(C::choice(
                        format!("stamp:{i}"),
                        stamp.label(),
                        self.tool == Tool::Stamp && self.stamp == Stamp::Stock(stamp),
                    ));
                }
            }
            Panel::Compare => {
                if self.doc().allows_copying() {
                    out.extend([
                        C::section("두 판본 비교"),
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
                    ]);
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
