use super::*;
use unicode_segmentation::UnicodeSegmentation;

fn clipboard_text(c: &engine::Clipboard) -> &str {
    // GridCraft emits a final TSV record separator. A single cell copied
    // into another editor should not create an extra paragraph.
    if c.range.is_single() {
        c.text
            .strip_suffix("\r\n")
            .or_else(|| c.text.strip_suffix('\n'))
            .unwrap_or(&c.text)
    } else {
        &c.text
    }
}

pub(super) struct Draft {
    pub original: String,
    pub text: String,
    pub cursor: usize,
}

impl Draft {
    pub fn changed(&self) -> bool {
        self.original != self.text
    }
    /// In a formula, picking a range after an operator or opening bracket
    /// inserts a reference. Clicking after a complete expression commits it.
    pub fn expects_reference(&self) -> bool {
        let prefix = self.text[..self.cursor].trim_end();
        prefix.starts_with('=')
            && prefix.matches('"').count().is_multiple_of(2)
            && prefix.ends_with([
                '=', '(', '+', '-', '*', '/', '^', '&', ',', ';', ':', '<', '>',
            ])
    }
    fn previous(&self) -> usize {
        self.text[..self.cursor]
            .grapheme_indices(true)
            .next_back()
            .map_or(0, |(i, _)| i)
    }
    fn next(&self) -> usize {
        self.cursor
            + self.text[self.cursor..]
                .graphemes(true)
                .next()
                .map_or(0, str::len)
    }
    pub fn key(&mut self, key: &str) -> bool {
        match key {
            "left" => self.cursor = self.previous(),
            "right" => self.cursor = self.next(),
            "home" => self.cursor = 0,
            "end" => self.cursor = self.text.len(),
            "backspace" => {
                let i = self.previous();
                self.text.replace_range(i..self.cursor, "");
                self.cursor = i;
            }
            "delete" => {
                let i = self.next();
                self.text.replace_range(self.cursor..i, "");
            }
            _ => return false,
        }
        true
    }
}

