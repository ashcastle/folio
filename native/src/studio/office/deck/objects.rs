//! The selection owns the chart or table. All edits use DeckCraft commands
//! so presentation undo and OOXML output see the same object as the canvas.
use super::*;
use Control as C;
use deckcraft_model::{
    Shape, ShapeKind,
    chart::{Chart, ChartType},
};

const TYPES: &[(&str, &str, ChartType)] = &[
    ("column", "세로 막대", ChartType::Column),
    ("bar", "가로 막대", ChartType::Bar),
    ("line", "꺾은선", ChartType::Line),
    ("pie", "원형", ChartType::Pie),
    ("area", "영역", ChartType::Area),
    ("stackedColumn", "누적 세로 막대", ChartType::StackedColumn),
    (
        "percentColumn",
        "100% 누적 세로 막대",
        ChartType::PercentColumn,
    ),
    ("stackedBar", "누적 가로 막대", ChartType::StackedBar),
    ("lineMarkers", "표식이 있는 꺾은선", ChartType::LineMarkers),
    ("doughnut", "도넛", ChartType::Doughnut),
    ("scatter", "분산형", ChartType::Scatter),
    ("radar", "방사형", ChartType::Radar),
];

impl Deck {
    pub(super) fn object_controls(
        &self,
        st: &DocState,
        shape: &Shape,
        bar: &mut Vec<C>,
        out: &mut Vec<C>,
    ) {
        match &shape.kind {
            ShapeKind::Chart(c) => {
                bar.push(C::panel("chart.edit", "차트 편집", false));
                out.extend([
                    C::section("차트"),
                    C::field(
                        "chart.title",
                        "제목",
                        c.title.as_deref().unwrap_or_default(),
                    ),
                ]);
                for &(id, label, kind) in TYPES {
                    out.push(C::choice(format!("chart.type:{id}"), label, c.kind == kind));
                }
                if !matches!(c.kind, ChartType::Pie | ChartType::Doughnut) {
                    out.push(C::choice("chart.grid", "눈금선", c.gridlines));
                }
                out.extend([
                    C::choice("chart.labels", "값 표시", c.data_labels),
                    C::choice("chart.legend", "범례", c.legend.is_some()),
                    C::field(
                        "chart.categories",
                        "항목 (| 구분)",
                        c.categories.join(" | "),
                    ),
                ]);
                let i = self.series.min(c.series.len().saturating_sub(1));
                if let Some(series) = c.series.get(i) {
                    out.push(C::section(format!(
                        "데이터 계열 {} / {}",
                        i + 1,
                        c.series.len()
                    )));
                    if c.series.len() > 1 {
                        out.extend([
                            C::button("chart.prev", "이전 계열"),
                            C::button("chart.next", "다음 계열"),
                        ]);
                    }
                    let values = series
                        .values
                        .iter()
                        .map(|v| v.map(|x| x.to_string()).unwrap_or_default())
                        .collect::<Vec<_>>()
                        .join(", ");
                    out.extend([
                        C::field("chart.name", "계열 이름", &series.name),
                        C::field("chart.values", "값 (쉼표 구분)", values),
                    ]);
                }
                out.push(C::button("chart.add", "계열 추가"));
                if c.series.len() > 1 {
                    out.push(C::button("chart.remove", "현재 계열 삭제"));
                }
            }
            ShapeKind::Table(t) => {
                bar.extend([
                    C::button("table.insertRowBelow", "행 추가"),
                    C::button("table.insertColumnRight", "열 추가"),
                ]);
                let cells = st.selection.cells.filter(|s| s.0 == shape.id);
                let cell = st
                    .selection
                    .text
                    .as_ref()
                    .filter(|t| t.shape == shape.id)
                    .and_then(|t| t.cell)
                    .or_else(|| cells.map(|s| s.1))
                    .unwrap_or_default();
                out.extend([
                    C::section(format!("표 · {}행 {}열 기준", cell.0 + 1, cell.1 + 1)),
                    C::button("table.insertRowAbove", "위에 행 추가"),
                    C::button("table.insertRowBelow", "아래 행 추가"),
                    C::button("table.insertColumnLeft", "왼쪽에 열 추가"),
                    C::button("table.insertColumnRight", "오른쪽 열 추가"),
                    C::button("table.distributeRows", "행 높이 균등하게"),
                    C::button("table.distributeColumns", "열 너비 균등하게"),
                ]);
                if t.n_rows() > 1 {
                    out.push(C::button("table.deleteRow", "행 삭제"));
                }
                if t.n_cols() > 1 {
                    out.push(C::button("table.deleteColumn", "열 삭제"));
                }
                if cells.is_some_and(|(_, a, b)| a != b) {
                    out.push(C::button("table.merge", "셀 병합"));
                }
                if t.cell(cell.0, cell.1)
                    .is_some_and(|c| c.row_span > 1 || c.grid_span > 1)
                {
                    out.push(C::button("table.split", "셀 병합 해제"));
                }
            }
            _ => {}
        }
    }

