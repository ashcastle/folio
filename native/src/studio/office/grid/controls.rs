use super::*;
use Control as C;

#[derive(Default, PartialEq, Eq, Clone, Copy)]
pub(super) enum Panel {
    #[default]
    Home,
    Data,
    Chart,
    Pivot,
    Sheet,
    Find,
    File,
}
const GROUPS: &[(Panel, &str, &str)] = &[
    (Panel::Home, "home", "서식"),
    (Panel::Data, "data", "데이터"),
    (Panel::Chart, "charts", "차트"),
    (Panel::Pivot, "pivots", "피벗"),
    (Panel::Sheet, "sheet", "시트"),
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
    ("home.insertRows", "행 삽입"),
    ("home.insertColumns", "열 삽입"),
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
            bar.push(C::choice(id, name, self.panel == p))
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
            C::button("sort-up", "오름차순"),
            C::button("sort-down", "내림차순"),
            C::button("find", "찾기"),
            C::button("zoom-", "−"),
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
            Panel::Home => {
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
                    C::field(
                        "fill",
                        "배경색",
                        style
                            .fill
                            .fg
                            .hex(&self.book().theme)
                            .unwrap_or_else(|| "none".into()),
                    ),
                ]);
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
            Panel::Data => {
                out.extend([
                    C::section("정렬과 필터"),
                    C::choice("toggle-header", "제목 행 포함", self.headers),
                    C::button("filter", "필터 전환"),
                    C::field("filter-value", "필터 값", ""),
                    C::note("선택한 열의 값을 쉼표로 구분합니다."),
                ]);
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
                out.push(C::section("계산과 채우기"));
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
                    ],
                );
                out.extend([
                    C::section("조건부 서식"),
                    C::button("cond-bar", "데이터 막대"),
                    C::button("cond-dups", "중복 강조"),
                ]);
                self.ordinary(&mut out, &["home.clearRules"]);
            }
            Panel::Chart => {
                if let Some(c) = self.active_chart() {
                    out.extend([
                        C::section("선택한 차트"),
                        C::field("chart-title", "제목", c.title.as_deref().unwrap_or("")),
                        C::choice("chart-labels", "데이터 레이블", c.data_labels),
                        C::button("chart-new", "새 차트 만들기"),
                    ]);
                } else {
                    out.extend([
                        C::section(format!("차트 · {}", self.selection_for_data().a1())),
                        C::field("chart-title", "제목", &self.chart_title),
                    ]);
                }
                if self.object.is_some() {
                    out.push(C::button("object-delete", "개체 삭제"))
                }
                for (kind, name) in [
                    ("column", "세로 막대"),
                    ("bar", "가로 막대"),
                    ("line", "꺾은선"),
                    ("pie", "원형"),
                    ("doughnut", "도넛"),
                    ("area", "영역"),
                    ("scatter", "분산형"),
                ] {
                    out.push(C::button(format!("chart:{kind}"), name));
                }
                out.push(C::files("picture", "이미지 추가", false));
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
