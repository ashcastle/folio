use super::*;
use controls::Panel;
use render::hit;

fn number(value: &str, min: f64, max: f64) -> Result<f64> {
    let n = value
        .trim()
        .trim_end_matches('%')
        .parse::<f64>()
        .context("숫자를 입력하세요.")?;
    ensure!((min..=max).contains(&n), "{min}부터 {max}까지 입력하세요.");
    Ok(n)
}
fn color(value: &str) -> Result<Color> {
    let hex = value.trim().trim_start_matches('#');
    ensure!(hex.len() == 6, "색상을 #RRGGBB 형식으로 입력하세요.");
    Ok(u32::from_str_radix(hex, 16)?)
}

impl Pdf {
    fn begin_pointer(&mut self, p: Pointer) -> Result<()> {
        self.drag = None;
        if p.button == Button::Middle || self.tool == Tool::Hand || p.alt {
            self.drag = Some(Drag::Pan(p.at));
            return Ok(());
        }
        if p.button != Button::Left {
            return Ok(());
        }
        let pos = self.viewport.page(p.at);
        if !hit([0., 0., self.info().width, self.info().height], pos) {
            self.selected = None;
            return Ok(());
        }
        self.message.clear();
        let [x, y] = pos;
        let tool = self.tool;
        if tool == Tool::Select || tool == Tool::Edit {
            if let Some((i, j)) = self.doc().form.iter().enumerate().find_map(|(i, f)| {
                f.widgets
                    .iter()
                    .position(|w| {
                        w.page == Some(self.page) && !w.hidden && hit(self.user_bounds(w.rect), pos)
                    })
                    .map(|j| (i, j))
            }) {
                return self.select_field(i, j, true);
            }
            if !self.doc().comments_hidden()
                && let Some(index) = self
                    .doc()
                    .info
                    .annotations
                    .iter()
                    .rev()
                    .find(|a| {
                        a.page == self.page
                            && a.is_comment()
                            && !a.is_reply()
                            && hit(
                                self.user_bounds(a.shown_rect(self.info().rotation).map(f64::from)),
                                pos,
                            )
                    })
                    .map(|a| a.index)
            {
                self.selected = Some(Selection::Comment(index));
                if p.clicks >= 2 {
                    self.focus = Some("comment".into())
                } else {
                    self.drag = Some(Drag::Move(pos, pos));
                }
                return Ok(());
            }
            if tool == Tool::Edit {
                let idx = self
                    .objects()
                    .enumerate()
                    .filter(|(_, a)| hit(self.object_bounds(a.content.rect()), pos))
                    .map(|(i, _)| i)
                    .last();
                if let Some(index) = idx {
                    self.edit_object(index, p.clicks >= 2);
                    self.drag = Some(Drag::Move(pos, pos));
                    return Ok(());
                }
                if let Some((i, l)) = self
                    .doc()
                    .text_lines(self.page)
                    .into_iter()
                    .enumerate()
                    .find(|(_, l)| hit(self.user_bounds(l.rect), pos))
                {
                    ensure!(l.decodable, "이 줄의 글꼴을 해석할 수 없습니다.");
                    self.selected = Some(Selection::Line(i, l.text, self.user_bounds(l.rect)));
                    self.focus = Some("text".into());
                    return Ok(());
                }
                let at = self.info().view_to_user(x, y).map(f64::from);
                if let Some(i) = self.doc().page_image_at(self.page, at) {
                    self.select_picture(i);
                    if matches!(self.selected, Some(Selection::Picture(_, _, false))) {
                        self.drag = Some(Drag::Move(pos, pos));
                    }
                    return Ok(());
                }
            } else {
                let [u, v] = self.info().view_to_user(x, y);
                if let Some(link) = self
                    .doc()
                    .info
                    .links
                    .iter()
                    .find(|l| l.page == self.page && l.contains(u, v))
                {
                    if let pdfcraft_render::LinkTarget::Page(page, _) = link.target {
                        self.goto(page);
                        return Ok(());
                    }
                    self.message = "외부 링크 및 문서 동작은 실행하지 않습니다.".into();
                }
            }
        }
        self.selected = None;
        if matches!(
            tool,
            Tool::Edit | Tool::Select | Tool::Highlight | Tool::Underline | Tool::Strike
        ) {
            let text = self.page_text(self.page)?;
            if let Some(i) = text.glyph_at(x, y) {
                let (a, b) = match p.clicks {
                    3.. => text.line_at(i),
                    2 => text.word_at(i),
                    _ => None,
                }
                .unwrap_or((i, i));
                self.selected = Some(Selection::Text(a..b + 1));
                if p.clicks < 2 {
                    self.drag = Some(Drag::Select(i));
                } else if matches!(tool, Tool::Highlight | Tool::Underline | Tool::Strike) {
                    self.text_markup(a..b + 1)?;
                }
                return Ok(());
            }
            if matches!(tool, Tool::Edit | Tool::Select) {
                self.drag = Some(Drag::Pan(p.at));
                return Ok(());
            }
        }
        self.drag = Some(Drag::Draw(vec![pos]));
        Ok(())
    }