    fn selected_chart(&self) -> Result<&Chart> {
        let st = self.session.doc()?;
        if let [id] = st.selection.shapes.as_slice()
            && let Some(ShapeKind::Chart(c)) = st.shape(*id).map(|s| &s.kind)
        {
            return Ok(c);
        }
        bail!("차트를 하나 선택하세요.")
    }
    pub(super) fn chart_action(&mut self, id: &str) -> Result<()> {
        let chart = self.selected_chart()?;
        let n = chart.series.len();
        let (command, args) = match id {
            "chart.edit" => {
                self.focus = Some("chart.title".into());
                return Ok(());
            }
            "chart.prev" | "chart.next" if n > 0 => {
                self.series =
                    (self.series.min(n - 1) + if id == "chart.next" { 1 } else { n - 1 }) % n;
                return Ok(());
            }
            "chart.add" | "chart.remove" => return self.update_series(id, String::new()),
            "chart.labels" => ("chart.options", json!({"dataLabels":!chart.data_labels})),
            "chart.grid" => ("chart.options", json!({"gridlines":!chart.gridlines})),
            "chart.legend" => (
                "chart.options",
                json!({"legend":chart.legend.is_none().then_some("b")}),
            ),
            _ => {
                let kind = id
                    .strip_prefix("chart.type:")
                    .context("차트 유형을 확인하세요.")?;
                ensure!(
                    TYPES.iter().any(|t| t.0 == kind),
                    "지원하지 않는 차트 유형입니다."
                );
                ("chart.type", json!({"type":kind}))
            }
        };
        self.run(command, args)?;
        Ok(())
    }
    pub(super) fn chart_field(&mut self, id: &str, value: String) -> Result<()> {
        self.selected_chart()?;
        match id {
            "chart.title" => {
                self.run(
                    "chart.options",
                    json!({"title":(!value.is_empty()).then_some(value)}),
                )?;
            }
            "chart.categories" => {
                let cats: Vec<_> = value.split('|').map(str::trim).collect();
                self.run("chart.data", json!({"categories":cats}))?;
            }
            "chart.name" | "chart.values" => return self.update_series(id, value),
            _ => bail!("차트 항목을 확인하세요."),
        }
        Ok(())
    }
    fn update_series(&mut self, id: &str, value: String) -> Result<()> {
        let c = self.selected_chart()?;
        let mut series = c
            .series
            .iter()
            .map(|s| json!({"name":s.name,"values":s.values}))
            .collect::<Vec<_>>();
        let mut index = self.series.min(series.len().saturating_sub(1));
        ensure!(
            !series.is_empty() || id == "chart.add",
            "계열을 추가하세요."
        );
        match id {
            "chart.add" => {
                index = series.len();
                series.push(
                    json!({"name":format!("계열 {}",index+1),"values":vec![0;c.categories.len()]}),
                );
            }
            "chart.remove" => {
                ensure!(series.len() > 1, "마지막 계열은 삭제할 수 없습니다.");
                series.remove(index);
                index = index.min(series.len() - 1);
            }
            "chart.name" => series[index]["name"] = json!(value),
            _ => {
                let mut values = vec![];
                for item in value.split([',', '\t']).map(str::trim) {
                    if item.is_empty() {
                        values.push(None);
                    } else {
                        let x = item
                            .parse::<f64>()
                            .context("쉼표로 구분된 숫자를 입력하세요.")?;
                        ensure!(x.is_finite(), "유한한 숫자를 입력하세요.");
                        values.push(Some(x));
                    }
                }
                series[index]["values"] = json!(values);
            }
        }
        self.run("chart.data", json!({"series":series}))?;
        self.series = index;
        Ok(())
    }
}
