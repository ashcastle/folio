use super::*;
use rhwp::model::header_footer::HeaderFooterApply;

#[derive(Default)]
pub(super) struct Review {
    running: bool,
    scope: u8,
    memos: Option<(u64, Vec<Value>)>,
    current: usize,
}

impl Hancom {
    // RHWP uses the first matching definition in document order. Leave
    // fields, graphics and rich or multi-paragraph definitions intact.
    fn running_text(&self, header: bool) -> Result<Option<&str>> {
        let scope = match self.review.scope {
            1 => HeaderFooterApply::Even,
            2 => HeaderFooterApply::Odd,
            _ => HeaderFooterApply::Both,
        };
        let body = &self.core.document().sections[self.cursor.section].paragraphs;
        for control in body.iter().flat_map(|p| &p.controls) {
            let paragraphs = match control {
                Control::Header(h) if header && h.apply_to == scope => &h.paragraphs,
                Control::Footer(f) if !header && f.apply_to == scope => &f.paragraphs,
                _ => continue,
            };
            if let [p] = paragraphs.as_slice()
                && p.controls.is_empty()
                && p.range_tags.is_empty()
                && p.char_shapes
                    .windows(2)
                    .all(|w| w[0].char_shape_id == w[1].char_shape_id)
                && p.text.len() <= 4096
            {
                return Ok(Some(&p.text));
            }
            bail!("서식이나 개체가 포함된 머리말·꼬리말은 원본을 유지합니다.");
        }
        Ok(None)
    }

    fn numbering(&self) -> Result<Value> {
        Ok(serde_json::from_str(
            &self
                .core
                .get_page_number_position_native(self.cursor.section)?,
        )?)
    }

    // Keep a cell memo tied to its own cursor so edit() checks the right
    // cell protection. Removing a body control can also shift table indices.
    fn editable_memo(&self, m: &Value) -> bool {
        let c = self.cursor;
        m["editable"] == true
            && match c.cell {
                None => m["place"] == "body" && m["path"].is_null(),
                Some((table, cell, line)) => {
                    m["sectionIndex"] == c.section
                        && m["paraIndex"] == c.para
                        && m["path"]
                            == json!([{"type":"cell","controlIndex":table,"cellIndex":cell,"paraIndex":line}])
                }
            }
    }

    pub(super) fn review_text(&mut self, id: &str, text: &str) -> Result<()> {
        ensure!(
            !text.trim().is_empty() && text.len() <= 4096 && !text.chars().any(char::is_control),
            "내용을 한 줄로 입력하세요 (최대 4096바이트)."
        );
        let c = self.cursor;
        if id == "memo.new" {
            let (a, b) = self.selection().context("메모를 달 글자를 선택하세요.")?;
            ensure!(
                a.section == b.section && a.para == b.para && a.cell == b.cell,
                "한 문단 안에서 선택하세요."
            );
            let mut inserted = Value::Null;
            self.edit(|s| {
                let raw = match a.cell {
                    Some(cell) => s.core.insert_memo_by_path(
                        a.section,
                        a.para,
                        &[cell],
                        a.offset,
                        b.offset,
                        "Folio",
                        text,
                    ),
                    None => s
                        .core
                        .insert_memo_at(a.section, a.para, a.offset, b.offset, "Folio", text),
                }
                .map_err(|e| anyhow::anyhow!(e.message))?;
                inserted = serde_json::from_str(&raw)?;
                Ok(())
            })?;
            if self.refresh_memos().is_ok()
                && let Some((_, list)) = &self.review.memos
                && let Some(i) = list.iter().position(|m| m["id"] == inserted["id"])
            {
                self.review.current = i;
            }
            return Ok(());
        }
        if let Some(key) = id.strip_prefix("memo.edit:") {
            return self.change_memo(key, Some(text));
        }
        ensure!(c.cell.is_none(), "본문에 커서를 놓으세요.");
        if matches!(id, "note.foot" | "note.end") {
            return self.edit(|s| {
                let raw = if id == "note.foot" {
                    s.core.insert_footnote_native(c.section, c.para, c.offset)?
                } else {
                    s.core.insert_endnote_native(c.section, c.para, c.offset)?
                };
                let i = index(&serde_json::from_str(&raw)?, "controlIdx")?;
                // The note's two leading spaces anchor its automatic number.
                s.core
                    .insert_text_in_footnote_native(c.section, c.para, i, 0, 2, text)?;
                s.anchor = None;
                Ok(())
            });
        }
        let header = id == "running.header";
        let old = self.running_text(header)?;
        if old == Some(text) {
            return Ok(());
        }
        let len = old.map(|s| s.chars().count());
        let scope = self.review.scope;
        self.edit(|s| {
            if len.is_none() {
                s.core
                    .create_header_footer_native(c.section, header, scope)?;
            }
            s.core.replace_range_in_header_footer_native(
                c.section,
                header,
                scope,
                0,
                0,
                0,
                len.unwrap_or(0),
                text,
            )?;
            Ok(())
        })
    }

    fn change_memo(&mut self, key: &str, text: Option<&str>) -> Result<()> {
        let key = key.parse::<u32>()?;
        let m = self
            .review
            .memos
            .as_ref()
            .filter(|(rev, _)| *rev == self.revision)
            .and_then(|(_, list)| list.get(self.review.current))
            .filter(|m| m["id"] == key && self.editable_memo(m))
            .context("수정할 메모를 다시 선택하세요.")?;
        if text.is_some_and(|t| m["text"] == t) {
            return Ok(());
        }
        self.edit(|s| {
            match text {
                Some(t) => s.core.set_memo_text(key, t),
                None => s.core.remove_memo(key),
            }
            .map_err(|e| anyhow::anyhow!(e.message))?;
            Ok(())
        })
    }