    pub(super) fn pointer(&mut self, p: Pointer) -> Result<()> {
        let v = self.viewport;
        match p.phase {
            Phase::Down => return self.begin_pointer(p),
            Phase::Wheel => {
                if self.drag.is_some() {
                    return Ok(());
                }
                if p.ctrl {
                    self.zoom_at(v.zoom * (p.delta[1] / 320.).clamp(-1., 1.).exp(), p.at);
                } else if p.shift {
                    self.scroll[0] -= p.delta[1];
                    self.layout();
                } else {
                    let [dx, dy] = p.delta;
                    let y = self.scroll[1] - dy;
                    let extra = if y < 0. { y } else { (y - v.limit[1]).max(0.) };
                    self.scroll[0] -= dx;
                    self.scroll[1] = y;
                    self.layout();
                    if extra * self.wheel < 0. || extra == 0. {
                        self.wheel = 0.;
                    }
                    self.wheel += extra;
                    if self.wheel.abs() >= 56. {
                        let prev = self.wheel < 0.;
                        let before = self.page;
                        self.next_page(if prev { -1 } else { 1 });
                        if prev && self.page != before {
                            self.scroll[1] = self.viewport.limit[1];
                            self.layout();
                        }
                        self.wheel = 0.;
                    }
                }
                return Ok(());
            }
            Phase::Up | Phase::Move => {}
        }
        let Some(mut drag) = self.drag.take() else {
            return Ok(());
        };
        let mut pos = v.page(p.at);
        pos[0] = pos[0].clamp(0., self.info().width);
        pos[1] = pos[1].clamp(0., self.info().height);
        let finish = p.phase == Phase::Up;
        match &mut drag {
            Drag::Pan(prev) => {
                self.scroll[0] += prev[0] - p.at[0];
                self.scroll[1] += prev[1] - p.at[1];
                *prev = p.at;
                self.layout();
            }
            Drag::Select(from) => {
                if let Some(to) = self.page_text(self.page)?.nearest(pos[0], pos[1]) {
                    let range = (*from).min(to)..(*from).max(to) + 1;
                    self.selected = Some(Selection::Text(range.clone()));
                    if finish
                        && matches!(self.tool, Tool::Highlight | Tool::Underline | Tool::Strike)
                    {
                        self.text_markup(range)?;
                    }
                }
            }
            Drag::Draw(points) => {
                if self.tool != Tool::Ink {
                    points.truncate(1);
                }
                if points.last() != Some(&pos) && points.len() < 32_768 {
                    points.push(pos)
                }
                if finish {
                    return self.complete_shape(std::mem::take(points));
                }
            }
            Drag::Move(from, to) => {
                *to = pos;
                if finish {
                    self.shift_selection(*from, pos)?;
                }
            }
        }
        if !finish {
            self.drag = Some(drag)
        }
        Ok(())
    }
    pub(super) fn key(&mut self, k: Key) -> Result<()> {
        let key = k.key.to_ascii_lowercase();
        let id = match key.as_str() {
            "escape" => {
                self.selected = None;
                self.drag = None;
                self.tool = Tool::Select;
                return Ok(());
            }
            "f" if k.ctrl => "find",
            "a" if k.ctrl => "select-all",
            "g" if k.ctrl && k.shift => "hit-prev",
            "g" if k.ctrl => "hit-next",
            "home" => "first",
            "end" => "last",
            "pageup" => "prev",
            "pagedown" | "space" => "next",
            "backspace" | "delete" => "delete",
            "0" if k.ctrl => "zoom-reset",
            "=" | "+" => "zoom+",
            "-" => "zoom-",
            "left" | "right" | "up" | "down" => {
                let step = if k.shift { 12. } else { 1. };
                let delta = match key.as_str() {
                    "up" => [0., -step],
                    "down" => [0., step],
                    "left" => [-step, 0.],
                    _ => [step, 0.],
                };
                if matches!(
                    self.selected,
                    Some(
                        Selection::Object(_)
                            | Selection::Picture(_, _, false)
                            | Selection::Comment(_)
                    )
                ) {
                    self.shift_selection([0.; 2], delta)?;
                } else if self.viewport.limit[1] == 0.
                    || delta[0] != 0. && self.viewport.limit[0] == 0.
                {
                    self.next_page(if delta[0] + delta[1] < 0. { -1 } else { 1 });
                } else {
                    self.scroll[0] += delta[0] * 32.;
                    self.scroll[1] += delta[1] * 32.;
                    self.layout();
                }
                return Ok(());
            }
            _ => return Ok(()),
        };
        self.action(id)
    }

