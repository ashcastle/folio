//! Recompute locations after edits. The engine uses character offsets within
//! paragraphs for both the query and selection (including table cells).
use super::*;
use Control as C;

#[derive(Default)]
pub(super) struct Search {
    pub open: bool,
    pub query: String,
    pub replacement: String,
    pub index: Option<usize>,
    pub status: String,
}
impl Search {
    pub(super) fn controls(&self, out: &mut Vec<C>) {
        out.extend([
            C::section("슬라이드·표·발표자 노트"),
            C::field("query", "찾기", &self.query),
            C::button("prev-match", "이전 결과"),
            C::button("next-match", "다음 결과"),
        ]);
        if !self.status.is_empty() {
            out.push(C::note(&self.status));
        }
        out.extend([
            C::field("replacement", "바꿀 내용", &self.replacement),
            C::button("replace-all", "모두 바꾸기"),
            C::button("find-close", "찾기 닫기"),
        ]);
    }
}
impl Deck {
    pub(super) fn find_action(&mut self, id: &str) -> Result<()> {
        ensure!(
            self.session.doc()?.selection.target == Target::Slides,
            "마스터 편집을 먼저 닫으세요."
        );
        self.search.open = id != "find-close";
        if !self.search.open {
            return Ok(());
        }
        if id == "find" || self.search.query.is_empty() {
            self.focus = Some("query".into());
            return Ok(());
        }
        if id == "replace-all" {
            let out = self.run(
                "text.replace",
                json!({"text":self.search.query,"with":self.search.replacement}),
            )?;
            self.search.index = None;
            self.search.status = format!("{}개 바꿈", out["replaced"]);
            return Ok(());
        }
        let matches = self.run("text.find", json!({"text":self.search.query}))?;
        let hits = matches
            .as_array()
            .context("검색 결과를 확인할 수 없습니다.")?;
        let n = hits.len();
        if n == 0 {
            self.search.index = None;
            self.search.status = "결과 없음".into();
            return Ok(());
        }
        let i = if id == "prev-match" {
            (self.search.index.unwrap_or(0) + n - 1) % n
        } else {
            self.search.index.map_or(0, |i| (i + 1) % n)
        };
        let hit = &hits[i];
        let notes = hit["shape"].is_null();
        self.run("slide.go", json!({"index":hit["slide"]}))?;
        self.run(
            "text.edit",
            if notes {
                json!({"notes":true})
            } else {
                json!({"id":hit["shape"],"cell":hit["cell"]})
            },
        )?;
        self.run(
            "text.select",
            json!({"anchor":[hit["para"],hit["start"]],"caret":[hit["para"],hit["end"]]}),
        )?;
        let mut status = format!(
            "{} / {n} · {}장",
            i + 1,
            self.session.doc()?.selection.slide + 1
        );
        if notes {
            let text = self
                .session
                .doc()?
                .current_slide()
                .context("슬라이드가 없습니다.")?
                .notes_text();
            let excerpt: String = text
                .lines()
                .nth(hit["para"].as_u64().unwrap_or_default() as usize)
                .unwrap_or_default()
                .chars()
                .take(90)
                .collect();
            status.push_str(&format!(" · 발표자 노트  {excerpt}"));
        }
        self.search.index = Some(i);
        self.search.status = status;
        Ok(())
    }
}
