use super::*;
use Control as C;

pub(super) const SHAPES: &[(&str, &str)] = &[
    ("textBox", "텍스트 상자"),
    ("rectangle", "사각형"),
    ("ellipse", "타원"),
    ("triangle", "삼각형"),
    ("arrow", "화살표"),
    ("line", "직선"),
];

pub(super) const CHARTS: &[(&str, &str)] = &[
    ("column", "세로 막대"),
    ("column.stacked", "누적 세로 막대"),
    ("column.stacked100", "100% 누적 세로 막대"),
    ("bar", "가로 막대"),
    ("bar.stacked", "누적 가로 막대"),
    ("bar.stacked100", "100% 누적 가로 막대"),
    ("line", "꺾은선"),
    ("line.markers", "표식이 있는 꺾은선"),
    ("pie", "원형"),
    ("doughnut", "도넛"),
    ("area", "영역"),
    ("area.stacked", "누적 영역"),
    ("scatter", "분산형"),
    ("scatter.lines", "직선 분산형"),
    ("radar", "방사형"),
    ("waterfall", "폭포"),
    ("histogram", "히스토그램"),
    ("funnel", "깔때기"),
];

#[derive(Default, PartialEq, Eq, Clone, Copy)]
pub(super) enum Panel {
    #[default]
    Home,
    Cells,
    Formulas,
    Data,
    Chart,
    Pivot,
    Sheet,
    Print,
    Find,
    File,
}
const GROUPS: &[(Panel, &str, &str)] = &[
    (Panel::Home, "home", "서식"),
    (Panel::Cells, "cells", "셀 편집"),
    (Panel::Formulas, "formulas", "수식·이름"),
    (Panel::Data, "data", "데이터"),
    (Panel::Chart, "charts", "차트·도형"),
    (Panel::Pivot, "pivots", "피벗"),
    (Panel::Sheet, "sheet", "시트"),
    (Panel::Print, "page-setup", "인쇄 설정"),
    (Panel::File, "output", "파일"),
];
impl Panel {
    pub fn parse(s: &str) -> Option<Self> {
        GROUPS.iter().find(|(_, id, _)| s == *id).map(|v| v.0)
    }
}

#[derive(Default)]
pub(super) struct Pivot {
    pub row: String,
    pub column: String,
    pub value: String,
    pub agg: String,
}
impl Pivot {
    pub fn function(&self) -> &str {
        if self.agg.is_empty() {
            "sum"
        } else {
            &self.agg
        }
    }
}