    fn refresh_memos(&mut self) -> Result<()> {
        let list: Vec<Value> = serde_json::from_str(&self.core.get_memo_list_json())?;
        self.review.current = self.review.current.min(list.len().saturating_sub(1));
        self.review.memos = Some((self.revision, list));
        Ok(())
    }

    pub(super) fn review_action(&mut self, id: &str) -> Result<()> {
        let sec = self.cursor.section;
        match id {
            "memo.list" => {
                if self.review.memos.take().is_none() {
                    self.refresh_memos()?;
                }
            }
            "memo.next" => self.review.current = self.review.current.saturating_add(1),
            "memo.prev" => self.review.current = self.review.current.saturating_sub(1),
            _ if id.starts_with("memo.delete:") => return self.change_memo(&id[12..], None),
            "running.settings" => self.review.running ^= true,
            "running.both" => self.review.scope = 0,
            "running.even" => self.review.scope = 1,
            "running.odd" => self.review.scope = 2,
            _ => {
                ensure!(self.cursor.cell.is_none(), "본문에 커서를 놓으세요.");
                if matches!(id, "running.removeHeader" | "running.removeFooter") {
                    let header = id == "running.removeHeader";
                    self.running_text(header)?
                        .context("지울 내용이 없습니다.")?;
                    return self.edit(|s| {
                        s.core
                            .delete_header_footer_native(sec, header, s.review.scope)?;
                        Ok(())
                    });
                }
                let pos = id
                    .strip_prefix("running.number:")
                    .context("쪽 번호 위치를 확인하세요.")?
                    .parse::<u8>()?;
                ensure!(pos <= 10, "쪽 번호 위치를 확인하세요.");
                let n = self.numbering()?;
                if n["position"] == pos {
                    return Ok(());
                }
                let format = u8::try_from(n["format"].as_u64().unwrap_or_default())?;
                self.edit(|s| {
                    s.core
                        .set_page_number_position_native(sec, pos, format, n["dash"] == true)?;
                    Ok(())
                })?;
            }
        }
        Ok(())
    }

    pub(super) fn review_controls(&mut self, side: &mut Vec<C>) {
        if self.cursor.cell.is_none() {
            side.push(C::choice(
                "running.settings",
                "머리말 · 꼬리말 · 쪽 번호",
                self.review.running,
            ));
            if self.review.running {
                side.push(C::section(format!(
                    "{}구역 머리말 · 꼬리말",
                    self.cursor.section + 1
                )));
                for (scope, id, label) in [
                    (0, "running.both", "양쪽"),
                    (2, "running.odd", "홀수 쪽"),
                    (1, "running.even", "짝수 쪽"),
                ] {
                    side.push(C::choice(id, label, self.review.scope == scope));
                }
                for (header, id, label, remove) in [
                    (true, "running.header", "머리말", "running.removeHeader"),
                    (false, "running.footer", "꼬리말", "running.removeFooter"),
                ] {
                    match self.running_text(header) {
                        Ok(value) => {
                            side.push(C::field(id, label, value.unwrap_or_default()));
                            if value.is_some() {
                                side.push(C::button(remove, format!("{label} 삭제")));
                            }
                        }
                        Err(_) => side.push(C::note(format!(
                            "{label}에 포함된 서식과 개체를 유지합니다."
                        ))),
                    }
                }
                if let Ok(n) = self.numbering() {
                    side.push(C::section("현재 구역 쪽 번호"));
                    for (i, label) in [
                        "없음",
                        "위 왼쪽",
                        "위 가운데",
                        "위 오른쪽",
                        "아래 왼쪽",
                        "아래 가운데",
                        "아래 오른쪽",
                        "위 바깥쪽",
                        "아래 바깥쪽",
                        "위 안쪽",
                        "아래 안쪽",
                    ]
                    .iter()
                    .enumerate()
                    {
                        side.push(C::choice(
                            format!("running.number:{i}"),
                            *label,
                            n["position"] == i,
                        ));
                    }
                }
            }
            side.extend([
                C::field("note.foot", "각주 삽입", ""),
                C::field("note.end", "미주 삽입", ""),
            ]);
        }
        side.extend([
            C::section("검토"),
            C::field("memo.new", "선택한 텍스트에 메모", ""),
            C::choice("memo.list", "메모 목록", self.review.memos.is_some()),
        ]);
        // Listing all anchors scans the document. Only do that on demand,
        // once per revision, and expose a single entry at a time.
        if self
            .review
            .memos
            .as_ref()
            .is_some_and(|(rev, _)| *rev != self.revision)
            && self.refresh_memos().is_err()
        {
            self.review.memos = None;
            side.push(C::note("메모 목록을 읽을 수 없습니다."));
        }
        let Some((_, list)) = &self.review.memos else {
            return;
        };
        let i = self.review.current.min(list.len().saturating_sub(1));
        let Some(m) = list.get(i) else {
            side.push(C::note("메모가 없습니다."));
            return;
        };
        side.push(C::note(format!(
            "{} / {} · {}쪽 · {}",
            i + 1,
            list.len(),
            m["page"],
            m["author"].as_str().unwrap_or("")
        )));
        if i > 0 {
            side.push(C::button("memo.prev", "이전 메모"));
        }
        if i + 1 < list.len() {
            side.push(C::button("memo.next", "다음 메모"));
        }
        let text = m["text"].as_str().unwrap_or("");
        side.push(C::note(text));
        if self.editable_memo(m) && !text.chars().any(char::is_control) && text.len() <= 4096 {
            side.push(C::field(
                format!("memo.edit:{}", m["id"]),
                "메모 수정",
                text,
            ));
            side.push(C::button(
                format!("memo.delete:{}", m["id"]),
                "메모와 답글 삭제",
            ));
        }
    }
}