    fn choose_tool(&mut self, tool: Tool) -> Result<()> {
        self.drag = None;
        self.tool = tool;
        self.panel = match tool {
            Tool::Text | Tool::Edit => Panel::Edit,
            Tool::Highlight | Tool::Underline | Tool::Strike | Tool::Ink | Tool::Note => {
                Panel::Comments
            }
            Tool::Stamp => Panel::Stamps,
            Tool::Field | Tool::Check => Panel::Forms,
            _ => self.panel,
        };
        if matches!(tool, Tool::Highlight | Tool::Underline | Tool::Strike)
            && let Some(Selection::Text(range)) = self.selected.clone()
        {
            return self.text_markup(range);
        }
        self.selected = None;
        if tool == Tool::Text {
            self.draft(self.default_text());
        }
        Ok(())
    }
    pub(super) fn action(&mut self, id: &str) -> Result<()> {
        if let Some(tool) = Tool::by_id(id) {
            return self.choose_tool(tool);
        }
        if let Some(panel) = Panel::by_id(id) {
            self.panel = panel;
            return Ok(());
        }
        let page = self.page;
        if let Some((prefix, arg)) = id.split_once(':') {
            if self.tool == Tool::Ink {
                match prefix {
                    "pen-color" => return self.value("color", arg),
                    "pen-width" => return self.value("weight", arg),
                    _ => {}
                }
            }
            let index = arg.split(':').next().unwrap_or_default().parse::<usize>()?;
            match prefix {
                "go" | "bookmark-go" => {
                    ensure!(index < self.count(), "쪽 번호를 확인하세요.");
                    self.goto(index);
                }
                "match" => self.show_match(index)?,
                "comment" => {
                    self.comment(index)
                        .context("선택한 주석을 찾을 수 없습니다.")?;
                    self.selected = Some(Selection::Comment(index));
                    if let Some(r) = self.selection_rect() {
                        self.show_area(r)
                    }
                }
                "choice" => self.choose(index)?,
                "form" => {
                    let j = self
                        .doc()
                        .form
                        .get(index)
                        .and_then(|f| {
                            f.widgets
                                .iter()
                                .position(|w| !w.hidden && w.page == Some(page))
                        })
                        .context("양식이 없습니다.")?;
                    self.select_field(index, j, false)?;
                }
                "object" => self.edit_object(index, true),
                "picture" => {
                    self.tool = Tool::Edit;
                    self.select_picture(index);
                    let r = self.selection_rect().context("이미지가 없습니다.")?;
                    self.show_area(r);
                }
                "stamp" | "seal" => {
                    ensure!(self.doc().editable(), "도장을 찍을 수 없는 문서입니다.");
                    self.stamp = if prefix == "stamp" {
                        Stamp::Stock(
                            *engine::StampKind::ALL
                                .get(index)
                                .context("도장을 선택하세요.")?,
                        )
                    } else {
                        ensure!(index < self.stamps.len(), "인감을 불러오세요.");
                        Stamp::Custom(index)
                    };
                    self.choose_tool(Tool::Stamp)?;
                }
                "layer" => {
                    let visible = self
                        .doc()
                        .info
                        .layers
                        .get(index)
                        .context("레이어가 없습니다.")?
                        .visible;
                    self.session.set_layer_visible(self.id, index, !visible);
                    self.invalidate();
                }
                _ => bail!("알 수 없는 동작입니다."),
            }
            return Ok(());
        }
        match id {
            "image-turn" => self.image_edit(engine::ImageEdit::Rotate(1))?,
            "image-flip" => self.image_edit(engine::ImageEdit::Flip {
                horizontal: !matches!(self.info().rotation, 90 | 270),
            })?,
            "image-ungroup" => self.image_edit(engine::ImageEdit::Ungroup)?,
            "image-copy" => {
                use engine::{ObjectKind, ObjectTarget};
                let (kind, index) = match self.selected {
                    Some(Selection::Picture(i, _, _)) => (ObjectKind::Image, i),
                    Some(Selection::Object(i))
                        if matches!(self.object(i), Some(AddedContent::Image(_))) =>
                    {
                        (ObjectKind::Added, i)
                    }
                    _ => bail!("이미지를 선택하세요."),
                };
                let clip = self
                    .doc()
                    .copy_objects(page, &[ObjectTarget { kind, index }])?;
                self.picture = Some(engine::ObjectClipboard::new(clip));
            }
            "image-paste" => {
                let mut clip = self.picture.clone().context("복사한 이미지가 없습니다.")?;
                let edit = clip.paste(self.doc(), page).map_err(anyhow::Error::msg)?;
                self.apply(edit)?;
                self.picture = Some(clip);
                self.tool = Tool::Edit;
                if let Some(index) = self.doc().page_images(page).len().checked_sub(1) {
                    self.select_picture(index);
                }
            }
            "seal-remove" => {
                let Stamp::Custom(i) = self.stamp else {
                    bail!("인감을 선택하세요.")
                };
                ensure!(i < self.stamps.len(), "인감이 없습니다.");
                self.stamps.remove(i);
                self.stamp = Stamp::Stock(engine::StampKind::Approved);
                self.choose_tool(Tool::Select)?;
            }
            "zoom-reset" => self.zoom_at(1., self.center()),
            "first" => self.goto(0),
            "last" => self.goto(self.count() - 1),
            "prev" => self.next_page(-1),
            "next" => self.next_page(1),
            "fit" | "width" => {
                self.zoom = if id == "fit" { Zoom::Page } else { Zoom::Width };
                self.scroll = [0.; 2];
                self.layout();
            }
            "zoom+" | "zoom-" => self.zoom_at(
                self.viewport.zoom * if id == "zoom+" { 1.25 } else { 0.8 },
                self.center(),
            ),
            "find" => self.focus = Some("search".into()),
            "hit-prev" => self.change_match(-1)?,
            "hit-next" => self.change_match(1)?,
            "case" | "whole" | "clear-search" => {
                if id == "case" {
                    self.search.case = !self.search.case
                } else if id == "whole" {
                    self.search.whole = !self.search.whole
                } else {
                    self.search.query.clear()
                }
                self.selected = None;
                self.search.restart();
                self.search_more()?;
            }
            "select-all" => {
                self.selected = Some(Selection::Text(0..self.page_text(page)?.glyphs.len()))
            }
            "delete" => self.delete_selection()?,
            "field-toggle" => self.toggle_field()?,
            "field-reset" => self.apply(Edit::ResetForm { names: None })?,
            "field-visibility" => self.forms = !self.forms,
            "comments-visibility" => {
                self.session
                    .set_hide_comments(self.id, !self.doc().comments_hidden());
                self.invalidate();
            }
            "bold" | "italic" | "left" | "center" | "right" => self.change_style(id)?,
            "rotate-page" => self.apply(Edit::RotatePages {
                pages: vec![page],
                degrees: 90,
            })?,
            "rotate" | "rotate-left" => self.apply(Edit::RotatePages {
                pages: self.pages()?,
                degrees: if id == "rotate" { 90 } else { -90 },
            })?,
            "insert" => {
                self.apply(Edit::InsertBlankPage {
                    at: page + 1,
                    width: A4[0],
                    height: A4[1],
                })?;
                self.goto(page + 1)
            }
            "duplicate" => {
                self.apply(Edit::DuplicatePages {
                    pages: self.pages()?,
                    at: Some(page + 1),
                })?;
                self.goto(page + 1)
            }
            "remove" => {
                self.apply(Edit::DeletePages {
                    pages: self.pages()?,
                })?;
                self.pages.clear();
                self.goto(page);
            }
            "reverse" => self.apply(Edit::ReversePages {
                pages: self.pages()?,
            })?,
            "move-prev" | "move-next" => {
                let to = if id == "move-prev" {
                    page.saturating_sub(1)
                } else {
                    (page + 1).min(self.count() - 1)
                };
                if to != page {
                    self.apply(Edit::MovePages {
                        pages: vec![page],
                        to,
                    })?;
                    self.goto(to)
                }
            }
            "range-all" => self.pages = format!("1-{}", self.count()),
            "range-reset" => self.pages.clear(),
            "prepare" => self.apply(Edit::PrepareText { page })?,
            "compare-page" => self.compare_page()?,
            "compare-close" => self.close_comparison(),
            "reset-layers" => {
                self.session.reset_layers(self.id);
                self.invalidate();
            }
            _ => bail!("알 수 없는 PDF 편집 동작입니다."),
        }
        Ok(())
    }
    pub(super) fn value(&mut self, id: &str, value: &str) -> Result<()> {
        ensure!(value.len() <= MAX_TEXT, "입력이 너무 깁니다.");
        match id {
            "page" => self.goto(number(value, 1., self.count() as f64)? as usize - 1),
            "zoom" => self.zoom_at(number(value, 5., 3200.)? as f32 / 100., self.center()),
            "search" => {
                ensure!(value.len() <= 4096, "검색어가 너무 깁니다.");
                self.selected = None;
                self.search.query = value.into();
                self.search.restart();
                self.search_more()?;
            }
            "text" => self.set_text(value)?,
            "comment" | "reply" => self.set_comment(value, id == "reply")?,
            "field-value" => self.value_field(FieldValue::Text(value.to_owned()))?,
            "size" | "color" | "weight" => {
                match id {
                    "size" => self.size = number(value, 2., 360.)?,
                    "color" => self.color = color(value)?,
                    _ => self.weight = number(value, 0.1, 48.)?,
                }
                self.change_style(id)?;
            }
            "marker" => self.marker = color(value)?,
            "object-width" | "object-height" => self.resize_selection(
                usize::from(id == "object-height"),
                number(value, 1., 14_400.)? as f32,
            )?,
            "author" => self.author = value.into(),
            "range" => {
                ensure!(value.len() <= 4096, "쪽 범위가 너무 깁니다.");
                self.pages = value.trim().into();
            }
            "dpi" => self.export_dpi = number(value, 36., 600.)? as u32,
            "bookmark" => {
                ensure!(!value.trim().is_empty(), "책갈피 이름을 입력하세요.");
                self.apply(Edit::AddBookmark {
                    parent: vec![],
                    index: self.doc().info.outline.len(),
                    title: value.trim().into(),
                    page: self.page,
                    left: None,
                    top: None,
                })?;
            }
            "title" | "creator" | "subject" => {
                let key = match id {
                    "title" => "Title",
                    "creator" => "Author",
                    _ => "Subject",
                };
                self.apply(Edit::SetInfo {
                    key: key.to_owned(),
                    value: value.to_owned(),
                })?;
            }
            _ => bail!("알 수 없는 PDF 설정입니다."),
        }
        Ok(())
    }
}