// This is the exhaustive list of parameterless commands available to the
// editor. It deliberately contains no macros, links, refreshes from external
// data sources, workbook actions or commands that take a path.
pub(super) const SIMPLE: &[(&str, &str)] = &[
    ("home.bold", "굵게"),
    ("home.italic", "기울임"),
    ("home.underline", "밑줄"),
    ("home.strikethrough", "취소선"),
    ("home.alignLeft", "왼쪽"),
    ("home.alignCenter", "가운데"),
    ("home.alignRight", "오른쪽"),
    ("home.alignTop", "위"),
    ("home.alignMiddle", "중간"),
    ("home.alignBottom", "아래"),
    ("home.wrapText", "자동 줄 바꿈"),
    ("home.mergeCenter", "병합 후 가운데"),
    ("home.unmergeCells", "병합 해제"),
    ("home.percent", "%"),
    ("home.comma", ","),
    ("home.increaseDecimal", "소수 자릿수 늘리기"),
    ("home.decreaseDecimal", "소수 자릿수 줄이기"),
    ("home.insertRows", "위에 행 삽입"),
    ("home.insertColumns", "왼쪽에 열 삽입"),
    ("home.deleteRows", "행 삭제"),
    ("home.deleteColumns", "열 삭제"),
    ("home.autofitRowHeight", "행 높이 자동 맞춤"),
    ("home.autofitColumnWidth", "열 너비 자동 맞춤"),
    ("home.hideRows", "행 숨기기"),
    ("home.hideColumns", "열 숨기기"),
    ("home.unhideRows", "행 표시"),
    ("home.unhideColumns", "열 표시"),
    ("home.deleteSheet", "시트 삭제"),
    ("home.clearRules", "규칙 지우기"),
    ("view.gridlines", "눈금선"),
    ("view.freezeTopRow", "첫 행 고정"),
    ("view.freezeFirstColumn", "첫 열 고정"),
    ("view.unfreezePanes", "틀 고정 해제"),
    ("formulas.calculateNow", "다시 계산"),
    ("formulas.showFormulas", "수식 표시"),
    ("edit.selectAll", "전체 선택"),
    ("edit.clearContents", "내용 지우기"),
    ("edit.clearFormats", "서식 지우기"),
    ("edit.fillUp", "위로 채우기"),
    ("edit.fillLeft", "왼쪽으로 채우기"),
    ("edit.fillDown", "아래로 채우기"),
    ("edit.fillRight", "오른쪽으로 채우기"),
    ("selection.column", "열 선택"),
    ("selection.row", "행 선택"),
    ("selection.currentRegion", "데이터 범위 선택"),
    ("sheet.next", "다음 시트"),
    ("sheet.previous", "이전 시트"),
    ("data.clearFilter", "필터 해제"),
    ("data.reapply", "필터 다시 적용"),
    ("table.totalRow", "요약 행"),
    ("table.bandedRows", "행 줄무늬"),
    ("table.bandedColumns", "열 줄무늬"),
    ("table.convertToRange", "범위로 변환"),
    ("review.deleteComment", "메모 삭제"),
    ("review.resolveComment", "해결됨"),
    ("review.previousComment", "이전 메모"),
    ("review.nextComment", "다음 메모"),
];
fn short(s: &str) -> String {
    let mut c = s.chars();
    let mut t = c.by_ref().take(27).collect::<String>();
    if c.next().is_some() {
        t.push('…')
    }
    t
}
impl Grid {
    fn ordinary(&self, out: &mut Vec<C>, ids: &[&str]) {
        for &id in ids {
            let Some(&(_, name)) = SIMPLE.iter().find(|(s, _)| *s == id) else {
                continue;
            };
            let sh = self.sheet();
            let style = self.book().styles.get(sh.style_id(self.cell()));
            let on = match id {
                "home.bold" => style.font.bold,
                "home.italic" => style.font.italic,
                "home.underline" => style.font.underline != model::Underline::None,
                "home.strikethrough" => style.font.strike,
                "home.wrapText" => style.align.wrap,
                "home.alignLeft" => style.align.h == model::HAlign::Left,
                "home.alignCenter" => style.align.h == model::HAlign::Center,
                "home.alignRight" => style.align.h == model::HAlign::Right,
                "formulas.showFormulas" => sh.show_formulas,
                "view.gridlines" => sh.show_gridlines,
                "table.totalRow" => sh.table_at(self.cell()).is_some_and(|t| t.totals_row),
                "table.bandedRows" => sh.table_at(self.cell()).is_some_and(|t| t.banded_rows),
                "table.bandedColumns" => sh.table_at(self.cell()).is_some_and(|t| t.banded_cols),
                _ => false,
            };
            out.push(C::choice(id, name, on));
        }
    }
    fn status(&mut self) -> String {
        if !self.note.is_empty() {
            return self.note.clone();
        }
        if self.draft.is_some() {
            return "입력 중 · Enter로 적용 · Esc로 취소".into();
        }
        let sel = self.selection();
        if sel.is_single_cell() {
            return "입력하여 내용 바꾸기 · F2 편집 · 모서리 드래그로 채우기".into();
        }
        if let Some((old, status)) = &self.stats
            && old == &sel.ranges
        {
            return status.clone();
        }
        let count = sel
            .ranges
            .iter()
            .fold(0u64, |n, r| n.saturating_add(r.count()));
        // Keep pointer moves and cell navigation cheap on very large selections.
        // Reuse the result until either the selection or the sheet changes.
        if count > 100_000 || (self.drag.is_some() && count > 2_000) {
            return format!("{count}개 셀 선택");
        }
        let stats = display::stats(self.sheet(), &sel.ranges);
        let status = if let Some(avg) = stats.average {
            format!(
                "합계 {}   평균 {}   개수 {}",
                engine::core::number_to_text(stats.sum),
                engine::core::number_to_text(avg),
                stats.count
            )
        } else {
            format!("개수 {}", stats.count)
        };
        self.stats = Some((sel.ranges.clone(), status.clone()));
        status
    }

