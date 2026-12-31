use super::*;

impl Grid {
    pub(super) fn validation(&self) -> Option<&model::Validation> {
        self.sheet()
            .validations
            .iter()
            .find(|rule| rule.ranges.iter().any(|range| range.contains(self.cell())))
    }

    pub(super) fn validation_items(
        &self,
        rule: &model::Validation,
    ) -> engine::cmd::data::ListSource {
        let _sandbox = io::ScriptSandbox::enter();
        engine::cmd::data::list_search_source(
            self.book(),
            self.doc().sheet_index(),
            self.cell(),
            rule,
            512,
        )
    }

    pub(super) fn set_validation(&mut self, id: &str, value: &str) -> Result<()> {
        ensure!(
            !value.is_empty() && value.len() <= 8192,
            "검사 조건을 입력하세요."
        );
        let rule = match id {
            "validation-list" => json!({"type":"list","formula1":value,"dropdown":true}),
            "validation-custom" => {
                engine::formula::parse(value.trim_start_matches('='))
                    .map_err(|_| anyhow::anyhow!("조건 수식을 확인하세요."))?;
                json!({"type":"custom","formula1":value})
            }
            _ => {
                let (a, b) = value
                    .split_once(',')
                    .context("최솟값과 최댓값을 쉼표로 구분하세요.")?;
                let (a, b) = (a.trim().parse::<f64>()?, b.trim().parse::<f64>()?);
                ensure!(
                    a.is_finite() && b.is_finite() && a <= b,
                    "유효한 최솟값과 최댓값을 입력하세요."
                );
                let kind = match id {
                    "validation-length" => {
                        ensure!(a >= 0., "글자 수는 음수일 수 없습니다.");
                        "textLength"
                    }
                    "validation-whole" => "whole",
                    _ => "decimal",
                };
                ensure!(
                    kind == "decimal" || (a.fract() == 0. && b.fract() == 0.),
                    "정수를 입력하세요."
                );
                json!({"type":kind,"operator":"between","formula1":a.to_string(),"formula2":b.to_string()})
            }
        };
        self.run("data.validation", rule)?;
        Ok(())
    }

    pub(super) fn sort_keys(&mut self, input: &str) -> Result<()> {
        let mut keys = Vec::new();
        let mut used = std::collections::HashSet::new();
        let range = self.selection_for_data();
        for term in input.split(',') {
            let term = term.trim();
            let letter = term
                .trim_end_matches(['+', '-', '−'])
                .trim()
                .to_ascii_uppercase();
            ensure!(
                letter.len() <= 3
                    && !letter.is_empty()
                    && letter.bytes().all(|b| b.is_ascii_uppercase()),
                "열 문자를 확인하세요."
            );
            let col = CellRef::parse(&format!("{letter}1"))
                .context("열 문자를 확인하세요.")?
                .col;
            ensure!(
                keys.len() < 64
                    && used.insert(col)
                    && col >= range.start.col
                    && col <= range.end.col,
                "선택 범위의 열을 한 번씩만 입력하세요."
            );
            let order = if term.ends_with(['-', '−']) {
                "desc"
            } else {
                "asc"
            };
            keys.push(json!({"column":letter,"order":order}));
        }
        self.run(
            "data.sort",
            json!({"range":range.a1(),"header":self.headers,"keys":keys}),
        )?;
        Ok(())
    }

    // Values from the clipboard and validation lists must never become executable formulas.
    pub(super) fn literal_entry(&self, cell: CellRef, value: &str) -> String {
        if (engine::core::parse::starts_formula(value) || value.starts_with('\''))
            && self
                .book()
                .styles
                .get(self.sheet().style_id(cell))
                .num_fmt
                .as_str()
                != "@"
        {
            format!("'{value}")
        } else {
            value.into()
        }
    }

    pub(super) fn paste_values(&mut self, text: &str) -> Result<()> {
        ensure!(text.len() <= 24 << 20, "붙여넣을 데이터가 너무 큽니다.");
        if self.session.clipboard.as_ref().is_some_and(|c| {
            c.doc_uid == self.doc().uid
                && c.text.trim_end_matches(['\r', '\n']) == text.trim_end_matches(['\r', '\n'])
        }) {
            self.run("edit.pasteSpecial", json!({"what":"values"}))?;
        } else {
            // Parse quoted TSV, including embedded newlines, without evaluating
            // pasted content or borrowing formats from a previous local copy.
            let at = self.range().start;
            let mut values = Vec::new();
            let mut row = Vec::new();
            let mut chars = text.chars().peekable();
            let mut count = 0usize;
            loop {
                count += 1;
                let cell = CellRef::new(at.row + values.len() as u32, at.col + row.len() as u32);
                ensure!(
                    count <= 250_000 && cell.row < MAX_ROWS && cell.col < MAX_COLS,
                    "붙여넣을 범위를 확인하세요."
                );
                let mut value = String::new();
                let mut quoted = chars.next_if_eq(&'"').is_some();
                let delimiter = loop {
                    match chars.next() {
                        Some('"') if quoted => {
                            if chars.next_if_eq(&'"').is_some() {
                                value.push('"');
                            } else {
                                quoted = false;
                            }
                        }
                        Some(ch @ ('\t' | '\n' | '\r')) if !quoted => break Some(ch),
                        Some(ch) => value.push(ch),
                        None => {
                            ensure!(!quoted, "닫히지 않은 따옴표가 있습니다.");
                            break None;
                        }
                    }
                };
                ensure!(
                    value.chars().count() <= MAX_CELL_CHARS as usize,
                    "셀 데이터가 너무 큽니다."
                );
                row.push(self.literal_entry(cell, &value));
                if delimiter == Some('\t') {
                    continue;
                }
                if delimiter == Some('\r') {
                    chars.next_if_eq(&'\n');
                }
                values.push(std::mem::take(&mut row));
                if chars.peek().is_none() {
                    break;
                }
            }
            self.run("range.setValues", json!({"range":at.a1(),"values":values}))?;
        }
        self.reveal = true;
        Ok(())
    }
}