impl Grid {
    pub(super) fn edit_cell(&mut self, replace: bool) -> Result<()> {
        if let Some(warning) = self
            .session
            .locked_cell_message(self.doc().sheet_index(), self.cell())
        {
            bail!("{warning}")
        }
        let original = self.raw();
        let text = if replace {
            String::new()
        } else {
            original.clone()
        };
        self.draft = Some(Draft {
            cursor: text.len(),
            text,
            original,
        });
        self.reveal = true;
        self.object = None;
        Ok(())
    }
    pub(super) fn type_text(&mut self, text: &str) -> Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        let count = self.draft.as_ref().map_or(0, |d| d.text.chars().count());
        ensure!(
            count + text.chars().count() <= MAX_CELL_CHARS as usize,
            "한 셀에는 32,767자까지 입력할 수 있습니다."
        );
        if self.draft.is_none() {
            self.edit_cell(true)?
        }
        let d = self.draft.as_mut().context("셀을 선택하세요.")?;
        d.text.insert_str(d.cursor, text);
        d.cursor += text.len();
        self.input_serial += 1;
        self.reveal = true;
        Ok(())
    }
    pub(super) fn reference(&mut self, start: usize, range: RangeRef) -> Result<()> {
        let d = self.draft.as_mut().context("수식 입력을 시작하세요.")?;
        ensure!(
            start <= d.cursor && d.text.is_char_boundary(start),
            "수식 입력 위치를 확인하세요."
        );
        let reference = range.a1();
        ensure!(
            d.text[..start].chars().count() + reference.len() + d.text[d.cursor..].chars().count()
                <= MAX_CELL_CHARS as usize,
            "한 셀에는 32,767자까지 입력할 수 있습니다."
        );
        if d.text[start..d.cursor] != reference {
            d.text.replace_range(start..d.cursor, &reference);
            d.cursor = start + reference.len();
            self.input_serial += 1;
        }
        Ok(())
    }
    pub(super) fn commit(&mut self) -> Result<()> {
        if let Some(d) = self.draft.as_ref().filter(|d| d.changed()) {
            let text = d.text.clone();
            self.set_cell(&text)?;
        }
        self.draft = None;
        Ok(())
    }
    pub(super) fn set_cell(&mut self, text: &str) -> Result<()> {
        ensure!(
            text.chars().count() <= MAX_CELL_CHARS as usize,
            "한 셀에는 32,767자까지 입력할 수 있습니다."
        );
        if self.validation().is_some() {
            let _sandbox = io::ScriptSandbox::enter();
            if let Some((rule, reason)) = engine::cmd::data::check_validation(
                self.book(),
                self.doc().sheet_index(),
                self.cell(),
                text,
            ) {
                if rule.error_style == model::ErrorStyle::Stop {
                    bail!("유효성 검사 · {reason}");
                }
                self.note = reason;
            }
        }
        self.run("cell.set", json!({"input":text,"cell":self.cell().a1()}))?;
        Ok(())
    }
    pub(super) fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        self.commit()?;
        let out = self.run(if cut { "edit.cut" } else { "edit.copy" }, json!({}))?;
        Ok(self
            .session
            .clipboard
            .as_ref()
            .map(clipboard_text)
            .or_else(|| out["text"].as_str())
            .map(str::to_string))
    }
    pub(super) fn paste(&mut self, text: &str) -> Result<()> {
        ensure!(text.len() <= 24 << 20, "붙여넣을 데이터가 너무 큽니다.");
        if self.draft.is_some() {
            return self.type_text(text);
        }
        // An in-document paste keeps relative formulas and formats. A stale
        // internal copy cannot override newer text on the system clipboard.
        let local = self
            .session
            .clipboard
            .as_ref()
            .is_some_and(|c| clipboard_text(c) == text && c.doc_uid == self.doc().uid);
        if local {
            self.run("edit.paste", json!({}))?;
        } else {
            self.session.clipboard = None;
            self.run("edit.paste", json!({"text":text}))?;
        }
        self.reveal = true;
        Ok(())
    }
    pub(super) fn selection_for_data(&self) -> RangeRef {
        if !self.range().is_single() {
            return self.range();
        }
        self.sheet().table_at(self.cell()).map_or_else(
            || engine::selection::current_region(self.sheet(), self.cell()),
            |t| t.range,
        )
    }
    pub(super) fn select_inserted(&mut self, kind: &'static str, reply: &Value) {
        if let Some(id) = reply[kind].as_u64().and_then(|n| u32::try_from(n).ok()) {
            self.object = Some(Object { kind, id });
            self.panel = Panel::Chart;
        }
    }
    fn chart(&mut self, kind: &str) -> Result<()> {
        ensure!(
            controls::CHARTS.iter().any(|x| x.0 == kind),
            "차트 종류를 확인하세요."
        );
        let (kind, subtype) = kind.split_once('.').unwrap_or((kind, ""));
        if let Some(Object { kind: "chart", id }) = self.object {
            self.run(
                "chart.set",
                json!({"chart":id,"type":kind,"subtype":subtype}),
            )?;
            return Ok(());
        }
        let r = self.selection_for_data();
        ensure!(r.count() > 1, "차트 원본 범위를 선택하세요.");
        let x = r.end.col.saturating_add(1).min(MAX_COLS - 1);
        let place = CellRef::new(r.start.row, x);
        let title = if self.chart_title.is_empty() {
            self.sheet().name.clone()
        } else {
            self.chart_title.clone()
        };
        let out=self.run("insert.chart",json!({"range":r.a1(),"type":kind,"subtype":subtype,"title":title,"at":place.a1(),"width":320,"height":208}))?;
        self.select_inserted("chart", &out);
        self.reveal_cell(place);
        Ok(())
    }
    pub(super) fn pivot_fields(&self) -> (String, String) {
        let r = self.selection_for_data();
        let header =
            |col| display::cell_text(self.book(), self.sheet(), CellRef::new(r.start.row, col));
        let row = if self.pivot.row.is_empty() {
            header(r.start.col)
        } else {
            self.pivot.row.clone()
        };
        let value = if self.pivot.value.is_empty() {
            header(r.end.col)
        } else {
            self.pivot.value.clone()
        };
        (row, value)
    }
    fn create_pivot(&mut self) -> Result<()> {
        let r = self.selection_for_data();
        ensure!(
            r.width() >= 2 && r.height() >= 2,
            "제목 행과 두 열 이상을 선택하세요."
        );
        let (row, field) = self.pivot_fields();
        ensure!(
            !row.is_empty() && !field.is_empty(),
            "피벗 행과 값 필드를 지정하세요."
        );
        let cols = if self.pivot.column.is_empty() {
            vec![]
        } else {
            vec![self.pivot.column.clone()]
        };
        let source = format!(
            "{}!{}",
            engine::core::quote_sheet(&self.sheet().name),
            r.a1()
        );
        self.run(
            "insert.pivotTable",
            json!({"source":source,"destination":"new","rows":[row],"columns":cols,
            "values":[{"field":field,"func":self.pivot.function()}]}),
        )?;
        self.panel = Panel::Pivot;
        Ok(())
    }
    fn select_sheet(&mut self, index: usize) -> Result<()> {
        ensure!(index < self.book().sheets.len(), "시트를 찾을 수 없습니다.");
        self.run("sheet.activate", json!({"sheet":index}))?;
        self.object = None;
        self.reveal = true;
        Ok(())
    }
    fn workbook_name(&self, name: &str) -> Result<&model::workbook::DefinedName> {
        self.book()
            .names
            .iter()
            .find(|n| n.scope.is_none() && !n.hidden && n.name == name)
            .context("이름이 없습니다.")
    }
    pub(super) fn action(&mut self, id: &str) -> Result<()> {
        if let Some(panel) = Panel::parse(id) {
            self.panel = panel;
            return Ok(());
        }
        if let Some((cmd, arg)) = id.split_once(':') {
            match cmd {
                "validation-item" => {
                    let rule = self.validation().context("유효성 목록이 없습니다.")?;
                    ensure!(
                        rule.kind == model::ValidationKind::List && rule.in_cell_dropdown,
                        "목록을 선택하세요."
                    );
                    let source = self.validation_items(rule);
                    let choice = source
                        .items
                        .get(arg.parse::<usize>()?)
                        .context("목록을 다시 확인하세요.")?;
                    let input = self.literal_entry(self.cell(), choice);
                    self.run("cell.set", json!({"cell":self.cell().a1(),"input":input}))?;
                }
                "name-page" => self.name_page = arg.parse()?,
                "delete-name" => {
                    self.workbook_name(arg)?;
                    self.run(
                        "formulas.deleteName",
                        json!({"name":arg,"scope":"Workbook"}),
                    )?;
                }
                "chart-legend" if matches!(arg, "none" | "top" | "bottom" | "left" | "right") => {
                    let c = self.active_chart().context("차트를 선택하세요.")?;
                    self.run("chart.set", json!({"chart":c.id,"legend":arg}))?;
                }
                "goto-name" => self.value("address", arg)?,
                "tab" => self.select_sheet(arg.parse()?)?,
                "chart" => self.chart(arg)?,
                "shape" if controls::SHAPES.iter().any(|s| s.0 == arg) => {
                    ensure!(!self.sheet().is_protected(), "보호된 시트입니다.");
                    let params = if arg == "textBox" {
                        json!({"kind":arg,"text":"텍스트","height":40})
                    } else {
                        json!({"kind":arg,"height":80})
                    };
                    let reply = self.run("insert.shape", params)?;
                    self.select_inserted("shape", &reply);
                    if arg == "textBox" {
                        self.focus = Some("object-text".into());
                    }
                }
                "object" => {
                    let id = arg.parse::<u32>()?;
                    ensure!(
                        self.sheet().charts.iter().any(|c| c.id == id),
                        "차트를 찾을 수 없습니다."
                    );
                    self.object = Some(Object { id, kind: "chart" });
                    self.reveal_object();
                }
                "refresh" => {
                    self.run("pivot.refresh", json!({"pivot":arg.parse::<u32>()?}))?;
                }
                "pivot-chart" => {
                    let pivot = arg.parse::<u32>()?;
                    let title = self
                        .sheet()
                        .pivots
                        .iter()
                        .find(|p| p.id == pivot)
                        .context("피벗을 선택하세요.")?
                        .name
                        .clone();
                    let out =
                        self.run("insert.pivotChart", json!({"pivot":pivot,"title":title}))?;
                    self.select_inserted("chart", &out);
                    self.reveal_object();
                }
                "agg" => {
                    ensure!(
                        matches!(arg, "sum" | "count" | "average" | "min" | "max"),
                        "집계를 선택하세요."
                    );
                    self.pivot.agg = arg.to_owned();
                }
                "style" => {
                    self.run("home.cellStyle", json!({"name":arg}))?;
                }
                "number" => {
                    self.run("home.numberFormat", json!({"format":arg}))?;
                }
                "border" => {
                    self.run("home.borders", json!({"preset":arg}))?;
                }
                "sum" => {
                    self.run("formulas.autoSum", json!({"function":arg}))?;
                }
                "color" => {
                    self.run("home.fillColor", json!({"color":arg}))?;
                }
                "table-style" => {
                    self.run("table.style", json!({"style":arg}))?;
                }
                _ => bail!("알 수 없는 스프레드시트 동작입니다."),
            }
            return Ok(());
        }
        if let Some(&(command, _)) = controls::SIMPLE.iter().find(|(c, _)| *c == id) {
            if matches!(command, "sheet.next" | "sheet.previous") {
                self.object = None;
            }
            self.run(command, json!({}))?;
            self.reveal = true;
            return Ok(());
        }
        match id {
            "print-portrait" | "print-landscape" | "print-grid" | "print-headings"
            | "print-selection" | "print-normal" | "print-width" | "print-fit" => {
                let params = match id {
                    "print-portrait" => json!({"orientation":"portrait"}),
                    "print-landscape" => json!({"orientation":"landscape"}),
                    "print-grid" => json!({"gridlines":!self.sheet().print.gridlines}),
                    "print-headings" => json!({"headings":!self.sheet().print.headings}),
                    "print-selection" => {
                        ensure!(
                            self.selection().ranges.len() == 1,
                            "인쇄할 직사각형 범위를 하나 선택하세요."
                        );
                        json!({"printArea":self.range().a1()})
                    }
                    "print-normal" => json!({"scale":100}),
                    "print-width" => json!({"fitWidth":1,"fitHeight":0}),
                    _ => json!({"fitToPage":true}),
                };
                self.run("pageLayout.pageSetup", params)?;
            }
            "formula" => self.focus = Some("cell".into()),
            "go" => self.focus = Some("address".into()),
            "find" => {
                self.panel = Panel::Find;
                self.focus = Some("query".into());
            }
            "next-match" | "replace-all" => {
                ensure!(!self.query.is_empty(), "검색어를 입력하세요.");
                let output = if id == "next-match" {
                    self.run(
                        "edit.find",
                        json!({"what":self.query,"lookIn":"values","within":"workbook"}),
                    )?
                } else {
                    self.run(
                        "edit.replace",
                        json!({"what":self.query,"with":self.replace,"all":true,"within":"sheet"}),
                    )?
                };
                if let Some(n) = output["replaced"].as_u64() {
                    self.note = format!("{n}개 셀을 바꿨습니다.")
                }
                if output["found"] == false {
                    self.note = "일치하는 셀이 없습니다.".into();
                }
                self.reveal = true;
                self.object = None;
            }
            "toggle-header" => self.headers = !self.headers,
            "table" => {
                let r = self.selection_for_data();
                self.run(
                    "insert.table",
                    json!({"range":r.a1(),"header":self.headers}),
                )?;
                self.panel = Panel::Data;
            }
            "row-after" => {
                let row = self.range().end.row + 2;
                ensure!(row <= MAX_ROWS, "마지막 행 아래에 삽입할 수 없습니다.");
                self.run("home.insertRows", json!({"rows":format!("{row}:{row}")}))?;
            }
            "column-after" => {
                let column = self.range().end.col + 1;
                ensure!(column < MAX_COLS, "마지막 열 오른쪽에 삽입할 수 없습니다.");
                let col = col_to_letters(column);
                self.run("home.insertColumns", json!({"cols":format!("{col}:{col}")}))?;
            }
            "validation-clear" => {
                self.run("data.validation", json!({"clear":true}))?;
            }
            "sort-up" | "sort-down" => {
                let r = self.selection_for_data();
                let col = col_to_letters(self.cell().col);
                let order = if id == "sort-up" { "asc" } else { "desc" };
                self.run("data.sort",json!({"range":r.a1(),"header":self.headers,"keys":[{"column":col,"order":order}]}))?;
            }
            "filter" => {
                self.run(
                    "data.filter",
                    json!({"range":self.selection_for_data().a1()}),
                )?;
            }
            "filter-above" | "filter-below" | "filter-clear-column" => {
                if id == "filter-clear-column" && self.sheet().autofilter.is_none() {
                    return Ok(());
                }
                let col = col_to_letters(self.cell().col);
                let args = if id == "filter-clear-column" {
                    json!({"column":col,"clear":true})
                } else {
                    json!({"column":col,"aboveAverage":id=="filter-above"})
                };
                self.run("data.filterBy", args)?;
            }
            "dedup" => {
                self.run(
                    "data.removeDuplicates",
                    json!({"range":self.selection_for_data().a1(),"header":self.headers}),
                )?;
            }
            "pivot" => self.create_pivot()?,
            "add-sheet" => {
                let n = self.book().sheets.len();
                self.run("home.insertSheet", json!({"before":n}))?;
            }
            "copy-sheet" => {
                self.run(
                    "sheet.move",
                    json!({"to":self.doc().sheet_index()+1,"copy":true}),
                )?;
            }
            "move-sheet-left" | "move-sheet-right" => {
                let to = self
                    .doc()
                    .sheet_index()
                    .saturating_add_signed(if id == "move-sheet-left" { -1 } else { 1 })
                    .min(self.book().sheets.len() - 1);
                self.run("sheet.move", json!({"to":to}))?;
            }
            "freeze" => {
                self.run("view.freezePanes", json!({"cell":self.cell().a1()}))?;
            }
            "zoom+" | "zoom-" => {
                self.zoom =
                    (self.zoom * if id == "zoom+" { 1.15 } else { 1. / 1.15 }).clamp(0.4, 3.);
                self.reveal = true;
            }
            "zoom-reset" => {
                self.zoom = 1.;
                self.reveal = true;
            }
            "chart-new" => {
                self.object = None;
                self.chart_title.clear();
                self.panel = Panel::Chart;
            }
            "object-delete" => {
                if let Some(o) = self.object {
                    self.run("object.delete", json!({"kind":o.kind,"id":o.id}))?;
                    self.object = None;
                }
            }
            "chart-data-table" | "chart-table-keys" => {
                let c = self.active_chart().context("차트를 선택하세요.")?;
                let args = if id == "chart-data-table" {
                    json!({"chart":c.id,"dataTable":c.data_table.is_none()})
                } else {
                    let t = c.data_table.as_ref().context("차트 데이터 표를 켜세요.")?;
                    json!({"chart":c.id,"dataTableKeys":!t.show_keys})
                };
                self.run("chart.set", args)?;
            }
            "chart-switch" | "chart-grid" => {
                let c = self.active_chart().context("차트를 선택하세요.")?;
                if id == "chart-switch" {
                    self.run("chart.switchRowColumn", json!({"chart":c.id}))?;
                } else {
                    self.run("chart.set", json!({"chart":c.id,"gridlines":!c.gridlines}))?;
                }
            }
            "chart-labels" => {
                if let Some(c) = self.active_chart() {
                    self.run(
                        "chart.set",
                        json!({"chart":c.id,"dataLabels":!c.data_labels}),
                    )?;
                }
            }
            "cond-scale" | "cond-above" => {
                let rule = if id == "cond-scale" {
                    json!({"type":"colorScale","colors":["#F8696B","#FFEB84","#63BE7B"]})
                } else {
                    json!({"type":"aboveAverage","preset":"greenFill"})
                };
                self.run("home.conditionalFormat", json!({"rule":rule}))?;
            }
            "cond-bar" | "cond-dups" => {
                let rule = if id == "cond-bar" {
                    json!({"type":"dataBar","color":"#63B99A"})
                } else {
                    json!({"type":"duplicate","preset":"lightRedFillDarkRedText"})
                };
                self.run("home.conditionalFormat", json!({"rule":rule}))?;
            }
            _ => bail!("알 수 없는 스프레드시트 동작입니다."),
        }
        Ok(())
    }
    pub(super) fn value(&mut self, id: &str, text: &str) -> Result<()> {
        let value = text.trim();
        let number = || -> Result<f32> {
            let n = value
                .trim_end_matches('%')
                .parse::<f32>()
                .context("숫자를 입력하세요.")?;
            ensure!(n.is_finite() && n > 0., "양수를 입력하세요.");
            Ok(n)
        };
        match id {
            "clipboard.paste-values" => self.paste_values(text)?,
            "paper" | "printArea" | "titleRows" | "titleCols" => {
                ensure!(!value.contains('!'), "현재 시트의 범위만 입력하세요.");
                self.run("pageLayout.pageSetup", json!({(id):value}))?;
            }
            "print-scale" => {
                let scale = number()?;
                ensure!(
                    (10.0..=400.).contains(&scale),
                    "인쇄 배율은 10~400%로 입력하세요."
                );
                self.run("pageLayout.pageSetup", json!({"scale":scale}))?;
            }
            "validation-list" | "validation-whole" | "validation-decimal" | "validation-length"
            | "validation-custom" => self.set_validation(id, value)?,
            "sort-custom" => self.sort_keys(value)?,
            "cond-greater" | "cond-text" => {
                ensure!(!value.is_empty(), "서식 조건을 입력하세요.");
                let rule = if id == "cond-greater" {
                    let n = value.parse::<f64>()?;
                    ensure!(n.is_finite(), "기준값을 확인하세요.");
                    json!({"type":"cellIs","operator":"greaterThan","value":n,"preset":"greenFill"})
                } else {
                    json!({"type":"containsText","text":value,"preset":"yellowFill"})
                };
                self.run("home.conditionalFormat", json!({"rule":rule}))?;
            }
            "define-name" => {
                ensure!(
                    self.selection().ranges.len() == 1,
                    "연속된 범위를 선택하세요."
                );
                ensure!(
                    !self
                        .book()
                        .names
                        .iter()
                        .any(|n| n.scope.is_none() && n.name.eq_ignore_ascii_case(value)),
                    "이미 사용 중인 이름입니다."
                );
                self.run("formulas.defineName", json!({"name":value}))?;
            }
            "name-filter" => {
                self.name_filter = value.into();
                self.name_page = 0;
            }
            _ if id.starts_with("rename-name:") || id.starts_with("refers:") => {
                let (cmd, name) = id.split_once(':').unwrap();
                let n = self.workbook_name(name)?;
                let current = self.name_reference(&n.formula);
                let (new_name, formula) = if cmd == "rename-name" {
                    (value, current.as_str())
                } else {
                    (name, value.strip_prefix('=').unwrap_or(value))
                };
                if new_name != name || formula != current {
                    self.run(
                        "formulas.defineName",
                        json!({
                            "name": new_name,
                            "oldName": name,
                            "scope": "Workbook",
                            "oldScope": "Workbook",
                            "comment": n.comment,
                            "refersTo": format!("={formula}")
                        }),
                    )?;
                }
            }
            "address" => {
                self.run("edit.goTo", json!({"reference":value}))?;
                self.reveal = true;
                self.object = None;
            }
            "query" => {
                self.query = text.into();
                if !text.is_empty() {
                    self.action("next-match")?;
                }
            }
            "replacement" => self.replace = text.into(),
            "font-size" => {
                self.run("home.fontSize", json!({"size":number()?}))?;
            }
            "font" => {
                self.run("home.fontName", json!({"name":value}))?;
            }
            "font-color" => {
                self.run("home.fontColor", json!({"color":value}))?;
            }
            "fill" => {
                self.run("home.fillColor", json!({"color":value}))?;
            }
            "format" => {
                self.run("home.numberFormat", json!({"format":value}))?;
            }
            "row-height" => {
                self.run("home.rowHeight", json!({"height":number()?}))?;
            }
            "col-width" => {
                self.run("home.columnWidth", json!({"width":number()?}))?;
            }
            "sheet-name" => {
                self.run("sheet.rename", json!({"name":value}))?;
            }
            "table-name" => {
                self.run("table.rename", json!({"name":value}))?;
            }
            "table-range" => {
                self.run("table.resize", json!({"range":value}))?;
            }
            "comment" => {
                if !text.trim().is_empty() {
                    self.run("review.newComment", json!({"text":text}))?;
                }
            }
            "reply" => {
                if !text.trim().is_empty() {
                    self.run("review.replyComment", json!({"text":text}))?;
                }
            }
            "filter-value" => {
                let col = col_to_letters(self.cell().col);
                let values: Vec<_> = value.split(',').map(str::trim).collect();
                self.run("data.filterBy", json!({"column":col,"values":values}))?;
            }
            "filter-min" | "filter-max" => {
                ensure!(value.parse::<f64>()?.is_finite(), "숫자를 확인하세요.");
                let op = if id == "filter-min" { ">=" } else { "<=" };
                self.run("data.filterBy",json!({"column":col_to_letters(self.cell().col),"custom":{"op":op,"value":value}}))?;
            }
            "object-text" => {
                let o = self
                    .object
                    .filter(|o| o.kind == "shape")
                    .context("텍스트 상자를 선택하세요.")?;
                self.run("shape.setText", json!({"id":o.id,"text":text}))?;
            }
            "object-at" | "object-width" | "object-height" => {
                let o = self.object.context("개체를 선택하세요.")?;
                let mut args = json!({"kind":o.kind,"id":o.id});
                let target = if id == "object-at" {
                    let at = CellRef::parse(value).context("셀 주소를 확인하세요.")?;
                    args["at"] = json!(at.a1());
                    Some(at)
                } else {
                    let n = number()?;
                    ensure!((1.0..=10_000.0).contains(&n), "크기는 1~10000 사이입니다.");
                    args[&id[7..]] = json!(n);
                    None
                };
                self.run("object.move", args)?;
                if let Some(at) = target {
                    self.reveal_cell(at);
                }
            }
            "chart-range" | "chart-categories" => {
                let c = self.active_chart().context("차트를 선택하세요.")?;
                ensure!(c.pivot.is_none(), "피벗 차트는 피벗 테이블에서 편집하세요.");
                let params = if id == "chart-range" {
                    json!({"chart":c.id,"range":value,"byRows":c.by_rows})
                } else {
                    if !value.is_empty() {
                        let area = value
                            .trim_start_matches('=')
                            .rsplit('!')
                            .next()
                            .unwrap_or_default();
                        let r = RangeRef::parse(area).context("항목 범위를 확인하세요.")?;
                        ensure!(
                            (r.width() == 1 || r.height() == 1) && r.count() <= 1_000_000,
                            "한 행 또는 한 열의 항목 범위를 입력하세요."
                        );
                    }
                    json!({"chart":c.id,"categories":value})
                };
                self.run("chart.selectData", params)?;
            }
            "pivot-rows" => self.pivot.row = value.into(),
            "pivot-columns" => self.pivot.column = value.into(),
            "pivot-values" => self.pivot.value = value.into(),
            "chart-style" | "chart-x" | "chart-y" => {
                let chart = self.active_chart().context("차트를 선택하세요.")?.id;
                let params = match id {
                    "chart-x" => json!({"chart":chart,"xTitle":text}),
                    "chart-y" => json!({"chart":chart,"yTitle":text}),
                    _ => {
                        let style = value.parse::<u32>()?;
                        ensure!(
                            (1..=48).contains(&style),
                            "1–48 사이의 스타일을 입력하세요."
                        );
                        json!({"chart":chart,"style":style})
                    }
                };
                self.run("chart.set", params)?;
            }
            "chart-title" => {
                if let Some(chart) = self.active_chart() {
                    self.run("chart.set", json!({"chart":chart.id,"title":text}))?;
                }
                self.chart_title = text.into();
            }
            "zoom" => {
                self.zoom = (number()? / 100.).clamp(0.4, 3.);
                self.reveal = true;
            }
            _ => bail!("알 수 없는 셀 설정입니다."),
        }
        Ok(())
    }
}