    pub(super) fn controls(&mut self) -> (Vec<C>, Vec<C>, String) {
        let status = self.status();
        let sheet = self.sheet();
        let cell = self.cell();
        let sel = self.selection();
        let style = self.book().styles.get(sheet.style_id(cell));
        let mut bar = vec![];
        for &(p, id, name) in GROUPS {
            bar.push(C::panel(id, name, self.panel == p))
        }
        bar.push(C::Separator);
        self.ordinary(
            &mut bar,
            &[
                "home.bold",
                "home.italic",
                "home.underline",
                "home.alignLeft",
                "home.alignCenter",
                "home.alignRight",
            ],
        );
        bar.extend([
            C::Separator,
            C::button("sum:SUM", "합계"),
            C::button("table", "표 만들기"),
            C::files("picture", "그림 넣기", false),
            C::button("filter", "필터 전환"),
            C::button("sort-up", "오름차순"),
            C::button("sort-down", "내림차순"),
            C::button("freeze", "틀 고정"),
            C::button("find", "찾기"),
            C::button("zoom-", "−"),
            C::button("zoom-reset", "100%"),
            C::button("zoom+", "+"),
        ]);
        let mut out = vec![];
        if self.encrypted {
            out.push(C::note(
                "새 사본에는 열기 암호가 적용되지 않습니다. 자동 복구도 꺼져 있습니다.",
            ));
        }
        if sheet.is_protected() {
            out.push(C::note("보호된 시트입니다."));
        }
        let raw = self
            .draft
            .as_ref()
            .map_or_else(|| self.raw(), |d| d.text.clone());
        out.extend([
            C::section("선택한 셀"),
            C::field("address", "주소", sel.a1()),
            C::field("cell", "값 / 수식", raw),
        ]);
        if let Some(rule) = self.validation() {
            use model::ValidationKind::*;
            let kind = match rule.kind {
                Whole => "정수",
                Decimal => "숫자",
                List => "목록",
                Date => "날짜",
                Time => "시간",
                TextLength => "문자 수",
                Custom => "수식",
                Any => "입력 안내",
            };
            let extra = rule
                .f2
                .as_ref()
                .map(|f| format!(" ~ {}", short(f)))
                .unwrap_or_default();
            out.push(C::note(format!(
                "유효성 검사 · {kind} · {}{extra}",
                short(&rule.f1)
            )));
            if rule.show_input && !rule.input_message.is_empty() {
                out.push(C::note(short(&rule.input_message)));
            }
            if rule.kind == List && rule.in_cell_dropdown {
                let source = self.validation_items(rule);
                for (i, item) in source.items.iter().take(12).enumerate() {
                    out.push(C::button(format!("validation-item:{i}"), short(item)));
                }
                if source.truncated || source.items.len() > 12 {
                    out.push(C::note(
                        "처음 12개만 표시합니다. 다른 값은 셀에 직접 입력하세요.",
                    ));
                }
            }
        }
        if let Some(comment) = sheet.comments.get(&cell) {
            out.push(C::section(format!("메모 · {}", short(&comment.author))));
            out.push(C::note(&comment.text));
            for (a, text) in comment.replies.iter().take(8) {
                out.push(C::note(format!("{} · {text}", short(a))))
            }
            out.push(C::field("reply", "답글", ""));
            self.ordinary(&mut out, &["review.resolveComment", "review.deleteComment"]);
        }
        match self.panel {
            Panel::Cells => {
                out.extend([
                    C::section("선택 영역"),
                    C::button("go", "주소로 이동"),
                    C::button("formula", "값 또는 수식 편집"),
                    C::button("clipboard.paste-values", "값만 붙여넣기"),
                ]);
                self.ordinary(
                    &mut out,
                    &[
                        "edit.selectAll",
                        "selection.currentRegion",
                        "selection.row",
                        "selection.column",
                        "edit.clearContents",
                        "edit.clearFormats",
                    ],
                );
                out.push(C::section("행과 열"));
                self.ordinary(&mut out, &["home.insertRows"]);
                out.push(C::button("row-after", "아래에 행 삽입"));
                self.ordinary(&mut out, &["home.insertColumns"]);
                out.push(C::button("column-after", "오른쪽에 열 삽입"));
                self.ordinary(
                    &mut out,
                    &[
                        "home.deleteRows",
                        "home.deleteColumns",
                        "home.autofitRowHeight",
                        "home.autofitColumnWidth",
                    ],
                );
                out.push(C::section("채우기"));
                self.ordinary(
                    &mut out,
                    &[
                        "edit.fillUp",
                        "edit.fillDown",
                        "edit.fillLeft",
                        "edit.fillRight",
                    ],
                );
            }
            Panel::Home => {
                let fill = style
                    .fill
                    .fg
                    .hex(&self.book().theme)
                    .unwrap_or_else(|| "none".into());
                out.extend([
                    C::section("글꼴"),
                    C::field("font", "글꼴", &style.font.name),
                    C::field("font-size", "크기", style.font.size),
                    C::field(
                        "font-color",
                        "글자색",
                        style
                            .font
                            .color
                            .hex(&self.book().theme)
                            .unwrap_or_else(|| "auto".into()),
                    ),
                    C::field("fill", "배경색", &fill),
                ]);
                for (color, label) in [
                    ("#FFF2CC", "연노랑"),
                    ("#DDEBF7", "하늘색"),
                    ("#E2F0D9", "연두색"),
                    ("none", "채우기 없음"),
                ] {
                    out.push(C::choice(format!("color:{color}"), label, fill == color));
                }
                self.ordinary(
                    &mut out,
                    &[
                        "home.strikethrough",
                        "home.wrapText",
                        "home.mergeCenter",
                        "home.unmergeCells",
                        "home.alignTop",
                        "home.alignMiddle",
                        "home.alignBottom",
                    ],
                );
                out.extend([
                    C::section("테두리"),
                    C::button("border:all", "모두"),
                    C::button("border:outside", "바깥쪽"),
                    C::button("border:inside", "안쪽"),
                    C::button("border:thickOutside", "굵은 바깥쪽"),
                    C::button("border:doubleBottom", "아래쪽 이중선"),
                    C::button("border:none", "없음"),
                    C::section("표시 형식"),
                    C::field("format", "형식", style.num_fmt.as_str()),
                    C::button("number:General", "일반"),
                    C::button("number:Number", "숫자"),
                    C::button("number:Currency", "통화"),
                    C::button("number:Short Date", "날짜"),
                ]);
                self.ordinary(
                    &mut out,
                    &[
                        "home.percent",
                        "home.comma",
                        "home.increaseDecimal",
                        "home.decreaseDecimal",
                        "edit.clearFormats",
                    ],
                );
                out.push(C::section("셀 스타일"));
                for (style, name) in [
                    ("Title", "제목"),
                    ("Heading 1", "머리글"),
                    ("Good", "좋음"),
                    ("Bad", "나쁨"),
                    ("Normal", "기본"),
                ] {
                    out.push(C::button(format!("style:{style}"), name))
                }
            }
            Panel::Data | Panel::Formulas => {
                if self.panel == Panel::Data {
                    out.extend([
                        C::section("정렬과 필터"),
                        C::choice("toggle-header", "제목 행 포함", self.headers),
                        C::field("sort-custom", "여러 열 정렬", ""),
                        C::note("열 다음에 + 또는 − 기호를 입력하세요. 예) A+, C-"),
                        C::section("유효성 검사"),
                        C::field("validation-list", "목록", ""),
                        C::note("쉼표로 구분하거나 =$D$1:$D$5처럼 범위를 입력하세요."),
                        C::field("validation-whole", "정수 범위", ""),
                        C::field("validation-decimal", "숫자 범위", ""),
                        C::field("validation-length", "글자 수 범위", ""),
                        C::note("범위는 최솟값, 최댓값 순서로 입력하세요. 예) 1, 10"),
                        C::field("validation-custom", "조건 수식", ""),
                        C::button("validation-clear", "검사 지우기"),
                        C::section("필터"),
                        C::field("filter-value", "필터 값", ""),
                        C::note("선택한 열의 값을 쉼표로 구분합니다."),
                        C::field("filter-min", "이상인 값", ""),
                        C::field("filter-max", "이하인 값", ""),
                        C::button("filter-above", "평균 초과"),
                        C::button("filter-below", "평균 미만"),
                    ]);
                    if sheet.autofilter.is_some() {
                        out.push(C::button("filter-clear-column", "현재 열 필터 지우기"));
                    }
                    self.ordinary(
                        &mut out,
                        &[
                            "data.clearFilter",
                            "data.reapply",
                            "selection.currentRegion",
                        ],
                    );
                    out.push(C::button("dedup", "중복 제거"));
                    if let Some(t) = sheet.table_at(cell) {
                        out.extend([
                            C::section("표"),
                            C::field("table-name", "표 이름", &t.name),
                            C::field("table-range", "범위", t.range.a1()),
                        ]);
                        self.ordinary(
                            &mut out,
                            &[
                                "table.totalRow",
                                "table.bandedRows",
                                "table.bandedColumns",
                                "table.convertToRange",
                            ],
                        );
                        for (style, name) in [
                            ("TableStyleLight9", "밝게"),
                            ("TableStyleMedium2", "파랑"),
                            ("TableStyleMedium4", "녹색"),
                            ("TableStyleDark1", "어둡게"),
                        ] {
                            out.push(C::choice(
                                format!("table-style:{style}"),
                                name,
                                t.style == style,
                            ))
                        }
                    }
                    out.extend([
                        C::section("조건부 서식"),
                        C::button("cond-bar", "데이터 막대"),
                        C::button("cond-dups", "중복 강조"),
                        C::button("cond-scale", "3색 눈금"),
                        C::button("cond-above", "평균 이상 강조"),
                        C::field("cond-greater", "기준 초과 강조", ""),
                        C::field("cond-text", "문자 포함 강조", ""),
                    ]);
                    self.ordinary(&mut out, &["home.clearRules"]);
                } else {
                    out.push(C::section("계산과 채우기"));
                    out.push(C::button("formula", "수식 입력"));
                    for (kind, label) in [
                        ("AVERAGE", "평균"),
                        ("COUNT", "개수"),
                        ("MIN", "최솟값"),
                        ("MAX", "최댓값"),
                    ] {
                        out.push(C::button(format!("sum:{kind}"), label))
                    }
                    self.ordinary(
                        &mut out,
                        &[
                            "formulas.calculateNow",
                            "formulas.showFormulas",
                            "edit.fillDown",
                            "edit.fillRight",
                            "edit.fillUp",
                            "edit.fillLeft",
                        ],
                    );
                }
                out.push(C::section(format!("이름 정의 · {}", self.range().a1())));
                out.push(C::field("define-name", "새 이름", ""));
                const PAGE_SIZE: usize = 8;
                out.push(C::field("name-filter", "이름 검색", &self.name_filter));
                let filter = self.name_filter.to_lowercase();
                let names: Vec<_> = self
                    .book()
                    .names
                    .iter()
                    .filter(|n| !n.hidden && n.scope.is_none())
                    .filter(|n| filter.is_empty() || n.name.to_lowercase().contains(&filter))
                    .collect();
                let pages = names.len().div_ceil(PAGE_SIZE);
                let page = self.name_page.min(pages.saturating_sub(1));
                if pages == 0 {
                    out.push(C::note("표시할 통합 문서 이름이 없습니다."));
                } else {
                    out.push(C::section(format!(
                        "통합 문서 이름 {}개 · {} / {}",
                        names.len(),
                        page + 1,
                        pages
                    )));
                }
                if page > 0 {
                    out.push(C::button(format!("name-page:{}", page - 1), "이전 페이지"));
                }
                if page + 1 < pages {
                    out.push(C::button(format!("name-page:{}", page + 1), "다음 페이지"));
                }
                for n in names.into_iter().skip(page * PAGE_SIZE).take(PAGE_SIZE) {
                    out.push(C::button(
                        format!("goto-name:{}", n.name),
                        format!("이동 · {}", short(&n.name)),
                    ));
                    out.push(C::field(
                        format!("rename-name:{}", n.name),
                        "이름 변경",
                        &n.name,
                    ));
                    out.push(C::field(
                        format!("refers:{}", n.name),
                        "참조 대상",
                        format!("={}", self.name_reference(&n.formula)),
                    ));
                    out.push(C::button(
                        format!("delete-name:{}", n.name),
                        format!("삭제 · {}", short(&n.name)),
                    ));
                }
            }
            Panel::Chart => {
                if let Some(o) = self.object
                    && let Some(kind) = model::ObjKind::parse(o.kind)
                    && let Some(a) = sheet.object_anchor(model::ObjRef::new(kind, o.id))
                {
                    out.extend([
                        C::section("개체 위치와 크기"),
                        C::field("object-at", "기준 셀", a.cell.a1()),
                        C::field("object-width", "너비 (px)", a.width),
                        C::field("object-height", "높이 (px)", a.height),
                    ]);
                    if o.kind == "shape"
                        && let Some(s) = sheet.shapes.iter().find(|s| s.id == o.id)
                        && matches!(
                            s.kind,
                            model::ShapeKind::TextBox | model::ShapeKind::WordArt
                        )
                    {
                        out.push(C::field("object-text", "개체 텍스트", &s.text));
                    }
                }
                out.push(C::section("도형 넣기"));
                for &(kind, label) in SHAPES {
                    out.push(C::button(format!("shape:{kind}"), label));
                }
                if let Some(c) = self.active_chart() {
                    out.extend([
                        C::section("선택한 차트"),
                        C::field("chart-title", "제목", c.title.as_deref().unwrap_or("")),
                        C::field("chart-style", "스타일 (1–48)", c.style.to_string()),
                        C::field("chart-x", "가로축 제목", c.x_title.as_deref().unwrap_or("")),
                        C::field("chart-y", "세로축 제목", c.y_title.as_deref().unwrap_or("")),
                        C::choice("chart-grid", "눈금선", c.gridlines),
                        C::button("chart-switch", "행/열 전환"),
                        C::choice("chart-labels", "데이터 레이블", c.data_labels),
                    ]);
                    if c.pivot.is_none() {
                        out.push(C::field(
                            "chart-range",
                            "원본 범위",
                            c.source.as_deref().unwrap_or_default(),
                        ));
                        out.push(C::field(
                            "chart-categories",
                            "모든 계열의 항목 범위",
                            c.series
                                .first()
                                .and_then(|s| s.categories.as_deref())
                                .unwrap_or_default(),
                        ));
                    }
                    if c.supports_data_table() {
                        out.push(C::choice(
                            "chart-data-table",
                            "차트 아래 데이터 표",
                            c.data_table.is_some(),
                        ));
                        if let Some(table) = &c.data_table {
                            out.push(C::choice(
                                "chart-table-keys",
                                "표에 범례 표지 표시",
                                table.show_keys,
                            ));
                        }
                    }
                    out.push(C::section("범례 위치"));
                    for (id, label, pos) in [
                        ("none", "없음", model::LegendPos::None),
                        ("top", "위", model::LegendPos::Top),
                        ("bottom", "아래", model::LegendPos::Bottom),
                        ("left", "왼쪽", model::LegendPos::Left),
                        ("right", "오른쪽", model::LegendPos::Right),
                    ] {
                        out.push(C::choice(
                            format!("chart-legend:{id}"),
                            label,
                            c.legend == pos,
                        ));
                    }
                    out.push(C::button("chart-new", "새 차트 만들기"));
                } else {
                    out.extend([
                        C::section(format!("차트 · {}", self.selection_for_data().a1())),
                        C::field("chart-title", "제목", &self.chart_title),
                    ]);
                }
                if self.object.is_some() {
                    out.push(C::button("object-delete", "개체 삭제"))
                }
                for &(kind, name) in CHARTS {
                    out.push(C::button(format!("chart:{kind}"), name));
                }
                for c in sheet.charts.iter().take(80) {
                    out.push(C::choice(
                        format!("object:{}", c.id),
                        short(c.title.as_deref().unwrap_or("차트")),
                        self.active_chart().is_some_and(|a| a.id == c.id),
                    ));
                }
                out.push(C::note(
                    "차트를 드래그하여 이동하거나 오른쪽 아래 모서리로 크기를 바꿉니다.",
                ));
            }
            Panel::Pivot => {
                let (row, val) = self.pivot_fields();
                out.extend([
                    C::section(format!("피벗 · {}", self.selection_for_data().a1())),
                    C::note("원본 표의 열 이름을 입력하세요."),
                    C::field("pivot-rows", "행", row),
                    C::field("pivot-columns", "열", &self.pivot.column),
                    C::field("pivot-values", "값", val),
                ]);
                for (kind, name) in [
                    ("sum", "합계"),
                    ("average", "평균"),
                    ("count", "개수"),
                    ("min", "최솟값"),
                    ("max", "최댓값"),
                ] {
                    out.push(C::choice(
                        format!("agg:{kind}"),
                        name,
                        kind == self.pivot.function(),
                    ))
                }
                out.push(C::button("pivot", "새 시트에 피벗 만들기"));
                for p in sheet.pivots.iter().take(80) {
                    out.extend([
                        C::section(short(&p.name)),
                        C::note(short(&p.source)),
                        C::button(format!("refresh:{}", p.id), "피벗 새로 고침"),
                        C::button(format!("pivot-chart:{}", p.id), "연결된 피벗 차트 만들기"),
                    ]);
                }
            }
            Panel::Sheet => {
                out.extend([
                    C::section("시트 구성"),
                    C::field("sheet-name", "이름", &sheet.name),
                    C::button("add-sheet", "시트 추가"),
                    C::button("copy-sheet", "시트 복제"),
                    C::button("move-sheet-left", "앞으로 이동"),
                    C::button("move-sheet-right", "뒤로 이동"),
                ]);
                self.ordinary(
                    &mut out,
                    &["home.deleteSheet", "sheet.previous", "sheet.next"],
                );
                out.extend([
                    C::section("행과 열"),
                    C::field(
                        "row-height",
                        "행 높이",
                        format!("{:.1}", sheet.row_height(cell.row)),
                    ),
                    C::field(
                        "col-width",
                        "열 너비",
                        format!("{:.1}", sheet.col_width(cell.col)),
                    ),
                ]);
                self.ordinary(
                    &mut out,
                    &[
                        "home.insertRows",
                        "home.insertColumns",
                        "home.deleteRows",
                        "home.deleteColumns",
                        "home.autofitRowHeight",
                        "home.autofitColumnWidth",
                        "home.hideRows",
                        "home.hideColumns",
                        "home.unhideRows",
                        "home.unhideColumns",
                    ],
                );
                out.extend([
                    C::section("보기"),
                    C::field("zoom", "배율 (%)", format!("{:.0}", self.zoom * 100.)),
                    C::button("freeze", "선택 지점 고정"),
                ]);
                self.ordinary(
                    &mut out,
                    &[
                        "view.freezeTopRow",
                        "view.freezeFirstColumn",
                        "view.unfreezePanes",
                        "view.gridlines",
                    ],
                );
            }
            Panel::Find => {
                out.extend([
                    C::section("통합 문서 검색"),
                    C::field("query", "찾을 내용", &self.query),
                    C::button("next-match", "다음 찾기"),
                    C::field("replacement", "바꿀 내용", &self.replace),
                    C::button("replace-all", "이 시트에서 모두 바꾸기"),
                    C::section("메모"),
                ]);
                if !sheet.comments.contains_key(&cell) {
                    out.push(C::field("comment", "새 메모", ""));
                }
                self.ordinary(&mut out, &["review.previousComment", "review.nextComment"]);
            }
            Panel::Print => {
                let p = &sheet.print;
                let landscape = p.orientation == model::Orientation::Landscape;
                out.extend([
                    C::section("현재 시트 인쇄"),
                    C::choice("print-portrait", "세로", !landscape),
                    C::choice("print-landscape", "가로", landscape),
                    C::field("paper", "용지 (A4, A3, Letter 등)", &p.paper),
                    C::choice("print-grid", "눈금선 인쇄", p.gridlines),
                    C::choice("print-headings", "행·열 머리글 인쇄", p.headings),
                    C::section("인쇄 범위"),
                    C::button("print-selection", "선택 영역을 인쇄 범위로"),
                    C::field(
                        "printArea",
                        "범위",
                        p.print_area.map(|r| r.a1()).unwrap_or_default(),
                    ),
                    C::field(
                        "titleRows",
                        "반복 행 (1:2)",
                        p.title_rows
                            .map(|(a, b)| format!("{}:{}", a + 1, b + 1))
                            .unwrap_or_default(),
                    ),
                    C::field(
                        "titleCols",
                        "반복 열 (A:B)",
                        p.title_cols
                            .map(|(a, b)| format!("{}:{}", col_to_letters(a), col_to_letters(b)))
                            .unwrap_or_default(),
                    ),
                    C::note("범위나 반복 행·열을 비우면 해제됩니다."),
                    C::section("배율"),
                    C::choice(
                        "print-normal",
                        "원래 크기",
                        p.fit_to.is_none() && p.scale == 100,
                    ),
                    C::choice("print-width", "너비를 한 쪽에", p.fit_to == Some((1, 0))),
                    C::choice("print-fit", "한 쪽에 맞춤", p.fit_to == Some((1, 1))),
                    C::field(
                        "print-scale",
                        "직접 지정 (%)",
                        if p.fit_to.is_none() {
                            p.scale.to_string()
                        } else {
                            String::new()
                        },
                    ),
                    C::export("sheet-pdf", "현재 시트 PDF", "pdf"),
                    C::export("pdf", "통합 문서 PDF", "pdf"),
                ]);
            }
            Panel::File => {
                for s in self
                    .warnings
                    .iter()
                    .filter(|s| s.as_str() != io::DECRYPTED_NOTICE)
                    .take(10)
                {
                    out.push(C::note(s));
                }
                out.extend([
                    C::section("데이터 가져오기"),
                    C::files("import", "CSV · TSV · JSON", false),
                    C::section("내보내기"),
                    C::export("pdf", "전체 통합 문서 PDF", "pdf"),
                    C::export("sheet-pdf", "현재 시트 PDF", "pdf"),
                    C::export("area-pdf", "선택 영역 PDF", "pdf"),
                    C::export("csv", "현재 시트 CSV", "csv"),
                    C::export("tsv", "현재 시트 TSV", "tsv"),
                    C::export("json", "통합 문서 JSON", "json"),
                    C::export("html", "현재 시트 HTML", "html"),
                ]);
                if self.book().vba_project.is_some() {
                    out.push(C::export("xlsm", "VBA 포함 XLSM", "xlsm"))
                }
                out.push(C::note(
                    "매크로와 외부 데이터 연결은 자동 실행하지 않습니다.",
                ));
            }
        }
        (
            bar,
            out,
            format!(
                "{}   ·   {}   ·   {:.0}%   ·   {status}",
                short(&sheet.name),
                sel.a1(),
                self.zoom * 100.
            ),
        )
    }
}
